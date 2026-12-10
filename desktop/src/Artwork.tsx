import { Check, Choice, Info, SelectMenu } from './controls'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { api, launchWorkingCopy, pickFile, workingCopyEditor } from './api'
import { runInstallAiModels, type AiModelsProgress } from './aiModels'
import { prepareArtwork, useImageDrop } from './imageDrop'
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
import { draftFaceEffects, flushFaceEffects } from './effectQueue'
import { faceLimit, initialFaceBudget } from './faceBudget'
import { useMatteZoom } from './useMatteZoom'
import { MorphHeight, RollingNumber, StatusMark } from './motion/MicroPrimitives'
import './artPages.css'

const roles: Record<string, string> = {
  paint: '底漆',
  primary: '主色',
  secondary: '辅色',
  accent: '强调色',
  text: '文字色',
}
type Pixel = [number, number]
type Rect = [number, number, number, number]
type Guide = { p: Pixel; type: 'positive' | 'negative' }
type BrushStroke = { action: 'restore' | 'remove'; points: Pixel[]; radius: number }
type MatteMark = Guide | BrushStroke
type LocalDraft = { box: Rect | null; guides: Guide[] }
type RegionMode = 'replace' | 'restore' | 'clean' | 'color'
const blankLocal = (): LocalDraft => ({box: null, guides: []})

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
  const { project, side, faceOptions, setFaceOptions, mutateProject, notify } =
    useApp()
  const face = project?.faces[side] || {},
    opts: Data = { ...appliedSettings(face), ...faceOptions }
  const rev = face.artwork_revision as string | undefined
  const effectKey = (project?.id || '') + '/' + side
  function patch(delta: Data) {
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
      (e) => notify(e instanceof Error ? e.message : String(e)),
    )
  }
  async function apply(options: Data) {
    if (!project || !rev) return
    const path = '/projects/' + project.id + '/faces/' + side
    const live = (await api('/projects/' + project.id)).faces[side]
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
      current = r.artwork.id
    }
    if (!same && !cached && options.style === 'lineart') {
      const r = await api('/artwork/' + current + '/lineart', {
        method: 'auto',
        line_color: options.lineColor || 'black',
        background: options.lineBg || 'transparent',
        project_id: project.id,
      })
      current = r.artwork.id
    }
    let result = project
    if (current !== live.artwork_revision)
      result = await mutateProject(path + '/artwork', {
        artwork_revision: current,
      })
    rememberEffect(signature,current)
    // Revision creation and binding are independent immutable operations. Remember the clean root before writing the underlay.
    setFaceOptions({ effectBase: base, effectResult: current })
    appliedFx.set(effectKey, { base, revision: current, signature })
    const cfg = backingSpec(options)
    const backing = result.faces[side].backing || live.backing
    if (
      (cfg.mode !== 'none' || backing) &&
      (backing?.asset !== result.faces[side].prepared_asset ||
        Object.entries(cfg).some(([k, v]) => backing?.config[k] !== v))
    )
      await mutateProject(path + '/backing', cfg)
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
  const { project, side, faceOptions, setFaceOptions, notify } = useApp()
  const hasShell = Boolean(project?.vehicle?.ordinal)
  const roleLabel = (k: string) => (!hasShell && k === 'paint' ? '底色' : roles[k])
  const colors = project?.palette?.colors || {}
  const [open, setOpen] = useState(''),
    [hex, setHex] = useState('#000000')
  useEffect(() => setOpen(''), [project?.id, side])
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
                  const a = await api('/assets', { path: p })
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
              background: colors[k]?.hex || 'var(--line)',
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
              setOpen(open === k ? '' : k)
            }}
          >
            <i style={{ background: colors[k]?.hex }} />
            <span>{roleLabel(k)}</span>
            <code>{colors[k]?.hex ?? '—'}</code>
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
          <input
            type="color"
            aria-label={roleLabel(open) + '颜色'}
            value={hex}
            onChange={(e) => setHex(e.target.value)}
          />
          <button
            className="btn-secondary"
            disabled={busy}
            onClick={() => {
              void onSave(project?.palette?.asset, { [open]: hex })
              setOpen('')
            }}
          >
            应用{roleLabel(open)}
          </button>
        </div>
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
  const [strokeMode, setStrokeMode] = useState<'pixel' | 'structured'>('pixel')
  const matteState = modelState(app.models, 'isnet')
  const pointState = modelState(app.models, 'sam2.1-tiny')
  const matteNotice = installNote || modelMessage(app.models, 'isnet')
  const faceDetectorReady = modelState(app.models, 'face') === 'available'
  const operationScope = useRef<object | null>(null)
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
  const points = marks.filter((mark): mark is Guide => 'p' in mark)
  const strokes = marks.filter((mark): mark is BrushStroke => 'action' in mark)
  const [boxes, setBoxes] = useState<Data[]>([])
  const [local, setLocal] = useState<LocalDraft>(blankLocal)
  const [localTool, setLocalTool] = useState<'box' | Guide['type']>('box')
  const [regionMode, setRegionMode] = useState<RegionMode>('replace')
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
    boxing = useRef<{pointer: number; start: Pixel} | null>(null),
    image = useRef<HTMLImageElement>(null),
    url = useArtImage(displayRev ? '/artwork/' + displayRev + '/image' : undefined, undefined, undefined, true)
  const [dragBox, setDragBox] = useState<Rect | null>(null)
  const comparing = showSource && (mode === 'bg' || mode === 'subject' || mode === 'local')
  const sourceUrl = useArtImage(comparing && rev ? '/artwork/' + rev + '/image?view=source' : undefined, rev)
  const visibleUrl = comparing ? sourceUrl : url
  const imageIdentity = JSON.stringify([project?.id, side, face.asset_id])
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
  const expected = useRef<string | undefined>(undefined),
    last = useRef({ project: project?.id, side, source: face.asset_id, rev })
  const [stale, setStale] = useState(false)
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
    if (!sameSource) setRegionMode('replace')
    setLocal(blankLocal())
    setLocalTool('box')
    setDragBox(null)
    boxing.current = null
    drawing.current = null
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
    if (project.palette?.artwork_revision === rev || syncedPaletteRev.current === rev) return
    syncedPaletteRev.current = rev
    void choosePalette(rev, undefined, {}, project).catch(() => {})
  }, [project?.id, side, rev])
  async function resetArt() {
    if (!project || !face.asset_id) return
    const r = await api('/assets/' + face.asset_id + '/prepare', {})
    await bind(r)
    setFaceOptions({
      effectBase: r.id,
      effectResult: r.id,
      edge: 'none',
      style: 'color',
      backMode: 'none',
    })
    if (face.backing) {
      await mutateProject(path + '/backing', { mode: 'none' }).catch(() => {})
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
      else await refresh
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
  const hasLocalDraft = mode === 'local' && !!local.box
  async function undoMatte() {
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
      environment_asset: env || null,
      overrides: { ...keep, ...overrides },
    }
    await api('/artwork/' + art + '/palette', body)
    await mutateProject('/projects/' + currentProject.id + '/palette', body)
  }
  async function importArt(dropped?: File, targetSide: typeof side = side) {
    const prepared = await prepareArtwork(dropped)
    if (!prepared) return
    const { assetId, artwork: r, size } = prepared
    const current = await app.ensureProject(),
      face = current.faces[targetSide],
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
    const max = Math.min(
      faceLimit(targetSide) - (face.occupied_layers || 0) - marks,
      settings.safeLimit, caps?.modes?.quality?.max_capacity || 2500,
    )
    if (max < 3) throw Error('当前车面不足 3 层，请先空出一些车面预算')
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
    const r = await api('/artwork/' + rev + '/components')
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
    if (remove.length) {
      const result = await api('/artwork/' + rev + '/components')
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
    const r = selected.length || strokes.length || shrink || decon
      ? await api('/artwork/' + art + '/edits', {
        remove_components: selected, strokes, lock_strokes: strokes.length > 0, stroke_mode: strokes.length ? strokeMode : 'pixel',
        shrink_px: shrink, decontaminate: decon / 100,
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
      if (conflict || marks.length || remove.length || shrink || decon || local.box) {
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
      notify('已复制 PNG 工作副本路径')
    }
  }
  async function loadExternal(choice: WorkingCopyChoice, replace: boolean) {
    if (choice.scope !== operationScope.current || choice.current !== rev) return
    if (await bind({id: choice.candidate}, {...choice, replace})) {
      setUndoSteps(steps => [...steps.slice(-31), {scope: imageIdentity, from: choice.current, to: choice.candidate}])
      notify('已载入外部修改，可撤销回载入前的画面')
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
  function down(e: React.PointerEvent<SVGSVGElement>) {
    if (zoom.startPan(e)) return
    if ((mode !== 'subject' && mode !== 'local') || busy || stale || !image.current ||
        !image.current.complete || (!comparing && displayRev && !isArtImageReady('/artwork/' + displayRev + '/image')) ||
        !e.isPrimary || e.button !== 0 || drawing.current || boxing.current) return
    const p = coord(e)
    if (mode === 'local') {
      if (localTool === 'box') {
        boxing.current = {pointer: e.pointerId, start:p}
        setDragBox(bounds(p,p))
        e.currentTarget.setPointerCapture(e.pointerId)
      } else if (local.box) {
        const [x,y,right,bottom] = local.box
        if (p[0] < x || p[0] >= right || p[1] < y || p[1] >= bottom) {
          notify('请把提示点放在选框内')
        } else setLocal({...local, guides: [...local.guides, {p,type:localTool}]})
      }
      return
    }
    if (tool === 'positive' || tool === 'negative') {
      setMarks((v) => [...v, { p, type: tool }])
      return
    }
    const stroke: BrushStroke = { action: tool === 'restore' ? 'restore' : 'remove', points: [p], radius }
    drawing.current = {pointer:e.pointerId, stroke}
    e.currentTarget.setPointerCapture(e.pointerId)
    setMarks(v => [...v,stroke])
  }
  function move(e: React.PointerEvent) {
    if (zoom.movePan(e)) return
    if (boxing.current?.pointer === e.pointerId) {
      setDragBox(bounds(boxing.current.start, coord(e)))
      return
    }
    if (drawing.current?.pointer !== e.pointerId) return
    const pts = drawing.current.stroke.points
    const p = coord(e), prev = pts[pts.length - 1]
    if (p[0] === prev[0] && p[1] === prev[1]) return
    pts.push(p)
    setMarks(v => v.slice())
  }
  function finish(e: React.PointerEvent, cancel = false) {
    zoom.endPan(e)
    if (boxing.current?.pointer === e.pointerId) {
      const box = bounds(boxing.current.start, coord(e))
      boxing.current = null
      setDragBox(null)
      if (!cancel) {
        if (box[2]-box[0] <= 1 || box[3]-box[1] <= 1) notify('请拖出要精修的范围')
        else { setLocal({box, guides:[]}); setLocalTool(regionMode === 'color' ? 'negative' : 'positive') }
      }
    }
    if (drawing.current?.pointer === e.pointerId) {
      const {stroke} = drawing.current
      if (cancel) setMarks(v => v.filter(mark => mark !== stroke))
      else move(e)
      drawing.current = null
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
  useEffect(() => {
    const hook = () => {
      if (points.length || strokes.length || remove.length || shrink || decon)
        notify('未应用的画笔或边缘草稿仍留在立绘色卡页。点击“应用修改”后才会生效。')
    }
    app.leaveArtwork.current = hook
    return () => { if (app.leaveArtwork.current === hook) app.leaveArtwork.current = null }
  }, [app.leaveArtwork, points, strokes, remove, shrink, decon, notify])
  const hasShell = Boolean(project?.vehicle?.ordinal)
  const paintBgHex = project?.palette?.colors?.paint?.hex || '#2b303a'
  const shortcutRef = useRef({
    busy, rev, mode, stale, hasLocalDraft, canUndoApplied, marksLen: marks.length,
    canApplySubject: !stale && (strokes.length > 0 || points.length > 0 || remove.length > 0),
    canApplyLocal: Boolean(local.box) && !stale && (regionMode === 'color' ? local.guides.some(p => p.type === 'negative') : pointState === 'available'),
    canApplyFx: !stale && (Boolean(shrink) || Boolean(decon) || remove.length > 0),
    regionMode, guidedOpen: Boolean(guidedChoices || workingChoice),
    undo: () => void run(undoMatte, '正在撤销上一步'),
    applyEdits: () => void run(edits, '正在应用画笔精修'),
    applyLocal: () => void run(refineLocal, regionMode === 'color' ? '正在按底色清理框内背景' : '正在执行框选修补'),
    applyFx: () => void run(edits, '正在应用边缘调整'),
  })
  shortcutRef.current = {
    busy, rev, mode, stale, hasLocalDraft, canUndoApplied, marksLen: marks.length,
    canApplySubject: !stale && (strokes.length > 0 || points.length > 0 || remove.length > 0),
    canApplyLocal: Boolean(local.box) && !stale && (regionMode === 'color' ? local.guides.some(p => p.type === 'negative') : pointState === 'available'),
    canApplyFx: !stale && (Boolean(shrink) || Boolean(decon) || remove.length > 0),
    regionMode, guidedOpen: Boolean(guidedChoices || workingChoice),
    undo: () => void run(undoMatte, '正在撤销上一步'),
    applyEdits: () => void run(edits, '正在应用画笔精修'),
    applyLocal: () => void run(refineLocal, regionMode === 'color' ? '正在按底色清理框内背景' : '正在执行框选修补'),
    applyFx: () => void run(edits, '正在应用边缘调整'),
  }
  useEffect(() => {
    if (app.page !== '02') return
    const onKeyDown = (e: KeyboardEvent) => {
      const s = shortcutRef.current
      if (s.busy || !s.rev || s.guidedOpen) return
      const target = e.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) return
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
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [app.page])
  const drop = useImageDrop(app.page === '02', file => run(() => importArt(file)))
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
                        <span className="section-meta dot-num">
                          {row?.asset_id ? `预算 ${row.budget} 层` : '点击导入'}
                        </span>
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
          {comparing && !sourceUrl && <span className="stage-corner tl artwork-face-note">正在载入原图…</span>}
          {url && boxes.length > 0 && !isDrawingMode && zoom.percent === 100 && (
            <span className="stage-corner tl artwork-face-note">人脸识别参考框 · 不裁剪</span>
          )}
          {busy && (
            <>
              <span className="stage-corner tl m02-busy-corner" role="status" aria-live="polite">
                <i className="stage-live-dot pulsing" aria-hidden="true" />
                <span>{busyLabel || '正在处理画面'}</span>
                <span className="dot-num m02-busy-clock">{elapsed.toFixed(1)}s</span>
              </span>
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
            </>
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
                onPointerUp={e => finish(e)}
                onPointerCancel={e => finish(e,true)}
                onLostPointerCapture={e => finish(e,true)}
                onContextMenu={e => { if (zoom.percent > 100) e.preventDefault() }}
                style={{
                  touchAction: 'none',
                  cursor: zoom.panning
                    ? 'grabbing'
                    : (zoom.percent > 100 && (zoom.spaceDown || !isDrawingMode))
                      ? 'grab'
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
                {mode === 'local' && shownBox && <rect
                  x={shownBox[0]} y={shownBox[1]} width={shownBox[2]-shownBox[0]} height={shownBox[3]-shownBox[1]}
                  className="m02-roi-box" vectorEffect="non-scaling-stroke" />}
                {visiblePoints.map(({ p, type }, i) => (
                  <circle
                    key={i}
                    cx={p[0]}
                    cy={p[1]}
                    r={Math.max(2, dims[0] / 120)}
                    fill={type === 'positive' ? 'var(--ok)' : 'var(--nothing-red)'}
                  />
                ))}
                {strokes.map((s, i) => (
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
                ['bg', '01 自动去底'],
                ['local', '02 框选修补'],
                ['subject', '03 手动画笔'],
                ['fx', hasShell ? '04 边缘与车面效果' : '04 边缘与装饰'],
              ])}
              onChange={next => {
                if (next !== mode && (marks.length || local.guides.length)) {
                  notify('请先应用修改，或清空当前标记')
                  return
                }
                setMode(next)
                setLocal(blankLocal())
                setLocalTool('box')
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
                onClick={() => run(external, checkout ? '正在读取外部精修图片' : '正在导出工作副本')}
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
                        disabled={!rev}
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
                        onClick={() =>
                          run(async () => {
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
                            notify('抠图完成，可在框选修补 / 手动画笔微调，或在 04 边缘清理中收边去白边')
                          }, '正在一键去背景（动漫立绘）')
                        }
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
                    {regionMode === 'color'
                      ? local.box
                        ? '在发丝间点取要清除的背景色，分开的空隙可分别点选，框外保持不变。'
                        : '先在图上拖框圈住残留背景，再点取要清除的底色（无需 AI 模型）。'
                      : pointState !== 'available'
                        ? pointState === 'checking' ? '正在校验精修模型…' : modelMessage(app.models, 'sam2.1-tiny')
                        : local.box
                          ? '在框内点出要保留（绿点）或去除（红点）的部位，再点右侧「精修选区」。'
                          : '在图上拖框圈住抠错的局部（如漏抠的细小配饰或发丝残留），再点提示点重算，框外保持不变。'}
                  </span>
                  <span className="m02-dock-tip">空格 / 右键拖动平移</span>
                </div>
                <div className="m02-dock-row">
                  <div className="m02-dock-groups">
                    <div className="m02-grp">
                      <span className="m02-grp-label">修补方式</span>
                      <Info text="只补缺口：只找回误删的前景；只去背景：只清掉残留底色；重算框内：按提示点重抠整个选框；按底色清理：无需 AI 模型，按点取的颜色清理发丝缝隙。" />
                      <SelectMenu aria-label="精修方式" value={regionMode}
                        onValueChange={v => {
                          setRegionMode(v as RegionMode)
                          if (local.box) setLocalTool(v === 'color' ? 'negative' : 'positive')
                        }}>
                        <Choice value="restore">只补缺口</Choice>
                        <Choice value="clean">只去背景</Choice>
                        <Choice value="replace">重算框内</Choice>
                        <Choice value="color">按底色清理</Choice>
                      </SelectMenu>
                    </div>
                    <span className="m02-v-div" aria-hidden="true" />
                    <div className="m02-grp">
                      <span className="m02-grp-label">画布标记</span>
                      <Info text="先画选框圈住目标，再在框内打点：绿点 = 保留前景，红点 = 去除背景（按底色清理时红点用于取要清掉的底色）。" />
                      <Seg label="局部工具" value={localTool} options={[
                        {value:'box', label: local.box ? '重画选框' : '画选框'},
                        {value:'positive', label:'前景点', disabled:!local.box || regionMode === 'color'},
                        {value:'negative', label: regionMode === 'color' ? '取底色点' : '背景点', disabled:!local.box},
                      ]} onChange={v => setLocalTool(v as typeof localTool)} />
                    </div>
                  </div>
                  <div className="m02-dock-actions">
                    <button type="button" className="btn-secondary" disabled={!local.box}
                      onClick={() => { setLocal(blankLocal()); setLocalTool('box') }}>清空选框</button>
                    <button type="button" className="btn-primary" disabled={!local.box || stale ||
                      (regionMode === 'color' ? !local.guides.some(p => p.type === 'negative') : pointState !== 'available')}
                      onClick={() => run(refineLocal, regionMode === 'color' ? '正在按底色清理框内背景' : '正在执行框选修补')}>{busy ? '正在修补…' : '精修选区'}</button>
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
                      ? '保留刷：从原图刷回误删部位，应用后后续精修也会尊重你的手动笔迹。'
                      : tool === 'remove'
                        ? '去除刷：刷掉多余残留背景，应用后后续精修也会保持这些区域透明。'
                        : '点选精修：在图上点出前景（绿点）或背景（红点），由 AI 自动识别并修补整块区域。'}
                  </span>
                  <span className="m02-dock-tip">空格 / 右键拖动平移</span>
                </div>
                <div className="m02-dock-row">
                  <div className="m02-dock-groups">
                    <div className="m02-grp">
                      <span className="m02-grp-label">画笔与点选</span>
                      <Info text="保留刷 / 去除刷：直接手绘涂抹，应用后会锁定笔迹；前景点 / 背景点：打点让 AI 自动识别并补全或去除整块区域。" />
                      <Seg
                        value={tool}
                        options={[
                          {value:'restore',label:'保留刷'}, {value:'remove',label:'去除刷'},
                          {value:'positive',label:'前景点',disabled:pointState !== 'available'},
                          {value:'negative',label:'背景点',disabled:pointState !== 'available'},
                        ]}
                        onChange={setTool}
                      />
                    </div>
                    {pointState !== 'available' && (
                      <div className="m02-grp">
                        <Info text={pointState === 'checking' ? '正在校验精修模型' : modelMessage(app.models, 'sam2.1-tiny')} />
                        {pointState === 'unavailable' && (
                          <button type="button" className="btn-secondary" onClick={() => void app.retryModels()}>
                            重试模型检查
                          </button>
                        )}
                      </div>
                    )}
                    {(tool === 'restore' || tool === 'remove') && (
                      <>
                        <span className="m02-v-div" aria-hidden="true" />
                        <div className="m02-grp">
                          <span className="m02-grp-label">笔刷范围</span>
                          <Info text="仅笔迹：按画笔涂抹区域直接生效；边缘保护：自动贴合线稿与色块轮廓，涂到边缘时不易越界蹭脏主体。" />
                          <SelectMenu aria-label="画笔范围"
                            value={strokeMode} onValueChange={v => setStrokeMode(v as typeof strokeMode)}>
                            <Choice value="pixel">仅笔迹</Choice>
                            <Choice value="structured">边缘保护</Choice>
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
                      disabled={stale || (!strokes.length && !points.length && !remove.length)}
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
                        disabled={stale || (!shrink && !decon && !remove.length)}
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
