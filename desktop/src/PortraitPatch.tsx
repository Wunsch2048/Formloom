import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
} from 'react'
import { createPortal } from 'react-dom'
import { api, ApiError, blobUrl, bytes } from './api'
import { Range, SliderReset } from './controls'
import { Seg } from './ui'
import { useModalFocus } from './useModalFocus'
import { useApp } from './store'
import { TICK_GAUGE_COUNT, TickProgressBar } from './TickProgressBar'
import type { Data, Side } from './types'

type Limits = {
  available: boolean
  minimum: number
  maximum: number
  layers?: number
  ceiling?: number
  version: string | null
  active: string | null
}
export type PatchJob = { id: string; status: string; error?: string }
export type PatchProgress = { stage_progress?: { completed: number; total: number }; eta_sec?: number }
export type ActivePatchTask = {
  projectId: string
  side: Side
  baseJob: string
  split?: string
  section?: string
  path: string
  safeLimit: number
  contextKey: string
  job: PatchJob
  progress?: PatchProgress
}
export const isActivePatchJob = (j?: PatchJob) =>
  Boolean(j && ['queued', 'running', 'stopping'].includes(j.status))
type Tool = 'rect' | 'ellipse' | 'brush' | 'eraser'
type ViewMode = 'result' | 'reference' | 'heatmap' | 'compare'
type DetailMode = 'standard' | 'fine'
type Pt = [number, number]
type NormBox = [number, number, number, number]
type DraftShape = { kind: 'rect' | 'ellipse'; box: NormBox }
type DraftHandle = 'move' | 'n' | 's' | 'w' | 'e' | 'nw' | 'ne' | 'sw' | 'se'

const PATCH_MASK_OPACITY_KEY = 'formloom.patch.maskOpacity'
const DEFAULT_MASK_OPACITY = 0.42
const MIN_MASK_SIDE = 6
const MIN_MASK_PIXELS = 9
const clamp = (n: number, min = 0, max = 1) => Math.min(max, Math.max(min, n))

function measureMaskCanvas(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext('2d')
  if (!ctx) return { pixels: 0, width: 0, height: 0, pct: 0 }
  const { width, height } = canvas
  const data = ctx.getImageData(0, 0, width, height).data
  let pixels = 0
  let minX = width
  let minY = height
  let maxX = -1
  let maxY = -1
  for (let y = 0; y < height; y++) {
    const row = y * width * 4
    for (let x = 0; x < width; x++) {
      if (data[row + x * 4 + 3] >= 128) {
        pixels++
        if (x < minX) minX = x
        if (x > maxX) maxX = x
        if (y < minY) minY = y
        if (y > maxY) maxY = y
      }
    }
  }
  const total = Math.max(1, width * height)
  const bboxW = maxX >= minX ? maxX - minX + 1 : 0
  const bboxH = maxY >= minY ? maxY - minY + 1 : 0
  return { pixels, width: bboxW, height: bboxH, pct: (pixels / total) * 100 }
}
function readSavedMaskOpacity(): number {
  try {
    const raw = Number(localStorage.getItem(PATCH_MASK_OPACITY_KEY))
    if (Number.isFinite(raw) && raw >= 0.15 && raw <= 0.85) return Math.round(raw * 100) / 100
  } catch {
    // ignore storage failures
  }
  return DEFAULT_MASK_OPACITY
}

function loadImg(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('图像加载失败'))
    img.src = src
  })
}

export function PortraitPatch({
  path,
  image,
  aspect,
  revision,
  safeLimit,
  visible,
  baseJob,
  split,
  section,
  deliveredVersion,
  deliveredLayers,
  externalTask,
  projectPatchRunning = false,
  forceOpenToken = 0,
  completedSignal,
  onStartTask,
  onUpdateTask,
  onVersion,
  onChanged,
}: {
  path: string
  image?: string
  aspect: number
  revision: number
  safeLimit: number
  visible: boolean
  baseJob: string
  split?: string
  section?: string
  deliveredVersion?: string | null
  deliveredLayers?: number
  externalTask?: ActivePatchTask | null
  projectPatchRunning?: boolean
  forceOpenToken?: number
  completedSignal?: { token: number; jobId: string; version: string | null; layers?: number } | null
  onStartTask?: (job: PatchJob) => void
  onUpdateTask?: (job: PatchJob) => void
  onVersion: (version: string | null, layers?: number) => void
  onChanged: (version?: string | null) => Promise<unknown>
}) {
  const { mutateProject, notify } = useApp()
  const [limits, setLimits] = useState<Limits>()
  const job = externalTask?.job
  const progress = externalTask?.progress
  const [count, setCount] = useState(300)
  const [detailMode, setDetailMode] = useState<DetailMode>('standard')
  const [open, setOpen] = useState(false)
  const [requesting, setRequesting] = useState(false)

  // Workspace state
  const [tool, setTool] = useState<Tool>('ellipse')
  const [brushSize, setBrushSize] = useState(34)
  const [maskOpacity, setMaskOpacity] = useState<number>(() => readSavedMaskOpacity())
  const [peekMask, setPeekMask] = useState(false)
  const [draftShape, setDraftShape] = useState<DraftShape | null>(null)
  const [draftDragging, setDraftDragging] = useState(false)
  const [hoverPos, setHoverPos] = useState<{ x: number; y: number } | null>(null)
  const [frameBaseW, setFrameBaseW] = useState(720)
  const [viewMode, setViewMode] = useState<ViewMode>('result')
  const [wipePct, setWipePct] = useState(50)
  const [viewport, setViewport] = useState<{ zoom: number; pan: Pt }>({ zoom: 1, pan: [0, 0] })
  const zoom = viewport.zoom
  const pan = viewport.pan
  const setZoom = useCallback((next: number | ((z: number) => number)) => {
    setViewport((prev) => {
      const z = typeof next === 'function' ? next(prev.zoom) : next
      const nz = clamp(Number(z.toFixed(3)), 1, 6)
      return { zoom: nz, pan: nz <= 1.001 ? [0, 0] : prev.pan }
    })
  }, [])
  const setPan = useCallback((next: Pt | ((p: Pt) => Pt)) => {
    setViewport((prev) => ({
      zoom: prev.zoom,
      pan: typeof next === 'function' ? next(prev.pan) : next,
    }))
  }, [])
  const [spaceHeld, setSpaceHeld] = useState(false)
  const [maskPct, setMaskPct] = useState(0)
  const [canUndoStroke, setCanUndoStroke] = useState(false)
  const [leaveConfirm, setLeaveConfirm] = useState<'unsaved' | 'running' | null>(null)
  const draftShapeRef = useRef<DraftShape | null>(null)
  draftShapeRef.current = draftShape

  // Aligned comparison images (1:1 pixel matched by backend)
  const [refUrl, setRefUrl] = useState('')
  const [beforeUrl, setBeforeUrl] = useState('')
  const [afterUrl, setAfterUrl] = useState('')
  const [heatmapUrl, setHeatmapUrl] = useState('')

  // High-resolution zoomed viewport tiles (single-flight + bounded LRU cache)
  type HdTile = { url: string; x0: number; y0: number; x1: number; y1: number; key: string }
  const [hdMain, setHdMain] = useState<HdTile | null>(null)
  const [hdBefore, setHdBefore] = useState<HdTile | null>(null)
  const hdMainUrlRef = useRef('')
  const hdBeforeUrlRef = useRef('')
  hdMainUrlRef.current = hdMain?.url || ''
  hdBeforeUrlRef.current = hdBefore?.url || ''
  const hdCacheRef = useRef(new Map<string, string>())
  const hdBlockedRef = useRef(new Set<string>())
  const hdBackoffUntilRef = useRef(0)
  const hdInFlightRef = useRef(false)
  const hdPendingRef = useRef<{
    token: string
    prefix: string
    kinds: ('result' | 'before' | 'reference')[]
    path: string
    baseJob: string
    activeVersion: string
    split?: string
    section?: string
    boxSig: string
    x0: number
    y0: number
    x1: number
    y1: number
    pw: number
    ph: number
  } | null>(null)
  const hdLatestTokenRef = useRef('')

  const workspaceRef = useRef<HTMLElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const frameRef = useRef<HTMLDivElement>(null)
  const overlayRef = useRef<HTMLCanvasElement>(null)
  const maskCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const undoStackRef = useRef<ImageData[]>([])
  const drawStateRef = useRef<{
    pointerId: number
    mode: 'draw' | 'pan' | 'wipe' | 'draft_edit'
    start: Pt
    last: Pt
    panOrigin: Pt
    handle?: DraftHandle
    originBox?: NormBox
  } | null>(null)
  const callbacks = useRef({ onVersion, onChanged, onStartTask, onUpdateTask })
  callbacks.current = { onVersion, onChanged, onStartTask, onUpdateTask }
  const externalJobIdRef = useRef(job?.id)
  externalJobIdRef.current = job?.id
  const deliveryStateRef = useRef({ deliveredVersion, deliveredLayers })
  deliveryStateRef.current = { deliveredVersion, deliveredLayers }
  const autoSyncedDeliveryRef = useRef('')

  const running = isActivePatchJob(job)
  const jobId = job?.id
  const safeAspect = Number.isFinite(aspect) && aspect > 0.1 ? aspect : 1.45
  const maskW = 1000
  const maskH = Math.max(64, Math.round(maskW / safeAspect))

  const updateMaskOpacity = useCallback((next: number) => {
    const clean = clamp(Math.round(next * 100) / 100, 0.15, 0.85)
    setMaskOpacity(clean)
    try {
      localStorage.setItem(PATCH_MASK_OPACITY_KEY, String(clean))
    } catch {
      // ignore storage failures
    }
  }, [])

  const requestExit = useCallback(() => {
    if (requesting) return
    if (running) {
      setLeaveConfirm('running')
      return
    }
    if (maskPct > 0 || draftShapeRef.current) {
      setLeaveConfirm('unsaved')
      return
    }
    setOpen(false)
  }, [requesting, running, maskPct])

  const leaveDialogRef = useRef<HTMLDivElement>(null)
  const hdSessionRef = useRef(0)
  const renderOverlayRef = useRef<() => void>(() => {})
  const wipeCleanupRef = useRef<(() => void) | null>(null)
  useEffect(() => () => { wipeCleanupRef.current?.() }, [])

  useModalFocus(workspaceRef, open && !leaveConfirm, () => {
    if (draftShapeRef.current) {
      setDraftShape(null)
      setDraftDragging(false)
      return
    }
    requestExit()
  })
  useModalFocus(leaveDialogRef, Boolean(open && leaveConfirm), () => setLeaveConfirm(null))

  useEffect(() => {
    ;(window as Data).__FORMLOOM_PATCH_DIRTY__ = open && (maskPct > 0 || Boolean(draftShape)) && !running
    return () => {
      ;(window as Data).__FORMLOOM_PATCH_DIRTY__ = false
    }
  }, [open, maskPct, draftShape, running])

  const lastForceOpenRef = useRef(forceOpenToken)
  useEffect(() => {
    if (forceOpenToken > 0 && forceOpenToken !== lastForceOpenRef.current) {
      lastForceOpenRef.current = forceOpenToken
      setOpen((prev) => {
        if (!prev) {
          setZoom(1)
          setPan([0, 0])
          setViewMode('result')
        }
        return true
      })
    }
  }, [forceOpenToken, setZoom, setPan])

  // Track unscaled base width of frameRef for exact screen-space brush ring & handle radii
  useEffect(() => {
    if (!open) return
    const el = frameRef.current
    if (!el) return
    const measure = () => {
      if (el.offsetWidth > 0) setFrameBaseW(el.offsetWidth)
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [open, safeAspect])

  // Cursor-centered native wheel zoom (passive: false)
  useEffect(() => {
    if (!open) return
    const stage = stageRef.current
    if (!stage) return
    const onWheel = (e: globalThis.WheelEvent) => {
      if (!e.deltaY || drawStateRef.current) return
      e.preventDefault()
      const sr = stage.getBoundingClientRect()
      const c0x = sr.left + sr.width / 2
      const c0y = sr.top + sr.height / 2
      const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18
      setViewport((prev) => {
        const nz = clamp(Number((prev.zoom * factor).toFixed(3)), 1, 6)
        if (nz <= 1.001) return { zoom: 1, pan: [0, 0] }
        const ratio = nz / prev.zoom
        const dx = e.clientX - (c0x + prev.pan[0])
        const dy = e.clientY - (c0y + prev.pan[1])
        const maxPanX = Math.max(sr.width * 0.55, frameBaseW * nz * 0.6)
        const maxPanY = Math.max(sr.height * 0.55, (frameBaseW / safeAspect) * nz * 0.6)
        const nx = clamp(prev.pan[0] + dx * (1 - ratio), -maxPanX, maxPanX)
        const ny = clamp(prev.pan[1] + dy * (1 - ratio), -maxPanY, maxPanY)
        return { zoom: nz, pan: [nx, ny] }
      })
    }
    stage.addEventListener('wheel', onWheel, { passive: false })
    return () => stage.removeEventListener('wheel', onWheel)
  }, [open, frameBaseW, safeAspect])

  // Fetch patch limits & active version
  const refreshLimits = useCallback(() => {
    const query = new URLSearchParams({ safe_limit: String(safeLimit), base_job: baseJob })
    if (split && section) {
      query.set('split', split)
      query.set('section', section)
    }
    return api<Limits>(path + '?' + query)
  }, [path, safeLimit, baseJob, split, section])

  useEffect(() => {
    if (!visible && !open) return
    let live = true
    refreshLimits()
      .then((next) => {
        if (!live) return
        setLimits(next)
        callbacks.current.onVersion(next.version, next.layers)
        if (next.active) {
          if (externalJobIdRef.current !== next.active) {
            callbacks.current.onStartTask?.({ id: next.active, status: 'queued' })
          }
        } else if (split && section) {
          const { deliveredVersion: knownVer, deliveredLayers: knownLayers } = deliveryStateRef.current
          const versionMismatch = knownVer !== undefined && (next.version ?? null) !== knownVer
          const layerMismatch =
            knownVer !== undefined &&
            typeof next.layers === 'number' &&
            typeof knownLayers === 'number' &&
            next.layers !== knownLayers
          if (versionMismatch || layerMismatch) {
            const syncKey = `${path}|${baseJob}|${split}|${section}|${next.version ?? ''}|${next.layers ?? ''}`
            if (autoSyncedDeliveryRef.current !== syncKey) {
              autoSyncedDeliveryRef.current = syncKey
              void callbacks.current.onChanged(next.version).catch(() => {})
            }
          }
        }
      })
      .catch(() => {
        if (live) setLimits(undefined)
      })
    return () => {
      live = false
    }
  }, [refreshLimits, revision, visible, open])

  useEffect(() => {
    if (!limits?.available) return
    setCount((current) => clamp(Math.round(current || limits.minimum), limits.minimum, limits.maximum))
  }, [limits?.available, limits?.minimum, limits?.maximum])

  // Load 1:1 aligned reference.png when workspace opens
  useEffect(() => {
    if (!open) {
      setRefUrl('')
      return
    }
    let live = true
    let owned = ''
    const q = new URLSearchParams({ base_job: baseJob })
    if (split && section) {
      q.set('split', split)
      q.set('section', section)
    }
    bytes(`${path}/reference.png?${q}`)
      .then((data) => {
        if (!live) return
        owned = blobUrl(data)
        setRefUrl(owned)
      })
      .catch(() => {
        if (live) setRefUrl('')
      })
    return () => {
      live = false
      setRefUrl('')
      if (owned) URL.revokeObjectURL(owned)
    }
  }, [open, path, baseJob, split, section])

  // Load 1:1 aligned before.png and preview.png whenever limits.version changes
  const activeVersion = limits?.version || ''
  useEffect(() => {
    if (!open || !activeVersion) {
      setBeforeUrl('')
      setAfterUrl('')
      return
    }
    let live = true
    let ownBefore = ''
    let ownAfter = ''
    const q = new URLSearchParams({ base_job: baseJob })
    if (split && section) {
      q.set('split', split)
      q.set('section', section)
    }
    Promise.all([
      bytes(`${path}/${activeVersion}/before.png?${q}`),
      bytes(`${path}/${activeVersion}/preview.png?${q}`),
    ])
      .then(([b, a]) => {
        if (!live) return
        ownBefore = blobUrl(b)
        ownAfter = blobUrl(a)
        setBeforeUrl(ownBefore)
        setAfterUrl(ownAfter)
      })
      .catch(() => {
        if (live) {
          setBeforeUrl('')
          setAfterUrl('')
        }
      })
    return () => {
      live = false
      setBeforeUrl('')
      setAfterUrl('')
      if (ownBefore) URL.revokeObjectURL(ownBefore)
      if (ownAfter) URL.revokeObjectURL(ownAfter)
    }
  }, [open, activeVersion, path, baseJob, split, section])

  // Clear HD viewport cache when workspace closes or base target changes
  useEffect(() => {
    if (!open) {
      setHdMain(null)
      setHdBefore(null)
      hdPendingRef.current = null
      hdLatestTokenRef.current = ''
    }
    const cache = hdCacheRef.current
    return () => {
      hdSessionRef.current += 1
      setHdMain(null)
      setHdBefore(null)
      for (const u of cache.values()) URL.revokeObjectURL(u)
      cache.clear()
    }
  }, [open, path, baseJob, split, section])

  // Clear stale HD overlays immediately when view mode or active version changes
  useEffect(() => {
    setHdMain(null)
    setHdBefore(null)
    hdPendingRef.current = null
    hdLatestTokenRef.current = ''
  }, [viewMode, activeVersion])

  // Request crisp HD zoomed viewport tile whenever zoom > 1.25 settles
  useEffect(() => {
    if (!open || zoom <= 1.25 || viewMode === 'heatmap') {
      setHdMain(null)
      setHdBefore(null)
      hdPendingRef.current = null
      hdLatestTokenRef.current = ''
      return
    }
    const stage = stageRef.current
    const frame = frameRef.current
    if (!stage || !frame) return
    const sr = stage.getBoundingClientRect()
    const fr = frame.getBoundingClientRect()
    if (fr.width <= 0 || fr.height <= 0 || sr.width <= 0 || sr.height <= 0) return

    // Compute visible normalized box of frame inside stage, padded by 8%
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

    const kinds: ('result' | 'before' | 'reference')[] =
      viewMode === 'compare' && Boolean(beforeUrl && afterUrl)
        ? ['result', 'before']
        : viewMode === 'reference'
          ? ['reference']
          : ['result']

    const boxSig = `${x0},${y0},${x1},${y1}@${pw}x${ph}`
    const prefix = `${path}|${baseJob}|${activeVersion}|${split || ''}|${section || ''}`
    if (hdBlockedRef.current.has(prefix)) return
    const token = `${prefix}|${kinds.join('+')}|${boxSig}`
    hdLatestTokenRef.current = token

    const keyOf = (k: 'result' | 'before' | 'reference') =>
      `${prefix}|${k}|${boxSig}`

    // Fast path: all needed tiles already cached (refresh LRU recency on hit)
    const touchCache = (cacheKey: string) => {
      const cache = hdCacheRef.current
      const hit = cache.get(cacheKey)
      if (!hit) return undefined
      cache.delete(cacheKey)
      cache.set(cacheKey, hit)
      return hit
    }
    const cachedMain = touchCache(keyOf(kinds[0]))
    const cachedBefore = kinds[1] ? touchCache(keyOf(kinds[1])) : undefined
    if (cachedMain && (!kinds[1] || cachedBefore)) {
      hdMainUrlRef.current = cachedMain
      hdBeforeUrlRef.current = cachedBefore || ''
      setHdMain({ url: cachedMain, x0, y0, x1, y1, key: keyOf(kinds[0]) })
      setHdBefore(cachedBefore ? { url: cachedBefore, x0, y0, x1, y1, key: keyOf(kinds[1]) } : null)
      return
    }

    const pump = async () => {
      if (hdInFlightRef.current) return
      const job = hdPendingRef.current
      if (!job) return
      hdPendingRef.current = null
      hdInFlightRef.current = true
      try {
        const fetchOne = async (kind: 'result' | 'before' | 'reference') => {
          const k = `${job.path}|${job.baseJob}|${job.activeVersion}|${job.split || ''}|${job.section || ''}|${kind}|${job.boxSig}`
          const hit = touchCache(k)
          if (hit) return { key: k, url: hit }
          const sessionAtStart = hdSessionRef.current
          const params = new URLSearchParams({
            kind,
            x0: String(job.x0),
            y0: String(job.y0),
            x1: String(job.x1),
            y1: String(job.y1),
            width: String(job.pw),
            height: String(job.ph),
            base_job: job.baseJob,
          })
          if (job.activeVersion) params.set('version', job.activeVersion)
          if (job.split && job.section) {
            params.set('split', job.split)
            params.set('section', job.section)
          }
          const png = await bytes(`${job.path}/viewport.png?${params}`)
          if (hdSessionRef.current !== sessionAtStart) {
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
          if (hdSessionRef.current !== sessionAtStart) {
            URL.revokeObjectURL(url)
            return { key: k, url: '' }
          }
          const cache = hdCacheRef.current
          const prevUrl = cache.get(k)
          if (prevUrl && prevUrl !== url && prevUrl !== hdMainUrlRef.current && prevUrl !== hdBeforeUrlRef.current) {
            URL.revokeObjectURL(prevUrl)
          }
          cache.delete(k)
          cache.set(k, url)
          if (cache.size > 12) {
            for (const [oldestKey, evicted] of cache) {
              if (cache.size <= 12) break
              if (oldestKey === k || evicted === hdMainUrlRef.current || evicted === hdBeforeUrlRef.current) continue
              cache.delete(oldestKey)
              URL.revokeObjectURL(evicted)
            }
          }
          return { key: k, url }
        }
        const results = await Promise.all(job.kinds.map(fetchOne))
        if (hdLatestTokenRef.current === job.token && results[0]?.url) {
          hdMainUrlRef.current = results[0].url
          hdBeforeUrlRef.current = results[1]?.url || ''
          setHdMain({ url: results[0].url, x0: job.x0, y0: job.y0, x1: job.x1, y1: job.y1, key: results[0].key })
          setHdBefore(
            results[1]?.url
              ? { url: results[1].url, x0: job.x0, y0: job.y0, x1: job.x1, y1: job.y1, key: results[1].key }
              : null,
          )
        }
      } catch (err) {
        const status = err instanceof ApiError ? err.status : (err as { status?: number })?.status
        if (status === 409 || status === 404) {
          hdBlockedRef.current.add(job.prefix)
        } else if (status === 503) {
          hdBackoffUntilRef.current = Date.now() + 2500
        }
        // Keep base readback image visible seamlessly on transient failure
      } finally {
        hdInFlightRef.current = false
        if (hdPendingRef.current) void pump()
      }
    }

    const waitMs = Math.max(140, hdBackoffUntilRef.current - Date.now())
    const timer = window.setTimeout(() => {
      if (hdLatestTokenRef.current !== token || hdBlockedRef.current.has(prefix)) return
      hdPendingRef.current = {
        token,
        prefix,
        kinds,
        path,
        baseJob,
        activeVersion,
        split,
        section,
        boxSig,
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
      if (hdPendingRef.current?.token === token) hdPendingRef.current = null
    }
  }, [open, zoom, pan, frameBaseW, viewMode, path, baseJob, activeVersion, split, section, beforeUrl, afterUrl])

  // Compute client-side 1:1 error heatmap when heatmap mode is active
  const currentResultSrc = afterUrl || image || ''
  useEffect(() => {
    if (!open || viewMode !== 'heatmap' || !refUrl || !currentResultSrc) {
      setHeatmapUrl('')
      return
    }
    let live = true
    let owned = ''
    Promise.all([loadImg(refUrl), loadImg(currentResultSrc)])
      .then(([refImg, curImg]) => {
        if (!live) return
        const w = Math.min(640, refImg.naturalWidth || 640)
        const h = Math.max(1, Math.round((w * (refImg.naturalHeight || 440)) / (refImg.naturalWidth || 640)))
        const c1 = document.createElement('canvas')
        const c2 = document.createElement('canvas')
        c1.width = c2.width = w
        c1.height = c2.height = h
        const g1 = c1.getContext('2d')
        const g2 = c2.getContext('2d')
        if (!g1 || !g2) return
        g1.drawImage(refImg, 0, 0, w, h)
        g2.drawImage(curImg, 0, 0, w, h)
        const d1 = g1.getImageData(0, 0, w, h).data
        const d2 = g2.getImageData(0, 0, w, h).data
        const out = g2.createImageData(w, h)
        const dst = out.data
        for (let i = 0; i < d1.length; i += 4) {
          const a = Math.max(d1[i + 3], d2[i + 3])
          if (a < 16) {
            dst[i + 3] = 0
            continue
          }
          const dr = Math.abs(d1[i] - d2[i])
          const dg = Math.abs(d1[i + 1] - d2[i + 1])
          const db = Math.abs(d1[i + 2] - d2[i + 2])
          const err = Math.min(1, ((dr + dg + db) / 3) / 72)
          const luma = (d2[i] * 0.299 + d2[i + 1] * 0.587 + d2[i + 2] * 0.114) * 0.32
          if (err < 0.14) {
            dst[i] = luma
            dst[i + 1] = luma
            dst[i + 2] = luma
            dst[i + 3] = a
          } else {
            const t = Math.min(1, (err - 0.14) / 0.86)
            dst[i] = Math.round(luma * (1 - t) + 255 * t)
            dst[i + 1] = Math.round(luma * (1 - t) + (t < 0.5 ? 205 * (t * 2) : 205 * (1 - (t - 0.5) * 1.7)) * t)
            dst[i + 2] = Math.round(luma * (1 - t) + 38 * (1 - t))
            dst[i + 3] = a
          }
        }
        g2.putImageData(out, 0, 0)
        c2.toBlob((blob) => {
          if (!live || !blob) return
          owned = URL.createObjectURL(blob)
          setHeatmapUrl(owned)
        }, 'image/png')
      })
      .catch(() => {})
    return () => {
      live = false
      setHeatmapUrl('')
      if (owned) URL.revokeObjectURL(owned)
    }
  }, [open, viewMode, refUrl, currentResultSrc])

  // Ensure offscreen mask canvas exists & syncs dimensions
  const ensureMaskCanvas = useCallback(() => {
    let canvas = maskCanvasRef.current
    if (!canvas) {
      canvas = document.createElement('canvas')
      maskCanvasRef.current = canvas
    }
    if (canvas.width !== maskW || canvas.height !== maskH) {
      canvas.width = maskW
      canvas.height = maskH
      undoStackRef.current = []
      setCanUndoStroke(false)
      setMaskPct(0)
    }
    return canvas
  }, [maskW, maskH])

  const computeMaskPct = useCallback(() => {
    const canvas = maskCanvasRef.current
    if (!canvas) {
      setMaskPct(0)
      return 0
    }
    const { pct } = measureMaskCanvas(canvas)
    setMaskPct(pct)
    return pct
  }, [])

  const renderOverlay = useCallback(
    (previewShape?: { kind: 'rect' | 'ellipse'; from: Pt; to: Pt }) => {
      const overlay = overlayRef.current
      const mask = maskCanvasRef.current
      if (!overlay) return
      if (overlay.width !== maskW || overlay.height !== maskH) {
        overlay.width = maskW
        overlay.height = maskH
      }
      const ctx = overlay.getContext('2d')
      if (!ctx) return
      ctx.clearRect(0, 0, maskW, maskH)

      // Draw committed mask tinted coral-red (respects maskOpacity & hold-'\' peek)
      if (mask && !peekMask) {
        ctx.save()
        ctx.drawImage(mask, 0, 0)
        ctx.globalCompositeOperation = 'source-in'
        ctx.fillStyle = `rgba(215, 25, 33, ${maskOpacity})`
        ctx.fillRect(0, 0, maskW, maskH)
        ctx.restore()
      }

      // Draw live shape preview while dragging rect or ellipse
      if (previewShape) {
        const x0 = Math.min(previewShape.from[0], previewShape.to[0]) * maskW
        const y0 = Math.min(previewShape.from[1], previewShape.to[1]) * maskH
        const w = Math.abs(previewShape.to[0] - previewShape.from[0]) * maskW
        const h = Math.abs(previewShape.to[1] - previewShape.from[1]) * maskH
        ctx.save()
        ctx.fillStyle = `rgba(215, 25, 33, ${peekMask ? 0 : Math.min(0.28, maskOpacity * 0.72)})`
        ctx.strokeStyle = 'rgba(255, 70, 78, 0.95)'
        ctx.lineWidth = Math.max(1.5, 2 / zoom)
        ctx.setLineDash([6 / zoom, 4 / zoom])
        ctx.beginPath()
        if (previewShape.kind === 'rect') {
          ctx.rect(x0, y0, w, h)
        } else {
          ctx.ellipse(x0 + w / 2, y0 + h / 2, Math.max(1, w / 2), Math.max(1, h / 2), 0, 0, Math.PI * 2)
        }
        ctx.fill()
        ctx.stroke()
        ctx.restore()
      }
    },
    [maskW, maskH, zoom, maskOpacity, peekMask],
  )

  const pushUndoSnapshot = useCallback(() => {
    const mask = ensureMaskCanvas()
    const ctx = mask.getContext('2d')
    if (!ctx) return
    const snap = ctx.getImageData(0, 0, mask.width, mask.height)
    undoStackRef.current = [...undoStackRef.current.slice(-14), snap]
    setCanUndoStroke(true)
  }, [ensureMaskCanvas])

  const commitDraftShape = useCallback(
    (shape?: DraftShape | null): boolean => {
      const active = shape === undefined ? draftShapeRef.current : shape
      if (!active) return false
      const [bx0, by0, bx1, by1] = active.box
      const x0 = bx0 * maskW
      const y0 = by0 * maskH
      const w = (bx1 - bx0) * maskW
      const h = (by1 - by0) * maskH
      draftShapeRef.current = null
      setDraftShape(null)
      setDraftDragging(false)
      if (w < MIN_MASK_SIDE || h < MIN_MASK_SIDE) return false
      pushUndoSnapshot()
      const mask = ensureMaskCanvas()
      const ctx = mask.getContext('2d')
      if (ctx) {
        ctx.save()
        ctx.fillStyle = '#ffffff'
        ctx.beginPath()
        if (active.kind === 'rect') {
          ctx.rect(x0, y0, w, h)
        } else {
          ctx.ellipse(x0 + w / 2, y0 + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2)
        }
        ctx.fill()
        ctx.restore()
      }
      renderOverlay()
      computeMaskPct()
      return true
    },
    [maskW, maskH, pushUndoSnapshot, ensureMaskCanvas, renderOverlay, computeMaskPct],
  )

  const undoMaskStroke = useCallback(() => {
    if (draftShapeRef.current) {
      draftShapeRef.current = null
      setDraftShape(null)
      setDraftDragging(false)
      return
    }
    const mask = maskCanvasRef.current
    if (!mask || !undoStackRef.current.length) return
    const ctx = mask.getContext('2d')
    if (!ctx) return
    const prev = undoStackRef.current.pop()!
    ctx.putImageData(prev, 0, 0)
    setCanUndoStroke(undoStackRef.current.length > 0)
    computeMaskPct()
    renderOverlay()
  }, [computeMaskPct, renderOverlay])

  const clearMask = useCallback(() => {
    draftShapeRef.current = null
    setDraftShape(null)
    setDraftDragging(false)
    const mask = maskCanvasRef.current
    if (!mask) return
    const ctx = mask.getContext('2d')
    if (!ctx) return
    if (maskPct > 0) pushUndoSnapshot()
    ctx.clearRect(0, 0, mask.width, mask.height)
    setMaskPct(0)
    renderOverlay()
  }, [maskPct, pushUndoSnapshot, renderOverlay])

  useEffect(() => {
    if (!open) return
    ensureMaskCanvas()
    renderOverlay()
  }, [open, ensureMaskCanvas, renderOverlay, viewMode, maskOpacity, peekMask])

  renderOverlayRef.current = renderOverlay

  // Keyboard shortcuts inside workspace:
  // Space = pan, \ = peek underlying image, [ / ] = brush size, Enter = commit draft, Ctrl+Z = undo
  useEffect(() => {
    if (!open) {
      setSpaceHeld(false)
      setPeekMask(false)
      setDraftShape(null)
      setDraftDragging(false)
      setHoverPos(null)
      return
    }
    const isInteractiveTarget = (el: EventTarget | null) => {
      if (!(el instanceof HTMLElement)) return false
      return Boolean(
        el.closest('input, textarea, select, button, a, [role="slider"], [role="button"], [contenteditable="true"]'),
      )
    }
    const isEditableTarget = (el: EventTarget | null) => {
      if (!(el instanceof HTMLElement)) return false
      return Boolean(el.closest('input, textarea, select, [contenteditable="true"]'))
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (leaveConfirm) return
      if (e.code === 'Space' && !isInteractiveTarget(e.target)) {
        e.preventDefault()
        setSpaceHeld(true)
        return
      }
      if (e.code === 'Backslash' && !e.ctrlKey && !e.metaKey && !e.altKey && !isEditableTarget(e.target)) {
        e.preventDefault()
        setPeekMask(true)
        return
      }
      if (
        (e.key === '[' || e.key === ']') &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        !running &&
        viewMode !== 'compare' &&
        !isEditableTarget(e.target)
      ) {
        e.preventDefault()
        const delta = (e.shiftKey ? 2 : 6) * (e.key === '[' ? -1 : 1)
        setBrushSize((s) => clamp(Math.round(s + delta), 10, 96))
        return
      }
      if (
        e.key === 'Enter' &&
        draftShapeRef.current &&
        !running &&
        !isInteractiveTarget(e.target)
      ) {
        e.preventDefault()
        commitDraftShape()
        return
      }
      if (
        (e.ctrlKey || e.metaKey) &&
        !e.shiftKey &&
        !e.altKey &&
        e.key.toLowerCase() === 'z' &&
        !running &&
        viewMode !== 'compare' &&
        !isEditableTarget(e.target)
      ) {
        e.preventDefault()
        undoMaskStroke()
      }
    }
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') setSpaceHeld(false)
      if (e.code === 'Backslash') setPeekMask(false)
    }
    const onBlur = () => {
      setSpaceHeld(false)
      setPeekMask(false)
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', onBlur)
    return () => {
      setSpaceHeld(false)
      setPeekMask(false)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
    }
  }, [open, running, viewMode, leaveConfirm, undoMaskStroke, commitDraftShape])

  // Sync UI state when project-level patch runner reports completion for this context
  const handledCompletionTokenRef = useRef(0)
  useEffect(() => {
    if (!completedSignal || completedSignal.token === handledCompletionTokenRef.current) return
    handledCompletionTokenRef.current = completedSignal.token
    let live = true
    void refreshLimits()
      .then((fresh) => {
        if (!live) return
        setLimits(fresh)
        callbacks.current.onVersion(fresh.version, fresh.layers)
      })
      .catch(() => {})
    const mask = maskCanvasRef.current
    if (mask) {
      mask.getContext('2d')?.clearRect(0, 0, mask.width, mask.height)
      undoStackRef.current = []
      setCanUndoStroke(false)
      setMaskPct(0)
      renderOverlayRef.current()
    }
    if (open) {
      setViewMode('compare')
      setWipePct(50)
    }
    return () => {
      live = false
    }
  }, [completedSignal, refreshLimits, open])

  if ((!visible && !running && !open) || (!limits?.available && !limits?.version && !running && !open)) {
    return null
  }

  function normPoint(clientX: number, clientY: number): Pt {
    const rect = frameRef.current?.getBoundingClientRect()
    if (!rect || !rect.width || !rect.height) return [0, 0]
    return [clamp((clientX - rect.left) / rect.width), clamp((clientY - rect.top) / rect.height)]
  }

  function stampBrush(from: Pt, to: Pt, erase: boolean) {
    const mask = ensureMaskCanvas()
    const ctx = mask.getContext('2d')
    if (!ctx) return
    ctx.save()
    ctx.globalCompositeOperation = erase ? 'destination-out' : 'source-over'
    ctx.strokeStyle = '#ffffff'
    ctx.fillStyle = '#ffffff'
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.lineWidth = brushSize
    ctx.beginPath()
    ctx.moveTo(from[0] * maskW, from[1] * maskH)
    ctx.lineTo(to[0] * maskW, to[1] * maskH)
    ctx.stroke()
    ctx.beginPath()
    ctx.arc(to[0] * maskW, to[1] * maskH, brushSize / 2, 0, Math.PI * 2)
    ctx.fill()
    ctx.restore()
    renderOverlay()
  }

  function applyDraftTransform(handle: DraftHandle, origin: NormBox, start: Pt, cur: Pt): NormBox {
    const [ox0, oy0, ox1, oy1] = origin
    if (handle === 'move') {
      const w = ox1 - ox0
      const h = oy1 - oy0
      const nx0 = clamp(ox0 + (cur[0] - start[0]), 0, 1 - w)
      const ny0 = clamp(oy0 + (cur[1] - start[1]), 0, 1 - h)
      return [nx0, ny0, nx0 + w, ny0 + h]
    }
    let x0 = ox0
    let y0 = oy0
    let x1 = ox1
    let y1 = oy1
    if (handle.includes('w')) x0 = cur[0]
    if (handle.includes('e')) x1 = cur[0]
    if (handle.includes('n')) y0 = cur[1]
    if (handle.includes('s')) y1 = cur[1]
    const minW = MIN_MASK_SIDE / maskW
    const minH = MIN_MASK_SIDE / maskH
    const ax0 = clamp(Math.min(x0, x1), 0, 1 - minW)
    const ay0 = clamp(Math.min(y0, y1), 0, 1 - minH)
    const ax1 = clamp(Math.max(x0, x1), ax0 + minW, 1)
    const ay1 = clamp(Math.max(y0, y1), ay0 + minH, 1)
    return [ax0, ay0, ax1, ay1]
  }

  function startDraftEdit(e: PointerEvent<SVGElement>, handle: DraftHandle) {
    if (e.button !== 0 || spaceHeld || running || requesting || viewMode === 'compare') return
    const current = draftShapeRef.current
    if (!current || drawStateRef.current) return
    e.stopPropagation()
    const pt = normPoint(e.clientX, e.clientY)
    drawStateRef.current = {
      pointerId: e.pointerId,
      mode: 'draft_edit',
      start: pt,
      last: pt,
      panOrigin: pan,
      handle,
      originBox: current.box,
    }
    setDraftDragging(true)
    stageRef.current?.setPointerCapture(e.pointerId)
  }

  function onStagePointerDown(e: PointerEvent<HTMLDivElement>) {
    if (drawStateRef.current) return
    const isPan = e.button === 1 || e.button === 2 || spaceHeld
    if (isPan) {
      e.preventDefault()
      drawStateRef.current = {
        pointerId: e.pointerId,
        mode: 'pan',
        start: [e.clientX, e.clientY],
        last: [e.clientX, e.clientY],
        panOrigin: pan,
      }
      e.currentTarget.setPointerCapture(e.pointerId)
      return
    }
    if (e.button !== 0 || running || requesting || viewMode === 'compare') return
    // Auto-commit any pending editable draft shape when starting a new stroke/shape outside it
    if (draftShapeRef.current) {
      commitDraftShape()
    }
    const pt = normPoint(e.clientX, e.clientY)
    if (tool === 'brush' || tool === 'eraser') {
      pushUndoSnapshot()
    }
    drawStateRef.current = {
      pointerId: e.pointerId,
      mode: 'draw',
      start: pt,
      last: pt,
      panOrigin: pan,
    }
    e.currentTarget.setPointerCapture(e.pointerId)
    if (tool === 'brush' || tool === 'eraser') {
      stampBrush(pt, pt, tool === 'eraser')
    } else {
      setDraftDragging(true)
      renderOverlay({ kind: tool, from: pt, to: pt })
    }
  }

  function onStagePointerMove(e: PointerEvent<HTMLDivElement>) {
    const sr = stageRef.current?.getBoundingClientRect()
    if (sr) {
      setHoverPos({ x: e.clientX - sr.left, y: e.clientY - sr.top })
    }
    const st = drawStateRef.current
    if (!st || st.pointerId !== e.pointerId) return
    if (st.mode === 'pan') {
      const dx = e.clientX - st.start[0]
      const dy = e.clientY - st.start[1]
      const maxPanX = Math.max((sr?.width || 400) * 0.55, frameBaseW * zoom * 0.6)
      const maxPanY = Math.max((sr?.height || 300) * 0.55, (frameBaseW / safeAspect) * zoom * 0.6)
      setPan([
        clamp(st.panOrigin[0] + dx, -maxPanX, maxPanX),
        clamp(st.panOrigin[1] + dy, -maxPanY, maxPanY),
      ])
      return
    }
    const pt = normPoint(e.clientX, e.clientY)
    if (st.mode === 'draft_edit' && st.handle && st.originBox && draftShapeRef.current) {
      st.last = pt
      const nextBox = applyDraftTransform(st.handle, st.originBox, st.start, pt)
      setDraftShape({ kind: draftShapeRef.current.kind, box: nextBox })
      return
    }
    if (tool === 'brush' || tool === 'eraser') {
      stampBrush(st.last, pt, tool === 'eraser')
      st.last = pt
    } else {
      st.last = pt
      renderOverlay({ kind: tool, from: st.start, to: pt })
    }
  }

  function onStagePointerUp(e: PointerEvent<HTMLDivElement>, cancelled = false) {
    const st = drawStateRef.current
    if (!st || st.pointerId !== e.pointerId) return
    drawStateRef.current = null
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }
    if (st.mode === 'pan') return
    if (st.mode === 'draft_edit') {
      setDraftDragging(false)
      if (cancelled && st.originBox && draftShapeRef.current) {
        setDraftShape({ kind: draftShapeRef.current.kind, box: st.originBox })
      }
      return
    }
    if (cancelled) {
      setDraftDragging(false)
      if (tool === 'brush' || tool === 'eraser') undoMaskStroke()
      else renderOverlay()
      return
    }
    if (tool === 'rect' || tool === 'ellipse') {
      setDraftDragging(false)
      const x0 = Math.min(st.start[0], st.last[0])
      const y0 = Math.min(st.start[1], st.last[1])
      const x1 = Math.max(st.start[0], st.last[0])
      const y1 = Math.max(st.start[1], st.last[1])
      renderOverlay()
      if ((x1 - x0) * maskW >= MIN_MASK_SIDE && (y1 - y0) * maskH >= MIN_MASK_SIDE) {
        setDraftShape({ kind: tool, box: [x0, y0, x1, y1] })
      }
      return
    }
    computeMaskPct()
  }

  function onWipePointerDown(e: PointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return
    e.stopPropagation()
    wipeCleanupRef.current?.()
    const target = e.currentTarget
    const pointerId = e.pointerId
    target.setPointerCapture(pointerId)
    const update = (cx: number) => {
      const rect = frameRef.current?.getBoundingClientRect()
      if (!rect || !rect.width) return
      setWipePct(Math.round(clamp((cx - rect.left) / rect.width) * 100))
    }
    update(e.clientX)
    const onMove = (ev: globalThis.PointerEvent) => {
      if (ev.pointerId !== pointerId) return
      update(ev.clientX)
    }
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      target.removeEventListener('lostpointercapture', cleanup)
      if (wipeCleanupRef.current === cleanup) wipeCleanupRef.current = null
    }
    const onUp = (ev: globalThis.PointerEvent) => {
      if (ev.pointerId !== pointerId) return
      cleanup()
    }
    wipeCleanupRef.current = cleanup
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
    target.addEventListener('lostpointercapture', cleanup)
  }

  async function act(action: () => Promise<unknown>) {
    if (requesting) return
    setRequesting(true)
    try {
      await action()
    } catch (error) {
      notify(error instanceof Error ? error.message : '补画操作失败')
    } finally {
      setRequesting(false)
    }
  }

  async function submitPatch() {
    if (draftShapeRef.current) {
      commitDraftShape()
    }
    const mask = maskCanvasRef.current
    const metrics = mask ? measureMaskCanvas(mask) : { pixels: 0, width: 0, height: 0, pct: 0 }
    setMaskPct(metrics.pct)
    if (!mask || metrics.pixels <= 0) {
      notify('请先在画布上圈选或涂抹需要补画的区域')
      return
    }
    if (
      metrics.width < MIN_MASK_SIDE ||
      metrics.height < MIN_MASK_SIDE ||
      metrics.pixels < MIN_MASK_PIXELS
    ) {
      notify(`补画选区过小（宽高至少 ${MIN_MASK_SIDE} px 且不少于 ${MIN_MASK_PIXELS} 像素），请适当扩大选区后再试`)
      return
    }
    const encoded = mask.toDataURL('image/png').split(',')[1]
    const next = await mutateProject(path, {
      safe_limit: safeLimit,
      layers: count,
      mask_png_base64: encoded,
      detail_mode: detailMode,
      request_id: crypto.randomUUID(),
      base_job: baseJob,
      split,
      section,
    })
    callbacks.current.onStartTask?.(next as PatchJob)
  }

  async function undoLastPatch() {
    if (!limits?.version) return
    await mutateProject(path + '/undo', {
      version: limits.version,
      base_job: baseJob,
      split,
      section,
    })
    const fresh = await refreshLimits().catch(() => undefined)
    if (fresh) {
      setLimits(fresh)
      callbacks.current.onVersion(fresh.version, fresh.layers)
      if (!fresh.version && viewMode === 'compare') setViewMode('result')
    }
    await callbacks.current.onChanged(fresh ? fresh.version : null)
    notify('已撤销上次局部补画')
  }

  const draftPct = draftShape
    ? ((draftShape.box[2] - draftShape.box[0]) * (draftShape.box[3] - draftShape.box[1]) * (draftShape.kind === 'ellipse' ? Math.PI / 4 : 1)) * 100
    : 0
  const hasSelection = maskPct > 0 || Boolean(draftShape)
  const displayPct = Math.min(100, maskPct + draftPct)
  const showBrushRing =
    (tool === 'brush' || tool === 'eraser') &&
    !spaceHeld &&
    !running &&
    viewMode !== 'compare' &&
    Boolean(hoverPos)
  const brushScreenDiameter = Math.max(6, brushSize * ((frameBaseW * zoom) / maskW))
  const svgUnitPerPx = maskW / Math.max(160, frameBaseW * zoom)
  const canCompare = Boolean(limits?.version && beforeUrl && afterUrl)
  const ready = Boolean(
    hasSelection &&
      limits?.available &&
      Number.isInteger(count) &&
      count >= limits.minimum &&
      count <= limits.maximum,
  )
  const pct = progress?.stage_progress
    ? Math.round((100 * progress.stage_progress.completed) / Math.max(1, progress.stage_progress.total))
    : 0

  const stageImageSrc =
    viewMode === 'reference'
      ? refUrl || currentResultSrc
      : viewMode === 'heatmap'
        ? heatmapUrl || currentResultSrc
        : currentResultSrc

  return (
    <>
      {(limits?.available || running) && (
        <button
          type="button"
          className="btn-secondary"
          disabled={!image || (projectPatchRunning && !running)}
          onClick={() => {
            if (!running && limits) {
              setCount(clamp(300, limits.minimum, limits.maximum))
            }
            setZoom(1)
            setPan([0, 0])
            setViewMode('result')
            setOpen(true)
          }}
        >
          {running ? '补画进度' : '局部精修补画'}
        </button>
      )}
      {limits?.version && (
        <button
          type="button"
          className="btn-secondary"
          disabled={running || projectPatchRunning || requesting}
          onClick={() => void act(undoLastPatch)}
        >
          撤销上次补画
        </button>
      )}

      {open &&
        currentResultSrc &&
        createPortal(
          <section
            ref={workspaceRef}
            role="dialog"
            aria-modal="true"
            aria-label="局部精修工作台"
            className="studio-refine-workspace"
          >
            <header className="studio-refine-topbar">
              <div className="studio-refine-top-left">
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={requesting}
                  onClick={requestExit}
                >
                  ← 返回立绘生成
                </button>
                <strong className="studio-refine-heading">局部精修工作台</strong>
                {typeof limits?.layers === 'number' && (
                  <span className="dot-num section-meta">
                    已用 {limits.layers} / {limits.ceiling ?? safeLimit} 层
                  </span>
                )}
              </div>

              <Seg
                value={viewMode}
                options={[
                  { value: 'result', label: '当前成品' },
                  { value: 'reference', label: '原图对照', disabled: !refUrl },
                  { value: 'heatmap', label: '误差热力图', disabled: !refUrl },
                  { value: 'compare', label: '补画对比', disabled: !canCompare },
                ]}
                onChange={(v) => setViewMode(v as ViewMode)}
              />

              <div className="zoom-ctrl">
                <button
                  type="button"
                  className="zoom-btn"
                  aria-label="缩小"
                  onClick={() => setZoom((z) => clamp(Number((z / 1.25).toFixed(2)), 1, 6))}
                >
                  −
                </button>
                <button
                  type="button"
                  className="zoom-btn dot-num"
                  aria-label="重置缩放与位置"
                  data-tooltip="点击适配画面"
                  onClick={() => {
                    setZoom(1)
                    setPan([0, 0])
                  }}
                >
                  {Math.round(zoom * 100)}%
                </button>
                <button
                  type="button"
                  className="zoom-btn"
                  aria-label="放大"
                  onClick={() => setZoom((z) => clamp(Number((z * 1.25).toFixed(2)), 1, 6))}
                >
                  ＋
                </button>
              </div>
            </header>

            <div className="studio-refine-body">
              <div
                ref={stageRef}
                className={
                  'studio-refine-stage' +
                  (spaceHeld ? ' is-panning' : '') +
                  (viewMode === 'compare' ? ' is-comparing' : '') +
                  (showBrushRing ? ' is-brush-ring' : '')
                }
                onContextMenu={(e) => e.preventDefault()}
                onPointerDown={onStagePointerDown}
                onPointerMove={onStagePointerMove}
                onPointerLeave={() => setHoverPos(null)}
                onPointerUp={(e) => onStagePointerUp(e)}
                onPointerCancel={(e) => onStagePointerUp(e, true)}
                onLostPointerCapture={(e) => onStagePointerUp(e, true)}
              >
                <div
                  ref={frameRef}
                  className="studio-refine-frame"
                  style={
                    {
                      aspectRatio: safeAspect,
                      '--refine-aspect': String(safeAspect),
                      transform: `translate3d(${pan[0]}px, ${pan[1]}px, 0) scale(${zoom})`,
                    } as CSSProperties
                  }
                >
                  {viewMode === 'compare' && canCompare ? (
                    <>
                      <img src={afterUrl} alt="补画后" draggable={false} />
                      {hdMain && (
                        <img
                          src={hdMain.url}
                          alt=""
                          aria-hidden="true"
                          draggable={false}
                          className="studio-refine-hd"
                          style={{
                            left: `${hdMain.x0 * 100}%`,
                            top: `${hdMain.y0 * 100}%`,
                            width: `${(hdMain.x1 - hdMain.x0) * 100}%`,
                            height: `${(hdMain.y1 - hdMain.y0) * 100}%`,
                          }}
                        />
                      )}
                      <div
                        className="studio-refine-before"
                        style={{ clipPath: `inset(0 ${100 - wipePct}% 0 0)` }}
                      >
                        <img src={beforeUrl} alt="补画前" draggable={false} />
                        {hdBefore && (
                          <img
                            src={hdBefore.url}
                            alt=""
                            aria-hidden="true"
                            draggable={false}
                            className="studio-refine-hd"
                            style={{
                              left: `${hdBefore.x0 * 100}%`,
                              top: `${hdBefore.y0 * 100}%`,
                              width: `${(hdBefore.x1 - hdBefore.x0) * 100}%`,
                              height: `${(hdBefore.y1 - hdBefore.y0) * 100}%`,
                            }}
                          />
                        )}
                      </div>
                      <span className="studio-refine-badge is-left">补画前</span>
                      <span className="studio-refine-badge is-right">补画后</span>
                      <div
                        className="studio-refine-wipe"
                        style={{ left: `${wipePct}%` }}
                        role="slider"
                        tabIndex={0}
                        aria-label="补画前后分屏线"
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={wipePct}
                        onPointerDown={onWipePointerDown}
                        onKeyDown={(e) => {
                          if (e.key === 'ArrowLeft') setWipePct((v) => Math.max(0, v - 2))
                          if (e.key === 'ArrowRight') setWipePct((v) => Math.min(100, v + 2))
                        }}
                      >
                        <i />
                      </div>
                    </>
                  ) : (
                    <>
                      <img src={stageImageSrc} alt="精修画布" draggable={false} />
                      {hdMain && viewMode !== 'heatmap' && (
                        <img
                          src={hdMain.url}
                          alt=""
                          aria-hidden="true"
                          draggable={false}
                          className="studio-refine-hd"
                          style={{
                            left: `${hdMain.x0 * 100}%`,
                            top: `${hdMain.y0 * 100}%`,
                            width: `${(hdMain.x1 - hdMain.x0) * 100}%`,
                            height: `${(hdMain.y1 - hdMain.y0) * 100}%`,
                          }}
                        />
                      )}
                      <canvas ref={overlayRef} className="studio-refine-mask" />
                      {draftShape && !running && (() => {
                        const [nx0, ny0, nx1, ny1] = draftShape.box
                        const x0 = nx0 * maskW
                        const y0 = ny0 * maskH
                        const bw = (nx1 - nx0) * maskW
                        const bh = (ny1 - ny0) * maskH
                        const cx = x0 + bw / 2
                        const cy = y0 + bh / 2
                        const handleR = 3.0 * svgUnitPerPx
                        const hitR = 8.5 * svgUnitPerPx
                        const edgeHit = 9.0 * svgUnitPerPx
                        const handleOp = draftDragging ? 0.14 : 0.85
                        const fillOp = peekMask ? 0 : draftDragging ? Math.min(0.14, maskOpacity * 0.35) : Math.min(0.32, maskOpacity * 0.78)
                        const corners: { h: DraftHandle; x: number; y: number; cur: string }[] = [
                          { h: 'nw', x: x0, y: y0, cur: 'nwse-resize' },
                          { h: 'ne', x: x0 + bw, y: y0, cur: 'nesw-resize' },
                          { h: 'sw', x: x0, y: y0 + bh, cur: 'nesw-resize' },
                          { h: 'se', x: x0 + bw, y: y0 + bh, cur: 'nwse-resize' },
                        ]
                        const edges: { h: DraftHandle; x1: number; y1: number; x2: number; y2: number; cur: string }[] = [
                          { h: 'n', x1: x0, y1: y0, x2: x0 + bw, y2: y0, cur: 'ns-resize' },
                          { h: 's', x1: x0, y1: y0 + bh, x2: x0 + bw, y2: y0 + bh, cur: 'ns-resize' },
                          { h: 'w', x1: x0, y1: y0, x2: x0, y2: y0 + bh, cur: 'ew-resize' },
                          { h: 'e', x1: x0 + bw, y1: y0, x2: x0 + bw, y2: y0 + bh, cur: 'ew-resize' },
                        ]
                        return (
                          <svg
                            className="studio-refine-draft-svg"
                            viewBox={`0 0 ${maskW} ${maskH}`}
                            preserveAspectRatio="none"
                          >
                            {draftShape.kind === 'rect' ? (
                              <rect
                                x={x0}
                                y={y0}
                                width={bw}
                                height={bh}
                                fill={`rgba(215, 25, 33, ${fillOp})`}
                                stroke="rgba(255, 70, 78, 0.95)"
                                strokeOpacity={draftDragging ? 0.55 : 0.95}
                                strokeWidth={1.6}
                                strokeDasharray="5 3"
                                vectorEffect="non-scaling-stroke"
                                style={{ cursor: spaceHeld ? 'grab' : 'move' }}
                                onPointerDown={(e) => startDraftEdit(e, 'move')}
                              />
                            ) : (
                              <>
                                <rect
                                  x={x0}
                                  y={y0}
                                  width={bw}
                                  height={bh}
                                  fill="none"
                                  stroke="rgba(255, 255, 255, 0.55)"
                                  strokeOpacity={draftDragging ? 0.2 : 0.55}
                                  strokeWidth={1}
                                  strokeDasharray="3 3"
                                  vectorEffect="non-scaling-stroke"
                                  pointerEvents="none"
                                />
                                <ellipse
                                  cx={cx}
                                  cy={cy}
                                  rx={Math.max(1, bw / 2)}
                                  ry={Math.max(1, bh / 2)}
                                  fill={`rgba(215, 25, 33, ${fillOp})`}
                                  stroke="rgba(255, 70, 78, 0.95)"
                                  strokeOpacity={draftDragging ? 0.55 : 0.95}
                                  strokeWidth={1.6}
                                  strokeDasharray="5 3"
                                  vectorEffect="non-scaling-stroke"
                                  style={{ cursor: spaceHeld ? 'grab' : 'move' }}
                                  onPointerDown={(e) => startDraftEdit(e, 'move')}
                                />
                              </>
                            )}
                            {!spaceHeld && edges.map((ed) => (
                              <line
                                key={ed.h}
                                x1={ed.x1}
                                y1={ed.y1}
                                x2={ed.x2}
                                y2={ed.y2}
                                stroke="transparent"
                                strokeWidth={edgeHit}
                                pointerEvents="stroke"
                                style={{ cursor: ed.cur }}
                                onPointerDown={(e) => startDraftEdit(e, ed.h)}
                              />
                            ))}
                            {!spaceHeld && corners.map((c) => (
                              <g key={c.h}>
                                <circle
                                  cx={c.x}
                                  cy={c.y}
                                  r={handleR}
                                  className="studio-refine-draft-handle"
                                  style={{ opacity: handleOp }}
                                  pointerEvents="none"
                                />
                                <circle
                                  cx={c.x}
                                  cy={c.y}
                                  r={hitR}
                                  fill="transparent"
                                  style={{ cursor: c.cur }}
                                  onPointerDown={(e) => startDraftEdit(e, c.h)}
                                />
                              </g>
                            ))}
                          </svg>
                        )
                      })()}
                    </>
                  )}
                </div>

                {showBrushRing && hoverPos && (
                  <div
                    className={'studio-refine-brush-ring' + (tool === 'eraser' ? ' is-eraser' : '')}
                    style={{
                      left: hoverPos.x,
                      top: hoverPos.y,
                      width: brushScreenDiameter,
                      height: brushScreenDiameter,
                    }}
                    aria-hidden="true"
                  />
                )}

                <div className="studio-refine-stage-tip">
                  {viewMode === 'compare'
                    ? '左右拖动中线对比前后变化 · 滚轮缩放 · 右键/空格平移'
                    : viewMode === 'heatmap'
                      ? (
                        <span className="studio-refine-heat-legend">
                          <span>与原图色差：</span>
                          <i className="is-low" /><span>暗灰＝已贴合</span>
                          <i className="is-mid" /><span>橙黄＝中度偏差</span>
                          <i className="is-high" /><span>亮红＝偏差大，优先圈选补画</span>
                        </span>
                      )
                      : draftShape
                        ? '拖动边缘/角点微调 · Enter 或继续圈下一处落印 · Esc 取消'
                        : '滚轮缩放 · 右键/空格平移 · [ / ] 调笔刷 · Ctrl+Z 撤销'}
                </div>

                <div
                  className="fl-patch-float-bar"
                  role="toolbar"
                  aria-label="局部补画快捷画笔工具栏"
                  onPointerDown={(e) => e.stopPropagation()}
                  onPointerMove={(e) => {
                    e.stopPropagation()
                    if (hoverPos) setHoverPos(null)
                  }}
                  onPointerUp={(e) => e.stopPropagation()}
                  onWheel={(e) => e.stopPropagation()}
                >
                  <div className="fl-patch-float-tools" role="group" aria-label="补画工具">
                    {(
                      [
                        ['ellipse', '椭圆'],
                        ['rect', '矩形'],
                        ['brush', '画笔'],
                        ['eraser', '橡皮'],
                      ] as [Tool, string][]
                    ).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        className={'fl-patch-float-tool' + (tool === id ? ' is-active' : '')}
                        aria-pressed={tool === id}
                        disabled={running || viewMode === 'compare'}
                        onClick={() => {
                          if (draftShapeRef.current) commitDraftShape()
                          setTool(id)
                        }}
                      >
                        <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          {id === 'ellipse' ? (
                            <ellipse cx="8" cy="8" rx="5.5" ry="4.2" />
                          ) : id === 'rect' ? (
                            <rect x="2.5" y="3.5" width="11" height="9" rx="1.5" />
                          ) : id === 'brush' ? (
                            <path d="M11.8 2.4 13.6 4.2 6.8 11 4 12l1-2.8 6.8-6.8ZM3.2 13.4h9.6" />
                          ) : (
                            <path d="M9.6 3.2 13.2 6.8 7.5 12.5H4.2L2.4 10.7 9.6 3.2ZM6.4 6.4l3.6 3.6M8.2 12.5h5.4" />
                          )}
                        </svg>
                        <span>{label}</span>
                      </button>
                    ))}
                  </div>

                  <span className="fl-patch-float-sep" aria-hidden="true" />

                  <div
                    className={
                      'fl-patch-float-brush' +
                      (tool !== 'brush' && tool !== 'eraser' ? ' is-muted' : '')
                    }
                  >
                    <span
                      className="fl-patch-float-dot"
                      aria-hidden="true"
                      style={{
                        width: Math.max(4, Math.min(14, Math.round(brushSize / 7))),
                        height: Math.max(4, Math.min(14, Math.round(brushSize / 7))),
                      }}
                    />
                    <Range
                      className="fl-patch-float-slider"
                      aria-label="画笔大小"
                      min={10}
                      max={96}
                      step={1}
                      value={brushSize}
                      disabled={running || viewMode === 'compare'}
                      onChange={(e) => setBrushSize(Math.round(e.currentTarget.valueAsNumber))}
                    />
                    <span className="fl-patch-float-px dot-num">{brushSize}px</span>
                  </div>

                  <span className="fl-patch-float-sep" aria-hidden="true" />

                  <div className="fl-patch-float-edits">
                    <button
                      type="button"
                      className="fl-patch-float-icon-btn"
                      aria-label={draftShape ? '撤销当前圈' : '撤销笔触'}
                      data-tooltip={draftShape ? '撤销当前圈 (Ctrl+Z)' : '撤销笔触 (Ctrl+Z)'}
                      disabled={running || viewMode === 'compare' || (!canUndoStroke && !draftShape)}
                      onClick={undoMaskStroke}
                    >
                      <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M5.5 4.2 2.5 7.2l3 3" />
                        <path d="M3 7.2h6.8a3.2 3.2 0 1 1 0 6.4H7.2" />
                      </svg>
                    </button>
                    <button
                      type="button"
                      className="fl-patch-float-icon-btn"
                      aria-label="清空选区"
                      data-tooltip="清空选区"
                      disabled={running || viewMode === 'compare' || !hasSelection}
                      onClick={clearMask}
                    >
                      <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M3 4.5h10M6.2 4.5V3.1c0-.3.3-.6.6-.6h2.4c.3 0 .6.3.6.6v1.4M4.5 4.5l.6 8.3c0 .4.4.7.8.7h4.2c.4 0 .8-.3.8-.7l.6-8.3" />
                      </svg>
                    </button>
                  </div>
                </div>
              </div>

              <aside className="panel studio-refine-sidebar">
                <div className="ctrl-card">
                  <div className="section-head">
                    <span className="ctrl-label">选区与红膜</span>
                    <span className="dot-num section-meta">
                      {hasSelection ? `已选 ${displayPct < 0.1 ? '<0.1' : displayPct.toFixed(1)}%` : '未选区'}
                    </span>
                  </div>
                  {draftShape && !running && (
                    <div className="studio-refine-row-2">
                      <button
                        type="button"
                        className="btn-primary"
                        onClick={() => commitDraftShape()}
                      >
                        确认落印 (Enter)
                      </button>
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={() => {
                          setDraftShape(null)
                          setDraftDragging(false)
                        }}
                      >
                        取消当前圈 (Esc)
                      </button>
                    </div>
                  )}
                  <div className="slider-row">
                    <div className="slider-top">
                      <span className="section-meta">遮罩透明度 (按住 \ 瞬隐)</span>
                      <span className="fl-slider-val-wrap">
                        <span className="dot-num section-meta">{Math.round(maskOpacity * 100)}%</span>
                        <SliderReset
                          dirty={Math.abs(maskOpacity - DEFAULT_MASK_OPACITY) > 0.005}
                          disabled={running}
                          label="重置遮罩透明度"
                          onReset={() => updateMaskOpacity(DEFAULT_MASK_OPACITY)}
                        />
                      </span>
                    </div>
                    <Range
                      aria-label="遮罩透明度"
                      min={15}
                      max={85}
                      step={5}
                      value={Math.round(maskOpacity * 100)}
                      disabled={running}
                      onChange={(e) => updateMaskOpacity(e.currentTarget.valueAsNumber / 100)}
                    />
                  </div>
                </div>

                <div className="ctrl-card">
                  <span className="ctrl-label">精修精细度</span>
                  <Seg
                    className="full"
                    value={detailMode}
                    options={[
                      { value: 'standard', label: '标准补画', disabled: running },
                      { value: 'fine', label: '极细五官', disabled: running },
                    ]}
                    onChange={(v) => {
                      if (!running) setDetailMode(v as DetailMode)
                    }}
                  />
                  <span className="section-meta">
                    {detailMode === 'fine'
                      ? '收紧单笔最大尺寸，专攻眼睛、高光、唇线与细小文字。'
                      : '均衡大小笔触尺寸，适合补色、轮廓与中等细节区域。'}
                  </span>
                </div>

                <div className="ctrl-card">
                  <div className="section-head">
                    <span className="ctrl-label">新增层数</span>
                    <span className="dot-num section-meta">可用 {limits?.maximum ?? 0} 层</span>
                  </div>
                  <div className="studio-refine-presets">
                    {[150, 300, 500].map((n) => (
                      <button
                        key={n}
                        type="button"
                        className={'preset-chip' + (count === n ? ' active' : '')}
                        aria-pressed={count === n}
                        disabled={running || requesting || !limits?.available || n < limits.minimum || n > limits.maximum}
                        onClick={() => setCount(n)}
                      >
                        {n}
                      </button>
                    ))}
                    <input
                      className="num-input"
                      aria-label="自定义新增层数"
                      type="number"
                      min={limits?.minimum ?? 5}
                      max={limits?.maximum}
                      step={1}
                      value={count || ''}
                      disabled={running || requesting || !limits?.available}
                      onBlur={() => {
                        if (limits?.available) setCount(clamp(Math.round(count), limits.minimum, limits.maximum))
                      }}
                      onChange={(e) => setCount(e.currentTarget.valueAsNumber || 0)}
                    />
                  </div>
                </div>

                {limits?.version && (
                  <div className="ctrl-card">
                    <div className="section-head">
                      <span className="ctrl-label">补画版本</span>
                      <span className="section-meta">纯追加 · 框外零改动</span>
                    </div>
                    <button
                      type="button"
                      className="btn-secondary"
                      disabled={running || requesting}
                      onClick={() => void act(undoLastPatch)}
                    >
                      撤销上次补画
                    </button>
                  </div>
                )}

                <div className="studio-refine-footer">
                  {running ? (
                    <>
                      <div className="studio-patch-running">
                        <TickProgressBar
                          filledCount={
                            job?.status === 'queued'
                              ? 0
                              : Math.max(1, Math.round((pct / 100) * TICK_GAUGE_COUNT))
                          }
                          scanning={job?.status === 'queued'}
                          live
                          ariaLabel="局部补画进度"
                          ariaValueNow={job?.status === 'queued' ? undefined : pct}
                        />
                        <span role="status" className="dot-num section-meta">
                          {job?.status === 'queued'
                            ? '排队中…'
                            : job?.status === 'stopping'
                              ? '正在取消…'
                              : pct + '%' + (progress?.eta_sec ? ' · 剩余 ' + Math.ceil(progress.eta_sec) + ' 秒' : '')}
                        </span>
                      </div>
                      <button
                        type="button"
                        className="btn-secondary"
                        disabled={requesting || job?.status === 'stopping'}
                        onClick={() =>
                          void act(async () => {
                            const updated = await api<PatchJob>('/jobs/' + jobId + '/cancel', {})
                            callbacks.current.onUpdateTask?.(updated)
                          })
                        }
                      >
                        取消补画
                      </button>
                    </>
                  ) : viewMode === 'compare' ? (
                    <button
                      type="button"
                      className="btn-primary"
                      onClick={() => setViewMode('result')}
                    >
                      返回圈选
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn-primary"
                      disabled={!ready || requesting || projectPatchRunning}
                      onClick={() => void act(submitPatch)}
                    >
                      {!hasSelection
                        ? '请先圈选补画区域'
                        : `开始局部补画 (+${count} 层)`}
                    </button>
                  )}
                </div>
              </aside>
            </div>
            {leaveConfirm && (
              <div
                className="fl-hard-alert-backdrop"
                role="alertdialog"
                aria-modal="true"
                aria-label="退出局部精修确认"
                onClick={() => setLeaveConfirm(null)}
              >
                <div ref={leaveDialogRef} className="fl-hard-alert-card" onClick={(e) => e.stopPropagation()}>
                  <div className="fl-hard-alert-head">
                    <span className="fl-hard-alert-icon" aria-hidden="true">
                      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M12 9v4m0 4h.01M10.3 3.8 2.6 17.2A2 2 0 0 0 4.3 20h15.4a2 2 0 0 0 1.7-2.8L13.7 3.8a2 2 0 0 0-3.4 0Z" />
                      </svg>
                    </span>
                    <strong className="fl-hard-alert-title">
                      {leaveConfirm === 'running' ? '局部补画正在运行中' : '当前有未提交的圈选区域'}
                    </strong>
                  </div>
                  <p className="fl-hard-alert-body">
                    {leaveConfirm === 'running'
                      ? '现在返回立绘生成页后，补画任务仍会在后台继续；你可以随时通过进度栏或「补画进度」回来查看对比。'
                      : '画布上圈选的区域尚未提交补画，返回后本次选区将被清空。'}
                  </p>
                  <div className="fl-hard-alert-actions">
                    <button
                      type="button"
                      className="btn-primary"
                      onClick={() => setLeaveConfirm(null)}
                    >
                      {leaveConfirm === 'running' ? '留在此处查看' : '继续精修'}
                    </button>
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={() => {
                        if (leaveConfirm !== 'running') {
                          const mask = maskCanvasRef.current
                          if (mask) mask.getContext('2d')?.clearRect(0, 0, mask.width, mask.height)
                          undoStackRef.current = []
                          setCanUndoStroke(false)
                          setMaskPct(0)
                          renderOverlay()
                        }
                        setLeaveConfirm(null)
                        setOpen(false)
                      }}
                    >
                      {leaveConfirm === 'running' ? '后台继续并返回' : '放弃选区并返回'}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </section>,
          document.body,
        )}
    </>
  )
}
