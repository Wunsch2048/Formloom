import { Check, Choice, Info, SelectMenu } from './controls'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal, flushSync } from 'react-dom'
import { HsvControls, colorHex, rgbHex, type RGB } from './editorTools'
import { api, launchWorkingCopy, pickFile, workingCopyEditor } from './api'
import { runInstallAiModels, type AiModelsProgress } from './aiModels'
import { prepareArtwork, useImageDrop } from './imageDrop'
import { bitmapAsset } from './markMedia'
import { fitArtworkWidth } from './studioPlacement'
import { useApp } from './store'
import { Seg } from './ui'
import type { Data } from './types'
import {
  choices,
  ArtImage,
  ColorSelector,
  faces,
  Slider,
  useArtImage,
  isArtImageReady,
} from './artTools'
import { rememberBackingColor } from './backingColor'
import { clearFaceEffects, draftFaceEffects, flushFaceEffects } from './effectQueue'
import { faceLimit, initialFaceBudget } from './faceBudget'
import { useMatteZoom } from './useMatteZoom'
import { MorphHeight, RollingNumber, StatusMark } from './motion/MicroPrimitives'
import { triggerClickSpark } from './motion/MotionPrimitives'
import './artPages.css'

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

type GuidedCandidate = { kind: 'original' | 'standard' | 'near'; artwork: Data }
type WorkingCopyChoice = { scope: object; handle: string; current: string; candidate: string; conflict: boolean }

function WorkingCopyConflict({conflict, onKeep, onLoad}: {
  conflict: boolean; onKeep: () => void; onLoad: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const node = dialog.current
    if (node && !node.open) node.showModal()
    return () => { if (node?.open) node.close() }
  }, [])
  return <dialog ref={dialog} className="panel fl-confirm" aria-labelledby="m02-ps-conflict"
    onCancel={event => { event.preventDefault(); onKeep() }}>
    <h2 id="m02-ps-conflict">{conflict ? '当前稿与外部副本都已修改' : '当前稿有未应用的修改'}</h2>
    <p>载入外部副本会替换当前画面并清除未应用的笔迹。已应用的修改可用「撤销」找回。</p>
    <div className="fl-inline">
      <button type="button" className="btn-secondary" onClick={onKeep} autoFocus>保留当前稿</button>
      <button type="button" className="btn-primary" onClick={onLoad}>载入外部副本</button>
    </div>
  </dialog>
}

function GuidedMatteChoice({items, onChoose, onDismiss}: {
  items: GuidedCandidate[]
  onChoose: (item: GuidedCandidate) => void
  onDismiss: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [light, setLight] = useState(true)
  useEffect(() => {
    const node = dialog.current
    if (node && !node.open) node.showModal()
    return () => { if (node?.open) node.close() }
  }, [])
  const titles = {original: '保留原图', standard: '标准抠图', near: '近色去背景'}
  return <dialog ref={dialog} className="panel m02-guided-choice" aria-label="选择抠图结果"
    onCancel={e => { e.preventDefault(); onDismiss() }}>
    <div className="fl-inline m02-guided-heading">
      <div className="m02-guided-title">
        <h2>选择抠图结果</h2>
        <span className="section-meta">检测到多个可行方案，可切换浅 / 深底色对比发丝与边缘后采用</span>
      </div>
      <button type="button" className="btn-secondary" aria-pressed={light} onClick={() => setLight(!light)}>
        {light ? '切换深底' : '切换浅底'}
      </button>
    </div>
    <div className="m02-guided-grid">
      {items.map(item => <section key={item.kind}>
        <div className="m02-guided-frame" data-light={light}>
          <ArtImage path={'/artwork/' + item.artwork.id + '/image'} alt={titles[item.kind]} />
        </div>
        <button type="button" className="btn-secondary" onClick={() => onChoose(item)}>
          {'采用 · ' + titles[item.kind]}
        </button>
      </section>)}
    </div>
    <button type="button" className="btn-secondary m02-guided-cancel" onClick={onDismiss} autoFocus>保留当前稿</button>
  </dialog>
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
          fill={change === 'removed' ? 'var(--nothing-red)' : 'var(--ok)'}/>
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
const readyFx = new Map<string,string>()
function effectSignature(base: string, options: Data, project: Data) {
  const accent = options.style === 'lineart' && options.lineColor === 'accent'
    ? [project.palette?.asset, project.palette?.colors?.accent?.hex] : null
  return JSON.stringify([base, options.edge || 'none', options.region || 'canvas_edges',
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

function useOperation() {
  const { notify } = useApp()
  const [busy, setBusy] = useState(false)
  const [busyLabel, setBusyLabel] = useState('')
  const [elapsed, setElapsed] = useState(0)
  const lock = useRef(false)
  const timerRef = useRef(0)
  useEffect(() => () => { if (timerRef.current) window.clearInterval(timerRef.current) }, [])
  return {
    busy,
    busyLabel,
    elapsed,
    run: async (fn: () => Promise<void>, label = '正在处理画面') => {
      if (lock.current) return
      lock.current = true
      const started = performance.now()
      setBusy(true)
      setBusyLabel(label)
      setElapsed(0)
      if (timerRef.current) window.clearInterval(timerRef.current)
      timerRef.current = window.setInterval(() => {
        setElapsed((performance.now() - started) / 1000)
      }, 200)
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
        setElapsed(0)
      }
    },
  }
}

function backingSpec(opts: Data) {
  const angle = ((opts.angle ?? 45) * Math.PI) / 180,
    dist = opts.distance ?? 11
  return {
    mode: opts.backMode === 'accent' ? 'outline' : (opts.backMode ?? 'none'),
    dx: Math.round(Math.cos(angle) * dist),
    dy: Math.round(Math.sin(angle) * dist),
    opacity: (opts.opacity ?? 32) / 100,
    shade: opts.shadowColor === '#404040' ? 'gray' : 'black',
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
    shadowColor: config.shade === 'gray' ? '#404040' : '#000000',
    outlineWidth: config.width_px ?? 10,
  }
}

export function useFaceEffects() {
  const { project, side, faceOptions, setFaceOptions, isActiveProject, mutateProject, notify } =
    useApp()
  const face = project?.faces[side] || {},
    opts: Data = { ...appliedSettings(face), ...faceOptions }
  const rev = face.artwork_revision as string | undefined
  const effectKey = (project?.id || '') + '/' + side
  function patch(delta: Data) {
    if (!project) return
    const next = { ...opts, ...delta }
    const previous = appliedFx.get(effectKey)
    const base = rev && ((previous?.revision === rev && previous?.base) ||
      (opts.effectResult === rev && opts.effectBase) || rev)
    const cached = project && base && readyFx.get(effectSignature(base,next,project))
    if (cached && isArtImageReady('/artwork/' + cached + '/image')) {
      flushSync(() => setFaceOptions(delta))
    } else setFaceOptions(delta)
    draftFaceEffects(
      effectKey,
      () => apply(next),
      (e) => {
        if (!isActiveProject(project.id)) return
        notify(e instanceof Error ? e.message : String(e))
      },
    )
  }
  async function apply(options: Data) {
    if (!project || !rev || !isActiveProject(project.id)) return
    const path = '/projects/' + project.id + '/faces/' + side
    const live = (await api('/projects/' + project.id)).faces[side]
    if (!isActiveProject(project.id)) return
    const previous = appliedFx.get(effectKey)
    if (
      live.asset_id !== face.asset_id ||
      (live.artwork_revision !== rev &&
        previous?.revision !== live.artwork_revision)
    )
      throw Error('车面立绘已更新，请重新核对效果')
    const base =
      (previous?.revision === live.artwork_revision && previous?.base) ||
      (options.effectResult === rev && options.effectBase) ||
      rev
    const signature = effectSignature(base, options, project)
    const same =
      previous?.signature === signature &&
      previous?.revision === live.artwork_revision
    const cached = readyFx.get(signature)
    let current = same ? live.artwork_revision : (cached || base)
    if (!same && !cached && options.edge && options.edge !== 'none') {
      const r = await api('/artwork/' + current + '/edge-treatment', {
        style: options.edge,
        region: options.region || 'canvas_edges',
        radius_px: options.edgeRadius ?? 18,
      })
      if (!isActiveProject(project.id)) return
      current = r.artwork.id
    }
    if (!same && !cached && options.style === 'lineart') {
      const r = await api('/artwork/' + current + '/lineart', {
        method: 'auto',
        line_color: options.lineColor || 'black',
        background: options.lineBg || 'transparent',
        project_id: project.id,
      })
      if (!isActiveProject(project.id)) return
      current = r.artwork.id
    }
    let result = project
    if (current !== live.artwork_revision) {
      if (!isActiveProject(project.id)) return
      try {
        result = await mutateProject(path + '/artwork', {
          artwork_revision: current,
        })
      } catch (e) {
        if (!isActiveProject(project.id)) return
        throw e
      }
    }
    if (!isActiveProject(project.id)) return
    rememberEffect(signature,current)
    // Revision creation and binding are independent immutable operations. Remember the clean root before writing the underlay.
    setFaceOptions({ effectBase: base, effectResult: current }, effectKey)
    appliedFx.set(effectKey, { base, revision: current, signature })
    const cfg = backingSpec(options)
    const backing = result.faces[side].backing || live.backing
    if (
      (cfg.mode !== 'none' || backing) &&
      (backing?.asset !== result.faces[side].prepared_asset ||
        Object.entries(cfg).some(([k, v]) => backing?.config[k] !== v))
    ) {
      if (!isActiveProject(project.id)) return
      try {
        await mutateProject(path + '/backing', cfg)
      } catch (e) {
        if (!isActiveProject(project.id)) return
        throw e
      }
    }
    if (!isActiveProject(project.id)) return
    rememberBackingColor(project.id, side, options.shadowColor)
  }
  return { project, rev, opts, patch }
}

export function EffectsPanel({ lockedPreGen = false }: { lockedPreGen?: boolean } = {}) {
  const { project, rev, opts, patch } = useFaceEffects()
  const hasShell = Boolean(project?.vehicle?.ordinal)
  return (
    <fieldset className="ctrl-card fl-effects" disabled={!rev || lockedPreGen}>
      <div className="fx-row">
        <span className="ctrl-label fl-help-label">
          收边消融{' '}
          <Info
            text={
              hasShell
                ? '向内收去半透明边缘，减轻贴到深色车漆时出现的浅色边。较强设置可能削掉细发丝。'
                : '向内收去半透明边缘，减轻贴到深色底面时出现的浅色边。较强设置可能削掉细发丝。'
            }
          />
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
        <div className="fl-inline">
          <SelectMenu
            aria-label="消融范围"
            value={opts.region || 'canvas_edges'}
            onValueChange={value => patch({ region: value })}
          >
            <Choice value="canvas_edges">截断边</Choice>
            <Choice value="outline">外轮廓</Choice>
          </SelectMenu>
          <Slider
            label="宽度"
            min={2}
            max={128}
            unit="px"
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
              aria-valuemax={360}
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
                        ? 360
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
            value={opts.distance}
            onChange={(n) => patch({ distance: n })}
          />
          <Slider
            label="透明度"
            min={20}
            max={45}
            unit="%"
            value={opts.opacity}
            onChange={(n) => patch({ opacity: n })}
          />
          <ColorSelector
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
          value={opts.outlineWidth}
          onChange={(n) => patch({ outlineWidth: n })}
        />
      )}
      <div className="divider" />
      <div className="fx-row">
        <span className="ctrl-label fl-help-label">画面风格 <Info text={lockedPreGen ? '生图结束后可切换画面风格。' : '改变预处理后用于生成的画面。切回全彩可恢复原始显示。'} /></span>
        <Seg
          value={opts.style ?? 'color'}
          options={[
            { value: 'color', label: '全彩', disabled: lockedPreGen },
            { value: 'lineart', label: '纯线稿', disabled: lockedPreGen },
          ]}
          onChange={(v) => !lockedPreGen && patch({ style: v })}
        />
      </div>
      {opts.style === 'lineart' && !lockedPreGen && (
        <div className="fl-inline">
          <SelectMenu
            aria-label="线稿颜色"
            value={opts.lineColor || 'black'}
            onValueChange={value => patch({ lineColor: value })}
          >
            <Choice value="black">黑线</Choice>
            <Choice value="white">白线</Choice>
            <Choice value="accent">强调色线</Choice>
          </SelectMenu>
          <SelectMenu
            aria-label="线稿背景"
            value={opts.lineBg || 'transparent'}
            onValueChange={value => patch({ lineBg: value })}
          >
            <Choice value="transparent">透明底</Choice>
            <Choice value="solid">实底</Choice>
          </SelectMenu>
        </div>
      )}
    </fieldset>
  )
}

function PalettePanel({
  onSave,
  busy,
}: {
  onSave: (env?: string, overrides?: Data) => Promise<void>
  busy: boolean
}) {
  const { project, side, faceOptions, setFaceOptions, notify, page } = useApp()
  const hasShell = Boolean(project?.vehicle?.ordinal)
  const roleLabel = (k: string) => (!hasShell && k === 'paint' ? '底色' : roles[k])
  const colors = project?.palette?.colors || {}
  const [open, setOpen] = useState(''),
    [hex, setHex] = useState('#000000'),
    [previewHex, setPreviewHex] = useState<string | null>(null),
    [pickerOpen, setPickerOpen] = useState(false),
    [popPos, setPopPos] = useState<{ left: number; top: number }>({ left: 16, top: 16 })
  const swatchBtnRef = useRef<HTMLButtonElement>(null)
  const popRef = useRef<HTMLDivElement>(null)
  const toRgb = (value: string): RGB => {
    const clean = value.trim().replace(/^#/, '')
    if (/^[\da-f]{6}$/i.test(clean)) return rgbHex('#' + clean)
    if (/^[\da-f]{3}$/i.test(clean)) return rgbHex('#' + [...clean].map((c) => c + c).join(''))
    return [0, 0, 0]
  }
  useEffect(() => {
    setOpen('')
    setPickerOpen(false)
    setPreviewHex(null)
  }, [project?.id, side])
  useEffect(() => {
    if (!open) {
      setPickerOpen(false)
      setPreviewHex(null)
    }
  }, [open])
  useEffect(() => {
    if (page !== '02') {
      setPickerOpen(false)
      setPreviewHex(null)
    }
  }, [page])
  useLayoutEffect(() => {
    if (!pickerOpen || page !== '02') return
    const place = () => {
      const btn = swatchBtnRef.current
      const pop = popRef.current
      if (!btn || !pop) return
      const rect = btn.getBoundingClientRect()
      const w = pop.offsetWidth || 240
      const h = pop.offsetHeight || 320
      const gap = 8
      const left = Math.max(gap, Math.min(rect.left, window.innerWidth - w - gap))
      const below = rect.bottom + gap
      const top = below + h <= window.innerHeight - gap
        ? below
        : Math.max(gap, rect.top - h - gap)
      setPopPos({ left, top })
    }
    place()
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [pickerOpen, open, page])
  useEffect(() => {
    if (!pickerOpen || page !== '02') return
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node
      if (!popRef.current?.contains(target) && !swatchBtnRef.current?.contains(target)) {
        setPickerOpen(false)
        setPreviewHex(null)
      }
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        setPickerOpen(false)
        setPreviewHex(null)
      }
    }
    window.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [pickerOpen, page])
  const liveHex = previewHex || hex
  return (
    <div className="ctrl-card fl-palette">
      <div className="ctrl-head">
        <span className="ctrl-label">五色配比</span>
        <div className="fl-inline">
          <span className="section-meta">锁主色</span>
          <button
            className="switch"
            role="switch"
            aria-label="锁主色"
            aria-checked={Boolean(faceOptions.lockColor)}
            onClick={() =>
              setFaceOptions({ lockColor: !faceOptions.lockColor })
            }
          />
          <button
            className="btn-secondary"
            disabled={busy || !project?.faces[side]?.artwork_revision}
            onClick={async () => {
              try {
                const p = await pickFile('image')
                if (p) {
                  const a = await bitmapAsset(p)
                  await onSave(a.asset_id)
                }
              } catch (e) {
                notify(String(e))
              }
            }}
          >
            吸色
          </button>
        </div>
      </div>
      {!Object.keys(colors).length &&
        project?.faces[side]?.artwork_revision && (
          <button
            type="button"
            className="btn-secondary"
            disabled={busy}
            onClick={() => void onSave()}
          >
            从当前立绘提取五色
          </button>
        )}
      <div className="m02-color-bar">
        {Object.keys(roles).map((k) => (
          <span
            key={k}
            style={{
              background: (open === k ? liveHex : colors[k]?.hex) || 'var(--line)',
              flex: Math.max(0.1, colors[k]?.area_fraction || 0.2),
            }}
          />
        ))}
      </div>
      <div className="palette-rows">
        {Object.entries(roles).map(([k]) => (
          <button
            key={k}
            className="fl-palette-row"
            disabled={!colors[k] || busy}
            onClick={() => {
              setHex(colors[k].hex)
              setPreviewHex(null)
              setPickerOpen(false)
              setOpen(open === k ? '' : k)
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
      {open && (
        <div className="fl-inline">
          <button
            ref={swatchBtnRef}
            type="button"
            className="btn-secondary"
            disabled={busy}
            aria-label={roleLabel(open) + '拾色器'}
            aria-haspopup="dialog"
            aria-expanded={pickerOpen}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
            onClick={() => setPickerOpen((v) => !v)}
          >
            <span
              aria-hidden="true"
              style={{
                width: 14,
                height: 14,
                borderRadius: '50%',
                background: liveHex,
                border: '1px solid var(--line-strong)',
                flex: 'none',
              }}
            />
            <code className="dot-num" style={{ fontSize: 11 }}>{liveHex.toUpperCase()}</code>
          </button>
          <button
            type="button"
            className="btn-primary"
            disabled={busy}
            onClick={() => {
              void onSave(project?.palette?.asset, { [open]: liveHex })
              setPickerOpen(false)
              setPreviewHex(null)
              setOpen('')
            }}
          >
            应用{roleLabel(open)}
          </button>
        </div>
      )}
      {page === '02' && open && pickerOpen && createPortal(
        <div
          ref={popRef}
          role="dialog"
          aria-label={roleLabel(open) + ' HSV 拾色器'}
          className="ed-popup ed-hsv-popup"
          style={{ left: popPos.left, top: popPos.top }}
        >
          <div className="ed-hsv-head">
            <span className="ctrl-label">{roleLabel(open)} · {liveHex.toUpperCase()}</span>
            <button
              type="button"
              className="ed-icon-action"
              aria-label="关闭拾色器"
              onClick={() => {
                setPickerOpen(false)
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
          <div className="fl-ed-actions" style={{ justifyContent: 'flex-end', marginTop: 8 }}>
            <button
              type="button"
              className="btn-secondary btn-compact"
              onClick={() => {
                setPickerOpen(false)
                setPreviewHex(null)
              }}
            >
              关闭
            </button>
            <button
              type="button"
              className="btn-primary btn-compact"
              disabled={busy}
              onClick={() => {
                void onSave(project?.palette?.asset, { [open]: liveHex })
                setPickerOpen(false)
                setPreviewHex(null)
                setOpen('')
              }}
            >
              应用{roleLabel(open)}
            </button>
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
  const { busy, busyLabel, elapsed, run } = useOperation(),
    face = project?.faces[side] || {},
    rev = face.artwork_revision as string | undefined,
    path = '/projects/' + project?.id + '/faces/' + side
  const sideLabel = faces.find((f) => f.value === side)?.label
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
    [remove, setRemove] = useState<number[]>([])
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
  const previousFx = appliedFx.get((project?.id || '') + '/' + side)
  const effectBase = rev && ((previousFx?.revision === rev && previousFx?.base) ||
    (faceOptions.effectResult === rev && faceOptions.effectBase))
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
    [hoverPixel, setHoverPixel] = useState<Pixel | null>(null),
    [hoveredPoint, setHoveredPoint] = useState<number | null>(null),
    [hoveredDeleteIdx, setHoveredDeleteIdx] = useState<number | null>(null),
    [draggingGuide, setDraggingGuide] = useState(false),
    image = useRef<HTMLImageElement>(null),
    url = useArtImage(displayRev ? '/artwork/' + displayRev + '/image' : undefined, undefined, undefined, true)
  const [dragBox, setDragBox] = useState<Rect | null>(null)
  const comparing = showSource && (mode === 'bg' || mode === 'subject' || mode === 'local')
  const sourceUrl = useArtImage(comparing && rev ? '/artwork/' + rev + '/image?view=source' : undefined, rev)
  const visibleUrl = comparing ? sourceUrl : url
  const imageIdentity = JSON.stringify([project?.id, side, face.asset_id])
  const last = useRef({ project: project?.id, side, source: face.asset_id, rev })
  const draftMatches = last.current.project === project?.id && last.current.side === side &&
    last.current.source === face.asset_id && last.current.rev === rev
  const [previewRetry, setPreviewRetry] = useState(0)
  const [previewState, setPreviewState] = useState<{key: string; result?: BrushPreview; error?: string}>()
  const previewQueue = useRef(Promise.resolve())
  const [stale, setStale] = useState(false)
  const previewPath = rev && '/artwork/' + rev + '/edits'
  const previewBody = previewPath && draftMatches && app.page === '02' && (mode === 'subject' || mode === 'fx') && !stale && strokes.length
    ? JSON.stringify({
        strokes, remove_components: remove, lock_strokes: true, shrink_px: shrink, decontaminate: decon / 100,
        positive_xy: points.filter(p => p.type === 'positive').map(p => p.p),
        negative_xy: points.filter(p => p.type === 'negative').map(p => p.p),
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
    previewQueue.current = previewQueue.current.then(async () => {
      if (!active) return
      try {
        const result = await api<BrushPreview>(previewPath + '/preview', JSON.parse(previewBody))
        if (active) setPreviewState({key: previewKey, result})
      } catch (err) {
        if (active) setPreviewState({key: previewKey, error: err instanceof Error ? err.message : String(err)})
      }
    })
    return () => { active = false }
  }, [previewKey, previewPath, previewBody])
  const canZoom = Boolean(visibleUrl || url)
  const isDrawingMode = mode === 'subject' || mode === 'local'
  const zoom = useMatteZoom(canZoom, imageIdentity, !isDrawingMode)
  const recentImages = useRef<{key:string; urls:string[]}>({key:'',urls:[]})
  const artFrames = visibleUrl ? Array.from(new Set([
    ...(recentImages.current.key === imageIdentity ? recentImages.current.urls : []), visibleUrl,
  ])).slice(-3) : []
  useLayoutEffect(() => {
    if (visibleUrl) recentImages.current = {key:imageIdentity,urls:artFrames}
  }, [visibleUrl, imageIdentity])
  const [dims, setDims] = useState([1, 1])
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
    setHoverPixel(null)
    setHoveredPoint(null)
    setHoveredDeleteIdx(null)
    setDraggingGuide(false)
    setShowSource(false)
    if (
      sameSource &&
      prev.rev !== rev &&
      rev !== expected.current &&
      (points.length || strokes.length || remove.length || shrink || decon)
    ) {
      setStale(true)
      setBoxes([])
      return
    }
    setStale(false)
    setParts([])
    setRemove([])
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
    void choosePalette(rev, undefined, {}, project).catch(() => {})
  }, [project?.id, side, rev])
  async function resetArt() {
    if (!project || !face.asset_id) return
    if (protectDraft()) return
    clearFaceEffects(project.id + '/' + side)
    const scope = operationScope.current
    const targetFace = faceScope.current
    const r = await api('/assets/' + face.asset_id + '/prepare', {})
    if (scope !== operationScope.current) return
    await bind(r)
    if (targetFace !== faceScope.current) return
    setFaceOptions({
      effectBase: r.id,
      effectResult: r.id,
      edge: 'none',
      style: 'color',
      backMode: 'none',
    }, project.id + '/' + side)
    if (face.backing) {
      await mutateProject(path + '/backing', { mode: 'none' }).catch(() => {})
      if (targetFace !== faceScope.current) return
    }
    setMarks([])
    setUndoSteps([])
    setRemove([])
    setParts([])
    setFloatMode(false)
    setChooser(false)
    setShrink(0)
    setDecon(0)
    notify('已重置为原始立绘')
  }
  async function clearSlot(targetSide: string) {
    if (!project) return
    if (targetSide === side && protectDraft()) return
    clearFaceEffects(project.id + '/' + targetSide)
    const target = project.faces[targetSide] || {}
    await mutateProject('/projects/' + project.id + '/faces/' + targetSide, {
      asset_id: null,
      occupied_layers: target.occupied_layers || 0,
      budget: target.budget || 1000,
      placement: target.placement,
    })
    setFaceOptions({
      effectBase: undefined,
      effectResult: undefined,
      edge: 'none',
      style: 'color',
      backMode: 'none',
    }, project.id + '/' + targetSide)
    notify('已清空该槽位立绘')
  }
  async function bind(row: Data, working?: WorkingCopyChoice & { replace: boolean }) {
    if (!project) return
    expected.current = row.id
    const changed = await mutateProject(path + '/artwork', {
      artwork_revision: row.id,
      ...(working && {
        working_copy: working.handle, expected_artwork: working.current, replace_current: working.replace,
      }),
    })
    if (working && changed.faces?.[side]?.artwork_revision !== row.id) return false
    setFaceOptions({
      effectBase: row.id,
      effectResult: row.id,
      edge: 'none',
      style: 'color',
    })
    if (face.backing) {
      const refresh = mutateProject(path + '/backing', face.backing.config)
      if (working) void refresh.catch(() => notify('已载入外部修改，底影刷新失败'))
      else await refresh.catch((err) => notify('立绘已更新，底影刷新失败：' + (err instanceof Error ? err.message : String(err))))
    }
    return true
  }
  async function applyMatteRevision(row: Data) {
    if (!rev || row.id === rev) return
    await bind(row)
    setUndoSteps(steps => [...steps.slice(-31), {scope: imageIdentity, from: rev, to: row.id}])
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
        notify('圈选预览失败：' + (err instanceof Error ? err.message : String(err)))
      })
      .finally(() => {
        if (!cancelled) setRegionDeleteLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [regionDeleteKey, rev, deleteRegions, regionDeleteNonce])
  const hasLocalDraft = mode === 'local' && (!!local.box || deleteRegions.length > 0)
  const hasDraft = hasLocalDraft || Boolean(marks.length || remove.length || shrink || decon)
  function protectDraft() {
    if (!hasDraft) return false
    notify(hasLocalDraft
      ? '选区还未应用。请先处理选区，或按 Esc 清空。'
      : '请先应用或清空当前画笔、碎点和边缘调整。')
    return true
  }
  async function undoMatte() {
    if (mode === 'local' && regionMode === 'delete' && deleteRegions.length > 0) {
      setDeleteRegions((prev) => prev.slice(0, -1))
      setRegionDeleteState(null)
      return
    }
    if (hasLocalDraft) {
      if (local.guides.length) setLocal({...local, guides: local.guides.slice(0, -1)})
      else { setLocal(blankLocal()); setLocalTool('box') }
      return
    }
    if (marks.length) { setMarks(marks.slice(0,-1)); return }
    if (!canUndoApplied) return
    const step = undoSteps.at(-1)!
    await bind({id: step.from})
    setUndoSteps(steps => steps.slice(0, -1))
    notify('已撤销上一步抠图修改')
  }
  async function choosePalette(
    art: string,
    env?: string,
    overrides: Data = {},
    currentProject = project,
  ) {
    if (!currentProject) return
    const keep: Data = {}
    Object.entries(currentProject.palette?.colors || {}).forEach(([key, color]) => {
      if (
        (color as Data).source === 'manual' ||
        (key === 'primary' && Boolean(faceOptions.lockColor))
      )
        keep[key] = (color as Data).hex
    })
    const body = {
      artwork_revision: art,
      environment_asset: env === undefined ? (currentProject.palette?.asset ?? null) : (env || null),
      overrides: { ...keep, ...overrides },
    }
    await api('/artwork/' + art + '/palette', body)
    await mutateProject('/projects/' + currentProject.id + '/palette', body)
  }
  async function importArt(dropped?: File, targetSide: typeof side = side) {
    if (protectDraft()) return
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
    const prepared = await prepareArtwork(dropped)
    if (!prepared || scopeChanged()) return
    const { assetId, artwork: r, size } = prepared
    const current = await app.ensureProject()
    if (
      faceScope.current === null ||
      activeFaceRef.current.page !== '02' ||
      activeFaceRef.current.side !== targetSide ||
      activeFaceRef.current.bootAttempt !== originBootAttempt ||
      (originProjectId !== null && activeFaceRef.current.projectId !== originProjectId)
    ) return
    const face = current.faces[targetSide],
      path = '/projects/' + current.id + '/faces/' + targetSide
    let placement = face.placement
    if (
      !face.asset_id &&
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
    const marks = (face.marks || []).reduce((sum: number, mark: Data) => sum + Number(mark.layers || 0), 0)
    const ultraActive = Boolean(settings.ultraLayers && caps?.ultra_layers?.supported)
    const effectiveSafeLimit = ultraActive ? 3000 : settings.safeLimit
    const max = Math.min(
      faceLimit(targetSide) - (face.occupied_layers || 0) - marks,
      effectiveSafeLimit, caps?.modes?.quality?.max_capacity || 2500,
    )
    if (max < 3) throw Error('当前车面不足 3 层，请先空出一些车面预算')
    clearFaceEffects(current.id + '/' + targetSide)
    await mutateProject(path, {
      asset_id: assetId,
      occupied_layers: face.occupied_layers || 0,
      budget: initialFaceBudget(targetSide, face, max),
      placement,
    })
    await mutateProject(path + '/artwork', { artwork_revision: r.id })
    setFaceOptions({
      effectBase: r.id,
      effectResult: r.id,
      edge: 'none',
      style: 'color',
      backMode: 'none',
    }, current.id + '/' + targetSide)
    await choosePalette(r.id, undefined, {}, current)
    notify('立绘和五色卡已载入')
  }
  async function loadComponents() {
    const scope = operationScope.current
    const r = await api('/artwork/' + rev + '/components')
    if (scope !== operationScope.current) return
    const sorted = (r.components as Data[])
      .slice()
      .sort((a, b) => b.area_px - a.area_px)
    setParts(sorted)
    setFloatMode(true)
    setRemove(
      sorted
        .filter(
          (p, i) => i > 0 && p.area_px < Math.max(16, sorted[0].area_px * 0.01),
        )
        .map((p) => p.id),
    )
  }
  async function rebaseDraft() {
    const scope = operationScope.current
    if (remove.length) {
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
      setChooser(true)
    }
    setStale(false)
  }
  async function edits() {
    const scope = operationScope.current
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
    const marks = points.filter(
      (p) => p.type === 'positive' || p.type === 'negative',
    )
    let art = rev, selected = remove
    if (marks.length) {
      if (!marks.some(mark => mark.type === 'positive')) {
        notify('请先在要保留的人物或物件上点一个前景点')
        return
      }
      const r = await api('/artwork/' + art + '/refine', {
        positive_xy: marks.filter((p) => p.type === 'positive').map((p) => p.p),
        negative_xy: marks.filter((p) => p.type === 'negative').map((p) => p.p),
      })
      if (scope !== operationScope.current) return
      art = r.artwork.id
      if (remove.length && art !== rev) {
        const refined = await api('/artwork/' + art + '/components')
        const previous = parts.filter((part) => remove.includes(part.id))
        selected = (refined.components as Data[]).filter((part) =>
          previous.some((old) => old.area_px === part.area_px && String(old.bbox_xywh) === String(part.bbox_xywh)),
        ).map((part) => part.id)
      }
    }
    if (scope !== operationScope.current) return
    const r = selected.length || shrink || decon
      ? await api('/artwork/' + art + '/edits', {
        remove_components: selected, shrink_px: shrink, decontaminate: decon / 100,
      })
      : {id: art}
    if (scope !== operationScope.current) return
    await applyMatteRevision(r)
    const changed = remove.length - selected.length
    notify(changed > 0 ? `已应用修改，${changed} 个形状已变化的碎点请重新勾选` : '已保存预处理修订')
  }
  async function external() {
    const scope = operationScope.current
    if (!scope || !rev) return
    if (checkout) {
      const result = await api(path + '/artwork/working/' + checkout.id, {})
      if (scope !== operationScope.current || result.current !== rev) return
      if (result.status === 'unchanged') {
        notify('外部副本没有新修改，已保留当前稿')
        return
      }
      const conflict = result.status === 'conflict'
      const choice = {scope, handle: checkout.id, current: result.current, candidate: result.candidate, conflict}
      if (conflict || marks.length || remove.length || shrink || decon || local.box || deleteRegions.length) {
        setWorkingChoice(choice)
      } else await loadExternal(choice, false)
      return
    }
    const w = await api('/artwork/' + rev + '/working-copy', {})
    if (scope !== operationScope.current) return
    setFaceOptions({ workingCopy: { ...w, source: face.asset_id } })
    const editor = isTauriEnv ? await workingCopyEditor() : null
    if (scope !== operationScope.current) return
    if (editor) {
      await launchWorkingCopy(editor, w.id)
    } else {
      await navigator.clipboard.writeText(w.path)
      notify('已复制 PNG 编辑原图路径')
    }
  }
  async function loadExternal(choice: WorkingCopyChoice, replace: boolean) {
    if (choice.scope !== operationScope.current || choice.current !== rev) return
    if (await bind({id: choice.candidate}, {...choice, replace})) {
      setUndoSteps(steps => [...steps.slice(-31), {scope: imageIdentity, from: choice.current, to: choice.candidate}])
      notify('已载入外部修改，可撤销回载入前的画面')
    }
  }
  async function applyRegionDelete(applyMode: 'inside' | 'expanded') {
    if (!rev || !activeRegionDeletePreview) return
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
    const r = im.getBoundingClientRect()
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
    const r = image.current?.getBoundingClientRect()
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
    if (e.button === 2) {
      rightPanOrigin.current = [e.clientX, e.clientY]
      rightPanMoved.current = false
    }
    if (zoom.startPan(e)) return
    if ((mode !== 'subject' && mode !== 'local') || busy || stale || !image.current ||
        !image.current.complete || (!comparing && displayRev && !isArtImageReady('/artwork/' + displayRev + '/image')) ||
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
    if (busy || stale || rightPanMoved.current || !image.current?.complete) return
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
      setHoverPixel(coord(e))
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
          if (pts.length < 3) notify('请沿需要删除的区域画出一个闭合圈')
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
  const stageStyle: React.CSSProperties = {}
  if (['shadow', 'soft'].includes(faceOptions.backMode)) {
    const a = ((faceOptions.angle ?? 45) * Math.PI) / 180,
      d = (faceOptions.distance ?? 11) * 0.32,
      col = faceOptions.shadowColor || '#000000'
    stageStyle.filter =
      'drop-shadow(' +
      Math.cos(a) * d +
      'px ' +
      Math.sin(a) * d +
      'px ' +
      (faceOptions.backMode === 'soft' ? 4 : 0) +
      'px ' +
      col +
      Math.round((faceOptions.opacity ?? 32) * 2.55)
        .toString(16)
        .padStart(2, '0') +
      ')'
  } else if (['outline', 'accent'].includes(faceOptions.backMode)) {
    const w = Math.max(1, Math.round((faceOptions.outlineWidth ?? 10) * 0.25))
    const col =
      faceOptions.backMode === 'accent'
        ? project?.palette?.colors?.accent?.hex || '#d71921'
        : '#ffffff'
    stageStyle.filter =
      `drop-shadow(${w}px 0 0 ${col}) drop-shadow(${-w}px 0 0 ${col}) drop-shadow(0 ${w}px 0 ${col}) drop-shadow(0 ${-w}px 0 ${col})`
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
  const shortcutRef = useRef({
    busy, rev, mode, stale, hasLocalDraft, canUndoApplied, marksLen: marks.length,
    canApplySubject: !stale && !liveStroke && (strokes.length ? !!brushPreview : points.length > 0 || remove.length > 0),
    canApplyLocal: regionMode === 'delete'
      ? Boolean(activeRegionDeletePreview) && !stale && !regionDeleteLoading
      : Boolean(local.box) && !stale && (regionMode === 'color' ? local.guides.some(p => p.type === 'negative') : pointState === 'available'),
    canApplyFx: !stale && (strokes.length ? !!brushPreview : Boolean(shrink) || Boolean(decon) || remove.length > 0),
    regionMode, guidedOpen: Boolean(guidedChoices || workingChoice),
    undo: () => void run(undoMatte, '正在撤销上一步'),
    applyEdits: () => void run(edits, '正在应用画笔精修'),
    applyLocal: () => void (regionMode === 'delete'
      ? run(() => applyRegionDelete('inside'), '正在删除圈内区域')
      : run(refineLocal, regionMode === 'color' ? '正在按底色清理框内背景' : '正在执行框选修补')),
    applyFx: () => void run(edits, '正在应用边缘调整'),
    clearLocal: () => {
      setLocal(blankLocal()); setLocalTool('box')
      setDeleteRegions([]); setLiveLasso(null); setRegionDeleteState(null)
    },
  })
  shortcutRef.current = {
    busy, rev, mode, stale, hasLocalDraft, canUndoApplied, marksLen: marks.length,
    canApplySubject: !stale && !liveStroke && (strokes.length ? !!brushPreview : points.length > 0 || remove.length > 0),
    canApplyLocal: regionMode === 'delete'
      ? Boolean(activeRegionDeletePreview) && !stale && !regionDeleteLoading
      : Boolean(local.box) && !stale && (regionMode === 'color' ? local.guides.some(p => p.type === 'negative') : pointState === 'available'),
    canApplyFx: !stale && (strokes.length ? !!brushPreview : Boolean(shrink) || Boolean(decon) || remove.length > 0),
    regionMode, guidedOpen: Boolean(guidedChoices || workingChoice),
    undo: () => void run(undoMatte, '正在撤销上一步'),
    applyEdits: () => void run(edits, '正在应用画笔精修'),
    applyLocal: () => void (regionMode === 'delete'
      ? run(() => applyRegionDelete('inside'), '正在删除圈内区域')
      : run(refineLocal, regionMode === 'color' ? '正在按底色清理框内背景' : '正在执行框选修补')),
    applyFx: () => void run(edits, '正在应用边缘调整'),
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
        if (s.canUndoApplied || s.marksLen > 0 || s.hasLocalDraft) {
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
    app.page === '02',
    file => run(() => importArt(file)),
    name => notify(`不支持的图片格式：${name}（支持 PNG / JPG / WEBP / BMP / SVG）`),
  )
  return (
    <div className={'m02-grid fl-file-drop' + drop.className} {...drop.events}>
      <aside className="panel m02-left">
        {hasShell && (
          <>
            <div className="section-head">
              <span className="section-title">立绘槽位</span>
              <span className="section-meta">点击空槽位导入</span>
            </div>
            <div className="slot-grid m02-slot-col">
              {faces.map((f) => {
                const row = project?.faces[f.value]
                const hasArt = Boolean(row?.artwork_revision)
                return (
                  <div
                    key={f.value}
                    className={'art-slot m02-slot-row ' + (hasArt ? 'has-art rb-glare-hover ' : 'empty-art ') + (side === f.value ? 'active' : '')}
                  >
                    <button
                      type="button"
                      className="m02-slot-main"
                      aria-pressed={side === f.value}
                      disabled={busy}
                      onClick={() => {
                        if (f.value !== side && protectDraft()) return
                        setSide(f.value)
                        if (!hasArt) void run(() => importArt(undefined, f.value))
                      }}
                    >
                      <span className="art-slot-img">
                        {hasArt ? (
                          <ArtImage
                            path={'/artwork/' + row.artwork_revision + '/image'}
                            alt={f.label}
                          />
                        ) : (
                          <span className="empty-plus">+</span>
                        )}
                      </span>
                      <span className="art-slot-foot">
                        <strong>{f.label}</strong>
                        {(() => {
                          if (!row?.asset_id) {
                            return <span className="section-meta dot-num">点击导入</span>
                          }
                          const markLayers = (row.marks || []).reduce((sum: number, m: Data) => sum + Number(m.layers || 0), 0)
                          const occ = Number(row.occupied_layers || 0)
                          const used = markLayers + occ
                          const limit = faceLimit(f.value)
                          const tip = used > 0
                            ? `本面层数上限 ${limit} 层；${[markLayers > 0 ? `已叠加贴图 ${markLayers} 层` : '', occ > 0 ? `已有图层 ${occ} 层` : ''].filter(Boolean).join('、')}，剩余可用 ${Math.max(0, limit - used)} 层。可在立绘生图或导入游戏中移除多余贴图。`
                            : undefined
                          return (
                            <span className="section-meta dot-num" data-tooltip={tip}>
                              {used > 0 ? `预算 ${row.budget} 层 · 已占 ${used}` : `预算 ${row.budget} 层`}
                            </span>
                          )
                        })()}
                      </span>
                    </button>
                    {hasArt && (
                      <button
                        type="button"
                        className="m02-slot-del"
                        aria-label={'清空' + f.label + '立绘'}
                        data-tooltip="移除立绘"
                        disabled={busy}
                        onClick={(e) => {
                          e.stopPropagation()
                          void run(() => clearSlot(f.value))
                        }}
                      >
                        ×
                      </button>
                    )}
                  </div>
                )
              })}
            </div>
          </>
        )}
        <PalettePanel
          busy={busy}
          onSave={async (env, overrides) => {
            if (rev) await run(() => choosePalette(rev, env, overrides))
          }}
        />
      </aside>
      <section className="panel m02-right">
        <div className="section-head">
          <span className="section-title">{hasShell ? '立绘处理预览 · ' + sideLabel : '立绘处理预览'}</span>
          <div className="fl-inline">
            {face.backing && (
              <span className="badge ok">底影 {face.backing.layers} 层</span>
            )}
            {!hasShell && (
              <button
                type="button"
                className="btn-secondary"
                disabled={busy}
                onClick={() => void run(() => importArt())}
              >
                {face.asset_id ? '更换图片' : '导入图片'}
              </button>
            )}
            {!hasShell && face.asset_id && (
              <button
                type="button"
                className="btn-secondary"
                disabled={busy}
                onClick={() => void run(() => clearSlot(side))}
              >
                移除
              </button>
            )}
            {face.asset_id && (
              <button
                type="button"
                className="btn-secondary"
                disabled={busy}
                onClick={() => run(resetArt)}
              >
                重置原图
              </button>
            )}
            <button
              className="btn-primary"
              disabled={busy || !face.asset_id}
              onClick={() => app.go('03')}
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
          {url && canZoom && <button type="button" className="btn-secondary m02-zoom-reset"
            aria-label="恢复适应画布" data-tooltip="滚轮放大细节，空格/右键/中键/Alt 拖动平移；点击恢复全图"
            onClick={zoom.reset}><RollingNumber value={zoom.percent} suffix="%" /></button>}
          {((comparing && !sourceUrl) || (url && boxes.length > 0 && !isDrawingMode && zoom.percent === 100 && !busy) || busy) && (
            <div className="m02-tl-stack">
              {busy && (
                <span className="m02-tl-pill m02-busy-corner" role="status" aria-live="polite">
                  <i className="stage-live-dot pulsing" aria-hidden="true" />
                  <span>{busyLabel || '正在处理画面'}</span>
                  <span className="dot-num m02-busy-clock">{elapsed.toFixed(1)}s</span>
                </span>
              )}
              {comparing && !sourceUrl && (
                <span className="m02-tl-pill artwork-face-note">正在载入原图…</span>
              )}
              {url && boxes.length > 0 && !isDrawingMode && zoom.percent === 100 && !busy && (
                <span className="m02-tl-pill artwork-face-note">人脸识别参考框 · 不裁剪</span>
              )}
            </div>
          )}
          {busy && (
            <div className="m02-busy-strip" aria-hidden="true">
              <div className="m02-busy-strip-head">
                <StatusMark status="running" size={14} />
                <span className="m02-busy-sub">
                  {elapsed < 1.8
                    ? '正在提交本地计算，请稍候…'
                    : elapsed < 6.5
                      ? '正在运行本地 AI 模型计算前景蒙版…'
                      : '首次加载模型权重耗时稍长，仍在正常处理中…'}
                </span>
                <span className="dot-num m02-busy-clock">{elapsed.toFixed(1)}s</span>
              </div>
              <div className="m02-busy-dots">
                {Array.from({ length: 32 }, (_, idx) => (
                  <i key={idx} style={{ animationDelay: `${idx * 42}ms` }} />
                ))}
              </div>
            </div>
          )}
          {(visibleUrl || url) ? (
            <div className="fl-art-image" style={zoom.style}>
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
                onPointerDown={down}
                onPointerMove={move}
                onPointerLeave={() => { setHoverPixel(null); setHoveredPoint(null); setHoveredDeleteIdx(null) }}
                onPointerUp={e => finish(e)}
                onPointerCancel={e => finish(e,true)}
                onLostPointerCapture={e => finish(e,true)}
                onContextMenu={onSvgContextMenu}
                style={{
                  touchAction: 'none',
                  cursor: zoom.panning
                    ? 'grabbing'
                    : (zoom.percent > 100 && (zoom.spaceDown || !isDrawingMode))
                      ? 'grab'
                      : mode === 'subject' && (tool === 'restore' || tool === 'remove') && hoverPixel && !busy && !stale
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
                {!isDrawingMode && zoom.percent === 100 && boxes.map((b, i) => (
                  <rect
                    key={i}
                    x={b.box_xyxy[0]}
                    y={b.box_xyxy[1]}
                    width={b.box_xyxy[2] - b.box_xyxy[0]}
                    height={b.box_xyxy[3] - b.box_xyxy[1]}
                    fill="none"
                    stroke="var(--nothing-red)"
                    vectorEffect="non-scaling-stroke"
                  />
                ))}
                {mode === 'local' && regionMode === 'delete' && activeRegionDeletePreview && (
                  <RegionDeleteOverlay outside={activeRegionDeletePreview.outside} />
                )}
                {mode === 'local' && regionMode === 'delete' && (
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
                {mode === 'local' && regionMode !== 'delete' && shownBox && (() => {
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
                {visiblePoints.map(({ p, type }, i) => {
                  const m = localMetrics()
                  const r = m.pointDraw
                  const isHov = hoveredPoint === i
                  const fill = type === 'positive' ? 'var(--ok)' : 'var(--nothing-red)'
                  return (
                    <g key={i} pointerEvents="none">
                      {isHov && (
                        <circle
                          cx={p[0]}
                          cy={p[1]}
                          r={r * 1.9}
                          fill="none"
                          stroke={fill}
                          strokeWidth={1.5}
                          strokeOpacity={0.9}
                          vectorEffect="non-scaling-stroke"
                        />
                      )}
                      <circle
                        cx={p[0]}
                        cy={p[1]}
                        r={r}
                        fill={fill}
                        stroke="#ffffff"
                        strokeWidth={1.4}
                        style={{ opacity: dragBox ? 0.3 : 0.94 }}
                        vectorEffect="non-scaling-stroke"
                      />
                    </g>
                  )
                })}
                {mode === 'subject' && (tool === 'restore' || tool === 'remove') && hoverPixel && !busy && !stale && !zoom.panning && !(zoom.percent > 100 && zoom.spaceDown) && (
                  <g className="m02-brush-cursor" pointerEvents="none" aria-hidden="true">
                    <circle
                      cx={hoverPixel[0]}
                      cy={hoverPixel[1]}
                      r={radius}
                      className={'m02-brush-ring ' + (tool === 'restore' ? 'is-restore' : 'is-remove')}
                      vectorEffect="non-scaling-stroke"
                    />
                    <circle
                      cx={hoverPixel[0]}
                      cy={hoverPixel[1]}
                      r={Math.max(1, localMetrics().unit * 1.4)}
                      className={'m02-brush-center ' + (tool === 'restore' ? 'is-restore' : 'is-remove')}
                    />
                  </g>
                )}
                {brushPreview && !liveStroke && <BrushPreviewOverlay preview={brushPreview} />}
                {(mode === 'subject' && draftMatches ? (liveStroke ? [...strokes, liveStroke] : brushPreview ? [] : strokes) : []).map((s, i) => (
                  s.points.length === 1 ? <circle key={i} cx={s.points[0][0]} cy={s.points[0][1]} r={s.radius}
                    fill={s.action === 'remove' ? 'var(--nothing-red)' : 'var(--ok)'} opacity={0.6} /> : <polyline
                    key={i}
                    points={s.points
                      .map((p: number[]) => p.join(','))
                      .join(' ')}
                    fill="none"
                    stroke={s.action === 'remove' ? 'var(--nothing-red)' : 'var(--ok)'}
                    strokeOpacity={0.6}
                    strokeWidth={s.radius * 2}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                ))}
                {floatMode &&
                  parts
                    .filter((p) => remove.includes(p.id))
                    .map((p) => (
                      <rect
                        key={p.id}
                        x={p.bbox_xywh[0]}
                        y={p.bbox_xywh[1]}
                        width={p.bbox_xywh[2]}
                        height={p.bbox_xywh[3]}
                        fill="#ef4b4355"
                        stroke="#ef4b43"
                        vectorEffect="non-scaling-stroke"
                      />
                    ))}
              </svg>
            </div>
          ) : (
            <button
              className="btn-secondary"
              onClick={() => run(importArt)}
            >
              {hasShell ? '点击或拖入图片到当前槽位' : '点击或拖入图片'}
            </button>
          )}
        </div>
        <fieldset className="ctrl-card fl-matte m02-tool-dock" disabled={busy}>
          <fieldset className="m02-dock-head m02-tool-controls" disabled={!rev}>
            <Seg
              value={mode}
              options={choices([
                ['bg', '自动去底'],
                ['subject', '手动画笔'],
                ['local', '框选修补'],
                ['fx', hasShell ? '边缘与效果' : '边缘与装饰'],
              ])}
              onChange={next => {
                if (next === mode) return
                if (hasLocalDraft || marks.length) { protectDraft(); return }
                setMode(next)
                setLocal(blankLocal())
                setLocalTool('box')
                setDeleteRegions([])
                setLiveLasso(null)
                setRegionDeleteState(null)
              }}
            />
            <div className="m02-util-bar">
              {(mode === 'bg' || mode === 'subject' || mode === 'local') && (
                <button
                  type="button"
                  className={'btn-secondary' + (comparing ? ' is-active' : '')}
                  aria-pressed={comparing}
                  data-tooltip="切换对比未抠图的原始图片"
                  onClick={() => setShowSource(!comparing)}
                >
                  {comparing ? '返回抠图结果' : '查看原图'}
                </button>
              )}
              <button
                type="button"
                className="btn-secondary"
                disabled={!canUndoApplied && !marks.length && !hasLocalDraft}
                data-tooltip="撤销上一步抠图结果或当前画布标记 (Ctrl+Z)"
                onClick={() => run(undoMatte, '正在撤销上一步')}
              >
                撤销
              </button>
              <span className="m02-v-div" aria-hidden="true" />
              <button
                type="button"
                className="btn-secondary"
                data-tooltip="自动标出画面外孤立的微小杂点"
                onClick={() => run(loadComponents, '正在扫描孤立碎点')}
              >
                清碎点
              </button>
              <button
                type="button"
                className="btn-secondary"
                data-tooltip={checkout ? '读取你在外部修图软件保存后的最新图片' : '导出临时 PNG 用 Photoshop 等软件精修，修完保存后再点此重新载入'}
                onClick={() => run(external, checkout ? '正在读取外部精修图片' : '正在导出编辑原图')}
              >
                {checkout ? '载入 PS 修改' : 'PS 精修'}
              </button>
              {floatMode && (
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => setChooser(!chooser)}
                >
                  碎点 {remove.length}/{parts.length}
                </button>
              )}
            </div>
          </fieldset>

          <MorphHeight className="m02-dock-body">
            <div className="m02-dock-pane" key={mode}>
            {mode === 'bg' && (
              <>
                <div className="m02-dock-desc">
                  <span className="m02-dock-lead">
                    <i className="m02-dock-dot" aria-hidden="true" />
                    自动去底仅作快速粗抠（适合简单背景）；复杂光影、发丝或精细配饰建议优先用「框选修补 / 手动画笔」，或直接导入外部软件抠好的透明 PNG。
                  </span>
                  <span className="m02-dock-tip">滚轮缩放 · 拖动平移</span>
                </div>
                <div className="m02-dock-row">
                  <div className="m02-dock-groups">
                    <div className="m02-grp">
                      <span className="m02-grp-label">内置模型 · 动漫立绘（IS-Net + 近色重测）</span>
                    </div>
                    {(matteState === 'unavailable' || installingModels) && (
                      <div className="m02-model-recovery">
                        <span role="status" className="section-meta m02-model-notice" tabIndex={0} data-tooltip={matteNotice}>{matteNotice}</span>
                        {isTauriEnv && <button type="button" className="btn-primary"
                          disabled={installingModels} onClick={() => void installMissingModels()}>
                          {installingModels ? '正在补装模型…' : '一键补装 AI 模型'}
                        </button>}
                        <button type="button" className="btn-secondary" disabled={installingModels}
                          onClick={() => void app.retryModels()}>重试模型检查</button>
                      </div>
                    )}
                  </div>
                  <div className="m02-dock-actions">
                    {remove.length > 0 && (
                      <button
                        type="button"
                        className="btn-secondary m02-remove-apply"
                        disabled={!rev || stale}
                        onClick={() => run(edits, '正在应用碎点清除')}
                      >
                        应用碎点清除
                      </button>
                    )}
                    {!(matteState === 'unavailable' || installingModels) && (
                      <button
                        type="button"
                        className="btn-primary"
                        disabled={!rev || matteState !== 'available'}
                        onClick={(e) => {
                          triggerClickSpark(e)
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
                          }, '正在一键去背景（动漫立绘）')
                        }}
                      >
                        {busy ? '正在去背景…' : matteState === 'checking' ? '正在校验抠图模型…' : '一键去背景'}
                      </button>
                    )}
                  </div>
                </div>
              </>
            )}

            {mode === 'local' && (
              <fieldset className="m02-tool-controls m02-dock-stack" disabled={!rev}>
                <div className="m02-dock-desc">
                  <span className="m02-dock-lead" role="status">
                    <i className="m02-dock-dot" aria-hidden="true" />
                    {regionMode === 'delete'
                      ? deleteRegions.length === 0
                        ? '直接用矩形框或套索圈出要删的区域（可连续圈 1–8 处），松手自动高亮圈外相连残雾。'
                        : regionDeleteLoading
                          ? `已圈选 ${deleteRegions.length} 处，正在扫描圈外相连残影…`
                          : activeRegionDeletePreview
                            ? activeRegionDeletePreview.outside.pixels > 0
                              ? `已圈选 ${deleteRegions.length} 处：青色高亮为圈外相连残影（${activeRegionDeletePreview.outside.pixels.toLocaleString()} px），可只删圈内或连高亮一起删。`
                              : `已圈选 ${deleteRegions.length} 处：圈外无相连残影，可直接删除圈内区域。`
                            : `已圈选 ${deleteRegions.length} 处（可继续叠加或按 Ctrl+Z 撤销上一个）。`
                      : regionMode === 'color'
                        ? local.box
                          ? '框内点一下清一片连通底色，分开的小洞可连续点多处（点已有标记删除）；拖四角/边框微调，框外拖动直接重画。'
                          : '拖框圈住发丝或镂空一带，再在框内点一下要去掉的底色（无需 AI，分开的小洞可连续点多处）。'
                        : pointState !== 'available'
                          ? pointState === 'checking' ? '正在校验精修模型…' : modelMessage(app.models, 'sam2.1-tiny')
                          : local.box
                            ? '框内点击放标记（Alt+点击放反向点，点已有标记删除）；拖四角/边框微调，框外拖动直接重画。'
                            : '直接拖框圈住要修补的局部，框内打点后按 Enter 或点右侧「精修选区」，框外保持不变。'}
                  </span>
                  <span className="m02-dock-tip">Esc 清空 · 空格 / 右键拖动平移</span>
                </div>
                <div className="m02-dock-row">
                  <div className="m02-dock-groups">
                    <div className="m02-grp">
                      <span className="m02-grp-label">修补模式</span>
                      <Info text="圈选删除：框或套索圈多片直接删，并高亮预览周围相连淡雾；取色清缝：点一下清掉框内连通近色小洞；AI 局部重抠：框住整块由模型重算。" />
                      <Seg
                        label="修补模式"
                        value={regionMode === 'delete' ? 'delete' : regionMode === 'color' ? 'color' : 'replace'}
                        options={[
                          { value: 'delete', label: '圈选删除' },
                          { value: 'color', label: '取色清缝' },
                          { value: 'replace', label: 'AI 局部重抠', disabled: pointState !== 'available' },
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
                          if (v !== 'delete' && local.box) setLocalTool(v === 'color' ? 'negative' : 'positive')
                        }}
                      />
                    </div>
                    {regionMode === 'delete' && (
                      <>
                        <span className="m02-v-div" aria-hidden="true" />
                        <div className="m02-grp">
                          <span className="m02-grp-label">选区形状</span>
                          <Info text="大片规则区域用矩形框，不规则边缘用套索；两种形状可在同一次删除里自由混用（最多 8 处）。" />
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
                      </>
                    )}
                    {regionMode !== 'delete' && regionMode !== 'color' && local.box && (
                      <>
                        <span className="m02-v-div" aria-hidden="true" />
                        <div className="m02-grp">
                          <span className="m02-grp-label">标记点</span>
                          <Info text="绿点 = 保留前景，红点 = 去除背景；按住 Alt+点击可快速放相反点，点击已有标记直接删除。" />
                          <Seg
                            label="标记点类型"
                            value={localTool === 'negative' ? 'negative' : 'positive'}
                            options={[
                              { value: 'positive', label: '前景点' },
                              { value: 'negative', label: '背景点' },
                            ]}
                            onChange={v => setLocalTool(v as typeof localTool)}
                          />
                        </div>
                      </>
                    )}
                    {regionMode !== 'delete' && regionMode !== 'color' && pointState === 'unavailable' && (
                      <div className="m02-grp">
                        <button type="button" className="btn-secondary" onClick={() => void app.retryModels()}>
                          重试模型检查
                        </button>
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
                          {busy ? '正在应用…' : '只删圈内'}
                        </button>
                        {activeRegionDeletePreview && activeRegionDeletePreview.outside.pixels > 0 && (
                          <button
                            type="button"
                            className="btn-primary"
                            disabled={regionDeleteLoading || stale || busy}
                            onClick={(e) => { triggerClickSpark(e); void run(() => applyRegionDelete('expanded'), '正在连同高亮残影一起清除') }}
                          >
                            {busy ? '正在应用…' : '连高亮一起删'}
                          </button>
                        )}
                      </>
                    ) : (
                      <>
                        <button type="button" className="btn-secondary" disabled={!local.box}
                          onClick={() => { setLocal(blankLocal()); setLocalTool('box') }}>清空选框</button>
                        <button type="button" className="btn-primary" disabled={!local.box || stale ||
                          (regionMode === 'color' ? !local.guides.some(p => p.type === 'negative') : pointState !== 'available')}
                          onClick={(e) => { triggerClickSpark(e); void run(refineLocal, regionMode === 'color' ? '正在按底色清理框内背景' : '正在执行框选修补') }}>{busy ? '正在修补…' : '精修选区'}</button>
                      </>
                    )}
                  </div>
                </div>
              </fieldset>
            )}

            {mode === 'subject' && (
              <fieldset className="m02-tool-controls m02-dock-stack" disabled={!rev}>
                <div className="m02-dock-desc">
                  <span className="m02-dock-lead">
                    <i className="m02-dock-dot" aria-hidden="true" />
                    {tool === 'restore'
                      ? '保留刷：直接涂抹从原图刷回误删部位，松笔实时预览、应用后锁定。'
                      : '去除刷：直接涂抹擦掉多余残留背景，松笔实时预览、应用后保持透明。'}
                  </span>
                  <span className="m02-dock-tip">空格 / 右键拖动平移</span>
                </div>
                <div className="m02-dock-row">
                  <div className="m02-dock-groups">
                    <div className="m02-grp">
                      <span className="m02-grp-label">画笔</span>
                      <Info text="保留刷：从原图刷回误删前景；去除刷：擦掉残留背景。松笔即可实时预览，确认后点击右侧「应用修改」。" />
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
                      <>
                        <span className="m02-v-div" aria-hidden="true" />
                        <div className="m02-grp">
                          <span className="m02-grp-label">笔刷范围</span>
                          <Info text="沿边扩选按轮廓扩展，避免碰到细线。仅画过处只改笔尖经过的像素。每笔松开即可预览。" />
                          <SelectMenu aria-label="画笔范围"
                            value={strokeMode} onValueChange={selectStrokeMode}>
                            <Choice value="structured">沿边扩选</Choice>
                            <Choice value="pixel">仅画过处</Choice>
                          </SelectMenu>
                        </div>
                      </>
                    )}
                    {tool !== 'positive' && tool !== 'negative' && (
                      <>
                        <span className="m02-v-div" aria-hidden="true" />
                        <div className="m02-grp m02-grp-slider">
                          <Slider
                            label="笔刷半径"
                            min={1}
                            max={80}
                            unit="px"
                            value={radius}
                            onChange={setRadius}
                          />
                        </div>
                      </>
                    )}
                  </div>
                  <div className="m02-dock-actions">
                    {previewKey && <span className="section-meta" role="status">
                      {previewError || (brushPreview
                        ? (brushPreview.removed.pixels || brushPreview.restored.pixels ? '已标出变更范围' : '没有像素变化')
                        : '正在预览范围…')}
                    </span>}
                    {previewError && <button type="button" className="btn-secondary"
                      onClick={() => setPreviewRetry(n => n + 1)}>重试预览</button>}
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
                      disabled={!shortcutRef.current.canApplySubject}
                      onClick={() => run(edits, '正在应用画笔精修')}
                    >
                      {busy ? '正在应用…' : '应用修改'}
                    </button>
                  </div>
                </div>
              </fieldset>
            )}

            {mode === 'fx' && (
              <fieldset className="m02-fx-dock m02-tool-controls" disabled={!rev}>
                <div className="m02-sub-section">
                  <div className="m02-sub-head">
                    <span>抠图边缘清理</span>
                    <Info text="边缘收边：正值向内缩掉一圈毛边或白边，负值轻微向外扩张；去杂色边：消除半透明边缘残留的背景色光晕。" />
                    <small>向内收边或消除残留的浅色 / 背景溢色边</small>
                  </div>
                  <div className="m02-dock-row">
                    <div className="m02-dock-groups">
                      <div className="m02-grp m02-grp-slider">
                        <Slider
                          label="边缘收边"
                          min={-2}
                          max={12}
                          value={shrink}
                          unit="px"
                          onChange={setShrink}
                        />
                      </div>
                      <span className="m02-v-div" aria-hidden="true" />
                      <div className="m02-grp m02-grp-slider">
                        <Slider
                          label="去杂色边"
                          min={0}
                          max={100}
                          value={decon}
                          unit="%"
                          onChange={setDecon}
                        />
                      </div>
                    </div>
                    <div className="m02-dock-actions">
                      <button
                        type="button"
                        className="btn-secondary"
                        disabled={!shortcutRef.current.canApplyFx}
                        onClick={() => run(edits, '正在应用边缘调整')}
                      >
                        应用边缘调整
                      </button>
                    </div>
                  </div>
                </div>
                <div className="m02-sub-divider" aria-hidden="true" />
                <div className="m02-sub-section">
                  <div className="m02-sub-head">
                    <span>{hasShell ? '底影、描边与车面效果' : '底影与描边装饰'}</span>
                    <small>叠加在抠图结果上的出图风格与外轮廓效果</small>
                  </div>
                  <EffectsPanel />
                </div>
              </fieldset>
            )}
            </div>
          </MorphHeight>
          {chooser && (
            <div className="fl-parts">
              {parts.map((p) => (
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
                  #{p.id} · {p.area_px}px
                </label>
              ))}
            </div>
          )}
          {stale && (
            <button type="button" className="btn-secondary" disabled={!rev} onClick={() => run(rebaseDraft)}>
              原图已更新 · 点击同步未应用的画笔和碎点
            </button>
          )}
        </fieldset>
      </section>
      {workingChoice &&
        <WorkingCopyConflict conflict={workingChoice.conflict} onKeep={() => setWorkingChoice(null)} onLoad={() => {
          setWorkingChoice(null)
          void run(() => loadExternal(workingChoice, true), '正在载入外部精修图片')
        }} />}
      {guidedChoices && guidedChoices.parent === rev && guidedChoices.scope === imageIdentity &&
        <GuidedMatteChoice items={guidedChoices.items}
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
