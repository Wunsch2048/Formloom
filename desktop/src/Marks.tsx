import { droppedImage, useImageDrop } from './imageDrop'
import { Check, Choice, Info, Range, SelectMenu, SliderReset } from './controls'
import { fileName } from './deliveryPack'
import { validName } from './editorModel'
import { EXPORT_FORMAT_LABELS, saveFormattedBundle, useExportFormat } from './exportFormat'
import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  api,
  bytes,
  importPng,
  pickFile,
  readPickedFile,
} from './api'
import { pageAvailable, useApp } from './store'
import { dispatchLivery3DTransfer } from './livery3d'
import { Seg } from './ui'
import type { Data, DeliveryItem } from './types'
import { PhotoExtract } from './PhotoExtract'
import { choices, useArtImage } from './artTools'
import {
  bitmapAsset,
  mergeMarks,
  posterTiles,
  textAsset,
  type PosterTile,
} from './markMedia'
import { markFailure } from './errorMessages'
import { FailureHelpActions } from './DiagnosticButton'
import { LoadingIndicator, RollingNumber, ThoughtLine, type MicroStatus } from './motion/MicroPrimitives'
import { ShinyText, triggerClickSpark } from './motion/MotionPrimitives'
import { useMarkPlayback } from './useMarkPlayback'
import { markRoutes } from './computeCapabilities'
import { RoboText } from './RoboMaxBadge'
import { TICK_GAUGE_COUNT, TickProgressBar } from './TickProgressBar'
import { useLibraryTarget } from './libraryTargets'
import { useModalFocus } from './useModalFocus'

const modes = choices([
  ['image', '图片直转'],
  ['type', '键盘打字'],
])
const defaultFont = { family: 'Arial', name: '默认字库', custom: false }
type NativeTypePreview = { available: boolean; missing?: string[]; png_base64?: string }
const markStates: Record<string, string> = {
  queued: '排队中', running: '生成中', complete: '生成完成',
  failed: '未生成成品', cancelled: '已中止', interrupted: '已中断', unreachable: '状态失联',
}
function sanitizeText(raw: string): string {
  return raw.replace(/[\x00-\x1F\x7F-\x9F\u2028\u2029]/g, '').trim()
}
function SourceFrame({
  source,
  readback,
  meta,
  scale,
}: {
  source: string
  readback: string
  meta: Data
  scale: number
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    let active = true
    const clearCanvas = () => {
      const c = ref.current
      if (!c) return
      const ctx = c.getContext('2d')
      if (ctx) ctx.clearRect(0, 0, c.width, c.height)
    }
    clearCanvas()
    const a = new Image(),
      b = new Image()
    a.src = source
    b.src = readback
    Promise.all([a.decode(), b.decode()])
      .then(() => {
        if (!active || !ref.current) return
        const [x, y, x1, y1] = meta.source_box || [
          0,
          0,
          a.naturalWidth,
          a.naturalHeight,
        ]
        const factor = scale / Math.max(1, x1 - x, y1 - y),
          [cx, cy] = meta.source_anchor || [(x + x1) / 2, (y + y1) / 2]
        const c = ref.current
        c.width = Math.max(1, b.naturalWidth)
        c.height = Math.max(1, b.naturalHeight)
        const ctx = c.getContext('2d')
        if (!ctx) return
        ctx.clearRect(0, 0, c.width, c.height)
        ctx.drawImage(
          a,
          c.width / 2 - factor * cx,
          c.height / 2 - factor * cy,
          factor * a.naturalWidth,
          factor * a.naturalHeight,
        )
      })
      .catch(() => {
        if (active) clearCanvas()
      })
    return () => {
      active = false
    }
  }, [source, readback, meta.source_box, meta.source_anchor, scale])
  return <canvas ref={ref} role="img" aria-label="同框输入原图" />
}
async function looksLikeComplexPortrait(source: Blob | string): Promise<boolean> {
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
      for (let i = 0; i < data.length; i += 4) {
        const a = data[i + 3]
        if (a < 32) continue
        opaque++
        const r = data[i], g = data[i + 1], b = data[i + 2]
        const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4)
        buckets.set(key, (buckets.get(key) || 0) + 1)
        if (r > 135 && g > 80 && b > 50 && r > g && g > b && r - b > 18 && r - g < 95) {
          skinLike++
        }
      }
      if (opaque < 120) return false
      const minCount = Math.max(3, Math.floor(opaque * 0.0008))
      let significantColors = 0
      for (const c of buckets.values()) {
        if (c >= minCount) significantColors++
      }
      const skinRatio = skinLike / opaque
      return significantColors >= 52 || (significantColors >= 34 && skinRatio >= 0.045)
    } finally {
      bmp.close()
    }
  } catch {
    return false
  }
}

function useProjectState<T>(scope: string, initial: T) {
  const [values, setValues] = useState<Record<string, T>>({})
  const update = (next: T | ((value: T) => T)) => setValues(previous => ({
    ...previous,
    [scope]: typeof next === 'function'
      ? (next as (value: T) => T)(previous[scope] ?? initial)
      : next,
  }))
  return [values[scope] ?? initial, update] as const
}

export function Marks({ queueSelection }: { queueSelection: { id: string; scope: string } | null }) {
  const [exportFormat, setExportFormat] = useExportFormat()
  const app = useApp(),
    {
      caps,
      settings,
      project,
      jobs,
      trackJob,
      items,
      removedItems,
      addItem,
      notify,
      openEditor,
    } = app
  const [mode, setMode] = useState('image'),
    [view, setView] = useState('preview'),
    [route, setRoute] = useState('auto')
  const [stageBg, setStageBg] = useState<'neutral' | 'checker' | 'dark' | 'light'>('neutral')
  const [photoOpen, showPhoto] = useState(false)
  const [portraitWarn, setPortraitWarn] = useState<string | null>(null)
  const portraitWarnRef = useRef<HTMLDivElement>(null)
  useModalFocus(portraitWarnRef, app.page === '04' && !!portraitWarn, () => setPortraitWarn(null))
  const [lowResWarn, setLowResWarn] = useState<{ width: number; height: number } | null>(null)
  const [manualBudget, setBudget] = useState<number | null>(null),
    [budgetDraft, setBudgetDraft] = useState(''),
    [input, setInput] = useState<Data | null>(null),
    [text, setText] = useState(''),
    [font, setFont] = useState(defaultFont)
  const budgetFocused = useRef(false)
  const [selectedId, selectJob] = useState(''),
    [scale, setScale] = useState('320'),
    [busy, setBusy] = useState(false),
    [tileBusy, setTileBusy] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [tiles, setTiles] = useState<PosterTile[]>([]),
    [checked, check] = useState<number[]>([])
  const tileUrls = useRef<PosterTile[]>([]),
    tileTicket = useRef(0),
    inputTicketRef = useRef(0),
    submitTicketRef = useRef(0),
    mountedRef = useRef(true),
    fontRef = useRef<FontFace | null>(null),
    lock = useRef(false)
  const modeRef = useRef(mode)
  modeRef.current = mode
  const scope = project?.id || ''
  const scopeRef = useRef(scope)
  scopeRef.current = scope
  const prevScopeRef = useRef(scope)
  const [chosen, choose] = useProjectState<string[]>(scope, [])
  const [pack, setPack] = useProjectState<DeliveryItem | null>(scope, null)
  const [packName, setPackName] = useState('车标合包')
  useEffect(() => {
    if (prevScopeRef.current === scope) return
    prevScopeRef.current = scope
    inputTicketRef.current += 1
    submitTicketRef.current += 1
    setInput(null)
    clearTiles()
    showPhoto(false)
    setPortraitWarn(null)
    setLowResWarn(null)
    selectJob('')
  }, [scope])
  useEffect(() => {
    if (queueSelection && queueSelection.scope === scope) {
      inputTicketRef.current += 1
      clearTiles()
      selectJob(queueSelection.id)
      setView('preview')
      showPhoto(false)
      setPortraitWarn(null)
      setLowResWarn(null)
    }
  }, [queueSelection, scope])
  const relevant = jobs.filter(
    (j) => j.kind === 'mark' && (j.row.uiProject || '') === scope,
  )
  const selected = relevant.find((j) => j.id === selectedId)
  const row = selected?.row,
    deliver = row?.package_status === 'exported' && !!selected
  const canLivery3D = pageAvailable('livery3d', settings)
  function sendMarkToLivery3D() {
    if (!deliver || !selected) return
    if (!pageAvailable('livery3d', settings)) {
      notify('当前工作区模式未开启「涂装编辑器」，请在「设置」中开启后再使用')
      return
    }
    const label = String(row?.uiLabel || row?.label || '车标 ' + selected.id.slice(0, 6)).trim()
    window.dispatchEvent(new CustomEvent('formloom:clear-tooltip'))
    dispatchLivery3DTransfer({
      kind: 'insert_vinyl',
      vinylSource: { kind: 'module_c', job: selected.id },
      vinylName: label || '车标成品',
    })
    app.go('livery3d')
  }
  const { visibleMark } = app
  useEffect(() => {
    visibleMark.current = app.page === '04' ? selected?.id ?? '' : ''
    return () => { visibleMark.current = '' }
  }, [visibleMark, app.page, selected?.id])
  useEffect(() => {
    if (app.page !== '04') {
      showPhoto(false)
    }
  }, [app.page])
  const range = caps?.module_c?.budget
  const routes = markRoutes(caps)
  useEffect(() => {
    if (routes.options.some((o) => o.value === route && !o.disabled)) return
    if (route !== 'auto') setRoute('auto')
  }, [route, routes.gpu, routes.options[2]?.disabled])
  // The sealed service returns [min, max]. Newer capability documents name the endpoints.
  const min = Array.isArray(range) ? range[0] : range?.min
  const max = Array.isArray(range) ? range[1] : range?.max
  const validRange = Number.isInteger(min) && Number.isInteger(max) && min > 0 && max >= min
  const available = caps?.module_c?.available === true && validRange && routes.imageWorkerAvailable
  const clamp = (n: number) => Math.min(max, Math.max(min, Math.round(n)))
  const budget = manualBudget === null || !validRange ? null : clamp(manualBudget)
  const declaredDefault = range?.default ?? caps?.module_c?.budget_default
  const defaultValue = Number.isInteger(declaredDefault) && validRange ? clamp(declaredDefault) : undefined
  const budgetLabel = budget ?? defaultValue ?? '自适应'
  const typed = sanitizeText(text)
  const checkNativeText = app.page === '04' && mode === 'type' && !font.custom &&
    caps?.module_c?.native_text === true && !!typed
  const [nativePreview, setNativePreview] = useState<{
    text: string; value: NativeTypePreview | null
  }>()
  const currentNative = checkNativeText && nativePreview?.text === typed ? nativePreview : undefined
  // Game glyphs do not use the image worker. Only an affirmative check for this text can bypass it.
  const nativeReady = !tiles.length && currentNative?.value?.available === true
  const canGenerate = nativeReady || (available && routes.options.some(o => o.value === route && !o.disabled))
  const nativeInput = nativeReady && currentNative?.value?.png_base64
    ? 'data:image/png;base64,' + currentNative.value.png_base64 : undefined
  useEffect(() => {
    setNativePreview(undefined)
    if (!checkNativeText) return
    let active = true
    const timer = window.setTimeout(() => {
      void api<NativeTypePreview>('/module-c/native-text/preview', { text: typed }).then(value => {
        if (active) setNativePreview({ text: typed, value })
      }).catch(() => {
        if (active) setNativePreview({ text: typed, value: null })
      })
    }, 140)
    return () => { active = false; window.clearTimeout(timer) }
  }, [checkNativeText, typed, scope])
  const requestKey = JSON.stringify([
    scope, mode, mode === 'image' ? input?.asset_id : [typed, font.family], route, budget,
  ])
  const currentMarkRequest = useRef(requestKey)
  currentMarkRequest.current = requestKey
  const hasInput = tiles.length ? checked.length > 0 : mode === 'type' ? !!typed : !!input
  const activeRequest = !tiles.length && relevant.find(({ row: job }) => {
    if (job.status !== 'queued' && job.status !== 'running') return false
    if (job.uiMarkRequest) return job.uiMarkRequest === requestKey
    return mode === 'image' && !!input && job.asset_id === input.asset_id &&
      job.routing?.requested === route && (budget === null
        ? job.budget_selection?.source === 'adaptive'
        : job.budget_selection?.source === 'requested' && job.budget === budget)
  })
  const busyState = activeRequest ? activeRequest.row.status :
    !hasInput && (row?.status === 'queued' || row?.status === 'running') ? row.status : ''
  useEffect(() => {
    if(validRange && manualBudget !== null && manualBudget !== budget)setBudget(budget)
  }, [validRange, manualBudget, budget])
  useEffect(() => {
    if (budgetFocused.current) {
      const trimmed = budgetDraft.trim()
      if (budget === null && !trimmed) return
      const parsed = Number(trimmed)
      if (budget !== null && trimmed !== '' && Number.isInteger(parsed) && parsed === budget) return
    }
    setBudgetDraft(budget === null ? '' : String(budget))
  }, [budget])
  const commitBudget = () => {
    budgetFocused.current = false
    const raw = budgetDraft.trim()
    if (!raw) {
      setBudget(null)
      setBudgetDraft('')
      return
    }
    const n = Number(raw)
    if (validRange && Number.isFinite(n)) {
      const next = clamp(n)
      setBudget(next)
      setBudgetDraft(String(next))
    } else {
      setBudgetDraft(budget === null ? '' : String(budget))
    }
  }
  const [dismissedCandidateIds, setDismissedCandidateIds] = useProjectState<string[]>(scope, [])
  const filtered = items.filter(
    (i) =>
      i.kind === 'mark' &&
      (i.project || '') === scope &&
      !removedItems.has(i.id) &&
      !dismissedCandidateIds.includes(i.id),
  )
  const [stagedCandidates, setStagedCandidates] = useProjectState<DeliveryItem[]>(scope, [])
  const candidateList = useMemo(() => {
    const map = new Map<string, DeliveryItem>()
    for (const item of stagedCandidates) {
      if (!removedItems.has(item.id) && !dismissedCandidateIds.includes(item.id)) {
        map.set(item.id, item)
      }
    }
    for (const item of filtered) map.set(item.id, item)
    return Array.from(map.values())
  }, [stagedCandidates, filtered, removedItems, dismissedCandidateIds])
  const ultraActive = Boolean(settings.ultraLayers && caps?.ultra_layers?.supported)
  const effectiveSafeLimit = ultraActive ? 3000 : settings.safeLimit
  const packLimit = Math.min(3000, effectiveSafeLimit || 3000)
  const packed = candidateList.filter((i) => chosen.includes(i.id))
  const total = packed.reduce((n, i) => n + i.layers, 0)
  const currentCandidateId = selected ? 'mark-' + selected.id : ''
  const isCurrentCandidate = Boolean(
    currentCandidateId && candidateList.some((c) => c.id === currentCandidateId) && chosen.includes(currentCandidateId),
  )
  function toggleCurrentCandidate() {
    if (!deliver || !selected || !row?.result) return
    const id = 'mark-' + selected.id
    if (isCurrentCandidate) {
      choose((prev) => prev.filter((v) => v !== id))
      setStagedCandidates((prev) => prev.filter((v) => v.id !== id))
      setDismissedCandidateIds((prev) => (prev.includes(id) ? prev : [...prev, id]))
      notify('已从候选合并列表移出')
      return
    }
    const candidate: DeliveryItem = {
      id,
      kind: 'mark',
      label: String(row.uiLabel || row.label || '车标 ' + selected.id.slice(0, 6)),
      layers: Number(row.result.layers || 0),
      project: scope,
      source: { kind: 'module_c', job: selected.id },
      download: row.export_url || '/module-c/jobs/' + selected.id + '/bundle.zip',
      preview: '/module-c/jobs/' + selected.id + '/readback-320.png',
      meta: { version: row.editor_revision ?? 0, needsReview: row.quality?.status === 'needs_review' },
    }
    setDismissedCandidateIds((prev) => prev.filter((v) => v !== id))
    setStagedCandidates((prev) => [candidate, ...prev.filter((v) => v.id !== id)])
    addItem(candidate, true)
    choose((prev) => (prev.includes(id) ? prev : [...prev, id]))
    notify(`已加入候选列表（${candidate.label} · ${candidate.layers} 层）`)
  }
  const archive = useLibraryTarget(app.page === '04', scope)
  const archiveAccount = archive.target?.account
  const archiveKey = deliver && archiveAccount
    ? [archiveAccount, selected.id, row?.editor_revision ?? 0].join('/') : ''
  const archiveRequests = useRef(new Set<string>())
  const [receipts, setReceipts] = useState<Record<string, { existing?: boolean; error?: string }>>({})
  const receipt = receipts[archiveKey]
  const [archiveAttempt, retryArchive] = useState(0)
  const exportedJobs = useMemo(
    () => relevant.filter((j) => j.row.package_status === 'exported' && j.row.result),
    [relevant],
  )
  useEffect(() => {
    if (!archiveAccount || !exportedJobs.length) return
    for (const job of exportedJobs) {
      const key = [archiveAccount, job.id, job.row.editor_revision ?? 0].join('/')
      if (archiveRequests.current.has(key)) continue
      archiveRequests.current.add(key)
      const label = String(job.row.uiLabel || job.row.label || '车标 ' + job.id.slice(0, 6)).slice(0, 160)
      void api<{ existing?: boolean }>('/vinyl-library/save-mark-job', {
        job_id: job.id,
        name: label,
        account: archiveAccount,
      }).then(res => {
        setReceipts(all => ({ ...all, [key]: { existing: !!res.existing } }))
      }).catch(error => {
        setReceipts(all => ({ ...all, [key]: { error: String(error.message || error) } }))
      })
    }
  }, [archiveAccount, exportedJobs, archiveAttempt])
  function saveCurrentToLibrary() {
    if (!deliver || !selected || !row?.result) return
    if (!archiveAccount) {
      notify('请先选择目标贴图库')
      return
    }
    const key = [archiveAccount, selected.id, row.editor_revision ?? 0].join('/')
    archiveRequests.current.delete(key)
    setReceipts(all => { const next = { ...all }; delete next[key]; return next })
    retryArchive(n => n + 1)
  }
  const stageArt = selected ? selected.row.uiRevision : mode === 'image' ? input?.id : undefined
  const orig = useArtImage(
    row?.result?.native_font && selected
      ? '/module-c/jobs/' + selected.id + '/versions/0/flat.png'
      : stageArt
        ? '/artwork/' + stageArt + '/image'
        : deliver && selected
          ? '/module-c/jobs/' + selected.id + '/versions/0/flat.png'
          : undefined,
  )
  const result = useArtImage(
    deliver
      ? '/module-c/jobs/' + selected.id + '/readback-' + scale + '.png'
      : undefined,
    row?.editor_revision || 0,
  )
  const [docHidden, setDocHidden] = useState(() => (typeof document !== 'undefined' ? document.hidden : false))
  useEffect(() => {
    const onVisibility = () => setDocHidden(document.hidden)
    document.addEventListener('visibilitychange', onVisibility)
    return () => document.removeEventListener('visibilitychange', onVisibility)
  }, [])
  const marksActive = app.page === '04' && !docHidden
  const playback = useMarkPlayback({
    jobId: selected?.id,
    status: row?.status,
    progress: row?.progress,
    deliver,
    revision: Number(row?.editor_revision || 0),
    active: marksActive,
  })
  const [stageZoom, setStageZoom] = useState(1)
  const [stagePan, setStagePan] = useState<[number, number]>([0, 0])
  const [stageDragging, setStageDragging] = useState(false)
  const stageRef = useRef<HTMLDivElement>(null)
  const stageZoomRef = useRef(1)
  stageZoomRef.current = stageZoom
  const viewRef = useRef(view)
  viewRef.current = view
  const stageDragRef = useRef<{ x: number; y: number; px: number; py: number } | null>(null)
  const stagePanRafRef = useRef(0)
  const stagePanPendingRef = useRef<[number, number] | null>(null)
  const stageCanZoomRef = useRef(false)
  stageCanZoomRef.current = !tiles.length && Boolean(deliver || orig || nativeInput || playback.liveUrl)
  const [elapsedSec, setElapsedSec] = useState(0)
  const elapsedStartRef = useRef<{ key: string; start: number } | null>(null)
  function clampStagePan(pan: [number, number], zoom: number): [number, number] {
    if (zoom <= 1.01) return [0, 0]
    const rect = stageRef.current?.getBoundingClientRect()
    const halfW = rect ? (viewRef.current === 'split' ? rect.width / 2 : rect.width) : 320
    const halfH = rect ? rect.height : 240
    const maxX = Math.max(40, (halfW * (zoom - 1)) / 2 + halfW * 0.15)
    const maxY = Math.max(40, (halfH * (zoom - 1)) / 2 + halfH * 0.15)
    return [
      Math.min(maxX, Math.max(-maxX, pan[0])),
      Math.min(maxY, Math.max(-maxY, pan[1])),
    ]
  }
  function resetStageView() {
    cancelAnimationFrame(stagePanRafRef.current)
    stagePanRafRef.current = 0
    stagePanPendingRef.current = null
    stageDragRef.current = null
    setStageDragging(false)
    stageZoomRef.current = 1
    setStageZoom(1)
    setStagePan([0, 0])
  }
  useEffect(() => {
    resetStageView()
  }, [selected?.id, input?.id, mode, view])
  useEffect(() => {
    if (tiles.length) return
    const el = stageRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      if (!stageCanZoomRef.current) return
      e.preventDefault()
      const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15
      const prev = stageZoomRef.current
      const next = Math.min(6, Math.max(1, Number((prev * factor).toFixed(3))))
      if (next <= 1.01) {
        stageZoomRef.current = 1
        setStageZoom(1)
        setStagePan([0, 0])
        return
      }
      const ratio = next / prev
      stageZoomRef.current = next
      setStageZoom(next)
      setStagePan((p) => clampStagePan([p[0] * ratio, p[1] * ratio], next))
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [tiles.length > 0])
  useEffect(() => {
    if (!playback.running) {
      elapsedStartRef.current = null
      setElapsedSec(0)
      return
    }
    const taskKey = selected?.id || ''
    if (!elapsedStartRef.current || elapsedStartRef.current.key !== taskKey) {
      elapsedStartRef.current = { key: taskKey, start: Date.now() }
    }
    if (!marksActive) return
    const start = elapsedStartRef.current.start
    setElapsedSec(Math.floor((Date.now() - start) / 1000))
    const id = window.setInterval(() => {
      setElapsedSec(Math.floor((Date.now() - start) / 1000))
    }, 1000)
    return () => window.clearInterval(id)
  }, [playback.running, selected?.id, marksActive])
  function onStagePointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if (stageZoom <= 1 || e.button !== 0) return
    if ((e.target as HTMLElement)?.closest('button')) return
    e.currentTarget.setPointerCapture(e.pointerId)
    stageDragRef.current = { x: e.clientX, y: e.clientY, px: stagePan[0], py: stagePan[1] }
    setStageDragging(true)
  }
  function onStagePointerMove(e: React.PointerEvent<HTMLDivElement>) {
    const drag = stageDragRef.current
    if (!drag) return
    stagePanPendingRef.current = clampStagePan(
      [drag.px + (e.clientX - drag.x), drag.py + (e.clientY - drag.y)],
      stageZoomRef.current,
    )
    if (!stagePanRafRef.current) {
      stagePanRafRef.current = requestAnimationFrame(() => {
        stagePanRafRef.current = 0
        const next = stagePanPendingRef.current
        stagePanPendingRef.current = null
        if (next) setStagePan(clampStagePan(next, stageZoomRef.current))
      })
    }
  }
  function onStagePointerUp(e: React.PointerEvent<HTMLDivElement>) {
    if (!stageDragRef.current) return
    const pending = stagePanPendingRef.current
    cancelAnimationFrame(stagePanRafRef.current)
    stagePanRafRef.current = 0
    stagePanPendingRef.current = null
    if (e.type === 'pointerup' && pending) {
      setStagePan(clampStagePan(pending, stageZoomRef.current))
    }
    stageDragRef.current = null
    setStageDragging(false)
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }
  }
  function handleMarkViewChange(nextView: string) {
    if (nextView === 'split' && deliver && (!playback.atEnd || playback.playing)) {
      playback.snapToEnd()
    }
    setView(nextView)
  }
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      cancelAnimationFrame(stagePanRafRef.current)
      stagePanRafRef.current = 0
      stagePanPendingRef.current = null
      for (const t of tileUrls.current) URL.revokeObjectURL(t.url)
      tileUrls.current = []
      if (fontRef.current) document.fonts.delete(fontRef.current)
    }
  }, [])
  function clearTiles() {
    tileTicket.current += 1
    tileUrls.current.forEach((t) => URL.revokeObjectURL(t.url))
    tileUrls.current = []
    setTiles([])
    check([])
  }
  async function work(fn: () => Promise<void>) {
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
  async function getImage(dropped?: File, opts?: { forPoster?: boolean }): Promise<Data | null> {
    const ticket = ++inputTicketRef.current
    const reqScope = scopeRef.current
    const startMode = modeRef.current
    const stillActive = () =>
      mountedRef.current &&
      scopeRef.current === reqScope &&
      inputTicketRef.current === ticket &&
      (Boolean(dropped) || Boolean(opts?.forPoster) || modeRef.current === startMode)
    const path = dropped?.name || await pickFile('image')
    if (!path || !stillActive()) return null
    const a = dropped ? await droppedImage(dropped) : await bitmapAsset(path)
    if (!stillActive()) return null
    const photo = caps?.module_c?.photo_input
      ? await api('/module-c/input', { asset_id: a.asset_id })
      : null
    if (!stillActive()) return null
    const fit = photo?.fit_asset_id || a.asset_id
    const r = await api('/assets/' + fit + '/prepare', {})
    if (!stillActive()) return null
    const next = {
      ...r,
      asset_id: fit,
      photo,
      originalRevision: r,
      label: path.split(/[\\/]/).pop() || '新图标',
    }
    clearTiles()
    if (dropped) setMode('image')
    setInput(next)
    selectJob('')
    setLowResWarn(null)
    let isPortrait = false
    const isSvg = path.toLowerCase().endsWith('.svg')
    if (!isSvg) {
      const oriented = Array.isArray(photo?.oriented_size) && photo.oriented_size.length >= 2
        ? [Number(photo.oriented_size[0]), Number(photo.oriented_size[1])]
        : null
      if (oriented && Number.isFinite(oriented[0]) && Number.isFinite(oriented[1]) && oriented[0] > 0 && oriented[1] > 0) {
        if (Math.min(oriented[0], oriented[1]) < 260 || Math.max(oriented[0], oriented[1]) < 600) {
          setLowResWarn({ width: oriented[0], height: oriented[1] })
        }
        isPortrait = await looksLikeComplexPortrait(dropped ?? ('/assets/' + fit + '/image'))
      } else {
        try {
          const blob = dropped ?? new Blob([await bytes('/assets/' + fit + '/image')])
          if (!stillActive()) return null
          try {
            const bmp = await createImageBitmap(blob)
            try {
              if (stillActive() && (Math.min(bmp.width, bmp.height) < 260 || Math.max(bmp.width, bmp.height) < 600)) {
                setLowResWarn({ width: bmp.width, height: bmp.height })
              }
            } finally {
              bmp.close()
            }
          } catch {}
          if (!stillActive()) return null
          isPortrait = await looksLikeComplexPortrait(blob)
        } catch {
          if (!stillActive()) return null
          isPortrait = await looksLikeComplexPortrait('/assets/' + fit + '/image')
        }
      }
    }
    if (!stillActive()) return null
    if (isPortrait) {
      showPhoto(false)
      setPortraitWarn(next.label)
      if (opts?.forPoster) return null
    } else {
      showPhoto(
        !opts?.forPoster &&
        (Boolean(dropped) || modeRef.current === 'image') &&
        photo?.suggested === 'extract' &&
        !isSvg,
      )
    }
    return next
  }
  function useOriginal() {
    if (input?.asset_id !== input?.photo?.fit_asset_id) {
      clearTiles()
      selectJob('')
    }
    setInput(value => value?.photo
      ? { ...value, ...value.originalRevision, asset_id: value.photo.fit_asset_id }
      : value)
    showPhoto(false)
  }
  async function useDerived(asset: string) {
    const reqScope = scopeRef.current
    const ticket = inputTicketRef.current
    const source = input?.photo?.source_asset_id
    const revision = await api('/assets/' + asset + '/prepare', {})
    if (!mountedRef.current || scopeRef.current !== reqScope || inputTicketRef.current !== ticket || modeRef.current !== 'image') return
    setInput(value => value && value.photo?.source_asset_id === source
      ? { ...value, ...revision, asset_id: asset }
      : value)
    clearTiles()
    selectJob('')
    showPhoto(false)
  }
  async function importFont() {
    const path = await pickFile('font')
    if (!path || !mountedRef.current) return
    if (!/\.(ttf|otf)$/i.test(path)) throw Error('请选择 TTF 或 OTF 字体')
    const raw = await readPickedFile(path)
    if (!mountedRef.current) return
    const family = 'FormloomUser' + crypto.randomUUID()
    const picked = await new FontFace(family, new Uint8Array(raw).buffer).load()
    if (!mountedRef.current) return
    document.fonts.add(picked)
    if (fontRef.current) document.fonts.delete(fontRef.current)
    fontRef.current = picked
    setFont({ family, name: path.split(/[\\/]/).pop() || '自定义字体', custom: true })
    selectJob('')
  }
  function resetFont() {
    if (fontRef.current) document.fonts.delete(fontRef.current)
    fontRef.current = null
    setFont(defaultFont)
    selectJob('')
  }
  async function specimen() {
    const reqScope = scopeRef.current
    const r = mode === 'image' && input ? input : await getImage(undefined, { forPoster: true })
    if (!r || !mountedRef.current || scopeRef.current !== reqScope) return
    clearTiles()
    const ticket = tileTicket.current
    setTileBusy(true)
    try {
      const blocks = await posterTiles(r.id, r.asset_id)
      if (!mountedRef.current || scopeRef.current !== reqScope || tileTicket.current !== ticket) {
        blocks.forEach((t) => URL.revokeObjectURL(t.url))
        return
      }
      tileUrls.current = blocks
      setTiles(blocks)
      check(blocks.length === 1 ? [0] : [])
    } finally {
      if (mountedRef.current) setTileBusy(false)
    }
  }
  async function submit(
    a: string,
    label: string,
    revision: string,
    single = true,
    targetScope = scope,
    reqKey = requestKey,
  ) {
    const cleanLabel = label.slice(0, 160)
    const row = await api('/module-c/jobs', {
      asset_id: a,
      label: cleanLabel,
      route: routes.requireRoute(route),
      ...(budget === null ? {} : { budget }),
    })
    showSubmitted(row, cleanLabel, revision, single, targetScope, reqKey)
  }
  function showSubmitted(
    row: Data,
    label: string,
    revision?: string,
    single = true,
    targetScope = scope,
    reqKey = requestKey,
  ) {
    const cleanLabel = label.slice(0, 160)
    trackJob('mark', {
      ...row,
      uiLabel: cleanLabel,
      uiProject: targetScope,
      uiRevision: revision,
      ...(single ? { uiMarkRequest: reqKey } : {}),
    }, true)
    if (mountedRef.current && scopeRef.current === targetScope && (!single || currentMarkRequest.current === reqKey)) {
      selectJob(row.id)
    }
  }
  async function generate() {
    if (!canGenerate || photoOpen || activeRequest) return
    const reqScope = scopeRef.current
    const reqMode = modeRef.current
    const reqKey = requestKey
    const sTicket = ++submitTicketRef.current
    const stillSameSingle = () =>
      mountedRef.current &&
      scopeRef.current === reqScope &&
      modeRef.current === reqMode &&
      submitTicketRef.current === sTicket &&
      currentMarkRequest.current === reqKey
    if (tiles.length) {
      if (!checked.length) throw Error('请选择海报中的字块')
      const ticket = tileTicket.current
      const pending = checked
        .slice()
        .map((i) => ({ index: i, tile: tiles[i] }))
        .filter((entry): entry is { index: number; tile: PosterTile } => Boolean(entry.tile))
      const baseLabel = input?.label || '海报'
      for (const { index: i, tile } of pending) {
        if (!mountedRef.current || scopeRef.current !== reqScope || tileTicket.current !== ticket) return
        const buf = new Uint8Array(await tile.blob.arrayBuffer())
        if (!mountedRef.current || scopeRef.current !== reqScope || tileTicket.current !== ticket) return
        const asset = await importPng(buf)
        if (!mountedRef.current || scopeRef.current !== reqScope || tileTicket.current !== ticket) return
        const r = await api('/assets/' + asset.asset_id + '/prepare', {})
        if (!mountedRef.current || scopeRef.current !== reqScope || tileTicket.current !== ticket) return
        await submit(
          asset.asset_id,
          baseLabel + ' · ' + (i + 1),
          r.id,
          false,
          reqScope,
          reqKey,
        )
        if (!mountedRef.current || scopeRef.current !== reqScope || tileTicket.current !== ticket) return
        check((old) => old.filter((v) => v !== i))
      }
      if (mountedRef.current && scopeRef.current === reqScope && tileTicket.current === ticket) clearTiles()
    } else if (mode === 'type') {
      if (checkNativeText) {
        let preview: NativeTypePreview | null = currentNative?.value ?? null
        if (!preview) {
          try {
            preview = await api<NativeTypePreview>('/module-c/native-text/preview', { text: typed })
          } catch {
            preview = null
          }
        }
        if (!stillSameSingle()) return
        setNativePreview({ text: typed, value: preview })
        if (preview?.available === true) {
          const nativeJob = await api('/module-c/native-text/jobs', {
            text: typed,
          })
          showSubmitted(nativeJob, typed, undefined, true, reqScope, reqKey)
          return
        }
      }
      if (!available) return
      const asset = await textAsset(typed, font.family)
      if (!stillSameSingle()) return
      const r = await api('/assets/' + asset.asset_id + '/prepare', {})
      if (!stillSameSingle()) return
      await submit(asset.asset_id, typed, r.id, true, reqScope, reqKey)
    } else if (input) {
      if (!stillSameSingle()) return
      await submit(input.asset_id, input.label, input.id, true, reqScope, reqKey)
    }
  }
  async function combine(exportImmediately = false) {
    if (total > packLimit) throw Error(`合并后共 ${total} 层，超过单组 ${packLimit} 层上限`)
    const cleanPackName = packName.trim()
    if (!validName(cleanPackName)) throw Error('合包名称须为 1–11 个字符')
    const r = await mergeMarks(packed, packLimit, cleanPackName)
    const item: DeliveryItem = {
      id: 'pack-' + r.document,
      label: cleanPackName,
      kind: 'pack',
      layers: r.count,
      project: scope,
      download: r.url,
      meta: { document: r.document, revision: r.revision },
    }
    addItem(item)
    setPack(item)
    if (exportImmediately && item.download) {
      const saved = await saveFormattedBundle(fileName(cleanPackName), await bytes(item.download), exportFormat)
      if (saved.path) app.notify(`已合并导出 ${packed.length} 个图标 · ${r.count} 层（${saved.filename}）`)
    } else {
      notify(`已合并 ${packed.length} 个图标（${r.count} 层）并加入导出列表`)
    }
  }
  async function previewItem(item: DeliveryItem) {
    const id = item.source?.job
    if (!id) return
    const reqScope = scopeRef.current
    const ticket = ++inputTicketRef.current
    if (!relevant.some(j => j.id === id)) {
      const saved = await api('/module-c/jobs/' + encodeURIComponent(id))
      if (!mountedRef.current || scopeRef.current !== reqScope || inputTicketRef.current !== ticket) return
      trackJob('mark', { ...saved, uiLabel: item.label, uiProject: reqScope })
    }
    clearTiles()
    setView('preview')
    selectJob(id)
  }
  const statusLabel = row?.pollIssue || (row ? (playback.running ? playback.stageLabel : markStates[row.status] || '等待任务状态') : '')
  const noPackage =
    row?.status === 'failed' ||
    row?.status === 'cancelled' ||
    row?.status === 'interrupted' ||
    row?.status === 'unreachable'
  const failedName = row?.uiLabel || row?.label
  const stageState = noPackage && failedName ? failedName + ' · ' + statusLabel :
    noPackage ? statusLabel : deliver ? '正在读取成品' : statusLabel
  const badgeLabel = deliver ? `已完成 · 实际 ${row?.result?.layers} 层`
    : playback.running
      ? [
          Number.isFinite(row?.budget) ? `预算 ${row?.budget} 层` : '',
          playback.stepPct != null ? `${playback.stepPct}%` : '',
        ].filter(Boolean).join(' · ') || '生成中'
    : row ? [statusLabel, Number.isFinite(row.budget) ? `预算 ${row.budget} 层` : ''].filter(Boolean).join(' · ')
    : budgetLabel === '自适应' ? '自适应预算' : '预算 ' + budgetLabel + ' 层'
  const drop = useImageDrop(
    app.page === '04' && !photoOpen,
    file => work(async () => { await getImage(file) }),
    name => notify(`不支持的图片格式：${name}（支持 PNG / JPG / WEBP / SVG）`),
  )
  return (
    <div className={'m04-shell fl-file-drop' + drop.className} {...drop.events}>
      <div className="panel m04-toolbar">
        <Seg
          value={mode}
          options={modes}
          onChange={(v) => {
            inputTicketRef.current += 1
            submitTicketRef.current += 1
            setMode(v)
            showPhoto(false)
            clearTiles()
            selectJob('')
          }}
          label="车标字标输入方式"
        />
        {mode === 'image' && (
          <div className="fl-inline">
            <button
              type="button"
              className="btn-secondary"
              disabled={busy}
              data-tooltip="支持 PNG / JPG / WEBP / SVG"
              onClick={() => work(async () => { await getImage() })}
            >
              导入图片
            </button>
            {input && (
              <button
                type="button"
                className="btn-secondary"
                disabled={busy}
                onClick={() => {
                  inputTicketRef.current += 1
                  submitTicketRef.current += 1
                  setInput(null)
                  clearTiles()
                  selectJob('')
                  showPhoto(false)
                  setPortraitWarn(null)
                  setLowResWarn(null)
                  notify('已移除导入图片')
                }}
              >
                移除图片
              </button>
            )}
            {input?.photo && mode === 'image' && (
              <button type="button" className="btn-secondary" disabled={busy} onClick={() => showPhoto(true)}>
                框选提标
              </button>
            )}
          </div>
        )}
        <button className="btn-secondary fl-toolbar-end" type="button" disabled={photoOpen}
          onClick={() => {
            if (!app.go('library')) {
              notify('当前工作区模式未启用「贴图库」，可在设置中切换工作区模式')
            }
          }}>前往贴图库</button>
      </div>
        <div className="m04-sub active">
          <div className="m04-studio-grid">
            <div className="panel stage-panel">
              <div className="stage-toolbar">
                <Seg
                  value={view}
                  options={choices([
                    ['preview', deliver ? '成品预览' : selected ? '生成状态' : '输入预览'],
                    ['split', '分屏对比'],
                  ])}
                  onChange={handleMarkViewChange}
                />
                <div className="fl-inline">
                  <span className="badge" role="status">{badgeLabel}</span>
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={!deliver}
                    onClick={() =>
                      openEditor({ kind: 'module_c', job: selected!.id })
                    }
                  >
                    进入编辑
                  </button>
                  {canLivery3D && deliver && (
                    <button
                      type="button"
                      className="btn-secondary"
                      disabled={busy}
                      onClick={sendMarkToLivery3D}
                    >
                      送入 3D 涂装
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn-primary"
                    data-tooltip={!canGenerate && !routes.imageWorkerAvailable ? routes.help : undefined}
                    disabled={
                      busy || photoOpen || !!activeRequest ||
                      !canGenerate || !hasInput
                    }
                    onClick={(e) => {
                      triggerClickSpark(e)
                      void work(async () => {
                        setSubmitting(true)
                        try { await generate() } finally { setSubmitting(false) }
                      })
                    }}
                  >
                    <span className="rec-dot" />
                    {submitting || busyState ? (
                      <ShinyText>
                        {submitting ? '正在提交…' : busyState === 'queued' ? '排队中…' : '生成中…'}
                      </ShinyText>
                    ) : row?.status === 'failed' && row.uiMarkRequest === requestKey ? '重新生成' : '开始生成'}
                  </button>
                </div>
              </div>
              {tiles.length ? (
                <div role="group" aria-label="海报字块" className="fl-tiles">
                  {tiles.map((t, i) => (
                    <button
                      type="button"
                      key={i}
                      className={
                        'art-slot ' + (checked.includes(i) ? 'active' : '')
                      }
                      aria-pressed={checked.includes(i)}
                      aria-label={'字块 ' + (i + 1)}
                      onClick={() =>
                        check((a) =>
                          a.includes(i) ? a.filter((n) => n !== i) : [...a, i],
                        )
                      }
                    >
                      <img src={t.url} alt={'字块 ' + (i + 1)} />
                      <small className="dot-num">{i + 1}</small>
                    </button>
                  ))}
                </div>
              ) : tileBusy ? (
                <div className="logo-stage fl-logo-stage" data-stage-bg={stageBg} role="status">
                  <div className="fl-stage-half">
                    <LoadingIndicator label="正在拆解海报字块…" size={18} />
                  </div>
                </div>
              ) : (
                <div
                  ref={stageRef}
                  data-stage-bg={stageBg}
                  className={
                    'logo-stage fl-logo-stage' +
                    (view === 'split' ? ' fl-mark-split' : '') +
                    (stageZoom > 1 ? ' is-zoomed' : '') +
                    (stageDragging ? ' is-dragging' : '')
                  }
                  style={{
                    ['--mark-zoom' as string]: stageZoom,
                    ['--mark-pan-x' as string]: `${stagePan[0]}px`,
                    ['--mark-pan-y' as string]: `${stagePan[1]}px`,
                  }}
                  onPointerDown={onStagePointerDown}
                  onPointerMove={onStagePointerMove}
                  onPointerUp={onStagePointerUp}
                  onPointerCancel={onStagePointerUp}
                  onLostPointerCapture={onStagePointerUp}
                  onDoubleClick={() => { if (stageZoom > 1) resetStageView() }}
                >
                  {stageZoom > 1 && (
                    <div className="fl-mark-zoom-pill">
                      <span className="dot-num">{Math.round(stageZoom * 100)}%</span>
                      <button type="button" onClick={resetStageView}>重置</button>
                    </div>
                  )}
                  <div
                    className="fl-mark-bg-swatches"
                    role="radiogroup"
                    aria-label="画布底色"
                    onPointerDown={(e) => e.stopPropagation()}
                    onDoubleClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      role="radio"
                      aria-checked={stageBg === 'checker'}
                      className={'fl-mark-bg-dot is-checker' + (stageBg === 'checker' ? ' active' : '')}
                      data-tooltip="棋盘格透明底"
                      aria-label="棋盘格透明底"
                      onClick={() => setStageBg('checker')}
                    />
                    <button
                      type="button"
                      role="radio"
                      aria-checked={stageBg === 'dark'}
                      className={'fl-mark-bg-dot is-dark' + (stageBg === 'dark' ? ' active' : '')}
                      data-tooltip="深色底（排查浅色毛边）"
                      aria-label="深色底"
                      onClick={() => setStageBg('dark')}
                    />
                    <button
                      type="button"
                      role="radio"
                      aria-checked={stageBg === 'light'}
                      className={'fl-mark-bg-dot is-light' + (stageBg === 'light' ? ' active' : '')}
                      data-tooltip="浅色底（排查深色残留）"
                      aria-label="浅色底"
                      onClick={() => setStageBg('light')}
                    />
                    <button
                      type="button"
                      role="radio"
                      aria-checked={stageBg === 'neutral'}
                      className={'fl-mark-bg-dot is-neutral' + (stageBg === 'neutral' ? ' active' : '')}
                      data-tooltip="中灰底（默认中性灰）"
                      aria-label="中灰底"
                      onClick={() => setStageBg('neutral')}
                    />
                  </div>
                  {view === 'split' && (
                    <div className="fl-stage-half">
                      {orig && result && row?.result ? (
                        <SourceFrame
                          source={orig}
                          readback={result}
                          meta={row.result}
                          scale={+scale}
                        />
                      ) : orig ? (
                        <img src={orig} alt="输入原图" />
                      ) : !selected && nativeInput ? (
                        <img src={nativeInput} alt="游戏原生字形预览" />
                      ) : !selected && checkNativeText && !currentNative ? (
                        <span className="fl-mark-stage-status">
                          <LoadingIndicator label="正在排版游戏字形…" size={16} inline />
                        </span>
                      ) : !selected && mode === 'type' && typed ? (
                        <span style={{ fontFamily: font.family }} className="fl-type-preview">
                          {text}
                        </span>
                      ) : (
                        <span className="fl-mark-stage-status">
                          {selected ? '原图暂不可用' : '尚未输入'}
                        </span>
                      )}
                      <small>原图</small>
                    </div>
                  )}
                  <div className="fl-stage-half">
                    {deliver && result ? (
                      <img
                        src={view === 'preview' && playback.showingPrefix && playback.frameUrl ? playback.frameUrl : result}
                        alt={
                          view === 'preview' && playback.showingPrefix && playback.currentLayers != null
                            ? `第 ${playback.currentLayers} 层图层回放`
                            : scale + 'px 成品预览'
                        }
                      />
                    ) : selected && playback.running && playback.liveUrl ? (
                      <img src={playback.liveUrl} alt="实时生成预览" className="fl-mark-live-img" />
                    ) : selected && playback.running ? (
                      <div className="fl-mark-live-underlay" role="status">
                        {orig ? (
                          <img src={orig} alt="输入原图" className="fl-mark-underlay-art" />
                        ) : (row?.uiLabel || row?.label) ? (
                          <span className="fl-type-preview fl-mark-underlay-art">
                            {row?.uiLabel || row?.label}
                          </span>
                        ) : null}
                        <div className="fl-mark-live-pill">
                          <LoadingIndicator />
                          <span>{playback.stageLabel}</span>
                          {playback.stepPct != null && (
                            <span className="dot-num fl-mark-live-pill-meta">
                              <RollingNumber value={playback.stepPct} />%
                            </span>
                          )}
                        </div>
                      </div>
                    ) : deliver ? (
                      <span className="fl-mark-stage-status">
                        <LoadingIndicator label="正在读取成品…" size={16} inline />
                      </span>
                    ) : selected ? (
                      <span className="fl-mark-stage-status">{stageState}</span>
                    ) : view === 'split' ? (
                      <span className="fl-mark-stage-status">尚未生成</span>
                    ) : orig && mode === 'image' ? (
                      <img src={orig} alt="输入原图" />
                    ) : nativeInput ? (
                      <img src={nativeInput} alt="游戏原生字形预览" />
                    ) : checkNativeText && !currentNative ? (
                      <span className="fl-mark-stage-status">
                        <LoadingIndicator label="正在排版游戏字形…" size={16} inline />
                      </span>
                    ) : mode === 'type' && typed ? (
                      <span
                        style={{ fontFamily: font.family }}
                        className="fl-type-preview"
                      >
                        {text}
                      </span>
                    ) : (
                      <button
                        type="button"
                        className="btn-secondary"
                        disabled={busy}
                        onClick={() =>
                          mode === 'type'
                            ? document.getElementById('fl-type')?.focus()
                            : work(async () => {
                                await getImage()
                              })
                        }
                      >
                        {mode === 'image'
                            ? '导入图片'
                            : '输入字标'}
                      </button>
                    )}
                    {(deliver || (selected && playback.running && playback.liveUrl) || (!selected && (orig || text || view === 'split'))) && (
                      <small>
                        {deliver
                          ? (view === 'preview' && playback.showingPrefix && playback.currentLayers != null
                              ? `图层回放 · 第 ${playback.currentLayers} / ${playback.totalLayers ?? row?.result?.layers ?? ''} 层${playback.loadingFrame && playback.targetLayers != null ? `（正在加载第 ${playback.targetLayers} 层…）` : ''}`
                              : `成品预览${view === 'preview' && playback.loadingFrame && playback.targetLayers != null ? `（正在加载第 ${playback.targetLayers} 层…）` : ''}`)
                          : selected && playback.running && playback.liveUrl
                            ? [
                                playback.stageLabel,
                                playback.stepPct != null ? `${playback.step}/${playback.totalSteps} 步` : '',
                                playback.activeLayers != null ? `当前 ${playback.activeLayers} 层` : '',
                              ].filter(Boolean).join(' · ')
                            : view === 'split'
                              ? '成品'
                              : mode === 'type'
                                ? '输入文字 · 尚未生成'
                                : '输入原图 · 尚未生成'}
                      </small>
                    )}
                  </div>
                </div>
              )}
              {!tiles.length && (playback.running || (deliver && playback.frames.length > 1)) && (
                <div className="fl-mark-playback-bar">
                  {playback.running ? (() => {
                    const dotPos =
                      playback.stepPct != null
                        ? Math.max(1, Math.min(TICK_GAUGE_COUNT, Math.ceil((playback.stepPct / 100) * TICK_GAUGE_COUNT)))
                        : 0
                    return (
                      <>
                        <span className="studio-live-indicator" aria-hidden="true"><i /></span>
                        <div className="fl-mark-progress-wrap">
                          <div className="studio-replay-meta">
                            <span className="studio-replay-label">
                              <span>Mark 2.1 · {playback.stageCode === 'queued' ? '队列就绪' : '实时过程'}</span>
                              {playback.route && <span className="fl-mark-route-tag">{playback.route.toUpperCase()}</span>}
                            </span>
                            <span className="dot-num">
                              {playback.stepPct != null ? (
                                <>
                                  <RollingNumber value={playback.stepPct} />% · {playback.step}/{playback.totalSteps} 步
                                </>
                              ) : playback.activeLayers != null ? (
                                <>活动 <RollingNumber value={playback.activeLayers} /> 层</>
                              ) : (
                                playback.stageCode === 'queued' ? '等待调度' : '引擎运行中'
                              )}
                            </span>
                          </div>
                          <TickProgressBar
                            filledCount={dotPos}
                            scanning={playback.stepPct == null}
                            live
                            ariaLabel="图标生成进度"
                            ariaValueNow={playback.stepPct ?? undefined}
                          />
                        </div>
                      </>
                    )
                  })() : (() => {
                    const replayPos = Math.max(
                      1,
                      Math.min(
                        TICK_GAUGE_COUNT,
                        Math.round(((playback.index + 1) / Math.max(1, playback.frames.length)) * TICK_GAUGE_COUNT),
                      ),
                    )
                    return (
                      <>
                        <button
                          type="button"
                          className={'play-btn' + (playback.playing ? ' is-playing' : '')}
                          aria-label={playback.playing ? '暂停图层回放' : '播放图层堆叠回放'}
                          onClick={() => {
                            if (view !== 'preview') setView('preview')
                            playback.togglePlay()
                          }}
                        >
                          <svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor" aria-hidden="true">
                            <path d={playback.playing ? 'M7 5.5h3.8v13H7zm6.2 0H17v13h-3.8z' : 'M8.8 5.2v13.6L19.4 12z'} />
                          </svg>
                        </button>
                        <div className="fl-mark-progress-wrap">
                          <div className="studio-replay-meta">
                            <span className="studio-replay-label">
                              <span>{playback.playing ? '正在逐层绘制' : playback.atEnd ? '图层堆叠回放' : '图层堆叠透视'}</span>
                              {playback.frameError && (
                                <span className="section-meta fl-warn">{playback.frameError}</span>
                              )}
                              {!playback.atEnd && !playback.playing && (
                                <button
                                  type="button"
                                  className="studio-replay-reset"
                                  onClick={playback.snapToEnd}
                                >
                                  回到成品
                                </button>
                              )}
                            </span>
                            <span className="dot-num">
                              <RollingNumber value={playback.currentLayers ?? playback.totalLayers ?? 0} /> / {playback.totalLayers ?? row?.result?.layers ?? 0} 层
                              {playback.loadingFrame && playback.targetLayers != null ? ` · 加载第 ${playback.targetLayers} 层…` : ''}
                            </span>
                          </div>
                          <TickProgressBar
                            filledCount={replayPos}
                            scrub={{
                              min: 0,
                              max: Math.max(1, playback.frames.length - 1),
                              value: playback.index,
                              ariaLabel: '图标图层回放进度',
                              onChange: (nextVal) => {
                                if (view !== 'preview') setView('preview')
                                playback.seek(nextVal)
                              },
                            }}
                          />
                        </div>
                      </>
                    )
                  })()}
                </div>
              )}
              {mode === 'type' && (
                <div className="fl-inline fl-type-field">
                  <input
                    id="fl-type"
                    className="text-input"
                    aria-label="字标文字"
                    maxLength={160}
                    value={text}
                    placeholder="输入主标题或赛车番号"
                    onChange={(e) => {
                      setText(e.target.value)
                      selectJob('')
                    }}
                  />
                  <span
                    className="section-meta"
                    data-tooltip={font.custom ? font.name : undefined}
                  >{font.custom ? font.name :
                    currentNative?.value?.available === false ? (available ? '游戏字库缺字 · 自动转图形生成' : '游戏字库缺字 · 图形生成不可用') :
                      caps?.module_c?.native_text === true ? '游戏字形 · Arial' : font.name}</span>
                </div>
              )}
              {tiles.length > 0 && (
                <div className="fl-inline">
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() =>
                      check(
                        checked.length === tiles.length
                          ? []
                          : tiles.map((_, i) => i),
                      )
                    }
                  >
                    {checked.length === tiles.length ? '取消全选' : '全选'}
                  </button>
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() =>
                      check((prev) => tiles.map((_, i) => i).filter((i) => !prev.includes(i)))
                    }
                  >
                    反选
                  </button>
                  <span className="section-meta">
                    {checked.length} / {tiles.length}
                  </span>
                  <button type="button" className="btn-secondary" onClick={clearTiles}>
                    返回
                  </button>
                </div>
              )}
              {deliver && (() => {
                const archiveStatusTone = receipt?.error || archive.error
                  ? 'is-error'
                  : receipt
                    ? 'is-ok'
                    : archiveAccount
                      ? 'is-pending'
                      : 'is-ok'
                return (
                <div className="fl-readback-controls">
                  <div className="fl-readback-group fl-readback-left">
                    <span role="status" className={'fl-generated-status ' + archiveStatusTone} data-tooltip={archive.target?.label}>
                      <i aria-hidden="true"/>{receipt?.error || archive.error ? '未能入库' : receipt
                        ? receipt.existing ? '贴图库已有相同图组' : '已自动存入贴图库'
                        : archiveAccount ? '正在入库' : '图标已生成'}
                    </span>
                    <Seg
                      value={scale}
                      options={choices([
                        ['96', '96px'],
                        ['320', '320px'],
                      ])}
                      onChange={setScale}
                    />
                    {row?.quality?.status === 'rejected' && (
                      <span className="section-meta fl-warn">画质未通过</span>
                    )}
                  </div>
                  <div className="fl-readback-group fl-readback-right">
                    <SelectMenu aria-label="导出文件格式" value={exportFormat} disabled={busy} onValueChange={setExportFormat}>
                      <Choice value="json">{EXPORT_FORMAT_LABELS.json.menu}</Choice>
                      <Choice value="fp_json">{EXPORT_FORMAT_LABELS.fp_json.menu}</Choice>
                      <Choice value="svg">{EXPORT_FORMAT_LABELS.svg.menu}</Choice>
                      <Choice value="zip">{EXPORT_FORMAT_LABELS.zip.menu}</Choice>
                    </SelectMenu>
                    <button
                      type="button"
                      className={isCurrentCandidate ? 'btn-primary' : 'btn-secondary'}
                      disabled={busy}
                      onClick={toggleCurrentCandidate}
                      data-tooltip="将当前生成的图标暂存到右侧候选列表，便于多次生成后合并导出（上限 3000 层）"
                    >
                      {isCurrentCandidate ? '✓ 已在候选列表' : '+ 加入候选列表'}
                    </button>
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={(e) => {
                        triggerClickSpark(e)
                        void work(async () => {
                          const baseLabel = (row?.uiLabel || row?.label || '').trim()
                          const saved = await saveFormattedBundle(
                            fileName(baseLabel || ('Formloom-' + selected!.id.slice(0, 6))),
                            await bytes(row!.export_url || ('/module-c/jobs/' + selected!.id + '/bundle.zip')),
                            exportFormat,
                          )
                          if (saved.path) app.notify('已导出 ' + saved.filename)
                        })
                      }}
                    >
                      {EXPORT_FORMAT_LABELS[exportFormat].button}
                    </button>
                  </div>
                </div>
                )
              })()}
              {deliver && row?.quality?.status === 'needs_review' && (
                <p role="status" className="section-meta fl-warn">
                  {row.quality.note || '建议放大检查预览，必要时进入编辑器微调。'}
                </p>
              )}
              {row?.status === 'failed' && (() => {
                const retryReqKey = row.uiMarkRequest || JSON.stringify([
                  scope,
                  'retry',
                  row.asset_id,
                  row.routing?.requested || 'auto',
                  row.budget_selection?.source === 'requested' ? row.budget : null,
                ])
                const retryInFlight = relevant.some(
                  (j) =>
                    (j.row.status === 'queued' || j.row.status === 'running') &&
                    j.row.uiMarkRequest === retryReqKey,
                )
                return (
                <div role="alert" className="fl-mark-alert">
                  <span className="fl-mark-alert-copy">
                    <strong>{row.uiLabel || row.label || '此项'}</strong> · {markFailure(row.error)}
                  </span>
                  {row.asset_id && <button type="button" className="btn-secondary btn-compact" disabled={busy || !available || retryInFlight}
                    data-tooltip="沿用此项上次的层数和执行方式"
                    onClick={() => work(async () => {
                      const reqScope = scopeRef.current
                      const sTicket = ++submitTicketRef.current
                      const retryLabel = String(row.uiLabel || row.label || '此项').slice(0, 160)
                      const next = await api('/module-c/jobs', {
                        asset_id: row.asset_id,
                        label: retryLabel,
                        route: routes.requireRoute(row.routing?.requested || 'auto'),
                        ...(row.budget_selection?.source === 'requested' ? { budget: row.budget } : {}),
                      })
                      trackJob('mark', {
                        ...next,
                        uiLabel: retryLabel,
                        uiRevision: row.uiRevision,
                        uiProject: reqScope,
                        uiMarkRequest: retryReqKey,
                      }, true)
                      if (mountedRef.current && scopeRef.current === reqScope && submitTicketRef.current === sTicket) {
                        selectJob(next.id)
                      }
                    })}>仅重试此项</button>}
                  <FailureHelpActions page="04" compact />
                </div>
                )
              })()}
            </div>
            <aside className="panel inspector">
              <div className="fl-mark-settings">
              {(() => {
                const standbyLabel = routes.gpuAvailable
                  ? '已就绪'
                  : routes.imageWorkerAvailable
                    ? 'CPU 就绪'
                    : '暂不可用'
                const standbyCode = routes.gpuAvailable
                  ? (routes.gpu === 'vulkan' ? 'Vulkan H2' : 'CUDA')
                  : 'CPU'
                const standbyTip = routes.gpuAvailable && routes.deviceName
                  ? `Mark 2.1 · ${standbyCode} · ${routes.deviceName}`
                  : routes.help

                if (!(selected && (playback.running || deliver || noPackage))) {
                  return (
                    <div
                      className="rb-thought-line is-standby"
                      role="status"
                      data-tooltip={standbyTip}
                    >
                      <div className="rb-thought-head">
                        <span className="rb-thought-spark" aria-hidden="true">✦</span>
                        <span className="rb-thought-prefix">
                          <span className="rb-thought-robo">
                            <RoboText text="MARK 2.1" height={10} accent label="Mark 2.1" />
                          </span>
                        </span>
                        <span className={`rb-thought-standby-status${!routes.imageWorkerAvailable ? ' is-warn' : ''}`}>
                          <span className="rb-thought-dot" aria-hidden="true" />
                          <span>{standbyLabel}</span>
                        </span>
                      </div>
                    </div>
                  )
                }
                if (deliver && row?.result?.origin === 'native_text') {
                  return <ThoughtLine
                    prefix={
                      <span className="rb-thought-robo">
                        <RoboText text="MARK 2.1" height={10} accent label="Mark 2.1" />
                      </span>
                    }
                    title="· 游戏字形已完成排版与检查"
                    steps={[
                      { label: 'Arial 游戏字形排版', detail: `${row.result.glyph_count} 个可见字形`, status: 'complete' },
                      { label: '成品质量检查', detail: `已完成 · ${row.result.layers} 层`, status: 'complete' },
                    ]}
                  />
                }
                const st = playback.stageCode || row?.status || ''
                const inPrepare = playback.running && (st === 'queued' || st === 'prepare')
                const inVerify = playback.running && (st === 'package' || st === 'verify')
                const inSolve = playback.running && !inPrepare && !inVerify
                const solveDetail = inSolve
                  ? (playback.stepPct != null
                      ? `${playback.stepPct}% · ${playback.step}/${playback.totalSteps}`
                      : playback.activeLayers != null
                        ? `当前 ${playback.activeLayers} 层`
                        : playback.stageLabel || undefined)
                  : undefined
                // Completed jobs clear progress.route. Read the recorded decision, even for jobs
                // created under a different engine profile or jobs that failed mid-flight.
                const routing = (deliver || noPackage) ? row?.routing ?? row?.result?.routing : undefined
                const actual = (deliver || noPackage) ? routing?.selected : playback.route
                const routeTag = actual === 'vulkan' ? 'Vulkan' : actual === 'cuda' ? 'CUDA' : actual === 'cpu' ? 'CPU' : undefined
                const reason = deliver && typeof routing?.reason === 'string' ? routing.reason.trim() : ''
                const errCode = String(row?.error?.code ?? '').toLowerCase()
                const isInterrupted =
                  row?.status === 'interrupted' ||
                  row?.status === 'cancelled' ||
                  row?.status === 'unreachable' ||
                  errCode === 'engine_disconnected' ||
                  errCode === 'interrupted'
                const isRuntimeBroken = errCode === 'engine_runtime_corrupted'
                const isVerifyFail =
                  errCode === 'visible_needle' ||
                  errCode === 'no_structure_preserving_package' ||
                  errCode === 'no_verified_package' ||
                  errCode === 'native_quality_check_failed'
                const isPrepareFail =
                  errCode === 'source_changed' ||
                  errCode === 'invalid_budget' ||
                  /invalid.*(budget|capacity)|(budget|capacity).*invalid/.test(errCode) ||
                  isRuntimeBroken
                const haltedBeforeSolve = noPackage && (isPrepareFail || (isInterrupted && !row?.started_at))
                const steps: { label: string; detail?: string; status: MicroStatus }[] = [
                  {
                    label: '素材准备与分配',
                    detail: playback.running && st === 'prepare'
                      ? '整理画布'
                      : haltedBeforeSolve
                        ? (isRuntimeBroken ? '运行组件异常' : isInterrupted ? '已中断' : '未通过')
                        : routeTag,
                    status: deliver || inSolve || inVerify
                      ? 'complete'
                      : inPrepare
                        ? 'running'
                        : noPackage
                          ? (haltedBeforeSolve ? 'error' : 'complete')
                          : 'idle',
                  },
                  {
                    label: 'Mark 2.1 图形生成',
                    detail: solveDetail || (noPackage && !haltedBeforeSolve && !isVerifyFail
                      ? (isInterrupted ? '引擎已中断' : '生成未完成')
                      : undefined),
                    status: deliver || inVerify
                      ? 'complete'
                      : inSolve
                        ? 'running'
                        : noPackage
                          ? (haltedBeforeSolve ? 'idle' : isVerifyFail ? 'complete' : 'error')
                          : 'idle',
                  },
                  {
                    label: '成品质量检查',
                    detail: deliver
                      ? `已完成 · ${row?.result?.layers ?? playback.totalLayers ?? ''} 层`
                      : inVerify
                        ? playback.stageLabel
                        : noPackage
                          ? (isVerifyFail ? '未通过' : '未执行')
                          : undefined,
                    status: deliver
                      ? 'complete'
                      : inVerify
                        ? 'running'
                        : noPackage
                          ? (isVerifyFail ? 'error' : 'idle')
                          : 'idle',
                  },
                ]
                const elapsedLabel = playback.running
                  ? (elapsedSec >= 60 ? `${Math.floor(elapsedSec / 60)}m ${elapsedSec % 60}s` : `${elapsedSec}s`)
                  : undefined
                return (
                  <>
                    <ThoughtLine
                      key={selected.id}
                      prefix={
                        <span className="rb-thought-robo">
                          <RoboText text="MARK 2.1" height={10} accent label="Mark 2.1" />
                        </span>
                      }
                      title={
                        playback.running
                          ? `· ${playback.stageLabel}`
                          : deliver
                            ? routeTag ? `· ${routeTag} 已完成` : '· 已完成生成与检查'
                            : `· ${statusLabel}`
                      }
                      duration={elapsedLabel}
                      running={playback.running}
                      defaultOpen={playback.running}
                      steps={steps}
                    />
                    {reason && <span className="section-meta" data-tooltip={reason}>{reason}</span>}
                  </>
                )
              })()}
              {deliver && (
                <div className="ctrl-card">
                  {archive.accounts.length > 1 ? <>
                    <span className="ctrl-label">选择后自动存入「车标字标」</span>
                    <SelectMenu aria-label="车标字标保存位置" value={archiveAccount || ''}
                      disabled={!!archiveKey && !receipt} onValueChange={archive.select}>
                      <Choice value="" disabled>请选择贴图库</Choice>
                      {archive.accounts.map(item => <Choice key={item.account} value={item.account}>{item.label}</Choice>)}
                    </SelectMenu>
                  </> : archive.target && <span className="section-meta">贴图库 / {archive.target.label} / 车标字标</span>}
                  {(archive.error || receipt?.error) ? <>
                    <span role="alert" className="section-meta fl-warn">{archive.error || receipt?.error}</span>
                    <button type="button" className="btn-secondary" onClick={() => {
                      if (archive.error) { archive.retry(); return }
                      saveCurrentToLibrary()
                    }}>重试入库</button>
                  </> : (!receipt && archiveAccount) ? (
                    <button type="button" className="btn-secondary btn-compact" onClick={saveCurrentToLibrary}>
                      存入贴图库
                    </button>
                  ) : null}
                </div>
              )}
              {mode === 'image' && lowResWarn && (
                <div className="ctrl-card" role="status">
                  <strong className="ctrl-label">原图分辨率偏低（{lowResWarn.width} × {lowResWarn.height}）</strong>
                  <span className="section-meta">
                    含细小文字时边缘容易锯齿或失真。建议优先使用高清大图 / SVG，或用「键盘打字」模式单独生成小字后合包。
                  </span>
                </div>
              )}
              <div className="ctrl-card fl-mark-source-actions">
                {mode === 'type' && (
                  <>
                    <div className="fl-mark-font-actions">
                      <button
                        type="button"
                        className="btn-secondary"
                        disabled={busy}
                        onClick={() => work(importFont)}
                      >
                        {font.custom ? '更换字体' : '导入字体 (.ttf/.otf)'}
                      </button>
                      {font.custom && (
                        <button
                          type="button"
                          className="btn-secondary"
                          disabled={busy}
                          onClick={resetFont}
                        >
                          恢复游戏字形
                        </button>
                      )}
                    </div>
                    <div className="divider" />
                  </>
                )}
                <div className="fl-mark-poster">
                  <span className="ctrl-label fl-help-label">海报拆字 <Info text="导入含文字的图片后，按识别到的字块分别预览和生成。" /></span>
                  <button type="button" className="btn-secondary"
                    disabled={busy} onClick={() => work(specimen)}>选图拆字</button>
                </div>
              </div>
              {!nativeReady && <div className="ctrl-card">
                <span className="ctrl-label fl-help-label">计算方式 <Info text={routes.help} /></span>
                <Seg
                  className="full"
                  value={route}
                  options={routes.options}
                  onChange={setRoute}
                />
              </div>}
              {!nativeReady && <div className="ctrl-card">
                <div className="slider-row">
                  <div className="slider-top">
                    <span className="fl-help-label">
                      <label className="ctrl-label" htmlFor="module-c-budget">层数上限</label>
                      <Info text="限制导出图组的实际游戏层数。恢复推荐后，由引擎按当前图像估计预算。" />
                    </span>
                    <div className="fl-budget-value">
                      {validRange ? (
                        <input
                          className="num-input"
                          type="number"
                          aria-label="图标层数上限数值"
                          min={min}
                          max={max}
                          disabled={!available}
                          placeholder={String(defaultValue ?? max)}
                          value={budgetDraft}
                          onFocus={() => { budgetFocused.current = true }}
                          onChange={(e) => {
                            const raw = e.currentTarget.value
                            setBudgetDraft(raw)
                            const trimmed = raw.trim()
                            if (!trimmed) { setBudget(null); return }
                            const n = Number(trimmed)
                            if (Number.isInteger(n) && n >= min && n <= max) setBudget(n)
                          }}
                          onBlur={commitBudget}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault()
                              e.currentTarget.blur()
                            }
                          }}
                        />
                      ) : (
                        <output className="slider-val" htmlFor="module-c-budget">—</output>
                      )}
                      <SliderReset
                        dirty={budget !== null}
                        disabled={budget === null}
                        label="恢复推荐层数"
                        onReset={() => setBudget(null)}
                      />
                    </div>
                  </div>
                  <Range id="module-c-budget"  aria-label="图标层数上限"
                    min={validRange ? min : 0} max={validRange ? max : 0}
                    disabled={!available} value={validRange ? budget ?? defaultValue ?? max : 0}
                    onChange={(e) => setBudget(clamp(+e.target.value))} />
                </div>

              </div>}
              </div>
              <div className="ctrl-card fl-pack">
                <div className="ctrl-head">
                  <span className="ctrl-label">候选合并列表</span>
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    {candidateList.length > 0 && (
                      <>
                        <button
                          type="button"
                          className="btn-secondary btn-mini"
                          disabled={busy}
                          onClick={() => {
                            const allIds = candidateList.map((c) => c.id)
                            choose(allIds.every((id) => chosen.includes(id)) ? [] : allIds)
                          }}
                        >
                          {candidateList.every((c) => chosen.includes(c.id)) ? '取消全选' : '全选'}
                        </button>
                        <button
                          type="button"
                          className="btn-secondary btn-mini"
                          disabled={busy}
                          onClick={() => {
                            const allIds = candidateList.map((c) => c.id)
                            choose((prev) => allIds.filter((id) => !prev.includes(id)))
                          }}
                        >
                          反选
                        </button>
                      </>
                    )}
                    {(candidateList.length > 0 || chosen.length > 0 || stagedCandidates.length > 0) && (
                      <button
                        type="button"
                        className="btn-secondary btn-mini"
                        disabled={busy}
                        onClick={() => {
                          const toDismiss = candidateList.map((c) => c.id)
                          if (toDismiss.length) {
                            setDismissedCandidateIds((prev) => Array.from(new Set([...prev, ...toDismiss])))
                          }
                          choose([])
                          setStagedCandidates([])
                          setPack(null)
                        }}
                      >
                        清空
                      </button>
                    )}
                    <span
                      className={
                        'badge ' + (total > packLimit ? 'fl-warn' : 'ok')
                      }
                    >
                      {total} / {packLimit} 层
                    </span>
                  </div>
                </div>
                <div className="pack-list">
                  {candidateList.length ? (
                    candidateList.map((i) => {
                      const jobId = String(i.source?.job ?? i.id)
                      const submitted = relevant.find(j => j.id === jobId)?.row.submitted_at
                      const time = Number.isFinite(submitted) ? new Date(submitted * 1000).toLocaleTimeString('zh-CN', {hour12:false}) + ' · ' : ''
                      const version = time + '#' + jobId.slice(0, 8)
                      return (
                      <div key={i.id} className="fl-pack-row">
                        <label className="fl-pack-choice">
                          <Check aria-label={`选择 ${i.label} ${version}`} checked={chosen.includes(i.id)}
                            onChange={on => choose(a => on ? [...a, i.id] : a.filter(v => v !== i.id))} />
                          <span className="fl-pack-identity">
                            <span data-tooltip={i.label}>{i.label}</span>
                            <small>{version}{i.meta?.needsReview && <span className="fl-review-tag">待复核</span>}</small>
                          </span>
                        </label>
                        <span className="dot-num">{i.layers} 层</span>
                        <button type="button" className="btn-secondary btn-mini fl-pack-preview" disabled={!i.source?.job || busy}
                          aria-label={`预览 ${i.label} ${version}`}
                          onClick={() => work(() => previewItem(i))}>预览</button>
                      </div>
                    )})
                  ) : (
                    <span className="section-meta">生成图标后点「+ 加入候选列表」，可累积多个图标一次合并导出（≤ {packLimit} 层）</span>
                  )}
                </div>
                {total > packLimit && (
                  <span className="section-meta fl-ed-danger">当前选中 {total} 层，已超过 {packLimit} 层上限，请取消部分勾选项</span>
                )}
                <div className="fl-exp-name-row">
                  <span className="fl-exp-name-tag">合包名称</span>
                  <input
                    className="text-input fl-exp-name-input"
                    aria-label="合包名称"
                    value={packName}
                    maxLength={24}
                    placeholder="写入游戏内显示的名称（1–11 字符）"
                    aria-invalid={!validName(packName.trim())}
                    onChange={(e) => setPackName(e.target.value)}
                  />
                  <span className={'dot-num fl-exp-name-count' + (!validName(packName.trim()) ? ' fl-ed-danger' : '')}>
                    {packName.trim().length}/11
                  </span>
                </div>
                <div className="fl-exp-file-row">
                  <SelectMenu aria-label="合包导出格式" value={exportFormat} disabled={busy} onValueChange={setExportFormat}>
                    <Choice value="json">{EXPORT_FORMAT_LABELS.json.menu}</Choice>
                    <Choice value="fp_json">{EXPORT_FORMAT_LABELS.fp_json.menu}</Choice>
                    <Choice value="svg">{EXPORT_FORMAT_LABELS.svg.menu}</Choice>
                    <Choice value="zip">{EXPORT_FORMAT_LABELS.zip.menu}</Choice>
                  </SelectMenu>
                  <button
                    type="button"
                    className="btn-primary"
                    disabled={
                      busy || !packed.length || total > packLimit || !validName(packName.trim())
                    }
                    onClick={(e) => {
                      triggerClickSpark(e)
                      void work(() => combine(true))
                    }}
                  >
                    合并导出 ({packed.length})
                  </button>
                </div>
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={
                    busy || !packed.length || total > packLimit || !validName(packName.trim())
                  }
                  onClick={() => work(() => combine(false))}
                >
                  合并并加入「导入游戏」
                </button>
                {pack && (
                  <span className="section-meta">最近合包：{pack.layers} 层 · 已同步至导入游戏</span>
                )}
              </div>
            </aside>
          </div>
        </div>
      {app.page === '04' && photoOpen && input?.photo && (
        <PhotoExtract key={input.photo.source_asset_id} input={input}
          cancel={() => showPhoto(false)} keepOriginal={useOriginal} commit={useDerived} />
      )}
      {app.page === '04' && portraitWarn && createPortal(
        <div
          ref={portraitWarnRef}
          className="fl-hard-alert-backdrop"
          role="alertdialog"
          aria-modal="true"
          aria-label="疑似人物立绘警告"
          onClick={() => setPortraitWarn(null)}
        >
          <div className="fl-hard-alert-card" onClick={(e) => e.stopPropagation()}>
            <div className="fl-hard-alert-head">
              <span className="fl-hard-alert-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M12 9v4m0 4h.01M10.3 3.8 2.6 17.2A2 2 0 0 0 4.3 20h15.4a2 2 0 0 0 1.7-2.8L13.7 3.8a2 2 0 0 0-3.4 0Z" />
                </svg>
              </span>
              <strong className="fl-hard-alert-title">检测到复杂彩图 / 疑似人物立绘</strong>
            </div>
            <p className="fl-hard-alert-body">
              「{portraitWarn}」包含丰富色彩渐变与人物特征，更适合在<strong>立绘生图</strong>中处理。「车标字标」专为扁平纯色 Logo 与文字标设计，直接生成人物立绘会导致色块碎裂、效果失真。
            </p>
            <div className="fl-hard-alert-actions">
              <button
                type="button"
                className="btn-secondary"
                onClick={() => {
                  setInput(null)
                  clearTiles()
                  selectJob('')
                  setPortraitWarn(null)
                }}
              >
                移除此图
              </button>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setPortraitWarn(null)}
              >
                仍留在当前页
              </button>
              <button
                type="button"
                className="btn-primary"
                onClick={() => {
                  if (!app.go('03')) {
                    notify('当前工作区模式未启用「立绘生图」，可在设置中切换工作区模式')
                    return
                  }
                  setInput(null)
                  clearTiles()
                  selectJob('')
                  setPortraitWarn(null)
                }}
              >
                前往立绘生图
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </div>
  )
}
