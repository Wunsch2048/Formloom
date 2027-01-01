import { Choice, Info, Range, SelectMenu, SliderReset } from './controls'
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { api, ApiError, blobUrl, bytes } from './api'
import { prepareArtwork, useImageDrop } from './imageDrop'
import { activeJob, pageAvailable, persist, recall, useApp } from './store'
import { useModalFocus } from './useModalFocus'
import { Seg } from './ui'
import { CountUp, ShinyText, triggerClickSpark } from './motion/MotionPrimitives'
import { FuseButton, LatticeLoader, LoadingIndicator, RollingNumber, StatusMark, ThoughtLine, type MicroStatus } from './motion/MicroPrimitives'
import type { Data, Side } from './types'
import { Scene, useScene, sideNames } from './Scene'
import { appearanceKey } from './Appearance'
import { ResourceImage, useImage, useImageState } from './sceneAssets'
import { useArtImage } from './artTools'
import { clearAppliedFaceFx, EffectsPanel } from './Artwork'
import { clearBackingColor } from './backingColor'
import { faceLimit, initialFaceBudget, recommendedFaceBudget } from './faceBudget'
import { installedEngine, portraitDevice } from './computeCapabilities'
import { flushFaceEffects } from './effectQueue'
import { useReplay } from './useReplay'
import { isActivePatchJob, PortraitPatch, type ActivePatchTask, type PatchJob, type PatchProgress } from './PortraitPatch'
import { FailureHelpActions } from './DiagnosticButton'
import { refreshSplitDelivery, splitDeliveryState } from './studioTasks'
import { fitArtworkWidth, placementFrame } from './studioPlacement'
import { RoboMaxMark, RoboText } from './RoboMaxBadge'
import { TICK_GAUGE_COUNT, TickProgressBar } from './TickProgressBar'
import './studio.css'
export { Garage } from './Garage'
export { StudioTasks } from './studioTasks'

type Placement = {
  center_x: number
  center_y: number
  width: number
  rotation_deg: number
  flip_x: boolean
}
const appliedPlacementFrame = { width: placementFrame.width * 3, height: placementFrame.height * 3 }

function AppearanceOcclusion({ path }: { path: string }) {
  const [mask, setMask] = useState('')
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let live = true
    let url = ''
    setMask('')
    setFailed(false)
    bytes(path).then(data => {
      if (!live) return
      url = blobUrl(data, 'image/png')
      setMask(url)
    }).catch(() => { if (live) setFailed(true) })
    return () => {
      live = false
      if (url) URL.revokeObjectURL(url)
    }
  }, [path, attempt])
  return <>
    {mask && <div className="appearance-occlusion" aria-hidden="true" style={{maskImage:'url(' + mask + ')'}} />}
    <span className="appearance-occlusion-key" role="status">
      {mask ? '斜纹为不可贴区' : failed ? <>未显示不可贴区 <button type="button" className="btn-secondary btn-compact"
        onClick={() => setAttempt(n => n + 1)}>重试</button></> : <LatticeLoader size={14} inline label="正在读取遮挡…" />}
    </span>
  </>
}

function drawPlacement(canvas: HTMLCanvasElement, source: HTMLImageElement, pose: Placement,
  backing?: { image: HTMLImageElement; frame: Data }) {
  const ctx = canvas.getContext('2d')
  if (!ctx || !source.naturalWidth) return
  const { width, height } = canvas
  const scale = width * pose.width / source.naturalWidth
  ctx.clearRect(0, 0, width, height)
  ctx.save()
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.translate(pose.center_x * width, pose.center_y * height)
  ctx.rotate(pose.rotation_deg * Math.PI / 180)
  ctx.scale(pose.flip_x ? -scale : scale, scale)
  if (backing) {
    const [left, top, right, bottom] = backing.frame.alpha_bounds
    const [w, h] = backing.frame.scaled_size
    const [x, y] = backing.frame.offset
    const sx = (right - left) / w, sy = (bottom - top) / h
    const [ww, wh] = backing.frame.working_size
    const padX = (backing.image.naturalWidth - ww) / 2
    const padY = (backing.image.naturalHeight - wh) / 2
    ctx.drawImage(backing.image, left - (x + padX) * sx - source.naturalWidth / 2,
      top - (y + padY) * sy - source.naturalHeight / 2, backing.image.naturalWidth * sx, backing.image.naturalHeight * sy)
  }
  ctx.drawImage(source, -source.naturalWidth / 2, -source.naturalHeight / 2)
  ctx.restore()
}
const basePlacement: Placement = {
  center_x: 0.5,
  center_y: 0.5,
  width: 1,
  rotation_deg: 0,
  flip_x: false,
}

function poseWidthFromSlider(value: number, max: number) {
  return Math.round(100 * (value <= 70 ? 0.1 + value / 100 : 0.8 + (value - 70) * (max - 0.8) / 30)) / 100
}

function poseWidthToSlider(width: number, max: number) {
  return width <= 0.8 ? (width - 0.1) * 100 : 70 + (width - 0.8) * 30 / (max - 0.8)
}

type LivePreviewMeta = {
  seq: number
  step: number
  total_steps: number
  stage: string
  elapsed_sec?: number
  eta_sec?: number | null
}

function formatLiveEta(sec?: number | null) {
  if (sec == null || !Number.isFinite(sec) || sec <= 0) return ''
  const total = Math.ceil(sec)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
    : `${m}:${String(s).padStart(2, '0')}`
}

function useLivePreview(jobId?: string, enabled?: boolean) {
  const [state, setState] = useState<{ url?: string; meta?: LivePreviewMeta }>({})
  const prevUrl = useRef<string | undefined>(undefined)

  useEffect(() => {
    if (!jobId || !enabled) {
      if (prevUrl.current) {
        URL.revokeObjectURL(prevUrl.current)
        prevUrl.current = undefined
      }
      setState({})
      return
    }
    let alive = true
    let lastSeq = -1
    let timer: number | undefined
    let inFlight = false
    const revokeTimers = new Map<number, string>()

    const tick = async () => {
      if (!alive || inFlight) return
      inFlight = true
      try {
        if (!document.hidden) {
          try {
            const status = await api<Data>('/jobs/' + jobId + '/live-status')
            if (!alive) return
            if (status?.available && typeof status.seq === 'number' && status.seq !== lastSeq) {
              const raw = await bytes('/jobs/' + jobId + '/live-preview?seq=' + status.seq)
              if (!alive) return
              const nextUrl = blobUrl(raw, 'image/webp')
              const img = new Image()
              img.src = nextUrl
              try {
                await img.decode()
              } catch {
                /* Use blob URL even if decode rejects on fast swap */
              }
              if (!alive) {
                URL.revokeObjectURL(nextUrl)
                return
              }
              const old = prevUrl.current
              prevUrl.current = nextUrl
              lastSeq = status.seq
              setState({
                url: nextUrl,
                meta: {
                  seq: status.seq,
                  step: Number(status.step || 0),
                  total_steps: Number(status.total_steps || 0),
                  stage: String(status.stage || ''),
                  elapsed_sec: typeof status.elapsed_sec === 'number' ? status.elapsed_sec : undefined,
                  eta_sec: typeof status.eta_sec === 'number' ? status.eta_sec : null,
                },
              })
              if (old) {
                const revokeId = window.setTimeout(() => {
                  revokeTimers.delete(revokeId)
                  URL.revokeObjectURL(old)
                }, 200)
                revokeTimers.set(revokeId, old)
              }
            }
          } catch {
            /* Ignore transient polling errors while frame updates */
          }
        }
      } finally {
        inFlight = false
        if (alive) {
          if (timer != null) window.clearTimeout(timer)
          timer = window.setTimeout(tick, 1000)
        }
      }
    }

    const onVisibility = () => {
      if (!document.hidden && alive && !inFlight) {
        if (timer != null) {
          window.clearTimeout(timer)
          timer = undefined
        }
        void tick()
      }
    }
    document.addEventListener('visibilitychange', onVisibility)
    void tick()
    return () => {
      alive = false
      document.removeEventListener('visibilitychange', onVisibility)
      if (timer != null) window.clearTimeout(timer)
      for (const [revokeId, url] of revokeTimers) {
        window.clearTimeout(revokeId)
        URL.revokeObjectURL(url)
      }
      revokeTimers.clear()
      if (prevUrl.current) {
        URL.revokeObjectURL(prevUrl.current)
        prevUrl.current = undefined
      }
    }
  }, [jobId, enabled])

  return state
}
const opts = (v: string[][]) => v.map(([value, label]) => ({ value, label }))
const paintPresets = [800, 1000, 1500, 2000, 2500]
const paintHistoryKey = 'paint-budget-history'
const paintHistoryLimit = 4
const recentPaintBudgets = (values: unknown[]) =>
  [...new Set(values.filter((n): n is number =>
    typeof n === 'number' && Number.isInteger(n) && n >= 3 && n <= 3000 &&
    !paintPresets.includes(n),
  ))].slice(0, paintHistoryLimit)
const clamp = (x: number, low: number, high: number) =>
  Math.max(low, Math.min(x, high))

function SplitBudgetInput({ id, max, value, disabled, onCommit }: {
  id: string; max: number; value: number; disabled: boolean; onCommit: (n: number) => void
}) {
  const [draft, setDraft] = useState<string | null>(null)
  return <input id={id} className="num-input" type="number" min={3} max={max}
    disabled={disabled} value={draft ?? value}
    onChange={e => setDraft(e.currentTarget.value)}
    onBlur={e => {
      const current = e.currentTarget.valueAsNumber
      if (draft !== null && Number.isFinite(current)) onCommit(clamp(Math.round(current), 3, max))
      setDraft(null)
    }}
    onKeyDown={e => {
      if (e.key === 'Enter') e.currentTarget.blur()
      if (e.key === 'Escape') setDraft(null)
    }}
  />
}

async function looksLikeFlatIcon(source: Blob | string): Promise<boolean> {
  try {
    const blob = typeof source === 'string' ? new Blob([await bytes(source)]) : source
    const bmp = await createImageBitmap(blob)
    try {
      const size = 128
      const scale = Math.min(1, size / Math.max(bmp.width || 1, bmp.height || 1))
      const w = Math.max(1, Math.round(bmp.width * scale))
      const h = Math.max(1, Math.round(bmp.height * scale))
      const canvas = document.createElement('canvas')
      canvas.width = w
      canvas.height = h
      const ctx = canvas.getContext('2d', { willReadFrequently: true })
      if (!ctx) return false
      ctx.drawImage(bmp, 0, 0, w, h)
      const data = ctx.getImageData(0, 0, w, h).data
      const buckets = new Map<number, number>()
      let opaque = 0
      let skinLike = 0
      let smoothGrad = 0
      let interior = 0
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4
          const a = data[i + 3]
          if (a < 32) continue
          opaque++
          const r = data[i], g = data[i + 1], b = data[i + 2]
          const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4)
          buckets.set(key, (buckets.get(key) || 0) + 1)
          if (r > 135 && g > 80 && b > 50 && r > g && g > b && r - b > 18 && r - g < 95) {
            skinLike++
          }
          if (x + 1 < w && data[i + 7] >= 32) {
            interior++
            const diff = Math.abs(r - data[i + 4]) + Math.abs(g - data[i + 5]) + Math.abs(b - data[i + 6])
            if (diff >= 6 && diff <= 42) smoothGrad++
          }
        }
      }
      if (opaque < 120) return false
      const minBucket = Math.max(4, Math.floor(opaque * 0.004))
      const counts: number[] = []
      for (const c of buckets.values()) if (c >= minBucket) counts.push(c)
      counts.sort((a, b) => b - a)
      const top4 = counts.slice(0, 4).reduce((s, n) => s + n, 0) / opaque
      const skinRatio = skinLike / opaque
      const gradRatio = interior > 0 ? smoothGrad / interior : 0
      return counts.length <= 16 && top4 >= 0.86 && skinRatio < 0.04 && gradRatio < 0.14
    } finally {
      bmp.close()
    }
  } catch {
    return false
  }
}
const imagePath = (id?: string) =>
  id ? '/artwork/' + id + '/image' : undefined
const states: Record<string, string> = {
  queued: '已入队',
  running: '生成中',
  complete: '已完成',
  cancelled: '已中止',
  failed: '生成失败',
  interrupted: '任务中断',
}
function Switch({
  label,
  on,
  disabled = false,
  change,
  title,
}: {
  label: string
  on: boolean
  disabled?: boolean
  change: () => void
  title?: string
}) {
  return (
    <div className="toggle-row">
      <span className="ctrl-label fl-help-label">{label}{title && <Info text={title} />}</span>
      <button
        type="button"
        className="switch"
        role="switch"
        aria-label={label}
        aria-checked={on}
        disabled={disabled}
        onClick={change}
      />
    </div>
  )
}
function Slot({
  side,
  face,
  splitLayers = 0,
  active,
  safe,
  onClick,
}: {
  side: Side
  face: Data
  splitLayers?: number
  active: boolean
  safe: number
  onClick: () => void
}) {
  const available = safe > 3000 && faceLimit(side) === 3000 ? safe : Math.min(safe, faceLimit(side)),
    used =
      (face.accepted?.editor_artifact?.layers ??
        ((face.accepted?.layers || splitLayers || 0) + (face.backing?.layers || 0))) +
      (face.occupied_layers || 0) +
      (face.marks || []).reduce(
        (n: number, m: Data) => n + Number(m.layers || 0),
        0,
      )
  return (
    <button
      type="button"
      className={'face-item' + (active ? ' active' : '')}
      onClick={onClick}
      aria-pressed={active}
    >
      <span className="face-thumb">
        {face.artwork_revision ? (
          <ResourceImage path={imagePath(face.artwork_revision)} />
        ) : face.asset_id ? (
          '●'
        ) : (
          '+'
        )}
      </span>
      <span className="face-info">
        <span className="face-name">{sideNames[side]}</span>
        <span className="face-sub">
          <span className="dot-num">{used}</span> / {available}
        </span>
        <span className="face-mini-bar">
          <span
            style={{ width: Math.min(100, (100 * used) / available) + '%' }}
          />
        </span>
      </span>
      <StatusMark
        status={face.accepted?.job ? 'complete' : face.asset_id ? 'queued' : 'idle'}
        size={14}
      />
    </button>
  )
}

function RunMetrics({
  id, state, row, events, source, native, readbackStage, liveMeta, budget, deliveredLayers, active = true,
}: {
  id?: string
  state: string
  row?: Data
  events: Data[]
  source?: string
  native?: string
  readbackStage?: string
  liveMeta?: LivePreviewMeta | null
  budget?: number
  deliveredLayers?: number
  active?: boolean
}) {
  const [timeline, setTimeline] = useState<Data>()
  const [fit, setFit] = useState<{ source: string; native: string; percent: number }>()
  useEffect(() => {
    if (!active || !source || !native) return
    const worker = new Worker(new URL('./portraitFit.worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = ({ data }) => {
      if (typeof data === 'number' && Number.isFinite(data)) setFit({ source, native, percent: data })
      worker.terminate()
    }
    worker.onerror = () => {
      worker.terminate()
    }
    worker.postMessage({ source, native, isPreview: readbackStage === 'solver_preview' })
    return () => worker.terminate()
  }, [active, source, native, readbackStage])
  const [now, setNow] = useState(() => Date.now() / 1000)
  useEffect(() => {
    if (!id || state !== 'complete') return
    let live = true
    api('/jobs/' + id + '/replay/timeline.json')
      .then((data) => {
        if (live && data.job_id === id) setTimeline(data)
      })
      .catch(() => {})
    return () => { live = false }
  }, [id, state])
  useEffect(() => {
    if (!active || state !== 'running' || typeof row?.started !== 'number') return
    setNow(Date.now() / 1000)
    const timer = window.setInterval(() => setNow(Date.now() / 1000), 1000)
    return () => window.clearInterval(timer)
  }, [active, state, row?.started])

  const currentEvents = events.filter((event) => id && event.job_id === id)
  let layers: number | undefined
  let elapsed: number | undefined
  for (const event of currentEvents) {
    const count = event.layer_counts?.delivered ?? event.layer_counts?.first ?? event.layer_counts?.active
    if (Number.isInteger(count) && count >= 0) layers = count
    if (typeof event.elapsed_sec === 'number') elapsed = event.elapsed_sec
  }
  if (id && timeline?.job_id === id && state === 'complete') {
    layers = timeline.delivered_layers ?? layers
    elapsed = timeline.elapsed_sec ?? elapsed
  }
  if (state === 'complete' && typeof deliveredLayers === 'number' && deliveredLayers > 0) {
    layers = deliveredLayers
  }
  if (typeof row?.started === 'number') {
    if (state === 'running') elapsed = Math.max(elapsed ?? 0, now - row.started)
    else if (typeof row.ended === 'number') elapsed ??= row.ended - row.started
  }
  const seconds = Math.max(0, Math.floor(elapsed ?? 0))
  const duration = elapsed == null ? '—' : Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
  const percent = fit && source === fit.source && native === fit.native ? fit.percent : undefined
  return (
    <div className="metric-panel" role="group" aria-label="生成指标">
      <div className="metric-strip">
        <div className="metric-cell">
          <div className="dot-num v">
            {layers != null ? <CountUp value={layers} /> : state === 'running' && budget ? budget : '—'}
          </div>
          <div className="k">{state === 'running' && layers == null ? '目标层数' : '层数'}</div>
        </div>
        <div className="metric-cell">
          <div className="dot-num v" data-readback={percent == null ? undefined : readbackStage} data-pixel-match={percent}>
            {percent == null ? '—' : <CountUp value={percent} decimals={1} suffix="%" />}
          </div>
          <div className="k fl-help-label">还原度 <Info text="与原图对齐后，比较成品的颜色和透明度。"/></div>
        </div>
        <div className="metric-cell">
          <div className="dot-num v">{duration}</div>
          <div className="k">{state === 'running' ? '已用时' : '耗时'}</div>
        </div>
      </div>
    </div>
  )
}

function inspectPortraitImage(img: HTMLImageElement) {
  const w = img.naturalWidth || 0
  const h = img.naturalHeight || 0
  if (w <= 0 || h <= 0) return null
  const lowRes = Math.min(w, h) < 300
  let unmatted = false
  try {
    const scale = Math.min(1, 128 / Math.max(w, h))
    const sw = Math.max(1, Math.round(w * scale))
    const sh = Math.max(1, Math.round(h * scale))
    const canvas = document.createElement('canvas')
    canvas.width = sw
    canvas.height = sh
    const ctx = canvas.getContext('2d')
    if (ctx) {
      ctx.drawImage(img, 0, 0, sw, sh)
      const data = ctx.getImageData(0, 0, sw, sh).data
      let opaque = 0
      let borderTotal = 0
      let borderOpaque = 0
      for (let y = 0; y < sh; y++) {
        for (let x = 0; x < sw; x++) {
          const a = data[(y * sw + x) * 4 + 3]
          const isOpaque = a >= 245
          if (isOpaque) opaque++
          if (x === 0 || y === 0 || x === sw - 1 || y === sh - 1) {
            borderTotal++
            if (isOpaque) borderOpaque++
          }
        }
      }
      const total = sw * sh
      unmatted = total > 0 && borderTotal > 0
        && (opaque / total) > 0.96
        && (borderOpaque / borderTotal) > 0.95
    }
  } catch {
    unmatted = false
  }
  return { w, h, lowRes, unmatted }
}

type PreGenAlert = {
  artworkKey: string
  gameRunning: boolean
  unmatted: boolean
  lowRes: boolean
  width: number
  height: number
}

type StudioHistorySnapshot = {
  id: string
  label: string
  previewUrl: string
  layerCount?: number
  timestamp: number
  kind: 'gen' | 'patch'
  dedupeKey: string
}

const MAX_STUDIO_HISTORY = 8
const studioHistoryStore = new Map<string, StudioHistorySnapshot[]>()
const studioHistorySeq = new Map<string, { gen: number; patch: number }>()

function formatHistoryTime(ts: number) {
  const d = new Date(ts)
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0')
}

export function Generation() {
  const app = useApp()
  if (app.projectRestoring) {
    return <div className="panel studio-project-restore">
      <LoadingIndicator label="正在恢复工程…" />
    </div>
  }
  return <GenerationWorkspace app={app} />
}

function GenerationWorkspace({ app }: { app: ReturnType<typeof useApp> }) {
  const {
    side,
    setSide,
    project,
    settings,
    faceOptions: o,
    setFaceOptions,
    mutateProject,
    openEditor,
    trackJob,
    caps,
    go,
    notify,
  } = app
  const isStudioPage = app.page === '03'
  const appearance = appearanceKey(project?.vehicle?.appearance)
  const scene = useScene(project?.vehicle?.ordinal ? project.id : undefined, side, project?.vehicle?.ordinal, appearance, isStudioPage)
  const [preferManual, setPreferManual] = useState(false)
  const [shellFailure, setShellFailure] = useState('')
  const [iconWarn, setIconWarn] = useState<string | null>(null)
  const iconWarnRef = useRef<HTMLDivElement>(null)
  useModalFocus(iconWarnRef, isStudioPage && !!iconWarn, () => setIconWarn(null))
  const [preGenAlert, setPreGenAlert] = useState<PreGenAlert | null>(null)
  const preGenAlertRef = useRef<HTMLDivElement>(null)
  const acknowledgedPortraitWarnRef = useRef<Set<string>>(new Set())
  const preGenCheckingRef = useRef(false)
  useModalFocus(preGenAlertRef, isStudioPage && !!preGenAlert, () => setPreGenAlert(null))
  useEffect(() => {
    setPreGenAlert(null)
    setIconWarn(null)
  }, [project?.id, side])
  useEffect(() => {
    setShellFailure('')
    setPreferManual(false)
  }, [project?.id, project?.vehicle?.ordinal, side, appearance])
  const face: Data = project?.faces?.[side] || {},
    identity = (project?.id || '') + '/' + side,
    faceUrl = '/projects/' + project?.id + '/faces/' + side
  const [view, setView] = useState('3d'),
    [tab, setTab] = useState('gen'),
    [bg, setBg] = useState<string>(() => (settings.canvasBg === 'dark' ? 'black' : settings.canvasBg || 'neutral')),
    [zoom, setZoom] = useState(1),
    [resultPan, setResultPan] = useState<[number, number]>([0, 0]),
    [resultPanning, setResultPanning] = useState(false),
    [split, setSplit] = useState(50),
    [big, setBig] = useState(false)
  const stagePanelRef = useRef<HTMLElement>(null)
  const resultStageRef = useRef<HTMLDivElement>(null)
  const resultFrameRef = useRef<HTMLDivElement>(null)
  const resultPanDragRef = useRef<{ pointerId: number; startX: number; startY: number; originX: number; originY: number } | null>(null)
  const [resultBoxTick, setResultBoxTick] = useState(0)
  type StudioHdTile = { url: string; x0: number; y0: number; x1: number; y1: number; key: string }
  const [studioHdAfter, setStudioHdAfter] = useState<StudioHdTile | null>(null)
  const [studioHdBefore, setStudioHdBefore] = useState<StudioHdTile | null>(null)
  const studioHdAfterUrlRef = useRef('')
  const studioHdBeforeUrlRef = useRef('')
  studioHdAfterUrlRef.current = studioHdAfter?.url || ''
  studioHdBeforeUrlRef.current = studioHdBefore?.url || ''
  const studioHdCacheRef = useRef(new Map<string, string>())
  const studioHdBlockedRef = useRef(new Set<string>())
  const studioHdBackoffUntilRef = useRef(0)
  const studioHdInFlightRef = useRef(false)
  const studioHdPendingRef = useRef<{
    token: string
    prefix: string
    patchPath: string
    jobId: string
    patchVersion: string | null
    patchSplit?: string
    patchSection?: string
    kinds: ('result' | 'reference')[]
    x0: number
    y0: number
    x1: number
    y1: number
    pw: number
    ph: number
  } | null>(null)
  const studioHdLatestRef = useRef('')
  const studioHdEpochRef = useRef(0)
  const previousView = useRef(view)
  useLayoutEffect(() => {
    if (previousView.current === '3d' && view !== '3d') setZoom(1)
    previousView.current = view
  }, [view])
  const [docHidden, setDocHidden] = useState(() => (typeof document !== 'undefined' ? document.hidden : false))
  useEffect(() => {
    const onVisibility = () => setDocHidden(document.hidden)
    document.addEventListener('visibilitychange', onVisibility)
    return () => document.removeEventListener('visibilitychange', onVisibility)
  }, [])
  const studioActive = app.page === '03' && !docHidden
  const wipePointer = useRef<number | null>(null)
  const wipeRectRef = useRef<{ left: number; width: number } | null>(null)
  const wipeRafRef = useRef(0)
  const wipePendingXRef = useRef<number | null>(null)
  const resultPanRafRef = useRef(0)
  const resultPanPendingRef = useRef<[number, number] | null>(null)
  const manualDragRafRef = useRef(0)
  const manualDragPendingRef = useRef<Placement | null>(null)
  useEffect(() => {
    return () => {
      cancelAnimationFrame(wipeRafRef.current)
      wipeRafRef.current = 0
      wipePendingXRef.current = null
      cancelAnimationFrame(resultPanRafRef.current)
      resultPanRafRef.current = 0
      resultPanPendingRef.current = null
      cancelAnimationFrame(manualDragRafRef.current)
      manualDragRafRef.current = 0
      manualDragPendingRef.current = null
    }
  }, [app.page])
  function applyWipeAt(clientX: number, fallbackEl?: HTMLElement | null) {
    let rect = wipeRectRef.current
    if (!rect || !rect.width) {
      const frame = resultFrameRef.current || fallbackEl
      if (!frame) return
      const r = frame.getBoundingClientRect()
      rect = { left: r.left, width: r.width }
      wipeRectRef.current = rect
    }
    if (rect.width) setSplit(Math.round(clamp((clientX - rect.left) / rect.width, 0, 1) * 100))
  }
  function moveWipe(event: ReactPointerEvent<HTMLDivElement>, immediate = false) {
    if (immediate) {
      cancelAnimationFrame(wipeRafRef.current)
      wipeRafRef.current = 0
      wipePendingXRef.current = null
      applyWipeAt(event.clientX, event.currentTarget)
      return
    }
    wipePendingXRef.current = event.clientX
    if (!wipeRafRef.current) {
      wipeRafRef.current = requestAnimationFrame(() => {
        wipeRafRef.current = 0
        const x = wipePendingXRef.current
        wipePendingXRef.current = null
        if (x !== null) applyWipeAt(x)
      })
    }
  }
  function releaseWipe(event: ReactPointerEvent<HTMLDivElement>) {
    if (wipePointer.current !== event.pointerId) return
    cancelAnimationFrame(wipeRafRef.current)
    wipeRafRef.current = 0
    wipePendingXRef.current = null
    wipeRectRef.current = null
    wipePointer.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
  }
  useEffect(() => {
    if (settings.canvasBg) setBg(settings.canvasBg === 'dark' ? 'black' : settings.canvasBg)
  }, [settings.canvasBg])
  const [busy, setBusy] = useState(false),
    lock = useRef(false),
    [preflight, setPreflight] = useState<{ key: string; face: Data }>(),
    [original, setOriginal] = useState<string>()
  const preflightKey = JSON.stringify([project?.id, side, project?.revision])
  const pre = preflight?.key === preflightKey ? preflight.face : {}
  const mode = 'quality',
    { ready: gpuReady, warning: gpuWarning } = portraitDevice(caps),
    ultraActive = Boolean(settings.ultraLayers && caps?.ultra_layers?.supported),
    ultraCap = ultraActive ? Math.min(30000, Number(caps?.ultra_layers?.max_capacity || 30000)) : 0,
    effectiveSafeLimit = ultraActive ? 3000 : settings.safeLimit,
    ultraMax = ultraActive && faceLimit(side) === 3000 ? ultraCap : 0,
    ultra = ultraMax > 3000,
    hardware = ultra ? ultraMax : Number(caps?.modes?.[mode]?.max_capacity) || 0,
    limit = ultra ? ultraMax : Math.min(effectiveSafeLimit, faceLimit(side)),
    backing = face.backing?.layers || 0
  const max = Math.max(
      0,
      Math.min(
        limit - (face.occupied_layers || 0) - (pre.mark_layers ??
          (face.marks || []).reduce((sum: number, mark: Data) => sum + Number(mark.layers || 0), 0)),
        hardware,
      ),
    ),
    min = Math.max(3, backing + 3)
  const resetBudget = clamp(recommendedFaceBudget(side), min, max)
  const [budget, setBudget] = useState(3),
    [budgetText, setBudgetText] = useState<string | null>(null),
    [paintHistory, setPaintHistory] = useState(() => {
      const saved = recall<unknown>(paintHistoryKey, null)
      if (Array.isArray(saved)) return recentPaintBudgets(saved)
      // Older direct jobs without a capacity plan used the full face budget as-is.
      return recentPaintBudgets(app.jobs
        .filter(({ kind, row }) => kind === 'portrait' && row.studio &&
          !row.studio.split && !row.portrait_capacity_plan)
        .map(({ row }) => row.capacity))
    }),
    [place, setPlace] = useState<Placement>(basePlacement),
    [dirty, setDirty] = useState(false)
  const pose = useRef<Placement>(place),
    budgetValue = useRef(budget),
    editCount = useRef(0)
  pose.current = place
  const [pickedJob, setPickedJob] = useState(''),
    [section, setSection] = useState('')
  const [dismissed, setDismissed] = useState<Set<string>>(() => new Set())
  const setPlacement = (p: Placement) => {
    editCount.current++
    pose.current = p
    setPlace(p)
    setDirty(true)
  }
  const faceTasks = app.jobs
    .filter(
      (j) =>
        j.kind === 'portrait' &&
        j.row.studio?.project === project?.id &&
        j.row.studio?.side === side,
    )
    .sort((a, b) => Number(b.row.created || 0) - Number(a.row.created || 0))
  const head = faceTasks.find((j) => j.id === pickedJob) || faceTasks[0]
  const isDismissed = (id: string) => dismissed.has(id) ||
    faceTasks.some(j => j.id === id && j.row.deliveryState === 'dismissed')
  const latest = head && !isDismissed(head.id) ? head : undefined
  const splitJobs = latest?.row.studio?.split
    ? faceTasks.filter((j) => j.row.studio.split === latest.row.studio.split)
    : []
  const scenePending = Boolean(project?.vehicle?.ordinal) && !preferManual && !shellFailure && !scene.scene && !scene.error
  const canSplit = !!scene.scene?.auto_crop_available && !face.backing && !face.accepted?.compact_from
  const [splitCap, setSplitCap] = useState<Data | null>(null)
  const splitIdentity = [project?.id, project?.vehicle?.ordinal, project?.vehicle?.kit, appearance, side, scene.scene?.model_sha256,
    project?.faces?.top_rear?.occupied_layers, project?.faces?.top_rear?.marks?.reduce((total: number, mark: Data) => total + Number(mark.layers || 0), 0)].join('/')
  const activeSplit = splitCap?.identity === splitIdentity ? splitCap : null
  const splitPending = !face.backing && !face.accepted?.compact_from && (scenePending || (canSplit && !activeSplit))
  const wantsCropPending = Boolean(o.crop) && splitPending
  const latestSplitIdentity = useRef(splitIdentity)
  latestSplitIdentity.current = splitIdentity
  const latestWantsCropPending = useRef(wantsCropPending)
  latestWantsCropPending.current = wantsCropPending
  const bodySection = activeSplit?.body_section || 'Right'
  const primarySection = (latest?.row.studio?.primarySection as string | undefined) || bodySection
  const job =
    (section ? splitJobs.find((j) => j.row.studio.section === section) : undefined) ||
    splitJobs.find((j) => j.row.studio.section === primarySection) ||
    splitJobs.find((j) => !j.row.studio.section?.startsWith('Glass_') && j.row.studio.section !== 'Top') ||
    latest
  // A fresh WebView can see a verified project result before its local task context is restored.
  const jobId = job?.id || [pre.adoptable_job, face.accepted?.job].find(id => id && !isDismissed(id)),
    jobState = job?.row.status || (jobId ? 'complete' : '')
  const [showRegions, setShowRegions] = useState(true)
  const patchPointer = face.accepted?.editor_artifact
  const patchPath = faceUrl + '/portrait-patches'
  const patchSplit = job?.row.studio?.split as string | undefined
  const patchSection = job?.row.studio?.section as string | undefined
  const patchContext = JSON.stringify([identity,jobId,patchSplit,patchSection])
  const [patchResultsMap, setPatchResultsMap] = useState<Record<string, { version: string | null; layers?: number }>>({})
  const knownPatch = patchResultsMap[patchContext]
  const patchVersion = knownPatch ? knownPatch.version
    : patchPointer?.kind === 'portrait_patch' && face.accepted?.job === jobId ? patchPointer.id : null
  const [activePatch, setActivePatch] = useState<ActivePatchTask | null>(null)
  const [openPatchToken, setOpenPatchToken] = useState(0)
  const pendingPatchJumpRef = useRef<{ side: Side; baseJob: string; section?: string } | null>(null)
  const [patchCompletedSignal, setPatchCompletedSignal] = useState<{
    contextKey: string
    token: number
    jobId: string
    version: string | null
    layers?: number
  } | null>(null)
  const completedPatchJobsRef = useRef<Set<string>>(new Set())
  const patchRunning = Boolean(
    activePatch &&
      activePatch.projectId === project?.id &&
      isActivePatchJob(activePatch.job),
  )
  const patchRunningRef = useRef(patchRunning)
  patchRunningRef.current = patchRunning
  const appLiveRef = useRef(app)
  appLiveRef.current = app
  useEffect(() => {
    ;(window as Data).__FORMLOOM_PATCH_RUNNING__ = patchRunning
    return () => {
      ;(window as Data).__FORMLOOM_PATCH_RUNNING__ = false
    }
  }, [patchRunning])
  useEffect(() => {
    if (activePatch && project?.id && activePatch.projectId !== project.id) {
      setActivePatch(null)
    }
  }, [project?.id, activePatch])
  const activePatchJobId = activePatch?.job.id
  useEffect(() => {
    if (!activePatchJobId || !activePatch || completedPatchJobsRef.current.has(activePatchJobId)) return
    const task = activePatch
    let live = true
    let timer: number | undefined
    let failCount = 0
    async function pollPatch() {
      try {
        const [row, events] = await Promise.all([
          api<PatchJob>('/jobs/' + task.job.id),
          api<PatchProgress[]>('/jobs/' + task.job.id + '/events'),
        ])
        if (!live) return
        failCount = 0
        const latestProg = [...events].reverse().find((e) => e.stage_progress)
        setActivePatch((cur) =>
          cur && cur.job.id === task.job.id
            ? { ...cur, job: row, progress: latestProg ?? cur.progress }
            : cur,
        )
        if (!isActivePatchJob(row)) {
          if (completedPatchJobsRef.current.has(task.job.id)) return
          completedPatchJobsRef.current.add(task.job.id)
          if (row.status === 'complete') {
            const limitsQuery = new URLSearchParams({
              safe_limit: String(task.safeLimit),
              base_job: task.baseJob,
            })
            if (task.split && task.section) {
              limitsQuery.set('split', task.split)
              limitsQuery.set('section', task.section)
            }
            const [freshProject, freshLimits] = await Promise.all([
              api('/projects/' + task.projectId).catch(() => null),
              api<{ version: string | null; layers?: number }>(task.path + '?' + limitsQuery).catch(() => undefined),
            ])
            if (!live) return
            if (freshProject && appLiveRef.current.isActiveProject(task.projectId)) {
              appLiveRef.current.setProject(freshProject)
            }
            if (freshLimits) {
              setPatchResultsMap((prev) => ({
                ...prev,
                [task.contextKey]: { version: freshLimits.version, layers: freshLimits.layers },
              }))
            }
            if (task.split) {
              const splitRows = appLiveRef.current.jobs.filter(
                (j) => j.kind === 'portrait' && j.row.studio?.split === task.split,
              )
              const expectedSections = splitRows[0]?.row.studio?.sections as string[] | undefined
              if (
                splitRows.length > 0 &&
                splitRows.every((r) => r.row.status === 'complete') &&
                (!expectedSections || splitRows.length === expectedSections.length)
              ) {
                const existingPatchVersions = new Map<string, string | null>()
                for (const existing of appLiveRef.current.items) {
                  if (existing.project === task.projectId && existing.meta?.splitId === task.split && existing.meta?.section) {
                    if (Object.prototype.hasOwnProperty.call(existing.meta, 'patchVersion')) {
                      existingPatchVersions.set(existing.meta.section, existing.meta.patchVersion ?? null)
                    }
                  }
                }
                await refreshSplitDelivery(
                  task.projectId,
                  task.side,
                  task.split,
                  Object.fromEntries(splitRows.map((r) => [r.row.studio.section, r.id])),
                  (item) => {
                    const sec = item.meta?.section
                    const nextPatchVer =
                      sec && sec === task.section && freshLimits
                        ? freshLimits.version
                        : sec && existingPatchVersions.has(sec)
                          ? existingPatchVersions.get(sec)
                          : undefined
                    appLiveRef.current.addItem(
                      nextPatchVer !== undefined
                        ? { ...item, meta: { ...item.meta, patchVersion: nextPatchVer } }
                        : item,
                    )
                  },
                ).catch(() => {
                  appLiveRef.current.notify('补画已保存，导出预览待刷新')
                })
              }
            }
            setPatchCompletedSignal((prev) => ({
              contextKey: task.contextKey,
              token: (prev?.token ?? 0) + 1,
              jobId: task.job.id,
              version: freshLimits?.version ?? null,
              layers: freshLimits?.layers,
            }))
            appLiveRef.current.notify(
              `${sideNames[task.side]}局部补画完成，已更新成品`,
            )
          } else if (row.status === 'failed') {
            appLiveRef.current.notify(row.error || '补画失败')
          }
          setActivePatch((cur) => (cur?.job.id === task.job.id ? null : cur))
          return
        }
      } catch (err) {
        if (!live) return
        const status = err instanceof ApiError ? err.status : (err as { status?: number })?.status
        failCount += 1
        if (status === 404 || failCount >= 8) {
          completedPatchJobsRef.current.add(task.job.id)
          setActivePatch((cur) => (cur?.job.id === task.job.id ? null : cur))
          appLiveRef.current.notify('补画任务状态已失效或服务中断，已停止轮询')
          return
        }
      }
      if (live) timer = window.setTimeout(pollPatch, 650)
    }
    void pollPatch()
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [activePatchJobId])
  const patchQuery = new URLSearchParams()
  if (jobId) patchQuery.set('base_job',jobId)
  if (patchSplit && patchSection) { patchQuery.set('split',patchSplit); patchQuery.set('section',patchSection) }
  const patchPreviewPath = patchVersion ? patchPath + '/' + patchVersion + '/preview.png?' + patchQuery : undefined
  const patchImage = useImage(patchPreviewPath)
  const replay = useReplay(jobId, jobState, studioActive),
    nativeImg = useImage(replay.native),
    otherFrameImg = useImage(
      !replay.cachedFrameUrl && replay.frame !== replay.native ? replay.frame : undefined,
    ),
    frameImg =
      replay.cachedFrameUrl ||
      (replay.frame === replay.native ? nativeImg : otherFrameImg) ||
      nativeImg,
    livePreview = useLivePreview(jobId, studioActive && jobState === 'running' && view !== '3d' && caps?.live_preview !== false),
    atLiveHead = jobState === 'running' && (replay.frames === 0 || replay.index >= replay.frames - 1),
    finalFrameImg = patchImage || nativeImg || frameImg,
    displayFrameImg = atLiveHead && livePreview.url ? livePreview.url
      : view === 'split' && jobState === 'complete' ? finalFrameImg
      : patchImage && replay.index >= replay.frames - 1 ? patchImage : frameImg,
    sourceImg = useImage(replay.original)
  const historyScopeAsset = typeof face.asset_id === 'string' && face.asset_id ? face.asset_id : 'none'
  const historyScopeSection = patchSection || 'main'
  const historyKey = project?.id ? `${project.id}/${side}/${historyScopeAsset}/${historyScopeSection}` : ''
  const [historyVersion, setHistoryVersion] = useState(0)
  const [selectedHistoryId, setSelectedHistoryId] = useState<string | null>(null)
  void historyVersion
  const historyList = historyKey ? (studioHistoryStore.get(historyKey) || []) : []
  const activeSnapshotPath = jobState === 'complete' ? (patchPreviewPath || replay.native) : undefined
  const latestHistoryEntry =
    (activeSnapshotPath ? historyList.find((item) => item.previewUrl === activeSnapshotPath) : undefined) ||
    (historyList.length > 0 ? historyList[historyList.length - 1] : undefined)
  const selectedHistory =
    selectedHistoryId && latestHistoryEntry && selectedHistoryId !== latestHistoryEntry.id
      ? historyList.find((item) => item.id === selectedHistoryId) || null
      : null
  const historyImgState = useImageState(selectedHistory?.previewUrl)
  const viewingHistory = Boolean(selectedHistory && view !== '3d')
  const historyReady = Boolean(viewingHistory && historyImgState.status === 'loaded' && historyImgState.src)
  const historyLoading = Boolean(viewingHistory && historyImgState.status === 'loading')
  const historyError = Boolean(viewingHistory && historyImgState.status === 'error')
  // Never fall back to current frame pixels when a historical snapshot is loading or failed (P1-18).
  const stageDisplayImg = viewingHistory ? (historyReady ? historyImgState.src : '') : displayFrameImg
  useEffect(() => {
    setSelectedHistoryId(null)
  }, [historyKey])
  const workingAspect = replay.workingAspect ?? 1000 / 688
  const compare = view === 'split' && !!sourceImg && !!stageDisplayImg
  const topMax = ultra
    ? Math.min(activeSplit?.ultra_top_limit ?? activeSplit?.top_limit ?? 0, hardware)
    : Math.min(activeSplit?.top_limit ?? 0, hardware, effectiveSafeLimit, 3000)
  const topCan = !!activeSplit?.top_available && topMax >= 3
  const crossAvailable = !!activeSplit?.glass_available || topCan
  const crop = canSplit && !!activeSplit?.available && !!o.crop,
    crossBody = crop && crossAvailable && !!o.glass,
    glass = crossBody && !!activeSplit?.glass_available,
    adjacentTop = crossBody && topCan,
    glassMax = Math.min(1000, hardware, effectiveSafeLimit),
    glassDefault = clamp(400, 3, Math.max(3, glassMax)),
    glassBudget = clamp(Number(o.glassBudget ?? glassDefault), 3, Math.max(3, glassMax)),
    topDefault = clamp(1000, 3, Math.max(3, topMax)),
    topBudget = clamp(Number(o.topBudget ?? topDefault), 3, Math.max(3, topMax)),
    topWarning = activeSplit?.top_warning_threshold ?? 1500
  const [referenceChoice, setReferenceChoice] = useState('')
  const referenceSections = [
    { id: bodySection, label: '车漆' },
    ...(glass ? [{ id: String(activeSplit?.glass_section), label: '车窗' }] : []),
    ...(adjacentTop ? [{ id: 'Top', label: '共享顶部' }] : []),
  ]
  const referenceSection = referenceSections.find(section => section.id === referenceChoice)?.id ?? bodySection
  const referenceScope = [app.page, splitIdentity, face.asset_id, crop, crossBody, referenceSection].join('/')
  const latestReferenceScope = useRef(referenceScope)
  latestReferenceScope.current = referenceScope
  const splitReason = face.backing ? '请先关闭当前车面的底影。'
    : face.accepted?.compact_from ? '此车面正在复用压缩图组，不能同时执行裁切。'
      : scenePending ? '正在读取三维车壳与分区…'
        : !scene.scene?.auto_crop_available ? (scene.scene?.appearance_warnings?.[0] || '当前车面缺少可用的分区或贴花图集。')
          : !activeSplit ? '正在核对车漆和玻璃的投影…'
        : !activeSplit.available ? String(activeSplit.detail || '当前车壳资源没有裁切数据。')
        : activeSplit.calibration === 'exact' ? '精确校准 · 原厂车面实拍参照'
        : crossAvailable
          ? (!activeSplit.glass_available && topCan
            ? '自动推算 · 此视角没有原厂可贴车窗，仅延伸至共享顶部'
            : '自动推算 · 按可贴部位分别生成，游戏内可整体微调')
        : '自动推算 · 此视角没有其他可贴部位'
  const expected = useRef(identity)
  expected.current = identity
  const draftKey = useRef('')
  const drag = useRef<{
    x: number
    y: number
    p: Placement
    w: number
    h: number
  } | null>(null)
  useLayoutEffect(() => {
    const jump = pendingPatchJumpRef.current
    if (jump && jump.side === side) {
      pendingPatchJumpRef.current = null
      setView('result')
      setZoom(1)
      setPickedJob(jump.baseJob)
      setBig(false)
      setSection(jump.section || '')
      setOpenPatchToken((n) => n + 1)
      return
    }
    setView('3d')
    setZoom(1)
    setPickedJob('')
    setBig(false)
    setSection('')
  }, [identity, project?.vehicle?.ordinal])
  const restoredView = useRef<string | undefined>(undefined)
  const recoveryTarget = faceTasks.find(j => j.id === app.restoringPortrait && !isDismissed(j.id) &&
    (j.row.studio.vehicle == null || j.row.studio.vehicle === project?.vehicle?.ordinal))
  const recoveredId = recoveryTarget?.id, recoveredSection = recoveryTarget?.row.studio?.section
  useEffect(() => {
    if (!recoveredId || restoredView.current === recoveredId) return
    restoredView.current = recoveredId
    setPickedJob(recoveredId)
    if (recoveredSection) setSection(recoveredSection)
    setView('result')
  }, [recoveredId, recoveredSection])
  useEffect(() => {
    if (draftKey.current !== identity || !dirty) {
      if (draftKey.current !== identity) setBudgetText(null)
      draftKey.current = identity
      budgetValue.current = Math.max(min, initialFaceBudget(side, face, max))
      setBudget(budgetValue.current)
      setPlace({ ...basePlacement, ...face.placement })
      setDirty(false)
    } else if (max >= min && budgetValue.current > max) {
      setBudgetText(null)
      budgetValue.current = max
      setBudget(max)
    }
  }, [identity, face.asset_id, face.budget, face.placement, max, min, dirty])
  useEffect(() => {
    let live = true
    if (isStudioPage && project)
      api(
        '/projects/' +
          project.id +
          '/export-preflight?revision=' +
          project.revision,
      )
        .then((r) => {
          if (live) setPreflight({ key: preflightKey, face: r.faces?.[side] || {} })
        })
        .catch(() => {})
    return () => {
      live = false
    }
  }, [isStudioPage, project?.id, project?.revision, side, preflightKey])
  useEffect(() => {
    let live = true
    setOriginal(undefined)
    if (face.asset_id)
      api<Data[]>('/assets/' + face.asset_id + '/revisions')
        .then((list) => {
          if (live) setOriginal(list.find((r) => !r.parent)?.id || list[0]?.id)
        })
        .catch(() => {})
    return () => {
      live = false
    }
  }, [face.asset_id])
  useEffect(() => {
    if (!isStudioPage) return
    let live = true
    setSplitCap(null)
    if (scene.scene?.auto_crop_available)
      api('/projects/' + project?.id + '/vehicle-split?face=' + side + '&include_top=' + (side === 'left' || side === 'right'))
        .then((r) => {
          if (live) setSplitCap({ ...r, identity: splitIdentity })
        })
        .catch(error => {
          if (live) setSplitCap({ identity: splitIdentity, available: false, detail: String(error) })
        })
    return () => {
      live = false
    }
  }, [isStudioPage, scene.scene?.auto_crop_available, splitIdentity])
  useEffect(() => {
    if (!isStudioPage && big) setBig(false)
  }, [isStudioPage, big])
  useEffect(() => {
    if (!isStudioPage || !big) return
    const stageEl = stagePanelRef.current
    if (stageEl && !stageEl.contains(document.activeElement)) {
      stageEl.focus({ preventScroll: true })
    }
    const close = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if (
        e.defaultPrevented ||
        e.isComposing ||
        document.querySelector('[aria-modal="true"], dialog[open], .queue-drawer.open, .fl-select-list, .color-popover.open')
      )
        return
      setBig(false)
    }
    const keepFocusInStage = (e: FocusEvent) => {
      const target = e.target as HTMLElement | null
      if (!target || !stageEl) return
      if (
        stageEl.contains(target) ||
        target.closest('.topbar, [aria-modal="true"], dialog[open], .queue-drawer.open, .fl-select-list, .color-popover.open')
      )
        return
      stageEl.focus({ preventScroll: true })
    }
    window.addEventListener('keydown', close)
    document.addEventListener('focusin', keepFocusInStage)
    return () => {
      window.removeEventListener('keydown', close)
      document.removeEventListener('focusin', keepFocusInStage)
    }
  }, [isStudioPage, big])

  async function operation(fn: () => Promise<void>) {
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
  }
  async function commit(p = pose.current, requestedBudget = budgetValue.current) {
    if (!project) throw Error('请先导入当前车面的立绘')
    if (patchRunningRef.current) throw Error('后台局部补画进行中，请等待完成或取消后再修改')
    if (!Number.isInteger(requestedBudget) || requestedBudget < min || requestedBudget > max)
      throw Error('车面预算可用范围为 ' + min + '–' + max + ' 层')
    if (
      !dirty &&
      requestedBudget === face.budget &&
      JSON.stringify(p) === JSON.stringify(face.placement)
    )
      return project
    const whenSubmitted = editCount.current
    const response = await mutateProject(faceUrl, {
      asset_id: face.asset_id || null,
      placement: p,
      allow_ultra_layers: ultra,
      budget: requestedBudget,
      occupied_layers: face.occupied_layers || 0,
    })
    if (expected.current === identity && editCount.current === whenSubmitted)
      setDirty(false)
    return response
  }
  const pendingDraftRef = useRef<{
    projectId?: string
    identity: string
    faceUrl: string
    face: Data
    pose: Placement
    budget: number
    ultra: boolean
    min: number
    max: number
    dirty: boolean
    edit: number
  } | null>(null)
  pendingDraftRef.current = {
    projectId: project?.id,
    identity,
    faceUrl,
    face,
    pose: { ...pose.current },
    budget: budgetValue.current,
    ultra,
    min,
    max,
    dirty,
    edit: editCount.current,
  }
  async function flushPlacement(snap = pendingDraftRef.current) {
    if (!snap || !snap.dirty || !snap.projectId || !snap.face?.asset_id || patchRunningRef.current)
      return
    if (!Number.isInteger(snap.budget) || snap.budget < snap.min || snap.budget > snap.max)
      return
    if (
      snap.budget === snap.face.budget &&
      JSON.stringify(snap.pose) === JSON.stringify(snap.face.placement)
    ) {
      if (expected.current === snap.identity && editCount.current === snap.edit) setDirty(false)
      return
    }
    await mutateProject(snap.faceUrl, {
      asset_id: snap.face.asset_id,
      placement: snap.pose,
      allow_ultra_layers: snap.ultra,
      budget: snap.budget,
      occupied_layers: snap.face.occupied_layers || 0,
    })
    if (expected.current === snap.identity && editCount.current === snap.edit) {
      setDirty(false)
    }
  }
  const flushPlacementRef = useRef(flushPlacement)
  flushPlacementRef.current = flushPlacement
  useEffect(() => {
    app.registerStudioFlush(() => flushPlacementRef.current())
    return () => app.registerStudioFlush(null)
  }, [app.registerStudioFlush])
  useEffect(() => {
    return () => {
      const snap = pendingDraftRef.current
      if (snap && snap.dirty && snap.identity === identity && snap.projectId && snap.face?.asset_id && !patchRunningRef.current) {
        void flushPlacementRef.current(snap).catch(() => {})
      }
    }
  }, [identity])
  async function importFace(dropped?: File) {
    if (patchRunningRef.current) throw Error('后台局部补画进行中，请等待完成或取消后再修改')
    const startIdentity = identity
    const hadProject = Boolean(project?.id)
    const startPose = { ...pose.current }
    const startBudget = budgetValue.current
    const wasDirty = dirty
    const prepared = await prepareArtwork(dropped)
    if (!prepared) return
    if (expected.current !== startIdentity) return
    const { assetId, artwork: art, size } = prepared
    const current = await app.ensureProject()
    const actualSide: Side = side
    const target = current.faces[actualSide]
    const targetIdentity = current.id + '/' + actualSide
    const targetFaceUrl = '/projects/' + current.id + '/faces/' + actualSide
    if (expected.current !== targetIdentity && (hadProject || expected.current !== startIdentity)) return
    const actualUltraMax = ultraActive && faceLimit(actualSide) === 3000 ? ultraCap : 0
    const actualUltra = actualUltraMax > 3000
    const actualLimit = actualUltra ? actualUltraMax : Math.min(effectiveSafeLimit, faceLimit(actualSide))
    const actualHardware = actualUltra ? actualUltraMax : Number(caps?.modes?.[mode]?.max_capacity) || 0
    const marks = (target.marks || []).reduce((sum: number, mark: Data) => sum + Number(mark.layers || 0), 0)
    const importMin = target.asset_id === assetId ? Math.max(3, (target.backing?.layers || 0) + 3) : 3
    const importMax = Math.min(actualLimit - (target.occupied_layers || 0) - marks, actualHardware || 2500)
    if (importMax < importMin) throw Error('当前车面预算不足，请先减少已占用层数')
    let placement = startPose
    if (
      !target.asset_id &&
      (Object.keys(basePlacement) as (keyof Placement)[]).every(
        (k) => placement[k] === basePlacement[k],
      )
    ) {
      placement = {
        ...basePlacement,
        width: fitArtworkWidth(actualSide, size),
      }
    }
    clearAppliedFaceFx(targetIdentity)
    clearBackingColor(current.id, actualSide)
    await mutateProject(targetFaceUrl, {
      asset_id: assetId,
      allow_ultra_layers: actualUltra,
      budget: clamp(wasDirty ? startBudget : initialFaceBudget(actualSide, target, importMax), importMin, importMax),
      placement,
      occupied_layers: target.occupied_layers || 0,
    })
    await mutateProject(targetFaceUrl + '/artwork', { artwork_revision: art.id })
    setFaceOptions({
      effectBase: art.id,
      effectResult: art.id,
      edge: 'none',
      style: 'color',
      backMode: undefined,
      angle: undefined,
      distance: undefined,
      opacity: undefined,
      shadowColor: undefined,
      outlineWidth: undefined,
      workingCopy: undefined,
    }, targetIdentity)
    if (expected.current === targetIdentity) setDirty(false)
    const isFlat = await looksLikeFlatIcon(dropped || imagePath(art.id)!)
    if (isFlat && expected.current === targetIdentity) setIconWarn(dropped?.name || '当前图片')
  }
  async function removeFace() {
    if (!project || !face.asset_id) return
    if (patchRunningRef.current) throw Error('后台局部补画进行中，请等待完成或取消后再修改')
    const targetIdentity = identity
    const marks = (face.marks || []).reduce((sum: number, mark: Data) => sum + Number(mark.layers || 0), 0)
    const physicalMax = Math.max(3, (ultra ? ultraMax : faceLimit(side)) - (face.occupied_layers || 0) - marks)
    const rawBudget = dirty ? budgetValue.current : (face.budget ?? budgetValue.current)
    const preservedBudget = clamp(Math.round(Number(rawBudget) || recommendedFaceBudget(side)), 3, physicalMax)
    clearAppliedFaceFx(targetIdentity)
    clearBackingColor(project.id, side)
    const faceUrl = '/projects/' + project.id + '/faces/' + side
    await mutateProject(faceUrl, {
      asset_id: null,
      allow_ultra_layers: ultra,
      budget: preservedBudget,
      placement: basePlacement,
      occupied_layers: face.occupied_layers || 0,
    })
    setFaceOptions({
      effectBase: undefined,
      effectResult: undefined,
      edge: 'none',
      style: 'color',
      backMode: undefined,
      angle: undefined,
      distance: undefined,
      opacity: undefined,
      shadowColor: undefined,
      outlineWidth: undefined,
      workingCopy: undefined,
    }, targetIdentity)
    if (expected.current === targetIdentity) {
      pose.current = basePlacement
      setPlace(basePlacement)
      setDirty(false)
      setPickedJob('')
      setView('3d')
    }
    notify('已移除当前面原图')
  }
  function prepareSplit(doc: Data, submittedBudget: number, retryOf?: string) {
    if (!activeSplit?.available) throw Error('该车型与车面没有可用的原厂分区')
    const budgets: Data = { [bodySection]: { capacity: submittedBudget, mode } }
    if (glass) budgets[activeSplit.glass_section] = { capacity: glassBudget, mode }
    if (adjacentTop) budgets.Top = { capacity: topBudget, mode }
    return api('/projects/' + doc.id + '/vehicle-split', {
      revision: doc.revision, face: side, cross_window: crossBody, budgets, allow_ultra_layers: ultra,
      ...(retryOf && { retry_of: retryOf }),
    })
  }
  async function sendSplitReference() {
    if (!pageAvailable('06', settings)) {
      notify('当前工作区模式未开启「贴图编辑器」，请在「设置」中开启后再送往编辑器')
      return
    }
    if (!project?.id || !face.asset_id || !crop) return
    const targetIdentity = identity
    const targetScope = referenceScope
    const edit = editCount.current
    const submittedBudget = budgetValue.current
    const submittedPose = { ...pose.current }
    await flushFaceEffects(targetIdentity)
    if (
      expected.current !== targetIdentity ||
      latestReferenceScope.current !== targetScope ||
      editCount.current !== edit
    )
      return
    if (
      submittedBudget !== face.budget ||
      Object.entries(submittedPose).some(([field, value]) => face.placement?.[field] !== value)
    )
      await commit(submittedPose, submittedBudget)
    if (
      expected.current !== targetIdentity ||
      latestReferenceScope.current !== targetScope ||
      editCount.current !== edit
    )
      return
    const doc = await api('/projects/' + project.id)
    if (
      expected.current !== targetIdentity ||
      latestReferenceScope.current !== targetScope ||
      editCount.current !== edit
    )
      return
    if (doc.faces?.[side]?.asset_id !== face.asset_id || doc.vehicle?.ordinal !== project.vehicle?.ordinal ||
        appearanceKey(doc.vehicle?.appearance) !== appearance ||
        Object.entries(submittedPose).some(([field, value]) => doc.faces[side].placement[field] !== value))
      throw Error('原画、摆位或车辆已更新，请重新裁切')
    const plan = await prepareSplit(doc, submittedBudget)
    if (
      expected.current !== targetIdentity ||
      latestReferenceScope.current !== targetScope ||
      editCount.current !== edit
    )
      return
    const spec = plan.sections?.[referenceSection]
    if (!spec?.asset_id || spec.state === 'empty') throw Error('当前分区没有裁切图案，请调整摆位或另选分区')
    app.openEditor({ kind: 'split_reference', project: doc.id, side, split: plan.id,
      section: referenceSection, asset_id: spec.asset_id })
  }
  async function requestGenerate() {
    if (preGenCheckingRef.current || busy || generating || patchRunning) return
    if (wantsCropPending) {
      notify('正在核对车壳投影，请稍候片刻再开始生成')
      return
    }
    const targetIdentity = identity
    preGenCheckingRef.current = true
    try {
      const artworkKey = `${face.asset_id || ''}:${face.artwork_revision || ''}`
      const alreadyAcked = acknowledgedPortraitWarnRef.current.has(artworkKey)
      let imgCheck: ReturnType<typeof inspectPortraitImage> = null
      if (!alreadyAcked) {
        if (sourceUrl && decoded?.url === sourceUrl) {
          imgCheck = inspectPortraitImage(decoded.image)
        } else if (placementSource) {
          let tempUrl = ''
          try {
            const raw = await bytes(placementSource)
            tempUrl = blobUrl(raw)
            const img = new Image()
            img.src = tempUrl
            await img.decode()
            imgCheck = inspectPortraitImage(img)
          } catch {
            imgCheck = null
          } finally {
            if (tempUrl) URL.revokeObjectURL(tempUrl)
          }
        }
      }
      let gameRunning = false
      try {
        const res = await api<{ running?: boolean | null }>('/vinyl-library/game-status')
        gameRunning = res?.running === true
      } catch {
        gameRunning = false
      }
      if (expected.current !== targetIdentity) return
      const unmatted = Boolean(imgCheck?.unmatted)
      const lowRes = Boolean(imgCheck?.lowRes)
      if (gameRunning || unmatted || lowRes) {
        setPreGenAlert({
          artworkKey,
          gameRunning,
          unmatted,
          lowRes,
          width: imgCheck?.w ?? 0,
          height: imgCheck?.h ?? 0,
        })
        return
      }
      void operation(generate)
    } finally {
      preGenCheckingRef.current = false
    }
  }
  async function generate() {
    if (!project || !face.asset_id) throw Error('请先为当前车面载入立绘')
    if (patchRunningRef.current) throw Error('后台局部补画进行中，请等待完成或取消后再开始生成')
    if (wantsCropPending) throw Error('正在核对车壳投影，请稍候片刻再开始生成')
    const targetIdentity = identity
    const startSplitIdentity = splitIdentity
    const wantedCrop = Boolean(o.crop)
    const submittedBudget = budgetValue.current
    const submittedPose = { ...pose.current }
    await flushFaceEffects(targetIdentity)
    if (expected.current !== targetIdentity) return
    const flushedDoc = await api('/projects/' + project.id)
    if (expected.current !== targetIdentity) return
    const flushedFace = flushedDoc.faces?.[side] || {}
    const latestBacking = flushedFace.backing?.layers || 0
    const latestMin = Math.max(3, latestBacking + 3)
    const effectiveBudget = Math.max(submittedBudget, latestMin)
    if (!Number.isInteger(effectiveBudget) || effectiveBudget < latestMin || effectiveBudget > max)
      throw Error('车面预算可用范围为 ' + latestMin + '–' + max + ' 层')
    if (effectiveBudget !== submittedBudget) {
      budgetValue.current = effectiveBudget
      setBudget(effectiveBudget)
    }
    const effectiveCrop = crop && !flushedFace.backing && !flushedFace.accepted?.compact_from
    await commit(submittedPose, effectiveBudget)
    if (expected.current !== targetIdentity) return
    const rememberBudget = () => {
      const history = recentPaintBudgets([effectiveBudget, ...paintHistory])
      setPaintHistory(history)
      persist(paintHistoryKey, history)
    }
    const doc = await api('/projects/' + project.id),
      ctx: Data = { project: project.id, side, vehicle: doc.vehicle?.ordinal, shadowColor: o.shadowColor }
    if (expected.current !== targetIdentity) return
    if (doc.vehicle?.ordinal !== project.vehicle?.ordinal || appearanceKey(doc.vehicle?.appearance) !== appearance)
      throw Error('车型或外观已更改，请刷新摆位后重新提交')
    const finalFace = doc.faces?.[side] || {}
    const finalCrop = effectiveCrop && !finalFace.backing && !finalFace.accepted?.compact_from
    if (wantedCrop && finalCrop && (latestWantsCropPending.current || latestSplitIdentity.current !== startSplitIdentity))
      throw Error('车壳投影状态已刷新，请稍候重新开始生成')
    if (finalCrop) {
      // Completed, review, dismissed, or failed splits need a fresh plan on regeneration so they do not hit idempotency.
      const headSplitRunning = Boolean(
        head?.row.studio?.split &&
          faceTasks.some((j) => j.row.studio?.split === head.row.studio.split && activeJob(j.row.status)),
      )
      const retryOf = head?.row.studio?.split && !splitRunning && !headSplitRunning
        ? head.row.studio.split : undefined
      const plan = await prepareSplit(doc, effectiveBudget, retryOf)
      if (expected.current !== targetIdentity) return
      const skippedSet = new Set<string>(Array.isArray(plan.skipped_sections) ? plan.skipped_sections : [])
      const requests = plan.generation_requests && typeof plan.generation_requests === 'object'
        ? plan.generation_requests
        : {}
      const sections = referenceSections
        .map(s => s.id)
        .filter(s => !skippedSet.has(s) && Boolean(requests[s]))
      if (!sections.length) {
        const bodyState = plan.sections?.[bodySection]?.state
        if (bodyState === 'insufficient_ink')
          throw Error('当前摆位在有效车漆区域覆盖的图案像素过少，请放大或移动图案后重试')
        throw Error('当前摆位没有覆盖可用的生成范围，请调整摆位后重试')
      }
      const rows = await app.submitStudioSplit(sections.map(s => ({
        request: {
          ...requests[s],
          allow_ultra_layers: ultra,
          request_id: 'desktop-split/' + plan.id + '/' + s,
          split_project: doc.id,
          record: true,
        },
        studio: { ...ctx, split: plan.id, section: s, sections, primarySection: bodySection },
      })))
      const body = rows[sections.indexOf(bodySection)] || rows[0]
      if (body) rememberBudget()
      if (expected.current !== targetIdentity) {
        notify('已加入生成队列')
        return
      }
      if (body) setPickedJob(body.id)
      setSection(sections.includes(bodySection) ? bodySection : sections[0])
    } else {
      const row = await mutateProject(faceUrl + '/jobs', {
        allow_ultra_layers: ultra,
        mode,
        record: true,
        request_id: crypto.randomUUID(),
      })
      trackJob('portrait', { ...row, studio: ctx })
      rememberBudget()
      if (expected.current !== targetIdentity) {
        notify('已加入生成队列')
        return
      }
      setPickedJob(row.id)
      setSection(bodySection)
    }
    setView('result')
    notify('已加入生成队列')
  }
  const sourceEditor =
    jobId && jobState === 'complete'
      ? face.accepted?.job === jobId
        ? { kind: 'project_face', project: project?.id, side }
        : { kind: 'portrait_job', job: jobId }
      : undefined
  const placementPreview =
    face.asset_id && project
      ? faceUrl +
        `/placement-preview?width=${appliedPlacementFrame.width}&height=${appliedPlacementFrame.height}&revision=` +
        project.revision
      : undefined
  const exactPlacement = scene.scene?.split_scope === 'stock_right_fixed_chart' && !!scene.catalog
  const shellAvailable = !!scene.scene?.model_url && !shellFailure
  const manualMode = !!face.asset_id && (preferManual || !!shellFailure ||
    !!scene.error || !project?.vehicle?.ordinal)
  const runningJob = activeJob(jobState)
  const splitRunning = splitJobs.some((j) => activeJob(j.row.status))
  const generating = runningJob || splitRunning
  const completed = jobState === 'complete'
  const acceptedJob = Boolean(jobId && jobId === face.accepted?.job)
  const exportReady = completed && (job?.row.studio?.split
    ? job.row.deliveryState === 'ready' && app.items.some((item) =>
        item.project === project?.id && item.meta?.splitId === job.row.studio.split)
    : acceptedJob && pre.status === 'ready')
  const splitState = splitDeliveryState(job?.row.studio, splitJobs)
  const splitIssue = completed ? splitState.issue : undefined
  const waitingOtherSections = completed && !splitState.ready && !splitIssue
  const reviewDelivery = Boolean(completed && job?.row.deliveryState === 'review')
  const verifyingDelivery = Boolean(
    completed &&
    !exportReady &&
    !waitingOtherSections &&
    !splitIssue &&
    !reviewDelivery &&
    job?.row.studio &&
    !job.row.deliveryState,
  )
  const canCompare = Boolean(completed && sourceImg && finalFrameImg)
  const rawDeliveredLayers = completed
    ? (patchVersion
        ? knownPatch?.layers ??
          (patchPointer?.kind === 'portrait_patch' && patchPointer.id === patchVersion
            ? patchPointer.layers
            : undefined)
        : (acceptedJob ? face.accepted.layers : undefined) ?? replay.totalLayers)
    : undefined
  const deliveredLayers =
    typeof rawDeliveredLayers === 'number' && Number.isFinite(rawDeliveredLayers) && rawDeliveredLayers > 0
      ? rawDeliveredLayers
      : undefined
  const activeSnapshotReady = Boolean(activeSnapshotPath && (patchPreviewPath ? patchImage : nativeImg))
  const activeSnapshotKind: 'gen' | 'patch' = patchPreviewPath ? 'patch' : 'gen'
  const activeSnapshotDedupeKey = activeSnapshotPath
    ? `${activeSnapshotKind}:${jobId || ''}:${patchSection || ''}:${patchVersion || replay.native || ''}`
    : ''
  useEffect(() => {
    if (!historyKey || !activeSnapshotReady || !activeSnapshotPath || !activeSnapshotDedupeKey) return
    const current = studioHistoryStore.get(historyKey) || []
    const existingIdx = current.findIndex(
      (item) => item.dedupeKey === activeSnapshotDedupeKey || item.previewUrl === activeSnapshotPath,
    )
    if (existingIdx >= 0) {
      const existing = current[existingIdx]
      if (deliveredLayers != null && existing.layerCount !== deliveredLayers) {
        const updated = current.slice()
        updated[existingIdx] = { ...existing, layerCount: deliveredLayers }
        studioHistoryStore.set(historyKey, updated)
        setHistoryVersion((v) => v + 1)
      }
      return
    }
    const seq = studioHistorySeq.get(historyKey) || { gen: 0, patch: 0 }
    let label: string
    if (activeSnapshotKind === 'patch') {
      seq.patch += 1
      label = `补画 #${seq.patch}`
    } else {
      seq.gen += 1
      label = seq.gen === 1 ? '初始生成' : `重绘 #${seq.gen - 1}`
    }
    studioHistorySeq.set(historyKey, seq)
    const entry: StudioHistorySnapshot = {
      id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      label,
      previewUrl: activeSnapshotPath,
      layerCount: deliveredLayers,
      timestamp: Date.now(),
      kind: activeSnapshotKind,
      dedupeKey: activeSnapshotDedupeKey,
    }
    const next = [...current, entry].slice(-MAX_STUDIO_HISTORY)
    studioHistoryStore.delete(historyKey)
    studioHistoryStore.set(historyKey, next)
    while (studioHistoryStore.size > 64) {
      const oldestKey = studioHistoryStore.keys().next().value
      if (!oldestKey) break
      studioHistoryStore.delete(oldestKey)
      studioHistorySeq.delete(oldestKey)
    }
    setSelectedHistoryId(null)
    setHistoryVersion((v) => v + 1)
  }, [historyKey, activeSnapshotReady, activeSnapshotPath, activeSnapshotDedupeKey, activeSnapshotKind, deliveredLayers])
  const stageLayers = viewingHistory && selectedHistory
    ? historyReady
      ? (selectedHistory.layerCount != null ? `快照 ${selectedHistory.layerCount} 层` : `历史快照 · ${selectedHistory.label}`)
      : historyError
        ? '历史快照加载失败'
        : '正在加载历史快照…'
    : completed
      ? (deliveredLayers != null ? `成品 ${deliveredLayers} 层` : '正在读取层数')
      : `预算 ${job?.row.capacity ?? budget} 层`
  function handleViewChange(nextView: string) {
    if (nextView === '3d' && selectedHistoryId) {
      setSelectedHistoryId(null)
    }
    if (nextView === 'split' && completed && (!replay.atEnd || replay.playing)) {
      replay.snapToEnd()
    }
    setView(nextView)
  }
  const canAdopt = completed && !exportReady && splitState.ready && !verifyingDelivery && (
    jobId === pre.adoptable_job || Boolean(job && job.row.deliveryState !== 'ready'))
  function dismissPreview() {
    if (!jobId) return
    const ids = splitJobs.length ? splitJobs.map(j => j.id) : [jobId]
    setDismissed(previous => new Set([...previous, ...ids]))
    for (const id of ids) {
      if (faceTasks.some(j => j.id === id)) trackJob('portrait', { id, deliveryState: 'dismissed', deliveryIssue: null })
    }
    setPickedJob('')
    setView('3d')
    notify('已放弃当前预览成品')
  }
  const latestOverlayIds = [...replay.sequence]
    .reverse()
    .find((event) => Array.isArray(event.overlay_ids) && event.overlay_ids.length > 0)?.overlay_ids as
    | string[]
    | undefined
  const activeRegions = runningJob
    ? (latestOverlayIds?.length
        ? replay.regions.filter((r) => latestOverlayIds.includes(r.id)).slice(0, 6)
        : replay.regions.filter((r) => r.role === 'facial' || r.id === 'face').slice(0, 2))
    : replay.regions.filter((r) => r.id === 'face' || r.id === 'face-change' || r.id === 'face-coarse').slice(0, 2)
  const roundProgress = [...replay.sequence].reverse().find(
    (event) => Number(event.stage_progress?.total) > 0,
  )?.stage_progress as { completed?: number; total?: number } | undefined
  const replayPosition = runningJob && livePreview.meta?.total_steps
    ? Math.max(1, Math.min(TICK_GAUGE_COUNT, Math.ceil((livePreview.meta.step / livePreview.meta.total_steps) * TICK_GAUGE_COUNT)))
    : runningJob && roundProgress?.total
      ? Math.max(1, Math.min(TICK_GAUGE_COUNT, Math.ceil((Number(roundProgress.completed || 0) / roundProgress.total) * TICK_GAUGE_COUNT)))
      : replay.isLayerBuildup && replay.totalLayers
        ? Math.max(
            replay.frames > 0 ? 1 : 0,
            Math.min(
              TICK_GAUGE_COUNT,
              Math.round(((replay.currentLayers ?? replay.totalLayers) / replay.totalLayers) * TICK_GAUGE_COUNT),
            ),
          )
        : replay.frames
          ? Math.ceil((Math.max(0, replay.index) + 1) / replay.frames * TICK_GAUGE_COUNT) : 0
  const manualPreview = useArtImage(isStudioPage && manualMode ? placementPreview : undefined, placementPreview, undefined, !!face.asset_id)
  const placementAsset = face.asset_id ? faceUrl + '/placement-preview?layer=source&revision=' + project?.revision : undefined
  const placementSource = face.asset_id && (imagePath(face.artwork_revision) || placementAsset)
  const sourceUrl = useArtImage(isStudioPage && view === '3d' ? placementSource : undefined)
  const backingPath = isStudioPage && face.backing && view === '3d'
    ? faceUrl + '/placement-preview?layer=backing&revision=' + project?.revision : undefined
  const backingUrl = useArtImage(backingPath)
  const [backingImage, setBackingImage] = useState<{ url: string; image: HTMLImageElement }>()
  const [decoded, setDecoded] = useState<{ url: string; image: HTMLImageElement }>()
  const [draftCanvas] = useState(() => {
    const canvas = document.createElement('canvas')
    canvas.width = appliedPlacementFrame.width
    canvas.height = appliedPlacementFrame.height
    return canvas
  })
  const displayDraft = useRef<HTMLCanvasElement>(null)
  const draftReady = !!sourceUrl && decoded?.url === sourceUrl && (!face.backing || (!!backingUrl && backingImage?.url === backingUrl))
  const maxPoseWidth = Math.max(1.8, Number(face.placement?.width) || 0, place.width)
  const minPoseWidth = Math.min(0.1, place.width)
  function stepPoseWidth(direction: number) {
    updatePose('width', clamp(Math.round(place.width * 100 + direction) / 100, minPoseWidth, maxPoseWidth))
  }
  useEffect(() => {
    if (!sourceUrl) return
    let live = true
    const image = new Image()
    image.src = sourceUrl
    void image.decode().then(() => {
      if (live) setDecoded({url: sourceUrl, image})
    }).catch(() => {})
    return () => { live = false }
  }, [sourceUrl])
  useLayoutEffect(() => {
    if (!decoded || !draftReady) return
    drawPlacement(draftCanvas, decoded.image, place, face.backing && backingImage
      ? { image: backingImage.image, frame: face.backing.frame } : undefined)
    const ctx = displayDraft.current?.getContext('2d')
    if (ctx) {
      ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height)
      ctx.imageSmoothingEnabled = true
      ctx.imageSmoothingQuality = 'high'
      ctx.drawImage(draftCanvas, 0, 0, ctx.canvas.width, ctx.canvas.height)
    }
  }, [draftReady, decoded, draftCanvas, place, manualMode, view, face.backing, backingImage])
  useEffect(() => {
    if (!backingUrl) return
    let live = true
    const image = new Image()
    image.src = backingUrl
    void image.decode().then(() => { if (live) setBackingImage({ url: backingUrl, image }) }).catch(() => {})
    return () => { live = false }
  }, [backingUrl])
  const manualRect = useRef<HTMLDivElement>(null)
  const splitLayersFor = (s: Side) =>
    app.items
      .filter(
        (item) =>
          item.project === project?.id &&
          item.side === s &&
          item.kind === 'face' &&
          item.meta?.splitId,
      )
      .reduce((n, item) => Math.max(n, Number(item.layers || 0)), 0)
  const used =
    (pre.manual_occupied_layers ?? face.occupied_layers ?? 0) +
    (pre.mark_layers ?? 0) +
    (pre.editable_group_layers ??
      face.accepted?.editor_artifact?.layers ??
      ((face.accepted?.layers || splitLayersFor(side) || 0) + (face.accepted ? backing : 0)))
  const phase = replay.sequence.at(-1),
    percent = limit ? Math.round((used * 100) / limit) : 0
  const updateRange = (value: number) => {
    if (!Number.isFinite(value) || max < min) return
    const next = clamp(Math.round(value), min, max)
    setBudgetText(null)
    if (next === budgetValue.current) return
    editCount.current++
    budgetValue.current = next
    setBudget(next)
    setDirty(true)
  }
  const updatePose = (k: keyof Placement, v: number | boolean) =>
    setPlacement({ ...pose.current, [k]: v })
  useEffect(() => {
    if (!dirty || !project || !face.asset_id || busy || generating || patchRunning || budgetText !== null) return
    const timer = window.setTimeout(() => {
      void commit().catch((error) => notify(error instanceof Error ? error.message : String(error)))
    }, 420)
    return () => window.clearTimeout(timer)
  }, [dirty, place, budget, budgetText, busy, generating, patchRunning, project?.id, side, face.asset_id, min, max])
  const beginDrag = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (busy || generating || patchRunning) return
    const r = (
      manualMode && manualRect.current
        ? manualRect.current
        : e.currentTarget.parentElement!
    ).getBoundingClientRect()
    drag.current = {
      x: e.clientX,
      y: e.clientY,
      p: { ...pose.current },
      w: r.width,
      h: r.height,
    }
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  const resultZoomRef = useRef(zoom)
  resultZoomRef.current = zoom
  const showResultStage = view !== '3d' && Boolean(stageDisplayImg)
  const clampResultPan = (px: number, py: number, targetZoom = resultZoomRef.current): [number, number] => {
    const stage = resultStageRef.current
    const frame = resultFrameRef.current
    const sr = stage?.getBoundingClientRect()
    const baseW = frame?.offsetWidth || (sr ? sr.width * 0.94 : 600)
    const baseH = frame?.offsetHeight || (sr ? sr.height * 0.94 : 400)
    const maxX = Math.max((sr?.width || 400) * 0.45, baseW * targetZoom * 0.55)
    const maxY = Math.max((sr?.height || 300) * 0.45, baseH * targetZoom * 0.55)
    return [clamp(px, -maxX, maxX), clamp(py, -maxY, maxY)]
  }
  useEffect(() => {
    if (!showResultStage) return
    const stage = resultStageRef.current
    if (!stage) return
    const ro = new ResizeObserver(() => setResultBoxTick((n) => n + 1))
    ro.observe(stage)
    const onWheel = (event: WheelEvent) => {
      if (wipePointer.current !== null) return
      event.preventDefault()
      const currentZoom = resultZoomRef.current
      const factor = event.deltaY < 0 ? 1.15 : 1 / 1.15
      const nextZoom = clamp(Number((currentZoom * factor).toFixed(3)), 0.5, 6)
      if (nextZoom === currentZoom) return
      const rect = stage.getBoundingClientRect()
      const cx = event.clientX - (rect.left + rect.width / 2)
      const cy = event.clientY - (rect.top + rect.height / 2)
      const ratio = nextZoom / currentZoom
      setResultPan(([px, py]) =>
        clampResultPan(cx - (cx - px) * ratio, cy - (cy - py) * ratio, nextZoom),
      )
      resultZoomRef.current = nextZoom
      setZoom(nextZoom)
    }
    stage.addEventListener('wheel', onWheel, { passive: false })
    return () => {
      ro.disconnect()
      stage.removeEventListener('wheel', onWheel)
    }
  }, [showResultStage])
  const onResultPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 && event.button !== 1 && event.button !== 2) return
    if (wipePointer.current !== null) return
    if ((event.target as HTMLElement)?.closest('.studio-divider')) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    resultPanDragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: resultPan[0],
      originY: resultPan[1],
    }
    setResultPanning(true)
  }
  const onResultPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = resultPanDragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    resultPanPendingRef.current = clampResultPan(
      drag.originX + (event.clientX - drag.startX),
      drag.originY + (event.clientY - drag.startY),
    )
    if (!resultPanRafRef.current) {
      resultPanRafRef.current = requestAnimationFrame(() => {
        resultPanRafRef.current = 0
        const next = resultPanPendingRef.current
        resultPanPendingRef.current = null
        if (next) setResultPan(next)
      })
    }
  }
  const onResultPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = resultPanDragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    const pending = resultPanPendingRef.current
    cancelAnimationFrame(resultPanRafRef.current)
    resultPanRafRef.current = 0
    resultPanPendingRef.current = null
    if (event.type === 'pointerup' && pending) {
      setResultPan(pending)
    }
    resultPanDragRef.current = null
    setResultPanning(false)
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
  }
  const in3dView = view === '3d'
  useEffect(() => {
    setResultPan([0, 0])
  }, [project?.id, side, in3dView, big])
  useEffect(() => {
    const cache = studioHdCacheRef.current
    return () => {
      studioHdEpochRef.current += 1
      setStudioHdAfter(null)
      setStudioHdBefore(null)
      for (const u of cache.values()) URL.revokeObjectURL(u)
      cache.clear()
      studioHdPendingRef.current = null
      studioHdLatestRef.current = ''
    }
  }, [project?.id, side, jobId, patchVersion, patchSplit, patchSection])
  useEffect(() => {
    const prefix = `${patchPath}|${jobId || ''}|${patchVersion || ''}|${patchSplit || ''}|${patchSection || ''}`
    const readyForHd =
      studioActive &&
      view !== '3d' &&
      !viewingHistory &&
      zoom > 1.25 &&
      completed &&
      !runningJob &&
      replay.atEnd &&
      (deliveredLayers ?? 0) <= 3000 &&
      Boolean(project?.id && jobId) &&
      !studioHdBlockedRef.current.has(prefix)
    if (!readyForHd || !jobId) {
      setStudioHdAfter(null)
      setStudioHdBefore(null)
      studioHdPendingRef.current = null
      studioHdLatestRef.current = ''
      return
    }
    const stage = resultStageRef.current
    const frame = resultFrameRef.current
    if (!stage || !frame) return
    const sr = stage.getBoundingClientRect()
    const fr = frame.getBoundingClientRect()
    if (fr.width <= 0 || fr.height <= 0 || sr.width <= 0 || sr.height <= 0) return
    const rawX0 = clamp((sr.left - fr.left) / fr.width, 0, 1)
    const rawY0 = clamp((sr.top - fr.top) / fr.height, 0, 1)
    const rawX1 = clamp((sr.right - fr.left) / fr.width, 0, 1)
    const rawY1 = clamp((sr.bottom - fr.top) / fr.height, 0, 1)
    if (rawX1 - rawX0 < 0.01 || rawY1 - rawY0 < 0.01) return
    const padX = (rawX1 - rawX0) * 0.08
    const padY = (rawY1 - rawY0) * 0.08
    const q = (v: number) => Math.round(v * 200) / 200
    const x0 = q(clamp(rawX0 - padX, 0, 0.99))
    const y0 = q(clamp(rawY0 - padY, 0, 0.99))
    const x1 = q(clamp(rawX1 + padX, x0 + 0.01, 1))
    const y1 = q(clamp(rawY1 + padY, y0 + 0.01, 1))
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5)
    const visW = (x1 - x0) * fr.width * dpr
    const visH = (y1 - y0) * fr.height * dpr
    const cap = Math.min(1, 1400 / Math.max(visW, visH, 1))
    const pw = Math.max(128, Math.min(1400, Math.round((visW * cap) / 16) * 16))
    const ph = Math.max(128, Math.min(1400, Math.round((visH * cap) / 16) * 16))
    const kinds: ('result' | 'reference')[] = compare ? ['result', 'reference'] : ['result']
    const boxSig = `${x0},${y0},${x1},${y1}@${pw}x${ph}`
    const token = `${prefix}|${kinds.join('+')}|${boxSig}`
    studioHdLatestRef.current = token
    const keyOf = (k: 'result' | 'reference') => `${prefix}|${k}|${boxSig}`
    const touchCache = (cacheKey: string) => {
      const cache = studioHdCacheRef.current
      const hit = cache.get(cacheKey)
      if (!hit) return undefined
      cache.delete(cacheKey)
      cache.set(cacheKey, hit)
      return hit
    }
    const hitAfter = touchCache(keyOf('result'))
    const hitBefore = compare ? touchCache(keyOf('reference')) : undefined
    if (hitAfter && (!compare || hitBefore)) {
      studioHdAfterUrlRef.current = hitAfter
      studioHdBeforeUrlRef.current = hitBefore || ''
      setStudioHdAfter({ url: hitAfter, x0, y0, x1, y1, key: keyOf('result') })
      setStudioHdBefore(hitBefore ? { url: hitBefore, x0, y0, x1, y1, key: keyOf('reference') } : null)
      return
    }
    const pump = async () => {
      if (studioHdInFlightRef.current) return
      const next = studioHdPendingRef.current
      if (!next) return
      studioHdPendingRef.current = null
      studioHdInFlightRef.current = true
      try {
        const fetchOne = async (kind: 'result' | 'reference') => {
          const k = `${next.prefix}|${kind}|${next.x0},${next.y0},${next.x1},${next.y1}@${next.pw}x${next.ph}`
          const hit = touchCache(k)
          if (hit) return { key: k, url: hit }
          const epochAtStart = studioHdEpochRef.current
          const params = new URLSearchParams({
            kind,
            x0: String(next.x0),
            y0: String(next.y0),
            x1: String(next.x1),
            y1: String(next.y1),
            width: String(next.pw),
            height: String(next.ph),
            base_job: next.jobId,
          })
          if (next.patchVersion) params.set('version', next.patchVersion)
          if (next.patchSplit && next.patchSection) {
            params.set('split', next.patchSplit)
            params.set('section', next.patchSection)
          }
          const png = await bytes(`${next.patchPath}/viewport.png?${params}`)
          if (studioHdEpochRef.current !== epochAtStart) {
            return { key: k, url: '' }
          }
          const url = blobUrl(png)
          const img = new Image()
          img.src = url
          try {
            await img.decode()
          } catch (decodeErr) {
            URL.revokeObjectURL(url)
            throw decodeErr
          }
          if (studioHdEpochRef.current !== epochAtStart) {
            URL.revokeObjectURL(url)
            return { key: k, url: '' }
          }
          const cache = studioHdCacheRef.current
          const prevUrl = cache.get(k)
          if (prevUrl && prevUrl !== url && prevUrl !== studioHdAfterUrlRef.current && prevUrl !== studioHdBeforeUrlRef.current) {
            URL.revokeObjectURL(prevUrl)
          }
          cache.delete(k)
          cache.set(k, url)
          if (cache.size > 12) {
            for (const [oldestKey, evicted] of cache) {
              if (cache.size <= 12) break
              if (oldestKey === k || evicted === studioHdAfterUrlRef.current || evicted === studioHdBeforeUrlRef.current) continue
              cache.delete(oldestKey)
              URL.revokeObjectURL(evicted)
            }
          }
          return { key: k, url }
        }
        const results = await Promise.all(next.kinds.map(fetchOne))
        if (studioHdLatestRef.current === next.token && results[0]?.url) {
          studioHdAfterUrlRef.current = results[0].url
          studioHdBeforeUrlRef.current = results[1]?.url || ''
          setStudioHdAfter({ url: results[0].url, x0: next.x0, y0: next.y0, x1: next.x1, y1: next.y1, key: results[0].key })
          setStudioHdBefore(
            results[1]?.url
              ? { url: results[1].url, x0: next.x0, y0: next.y0, x1: next.x1, y1: next.y1, key: results[1].key }
              : null,
          )
        }
      } catch (err) {
        const status = err instanceof ApiError ? err.status : (err as { status?: number })?.status
        if (status === 409 || status === 404) {
          studioHdBlockedRef.current.add(next.prefix)
        } else if (status === 503) {
          studioHdBackoffUntilRef.current = Date.now() + 2500
        }
        // Keep base preview seamlessly visible
      } finally {
        studioHdInFlightRef.current = false
        if (studioHdPendingRef.current) void pump()
      }
    }
    const waitMs = Math.max(140, studioHdBackoffUntilRef.current - Date.now())
    const timer = window.setTimeout(() => {
      if (studioHdLatestRef.current !== token || studioHdBlockedRef.current.has(prefix)) return
      studioHdPendingRef.current = {
        token,
        prefix,
        patchPath,
        jobId,
        patchVersion,
        patchSplit,
        patchSection,
        kinds,
        x0,
        y0,
        x1,
        y1,
        pw,
        ph,
      }
      void pump()
    }, waitMs)
    return () => {
      window.clearTimeout(timer)
      if (studioHdPendingRef.current?.token === token) studioHdPendingRef.current = null
    }
  }, [studioActive, view, viewingHistory, zoom, resultPan, resultBoxTick, compare, completed, runningJob, replay.atEnd, deliveredLayers, project?.id, side, jobId, patchPath, patchVersion, patchSplit, patchSection, big])

  const drop = useImageDrop(
    isStudioPage && !generating && !busy && !patchRunning,
    file => operation(() => importFace(file)),
    name => notify(`不支持的图片格式：${name}（支持 PNG / JPG / WEBP / BMP / SVG）`),
  )
  const hasShell = Boolean(project?.vehicle?.ordinal)
  const mirrorSourceSide: 'left' | 'right' | null =
    side === 'left' ? 'right' : side === 'right' ? 'left' : null
  const mirrorSourceFace = mirrorSourceSide ? project?.faces?.[mirrorSourceSide] : null
  const canReuseMirror = Boolean(
    project &&
      mirrorSourceSide &&
      mirrorSourceFace?.accepted &&
      mirrorSourceFace?.accepted_exportable,
  )
  const mirrorSourceLabel = mirrorSourceSide ? sideNames[mirrorSourceSide] : ''
  const reuseFromOpposite = async (flipX: boolean) => {
    if (!project || !mirrorSourceSide || !mirrorSourceFace?.accepted) return
    if (patchRunningRef.current) throw Error('后台局部补画进行中，请等待完成或取消后再修改')
    const targetIdentity = identity
    const srcPose = mirrorSourceFace.placement || basePlacement
    const nextPlacement = {
      center_x: flipX ? clamp(1 - Number(srcPose.center_x ?? 0.5), 0, 1) : Number(srcPose.center_x ?? 0.5),
      center_y: Number(srcPose.center_y ?? 0.5),
      width: Number(srcPose.width ?? 1),
      rotation_deg: flipX ? -Number(srcPose.rotation_deg ?? 0) : Number(srcPose.rotation_deg ?? 0),
      flip_x: flipX ? !Boolean(srcPose.flip_x) : Boolean(srcPose.flip_x),
    }
    clearAppliedFaceFx(targetIdentity)
    clearBackingColor(project.id, side)
    const response = await mutateProject(`/projects/${project.id}/faces/${side}/reuse-portrait`, {
      from_side: mirrorSourceSide,
      placement: nextPlacement,
    })
    const updatedProject = response?.project?.faces
      ? response.project
      : response?.faces && response?.id
        ? response
        : null
    const updatedFace = updatedProject?.faces?.[side]
    const reusedJobId = updatedFace?.accepted?.job
    for (const j of faceTasks) {
      if (j.id !== reusedJobId) {
        app.trackJob('portrait', { id: j.id, deliveryState: 'dismissed' })
      }
    }
    for (const it of app.items) {
      if (it.project === project.id && (it.meta?.side === side || it.id.startsWith(`${project.id}-${side}-`))) {
        app.removeItem(it.id)
      }
    }
    setFaceOptions({
      effectBase: updatedFace?.artwork_revision,
      effectResult: updatedFace?.artwork_revision,
      edge: 'none',
      style: 'color',
      backMode: undefined,
      angle: undefined,
      distance: undefined,
      opacity: undefined,
      shadowColor: undefined,
      outlineWidth: undefined,
      workingCopy: undefined,
    }, targetIdentity)
    if (expected.current === targetIdentity) {
      pose.current = nextPlacement
      setPlace(nextPlacement)
      setPickedJob('')
      if (Number.isInteger(updatedFace?.budget)) {
        budgetValue.current = updatedFace.budget
        setBudget(updatedFace.budget)
        setBudgetText(null)
      }
      setDirty(false)
    }
    notify(
      flipX
        ? `已镜像复用${mirrorSourceLabel}立绘（免重跑），可直接微调摆位、导入游戏或送入 3D 涂装`
        : `已原向复用${mirrorSourceLabel}立绘（免重跑）`,
    )
  }
  return (
    <div className={'studio-grid fl-file-drop' + (!hasShell ? ' studio-no-shell' : '') +
      (big ? ' studio-immersive' : '') + drop.className} {...drop.events}>
      {hasShell && <aside className="panel left-rail">
        <div className="section-head">
          <strong className="section-title">车身方位</strong>
          <span className="section-meta dot-num">
            {
              Object.values(project?.faces || {}).filter((f: any) => f.asset_id)
                .length
            }{' '}
            / 5
          </span>
        </div>
        <div className="face-list">
          {(Object.keys(sideNames) as Side[]).map((s) => (
            <Slot
              key={s}
              side={s}
              face={project?.faces?.[s] || {}}
              splitLayers={splitLayersFor(s)}
              active={side === s}
              safe={ultraCap > 3000 && faceLimit(s) === 3000 ? ultraCap : Math.min(effectiveSafeLimit, faceLimit(s))}
              onClick={() => setSide(s)}
            />
          ))}
        </div>
        <div className="face-source-card">
          <div className="studio-bar">
            <strong className="section-title">当前面原图</strong>
            <span className="section-meta">{sideNames[side]}</span>
          </div>
          <div
            className={'face-source-thumb' + (!face.asset_id && !busy && !generating && !patchRunning ? ' is-clickable' : '')}
            onClick={!face.asset_id && !busy && !generating && !patchRunning ? () => operation(importFace) : undefined}
          >
            {original || face.artwork_revision ? (
              <>
                <ResourceImage
                  eager
                  path={imagePath(original || face.artwork_revision)}
                />
                {face.asset_id && (
                  <button
                    type="button"
                    className="face-source-remove"
                    disabled={busy || generating || patchRunning}
                    aria-label="移除当前面原图"
                    data-tooltip="移除原图"
                    onClick={(e) => {
                      e.stopPropagation()
                      void operation(removeFace)
                    }}
                  >
                    <svg viewBox="0 0 12 12" width="10" height="10" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
                      <line x1="2.5" y1="2.5" x2="9.5" y2="9.5" />
                      <line x1="9.5" y1="2.5" x2="2.5" y2="9.5" />
                    </svg>
                  </button>
                )}
              </>
            ) : (
              <span className="studio-canvas-label">点击或拖入立绘</span>
            )}
          </div>
          <div className="face-source-actions">
            <button
              type="button"
              className="btn-secondary"
              disabled={busy || generating || patchRunning}
              onClick={() => operation(importFace)}
            >
              {face.asset_id ? '更换原图' : '导入'}
            </button>
          </div>
        </div>
        <div className="budget-summary-box">
          <div className="studio-bar">
            <strong className="section-title">方位占用</strong>
            <span className="dot-num"><CountUp value={percent} suffix="%" /></span>
          </div>
          <div className="studio-bar">
            <b className="dot-num"><CountUp value={used} /></b>
            <span className="section-meta">/ {limit}</span>
          </div>
          <div className="face-mini-bar">
            <span style={{ width: Math.min(100, percent) + '%' }} />
          </div>
          {!!face.marks?.length && <ul className="studio-added-marks" aria-label="当前车面贴图">
            {face.marks.map((mark: Data) => <li key={mark.id}>
              <span>{mark.name}</span>
              <span className="studio-added-mark-right">
                <span className="dot-num">{mark.layers} 层</span>
                <button
                  type="button"
                  className="studio-added-mark-del"
                  disabled={busy || generating || patchRunning}
                  aria-label={`移除车面贴图 ${mark.name || ''}`}
                  data-tooltip="从此车面移除并释放预算"
                  onClick={() => void operation(async () => {
                    if (!project) return
                    await mutateProject(`/projects/${project.id}/faces/${side}/marks/${encodeURIComponent(mark.id)}/remove`, {})
                    notify(`已移除车面贴图「${mark.name || '贴图'}」，释放 ${mark.layers || 0} 层预算`)
                  })}
                >
                  ×
                </button>
              </span>
            </li>)}
          </ul>}
        </div>
      </aside>}

      <section ref={stagePanelRef} tabIndex={big ? -1 : undefined} className="panel stage-panel">
        <div className="stage-toolbar">
          <Seg
            value={view}
            onChange={handleViewChange}
            options={opts([
              ['3d', !hasShell ? '原图预览' : appearance && manualMode ? '二维摆位' : '3D 摆位'],
              ['result', '生成预览'],
              ['split', '分屏对比'],
            ])}
          />
          <div className="studio-inline">
            {!project?.vehicle?.ordinal && !!face.asset_id && <>
              <button type="button" className="btn-secondary" disabled={busy || generating || patchRunning} onClick={() => operation(importFace)}>
                更换原图
              </button>
              <button type="button" className="btn-secondary" disabled={busy || generating || patchRunning} onClick={() => operation(removeFace)}>
                移除原图
              </button>
            </>}
            {appearance && view === '3d' && shellAvailable && face.asset_id && <button type="button" className="btn-secondary"
              aria-pressed={preferManual} onClick={() => setPreferManual(v => !v)}>
              {preferManual ? '返回 3D' : '查看二维遮挡'}
            </button>}
            {view !== '3d' && (
              <div className="bg-swatches">
                {[
                  ['neutral', '中性灰', '#484848'],
                  ['checker', '透明棋盘', ''],
                  ['white', '珍珠白', '#f7f8fa'],
                  ['black', '曜石黑', '#0c0d10'],
                  [
                    'paint',
                    '底漆',
                    project?.palette?.colors?.paint?.hex || '#1a2232',
                  ],
                ].map(([key, label, color]) => (
                  <button
                    key={key}
                    type="button"
                    aria-label={label}
                    data-tooltip={label}
                    style={{ backgroundColor: color }}
                    className={
                      'bg-swatch ' +
                      (key === 'checker' ? 'checker ' : '') +
                      (bg === key ? 'active' : '')
                    }
                    onClick={() => setBg(key)}
                  />
                ))}
              </div>
            )}
            <div className="zoom-ctrl">
              <button
                type="button"
                className="zoom-btn"
                aria-label="缩小"
                onClick={() =>
                  setZoom((z) => {
                    const next = clamp(Number((z - (view === '3d' ? 0.1 : 0.25)).toFixed(2)), view === '3d' ? 0.35 : 0.5, view === '3d' ? 3 : 6)
                    if (view !== '3d') setResultPan(([px, py]) => clampResultPan(px, py, next))
                    return next
                  })
                }
              >
                −
              </button>
              <button
                type="button"
                className="zoom-btn dot-num"
                aria-label="重置缩放与位置"
                onClick={() => {
                  setZoom(1)
                  setResultPan([0, 0])
                }}
              >
                {Math.round(zoom * 100)}%
              </button>
              <button
                type="button"
                className="zoom-btn"
                aria-label="放大"
                onClick={() =>
                  setZoom((z) => {
                    const next = clamp(Number((z + (view === '3d' ? 0.1 : 0.25)).toFixed(2)), view === '3d' ? 0.35 : 0.5, view === '3d' ? 3 : 6)
                    if (view !== '3d') setResultPan(([px, py]) => clampResultPan(px, py, next))
                    return next
                  })
                }
              >
                ＋
              </button>
            </div>
            {view !== '3d' && activeRegions.length > 0 && (
              <button
                type="button"
                className={'btn-secondary' + (showRegions ? ' on' : '')}
                aria-pressed={showRegions}
                data-tooltip="算法识别主体与保护区"
                onClick={() => setShowRegions((v) => !v)}
              >
                识别区
              </button>
            )}
            <button type="button" className="btn-secondary" onClick={() => setBig((v) => !v)}>
              {big ? '退出大视口' : '大视口'}
            </button>
          </div>
        </div>
        {patchRunning && activePatch && (
          <div className="studio-patch-banner" role="status">
            <span className="studio-patch-banner-left">
              <LatticeLoader size={14} inline />
              <span>
                后台局部补画进行中（{sideNames[activePatch.side]}）·{' '}
                {activePatch.job.status === 'queued'
                  ? '排队中…'
                  : activePatch.job.status === 'stopping'
                    ? '正在取消…'
                    : activePatch.progress?.stage_progress
                      ? `${Math.round((100 * activePatch.progress.stage_progress.completed) / Math.max(1, activePatch.progress.stage_progress.total))}%` +
                        (activePatch.progress.eta_sec ? ` · 剩余 ${Math.ceil(activePatch.progress.eta_sec)} 秒` : '')
                      : '计算中…'}
              </span>
            </span>
            <button
              type="button"
              className="btn-secondary btn-compact"
              onClick={() => {
                if (activePatch.side === side) {
                  setPickedJob(activePatch.baseJob)
                  if (activePatch.section) setSection(activePatch.section)
                  setView('result')
                  setOpenPatchToken((n) => n + 1)
                } else {
                  pendingPatchJumpRef.current = {
                    side: activePatch.side,
                    baseJob: activePatch.baseJob,
                    section: activePatch.section,
                  }
                  setSide(activePatch.side)
                }
              }}
            >
              回到补画工作台
            </button>
          </div>
        )}
        <div
          className={'canvas-viewport fl-studio-stage bg-' + (view === '3d' ? 'neutral' : bg)}
          style={
            view !== '3d' && bg === 'paint'
              ? {
                  backgroundColor:
                    project?.palette?.colors?.paint?.hex || '#1a2232',
                }
              : undefined
          }
        >
          <span className="stage-corner tl">
            <i
              className={
                'stage-live-dot' + (jobState === 'running' ? ' pulsing' : '')
              }
            />
            {project?.vehicle?.ordinal ? sideNames[side] : '二维画布'}
            {view !== '3d' && atLiveHead && livePreview.meta && ' · 实时预览 1fps'}
            {view === '3d' && !manualMode && shellAvailable && !exactPlacement && ' · 近似示意'}
            {view === '3d' && crop && (crossBody ? ' · 跨车身裁切' : ' · 仅车漆')}
            {view === '3d' && Boolean(shellFailure || (hasShell && scene.error)) && ' · ' + (shellFailure || scene.error)}
          </span>
          <span className="stage-corner tr">
            {view === '3d' ? `预算 ${budget} 层` : stageLayers}
          </span>
          {view === '3d' ? (
            <>
              {manualMode && !hasShell && !face.backing ? (
                <div className="studio-flat-preview">
                  {sourceUrl ? (
                    <img
                      src={sourceUrl}
                      alt="立绘原图预览"
                      draggable={false}
                      style={{ transform: 'scale(' + zoom + ')' }}
                    />
                  ) : (
                    <div className="studio-empty">
                      <LatticeLoader size={20} showTimer label="正在读取原图" />
                    </div>
                  )}
                </div>
              ) : manualMode ? (
                <div className="studio-chart-wrap">
                  <div
                    className="studio-manual"
                    ref={manualRect}
                    style={{ transform: 'scale(' + zoom + ')' }}
                  >
                    {draftReady ? (
                      <canvas ref={displayDraft} width={appliedPlacementFrame.width} height={appliedPlacementFrame.height}
                        aria-label="摆位草稿" />
                    ) : manualPreview ? (
                      <img src={manualPreview} alt="车面归一化摆位" />
                    ) : (
                      <div className="studio-empty">
                        <LatticeLoader size={20} showTimer label="正在读取摆位" />
                      </div>
                    )}
                    {!!appearance && activeSplit?.occlusion_url &&
                      <AppearanceOcclusion key={activeSplit.occlusion_url + glass + adjacentTop}
                        path={activeSplit.occlusion_url + (!crossBody ? '&body_only=true'
                          : (!glass ? '&exclude_glass=true' : '') + (!adjacentTop ? '&exclude_top=true' : ''))} />}
                    {hasShell && (
                      <button
                        type="button"
                        className="studio-position-handle"
                        aria-label="拖动立绘中心"
                        disabled={busy || generating || patchRunning}
                        style={{
                          left: clamp(place.center_x * 100, 0, 100) + '%',
                          top: clamp(place.center_y * 100, 0, 100) + '%',
                        }}
                        onPointerDown={beginDrag}
                        onPointerMove={(e) => {
                          const d = drag.current
                          if (!d) return
                          manualDragPendingRef.current = {
                            ...d.p,
                            center_x: clamp(d.p.center_x + (e.clientX - d.x) / d.w, -1.5, 2.5),
                            center_y: clamp(d.p.center_y + (e.clientY - d.y) / d.h, -1.5, 2.5),
                          }
                          if (!manualDragRafRef.current) {
                            manualDragRafRef.current = requestAnimationFrame(() => {
                              manualDragRafRef.current = 0
                              const next = manualDragPendingRef.current
                              manualDragPendingRef.current = null
                              if (next && drag.current) setPlacement(next)
                            })
                          }
                        }}
                        onPointerCancel={() => {
                          cancelAnimationFrame(manualDragRafRef.current)
                          manualDragRafRef.current = 0
                          manualDragPendingRef.current = null
                          drag.current = null
                        }}
                        onLostPointerCapture={() => {
                          cancelAnimationFrame(manualDragRafRef.current)
                          manualDragRafRef.current = 0
                          manualDragPendingRef.current = null
                          drag.current = null
                        }}
                        onPointerUp={() => {
                          const pending = manualDragPendingRef.current
                          cancelAnimationFrame(manualDragRafRef.current)
                          manualDragRafRef.current = 0
                          manualDragPendingRef.current = null
                          if (drag.current) {
                            if (pending) setPlacement(pending)
                            drag.current = null
                            void operation(() => commit().then(() => {}))
                          }
                        }}
                      >
                        ⌖
                      </button>
                    )}
                  </div>
                </div>
              ) : isStudioPage && shellAvailable ? (
                <Scene
                  info={scene}
                  look={side}
                  zoom={zoom}
                  onZoomChange={setZoom}
                  side={side}
                  glass={glass}
                  adjacentTop={adjacentTop}
                  nativeCrop={!!appearance || (crop && !exactPlacement)}
                  artworkPath={draftReady ? undefined : placementPreview}
                  artworkDraft={draftReady ? draftCanvas : undefined}
                  artworkHit={draftReady ? draftCanvas : undefined}
                  artworkDraftVersion={place}
                  onArtworkDrag={!!face.asset_id && !generating && !busy && !patchRunning ? (dx, dy) => {
                    if (dx !== 0 || dy !== 0) {
                      setPlacement({
                        ...pose.current,
                        center_x: clamp(pose.current.center_x + dx, -1.5, 2.5),
                        center_y: clamp(pose.current.center_y + dy, -1.5, 2.5),
                      })
                    }
                  } : undefined}
                  onArtworkDragEnd={!!face.asset_id && !generating && !busy && !patchRunning ? () => {
                    void commit().catch((error) => notify(error instanceof Error ? error.message : String(error)))
                  } : undefined}
                  approximateArtwork={!exactPlacement}
                  onError={setShellFailure}
                />
              ) : (
                <div className="studio-empty">
                  {!project?.vehicle?.ordinal ? (
                    <button
                      type="button"
                      className="studio-canvas-label is-action"
                      disabled={busy || generating || patchRunning}
                      onClick={() => operation(importFace)}
                    >
                      拖入图片或点击导入立绘（也可先在「抠图配色」去除背景）
                    </button>
                  ) : shellFailure || scene.error ? (
                    <span className="studio-canvas-label">车壳不可用</span>
                  ) : (
                    <LatticeLoader
                      size={20}
                      showTimer
                      label={
                        scene.phase === 'reading_modelbin'
                          ? '正在解码本机车壳'
                          : scene.phase === 'encoding_glb'
                            ? '正在转换 3D 车壳'
                            : '正在载入车壳'
                      }
                    />
                  )}
                </div>
              )}
            </>
          ) : (
            <>
              {stageDisplayImg ? (
                <div
                  ref={resultStageRef}
                  className={
                    'studio-result is-pannable' +
                    (resultPanning ? ' is-panning' : '') +
                    (splitJobs.length > 0 ? ' has-sections' : '')
                  }
                  onPointerDown={onResultPointerDown}
                  onPointerMove={onResultPointerMove}
                  onPointerUp={onResultPointerUp}
                  onPointerCancel={onResultPointerUp}
                  onLostPointerCapture={onResultPointerUp}
                  onContextMenu={(e) => e.preventDefault()}
                >
                  <div
                    ref={resultFrameRef}
                    className="studio-result-frame"
                    style={{
                      transform: `translate3d(${resultPan[0]}px, ${resultPan[1]}px, 0) scale(${zoom})`,
                      aspectRatio: workingAspect,
                      width: `min(94cqw, ${94 * workingAspect}cqh)`,
                    }}
                  >
                    <div className="studio-after" style={compare ? { clipPath: `inset(0 0 0 ${split}%)` } : undefined}>
                      {viewingHistory && !historyReady ? (
                        <div
                          className="studio-history-placeholder"
                          style={{
                            position: 'absolute',
                            inset: 0,
                            display: 'flex',
                            flexDirection: 'column',
                            alignItems: 'center',
                            justifyContent: 'center',
                            gap: 10,
                            background: 'var(--bg-1, #141519)',
                            color: 'var(--text-2, #A0A5B1)',
                            fontSize: 13,
                          }}
                        >
                          <span>{historyError ? `无法读取历史快照「${selectedHistory?.label || ''}」` : '正在加载历史快照…'}</span>
                          {historyError && (
                            <div style={{ display: 'flex', gap: 8 }}>
                              <button type="button" className="btn-secondary btn-compact" onClick={() => historyImgState.retry()}>
                                重试加载
                              </button>
                              <button type="button" className="btn-primary btn-compact" onClick={() => setSelectedHistoryId(null)}>
                                返回最新成品
                              </button>
                            </div>
                          )}
                        </div>
                      ) : (
                        <img
                          src={stageDisplayImg}
                          alt={
                            viewingHistory && selectedHistory
                              ? `历史快照 · ${selectedHistory.label}`
                              : atLiveHead && livePreview.url
                                ? '实时生成预览'
                                : '正式任务回放'
                          }
                          draggable={false}
                        />
                      )}
                      {!viewingHistory && studioHdAfter && (
                        <img
                          src={studioHdAfter.url}
                          alt=""
                          aria-hidden="true"
                          draggable={false}
                          className="studio-result-hd"
                          style={{
                            left: `${studioHdAfter.x0 * 100}%`,
                            top: `${studioHdAfter.y0 * 100}%`,
                            width: `${(studioHdAfter.x1 - studioHdAfter.x0) * 100}%`,
                            height: `${(studioHdAfter.y1 - studioHdAfter.y0) * 100}%`,
                          }}
                        />
                      )}
                      {showRegions && activeRegions.length > 0 && (
                        <div className="studio-region-layer" aria-hidden="true">
                          {activeRegions.map((region) => {
                            const [x0, y0, x1, y1] = region.focus_bbox as [number, number, number, number]
                            return (
                              <div
                                key={region.id}
                                className={'studio-region-box' + (region.role === 'face' || region.id.includes('face') ? ' is-face' : '')}
                                style={{
                                  left: x0 * 100 + '%',
                                  top: y0 * 100 + '%',
                                  width: Math.max(0, x1 - x0) * 100 + '%',
                                  height: Math.max(0, y1 - y0) * 100 + '%',
                                }}
                              >
                                {region.label && <span className="studio-region-label">{region.label}</span>}
                              </div>
                            )
                          })}
                        </div>
                      )}
                    </div>
                    {compare && (
                      <>
                        <div className="studio-before" style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }}>
                          <img src={sourceImg} alt="工作画布原图" draggable={false} />
                          {studioHdBefore && (
                            <img
                              src={studioHdBefore.url}
                              alt=""
                              aria-hidden="true"
                              draggable={false}
                              className="studio-result-hd"
                              style={{
                                left: `${studioHdBefore.x0 * 100}%`,
                                top: `${studioHdBefore.y0 * 100}%`,
                                width: `${(studioHdBefore.x1 - studioHdBefore.x0) * 100}%`,
                                height: `${(studioHdBefore.y1 - studioHdBefore.y0) * 100}%`,
                              }}
                            />
                          )}
                        </div>
                        <div className="studio-wipe">
                          <div
                            className="studio-divider"
                            style={{ left: split + '%' }}
                            role="slider"
                            tabIndex={0}
                            aria-label="分屏滑杆"
                            aria-valuemin={0}
                            aria-valuemax={100}
                            aria-valuenow={split}
                            onPointerDown={(event) => {
                              if (event.button !== 0 || wipePointer.current !== null) return
                              event.stopPropagation()
                              event.currentTarget.focus({ preventScroll: true })
                              event.currentTarget.setPointerCapture(event.pointerId)
                              wipePointer.current = event.pointerId
                              const frame = resultFrameRef.current || event.currentTarget
                              const r = frame.getBoundingClientRect()
                              wipeRectRef.current = { left: r.left, width: r.width }
                              moveWipe(event, true)
                            }}
                            onPointerMove={(event) => { if (wipePointer.current === event.pointerId) moveWipe(event) }}
                            onPointerUp={(event) => { if (wipePointer.current === event.pointerId) moveWipe(event, true); releaseWipe(event) }}
                            onPointerCancel={releaseWipe}
                            onLostPointerCapture={releaseWipe}
                            onKeyDown={(event) => {
                              const delta = { ArrowLeft: -1, ArrowRight: 1 }[event.key]
                              if (delta == null && event.key !== 'Home' && event.key !== 'End') return
                              event.preventDefault()
                              setSplit(current => event.key === 'Home' ? 0 : event.key === 'End' ? 100 : clamp(current + (delta ?? 0), 0, 100))
                            }}
                          />
                        </div>
                      </>
                    )}
                  </div>
                  {compare && (
                    <>
                      <span className="split-tag left visible">原图</span>
                      <span className="split-tag right visible">生成</span>
                    </>
                  )}
                </div>
              ) : (
                <div className="studio-empty">
                  {jobId && activeJob(jobState) ? (
                    <LatticeLoader
                      size={20}
                      showTimer
                      label={(states[jobState] || '读取中') + ' · ' + (phase?.summary || '等待首帧')}
                    />
                  ) : jobId && (jobState === 'failed' || jobState === 'interrupted') ? (
                    <div className="fl-studio-fail-card" role="alert">
                      <span className="fl-studio-fail-head">
                        <span className="fl-studio-fail-dot" aria-hidden="true" />
                        <span>
                          {(states[jobState] || '生成失败') + ' · ' + (phase?.summary || '生成异常中止')}
                        </span>
                      </span>
                      <span className="fl-studio-fail-hint">
                        点击下方按钮保存脱敏诊断包（含显卡环境与报错日志），保存后会自动打开反馈页。
                      </span>
                      <FailureHelpActions page="03" />
                    </div>
                  ) : (
                    <span className="studio-canvas-label">
                      {jobId
                        ? (states[jobState] || '读取中') +
                          ' · ' +
                          (phase?.summary || '等待首帧')
                        : '尚无生成记录'}
                    </span>
                  )}
                </div>
              )}
              {Boolean(stageDisplayImg) && jobId && (jobState === 'failed' || jobState === 'interrupted') && !viewingHistory && (
                <div className="fl-studio-fail-bar" role="alert">
                  <span className="fl-studio-fail-bar-text">
                    <span className="fl-studio-fail-dot" aria-hidden="true" />
                    <span>{(states[jobState] || '生成失败') + ' · ' + (phase?.summary || '生成异常中止')}</span>
                  </span>
                  <FailureHelpActions page="03" compact />
                </div>
              )}
              {viewingHistory && selectedHistory && historyReady && (
                <button
                  type="button"
                  className="fl-studio-history-banner"
                  onClick={() => setSelectedHistoryId(null)}
                >
                  <span className="fl-studio-history-banner-dot" aria-hidden="true" />
                  <span>正在对比历史快照（{selectedHistory.label}）· 点击返回最新成品</span>
                </button>
              )}
              {splitJobs.length > 0 && (
                <div className="studio-section-select">
                  <Seg
                    value={job?.row.studio?.section ?? section}
                    onChange={next => {
                      setSelectedHistoryId(null)
                      setSection(next)
                      if (latest?.row.studio?.split) app.rememberPortraitSection(latest.row.studio.split, next)
                    }}
                    options={splitJobs.map((j) => ({
                      value: j.row.studio.section,
                      label:
                        j.row.studio.section.startsWith('Glass_') ? '车窗' :
                          j.row.studio.section === 'Top' && bodySection !== 'Top' ? '共享顶部' : '车漆',
                    }))}
                  />
                </div>
              )}
            </>
          )}
        </div>
        {historyList.length >= 2 && (
          <div className="fl-studio-history-strip" role="region" aria-label="本面生成历史对比">
            <div className="fl-studio-history-head">
              <span className="fl-studio-history-title">历史对比</span>
              <span className="fl-studio-history-count dot-num">{historyList.length}</span>
            </div>
            <div className="fl-studio-history-list" role="listbox" aria-label="选择历史快照">
              {historyList.map((snap) => {
                const isLatest = latestHistoryEntry?.id === snap.id
                const isSelected = selectedHistory
                  ? selectedHistory.id === snap.id
                  : isLatest
                return (
                  <button
                    key={snap.id}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    className={
                      'fl-studio-history-card' +
                      (isSelected ? ' is-selected' : '') +
                      (isLatest ? ' is-latest' : '')
                    }
                    onClick={() => {
                      if (view === '3d') setView('result')
                      setSelectedHistoryId(isLatest ? null : snap.id)
                    }}
                  >
                    <span className="fl-studio-history-thumb">
                      <ResourceImage eager path={snap.previewUrl} alt={snap.label} />
                      {isLatest && <span className="fl-studio-history-latest">最新</span>}
                      {snap.layerCount != null && (
                        <span className="fl-studio-history-layers dot-num">{snap.layerCount}L</span>
                      )}
                    </span>
                    <span className="fl-studio-history-meta">
                      <span className="fl-studio-history-label">{snap.label}</span>
                      <span className="fl-studio-history-time dot-num">{formatHistoryTime(snap.timestamp)}</span>
                    </span>
                  </button>
                )
              })}
            </div>
          </div>
        )}
        <div className="stage-dock">
          {runningJob ? (
            <span className="studio-live-indicator" data-tooltip="正在实时生成" aria-hidden="true">
              <i />
            </span>
          ) : (
            <button
              type="button"
              className="play-btn"
              disabled={replay.frames < 2}
              onClick={() => {
                if (selectedHistoryId) setSelectedHistoryId(null)
                if (view !== 'result') setView('result')
                replay.play()
              }}
              aria-label={
                replay.isLayerBuildup
                  ? (replay.playing ? '暂停图层堆叠' : '播放图层堆叠')
                  : (replay.playing ? '暂停回放' : '播放回放')
              }
            >
              <svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor" aria-hidden="true">
                <path d={replay.playing ? 'M7 5.5h3.8v13H7zm6.2 0H17v13h-3.8z' : 'M8.8 5.2v13.6L19.4 12z'} />
              </svg>
            </button>
          )}
          <div className="replay-track-wrap">
            <div className="studio-replay-meta">
              <span className="studio-replay-label">
                {runningJob
                  ? (livePreview.meta?.stage?.startsWith('tail') || livePreview.meta?.stage?.startsWith('pack')
                      ? 'Formloom 1.2 · 边缘细节精修'
                      : 'Formloom 1.2 · 构图生成中')
                  : replay.isLayerBuildup
                    ? (replay.playing ? '正在逐层绘制' : replay.atEnd ? '图层堆叠回放' : '图层堆叠透视')
                    : (jobId ? phase?.title || states[jobState] || '等待' : '等待生成')}
                {!runningJob && replay.isLayerBuildup && !replay.atEnd && !replay.playing && (
                  <button
                    type="button"
                    className="studio-replay-reset"
                    onClick={() => replay.snapToEnd()}
                  >
                    回到成品
                  </button>
                )}
              </span>
              <span className="dot-num">
                {runningJob && livePreview.meta?.total_steps
                  ? `${Math.min(100, Math.round(((livePreview.meta.step ?? 0) / Math.max(1, livePreview.meta.total_steps)) * 100))}%`
                  : runningJob && roundProgress?.total
                    ? (roundProgress.completed ?? 0) + ' / ' + roundProgress.total + ' 轮'
                    : runningJob
                      ? '准备生成…'
                      : replay.isLayerBuildup && typeof replay.currentLayers === 'number' && typeof replay.totalLayers === 'number'
                        ? `${replay.currentLayers} / ${replay.totalLayers} 层 · ${Math.round(replay.currentPct ?? 100)}%`
                        : replay.frames
                          ? (Math.max(0, replay.index) + 1) + ' / ' + replay.frames
                          : '待命'}
              </span>
            </div>
            <TickProgressBar
              filledCount={replayPosition}
              scanning={runningJob && replayPosition === 0}
              live={runningJob}
              ariaLabel="立绘生成进度"
              ariaValueNow={
                runningJob && livePreview.meta?.total_steps
                  ? Math.min(100, Math.round(((livePreview.meta.step ?? 0) / Math.max(1, livePreview.meta.total_steps)) * 100))
                  : runningJob && roundProgress?.total
                    ? Math.min(100, Math.round(((roundProgress.completed ?? 0) / Math.max(1, roundProgress.total)) * 100))
                    : undefined
              }
              scrub={
                !runningJob
                  ? {
                      min: 0,
                      max: Math.max(1, replay.frames - 1),
                      value: Math.max(0, replay.index),
                      disabled: replay.frames < 2,
                      ariaLabel: replay.isLayerBuildup ? '图层堆叠进度' : '回放进度',
                      onChange: (nextVal) => {
                        if (selectedHistoryId) setSelectedHistoryId(null)
                        if (view !== 'result') setView('result')
                        replay.seek(nextVal)
                      },
                    }
                  : undefined
              }
            />
          </div>
          <div className="dock-actions">
            {project?.id && jobId && (() => {
              const splitDeliveryItem =
                patchSplit && patchSection
                  ? app.items.find((it) => it.id === `${project.id}-${patchSplit}-${patchSection}`)
                  : undefined
              return (
                <PortraitPatch key={patchContext} path={patchPath} revision={project.revision}
                  image={patchImage || nativeImg} aspect={workingAspect} safeLimit={effectiveSafeLimit}
                  baseJob={jobId} split={patchSplit} section={patchSection}
                  deliveredVersion={splitDeliveryItem ? ((splitDeliveryItem.meta?.patchVersion as string | null | undefined) ?? null) : undefined}
                  deliveredLayers={splitDeliveryItem?.layers}
                  externalTask={activePatch?.contextKey === patchContext ? activePatch : null}
                  projectPatchRunning={patchRunning}
                  forceOpenToken={openPatchToken}
                  completedSignal={patchCompletedSignal?.contextKey === patchContext ? patchCompletedSignal : null}
                  onStartTask={(startedJob: PatchJob) => {
                    if (!project?.id || !jobId) return
                    setActivePatch({
                      projectId: project.id,
                      side,
                      baseJob: jobId,
                      split: patchSplit,
                      section: patchSection,
                      path: patchPath,
                      safeLimit: effectiveSafeLimit,
                      contextKey: patchContext,
                      job: startedJob,
                    })
                  }}
                  onUpdateTask={(updatedJob: PatchJob) => {
                    setActivePatch((cur) =>
                      cur && cur.job.id === updatedJob.id ? { ...cur, job: updatedJob } : cur,
                    )
                  }}
                  onVersion={(version, layers) =>
                    setPatchResultsMap((prev) => ({ ...prev, [patchContext]: { version, layers } }))
                  }
                  onChanged={async (syncedVersion) => {
                    if (patchSplit && splitJobs.every(row => row.row.status === 'complete') &&
                        splitJobs.length === job?.row.studio?.sections?.length) {
                      const existingPatchVersions = new Map<string, string | null>()
                      for (const existing of app.items) {
                        if (existing.project === project.id && existing.meta?.splitId === patchSplit && existing.meta?.section) {
                          if (Object.prototype.hasOwnProperty.call(existing.meta, 'patchVersion')) {
                            existingPatchVersions.set(existing.meta.section, existing.meta.patchVersion ?? null)
                          }
                        }
                      }
                      await refreshSplitDelivery(
                        project.id,
                        side,
                        patchSplit,
                        Object.fromEntries(splitJobs.map(row => [row.row.studio.section, row.id])),
                        (item) => {
                          const sec = item.meta?.section
                          const nextPatchVer =
                            sec && sec === patchSection && syncedVersion !== undefined
                              ? syncedVersion
                              : sec && existingPatchVersions.has(sec)
                                ? existingPatchVersions.get(sec)
                                : undefined
                          app.addItem(
                            nextPatchVer !== undefined
                              ? { ...item, meta: { ...item.meta, patchVersion: nextPatchVer } }
                              : item,
                          )
                        },
                      )
                    }
                  }}
                  visible={completed && view !== '3d' && !(patchRunning && activePatch?.side === side)} />
              )
            })()}
            {pageAvailable('06', settings) && <button
              type="button"
              className={'btn-secondary' + (!sourceEditor ? ' is-disabled-hint' : '')}
              aria-disabled={!sourceEditor}
              onClick={() => {
                if (!sourceEditor) {
                  notify('请先完成本面立绘生成，再进入贴图编辑器精修')
                  return
                }
                if ((deliveredLayers ?? 0) > 3000) {
                  notify('请先导出对齐图组，再从贴图库逐组进入编辑。')
                  return
                }
                openEditor(sourceEditor)
              }}
            >
              进入编辑
            </button>}
            {canAdopt ? (
              <>
                <FuseButton
                  label="放弃"
                  confirmLabel="确认放弃"
                  danger
                  fuseMs={2800}
                  disabled={busy || patchRunning}
                  onConfirm={dismissPreview}
                />
                <button
                  type="button"
                  className="btn-primary rb-star-border rb-glare-hover"
                  disabled={busy || patchRunning}
                  onClick={(e) => {
                    triggerClickSpark(e)
                    if (!jobId || !project) return
                    if (splitJobs.length > 0) {
                      for (const r of splitJobs) {
                        trackJob('portrait', {
                          id: r.id,
                          status: 'complete',
                          studio: r.row.studio,
                          deliveryState: null,
                          deliveryIssue: null,
                        })
                      }
                    } else {
                      trackJob('portrait', {
                        id: jobId,
                        status: 'complete',
                        studio: job?.row.studio || { project: project.id, side, shadowColor: o.shadowColor },
                        deliveryState: null,
                        deliveryIssue: null,
                      })
                    }
                    notify('正在采用成品并加入导出…')
                  }}
                >
                  采用成品
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className={
                    (exportReady ? 'btn-secondary' : 'btn-primary rb-glare-hover') +
                    (!busy && !generating && !patchRunning && (!face.asset_id || !hardware || !gpuReady || !Number.isInteger(budget) || budget > max || budget < min)
                      ? ' is-disabled-hint'
                      : '')
                  }
                  disabled={busy || generating || patchRunning || waitingOtherSections || verifyingDelivery || wantsCropPending}
                  aria-disabled={
                    !face.asset_id ||
                    !hardware || !gpuReady ||
                    busy ||
                    generating ||
                    patchRunning ||
                    waitingOtherSections ||
                    verifyingDelivery ||
                    wantsCropPending ||
                    !Number.isInteger(budget) ||
                    budget > max ||
                    budget < min
                  }
                  onClick={() => {
                    if (patchRunning) {
                      notify('后台局部补画进行中，请等待完成或取消后再开始生成')
                      return
                    }
                    if (!gpuReady || !hardware) {
                      notify(!gpuReady ? gpuWarning : '立绘引擎未就绪，无法生图。')
                      return
                    }
                    if (!face.asset_id) {
                      notify('请先拖入或点击导入当前车面立绘')
                      return
                    }
                    if (wantsCropPending) {
                      notify('正在核对车壳投影，请稍候片刻再开始生成')
                      return
                    }
                    if (budgetValue.current > max || budgetValue.current < min) {
                      notify(`车漆层数需在 ${min} ~ ${max} 之间`)
                      return
                    }
                    void requestGenerate()
                  }}
                >
                  {!generating && !completed && <span className="studio-rec-dot" aria-hidden="true" />}
                  <span>
                    {!gpuReady
                      ? '生图不可用'
                      : busy
                        ? '提交中…'
                        : wantsCropPending
                          ? '核对车壳…'
                          : runningJob
                            ? <ShinyText>{jobState === 'queued' ? '排队中…' : '生成中…'}</ShinyText>
                            : splitRunning || waitingOtherSections ? '分区生成中…'
                            : verifyingDelivery ? '正在检查…'
                            : completed || splitState.issue ? '重新生成' : '开始生成'}
                  </span>
                </button>
              </>
            )}
          </div>
        </div>
        {completed && (
          <div
            className={
              'studio-bar studio-delivery-bar' +
              (reviewDelivery || splitIssue
                ? ' studio-attention is-review'
                : exportReady
                  ? ' is-ready'
                  : ' is-pending')
            }
          >
            <div className="studio-delivery-status">
              <span className="studio-delivery-accent" aria-hidden="true" />
              <span className="studio-delivery-text">
                {exportReady ? (
                  <>
                    <strong>可导出</strong>
                    <span className="studio-delivery-sep">·</span>
                    {deliveredLayers != null ? (
                      <span className="dot-num">
                        <RollingNumber value={deliveredLayers} /> 层
                      </span>
                    ) : (
                      <span className="section-meta">正在读取层数</span>
                    )}
                  </>
                ) : splitIssue ? (
                  <span role="status">{splitIssue}，请重新生成后再导出</span>
                ) : reviewDelivery ? (
                  <span>{job?.row.deliveryIssue || '导出图组核验未通过'}</span>
                ) : waitingOtherSections ? (
                  <>
                    <strong>等待其余分区完成</strong>
                    <span className="studio-delivery-sep">·</span>
                    {deliveredLayers != null ? (
                      <span className="dot-num">
                        当前分区 <RollingNumber value={deliveredLayers} /> 层
                      </span>
                    ) : (
                      <span className="section-meta">正在读取层数</span>
                    )}
                  </>
                ) : verifyingDelivery ? (
                  <span>已生成，正在检查导出图组…</span>
                ) : (
                  <>
                    <span>当前预览</span>
                    <span className="studio-delivery-sep">·</span>
                    {deliveredLayers != null ? (
                      <span className="dot-num">
                        <RollingNumber value={deliveredLayers} /> 层
                      </span>
                    ) : (
                      <span className="section-meta">正在读取层数</span>
                    )}
                  </>
                )}
              </span>
            </div>
            <div className="studio-delivery-actions">
              {exportReady && pageAvailable('05', settings) && (
                <button
                  type="button"
                  className="btn-primary"
                  disabled={busy}
                  onClick={() => go('05')}
                >
                  去导入游戏
                </button>
              )}
              {reviewDelivery && splitState.ready && job && (
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={patchRunning}
                  onClick={() => {
                    const targets = splitJobs.length ? splitJobs : [job]
                    for (const r of targets) {
                      trackJob('portrait', { id: r.id, deliveryState: null, deliveryIssue: null })
                    }
                  }}
                >
                  重新核验
                </button>
              )}
            </div>
          </div>
        )}
      </section>
      <aside className="panel inspector">
        <Seg
          className="full"
          value={tab}
          onChange={setTab}
          options={opts([
            ['gen', hasShell ? '生图与车壳' : '生图设置'],
            ['fx', hasShell ? '底影与融车' : '底影与描边'],
          ])}
        />
        {tab === 'fx' ? (
          <div className="tab-pane active">
            <EffectsPanel lockedPreGen={generating || patchRunning} active={isStudioPage} />
          </div>
        ) : (
          <div className="tab-pane active studio-gen-controls">
            {(() => {
              const enginePkg = installedEngine(caps)
              const backendCode = enginePkg.profile === 'vulkan' ? 'Vulkan H2' : 'CUDA'
              const backendTip = enginePkg.deviceName
                ? `${enginePkg.profile === 'vulkan' ? '通用引擎 · Vulkan H2' : '标准引擎 · CUDA'} · ${enginePkg.deviceName}`
                : gpuReady
                  ? `${backendCode} 已就绪`
                  : gpuWarning
              if (!(jobId && (runningJob || jobState === 'complete' || jobState === 'failed' || jobState === 'cancelled' || jobState === 'interrupted'))) {
                return (
                  <div
                    className={`rb-thought-line is-standby${ultra ? ' is-ultra' : ''}`}
                    role="status"
                    data-tooltip={backendTip}
                  >
                    <div className="rb-thought-head">
                      <span className="rb-thought-spark" aria-hidden="true">✦</span>
                      <span className="rb-thought-prefix">
                        <span className="rb-thought-robo">
                          <RoboText
                            text="FORMLOOM 1.2"
                            height={10}
                            tracking={16}
                            accent={!ultra}
                            label="Formloom 1.2"
                          />
                        </span>
                      </span>
                      {ultra && (
                        <span className="rb-thought-badge">
                          <span className="rb-thought-sep" aria-hidden="true" />
                          <RoboMaxMark height={10} tracking={16} />
                        </span>
                      )}
                      <span className={`rb-thought-standby-status${!gpuReady ? ' is-warn' : ''}`}>
                        <span className="rb-thought-dot" aria-hidden="true" />
                        <span>{gpuReady ? '已就绪' : '未就绪'}</span>
                      </span>
                    </div>
                  </div>
                )
              }
              const stageStr = livePreview.meta?.stage || ''
              const inTail =
                stageStr.startsWith('A_tail') ||
                stageStr.startsWith('hard') ||
                stageStr.startsWith('tail') ||
                stageStr.startsWith('pack') ||
                replay.sequence.some((e) => e.frame_id === 'hard0')
              const isDone = jobState === 'complete'
              const isErr =
                jobState === 'failed' ||
                jobState === 'cancelled' ||
                jobState === 'interrupted' ||
                job?.row.deliveryState === 'review'
              const stepStr = livePreview.meta?.total_steps
                ? `${livePreview.meta.step}/${livePreview.meta.total_steps}`
                : roundProgress?.total
                  ? `${roundProgress.completed ?? 0}/${roundProgress.total} 轮`
                  : undefined
              const steps: { label: string; detail?: string; status: MicroStatus }[] = [
                {
                  label: '对齐原图与画布',
                  status: isDone || runningJob || isErr ? 'complete' : 'idle',
                },
                {
                  label: 'Formloom 1.2 构图生成',
                  detail: runningJob && !inTail ? stepStr : undefined,
                  status: isDone || inTail ? 'complete' : runningJob ? 'running' : isErr ? 'error' : 'idle',
                },
                {
                  label: '边缘细节精修',
                  detail: runningJob && inTail ? stepStr : undefined,
                  status: isDone ? 'complete' : runningJob && inTail ? 'running' : isErr && inTail ? 'error' : 'idle',
                },
                {
                  label: '成品完整性检查',
                  detail: splitIssue ? splitIssue : reviewDelivery
                    ? '待确认'
                    : exportReady
                      ? '成品检查通过，可导出'
                      : waitingOtherSections
                        ? '等待其余分区完成'
                        : verifyingDelivery
                          ? '正在检查成品…'
                          : undefined,
                  status: splitIssue || reviewDelivery
                    ? 'error'
                    : exportReady
                      ? 'complete'
                      : verifyingDelivery
                        ? 'running'
                        : 'idle',
                },
              ]
              const etaText = formatLiveEta(livePreview.meta?.eta_sec)
              const jobCap = Number(job?.row.capacity || 0)
              const isUltraThought = ultra || jobCap > 3000 || (deliveredLayers ?? 0) > 3000
              const ultraLayersRef = Math.max(jobCap, deliveredLayers ?? 0, ultra ? budget : 0)
              const ultraGroups = ultraLayersRef > 3000 ? Math.ceil(ultraLayersRef / 3000) : 0
              const statusText = runningJob
                ? `${inTail ? '细节精修中' : '正在生成画面'}${stepStr ? ` · ${stepStr}` : ''}`
                : isDone
                  ? (splitIssue || (reviewDelivery
                    ? '建议检查预览'
                    : exportReady
                      ? '成品检查通过，可导出'
                      : waitingOtherSections
                        ? '当前分区已完成 · 等待其余分区'
                        : verifyingDelivery
                          ? '正在检查成品…'
                          : '生成完成'))
                  : (states[jobState] || '任务记录')
              return (
                <ThoughtLine
                  className={isUltraThought ? 'is-ultra' : ''}
                  prefix={
                    <span className="rb-thought-robo">
                      <RoboText
                        text="FORMLOOM 1.2"
                        height={10}
                        tracking={16}
                        accent={!isUltraThought}
                        label="Formloom 1.2"
                      />
                    </span>
                  }
                  badge={
                    isUltraThought ? (
                      <>
                        <span className="rb-thought-sep" aria-hidden="true" />
                        <RoboMaxMark height={10} tracking={16} />
                      </>
                    ) : undefined
                  }
                  title={`· ${statusText}`}
                  duration={etaText ? `剩余 ${etaText}` : (isUltraThought && ultraGroups > 1 ? `${ultraGroups} 组对齐` : undefined)}
                  running={runningJob}
                  defaultOpen={runningJob}
                  steps={steps}
                />
              )
            })()}
            <div className="ctrl-card">
              <div className="slider-top">
                <div className="studio-budget-caption">
                  <label className="ctrl-label" htmlFor="studio-budget">
                    {hasShell ? '车漆层数预算' : '贴纸层数预算'}
                  </label>
                  {(() => {
                    const markLayers = pre.mark_layers ?? (face.marks || []).reduce((sum: number, mark: Data) => sum + Number(mark.layers || 0), 0)
                    const occ = Number(face.occupied_layers || 0)
                    const used = markLayers + occ
                    const tip = used > 0
                      ? `本面层数上限 ${ultra ? ultraMax : faceLimit(side)} 层；${[markLayers > 0 ? `已叠加贴图 ${markLayers} 层` : '', occ > 0 ? `已有图层 ${occ} 层` : ''].filter(Boolean).join('、')}。移除多余贴图后即可恢复剩余预算。`
                      : undefined
                    return (
                      <span className="section-meta dot-num" id="studio-budget-limit" data-tooltip={tip}>
                        上限 {max} / {ultra ? ultraMax : faceLimit(side)}{used > 0 ? `（已占 ${used} 层）` : ''}
                      </span>
                    )
                  })()}
                </div>
                <span className="fl-slider-val-wrap">
                  <input
                    id="studio-budget"
                    aria-describedby="studio-budget-limit"
                    className={'num-input' + (ultra ? ' is-ultra-budget' : '')}
                    type="number"
                    min={min}
                    max={max}
                    disabled={generating || busy || patchRunning || max < min}
                    value={budgetText ?? budget}
                    onChange={(e) => setBudgetText(e.currentTarget.value)}
                    onBlur={(e) => {
                      updateRange(e.currentTarget.valueAsNumber)
                      setBudgetText(null)
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') e.currentTarget.blur()
                      if (e.key === 'Escape') setBudgetText(null)
                    }}
                  />
                  <SliderReset
                    dirty={budget !== resetBudget}
                    disabled={generating || busy || patchRunning || max < min}
                    label="重置为默认层数"
                    onReset={() => updateRange(resetBudget)}
                  />
                </span>
              </div>
              <Range
                aria-label={hasShell ? '车漆层数滑块' : '贴纸层数滑块'}
                min={min}
                max={Math.max(min, max)}
                threshold={ultra ? 3000 : undefined}
                disabled={generating || busy || patchRunning || max <= min}
                value={clamp(budget, min, Math.max(min, max))}
                onInput={(e) => updateRange(e.currentTarget.valueAsNumber)}
                onChange={(e) => updateRange(e.currentTarget.valueAsNumber)}
              />
              <div className={'studio-inline studio-budget-presets' + (ultra ? ' is-ultra-presets' : '')} role="group" aria-label={hasShell ? '常驻和最近使用的车漆层数' : '常驻和最近使用的贴纸层数'}>
                {(ultra
                  ? (() => {
                      const base = [3000, 6000, 12000, 30000].filter((n) => n <= ultraMax)
                      if (ultraMax > 3000 && !base.includes(ultraMax)) base.push(ultraMax)
                      return base
                    })()
                  : [...paintPresets, ...paintHistory]).map((n, index) => (
                  <button
                    key={n}
                    type="button"
                    className={'preset-chip' + (n === budget ? ' active' : '') + (ultra && n > 3000 ? ' is-ultra-chip' : '')}
                    aria-label={n + ' 层' + (!ultra && index >= paintPresets.length ? '，最近使用' : '')}
                    aria-pressed={n === budget}
                    disabled={generating || patchRunning || n < min || n > max}
                    onClick={() => updateRange(n)}
                  >
                    {n}
                  </button>
                ))}
              </div>
              {(() => {
                const physicalLimit = ultra ? ultraMax : faceLimit(side)
                const markLayers = pre.mark_layers ?? (face.marks || []).reduce((sum: number, mark: Data) => sum + Number(mark.layers || 0), 0)
                const occ = Number(face.occupied_layers || 0)
                const effectiveBudget = max >= min ? clamp(budget, min, max) : budget
                const totalPlanned = effectiveBudget + markLayers + occ
                const deviceReady = gpuReady && hardware > 0
                const excess = Math.max(0, totalPlanned - limit, effectiveBudget - hardware)
                const overLimit = deviceReady && excess > 0
                const ratio = physicalLimit > 0 ? totalPlanned / physicalLimit : 0
                const pct = Math.min(100, Math.round(ratio * 100))
                const stateCls = overLimit ? ' is-over' : ratio >= 0.85 ? ' is-warn' : ''
                const parts = [
                  `立绘 ${Math.max(0, effectiveBudget - backing)}`,
                  backing > 0 ? `柔底 ${backing}` : '',
                  markLayers > 0 ? `车标 ${markLayers}` : '',
                  occ > 0 ? `已占 ${occ}` : '',
                ].filter(Boolean).join(' + ')
                return (
                  <div className="fl-budget-meter-wrap">
                    {ultra && budget > 3000 && (
                      <div className="fl-ultra-split-note">
                        <span className="fl-ultra-split-dot" aria-hidden="true" />
                        <span className="section-meta">按预算将自动拆分为 {Math.ceil(budget / 3000)} 组对齐图组（每组 ≤ 3000 层，含对齐点，实际层数可能更少）</span>
                      </div>
                    )}
                    <div className="fl-budget-meter-head">
                      <span className={'section-meta' + (overLimit ? ' fl-ed-danger' : ratio >= 0.85 ? ' fl-warn' : '')}>
                        本面合计 {totalPlanned} / {physicalLimit} 层
                        {!overLimit && deviceReady && ratio >= 0.85 ? '（接近上限）' : ''}
                      </span>
                      <span className="section-meta dot-num">{pct}%</span>
                    </div>
                    <div className={'fl-budget-meter' + stateCls} role="progressbar" aria-label="本面层数占用比例" aria-valuenow={totalPlanned} aria-valuemin={0} aria-valuemax={physicalLimit}>
                      <span className="fl-budget-meter-fill" style={{ width: `${pct}%` }} />
                    </div>
                    {(backing > 0 || markLayers > 0 || occ > 0) && (
                      <span className="section-meta">{parts}</span>
                    )}
                    {!deviceReady && <span className="section-meta">立绘设备或能力尚未就绪，请在设置的环境体检中重新检测。</span>}
                    {overLimit && (
                      <span className="section-meta fl-ed-danger" role="alert">
                        超出可用上限 {excess} 层，请调低立绘预算或减少车标 / 已占层数。
                      </span>
                    )}
                  </div>
                )
              })()}
            </div>
            {hasShell && (
              <div className="ctrl-card">
                <Switch
                  label="3D 反向裁切"
                  on={crop}
                  disabled={!canSplit || !activeSplit?.available || generating || patchRunning}
                  change={() => setFaceOptions({ crop: !crop, glass: false })}
                  title={splitPending ? splitReason : '按车壳的可贴范围裁除车窗和禁区。'}
                />
                <div className="divider" />
                <Switch
                  label="跨车身裁切"
                  on={crossBody}
                  disabled={!canSplit || !crossAvailable || generating || patchRunning}
                  change={() => setFaceOptions({ crop: true, glass: !crossBody })}
                  title={splitReason || '按可贴部位分别生成图组。'}
                />
                {activeSplit?.available && crossAvailable &&
                  <span className="badge">{activeSplit.calibration === 'exact' ? '精确校准' : '自动推算'}</span>}
                {glass && (
                  <div className="slider-row">
                    <div className="slider-top">
                      <label htmlFor="studio-glass-budget">车窗延伸层数 (≤{glassMax})</label>
                      <span className="fl-slider-val-wrap">
                        <SplitBudgetInput key={identity} id="studio-glass-budget"
                          max={glassMax} disabled={generating || busy || patchRunning} value={glassBudget}
                          onCommit={glassBudget => setFaceOptions({ glassBudget })} />
                        <SliderReset
                          dirty={glassBudget !== glassDefault}
                          disabled={generating || patchRunning}
                          onReset={() => setFaceOptions({ glassBudget: glassDefault })}
                        />
                      </span>
                    </div>
                    <Range
                      aria-label="车窗延伸层数"
                      min="3"
                      max={glassMax}
                      disabled={generating || patchRunning}
                      value={glassBudget}
                      onChange={(e) =>
                        setFaceOptions({ glassBudget: clamp(+e.target.value, 3, glassMax) })
                      }
                    />
                  </div>
                )}
                {adjacentTop && (
                  <div className="slider-row">
                    <div className="slider-top">
                      <label htmlFor="studio-top-budget">共享顶部层数{topBudget > 3000 ? " · 最多 " + Math.ceil(topBudget/3000) + " 组" : ""}</label>
                      <span className="fl-slider-val-wrap">
                        <span className="section-meta dot-num">/ {topMax}</span>
                        <SplitBudgetInput key={identity} id="studio-top-budget"
                          max={topMax} disabled={generating || busy || patchRunning} value={topBudget}
                          onCommit={topBudget => setFaceOptions({ topBudget })} />
                        <SliderReset
                          dirty={topBudget !== topDefault}
                          disabled={generating || patchRunning}
                          onReset={() => setFaceOptions({ topBudget: topDefault })}
                        />
                      </span>
                    </div>
                    <Range
                      aria-label="共享顶部层数"
                      min="3"
                      max={topMax}
                      disabled={generating || patchRunning}
                      value={topBudget}
                      onChange={(e) => setFaceOptions({ topBudget: clamp(+e.target.value, 3, topMax) })}
                    />
                    {topBudget > topWarning && <span className="fl-warn" role="status">
                      超过 {topWarning} 层，另一侧可用的顶部预算将少于 {topWarning} 层。
                    </span>}
                  </div>
                )}
                {pageAvailable('06', settings) && crop && !!face.asset_id && (
                  <div className="studio-inline">
                    {referenceSections.length > 1 && (
                      <SelectMenu className="text-input" aria-label="参考底图分区" value={referenceSection}
                        disabled={busy || generating || patchRunning} onValueChange={setReferenceChoice}>
                        {referenceSections.map(section => <Choice key={section.id} value={section.id}>{section.label}</Choice>)}
                      </SelectMenu>
                    )}
                    <button type="button" className="btn-secondary" disabled={busy || generating || patchRunning}
                      onClick={() => void operation(sendSplitReference)}>送往编辑器作底图</button>
                  </div>
                )}
              </div>
            )}
            {!hasShell && pageAvailable('01', settings) && (
              <div className="ctrl-card">
                <strong className="ctrl-label">未绑定车型</strong>
                <span className="section-meta">
                  当前为独立单图模式；选定车辆后将解锁左侧车身方位、3D 实车摆位与跨窗/跨车身裁切。
                </span>
                <button type="button" className="btn-secondary" onClick={() => go('01')}>
                  前往「选车排雷」绑定车型
                </button>
              </div>
            )}
            {hasShell && !!face.asset_id && (
              <div className="ctrl-card studio-pose-card">
                <div className="slider-top">
                  <strong className="ctrl-label">立绘摆位精调</strong>
                  <span className="section-meta">{dirty ? '自动同步中…' : '拖拽车壳可移动'}</span>
                </div>
                <div className="slider-top">
                  <span className="section-meta">缩放</span>
                  <span className="fl-slider-val-wrap">
                    <b className="dot-num">{Math.round(place.width * 100)}%</b>
                    <SliderReset
                      dirty={Math.abs(place.width - 1) > 0.005}
                      disabled={generating || patchRunning}
                      onReset={() => updatePose('width', 1)}
                    />
                  </span>
                </div>
                <div className="studio-pose-row">
                  <button
                    type="button"
                    className="studio-pose-step"
                    aria-label="缩小 1%"
                    disabled={generating || patchRunning}
                    onClick={() => stepPoseWidth(-1)}
                  >
                    −
                  </button>
                  <Range
                    aria-label="立绘摆位缩放"
                    min={poseWidthToSlider(minPoseWidth, maxPoseWidth)}
                    max="100"
                    step="any"
                    aria-valuetext={`${Math.round(place.width * 100)}%`}
                    disabled={generating || patchRunning}
                    value={poseWidthToSlider(place.width, maxPoseWidth)}
                    onChange={(e) => updatePose('width', clamp(poseWidthFromSlider(+e.target.value, maxPoseWidth), minPoseWidth, maxPoseWidth))}
                    onKeyDown={(event) => {
                      const delta = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[event.key]
                      if (!delta) return
                      event.preventDefault()
                      stepPoseWidth(delta)
                    }}
                  />
                  <button
                    type="button"
                    className="studio-pose-step"
                    aria-label="放大 1%"
                    disabled={generating || patchRunning}
                    onClick={() => stepPoseWidth(1)}
                  >
                    +
                  </button>
                </div>
                <div className="slider-top">
                  <span className="section-meta">旋转</span>
                  <span className="fl-slider-val-wrap">
                    <b className="dot-num">{Math.round(place.rotation_deg)}°</b>
                    <SliderReset
                      dirty={Math.round(place.rotation_deg) !== 0}
                      disabled={generating || patchRunning}
                      onReset={() => updatePose('rotation_deg', 0)}
                    />
                  </span>
                </div>
                <div className="studio-pose-row">
                  <button
                    type="button"
                    className="studio-pose-step"
                    aria-label="逆时针旋转 1 度"
                    disabled={generating || patchRunning}
                    onClick={() => updatePose('rotation_deg', clamp(Math.round(place.rotation_deg) - 1, -180, 180))}
                  >
                    −
                  </button>
                  <Range
                    aria-label="立绘摆位旋转"
                    min="-180"
                    max="180"
                    step="1"
                    disabled={generating || patchRunning}
                    value={clamp(place.rotation_deg, -180, 180)}
                    onChange={(e) => updatePose('rotation_deg', +e.target.value)}
                  />
                  <button
                    type="button"
                    className="studio-pose-step"
                    aria-label="顺时针旋转 1 度"
                    disabled={generating || patchRunning}
                    onClick={() => updatePose('rotation_deg', clamp(Math.round(place.rotation_deg) + 1, -180, 180))}
                  >
                    +
                  </button>
                </div>
                <div className="studio-pose-actions is-two-col">
                  <button
                    type="button"
                    className={'btn-secondary' + (place.flip_x ? ' on' : '')}
                    aria-pressed={place.flip_x}
                    disabled={generating || patchRunning}
                    onClick={() => updatePose('flip_x', !place.flip_x)}
                  >
                    水平翻转
                  </button>
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={generating || patchRunning || (!face.artwork_revision && !draftReady) || busy}
                    onClick={() =>
                      operation(async () => {
                        const targetIdentity = identity
                        const targetBudget = budgetValue.current
                        const { size } = face.artwork_revision ? await api(
                          '/artwork/' + face.artwork_revision + '/components',
                        ) : { size: [decoded?.image.naturalWidth || 1, decoded?.image.naturalHeight || 1] }
                        if (expected.current !== targetIdentity) return
                        const p = {
                          ...basePlacement,
                          width: fitArtworkWidth(side, size),
                        }
                        setPlacement(p)
                        await commit(p, targetBudget)
                      })
                    }
                  >
                    居中适屏
                  </button>
                </div>
              </div>
            )}
            {canReuseMirror && (
              <div className="ctrl-card">
                <div className="slider-top">
                  <strong className="ctrl-label">复用{mirrorSourceLabel}立绘（免重跑）</strong>
                  {face.accepted?.reused_from_side === mirrorSourceSide && (
                    <span className="badge ok">已复用</span>
                  )}
                </div>
                <div className="studio-pose-actions is-two-col">
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={generating || busy || patchRunning}
                    onClick={() => void operation(() => reuseFromOpposite(true))}
                  >
                    镜像复用
                  </button>
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={generating || busy || patchRunning}
                    onClick={() => void operation(() => reuseFromOpposite(false))}
                  >
                    原向复用
                  </button>
                </div>
              </div>
            )}
            {pageAvailable('02', settings) && !project?.vehicle?.ordinal && !face.asset_id && (
              <button type="button" className="btn-secondary" onClick={() => go('02')}>
                前往「抠图配色」去背景
              </button>
            )}
          </div>
        )}
        <RunMetrics key={jobId || 'idle'} id={jobId} state={jobState} row={job?.row} events={replay.sequence}
          source={replay.original ? sourceImg : undefined} native={patchImage || nativeImg} readbackStage={replay.nativeStage}
          liveMeta={livePreview.meta} budget={budget} deliveredLayers={deliveredLayers} active={studioActive} />
      </aside>
      {isStudioPage && iconWarn && createPortal(
        <div
          ref={iconWarnRef}
          className="fl-hard-alert-backdrop"
          role="alertdialog"
          aria-modal="true"
          aria-label="疑似图标车标警告"
          onClick={() => setIconWarn(null)}
        >
          <div className="fl-hard-alert-card" onClick={(e) => e.stopPropagation()}>
            <div className="fl-hard-alert-head">
              <span className="fl-hard-alert-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M12 9v4m0 4h.01M10.3 3.8 2.6 17.2A2 2 0 0 0 4.3 20h15.4a2 2 0 0 0 1.7-2.8L13.7 3.8a2 2 0 0 0-3.4 0Z" />
                </svg>
              </span>
              <strong className="fl-hard-alert-title">检测到扁平纯色图标 / 疑似车标字标</strong>
            </div>
            <p className="fl-hard-alert-body">
              「{iconWarn}」色彩简洁、边缘锐利，更适合在<strong>车标字标</strong>中用硬边图标引擎生成（层数更少且轮廓更锐利）。直接用立绘引擎生成会浪费大量层数且边缘偏柔。
            </p>
            <div className="fl-hard-alert-actions">
              <button
                type="button"
                className="btn-secondary"
                onClick={() => {
                  setIconWarn(null)
                  void operation(removeFace)
                }}
              >
                移除此图
              </button>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setIconWarn(null)}
              >
                仍留在当前页
              </button>
              {pageAvailable('04', settings) && <button
                type="button"
                className="btn-primary"
                onClick={() => {
                  if (go('04')) setIconWarn(null)
                }}
              >
                前往车标字标
              </button>}
            </div>
          </div>
        </div>,
        document.body,
      )}
      {isStudioPage && preGenAlert && createPortal(
        <div
          ref={preGenAlertRef}
          className="fl-hard-alert-backdrop"
          role="alertdialog"
          aria-modal="true"
          aria-label="生图前状态提醒"
          onClick={() => setPreGenAlert(null)}
        >
          <div className="fl-hard-alert-card" onClick={(e) => e.stopPropagation()}>
            <div className="fl-hard-alert-head">
              <span className="fl-hard-alert-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M12 9v4m0 4h.01M10.3 3.8 2.6 17.2A2 2 0 0 0 4.3 20h15.4a2 2 0 0 0 1.7-2.8L13.7 3.8a2 2 0 0 0-3.4 0Z" />
                </svg>
              </span>
              <strong className="fl-hard-alert-title">开始生成前的注意事项</strong>
            </div>
            <ul className="fl-hard-alert-list">
              {preGenAlert.gameRunning && (
                <li>检测到《极限竞速：地平线 6》正在运行，同时生图可能会明显变慢或触发显存不足，建议先关闭游戏。</li>
              )}
              {preGenAlert.unmatted && (
                <li>当前原图几乎没有透明背景，直接生图会把背景一起计入层数预算，建议先前往「抠图配色」去背。</li>
              )}
              {preGenAlert.lowRes && (
                <li>当前原图分辨率偏低（{preGenAlert.width}×{preGenAlert.height}），生成的边缘细节可能偏粗。</li>
              )}
            </ul>
            <div className="fl-hard-alert-actions">
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setPreGenAlert(null)}
              >
                取消
              </button>
              {preGenAlert.unmatted && pageAvailable('02', settings) && (
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => {
                    setPreGenAlert(null)
                    void go('02')
                  }}
                >
                  去抠图配色
                </button>
              )}
              <button
                type="button"
                className="btn-primary"
                onClick={() => {
                  if (preGenAlert.unmatted || preGenAlert.lowRes) {
                    acknowledgedPortraitWarnRef.current.add(preGenAlert.artworkKey)
                  }
                  setPreGenAlert(null)
                  void operation(generate)
                }}
              >
                仍继续生成
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </div>
  )
}
