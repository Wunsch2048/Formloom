import { version as appVersion } from '../package.json'
import release from '../../docs/release-2.4.3.json'
import { SeasonalBannerCard } from './SeasonalBannerCard'
import { Check, Choice, Info, Range, SelectMenu, SliderReset } from './controls'
import { RoboText, RoboUltraPill } from './RoboMaxBadge'
import wechatRewardQr from './design/wechat-reward-qr.webp'
import { DiagnosticButton } from './DiagnosticButton'
import { ContributorPlaqueModal } from './ContributorPlaque'
import { EngineEvolutionModal } from './EngineEvolutionModal'
import { MarkEvolutionModal } from './MarkEvolutionModal'
import { DevChronicleModal } from './DevChronicleModal'
import { describeAiModelsInstall, fetchAiModelsStatus, runInstallAiModels, type AiModelsProgress, type AiModelsStatus } from './aiModels'
import { StorageSettings } from './StorageSettings'
import { SmoothCollapse } from './motion/MicroPrimitives'
import { useState, useEffect, useLayoutEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { HsvControls, colorHex, rgbHex, type RGB } from './editorTools'
import { useModalFocus } from './useModalFocus'
import { installedEngine, markRoutes, portraitDevice } from './computeCapabilities'
import { WORKSPACE_MODULE_GROUPS, contrastForegroundForColor, normalizeCustomPages, pageAvailable, presetPagesForMode, resolveWorkspaceMode, startupPagesForSettings, surfaceReadableAccentColor, useApp } from './store'
import { api, changeDeliveryLocation, clearWorkingCopyEditor, hostEnvironmentPaths, openDataFolder, pickDirectory, pickFile, setPgsRoot, workingCopyEditor } from './api'
import type { HostEnvironmentPaths } from './api'
import { Seg, Switch } from './ui'
import type { Page, Settings, ThemeMode, WorkspaceMode } from './types'
type Relocation = { kind: 'delivery' | 'library'; directory: string }
export type UpdateIdentity = {
  version: string
  channel?: 'stable' | 'preview' | null
  build?: number | null
  catalog_sha256?: string | null
  exe_sha256?: string | null
}
export type UpdateInfo = {
  state: 'idle' | 'manual'
  checked_at?: number
  current_version?: string
  latest_version?: string
  current_identity?: UpdateIdentity | null
  latest_identity?: UpdateIdentity | null
  release_page?: string
  native_upgrade?: boolean
  notes?: string
  changelog?: string[]
  error?: string
}
export function formatBuildNo(build?: number | null): string {
  if (typeof build !== 'number' || !Number.isInteger(build) || build <= 0) return ''
  return String(build).padStart(2, '0')
}
export function formatIdentityShort(
  identity?: UpdateIdentity | null,
  fallbackVersion?: string,
  opts?: { explicitStable?: boolean; prefixV?: boolean },
): string {
  const ver = identity?.version || fallbackVersion || ''
  if (!ver) return ''
  if (identity?.channel === 'preview' && typeof identity.build === 'number' && identity.build > 0) {
    return `${ver} 预览 ${formatBuildNo(identity.build)}`
  }
  if (identity && identity.channel === null && identity.build === null) {
    return `${opts?.prefixV ? 'v' : ''}${ver}（身份异常）`
  }
  if (opts?.explicitStable) {
    return `${ver} 正式版`
  }
  return `${opts?.prefixV ? 'v' : ''}${ver}`
}
export function formatUpgradeSummary(info: UpdateInfo, fallbackCurrent: string): {
  currentLabel: string
  latestLabel: string
  pairLabel: string
  isSameVersionUpgrade: boolean
} {
  const curId = info.current_identity
  const latId = info.latest_identity
  const curVer = curId?.version || info.current_version || fallbackCurrent
  const latVer = latId?.version || info.latest_version || curVer
  const sameVer = Boolean(curVer && latVer && curVer === latVer)
  const explicitStable = Boolean(
    sameVer && curId?.channel === 'preview' && (latId?.channel === 'stable' || !latId?.channel),
  )
  const currentLabel = formatIdentityShort(curId, curVer, {
    prefixV: !sameVer && curId?.channel !== 'preview',
  })
  const latestLabel = formatIdentityShort(latId, latVer, {
    explicitStable,
    prefixV: !sameVer && latId?.channel !== 'preview',
  })
  return {
    currentLabel,
    latestLabel,
    pairLabel: `${currentLabel} → ${latestLabel}`,
    isSameVersionUpgrade: sameVer,
  }
}
function NumberSetting({
  value,
  min,
  max,
  label,
  change,
  onInvalid,
}: {
  value: number
  min: number
  max: number
  label: string
  change: (v: number) => void
  onInvalid?: (message: string) => void
}) {
  const [text, set] = useState(String(value))
  useEffect(() => set(String(value)), [value])
  const trimmed = text.trim()
  const parsed = Number(trimmed)
  const valid = Boolean(trimmed && Number.isInteger(parsed) && parsed >= min && parsed <= max)
  const invalid = !valid
  const rangeTip = `请输入 ${min}–${max} 之间的整数`
  const commit = () => {
    if (valid) {
      change(parsed)
    } else {
      set(String(value))
      onInvalid?.(`${label}需为 ${min}–${max} 之间的整数，已恢复为 ${value}`)
    }
  }
  return (
    <input
      className="num-input"
      type="number"
      value={text}
      min={min}
      max={max}
      aria-label={label}
      aria-invalid={invalid || undefined}
      data-tooltip={invalid ? rangeTip : undefined}
      style={invalid ? { borderColor: 'var(--danger-ink, var(--danger))' } : undefined}
      onChange={(e) => {
        const t = e.target.value
        set(t)
        const n = Number(t)
        if (t.trim() && Number.isInteger(n) && n >= min && n <= max) change(n)
      }}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur()
      }}
    />
  )
}
type ReleaseSection = { title: string; items: string[] }
type ReleaseDoc = {
  version: string
  date: string
  notes: string
  closing?: string
  changelog: string[]
  sections?: ReleaseSection[]
}
const releaseDoc = release as ReleaseDoc
const CURRENT_RELEASE_NOTES: {
  version: string
  date: string
  summary: string
  closing?: string
  sections: ReleaseSection[]
} = {
  version: releaseDoc.version,
  date: releaseDoc.date,
  summary: releaseDoc.notes,
  closing: releaseDoc.closing,
  sections:
    Array.isArray(releaseDoc.sections) && releaseDoc.sections.length > 0
      ? releaseDoc.sections
      : [
          { title: '高分屏 3D 视口与多屏窗口适配', items: releaseDoc.changelog.slice(0, 2) },
          { title: '编辑器、工作台与安装向导体验加固', items: releaseDoc.changelog.slice(2) },
        ],
}

const AFDIAN_URL = 'https://ifdian.net/a/Wunsch2048'

const PREVIEW_NOTES: Record<number, typeof CURRENT_RELEASE_NOTES> = {
  1: CURRENT_RELEASE_NOTES,
}

type PgsLocation = { path?: string | null; configured: boolean; available: boolean; next_path?: string | null; error?: string }

const CUSTOM_ACCENT_QUICK = [
  ['#F472B6', '樱花粉'],
  ['#06B6D4', '赛博青'],
  ['#FACC15', '赛道黄'],
  ['#818CF8', '星弥紫蓝'],
  ['#2DD4BF', '薄荷青'],
  ['#FB7185', '熔岩珊瑚'],
] as const

function normalizeAccentHex(raw: string | undefined, fallback = '#0EA5E9'): string {
  const s = (raw || '').trim().replace(/^#/, '')
  if (/^[0-9a-fA-F]{3}$/.test(s)) {
    return '#' + s.split('').map((c) => c + c).join('').toUpperCase()
  }
  if (/^[0-9a-fA-F]{6}$/.test(s)) {
    return '#' + s.toUpperCase()
  }
  return fallback
}

function CustomAccentPicker({
  anchor,
  extraAnchors,
  hex,
  onSelect,
  onClose,
}: {
  anchor: HTMLButtonElement
  extraAnchors?: Array<HTMLElement | null>
  hex: string
  onSelect: (nextHex: string) => void
  onClose: () => void
}) {
  const popRef = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ left: 16, top: 16 })
  const [liveHex, setLiveHex] = useState(hex)
  const [hexDraft, setHexDraft] = useState<string | null>(null)
  const [hexInvalid, setHexInvalid] = useState(false)
  const committedHexRef = useRef(hex)
  const previewActiveRef = useRef(false)
  const extraAnchorsRef = useRef(extraAnchors)
  extraAnchorsRef.current = extraAnchors

  useEffect(() => {
    committedHexRef.current = hex
    setLiveHex(hex)
  }, [hex])

  const closeAndFocusAnchor = () => {
    onClose()
    window.dispatchEvent(new CustomEvent('formloom:clear-tooltip'))
    anchor.focus({ preventScroll: true })
  }

  useModalFocus(popRef, true, closeAndFocusAnchor)

  useEffect(() => {
    return () => {
      if (!previewActiveRef.current) return
      previewActiveRef.current = false
      const root = document.documentElement
      if (root.dataset.accent !== 'custom') return
      const committed = committedHexRef.current
      const resolvedTheme: 'light' | 'dark' = root.dataset.theme === 'dark' ? 'dark' : 'light'
      root.style.setProperty('--nothing-red', committed)
      root.style.setProperty('--nothing-red-fg', contrastForegroundForColor(committed))
      root.style.setProperty('--nothing-red-ink', surfaceReadableAccentColor(committed, resolvedTheme))
    }
  }, [])

  useLayoutEffect(() => {
    const place = () => {
      const r = anchor.getBoundingClientRect()
      const vw = window.innerWidth
      const vh = window.innerHeight
      const w = popRef.current?.offsetWidth || 268
      const maxH = Math.max(200, vh - 24)
      const h = Math.min(popRef.current?.offsetHeight || 396, maxH)
      let left = Math.max(12, Math.min(vw - w - 12, r.right - w))
      let top: number
      if (r.bottom + h + 12 <= vh) {
        top = r.bottom + 8
      } else if (r.top - h - 12 >= 0) {
        top = r.top - h - 8
      } else {
        // Short viewport (e.g. 720p): place beside the anchor if room permits so anchor isn't covered
        if (r.left - w - 12 >= 12) {
          left = r.left - w - 10
        } else if (r.right + w + 12 <= vw) {
          left = r.right + 10
        }
        top = Math.max(12, Math.min(vh - h - 12, Math.round((vh - h) / 2)))
      }
      setPos({ left, top })
    }
    place()
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node
      if (popRef.current?.contains(target) || anchor.contains(target)) return
      if (extraAnchorsRef.current?.some((el) => el && el.contains(target))) return
      onClose()
    }
    window.addEventListener('pointerdown', onDown)
    return () => {
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
      window.removeEventListener('pointerdown', onDown)
    }
  }, [anchor, onClose])

  const handlePreview = (rgb: RGB | null) => {
    const next = rgb ? colorHex(rgb).toUpperCase() : committedHexRef.current
    previewActiveRef.current = Boolean(rgb)
    setLiveHex(next)
    const root = document.documentElement
    if (root.dataset.accent !== 'custom') return
    const resolvedTheme: 'light' | 'dark' = root.dataset.theme === 'dark' ? 'dark' : 'light'
    root.style.setProperty('--nothing-red', next)
    root.style.setProperty('--nothing-red-fg', contrastForegroundForColor(next))
    root.style.setProperty('--nothing-red-ink', surfaceReadableAccentColor(next, resolvedTheme))
  }

  const commitHex = (raw: string) => {
    const cleaned = raw.trim().replace(/^#/, '')
    if (!/^(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(cleaned)) {
      setHexInvalid(true)
      return
    }
    const normalized = normalizeAccentHex(cleaned, committedHexRef.current)
    previewActiveRef.current = false
    committedHexRef.current = normalized
    setHexDraft(null)
    setHexInvalid(false)
    setLiveHex(normalized)
    onSelect(normalized)
  }

  return createPortal(
    <div
      ref={popRef}
      className="fl-accent-popover"
      role="dialog"
      aria-label="自定义强调色"
      tabIndex={-1}
      style={{ left: pos.left, top: pos.top, maxHeight: 'calc(100vh - 24px)', overflowY: 'auto' }}
    >
      <div className="fl-accent-pop-head">
        <span className="fl-accent-pop-title">
          <i className="fl-accent-pop-swatch" style={{ background: liveHex }} aria-hidden="true" />
          <strong>自定义强调色</strong>
        </span>
        <button type="button" className="fl-accent-pop-close" aria-label="关闭拾色器" onClick={closeAndFocusAnchor}>
          ×
        </button>
      </div>
      <HsvControls
        value={rgbHex(hex)}
        apply={(rgb) => {
          const next = colorHex(rgb).toUpperCase()
          previewActiveRef.current = false
          committedHexRef.current = next
          setLiveHex(next)
          setHexDraft(null)
          setHexInvalid(false)
          onSelect(next)
        }}
        onPreview={handlePreview}
        disabled={false}
      />
      <div className="fl-accent-pop-hex">
        <span className="section-meta">HEX</span>
        <input
          className="text-input fl-accent-hex-input dot-num"
          value={hexDraft ?? liveHex}
          spellCheck={false}
          autoComplete="off"
          aria-label="自定义强调色 HEX 色号"
          aria-invalid={hexInvalid || undefined}
          style={hexInvalid ? { borderColor: 'var(--danger-ink, var(--danger))' } : undefined}
          onChange={(e) => {
            setHexDraft(e.target.value)
            setHexInvalid(false)
          }}
          onBlur={() => {
            if (hexDraft !== null) commitHex(hexDraft)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && hexDraft !== null) {
              e.preventDefault()
              commitHex(hexDraft)
            }
            if (e.key === 'Escape' && (hexDraft !== null || hexInvalid)) {
              e.preventDefault()
              e.stopPropagation()
              setHexDraft(null)
              setHexInvalid(false)
            }
          }}
        />
      </div>
      {hexInvalid && (
        <span
          role="alert"
          style={{ fontSize: 11, color: 'var(--danger-ink, var(--danger))', lineHeight: 1.35 }}
        >
          请输入 3 位或 6 位十六进制色号（如 #0EA5E9）
        </span>
      )}
      <div className="fl-accent-pop-quick">
        {CUSTOM_ACCENT_QUICK.map(([color, label]) => (
          <button
            key={color}
            type="button"
            className={'fl-accent-quick-dot' + (liveHex.toUpperCase() === color ? ' active' : '')}
            style={{ background: color }}
            aria-label={label}
            data-tooltip={`${label} ${color}`}
            onClick={() => {
              previewActiveRef.current = false
              committedHexRef.current = color
              setLiveHex(color)
              setHexDraft(null)
              setHexInvalid(false)
              onSelect(color)
            }}
          />
        ))}
      </div>
    </div>,
    document.body,
  )
}

export function Preferences({
  changeTheme,
  update, checkUpdate,
}: {
  changeTheme: (mode: ThemeMode) => void
  update: UpdateInfo
  checkUpdate: () => Promise<UpdateInfo>
}) {
  const { settings, setSettings, caps, capabilityReady, notify, refreshCapabilities, refreshModels, retryModels, applyInstallMode, page: useAppPage, editorWorkspace } = useApp(),
    [busy, setBusy] = useState(false)
  const [sources, setSources] = useState<{media_dir:string}[]>([])
  const [notesOpen, setNotesOpen] = useState(false)
  const notesDialogRef = useRef<HTMLDivElement>(null)
  useModalFocus(notesDialogRef, useAppPage === 'settings' && notesOpen, () => setNotesOpen(false))
  const [localLibLoc, setLocalLibLoc] = useState<{ directory: string; default_directory: string; custom: boolean; available: boolean; error?: string | null } | null>(null)
  const [libraryReadError, setLibraryReadError] = useState('')
  const [libraryRefresh, setLibraryRefresh] = useState(0)
  const [deliveryReady, setDeliveryReady] = useState(false)
  const [deliveryReadError, setDeliveryReadError] = useState('')
  const [deliveryRefresh, setDeliveryRefresh] = useState(0)
  const [deliveryStatus, setDeliveryStatus] = useState<{ available: boolean; error?: string | null }>({ available: true, error: null })
  const [mediaReadError, setMediaReadError] = useState('')
  const [mediaChecked, setMediaChecked] = useState(false)
  const [mediaStatus, setMediaStatus] = useState<{ dir: string; available: boolean | null; error?: string | null }>({ dir: '', available: null, error: null })
  const [mediaRefresh, setMediaRefresh] = useState(0)
  const [pendingDir, setPendingDir] = useState<Relocation | null>(null)
  const [pathMessage, setPathMessage] = useState<{ kind: Relocation['kind']; text: string; error?: boolean } | null>(null)
  const [plaqueOpen, setPlaqueOpen] = useState(false)
  const [engineEvoOpen, setEngineEvoOpen] = useState(false)
  const [markEvoOpen, setMarkEvoOpen] = useState(false)
  const [chronicleOpen, setChronicleOpen] = useState(false)
  const [qrZoomOpen, setQrZoomOpen] = useState(false)
  const qrDialogRef = useRef<HTMLDivElement>(null)
  useModalFocus(qrDialogRef, useAppPage === 'settings' && qrZoomOpen, () => setQrZoomOpen(false))
  const [accentPickerOpen, setAccentPickerOpen] = useState(false)
  const [resolvedDark, setResolvedDark] = useState(
    () => typeof document !== 'undefined' && document.documentElement.dataset.theme === 'dark',
  )
  useEffect(() => {
    if (useAppPage !== 'settings') return
    const sync = () => setResolvedDark(document.documentElement.dataset.theme === 'dark')
    sync()
    const obs = new MutationObserver(sync)
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    return () => obs.disconnect()
  }, [useAppPage])
  const collectDirtyPages = (): Page[] => {
    const win = window as unknown as Record<string, unknown>
    const dirty: Page[] = []
    if (win.__FORMLOOM_EDITOR_RECOVERY_PENDING__ || win.__FORMLOOM_EDITOR_DIRTY__ || editorWorkspace?.dirty) {
      dirty.push('06')
    }
    if (win.__FORMLOOM_ARTWORK_DIRTY__) dirty.push('02')
    if (win.__FORMLOOM_PATCH_RUNNING__ || win.__FORMLOOM_PATCH_DIRTY__) dirty.push('03')
    if (win.__FORMLOOM_LIVERY3D_DIRTY__) dirty.push('livery3d')
    return dirty
  }
  const guardHiddenPages = async (nextScope: Pick<Settings, 'workspaceMode' | 'simpleMode' | 'customPages'>): Promise<boolean> => {
    const win = window as unknown as Record<string, unknown>
    if (!pageAvailable('06', nextScope)) {
      if (win.__FORMLOOM_EDITOR_RECOVERY_PENDING__) {
        notify('贴图编辑器尚有待恢复的贴图，请先处理后再隐藏贴图编辑器')
        return false
      }
      if (win.__FORMLOOM_EDITOR_DIRTY__ || editorWorkspace?.dirty) {
        notify('贴图编辑器尚有未保存的图层修改，请先保存后再隐藏贴图编辑器')
        return false
      }
    }
    if (!pageAvailable('02', nextScope) && win.__FORMLOOM_ARTWORK_DIRTY__) {
      notify('抠图配色尚有未应用的修改，请先应用或清空后再隐藏抠图配色')
      return false
    }
    if (!pageAvailable('03', nextScope)) {
      if (win.__FORMLOOM_PATCH_RUNNING__) {
        notify('立绘局部补画任务正在运行，请等待完成后再隐藏立绘生图')
        return false
      }
      if (win.__FORMLOOM_PATCH_DIRTY__) {
        notify('立绘局部精修尚有未提交的圈选区域，请先处理后再隐藏立绘生图')
        return false
      }
    }
    if (!pageAvailable('livery3d', nextScope) && win.__FORMLOOM_LIVERY3D_DIRTY__) {
      notify('涂装编辑器尚有未保存的漆面或图层修改，请先保存或放弃后再隐藏涂装编辑器')
      return false
    }
    return true
  }
  const customAccentBtnRef = useRef<HTMLButtonElement>(null)
  const customHexPillRef = useRef<HTMLButtonElement>(null)
  const customHex = normalizeAccentHex(settings.customAccent, '#0EA5E9')
  const [editorPath, setEditorPath] = useState('')
  const [pgs, setPgs] = useState<PgsLocation | null>(null)
  const [pgsError, setPgsError] = useState(false)
  const [pgsRead, setPgsRead] = useState(0)
  const [hostEnv, setHostEnv] = useState<HostEnvironmentPaths | null>(null)
  const [envRefresh, setEnvRefresh] = useState(0)
  const [healthExpanded, setHealthExpanded] = useState<boolean | null>(null)
  useEffect(() => {
    if (useAppPage !== 'settings') return
    let alive = true
    void hostEnvironmentPaths().then(info => {
      if (alive) setHostEnv(info)
    }).catch(() => {
      if (alive) setHostEnv(null)
    })
    return () => { alive = false }
  }, [useAppPage, envRefresh])
  useEffect(() => {
    if (useAppPage !== 'settings') return
    let live = true
    const read = () => {
      void api<PgsLocation>('/vehicles/player-garage/location').then(current => {
        if (live) { setPgs(current); setPgsError(false) }
      }).catch(() => { if (live) { setPgs(null); setPgsError(true) } })
    }
    read()
    window.addEventListener('focus', read)
    return () => { live = false; window.removeEventListener('focus', read) }
  }, [useAppPage, pgsRead, caps?.api_version])
  const nextPgs = pgs ? (pgs.next_path === null ? '' : pgs.next_path ?? '') : settings.pgsPath
  const pgsPending = Boolean(
    pgs &&
    pgs.next_path !== null &&
    (pgs.configured !== !!nextPgs ||
      (pgs.configured && pgs.path?.toLowerCase() !== nextPgs.toLowerCase())),
  )
  useEffect(() => {
    if (useAppPage !== 'settings') return
    let alive = true
    void workingCopyEditor().then(path => { if (alive) setEditorPath(path || '') }).catch(() => {
      if (alive) setEditorPath('')
    })
    return () => { alive = false }
  }, [useAppPage])
  const [modelsStatus, setModelsStatus] = useState<AiModelsStatus | null>(null)
  const [modelsBusy, setModelsBusy] = useState(false)
  const [modelsProg, setModelsProg] = useState<AiModelsProgress | null>(null)

  useEffect(() => {
    if (useAppPage !== 'settings') return
    let alive = true
    void fetchAiModelsStatus().then((st) => {
      if (alive) setModelsStatus(st)
    })
    const onModelsChanged = (ev: Event) => {
      const detail = (ev as CustomEvent<AiModelsStatus | null>).detail
      if (detail) {
        setModelsStatus(detail)
      } else {
        void fetchAiModelsStatus().then((st) => {
          if (alive && st) setModelsStatus(st)
        })
      }
    }
    window.addEventListener('formloom:ai-models-changed', onModelsChanged)
    return () => {
      alive = false
      window.removeEventListener('formloom:ai-models-changed', onModelsChanged)
    }
  }, [useAppPage])

  async function installOptionalModels() {
    if (modelsBusy) return
    const win = window as unknown as Record<string, unknown>
    win.__FORMLOOM_MODELS_INSTALLING__ = true
    setModelsBusy(true)
    setModelsProg({ phase: 'prepare', message: '正在准备下载本地 AI 抠图模型…', completed_bytes: 0, total_bytes: 0 })
    try {
      const next = await runInstallAiModels((p) => setModelsProg(p))
      setModelsStatus(next)
      const prevMode = resolveWorkspaceMode(settings)
      const keepManual = prevMode !== 'full' && settings.simpleModePreference === 'manual'
      applyInstallMode(next.mode)
      await retryModels()
      window.dispatchEvent(new CustomEvent('formloom:ai-models-changed', { detail: next }))
      notify(keepManual
        ? '本地 AI 抠图模型已补装，可在设置中切回完整工作站使用抠图配色'
        : '本地 AI 抠图模型已补装完成，抠图配色现已可用')
    } catch (err) {
      notify('补装本地 AI 模型失败：' + String(err))
      void fetchAiModelsStatus().then((st) => {
        if (st) setModelsStatus(st)
      }).catch(() => {})
    } finally {
      win.__FORMLOOM_MODELS_INSTALLING__ = false
      setModelsBusy(false)
      setModelsProg(null)
    }
  }
  const currentIdentity = update.current_identity
  const appVer = currentIdentity?.version || update.current_version || appVersion
  const previewBuildBadge =
    currentIdentity?.channel === 'preview' && typeof currentIdentity.build === 'number' && currentIdentity.build > 0
      ? `预览 · 构建 ${formatBuildNo(currentIdentity.build)}`
      : null
  const identityBroken = Boolean(currentIdentity && currentIdentity.channel === null && currentIdentity.build === null)
  const latestTargetVer = update.latest_identity?.version || update.latest_version
  const updateAvailable = !update.error && update.state === 'manual' && !!latestTargetVer
  const upgradeLabels = formatUpgradeSummary(update, appVer)
  const updateSummary = update.error
    ? (identityBroken ? '软件身份异常' : '未能确认版本')
    : updateAvailable
      ? `可更新至 ${upgradeLabels.latestLabel}`
      : update.checked_at
        ? '已是最新'
        : '尚未检查'
  // engine_id identifies build content. Both compute backends ship the same algorithms.
  const engineVer = 'Formloom 1.2'
  const markEngineVer = 'Mark 2.1'
  const enginePkg = installedEngine(caps)
  const portrait = portraitDevice(caps)
  const markRouteInfo = markRoutes(caps)
  async function openExternal(url: string) {
    try {
      await api('/system/open-url', { url })
    } catch {
      window.open(url, '_blank', 'noopener,noreferrer')
    }
  }
  async function copyHeybox() {
    try {
      await navigator.clipboard.writeText('43957618')
      notify('已复制小黑盒 ID：43957618（红棱镜RedPrism）')
    } catch {
      notify('小黑盒：红棱镜RedPrism · ID 43957618')
    }
  }
  async function changeLibrary(value: string) {
    if (!value) return
    setBusy(true)
    try {
      const result = await api('/vehicles/index', { media_dir: value })
      setSettings({ mediaPath: result.media_dir })
      setMediaRefresh(n => n + 1)
      window.dispatchEvent(new Event('formloom:vehicle-index'))
    } catch (error) { notify(String(error)) }
    finally { setBusy(false) }
  }
  async function applyLocation(target: Relocation, migrate: boolean) {
    if (target.kind === 'library' && migrate && !localLibLoc?.available) {
      setPathMessage({kind: 'library', text: '原贴图库不可用，无法复制备份。请先接回原目录或选择仅切换。', error: true})
      return
    }
    setBusy(true)
    setPathMessage(null)
    try {
      if (target.kind === 'library') {
        const result = await api('/vinyl-library/location', {directory:target.directory, migrate})
        setLocalLibLoc({ directory:result.directory, default_directory:result.default_directory, custom:!!result.custom, available: Boolean(result.available), error: result.error || null })
        setLibraryReadError('')
        setPathMessage({kind: target.kind, text: result.migrated ? '已复制现有备份并切换贴图库，原库已保留。'
          : migrate ? '贴图库已切换，无需复制。' : '贴图库已切换，旧目录中的备份仍在原处。'})
      } else {
        const result = await changeDeliveryLocation(target.directory, settings.deliveryPath || '', migrate)
        setSettings({deliveryPath:result.directory})
        setDeliveryReadError('')
        setDeliveryRefresh(value => value + 1)
        setPathMessage({kind: target.kind, text:migrate
          ? `已复制 ${result.migrated} 个成品，目标目录已有 ${result.retained} 个相同成品，跳过 ${result.skipped} 个文件。原件全部保留在旧目录。`
          : '已更新以后导出的默认目录，现有文件仍在原处。'})
      }
      setPendingDir(null)
    } catch (error) {
      if (target.kind === 'delivery') setDeliveryRefresh(value => value + 1)
      setPathMessage({kind: target.kind, text:error instanceof Error ? error.message : String(error), error:true})
    } finally {
      setBusy(false)
    }
  }
  async function chooseLocation(kind: Relocation['kind'], migrate: boolean) {
    if (busy) return
    setBusy(true)
    setPendingDir(null)
    setPathMessage(null)
    try {
      const directory = await pickDirectory()
      if (directory === null) return
      const target = {kind, directory}
      if (migrate) setPendingDir(target)
      else await applyLocation(target, false)
    } catch (error) { setPathMessage({kind, text:error instanceof Error ? error.message : String(error), error:true}) }
    finally { setBusy(false) }
  }
  useEffect(() => {
    if (useAppPage !== 'settings') return
    let active = true
    void api('/vehicles/sources').then(data => { if (active) setSources(data.sources || []) }).catch(() => {})
    void api<{ media_dir?: string | null; media_available?: boolean | null; media_error?: string | null }>('/vehicles/index')
      .then(data => {
        if (!active || !data) return
        setMediaReadError('')
        setMediaStatus({
          dir: data.media_dir || '',
          available: typeof data.media_available === 'boolean' ? data.media_available : null,
          error: data.media_error || null,
        })
        setMediaChecked(true)
      })
      .catch(() => {
        if (active) {
          setMediaReadError('未能读取游戏安装目录（media），请检查本地引擎后重新检测。')
          setMediaChecked(true)
        }
      })
    return () => { active = false }
  }, [useAppPage, mediaRefresh])
  useEffect(() => {
    if (useAppPage !== 'settings') return
    let active = true
    void api('/vinyl-library/location').then(data => {
      if (active && data?.directory) {
        setLocalLibLoc({ directory: data.directory, default_directory: data.default_directory, custom: Boolean(data.custom), available: Boolean(data.available), error: data.error || null })
        setLibraryReadError('')
      }
    }).catch(error => {
      if (active) {
        setLibraryReadError(error instanceof Error ? error.message : String(error))
        setLocalLibLoc(null)
      }
    })
    return () => { active = false }
  }, [useAppPage, libraryRefresh])
  useEffect(() => {
    if (useAppPage !== 'settings') return
    let current = true
    setDeliveryReady(false)
    void api<{ directory: string | null; available?: boolean; error?: string | null }>('/vinyl-library/native-deliveries/location').then(result => {
      if (!current) return
      // A null receipt belongs to a user who has only the older desktop preference.
      if (typeof result.directory === 'string') setSettings({ deliveryPath: result.directory })
      setDeliveryStatus({ available: result.available !== false, error: result.error || null })
      setDeliveryReady(true)
      setDeliveryReadError('')
    }).catch(error => {
      if (current) setDeliveryReadError(error instanceof Error ? error.message : String(error))
    })
    return () => { current = false }
  }, [useAppPage, deliveryRefresh, setSettings])
  async function storePgs(value: string) {
    if (busy) return
    setBusy(true)
    try {
      await setPgsRoot(value)
      setSettings({ pgsPath: value })
      setPgs(current => current && { ...current, next_path: value })
      setPgsRead(n => n + 1)
      notify('存档目录将在下次启动时生效')
    } catch (e) {
      notify(String(e))
    } finally {
      setBusy(false)
    }
  }
  async function updateUdpPort(v: number) {
    setSettings({ udpPort: v })
    try {
      const tele = await api<{ state?: string; port?: number }>('/vehicles/telemetry')
      if (tele && tele.state && tele.state !== 'stopped' && Number(tele.port) !== v) {
        await api('/vehicles/telemetry/listen', { port: v })
        notify(`自动识车监听已同步重绑至端口 ${v}`)
      }
    } catch (e) {
      notify(`端口已更新为 ${v}，但同步重绑当前自动识车监听失败（${e instanceof Error ? e.message : String(e)}），请到选车页重新开启监听`)
    }
  }
  const paths: [
    keyof Pick<Settings, 'pgsPath' | 'deliveryPath' | 'psPath' | 'mediaPath'>,
    string,
    string,
    string,
  ][] = [
    [
      'pgsPath',
      'FH6 本地存档目录',
      '自动检测（C:\\XboxGames\\GameSave\\pgs）',
      '用于车库同步、贴图库与写入游戏。进入选车页后自动检查存档，读取器就绪且账号确定时会把车辆和游戏收藏同步到本机。更改目录后须重启。',
    ],
    [
      'mediaPath',
      'FH6 游戏安装目录（media）',
      '例如：Steam\\steamapps\\common\\ForzaHorizon6\\media',
      'FH6 游戏安装目录下的 media 文件夹，用于加载 3D 车壳模型与改件投影（不同于上方存档目录）。',
    ],
    [
      'deliveryPath',
      '导出保存目录',
      '系统下载目录',
      '在导出页打包压缩包时的默认保存目录，留空则保存到系统「下载」文件夹。',
    ],
    [
      'psPath',
      '外部 Photoshop 路径',
      '选填（指定 Photoshop.exe）',
      '选填。仅当你需要从软件内一键用 Photoshop 打开原图编辑时才需指定。',
    ],
  ]
  const [ultraOpen, setUltraOpen] = useState(false)
  const [confirmed, setConfirmed] = useState(false)
  const [ultraHighlight, setUltraHighlight] = useState(false)
  const ultraDialog = useRef<HTMLDivElement>(null)
  const ultraRowRef = useRef<HTMLDivElement>(null)
  const ultraMax = caps?.ultra_layers?.supported ? Number(caps.ultra_layers.max_capacity) : 0
  useModalFocus(ultraDialog, useAppPage === 'settings' && ultraOpen, () => setUltraOpen(false))
  useEffect(() => {
    if (useAppPage === 'settings') return
    setQrZoomOpen(false)
    setAccentPickerOpen(false)
    setUltraOpen(false)
    setNotesOpen(false)
    setPlaqueOpen(false)
    setEngineEvoOpen(false)
    setMarkEvoOpen(false)
    setChronicleOpen(false)
  }, [useAppPage])
  useEffect(() => {
    let timer: number | undefined
    const onFocusUltra = () => {
      const row = ultraRowRef.current
      if (!row) return
      row.scrollIntoView({ behavior: 'smooth', block: 'center' })
      setUltraHighlight(true)
      window.clearTimeout(timer)
      timer = window.setTimeout(() => setUltraHighlight(false), 1400)
      row.querySelector<HTMLButtonElement>('button[role="switch"]')?.focus({ preventScroll: true })
    }
    window.addEventListener('formloom:focus-ultra', onFocusUltra)
    return () => {
      window.removeEventListener('formloom:focus-ultra', onFocusUltra)
      window.clearTimeout(timer)
    }
  }, [])
  function locationFeedback(kind: Relocation['kind']) {
    const target = pendingDir?.kind === kind ? pendingDir : null
    const message = pathMessage?.kind === kind ? pathMessage : null
    return <>
      <SmoothCollapse open={Boolean(target)}>
        {target && <div className="fl-storage-preview" role="group" aria-label={kind === 'library' ? '确认切换贴图库' : '确认迁移已有导出'}>
          <div className="toggle-row fl-storage-path">
            <span className="ctrl-label">目标目录</span>
            <span>{target.directory || localLibLoc?.default_directory}</span>
          </div>
          <p className="fl-storage-status">{kind === 'library'
            ? localLibLoc?.available ? '复制当前贴图备份并切换到目标库，原库保留。'
              : '原贴图库不可用，无法复制备份。可仅切换到默认库，若默认库缺失会新建空库。'
            : settings.deliveryPath
              ? '复制并核对能确认来自织形的成品，随后切换导出目录。旧目录中的文件全部保留。'
              : '从系统下载目录复制并核对能确认来自织形的成品。原文件全部保留。'}</p>
          <div className="fl-storage-actions">
            <button type="button" className="btn-secondary" disabled={busy}
              onClick={() => { setPendingDir(null); setPathMessage(null) }}>取消</button>
            {kind === 'library' && !target.directory && <button type="button" className="btn-secondary" disabled={busy}
              onClick={() => void applyLocation(target, false)}>仅切换到默认库</button>}
            <button type="button" className="btn-primary" disabled={busy || (kind === 'library' ? !localLibLoc?.available : !deliveryReady)} onClick={() => void applyLocation(target, true)}>
              {busy ? '处理中…' : kind === 'library' ? '复制备份并切换' : '确认迁移已有导出'}
            </button>
          </div>
        </div>}
      </SmoothCollapse>
      {message && <div className="fl-storage-status" role={message.error ? 'alert' : 'status'}>{message.text}</div>}
    </>
  }
  function formatFreeSpace(bytes: number | null | undefined) {
    if (typeof bytes !== 'number' || !Number.isFinite(bytes)) return ''
    if (bytes >= 1024 ** 3) return `${(bytes / (1024 ** 3)).toFixed(1)} GiB`
    return `${Math.max(1, Math.round(bytes / (1024 ** 2)))} MiB`
  }
  async function copyWhitelistPaths() {
    const text = hostEnv?.whitelist_text || ''
    if (!text) {
      notify('未能读取程序或数据目录路径')
      return
    }
    try {
      await navigator.clipboard.writeText(text)
      notify('已复制程序与数据目录路径，可粘贴添加到安全软件白名单')
    } catch {
      notify('未能复制到剪贴板，请在页面下方查看路径')
    }
  }
  function focusSettingInput(id: string) {
    const el = document.getElementById(id)
    if (!el) return
    el.scrollIntoView({ behavior: 'smooth', block: 'center' })
    el.focus({ preventScroll: true })
  }
  function runFullHealthCheck() {
    void refreshCapabilities()
    setEnvRefresh(n => n + 1)
    setPgsRead(n => n + 1)
    setMediaRefresh(n => n + 1)
    setLibraryRefresh(n => n + 1)
    setDeliveryRefresh(n => n + 1)
    void fetchAiModelsStatus().then(st => setModelsStatus(st)).catch(() => {})
    notify('正在重新检测本机环境状态…')
  }
  const activeMode = resolveWorkspaceMode(settings)
  type HealthLevel = 'ok' | 'warn' | 'error'
  type HealthRow = {
    id: string
    label: string
    level: HealthLevel
    detail: string
    actionLabel?: string
    onAction?: () => void
  }
  const healthRows: HealthRow[] = [
    (() => {
      if (!hostEnv) return { id: 'program', label: '程序目录与空间', level: 'ok', detail: '正在检查程序安装路径…' }
      const freeText = formatFreeSpace(hostEnv.program_disk_free_bytes)
      if (hostEnv.program_in_temp) {
        return {
          id: 'program', label: '程序目录与空间', level: 'error',
          detail: `当前位于系统临时目录（${hostEnv.program_dir}），请完整解压到普通文件夹（如 D:\\Formloom）`,
        }
      }
      if (hostEnv.program_disk_free_bytes != null && hostEnv.program_disk_free_bytes < 2 * 1024 ** 3) {
        return {
          id: 'program', label: '程序目录与空间', level: 'warn',
          detail: `所在磁盘剩余空间偏低（剩 ${freeText}）`,
        }
      }
      return {
        id: 'program', label: '程序目录与空间', level: 'ok',
        detail: freeText ? `正常 · 剩 ${freeText}` : '正常',
      }
    })(),
    (() => {
      if (!hostEnv) return { id: 'data', label: '主数据目录', level: 'ok', detail: '正在核对数据目录…' }
      if (hostEnv.data_error) {
        return { id: 'data', label: '主数据目录', level: 'error', detail: hostEnv.data_error }
      }
      const freeText = formatFreeSpace(hostEnv.data_disk_free_bytes)
      if (hostEnv.data_disk_free_bytes != null && hostEnv.data_disk_free_bytes < 3 * 1024 ** 3) {
        return {
          id: 'data', label: '主数据目录', level: 'warn',
          detail: `剩余空间偏低（剩 ${freeText}），生图缓存与备份可能受限`,
          actionLabel: '打开目录', onAction: () => void openDataFolder().catch(e => notify(String(e))),
        }
      }
      return {
        id: 'data', label: '主数据目录', level: 'ok',
        detail: freeText ? `正常 · 剩 ${freeText}` : '正常',
        actionLabel: '打开目录', onAction: () => void openDataFolder().catch(e => notify(String(e))),
      }
    })(),
    (() => {
      if (libraryReadError) {
        return {
          id: 'library', label: '贴图本地库', level: 'error', detail: libraryReadError,
          actionLabel: '定位设置', onAction: () => focusSettingInput('settings-library-dir'),
        }
      }
      if (localLibLoc && !localLibLoc.available) {
        return {
          id: 'library', label: '贴图本地库', level: 'error',
          detail: localLibLoc.error || `目录不可用（${localLibLoc.directory}）`,
          actionLabel: '定位设置', onAction: () => focusSettingInput('settings-library-dir'),
        }
      }
      return {
        id: 'library', label: '贴图本地库', level: 'ok',
        detail: localLibLoc ? (localLibLoc.custom ? '自定义目录可用' : '默认目录可用') : '正在检查…',
      }
    })(),
    (() => {
      if (pgsError) {
        return {
          id: 'pgs', label: 'FH6 本地存档目录', level: 'error', detail: '未能读取存档目录状态',
          actionLabel: '定位设置', onAction: () => focusSettingInput('settings-pgsPath'),
        }
      }
      if (pgs && !pgs.available) {
        return {
          id: 'pgs', label: 'FH6 本地存档目录', level: 'warn',
          detail: pgs.error || (pgs.configured && pgs.path ? `指定目录不可用（${pgs.path}）` : '未检测到本地存档，不影响手绘与离线导出'),
          actionLabel: '定位设置', onAction: () => focusSettingInput('settings-pgsPath'),
        }
      }
      if (pgsPending) {
        return {
          id: 'pgs', label: 'FH6 本地存档目录', level: 'warn', detail: '已更改目录，将在下次重启后生效',
        }
      }
      return {
        id: 'pgs', label: 'FH6 本地存档目录', level: 'ok',
        detail: pgs ? '已就绪' : '正在检查…',
      }
    })(),
    (() => {
      if (mediaReadError) {
        return {
          id: 'media', label: 'FH6 游戏安装目录（media）', level: 'error', detail: mediaReadError,
          actionLabel: '定位设置', onAction: () => focusSettingInput('settings-mediaPath'),
        }
      }
      if (!mediaChecked) {
        return {
          id: 'media', label: 'FH6 游戏安装目录（media）', level: 'ok',
          detail: '正在检查…',
        }
      }
      if (mediaStatus.available === false) {
        return {
          id: 'media', label: 'FH6 游戏安装目录（media）', level: 'warn',
          detail: mediaStatus.error || (mediaStatus.dir || settings.mediaPath ? `目录不可用（${mediaStatus.dir || settings.mediaPath}）` : '未检测到游戏安装目录（media）'),
          actionLabel: '定位设置', onAction: () => focusSettingInput('settings-mediaPath'),
        }
      }
      if (mediaStatus.available === null && activeMode === 'full') {
        return {
          id: 'media', label: 'FH6 游戏安装目录（media）', level: 'warn',
          detail: '尚未读取游戏 media 目录（3D 预览与车壳裁切需要）',
          actionLabel: '定位设置', onAction: () => focusSettingInput('settings-mediaPath'),
        }
      }
      return {
        id: 'media', label: 'FH6 游戏安装目录（media）', level: 'ok',
        detail: mediaStatus.available === true ? '已索引可用' : '当前模式按需使用',
      }
    })(),
    (() => {
      const needPortrait = pageAvailable('03', settings)
      const needModels = activeMode === 'full'
      if (needPortrait && capabilityReady && (!portrait.ready || !(caps?.modes?.quality?.max_capacity > 0))) {
        return {
          id: 'engine', label: '计算引擎与 AI 模型', level: 'error',
          detail: portrait.ready ? '立绘计算能力尚未就绪' : portrait.warning || '立绘生图引擎未就绪',
          actionLabel: '重新检测', onAction: () => void refreshCapabilities(),
        }
      }
      if (needModels && modelsStatus && modelsStatus.status !== 'installed') {
        return {
          id: 'engine', label: '计算引擎与 AI 模型', level: 'warn',
          detail: '未安装本地 AI 抠图模型，抠图配色暂不可用',
          actionLabel: modelsBusy ? '补装中…' : '立即补装',
          onAction: modelsBusy ? undefined : () => void installOptionalModels(),
        }
      }
      if (deliveryReadError || (deliveryReady && !deliveryStatus.available)) {
        return {
          id: 'engine', label: '导出交付与引擎', level: 'warn',
          detail: deliveryReadError || deliveryStatus.error || '导出保存目录不可用',
          actionLabel: '定位设置', onAction: () => focusSettingInput('settings-deliveryPath'),
        }
      }
      return {
        id: 'engine', label: '计算引擎与 AI 模型', level: 'ok',
        detail: capabilityReady
          ? `${enginePkg.shortLabel}${modelsStatus?.status === 'installed' ? ' · AI 模型就绪' : ''}`
          : '正在检查计算引擎…',
      }
    })(),
  ]
  const issueCount = healthRows.filter(row => row.level !== 'ok').length
  const hasHealthError = healthRows.some(row => row.level === 'error')
  const showHealthDetails = healthExpanded ?? issueCount > 0
  return (
    <div className="settings-grid">
      <div className={'panel fl-env-health-panel' + (hasHealthError ? ' is-error' : issueCount > 0 ? ' is-warn' : ' is-ok')}>
        <div className="fl-env-health-bar">
          <div className="fl-env-health-summary">
            <span className={'fl-env-dot is-' + (hasHealthError ? 'error' : issueCount > 0 ? 'warn' : 'ok')} aria-hidden="true" />
            <strong className="section-title">环境体检</strong>
            <span className="section-meta">
              {issueCount === 0
                ? `${healthRows.length} / ${healthRows.length} 项全部正常`
                : `发现 ${issueCount} 项需要关注`}
            </span>
          </div>
          <div className="fl-env-health-actions">
            {hostEnv?.whitelist_text && (
              <button type="button" className="btn-secondary btn-compact" disabled={busy} onClick={() => void copyWhitelistPaths()}>
                复制白名单路径
              </button>
            )}
            <button type="button" className="btn-secondary btn-compact" disabled={busy} onClick={runFullHealthCheck}>
              重新体检
            </button>
            <button
              type="button"
              className="btn-secondary btn-compact"
              aria-expanded={showHealthDetails}
              onClick={() => setHealthExpanded(!showHealthDetails)}
            >
              {showHealthDetails ? '收起' : '展开详情'}
            </button>
          </div>
        </div>
        <SmoothCollapse open={showHealthDetails} gapTop={12}>
          <div className="fl-env-health-grid" role="list" aria-label="本机环境体检项">
            {healthRows.map(row => (
              <div key={row.id} className={'fl-env-health-item is-' + row.level} role="listitem">
                <div className="fl-env-health-item-head">
                  <span className={'fl-env-dot is-' + row.level} aria-hidden="true" />
                  <strong className="fl-env-health-item-title">{row.label}</strong>
                  {row.actionLabel && row.onAction && (
                    <button type="button" className="btn-secondary btn-compact" onClick={row.onAction}>
                      {row.actionLabel}
                    </button>
                  )}
                </div>
                <span className={'fl-env-health-item-detail' + (row.level === 'error' ? ' fl-ed-danger' : row.level === 'warn' ? ' fl-warn' : ' section-meta')}>
                  {row.detail}
                </span>
              </div>
            ))}
          </div>
        </SmoothCollapse>
      </div>
      <div className="panel fl-settings-panel">
        <div className="section-head">
          <span className="section-title">外观与启动</span>
        </div>
        <div className="ctrl-card">
          <div className="toggle-row">
            <span className="ctrl-label">主题模式</span>
            <Seg
              value={settings.theme}
              options={[
                { value: 'light', label: '日间' },
                { value: 'dark', label: '夜间' },
                { value: 'system', label: '跟随系统' },
              ]}
              onChange={changeTheme}
            />
          </div>
          <div className="divider" />
          {(
            [
              ['splash', '启动点阵动画'],
              ['notifications', '完成通知'],
            ] as const
          ).map(([key, label]) => (
            <div key={key} className="toggle-row">
              <span className="ctrl-label">{label}</span>
              <Switch
                label={label}
                checked={settings[key]}
                onChange={(v) => setSettings({ [key]: v })}
              />
            </div>
          ))}
          <div className="divider" />
          <div className="toggle-row">
            <span className="ctrl-label">点睛强调色</span>
            <div className="fl-accent-swatches" role="radiogroup" aria-label="点睛强调色">
              {(
                resolvedDark
                  ? ([
                      ['red', 'Nothing 红', '#FF443A'],
                      ['orange', '竞速橙', '#FB923C'],
                      ['blue', '电光蓝', '#3B82F6'],
                      ['emerald', '翡翠绿', '#34D399'],
                      ['violet', '紫罗兰', '#A78BFA'],
                      ['mono', '极简黑白', '#E5E7EB'],
                    ] as const)
                  : ([
                      ['red', 'Nothing 红', '#E8352E'],
                      ['orange', '竞速橙', '#F97316'],
                      ['blue', '电光蓝', '#2563EB'],
                      ['emerald', '翡翠绿', '#10B981'],
                      ['violet', '紫罗兰', '#7C3AED'],
                      ['mono', '极简黑白', '#111317'],
                    ] as const)
              ).map(([id, name, color]) => (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  aria-checked={(settings.accentColor || 'red') === id}
                  aria-label={name}
                  data-tooltip={name}
                  className={'fl-accent-dot' + ((settings.accentColor || 'red') === id ? ' active' : '')}
                  style={{ '--swatch': color } as React.CSSProperties}
                  onClick={() => {
                    setAccentPickerOpen(false)
                    setSettings({ accentColor: id })
                  }}
                />
              ))}
              <button
                ref={customAccentBtnRef}
                type="button"
                role="radio"
                aria-checked={settings.accentColor === 'custom'}
                aria-expanded={accentPickerOpen}
                aria-label="自定义强调色"
                data-tooltip={settings.accentColor === 'custom' ? `自定义强调色 ${customHex} · 点击调整` : '自定义强调色'}
                className={
                  'fl-accent-dot is-custom' +
                  (settings.accentColor === 'custom' ? ' active is-picked' : '')
                }
                style={{ '--swatch': customHex } as React.CSSProperties}
                onClick={() => {
                  if (settings.accentColor !== 'custom') {
                    setSettings({ accentColor: 'custom', customAccent: customHex })
                    setAccentPickerOpen(true)
                  } else {
                    setAccentPickerOpen((v) => !v)
                  }
                }}
              />
              {settings.accentColor === 'custom' && (
                <button
                  ref={customHexPillRef}
                  type="button"
                  className="fl-accent-hex-pill dot-num"
                  aria-expanded={accentPickerOpen}
                  data-tooltip={accentPickerOpen ? '点击关闭圆环拾色器' : '点击打开圆环拾色器'}
                  onClick={() => setAccentPickerOpen((v) => !v)}
                >
                  {customHex}
                </button>
              )}
              {useAppPage === 'settings' && accentPickerOpen && customAccentBtnRef.current && (
                <CustomAccentPicker
                  anchor={customAccentBtnRef.current}
                  extraAnchors={[customHexPillRef.current]}
                  hex={customHex}
                  onSelect={(nextHex) => setSettings({ accentColor: 'custom', customAccent: nextHex })}
                  onClose={() => setAccentPickerOpen(false)}
                />
              )}
            </div>
          </div>
          <div className="toggle-row">
            <span className="ctrl-label">背景氛围光晕</span>
            <Seg
              value={settings.ambientGlow || 'soft'}
              onChange={(ambientGlow) => setSettings({ ambientGlow })}
              options={[
                { value: 'off', label: '关闭' },
                { value: 'soft', label: '柔和' },
                { value: 'vivid', label: '鲜明' },
              ]}
            />
          </div>
          <div className="toggle-row">
            <span className="ctrl-label">默认启动页面</span>
            {(() => {
              const startupOptions = startupPagesForSettings(settings)
              const fallbackStartPage: Settings['startPage'] = startupOptions[0].value
              const currentStartPage = startupOptions.some((opt) => opt.value === settings.startPage)
                ? settings.startPage!
                : fallbackStartPage
              return (
                <SelectMenu
                  aria-label="默认启动页面"
                  value={currentStartPage}
                  onValueChange={(startPage) => setSettings({ startPage: startPage as Settings['startPage'] })}
                >
                  {startupOptions.map((opt) => (
                    <Choice key={opt.value} value={opt.value}>
                      {opt.label}
                    </Choice>
                  ))}
                </SelectMenu>
              )
            })()}
          </div>
          <div className="toggle-row">
            <span className="ctrl-label fl-help-label">
              工作区模式
              <Info text="完整：全部模块；极简：立绘/车标/导入与双库及 3D 编辑器；纯手绘：专注双库与双编辑器；自定义：自由勾选侧栏显示的功能模块。" />
            </span>
            <Seg
              value={resolveWorkspaceMode(settings)}
              onChange={(mode) => {
                void (async () => {
                  const nextMode = mode as WorkspaceMode
                  if (nextMode === 'custom') {
                    const seedPages =
                      settings.customPages && settings.customPages.length > 0
                        ? normalizeCustomPages(settings.customPages)
                        : presetPagesForMode(activeMode === 'custom' ? 'full' : activeMode)
                    const dirtyPages = collectDirtyPages()
                    const addedDirty = dirtyPages.filter((p) => !seedPages.includes(p))
                    const basePages = normalizeCustomPages([...seedPages, ...dirtyPages])
                    if (!(await guardHiddenPages({ workspaceMode: 'custom', simpleMode: false, customPages: basePages }))) {
                      return
                    }
                    setSettings({ workspaceMode: 'custom', customPages: basePages })
                    if (addedDirty.length > 0) {
                      notify('已切入自定义工作区，并自动保留当前含未保存修改的模块')
                    }
                    return
                  }
                  if (!(await guardHiddenPages({ workspaceMode: nextMode, simpleMode: nextMode === 'minimal' }))) {
                    return
                  }
                  const nextStart = nextMode === 'handdraw' ? '06' : nextMode === 'minimal' ? '03' : undefined
                  setSettings({ workspaceMode: nextMode, ...(nextStart ? { startPage: nextStart } : {}) })
                  if (nextMode === 'full' && modelsStatus && modelsStatus.status !== 'installed') {
                    notify('已切回完整工作站；如需使用抠图配色，可点击下方补装本地 AI 模型')
                  }
                })()
              }}
              options={[
                { value: 'full', label: '完整' },
                { value: 'minimal', label: '极简' },
                { value: 'handdraw', label: '纯手绘' },
                { value: 'custom', label: '自定义' },
              ]}
            />
          </div>
          <SmoothCollapse open={activeMode === 'custom'}>
            {activeMode === 'custom' && (() => {
              const activePages = normalizeCustomPages(settings.customPages)
              const toggleModule = (id: Page) => {
                void (async () => {
                  const has = activePages.includes(id)
                  if (has && activePages.length <= 1) {
                    notify('至少保留一个工作区模块')
                    return
                  }
                  const nextPages = has ? activePages.filter((p) => p !== id) : [...activePages, id]
                  if (!(await guardHiddenPages({ workspaceMode: 'custom', simpleMode: false, customPages: nextPages }))) {
                    return
                  }
                  setSettings({ workspaceMode: 'custom', customPages: nextPages })
                })()
              }
              return (
                <div className="fl-custom-ws" aria-label="自定义侧栏模块">
                  <div className="fl-custom-ws-head">
                    <span className="fl-custom-ws-title">
                      侧栏模块勾选
                      <Info text="勾选需要在左侧导航栏显示的功能模块（设置始终常驻，取消勾选不会删除已有工程或贴图数据）。" />
                    </span>
                    <span className="fl-custom-ws-count dot-num">{activePages.length} / 11</span>
                  </div>
                  {WORKSPACE_MODULE_GROUPS.map((group) => (
                    <div key={group.title} className="fl-custom-ws-group">
                      <span className="fl-custom-ws-group-label">{group.title}</span>
                      <div className="fl-custom-ws-chips">
                        {group.items.map((item) => {
                          const checked = activePages.includes(item.id)
                          return (
                            <button
                              key={item.id}
                              type="button"
                              role="checkbox"
                              aria-checked={checked}
                              className={'fl-custom-ws-chip' + (checked ? ' active' : '')}
                              onClick={() => toggleModule(item.id)}
                            >
                              <i className="fl-custom-ws-dot" aria-hidden="true" />
                              <span>{item.label}</span>
                            </button>
                          )
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              )
            })()}
          </SmoothCollapse>
          {modelsStatus && modelsStatus.status !== 'installed' && !(activeMode === 'full' && showHealthDetails && healthRows.some(r => r.id === 'engine' && r.level === 'warn' && r.detail.includes('未安装本地 AI 抠图模型'))) && (
            <div className="fl-models-banner">
              <div className="fl-models-banner-top">
                <div className="fl-models-banner-info">
                  <strong>本地 AI 抠图模型未安装</strong>
                  <span className="section-meta">
                    {modelsProg?.message || describeAiModelsInstall(modelsStatus)}
                  </span>
                </div>
                <button
                  type="button"
                  className="btn-primary"
                  disabled={modelsBusy}
                  onClick={() => void installOptionalModels()}
                >
                  {modelsBusy ? '补装中…' : '一键补装'}
                </button>
              </div>
              {modelsBusy && modelsProg && modelsProg.total_bytes > 0 && (
                <div className="fl-update-progress-wrap">
                  <div className="fl-update-progress">
                    <div
                      className="fl-update-progress-fill"
                      style={{ width: `${Math.min(100, Math.round((modelsProg.completed_bytes / modelsProg.total_bytes) * 100))}%` }}
                    />
                  </div>
                  <span className="fl-update-pct dot-num">
                    {Math.min(100, Math.round((modelsProg.completed_bytes / modelsProg.total_bytes) * 100))}%
                  </span>
                </div>
              )}
            </div>
          )}
          <div className="toggle-row">
            <span className="ctrl-label">工作台默认底色</span>
            <Seg
              value={settings.canvasBg || 'neutral'}
              onChange={(canvasBg) => setSettings({ canvasBg })}
              options={[
                { value: 'neutral', label: '中性灰' },
                { value: 'dark', label: '深暗' },
                { value: 'checker', label: '棋盘格' },
              ]}
            />
          </div>
        </div>
        <div className="section-head">
          <span className="section-title">关于织形 · 版本与更新</span>
        </div>
        <div className="ctrl-card fl-about-card">
          <div className="fl-about-ver-banner">
            <div className="fl-about-banner-lead">
              <span className="fl-about-engine-label">
                软件版本
                <Info text="同意使用约定后，启动时会自动从 GitHub 读取版本清单。检查更新无需上传账号、素材或存档。" />
              </span>
              <span className="fl-about-ver-val fl-about-robo-ver" data-tooltip={`v${appVer}`}>
                <RoboText text={`V${appVer}`} height={15} accent label={`软件版本 v${appVer}`} />
              </span>
              <div className="fl-about-ver-pills">
                {previewBuildBadge && (
                  <span className="fl-about-ver-pill">
                    <span>{previewBuildBadge}</span>
                  </span>
                )}
                {updateSummary && (
                  !updateAvailable ? (
                    <span
                      role="status"
                      className={updateSummary === '已是最新' ? 'fl-about-ver-pill' : 'fl-about-banner-meta'}
                      data-tooltip={update.error || undefined}
                    >
                      <span>{updateSummary}</span>
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="fl-about-ver-pill is-action"
                      onClick={() => window.dispatchEvent(new CustomEvent('formloom:open-update-modal'))}
                    >
                      <span>{updateSummary} · 查看</span>
                    </button>
                  )
                )}
              </div>
            </div>
            <div className="fl-about-banner-actions">
              <button
                type="button"
                className="btn-secondary btn-compact"
                onClick={() => setNotesOpen(true)}
              >
                更新日志
              </button>
              <button
                type="button"
                className="btn-secondary btn-compact"
                disabled={busy}
                onClick={async () => {
                  setBusy(true)
                  try {
                    const res = await checkUpdate()
                    const labels = formatUpgradeSummary(res, appVer)
                    if (res.error) {
                      notify(res.error.includes('身份') ? res.error : '未能检查新版，请检查网络后重试。')
                    } else if (res.state === 'manual') {
                      notify(`发现新版本 ${labels.latestLabel}`)
                    } else if (res.checked_at) {
                      notify(`当前已是最新版本（软件 ${labels.currentLabel} · 引擎 ${engineVer}）`)
                    } else {
                      notify('正在检查版本，请稍候')
                    }
                  } finally {
                    setBusy(false)
                  }
                }}
              >
                检查更新
              </button>
            </div>
          </div>
          {(() => {
            const isVk = enginePkg.profile === 'vulkan'
            const backendCode = isVk ? 'VULKAN H2' : 'CUDA'
            const backendHeight = 10
            const backendTracking = isVk ? 20 : undefined
            const backendBaseLabel = isVk ? '通用引擎 · Vulkan H2' : '标准引擎 · CUDA'
            const portraitChipTip = portrait.name
              ? `${backendBaseLabel} · ${portrait.name}`
              : backendBaseLabel
            const markChipTip = markRouteInfo.deviceName
              ? `${backendBaseLabel} · ${markRouteInfo.deviceName}`
              : backendBaseLabel
            return (
              <div className="fl-about-versions">
                <div className="fl-about-ver-tile">
                  <div className="fl-about-tile-head">
                    <span className="fl-about-ver-label">立绘引擎</span>
                    <div className="fl-about-tile-head-right">
                      <button
                        type="button"
                        className="fl-engine-evo-trigger"
                        data-tooltip="查看立绘引擎 1.0 → 1.2 R5 实测演进对比"
                        onClick={() => setEngineEvoOpen(true)}
                      >
                        演进档案
                      </button>
                      {caps && (
                        <span
                          className={'fl-about-robo-chip' + (!portrait.ready ? ' is-muted' : '')}
                          data-tooltip={portraitChipTip}
                        >
                          <RoboText
                            text={backendCode}
                            height={backendHeight}
                            tracking={backendTracking}
                            accent
                            label={backendCode}
                          />
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="fl-about-ver-row">
                    <span className="fl-about-ver-val fl-about-robo-ver" data-tooltip={engineVer}>
                      <RoboText text="FORMLOOM 1.2" height={15} tracking={16} accent label={engineVer} />
                    </span>
                  </div>
                  {caps && (
                    <div className="fl-about-tile-footer">
                      <span
                        className={'fl-about-status-tag' + (!portrait.ready ? ' is-warn' : '')}
                        data-tooltip={portrait.ready ? portrait.name : portrait.warning}
                      >
                        <i className="fl-about-status-dot" aria-hidden="true" />
                        <span>{portrait.ready ? '已就绪' : portrait.badge}</span>
                      </span>
                      {portrait.ready && portrait.name && (
                        <>
                          <span className="fl-about-status-sep" aria-hidden="true">·</span>
                          <span
                            className="section-meta fl-about-tile-dev"
                            data-tooltip={portrait.name}
                          >
                            {portrait.name}
                          </span>
                        </>
                      )}
                    </div>
                  )}
                </div>
                <div className="fl-about-ver-tile">
                  <div className="fl-about-tile-head">
                    <span className="fl-about-ver-label">图标引擎</span>
                    <div className="fl-about-tile-head-right">
                      <button
                        type="button"
                        className="fl-engine-evo-trigger"
                        data-tooltip="查看图标引擎 Mark 1.0 → 2.1 演进对比"
                        onClick={() => setMarkEvoOpen(true)}
                      >
                        演进档案
                      </button>
                      {caps && (
                        <span
                          className={'fl-about-robo-chip' + (!markRouteInfo.gpuAvailable ? ' is-muted' : '')}
                          data-tooltip={markChipTip}
                        >
                          <RoboText
                            text={backendCode}
                            height={backendHeight}
                            tracking={backendTracking}
                            accent
                            label={backendCode}
                          />
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="fl-about-ver-row">
                    <span className="fl-about-ver-val fl-about-robo-ver" data-tooltip={markEngineVer}>
                      <RoboText text="MARK 2.1" height={15} tracking={24} accent label={markEngineVer} />
                    </span>
                  </div>
                  {caps && (
                    <div className="fl-about-tile-footer">
                      <span
                        className={'fl-about-status-tag' + (!markRouteInfo.imageWorkerAvailable ? ' is-warn' : '')}
                        data-tooltip={markRouteInfo.gpuAvailable && markRouteInfo.deviceName ? `${markRouteInfo.deviceName} · ${markRouteInfo.help}` : markRouteInfo.help}
                      >
                        <i className="fl-about-status-dot" aria-hidden="true" />
                        <span>
                          {markRouteInfo.gpuAvailable
                            ? '已就绪'
                            : markRouteInfo.imageWorkerAvailable
                              ? '仅 CPU 就绪'
                              : markRouteInfo.badge}
                        </span>
                      </span>
                      {markRouteInfo.imageWorkerAvailable && (
                        <>
                          <span className="fl-about-status-sep" aria-hidden="true">·</span>
                          <span className="section-meta fl-about-tile-dev">
                            {markRouteInfo.gpuAvailable ? '自动切换 · GPU / CPU' : '文字直出'}
                          </span>
                        </>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )
          })()}
          <div className="divider" />
          <div className="fl-about-section-label">创作者与社区</div>
          <div className="fl-about-links">
            <button
              type="button"
              className="fl-about-link-pill"
              onClick={() => void openExternal('https://github.com/Wunsch2048/Formloom')}
              data-tooltip="打开 GitHub 仓库主页"
            >
              <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true">
                <path d="M12 .5a11.5 11.5 0 0 0-3.64 22.41c.58.11.79-.25.79-.56v-2.16c-3.2.7-3.88-1.36-3.88-1.36-.52-1.33-1.28-1.69-1.28-1.69-1.05-.72.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.7 1.26 3.36.96.1-.75.4-1.26.73-1.55-2.55-.29-5.24-1.28-5.24-5.68 0-1.25.45-2.28 1.18-3.08-.12-.29-.51-1.46.11-3.04 0 0 .97-.31 3.17 1.18a11 11 0 0 1 5.76 0c2.2-1.49 3.16-1.18 3.16-1.18.63 1.58.24 2.75.12 3.04.74.8 1.18 1.83 1.18 3.08 0 4.41-2.69 5.39-5.25 5.67.41.36.78 1.06.78 2.14v3.17c0 .31.21.67.8.56A11.5 11.5 0 0 0 12 .5Z" />
              </svg>
              <span>GitHub</span>
              <span className="fl-about-link-sub">Wunsch2048</span>
            </button>
            <button
              type="button"
              className="fl-about-link-pill"
              onClick={() => void openExternal('https://github.com/Wunsch2048/Formloom/issues/new/choose')}
              data-tooltip="前往 GitHub 提交 Bug 或功能建议"
            >
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="9" />
                <path d="M12 8v4m0 4h.01" />
              </svg>
              <span>问题反馈</span>
              <span className="fl-about-link-sub">Issues</span>
            </button>
            <button
              type="button"
              className="fl-about-link-pill"
              onClick={() => void copyHeybox()}
              data-tooltip="点击复制小黑盒 ID：43957618"
            >
              <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true">
                <path d="M12 1.8 3.2 6.9v10.2L12 22.2l8.8-5.1V6.9L12 1.8Zm0 2.15 6.45 3.73-2.55 1.48-3.9-2.26-3.9 2.26-2.55-1.48L12 3.95ZM5.1 9.55l2.55 1.48v4.52l2.35 1.36v-3.25l2 1.15 2-1.15v3.25l2.35-1.36v-4.52l2.55-1.48v6.5L12 20.05l-6.9-4V9.55Z" />
              </svg>
              <span>小黑盒</span>
              <span className="fl-about-link-sub">红棱镜RedPrism · 43957618</span>
            </button>
          </div>
          <div className="fl-sponsor-card">
            <div className="fl-sponsor-copy">
              <div className="fl-sponsor-head">
                <span className="fl-sponsor-icon" aria-hidden="true">
                  <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor">
                    <path d="M13.2 2 4 13.8h6.9L9.8 22 20 10.2h-6.9L13.2 2Z" />
                  </svg>
                </span>
                <strong className="fl-sponsor-title">支持织形持续开发</strong>
                <span className="fl-about-ver-pill"><span>开源免费 · 无广告</span></span>
              </div>
              <p className="fl-sponsor-desc">
                如果它帮你省下了痛车时间，欢迎在爱发电或右侧微信扫码请作者喝杯快乐水（满 ¥30 可在软件内留名，满 ¥50 可附一句寄语，微信赞赏可在留言里备注）。
              </p>
              <div className="fl-sponsor-actions">
                <button
                  type="button"
                  className="btn-primary"
                  onClick={() => void openExternal(AFDIAN_URL)}
                >
                  前往爱发电赞助
                </button>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(AFDIAN_URL)
                      notify('已复制爱发电主页链接')
                    } catch {
                      notify('爱发电主页：' + AFDIAN_URL)
                    }
                  }}
                >
                  复制链接
                </button>
              </div>
            </div>
            <button
              type="button"
              className="fl-sponsor-qr"
              onClick={() => setQrZoomOpen(true)}
              aria-label="点击放大微信赞赏码"
              data-tooltip="点击放大"
            >
              <span className="fl-sponsor-qr-frame">
                <img src={wechatRewardQr} alt="微信赞赏码" />
              </span>
              <span className="fl-sponsor-qr-cap">微信扫码赞赏</span>
            </button>
          </div>
          {useAppPage === 'settings' && qrZoomOpen && createPortal(
            <div className="fl-hard-alert-backdrop" onClick={() => setQrZoomOpen(false)}>
              <div
                ref={qrDialogRef}
                role="dialog"
                aria-modal="true"
                aria-label="微信赞赏码"
                className="fl-hard-alert-card fl-qr-zoom-dialog"
                tabIndex={-1}
                onClick={(e) => e.stopPropagation()}
              >
                <div className="fl-qr-zoom-head">
                  <strong className="fl-hard-alert-title">微信扫码赞赏</strong>
                  <span className="section-meta">打开微信扫一扫 · 留言可附软件内留名与寄语</span>
                </div>
                <div className="fl-qr-zoom-frame">
                  <img src={wechatRewardQr} alt="微信赞赏码" />
                </div>
                <div className="fl-hard-alert-actions">
                  <button type="button" className="btn-secondary" onClick={() => setQrZoomOpen(false)}>关闭</button>
                </div>
              </div>
            </div>,
            document.body,
          )}
          <div className="fl-about-foot">
            <button
              type="button"
              className="fl-about-plaque-btn"
              onClick={() => setPlaqueOpen(true)}
            >
              <span className="fl-plaque-dot" aria-hidden="true" />
              <span>在场记录 · 协作者铭牌</span>
            </button>
            <button
              type="button"
              className="fl-about-plaque-btn"
              onClick={() => window.dispatchEvent(new CustomEvent('formloom:open-terms'))}
            >
              <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M8 2 3 4.3v3.5c0 3.1 2.2 5.7 5 6.5 2.8-.8 5-3.4 5-6.5V4.3L8 2Z" />
              </svg>
              <span>查看使用约定与风险提示</span>
            </button>
            <button
              type="button"
              className="fl-about-plaque-btn"
              onClick={() => setChronicleOpen(true)}
            >
              <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M2.5 11.5 6 8l2.5 2.5L13.5 5" />
                <path d="M10.5 5h3v3" />
              </svg>
              <span>研发纪事</span>
            </button>
            <button
              type="button"
              className="fl-about-plaque-btn"
              onClick={() => window.dispatchEvent(new CustomEvent('formloom:replay-onboarding'))}
            >
              <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M3.2 8a4.8 4.8 0 1 0 1.4-3.4L3 6.2m0-3v3h3" />
              </svg>
              <span>重温首次引导</span>
            </button>
          </div>
          <ContributorPlaqueModal open={useAppPage === 'settings' && plaqueOpen} onClose={() => setPlaqueOpen(false)} />
        </div>
      </div>
      <div className="panel fl-settings-panel">
        <div className="section-head">
          <span className="section-title">层数上限、显存与路径</span>
        </div>
        <div className="ctrl-card">
          {(() => {
            const ultraActive = Boolean(settings.ultraLayers && caps?.ultra_layers?.supported)
            const ultraCap = Number(caps?.ultra_layers?.max_capacity) || 30000
            return (
              <div className={'slider-row' + (ultraActive ? ' fl-safelimit-overridden' : '')}>
                <div className="slider-top">
                  <span className="ctrl-label fl-help-label">
                    常规单面 / 单组安全上限{' '}
                    <Info text="用于常规模式下预检与限制预算。开启 MAX 超限后单面主涂装自动提升至 30,000 层，此常规上限仅在关闭 MAX 后生效。" />
                  </span>
                  {ultraActive ? (
                    <span className="fl-about-ver-pill fl-safelimit-max-pill">
                      <span>MAX 已接管 · {ultraCap.toLocaleString()} 层</span>
                    </span>
                  ) : (
                    <span className="fl-slider-val-wrap">
                      <NumberSetting
                        value={settings.safeLimit}
                        min={100}
                        max={3000}
                        label="单面安全层数上限"
                        change={(v) => setSettings({ safeLimit: v })}
                        onInvalid={(msg) => notify(msg)}
                      />
                      <SliderReset
                        dirty={settings.safeLimit !== 3000}
                        onReset={() => setSettings({ safeLimit: 3000 })}
                      />
                    </span>
                  )}
                </div>
                <Range
                  aria-label="安全层数"
                  min={100}
                  max={3000}
                  step={1}
                  disabled={ultraActive}
                  value={settings.safeLimit}
                  onChange={(e) =>
                    setSettings({ safeLimit: Number(e.target.value) })
                  }
                />
                {!ultraActive && (
                  <div className="fl-presets">
                    {[2000, 2500, 3000].map((n) => (
                      <button
                        key={n}
                        type="button"
                        className={
                          'preset-chip ' + (settings.safeLimit === n ? 'active' : '')
                        }
                        onClick={() => setSettings({ safeLimit: n })}
                      >
                        {n}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )
          })()}
          <div className="divider" />
          <div className="toggle-row">
            <span className="ctrl-label">本地 AI 模型显存</span>
            <button
              type="button"
              className="btn-secondary"
              disabled={busy}
              onClick={async () => {
                setBusy(true)
                try {
                  await api('/artwork-models/unload', {})
                  await refreshModels()
                  notify('已释放本地模型显存')
                } catch (e) {
                  notify(String(e))
                } finally {
                  setBusy(false)
                }
              }}
            >
              释放显存
            </button>
          </div>
          <div className="divider" />
          {paths.map(([field, label, placeholder, help]) => (
            <div key={field} className="prop-field">
              <span className="fl-help-label">
                <label htmlFor={'settings-' + field}>{label}</label>
                <Info text={help} />
              </span>
              <span className="fl-path">
                {(() => {
                  const displayVal =
                    field === 'psPath' ? editorPath : field === 'pgsPath' ? nextPgs : settings[field]
                  const tipVal =
                    field === 'pgsPath'
                      ? nextPgs || pgs?.path || '自动检测'
                      : displayVal || undefined
                  return (
                    <input
                      className="text-input"
                      id={'settings-' + field}
                      aria-label={label}
                      placeholder={placeholder}
                      readOnly
                      value={displayVal}
                      data-tooltip={tipVal}
                    />
                  )
                })()}
                <button
                  type="button"
                  className="btn-secondary"
                  aria-label={'选择' + label}
                  disabled={busy}
                  onClick={async () => {
                    if (busy) return
                    if (field === 'deliveryPath') { await chooseLocation('delivery', false); return }
                    setBusy(true)
                    try {
                      const v = await (field === 'psPath'
                        ? pickFile('executable')
                        : pickDirectory())
                      if (v) {
                        if (field === 'pgsPath') {
                          await setPgsRoot(v)
                          setSettings({ pgsPath: v })
                          setPgs(current => current && { ...current, next_path: v })
                          setPgsRead(n => n + 1)
                          notify('存档目录将在下次启动时生效')
                        } else if (field === 'mediaPath') {
                          const result = await api('/vehicles/index', { media_dir: v })
                          setSettings({ mediaPath: result.media_dir })
                          setMediaRefresh(n => n + 1)
                          window.dispatchEvent(new Event('formloom:vehicle-index'))
                        } else {
                          setEditorPath(v)
                        }
                      }
                    } catch (e) {
                      notify(String(e))
                    } finally {
                      setBusy(false)
                    }
                  }}
                >
                  选择
                </button>
                {field === 'deliveryPath' && (
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={busy || !deliveryReady || !deliveryStatus.available}
                    data-tooltip={
                      !deliveryReady
                        ? '正在核对或未能读取导出目录状态，暂不可迁移；可直接点「选择」或「默认」切换'
                        : !deliveryStatus.available
                          ? '原导出目录当前不可用，请接回原磁盘，或改点「选择」/「默认」直接切换'
                          : undefined
                    }
                    onClick={() => void chooseLocation('delivery', true)}
                  >
                    迁移
                  </button>
                )}
                {field === 'deliveryPath' && (settings.deliveryPath || deliveryReadError) && (
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={busy}
                    aria-label="恢复默认导出保存目录"
                    onClick={() => void applyLocation({ kind: 'delivery', directory: '' }, false)}
                  >
                    默认
                  </button>
                )}
                {field === 'psPath' && editorPath && (
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={busy}
                    aria-label="清除外部 Photoshop 路径"
                    onClick={async () => {
                      if (busy) return
                      setBusy(true)
                      try {
                        await clearWorkingCopyEditor()
                        setEditorPath('')
                      } catch (e) {
                        notify(String(e))
                      } finally {
                        setBusy(false)
                      }
                    }}
                  >
                    清除
                  </button>
                )}
                {field === 'pgsPath' && nextPgs && (
                  <button
                    className="btn-secondary"
                    type="button"
                    disabled={busy}
                    onClick={() => void storePgs('')}
                  >
                    默认
                  </button>
                )}
              </span>
              {field === 'pgsPath' && (
                <div className="fl-storage-actions">
                  <span className={pgsError || (pgs && !pgs.available) ? 'fl-warn' : 'section-meta'}
                    style={{minWidth: 0, overflowWrap: 'anywhere'}} role="status">
                    {pgsError ? '无法确认当前存档目录，请先核对再写入' : !pgs ? '正在核对存档目录…' :
                      (pgs.path?.trim() ? (pgs.available ? '当前使用 ' : '当前目录不可用 ') + pgs.path : '未检测到可用的游戏存档目录') +
                      (pgs.error ? '。' + pgs.error : !pgs.available && pgs.configured ? '。请接回原磁盘或重新指定目录' : '') +
                      (pgs.next_path === null ? '。无法核对下次启动的目录设置' :
                        pgsPending ? '。上方的目录设置将在重启后生效' : '')}
                  </span>
                  {(pgsError || (pgs && (!pgs.available || pgs.next_path === null))) &&
                    <button type="button" className="btn-secondary btn-compact" onClick={() => setPgsRead(n => n + 1)}>重新检测</button>}
                </div>
              )}
              {field === 'mediaPath' && (mediaReadError || mediaStatus.available === false) && (
                <div className="fl-storage-actions">
                  <span className="fl-warn" style={{ minWidth: 0, overflowWrap: 'anywhere' }} role="alert">
                    {!mediaReadError && mediaStatus.dir && mediaStatus.dir.toLowerCase() !== settings.mediaPath?.toLowerCase()
                      && <span>已索引目录为 {mediaStatus.dir}。 </span>}
                    {mediaReadError || mediaStatus.error || `当前游戏安装目录（media）不可用（${mediaStatus.dir || settings.mediaPath}），请接回原磁盘或重新选择游戏 media 目录`}
                  </span>
                  <button type="button" className="btn-secondary btn-compact" disabled={busy} onClick={() => setMediaRefresh(v => v + 1)}>重新检测</button>
                </div>
              )}
              {field === 'mediaPath' && (sources.length > 1 || (sources.length === 1 && sources[0].media_dir !== settings.mediaPath)) && (
                <SelectMenu className="text-input" aria-label="切换已检测的游戏目录"
                  disabled={busy} value={sources.some(s => s.media_dir === settings.mediaPath) ? settings.mediaPath : ''}
                  onValueChange={value => void changeLibrary(value)}>
                  <Choice value="">快速切换已检测的游戏目录</Choice>
                  {sources.map(source => <Choice key={source.media_dir} value={source.media_dir}>{source.media_dir}</Choice>)}
                </SelectMenu>
              )}
              {field === 'deliveryPath' && locationFeedback('delivery')}
              {field === 'deliveryPath' && !deliveryReadError && !deliveryStatus.available && (
                <div className="fl-storage-actions">
                  <span className="fl-warn" style={{ minWidth: 0, overflowWrap: 'anywhere' }} role="alert">
                    {deliveryStatus.error || `当前导出保存目录不可用（${settings.deliveryPath}），请接回原磁盘或点击「选择」/「默认」切换`}
                  </span>
                  <button type="button" className="btn-secondary btn-compact" disabled={busy} onClick={() => setDeliveryRefresh(value => value + 1)}>重新检测</button>
                </div>
              )}
              {field === 'deliveryPath' && deliveryReadError && <div className="fl-storage-actions"><span role="alert" className="fl-storage-status">{deliveryReadError}</span>
                <button type="button" className="btn-secondary btn-compact" onClick={() => setDeliveryRefresh(value => value + 1)}>重试</button></div>}
            </div>
          ))}
          <div className="prop-field">
            <span className="fl-help-label">
              <label htmlFor="settings-library-dir">贴图本地库目录</label>
              <Info text="织形本地备份贴图的存放位置。仅切换会打开目标目录的贴图库；迁移会先复制当前备份，原库保留。" />
            </span>
            <span className="fl-path">
              <input
                className="text-input"
                id="settings-library-dir"
                aria-label="贴图本地库目录"
                readOnly
                placeholder="默认跟随织形数据目录"
                value={localLibLoc?.directory || ''}
                data-tooltip={localLibLoc?.directory || undefined}
              />
              <button
                type="button"
                className="btn-secondary"
                disabled={busy}
                aria-label="选择贴图本地库目录"
                onClick={() => void chooseLocation('library', false)}
              >
                仅切换
              </button>
              <button
                type="button"
                className="btn-secondary"
                disabled={busy || !localLibLoc || !localLibLoc.available}
                data-tooltip={
                  !localLibLoc
                    ? '未能读取当前贴图库状态，暂不可迁移；可点「仅切换」或「默认」脱困'
                    : !localLibLoc.available
                      ? '原贴图库当前不可用，请先接回原目录或点「仅切换」'
                      : undefined
                }
                onClick={() => void chooseLocation('library', true)}
              >
                迁移
              </button>
              {(libraryReadError || (localLibLoc && (localLibLoc.custom || !localLibLoc.available))) && (
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={busy}
                  aria-label="恢复默认贴图本地库目录"
                  onClick={() => {
                    setPathMessage(null)
                    if (!localLibLoc || !localLibLoc.available) {
                      void applyLocation({ kind: 'library', directory: '' }, false)
                    } else {
                      setPendingDir({ kind: 'library', directory: '' })
                    }
                  }}
                >
                  默认
                </button>
              )}
            </span>
            {locationFeedback('library')}
            {!libraryReadError && localLibLoc && !localLibLoc.available && (
              <div className="fl-storage-actions">
                <span className="fl-warn" style={{ minWidth: 0, overflowWrap: 'anywhere' }} role="alert">
                  {localLibLoc.error || `贴图本地库暂不可用（${localLibLoc.directory}），请接回原目录或点击「仅切换」选择新目录`}
                </span>
                <button type="button" className="btn-secondary btn-compact" disabled={busy} onClick={() => setLibraryRefresh(value => value + 1)}>
                  重新检测
                </button>
              </div>
            )}
            {libraryReadError && <div className="fl-storage-actions"><span role="alert" className="fl-storage-status">{libraryReadError}</span>
              <button type="button" className="btn-secondary btn-compact" onClick={() => setLibraryRefresh(value => value + 1)}>重试</button></div>}
          </div>
          <div className="divider" />
          <div className="prop-field">
            <div className="toggle-row fl-udp-row">
              <span className="ctrl-label fl-help-label">
                自动识车端口（数据输出）
                <Info text={`可选功能：在 FH6「设置 → HUD 和游戏性 → 数据输出」开启，Steam 版 IP 填 127.0.0.1（Xbox/微软商店版改填选车页显示的本机局域网 IP），端口填 ${settings.udpPort}，换车后驶出车库即可自动识车。`} />
              </span>
              <NumberSetting
                value={settings.udpPort}
                min={1}
                max={65535}
                label="自动识车端口"
                change={(v) => void updateUdpPort(v)}
                onInvalid={(msg) => notify(msg)}
              />
            </div>
            {settings.udpPort >= 5200 && settings.udpPort <= 5300 && (
              <div className="fl-storage-actions">
                <span role="alert" className="fl-storage-status">
                  端口 {settings.udpPort} 位于 Forza 官方保留区间（5200–5300），容易收不到 Data Out，建议改用 5500。
                </span>
                <button
                  type="button"
                  className="btn-secondary btn-mini"
                  onClick={() => void updateUdpPort(5500)}
                >
                  改为 5500
                </button>
              </div>
            )}
            {settings.udpPort < 1024 && (
              <div className="fl-storage-actions">
                <span role="status" className="fl-storage-status">
                  端口 {settings.udpPort} 属于系统保留端口（&lt; 1024），部分环境下可能受权限或防火墙拦截，建议改用 5500。
                </span>
                <button
                  type="button"
                  className="btn-secondary btn-mini"
                  onClick={() => void updateUdpPort(5500)}
                >
                  改为 5500
                </button>
              </div>
            )}
          </div>
        </div>
        <div className="section-head">
          <span className="section-title">实验室与诊断</span>
        </div>
        <div className="ctrl-card">
          <div
            id="settings-ultra-layers"
            ref={ultraRowRef}
            className={'toggle-row fl-ultra-lab-row' + (ultraHighlight ? ' is-highlighted' : '')}
          >
            <span className="ctrl-label fl-ultra-lab-label">
              <span>解除单面 3000 层上限</span>
              <RoboUltraPill
                variant="inline"
                maxCapacity={ultraMax > 3000 ? ultraMax : 30000}
                muted={!(settings.ultraLayers && ultraMax > 3000)}
                asTag
              />
              <Info text={ultraMax > 3000
                ? `开启后侧车面与 3D 整车涂装最高支持 ${ultraMax.toLocaleString()} 层（含对齐标记）；前后面、车窗与常规单组仍按原限制校验，关闭后自动恢复上方常规上限（${settings.safeLimit} 层）。`
                : '当前引擎或设备暂不支持高层数立绘。'} />
            </span>
            <span
              data-tooltip={
                !settings.ultraLayers && !(ultraMax > 3000)
                  ? '当前设备或引擎暂不支持 30K 高层数立绘'
                  : undefined
              }
            >
              <Switch label="解除单面 3000 层上限" checked={settings.ultraLayers}
                disabled={!settings.ultraLayers && !(ultraMax > 3000)}
                onChange={on => {
                  if (!on) return setSettings({ ultraLayers: false })
                  setConfirmed(false)
                  setUltraOpen(true)
                }} />
            </span>
          </div>
          {settings.ultraLayers && !(ultraMax > 3000) && (
            <div className="fl-storage-actions" style={{ marginTop: 6 }}>
              <span className="fl-warn" role="status">
                当前设备暂不支持，已自动回退常规上限（{settings.safeLimit} 层）。
              </span>
              <button
                type="button"
                className="btn-secondary btn-mini"
                onClick={() => setSettings({ ultraLayers: false })}
              >
                关闭开关
              </button>
            </div>
          )}
          {useAppPage === 'settings' && ultraOpen && createPortal(
            <div className="fl-hard-alert-backdrop" onClick={() => setUltraOpen(false)}>
              <div ref={ultraDialog} role="dialog" aria-modal="true" aria-label="确认高层数预算"
                className="fl-hard-alert-card" tabIndex={-1} onClick={e => e.stopPropagation()}>
                <div className="fl-hard-alert-head">
                  <span className="fl-hard-alert-icon" aria-hidden="true">
                    <svg viewBox="0 0 18 18" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M9 2.6 16.2 15H1.8L9 2.6Z" />
                      <line x1="9" y1="7" x2="9" y2="10.8" />
                      <circle cx="9" cy="13.2" r="0.7" fill="currentColor" stroke="none" />
                    </svg>
                  </span>
                  <div className="fl-ultra-dialog-headtext">
                    <strong className="fl-hard-alert-title">开启高层数立绘前请确认</strong>
                    {ultraMax > 3000 && <RoboUltraPill maxCapacity={ultraMax} asTag />}
                  </div>
                </div>
                <ul className="fl-hard-alert-list">
                  <li>游戏默认单个贴图组和单侧车面均限制为 3000 层。</li>
                  {ultraMax > 3000 ? (
                    <li>
                      {ultraMax >= 30000
                        ? `开启后单面预算可放宽至 ${ultraMax.toLocaleString()} 层。`
                        : `实验室最高支持 30,000 层，本机单面预算可放宽至 ${ultraMax.toLocaleString()} 层。`}
                    </li>
                  ) : (
                    <li>当前设备或引擎暂不支持超出 3000 层的立绘预算。</li>
                  )}
                  <li>超出 3000 层的成品按绘制顺序拆成多组，每组含对齐标记不超过 3000 层。在游戏默认限制下，无法全部叠放到同一车面。</li>
                  <li>高层数会显著增加显存占用，生成约需 3–7 分钟，实际可能更久。</li>
                </ul>
                <div
                  className="fl-ultra-confirm-check"
                  onClick={e => {
                    if ((e.target as HTMLElement).closest('button')) return
                    setConfirmed(v => !v)
                  }}
                >
                  <Check
                    checked={confirmed}
                    onChange={setConfirmed}
                    aria-label="我已了解图组和车面限制"
                  />
                  <span>我已了解图组和车面限制</span>
                </div>
                <div className="fl-hard-alert-actions">
                  <button type="button" className="btn-secondary" onClick={() => setUltraOpen(false)}>取消</button>
                  <button
                    type="button"
                    className="btn-primary"
                    disabled={!confirmed || !(ultraMax > 3000)}
                    data-tooltip={
                      !(ultraMax > 3000)
                        ? '当前设备暂不支持高层数立绘'
                        : !confirmed
                          ? '请先勾选「我已了解图组和车面限制」'
                          : undefined
                    }
                    onClick={() => { setSettings({ ultraLayers: true }); setUltraOpen(false) }}
                  >
                    确认开启
                  </button>
                </div>
              </div>
            </div>, document.body)}
          <div className="divider" />
          <div className="toggle-row fl-ultra-lab-row">
            <span className="ctrl-label fl-ultra-lab-label">
              <span>3D 跨接缝投影贴花</span>
              <span className="badge" style={{ fontSize: 10, padding: '1px 6px', letterSpacing: '0.06em' }}>实验</span>
              <Info text="开启后，在 3D 涂装编辑器落笔（贴图形）或选中贴纸点击「跨缝补投」时，将沿当前 3D 镜头视角自动采样相邻车漆、车顶或车窗分区，按局部仿射变换同步对齐落位到多面（依靠游戏原生分区边界裁边，绝不挖穿底层）。大曲率折角处可能存在轻微拉伸误差。" />
            </span>
            <Switch
              label="3D 跨接缝投影贴花"
              checked={settings.expCrossSeamProject}
              onChange={(on) => setSettings({ expCrossSeamProject: on })}
            />
          </div>
          <div className="divider" />
          <div className="toggle-row">
            <span className="ctrl-label">运行环境与日志诊断</span>
            <DiagnosticButton page="settings" />
          </div>
        </div>
      </div>
      <EngineEvolutionModal
        open={useAppPage === 'settings' && engineEvoOpen}
        backendLabel={enginePkg.profile === 'vulkan' ? '通用引擎 · Vulkan H2' : '标准引擎 · CUDA'}
        onClose={() => setEngineEvoOpen(false)}
      />
      <MarkEvolutionModal
        open={useAppPage === 'settings' && markEvoOpen}
        backendLabel={
          markRouteInfo.gpuAvailable
            ? `自动切换 · ${enginePkg.profile === 'vulkan' ? 'Vulkan' : 'CUDA'} / CPU`
            : '文字直出 · CPU'
        }
        onClose={() => setMarkEvoOpen(false)}
      />
      <DevChronicleModal
        open={useAppPage === 'settings' && chronicleOpen}
        onClose={() => setChronicleOpen(false)}
      />
      <StorageSettings active={useAppPage === 'settings'} />
      {useAppPage === 'settings' && notesOpen && (() => {
        const isPreviewBuild = currentIdentity?.channel === 'preview'
        const notes = isPreviewBuild ? PREVIEW_NOTES[currentIdentity?.build ?? 0] : CURRENT_RELEASE_NOTES
        const hasMatchedNotes = notes?.version === appVer && !identityBroken
        const modalTitle = previewBuildBadge
          ? `织形 ${appVer} ${previewBuildBadge} 更新内容`
          : `织形 v${appVer} 更新内容`
        return createPortal(
          <div
            className="fl-hard-alert-backdrop"
            onClick={() => setNotesOpen(false)}
          >
            <div
              ref={notesDialogRef}
              role="dialog"
              aria-modal="true"
              aria-label={modalTitle}
              tabIndex={-1}
              className="fl-hard-alert-card fl-reading-modal is-release"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="fl-release-hero">
                <div className="fl-release-hero-left">
                  <span className="fl-release-spark" aria-hidden="true">✦</span>
                  <div className="fl-release-hero-titles">
                    <span className="fl-release-hero-kicker">
                      {previewBuildBadge ? `织形 ${previewBuildBadge} · 更新内容` : '织形 · 本版更新内容'}
                    </span>
                    <span className="fl-release-robo-ver">
                      <RoboText text={`V${appVer}`} height={15} accent label={modalTitle} />
                    </span>
                  </div>
                </div>
                <div className="fl-release-hero-meta">
                  {hasMatchedNotes && <span className="fl-release-pair-pill dot-num">{notes.date}</span>}
                  <span className="section-meta">{engineVer} · {markEngineVer}</span>
                </div>
              </div>
              <div className="fl-reading-scroll">
                <SeasonalBannerCard />
                {hasMatchedNotes ? (
                  <>
                    <p className="fl-update-lead">
                      {notes.summary}
                    </p>
                    <div className="fl-release-sections">
                      {notes.sections.map((sec) => (
                        <div key={sec.title} className="fl-release-section-card">
                          <strong>{sec.title}</strong>
                          <ul>
                            {sec.items.map((item, idx) => (
                              <li key={idx}>{item}</li>
                            ))}
                          </ul>
                        </div>
                      ))}
                    </div>
                    {notes.closing && <p className="fl-update-closing">{notes.closing}</p>}
                  </>
                ) : (
                  <p className="fl-hard-alert-body" style={{ marginBottom: 4 }}>
                    {identityBroken
                      ? '无法确认当前构建的更新说明。'
                      : isPreviewBuild
                        ? '此预览构建暂无单独说明。'
                        : `当前版本（v${appVer}）暂无单独说明。`}
                  </p>
                )}
              </div>
              <div className="fl-hard-alert-actions">
                {hasMatchedNotes && !isPreviewBuild && (
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => void openExternal(`https://github.com/Wunsch2048/Formloom/releases/tag/v${appVer}`)}
                  >
                    在 GitHub 查看
                  </button>
                )}
                <button
                  type="button"
                  className="btn-primary"
                  onClick={() => setNotesOpen(false)}
                >
                  我知道了
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )
      })()}
    </div>
  )
}
