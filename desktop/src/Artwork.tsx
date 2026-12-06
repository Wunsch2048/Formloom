import { Check, Choice, Info, SelectMenu } from './controls'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { api, launchWorkingCopy, pickFile } from './api'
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
import './artPages.css'

const roles: Record<string, string> = {
  paint: '底漆',
  primary: '主色',
  secondary: '辅色',
  accent: '强调色',
  text: '文字色',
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
  const lock = useRef(false)
  return {
    busy,
    run: async (fn: () => Promise<void>) => {
      if (lock.current) return
      lock.current = true
      setBusy(true)
      try {
        await fn()
      } catch (e) {
        notify(e instanceof Error ? e.message : String(e))
      } finally {
        lock.current = false
        setBusy(false)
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
  const { busy, run } = useOperation(),
    face = project?.faces[side] || {},
    rev = face.artwork_revision as string | undefined,
    path = '/projects/' + project?.id + '/faces/' + side
  const sideLabel = faces.find((f) => f.value === side)?.label
  const [mode, setMode] = useState('bg'),
    [model, setModel] = useState('isnet'),
    [tool, setTool] = useState('remove'),
    [radius, setRadius] = useState(14)
  const matteState = modelState(app.models, model)
  const pointState = modelState(app.models, 'sam2.1-tiny')
  const matteNotice = installNote || modelMessage(app.models, model)
  const faceDetectorReady = modelState(app.models, 'face') === 'available'
  const operationScope = useRef<object | null>(null)
  useLayoutEffect(() => {
    operationScope.current = {}
    return () => { operationScope.current = null }
  }, [project?.id, side, rev, app.bootAttempt])
  const [shrink, setShrink] = useState(0),
    [decon, setDecon] = useState(0),
    [parts, setParts] = useState<Data[]>([]),
    [remove, setRemove] = useState<number[]>([])
  const [points, setPoints] = useState<{ p: number[]; type: string }[]>([]),
    [strokes, setStrokes] = useState<Data[]>([]),
    [boxes, setBoxes] = useState<Data[]>([])
  const [chooser, setChooser] = useState(false),
    [floatMode, setFloatMode] = useState(false)
  const previousFx = appliedFx.get((project?.id || '') + '/' + side)
  const effectBase = rev && ((previousFx?.revision === rev && previousFx?.base) ||
    (faceOptions.effectResult === rev && faceOptions.effectBase))
  const pendingVisual = effectBase && project && readyFx.get(effectSignature(effectBase,faceOptions,project))
  const displayRev = pendingVisual || rev
  const drawing = useRef<Data | null>(null),
    image = useRef<HTMLImageElement>(null),
    url = useArtImage(displayRev ? '/artwork/' + displayRev + '/image' : undefined, undefined, undefined, true)
  const imageIdentity = JSON.stringify([project?.id, side, face.asset_id])
  const recentImages = useRef<{key:string; urls:string[]}>({key:'',urls:[]})
  const artFrames = url ? Array.from(new Set([
    ...(recentImages.current.key === imageIdentity ? recentImages.current.urls : []), url,
  ])).slice(-3) : []
  useLayoutEffect(() => {
    if (url) recentImages.current = {key:imageIdentity,urls:artFrames}
  }, [url, imageIdentity])
  const [dims, setDims] = useState([1, 1])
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
    setPoints([])
    setStrokes([])
    drawing.current = null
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
    setPoints([])
    setStrokes([])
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
  async function bind(row: Data) {
    if (!project) return
    expected.current = row.id
    await mutateProject(path + '/artwork', { artwork_revision: row.id })
    setFaceOptions({
      effectBase: row.id,
      effectResult: row.id,
      edge: 'none',
      style: 'color',
    })
    if (face.backing)
      await mutateProject(path + '/backing', face.backing.config)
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
    const r = await api('/artwork/' + art + '/edits', {
      remove_components: selected,
      strokes,
      shrink_px: shrink,
      decontaminate: decon / 100,
    })
    if (scope !== operationScope.current) return
    await bind(r)
    const changed = remove.length - selected.length
    notify(changed > 0 ? `已应用修改，${changed} 个形状已变化的碎点请重新勾选` : '已保存预处理修订')
  }
  async function external() {
    if (checkout) {
      const r = await api('/artwork/working/' + checkout.id + '/read', {})
      await bind(r)
      return
    }
    const w = await api('/artwork/' + rev + '/working-copy', {})
    setFaceOptions({ workingCopy: { ...w, source: face.asset_id } })
    if (settings.psPath) {
      await launchWorkingCopy(settings.psPath, w.id)
    } else {
      await navigator.clipboard.writeText(w.path)
      notify('已复制 PNG 工作副本路径')
    }
  }
  function coord(e: React.PointerEvent) {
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
  function down(e: React.PointerEvent<SVGSVGElement>) {
    if (mode !== 'subject' || busy) return
    const p = coord(e)
    if (tool === 'positive' || tool === 'negative') {
      setPoints((v) => [...v, { p, type: tool }])
      return
    }
    drawing.current = { action: tool, points: [p], radius }
    e.currentTarget.setPointerCapture(e.pointerId)
    setStrokes((v) => [...v, drawing.current!])
  }
  function move(e: React.PointerEvent) {
    if (!drawing.current) return
    drawing.current.points.push(coord(e))
    setStrokes((v) => v.slice())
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
        <div className="m02-live-stage fl-stage-art">
          {url && boxes.length > 0 && (
            <span className="stage-corner tl artwork-face-note">人脸识别参考框 · 不裁剪</span>
          )}
          {url ? (
            <div className="fl-art-image">
              {artFrames.map(frame => <img key={frame}
                ref={frame === url ? image : undefined}
                src={frame}
                data-current={frame === url}
                style={frame === url ? stageStyle : {display:'none'}}
                aria-hidden={frame !== url}
                alt={frame === url ? (hasShell ? sideLabel + '预处理预览' : '立绘预处理预览') : ''}
                onLoad={e => {
                  if (frame === url) setDims([e.currentTarget.naturalWidth,e.currentTarget.naturalHeight])
                }}/>)}
              <svg
                viewBox={'0 0 ' + dims.join(' ')}
                preserveAspectRatio="none"
                onPointerDown={down}
                onPointerMove={move}
                onPointerUp={() => (drawing.current = null)}
                onPointerCancel={() => (drawing.current = null)}
                style={{
                  touchAction: 'none',
                  cursor: mode === 'subject' ? 'crosshair' : 'default',
                }}
              >
                {boxes.map((b, i) => (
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
                {points.map(({ p, type }, i) => (
                  <circle
                    key={i}
                    cx={p[0]}
                    cy={p[1]}
                    r={Math.max(2, dims[0] / 120)}
                    fill={type === 'positive' ? '#5ad5a7' : '#ef4b43'}
                  />
                ))}
                {strokes.map((s, i) => (
                  <polyline
                    key={i}
                    points={s.points
                      .map((p: number[]) => p.join(','))
                      .join(' ')}
                    fill="none"
                    stroke={s.action === 'remove' ? '#ef4b4399' : '#5ad5a7aa'}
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
          <fieldset className="fl-inline m02-tool-head m02-tool-controls" disabled={!rev}>
            <Seg
              value={mode}
              options={choices([
                ['bg', '一键抠图'],
                ['subject', '画笔精修'],
                ['fx', hasShell ? '边缘与车面效果' : '边缘与底影描边'],
              ])}
              onChange={setMode}
            />
            <div className="fl-inline">
              <button
                type="button"
                className="btn-secondary"
                data-tooltip="自动标出画面外孤立的微小杂点"
                onClick={() => run(loadComponents)}
              >
                清除碎点
              </button>
              <button
                type="button"
                className="btn-secondary"
                data-tooltip={checkout ? '读取你在外部修图软件保存后的最新图片' : '导出临时 PNG 用 Photoshop 等软件精修，修完保存后再点此重新载入'}
                onClick={() => run(external)}
              >
                {checkout ? '重新载入 PS 修改' : '外部 PS 精修'}
              </button>
              {floatMode && (
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => setChooser(!chooser)}
                >
                  已标碎点 {remove.length}/{parts.length}
                </button>
              )}
            </div>
          </fieldset>
          {mode === 'bg' && (
            <div className="fl-matte-model">
              <div className="m02-model-picker">
                <Seg
                  label="抠图模式"
                  value={model}
                  options={[
                    {value:'isnet',label:'动漫立绘'},
                    {value:'birefnet-lite',label:'通用精细'},
                  ]}
                  onChange={setModel}
                />
                {remove.length > 0 && (
                  <button
                    type="button"
                    className="btn-primary m02-remove-apply"
                    disabled={!rev}
                    onClick={() => run(edits)}
                  >
                    应用碎点清除
                  </button>
                )}
              </div>
              {matteState === 'unavailable' || installingModels ? (
                <div className="m02-model-recovery">
                  <span role="status" className="section-meta m02-model-notice" tabIndex={0} data-tooltip={matteNotice}>{matteNotice}</span>
                  {isTauriEnv && <button type="button" className="btn-primary"
                    disabled={installingModels} onClick={() => void installMissingModels()}>
                    {installingModels ? '正在补装模型…' : '一键补装 AI 模型'}
                  </button>}
                  <button type="button" className="btn-secondary" disabled={installingModels}
                    onClick={() => void app.retryModels()}>重试模型检查</button>
                </div>
              ) : (
                <button
                  type="button"
                  className="btn-primary"
                  disabled={!rev || matteState !== 'available'}
                  onClick={() =>
                    run(async () => {
                      const scope = operationScope.current
                      const r = await api('/artwork/' + rev + '/matte', { model })
                      if (scope !== operationScope.current) return
                      await bind(r.artwork)
                      notify('背景已去除')
                    })
                  }
                >
                  {busy ? '正在去背景…' : matteState === 'checking' ? '正在校验抠图模型…' : '一键去背景'}
                </button>
              )}
            </div>
          )}
          {mode === 'subject' && (
            <fieldset className="fl-inline m02-tool-controls" disabled={!rev}>
              <Seg
                value={tool}
                options={[
                  {value:'restore',label:'绿笔保留'}, {value:'remove',label:'红笔擦除'},
                  {value:'positive',label:'前景点',disabled:pointState !== 'available'},
                  {value:'negative',label:'背景点',disabled:pointState !== 'available'},
                ]}
                onChange={setTool}
              />
              {pointState !== 'available' && <Info text={pointState === 'checking' ? '正在校验精修模型' :
                modelMessage(app.models, 'sam2.1-tiny')} />}
              {pointState === 'unavailable' && <button type="button" className="btn-secondary"
                onClick={() => void app.retryModels()}>重试模型检查</button>}
              {tool !== 'positive' && tool !== 'negative' && <Slider
                label="画笔粗细"
                min={2}
                max={80}
                value={radius}
                onChange={setRadius}
              />}
              <button
                type="button"
                className="btn-secondary"
                disabled={!strokes.length && !points.length}
                onClick={() => {
                  setStrokes([])
                  setPoints([])
                }}
              >
                清空画笔
              </button>
              <button
                type="button"
                className="btn-primary"
                disabled={stale || (!strokes.length && !points.length && !remove.length)}
                onClick={() => run(edits)}
              >
                {busy ? '正在应用…' : '应用修改'}
              </button>
            </fieldset>
          )}
          {mode === 'fx' && (
            <fieldset className="m02-fx-dock m02-tool-controls" disabled={!rev}>
              <div className="fl-inline">
                <Slider
                  label="边缘收边"
                  min={-2}
                  max={12}
                  value={shrink}
                  unit="px"
                  onChange={setShrink}
                />
                <Slider
                  label="去杂色边"
                  min={0}
                  max={100}
                  value={decon}
                  unit="%"
                  onChange={setDecon}
                />
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={stale || (!shrink && !decon && !remove.length)}
                  onClick={() => run(edits)}
                >
                  应用边缘调整
                </button>
              </div>
              <EffectsPanel />
            </fieldset>
          )}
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
    </div>
  )
}
