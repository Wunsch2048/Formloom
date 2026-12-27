import { Check, Choice, Info, SelectMenu } from './controls'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal, flushSync } from 'react-dom'
import { HsvControls, colorHex, rgbHex, type RGB } from './editorTools'
import { api, ApiError, launchWorkingCopy, pickFile, workingCopyEditor } from './api'
import { runInstallAiModels, type AiModelsProgress } from './aiModels'
import { isSupportedImageFile, prepareArtwork, useImageDrop } from './imageDrop'
import { fitArtworkWidth } from './studioPlacement'
import { useApp } from './store'
import { Seg } from './ui'
import type { Data, Side } from './types'
import {
  choices,
  ArtImage,
  ColorSelector,
  faces,
  Slider,
  useArtImage,
  isArtImageReady,
} from './artTools'
import { clearBackingColor, rememberBackingColor } from './backingColor'
import {
  clearFaceEffects,
  draftFaceEffects,
  flushFaceEffects,
  hasPendingFaceEffect,
  onFaceEffectsCancel,
} from './effectQueue'
import { faceLimit, initialFaceBudget } from './faceBudget'
import { useMatteZoom } from './useMatteZoom'
import { useModalFocus } from './useModalFocus'
import { LatticeLoader, MorphHeight, RollingNumber } from './motion/MicroPrimitives'
import { triggerClickSpark } from './motion/MotionPrimitives'

declare global {
  interface Window {
    __FORMLOOM_ARTWORK_DIRTY__?: boolean
  }
}

const roles: Record<string, string> = {
  paint: '底漆',
  primary: '主色',
  secondary: '辅色',
  accent: '强调色',
  text: '文字色',
}
type Pixel = [number, number]
type Rect = [number, number, number, number]
type ResizeHandle = 'nw' | 'ne' | 'sw' | 'se' | 'n' | 's' | 'w' | 'e'
type Guide = { p: Pixel; type: 'positive' | 'negative' }
type StrokeMode = 'pixel' | 'structured'
type BrushStroke = { action: 'restore' | 'remove'; points: Pixel[]; radius: number; mode: StrokeMode }
type BrushOverlay = {pixels: number; box?: [number, number, number, number]; png?: string}
type BrushPreview = {token: string; removed: BrushOverlay; restored: BrushOverlay}
const brushRangeKey = 'formloom.artwork.brushRange'
type MatteMark = Guide | BrushStroke
type LocalDraft = { box: Rect | null; guides: Guide[] }
type RegionMode = 'delete' | 'replace' | 'restore' | 'clean' | 'color'
type DeleteRegion =
  | { kind: 'rect'; points: [Pixel, Pixel] }
  | { kind: 'lasso'; points: Pixel[] }
type RegionDeletePreview = {
  candidate_id: string
  revision: string
  size: [number, number]
  outside: { pixels: number; box?: [number, number, number, number]; png?: string }
  stats: {
    inside_pixels: number
    inside_changed: number
    outside_changed: number
    outside_cleared: number
  }
}
const blankLocal = (): LocalDraft => ({box: null, guides: []})
function downsampleLasso(points: Pixel[], maxPts = 256): Pixel[] {
  const dedup: Pixel[] = []
  for (const pt of points) {
    const prev = dedup[dedup.length - 1]
    if (!prev || prev[0] !== pt[0] || prev[1] !== pt[1]) dedup.push(pt)
  }
  if (dedup.length > 1 && dedup[0][0] === dedup[dedup.length - 1][0] && dedup[0][1] === dedup[dedup.length - 1][1]) {
    dedup.pop()
  }
  if (dedup.length <= maxPts) return dedup
  const sampled: Pixel[] = []
  for (let i = 0; i < maxPts; i++) {
    const idx = Math.round((i * (dedup.length - 1)) / (maxPts - 1))
    const pt = dedup[idx]
    const prev = sampled[sampled.length - 1]
    if (!prev || prev[0] !== pt[0] || prev[1] !== pt[1]) sampled.push(pt)
  }
  return sampled
}

function pointInDeleteRegion(p: Pixel, reg: DeleteRegion): boolean {
  if (reg.kind === 'rect') {
    const [a, b] = reg.points
    return p[0] >= Math.min(a[0], b[0]) && p[0] <= Math.max(a[0], b[0]) && p[1] >= Math.min(a[1], b[1]) && p[1] <= Math.max(a[1], b[1])
  }
  const pts = reg.points
  let inside = false
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i][0], yi = pts[i][1]
    const xj = pts[j][0], yj = pts[j][1]
    const intersect = (yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi || 1e-6) + xi
    if (intersect) inside = !inside
  }
  return inside
}

const MAX_STRUCTURED_STROKES = 48
const CLEAR_BACKING_DRAFT = {
  backMode: undefined,
  angle: undefined,
  distance: undefined,
  opacity: undefined,
  shadowColor: undefined,
  outlineWidth: undefined,
}

function hasNonCollinearArea(pts: Pixel[]): boolean {
  if (pts.length < 3) return false
  const [x0, y0] = pts[0]
  let ax = 0
  let ay = 0
  let hasAnchor = false
  for (let i = 1; i < pts.length; i++) {
    const dx = pts[i][0] - x0
    const dy = pts[i][1] - y0
    if (!hasAnchor) {
      if (dx !== 0 || dy !== 0) {
        ax = dx
        ay = dy
        hasAnchor = true
      }
    } else if (Math.abs(ax * dy - ay * dx) >= 2) {
      return true
    }
  }
  return false
}

type GuidedCandidate = { kind: 'original' | 'standard' | 'near'; artwork: Data }
type WorkingCopyChoice = { scope: object; handle: string; current: string; candidate: string; conflict: boolean }

function WorkingCopyConflict({conflict, onKeep, onLoad}: {
  conflict: boolean; onKeep: () => void; onLoad: () => void
}) {
  const cardRef = useRef<HTMLDivElement>(null)
  useModalFocus(cardRef, true, onKeep)
  return createPortal(
    <div
      className="fl-hard-alert-backdrop"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onKeep() }}
    >
      <div
        ref={cardRef}
        className="fl-hard-alert-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="m02-ps-conflict"
      >
        <div className="fl-hard-alert-head">
          <h2 id="m02-ps-conflict" className="fl-hard-alert-title">
            {conflict ? '当前稿与外部副本都已修改' : '当前稿有未应用的修改'}
          </h2>
        </div>
        <p className="fl-hard-alert-body">
          载入外部副本会替换当前画面并清除未应用的笔迹。已应用的修改可用「撤销」找回。
        </p>
        <div className="fl-hard-alert-actions">
          <button type="button" className="btn-secondary" data-modal-initial-focus onClick={onKeep}>
            保留当前稿
          </button>
          <button type="button" className="btn-primary" onClick={onLoad}>
            载入外部副本
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}

function GuidedMatteChoice({items, busy = false, onChoose, onDismiss}: {
  items: GuidedCandidate[]
  busy?: boolean
  onChoose: (item: GuidedCandidate) => void
  onDismiss: () => void
}) {
  const cardRef = useRef<HTMLDivElement>(null)
  const [light, setLight] = useState(true)
  useModalFocus(cardRef, true, () => { if (!busy) onDismiss() })
  const titles = {original: '保留原图', standard: '标准抠图', near: '近色去背景'}
  return createPortal(
    <div
      className="fl-hard-alert-backdrop"
      onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onDismiss() }}
    >
      <div
        ref={cardRef}
        className="fl-hard-alert-card m02-guided-choice"
        role="dialog"
        aria-modal="true"
        aria-label="选择抠图结果"
      >
        <div className="fl-inline m02-guided-heading">
          <div className="m02-guided-title">
            <h2 className="fl-hard-alert-title">选择抠图结果</h2>
            <span className="section-meta">检测到多个可行方案，可切换浅 / 深底色对比发丝与边缘后采用</span>
          </div>
          <button
            type="button"
            className="btn-secondary btn-compact"
            aria-pressed={light}
            disabled={busy}
            onClick={() => setLight(!light)}
          >
            {light ? '切换深底' : '切换浅底'}
          </button>
        </div>
        <div className="m02-guided-grid">
          {items.map(item => <section key={item.kind}>
            <div className="m02-guided-frame" data-light={light}>
              <ArtImage path={'/artwork/' + item.artwork.id + '/image'} alt={titles[item.kind]} />
            </div>
            <button
              type="button"
              className="btn-secondary"
              disabled={busy}
              onClick={() => onChoose(item)}
            >
              {busy ? '应用中…' : '采用 · ' + titles[item.kind]}
            </button>
          </section>)}
        </div>
        <div className="fl-hard-alert-actions">
          <button
            type="button"
            className="btn-secondary"
            data-modal-initial-focus
            disabled={busy}
            onClick={onDismiss}
          >
            保留当前稿
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}

function RegionDeleteOverlay({outside}: {outside: RegionDeletePreview['outside']}) {
  if (!outside.pixels || !outside.box || !outside.png) return null
  const [x, y, width, height] = outside.box
  const id = 'm02-region-delete-outside'
  return (
    <g className="m02-region-outside-preview" aria-hidden="true" pointerEvents="none">
      <mask id={id} x={x} y={y} width={width} height={height} maskUnits="userSpaceOnUse" style={{ maskType: 'alpha' }}>
        <image x={x} y={y} width={width} height={height} href={'data:image/png;base64,' + outside.png} />
      </mask>
      <rect x={x} y={y} width={width} height={height} mask={'url(#' + id + ')'} fill="#18c5d9" />
    </g>
  )
}

function BrushPreviewOverlay({preview}: {preview: BrushPreview}) {
  return <g className="m02-brush-preview" aria-hidden="true" pointerEvents="none">
    {(['removed', 'restored'] as const).map(change => {
      const {box, png} = preview[change]
      if (!box || !png) return null
      const [x, y, width, height] = box
      const id = 'm02-brush-' + change
      return <g key={change} data-change={change}>
        <mask id={id} x={x} y={y} width={width} height={height} maskUnits="userSpaceOnUse" style={{maskType:'alpha'}}>
          <image x={x} y={y} width={width} height={height} href={'data:image/png;base64,' + png}/>
        </mask>
        <rect x={x} y={y} width={width} height={height} mask={'url(#' + id + ')'}
          fill={change === 'removed' ? 'var(--danger)' : 'var(--ok)'}/>
      </g>
    })}
  </g>
}

const edgeTypesCar = choices([
  ['none', '关闭'],
  ['halo', '柔雾融车'],
  ['halftone', '漫画网点'],
  ['dry_brush', '水墨飞白'],
])
const edgeTypesPlain = choices([
  ['none', '关闭'],
  ['halo', '柔雾羽化'],
  ['halftone', '漫画网点'],
  ['dry_brush', '水墨飞白'],
])
const backingTypes = choices([
  ['none', '关闭'],
  ['shadow', '投影'],
  ['soft', '柔雾'],
  ['outline', '白边'],
  ['accent', '强调边'],
])
const appliedFx = new Map<
  string,
  { base: string; revision: string; signature: string }
>()
const selfEffectRevs = new Map<string, string>()
const readyFx = new Map<string,string>()

export function clearAppliedFaceFx(key: string) {
  clearFaceEffects(key)
  appliedFx.delete(key)
  selfEffectRevs.delete(key)
}
function effectSignature(base: string, options: Data, project: Data) {
  const accent = options.style === 'lineart' && options.lineColor === 'accent'
    ? [project.palette?.asset, project.palette?.colors?.accent?.hex] : null
  return JSON.stringify([base, options.edge || 'none', options.region || 'outline',
    options.edgeRadius ?? 18, options.style || 'color', options.lineColor, options.lineBg, accent])
}
function rememberEffect(signature: string, revision: string) {
  readyFx.delete(signature)
  readyFx.set(signature,revision)
  if (readyFx.size > 48) readyFx.delete(readyFx.keys().next().value!)
}

function modelState(report: Data | null, name: string) {
  const ready = report?.models?.[name]?.ready
  if (ready === true) return 'available'
  if (ready === false || report?.provider_ready === false || report?.state === 'failed' || report?.state === 'complete')
    return 'unavailable'
  return 'checking'
}

function modelMessage(report: Data | null, name: string) {
  if (report?.provider_ready === false) return '抠图运行环境未就绪，请在安装向导检查基础运行环境。'
  const files = Object.values(report?.models?.[name]?.files ?? {})
  if (files.includes('missing')) return '缺少此模型的文件，请用安装向导补装本地 AI 模型。'
  if (files.some(value => value !== 'verified')) return '此模型的文件未通过校验，请用安装向导重新检查本地 AI 模型。'
  return '未能完成模型检查，请重试。'
}

type OperationKind = 'ai' | 'edit' | 'io'

function useOperation() {
  const { notify } = useApp()
  const [busy, setBusy] = useState(false)
  const [busyLabel, setBusyLabel] = useState('')
  const [busyKind, setBusyKind] = useState<OperationKind>('edit')
  const [elapsed, setElapsed] = useState(0)
  const lock = useRef(false)
  const timerRef = useRef(0)
  useEffect(() => () => { if (timerRef.current) window.clearInterval(timerRef.current) }, [])
  return {
    busy,
    busyLabel,
    busyKind,
    elapsed,
    run: async (fn: () => Promise<void>, label = '正在处理画面…', kind: OperationKind = 'edit') => {
      if (lock.current) return
      lock.current = true
      const started = performance.now()
      setBusy(true)
      setBusyLabel(label)
      setBusyKind(kind)
      setElapsed(0)
      if (timerRef.current) window.clearInterval(timerRef.current)
      timerRef.current = window.setInterval(() => {
        setElapsed((performance.now() - started) / 1000)
      }, 250)
      try {
        await fn()
      } catch (e) {
        notify(e instanceof Error ? e.message : String(e))
      } finally {
        if (timerRef.current) {
          window.clearInterval(timerRef.current)
          timerRef.current = 0
        }
        lock.current = false
        setBusy(false)
        setBusyLabel('')
        setBusyKind('edit')
        setElapsed(0)
      }
    },
  }
}

function backingSpec(opts: Data) {
  const angle = ((opts.angle ?? 45) * Math.PI) / 180,
    dist = opts.distance ?? 11
  const rawHex = String(opts.shadowColor || '#000000').trim().toUpperCase()
  const color_hex = /^#[0-9A-F]{6}$/.test(rawHex) ? rawHex : '#000000'
  return {
    mode: opts.backMode === 'accent' ? 'outline' : (opts.backMode ?? 'none'),
    dx: Math.round(Math.cos(angle) * dist),
    dy: Math.round(Math.sin(angle) * dist),
    opacity: (opts.opacity ?? 32) / 100,
    shade: color_hex === '#404040' ? 'gray' : 'black',
    color_hex,
    width_px: opts.outlineWidth ?? 10,
    outline_color: opts.backMode === 'accent' ? 'accent' : 'white',
  }
}
function appliedSettings(face: Data) {
  const config = face.backing?.config || {}
  return {
    backMode:
      config.mode === 'outline' && config.outline_color === 'accent'
        ? 'accent'
        : (config.mode ?? 'none'),
    angle: Math.round(
      ((Math.atan2(config.dy ?? 8, config.dx ?? 8) * 180) / Math.PI + 360) %
        360,
    ),
    distance: Math.round(Math.hypot(config.dx ?? 8, config.dy ?? 8)),
    opacity: Math.round((config.opacity ?? 0.32) * 100),
    shadowColor:
      typeof config.color_hex === 'string' && /^#[0-9A-Fa-f]{6}$/.test(config.color_hex)
        ? config.color_hex.toUpperCase()
        : config.shade === 'gray'
          ? '#404040'
          : '#000000',
    outlineWidth: config.width_px ?? 10,
  }
}

export function useFaceEffects(onPatch?: () => void) {
  const { project, side, faceOptions, setFaceOptions, isActiveProject, mutateProject, notify } =
    useApp()
  const face = project?.faces[side] || {},
    opts: Data = { ...appliedSettings(face), ...faceOptions }
  const rev = face.artwork_revision as string | undefined
  const effectKey = (project?.id || '') + '/' + side
  const [applying, setApplying] = useState(false)
  const applyTokenRef = useRef(0)
  useEffect(() => {
    applyTokenRef.current += 1
    setApplying(false)
    return onFaceEffectsCancel(effectKey, () => {
      applyTokenRef.current += 1
      setApplying(false)
    })
  }, [effectKey])
  function patch(delta: Data) {
    if (!project || !rev) return
    onPatch?.()
    const next = { ...opts, ...delta }
    const expectedRev = rev
    const expectedAsset = face.asset_id
    const previous = appliedFx.get(effectKey)
    const base = expectedRev && ((previous?.revision === expectedRev && previous?.base) ||
      (opts.effectResult === expectedRev && opts.effectBase) || expectedRev)
    const cached = project && base && readyFx.get(effectSignature(base, next, project))
    if (cached && isArtImageReady('/artwork/' + cached + '/image')) {
      flushSync(() => setFaceOptions(delta))
    } else setFaceOptions(delta)
    const token = ++applyTokenRef.current
    setApplying(true)
    draftFaceEffects(
      effectKey,
      async (isCurrent) => {
        try {
          await apply(next, isCurrent, expectedRev, expectedAsset)
        } finally {
          if (applyTokenRef.current === token) setApplying(false)
        }
      },
      (e) => {
        if (applyTokenRef.current === token) setApplying(false)
        if (!isActiveProject(project.id)) return
        notify(e instanceof Error ? e.message : String(e))
      },
    )
  }
  async function apply(
    options: Data,
    isCurrent: () => boolean,
    expectedRev: string,
    expectedAsset: unknown,
  ) {
    if (!project || !expectedRev || !isActiveProject(project.id) || !isCurrent()) return
    const path = '/projects/' + project.id + '/faces/' + side
    const live = (await api('/projects/' + project.id)).faces[side]
    if (!isActiveProject(project.id) || !isCurrent()) return
    const previous = appliedFx.get(effectKey)
    if (
      live.asset_id !== expectedAsset ||
      (live.artwork_revision !== expectedRev &&
        previous?.revision !== live.artwork_revision)
    )
      throw Error('车面立绘已更新，请重新核对效果')
    const base =
      (previous?.revision === live.artwork_revision && previous?.base) ||
      (options.effectResult === expectedRev && options.effectBase) ||
      expectedRev
    const signature = effectSignature(base, options, project)
    const same =
      previous?.signature === signature &&
      previous?.revision === live.artwork_revision
    const cached = readyFx.get(signature)
    let current = same ? live.artwork_revision : (cached || base)
    let computedAsync = false
    if (!same && !cached && options.edge && options.edge !== 'none') {
      const region = options.region || 'outline'
      computedAsync = true
      const r = await api('/artwork/' + current + '/edge-treatment', {
        style: options.edge,
        region,
        radius_px: options.edgeRadius ?? 18,
      })
      if (!isActiveProject(project.id) || !isCurrent()) return
      if (Number(r?.changed_pixels ?? 1) === 0 && region === 'canvas_edges') {
        notify('当前立绘四周未触及画布边缘，「截断边」暂无生效区域，请切换为「外轮廓」')
      }
      current = r.artwork.id
    }
    if (!same && !cached && options.style === 'lineart') {
      computedAsync = true
      const r = await api('/artwork/' + current + '/lineart', {
        method: 'auto',
        line_color: options.lineColor || 'black',
        background: options.lineBg || 'transparent',
        project_id: project.id,
      })
      if (!isActiveProject(project.id) || !isCurrent()) return
      current = r.artwork.id
    }
    let result: Data = project
    if (current !== live.artwork_revision) {
      if (!isActiveProject(project.id) || !isCurrent()) return
      if (computedAsync) {
        const verifyLive = (await api('/projects/' + project.id)).faces[side]
        if (!isActiveProject(project.id) || !isCurrent()) return
        if (
          verifyLive.asset_id !== expectedAsset ||
          verifyLive.artwork_revision !== live.artwork_revision
        ) {
          return
        }
      }
      selfEffectRevs.set(effectKey, current)
      try {
        result = await mutateProject(path + '/artwork', {
          artwork_revision: current,
        })
      } catch (e) {
        if (selfEffectRevs.get(effectKey) === current) selfEffectRevs.delete(effectKey)
        if (!isActiveProject(project.id) || !isCurrent()) return
        throw e
      }
    }
    if (!isActiveProject(project.id) || !isCurrent()) return
    rememberEffect(signature, current)
    // Revision creation and binding are independent immutable operations. Remember the clean root before writing the underlay.
    setFaceOptions({ effectBase: base, effectResult: current }, effectKey)
    appliedFx.set(effectKey, { base, revision: current, signature })
    const latestFace =
      current !== live.artwork_revision
        ? (result?.faces?.[side] ?? result?.project?.faces?.[side] ?? live)
        : live
    const cfg = backingSpec(options)
    const backing = latestFace.backing
    if (
      (cfg.mode !== 'none' || backing) &&
      (backing?.asset !== latestFace.prepared_asset ||
        Object.entries(cfg).some(([k, v]) => backing?.config?.[k] !== v))
    ) {
      if (!isActiveProject(project.id) || !isCurrent()) return
      try {
        await mutateProject(path + '/backing', cfg)
      } catch (e) {
        if (!isActiveProject(project.id) || !isCurrent()) return
        throw e
      }
    }
    if (!isActiveProject(project.id) || !isCurrent()) return
    if (['shadow', 'soft'].includes(cfg.mode)) {
      rememberBackingColor(project.id, side, options.shadowColor)
    } else {
      clearBackingColor(project.id, side)
    }
  }
  return { project, rev, opts, patch, applying }
}

export function EffectsPanel({
  lockedPreGen = false,
  active = true,
  onPatch,
}: {
  lockedPreGen?: boolean
  active?: boolean
  onPatch?: () => void
} = {}) {
  const { project, rev, opts, patch, applying } = useFaceEffects(onPatch)
  const hasShell = Boolean(project?.vehicle?.ordinal)
  return (
    <fieldset className="ctrl-card fl-effects" disabled={!rev || lockedPreGen}>
      <div className="fx-row">
        <span className="ctrl-label fl-help-label">
          收边消融{' '}
          <Info text="沿立绘外轮廓或画布截断边生成柔雾渐变、漫画网点或水墨飞白消融过渡（自动保护人脸区域）。" />
          {applying && <span className="m02-fx-applying">计算中…</span>}
        </span>
        <Seg
          className="full fl-effect-choices"
          label="收边消融"
          value={opts.edge || 'none'}
          options={hasShell ? edgeTypesCar : edgeTypesPlain}
          onChange={(v) => patch({ edge: v })}
        />
      </div>
      {opts.edge && opts.edge !== 'none' && (
        <div className="fl-edge-sub">
          <div className="fl-edge-scope-row">
            <span className="ctrl-label">消融范围</span>
            <SelectMenu
              aria-label="消融范围"
              value={opts.region || 'outline'}
              onValueChange={value => patch({ region: value })}
            >
              <Choice value="outline">外轮廓</Choice>
              <Choice value="canvas_edges">截断边</Choice>
            </SelectMenu>
          </div>
          <Slider
            label="宽度"
            min={2}
            max={128}
            unit="px"
            defaultValue={18}
            value={opts.edgeRadius ?? 18}
            onChange={(n) => patch({ edgeRadius: n })}
          />
        </div>
      )}
      <div className="divider" />
      <div className="fx-row">
        <span className="ctrl-label fl-help-label">
          底影与描边{' '}
          <Info
            text={
              hasShell
                ? '在立绘下加底影或沿轮廓加描边，会占用当前车面的层数预算。关闭可取消此效果。'
                : '在立绘下加底影或沿轮廓加描边，会占用当前贴纸的层数预算。关闭可取消此效果。'
            }
          />
        </span>
        <Seg
          className="full fl-effect-choices"
          label="底影与描边"
          value={opts.backMode}
          options={backingTypes}
          onChange={(v) => patch({ backMode: v })}
        />
      </div>
      {['shadow', 'soft'].includes(opts.backMode) && (
        <div className="fl-effect-sub">
          <div className="fl-dial">
            <button
              type="button"
              className="mini-dial"
              role="slider"
              aria-label="底影方向"
              aria-valuemin={0}
              aria-valuemax={359}
              aria-valuenow={opts.angle}
              data-tooltip="拖动调节底影方向"
              onKeyDown={(e) => {
                if (
                  ![
                    'ArrowUp',
                    'ArrowRight',
                    'ArrowDown',
                    'ArrowLeft',
                    'Home',
                    'End',
                  ].includes(e.key)
                )
                  return
                e.preventDefault()
                patch({
                  angle:
                    e.key === 'Home'
                      ? 0
                      : e.key === 'End'
                        ? 359
                        : (opts.angle +
                            (['ArrowRight', 'ArrowUp'].includes(e.key)
                              ? 1
                              : -1) *
                              (e.shiftKey ? 15 : 1) +
                            360) %
                          360,
                })
              }}
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId)
                const r = e.currentTarget.getBoundingClientRect()
                patch({
                  angle: Math.round(
                    ((Math.atan2(
                      e.clientY - r.top - r.height / 2,
                      e.clientX - r.left - r.width / 2,
                    ) *
                      180) /
                      Math.PI +
                      360) %
                      360,
                  ),
                })
              }}
              onPointerMove={(e) => {
                if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
                const r = e.currentTarget.getBoundingClientRect()
                patch({
                  angle: Math.round(
                    ((Math.atan2(
                      e.clientY - r.top - r.height / 2,
                      e.clientX - r.left - r.width / 2,
                    ) *
                      180) /
                      Math.PI +
                      360) %
                      360,
                  ),
                })
              }}
            >
              <span
                className="mini-dial-hand"
                style={{ transform: 'rotate(' + (opts.angle + 90) + 'deg)' }}
              />
            </button>
            <output className="dot-num">{opts.angle}°</output>
          </div>
          <Slider
            label="距离"
            min={0}
            max={48}
            defaultValue={11}
            value={opts.distance}
            onChange={(n) => patch({ distance: n })}
          />
          <Slider
            label="透明度"
            min={20}
            max={45}
            unit="%"
            defaultValue={32}
            value={opts.opacity}
            onChange={(n) => patch({ opacity: n })}
          />
          <ColorSelector
            active={active}
            value={opts.shadowColor}
            swatches={Object.values(project?.palette?.colors || {}).map(
              (c) => (c as Data).hex,
            )}
            onChange={(c) => patch({ shadowColor: c })}
          />
        </div>
      )}
      {['outline', 'accent'].includes(opts.backMode) && (
        <Slider
          label="描边宽度"
          min={6}
          max={18}
          unit="px"
          defaultValue={10}
          value={opts.outlineWidth}
          onChange={(n) => patch({ outlineWidth: n })}
        />
      )}
    </fieldset>
  )
}

function PalettePanel({
  onSave,
  onReset,
  busy,
}: {
  onSave: (overrides: Data) => Promise<void>
  onReset: () => Promise<void>
  busy: boolean
}) {
  const { project, side, notify, page } = useApp()
  const hasShell = Boolean(project?.vehicle?.ordinal)
  const roleLabel = (k: string) => (!hasShell && k === 'paint' ? '底色' : roles[k])
  const colors = project?.palette?.colors || {}
  const [open, setOpen] = useState(''),
    [hex, setHex] = useState('#000000'),
    [previewHex, setPreviewHex] = useState<string | null>(null),
    [popPos, setPopPos] = useState<{ left: number; top: number }>({ left: 16, top: 16 })
  const rowRefs = useRef<Record<string, HTMLButtonElement | null>>({})
  const popRef = useRef<HTMLDivElement>(null)
  const toRgb = (value: string): RGB => {
    const clean = value.trim().replace(/^#/, '')
    if (/^[\da-f]{6}$/i.test(clean)) return rgbHex('#' + clean)
    if (/^[\da-f]{3}$/i.test(clean)) return rgbHex('#' + [...clean].map((c) => c + c).join(''))
    return [0, 0, 0]
  }
  const hasEyeDropper = typeof window !== 'undefined' && 'EyeDropper' in window
  useEffect(() => {
    setOpen('')
    setPreviewHex(null)
  }, [project?.id, side])
  useEffect(() => {
    if (page !== '02') {
      setOpen('')
      setPreviewHex(null)
    }
  }, [page])
  useLayoutEffect(() => {
    if (!open || page !== '02') return
    const place = () => {
      const btn = rowRefs.current[open]
      const pop = popRef.current
      if (!btn || !pop) return
      const rect = btn.getBoundingClientRect()
      const w = pop.offsetWidth || 244
      const h = pop.offsetHeight || 310
      const gap = 10
      const leftBeside = rect.left - w - gap
      const left = leftBeside >= gap
        ? leftBeside
        : Math.max(gap, Math.min(rect.left, window.innerWidth - w - gap))
      const top = Math.max(gap, Math.min(rect.top - 24, window.innerHeight - h - gap))
      setPopPos({ left, top })
    }
    place()
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [open, page])
  useEffect(() => {
    if (!open || page !== '02') return
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node
      const clickedRow = Object.values(rowRefs.current).some((el) => el?.contains(target))
      if (!popRef.current?.contains(target) && !clickedRow) {
        setOpen('')
        setPreviewHex(null)
      }
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        setOpen('')
        setPreviewHex(null)
      }
    }
    window.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [open, page])
  const eyeDropperAbortRef = useRef<AbortController | null>(null)
  useEffect(() => {
    if (!open || page !== '02') eyeDropperAbortRef.current?.abort()
    return () => {
      eyeDropperAbortRef.current?.abort()
    }
  }, [open, page])
  const liveHex = (previewHex || hex).toUpperCase()
  async function pickFromScreen() {
    const Picker = (
      window as unknown as {
        EyeDropper?: new () => { open(options?: { signal?: AbortSignal }): Promise<{ sRGBHex: string }> }
      }
    ).EyeDropper
    if (!Picker) {
      notify('当前环境不支持屏幕吸管')
      return
    }
    eyeDropperAbortRef.current?.abort()
    const ctl = new AbortController()
    eyeDropperAbortRef.current = ctl
    try {
      const res = await new Picker().open({ signal: ctl.signal })
      if (ctl.signal.aborted) return
      const picked = res.sRGBHex.toUpperCase()
      setPreviewHex(null)
      setHex(picked)
    } catch (e) {
      if ((e as Error).name !== 'AbortError') notify(String(e))
    } finally {
      if (eyeDropperAbortRef.current === ctl) eyeDropperAbortRef.current = null
    }
  }
  return (
    <div className="ctrl-card fl-palette">
      <div className="ctrl-head">
        <span className="ctrl-label">五色配比</span>
        <button
          type="button"
          className="btn-secondary btn-compact"
          disabled={busy || !project?.faces[side]?.artwork_revision}
          data-tooltip="根据当前立绘重新提取五色方案"
          onClick={() => {
            setOpen('')
            setPreviewHex(null)
            void onReset()
          }}
        >
          重提色
        </button>
      </div>
      <div className="m02-color-bar">
        {Object.keys(roles).map((k) => (
          <span
            key={k}
            style={{
              background: (open === k ? liveHex : colors[k]?.hex) || 'var(--surface-subtle)',
              flex: Math.max(0.1, colors[k]?.area_fraction || 0.2),
            }}
          />
        ))}
      </div>
      <div className="palette-rows">
        {Object.entries(roles).map(([k]) => (
          <button
            key={k}
            ref={(el) => { rowRefs.current[k] = el }}
            type="button"
            className={'fl-palette-row' + (open === k ? ' is-editing' : '')}
            disabled={!colors[k] || busy}
            aria-haspopup="dialog"
            aria-expanded={open === k}
            onClick={() => {
              if (open === k) {
                setOpen('')
                setPreviewHex(null)
                return
              }
              setHex(colors[k].hex)
              setPreviewHex(null)
              setOpen(k)
            }}
          >
            <i style={{ background: open === k ? liveHex : colors[k]?.hex }} />
            <span>{roleLabel(k)}</span>
            <code>{(open === k ? liveHex : colors[k]?.hex) ?? '—'}</code>
            <small>
              {colors[k]?.area_fraction != null
                ? Math.round(colors[k].area_fraction * 100) + '%'
                : ''}
            </small>
          </button>
        ))}
      </div>
      {page === '02' && open && createPortal(
        <div
          ref={popRef}
          role="dialog"
          aria-label={roleLabel(open) + ' 拾色器'}
          className="ed-popup ed-hsv-popup"
          style={{ left: popPos.left, top: popPos.top }}
        >
          <div className="ed-hsv-head">
            <span className="ctrl-label">
              <i className="m02-hsv-chip" style={{ background: liveHex }} aria-hidden="true" />
              {roleLabel(open)} · {liveHex}
            </span>
            <button
              type="button"
              className="ed-icon-action"
              aria-label="关闭拾色器"
              onClick={() => {
                setOpen('')
                setPreviewHex(null)
              }}
            >
              ×
            </button>
          </div>
          <HsvControls
            key={open}
            value={toRgb(hex)}
            disabled={busy}
            onPreview={(rgb) => setPreviewHex(rgb ? colorHex(rgb) : null)}
            apply={(rgb) => {
              setPreviewHex(null)
              setHex(colorHex(rgb))
            }}
          />
          <div className="fl-ed-actions" style={{ justifyContent: 'space-between', marginTop: 8 }}>
            {hasEyeDropper ? (
              <button
                type="button"
                className="btn-secondary btn-compact"
                disabled={busy}
                onClick={() => void pickFromScreen()}
              >
                屏幕吸管
              </button>
            ) : <span />}
            <div className="fl-inline" style={{ gap: 6 }}>
              <button
                type="button"
                className="btn-secondary btn-compact"
                onClick={() => {
                  setOpen('')
                  setPreviewHex(null)
                }}
              >
                取消
              </button>
              <button
                type="button"
                className="btn-primary btn-compact"
                disabled={busy}
                onClick={() => {
                  void onSave({ [open]: liveHex })
                  setPreviewHex(null)
                  setOpen('')
                }}
              >
                应用{roleLabel(open)}
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </div>
  )
}

export function Artwork() {
  const app = useApp(),
    {
      project,
      side,
      setSide,
      faceOptions,
      setFaceOptions,
      settings,
      caps,
      notify,
      mutateProject,
    } = app
  const [installingModels, setInstallingModels] = useState(false)
  const [installNote, setInstallNote] = useState('')
  const isTauriEnv = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
  const installMissingModels = async () => {
    if (installingModels) return
    setInstallingModels(true)
    setInstallNote('正在准备补装本地 AI 抠图模型…')
    try {
      await runInstallAiModels((p: AiModelsProgress) => {
        const pct = p.total_bytes > 0 ? ` ${Math.min(100, Math.round((p.completed_bytes / p.total_bytes) * 100))}%` : ''
        setInstallNote(`${p.message}${pct}`)
      })
      await app.retryModels()
      notify('本地 AI 抠图模型已就绪')
    } catch (err) {
      notify('补装本地 AI 模型失败：' + String(err))
    } finally {
      setInstallingModels(false)
      setInstallNote('')
    }
  }
  const { busy, busyLabel, busyKind, elapsed, run } = useOperation(),
    face = project?.faces[side] || {},
    rev = face.artwork_revision as string | undefined,
    path = '/projects/' + project?.id + '/faces/' + side
  const sideLabel = faces.find((f) => f.value === side)?.label
  const pickingFileRef = useRef(false)
  const [dropFace, setDropFace] = useState<typeof side | null>(null)
  useEffect(() => {
    if (app.page !== '02') setDropFace(null)
  }, [app.page])
  const [mode, setMode] = useState('bg'),
    [stageBg, setStageBg] = useState<'checker' | 'dark' | 'light' | 'paint'>('checker'),
    [tool, setTool] = useState('remove'),
    [radius, setRadius] = useState(14)
  const [guidedChoices, setGuidedChoices] = useState<{parent:string; scope:string; items:GuidedCandidate[]} | null>(null)
  const [workingChoice, setWorkingChoice] = useState<WorkingCopyChoice | null>(null)
  const [strokeRange, setStrokeRange] = useState<StrokeMode | null>(() => {
    try {
      const saved = localStorage.getItem(brushRangeKey)
      return saved === 'pixel' || saved === 'structured' ? saved : null
    } catch {
      return null
    }
  })
  const strokeMode = strokeRange ?? (tool === 'remove' ? 'structured' : 'pixel')
  function selectStrokeMode(value: string) {
    if (value !== 'pixel' && value !== 'structured') return
    setStrokeRange(value)
    try {
      localStorage.setItem(brushRangeKey, value)
    } catch {
      // ignore storage quota / security errors
    }
  }
  const matteState = modelState(app.models, 'isnet')
  const pointState = modelState(app.models, 'sam2.1-tiny')
  const matteNotice = installNote || modelMessage(app.models, 'isnet')
  const faceDetectorReady = modelState(app.models, 'face') === 'available'
  const operationScope = useRef<object | null>(null)
  const faceScope = useRef<object | null>(null)
  const activeFaceRef = useRef({
    projectId: project?.id ?? null,
    side,
    page: app.page,
    bootAttempt: app.bootAttempt,
  })
  activeFaceRef.current = {
    projectId: project?.id ?? null,
    side,
    page: app.page,
    bootAttempt: app.bootAttempt,
  }
  useLayoutEffect(() => {
    faceScope.current = {}
    return () => { faceScope.current = null }
  }, [project?.id, side, face.asset_id, app.page, app.bootAttempt])
  useLayoutEffect(() => {
    operationScope.current = {}
    setWorkingChoice(null)
    return () => { operationScope.current = null }
  }, [project?.id, side, face.asset_id, rev, app.page, app.bootAttempt])
  const [shrink, setShrink] = useState(0),
    [decon, setDecon] = useState(0),
    [parts, setParts] = useState<Data[]>([]),
    [remove, setRemove] = useState<number[]>([]),
    [dustInfo, setDustInfo] = useState<{ count: number; pixels: number }>({ count: 0, pixels: 0 }),
    [clearDust, setClearDust] = useState(false)
  const [marks, setMarks] = useState<MatteMark[]>([])
  const [liveStroke, setLiveStroke] = useState<BrushStroke | null>(null)
  const points = marks.filter((mark): mark is Guide => 'p' in mark)
  const strokes = marks.filter((mark): mark is BrushStroke => 'action' in mark)
  const [boxes, setBoxes] = useState<Data[]>([])
  const [local, setLocal] = useState<LocalDraft>(blankLocal)
  const [localTool, setLocalTool] = useState<'box' | Guide['type']>('box')
  const [regionMode, setRegionMode] = useState<RegionMode>('delete')
  const [deleteShape, setDeleteShape] = useState<'rect' | 'lasso'>('rect')
  const [deleteRegions, setDeleteRegions] = useState<DeleteRegion[]>([])
  const [liveLasso, setLiveLasso] = useState<Pixel[] | null>(null)
  const [regionDeleteState, setRegionDeleteState] = useState<{ key: string; preview: RegionDeletePreview } | null>(null)
  const [regionDeleteLoading, setRegionDeleteLoading] = useState(false)
  const [regionDeleteNonce, setRegionDeleteNonce] = useState(0)
  const [showSource, setShowSource] = useState(false)
  const [undoSteps, setUndoSteps] = useState<{scope: string; from: string; to: string}[]>([])
  const [chooser, setChooser] = useState(false),
    [floatMode, setFloatMode] = useState(false)
  const effectKey = (project?.id || '') + '/' + side
  const imageIdentity = JSON.stringify([project?.id, side, face.asset_id])
  const structuredStrokeCount = strokes.filter((s) => s.mode === 'structured').length
  const previousFx = appliedFx.get(effectKey)
  const effectBase = rev && ((previousFx?.revision === rev && previousFx?.base) ||
    (faceOptions.effectResult === rev && faceOptions.effectBase))
  const hasActiveEdgeFx = Boolean(effectBase && effectBase !== rev && faceOptions.edge && faceOptions.edge !== 'none')
  const pendingVisual = effectBase && project && readyFx.get(effectSignature(effectBase,faceOptions,project))
  const displayRev = pendingVisual || rev
  const drawing = useRef<{pointer: number; stroke: BrushStroke} | null>(null),
    boxing = useRef<
      | { kind: 'draw'; pointer: number; start: Pixel; startClient: Pixel; moved: boolean }
      | { kind: 'resize'; pointer: number; handle: ResizeHandle; origin: Rect }
      | { kind: 'move'; pointer: number; start: Pixel; origin: Rect }
      | { kind: 'guide'; pointer: number; scope: 'local' | 'subject'; index: number; origin: Pixel; startClient: Pixel; moved: boolean }
      | { kind: 'delete_rect'; pointer: number; start: Pixel }
      | { kind: 'lasso'; pointer: number; points: Pixel[] }
      | null
    >(null),
    rightPanOrigin = useRef<Pixel | null>(null),
    rightPanMoved = useRef(false),
    [localCursor, setLocalCursor] = useState<string>('crosshair'),
    [hoveredPoint, setHoveredPoint] = useState<number | null>(null),
    [hoveredDeleteIdx, setHoveredDeleteIdx] = useState<number | null>(null),
    [draggingGuide, setDraggingGuide] = useState(false),
    image = useRef<HTMLImageElement>(null),
    imageRectRef = useRef<DOMRect | null>(null),
    brushCursorRef = useRef<SVGGElement>(null),
    brushRingRef = useRef<SVGCircleElement>(null),
    brushCenterRef = useRef<SVGCircleElement>(null),
    brushVisibleRef = useRef(false),
    lastBrushPixelRef = useRef<Pixel | null>(null),
    url = useArtImage(
      displayRev ? '/artwork/' + displayRev + '/image' : undefined,
      undefined,
      undefined,
      true,
      false,
      imageIdentity,
    )
  const [dragBox, setDragBox] = useState<Rect | null>(null)
  const comparing = showSource
  const sourceUrl = useArtImage(comparing && rev ? '/artwork/' + rev + '/image?view=source' : undefined, rev)
  const visibleUrl = comparing ? (sourceUrl || url) : url
  const backingPreviewUrl = useArtImage(
    !comparing && project?.id && face.backing
      ? `/projects/${project.id}/faces/${side}/placement-preview?layer=backing&revision=${project.revision}`
      : undefined,
    face.backing?.drawing,
  )
  const [backingDims, setBackingDims] = useState<[number, number] | null>(null)
  useEffect(() => {
    setBackingDims(null)
  }, [backingPreviewUrl])
  const last = useRef({ project: project?.id, side, source: face.asset_id, rev })
  const draftMatches = last.current.project === project?.id && last.current.side === side &&
    last.current.source === face.asset_id && last.current.rev === rev
  const [previewRetry, setPreviewRetry] = useState(0)
  const [previewState, setPreviewState] = useState<{key: string; result?: BrushPreview; error?: string}>()
  const previewQueue = useRef(Promise.resolve())
  const [stale, setStale] = useState(false)
  const previewPath = rev && '/artwork/' + rev + '/edits'
  const wantPreview = Boolean(
    previewPath && draftMatches && app.page === '02' && !stale &&
    ((mode === 'subject' && strokes.length > 0) || (mode === 'fx' && (shrink !== 0 || decon !== 0)))
  )
  const previewBody = wantPreview
    ? JSON.stringify({
        strokes: mode === 'subject' ? strokes : [],
        remove_components: [],
        clear_dust: false,
        lock_strokes: mode === 'subject' && strokes.length > 0,
        shrink_px: mode === 'fx' ? shrink : 0,
        decontaminate: mode === 'fx' ? decon / 100 : 0,
        positive_xy: mode === 'subject' ? points.filter(p => p.type === 'positive').map(p => p.p) : [],
        negative_xy: mode === 'subject' ? points.filter(p => p.type === 'negative').map(p => p.p) : [],
      })
    : ''
  const previewKey = previewBody ? JSON.stringify([imageIdentity, previewPath, app.bootAttempt, previewRetry, previewBody]) : ''
  const brushPreview = previewKey && previewState?.key === previewKey ? previewState.result : undefined
  const previewError = previewKey && previewState?.key === previewKey ? previewState.error : undefined
  useEffect(() => {
    if (!previewKey || !previewPath) {
      setPreviewState(undefined)
      return
    }
    let active = true
    const delay = mode === 'fx' && strokes.length === 0 ? 140 : 0
    const timer = window.setTimeout(() => {
      previewQueue.current = previewQueue.current.then(async () => {
        if (!active) return
        try {
          const result = await api<BrushPreview>(previewPath + '/preview', JSON.parse(previewBody))
          if (active) setPreviewState({key: previewKey, result})
        } catch (err) {
          if (active) setPreviewState({key: previewKey, error: err instanceof Error ? err.message : String(err)})
        }
      })
    }, delay)
    return () => { active = false; window.clearTimeout(timer) }
  }, [previewKey, previewPath, previewBody, mode, strokes.length])
  const canZoom = Boolean(visibleUrl || url)
  const isDrawingMode = mode === 'subject' || mode === 'local'
  const zoom = useMatteZoom(canZoom, imageIdentity, !isDrawingMode || comparing)
  const brushCursorAllowed =
    mode === 'subject' &&
    (tool === 'restore' || tool === 'remove') &&
    !comparing &&
    !busy &&
    !stale &&
    !zoom.panning &&
    !(zoom.percent > 100 && zoom.spaceDown)
  const refreshImageRect = () => {
    const im = image.current
    imageRectRef.current = im ? im.getBoundingClientRect() : null
  }
  const updateBrushCursor = (p: Pixel | null) => {
    lastBrushPixelRef.current = p
    const g = brushCursorRef.current
    if (!g) return
    if (!p || !brushCursorAllowed) {
      if (brushVisibleRef.current || g.style.display !== 'none') {
        g.style.display = 'none'
        brushVisibleRef.current = false
      }
      return
    }
    const sx = String(p[0])
    const sy = String(p[1])
    brushRingRef.current?.setAttribute('cx', sx)
    brushRingRef.current?.setAttribute('cy', sy)
    brushCenterRef.current?.setAttribute('cx', sx)
    brushCenterRef.current?.setAttribute('cy', sy)
    brushCenterRef.current?.setAttribute('r', String(Math.max(1, localMetrics().unit * 1.4)))
    if (!brushVisibleRef.current || g.style.display === 'none') {
      g.style.display = ''
      brushVisibleRef.current = true
    }
  }
  useEffect(() => {
    if (!brushCursorAllowed) {
      const g = brushCursorRef.current
      if (g) g.style.display = 'none'
      brushVisibleRef.current = false
    }
  }, [brushCursorAllowed])
  const recentImages = useRef<{key:string; urls:string[]}>({key:'',urls:[]})
  const artFrames = visibleUrl ? Array.from(new Set([
    ...(recentImages.current.key === imageIdentity ? recentImages.current.urls : []), visibleUrl,
  ])).slice(-3) : []
  useLayoutEffect(() => {
    if (visibleUrl) recentImages.current = {key:imageIdentity,urls:artFrames}
  }, [visibleUrl, imageIdentity])
  const [dims, setDims] = useState([1, 1])
  useLayoutEffect(() => {
    imageRectRef.current = null
    if (brushVisibleRef.current && lastBrushPixelRef.current) {
      brushCenterRef.current?.setAttribute('r', String(Math.max(1, localMetrics().unit * 1.4)))
    }
  }, [zoom.style?.transform, visibleUrl, dims[0], dims[1], app.page])
  useEffect(() => {
    if (app.page !== '02') return
    const invalidate = () => { imageRectRef.current = null }
    const observer = new ResizeObserver(() => { refreshImageRect() })
    if (image.current) observer.observe(image.current)
    if (zoom.frame.current) observer.observe(zoom.frame.current)
    window.addEventListener('resize', invalidate)
    window.addEventListener('scroll', invalidate, true)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', invalidate)
      window.removeEventListener('scroll', invalidate, true)
    }
  }, [app.page, visibleUrl, dims[0], dims[1]])
  const shownBox = dragBox || local.box
  const visiblePoints = mode === 'local' ? local.guides : points
  const checkout =
    faceOptions.workingCopy?.source === face.asset_id
      ? faceOptions.workingCopy
      : undefined
  const expected = useRef<string | undefined>(undefined)
  useEffect(() => {
    const prev = last.current
    last.current = { project: project?.id, side, source: face.asset_id, rev }
    const sameSource =
      prev.project === project?.id &&
      prev.side === side &&
      prev.source === face.asset_id
    const isSelfEffect = Boolean(rev && selfEffectRevs.get(effectKey) === rev)
    if (isSelfEffect) selfEffectRevs.delete(effectKey)
    if (isSelfEffect && sameSource) {
      setDragBox(null)
      boxing.current = null
      drawing.current = null
      setLiveStroke(null)
      updateBrushCursor(null)
      setDraggingGuide(false)
      setShowSource(false)
      setStale(false)
      return
    }
    if (!sameSource || (prev.rev !== rev && rev !== expected.current)) {
      setUndoSteps([])
    }
    if (!sameSource) setRegionMode('delete')
    setLocal(blankLocal())
    setLocalTool('box')
    setDeleteRegions([])
    setLiveLasso(null)
    setRegionDeleteState(null)
    setRegionDeleteLoading(false)
    setDragBox(null)
    boxing.current = null
    drawing.current = null
    setLiveStroke(null)
    updateBrushCursor(null)
    setHoveredPoint(null)
    setHoveredDeleteIdx(null)
    setDraggingGuide(false)
    setShowSource(false)
    if (
      sameSource &&
      prev.rev !== rev &&
      rev !== expected.current &&
      (points.length || strokes.length || remove.length || clearDust || shrink || decon)
    ) {
      setStale(true)
      setBoxes([])
      return
    }
    setStale(false)
    setParts([])
    setRemove([])
    setDustInfo({ count: 0, pixels: 0 })
    setClearDust(false)
    setBoxes([])
    setMarks([])
    setFloatMode(false)
    setChooser(false)
    setShrink(0)
    setDecon(0)
  }, [project?.id, side, rev, face.asset_id])
  const faceDetection = useRef<{ key: string; request: Promise<Data> } | null>(null)
  useEffect(() => {
    if (!rev || !faceDetectorReady || app.page !== '02') return
    const key = JSON.stringify([app.bootAttempt, project?.id, side, rev])
    if (faceDetection.current?.key !== key) {
      faceDetection.current = {key, request: api('/artwork/' + rev + '/detect', { model: 'face' })}
    }
    let live = true
    faceDetection.current.request
      .then((r) => {
        if (live) setBoxes(r.boxes || [])
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [rev, faceDetectorReady, app.page, project?.id, side, app.bootAttempt])
  const syncedPaletteRev = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (!project || !rev) return
    if (project.palette?.colors && Object.keys(project.palette.colors).length > 0) return
    const syncKey = project.id + ':' + rev
    if (syncedPaletteRev.current === syncKey) return
    syncedPaletteRev.current = syncKey
    void choosePalette(rev, {}, project).catch(() => {})
  }, [project?.id, side, rev])
  async function resetArt() {
    if (!project || !face.asset_id) return
    const key = project.id + '/' + side
    const prevRev = rev
    clearAppliedFaceFx(key)
    clearBackingColor(project.id, side)
    setShowSource(false)
    const scope = operationScope.current
    const targetFace = faceScope.current
    const r = await api('/assets/' + face.asset_id + '/prepare', {})
    if (scope !== operationScope.current || !app.isActiveProject(project.id)) return
    await bind(r, undefined, true)
    if (targetFace !== faceScope.current || !app.isActiveProject(project.id)) return
    if (prevRev && r.id !== prevRev) {
      setUndoSteps((steps) => [...steps.slice(-31), { scope: imageIdentity, from: prevRev, to: r.id }])
    }
    setFaceOptions({
      effectBase: r.id,
      effectResult: r.id,
      edge: 'none',
      style: 'color',
      ...CLEAR_BACKING_DRAFT,
      workingCopy: undefined,
    }, key)
    if (face.backing) {
      await mutateProject(path + '/backing', { mode: 'none' }).catch(() => {})
      if (targetFace !== faceScope.current) return
    }
    setLocal(blankLocal())
    setDeleteRegions([])
    setMarks([])
    setRemove([])
    setParts([])
    setDustInfo({ count: 0, pixels: 0 })
    setClearDust(false)
    setFloatMode(false)
    setChooser(false)
    setShrink(0)
    setDecon(0)
    setStale(false)
    notify('已重置为原始立绘，可按 Ctrl+Z 撤销')
  }
  async function clearSlot(targetSide: Side) {
    if (!project) return
    const targetKey = project.id + '/' + targetSide
    const target = project.faces[targetSide] || {}
    const ultraActive = Boolean(settings.ultraLayers && caps?.ultra_layers?.supported)
    const ultraCap = Math.min(
      30000,
      Number(caps?.ultra_layers?.max_layers || caps?.ultra_layers?.max_capacity || 30000),
    )
    const canUltra = faceLimit(targetSide) === 3000 && Boolean(caps?.ultra_layers?.supported)
    const allowUltra = canUltra && Boolean(target.allow_ultra_layers || ultraActive)
    const targetMarks = (target.marks || []).reduce(
      (sum: number, mark: Data) => sum + Number(mark.layers || 0),
      0,
    )
    const physicalMax = Math.max(
      3,
      (allowUltra ? ultraCap : faceLimit(targetSide)) - (target.occupied_layers || 0) - targetMarks,
    )
    const rawBudget = Number(target.budget) || Math.min(2500, faceLimit(targetSide))
    const preservedBudget = Math.max(3, Math.min(Math.round(rawBudget), physicalMax))
    clearFaceEffects(targetKey)
    await mutateProject('/projects/' + project.id + '/faces/' + targetSide, {
      asset_id: null,
      allow_ultra_layers: allowUltra,
      occupied_layers: target.occupied_layers || 0,
      budget: preservedBudget,
      placement: target.placement,
    })
    if (!app.isActiveProject(project.id)) return
    clearAppliedFaceFx(targetKey)
    clearBackingColor(project.id, targetSide)
    setFaceOptions({
      effectBase: undefined,
      effectResult: undefined,
      edge: 'none',
      style: 'color',
      ...CLEAR_BACKING_DRAFT,
      workingCopy: undefined,
    }, targetKey)
    if (targetSide === side || activeFaceRef.current.side === targetSide) {
      setLocal(blankLocal())
      setDeleteRegions([])
      setMarks([])
      setUndoSteps([])
      setRemove([])
      setParts([])
      setDustInfo({ count: 0, pixels: 0 })
      setClearDust(false)
      setFloatMode(false)
      setChooser(false)
      setShrink(0)
      setDecon(0)
      setStale(false)
      setShowSource(false)
    }
    notify('已清空该槽位立绘')
  }
  async function bind(
    row: Data,
    working?: WorkingCopyChoice & { replace: boolean },
    skipBackingRefresh = false,
  ) {
    if (!project) return false
    clearAppliedFaceFx(effectKey)
    setShowSource(false)
    expected.current = row.id
    const changed = await mutateProject(path + '/artwork', {
      artwork_revision: row.id,
      ...(working && {
        working_copy: working.handle, expected_artwork: working.current, replace_current: working.replace,
      }),
    })
    if (!app.isActiveProject(project.id)) return false
    const latestFaces = changed?.faces ?? changed?.project?.faces
    if (working && latestFaces?.[side]?.artwork_revision !== row.id) return false
    setFaceOptions({
      effectBase: row.id,
      effectResult: row.id,
      edge: 'none',
      style: 'color',
      ...(working ? { workingCopy: undefined } : {}),
    }, effectKey)
    if (!skipBackingRefresh && face.backing) {
      const refresh = mutateProject(path + '/backing', face.backing.config)
      if (working) void refresh.catch(() => notify('已载入外部修改，底影刷新失败'))
      else await refresh.catch((err) => notify('立绘已更新，底影刷新失败：' + (err instanceof Error ? err.message : String(err))))
    }
    return true
  }
  async function applyMatteRevision(row: Data) {
    if (!rev || row.id === rev) return
    const hadEdge = hasActiveEdgeFx
    const ok = await bind(row)
    if (!ok) return
    setUndoSteps(steps => [...steps.slice(-31), {scope: imageIdentity, from: rev, to: row.id}])
    if (hadEdge) {
      notify('原收边消融已随此次编辑合并并重置，可按 Ctrl+Z 撤销')
    }
  }
  async function restoreCleanEdgeBase() {
    if (!effectBase || effectBase === rev) return
    const ok = await bind({ id: effectBase })
    if (ok) notify('已关闭收边消融并还原至干净底图')
  }
  const lastUndo = undoSteps.at(-1)
  const canUndoApplied = !!rev && lastUndo?.to === rev && lastUndo.scope === imageIdentity
  const regionDeleteKey =
    app.page === '02' && mode === 'local' && regionMode === 'delete' && rev && draftMatches && !stale && deleteRegions.length > 0
      ? JSON.stringify([imageIdentity, app.bootAttempt, rev, deleteRegions])
      : ''
  const activeRegionDeletePreview =
    regionDeleteKey && regionDeleteState?.key === regionDeleteKey
      ? regionDeleteState.preview
      : null
  useEffect(() => {
    if (!regionDeleteKey || !rev) {
      setRegionDeleteState(null)
      setRegionDeleteLoading(false)
      return
    }
    let cancelled = false
    const reqKey = regionDeleteKey
    const reqScope = operationScope.current
    setRegionDeleteLoading(true)
    void api<RegionDeletePreview>('/artwork/' + rev + '/region-delete/preview', {
      regions: deleteRegions,
    })
      .then((res) => {
        if (cancelled || reqScope !== operationScope.current) return
        setRegionDeleteState({ key: reqKey, preview: res })
      })
      .catch((err) => {
        if (cancelled || reqScope !== operationScope.current) return
        setRegionDeleteState(null)
        const is422 = err instanceof ApiError && err.status === 422
        const detail = err instanceof Error ? err.message.trim() : String(err || '').trim()
        if (is422) {
          setDeleteRegions((prev) => (prev.length > 0 ? prev.slice(0, -1) : prev))
          const isAreaInvalid = /面积|没有覆盖任何像素|不共线|两个对角点|像素内/.test(detail)
          if (detail) {
            notify(isAreaInvalid ? `${detail}，已自动撤销该区域` : `${detail}（已撤销刚画的区域）`)
          } else {
            notify('刚画的选区面积无效，已自动撤销该区域')
          }
          return
        }
        notify('圈选预览失败：' + (detail || String(err)))
      })
      .finally(() => {
        if (!cancelled) setRegionDeleteLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [regionDeleteKey, rev, deleteRegions, regionDeleteNonce])
  const hasLocalDraft = mode === 'local' && (!!local.box || deleteRegions.length > 0)
  const hasNonComponentDraft = Boolean(hasLocalDraft || marks.length || shrink || decon)
  const hasDraft = hasNonComponentDraft || Boolean(remove.length || clearDust)
  const canUndoLocal = Boolean(hasLocalDraft || marks.length || shrink || decon)
  function protectDraft() {
    if (!hasDraft) return false
    notify(hasLocalDraft
      ? '选区还未应用。请先处理选区，或按 Esc 清空。'
      : '请先应用或清空当前画笔、碎点和边缘调整。')
    return true
  }
  function triggerUndo() {
    setShowSource(false)
    if (mode === 'local' && regionMode === 'delete' && deleteRegions.length > 0) {
      setDeleteRegions((prev) => prev.slice(0, -1))
      setRegionDeleteState(null)
      return
    }
    if (hasLocalDraft) {
      if (local.guides.length) setLocal({ ...local, guides: local.guides.slice(0, -1) })
      else { setLocal(blankLocal()); setLocalTool('box') }
      return
    }
    if (marks.length) {
      setMarks(marks.slice(0, -1))
      return
    }
    if (shrink !== 0 || decon !== 0) {
      setShrink(0)
      setDecon(0)
      return
    }
    if (!canUndoApplied) return
    void run(async () => {
      const step = undoSteps.at(-1)
      if (!step) return
      const ok = await bind({ id: step.from })
      if (!ok) return
      setUndoSteps(steps => steps.slice(0, -1))
      notify('已撤销上一步抠图修改')
    }, '正在撤销上一步…', 'edit')
  }
  async function choosePalette(
    art: string,
    overrides: Data = {},
    currentProject = project,
    resetAll = false,
  ) {
    if (!currentProject) return
    const keep: Data = {}
    if (!resetAll) {
      Object.entries(currentProject.palette?.colors || {}).forEach(([key, color]) => {
        if ((color as Data).source === 'manual') keep[key] = (color as Data).hex
      })
    }
    const oldAccent = currentProject.palette?.colors?.accent?.hex?.toUpperCase()
    const body = {
      artwork_revision: art,
      environment_asset: null,
      overrides: resetAll ? {} : { ...keep, ...overrides },
    }
    const updated = await mutateProject('/projects/' + currentProject.id + '/palette', body)
    if (!app.isActiveProject(currentProject.id)) return
    const latestProject = updated?.faces ? updated : updated?.project
    const newAccent = latestProject?.palette?.colors?.accent?.hex?.toUpperCase()
    if (latestProject && newAccent && newAccent !== oldAccent) {
      for (const [faceSide, faceData] of Object.entries(latestProject.faces || {}) as [string, Data][]) {
        const cfg = faceData?.backing?.config
        if (cfg && cfg.mode === 'outline' && cfg.outline_color === 'accent') {
          if (!app.isActiveProject(currentProject.id)) break
          await mutateProject(`/projects/${currentProject.id}/faces/${faceSide}/backing`, cfg).catch(() => {})
        }
      }
    }
  }
  async function importArt(source: File | string, targetSide: typeof side = side) {
    const originProjectId = project?.id ?? null
    const originBootAttempt = app.bootAttempt
    const originFaceScope = targetSide === side ? faceScope.current : null
    const scopeChanged = () => {
      if (faceScope.current === null) return true
      if (originFaceScope !== null) return faceScope.current !== originFaceScope
      return (
        activeFaceRef.current.projectId !== originProjectId ||
        activeFaceRef.current.side !== targetSide ||
        activeFaceRef.current.page !== '02' ||
        activeFaceRef.current.bootAttempt !== originBootAttempt
      )
    }
    const prepared = await prepareArtwork(source)
    if (!prepared || scopeChanged()) return
    const { assetId, artwork: r, size } = prepared
    const current = await app.ensureProject()
    if (
      !app.isActiveProject(current.id) ||
      faceScope.current === null ||
      activeFaceRef.current.page !== '02' ||
      activeFaceRef.current.side !== targetSide ||
      activeFaceRef.current.bootAttempt !== originBootAttempt ||
      (originProjectId !== null && activeFaceRef.current.projectId !== originProjectId)
    ) return
    const targetFace = current.faces[targetSide],
      facePath = '/projects/' + current.id + '/faces/' + targetSide,
      targetKey = current.id + '/' + targetSide
    let placement = targetFace.placement
    if (
      !targetFace.asset_id &&
      placement?.width === 1 &&
      placement.center_x === 0.5 &&
      placement.center_y === 0.5 &&
      !placement.rotation_deg &&
      !placement.flip_x
    ) {
      placement = {
        ...placement,
        width: fitArtworkWidth(targetSide, size),
      }
    }
    const faceMarks = (targetFace.marks || []).reduce(
      (sum: number, mark: Data) => sum + Number(mark.layers || 0),
      0,
    )
    const ultraActive = Boolean(settings.ultraLayers && caps?.ultra_layers?.supported)
    const ultraCap = Math.min(
      30000,
      Number(caps?.ultra_layers?.max_layers || caps?.ultra_layers?.max_capacity || 30000),
    )
    const canUltra = faceLimit(targetSide) === 3000 && Boolean(caps?.ultra_layers?.supported)
    const allowUltra = canUltra && Boolean(ultraActive || targetFace.allow_ultra_layers)
    const effectiveSafeLimit = allowUltra ? 3000 : settings.safeLimit
    const max = allowUltra
      ? ultraCap - (targetFace.occupied_layers || 0) - faceMarks
      : Math.min(
          faceLimit(targetSide) - (targetFace.occupied_layers || 0) - faceMarks,
          effectiveSafeLimit,
          caps?.modes?.quality?.max_capacity || 2500,
        )
    if (max < 3) throw Error('当前车面不足 3 层，请先空出一些车面预算')
    clearAppliedFaceFx(targetKey)
    clearBackingColor(current.id, targetSide)
    await mutateProject(facePath, {
      asset_id: assetId,
      allow_ultra_layers: allowUltra,
      occupied_layers: targetFace.occupied_layers || 0,
      budget: initialFaceBudget(targetSide, targetFace, max),
      placement,
    })
    if (!app.isActiveProject(current.id)) return
    syncedPaletteRev.current = current.id + ':' + r.id
    if (targetSide === side || activeFaceRef.current.side === targetSide) {
      expected.current = r.id
    }
    const updatedProject = await mutateProject(facePath + '/artwork', { artwork_revision: r.id })
    if (!app.isActiveProject(current.id)) return
    if (targetSide === side || activeFaceRef.current.side === targetSide) {
      setLocal(blankLocal())
      setDeleteRegions([])
      setMarks([])
      setUndoSteps([])
      setRemove([])
      setParts([])
      setDustInfo({ count: 0, pixels: 0 })
      setClearDust(false)
      setFloatMode(false)
      setChooser(false)
      setShrink(0)
      setDecon(0)
      setStale(false)
      setShowSource(false)
    }
    setFaceOptions({
      effectBase: r.id,
      effectResult: r.id,
      edge: 'none',
      style: 'color',
      ...CLEAR_BACKING_DRAFT,
      workingCopy: undefined,
    }, targetKey)
    const latestProj = updatedProject?.faces ? updatedProject : (updatedProject?.project ?? current)
    const hasPalette = Boolean(latestProj.palette?.colors && Object.keys(latestProj.palette.colors).length > 0)
    if (!hasPalette) {
      await choosePalette(r.id, {}, latestProj)
      if (!app.isActiveProject(current.id)) return
      notify('立绘和五色卡已载入')
    } else {
      notify('立绘已载入（已保留当前五色配比，可按需重提色）')
    }
  }
  async function pickAndImportArt(targetSide: typeof side = side) {
    if (busy || pickingFileRef.current) return
    if (protectDraft()) return
    pickingFileRef.current = true
    let chosenPath: string | null = null
    try {
      chosenPath = await pickFile('image')
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e))
      return
    } finally {
      pickingFileRef.current = false
    }
    if (!chosenPath) return
    if (targetSide !== side) {
      activeFaceRef.current.side = targetSide
      setSide(targetSide)
    }
    await run(() => importArt(chosenPath!, targetSide), '正在载入立绘与提取五色…', 'io')
  }
  function dropIntoFace(file: File, targetSide: typeof side = side) {
    if (busy) return
    if (protectDraft()) return
    if (targetSide !== side) {
      activeFaceRef.current.side = targetSide
      setSide(targetSide)
    }
    void run(() => importArt(file, targetSide), '正在载入立绘与提取五色…', 'io')
  }
  async function loadComponents() {
    const scope = operationScope.current
    const r = await api('/artwork/' + rev + '/components')
    if (scope !== operationScope.current) return
    const sorted = (r.components as Data[])
      .slice()
      .sort((a, b) => b.area_px - a.area_px)
    const dustCount = Math.max(0, Number(r.dust_count || 0))
    const dustPixels = Math.max(0, Number(r.dust_pixels || 0))
    setParts(sorted)
    setDustInfo({ count: dustCount, pixels: dustPixels })
    setClearDust(dustCount > 0)
    setFloatMode(true)
    setChooser(false)
    const threshold = sorted.length > 0 ? Math.max(16, sorted[0].area_px * 0.01) : 16
    setRemove(
      sorted
        .filter((p, i) => i > 0 && p.area_px < threshold)
        .map((p) => p.id),
    )
  }
  async function rebaseDraft() {
    const scope = operationScope.current
    if (remove.length || clearDust) {
      const result = await api('/artwork/' + rev + '/components')
      if (scope !== operationScope.current) return
      const kept = parts.filter((p) => remove.includes(p.id))
      const next = result.components as Data[]
      setRemove(
        next
          .filter((n) =>
            kept.some(
              (k) =>
                n.area_px === k.area_px &&
                String(n.bbox_xywh) === String(k.bbox_xywh),
            ),
          )
          .map((n) => n.id),
      )
      setParts(next)
      const dustCount = Math.max(0, Number(result.dust_count || 0))
      const dustPixels = Math.max(0, Number(result.dust_pixels || 0))
      setDustInfo({ count: dustCount, pixels: dustPixels })
      if (dustCount === 0) setClearDust(false)
      setChooser(next.length > 1)
    }
    setStale(false)
  }
  async function applyComponentsClean() {
    if (!rev || (remove.length === 0 && !clearDust)) return
    setShowSource(false)
    const scope = operationScope.current
    const r = await api('/artwork/' + rev + '/edits', {
      remove_components: remove,
      clear_dust: clearDust,
      shrink_px: 0,
      decontaminate: 0,
    })
    if (scope !== operationScope.current) return
    await applyMatteRevision(r)
    notify('已清除选中碎点与边缘微尘')
  }
  async function edits() {
    if (!rev) return
    setShowSource(false)
    const scope = operationScope.current
    if (mode === 'fx' && (shrink !== 0 || decon !== 0)) {
      if (brushPreview && previewPath && !liveStroke) {
        let result: Data
        try {
          result = await api(previewPath + '/apply-preview', { token: brushPreview.token })
        } catch (err) {
          if (scope === operationScope.current) setPreviewRetry(n => n + 1)
          throw err
        }
        if (scope !== operationScope.current) return
        await applyMatteRevision(result)
        notify('已保存边缘清理修订')
        return
      }
      const r = await api('/artwork/' + rev + '/edits', {
        remove_components: [],
        clear_dust: false,
        shrink_px: shrink,
        decontaminate: decon / 100,
      })
      if (scope !== operationScope.current) return
      await applyMatteRevision(r)
      notify('已保存边缘清理修订')
      return
    }
    if (strokes.length) {
      if (!brushPreview || !previewPath || liveStroke) return
      let result: Data
      try {
        result = await api(previewPath + '/apply-preview', {token: brushPreview.token})
      } catch (err) {
        if (scope === operationScope.current) setPreviewRetry(n => n + 1)
        throw err
      }
      if (scope !== operationScope.current) return
      await applyMatteRevision(result)
      notify('已保存预处理修订')
      return
    }
    const guideMarks = points.filter(
      (p) => p.type === 'positive' || p.type === 'negative',
    )
    if (!guideMarks.length) return
    if (!guideMarks.some(mark => mark.type === 'positive')) {
      notify('请先在要保留的人物或物件上点一个前景点')
      return
    }
    const r = await api('/artwork/' + rev + '/refine', {
      positive_xy: guideMarks.filter((p) => p.type === 'positive').map((p) => p.p),
      negative_xy: guideMarks.filter((p) => p.type === 'negative').map((p) => p.p),
    })
    if (scope !== operationScope.current) return
    await applyMatteRevision(r.artwork)
    notify('已保存预处理修订')
  }
  async function external() {
    const scope = operationScope.current
    if (!scope || !rev) return
    if (checkout) {
      let result: Data
      try {
        result = await api(path + '/artwork/working/' + checkout.id, {})
      } catch (err) {
        if (scope !== operationScope.current) return
        const msg = err instanceof Error ? err.message : String(err)
        const shouldReset =
          (err instanceof ApiError && [400, 404, 410, 422].includes(err.status)) ||
          /不存在|失效|过期|尺寸|deleted|missing|not found/i.test(msg)
        if (shouldReset) {
          setFaceOptions({ workingCopy: undefined }, effectKey)
          notify(`外部副本已失效或无法回读（${msg}），已重置按钮，可重新点击「PS 精修」导出`)
          return
        }
        throw err
      }
      if (scope !== operationScope.current || result.current !== rev) return
      if (result.status === 'unchanged') {
        notify('外部副本没有新修改，已保留当前稿（右键「载入 PS」可放弃副本重导）')
        return
      }
      const conflict = result.status === 'conflict'
      const choice = {scope, handle: checkout.id, current: result.current, candidate: result.candidate, conflict}
      if (conflict || marks.length || remove.length || clearDust || shrink || decon || local.box || deleteRegions.length) {
        setWorkingChoice(choice)
      } else await loadExternal(choice, false)
      return
    }
    const w = await api('/artwork/' + rev + '/working-copy', {})
    if (scope !== operationScope.current) return
    setFaceOptions({ workingCopy: { ...w, source: face.asset_id } }, effectKey)
    try {
      const editor = isTauriEnv ? await workingCopyEditor() : null
      if (scope !== operationScope.current) return
      if (editor) {
        await launchWorkingCopy(editor, w.id)
      } else {
        await navigator.clipboard.writeText(w.path)
        notify('已复制 PNG 编辑原图路径')
      }
    } catch (err) {
      setFaceOptions({ workingCopy: undefined }, effectKey)
      throw err
    }
  }
  async function loadExternal(choice: WorkingCopyChoice, replace: boolean) {
    if (choice.scope !== operationScope.current || choice.current !== rev) return
    if (await bind({id: choice.candidate}, {...choice, replace})) {
      setFaceOptions({ workingCopy: undefined }, effectKey)
      setUndoSteps(steps => [...steps.slice(-31), {scope: imageIdentity, from: choice.current, to: choice.candidate}])
      notify('已载入外部修改，可撤销回载入前的画面')
    }
  }
  async function applyRegionDelete(applyMode: 'inside' | 'expanded') {
    if (!rev || !activeRegionDeletePreview) return
    setShowSource(false)
    const scope = operationScope.current
    const targetFace = faceScope.current
    const cid = activeRegionDeletePreview.candidate_id
    try {
      const r = await api('/artwork/' + rev + '/region-delete/apply', {
        candidate_id: cid,
        mode: applyMode,
      })
      if (scope !== operationScope.current) return
      await applyMatteRevision(r)
      if (targetFace !== faceScope.current) return
      setDeleteRegions([])
      setLiveLasso(null)
      setRegionDeleteState(null)
      notify(applyMode === 'expanded' ? '已连同高亮残影一起清除' : '已删除圈内区域')
    } catch (err) {
      if (scope !== operationScope.current) return
      const msg = err instanceof Error ? err.message : String(err)
      if (msg.includes('409') || msg.includes('过期') || msg.includes('失效') || msg.includes('替代')) {
        setRegionDeleteState(null)
        setRegionDeleteNonce((n) => n + 1)
        notify('当前圈选预览已失效，正在重新计算预览…')
        return
      }
      throw err
    }
  }
  async function refineLocal() {
    if (!rev || !local.box) return
    setShowSource(false)
    const scope = operationScope.current
    const result = await api('/artwork/' + rev + '/refine', {
      roi_xyxy: local.box, roi_mode: regionMode,
      positive_xy: local.guides.filter(p => p.type === 'positive').map(p => p.p),
      negative_xy: local.guides.filter(p => p.type === 'negative').map(p => p.p),
    })
    if (scope !== operationScope.current) return
    if (result.stats?.changed_pixels === 0) {
      notify('框内画面没有变化，可调整选框或提示点再试')
      return
    }
    await applyMatteRevision(result.artwork)
    notify('已更新框内区域，可撤销这次精修')
  }
  function coord(e: React.PointerEvent): Pixel {
    const im = image.current!
    let r = imageRectRef.current
    if (!r || !r.width || !r.height) {
      r = im.getBoundingClientRect()
      imageRectRef.current = r
    }
    return [
      Math.min(
        dims[0] - 1,
        Math.max(0, Math.floor(((e.clientX - r.left) / r.width) * dims[0])),
      ),
      Math.min(
        dims[1] - 1,
        Math.max(0, Math.floor(((e.clientY - r.top) / r.height) * dims[1])),
      ),
    ]
  }
  function bounds(a: Pixel, b: Pixel): Rect {
    return [Math.min(a[0],b[0]), Math.min(a[1],b[1]), Math.max(a[0],b[0])+1, Math.max(a[1],b[1])+1]
  }
  function localMetrics() {
    const r = (imageRectRef.current && imageRectRef.current.width > 0 ? imageRectRef.current : null) ?? image.current?.getBoundingClientRect()
    const unit = r && r.width > 16 && dims[0] > 1
      ? dims[0] / r.width
      : Math.max(dims[0], dims[1], 400) / (900 * Math.max(0.25, zoom.percent / 100))
    return {
      handleHit: Math.max(3, 9.0 * unit),
      edgeHit: Math.max(3, 8.0 * unit),
      pointHit: Math.max(4, 9.5 * unit),
      handleDraw: Math.max(1.5, 3.0 * unit),
      pointDraw: Math.max(2.0, 3.6 * unit),
      unit,
    }
  }
  function hitGuideIndex(p: Pixel, list: Guide[]): number {
    const { pointHit } = localMetrics()
    for (let i = list.length - 1; i >= 0; i--) {
      const g = list[i].p
      if (Math.hypot(p[0] - g[0], p[1] - g[1]) <= pointHit) return i
    }
    return -1
  }
  function hitLocalTarget(p: Pixel, box: Rect):
    | { kind: 'point'; index: number }
    | { kind: 'handle'; handle: ResizeHandle }
    | { kind: 'inside' }
    | { kind: 'outside' } {
    const { handleHit, edgeHit } = localMetrics()
    const ptIdx = hitGuideIndex(p, local.guides)
    if (ptIdx >= 0) return { kind: 'point', index: ptIdx }
    const [x0, y0, x1, y1] = box
    const corners: ['nw' | 'ne' | 'sw' | 'se', number, number][] = [
      ['nw', x0, y0], ['ne', x1, y0], ['sw', x0, y1], ['se', x1, y1],
    ]
    for (const [handle, cx, cy] of corners) {
      if (Math.hypot(p[0] - cx, p[1] - cy) <= handleHit) return { kind: 'handle', handle }
    }
    const nearLeft = Math.abs(p[0] - x0) <= edgeHit && p[1] >= y0 - edgeHit && p[1] <= y1 + edgeHit
    const nearRight = Math.abs(p[0] - x1) <= edgeHit && p[1] >= y0 - edgeHit && p[1] <= y1 + edgeHit
    const nearTop = Math.abs(p[1] - y0) <= edgeHit && p[0] >= x0 - edgeHit && p[0] <= x1 + edgeHit
    const nearBottom = Math.abs(p[1] - y1) <= edgeHit && p[0] >= x0 - edgeHit && p[0] <= x1 + edgeHit
    if (nearLeft) return { kind: 'handle', handle: 'w' }
    if (nearRight) return { kind: 'handle', handle: 'e' }
    if (nearTop) return { kind: 'handle', handle: 'n' }
    if (nearBottom) return { kind: 'handle', handle: 's' }
    if (p[0] >= x0 && p[0] <= x1 && p[1] >= y0 && p[1] <= y1) return { kind: 'inside' }
    return { kind: 'outside' }
  }
  function handleCursorFor(handle: ResizeHandle): string {
    if (handle === 'nw' || handle === 'se') return 'nwse-resize'
    if (handle === 'ne' || handle === 'sw') return 'nesw-resize'
    if (handle === 'n' || handle === 's') return 'ns-resize'
    return 'ew-resize'
  }
  function down(e: React.PointerEvent<SVGSVGElement>) {
    refreshImageRect()
    if (e.button === 2) {
      rightPanOrigin.current = [e.clientX, e.clientY]
      rightPanMoved.current = false
    }
    if (zoom.startPan(e)) return
    if (comparing || (mode !== 'subject' && mode !== 'local') || busy || stale || !image.current ||
        !image.current.complete || (displayRev && !isArtImageReady('/artwork/' + displayRev + '/image')) ||
        !e.isPrimary || e.button !== 0 || drawing.current || boxing.current) return
    const p = coord(e)
    if (mode === 'local') {
      if (regionMode === 'delete') {
        if (deleteRegions.length >= 8) {
          notify('单次最多圈选 8 处区域，请先应用或按 Ctrl+Z 撤销上一个')
          return
        }
        if (deleteShape === 'lasso') {
          boxing.current = { kind: 'lasso', pointer: e.pointerId, points: [p] }
          setLiveLasso([p])
          e.currentTarget.setPointerCapture(e.pointerId)
        } else {
          boxing.current = { kind: 'delete_rect', pointer: e.pointerId, start: p }
          setDragBox(bounds(p, p))
          e.currentTarget.setPointerCapture(e.pointerId)
        }
        return
      }
      if (local.box) {
        const hit = hitLocalTarget(p, local.box)
        if (hit.kind === 'point') {
          boxing.current = {
            kind: 'guide',
            pointer: e.pointerId,
            scope: 'local',
            index: hit.index,
            origin: local.guides[hit.index].p,
            startClient: [e.clientX, e.clientY],
            moved: false,
          }
          setDraggingGuide(true)
          e.currentTarget.setPointerCapture(e.pointerId)
          return
        }
        if (hit.kind === 'handle') {
          boxing.current = { kind: 'resize', pointer: e.pointerId, handle: hit.handle, origin: local.box }
          setDragBox(local.box)
          e.currentTarget.setPointerCapture(e.pointerId)
          return
        }
        if (hit.kind === 'inside') {
          if (localTool === 'box') {
            boxing.current = { kind: 'move', pointer: e.pointerId, start: p, origin: local.box }
            setDragBox(local.box)
            e.currentTarget.setPointerCapture(e.pointerId)
            return
          }
          const placedType: Guide['type'] =
            e.altKey && regionMode !== 'color'
              ? (localTool === 'positive' ? 'negative' : 'positive')
              : localTool
          setLocal({ ...local, guides: [...local.guides, { p, type: placedType }] })
          return
        }
      }
      // Outside existing box or no box yet -> require >= 4px drag before replacing existing box & guides!
      boxing.current = {
        kind: 'draw',
        pointer: e.pointerId,
        start: p,
        startClient: [e.clientX, e.clientY],
        moved: !local.box,
      }
      if (!local.box) setDragBox(bounds(p, p))
      e.currentTarget.setPointerCapture(e.pointerId)
      return
    }
    if (tool === 'positive' || tool === 'negative') {
      const hitIdx = hitGuideIndex(p, points)
      if (hitIdx >= 0) {
        boxing.current = {
          kind: 'guide',
          pointer: e.pointerId,
          scope: 'subject',
          index: hitIdx,
          origin: points[hitIdx].p,
          startClient: [e.clientX, e.clientY],
          moved: false,
        }
        setDraggingGuide(true)
        e.currentTarget.setPointerCapture(e.pointerId)
        return
      }
      setMarks((v) => [...v, { p, type: tool }])
      return
    }
    if (strokeMode === 'structured' && structuredStrokeCount >= MAX_STRUCTURED_STROKES) {
      notify(`沿边扩选单次最多 ${MAX_STRUCTURED_STROKES} 笔，请先点击「应用修改」保存后再继续`)
      return
    }
    const stroke: BrushStroke = { action: tool === 'restore' ? 'restore' : 'remove', points: [p], radius, mode: strokeMode }
    drawing.current = {pointer:e.pointerId, stroke}
    e.currentTarget.setPointerCapture(e.pointerId)
    setLiveStroke(stroke)
  }
  function computeBoxTransform(
    op: Extract<NonNullable<typeof boxing.current>, { kind: 'draw' | 'resize' | 'move' | 'delete_rect' }>,
    p: Pixel,
  ): Rect {
    if (op.kind === 'draw' || op.kind === 'delete_rect') return bounds(op.start, p)
    const [ox0, oy0, ox1, oy1] = op.origin
    if (op.kind === 'move') {
      const bw = ox1 - ox0
      const bh = oy1 - oy0
      const nx0 = Math.max(0, Math.min(dims[0] - bw, ox0 + (p[0] - op.start[0])))
      const ny0 = Math.max(0, Math.min(dims[1] - bh, oy0 + (p[1] - op.start[1])))
      return [Math.round(nx0), Math.round(ny0), Math.round(nx0 + bw), Math.round(ny0 + bh)]
    }
    let x0 = ox0, y0 = oy0, x1 = ox1 - 1, y1 = oy1 - 1
    if (op.handle.includes('w')) x0 = p[0]
    if (op.handle.includes('e')) x1 = p[0]
    if (op.handle.includes('n')) y0 = p[1]
    if (op.handle.includes('s')) y1 = p[1]
    return bounds([x0, y0], [x1, y1])
  }
  function onSvgContextMenu(e: React.MouseEvent<SVGSVGElement>) {
    const zoomed = zoom.percent > 100
    if (zoomed) e.preventDefault()
    if (comparing || busy || stale || rightPanMoved.current || !image.current?.complete) return
    const p = coord(e as unknown as React.PointerEvent)
    if (mode === 'local' && regionMode === 'delete' && deleteRegions.length > 0) {
      for (let i = deleteRegions.length - 1; i >= 0; i--) {
        if (pointInDeleteRegion(p, deleteRegions[i])) {
          e.preventDefault()
          setDeleteRegions((prev) => prev.filter((_, idx) => idx !== i))
          setRegionDeleteState(null)
          setHoveredDeleteIdx(null)
          return
        }
      }
    }
    if (mode === 'local' && regionMode !== 'delete' && local.guides.length > 0) {
      const hitIdx = hitGuideIndex(p, local.guides)
      if (hitIdx >= 0) {
        e.preventDefault()
        setLocal((prev) => ({ ...prev, guides: prev.guides.filter((_, idx) => idx !== hitIdx) }))
        setHoveredPoint(null)
        return
      }
    }
    if (mode === 'subject' && points.length > 0) {
      const hitIdx = hitGuideIndex(p, points)
      if (hitIdx >= 0) {
        e.preventDefault()
        const target = points[hitIdx]
        setMarks((prev) => prev.filter((m) => m !== target))
        setHoveredPoint(null)
      }
    }
  }
  function move(e: React.PointerEvent) {
    if (rightPanOrigin.current) {
      if (Math.hypot(e.clientX - rightPanOrigin.current[0], e.clientY - rightPanOrigin.current[1]) >= 4) {
        rightPanMoved.current = true
      }
    }
    if (image.current?.complete) {
      updateBrushCursor(coord(e))
    }
    if (zoom.movePan(e)) return
    if (boxing.current?.pointer === e.pointerId) {
      const op = boxing.current
      if (op.kind === 'lasso') {
        const p = coord(e)
        const pts = op.points
        const prev = pts[pts.length - 1]
        if (Math.hypot(p[0] - prev[0], p[1] - prev[1]) >= 2) {
          pts.push(p)
          setLiveLasso([...pts])
        }
        return
      }
      if (op.kind === 'guide') {
        if (!op.moved && Math.hypot(e.clientX - op.startClient[0], e.clientY - op.startClient[1]) >= 4) {
          op.moved = true
        }
        if (op.moved) {
          const raw = coord(e)
          if (op.scope === 'local' && local.box) {
            const clamped: Pixel = [
              Math.max(local.box[0], Math.min(local.box[2] - 1, raw[0])),
              Math.max(local.box[1], Math.min(local.box[3] - 1, raw[1])),
            ]
            setLocal((prev) => ({
              ...prev,
              guides: prev.guides.map((g, idx) => (idx === op.index ? { ...g, p: clamped } : g)),
            }))
          } else if (op.scope === 'subject') {
            let guideCounter = -1
            setMarks((prev) =>
              prev.map((m) => {
                if ('p' in m) {
                  guideCounter += 1
                  if (guideCounter === op.index) return { ...m, p: raw }
                }
                return m
              }),
            )
          }
        }
        return
      }
      if (op.kind === 'draw' && !op.moved) {
        if (Math.hypot(e.clientX - op.startClient[0], e.clientY - op.startClient[1]) < 4) return
        op.moved = true
      }
      setDragBox(computeBoxTransform(op, coord(e)))
      return
    }
    if (!drawing.current && image.current?.complete) {
      const p = coord(e)
      if (mode === 'local' && regionMode === 'delete') {
        let hitDel: number | null = null
        for (let i = deleteRegions.length - 1; i >= 0; i--) {
          if (pointInDeleteRegion(p, deleteRegions[i])) { hitDel = i; break }
        }
        if (hitDel !== hoveredDeleteIdx) setHoveredDeleteIdx(hitDel)
        if (hoveredPoint !== null) setHoveredPoint(null)
      } else if (mode === 'local' && regionMode !== 'delete' && local.box) {
        if (hoveredDeleteIdx !== null) setHoveredDeleteIdx(null)
        const hit = hitLocalTarget(p, local.box)
        const nextPt = hit.kind === 'point' ? hit.index : null
        if (nextPt !== hoveredPoint) setHoveredPoint(nextPt)
        const next =
          hit.kind === 'point'
            ? 'grab'
            : hit.kind === 'handle'
              ? handleCursorFor(hit.handle)
              : hit.kind === 'inside' && localTool === 'box'
                ? 'move'
                : 'crosshair'
        if (next !== localCursor) setLocalCursor(next)
      } else if (mode === 'subject' && (tool === 'positive' || tool === 'negative')) {
        if (hoveredDeleteIdx !== null) setHoveredDeleteIdx(null)
        const hitIdx = hitGuideIndex(p, points)
        const nextPt = hitIdx >= 0 ? hitIdx : null
        if (nextPt !== hoveredPoint) setHoveredPoint(nextPt)
      } else {
        if (hoveredPoint !== null) setHoveredPoint(null)
        if (hoveredDeleteIdx !== null) setHoveredDeleteIdx(null)
      }
    }
    if (drawing.current?.pointer !== e.pointerId) return
    const pts = drawing.current.stroke.points
    const p = coord(e), prev = pts[pts.length - 1]
    if (p[0] === prev[0] && p[1] === prev[1]) return
    pts.push(p)
    setLiveStroke({...drawing.current.stroke})
  }
  function finish(e: React.PointerEvent, cancel = false) {
    zoom.endPan(e)
    if (e.button === 2) rightPanOrigin.current = null
    if (boxing.current?.pointer === e.pointerId) {
      const op = boxing.current
      boxing.current = null
      if (op.kind === 'guide') {
        setDraggingGuide(false)
        if (cancel) {
          if (op.scope === 'local') {
            setLocal((prev) => ({
              ...prev,
              guides: prev.guides.map((g, idx) => (idx === op.index ? { ...g, p: op.origin } : g)),
            }))
          } else {
            let guideCounter = -1
            setMarks((prev) =>
              prev.map((m) => {
                if ('p' in m) {
                  guideCounter += 1
                  if (guideCounter === op.index) return { ...m, p: op.origin }
                }
                return m
              }),
            )
          }
        } else if (!op.moved) {
          // Clean click without drag removes the highlighted guide point (preserves muscle memory)
          if (op.scope === 'local') {
            setLocal((prev) => ({ ...prev, guides: prev.guides.filter((_, idx) => idx !== op.index) }))
          } else {
            let guideCounter = -1
            setMarks((prev) =>
              prev.filter((m) => {
                if ('p' in m) {
                  guideCounter += 1
                  return guideCounter !== op.index
                }
                return true
              }),
            )
          }
          setHoveredPoint(null)
        }
      } else if (op.kind === 'lasso') {
        const pts = downsampleLasso(op.points, 256)
        setLiveLasso(null)
        if (!cancel) {
          if (pts.length < 3 || !hasNonCollinearArea(pts)) notify('请沿需要删除的区域画出一个闭合圈')
          else {
            setRegionDeleteState(null)
            setDeleteRegions((prev) => [...prev, { kind: 'lasso', points: pts }])
          }
        }
      } else {
        const box = computeBoxTransform(op, coord(e))
        setDragBox(null)
        if (!cancel) {
          if (op.kind === 'delete_rect') {
            if (box[2] - box[0] <= 2 || box[3] - box[1] <= 2) {
              if (deleteRegions.length === 0) notify('请拖出要删除的区域')
            } else {
              const rx1 = Math.max(box[0], Math.min(dims[0] - 1, box[2] - 1))
              const ry1 = Math.max(box[1], Math.min(dims[1] - 1, box[3] - 1))
              setRegionDeleteState(null)
              setDeleteRegions((prev) => [...prev, { kind: 'rect', points: [[box[0], box[1]], [rx1, ry1]] }])
            }
          } else if (op.kind === 'draw') {
            if (!op.moved) {
              // Ignored accidental click outside box (< 4px): keep existing selection & guides intact
            } else if (box[2] - box[0] <= 3 || box[3] - box[1] <= 3) {
              if (!local.box) notify('请拖出要精修的范围')
            } else {
              setLocal({ box, guides: [] })
              setLocalTool(regionMode === 'color' ? 'negative' : 'positive')
            }
          } else if (op.kind === 'move') {
            const dx = box[0] - op.origin[0]
            const dy = box[1] - op.origin[1]
            setLocal((prev) => ({
              box,
              guides: prev.guides.map((g) => ({
                ...g,
                p: [
                  Math.max(box[0], Math.min(box[2] - 1, g.p[0] + dx)),
                  Math.max(box[1], Math.min(box[3] - 1, g.p[1] + dy)),
                ],
              })),
            }))
          } else if (box[2] - box[0] > 3 && box[3] - box[1] > 3) {
            setLocal((prev) => ({
              box,
              guides: prev.guides.filter(
                (g) => g.p[0] >= box[0] && g.p[0] < box[2] && g.p[1] >= box[1] && g.p[1] < box[3],
              ),
            }))
          }
        }
      }
    }
    if (drawing.current?.pointer === e.pointerId) {
      const {stroke} = drawing.current
      if (!cancel) {
        move(e)
        setMarks(v => [...v, stroke])
      }
      drawing.current = null
      setLiveStroke(null)
    }
  }
  const liveBackingOpts = { ...appliedSettings(face), ...faceOptions }
  const desiredBacking = backingSpec(liveBackingOpts)
  const realBackingSynced = Boolean(
    !comparing &&
    liveBackingOpts.backMode !== 'none' &&
    backingPreviewUrl &&
    face.backing?.frame &&
    face.backing?.config &&
    Object.entries(desiredBacking).every(([k, v]) => face.backing.config[k] === v),
  )
  const stageStyle: React.CSSProperties = {}
  if (!comparing && !realBackingSynced) {
    if (['shadow', 'soft'].includes(liveBackingOpts.backMode)) {
      const a = ((liveBackingOpts.angle ?? 45) * Math.PI) / 180,
        d = (liveBackingOpts.distance ?? 11) * 0.32,
        col = liveBackingOpts.shadowColor || '#000000'
      stageStyle.filter =
        'drop-shadow(' +
        Math.cos(a) * d +
        'px ' +
        Math.sin(a) * d +
        'px ' +
        (liveBackingOpts.backMode === 'soft' ? 4 : 0) +
        'px ' +
        col +
        Math.round((liveBackingOpts.opacity ?? 32) * 2.55)
          .toString(16)
          .padStart(2, '0') +
        ')'
    } else if (['outline', 'accent'].includes(liveBackingOpts.backMode)) {
      const w = Math.max(1, Math.round((liveBackingOpts.outlineWidth ?? 10) * 0.25))
      const col =
        liveBackingOpts.backMode === 'accent'
          ? project?.palette?.colors?.accent?.hex || '#d71921'
          : '#ffffff'
      stageStyle.filter =
        `drop-shadow(${w}px 0 0 ${col}) drop-shadow(${-w}px 0 0 ${col}) drop-shadow(0 ${w}px 0 ${col}) drop-shadow(0 ${-w}px 0 ${col})`
    }
  }
  useLayoutEffect(() => {
    window.__FORMLOOM_ARTWORK_DIRTY__ = hasDraft
    const hook = () => {
      if (hasDraft) notify('抠图配色的修改还未应用，生成时将使用上次已应用的立绘。')
    }
    app.leaveArtwork.current = hook
    return () => {
      if (app.leaveArtwork.current === hook) app.leaveArtwork.current = null
      delete window.__FORMLOOM_ARTWORK_DIRTY__
    }
  }, [app.leaveArtwork, hasDraft, notify])
  const hasShell = Boolean(project?.vehicle?.ordinal)
  const paintBgHex = project?.palette?.colors?.paint?.hex || '#2b303a'
  const canApplySubject = !stale && !liveStroke && (strokes.length ? !!brushPreview : points.length > 0)
  const canApplyLocal = regionMode === 'delete'
    ? Boolean(activeRegionDeletePreview) && !stale && !regionDeleteLoading
    : Boolean(local.box) && !stale && (regionMode === 'color' ? local.guides.some(p => p.type === 'negative') : pointState === 'available')
  const canApplyFx = !stale && (shrink !== 0 || decon !== 0) && (!wantPreview || !!brushPreview || !!previewError)
  const shortcutRef = useRef({
    busy, rev, mode, stale, hasLocalDraft, canUndoApplied, canUndoLocal,
    canApplySubject,
    canApplyLocal,
    canApplyFx,
    regionMode, guidedOpen: Boolean(guidedChoices || workingChoice),
    undo: () => triggerUndo(),
    applyEdits: () => void run(edits, '正在应用画笔精修'),
    applyLocal: () => void (regionMode === 'delete'
      ? run(
          () => applyRegionDelete(activeRegionDeletePreview && activeRegionDeletePreview.outside.pixels > 0 ? 'expanded' : 'inside'),
          activeRegionDeletePreview && activeRegionDeletePreview.outside.pixels > 0 ? '正在连同高亮残影一起清除…' : '正在删除圈内区域…',
          'edit',
        )
      : run(refineLocal, regionMode === 'color' ? '正在按底色清理框内背景…' : '正在执行 AI 局部重抠…', regionMode === 'color' ? 'edit' : 'ai')),
    applyFx: () => void run(edits, '正在应用边缘调整…', 'edit'),
    clearLocal: () => {
      setLocal(blankLocal()); setLocalTool('box')
      setDeleteRegions([]); setLiveLasso(null); setRegionDeleteState(null)
    },
  })
  shortcutRef.current = {
    busy, rev, mode, stale, hasLocalDraft, canUndoApplied, canUndoLocal,
    canApplySubject,
    canApplyLocal,
    canApplyFx,
    regionMode, guidedOpen: Boolean(guidedChoices || workingChoice),
    undo: () => triggerUndo(),
    applyEdits: () => void run(edits, '正在应用画笔精修'),
    applyLocal: () => void (regionMode === 'delete'
      ? run(
          () => applyRegionDelete(activeRegionDeletePreview && activeRegionDeletePreview.outside.pixels > 0 ? 'expanded' : 'inside'),
          activeRegionDeletePreview && activeRegionDeletePreview.outside.pixels > 0 ? '正在连同高亮残影一起清除…' : '正在删除圈内区域…',
          'edit',
        )
      : run(refineLocal, regionMode === 'color' ? '正在按底色清理框内背景…' : '正在执行 AI 局部重抠…', regionMode === 'color' ? 'edit' : 'ai')),
    applyFx: () => void run(edits, '正在应用边缘调整…', 'edit'),
    clearLocal: () => {
      setLocal(blankLocal()); setLocalTool('box')
      setDeleteRegions([]); setLiveLasso(null); setRegionDeleteState(null)
    },
  }
  useEffect(() => {
    if (app.page !== '02') return
    const onKeyDown = (e: KeyboardEvent) => {
      const s = shortcutRef.current
      if (s.busy || !s.rev || s.guidedOpen || e.defaultPrevented || e.isComposing || boxing.current || drawing.current) return
      const target = e.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) return
      if (document.querySelector('dialog[open], [aria-modal="true"]')) return
      // Return on a focused control belongs to that control, even while a selection is ready.
      if (e.key === 'Enter' && target?.closest?.('button, a, [role="button"], [role="option"], [role="menuitem"]')) return
      if ((e.key === '[' || e.key === ']') && !e.ctrlKey && !e.metaKey && !e.altKey && s.mode === 'subject') {
        e.preventDefault()
        const delta = (e.shiftKey ? 1 : 4) * (e.key === '[' ? -1 : 1)
        setRadius((r) => Math.max(1, Math.min(80, r + delta)))
        return
      }
      if (e.key === 'Escape' && s.mode === 'local' && s.hasLocalDraft) {
        e.preventDefault()
        s.clearLocal()
        return
      }
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'z') {
        if (s.canUndoApplied || s.canUndoLocal) {
          e.preventDefault()
          s.undo()
        }
        return
      }
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        if (s.mode === 'subject' && s.canApplySubject) { e.preventDefault(); s.applyEdits() }
        else if (s.mode === 'local' && s.canApplyLocal) { e.preventDefault(); s.applyLocal() }
        else if (s.mode === 'fx' && s.canApplyFx) { e.preventDefault(); s.applyFx() }
        return
      }
      if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && s.mode === 'local' && s.regionMode !== 'delete' && s.canApplyLocal) {
        e.preventDefault()
        s.applyLocal()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [app.page])
  const drop = useImageDrop(
    app.page === '02' && !busy,
    file => dropIntoFace(file, side),
    name => notify(`不支持的图片格式：${name}（支持 PNG / JPG / WEBP / BMP / SVG）`),
  )
  const mirrorOpposite = (() => {
    const otherSide: 'left' | 'right' | null =
      side === 'left' ? 'right' : side === 'right' ? 'left' : null
    const otherFace = otherSide ? project?.faces?.[otherSide] : null
    if (!hasShell || !project || !otherSide || face.asset_id || !otherFace?.accepted || !otherFace?.accepted_exportable) {
      return null
    }
    const otherLabel = otherSide === 'left' ? '左车身' : '右车身'
    return {
      otherSide,
      otherLabel,
      apply: () =>
        void run(async () => {
          const srcPose = otherFace.placement || {}
          const nextPlacement = {
            center_x: Math.max(0, Math.min(1, 1 - Number(srcPose.center_x ?? 0.5))),
            center_y: Number(srcPose.center_y ?? 0.5),
            width: Number(srcPose.width ?? 1),
            rotation_deg: -Number(srcPose.rotation_deg ?? 0),
            flip_x: !Boolean(srcPose.flip_x),
          }
          clearAppliedFaceFx(effectKey)
          clearBackingColor(project.id, side)
          const response = await mutateProject(`/projects/${project.id}/faces/${side}/reuse-portrait`, {
            from_side: otherSide,
            placement: nextPlacement,
          })
          if (!app.isActiveProject(project.id)) return
          const updatedProject = response?.project?.faces
            ? response.project
            : response?.faces && response?.id
              ? response
              : null
          const reusedJobId = updatedProject?.faces?.[side]?.accepted?.job
          for (const j of app.jobs) {
            if (
              j.kind === 'portrait' &&
              j.row.studio?.project === project.id &&
              j.row.studio?.side === side &&
              j.id !== reusedJobId
            ) {
              app.trackJob('portrait', { id: j.id, deliveryState: 'dismissed' })
            }
          }
          for (const it of app.items) {
            if (it.project === project.id && (it.meta?.side === side || it.id.startsWith(`${project.id}-${side}-`))) {
              app.removeItem(it.id)
            }
          }
          setFaceOptions({
            effectBase: undefined,
            effectResult: undefined,
            edge: 'none',
            style: 'color',
            ...CLEAR_BACKING_DRAFT,
            workingCopy: undefined,
          }, effectKey)
          notify(`已直接镜像复用${otherLabel}立绘（免重抠重跑）`)
          app.go('03')
        }, `正在镜像复用${otherLabel}成品…`, 'io'),
    }
  })()
  return (
    <div
      className={'m02-grid fl-file-drop' + (dropFace ? '' : drop.className)}
      data-drop-label={hasShell ? `松手导入图片到「${sideLabel}」` : '松手导入图片'}
      {...drop.events}
      onDrop={(e) => {
        setDropFace(null)
        drop.events.onDrop(e)
      }}
      onDragLeave={(e) => {
        if (!e.relatedTarget || !(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget)) {
          setDropFace(null)
        }
        drop.events.onDragLeave(e)
      }}
    >
      <section className="panel m02-stage-col">
        <div className="m02-stage-head">
          {hasShell ? (
            <div className="m02-face-rail" role="tablist" aria-label="车面立绘槽位">
              {faces.map((f) => {
                const row = project?.faces[f.value]
                const hasArt = Boolean(row?.artwork_revision)
                const markLayers = (row?.marks || []).reduce((sum: number, m: Data) => sum + Number(m.layers || 0), 0)
                const occ = Number(row?.occupied_layers || 0)
                const used = markLayers + occ
                const limit = faceLimit(f.value)
                const tip = hasArt
                  ? used > 0
                    ? `${f.label} · 预算 ${row.budget} 层（已占 ${used} 层，上限 ${limit} 层）`
                    : `${f.label} · 预算 ${row.budget} 层（可拖入新图替换）`
                  : `点击切换到${f.label}，或直接拖入图片到此槽位`
                return (
                  <div
                    key={f.value}
                    className={
                      'm02-face-tab' +
                      (hasArt ? ' has-art' : ' is-empty') +
                      (side === f.value ? ' active' : '') +
                      (dropFace === f.value ? ' is-drop-target' : '')
                    }
                    onDragOver={(e) => {
                      if (busy || !e.dataTransfer.types.includes('Files')) return
                      e.preventDefault()
                      e.stopPropagation()
                      e.dataTransfer.dropEffect = 'copy'
                      if (dropFace !== f.value) setDropFace(f.value)
                    }}
                    onDragLeave={(e) => {
                      if (!e.relatedTarget || !(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget)) {
                        if (dropFace === f.value) setDropFace(null)
                      }
                    }}
                    onDrop={(e) => {
                      if (busy || !e.dataTransfer.types.includes('Files')) return
                      e.preventDefault()
                      e.stopPropagation()
                      setDropFace(null)
                      drop.clear()
                      const dropped = [...e.dataTransfer.files]
                      const file = dropped.find(isSupportedImageFile)
                      if (file) dropIntoFace(file, f.value)
                      else if (dropped[0]) notify(`不支持的图片格式：${dropped[0].name}（支持 PNG / JPG / WEBP / BMP / SVG）`)
                    }}
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={side === f.value}
                      className="m02-face-tab-btn"
                      data-tooltip={tip}
                      disabled={busy}
                      onClick={() => {
                        if (f.value === side) return
                        if (protectDraft()) return
                        if (project?.id && hasPendingFaceEffect(effectKey)) {
                          void run(async () => {
                            await flushFaceEffects(effectKey)
                            setSide(f.value)
                          }, '正在保存当前车面效果…', 'edit')
                          return
                        }
                        setSide(f.value)
                      }}
                    >
                      {hasArt ? (
                        <span className="m02-face-thumb">
                          <ArtImage
                            path={'/artwork/' + row.artwork_revision + '/image'}
                            alt={f.label}
                          />
                        </span>
                      ) : (
                        <svg className="m02-face-plus" viewBox="0 0 12 12" aria-hidden="true">
                          <path d="M6 2.5v7M2.5 6h7" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                        </svg>
                      )}
                      <span className="m02-face-name">{f.label}</span>
                    </button>
                    {hasArt && (
                      <button
                        type="button"
                        className="m02-face-del"
                        aria-label={'清空' + f.label + '立绘'}
                        data-tooltip="移除立绘"
                        disabled={busy}
                        onClick={(e) => {
                          e.stopPropagation()
                          if (f.value === side && protectDraft()) return
                          void run(() => clearSlot(f.value), '正在移除立绘…', 'io')
                        }}
                      >
                        <svg viewBox="0 0 12 12" aria-hidden="true">
                          <path d="M3.2 3.2l5.6 5.6M8.8 3.2L3.2 8.8" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                        </svg>
                      </button>
                    )}
                  </div>
                )
              })}
            </div>
          ) : (
            <span className="section-title">立绘处理</span>
          )}
          <div className="fl-inline m02-stage-actions">
            {face.backing && (
              <span className="m02-backing-pill">
                <i aria-hidden="true" />
                底影 {face.backing.layers} 层
              </span>
            )}
            {(face.asset_id || !hasShell) && (
              <button
                type="button"
                className="btn-secondary"
                disabled={busy}
                onClick={() => void pickAndImportArt(side)}
              >
                {face.asset_id ? '更换图片' : '导入图片'}
              </button>
            )}
            {!hasShell && face.asset_id && (
              <button
                type="button"
                className="btn-secondary"
                disabled={busy}
                onClick={() => {
                  if (protectDraft()) return
                  void run(() => clearSlot(side), '正在移除立绘…', 'io')
                }}
              >
                移除
              </button>
            )}
            {face.asset_id && (
              <button
                type="button"
                className="btn-secondary"
                disabled={busy}
                onClick={() => {
                  if (protectDraft()) return
                  void run(resetArt, '正在重置原始立绘…', 'io')
                }}
              >
                重置原图
              </button>
            )}
            {mirrorOpposite && (
              <button
                type="button"
                className="btn-secondary"
                disabled={busy}
                onClick={mirrorOpposite.apply}
              >
                镜像复用{mirrorOpposite.otherLabel}成品 →
              </button>
            )}
            <button
              type="button"
              className="btn-primary"
              disabled={busy || !face.asset_id}
              onClick={() => {
                if (project?.id && hasPendingFaceEffect(effectKey)) {
                  void run(async () => {
                    await flushFaceEffects(effectKey)
                    app.go('03')
                  }, '正在保存当前车面效果…', 'edit')
                  return
                }
                app.go('03')
              }}
            >
              {hasShell ? '下一步：车壳生图' : '下一步：立绘生图'}
            </button>
          </div>
        </div>
        <div
          className="m02-live-stage fl-stage-art"
          ref={zoom.frame}
          data-stage-bg={stageBg}
          style={{ '--m02-paint-bg': paintBgHex } as React.CSSProperties}
        >
          {url && !busy && (
            <div className="m02-bg-swatches" role="radiogroup" aria-label="预览底色">
              <button
                type="button"
                role="radio"
                aria-checked={stageBg === 'checker'}
                className={'m02-bg-dot is-checker' + (stageBg === 'checker' ? ' active' : '')}
                data-tooltip="棋盘格透明底"
                aria-label="棋盘格透明底"
                onClick={() => setStageBg('checker')}
              />
              <button
                type="button"
                role="radio"
                aria-checked={stageBg === 'dark'}
                className={'m02-bg-dot is-dark' + (stageBg === 'dark' ? ' active' : '')}
                data-tooltip="纯深色底（排查浅色毛边 / 白边）"
                aria-label="纯深色底"
                onClick={() => setStageBg('dark')}
              />
              <button
                type="button"
                role="radio"
                aria-checked={stageBg === 'light'}
                className={'m02-bg-dot is-light' + (stageBg === 'light' ? ' active' : '')}
                data-tooltip="纯浅色底（排查深色残留）"
                aria-label="纯浅色底"
                onClick={() => setStageBg('light')}
              />
              <button
                type="button"
                role="radio"
                aria-checked={stageBg === 'paint'}
                className={'m02-bg-dot is-paint' + (stageBg === 'paint' ? ' active' : '')}
                style={{ background: paintBgHex }}
                data-tooltip={hasShell ? `当前车漆底色 (${paintBgHex})` : `当前主底色 (${paintBgHex})`}
                aria-label={hasShell ? '当前车漆底色' : '当前主底色'}
                onClick={() => setStageBg('paint')}
              />
            </div>
          )}
          {url && canZoom && !busy && <button type="button" className="btn-secondary m02-zoom-reset"
            aria-label="恢复适应画布" data-tooltip="滚轮放大细节，空格/右键/中键/Alt 拖动平移；点击恢复全图"
            onClick={zoom.reset}><RollingNumber value={zoom.percent} suffix="%" /></button>}
          {((comparing && !sourceUrl) || (url && boxes.length > 0 && !isDrawingMode && zoom.percent === 100 && !busy)) && (
            <div className="m02-tl-stack">
              {comparing && !sourceUrl && (
                <span className="m02-tl-pill artwork-face-note">正在载入原图…</span>
              )}
              {url && boxes.length > 0 && !isDrawingMode && zoom.percent === 100 && !busy && (
                <span className="m02-tl-pill artwork-face-note">人脸识别参考框 · 不裁剪</span>
              )}
            </div>
          )}
          {busy && (
            <div className="m02-live-busy-pill" role="status" aria-live="polite">
              <LatticeLoader label={busyLabel || '正在处理画面…'} size={18} showTimer inline />
              {busyKind === 'ai' && elapsed >= 5.5 && (
                <span className="m02-live-busy-hint">首次加载本地模型权重耗时稍长，仍在正常处理中…</span>
              )}
            </div>
          )}
          {(visibleUrl || url) ? (
            <div className="fl-art-image" style={zoom.style}>
              {realBackingSynced && liveBackingOpts.backMode !== 'none' && face.backing?.frame && dims[0] > 1 && dims[1] > 1 && (() => {
                const fr = face.backing.frame
                const [left, top, right, bottom] = fr.alpha_bounds || [0, 0, dims[0], dims[1]]
                const [sw, sh] = fr.scaled_size || [1, 1]
                const [ox, oy] = fr.offset || [0, 0]
                const [ww, wh] = fr.working_size || [1000, 688]
                const bw = backingDims?.[0] || (ww + 192)
                const bh = backingDims?.[1] || (wh + 192)
                const sx = sw > 0 ? (right - left) / sw : 1
                const sy = sh > 0 ? (bottom - top) / sh : 1
                const padX = (bw - ww) / 2
                const padY = (bh - wh) / 2
                return (
                  <img
                    src={backingPreviewUrl}
                    alt=""
                    aria-hidden="true"
                    className="m02-backing-layer"
                    style={{
                      left: `${((left - (ox + padX) * sx) / dims[0]) * 100}%`,
                      top: `${((top - (oy + padY) * sy) / dims[1]) * 100}%`,
                      width: `${((bw * sx) / dims[0]) * 100}%`,
                      height: `${((bh * sy) / dims[1]) * 100}%`,
                    }}
                    onLoad={(e) => {
                      const nw = e.currentTarget.naturalWidth
                      const nh = e.currentTarget.naturalHeight
                      if (nw > 0 && nh > 0) setBackingDims([nw, nh])
                    }}
                  />
                )
              })()}
              {artFrames.map(frame => <img key={frame}
                ref={frame === visibleUrl ? image : undefined}
                src={frame}
                data-current={frame === visibleUrl}
                style={frame === visibleUrl ? stageStyle : {display:'none'}}
                aria-hidden={frame !== visibleUrl}
                alt={frame === visibleUrl ? (hasShell ? sideLabel + '预处理预览' : '立绘预处理预览') : ''}
                onLoad={e => {
                  if (frame === visibleUrl) setDims([e.currentTarget.naturalWidth,e.currentTarget.naturalHeight])
                }}/>)}
              <svg
                viewBox={'0 0 ' + dims.join(' ')}
                preserveAspectRatio="none"
                onPointerEnter={refreshImageRect}
                onPointerDown={down}
                onPointerMove={move}
                onPointerLeave={() => { updateBrushCursor(null); setHoveredPoint(null); setHoveredDeleteIdx(null) }}
                onPointerUp={e => finish(e)}
                onPointerCancel={e => finish(e,true)}
                onLostPointerCapture={e => finish(e,true)}
                onContextMenu={onSvgContextMenu}
                style={{
                  touchAction: 'none',
                  cursor: zoom.panning
                    ? 'grabbing'
                    : (zoom.percent > 100 && (zoom.spaceDown || !isDrawingMode || comparing))
                      ? 'grab'
                      : comparing
                        ? 'default'
                        : mode === 'subject' && (tool === 'restore' || tool === 'remove') && !busy && !stale
                          ? 'none'
                          : mode === 'subject' && (tool === 'positive' || tool === 'negative') && hoveredPoint !== null
                            ? (draggingGuide ? 'grabbing' : 'grab')
                            : mode === 'local'
                              ? (regionMode === 'delete'
                                  ? 'crosshair'
                                  : local.box
                                    ? (draggingGuide ? 'grabbing' : localCursor)
                                    : 'crosshair')
                              : isDrawingMode
                                ? 'crosshair'
                                : 'default',
                }}
              >
                {!comparing && !isDrawingMode && zoom.percent === 100 && boxes.map((b, i) => (
                  <rect
                    key={i}
                    x={b.box_xyxy[0]}
                    y={b.box_xyxy[1]}
                    width={b.box_xyxy[2] - b.box_xyxy[0]}
                    height={b.box_xyxy[3] - b.box_xyxy[1]}
                    fill="none"
                    stroke="var(--nothing-red-ink, var(--nothing-red))"
                    vectorEffect="non-scaling-stroke"
                  />
                ))}
                {!comparing && mode === 'local' && regionMode === 'delete' && activeRegionDeletePreview && (
                  <RegionDeleteOverlay outside={activeRegionDeletePreview.outside} />
                )}
                {!comparing && mode === 'local' && regionMode === 'delete' && (
                  <g className="m02-delete-regions" pointerEvents="none">
                    {deleteRegions.map((reg, idx) =>
                      reg.kind === 'rect' ? (
                        <rect
                          key={idx}
                          x={reg.points[0][0]}
                          y={reg.points[0][1]}
                          width={Math.max(1, reg.points[1][0] - reg.points[0][0] + 1)}
                          height={Math.max(1, reg.points[1][1] - reg.points[0][1] + 1)}
                          className={'m02-delete-shape' + (hoveredDeleteIdx === idx ? ' is-hover' : '')}
                          vectorEffect="non-scaling-stroke"
                        />
                      ) : (
                        <polygon
                          key={idx}
                          points={reg.points.map((pt) => pt.join(',')).join(' ')}
                          className={'m02-delete-shape' + (hoveredDeleteIdx === idx ? ' is-hover' : '')}
                          vectorEffect="non-scaling-stroke"
                        />
                      ),
                    )}
                    {dragBox && (
                      <rect
                        x={dragBox[0]}
                        y={dragBox[1]}
                        width={Math.max(1, dragBox[2] - dragBox[0])}
                        height={Math.max(1, dragBox[3] - dragBox[1])}
                        className="m02-delete-shape is-draft"
                        vectorEffect="non-scaling-stroke"
                      />
                    )}
                    {liveLasso && liveLasso.length > 1 && (
                      <polyline
                        points={liveLasso.map((pt) => pt.join(',')).join(' ')}
                        className="m02-delete-shape is-draft"
                        vectorEffect="non-scaling-stroke"
                      />
                    )}
                  </g>
                )}
                {!comparing && mode === 'local' && regionMode !== 'delete' && shownBox && (() => {
                  const [bx0, by0, bx1, by1] = shownBox
                  const bw = Math.max(0, bx1 - bx0)
                  const bh = Math.max(0, by1 - by0)
                  const { handleDraw } = localMetrics()
                  const fading = Boolean(dragBox) || draggingGuide
                  const corners: [number, number][] = [
                    [bx0, by0], [bx1, by0], [bx0, by1], [bx1, by1],
                  ]
                  return (
                    <g className={'m02-roi-group' + (fading ? ' is-fading' : '')}>
                      {by0 > 0 && <rect x={0} y={0} width={dims[0]} height={by0} className="m02-roi-scrim" />}
                      {by1 < dims[1] && <rect x={0} y={by1} width={dims[0]} height={dims[1] - by1} className="m02-roi-scrim" />}
                      {bx0 > 0 && bh > 0 && <rect x={0} y={by0} width={bx0} height={bh} className="m02-roi-scrim" />}
                      {bx1 < dims[0] && bh > 0 && <rect x={bx1} y={by0} width={dims[0] - bx1} height={bh} className="m02-roi-scrim" />}
                      <rect
                        x={bx0} y={by0} width={bw} height={bh}
                        className="m02-roi-box" vectorEffect="non-scaling-stroke"
                      />
                      {bw > 4 && bh > 4 && corners.map(([cx, cy], idx) => (
                        <circle
                          key={idx}
                          cx={cx}
                          cy={cy}
                          r={handleDraw}
                          className="m02-roi-handle"
                          vectorEffect="non-scaling-stroke"
                        />
                      ))}
                    </g>
                  )
                })()}
                {!comparing && visiblePoints.map(({ p, type }, i) => {
                  const m = localMetrics()
                  const r = m.pointDraw
                  const isHov = hoveredPoint === i
                  const fill = type === 'positive' ? 'var(--ok)' : 'var(--danger)'
                  return (
                    <g key={i} className="m02-guide-dot" pointerEvents="none">
                      {isHov && (
                        <circle
                          cx={p[0]}
                          cy={p[1]}
                          r={r * 1.9}
                          fill="none"
                          stroke={fill}
                          strokeWidth={1.5}
                          strokeOpacity={0.95}
                          vectorEffect="non-scaling-stroke"
                        />
                      )}
                      <circle
                        cx={p[0]}
                        cy={p[1]}
                        r={r}
                        fill={fill}
                        stroke="#ffffff"
                        strokeWidth={1.5}
                        style={{ opacity: dragBox ? 0.3 : 0.96 }}
                        vectorEffect="non-scaling-stroke"
                      />
                    </g>
                  )
                })}
                <g
                  ref={brushCursorRef}
                  className="m02-brush-cursor"
                  pointerEvents="none"
                  aria-hidden="true"
                  style={{ display: brushCursorAllowed && brushVisibleRef.current ? undefined : 'none' }}
                >
                  <circle
                    ref={brushRingRef}
                    cx={lastBrushPixelRef.current?.[0] ?? 0}
                    cy={lastBrushPixelRef.current?.[1] ?? 0}
                    r={radius}
                    className={'m02-brush-ring ' + (tool === 'restore' ? 'is-restore' : 'is-remove')}
                    vectorEffect="non-scaling-stroke"
                  />
                  <circle
                    ref={brushCenterRef}
                    cx={lastBrushPixelRef.current?.[0] ?? 0}
                    cy={lastBrushPixelRef.current?.[1] ?? 0}
                    r={Math.max(1, localMetrics().unit * 1.4)}
                    className={'m02-brush-center ' + (tool === 'restore' ? 'is-restore' : 'is-remove')}
                  />
                </g>
                {!comparing && brushPreview && !liveStroke && <BrushPreviewOverlay preview={brushPreview} />}
                {!comparing && (mode === 'subject' && draftMatches ? (liveStroke ? [...strokes, liveStroke] : brushPreview ? [] : strokes) : []).map((s, i) => (
                  s.points.length === 1 ? <circle key={i} cx={s.points[0][0]} cy={s.points[0][1]} r={s.radius}
                    fill={s.action === 'remove' ? 'var(--danger)' : 'var(--ok)'} opacity={0.62} /> : <polyline
                    key={i}
                    points={s.points
                      .map((p: number[]) => p.join(','))
                      .join(' ')}
                    fill="none"
                    stroke={s.action === 'remove' ? 'var(--danger)' : 'var(--ok)'}
                    strokeOpacity={0.62}
                    strokeWidth={s.radius * 2}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                ))}
                {!comparing && floatMode &&
                  parts
                    .filter((p) => remove.includes(p.id))
                    .map((p) => (
                      <rect
                        key={p.id}
                        x={p.bbox_xywh[0]}
                        y={p.bbox_xywh[1]}
                        width={p.bbox_xywh[2]}
                        height={p.bbox_xywh[3]}
                        className="m02-debris-box"
                        vectorEffect="non-scaling-stroke"
                      />
                    ))}
              </svg>
            </div>
          ) : (
            <div className="m02-empty-stage">
              <button
                type="button"
                className="m02-empty-drop"
                disabled={busy}
                onClick={() => void pickAndImportArt(side)}
              >
                <span className="m02-empty-icon" aria-hidden="true">
                  <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M12 16V4m0 0-4 4m4-4 4 4" />
                    <path d="M4 16.5v1.5A2 2 0 0 0 6 20h12a2 2 0 0 0 2-2v-1.5" />
                  </svg>
                </span>
                <strong>{hasShell ? `点击选择或拖入图片到「${sideLabel}」` : '点击选择或拖入立绘图片'}</strong>
                <span className="section-meta">支持 PNG / JPG / WEBP / BMP / SVG · 也可直接拖到上方任意车面槽位</span>
              </button>
              {mirrorOpposite && (
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={busy}
                  onClick={mirrorOpposite.apply}
                >
                  直接镜像复用{mirrorOpposite.otherLabel}成品 →
                </button>
              )}
            </div>
          )}
        </div>
      </section>
      <fieldset className="panel fl-matte m02-tool-dock" disabled={busy}>
          <fieldset className="m02-dock-head m02-tool-controls" disabled={!rev}>
            <Seg
              className="full"
              value={mode}
              options={choices([
                ['bg', '自动去底'],
                ['subject', '手动画笔'],
                ['local', '框选修补'],
                ['fx', hasShell ? '边缘与效果' : '边缘与装饰'],
              ])}
              onChange={next => {
                if (next === mode) return
                if (hasLocalDraft || marks.length || shrink !== 0 || decon !== 0) { protectDraft(); return }
                setShowSource(false)
                setMode(next)
                setLocal(blankLocal())
                setLocalTool('box')
                setDeleteRegions([])
                setLiveLasso(null)
                setRegionDeleteState(null)
              }}
            />
            <div className="m02-util-bar">
              <button
                type="button"
                className={'btn-secondary' + (comparing ? ' is-active' : '')}
                aria-pressed={comparing}
                onClick={() => setShowSource(!comparing)}
              >
                {comparing ? '返回抠图' : '查看原图'}
              </button>
              <button
                type="button"
                className="btn-secondary"
                disabled={!canUndoApplied && !canUndoLocal}
                data-tooltip="撤销上一步抠图结果或当前画布标记 (Ctrl+Z)"
                onClick={triggerUndo}
              >
                撤销
              </button>
              <button
                type="button"
                className={'btn-secondary' + (floatMode ? ' is-active' : '')}
                aria-pressed={floatMode}
                data-tooltip={floatMode ? '收起碎点扫描结果' : '扫描画面外的孤立碎块与极淡边缘微尘'}
                onClick={() => {
                  if (floatMode) {
                    setFloatMode(false)
                    setChooser(false)
                    setParts([])
                    setRemove([])
                    setDustInfo({ count: 0, pixels: 0 })
                    setClearDust(false)
                    return
                  }
                  void run(loadComponents, '正在扫描孤立碎点…', 'edit')
                }}
              >
                清碎点
              </button>
              <button
                type="button"
                className="btn-secondary"
                data-tooltip={checkout ? '读取外部修图软件保存后的最新图片（右键可重置）' : '导出临时 PNG 用 Photoshop 等软件精修，修完保存后再点此重新载入'}
                onContextMenu={(e) => {
                  if (!checkout) return
                  e.preventDefault()
                  setFaceOptions({ workingCopy: undefined }, effectKey)
                  notify('已重置外部精修关联，可重新点击「PS 精修」导出')
                }}
                onClick={() => run(external, checkout ? '正在读取外部精修图片…' : '正在导出编辑原图…', 'io')}
              >
                {checkout ? '载入 PS' : 'PS 精修'}
              </button>
            </div>
          </fieldset>

          <div className="m02-dock-scroll">
          <MorphHeight className="m02-dock-body">
            <div className="m02-dock-pane" key={mode}>
            {mode === 'bg' && (
              <div className="ctrl-card m02-panel-card">
                <div className="m02-card-head">
                  <span className="ctrl-label fl-help-label">
                    快速粗抠
                    <Info text="内置动漫立绘模型（IS-Net + 近色重测），适合清晰背景一键去底；复杂光影或发丝建议配合「手动画笔 / 框选修补」，或直接导入透明 PNG。" />
                  </span>
                  <span className="m02-card-tag">IS-Net</span>
                </div>
                {(matteState === 'unavailable' || installingModels) && (
                  <div className="m02-model-recovery">
                    <span role="status" className="section-meta m02-model-notice">{matteNotice}</span>
                    <div className="m02-model-recovery-actions">
                      {isTauriEnv && <button type="button" className="btn-primary"
                        disabled={installingModels} onClick={() => void installMissingModels()}>
                        {installingModels ? '正在补装模型…' : '一键补装 AI 模型'}
                      </button>}
                      <button type="button" className="btn-secondary" disabled={installingModels}
                        onClick={() => void app.retryModels()}>重试检查</button>
                    </div>
                  </div>
                )}
                <div className="m02-dock-actions">
                  {!(matteState === 'unavailable' || installingModels) && (
                    <button
                      type="button"
                      className="btn-primary m02-full-action"
                      disabled={!rev || matteState !== 'available'}
                      onClick={(e) => {
                        triggerClickSpark(e)
                        setShowSource(false)
                        void run(async () => {
                          const scope = operationScope.current
                          const r = await api('/artwork/' + rev + '/matte', { model: 'isnet', force:true, quality: 'guided' })
                          if (scope !== operationScope.current) return
                          if (rev && r.candidates?.length > 1) {
                            setGuidedChoices({parent:rev, scope:imageIdentity, items:r.candidates})
                            return
                          }
                          if (r.stats?.changed_pixels === 0) {
                            if (r.stats?.guidance?.decision === 'strongly_supported_transparent_original') {
                              notify('已保留透明原图')
                              return
                            }
                            notify('已重新识别，结果与当前画面相同')
                            return
                          }
                          await applyMatteRevision(r.artwork)
                          notify('抠图完成，可在「手动画笔 / 框选修补」微调，或在「边缘与效果」中收边去白边')
                        }, '正在一键去背景（IS-Net）…', 'ai')
                      }}
                    >
                      {busy ? '正在去背景…' : matteState === 'checking' ? '正在校验模型…' : '一键去背景'}
                    </button>
                  )}
                </div>
              </div>
            )}

            {mode === 'local' && (
              <fieldset className="ctrl-card m02-panel-card m02-tool-controls" disabled={!rev}>
                <div className="m02-dock-groups">
                  {hasActiveEdgeFx && (
                    <div className="m02-status-line" role="status">
                      <span>已开启收边消融，建议先关闭再框选修补</span>
                      <button type="button" className="btn-secondary btn-compact"
                        onClick={() => void run(restoreCleanEdgeBase, '正在还原无消融底图…', 'edit')}>
                        关闭消融
                      </button>
                    </div>
                  )}
                  <div className="m02-grp-stack">
                    <span className="ctrl-label fl-help-label">
                      修补模式
                      <Info text="圈选删除：矩形或套索圈多片直接删，并高亮预览相连残影；取色清缝：框住发丝/镂空后点击去掉连通底色；AI 局部重抠：框选整块打前景/背景点由模型重算（Esc 清空）。" />
                    </span>
                    <Seg
                      className="full"
                      label="修补模式"
                      value={regionMode === 'delete' ? 'delete' : regionMode === 'color' ? 'color' : 'replace'}
                      options={[
                        { value: 'delete', label: '圈选删除' },
                        { value: 'color', label: '取色清缝' },
                        { value: 'replace', label: 'AI 重抠', disabled: pointState !== 'available' },
                      ]}
                      onChange={v => {
                        if (v === regionMode) return
                        if (hasLocalDraft && (regionMode === 'delete' || v === 'delete')) {
                          protectDraft()
                          return
                        }
                        setRegionMode(v as RegionMode)
                        setRegionDeleteState(null)
                        if (v !== 'delete') {
                          setDeleteRegions([])
                          setLiveLasso(null)
                        }
                        if (v === 'color') {
                          setLocal((prev) => ({
                            ...prev,
                            guides: prev.guides.filter((g) => g.type === 'negative'),
                          }))
                        }
                        if (v !== 'delete' && local.box) setLocalTool(v === 'color' ? 'negative' : 'positive')
                      }}
                    />
                  </div>
                  {regionMode === 'delete' && (
                    <div className="m02-grp">
                      <span className="ctrl-label">选区形状</span>
                      <Seg
                        label="选区形状"
                        value={deleteShape}
                        options={[
                          { value: 'rect', label: '矩形框' },
                          { value: 'lasso', label: '套索' },
                        ]}
                        onChange={v => setDeleteShape(v as 'rect' | 'lasso')}
                      />
                    </div>
                  )}
                  {regionMode === 'color' && local.box && (
                    <div className="m02-grp">
                      <span className="ctrl-label fl-help-label">
                        框内操作
                        <Info text="点击框内需清除的底色位置打取色点；切到「移选框」可整体拖动选框位置。" />
                      </span>
                      <Seg
                        label="框内操作"
                        value={localTool === 'box' ? 'box' : 'negative'}
                        options={[
                          { value: 'negative', label: '取色点' },
                          { value: 'box', label: '移选框' },
                        ]}
                        onChange={v => setLocalTool(v as typeof localTool)}
                      />
                    </div>
                  )}
                  {regionMode !== 'delete' && regionMode !== 'color' && local.box && (
                    <div className="m02-grp-stack">
                      <span className="ctrl-label fl-help-label">
                        框内操作
                        <Info text="绿点保留前景、红点去除背景，切到「移选框」可整体拖动选框；Alt+点击放反向点，点击已有标记删除。" />
                      </span>
                      <Seg
                        className="full"
                        label="框内操作"
                        value={localTool}
                        options={[
                          { value: 'positive', label: '前景点' },
                          { value: 'negative', label: '背景点' },
                          { value: 'box', label: '移选框' },
                        ]}
                        onChange={v => setLocalTool(v as typeof localTool)}
                      />
                    </div>
                  )}
                  {regionMode !== 'delete' && regionMode !== 'color' && pointState === 'unavailable' && (
                    <div className="m02-status-line">
                      <span>{modelMessage(app.models, 'sam2.1-tiny')}</span>
                      <button type="button" className="btn-secondary btn-compact" onClick={() => void app.retryModels()}>
                        重试
                      </button>
                    </div>
                  )}
                  {regionMode === 'delete' && deleteRegions.length > 0 && (
                    <div className="m02-status-line" role="status">
                      {regionDeleteLoading
                        ? `已圈选 ${deleteRegions.length} 处，正在扫描相连残影…`
                        : activeRegionDeletePreview?.outside.pixels
                          ? `已圈选 ${deleteRegions.length} 处 · 青色残影 ${activeRegionDeletePreview.outside.pixels.toLocaleString()} px`
                          : `已圈选 ${deleteRegions.length} 处 · 圈外无相连残影`}
                    </div>
                  )}
                </div>
                <div className="m02-dock-actions">
                  {regionMode === 'delete' ? (
                    <>
                      <button
                        type="button"
                        className="btn-secondary"
                        disabled={deleteRegions.length === 0 || busy}
                        onClick={() => { setDeleteRegions([]); setLiveLasso(null); setRegionDeleteState(null) }}
                      >
                        清空{deleteRegions.length > 0 ? ` (${deleteRegions.length})` : ''}
                      </button>
                      <button
                        type="button"
                        className={activeRegionDeletePreview && activeRegionDeletePreview.outside.pixels > 0 ? 'btn-secondary' : 'btn-primary'}
                        disabled={!activeRegionDeletePreview || regionDeleteLoading || stale || busy}
                        onClick={(e) => { triggerClickSpark(e); void run(() => applyRegionDelete('inside'), '正在删除圈内区域') }}
                      >
                        {busy ? '应用中…' : '只删圈内'}
                      </button>
                      {activeRegionDeletePreview && activeRegionDeletePreview.outside.pixels > 0 && (
                        <button
                          type="button"
                          className="btn-primary"
                          disabled={regionDeleteLoading || stale || busy}
                          onClick={(e) => { triggerClickSpark(e); void run(() => applyRegionDelete('expanded'), '正在连同高亮残影一起清除') }}
                        >
                          {busy ? '应用中…' : '连残影一起删'}
                        </button>
                      )}
                    </>
                  ) : (
                    <>
                      <button type="button" className="btn-secondary" disabled={!local.box}
                        onClick={() => { setLocal(blankLocal()); setLocalTool('box') }}>清空选框</button>
                      <button type="button" className="btn-primary" disabled={!local.box || stale ||
                        (regionMode === 'color' ? !local.guides.some(p => p.type === 'negative') : pointState !== 'available')}
                        onClick={(e) => { triggerClickSpark(e); void run(refineLocal, regionMode === 'color' ? '正在按底色清理框内背景…' : '正在执行 AI 局部重抠…', regionMode === 'color' ? 'edit' : 'ai') }}>{busy ? '修补中…' : '精修选区'}</button>
                    </>
                  )}
                </div>
              </fieldset>
            )}

            {mode === 'subject' && (
              <fieldset className="ctrl-card m02-panel-card m02-tool-controls" disabled={!rev}>
                <div className="m02-dock-groups">
                  {hasActiveEdgeFx && (
                    <div className="m02-status-line" role="status">
                      <span>已开启收边消融，建议先关闭再手动画笔</span>
                      <button type="button" className="btn-secondary btn-compact"
                        onClick={() => void run(restoreCleanEdgeBase, '正在还原无消融底图…', 'edit')}>
                        关闭消融
                      </button>
                    </div>
                  )}
                  <div className="m02-grp">
                    <span className="ctrl-label fl-help-label">
                      画笔
                      <Info text="保留刷从原图刷回误删前景，去除刷擦掉残留背景；松笔即时预览，确认后点击「应用修改」（快捷键 [ / ] 调半径）。" />
                    </span>
                    <Seg
                      value={tool === 'remove' ? 'remove' : 'restore'}
                      options={[
                        {value:'restore',label:'保留刷'},
                        {value:'remove',label:'去除刷'},
                      ]}
                      onChange={setTool}
                    />
                  </div>
                  {(tool === 'restore' || tool === 'remove') && (
                    <div className="m02-grp">
                      <span className="ctrl-label fl-help-label">
                        笔刷范围
                        <Info text="沿边扩选按轮廓自动吸附，避免伤到细线（单次最多 48 笔）；仅画过处只改笔尖经过的像素。" />
                      </span>
                      <SelectMenu aria-label="画笔范围"
                        value={strokeMode} onValueChange={selectStrokeMode}>
                        <Choice value="structured">沿边扩选</Choice>
                        <Choice value="pixel">仅画过处</Choice>
                      </SelectMenu>
                    </div>
                  )}
                  {(strokeMode === 'structured' || structuredStrokeCount > 0) && (
                    <div className="m02-stroke-quota">
                      <span className="section-meta">沿边扩选笔数</span>
                      <span className={'dot-num' + (structuredStrokeCount >= 40 ? ' fl-warn' : '')}>
                        {structuredStrokeCount} / {MAX_STRUCTURED_STROKES}
                      </span>
                    </div>
                  )}
                  {tool !== 'positive' && tool !== 'negative' && (
                    <Slider
                      label="笔刷半径"
                      min={1}
                      max={80}
                      unit="px"
                      defaultValue={14}
                      value={radius}
                      onChange={setRadius}
                    />
                  )}
                  {previewKey && (
                    <div className="m02-status-line" role="status">
                      <span>
                        {previewError || (brushPreview
                          ? (brushPreview.removed.pixels || brushPreview.restored.pixels ? '画布已标出变更范围' : '当前笔迹无像素变化')
                          : '正在预览变更范围…')}
                      </span>
                      {previewError && <button type="button" className="btn-secondary btn-compact"
                        onClick={() => setPreviewRetry(n => n + 1)}>重试</button>}
                    </div>
                  )}
                </div>
                <div className="m02-dock-actions">
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={!marks.length}
                    onClick={() => setMarks([])}
                  >
                    清空标记
                  </button>
                  <button
                    type="button"
                    className="btn-primary"
                    disabled={!canApplySubject}
                    onClick={() => run(edits, '正在应用画笔精修')}
                  >
                    {busy ? '应用中…' : '应用修改'}
                  </button>
                </div>
              </fieldset>
            )}

            {mode === 'fx' && (
              <div className="m02-fx-dock">
                <fieldset className="ctrl-card m02-panel-card m02-tool-controls" disabled={!rev}>
                  <div className="m02-card-head">
                    <span className="ctrl-label fl-help-label">
                      边缘清理
                      <Info text="边缘收边：正值向内缩掉毛边或白边，负值轻微外扩；去杂色边：消除半透明边缘残留的背景溢色。拖动可实时预览范围，满意后点击应用。" />
                    </span>
                    <div className="fl-inline" style={{ gap: 5 }}>
                      <button
                        type="button"
                        className="btn-secondary btn-compact"
                        disabled={!shrink && !decon}
                        onClick={() => {
                          setShrink(0)
                          setDecon(0)
                        }}
                      >
                        重置
                      </button>
                      <button
                        type="button"
                        className={(shrink !== 0 || decon !== 0 ? 'btn-primary' : 'btn-secondary') + ' btn-compact'}
                        disabled={!canApplyFx}
                        onClick={() => run(edits, '正在应用边缘调整…', 'edit')}
                      >
                        应用
                      </button>
                    </div>
                  </div>
                  <div className="m02-dock-groups">
                    {hasActiveEdgeFx && (shrink !== 0 || decon !== 0) && (
                      <div className="m02-status-line" role="status">
                        <span>已开启收边消融，建议先关闭再做边缘清理</span>
                        <button type="button" className="btn-secondary btn-compact"
                          onClick={() => void run(restoreCleanEdgeBase, '正在还原无消融底图…', 'edit')}>
                          关闭消融
                        </button>
                      </div>
                    )}
                    <Slider
                      label="边缘收边"
                      min={-2}
                      max={12}
                      defaultValue={0}
                      value={shrink}
                      unit="px"
                      onChange={setShrink}
                    />
                    <Slider
                      label="去杂色边"
                      min={0}
                      max={100}
                      defaultValue={0}
                      value={decon}
                      unit="%"
                      onChange={setDecon}
                    />
                    {previewKey && (shrink !== 0 || decon !== 0) && (
                      <div className="m02-status-line" role="status">
                        <span>
                          {previewError || (brushPreview
                            ? (brushPreview.removed.pixels || brushPreview.restored.pixels ? '画布已标出边缘变更范围' : '当前数值无边缘变化')
                            : '正在预览边缘变化…')}
                        </span>
                        {previewError && (
                          <button
                            type="button"
                            className="btn-secondary btn-compact"
                            onClick={() => setPreviewRetry(n => n + 1)}
                          >
                            重试
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </fieldset>
                <EffectsPanel active={app.page === '02'} onPatch={() => setShowSource(false)} />
              </div>
            )}
            </div>
          </MorphHeight>
          {floatMode && (() => {
            const debrisParts = parts.slice(1)
            const hasAnything = debrisParts.length > 0 || dustInfo.count > 0
            const summaryBits: string[] = []
            if (debrisParts.length > 0) summaryBits.push(`可见 ${remove.length}/${debrisParts.length}`)
            if (dustInfo.count > 0) summaryBits.push(`微尘 ${dustInfo.count.toLocaleString()}`)
            return (
              <div className="ctrl-card m02-panel-card m02-parts-card">
                <div className="m02-card-head">
                  <span className="ctrl-label fl-help-label">
                    孤立碎点
                    <Info text="红框标出画面外可见的孤立碎块；「边缘隐形微尘」是不透明度低于 6% 的肉眼难见残影噪点，清理可防止描边起毛刺或撑大画布边界。" />
                  </span>
                  <span className="m02-card-tag dot-num">
                    {summaryBits.length > 0 ? summaryBits.join(' · ') : '画面干净'}
                  </span>
                </div>
                {hasActiveEdgeFx && hasAnything && (
                  <div className="m02-status-line" role="status">
                    <span>已开启收边消融，建议先关闭再清碎点</span>
                    <button type="button" className="btn-secondary btn-compact"
                      onClick={() => void run(restoreCleanEdgeBase, '正在还原无消融底图…', 'edit')}>
                      关闭消融
                    </button>
                  </div>
                )}
                {!hasAnything ? (
                  <span className="section-meta">未检测到多余的孤立碎块或边缘微尘。</span>
                ) : (
                  <>
                    {dustInfo.count > 0 && (
                      <label className="m02-dust-row">
                        <Check
                          aria-label="清理边缘隐形微尘"
                          checked={clearDust}
                          onChange={setClearDust}
                        />
                        <span>清理边缘隐形微尘</span>
                        <small className="section-meta dot-num">
                          {dustInfo.count.toLocaleString()} 处 · {dustInfo.pixels.toLocaleString()}px
                        </small>
                      </label>
                    )}
                    {chooser && debrisParts.length > 0 && (
                      <div className="fl-parts">
                        {debrisParts.map((p) => (
                          <label key={p.id}>
                            <Check
                              aria-label={'移除碎点 ' + p.id}
                              checked={remove.includes(p.id)}
                              onChange={() =>
                                setRemove((a) =>
                                  a.includes(p.id)
                                    ? a.filter((n) => n !== p.id)
                                    : [...a, p.id],
                                )
                              }
                            />
                            <span>#{p.id} · {p.area_px}px</span>
                          </label>
                        ))}
                      </div>
                    )}
                  </>
                )}
                <div className="m02-dock-actions">
                  {debrisParts.length > 0 && (
                    <button
                      type="button"
                      className="btn-secondary btn-compact"
                      onClick={() => setChooser((v) => !v)}
                    >
                      {chooser ? '收起明细' : `碎块明细 (${debrisParts.length})`}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn-secondary btn-compact"
                    onClick={() => {
                      setFloatMode(false)
                      setChooser(false)
                      setParts([])
                      setRemove([])
                      setDustInfo({ count: 0, pixels: 0 })
                      setClearDust(false)
                    }}
                  >
                    {hasAnything ? '取消' : '收起'}
                  </button>
                  {hasAnything && (
                    <button
                      type="button"
                      className="btn-primary btn-compact"
                      disabled={!rev || stale || (remove.length === 0 && !clearDust)}
                      onClick={() => {
                        if (hasNonComponentDraft) {
                          protectDraft()
                          return
                        }
                        void run(applyComponentsClean, '正在清除选中碎点与边缘微尘…', 'edit')
                      }}
                    >
                      应用清除
                    </button>
                  )}
                </div>
              </div>
            )
          })()}
          {stale && (
            <button type="button" className="btn-secondary" disabled={!rev} onClick={() => run(rebaseDraft, '正在同步未应用草稿…', 'edit')}>
              原图已更新 · 点击同步未应用的画笔和碎点
            </button>
          )}
          <PalettePanel
            busy={busy}
            onSave={async (overrides) => {
              if (rev) await run(() => choosePalette(rev, overrides), '正在保存五色配比…', 'io')
            }}
            onReset={async () => {
              if (!rev) return
              await run(async () => {
                await choosePalette(rev, {}, project, true)
                notify('已从当前立绘重新提取五色')
              }, '正在从当前立绘提取五色…', 'io')
            }}
          />
          </div>
      </fieldset>
      {workingChoice &&
        <WorkingCopyConflict conflict={workingChoice.conflict} onKeep={() => setWorkingChoice(null)} onLoad={() => {
          setWorkingChoice(null)
          void run(() => loadExternal(workingChoice, true), '正在载入外部精修图片')
        }} />}
      {app.page === '02' && guidedChoices && guidedChoices.parent === rev && guidedChoices.scope === imageIdentity &&
        <GuidedMatteChoice items={guidedChoices.items}
          busy={busy}
          onDismiss={() => setGuidedChoices(null)}
          onChoose={item => run(async () => {
            if (busy) return
            await applyMatteRevision(item.artwork)
            setGuidedChoices(null)
            notify('已采用抠图结果，可撤销')
          }, '正在应用所选抠图结果')} />}
    </div>
  )
}
