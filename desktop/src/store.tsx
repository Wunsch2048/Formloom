import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { api, ApiError, backendDisconnected, ready } from './api'
import { openProjectsTab } from './livery3d/liveryApi'
import { observeDiagnosticResponse, observeModelReadiness } from './diagnostics'
import { clearProjectFaceEffects, finishFaceEffects, flushFaceEffects, hasPendingFaceEffects } from './effectQueue'
import { editorDraftKey } from './editorModel'
import { pushToast } from './toastBus'
import { recovery, rememberPortraits, savePortraitRecovery } from './portraitRecovery'
import type {
  Data,
  DeliveryItem,
  JobKind,
  JobRef,
  Page,
  Settings,
  Side,
  StartPage,
  WorkspaceMode,
} from './types'
export function recall<T>(key: string, fallback: T): T {
  try {
    const value = localStorage.getItem('formloom.' + key)
    return value ? JSON.parse(value) : fallback
  } catch {
    return fallback
  }
}
export function persist(key: string, value: unknown) {
  try {
    localStorage.setItem('formloom.' + key, JSON.stringify(value))
  } catch {
    /* Browser storage can be full. The current session stays usable. */
  }
}
const defaults: Settings = {
  theme: 'system',
  accentColor: 'red',
  customAccent: '#0EA5E9',
  ambientGlow: 'soft',
  startPage: '01',
  canvasBg: 'neutral',
  simpleMode: false,
  splash: true,
  notifications: true,
  ultraLayers: false,
  expCrossSeamProject: false,
  safeLimit: 3000,
  udpPort: 5500,
  pgsPath: '',
  deliveryPath: '',
  mediaPath: '',
  psPath: '',
}
function parseColorRgb(color: string): [number, number, number] | null {
  const raw = (color || '').trim()
  const hexMatch = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.exec(raw)
  if (hexMatch) {
    const body = hexMatch[1]
    const full = body.length === 3 ? body.split('').map((c) => c + c).join('') : body
    return [
      parseInt(full.slice(0, 2), 16),
      parseInt(full.slice(2, 4), 16),
      parseInt(full.slice(4, 6), 16),
    ]
  }
  const rgbMatch = /^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)/i.exec(raw)
  if (rgbMatch) {
    const r = Math.max(0, Math.min(255, Math.round(Number(rgbMatch[1]))))
    const g = Math.max(0, Math.min(255, Math.round(Number(rgbMatch[2]))))
    const b = Math.max(0, Math.min(255, Math.round(Number(rgbMatch[3]))))
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      return [r, g, b]
    }
  }
  return null
}

function relativeLuminance(r: number, g: number, b: number): number {
  const toLinear = (v: number) => {
    const c = v / 255
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
  }
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b)
}

function wcagContrastRatio(l1: number, l2: number): number {
  const hi = Math.max(l1, l2)
  const lo = Math.min(l1, l2)
  return (hi + 0.05) / (lo + 0.05)
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)))
  return (
    '#' +
    [clamp(r), clamp(g), clamp(b)]
      .map((v) => v.toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase()
  )
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255
  const gn = g / 255
  const bn = b / 255
  const max = Math.max(rn, gn, bn)
  const min = Math.min(rn, gn, bn)
  const d = max - min
  const l = (max + min) / 2
  if (d === 0) return [0, 0, l]
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  let h = 0
  if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0)
  else if (max === gn) h = (bn - rn) / d + 2
  else h = (rn - gn) / d + 4
  return [h / 6, s, l]
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  if (s === 0) {
    const v = Math.round(l * 255)
    return [v, v, v]
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s
  const p = 2 * l - q
  const hue2rgb = (t: number) => {
    let x = t
    if (x < 0) x += 1
    if (x > 1) x -= 1
    if (x < 1 / 6) return p + (q - p) * 6 * x
    if (x < 1 / 2) return q
    if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6
    return p
  }
  return [
    Math.round(hue2rgb(h + 1 / 3) * 255),
    Math.round(hue2rgb(h) * 255),
    Math.round(hue2rgb(h - 1 / 3) * 255),
  ]
}

export function contrastForegroundForColor(color: string): '#111317' | '#FFFFFF' {
  const parsed = parseColorRgb(color)
  if (!parsed) return '#FFFFFF'
  const lum = relativeLuminance(parsed[0], parsed[1], parsed[2])
  return lum > 0.4 ? '#111317' : '#FFFFFF'
}

/**
 * Compute a WCAG AA (>= 4.5:1) surface-safe foreground accent ink for text/status cues
 * sitting on regular card surfaces (`#FFFFFF`/`#F7F8FA` in light, `#16181C`/`#14161B` in dark),
 * while keeping the user's raw `--nothing-red` intact for solid accent fills.
 */
export function surfaceReadableAccentColor(
  accentColor: string,
  resolvedTheme: 'light' | 'dark',
): string {
  const fallback = resolvedTheme === 'dark' ? '#F4F5F7' : '#111317'
  const parsed = parseColorRgb(accentColor)
  if (!parsed) return fallback

  const surfaceLums =
    resolvedTheme === 'dark'
      ? [relativeLuminance(0x16, 0x18, 0x1c), relativeLuminance(0x14, 0x16, 0x1b)]
      : [relativeLuminance(0xff, 0xff, 0xff), relativeLuminance(0xf7, 0xf8, 0xfa)]

  const minContrastFor = (r: number, g: number, b: number) => {
    const lum = relativeLuminance(r, g, b)
    return Math.min(...surfaceLums.map((bg) => wcagContrastRatio(lum, bg)))
  }

  const normalizedHex = rgbToHex(parsed[0], parsed[1], parsed[2])
  if (minContrastFor(parsed[0], parsed[1], parsed[2]) >= 4.5) {
    return normalizedHex
  }

  const chroma = (Math.max(parsed[0], parsed[1], parsed[2]) - Math.min(parsed[0], parsed[1], parsed[2])) / 255
  const [h, s, l] = rgbToHsl(parsed[0], parsed[1], parsed[2])
  if (chroma < 0.08 || s < 0.12) {
    return fallback
  }

  // Preserve hue & saturation while binary-searching lightness into the >= 4.5:1 readable zone.
  const targetRatio = 4.6
  let bestRgb: [number, number, number] | null = null
  if (resolvedTheme === 'light') {
    let lo = 0.03
    let hi = Math.max(lo, l)
    for (let i = 0; i < 18; i++) {
      const mid = (lo + hi) / 2
      const rgb = hslToRgb(h, s, mid)
      if (minContrastFor(rgb[0], rgb[1], rgb[2]) >= targetRatio) {
        bestRgb = rgb
        lo = mid
      } else {
        hi = mid
      }
    }
  } else {
    let lo = Math.min(0.97, l)
    let hi = 0.97
    for (let i = 0; i < 18; i++) {
      const mid = (lo + hi) / 2
      const rgb = hslToRgb(h, s, mid)
      if (minContrastFor(rgb[0], rgb[1], rgb[2]) >= targetRatio) {
        bestRgb = rgb
        hi = mid
      } else {
        lo = mid
      }
    }
  }

  if (bestRgb && minContrastFor(bestRgb[0], bestRgb[1], bestRgb[2]) >= 4.5) {
    return rgbToHex(bestRgb[0], bestRgb[1], bestRgb[2])
  }
  return fallback
}

export const fullStartupPages: { value: StartPage; label: string }[] = [
  { value: '01', label: '选车' },
  { value: '02', label: '抠图' },
  { value: '03', label: '生图' },
  { value: '04', label: '车标' },
  { value: '05', label: '导入游戏' },
  { value: 'library', label: '贴图库' },
  { value: '06', label: '贴图编辑器' },
  { value: 'liveries', label: '涂装库' },
  { value: 'livery3d', label: '涂装编辑器' },
  { value: 'telemetry', label: '车库仪表盘' },
  { value: 'projects', label: '工程列表' },
]

export const WORKSPACE_MODULE_GROUPS: Array<{
  title: string
  items: Array<{ id: Page; label: string }>
}> = [
  {
    title: '创作流程',
    items: [
      { id: '01', label: '选车排雷' },
      { id: '02', label: '抠图配色' },
      { id: '03', label: '立绘生图' },
      { id: '04', label: '车标提取' },
      { id: '05', label: '导入游戏' },
    ],
  },
  {
    title: '资产与编辑器',
    items: [
      { id: 'library', label: '贴图库' },
      { id: '06', label: '贴图编辑器' },
      { id: 'liveries', label: '涂装库' },
      { id: 'livery3d', label: '涂装编辑器' },
    ],
  },
  {
    title: '车库工具',
    items: [
      { id: 'telemetry', label: '车库仪表盘' },
      { id: 'projects', label: '工程列表' },
    ],
  },
]

export const ALL_CUSTOMIZABLE_PAGES: Page[] = WORKSPACE_MODULE_GROUPS.flatMap((g) => g.items.map((it) => it.id))

const PRESET_PAGES: Record<'full' | 'minimal' | 'handdraw', readonly Page[]> = {
  full: ALL_CUSTOMIZABLE_PAGES,
  minimal: ['03', '04', '05', 'library', 'liveries', 'livery3d', 'projects', 'telemetry'],
  handdraw: ['library', '06', 'liveries', 'livery3d', 'telemetry'],
}

export const minimalStartupPages = fullStartupPages.filter(({ value }) =>
  PRESET_PAGES.minimal.includes(value),
)
export const handdrawStartupPages = fullStartupPages.filter(({ value }) =>
  PRESET_PAGES.handdraw.includes(value),
)

export function presetPagesForMode(mode: 'full' | 'minimal' | 'handdraw'): Page[] {
  return [...PRESET_PAGES[mode]]
}

export function normalizeCustomPages(raw: unknown): Page[] {
  if (!Array.isArray(raw)) return [...ALL_CUSTOMIZABLE_PAGES]
  const validSet = new Set<Page>(ALL_CUSTOMIZABLE_PAGES)
  const picked = raw.filter((id): id is Page => typeof id === 'string' && validSet.has(id as Page))
  const unique = Array.from(new Set(picked))
  return unique.length > 0 ? unique : [...ALL_CUSTOMIZABLE_PAGES]
}

export function resolveWorkspaceMode(s: Pick<Settings, 'workspaceMode' | 'simpleMode'>): WorkspaceMode {
  if (s.workspaceMode === 'full' || s.workspaceMode === 'minimal' || s.workspaceMode === 'handdraw' || s.workspaceMode === 'custom') {
    return s.workspaceMode
  }
  return s.simpleMode ? 'minimal' : 'full'
}

type AvailabilityScope = WorkspaceMode | boolean | Pick<Settings, 'workspaceMode' | 'simpleMode' | 'customPages'>

export function pageAvailable(page: Page, scope: AvailabilityScope, customPages?: Page[]): boolean {
  if (page === 'settings') return true
  let mode: WorkspaceMode
  let custom = customPages
  if (typeof scope === 'boolean') {
    mode = scope ? 'minimal' : 'full'
  } else if (typeof scope === 'string') {
    mode = scope
  } else {
    mode = resolveWorkspaceMode(scope)
    custom = scope.customPages
  }
  if (mode === 'full') return true
  if (mode === 'custom') {
    return normalizeCustomPages(custom).includes(page)
  }
  return PRESET_PAGES[mode].includes(page)
}

export function startupPagesForSettings(s: Pick<Settings, 'workspaceMode' | 'simpleMode' | 'customPages'>) {
  const available = fullStartupPages.filter(({ value }) => pageAvailable(value, s))
  if (available.length > 0) return available
  const fallbackPage = defaultPageForSettings(s)
  const matched = fullStartupPages.find(({ value }) => value === fallbackPage)
  return matched ? [matched] : []
}

export function defaultPageForSettings(s: Pick<Settings, 'workspaceMode' | 'simpleMode' | 'customPages'>): Page {
  const mode = resolveWorkspaceMode(s)
  if (mode === 'handdraw') return '06'
  if (mode === 'minimal') return '03'
  if (mode === 'full') return '01'
  const custom = normalizeCustomPages(s.customPages)
  const firstStart = fullStartupPages.find(({ value }) => custom.includes(value))
  return firstStart ? firstStart.value : (custom[0] || 'settings')
}

function normalizeStartupPage(
  startPage: unknown,
  scope: Pick<Settings, 'workspaceMode' | 'simpleMode' | 'customPages'> | WorkspaceMode | boolean,
): StartPage {
  const s: Pick<Settings, 'workspaceMode' | 'simpleMode' | 'customPages'> =
    typeof scope === 'boolean'
      ? { workspaceMode: scope ? 'minimal' : 'full', simpleMode: scope }
      : typeof scope === 'string'
        ? { workspaceMode: scope, simpleMode: scope === 'minimal' }
        : scope
  const options = startupPagesForSettings(s)
  const mode = resolveWorkspaceMode(s)
  const preferred: StartPage =
    mode === 'handdraw'
      ? '06'
      : mode === 'minimal'
        ? '03'
        : mode === 'custom'
          ? (options[0]?.value ?? '01')
          : '01'
  const exact = options.find(({ value }) => value === startPage)
  if (exact) return exact.value
  const matchedPreferred = options.find(({ value }) => value === preferred)
  if (matchedPreferred) return matchedPreferred.value
  return options[0]?.value ?? preferred
}

function initialSettings(): Settings {
  const saved = recall<Partial<Settings>>('settings', {})
  const rawInstall = (window as Window & { __FORMLOOM_INSTALL_MODE__?: string }).__FORMLOOM_INSTALL_MODE__
  const installMode: WorkspaceMode = rawInstall === 'minimal' || rawInstall === 'handdraw' ? rawInstall : 'full'
  const savedMode: WorkspaceMode | undefined =
    saved.workspaceMode === 'full' || saved.workspaceMode === 'minimal' || saved.workspaceMode === 'handdraw' || saved.workspaceMode === 'custom'
      ? saved.workspaceMode
      : typeof saved.simpleMode === 'boolean'
        ? (saved.simpleMode ? 'minimal' : 'full')
        : undefined
  const simpleModePreference = saved.simpleModePreference ??
    (savedMode && !(savedMode === installMode && installMode !== 'full') ? 'manual' : 'automatic')
  const workspaceMode: WorkspaceMode = simpleModePreference === 'manual' ? (savedMode ?? 'full') : installMode
  const simpleMode = workspaceMode === 'minimal'
  const customPages = saved.customPages ? normalizeCustomPages(saved.customPages) : undefined
  const result: Settings = {
    ...defaults,
    ...saved,
    ultraLayers: saved.ultraLayers === true,
    expCrossSeamProject: saved.expCrossSeamProject === true,
    simpleMode,
    workspaceMode,
    simpleModePreference,
    ...(customPages ? { customPages } : {}),
    startPage: normalizeStartupPage(saved.startPage, { workspaceMode, simpleMode, customPages }),
  }
  const mode = document.documentElement.dataset.themeMode
  if (mode === 'dark' || mode === 'light' || mode === 'system') result.theme = mode
  return result
}
export const activeJob = (s: string) =>
  [
    'queued',
    'waiting',
    'pending',
    'starting',
    'running',
    'stopping',
    'cancelling',
    'preparing',
    'processing',
    'generating',
    'packaging',
  ].includes(s)
export function jobState(row: Data) {
  return String(row.status ?? row.state ?? row.queue_status ?? '')
}
export const finishedJob = (row: Data) =>
  ['complete', 'completed', 'succeeded', 'finished', 'done', 'failed', 'cancelled', 'canceled', 'interrupted', 'unreachable']
    .includes(jobState(row))
const queueKey = (kind: JobKind, id: string) => kind + ':' + id
export type WorkspaceName = { id: string; revision: number; name: string }
export type EditorSaveOptions = { project?: WorkspaceName; name?: string; exiting?: boolean; combined?: boolean }
type WorkspaceSlot = { project: string; lease: string; name: string; page: Page; side: Side; document?: string; document_revision?: number }
type EditorWorkspace = { id: string; revision: number; project?: string; name?: string; dirty: boolean; recoverable: boolean }
export type ToastState = { id: number; text: string }
const ToastContext = createContext<ToastState>({ id: 0, text: '' })
const ToastDispatchContext = createContext<(message: string) => void>(() => {})

function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<ToastState>({ id: 0, text: '' })
  const notify = useCallback((message: string) => {
    setToast((t) => ({ id: t.id + 1, text: message }))
    if (message && message.trim()) {
      pushToast(message)
    }
  }, [])
  return (
    <ToastDispatchContext.Provider value={notify}>
      <ToastContext.Provider value={toast}>{children}</ToastContext.Provider>
    </ToastDispatchContext.Provider>
  )
}

export function useToast() {
  return useContext(ToastContext)
}

function useAppState(notify: (message: string) => void) {
  const recoverySession = recovery.workspaceSession ??= crypto.randomUUID().replaceAll('-', '')
  const recoveryLease = useRef<WorkspaceSlot | null>(null)
  const [workspaceRecovery, setWorkspaceRecovery] = useState<WorkspaceSlot | null>(null)
  const [editorWorkspace, setEditorWorkspace] = useState<EditorWorkspace | null>(null)
  const restoreWorkspace = useRef(recovery.workspace)
  const [projectRestoring, setProjectRestoring] = useState(() => !!restoreWorkspace.current?.project)
  const [restorePortraitView, setRestoringPortrait] = useState(() => restoreWorkspace.current?.page === '03')
  const [settings, writeSettings] = useState<Settings>(initialSettings)
  const settingsRef = useRef<Settings>(settings)
  settingsRef.current = settings
  const computeNextSettings = (previous: Settings, patch: Partial<Settings>): Settings => {
    const next = { ...previous, ...patch }
    if (patch.workspaceMode) {
      next.simpleMode = patch.workspaceMode === 'minimal'
      if (!patch.simpleModePreference) next.simpleModePreference = 'manual'
    } else if (typeof patch.simpleMode === 'boolean') {
      next.workspaceMode = patch.simpleMode ? 'minimal' : 'full'
      if (!patch.simpleModePreference) next.simpleModePreference = 'manual'
    }
    const mode = resolveWorkspaceMode(next)
    next.workspaceMode = mode
    next.simpleMode = mode === 'minimal'
    if (patch.customPages) {
      next.customPages = normalizeCustomPages(patch.customPages)
    }
    return { ...next, startPage: normalizeStartupPage(next.startPage, next) }
  }
  const setSettings = useCallback(
    (patch: Partial<Settings>) => {
      settingsRef.current = computeNextSettings(settingsRef.current, patch)
      writeSettings((previous) => {
        const next = computeNextSettings(previous, patch)
        settingsRef.current = next
        return next
      })
    },
    [],
  )
  const applyInstallMode = useCallback((mode: string) => {
    if (mode !== 'full' && mode !== 'minimal' && mode !== 'handdraw') return
    writeSettings(previous => {
      if (previous.simpleModePreference === 'manual') return previous
      const currentMode = resolveWorkspaceMode(previous)
      if (currentMode === mode) return previous
      const simpleMode = mode === 'minimal'
      const next = { ...previous, workspaceMode: mode as WorkspaceMode, simpleMode }
      const resolved = { ...next, startPage: normalizeStartupPage(previous.startPage, next) }
      settingsRef.current = resolved
      return resolved
    })
  }, [])
  useEffect(() => persist('settings', settings), [settings])
  const [page, setPage] = useState<Page>(() => {
    const restored = recovery.page ?? restoreWorkspace.current?.page
    if (restored && pageAvailable(restored, settings)) return restored
    return pageAvailable(settings.startPage, settings) ? settings.startPage : defaultPageForSettings(settings)
  })
  const [artworkCue, setArtworkCue] = useState(0)
  const cueArtwork = useCallback(() => setArtworkCue((n) => n + 1), [])
  const leaveArtwork = useRef<(() => void) | null>(null)
  const go = useCallback((next: Page) => {
    if (!pageAvailable(next, settingsRef.current)) return false
    if (page === '02' && next !== '02') leaveArtwork.current?.()
    if (next !== page) {
      setRestoringPortrait(false)
      recovery.page = next
      if (recovery.workspace) recovery.workspace = { ...recovery.workspace, page: next }
      void savePortraitRecovery()
    }
    setPage(next)
    return true
  }, [page, settings.simpleMode, settings.workspaceMode, settings.customPages])
  const goRef = useRef(go)
  goRef.current = go
  const visibleMark = useRef('')
  const [upgradeDataTarget, setUpgradeDataTarget] = useState<string | null>(null)
  const upgradeTargetOffered = useRef(false)
  const dismissUpgradeDataTarget = useCallback(() => {
    if (upgradeDataTarget) {
      try { sessionStorage.setItem('formloom.dismissedUpgradeTarget', upgradeDataTarget) } catch {}
      setUpgradeDataTarget(null)
    }
  }, [upgradeDataTarget])
  const [project, assign] = useState<Data | null>(null),
    proj = useRef<Data | null>(null)
  const [projectEpoch, epoch] = useState(0),
    [side, assignSide] = useState<Side>(() => restoreWorkspace.current?.side ?? 'left')
  const sideRef = useRef<Side>(side)
  sideRef.current = side
  const applySide = useCallback((next: Side) => {
    sideRef.current = next
    assignSide(next)
  }, [])
  const standaloneFaceFor = useCallback((p: Data | null): Side => {
    if (!p || p.vehicle?.ordinal) return 'left'
    const facesMap = p.faces as Record<string, Data> | undefined
    if (!facesMap || facesMap.left?.asset_id) return 'left'
    const order: Side[] = ['left', 'right', 'top_rear', 'rear', 'front']
    const populated = order.filter((s) => Boolean(facesMap[s]?.asset_id))
    return populated.length === 1 ? populated[0] : 'left'
  }, [])
  const [caps, setCaps] = useState<Data | null>(null),
    [models, setModels] = useState<Data | null>(null),
    [bootError, setBootError] = useState('')
  const capsRef = useRef<Data | null>(null)
  capsRef.current = caps
  const setSide = useCallback((next: Side) => {
    if (next !== sideRef.current && (window as Data).__FORMLOOM_ARTWORK_DIRTY__) {
      notify('请先到「抠图配色」应用或清空当前车面的修改')
      return false
    }
    applySide(next)
    return true
  }, [applySide, notify])
  const [jobs, setJobs] = useState<JobRef[]>([]),
    jobsRef = useRef(jobs),
    queueCutoff = useRef(recovery.cutoff ?? Date.now() / 1000)
  const [clearedJobKeys, setClearedJobKeys] = useState(() => new Set(recovery.clearedQueue ?? []))
  const clearQueue = useCallback(() => {
    const ended = jobsRef.current.filter(j => finishedJob(j.row))
    if (!ended.length) return
    const cleared = new Set(clearedJobKeys)
    for (const job of ended) cleared.add(queueKey(job.kind, job.id))
    recovery.clearedQueue = [...cleared]
    void savePortraitRecovery()
    setClearedJobKeys(cleared)
  }, [clearedJobKeys])
  const queueJobs = useMemo(
    () => jobs.filter(j => !(finishedJob(j.row) && clearedJobKeys.has(queueKey(j.kind, j.id)))),
    [jobs, clearedJobKeys],
  )
  const removeJob = useCallback((kind: JobRef['kind'], id: string) => {
    const key = queueKey(kind, id)
    setClearedJobKeys((prev) => {
      if (prev.has(key)) return prev
      const next = new Set(prev)
      next.add(key)
      recovery.clearedQueue = [...next]
      void savePortraitRecovery()
      return next
    })
    setJobs((old) => old.filter((j) => !(j.kind === kind && j.id === id)))
  }, [])
  const [items, setItems] = useState<DeliveryItem[]>(() =>
    recall<DeliveryItem[]>('items', []).filter((item) => !!item.meta?.splitId),
  )
  const [removedItems, setRemovedItems] = useState(() => new Set<string>())
  const currentMarkJobs = useRef(new Set<string>())
  const [options, writeOptions] = useState<Record<string, Data>>(() =>
    recall('faces', {}),
  )
  const recoveryOptions = useRef(options)
  recoveryOptions.current = options
  const clearProjectOptions = useCallback((id: string) => {
    const next = Object.fromEntries(Object.entries(recoveryOptions.current).filter(([key]) => !key.startsWith(id + '/')))
    recoveryOptions.current = next
    persist('faces', next)
    writeOptions(next)
  }, [])
  const [editorRequest, requestEditor] = useState<{
    source: Data
    key: number
    insert?: boolean
    recoveryRevision?: number
  } | null>(null)
  const [lastProject, setLastProject] = useState(() =>
    recall<string>('last', ''),
  )
  const openSequence = useRef(0)
  const projectSwitchQueue = useRef<Promise<unknown>>(Promise.resolve())
  const cancelProjectRestore = useCallback(() => {
    if (!restoreWorkspace.current) return
    restoreWorkspace.current = undefined
    setProjectRestoring(false)
    setRestoringPortrait(false)
  }, [])
  const setProject = useCallback((p: Data | null) => {
    if (
      p &&
      proj.current?.id === p.id &&
      Number(p.revision) < Number(proj.current?.revision)
    )
      return
    cancelProjectRestore()
    const prevId = proj.current?.id
    const wasShell = Boolean(proj.current?.vehicle?.ordinal)
    const projectChanged = prevId !== p?.id
    if (projectChanged) {
      if (prevId) clearProjectFaceEffects(prevId)
      openSequence.current += 1
      epoch((n) => n + 1)
    }
    proj.current = p
    if (!p) {
      applySide('left')
    } else if (!p.vehicle?.ordinal && (projectChanged || wasShell)) {
      applySide(standaloneFaceFor(p))
    }
    assign(p)
    if (p?.id) {
      persist('last', p.id)
      setLastProject(p.id)
    } else if (!p) {
      persist('last', '')
      setLastProject('')
    }
  }, [applySide, cancelProjectRestore, standaloneFaceFor])
  const enqueueProjectSwitch = useCallback(<T,>(task: () => Promise<T>): Promise<T> => {
    const run = projectSwitchQueue.current.then(task, task)
    projectSwitchQueue.current = run.catch(() => {})
    return run
  }, [])
  const createProject = useCallback((selection: Data) => {
    if (proj.current && (window as Data).__FORMLOOM_ARTWORK_DIRTY__)
      return Promise.reject(Error('请先到「抠图配色」应用或清空修改，再新建工程'))
    const ticket = ++openSequence.current
    cancelProjectRestore()
    return enqueueProjectSwitch(async () => {
      if (ticket !== openSequence.current && proj.current) return proj.current
      const fresh = await api('/projects', { ...selection, temporary: true, workspace_session: recoverySession })
      if (ticket !== openSequence.current) return fresh
      recoveryLease.current = fresh.recovery
      setProject(fresh)
      return fresh
    })
  }, [cancelProjectRestore, enqueueProjectSwitch, recoverySession, setProject])
  const standalone = useRef<Promise<Data> | null>(null)
  const ensureProject = useCallback(() => {
    if (proj.current) return Promise.resolve(proj.current)
    if (!standalone.current) {
      standalone.current = createProject({
        ordinal: 0, source: 'standalone', name: '独立贴图组工程',
      }).finally(() => { standalone.current = null })
    }
    return standalone.current
  }, [createProject])
  const openProject = useCallback(
    (id: string) => {
      if (proj.current?.id !== id && (window as Data).__FORMLOOM_ARTWORK_DIRTY__)
        return Promise.reject(Error('请先到「抠图配色」应用或清空修改，再切换工程'))
      const ticket = ++openSequence.current
      cancelProjectRestore()
      return enqueueProjectSwitch(async () => {
        if (ticket !== openSequence.current) return proj.current ?? ({ id } as Data)
        const claim = await api<WorkspaceSlot>('/workspace-recovery/claim', { project: id, session: recoverySession })
        const p = await api('/projects/' + encodeURIComponent(id))
        if (ticket !== openSequence.current) return p
        recoveryLease.current = claim
        setRestoringPortrait(false)
        if (proj.current?.id !== id) {
          const saved = recall<{ side?: Side }>('workspace.' + id, {})
          applySide(p.vehicle?.ordinal ? (saved.side ?? 'left') : standaloneFaceFor(p))
        }
        setProject(p)
        return p
      })
    },
    [applySide, cancelProjectRestore, enqueueProjectSwitch, recoverySession, setProject, standaloneFaceFor],
  )
  const editorSave = useRef<((options: EditorSaveOptions) => Promise<Data | null>) | null>(null)
  const editorReload = useRef<((removed: boolean) => Promise<void>) | null>(null)
  const studioFlush = useRef<(() => Promise<void>) | null>(null)
  const registerEditorSave = useCallback((save: ((options: EditorSaveOptions) => Promise<Data | null>) | null) => {
    editorSave.current = save
  }, [])
  const saveEditor = useCallback((options: EditorSaveOptions = {}) => editorSave.current?.(options) ?? Promise.resolve(null), [])
  const registerEditorReload = useCallback((reload: ((removed: boolean) => Promise<void>) | null) => {
    editorReload.current = reload
  }, [])
  const registerStudioFlush = useCallback((flush: (() => Promise<void>) | null) => {
    studioFlush.current = flush
  }, [])
  const checkWorkspaceSave = useCallback((expected: { id: string; revision: number }) => {
    const current = proj.current
    if (!current || current.id !== expected.id || current.revision !== expected.revision)
      throw new Error('当前工程已更新，请取消并重新打开保存确认')
    return current
  }, [])
  const prepareProjectSave = useCallback(async (expected: WorkspaceName) => {
    const current = checkWorkspaceSave(expected)
    await studioFlush.current?.()
    for (const face of Object.keys(current.faces)) {
      await flushFaceEffects(current.id + '/' + face)
    }
    await chain.current
    const live = proj.current
    if (!live || live.id !== current.id) throw new Error('工程已切换，请重新保存')
    return { id: live.id, revision: live.revision, name: expected.name.trim() }
  }, [checkWorkspaceSave])
  const saveWorkspace = useCallback(async (expected: WorkspaceName, withEditor = false, independentName?: string) => {
    const ready = await prepareProjectSave(expected)
    const response = withEditor ? await saveEditor({ project: ready, name: independentName, combined: independentName !== undefined })
      : await api('/projects/' + ready.id + '/save-workspace', ready)
    if (!response) throw new Error('编辑文档尚未打开')
    const fresh = withEditor ? await api('/projects/' + ready.id).catch(() => response.project) : response
    if (proj.current?.id !== ready.id)
      throw new Error('工程已切换，请重新保存')
    setProject(fresh)
    try {
      localStorage.setItem(
        'formloom.workspace.' + fresh.id,
        JSON.stringify({ side, revision: fresh.revision, saved: Date.now() }),
      )
    } catch {
      /* Browser storage may be full; the workspace itself is already saved on the backend. */
    }
    return fresh
  }, [prepareProjectSave, saveEditor, setProject, side])
  const chain = useRef<Promise<unknown>>(Promise.resolve())
  const projectSwitchStatus = useCallback(async (key: string) => {
    const status = await api<{ dirty: boolean; revision: number }>('/projects/' + key + '/workspace-status')
    return { ...status, dirty: status.dirty || hasPendingFaceEffects(key) }
  }, [])
  const discardCurrentWorkspace = useCallback(async (key: string, expectedRevision: number, editor?: Data) => {
    await finishFaceEffects(false, key)
    await chain.current
    const live = proj.current
    if (live?.id !== key || live.revision !== expectedRevision) throw Error('当前工程已更新，请重新核对')
    const result = await api('/projects/' + key + '/discard-workspace', {
      revision: expectedRevision, document: editor?.id, document_revision: editor?.revision,
      independent_document: !!editor && !editor.project,
    })
    if (recoveryLease.current?.project === key) recoveryLease.current = null
    clearProjectOptions(key)
    if (editor) {
      try {
        const draft = JSON.parse(localStorage.getItem(editorDraftKey) ?? 'null')
        if (draft?.doc === editor.id) localStorage.removeItem(editorDraftKey)
      } catch {}
      await editorReload.current?.(result.document_removed)
    }
    if (result.deleted) {
      persist('last', '')
      setProject(null)
    } else {
      const restored = await api('/projects/' + key)
      if (proj.current?.id === key) setProject(restored)
    }
  }, [setProject, clearProjectOptions])
  const discardStandaloneEditor = useCallback(async (editor: EditorWorkspace) => {
    const result = await api('/editor/documents/' + editor.id + '/discard-work', { revision: editor.revision })
    try {
      const draft = JSON.parse(localStorage.getItem(editorDraftKey) ?? 'null')
      if (draft?.doc === editor.id) localStorage.removeItem(editorDraftKey)
    } catch {}
    await editorReload.current?.(result.document_removed)
  }, [])
  const getExitWork = useCallback(async () => {
    const work = await api<{ projects: number; documents: number; cleanup: boolean }>('/workspace-exit')
    const current = proj.current
    const status = current ? await projectSwitchStatus(current.id) : null
    const project = current && status?.dirty && proj.current?.id === current.id ? {
      id: current.id, name: current.name, revision: current.revision,
    } : undefined
    return { ...work, project, controls: hasPendingFaceEffects() }
  }, [projectSwitchStatus])
  const finishExitWork = useCallback(async (
    save: boolean,
    expected?: WorkspaceName,
    editor?: { name?: string; project?: WorkspaceName },
  ) => {
    if (expected) checkWorkspaceSave(expected)
    if (save) await studioFlush.current?.()
    await finishFaceEffects(save)
    await chain.current
    const live = proj.current
    if (expected && live?.id !== expected.id) throw new Error('当前工程已切换，请重新打开退出确认')
    const activeProject = expected && live ? { id: live.id, revision: live.revision, name: expected.name.trim() } : undefined
    let result: Data | null
    if (save && editor) {
      if (editor.project && editor.project.id !== activeProject?.id) {
        if (activeProject) {
          const saved = await api('/projects/' + encodeURIComponent(activeProject.id) + '/save-workspace', activeProject)
          if (saved?.id && proj.current?.id === saved.id) setProject(saved)
        }
        result = await saveEditor({ project: editor.project, name: editor.name, exiting: true })
      } else {
        result = await saveEditor({ project: activeProject ?? editor.project, name: editor.name, exiting: true })
      }
    } else {
      result = await api('/workspace-exit', { action: save ? 'save' : 'discard', project: activeProject })
    }
    if (!result) throw new Error('请等待编辑器就绪后重试')
    recoveryLease.current = null
    if (!save && proj.current) clearProjectOptions(proj.current.id)
    try {
      const draft = JSON.parse(localStorage.getItem(editorDraftKey) ?? 'null')
      if (draft?.session === recoverySession) localStorage.removeItem(editorDraftKey)
    } catch {}
    if (proj.current && result.deleted?.includes(proj.current.id)) {
      persist('last', '')
      recovery.workspace = undefined
      savePortraitRecovery()
    }
  }, [checkWorkspaceSave, saveEditor, clearProjectOptions, recoverySession, setProject])
  const isActiveProject = useCallback((id: string) => proj.current?.id === id, [])
  const mutateProject = useCallback(
    (path: string, spec: Data = {}, expectedOrdinal?: number): Promise<Data> => {
      const key = proj.current?.id
      const task = async () => {
        const current = proj.current
        if (!key || !current || current.id !== key)
          throw new Error('请先打开该工程')
        if (expectedOrdinal !== undefined && current.vehicle?.ordinal !== expectedOrdinal)
          throw new Error('车辆已切换，请在当前车型重新选择改件。')
        const url = path.startsWith('/projects/')
          ? path
          : '/projects/' + key + (path.startsWith('/') ? '' : '/') + path
        if (
          !(
            url === '/projects/' + key ||
            url.startsWith('/projects/' + key + '/')
          )
        )
          throw new Error('操作所属工程已切换')
        try {
          if (url.endsWith('/jobs') && typeof spec.request_id === 'string') {
            const face = /^\/projects\/[^/]+\/faces\/([^/]+)\/jobs$/.exec(url)
            if (face) {
              const side = face[1]
              await rememberPortraits([{ request: `project/${key}/${side}/${spec.request_id}`, studio: {
                project: key, side, vehicle: current.vehicle?.ordinal,
                shadowColor: recoveryOptions.current[key + '/' + side]?.shadowColor,
              } }])
            }
          }
          const response = await api(url, {
            ...spec,
            revision: current.revision,
          })
          const changed = response.project?.faces
            ? response.project
            : response.faces && response.id
              ? response
              : null
          const latest = changed ?? (await api('/projects/' + key))
          if (proj.current?.id === key) setProject(latest)
          return response
        } catch (e) {
          if (
            e instanceof ApiError &&
            e.status === 409 &&
            proj.current?.id === key
          ) {
            const latest = await api('/projects/' + key)
            if (proj.current?.id === key) setProject(latest)
            notify('已读回工程最新版本，请核对保留的修改')
          }
          throw e
        }
      }
      const work = chain.current.then(task, task)
      chain.current = work.catch(() => {})
      return work
    },
    [setProject, notify],
  )
  const faceKey = (project?.id ?? 'blank') + '/' + side
  const faceOptions = options[faceKey] ?? {}
  const setFaceOptions = useCallback(
    (patch: Data, target = faceKey) =>
      writeOptions((o) => {
        const nextFace = { ...o[target], ...patch }
        for (const [k, v] of Object.entries(patch)) {
          if (v === undefined) delete nextFace[k]
        }
        return { ...o, [target]: nextFace }
      }),
    [faceKey],
  )
  useEffect(() => persist('faces', options), [options])
  const addItem = useCallback(
    (item: DeliveryItem, resubmit = false) => {
      if (resubmit) setRemovedItems((old) => {
        if (!old.has(item.id)) return old
        const next = new Set(old)
        next.delete(item.id)
        return next
      })
      setItems((old) => [...old.filter((i) => i.id !== item.id), item])
    },
    [],
  )
  const removeItem = useCallback((id: string) => {
    setRemovedItems((old) => new Set(old).add(id))
    setItems((old) => old.filter((i) => i.id !== id))
  }, [])
  useEffect(
    () =>
      persist(
        'items',
        items.filter((i) => !!i.meta?.splitId).map((i) => ({
          ...i,
          preview: i.preview?.startsWith('blob:') ? undefined : i.preview,
        })),
      ),
    [items],
  )
  const openEditor = useCallback((source: Data) => {
    if (!go('06')) {
      notify('当前工作区模式未开启「贴图编辑器」，请在「设置」切换工作区模式或在自定义模式中勾选开启')
      return
    }
    requestEditor((r) => ({ source, key: (r?.key ?? 0) + 1 }))
  }, [go, notify])
  const [libraryPicker, setLibraryPicker] = useState<'load'|'insert'|null>(null)
  const openLibrarySaves = useCallback(() => {
    if (!pageAvailable('projects', settingsRef.current)) {
      notify('当前工作区模式未开启「工程列表」，请在「设置」切换工作区模式或在自定义模式中勾选开启')
      return
    }
    setLibraryPicker(null)
    openProjectsTab('stickers')
    go('projects')
  }, [go, notify])
  const pickLibraryGroups = useCallback((insert=false) => {
    if (!pageAvailable('library', settingsRef.current)) {
      notify('当前工作区模式未开启「贴图库」，请在「设置」切换工作区模式或在自定义模式中勾选开启')
      return
    }
    setLibraryPicker(insert?'insert':'load')
    go('library')
  }, [go, notify])
  useEffect(() => {
    if (page !== 'library') setLibraryPicker(null)
  }, [page])
  const closeLibraryPicker = useCallback((groups?: Data[]) => {
    setLibraryPicker(null)
    if(groups?.length && libraryPicker==='insert') {
      if (!go('06')) return
      requestEditor(previous=>({source:{kind:'vinyl_library',groups},key:(previous?.key ?? 0)+1,insert:true}))
    } else if (groups?.length) openEditor({ kind: 'vinyl_library', groups })
    else go('06')
  }, [libraryPicker,openEditor,go])
  const wakeAfterTrack = useRef(false)
  const trackJob = useCallback((kind: JobKind, row: Data, newDelivery = false) => {
    const id = String(row.id ?? row.job_id ?? row.job ?? '')
    if (!id) return
    if (kind === 'mark' && newDelivery) currentMarkJobs.current.add(id)
    if (kind === 'portrait') {
      const request = row.request_key ?? jobsRef.current.find(j => j.kind === kind && j.id === id)?.row.request_key
      const saved = typeof request === 'string' ? recovery.portraits[request] : undefined
      if (saved) {
        recovery.portraits[request] = {
          studio: row.studio ?? saved.studio,
          deliveryState: 'deliveryState' in row ? row.deliveryState : saved.deliveryState,
          deliveryIssue: 'deliveryIssue' in row ? row.deliveryIssue : saved.deliveryIssue,
          portrait_capacity_plan: row.portrait_capacity_plan ?? saved.portrait_capacity_plan,
        }
        savePortraitRecovery()
      }
    }
    wakeAfterTrack.current = true
    setJobs((old) => {
      const index = old.findIndex((j) => j.kind === kind && j.id === id)
      const prev = old[index]?.row ?? {}
      const entry = { kind, id, row: { ...prev, ...row } }
      if (index < 0) return [entry, ...old]
      const next = old.slice()
      next[index] = entry
      return next
    })
  }, [])
  const submitStudioSplit = useCallback(async (entries: { request: Data; studio: Data }[]) => {
    await rememberPortraits(entries.map(({request, studio}) => ({ request: request.request_id, studio })))
    const batch = await api<{jobs: Data[]}>('/jobs/batch', { jobs: entries.map(e => e.request) })
    for (const [index, row] of batch.jobs.entries()) trackJob('portrait', { ...row, studio: entries[index].studio })
    return batch.jobs
  }, [trackJob])
  const rememberPortraitSection = useCallback((split: string, section: string) => {
    ;(recovery.selectedSections ??= {})[split] = section
    void savePortraitRecovery()
  }, [])
  useEffect(() => {
    jobsRef.current = jobs
    if (wakeAfterTrack.current) {
      wakeAfterTrack.current = false
      wakeQueuePoll.current?.()
    }
  }, [jobs])
  useEffect(() => {
    setItems((previous) => {
      let next = previous
      for (const j of jobs) {
        const r = j.row
        if (
          j.kind !== 'mark' ||
          !currentMarkJobs.current.has(j.id) ||
          r.package_status !== 'exported' ||
          !Number.isFinite(r.result?.layers)
        )
          continue
        const id = 'mark-' + j.id,
          version = r.editor_revision || 0,
          old = next.find((i) => i.id === id)
        const needsReview = r.quality?.status === 'needs_review'
        if (old?.layers === r.result.layers && old?.meta?.version === version && old?.meta?.needsReview === needsReview)
          continue
        const item: DeliveryItem = {
          id,
          kind: 'mark',
          label: r.uiLabel || '车标 ' + j.id.slice(0, 6),
          project: r.uiProject,
          layers: r.result.layers,
          source: { kind: 'module_c', job: j.id },
          download: r.export_url || '/module-c/jobs/' + j.id + '/bundle.zip',
          preview: '/module-c/jobs/' + j.id + '/readback-320.png',
          meta: { version, needsReview },
        }
        next = [...next.filter((i) => i.id !== id), item]
      }
      return next
    })
  }, [jobs])
  const bootSequence = useRef(0)
  const modelSequence = useRef(0)
  const modelPolling = useRef(false)
  const legacyBoot = useRef(false)
  const [bootAttempt, setBootAttempt] = useState(0)
  const [modelAttempt, setModelAttempt] = useState(0)
  const [capabilityReady, setCapabilityReady] = useState(false)
  const [connectionLost, setConnectionLost] = useState(false)
  const refreshModels = useCallback(async (retry = false) => {
    const bootTicket = bootSequence.current
    const ticket = ++modelSequence.current
    if (legacyBoot.current) return api('/artwork-models')
    const result = await api('/models/readiness', retry ? {} : undefined)
    if (bootTicket === bootSequence.current && ticket === modelSequence.current) {
      setModels(previous => JSON.stringify(previous) === JSON.stringify(result) ? previous : result)
      observeModelReadiness(result)
      if (result.state === 'checking' && !modelPolling.current) setModelAttempt(n => n + 1)
    }
    return result
  }, [])
  const retryModels = useCallback(async () => {
    const bootTicket = bootSequence.current
    setModels(previous => ({...previous, state: 'checking'}))
    try {
      await refreshModels(true)
    } catch {
      // The bounded status poll below can recover a transient transport failure.
    }
    if (bootTicket === bootSequence.current) setModelAttempt(n => n + 1)
  }, [refreshModels])
  const refreshCapabilities = useCallback(async () => {
    const ticket = bootSequence.current
    try {
      const current = await api('/capabilities')
      if (ticket === bootSequence.current) setCaps(current)
    } catch { notify('暂时无法读取计算能力，请稍后重新检测。') }
  }, [notify])
  const boot = useCallback(async (restart = false) => {
    const ticket = ++bootSequence.current
    setBootAttempt(ticket)
    setCapabilityReady(false)
    if (!(restart && capsRef.current)) {
      setCaps(null)
      setModels(null)
    }
    try {
      setBootError('')
      setConnectionLost(false)
      const info = await ready(restart)
      if (ticket !== bootSequence.current) return
      const c = info.capabilities ?? (await api<Data>('/capabilities'))
      if (ticket !== bootSequence.current) return
      legacyBoot.current = !info.capabilities
      if (legacyBoot.current) setModels({ ...c.models, state: 'complete' })
      observeDiagnosticResponse('/capabilities', c)
      setCaps(c)
      setCapabilityReady(true)
      if (info.upgrade_data_target && !upgradeTargetOffered.current) {
        upgradeTargetOffered.current = true
        let dismissed: string | null = null
        try { dismissed = sessionStorage.getItem('formloom.dismissedUpgradeTarget') } catch {}
        if (dismissed !== info.upgrade_data_target) {
          setUpgradeDataTarget(info.upgrade_data_target)
          goRef.current('settings')
        }
      }
      performance.mark('formloom.startup.ready')
    } catch (e) {
      if (ticket !== bootSequence.current) return
      setCapabilityReady(false)
      setBootError(String(e instanceof Error ? e.message : e))
    }
  }, [])
  useEffect(() => {
    void boot()
    return () => {
      // Invalidate outstanding boot, manual retry and readiness responses on unmount.
      ++bootSequence.current
      ++modelSequence.current
    }
  }, [boot])
  useEffect(() => {
    const ws = restoreWorkspace.current
    if (!capabilityReady || !ws?.project || proj.current) return
    const ticket = ++openSequence.current
    let live = true
    const current = () => live && ticket === openSequence.current && restoreWorkspace.current === ws
    const fallback = (message: string) => {
      if (!current()) return
      cancelProjectRestore()
      notify(message)
    }
    const releaseStaleLease = (slot?: WorkspaceSlot | null) => {
      if (!slot || slot.project !== ws.project || proj.current || recoveryLease.current) return
      void api<{ dirty: boolean; revision: number }>('/projects/' + encodeURIComponent(ws.project) + '/workspace-status')
        .then((status) => {
          if (proj.current || recoveryLease.current || status.dirty) return
          return api('/projects/' + encodeURIComponent(ws.project) + '/discard-workspace', { revision: status.revision })
        })
        .catch(() => {})
    }
    const timeout = window.setTimeout(() => fallback('恢复工程超时，可从工程列表重新打开。'), 6000)
    const url = '/projects/' + encodeURIComponent(ws.project)
    void api<WorkspaceSlot>('/workspace-recovery/claim', { project: ws.project, session: recoverySession }).then(async slot => {
      if (!current()) {
        releaseStaleLease(slot)
        return
      }
      const project = await api(url)
      if (current()) {
        recoveryLease.current = slot
        restoreWorkspace.current = undefined
        applySide(project.vehicle?.ordinal ? ws.side : standaloneFaceFor(project))
        setProject(project)
        setProjectRestoring(false)
      } else {
        releaseStaleLease(slot)
      }
    }).catch(() => fallback('未能恢复工程，可从工程列表重新打开。'))
      .finally(() => window.clearTimeout(timeout))
    return () => {
      live = false
      window.clearTimeout(timeout)
    }
  }, [applySide, cancelProjectRestore, capabilityReady, notify, recoverySession, setProject, standaloneFaceFor])
  useEffect(() => {
    if (!capabilityReady) return
    let live = true
    void api<WorkspaceSlot | null>('/workspace-recovery?session=' + recoverySession)
      .then(slot => { if (live) setWorkspaceRecovery(slot) })
      .catch(error => { if (live) notify(String(error)) })
    return () => { live = false }
  }, [capabilityReady, recoverySession, notify])
  const resolveWorkspaceRecovery = useCallback(async (action: 'recover' | 'discard') => {
    if (!workspaceRecovery) return
    const old = workspaceRecovery
    const next = await api('/workspace-recovery/resolve', { session: recoverySession, lease: old.lease, action })
    if (action === 'recover') {
      const candidate = await api('/projects/' + old.project)
      recoveryLease.current = next as WorkspaceSlot
      applySide(candidate.vehicle?.ordinal ? old.side : standaloneFaceFor(candidate))
      setProject(candidate)
      if (old.document && go('06')) {
        requestEditor(previous => ({
          source: { document: old.document },
          key: (previous?.key ?? 0) + 1,
          recoveryRevision: old.document_revision,
        }))
      } else {
        if (!go(['01', '02', '03'].includes(old.page) ? old.page : '02')) {
          if (!go('03')) go('06')
        }
      }
    } else {
      try {
        const draft = JSON.parse(localStorage.getItem(editorDraftKey) || 'null')
        if (old.document && draft?.doc === old.document) localStorage.removeItem(editorDraftKey)
      } catch {}
      clearProjectOptions(old.project)
    }
    setWorkspaceRecovery(null)
  }, [applySide, workspaceRecovery, recoverySession, setProject, go, clearProjectOptions, standaloneFaceFor])
  const contextQueue = useRef<Promise<unknown>>(Promise.resolve())
  useEffect(() => {
    const slot = recoveryLease.current
    if (!slot || slot.project !== project?.id) return
    const doc = editorWorkspace?.dirty && editorWorkspace.recoverable && editorWorkspace.project === slot.project
      ? editorWorkspace : null
    const update = () => {
      if (recoveryLease.current?.lease !== slot.lease) return
      return api('/workspace-recovery/context', {
        lease: slot.lease, session: recoverySession, page, side,
        document: doc?.id ?? null, document_revision: doc?.revision ?? null,
      })
    }
    contextQueue.current = contextQueue.current.then(update, update).catch(() => {})
  }, [page, side, project?.id, editorWorkspace, recoverySession])
  useEffect(() => {
    if (!project && restoreWorkspace.current) return
    recovery.page = page
    recovery.workspace = project?.id ? { page, project: project.id, side } : undefined
    recovery.cutoff = queueCutoff.current
    savePortraitRecovery()
  }, [page, project?.id, side, projectRestoring, restorePortraitView])
  useEffect(() => {
    if (!capabilityReady || connectionLost || legacyBoot.current) return
    let stopped = false
    let failures = 0
    let timer: ReturnType<typeof setTimeout>
    let activeTicket: number | undefined
    modelPolling.current = true
    const poll = async () => {
      if (stopped) return
      const bootTicket = bootSequence.current
      const request = refreshModels()
      const ticket = modelSequence.current
      activeTicket = ticket
      const stale = () => {
        if (stopped || bootTicket !== bootSequence.current) return true
        if (ticket === modelSequence.current) return false
        // A manual refresh superseded this response. Leave the current poll alive.
        timer = setTimeout(poll, 500)
        return true
      }
      try {
        const result = await request
        if (stale()) return
        failures = 0
        if (result.state !== 'checking') {
          modelPolling.current = false
          return
        }
      } catch {
        if (stale()) return
        failures += 1
        if (failures >= 3) {
          modelPolling.current = false
          setModels(previous => ({...previous, state: 'failed'}))
          return
        }
      }
      if (!stopped) timer = setTimeout(poll, 500 * 2 ** failures)
    }
    void poll()
    return () => {
      stopped = true
      if (activeTicket === modelSequence.current) ++modelSequence.current
      modelPolling.current = false
      clearTimeout(timer)
    }
  }, [bootAttempt, capabilityReady, connectionLost, modelAttempt, refreshModels])
  // A slow mark must never delay portraits or a sibling mark.
  const markRequests = useRef(new Set<string>())
  const retryMark = useCallback(async (id: string) => {
    if (markRequests.current.has(id)) return
    const isTarget = (j: JobRef) => j.kind === 'mark' && j.id === id
    if (!jobsRef.current.some(isTarget)) return
    markRequests.current.add(id)
    let timeout: number | undefined
    try {
      const data = await Promise.race([
        api('/module-c/jobs/' + encodeURIComponent(id)),
        new Promise<never>((_, reject) => {
          timeout = window.setTimeout(() => reject(Error('查询超时')), 12000)
        }),
      ])
      const nextState = jobState(data)
      if (!nextState) throw Error('未返回任务状态')
      const current = jobsRef.current.find(isTarget)
      if (!current) return
      const alreadyDone = ['complete', 'completed', 'succeeded', 'finished', 'done'].includes(jobState(current.row))
      if (settingsRef.current.notifications && !alreadyDone && !(visibleMark.current === id && document.hasFocus()) &&
          ['complete', 'completed', 'succeeded', 'finished', 'done'].includes(nextState))
        notify('图标已生成')
      setJobs(rows => rows.map(j => !isTarget(j) ? j : { ...j, row: {
        ...j.row, ...data, status: nextState, pollFailures: 0, pollHttp: null, pollIssue: null,
      } }))
    } catch (error) {
      const http = error instanceof ApiError ? error.status : null
      setJobs(rows => rows.map(j => {
        if (!isTarget(j)) return j
        const failures = (j.row.pollFailures ?? 0) + 1
        const issue = http === 404 ? '已移除或失效' : failures >= 3 || j.row.pollIssue ? '状态失联' : null
        return {
          ...j,
          row: {
            ...j.row, pollFailures: failures, pollHttp: http, pollIssue: issue,
            ...(issue ? { status: http === 404 ? 'interrupted' : 'unreachable' } : {}),
          },
        }
      }))
    } finally {
      clearTimeout(timeout)
      markRequests.current.delete(id)
    }
  }, [notify])
  const wakeQueuePoll = useRef<(() => void) | null>(null)
  useEffect(() => {
    if (!caps) return
    let stopped = false,
      inFlight = false,
      transportFailures = 0,
      timer: ReturnType<typeof setTimeout> | undefined
    const schedule = (delayMs: number) => {
      if (stopped) return
      if (timer !== undefined) clearTimeout(timer)
      timer = setTimeout(() => { void poll() }, delayMs)
    }
    const jobRowChanged = (prev: Data | undefined, next: Data) => {
      if (!prev) return true
      if (
        prev.status !== next.status ||
        prev.state !== next.state ||
        prev.phase !== next.phase ||
        prev.updated !== next.updated ||
        prev.progress !== next.progress ||
        prev.error !== next.error ||
        Boolean(prev.result) !== Boolean(next.result)
      ) return true
      // Only deep-compare active rows whose nested payload can change without bumping `updated`
      if (activeJob(jobState(next))) {
        return JSON.stringify(prev) !== JSON.stringify(next)
      }
      return false
    }
    const poll = async () => {
      if (stopped || inFlight) return
      inFlight = true
      let hasActive = false
      try {
        const prior = jobsRef.current
        const priorByKey = new Map<string, JobRef>()
        for (const p of prior) priorByKey.set(p.kind + ':' + p.id, p)
        const activeMarks = prior.filter((j) => j.kind === 'mark' && activeJob(jobState(j.row)))
        hasActive = activeMarks.length > 0
        for (const mark of activeMarks) void retryMark(mark.id)
        const portraits = await api<Data[]>('/jobs')
        if (stopped) return
        transportFailures = 0
        setConnectionLost(false)
        const entries: JobRef[] = []
        for (const row of portraits as Data[]) {
          if (String(row.request_key ?? '').startsWith('portrait-patch/')) continue
          entries.push({
            id: String(row.id),
            kind: 'portrait',
            row: { ...recovery.portraits[row.request_key], ...row },
          })
        }
        for (const j of entries) {
          const st = jobState(j.row)
          if (activeJob(st)) hasActive = true
          if (settingsRef.current.notifications) {
            const before = priorByKey.get(j.kind + ':' + j.id)
            if (
              before &&
              activeJob(jobState(before.row)) &&
              (st === 'complete' || st === 'completed' || st === 'succeeded' || st === 'finished' || st === 'done')
            ) {
              notify('立绘已生成')
            }
          }
        }
        setJobs((old) => {
          const next = new Map(old.map((j) => [j.kind + ':' + j.id, j]))
          let changed = false
          for (const j of entries) {
            const key = j.kind + ':' + j.id
            const prev = next.get(key)
            if (
              !prev &&
              finishedJob(j.row) &&
              !(j.kind === 'portrait' && j.row.studio && recovery.activeAtClear?.includes(j.id)) &&
              Number(j.row.updated ?? j.row.created ?? 0) < queueCutoff.current
            ) {
              continue
            }
            const merged = prev ? { ...prev.row, ...j.row } : j.row
            if (jobRowChanged(prev?.row, merged)) {
              next.set(key, { ...j, row: merged })
              changed = true
            }
          }
          return changed ? [...next.values()] : old
        })
      } catch (error) {
        if (!stopped && backendDisconnected(error)) {
          if (++transportFailures >= 2) setConnectionLost(true)
        } else transportFailures = 0
      } finally {
        inFlight = false
        if (!stopped) {
          const nextDelay = transportFailures > 0
            ? 2500
            : hasActive
              ? (document.hidden ? 6000 : 2000)
              : document.hidden
                ? 20000
                : 8000
          schedule(nextDelay)
        }
      }
    }
    const wake = () => {
      if (stopped || document.hidden) return
      if (timer !== undefined) clearTimeout(timer)
      void poll()
    }
    wakeQueuePoll.current = wake
    window.addEventListener('focus', wake)
    document.addEventListener('visibilitychange', wake)
    void poll()
    return () => {
      stopped = true
      if (wakeQueuePoll.current === wake) wakeQueuePoll.current = null
      if (timer !== undefined) clearTimeout(timer)
      window.removeEventListener('focus', wake)
      document.removeEventListener('visibilitychange', wake)
    }
  }, [caps, notify, retryMark])
  const restoringPortrait = useMemo(() => {
    const freshPortraits = restorePortraitView && page === '03' && project?.id
      ? jobs.filter(j => j.kind === 'portrait' && j.row.studio?.project === project.id && j.row.studio.side === side &&
          recovery.portraits[j.row.request_key])
        .sort((a, b) => Number(b.row.created) - Number(a.row.created))
      : []
    const newest = freshPortraits[0]
    const splitId = newest?.row.studio?.split
    const recoveredSection = splitId ? recovery.selectedSections?.[splitId] ?? newest.row.studio.primarySection : undefined
    return (splitId
      ? freshPortraits.find(j => j.row.studio.split === splitId && j.row.studio.section === recoveredSection) ?? newest
      : newest)?.id ?? null
  }, [restorePortraitView, page, project?.id, jobs, side])
  return useMemo(() => ({
    page,
    upgradeDataTarget,
    dismissUpgradeDataTarget,
    visibleMark,
    go,
    leaveArtwork,
    project,
    projectRestoring,
    setProject,
    createProject,
    discardStandaloneEditor,
    workspaceRecovery,
    resolveWorkspaceRecovery,
    editorWorkspace,
    setEditorWorkspace,
    ensureProject,
    artworkCue,
    cueArtwork,
    openProject,
    saveWorkspace,
    getExitWork,
    finishExitWork,
    registerEditorSave,
    registerEditorReload,
    registerStudioFlush,
    projectSwitchStatus,
    discardCurrentWorkspace,
    saveEditor,
    isActiveProject,
    mutateProject,
    side,
    setSide,
    caps,
    models,
    settings,
    setSettings,
    applyInstallMode,
    notify,
    jobs,
    trackJob,
    submitStudioSplit,
    rememberPortraitSection,
    restoringPortrait,
    clearQueue,
    queueJobs,
    retryMark,
    refreshCapabilities,
    removeJob,
    items,
    removedItems,
    addItem,
    removeItem,
    openEditor,
    libraryPicker,
    pickLibraryGroups,
    openLibrarySaves,
    closeLibraryPicker,
    editorRequest,
    recoverySession,
    faceOptions,
    setFaceOptions,
    projectEpoch,
    lastProject,
    bootError,
    connectionLost,
    bootAttempt,
    capabilityReady,
    boot,
    refreshModels,
    retryModels,
  }), [
    page,
    upgradeDataTarget,
    dismissUpgradeDataTarget,
    go,
    project,
    projectRestoring,
    setProject,
    createProject,
    discardStandaloneEditor,
    workspaceRecovery,
    resolveWorkspaceRecovery,
    editorWorkspace,
    ensureProject,
    artworkCue,
    cueArtwork,
    openProject,
    saveWorkspace,
    getExitWork,
    finishExitWork,
    registerEditorSave,
    registerEditorReload,
    registerStudioFlush,
    projectSwitchStatus,
    discardCurrentWorkspace,
    saveEditor,
    isActiveProject,
    mutateProject,
    side,
    setSide,
    caps,
    models,
    settings,
    setSettings,
    applyInstallMode,
    notify,
    jobs,
    trackJob,
    submitStudioSplit,
    rememberPortraitSection,
    restoringPortrait,
    clearQueue,
    queueJobs,
    retryMark,
    refreshCapabilities,
    removeJob,
    items,
    removedItems,
    addItem,
    removeItem,
    openEditor,
    libraryPicker,
    pickLibraryGroups,
    openLibrarySaves,
    closeLibraryPicker,
    editorRequest,
    recoverySession,
    faceOptions,
    setFaceOptions,
    projectEpoch,
    lastProject,
    bootError,
    connectionLost,
    bootAttempt,
    capabilityReady,
    boot,
    refreshModels,
    retryModels,
  ])
}
const Context = createContext<ReturnType<typeof useAppState> | null>(null)
function AppStateProvider({ children }: { children: ReactNode }) {
  const notify = useContext(ToastDispatchContext)
  const value = useAppState(notify)
  return <Context.Provider value={value}>{children}</Context.Provider>
}
export function AppProvider({ children }: { children: ReactNode }) {
  return (
    <ToastProvider>
      <AppStateProvider>{children}</AppStateProvider>
    </ToastProvider>
  )
}
export function useApp() {
  const value = useContext(Context)
  if (!value) throw new Error('应用尚未初始化')
  return value
}
