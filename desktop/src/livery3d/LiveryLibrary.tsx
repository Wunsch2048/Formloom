/**
 * Livery Library (涂装库) — Complete FH6 full-car livery manager & vault.
 *
 * Unifies:
 * - Game PGS Livery_* (strict XUID + lock_state == 0 original ownership guard)
 * - Local 3D Livery Drafts (livery_documents)
 * - Archived original vault with 1-click restore
 * - Zero-risk "Applied on Car" amber badge + anti-accidental-delete warning
 * - Perceptual hash + same-car/layer-count duplicate grouping
 * - UDP live "Current Car" quick filter
 * - Custom folders, favorite/triage workflow, 3s hot refresh, drag-drop .zip import,
 *   and zoomable 670x376 detail modal with 11-section breakdown
 */
import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { api, fileToBase64, inHost, saveFile } from '../api'
import { Choice, Info, SelectMenu } from '../controls'
import { LatticeLoader, SmoothCollapse, usePresence } from '../motion/MicroPrimitives'
import { pageAvailable, useApp } from '../store'
import type { Data } from '../types'
import { Icon } from '../ui'
import {
  isPendingDelete,
  scheduleUndoableDelete,
  subscribePendingDeletes,
} from '../undoDelete'
import { useModalFocus } from '../useModalFocus'
import { useToolbarFlip } from '../useToolbarFlip'
import {
  archiveLiverySlot,
  batchArchiveLiverySlots,
  batchDeleteLiverySlots,
  batchExportLiveryPacks,
  batchSetLiveryFolders,
  browseLiveries,
  createLiveryDocument,
  createLiveryFolder,
  deleteLiveryFolder,
  dispatchLivery3DTransfer,
  dispatchLiveryLibraryRefresh,
  exportLiveryPack,
  fetchLiveryAccounts,
  fetchLiveryFolders,
  fetchLiveryGameStatus,
  fetchLiveryVaultHealth,
  fetchThumbBlobUrl,
  fetchVehiclesCatalog,
  importLiveryPack,
  listLiveryDocuments,
  LIVERY_LIBRARY_REFRESH_EVENT,
  liveryItemKey,
  openLiveryInEditor,
  openProjectsTab,
  startLiveryVehiclePick,
  refOf,
  renameLiveryFolder,
  renameLiverySlot,
  resolveLiveryGameWriteStatus,
  restoreLiverySlot,
  saveLiveryCustomOrder,
  updateLiveryItemMeta,
  type LiveryAccountInfo,
  type LiveryDocument,
  type LiveryFolder,
  type LiveryGameWriteStatus,
  type LiveryLibraryItem,
  type LiverySort,
  type LiveryTriage,
  type LiveryVaultHealth,
  type LiveryView,
} from './liveryApi'
import { TransplantLiveryModal, type TransplantSource } from './TransplantLiveryModal'
import { EmptyStarterCard, type EmptyStarterAction } from '../EmptyStarterCard'
import './livery3d.css'

const LIVERY_REORDER_MIME = 'application/x-formloom-livery-reorder'

const LIVERY_DRAG_MIME = 'application/x-formloom-livery-slots'
const TOOLBAR_PIN_MIME = 'application/x-formloom-livery-pin'
const MAX_PINNED = 3
const PINNED_STORAGE_KEY = 'formloom.liveryLibrary.pinnedControls.v1'
const SLOT_OCCUPIED_RESTORE_TIP = '该槽位当前已被在线涂装占用，请先归档或移出在线槽位后再恢复'
type ScopeMode = LiveryView
type LiveryShareFilter = 'all' | 'shared' | 'unshared'

type LiveryPinId =
  | 'applied'
  | 'favorite'
  | 'safe_archive'
  | 'trash'
  | 'shared'
  | 'unshared'
  | 'ultra'
  | 'group_car'
  | 'dup'

const VALID_LIVERY_PIN_IDS = new Set<LiveryPinId>([
  'applied',
  'favorite',
  'safe_archive',
  'trash',
  'shared',
  'unshared',
  'ultra',
  'group_car',
  'dup',
])

const LIVERY_SORT_OPTIONS: Array<{ value: LiverySort; label: string; shortLabel: string }> = [
  { value: 'updated', label: '更新时间', shortLabel: '更新时间' },
  { value: 'in_game', label: '游戏内排位', shortLabel: '排位' },
  { value: 'custom', label: '自定义', shortLabel: '自定义' },
  { value: 'layers', label: '层数', shortLabel: '层数' },
  { value: 'car', label: '车型', shortLabel: '车型' },
  { value: 'name', label: '名称', shortLabel: '名称' },
]

function readPinnedControls(): LiveryPinId[] {
  try {
    const raw = localStorage.getItem(PINNED_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const out: LiveryPinId[] = []
    for (const item of parsed) {
      if (typeof item === 'string' && VALID_LIVERY_PIN_IDS.has(item as LiveryPinId)) {
        const id = item as LiveryPinId
        if (!out.includes(id)) out.push(id)
      }
      if (out.length >= MAX_PINNED) break
    }
    return out
  } catch {
    return []
  }
}

function writePinnedControls(ids: LiveryPinId[]): void {
  try {
    localStorage.setItem(PINNED_STORAGE_KEY, JSON.stringify(ids.slice(0, MAX_PINNED)))
  } catch {
    // ignore storage quota errors
  }
}

const NATIVE_SECTION_LIMITS: Record<string, number> = {
  Left: 3000,
  Right: 3000,
  Top: 3000,
}

function isUltraLivery(item: LiveryLibraryItem): boolean {
  if (item.section_counts && typeof item.section_counts === 'object') {
    for (const [sec, cnt] of Object.entries(item.section_counts)) {
      const limit = NATIVE_SECTION_LIMITS[sec] ?? 1000
      if (Number(cnt || 0) > limit) return true
    }
    return false
  }
  return false
}

const KNOWN_MULTIWORD_MAKES = [
  'Alfa Romeo',
  'Aston Martin',
  'Auto Union',
  'Formula Drift',
  'Hot Wheels',
  'Land Rover',
  'Lynk & Co',
  'Mercedes-AMG',
  'Mercedes-Benz',
  'Rolls-Royce',
  'Morris Minor',
  'DeLorean',
  'Donkervoort',
  'Koenigsegg',
  'Lamborghini',
  'Mitsubishi',
  'Oldsmobile',
  'Volkswagen',
  'Pininfarina',
  'Penhall',
  'Polaris',
  'Pontiac',
  'Porsche',
  'Renault',
  'Saleen',
  'Shelby',
  'Subaru',
  'Suzuki',
  'Toyota',
  'Vauxhall',
  'Zenvo',
]

function inferMakeFromCarName(carName?: string | null): string {
  const raw = String(carName || '').trim()
  if (!raw || raw.startsWith('车型 #') || raw === '未知车型') return ''
  const noYear = raw.replace(/^\d{4}\s+/, '').trim()
  if (!noYear) return ''
  const lower = noYear.toLowerCase()
  for (const make of KNOWN_MULTIWORD_MAKES) {
    if (lower === make.toLowerCase() || lower.startsWith(make.toLowerCase() + ' ')) {
      return make
    }
  }
  const firstToken = noYear.split(/\s+/)[0] || ''
  if (!firstToken || /^#?\d+$/.test(firstToken)) return ''
  return firstToken
}

let cachedVehicleBrandMap: Record<number, string> | null = null

function clearFloatingTooltips(): void {
  window.dispatchEvent(new CustomEvent('formloom:clear-tooltip'))
}

function isSlotOccupied(item: LiveryLibraryItem): boolean {
  return (item as { slot_occupied?: boolean }).slot_occupied === true
}

function pendingFolderDeleteKey(acct: string, fid: string): string {
  return `livery-folder:${acct}:${fid}`
}

function applyPendingFolderDeletes(targetAccount: string, list: LiveryFolder[]): LiveryFolder[] {
  if (!targetAccount || list.length === 0) return list
  const hiddenIds = new Set<string>()
  for (const f of list) {
    if (isPendingDelete(pendingFolderDeleteKey(targetAccount, f.id))) {
      hiddenIds.add(f.id)
    }
  }
  if (hiddenIds.size === 0) return list
  return list
    .filter((f) => !hiddenIds.has(f.id))
    .map((f) => (f.parent_id && hiddenIds.has(f.parent_id) ? { ...f, parent_id: null } : f))
}

/** 稳定的自定义排序键：在线涂装仅绑账号+槽位（跨改名/编辑/覆盖/置顶恢复不变），归档备份保留版本戳 */
function customOrderKey(
  account: string,
  item: Pick<LiveryLibraryItem, 'slot' | 'stamp' | 'revision' | 'archived'>,
): string {
  if (!item.archived) {
    return `${account}::${item.slot}::live`
  }
  const ver = item.stamp || item.revision || ''
  return `${account}::${item.slot}::${ver}::arch`
}

/** 兼容旧版 4 段式在线排序键 `${acct}::${slot}::${stamp}::live` -> `${acct}::${slot}::live` */
function normalizeCustomOrderKey(key: string): string {
  if (!key.endsWith('::live')) return key
  const parts = key.split('::')
  if (parts.length === 4) {
    return `${parts[0]}::${parts[1]}::live`
  }
  return key
}

function normalizeCustomOrderList(keys?: string[]): string[] {
  if (!keys?.length) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const raw of keys) {
    const k = normalizeCustomOrderKey(raw)
    if (!seen.has(k)) {
      seen.add(k)
      out.push(k)
    }
  }
  return out
}

function normalizeCustomOrdersMap(raw?: Record<string, string[]> | null): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  if (!raw) return out
  for (const [scopeKey, list] of Object.entries(raw)) {
    out[scopeKey] = normalizeCustomOrderList(list)
  }
  return out
}

const SECTION_LABELS_ZH: Record<string, string> = {
  Front: '车头',
  Back: '车尾',
  Top: '车顶',
  Left: '左车身',
  Right: '右车身',
  Wing: '尾翼',
  Glass_Front: '前风挡',
  Glass_Back: '后风挡',
  Glass_Top: '玻璃车顶',
  Glass_Left: '左车窗',
  Glass_Right: '右车窗',
}

function phashHamming(a?: string | null, b?: string | null): number {
  if (!a || !b || a.length !== b.length) return 999
  let dist = 0
  for (let i = 0; i < a.length; i++) {
    const x = parseInt(a[i], 16) ^ parseInt(b[i], 16)
    if (Number.isNaN(x)) return 999
    dist += ((x & 1) + ((x >> 1) & 1) + ((x >> 2) & 1) + ((x >> 3) & 1))
  }
  return dist
}

function formatGameSlotPos(idx?: number | null): string | null {
  if (!idx || idx < 1) return null
  const cols = 4
  const row = Math.ceil(idx / cols)
  const col = ((idx - 1) % cols) + 1
  return `#${idx} · ${row}行${col}列`
}

const LIVERY_THUMB_CACHE_MAX = 1500
const LIVERY_PAGE_SIZE = 48
const liveryThumbCache = new Map<string, string>()
const liveryThumbPending = new Map<string, Promise<string>>()
const liveryThumbRefs = new Map<string, number>()

function retainThumbUrl(url: string) {
  liveryThumbRefs.set(url, (liveryThumbRefs.get(url) || 0) + 1)
}

function releaseThumbUrl(url: string) {
  const next = (liveryThumbRefs.get(url) || 0) - 1
  if (next <= 0) liveryThumbRefs.delete(url)
  else liveryThumbRefs.set(url, next)
}

function evictUnusedThumbCache(protectedKey?: string) {
  if (liveryThumbCache.size <= LIVERY_THUMB_CACHE_MAX) return
  for (const [key, blobUrl] of liveryThumbCache) {
    if (liveryThumbCache.size <= LIVERY_THUMB_CACHE_MAX) break
    if (protectedKey && key === protectedKey) continue
    if ((liveryThumbRefs.get(key) || 0) > 0) continue
    liveryThumbCache.delete(key)
    URL.revokeObjectURL(blobUrl)
  }
}

function getCachedThumbBlobUrl(url: string): Promise<string> {
  const hit = liveryThumbCache.get(url)
  if (hit) {
    liveryThumbCache.delete(url)
    liveryThumbCache.set(url, hit)
    return Promise.resolve(hit)
  }
  const existing = liveryThumbPending.get(url)
  if (existing) return existing
  const promise = fetchThumbBlobUrl(url)
    .then((blob) => {
      liveryThumbPending.delete(url)
      liveryThumbCache.set(url, blob)
      evictUnusedThumbCache(url)
      return blob
    })
    .catch((err) => {
      liveryThumbPending.delete(url)
      throw err
    })
  liveryThumbPending.set(url, promise)
  return promise
}

const liveryThumbCallbacks = new WeakMap<Element, () => void>()
let liveryThumbObserver: IntersectionObserver | null = null

function observeLiveryThumb(el: Element, onVisible: () => void): () => void {
  if (!liveryThumbObserver) {
    liveryThumbObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue
          const cb = liveryThumbCallbacks.get(entry.target)
          if (cb) {
            liveryThumbCallbacks.delete(entry.target)
            liveryThumbObserver?.unobserve(entry.target)
            cb()
          }
        }
      },
      { rootMargin: '240px' },
    )
  }
  liveryThumbCallbacks.set(el, onVisible)
  liveryThumbObserver.observe(el)
  return () => {
    liveryThumbCallbacks.delete(el)
    liveryThumbObserver?.unobserve(el)
  }
}

function LiveryThumb({ url, alt }: { url?: string | null; alt: string }) {
  const hostRef = useRef<HTMLDivElement>(null)
  const [visible, setVisible] = useState<boolean>(() => Boolean(url && liveryThumbCache.has(url)))
  const [src, setSrc] = useState<string>(() => (url ? liveryThumbCache.get(url) || '' : ''))
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    if (visible || !url) return
    if (liveryThumbCache.has(url)) {
      setVisible(true)
      return
    }
    const el = hostRef.current
    if (!el) return
    return observeLiveryThumb(el, () => setVisible(true))
  }, [visible, url])

  useEffect(() => {
    if (!url) {
      setSrc('')
      setFailed(false)
      return
    }
    const cached = liveryThumbCache.get(url)
    if (cached) {
      setSrc(cached)
      setFailed(false)
      return
    }
    if (!visible) {
      setSrc('')
      setFailed(false)
      return
    }
    setSrc('')
    setFailed(false)
    let alive = true
    void getCachedThumbBlobUrl(url)
      .then((blob) => {
        if (alive) {
          setSrc(blob)
          setFailed(false)
        }
      })
      .catch(() => {
        if (alive) {
          setSrc('')
          setFailed(true)
        }
      })
    return () => {
      alive = false
    }
  }, [url, visible])

  useEffect(() => {
    if (!url || !src) return
    retainThumbUrl(url)
    return () => {
      releaseThumbUrl(url)
      if ((liveryThumbRefs.get(url) || 0) <= 0 && liveryThumbCache.get(url) !== src && src.startsWith('blob:')) {
        URL.revokeObjectURL(src)
      }
      evictUnusedThumbCache()
    }
  }, [url, src])

  if (!url || failed) {
    return (
      <div ref={hostRef} className="fl-liv-thumb-placeholder">
        <span>暂无封面</span>
      </div>
    )
  }
  if (!src) {
    return <div ref={hostRef} className="fl-liv-thumb-placeholder is-loading" aria-hidden="true" />
  }
  return (
    <img
      className="fl-liv-thumb-img"
      src={src}
      alt={alt}
      loading="lazy"
      decoding="async"
      onError={() => {
        if (url && liveryThumbCache.get(url) === src) {
          liveryThumbCache.delete(url)
        }
        setSrc('')
        setFailed(true)
      }}
    />
  )
}

const LIVERY_SNAP_KEY = 'formloom.liveryLibrary.snapshot.v1'

type LiveryLibrarySnapshot = {
  v: 1
  account: string
  accounts: LiveryAccountInfo[]
  scope: ScopeMode
  items: LiveryLibraryItem[]
  folders: LiveryFolder[]
  customOrders: Record<string, string[]>
}

function readLiverySnapshot(): LiveryLibrarySnapshot | null {
  try {
    const raw = localStorage.getItem(LIVERY_SNAP_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (
      !parsed ||
      parsed.v !== 1 ||
      typeof parsed.account !== 'string' ||
      !parsed.account ||
      !Array.isArray(parsed.accounts) ||
      !Array.isArray(parsed.items) ||
      !Array.isArray(parsed.folders)
    ) {
      return null
    }
    return {
      v: 1,
      account: parsed.account,
      accounts: parsed.accounts,
      scope: parsed.scope === 'own_original' ? 'own_original' : 'own_original',
      items: parsed.items,
      folders: parsed.folders,
      customOrders: normalizeCustomOrdersMap(parsed.customOrders),
    }
  } catch {
    return null
  }
}

let liverySnapTimer: ReturnType<typeof setTimeout> | null = null
let pendingLiverySnap: Omit<LiveryLibrarySnapshot, 'v'> | null = null

function writeLiverySnapshot(snap: Omit<LiveryLibrarySnapshot, 'v'> | null): void {
  if (liverySnapTimer !== null) {
    clearTimeout(liverySnapTimer)
    liverySnapTimer = null
  }
  if (!snap || !snap.account) {
    pendingLiverySnap = null
    try {
      localStorage.removeItem(LIVERY_SNAP_KEY)
    } catch {
      // ignore storage quota errors
    }
    return
  }
  pendingLiverySnap = snap
  liverySnapTimer = setTimeout(() => {
    liverySnapTimer = null
    const latest = pendingLiverySnap
    pendingLiverySnap = null
    if (!latest || !latest.account) return
    try {
      localStorage.setItem(
        LIVERY_SNAP_KEY,
        JSON.stringify({
          v: 1,
          account: latest.account,
          accounts: latest.accounts,
          scope: latest.scope,
          items: latest.items.slice(0, 250),
          folders: latest.folders,
          customOrders: latest.customOrders,
        }),
      )
    } catch {
      // ignore storage quota errors
    }
  }, 500)
}

export function LiveryLibrary() {
  const app = useApp()
  const { page, go, notify, settings } = app
  const active = page === 'liveries'
  const ultraMode = Boolean(app.settings?.ultraLayers)
  const initialSnap = useMemo(() => readLiverySnapshot(), [])

  const [accounts, setAccounts] = useState<LiveryAccountInfo[]>(() => initialSnap?.accounts ?? [])
  const [accountIssue, setAccountIssue] = useState('')
  const accountsRef = useRef<LiveryAccountInfo[]>(initialSnap?.accounts ?? [])
  accountsRef.current = accounts
  const [account, setAccount] = useState(() => initialSnap?.account ?? '')
  const [verifiedAccount, setVerifiedAccount] = useState('')
  const [gameProbe, setGameStatus] = useState<LiveryGameWriteStatus>({
    access: 'unknown',
    running: null,
    canWrite: null,
    detail: '正在核实游戏运行与存档可写状态…',
  })
  const [backendReady, setBackendReady] = useState(true)
  const [vaultHealth, setVaultHealth] = useState<LiveryVaultHealth>({ vault_available: true })
  const [teleOrdinal, setTeleOrdinal] = useState<number | null>(null)

  // 游戏已退出只说明进程空闲，不能证明所选账号的当前存档仍可访问。
  const gameStatus: LiveryGameWriteStatus =
    gameProbe.access === 'writable' && (!backendReady || accountIssue || !account || verifiedAccount !== account)
      ? { access: 'unknown', running: gameProbe.running, canWrite: null, detail: accountIssue || '尚未核实当前存档账号，请刷新后重试' }
      : gameProbe
  const canWriteGameSave = gameStatus.access === 'writable'
  const writeBlockedReason =
    gameStatus.access === 'readonly'
      ? gameStatus.running
        ? '检测到 FH6 正在运行，请先关闭游戏后再操作真实游戏存档'
        : gameStatus.detail || '游戏存档目录当前为只读保护状态，暂不可写入或删槽'
      : gameStatus.detail || '尚未核实游戏与存档可写状态，请稍后刷新重试'
  const canOpenProjects = pageAvailable('projects', settings)
  const canOpenLivery3D = pageAvailable('livery3d', settings)

  const [scope, setScope] = useState<ScopeMode>('own_original')
  const prevNonFolderScopeRef = useRef<ScopeMode>('own_original')
  const [folderId, setFolderId] = useState<string>('')
  const folderIdRef = useRef(folderId)
  folderIdRef.current = folderId
  const [folders, setFolders] = useState<LiveryFolder[]>(() => initialSnap?.folders ?? [])
  const foldersRef = useRef<LiveryFolder[]>(folders)
  foldersRef.current = folders
  const [pendingDeleteTick, setPendingDeleteTick] = useState(0)
  useEffect(() => subscribePendingDeletes(() => setPendingDeleteTick((n) => n + 1)), [])
  const vaultAvailableRef = useRef(vaultHealth.vault_available)
  vaultAvailableRef.current = vaultHealth.vault_available

  const exitFolder = useCallback((opts?: { vaultAvailable?: boolean }) => {
    setFolderId('')
    const canUseArchive = opts?.vaultAvailable ?? vaultAvailableRef.current
    setScope((prev) => {
      if (prev !== 'all') return !canUseArchive && prev === 'archived' ? 'own_original' : prev
      const fallback = prevNonFolderScopeRef.current || 'own_original'
      return !canUseArchive && fallback === 'archived' ? 'own_original' : fallback
    })
  }, [])
  const [shelfCollapsed, setShelfCollapsed] = useState(false)
  const [dragFolderTarget, setDragFolderTarget] = useState<string | null>(null)
  const [cardCtxMenu, setCardCtxMenu] = useState<{ x: number; y: number; item: LiveryLibraryItem } | null>(null)

  const [items, setItems] = useState<LiveryLibraryItem[]>(() => initialSnap?.items ?? [])
  const itemsRef = useRef<LiveryLibraryItem[]>(items)
  itemsRef.current = items
  const [renderLimit, setRenderLimit] = useState(LIVERY_PAGE_SIZE)
  const gridTailRef = useRef<HTMLDivElement>(null)
  const [drafts, setDrafts] = useState<LiveryDocument[]>([])
  const [loading, setLoading] = useState(false)

  const [query, setQuery] = useState('')
  const deferredQuery = useDeferredValue(query)
  const [sortBy, setSortBy] = useState<LiverySort>(() => {
    try {
      const saved = localStorage.getItem('liveryLibrary.sortBy')
      return saved === 'updated' ||
        saved === 'in_game' ||
        saved === 'custom' ||
        saved === 'layers' ||
        saved === 'car' ||
        saved === 'name'
        ? saved
        : 'updated'
    } catch {
      return 'updated'
    }
  })
  const [onlyApplied, setOnlyApplied] = useState(false)
  const [onlySafeArchive, setOnlySafeArchive] = useState(false)
  const [onlyFav, setOnlyFav] = useState(false)
  const [customOrders, setCustomOrders] = useState<Record<string, string[]>>(() => initialSnap?.customOrders ?? {})
  const [dragReorderKey, setDragReorderKey] = useState<string | null>(null)
  const [dragOverKey, setDragOverKey] = useState<string | null>(null)
  const [triageFilter, setTriageFilter] = useState<LiveryTriage>('none')
  const [shareFilter, setShareFilter] = useState<LiveryShareFilter>('all')
  const [onlyUltra, setOnlyUltra] = useState(false)
  const [makeFilter, setMakeFilter] = useState('')
  const [groupByCar, setGroupByCar] = useState(false)
  const [collapsedCarGroups, setCollapsedCarGroups] = useState<Record<string, boolean>>({})
  const [dupMode, setDupMode] = useState(false)
  const [onlyCurrentCar, setOnlyCurrentCar] = useState(false)
  const [autoRefresh, setAutoRefresh] = useState(true)
  const [vehicleBrandMap, setVehicleBrandMap] = useState<Record<number, string>>(() => cachedVehicleBrandMap || {})

  const [filterOpen, setFilterOpen] = useState(false)
  const [viewOpen, setViewOpen] = useState(false)
  const filterPresence = usePresence(active && filterOpen, 145)
  const viewPresence = usePresence(active && viewOpen, 145)
  const filterBtnRef = useRef<HTMLButtonElement>(null)
  const toolbarRef = useRef<HTMLDivElement>(null)
  const filterPopoverRef = useRef<HTMLDivElement>(null)
  const [filterPos, setFilterPos] = useState<{ top: number; left: number; width: number }>({ top: 0, left: 0, width: 384 })
  const viewBtnRef = useRef<HTMLButtonElement>(null)
  const viewPopoverRef = useRef<HTMLDivElement>(null)
  const [viewPos, setViewPos] = useState<{ top: number; left: number; width: number }>({ top: 0, left: 0, width: 296 })

  const [pinnedControls, setPinnedControls] = useState<LiveryPinId[]>(() => readPinnedControls())
  const [editingPins, setEditingPins] = useState(false)
  const [pressingPinId, setPressingPinId] = useState<LiveryPinId | null>(null)
  const [draggingPinId, setDraggingPinId] = useState<LiveryPinId | null>(null)
  const [draggingPinSource, setDraggingPinSource] = useState<'popover' | 'toolbar' | null>(null)
  const draggingPinIdRef = useRef<LiveryPinId | null>(null)
  const draggingPinSourceRef = useRef<'popover' | 'toolbar' | null>(null)
  const pinZoneRef = useRef<HTMLDivElement>(null)
  const pinLongPressTimerRef = useRef<number | null>(null)
  const pinPressOriginRef = useRef<{ x: number; y: number } | null>(null)
  const suppressNextPinClickRef = useRef<LiveryPinId | null>(null)
  const suppressReleaseCleanupRef = useRef<(() => void) | null>(null)
  const suppressClearTimerRef = useRef<number | null>(null)
  const cancelPinLongPress = useCallback(() => {
    if (pinLongPressTimerRef.current !== null) {
      window.clearTimeout(pinLongPressTimerRef.current)
      pinLongPressTimerRef.current = null
    }
    pinPressOriginRef.current = null
    setPressingPinId(null)
  }, [])
  const clearPinSuppress = useCallback(() => {
    if (suppressReleaseCleanupRef.current !== null) {
      const cleanup = suppressReleaseCleanupRef.current
      suppressReleaseCleanupRef.current = null
      cleanup()
    }
    if (suppressClearTimerRef.current !== null) {
      window.clearTimeout(suppressClearTimerRef.current)
      suppressClearTimerRef.current = null
    }
    suppressNextPinClickRef.current = null
  }, [])
  const [pinDropOver, setPinDropOver] = useState(false)
  const [pinReorderTarget, setPinReorderTarget] = useState<{ id: LiveryPinId; pos: 'before' | 'after' } | null>(null)
  const [pinCtxMenu, setPinCtxMenu] = useState<{ x: number; y: number; id: LiveryPinId } | null>(null)
  const [manualRefreshing, setManualRefreshing] = useState(false)

  const [selectedKeys, setSelectedKeys] = useState<string[]>([])
  const [previewItem, setPreviewItem] = useState<LiveryLibraryItem | null>(null)
  const [transplantSource, setTransplantSource] = useState<TransplantSource | null>(null)
  const [previewZoom, setPreviewZoom] = useState(1)
  const [previewPan, setPreviewPan] = useState({ x: 0, y: 0 })
  const panDragRef = useRef<{ x: number; y: number; px: number; py: number } | null>(null)

  const [renameTarget, setRenameTarget] = useState<{ account: string; item: LiveryLibraryItem; name: string } | null>(null)
  const [deleteConfirm, setDeleteConfirm] = useState<{ account: string; items: LiveryLibraryItem[] } | null>(null)
  const [newDraftOpen, setNewDraftOpen] = useState(false)
  const [newDraftName, setNewDraftName] = useState('新整车涂装')
  const [newDraftCar, setNewDraftCar] = useState<number>(0)
  const [vehicles, setVehicles] = useState<Array<{ ordinal: number; name: string }>>([])
  const [vehicleSearch, setVehicleSearch] = useState('')
  const [newFolderOpen, setNewFolderOpen] = useState(false)
  const [newFolderName, setNewFolderName] = useState('')
  const [newFolderParentId, setNewFolderParentId] = useState<string>('')
  const [editFolderTarget, setEditFolderTarget] = useState<{ id: string; name: string; parentId: string } | null>(null)
  const [dropOver, setDropOver] = useState(false)
  const [busy, setBusy] = useState(false)

  const previewModalRef = useRef<HTMLDivElement>(null)
  const previewStageRef = useRef<HTMLDivElement>(null)
  const deleteModalRef = useRef<HTMLDivElement>(null)
  const renameModalRef = useRef<HTMLDivElement>(null)
  const newDraftModalRef = useRef<HTMLDivElement>(null)
  const newFolderModalRef = useRef<HTMLDivElement>(null)
  const editFolderModalRef = useRef<HTMLDivElement>(null)
  const importInputRef = useRef<HTMLInputElement>(null)
  const lastAnchorKeyRef = useRef<string>('')
  const activeRef = useRef(active)
  activeRef.current = active
  const accountRef = useRef(account)
  const scopeRef = useRef(scope)
  const prevAccountRef = useRef(account)
  const accountEpochRef = useRef(0)
  const queryEpochRef = useRef(0)
  const busyCountRef = useRef(0)
  const loadSeqRef = useRef(0)
  const accountsSeqRef = useRef(0)
  const statusSeqRef = useRef(0)
  const metaChainRef = useRef<Map<string, Promise<void>>>(new Map())
  const metaPendingPatchRef = useRef<Map<string, { pending: number; patch: Partial<LiveryLibraryItem> }>>(new Map())
  const inFlightOrderScopesRef = useRef<Map<string, number>>(new Map())
  const activeQueryKeyRef = useRef('')
  const inFlightKeyRef = useRef<string | null>(null)
  const pendingRefreshRef = useRef(false)
  const selfDispatchingRefreshRef = useRef(false)
  const loadLiveriesRef = useRef<
    ((silent?: boolean, opts?: { forceNew?: boolean; expectedAccountEpoch?: number }) => Promise<void>) | null
  >(null)
  const listCacheRef = useRef<
    Map<string, { items: LiveryLibraryItem[]; folders: LiveryFolder[]; customOrders: Record<string, string[]> }>
  >(
    initialSnap
      ? new Map([
          [
            `${initialSnap.account}|${initialSnap.scope}`,
            {
              items: initialSnap.items,
              folders: initialSnap.folders,
              customOrders: initialSnap.customOrders,
            },
          ],
        ])
      : new Map(),
  )
  const latestCustomOrdersRef = useRef<Record<string, string[]>>(initialSnap?.customOrders ?? {})
  const committedCustomOrdersRef = useRef<Record<string, string[]>>(initialSnap?.customOrders ?? {})
  const customOrderSeqRef = useRef<Map<string, number>>(new Map())
  const customOrderChainRef = useRef<Map<string, Promise<void>>>(new Map())
  const dragReorderPinnedRef = useRef<boolean | null>(null)

  const syncCachedCustomOrders = useCallback((targetAccount: string, nextOrders: Record<string, string[]>) => {
    const prefix = `${targetAccount}|`
    for (const [k, entry] of listCacheRef.current.entries()) {
      if (k.startsWith(prefix)) {
        listCacheRef.current.set(k, { ...entry, customOrders: nextOrders })
        if (k === `${targetAccount}|own_original`) {
          writeLiverySnapshot({
            account: targetAccount,
            accounts: accountsRef.current,
            scope: 'own_original',
            items: entry.items,
            folders: entry.folders,
            customOrders: nextOrders,
          })
        }
      }
    }
  }, [])

  const notifyExternalLibraryRefresh = useCallback(() => {
    selfDispatchingRefreshRef.current = true
    try {
      dispatchLiveryLibraryRefresh()
    } finally {
      selfDispatchingRefreshRef.current = false
    }
  }, [])

  const beginBusy = useCallback(() => {
    busyCountRef.current += 1
    setBusy(true)
  }, [])
  const endBusy = useCallback(() => {
    busyCountRef.current = Math.max(0, busyCountRef.current - 1)
    setBusy(busyCountRef.current > 0)
  }, [])
  const isSameContext = useCallback(
    (capturedAccount: string, capturedEpoch: number, capturedScope?: ScopeMode) =>
      activeRef.current &&
      capturedAccount === accountRef.current &&
      capturedEpoch === accountEpochRef.current &&
      (capturedScope === undefined || capturedScope === scopeRef.current),
    [],
  )

  const itemKeyOf = useCallback(
    (item: Pick<LiveryLibraryItem, 'slot' | 'stamp' | 'revision' | 'archived'>) => liveryItemKey(account, item),
    [account],
  )
  const customOrderKeyOf = useCallback(
    (item: Pick<LiveryLibraryItem, 'slot' | 'stamp' | 'revision' | 'archived'>) => customOrderKey(account, item),
    [account],
  )

  useModalFocus(previewModalRef, active && !!previewItem, () => setPreviewItem(null))
  useModalFocus(deleteModalRef, active && !!deleteConfirm, () => setDeleteConfirm(null))
  useModalFocus(renameModalRef, active && Boolean(renameTarget), () => setRenameTarget(null))
  useModalFocus(newDraftModalRef, active && newDraftOpen, () => setNewDraftOpen(false))
  useModalFocus(newFolderModalRef, active && newFolderOpen, () => { if (!busy) setNewFolderOpen(false) })
  useModalFocus(editFolderModalRef, active && !!editFolderTarget, () => { if (!busy) setEditFolderTarget(null) })

  useEffect(() => {
    if (!active || !previewItem) return
    const el = previewStageRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18
      setPreviewZoom((z) => {
        const next = Math.max(0.5, Math.min(8, Number((z * factor).toFixed(2))))
        if (next <= 1) setPreviewPan({ x: 0, y: 0 })
        return next
      })
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [active, previewItem])

  useEffect(() => {
    setSelectedKeys([])
    lastAnchorKeyRef.current = ''
    exitFolder()
    setPreviewItem(null)
    setTransplantSource(null)
    setRenameTarget(null)
    setDeleteConfirm(null)
    setNewFolderOpen(false)
    setEditFolderTarget(null)
    setCardCtxMenu(null)
    setPinCtxMenu(null)
    setEditingPins(false)
    cancelPinLongPress()
    clearPinSuppress()
    setFilterOpen(false)
    setViewOpen(false)
    setMakeFilter('')
    setCollapsedCarGroups({})
  }, [account, exitFolder, cancelPinLongPress, clearPinSuppress])

  useEffect(() => {
    if (!active) {
      setFilterOpen(false)
      setViewOpen(false)
      setCardCtxMenu(null)
      setPreviewItem(null)
      setDeleteConfirm(null)
      setRenameTarget(null)
      setNewDraftOpen(false)
      setNewFolderOpen(false)
      setEditFolderTarget(null)
      setTransplantSource(null)
      setDropOver(false)
      setPinCtxMenu(null)
      setEditingPins(false)
      cancelPinLongPress()
      clearPinSuppress()
      draggingPinIdRef.current = null
      draggingPinSourceRef.current = null
      setDraggingPinId(null)
      setDraggingPinSource(null)
      setPinDropOver(false)
      setPinReorderTarget(null)
    }
  }, [active, cancelPinLongPress, clearPinSuppress])

  useEffect(() => {
    return () => {
      if (pinLongPressTimerRef.current !== null) {
        window.clearTimeout(pinLongPressTimerRef.current)
        pinLongPressTimerRef.current = null
      }
      pinPressOriginRef.current = null
      if (suppressReleaseCleanupRef.current !== null) {
        const cleanup = suppressReleaseCleanupRef.current
        suppressReleaseCleanupRef.current = null
        cleanup()
      }
      if (suppressClearTimerRef.current !== null) {
        window.clearTimeout(suppressClearTimerRef.current)
        suppressClearTimerRef.current = null
      }
      suppressNextPinClickRef.current = null
    }
  }, [])

  useEffect(() => {
    if (!editingPins) {
      cancelPinLongPress()
      clearPinSuppress()
      return
    }
    const onPointerDown = (e: PointerEvent) => {
      const t = e.target as Node | null
      if (
        pinZoneRef.current?.contains(t) ||
        filterBtnRef.current?.contains(t) ||
        viewBtnRef.current?.contains(t) ||
        filterPopoverRef.current?.contains(t) ||
        viewPopoverRef.current?.contains(t)
      ) {
        return
      }
      setEditingPins(false)
      clearFloatingTooltips()
    }
    window.addEventListener('pointerdown', onPointerDown)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown)
    }
  }, [editingPins, cancelPinLongPress, clearPinSuppress])

  useEffect(() => {
    if (!draggingPinId) return
    const resetDrag = () => {
      draggingPinIdRef.current = null
      draggingPinSourceRef.current = null
      setDraggingPinId(null)
      setDraggingPinSource(null)
      setPinDropOver(false)
      setPinReorderTarget(null)
    }
    window.addEventListener('dragend', resetDrag)
    window.addEventListener('drop', resetDrag)
    return () => {
      window.removeEventListener('dragend', resetDrag)
      window.removeEventListener('drop', resetDrag)
    }
  }, [draggingPinId])

  // Preload official vehicle brand map once for accurate brand filtering across all liveries
  useEffect(() => {
    if (!active || !backendReady || cachedVehicleBrandMap) return
    let alive = true
    void fetchVehiclesCatalog()
      .then((res) => {
        if (!alive) return
        const list = Array.isArray(res) ? res : res.vehicles || res.items || []
        const brandsDict = !Array.isArray(res) && res && typeof res === 'object'
          ? ((res as Data).brands as Record<string, string> | undefined)
          : undefined
        const nextMap: Record<number, string> = {}
        for (const v of list) {
          const ord = Number(v?.ordinal || v?.car_id || 0)
          if (!ord) continue
          const brand = String(
            v?.brand_name ||
              (v?.brand_id && brandsDict?.[String(v.brand_id)]) ||
              v?.make ||
              v?.manufacturer ||
              '',
          ).trim()
          if (brand) nextMap[ord] = brand
        }
        cachedVehicleBrandMap = nextMap
        setVehicleBrandMap(nextMap)
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [active, backendReady])

  useLayoutEffect(() => {
    if (!filterOpen) return
    clearFloatingTooltips()
    const updatePos = () => {
      const btn = filterBtnRef.current
      if (!btn) return
      const rect = btn.getBoundingClientRect()
      const vw = window.innerWidth
      const width = Math.min(384, Math.max(296, vw - 24))
      let left = rect.left
      if (left + width > vw - 12) left = Math.max(12, vw - width - 12)
      const top = Math.min(rect.bottom + 6, Math.max(12, window.innerHeight - 160))
      setFilterPos({ top, left, width })
    }
    updatePos()
    const onPointerDown = (e: PointerEvent) => {
      const t = e.target as Node | null
      if (filterPopoverRef.current?.contains(t) || filterBtnRef.current?.contains(t)) return
      if (editingPins && pinZoneRef.current?.contains(t)) return
      setFilterOpen(false)
      clearFloatingTooltips()
    }
    window.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('resize', updatePos)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('resize', updatePos)
    }
  }, [filterOpen, editingPins])

  useLayoutEffect(() => {
    if (!viewOpen) return
    clearFloatingTooltips()
    const updatePos = () => {
      const btn = viewBtnRef.current
      if (!btn) return
      const rect = btn.getBoundingClientRect()
      const vw = window.innerWidth
      const width = Math.min(308, Math.max(264, vw - 24))
      let left = rect.left
      if (left + width > vw - 12) left = Math.max(12, vw - width - 12)
      const top = Math.min(rect.bottom + 6, Math.max(12, window.innerHeight - 180))
      setViewPos({ top, left, width })
    }
    updatePos()
    const onPointerDown = (e: PointerEvent) => {
      const t = e.target as Node | null
      if (viewPopoverRef.current?.contains(t) || viewBtnRef.current?.contains(t)) return
      if (editingPins && pinZoneRef.current?.contains(t)) return
      setViewOpen(false)
      clearFloatingTooltips()
    }
    window.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('resize', updatePos)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('resize', updatePos)
    }
  }, [viewOpen, editingPins])

  useLayoutEffect(() => {
    if (!vaultHealth.vault_available) {
      setNewFolderOpen(false)
      setEditFolderTarget(null)
      exitFolder({ vaultAvailable: false })
    }
  }, [vaultHealth.vault_available, exitFolder])

  // Live UDP current car ordinal or currently selected 「选车排雷」 project vehicle ordinal
  const udpCarOrdinal: number | null = useMemo(() => {
    const raw =
      teleOrdinal ??
      (app as unknown as Record<string, any>).udp?.car_ordinal ??
      (app as unknown as Record<string, any>).liveVehicle?.ordinal ??
      app.project?.vehicle?.ordinal ??
      app.project?.vehicle_ordinal ??
      null
    return typeof raw === 'number' && raw > 0 ? raw : null
  }, [app, teleOrdinal])

  const loadDrafts = useCallback(async () => {
    try {
      const res = await listLiveryDocuments()
      setDrafts(res.documents || [])
    } catch {
      // Phase 1 route unavailable only when backend offline
    }
  }, [])

  const refreshGameStatus = useCallback(async () => {
    const seq = ++statusSeqRef.current
    try {
      const stRes = await fetchLiveryGameStatus()
      if (seq !== statusSeqRef.current) return
      setGameStatus(resolveLiveryGameWriteStatus(stRes))
    } catch {
      if (seq !== statusSeqRef.current) return
      setGameStatus({
        access: 'unknown',
        running: null,
        canWrite: null,
        detail: '无法核实游戏运行与存档可写状态，已暂停真实存档写入操作。',
      })
    }
  }, [])

  const loadAccountsAndFolders = useCallback(async () => {
    const seq = ++accountsSeqRef.current
    void refreshGameStatus()
    try {
      const [accRes, healthRes] = await Promise.all([
        fetchLiveryAccounts(),
        fetchLiveryVaultHealth().catch(() => ({ vault_available: true })),
      ])
      if (seq !== accountsSeqRef.current || !activeRef.current) return
      setBackendReady(true)
      setVaultHealth(healthRes)
      const list = accRes.accounts || []
      setAccountIssue(list.length ? '' : accRes.message || '')
      setAccounts(list)
      const chosen = accRes.active || list[0]?.key || ''
      if (!chosen) {
        writeLiverySnapshot(null)
        listCacheRef.current.clear()
        setItems([])
        setFolders([])
        setVerifiedAccount('')
      }
      setAccount((prev) => (prev && list.some((a) => a.key === prev) ? prev : chosen))
    } catch (err: any) {
      if (seq !== accountsSeqRef.current || !activeRef.current) return
      setAccountIssue('未能核实游戏存档账号，请刷新后重试')
      if (err?.status === 404) {
        setBackendReady(false)
      }
    }
    void api<Data>('/vehicles/telemetry')
      .then((t) => {
        if (seq !== accountsSeqRef.current || !activeRef.current) return
        const ord = Number(t?.ordinal || 0)
        setTeleOrdinal(ord > 0 ? ord : null)
      })
      .catch(() => {})
  }, [refreshGameStatus])

  const patchCachedItems = useCallback(
    (
      targetAccount: string,
      expectedEpoch: number,
      updater: (item: LiveryLibraryItem) => LiveryLibraryItem,
    ) => {
      const prefix = `${targetAccount}|`
      for (const [key, entry] of listCacheRef.current.entries()) {
        if (key.startsWith(prefix)) {
          listCacheRef.current.set(key, { ...entry, items: entry.items.map(updater) })
        }
      }
      if (accountRef.current === targetAccount && accountEpochRef.current === expectedEpoch) {
        setItems((prev) => prev.map(updater))
        setPreviewItem((prev) => (prev ? updater(prev) : prev))
      }
    },
    [],
  )

  const invalidateAccountCaches = useCallback((targetAccount: string, keepKey?: string) => {
    const prefix = `${targetAccount}|`
    for (const key of Array.from(listCacheRef.current.keys())) {
      if (key.startsWith(prefix) && key !== keepKey) {
        listCacheRef.current.delete(key)
      }
    }
    if (keepKey !== `${targetAccount}|own_original`) {
      const snap = readLiverySnapshot()
      if (snap?.account === targetAccount) {
        writeLiverySnapshot(null)
      }
    }
  }, [])

  // Only account/scope/page state changes may update activeQueryKeyRef and bump epochs.
  useLayoutEffect(() => {
    if (prevAccountRef.current !== account) {
      prevAccountRef.current = account
      accountEpochRef.current += 1
      setVerifiedAccount('')
    }
    accountRef.current = account
    scopeRef.current = scope
    queryEpochRef.current += 1
    loadSeqRef.current += 1
    inFlightKeyRef.current = null
    pendingRefreshRef.current = false
    activeQueryKeyRef.current = active && account && backendReady ? `${account}|${scope}` : ''
  }, [active, account, backendReady, scope])

  const loadLiveries = useCallback(
    async (silent = false, opts?: { forceNew?: boolean; expectedAccountEpoch?: number }) => {
      const reqAccount = account
      const reqScope = scope
      const reqKey = `${reqAccount}|${reqScope}`
      const reqAccountEpoch = opts?.expectedAccountEpoch ?? accountEpochRef.current
      const reqQueryEpoch = queryEpochRef.current
      if (
        !activeRef.current ||
        !reqAccount ||
        !backendReady ||
        reqAccount !== accountRef.current ||
        reqScope !== scopeRef.current ||
        reqKey !== activeQueryKeyRef.current ||
        reqAccountEpoch !== accountEpochRef.current
      ) {
        return
      }

      // 仅当同一查询键的请求正在进行且本次为后台静默刷新时，合并为一次待刷标记
      if (silent && !opts?.forceNew && inFlightKeyRef.current === reqKey) {
        pendingRefreshRef.current = true
        return
      }

      const seq = ++loadSeqRef.current
      inFlightKeyRef.current = reqKey
      pendingRefreshRef.current = false
      if (!silent) setLoading(true)
      try {
        const [livRes, folRes] = await Promise.all([
          browseLiveries(reqAccount, {
            view: reqScope,
          }),
          fetchLiveryFolders(reqAccount).catch(() => null),
        ])
        if (
          !activeRef.current ||
          seq !== loadSeqRef.current ||
          reqKey !== activeQueryKeyRef.current ||
          reqAccount !== accountRef.current ||
          reqScope !== scopeRef.current ||
          reqAccountEpoch !== accountEpochRef.current ||
          reqQueryEpoch !== queryEpochRef.current
        ) {
          return
        }
        setVerifiedAccount(reqAccount)
        const prevCachedFolders = listCacheRef.current.get(reqKey)?.folders
        const nextFolders = folRes !== null ? folRes.folders || [] : (prevCachedFolders ?? foldersRef.current)
        const rawNextItems = livRes.items || []
        const nextItems = rawNextItems.map((it) => {
          const itemKey = liveryItemKey(reqAccount, it)
          const pendingMeta = metaPendingPatchRef.current.get(itemKey)
          return pendingMeta && pendingMeta.pending > 0 ? { ...it, ...pendingMeta.patch } : it
        })
        const serverCustomOrders = normalizeCustomOrdersMap(livRes.custom_orders)
        const nextCustomOrders: Record<string, string[]> = { ...serverCustomOrders }
        const orderPrefix = `${reqAccount}|`
        for (const [mKey, inflightCnt] of inFlightOrderScopesRef.current.entries()) {
          if (inflightCnt > 0 && mKey.startsWith(orderPrefix)) {
            const scopeKey = mKey.slice(orderPrefix.length)
            if (Object.prototype.hasOwnProperty.call(latestCustomOrdersRef.current, scopeKey)) {
              nextCustomOrders[scopeKey] = latestCustomOrdersRef.current[scopeKey]
            }
          }
        }
        listCacheRef.current.set(reqKey, {
          items: nextItems,
          folders: nextFolders,
          customOrders: nextCustomOrders,
        })
        if (reqScope === 'own_original') {
          const existingSnap = readLiverySnapshot()
          const snapFolders =
            folRes !== null
              ? nextFolders
              : existingSnap?.account === reqAccount
                ? existingSnap.folders
                : nextFolders
          writeLiverySnapshot({
            account: reqAccount,
            accounts: accountsRef.current,
            scope: 'own_original',
            items: nextItems,
            folders: snapFolders,
            customOrders: nextCustomOrders,
          })
        }
        setItems(nextItems)
        committedCustomOrdersRef.current = serverCustomOrders
        latestCustomOrdersRef.current = nextCustomOrders
        setCustomOrders(nextCustomOrders)
        const resolveMatchingItem = (target: LiveryLibraryItem): LiveryLibraryItem | null => {
          const targetKey = liveryItemKey(reqAccount, target)
          const exact = nextItems.find((x) => liveryItemKey(reqAccount, x) === targetKey)
          if (exact) return exact
          if (!target.archived) {
            const byLiveSlot = nextItems.find((x) => !x.archived && x.slot === target.slot)
            if (byLiveSlot) return byLiveSlot
          } else {
            const byArchivedRef = nextItems.find(
              (x) => Boolean(x.archived) && x.slot === target.slot && (x.stamp || '') === (target.stamp || ''),
            )
            if (byArchivedRef) return byArchivedRef
          }
          return null
        }
        setPreviewItem((prev) => (prev ? resolveMatchingItem(prev) : null))
        setCardCtxMenu((prev) => {
          if (!prev) return null
          const matched = resolveMatchingItem(prev.item)
          return matched ? { ...prev, item: matched } : null
        })
        if (folRes !== null) {
          setFolders(nextFolders)
        }
        // 热刷新/重载后严格按完整版本键过滤旧选区，若同槽位换戳自动清除旧选择
        const validKeys = new Set(nextItems.map((it) => liveryItemKey(reqAccount, it)))
        setSelectedKeys((prev) => {
          if (prev.length === 0) return prev
          const filtered = prev.filter((k) => validKeys.has(k))
          return filtered.length === prev.length ? prev : filtered
        })
        if (lastAnchorKeyRef.current && !validKeys.has(lastAnchorKeyRef.current)) {
          lastAnchorKeyRef.current = ''
        }
        if (
          folRes !== null &&
          folderIdRef.current &&
          !applyPendingFolderDeletes(reqAccount, nextFolders).some((f) => f.id === folderIdRef.current)
        ) {
          exitFolder({
            vaultAvailable: typeof livRes.vault_available === 'boolean' ? livRes.vault_available : undefined,
          })
        }
        if (typeof livRes.vault_available === 'boolean') {
          setVaultHealth((prev) => ({
            ...prev,
            vault_available: livRes.vault_available!,
          }))
        }
      } catch (err: any) {
        if (
          !activeRef.current ||
          seq !== loadSeqRef.current ||
          reqKey !== activeQueryKeyRef.current ||
          reqAccount !== accountRef.current ||
          reqScope !== scopeRef.current ||
          reqAccountEpoch !== accountEpochRef.current ||
          reqQueryEpoch !== queryEpochRef.current
        ) {
          return
        }
        setVerifiedAccount('')
        if (err?.status === 404 || err?.status === 409) void loadAccountsAndFolders()
        if (!silent) notify(err instanceof Error ? err.message : '读取涂装库失败')
      } finally {
        if (
          seq === loadSeqRef.current &&
          reqKey === activeQueryKeyRef.current &&
          reqAccountEpoch === accountEpochRef.current &&
          reqQueryEpoch === queryEpochRef.current
        ) {
          inFlightKeyRef.current = null
          setLoading(false)
          if (pendingRefreshRef.current && activeRef.current) {
            pendingRefreshRef.current = false
            void loadLiveriesRef.current?.(true, { expectedAccountEpoch: reqAccountEpoch })
          }
        }
      }
    },
    [account, backendReady, scope, notify, exitFolder, loadAccountsAndFolders],
  )
  loadLiveriesRef.current = loadLiveries

  useEffect(() => {
    if (!active) return
    void loadAccountsAndFolders()
    void loadDrafts()
  }, [active, loadAccountsAndFolders, loadDrafts])

  useEffect(() => {
    if (!active || !account || !backendReady) {
      setVerifiedAccount('')
      setLoading(false)
      return
    }
    const cacheKey = `${account}|${scope}`
    const epochAtStart = accountEpochRef.current
    const cached = listCacheRef.current.get(cacheKey)
    if (cached) {
      const normalizedOrders = normalizeCustomOrdersMap(cached.customOrders)
      setItems(cached.items)
      setFolders(cached.folders)
      committedCustomOrdersRef.current = normalizedOrders
      latestCustomOrdersRef.current = normalizedOrders
      setCustomOrders(normalizedOrders)
      setLoading(false)
      void loadLiveries(true, { forceNew: true, expectedAccountEpoch: epochAtStart })
    } else {
      setItems([])
      setFolders([])
      committedCustomOrdersRef.current = {}
      latestCustomOrdersRef.current = {}
      setCustomOrders({})
      void loadLiveries(false, { forceNew: true, expectedAccountEpoch: epochAtStart })
    }
    return () => {
      loadSeqRef.current += 1
      inFlightKeyRef.current = null
      pendingRefreshRef.current = false
    }
  }, [active, account, backendReady, scope, loadLiveries])

  // Hot refresh immediately whenever 3D Livery Editor writes a livery or creates a draft
  useEffect(() => {
    const onRefresh = () => {
      if (selfDispatchingRefreshRef.current || !activeRef.current) return
      void loadDrafts()
      void loadLiveriesRef.current?.(true)
    }
    window.addEventListener(LIVERY_LIBRARY_REFRESH_EVENT, onRefresh)
    return () => window.removeEventListener(LIVERY_LIBRARY_REFRESH_EVENT, onRefresh)
  }, [loadDrafts])

  // Non-overlapping 3.5-second silent hot-refresh polling while page is active, visible, and hot-refresh is enabled
  useEffect(() => {
    if (!active || !autoRefresh || !account || !backendReady) return
    let alive = true
    let timer: number | null = null
    const schedule = () => {
      if (!alive || !autoRefresh) return
      if (timer !== null) window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        timer = null
        void tick()
      }, 3500)
    }
    const tick = async () => {
      if (!alive || document.hidden || !autoRefresh) return
      try {
        await Promise.all([loadLiveries(true), refreshGameStatus()])
      } finally {
        schedule()
      }
    }
    schedule()
    const onWake = () => {
      if (!document.hidden && autoRefresh) void tick()
    }
    window.addEventListener('focus', onWake)
    document.addEventListener('visibilitychange', onWake)
    return () => {
      alive = false
      statusSeqRef.current += 1
      if (timer !== null) window.clearTimeout(timer)
      window.removeEventListener('focus', onWake)
      document.removeEventListener('visibilitychange', onWake)
    }
  }, [active, autoRefresh, account, backendReady, loadLiveries, refreshGameStatus])

  // Load vehicle catalog when opening "New Livery Draft" modal
  useEffect(() => {
    if (!newDraftOpen || vehicles.length) return
    void fetchVehiclesCatalog()
      .then((res) => {
        const list = Array.isArray(res) ? res : res.vehicles || res.items || []
        const mapped = list
          .map((v: any) => ({
            ordinal: Number(v.ordinal || v.car_id || 0),
            name: String(v.short_zh || v.full_name || v.short_en || v.display_name || v.name || v.media_name || `#${v.ordinal}`),
          }))
          .filter((v) => v.ordinal > 0)
        setVehicles(mapped)
        if (!newDraftCar && mapped.length) {
          setNewDraftCar(udpCarOrdinal && mapped.some((v) => v.ordinal === udpCarOrdinal) ? udpCarOrdinal : mapped[0].ordinal)
        }
      })
      .catch(() => {})
  }, [newDraftOpen, vehicles.length, newDraftCar, udpCarOrdinal])

  const visibleFolders = useMemo(
    () => applyPendingFolderDeletes(account, folders),
    [account, folders, pendingDeleteTick],
  )
  const rootFolders = useMemo(() => visibleFolders.filter((f) => !f.parent_id), [visibleFolders])
  const childFoldersByParent = useMemo(() => {
    const map = new Map<string, LiveryFolder[]>()
    for (const f of visibleFolders) {
      if (!f.parent_id) continue
      const arr = map.get(f.parent_id) || []
      arr.push(f)
      map.set(f.parent_id, arr)
    }
    return map
  }, [visibleFolders])
  const folderById = useMemo(() => new Map(visibleFolders.map((f) => [f.id, f])), [visibleFolders])
  const activeFolder = folderId ? folderById.get(folderId) || null : null
  const activeFolderParent = activeFolder?.parent_id ? folderById.get(activeFolder.parent_id) || null : null

  const folderItemsMap = useMemo(() => {
    const map = new Map<string, LiveryLibraryItem[]>()
    for (const f of visibleFolders) map.set(f.id, [])
    for (const it of items) {
      for (const fid of it.folder_ids || []) {
        const list = map.get(fid)
        if (list) list.push(it)
      }
    }
    // Include child folder covers/counts on root folders for rich 4-thumb mosaic preview
    for (const root of rootFolders) {
      const children = childFoldersByParent.get(root.id) || []
      if (!children.length) continue
      const combined = new Map<string, LiveryLibraryItem>()
      for (const it of map.get(root.id) || []) combined.set(itemKeyOf(it), it)
      for (const ch of children) {
        for (const it of map.get(ch.id) || []) combined.set(itemKeyOf(it), it)
      }
      map.set(root.id, [...combined.values()])
    }
    return map
  }, [visibleFolders, items, rootFolders, childFoldersByParent, itemKeyOf])

  const shelfFolders = useMemo(() => {
    if (!vaultHealth.vault_available) return []
    if (!folderId) return rootFolders
    return childFoldersByParent.get(folderId) || []
  }, [vaultHealth.vault_available, folderId, rootFolders, childFoldersByParent])

  const customOrderScopeKey = useMemo(
    () => (folderId ? `folder:${folderId}` : `scope:${scope}`),
    [folderId, scope],
  )

  const scopeOrderedItems = useMemo(() => {
    const matchFolderIds = folderId
      ? new Set([folderId, ...(childFoldersByParent.get(folderId) || []).map((c) => c.id)])
      : null
    const list = items.filter((it) => {
      // Hide stock BaseLivery_* placeholders in "我的原创" so the gallery shows real saved liveries cleanly
      if (scope === 'own_original' && it.slot.startsWith('BaseLivery_')) return false
      // P2-04: 「游戏内全部」仅展示真正在游戏存档内的涂装，绝不混入仅本地保险库旧备份
      if (scope === 'in_game' && (!it.in_game || it.archived)) return false
      if (matchFolderIds && !(it.folder_ids || []).some((fid) => matchFolderIds.has(fid))) return false
      return true
    })
    const numTime = (v?: number | string) => (typeof v === 'number' ? v : Number(v) || 0)
    const customList = normalizeCustomOrderList(customOrders[customOrderScopeKey])
    const customRank = new Map<string, number>()
    customList.forEach((k, idx) => customRank.set(k, idx))
    list.sort((a, b) => {
      const pinDiff = (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0)
      if (pinDiff !== 0) return pinDiff
      if (sortBy === 'custom') {
        const ka = customOrderKeyOf(a)
        const kb = customOrderKeyOf(b)
        const ra = customRank.has(ka) ? customRank.get(ka)! : 999999
        const rb = customRank.has(kb) ? customRank.get(kb)! : 999999
        if (ra !== rb) return ra - rb
        const d = numTime(b.updated_at) - numTime(a.updated_at)
        return d !== 0 ? d : b.slot.localeCompare(a.slot)
      }
      if (sortBy === 'in_game') {
        const d = (a.in_game_index ?? 999999) - (b.in_game_index ?? 999999)
        return d !== 0 ? d : numTime(b.updated_at) - numTime(a.updated_at)
      }
      if (sortBy === 'layers') {
        const d = (b.total_layers || 0) - (a.total_layers || 0)
        return d !== 0 ? d : numTime(b.updated_at) - numTime(a.updated_at)
      }
      if (sortBy === 'name') {
        const d = (a.name || '').localeCompare(b.name || '', 'zh-Hans-CN')
        return d !== 0 ? d : a.slot.localeCompare(b.slot)
      }
      if (sortBy === 'car') {
        const d = (a.car_name || '').localeCompare(b.car_name || '', 'zh-Hans-CN')
        if (d !== 0) return d
        return a.car_id !== b.car_id ? a.car_id - b.car_id : numTime(b.updated_at) - numTime(a.updated_at)
      }
      const d = numTime(b.updated_at) - numTime(a.updated_at)
      return d !== 0 ? d : b.slot.localeCompare(a.slot)
    })
    return list
  }, [
    items,
    scope,
    sortBy,
    folderId,
    childFoldersByParent,
    customOrders,
    customOrderScopeKey,
    customOrderKeyOf,
  ])

  const getItemMake = useCallback(
    (it: LiveryLibraryItem): string => {
      const direct = it.car_make?.trim()
      if (direct) return direct
      const fromCatalog = it.car_id ? vehicleBrandMap[it.car_id] : ''
      if (fromCatalog) return fromCatalog
      return inferMakeFromCarName(it.car_name)
    },
    [vehicleBrandMap],
  )

  const filterStats = useMemo(() => {
    let shared = 0
    let unshared = 0
    let ultra = 0
    const makeCounts = new Map<string, number>()
    for (const it of scopeOrderedItems) {
      if (it.is_shared) shared += 1
      else unshared += 1
      if (isUltraLivery(it)) ultra += 1
      const mk = getItemMake(it)
      if (mk) makeCounts.set(mk, (makeCounts.get(mk) || 0) + 1)
    }
    const makes = Array.from(makeCounts.entries())
      .map(([make, count]) => ({ make, count }))
      .sort((a, b) => b.count - a.count || a.make.localeCompare(b.make, 'zh-Hans-CN'))
    return { shared, unshared, ultra, makes }
  }, [scopeOrderedItems, getItemMake])

  const filteredItems = useMemo(() => {
    const q = deferredQuery.trim().toLowerCase()
    return scopeOrderedItems.filter((it) => {
      if (onlyApplied && it.applied_on_car !== true) return false
      if (
        onlySafeArchive &&
        !(it.own_original && it.in_game && !it.archived && it.applied_on_car === false && !it.is_shared && !it.favorite)
      ) {
        return false
      }
      if (onlyFav && !it.favorite) return false
      if (triageFilter !== 'none' && (it.triage || 'none') !== triageFilter) return false
      if (onlyCurrentCar && udpCarOrdinal && it.car_id !== udpCarOrdinal) return false
      if (shareFilter === 'shared' && !it.is_shared) return false
      if (shareFilter === 'unshared' && it.is_shared) return false
      if (onlyUltra && !isUltraLivery(it)) return false
      const make = getItemMake(it)
      if (makeFilter && make !== makeFilter) return false
      if (q) {
        const hay = `${it.name} ${it.car_name || ''} ${make} ${it.creator || ''} ${it.car_id}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [
    scopeOrderedItems,
    onlyApplied,
    onlySafeArchive,
    onlyFav,
    triageFilter,
    onlyCurrentCar,
    udpCarOrdinal,
    shareFilter,
    onlyUltra,
    makeFilter,
    getItemMake,
    deferredQuery,
  ])

  const carGroups = useMemo(() => {
    if (!groupByCar || dupMode) return []
    const buckets = new Map<
      string,
      { key: string; carId: number; carName: string; make: string; items: LiveryLibraryItem[] }
    >()
    for (const it of filteredItems) {
      const gKey = it.car_id > 0 ? `car:${it.car_id}` : `name:${it.car_name || 'unknown'}`
      const existing = buckets.get(gKey)
      if (existing) {
        existing.items.push(it)
      } else {
        buckets.set(gKey, {
          key: gKey,
          carId: it.car_id,
          carName: it.car_name || `车型 #${it.car_id}`,
          make: getItemMake(it),
          items: [it],
        })
      }
    }
    return Array.from(buckets.values())
  }, [groupByCar, dupMode, filteredItems, getItemMake])

  const pinnedSet = useMemo(() => new Set<LiveryPinId>(pinnedControls), [pinnedControls])

  const filterOnlyCount = useMemo(() => {
    let count = 0
    if (onlyApplied) count += 1
    if (onlySafeArchive) count += 1
    if (onlyFav) count += 1
    if (triageFilter === 'trash_candidate') count += 1
    if (shareFilter !== 'all') count += 1
    if (onlyUltra) count += 1
    if (makeFilter) count += 1
    return count
  }, [onlyApplied, onlySafeArchive, onlyFav, triageFilter, shareFilter, onlyUltra, makeFilter])

  const activeFilterChips = useMemo(() => {
    const chips: Array<{
      id: string
      pinId?: LiveryPinId
      label: string
      tone?: 'amber' | 'emerald' | 'warn' | 'accent'
      onRemove: () => void
    }> = []
    if (onlyApplied) {
      chips.push({ id: 'applied', pinId: 'applied', label: '已上车', tone: 'amber', onRemove: () => setOnlyApplied(false) })
    }
    if (onlySafeArchive) {
      chips.push({ id: 'safe', pinId: 'safe_archive', label: '可收纳', tone: 'emerald', onRemove: () => setOnlySafeArchive(false) })
    }
    if (onlyFav) {
      chips.push({ id: 'fav', pinId: 'favorite', label: '★ 收藏', tone: 'amber', onRemove: () => setOnlyFav(false) })
    }
    if (triageFilter === 'trash_candidate') {
      chips.push({ id: 'trash', pinId: 'trash', label: '待清理', tone: 'warn', onRemove: () => setTriageFilter('none') })
    }
    if (onlyCurrentCar && udpCarOrdinal) {
      chips.push({ id: 'car', label: '当前座驾', onRemove: () => setOnlyCurrentCar(false) })
    }
    if (shareFilter === 'shared') {
      chips.push({ id: 'shared', pinId: 'shared', label: '已分享', onRemove: () => setShareFilter('all') })
    } else if (shareFilter === 'unshared') {
      chips.push({ id: 'unshared', pinId: 'unshared', label: '未分享', onRemove: () => setShareFilter('all') })
    }
    if (onlyUltra) {
      chips.push({ id: 'ultra', pinId: 'ultra', label: '超限 30K (MAX)', tone: 'accent', onRemove: () => setOnlyUltra(false) })
    }
    if (makeFilter) {
      chips.push({ id: 'make', label: `品牌：${makeFilter}`, onRemove: () => setMakeFilter('') })
    }
    if (groupByCar) {
      chips.push({ id: 'groupCar', pinId: 'group_car', label: '按车型分组', onRemove: () => setGroupByCar(false) })
    }
    if (dupMode) {
      chips.push({ id: 'dup', pinId: 'dup', label: '查重复', onRemove: () => setDupMode(false) })
    }
    return chips
  }, [
    onlyApplied,
    onlySafeArchive,
    onlyFav,
    triageFilter,
    onlyCurrentCar,
    udpCarOrdinal,
    shareFilter,
    onlyUltra,
    makeFilter,
    groupByCar,
    dupMode,
  ])

  const activeFilterCount = activeFilterChips.length

  const visibleActiveChips = useMemo(
    () => activeFilterChips.filter((chip) => !(chip.pinId && pinnedSet.has(chip.pinId)) && chip.id !== 'car'),
    [activeFilterChips, pinnedSet],
  )

  const resetFilterConditions = useCallback(() => {
    setOnlyApplied(false)
    setOnlySafeArchive(false)
    setOnlyFav(false)
    setTriageFilter('none')
    setShareFilter('all')
    setOnlyUltra(false)
    setMakeFilter('')
    clearFloatingTooltips()
  }, [])

  const resetAllFilters = useCallback(() => {
    setOnlyApplied(false)
    setOnlySafeArchive(false)
    setOnlyFav(false)
    setTriageFilter('none')
    setOnlyCurrentCar(false)
    setShareFilter('all')
    setOnlyUltra(false)
    setMakeFilter('')
    setGroupByCar(false)
    setDupMode(false)
    setCollapsedCarGroups({})
    clearFloatingTooltips()
  }, [])

  // Group duplicate / multi-revision liveries using car_id bucketing + pHash/layer/name clustering
  const duplicateGroups = useMemo(() => {
    if (!dupMode && !viewOpen) return []
    const byCar = new Map<number, LiveryLibraryItem[]>()
    for (const item of filteredItems) {
      const list = byCar.get(item.car_id)
      if (list) list.push(item)
      else byCar.set(item.car_id, [item])
    }
    const groups: LiveryLibraryItem[][] = []
    for (const carItems of byCar.values()) {
      const m = carItems.length
      if (m < 2) continue
      const parent = Array.from({ length: m }, (_, i) => i)
      const find = (x: number): number => (parent[x] === x ? x : (parent[x] = find(parent[x])))
      const union = (a: number, b: number) => {
        const ra = find(a)
        const rb = find(b)
        if (ra !== rb) parent[ra] = rb
      }
      const lowerNames = carItems.map((it) => it.name.trim().toLowerCase())
      for (let i = 0; i < m; i++) {
        const a = carItems[i]
        const nameA = lowerNames[i]
        const validNameA = nameA !== 'forza livery'
        for (let j = i + 1; j < m; j++) {
          const b = carItems[j]
          const sameLayer = a.total_layers > 0 && a.total_layers === b.total_layers
          const sameName = validNameA && nameA === lowerNames[j]
          if (sameLayer || sameName || phashHamming(a.thumb_phash, b.thumb_phash) <= 8) {
            union(i, j)
          }
        }
      }
      const buckets = new Map<number, LiveryLibraryItem[]>()
      for (let i = 0; i < m; i++) {
        const r = find(i)
        const list = buckets.get(r)
        if (list) list.push(carItems[i])
        else buckets.set(r, [carItems[i]])
      }
      for (const g of buckets.values()) {
        if (g.length >= 2) groups.push(g)
      }
    }
    return groups
  }, [dupMode, viewOpen, filteredItems])

  const getPinLabel = useCallback(
    (id: LiveryPinId): string => {
      switch (id) {
        case 'applied':
          return '已上车'
        case 'favorite':
          return '★ 收藏'
        case 'safe_archive':
          return '可收纳'
        case 'trash':
          return '待清理'
        case 'shared':
          return '已分享'
        case 'unshared':
          return '未分享'
        case 'ultra':
          return 'MAX 30K'
        case 'group_car':
          return '车型分组'
        case 'dup':
          return dupMode ? `查重复 (${duplicateGroups.length})` : '查重复'
      }
    },
    [dupMode, duplicateGroups.length],
  )

  const getPinToneClass = useCallback((id: LiveryPinId): string => {
    switch (id) {
      case 'applied':
      case 'favorite':
        return ' is-amber'
      case 'safe_archive':
        return ' is-emerald'
      case 'trash':
        return ' is-warn'
      case 'ultra':
        return ' is-ultra'
      default:
        return ''
    }
  }, [])

  const isPinActive = useCallback(
    (id: LiveryPinId): boolean => {
      switch (id) {
        case 'applied':
          return onlyApplied
        case 'favorite':
          return onlyFav
        case 'safe_archive':
          return onlySafeArchive
        case 'trash':
          return triageFilter === 'trash_candidate'
        case 'shared':
          return shareFilter === 'shared'
        case 'unshared':
          return shareFilter === 'unshared'
        case 'ultra':
          return onlyUltra
        case 'group_car':
          return groupByCar
        case 'dup':
          return dupMode
      }
    },
    [onlyApplied, onlyFav, onlySafeArchive, triageFilter, shareFilter, onlyUltra, groupByCar, dupMode],
  )

  const togglePinControl = useCallback((id: LiveryPinId) => {
    switch (id) {
      case 'applied':
        setOnlyApplied((v) => {
          const next = !v
          if (next) setOnlySafeArchive(false)
          return next
        })
        return
      case 'safe_archive':
        setOnlySafeArchive((v) => {
          const next = !v
          if (next) {
            setOnlyApplied(false)
            setOnlyFav(false)
          }
          return next
        })
        return
      case 'favorite':
        setOnlyFav((v) => {
          const next = !v
          if (next) setOnlySafeArchive(false)
          return next
        })
        return
      case 'trash':
        setTriageFilter((t) => (t === 'trash_candidate' ? 'none' : 'trash_candidate'))
        return
      case 'shared':
        setShareFilter((s) => (s === 'shared' ? 'all' : 'shared'))
        return
      case 'unshared':
        setShareFilter((s) => (s === 'unshared' ? 'all' : 'unshared'))
        return
      case 'ultra':
        setOnlyUltra((v) => !v)
        return
      case 'group_car':
        setGroupByCar((v) => {
          const next = !v
          if (next) setDupMode(false)
          return next
        })
        return
      case 'dup':
        setDupMode((v) => {
          const next = !v
          if (next) setGroupByCar(false)
          return next
        })
        return
    }
  }, [])

  const updatePinnedControls = useCallback((updater: (prev: LiveryPinId[]) => LiveryPinId[]) => {
    setPinnedControls((prev) => {
      const next = updater(prev).slice(0, MAX_PINNED)
      writePinnedControls(next)
      return next
    })
  }, [])

  const pinControl = useCallback(
    (id: LiveryPinId, insertAt?: { targetId: LiveryPinId; pos: 'before' | 'after' }) => {
      if (pinnedControls.includes(id)) {
        if (insertAt && insertAt.targetId !== id) {
          updatePinnedControls((prev) => {
            const without = prev.filter((x) => x !== id)
            const idx = without.indexOf(insertAt.targetId)
            if (idx < 0) return [...without, id]
            const nextIdx = insertAt.pos === 'after' ? idx + 1 : idx
            without.splice(nextIdx, 0, id)
            return without
          })
        }
        return true
      }
      if (pinnedControls.length >= MAX_PINNED) {
        notify('顶栏最多固定 3 个快捷项，请先移除一项再固定')
        return false
      }
      updatePinnedControls((prev) => {
        if (prev.includes(id) || prev.length >= MAX_PINNED) return prev
        if (insertAt) {
          const idx = prev.indexOf(insertAt.targetId)
          if (idx >= 0) {
            const next = [...prev]
            next.splice(insertAt.pos === 'after' ? idx + 1 : idx, 0, id)
            return next
          }
        }
        return [...prev, id]
      })
      return true
    },
    [pinnedControls, updatePinnedControls, notify],
  )

  const unpinControl = useCallback(
    (id: LiveryPinId) => {
      clearFloatingTooltips()
      setPinCtxMenu((cur) => (cur?.id === id ? null : cur))
      updatePinnedControls((prev) => prev.filter((x) => x !== id))
    },
    [updatePinnedControls],
  )

  const togglePinAssignment = useCallback(
    (id: LiveryPinId) => {
      clearFloatingTooltips()
      if (pinnedControls.includes(id)) {
        unpinControl(id)
      } else {
        pinControl(id)
      }
    },
    [pinnedControls, pinControl, unpinControl],
  )

  const handlePinnedChipPointerDown = useCallback(
    (e: React.PointerEvent, pinId: LiveryPinId) => {
      if (editingPins || e.button !== 0) return
      const targetEl = e.target as HTMLElement | null
      if (targetEl?.closest('.fl-liv-pinned-unpin')) return
      cancelPinLongPress()
      pinPressOriginRef.current = { x: e.clientX, y: e.clientY }
      setPressingPinId(pinId)
      pinLongPressTimerRef.current = window.setTimeout(() => {
        pinLongPressTimerRef.current = null
        pinPressOriginRef.current = null
        clearPinSuppress()
        suppressNextPinClickRef.current = pinId
        setPressingPinId(null)
        setPinCtxMenu(null)
        setEditingPins(true)
        clearFloatingTooltips()
        const onRelease = () => {
          cleanup()
          suppressClearTimerRef.current = window.setTimeout(() => {
            suppressNextPinClickRef.current = null
            suppressClearTimerRef.current = null
          }, 0)
        }
        const cleanup = () => {
          window.removeEventListener('pointerup', onRelease)
          window.removeEventListener('pointercancel', onRelease)
          if (suppressReleaseCleanupRef.current === cleanup) {
            suppressReleaseCleanupRef.current = null
          }
        }
        suppressReleaseCleanupRef.current = cleanup
        window.addEventListener('pointerup', onRelease)
        window.addEventListener('pointercancel', onRelease)
      }, 380)
    },
    [editingPins, cancelPinLongPress, clearPinSuppress],
  )

  const handlePinnedChipPointerMove = useCallback(
    (e: React.PointerEvent) => {
      const origin = pinPressOriginRef.current
      if (!origin) return
      if (Math.hypot(e.clientX - origin.x, e.clientY - origin.y) > 6) {
        cancelPinLongPress()
      }
    },
    [cancelPinLongPress],
  )

  const handlePinnedChipPointerUp = useCallback(() => {
    cancelPinLongPress()
  }, [cancelPinLongPress])

  const startPinDrag = useCallback(
    (e: React.DragEvent, id: LiveryPinId, source: 'popover' | 'toolbar') => {
      cancelPinLongPress()
      clearFloatingTooltips()
      setPinCtxMenu(null)
      e.stopPropagation()
      e.dataTransfer.effectAllowed = source === 'toolbar' ? 'move' : 'copyMove'
      e.dataTransfer.setData(TOOLBAR_PIN_MIME, id)
      draggingPinIdRef.current = id
      draggingPinSourceRef.current = source
      setDraggingPinId(id)
      setDraggingPinSource(source)
    },
    [cancelPinLongPress],
  )

  const endPinDrag = useCallback(() => {
    draggingPinIdRef.current = null
    draggingPinSourceRef.current = null
    setDraggingPinId(null)
    setDraggingPinSource(null)
    setPinDropOver(false)
    setPinReorderTarget(null)
  }, [])

  const resolveDraggedPinId = useCallback((e: React.DragEvent): LiveryPinId | null => {
    const raw = e.dataTransfer.getData(TOOLBAR_PIN_MIME) as LiveryPinId | ''
    if (raw && VALID_LIVERY_PIN_IDS.has(raw)) return raw
    return draggingPinIdRef.current
  }, [])

  const isDraggingToolbarPin = useCallback(
    (e: React.DragEvent) =>
      draggingPinIdRef.current !== null || e.dataTransfer.types.includes(TOOLBAR_PIN_MIME),
    [],
  )

  const handleSortChange = useCallback((next: LiverySort) => {
    setSortBy(next)
    try {
      localStorage.setItem('liveryLibrary.sortBy', next)
    } catch {}
  }, [])

  const handleManualRefresh = useCallback(async () => {
    if (manualRefreshing) return
    clearFloatingTooltips()
    setManualRefreshing(true)
    try {
      await Promise.all([
        loadAccountsAndFolders(),
        loadDrafts(),
        loadLiveries(items.length > 0, { forceNew: true }),
      ])
    } finally {
      setManualRefreshing(false)
    }
  }, [manualRefreshing, loadAccountsAndFolders, loadDrafts, loadLiveries, items.length])

  const currentSortMeta = useMemo(
    () => LIVERY_SORT_OPTIONS.find((opt) => opt.value === sortBy) || LIVERY_SORT_OPTIONS[0],
    [sortBy],
  )
  const viewHasDisplayMode = groupByCar || dupMode
  const viewButtonLabel = dupMode
    ? '视图 · 查重复'
    : groupByCar
      ? '视图 · 车型分组'
      : sortBy !== 'updated'
        ? `视图 · ${currentSortMeta.shortLabel}`
        : '视图'

  const visibleList = useMemo(
    () =>
      dupMode
        ? duplicateGroups.flat()
        : groupByCar
          ? carGroups.flatMap((g) => (collapsedCarGroups[g.key] ? [] : g.items))
          : filteredItems,
    [dupMode, duplicateGroups, groupByCar, carGroups, collapsedCarGroups, filteredItems],
  )

  const selectedItems = useMemo(
    () => visibleList.filter((i) => selectedKeys.includes(itemKeyOf(i))),
    [visibleList, selectedKeys, itemKeyOf],
  )

  useEffect(() => {
    setSelectedKeys([])
    lastAnchorKeyRef.current = ''
    setRenderLimit(LIVERY_PAGE_SIZE)
  }, [
    account,
    scope,
    folderId,
    sortBy,
    onlyApplied,
    onlySafeArchive,
    onlyFav,
    triageFilter,
    onlyCurrentCar,
    shareFilter,
    onlyUltra,
    makeFilter,
    groupByCar,
    dupMode,
    deferredQuery,
  ])

  useEffect(() => {
    if (!active || dupMode || groupByCar || renderLimit >= filteredItems.length || !gridTailRef.current) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setRenderLimit((prev) => Math.min(prev + LIVERY_PAGE_SIZE, filteredItems.length))
        }
      },
      { rootMargin: '360px' },
    )
    observer.observe(gridTailRef.current)
    return () => observer.disconnect()
  }, [active, dupMode, groupByCar, renderLimit, filteredItems.length])

  // Unified window keydown dispatcher: Spacebar Lightbox + ArrowLeft/ArrowRight + prioritized Escape
  useEffect(() => {
    if (!active) return
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing) return
      const targetEl = e.target as HTMLElement | null
      const tag = targetEl?.tagName
      const inInput =
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        Boolean(targetEl?.isContentEditable)

      if (e.key === 'Escape') {
        if (
          e.defaultPrevented ||
          previewItem ||
          deleteConfirm ||
          newDraftOpen ||
          renameTarget ||
          newFolderOpen ||
          editFolderTarget ||
          transplantSource ||
          document.querySelector('[aria-modal="true"], dialog[open]')
        ) {
          return
        }
        // Priority 1: Context menus
        if (pinCtxMenu) {
          e.preventDefault()
          e.stopImmediatePropagation()
          setPinCtxMenu(null)
          return
        }
        if (cardCtxMenu) {
          e.preventDefault()
          e.stopImmediatePropagation()
          setCardCtxMenu(null)
          return
        }
        // Priority 2: Filter / View popovers
        if (filterOpen) {
          e.preventDefault()
          e.stopImmediatePropagation()
          setFilterOpen(false)
          clearFloatingTooltips()
          filterBtnRef.current?.focus({ preventScroll: true })
          return
        }
        if (viewOpen) {
          e.preventDefault()
          e.stopImmediatePropagation()
          setViewOpen(false)
          clearFloatingTooltips()
          viewBtnRef.current?.focus({ preventScroll: true })
          return
        }
        // Priority 3: Toolbar pin edit mode
        if (editingPins) {
          e.preventDefault()
          e.stopImmediatePropagation()
          setEditingPins(false)
          clearFloatingTooltips()
          return
        }
        // Priority 4: Clear livery card selection
        if (
          !inInput &&
          !filterOpen &&
          !viewOpen &&
          !editingPins &&
          selectedKeys.length > 0
        ) {
          e.preventDefault()
          e.stopImmediatePropagation()
          setSelectedKeys([])
        }
        return
      }

      if (inInput) return
      if (previewItem) {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          const navItems = visibleList
          const previewKey = itemKeyOf(previewItem)
          const idx = navItems.findIndex((x) => itemKeyOf(x) === previewKey)
          if (idx >= 0 && navItems.length > 1) {
            e.preventDefault()
            const nextIdx = (idx + (e.key === 'ArrowRight' ? 1 : -1) + navItems.length) % navItems.length
            setPreviewZoom(1)
            setPreviewPan({ x: 0, y: 0 })
            setPreviewItem(navItems[nextIdx])
          }
          return
        }
        if (e.key === ' ') {
          e.preventDefault()
          setPreviewItem(null)
          return
        }
      } else if (
        e.key === ' ' &&
        !editingPins &&
        !filterOpen &&
        !viewOpen &&
        !pinCtxMenu &&
        !cardCtxMenu &&
        !deleteConfirm &&
        !newDraftOpen &&
        !renameTarget &&
        !newFolderOpen &&
        !editFolderTarget &&
        !transplantSource &&
        !document.querySelector('[aria-modal="true"], dialog[open]')
      ) {
        const interactive = targetEl instanceof Element
          ? targetEl.closest('button, a, [role="button"], [role="switch"], [role="checkbox"], [role="tab"], [role="option"], [role="menuitem"]')
          : null
        if (interactive && !interactive.matches('.fl-liv-card')) return
        const target = selectedItems[0] || visibleList[0]
        if (target) {
          e.preventDefault()
          setPreviewZoom(1)
          setPreviewPan({ x: 0, y: 0 })
          setPreviewItem(target)
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [
    active,
    cardCtxMenu,
    deleteConfirm,
    editingPins,
    editFolderTarget,
    filterOpen,
    viewOpen,
    pinCtxMenu,
    visibleList,
    itemKeyOf,
    newDraftOpen,
    newFolderOpen,
    previewItem,
    renameTarget,
    selectedItems,
    selectedKeys.length,
    transplantSource,
  ])

  const handleBatchFolders = async (
    targets: LiveryLibraryItem[],
    targetFolderId: string,
    mode: 'add' | 'remove',
  ) => {
    if (busyCountRef.current > 0) return
    if (!vaultHealth.vault_available) {
      notify('本地备份库暂不可用，无法调整文件夹分类')
      return
    }
    if (!targets.length || !account) return
    const reqAccount = account
    const reqEpoch = accountEpochRef.current
    const fname = folderById.get(targetFolderId)?.name || '文件夹'
    beginBusy()
    try {
      await batchSetLiveryFolders(
        reqAccount,
        targets.map((t) => refOf(t)),
        [targetFolderId],
        mode,
      )
      notifyExternalLibraryRefresh()
      if (!isSameContext(reqAccount, reqEpoch)) {
        invalidateAccountCaches(reqAccount)
        return
      }
      const targetKeys = new Set(targets.map((t) => liveryItemKey(reqAccount, t)))
      patchCachedItems(reqAccount, reqEpoch, (it) => {
        if (!targetKeys.has(liveryItemKey(reqAccount, it))) return it
        const cur = new Set(it.folder_ids || [])
        if (mode === 'add') cur.add(targetFolderId)
        else cur.delete(targetFolderId)
        return { ...it, folder_ids: Array.from(cur) }
      })
      notify(
        mode === 'add'
          ? `已将 ${targets.length} 套涂装归入「${fname}」`
          : `已将 ${targets.length} 套涂装移出「${fname}」`,
      )
      invalidateAccountCaches(reqAccount)
      await loadLiveriesRef.current?.(true, { forceNew: true, expectedAccountEpoch: reqEpoch })
    } catch (err) {
      if (isSameContext(reqAccount, reqEpoch)) {
        notify(err instanceof Error ? err.message : '更新文件夹归属失败')
      }
    } finally {
      endBusy()
    }
  }

  const handleDropSlotsToFolder = async (e: React.DragEvent, targetFolderId: string) => {
    if (e.dataTransfer.types.includes(TOOLBAR_PIN_MIME) || draggingPinIdRef.current !== null) return
    e.preventDefault()
    e.stopPropagation()
    setDragFolderTarget(null)
    if (busyCountRef.current > 0) return
    const raw = e.dataTransfer.getData(LIVERY_DRAG_MIME)
    if (!raw) return
    try {
      const keys: string[] = JSON.parse(raw)
      const keySet = new Set(keys)
      const targets = items.filter((it) => keySet.has(itemKeyOf(it)))
      if (targets.length) await handleBatchFolders(targets, targetFolderId, 'add')
    } catch {}
  }

  const handleCardSelect = (item: LiveryLibraryItem, e: React.MouseEvent) => {
    const key = itemKeyOf(item)
    if (e.shiftKey && lastAnchorKeyRef.current) {
      const keys = visibleList.map((it) => itemKeyOf(it))
      const from = keys.indexOf(lastAnchorKeyRef.current)
      const to = keys.indexOf(key)
      if (from >= 0 && to >= 0) {
        const [lo, hi] = from < to ? [from, to] : [to, from]
        const slice = keys.slice(lo, hi + 1)
        setSelectedKeys((prev) => Array.from(new Set(e.ctrlKey || e.metaKey ? [...prev, ...slice] : slice)))
        return
      }
    }
    lastAnchorKeyRef.current = key
    if (e.ctrlKey || e.metaKey) {
      setSelectedKeys((prev) => (prev.includes(key) ? prev.filter((s) => s !== key) : [...prev, key]))
      return
    }
    setSelectedKeys((prev) => (prev.includes(key) && prev.length === 1 ? [] : [key]))
  }

  const handleOpenIn3D = async (item: LiveryLibraryItem) => {
    if (busyCountRef.current > 0) return
    if (!pageAvailable('livery3d', settings)) {
      notify('请先在设置中启用「涂装编辑器」模块')
      return
    }
    if (!item.own_original) {
      notify('仅支持打开你本账号原创且未锁定的涂装进行 3D 编辑')
      return
    }
    const reqAccount = account
    const reqEpoch = accountEpochRef.current
    beginBusy()
    try {
      const res = await openLiveryInEditor(reqAccount, refOf(item))
      if (!isSameContext(reqAccount, reqEpoch)) return
      dispatchLivery3DTransfer({ kind: 'open_document', documentId: res.document.id })
      go('livery3d')
    } catch (err) {
      if (isSameContext(reqAccount, reqEpoch)) {
        notify(err instanceof Error ? err.message : '打开涂装失败')
      }
    } finally {
      endBusy()
    }
  }

  const openTransplantFromItem = useCallback(
    (item: LiveryLibraryItem) => {
      if (!item.own_original) {
        notify('仅支持移植你本账号原创且未锁定的涂装')
        return
      }
      if (!account) return
      clearFloatingTooltips()
      setTransplantSource({
        kind: 'library',
        account,
        slot: item.slot,
        ...(item.stamp ? { stamp: item.stamp } : {}),
        archived: Boolean(item.archived),
        name: item.name || 'Forza Livery',
        carId: item.car_id,
        carName: item.car_name,
      })
    },
    [account, notify],
  )

  const handleToggleMeta = async (
    item: LiveryLibraryItem,
    patch: { favorite?: boolean; triage?: LiveryTriage; pinned?: boolean },
  ) => {
    if (!vaultHealth.vault_available) {
      notify('本地备份库暂不可用（只读浏览模式），暂无法修改置顶、收藏或待清理标记')
      return
    }
    const reqAccount = account
    const reqEpoch = accountEpochRef.current
    const targetKey = liveryItemKey(reqAccount, item)
    const prevPending = metaPendingPatchRef.current.get(targetKey)
    metaPendingPatchRef.current.set(targetKey, {
      pending: (prevPending?.pending || 0) + 1,
      patch: { ...(prevPending?.patch || {}), ...patch },
    })
    const updater = (x: LiveryLibraryItem) => (liveryItemKey(reqAccount, x) === targetKey ? { ...x, ...patch } : x)
    patchCachedItems(reqAccount, reqEpoch, updater)
    const ownEntry = listCacheRef.current.get(`${reqAccount}|own_original`)
    if (ownEntry) {
      writeLiverySnapshot({
        account: reqAccount,
        accounts: accountsRef.current,
        scope: 'own_original',
        items: ownEntry.items,
        folders: ownEntry.folders,
        customOrders: ownEntry.customOrders,
      })
    } else {
      const snap = readLiverySnapshot()
      if (snap?.account === reqAccount) {
        writeLiverySnapshot({
          account: reqAccount,
          accounts: accountsRef.current.length ? accountsRef.current : snap.accounts,
          scope: 'own_original',
          items: snap.items.map(updater),
          folders: snap.folders,
          customOrders: snap.customOrders,
        })
      }
    }
    const prevChain = metaChainRef.current.get(targetKey) || Promise.resolve()
    const run = prevChain
      .catch(() => {})
      .then(async () => {
        await updateLiveryItemMeta(reqAccount, refOf(item), patch)
        notifyExternalLibraryRefresh()
      })
    metaChainRef.current.set(targetKey, run)
    try {
      await run
    } catch {
      invalidateAccountCaches(reqAccount)
      if (isSameContext(reqAccount, reqEpoch)) {
        void loadLiveriesRef.current?.(true, { forceNew: true, expectedAccountEpoch: reqEpoch })
      }
    } finally {
      const curPending = metaPendingPatchRef.current.get(targetKey)
      if (curPending) {
        if (curPending.pending <= 1) metaPendingPatchRef.current.delete(targetKey)
        else metaPendingPatchRef.current.set(targetKey, { ...curPending, pending: curPending.pending - 1 })
      }
      if (metaChainRef.current.get(targetKey) === run) {
        metaChainRef.current.delete(targetKey)
      }
    }
  }

  const handleReorderCards = async (sourceKey: string, targetKey: string) => {
    if (!vaultHealth.vault_available || !account || sourceKey === targetKey) return
    const reqAccount = account
    const reqEpoch = accountEpochRef.current
    const reqScopeKey = customOrderScopeKey
    const srcItem = filteredItems.find((it) => customOrderKeyOf(it) === sourceKey)
    const dstItem = filteredItems.find((it) => customOrderKeyOf(it) === targetKey)
    if (!srcItem || !dstItem || Boolean(srcItem.pinned) !== Boolean(dstItem.pinned)) return

    const visibleKeys = filteredItems.map((it) => customOrderKeyOf(it))
    const fromIdx = visibleKeys.indexOf(sourceKey)
    const toIdx = visibleKeys.indexOf(targetKey)
    if (fromIdx < 0 || toIdx < 0) return
    const reorderedVisibleKeys = [...visibleKeys]
    const [moved] = reorderedVisibleKeys.splice(fromIdx, 1)
    reorderedVisibleKeys.splice(toIdx, 0, moved)

    // Build full-scope ordered key list and splice ONLY visible indices in-place so hidden items keep exact slots
    const fullKeys = scopeOrderedItems.map((it) => customOrderKeyOf(it))
    const visibleSet = new Set(visibleKeys)
    const visibleIndices: number[] = []
    fullKeys.forEach((k, idx) => {
      if (visibleSet.has(k)) visibleIndices.push(idx)
    })
    const nextFull = [...fullKeys]
    if (visibleIndices.length === reorderedVisibleKeys.length) {
      visibleIndices.forEach((slotIdx, i) => {
        nextFull[slotIdx] = reorderedVisibleKeys[i]
      })
    } else {
      nextFull.splice(0, nextFull.length, ...reorderedVisibleKeys, ...fullKeys.filter((k) => !visibleSet.has(k)))
    }
    const prevCustomOrders = latestCustomOrdersRef.current
    const priorAll = normalizeCustomOrderList(prevCustomOrders[reqScopeKey])
    const fullKeySet = new Set(nextFull)
    const extraTail = priorAll.filter((k) => !fullKeySet.has(k))
    const nextOrder = [...nextFull, ...extraTail]
    const nextMap = { ...prevCustomOrders, [reqScopeKey]: nextOrder }

    latestCustomOrdersRef.current = nextMap
    setCustomOrders(nextMap)
    syncCachedCustomOrders(reqAccount, nextMap)

    const mutationKey = `${reqAccount}|${reqScopeKey}`
    inFlightOrderScopesRef.current.set(mutationKey, (inFlightOrderScopesRef.current.get(mutationKey) || 0) + 1)
    const seq = (customOrderSeqRef.current.get(mutationKey) || 0) + 1
    customOrderSeqRef.current.set(mutationKey, seq)
    const prevChain = customOrderChainRef.current.get(mutationKey) || Promise.resolve()
    const run = prevChain
      .catch(() => {})
      .then(async () => {
        if (customOrderSeqRef.current.get(mutationKey) !== seq) return
        await saveLiveryCustomOrder(reqAccount, reqScopeKey, nextOrder)
        if (isSameContext(reqAccount, reqEpoch)) {
          committedCustomOrdersRef.current = { ...committedCustomOrdersRef.current, [reqScopeKey]: nextOrder }
        }
      })
    customOrderChainRef.current.set(mutationKey, run)
    try {
      await run
    } catch (err) {
      if (customOrderSeqRef.current.get(mutationKey) !== seq) return
      invalidateAccountCaches(reqAccount)
      if (isSameContext(reqAccount, reqEpoch)) {
        const committed = committedCustomOrdersRef.current
        const rollbackMap = { ...latestCustomOrdersRef.current }
        if (Object.prototype.hasOwnProperty.call(committed, reqScopeKey)) {
          rollbackMap[reqScopeKey] = committed[reqScopeKey]
        } else {
          delete rollbackMap[reqScopeKey]
        }
        latestCustomOrdersRef.current = rollbackMap
        setCustomOrders(rollbackMap)
        notify(err instanceof Error ? err.message : '保存自定义排序失败')
      }
    } finally {
      const left = (inFlightOrderScopesRef.current.get(mutationKey) || 1) - 1
      if (left <= 0) inFlightOrderScopesRef.current.delete(mutationKey)
      else inFlightOrderScopesRef.current.set(mutationKey, left)
    }
  }

  const handleResetCustomOrder = async () => {
    if (!vaultHealth.vault_available || !account) return
    const reqAccount = account
    const reqEpoch = accountEpochRef.current
    const reqScopeKey = customOrderScopeKey
    const prevCustomOrders = latestCustomOrdersRef.current
    const nextMap = { ...prevCustomOrders, [reqScopeKey]: [] }

    latestCustomOrdersRef.current = nextMap
    setCustomOrders(nextMap)
    syncCachedCustomOrders(reqAccount, nextMap)

    const mutationKey = `${reqAccount}|${reqScopeKey}`
    inFlightOrderScopesRef.current.set(mutationKey, (inFlightOrderScopesRef.current.get(mutationKey) || 0) + 1)
    const seq = (customOrderSeqRef.current.get(mutationKey) || 0) + 1
    customOrderSeqRef.current.set(mutationKey, seq)
    const prevChain = customOrderChainRef.current.get(mutationKey) || Promise.resolve()
    const run = prevChain
      .catch(() => {})
      .then(async () => {
        if (customOrderSeqRef.current.get(mutationKey) !== seq) return
        await saveLiveryCustomOrder(reqAccount, reqScopeKey, [])
        if (isSameContext(reqAccount, reqEpoch)) {
          committedCustomOrdersRef.current = { ...committedCustomOrdersRef.current, [reqScopeKey]: [] }
        }
      })
    customOrderChainRef.current.set(mutationKey, run)
    try {
      await run
      if (customOrderSeqRef.current.get(mutationKey) !== seq) return
      if (isSameContext(reqAccount, reqEpoch)) {
        notify('已重置当前视图的自定义顺序')
      }
    } catch (err) {
      if (customOrderSeqRef.current.get(mutationKey) !== seq) return
      invalidateAccountCaches(reqAccount)
      if (isSameContext(reqAccount, reqEpoch)) {
        const committed = committedCustomOrdersRef.current
        const rollbackMap = { ...latestCustomOrdersRef.current }
        if (Object.prototype.hasOwnProperty.call(committed, reqScopeKey)) {
          rollbackMap[reqScopeKey] = committed[reqScopeKey]
        } else {
          delete rollbackMap[reqScopeKey]
        }
        latestCustomOrdersRef.current = rollbackMap
        setCustomOrders(rollbackMap)
        notify(err instanceof Error ? err.message : '重置自定义顺序失败')
      }
    } finally {
      const left = (inFlightOrderScopesRef.current.get(mutationKey) || 1) - 1
      if (left <= 0) inFlightOrderScopesRef.current.delete(mutationKey)
      else inFlightOrderScopesRef.current.set(mutationKey, left)
    }
  }

  const handleArchive = async (targets: LiveryLibraryItem[], releaseSlot: boolean) => {
    if (busyCountRef.current > 0) return
    if (!vaultHealth.vault_available) {
      notify('本地备份库暂不可用，暂无法执行归档')
      return
    }
    const own = targets.filter((t) => t.own_original && t.in_game && !t.archived)
    if (!own.length) {
      notify('仅在线且本账号原创的涂装支持备份进本地备份库')
      return
    }
    if (releaseSlot && !canWriteGameSave) {
      notify(writeBlockedReason)
      return
    }
    const reqAccount = account
    const reqScope = scope
    const reqEpoch = accountEpochRef.current
    beginBusy()
    try {
      if (own.length === 1) {
        await archiveLiverySlot(reqAccount, refOf(own[0]), releaseSlot)
      } else {
        await batchArchiveLiverySlots(
          reqAccount,
          own.map((it) => refOf(it)),
          releaseSlot,
        )
      }
      notifyExternalLibraryRefresh()
      if (!isSameContext(reqAccount, reqEpoch)) {
        invalidateAccountCaches(reqAccount)
        return
      }
      notify(releaseSlot ? `已归档 ${own.length} 套原创涂装并释放游戏槽位` : `已备份归档 ${own.length} 套原创涂装`)
      if (scopeRef.current === reqScope) {
        setSelectedKeys([])
        lastAnchorKeyRef.current = ''
      }
      invalidateAccountCaches(reqAccount)
      await loadLiveriesRef.current?.(true, { forceNew: true, expectedAccountEpoch: reqEpoch })
    } catch (err) {
      if (isSameContext(reqAccount, reqEpoch)) {
        notify(err instanceof Error ? err.message : '归档失败')
      }
    } finally {
      endBusy()
    }
  }

  const handleRestore = async (item: LiveryLibraryItem) => {
    if (busyCountRef.current > 0) return
    if (isSlotOccupied(item)) {
      notify(SLOT_OCCUPIED_RESTORE_TIP)
      return
    }
    if (!canWriteGameSave) {
      notify(writeBlockedReason)
      return
    }
    const reqAccount = account
    const reqEpoch = accountEpochRef.current
    beginBusy()
    try {
      await restoreLiverySlot(reqAccount, refOf(item), true)
      notifyExternalLibraryRefresh()
      if (!isSameContext(reqAccount, reqEpoch)) {
        invalidateAccountCaches(reqAccount)
        return
      }
      notify(`已将「${item.name}」恢复回游戏涂装库（已刷新至最新时间置顶）`)
      invalidateAccountCaches(reqAccount)
      await loadLiveriesRef.current?.(true, { forceNew: true, expectedAccountEpoch: reqEpoch })
    } catch (err) {
      if (isSameContext(reqAccount, reqEpoch)) {
        notify(err instanceof Error ? err.message : '恢复失败')
      }
    } finally {
      endBusy()
    }
  }

  const handleConfirmDelete = async () => {
    if (busyCountRef.current > 0 || !deleteConfirm?.items.length) return
    if (!canWriteGameSave) {
      notify(writeBlockedReason)
      return
    }
    const snapshot = deleteConfirm
    const reqAccount = snapshot.account
    const reqScope = scope
    const reqEpoch = accountEpochRef.current
    if (reqAccount !== accountRef.current) {
      setDeleteConfirm(null)
      return
    }
    // Re-verify against latest items before deleting game slots so stale snapshots cannot delete unexpected targets
    const latestMap = new Map(itemsRef.current.map((it) => [liveryItemKey(reqAccount, it), it]))
    const verifiedTargets = snapshot.items
      .map((it) => latestMap.get(liveryItemKey(reqAccount, it)))
      .filter((it): it is LiveryLibraryItem => Boolean(it && it.in_game && !it.archived))
    if (verifiedTargets.length === 0) {
      setDeleteConfirm(null)
      notify('所选涂装状态已变更或已移出游戏，请刷新后重新选择')
      return
    }
    if (verifiedTargets.length !== snapshot.items.length) {
      setDeleteConfirm({ account: reqAccount, items: verifiedTargets })
      notify('部分涂装状态已变化，已自动更新待清理列表，请再次核对')
      return
    }
    beginBusy()
    try {
      await batchDeleteLiverySlots(
        reqAccount,
        verifiedTargets.map((it) => refOf(it)),
      )
      notifyExternalLibraryRefresh()
      if (!isSameContext(reqAccount, reqEpoch)) {
        invalidateAccountCaches(reqAccount)
        return
      }
      notify(`已安全清理 ${verifiedTargets.length} 个游戏涂装槽位`)
      setDeleteConfirm(null)
      if (scopeRef.current === reqScope) {
        setSelectedKeys([])
        lastAnchorKeyRef.current = ''
      }
      invalidateAccountCaches(reqAccount)
      await loadLiveriesRef.current?.(true, { forceNew: true, expectedAccountEpoch: reqEpoch })
    } catch (err) {
      if (isSameContext(reqAccount, reqEpoch)) {
        notify(err instanceof Error ? err.message : '删除槽位失败')
      }
    } finally {
      endBusy()
    }
  }

  const handleConfirmRename = async () => {
    if (busyCountRef.current > 0 || !canWriteGameSave || !renameTarget?.name.trim()) return
    const snap = renameTarget
    const reqAccount = snap.account
    const reqEpoch = accountEpochRef.current
    if (reqAccount !== accountRef.current) {
      setRenameTarget(null)
      return
    }
    beginBusy()
    try {
      await renameLiverySlot(reqAccount, refOf(snap.item), snap.name.trim())
      notifyExternalLibraryRefresh()
      if (!isSameContext(reqAccount, reqEpoch)) {
        invalidateAccountCaches(reqAccount)
        return
      }
      notify('涂装已重命名')
      setRenameTarget(null)
      invalidateAccountCaches(reqAccount)
      await loadLiveriesRef.current?.(true, { forceNew: true, expectedAccountEpoch: reqEpoch })
    } catch (err) {
      if (isSameContext(reqAccount, reqEpoch)) {
        notify(err instanceof Error ? err.message : '重命名失败')
      }
    } finally {
      endBusy()
    }
  }

  const handleCreateFolder = async () => {
    if (busyCountRef.current > 0 || !newFolderName.trim() || !account) return
    const reqAccount = account
    const reqEpoch = accountEpochRef.current
    const folderTitle = newFolderName.trim()
    const parentId = newFolderParentId || null
    beginBusy()
    try {
      await createLiveryFolder(reqAccount, folderTitle, parentId)
      notifyExternalLibraryRefresh()
      if (!isSameContext(reqAccount, reqEpoch)) {
        invalidateAccountCaches(reqAccount)
        return
      }
      setNewFolderOpen(false)
      notify(`已创建文件夹「${folderTitle}」`)
      invalidateAccountCaches(reqAccount)
      await loadLiveriesRef.current?.(true, { forceNew: true, expectedAccountEpoch: reqEpoch })
    } catch (err) {
      if (isSameContext(reqAccount, reqEpoch)) {
        notify(err instanceof Error ? err.message : '新建文件夹失败')
      }
    } finally {
      endBusy()
    }
  }

  const handleScheduleDeleteFolder = (target: LiveryFolder) => {
    if (busyCountRef.current > 0 || !account || !vaultHealth.vault_available) return
    const reqAccount = account
    const reqEpoch = accountEpochRef.current
    const deleteKey = pendingFolderDeleteKey(reqAccount, target.id)
    if (isPendingDelete(deleteKey)) return

    const isChild = Boolean(target.parent_id)
    const snapshotIndex = foldersRef.current.findIndex((f) => f.id === target.id)
    const childIds = foldersRef.current.filter((f) => f.parent_id === target.id).map((f) => f.id)

    clearFloatingTooltips()
    scheduleUndoableDelete<{
      account: string
      folder: LiveryFolder
      index: number
      childIds: string[]
    }>({
      key: deleteKey,
      label: `已删除${isChild ? '子' : ''}文件夹「${target.name}」`,
      detail: '仅移除分类，不删除涂装或游戏槽位',
      durationMs: 5000,
      payload: {
        account: reqAccount,
        folder: target,
        index: snapshotIndex,
        childIds,
      },
      onOptimisticRemove: () => {
        if (accountRef.current !== reqAccount) return
        if (folderIdRef.current === target.id) {
          if (target.parent_id && !isPendingDelete(pendingFolderDeleteKey(reqAccount, target.parent_id))) {
            setFolderId(target.parent_id)
          } else {
            exitFolder()
          }
        }
        setEditFolderTarget((prev) => (prev?.id === target.id ? null : prev))
        setNewFolderParentId((prev) => (prev === target.id ? '' : prev))
        setPendingDeleteTick((n) => n + 1)
      },
      onRestore: ({ account: restoreAccount, folder, index, childIds: restoreChildIds }) => {
        if (accountRef.current !== restoreAccount) return
        setFolders((prev) => {
          const restored = prev.map((f) =>
            restoreChildIds.includes(f.id) ? { ...f, parent_id: folder.id } : f,
          )
          if (restored.some((f) => f.id === folder.id)) return restored
          const next = [...restored]
          const insertAt = index >= 0 && index <= next.length ? index : next.length
          next.splice(insertAt, 0, folder)
          return next
        })
        setPendingDeleteTick((n) => n + 1)
      },
      onCommit: async () => {
        await deleteLiveryFolder(reqAccount, target.id)
      },
      onCommitSuccess: () => {
        if (accountRef.current === reqAccount) {
          setFolders((prev) =>
            prev
              .filter((f) => f.id !== target.id)
              .map((f) => (f.parent_id === target.id ? { ...f, parent_id: null } : f)),
          )
        }
        invalidateAccountCaches(reqAccount)
        notifyExternalLibraryRefresh()
        window.dispatchEvent(new Event('formloom:telemetry-dirty'))
        if (isSameContext(reqAccount, reqEpoch)) {
          void loadLiveriesRef.current?.(true, { forceNew: true, expectedAccountEpoch: reqEpoch })
        }
      },
    })
  }

  const handleSaveEditFolder = async () => {
    if (busyCountRef.current > 0 || !editFolderTarget?.name.trim() || !account) return
    const target = editFolderTarget
    const reqAccount = account
    const reqEpoch = accountEpochRef.current
    const hasKids = Boolean(childFoldersByParent.get(target.id)?.length)
    beginBusy()
    try {
      await renameLiveryFolder(
        reqAccount,
        target.id,
        target.name.trim(),
        hasKids ? undefined : target.parentId || null,
      )
      notifyExternalLibraryRefresh()
      if (!isSameContext(reqAccount, reqEpoch)) {
        invalidateAccountCaches(reqAccount)
        return
      }
      setEditFolderTarget(null)
      notify('已更新文件夹设置')
      invalidateAccountCaches(reqAccount)
      await loadLiveriesRef.current?.(true, { forceNew: true, expectedAccountEpoch: reqEpoch })
    } catch (err) {
      if (isSameContext(reqAccount, reqEpoch)) {
        notify(err instanceof Error ? err.message : '更新文件夹失败')
      }
    } finally {
      endBusy()
    }
  }

  const handleExportZip = async (item: LiveryLibraryItem) => {
    if (busyCountRef.current > 0) return
    if (!item.own_original) {
      notify('仅支持导出本账号原创涂装分享包')
      return
    }
    beginBusy()
    try {
      const pack = await exportLiveryPack(account, refOf(item))
      const filename = pack.filename || `${item.name || item.slot}.livery.zip`
      const rawBytes = new Uint8Array(pack.bytes)
      if (inHost) {
        const saved = await saveFile(filename, rawBytes)
        if (!saved) return
      } else {
        const blob = new Blob([rawBytes], { type: 'application/zip' })
        const a = document.createElement('a')
        a.href = URL.createObjectURL(blob)
        a.download = filename
        a.click()
        setTimeout(() => URL.revokeObjectURL(a.href), 4000)
      }
      notify(`已导出「${item.name}」整车涂装包`)
    } catch (err) {
      notify(err instanceof Error ? err.message : '导出涂装包失败')
    } finally {
      endBusy()
    }
  }

  const handleBatchExportZip = async (targets: LiveryLibraryItem[]) => {
    if (busyCountRef.current > 0) return
    const own = targets.filter((t) => t.own_original)
    if (!own.length) {
      notify('仅本账号原创涂装支持导出分享包')
      return
    }
    if (own.length === 1) {
      await handleExportZip(own[0])
      return
    }
    beginBusy()
    try {
      const pack = await batchExportLiveryPacks(
        account,
        own.map((it) => refOf(it)),
      )
      const filename = pack.filename || `Formloom-liveries-${own.length}.zip`
      const rawBytes = new Uint8Array(pack.bytes)
      if (inHost) {
        const saved = await saveFile(filename, rawBytes)
        if (!saved) return
      } else {
        const blob = new Blob([rawBytes], { type: 'application/zip' })
        const a = document.createElement('a')
        a.href = URL.createObjectURL(blob)
        a.download = filename
        a.click()
        setTimeout(() => URL.revokeObjectURL(a.href), 4000)
      }
      notify(`已批量打包导出 ${pack.count} 套原创涂装（内含独立整车包）`)
    } catch (err) {
      notify(err instanceof Error ? err.message : '批量导出涂装包失败')
    } finally {
      endBusy()
    }
  }

  const handleDropFiles = async (files: FileList | null) => {
    if (busyCountRef.current > 0 || !files?.length || !account) return
    const list = Array.from(files)
    const zipFiles = list.filter((f) => f.name.toLowerCase().endsWith('.zip'))
    const rawLivery = list.find((f) => f.name === 'C_livery' || f.name.toLowerCase().endsWith('c_livery'))
    const rawHeader = list.find((f) => f.name === 'header' || f.name.toLowerCase().endsWith('.header'))
    const mode = vaultHealth.vault_available ? 'archive' : 'draft'

    if (rawLivery && !rawHeader && zipFiles.length === 0) {
      notify('检测到 C_livery 原件，但缺少配对的 header 文件；请同时拖入 C_livery 与 header，或拖入 .zip 整车涂装包')
      return
    }
    if ((!rawLivery || !rawHeader) && zipFiles.length === 0) {
      notify('请拖入整车涂装包（.zip），或同时拖入 C_livery 与 header 两个原件文件')
      return
    }

    const reqAccount = account
    const reqEpoch = accountEpochRef.current
    beginBusy()
    let okCount = 0
    const failedErrors: string[] = []
    try {
      if (rawLivery && rawHeader) {
        try {
          const [clBuf, hdBuf] = await Promise.all([rawLivery.arrayBuffer(), rawHeader.arrayBuffer()])
          await importLiveryPack(reqAccount, {
            c_livery_base64: fileToBase64(new Uint8Array(clBuf)),
            header_base64: fileToBase64(new Uint8Array(hdBuf)),
            mode,
            allow_ultra_layers: ultraMode,
          })
          okCount++
        } catch (err) {
          failedErrors.push(err instanceof Error ? err.message : '导入原件失败')
        }
      } else if (rawLivery && !rawHeader) {
        notify('已跳过缺少配对 header 的 C_livery 原件，仅导入同批 .zip 涂装包')
      }
      for (const zf of zipFiles) {
        try {
          const buf = new Uint8Array(await zf.arrayBuffer())
          await importLiveryPack(reqAccount, {
            zip_base64: fileToBase64(buf),
            mode,
            allow_ultra_layers: ultraMode,
          })
          okCount++
        } catch (err) {
          failedErrors.push(`${zf.name}：${err instanceof Error ? err.message : '导入失败'}`)
        }
      }
    } catch (err) {
      failedErrors.push(err instanceof Error ? err.message : '导入整车包失败')
    } finally {
      try {
        if (okCount > 0) {
          await loadDrafts()
          notifyExternalLibraryRefresh()
          invalidateAccountCaches(reqAccount)
          if (isSameContext(reqAccount, reqEpoch)) {
            if (failedErrors.length > 0) {
              notify(`已成功导入 ${okCount} 份，另有 ${failedErrors.length} 份失败：${failedErrors[0]}`)
            } else {
              notify(
                mode === 'archive'
                  ? `已导入 ${okCount} 份整车涂装包至本地备份库`
                  : `已将 ${okCount} 份整车涂装包导入为 3D 涂装草稿`,
              )
            }
            await loadLiveriesRef.current?.(true, { forceNew: true, expectedAccountEpoch: reqEpoch })
          }
        } else if (failedErrors.length > 0 && isSameContext(reqAccount, reqEpoch)) {
          notify(failedErrors[0])
        }
      } finally {
        endBusy()
      }
    }
  }

  const handleCreateDraft = async () => {
    if (busyCountRef.current > 0) return
    if (!pageAvailable('livery3d', settings)) {
      notify('请先在设置中启用「涂装编辑器」模块')
      return
    }
    if (!newDraftCar) {
      notify('请先选择一台车辆')
      return
    }
    beginBusy()
    try {
      const doc = await createLiveryDocument({
        name: newDraftName.trim() || '新整车涂装',
        vehicle: { ordinal: newDraftCar, kit: 'stock' },
        allow_ultra_layers: ultraMode,
      })
      setNewDraftOpen(false)
      await loadDrafts()
      notifyExternalLibraryRefresh()
      dispatchLivery3DTransfer({ kind: 'open_document', documentId: doc.id })
      go('livery3d')
    } catch (err) {
      notify(err instanceof Error ? err.message : '新建涂装草稿失败')
    } finally {
      endBusy()
    }
  }

  const renderCard = (item: LiveryLibraryItem) => {
    const key = itemKeyOf(item)
    const orderKey = customOrderKeyOf(item)
    const isSel = selectedKeys.includes(key)
    const posText = formatGameSlotPos(item.in_game_index)
    const canReorder = sortBy === 'custom' && !dupMode && !groupByCar && vaultHealth.vault_available
    const ultra = isUltraLivery(item)
    return (
      <article
        key={key}
        className={`fl-liv-card${isSel ? ' selected' : ''}${item.pinned ? ' is-pinned' : ''}${dragReorderKey === orderKey ? ' is-dragging' : ''}${dragOverKey === orderKey ? ' is-drag-over' : ''}`}
        draggable={vaultHealth.vault_available && (visibleFolders.length > 0 || canReorder)}
        onDragStart={(e) => {
          const dragKeys = isSel && selectedItems.length > 1 ? selectedItems.map((it) => itemKeyOf(it)) : [key]
          e.dataTransfer.effectAllowed = canReorder ? 'copyMove' : 'copy'
          e.dataTransfer.setData(LIVERY_DRAG_MIME, JSON.stringify(dragKeys))
          if (canReorder) {
            e.dataTransfer.setData(LIVERY_REORDER_MIME, orderKey)
            dragReorderPinnedRef.current = Boolean(item.pinned)
            setDragReorderKey(orderKey)
          }
        }}
        onDragOver={(e) => {
          if (!canReorder || !dragReorderKey || dragReorderKey === orderKey) return
          if (!e.dataTransfer.types.includes(LIVERY_REORDER_MIME)) return
          if (dragReorderPinnedRef.current !== null && dragReorderPinnedRef.current !== Boolean(item.pinned)) return
          e.preventDefault()
          e.dataTransfer.dropEffect = 'move'
          if (dragOverKey !== orderKey) setDragOverKey(orderKey)
        }}
        onDragLeave={(e) => {
          if (dragOverKey === orderKey && !e.currentTarget.contains(e.relatedTarget as Node | null)) {
            setDragOverKey(null)
          }
        }}
        onDrop={(e) => {
          if (!canReorder) return
          const srcKey = e.dataTransfer.getData(LIVERY_REORDER_MIME) || dragReorderKey
          const srcPinned = dragReorderPinnedRef.current
          dragReorderPinnedRef.current = null
          setDragOverKey(null)
          setDragReorderKey(null)
          if (srcKey && srcKey !== orderKey) {
            const srcItem = filteredItems.find((it) => customOrderKeyOf(it) === srcKey)
            const sameGroup = srcItem
              ? Boolean(srcItem.pinned) === Boolean(item.pinned)
              : srcPinned === null || srcPinned === Boolean(item.pinned)
            if (!sameGroup) return
            e.preventDefault()
            e.stopPropagation()
            void handleReorderCards(srcKey, orderKey)
          }
        }}
        onDragEnd={() => {
          dragReorderPinnedRef.current = null
          setDragReorderKey(null)
          setDragOverKey(null)
        }}
        onClick={(e) => handleCardSelect(item, e)}
        onContextMenu={(e) => {
          e.preventDefault()
          e.stopPropagation()
          setCardCtxMenu({ x: e.clientX, y: e.clientY, item })
        }}
        onDoubleClick={() => {
          setPreviewZoom(1)
          setPreviewPan({ x: 0, y: 0 })
          setPreviewItem(item)
        }}
      >
        <div className="fl-liv-thumb-box">
          <LiveryThumb url={item.thumb_url} alt={item.name} />
          <div className="fl-liv-badges-tl">
            {item.pinned && (
              <span className="fl-liv-badge is-pinned">
                置顶
              </span>
            )}
            {item.archived && !item.in_game && (
              <span className="fl-liv-badge is-archived">
                本地备份
              </span>
            )}
            {item.applied_on_car === true && (
              <span className="fl-liv-badge is-applied">
                已上车
              </span>
            )}
            {item.is_shared && (
              <span className="fl-liv-badge is-shared" data-tooltip="已上传至游戏社区（清理槽位时请注意保留）">
                已上传
              </span>
            )}
            {ultra && (
              <span className="fl-liv-badge is-ultra" data-tooltip="单面已突破原生层数上限（MAX 30K 规格）">
                MAX
              </span>
            )}
            {item.is_auction && <span className="fl-liv-badge">拍卖</span>}
            {item.triage === 'trash_candidate' && <span className="fl-liv-badge is-trash">待清理</span>}
          </div>
          <div className="fl-liv-badges-tr">
            {posText && <span className="fl-liv-badge" data-tooltip="游戏内「我的设计」排位">{posText}</span>}
            {item.own_original ? (
              <span className="fl-liv-badge is-own">原创</span>
            ) : (
              <span className="fl-liv-badge is-locked">只读</span>
            )}
          </div>
        </div>
        <div className="fl-liv-card-body">
          <div className="fl-liv-card-title-row">
            <span className="fl-liv-card-name" data-tooltip={item.name}>
              {item.name || 'Forza Livery'}
            </span>
          </div>
          <div className="fl-liv-card-sub">
            <span className="fl-liv-card-car" data-tooltip={item.car_name || `#${item.car_id}`}>
              {item.car_name || `车型 #${item.car_id}`}
            </span>
            <span className="fl-liv-card-layers">{item.total_layers} 层</span>
          </div>
          <div
            className={`fl-liv-card-actions${item.triage === 'trash_candidate' && item.in_game && !item.archived ? ' has-trash-delete' : ''}`}
            onClick={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
          >
            <div className="fl-liv-card-action-group">
              <button
                type="button"
                className={`fl-liv-icon-btn${item.pinned ? ' is-pin' : ''}`}
                disabled={!vaultHealth.vault_available}
                aria-label={item.pinned ? '取消置顶' : '置顶'}
                data-tooltip={!vaultHealth.vault_available ? '本地备份库暂不可用（只读浏览模式）' : item.pinned ? '取消置顶' : '置顶到最前'}
                onClick={() => void handleToggleMeta(item, { pinned: !item.pinned })}
              >
                <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path
                    d="M5.5 2.5h5l-.6 3.6 2.1 2.2v1.2H8.7V14l-.7.8-.7-.8V9.5H4V8.3l2.1-2.2-.6-3.6Z"
                    fill={item.pinned ? 'currentColor' : 'none'}
                    stroke="currentColor"
                    strokeWidth="1.35"
                    strokeLinejoin="round"
                  />
                </svg>
              </button>
              <button
                type="button"
                className={`fl-liv-icon-btn${item.favorite ? ' is-fav' : ''}`}
                disabled={!vaultHealth.vault_available}
                data-tooltip={!vaultHealth.vault_available ? '本地备份库暂不可用（只读浏览模式）' : item.favorite ? '取消收藏' : '收藏'}
                onClick={() => void handleToggleMeta(item, { favorite: !item.favorite })}
              >
                {item.favorite ? '★' : '☆'}
              </button>
              <button
                type="button"
                className={`fl-liv-icon-btn${item.triage === 'trash_candidate' ? ' is-trash' : ''}`}
                disabled={!vaultHealth.vault_available}
                data-tooltip={!vaultHealth.vault_available ? '本地备份库暂不可用（只读浏览模式）' : item.triage === 'trash_candidate' ? '取消待清理标记' : '标为待清理'}
                onClick={() =>
                  void handleToggleMeta(item, {
                    triage: item.triage === 'trash_candidate' ? 'none' : 'trash_candidate',
                  })
                }
              >
                清理
              </button>
              {item.triage === 'trash_candidate' && item.in_game && !item.archived && (
                <button
                  type="button"
                  className="fl-liv-icon-btn is-trash"
                  disabled={busy || !canWriteGameSave}
                  data-tooltip={
                    !canWriteGameSave
                      ? gameStatus.detail || '请先关闭游戏再清理游戏存档槽位'
                      : '从游戏存档清理此待删涂装（弹出确认）'
                  }
                  onClick={() => {
                    if (busy || !canWriteGameSave) return
                    setDeleteConfirm({ account, items: [item] })
                  }}
                >
                  删除
                </button>
              )}
              <button
                type="button"
                className="fl-liv-icon-btn"
                data-tooltip="查看大图与 11 面分布"
                onClick={() => {
                  setPreviewZoom(1)
                  setPreviewPan({ x: 0, y: 0 })
                  setPreviewItem(item)
                }}
              >
                详情
              </button>
            </div>
            {item.own_original ? (
              <button
                type="button"
                className="fl-liv-icon-btn"
                style={{ color: 'var(--nothing-red-ink, var(--accent))', fontWeight: 600 }}
                disabled={busy}
                data-tooltip={!canOpenLivery3D ? '需先在设置中启用「涂装编辑器」模块' : undefined}
                onClick={() => void handleOpenIn3D(item)}
              >
                3D 编辑
              </button>
            ) : (
              <span className="fl-liv-card-creator" data-tooltip={item.creator || '社区作者'}>
                {item.creator || '社区作者'}
              </span>
            )}
          </div>
        </div>
      </article>
    )
  }

  useToolbarFlip(toolbarRef, [
    pinnedControls.join(','),
    editingPins,
    draggingPinId,
    groupByCar,
    dupMode,
    sortBy,
    filterOnlyCount,
    Boolean(udpCarOrdinal),
  ])

  return (
    <div
      className={`fl-liv-shell${dropOver ? ' fl-file-over' : ''}`}
      data-drop-label="拖放整车涂装包（.zip / C_livery）导入涂装库"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes(TOOLBAR_PIN_MIME) || draggingPinIdRef.current !== null) return
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault()
          setDropOver(true)
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setDropOver(false)
      }}
      onDrop={(e) => {
        if (e.dataTransfer.types.includes(TOOLBAR_PIN_MIME) || draggingPinIdRef.current !== null) return
        if (!e.dataTransfer.types.includes('Files')) return
        e.preventDefault()
        setDropOver(false)
        void handleDropFiles(e.dataTransfer.files)
      }}
    >
      {/* Left Navigation Sidebar */}
      <aside className="fl-liv-sidebar">
        <div className="fl-liv-side-head">
          <span className="fl-liv-side-title">涂装视图</span>
          {accounts.length > 1 && (
            <SelectMenu
              className="fl-select-compact"
              aria-label="切换游戏存档账号"
              value={account}
              onValueChange={setAccount}
            >
              {accounts.map((a) => (
                <Choice key={a.key} value={a.key}>
                  {a.gamertag || a.label}
                </Choice>
              ))}
            </SelectMenu>
          )}
        </div>

        <div className="fl-liv-nav-list">
          {(
            [
              ['own_original', '我的原创'],
              ['archived', '本地备份库'],
              ['in_game', '游戏内全部'],
              ['readonly_external', '下载的涂装 (只读)'],
            ] as [ScopeMode, string][]
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={`fl-liv-nav-btn${scope === key && !folderId ? ' active' : ''}`}
              disabled={key === 'archived' && !vaultHealth.vault_available}
              data-tooltip={key === 'archived' && !vaultHealth.vault_available ? '本地备份库暂不可用' : undefined}
              onClick={() => {
                prevNonFolderScopeRef.current = key
                setScope(key)
                setFolderId('')
                setSelectedKeys([])
                lastAnchorKeyRef.current = ''
              }}
            >
              <span>{label}</span>
              {key === scope && !folderId && (
                <span className="fl-liv-nav-count">{filteredItems.length}</span>
              )}
            </button>
          ))}
          {canOpenProjects && (
            <button
              type="button"
              className="fl-liv-nav-btn fl-liv-nav-shortcut"
              onClick={() => {
                if (!pageAvailable('projects', settings)) {
                  notify('请先在设置中启用「工程列表」模块')
                  return
                }
                openProjectsTab('liveries')
                go('projects')
              }}
            >
              <span>未发布草稿</span>
              <span className="fl-liv-nav-shortcut-tail">
                <span className="fl-liv-nav-count">{drafts.length}</span>
                <span aria-hidden="true">→</span>
              </span>
            </button>
          )}
        </div>

        <div className="fl-liv-divider" />

        <div className="fl-liv-side-head">
          <span className="fl-liv-side-title fl-help-label">
            自定义文件夹
            <Info text="点右侧 + 新建一级文件夹，支持二级子文件夹与涂装卡片直接拖拽归类。" />
          </span>
          <button
            type="button"
            className="fl-liv-icon-btn"
            disabled={!vaultHealth.vault_available}
            data-tooltip="新建一级文件夹"
            onClick={() => {
              setNewFolderName('')
              setNewFolderParentId('')
              setNewFolderOpen(true)
            }}
          >
            +
          </button>
        </div>

        <div className="fl-liv-nav-list is-folders">
          {!vaultHealth.vault_available ? (
            <span className="fl-liv-side-empty">备份库离线</span>
          ) : rootFolders.length === 0 ? (
            <span className="fl-liv-side-empty">暂无文件夹</span>
          ) : (
            rootFolders.map((f) => {
              const children = childFoldersByParent.get(f.id) || []
              const rootCnt = folderItemsMap.get(f.id)?.length ?? f.count ?? 0
              return (
                <div key={f.id} className="fl-liv-folder-tree-group">
                  <div
                    className={`fl-liv-folder-row${dragFolderTarget === f.id ? ' is-drop-target' : ''}`}
                    onDragOver={(e) => {
                      if (e.dataTransfer.types.includes(LIVERY_DRAG_MIME)) {
                        e.preventDefault()
                        e.dataTransfer.dropEffect = 'copy'
                        setDragFolderTarget(f.id)
                      }
                    }}
                    onDragLeave={() => setDragFolderTarget((cur) => (cur === f.id ? null : cur))}
                    onDrop={(e) => void handleDropSlotsToFolder(e, f.id)}
                  >
                    <button
                      type="button"
                      className={`fl-liv-nav-btn${folderId === f.id ? ' active' : ''}`}
                      style={{ flex: 1 }}
                      onClick={() => {
                        if (folderId === f.id) {
                          exitFolder()
                        } else {
                          if (scope !== 'all') prevNonFolderScopeRef.current = scope
                          setScope('all')
                          setFolderId(f.id)
                        }
                      }}
                    >
                      <span className="fl-liv-nav-label" data-tooltip={f.name}>{f.name}</span>
                      <span className="fl-liv-nav-count">{rootCnt}</span>
                    </button>
                    <div className="fl-liv-folder-acts">
                      <button
                        type="button"
                        className="fl-liv-icon-btn"
                        data-tooltip={`在「${f.name}」下新建子文件夹`}
                        style={{ height: 22, minWidth: 20, padding: 0 }}
                        onClick={() => {
                          setNewFolderName('')
                          setNewFolderParentId(f.id)
                          setNewFolderOpen(true)
                        }}
                      >
                        +
                      </button>
                      <button
                        type="button"
                        className="fl-liv-icon-btn"
                        data-tooltip={`重命名或移动「${f.name}」`}
                        style={{ height: 22, minWidth: 20, padding: 0 }}
                        onClick={() =>
                          setEditFolderTarget({ id: f.id, name: f.name, parentId: f.parent_id || '' })
                        }
                      >
                        ✎
                      </button>
                      <button
                        type="button"
                        className="fl-liv-icon-btn is-trash"
                        data-tooltip={`删除文件夹「${f.name}」（不删涂装）`}
                        style={{ height: 22, minWidth: 20, padding: 0 }}
                        onClick={() => handleScheduleDeleteFolder(f)}
                      >
                        ×
                      </button>
                    </div>
                  </div>
                  {children.map((ch) => {
                    const chCnt = folderItemsMap.get(ch.id)?.length ?? ch.count ?? 0
                    return (
                      <div
                        key={ch.id}
                        className={`fl-liv-folder-row is-child${dragFolderTarget === ch.id ? ' is-drop-target' : ''}`}
                        onDragOver={(e) => {
                          if (e.dataTransfer.types.includes(LIVERY_DRAG_MIME)) {
                            e.preventDefault()
                            e.dataTransfer.dropEffect = 'copy'
                            setDragFolderTarget(ch.id)
                          }
                        }}
                        onDragLeave={() => setDragFolderTarget((cur) => (cur === ch.id ? null : cur))}
                        onDrop={(e) => void handleDropSlotsToFolder(e, ch.id)}
                      >
                        <button
                          type="button"
                          className={`fl-liv-nav-btn${folderId === ch.id ? ' active' : ''}`}
                          style={{ flex: 1 }}
                          onClick={() => {
                            if (folderId === ch.id) {
                              exitFolder()
                            } else {
                              if (scope !== 'all') prevNonFolderScopeRef.current = scope
                              setScope('all')
                              setFolderId(ch.id)
                            }
                          }}
                        >
                          <span className="fl-liv-nav-label" data-tooltip={ch.name}>└ {ch.name}</span>
                          <span className="fl-liv-nav-count">{chCnt}</span>
                        </button>
                        <div className="fl-liv-folder-acts">
                          <button
                            type="button"
                            className="fl-liv-icon-btn"
                            data-tooltip={`重命名或移出「${ch.name}」`}
                            style={{ height: 22, minWidth: 20, padding: 0 }}
                            onClick={() =>
                              setEditFolderTarget({ id: ch.id, name: ch.name, parentId: ch.parent_id || '' })
                            }
                          >
                            ✎
                          </button>
                          <button
                            type="button"
                            className="fl-liv-icon-btn is-trash"
                            data-tooltip={`删除子文件夹「${ch.name}」`}
                            style={{ height: 22, minWidth: 20, padding: 0 }}
                            onClick={() => handleScheduleDeleteFolder(ch)}
                          >
                            ×
                          </button>
                        </div>
                      </div>
                    )
                  })}
                </div>
              )
            })
          )}
        </div>

        <div className="fl-liv-side-footer">
          <button
            type="button"
            className="btn-primary"
            style={{ width: '100%' }}
            data-tooltip={!canOpenLivery3D ? '需先在设置中启用「涂装编辑器」模块' : undefined}
            onClick={() => {
              if (!pageAvailable('livery3d', settings)) {
                notify('请先在设置中启用「涂装编辑器」模块')
                return
              }
              if (pageAvailable('01', settings)) {
                startLiveryVehiclePick({ returnPage: 'liveries', defaultName: '新整车涂装' })
                go('01')
              } else {
                setNewDraftOpen(true)
              }
            }}
          >
            + 新建整车涂装
          </button>
          <div
            className={
              'fl-liv-side-status' +
              (gameStatus.access === 'readonly'
                ? ' is-warn'
                : gameStatus.access === 'unknown'
                  ? ' is-unknown'
                  : '')
            }
            data-tooltip={gameStatus.detail}
          >
            <i className="fl-liv-side-status-dot" aria-hidden="true" />
            <span>
              {gameStatus.access === 'writable'
                ? '存档安全可写'
                : gameStatus.access === 'readonly'
                  ? gameStatus.running
                    ? 'FH6 运行中 · 只读'
                    : '存档只读保护'
                  : '待核实存档状态'}
            </span>
          </div>
        </div>
      </aside>

      {/* Main Gallery Area */}
      <section className="fl-liv-main">
        <div ref={toolbarRef} className="fl-liv-toolbar">
          <div className="fl-liv-search-wrap" data-tb-flip="search">
            <svg className="fl-liv-search-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <circle cx="7.2" cy="7.2" r="4.8" stroke="currentColor" strokeWidth="1.5" />
              <path d="M10.9 10.9L14 14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
            <input
              type="search"
              className="fl-liv-search"
              placeholder="搜索涂装名、车型、品牌或作者…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {query && (
              <button
                type="button"
                className="fl-liv-search-clear"
                data-tb-search-clear="1"
                aria-label="清空搜索"
                onClick={() => setQuery('')}
              >
                ×
              </button>
            )}
          </div>

          <button
            ref={filterBtnRef}
            type="button"
            data-tb-flip="filter"
            className={`fl-liv-filter-trigger${filterOnlyCount > 0 ? ' active' : ''}${filterOpen ? ' is-open' : ''}`}
            aria-expanded={filterOpen}
            aria-haspopup="dialog"
            onClick={() => {
              setViewOpen(false)
              setPinCtxMenu(null)
              setFilterOpen((v) => !v)
              clearFloatingTooltips()
            }}
          >
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M2.2 3.4h11.6L9.4 8.5v4.1l-2.8-1.4V8.5L2.2 3.4Z" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
            </svg>
            <span>{filterOnlyCount > 0 ? `筛选 · ${filterOnlyCount}` : '筛选'}</span>
            <span className="fl-liv-caret" aria-hidden="true">▾</span>
          </button>

          <button
            ref={viewBtnRef}
            type="button"
            data-tb-flip="view"
            className={`fl-liv-filter-trigger fl-liv-view-trigger${viewHasDisplayMode ? ' active' : ''}${viewOpen ? ' is-open' : ''}`}
            aria-expanded={viewOpen}
            aria-haspopup="dialog"
            onClick={() => {
              setFilterOpen(false)
              setPinCtxMenu(null)
              setViewOpen((v) => !v)
              clearFloatingTooltips()
            }}
          >
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <rect x="2.2" y="2.4" width="4.8" height="4.8" rx="1.2" stroke="currentColor" strokeWidth="1.35" />
              <rect x="9" y="2.4" width="4.8" height="4.8" rx="1.2" stroke="currentColor" strokeWidth="1.35" />
              <rect x="2.2" y="9" width="4.8" height="4.8" rx="1.2" stroke="currentColor" strokeWidth="1.35" />
              <rect x="9" y="9" width="4.8" height="4.8" rx="1.2" stroke="currentColor" strokeWidth="1.35" />
            </svg>
            <span>{viewButtonLabel}</span>
            {viewHasDisplayMode && <i className="fl-liv-view-dot" aria-hidden="true" />}
            <span className="fl-liv-caret" aria-hidden="true">▾</span>
          </button>

          {(pinnedControls.length > 0 || draggingPinId !== null || editingPins) && (() => {
            const draggingNewItem = draggingPinId !== null && !pinnedControls.includes(draggingPinId)
            const isPinZoneFull = draggingNewItem && pinnedControls.length >= MAX_PINNED
            const isAtLimit = pinnedControls.length >= MAX_PINNED
            const showDropSlot =
              (editingPins && !isAtLimit) ||
              (draggingPinId !== null && (draggingNewItem || pinnedControls.length === 0))
            return (
              <div
                ref={pinZoneRef}
                data-tb-flip="pins"
                className={`fl-liv-pin-zone${editingPins ? ' is-editing' : ''}${draggingPinId ? ' is-drag-active' : ''}${pinDropOver ? ' is-drop-over' : ''}${isPinZoneFull ? ' is-drop-full' : ''}`}
                role="group"
                aria-label="顶栏自定义快捷固定区"
                onDragOver={(e) => {
                  if (!isDraggingToolbarPin(e)) return
                  e.preventDefault()
                  e.stopPropagation()
                  e.dataTransfer.dropEffect = isPinZoneFull ? 'none' : draggingPinSourceRef.current === 'toolbar' ? 'move' : 'copy'
                  if (!pinDropOver) setPinDropOver(true)
                }}
                onDragLeave={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                    setPinDropOver(false)
                    setPinReorderTarget(null)
                  }
                }}
                onDrop={(e) => {
                  if (!isDraggingToolbarPin(e)) return
                  e.preventDefault()
                  e.stopPropagation()
                  const draggedId = resolveDraggedPinId(e)
                  const dragSource = draggingPinSourceRef.current
                  endPinDrag()
                  if (!draggedId) return
                  if (pinnedControls.includes(draggedId)) {
                    if (dragSource === 'toolbar') {
                      updatePinnedControls((prev) => [...prev.filter((x) => x !== draggedId), draggedId])
                    }
                    return
                  }
                  pinControl(draggedId)
                }}
              >
                {pinnedControls.map((pinId) => {
                  const activeState = isPinActive(pinId)
                  const toneClass = getPinToneClass(pinId)
                  const isDraggingThis = draggingPinId === pinId && draggingPinSource === 'toolbar'
                  const isPressingThis = pressingPinId === pinId && !editingPins
                  const reorderPos = pinReorderTarget?.id === pinId ? pinReorderTarget.pos : null
                  return (
                    <div
                      key={pinId}
                      draggable
                      className={`fl-liv-pinned-chip${toneClass}${activeState ? ' active' : ''}${editingPins ? ' is-editing' : ''}${isPressingThis ? ' is-pressing' : ''}${isDraggingThis ? ' is-dragging' : ''}${reorderPos === 'before' ? ' is-insert-before' : ''}${reorderPos === 'after' ? ' is-insert-after' : ''}`}
                      onPointerDown={(e) => handlePinnedChipPointerDown(e, pinId)}
                      onPointerMove={handlePinnedChipPointerMove}
                      onPointerUp={handlePinnedChipPointerUp}
                      onPointerCancel={cancelPinLongPress}
                      onPointerLeave={cancelPinLongPress}
                      onDragStart={(e) => startPinDrag(e, pinId, 'toolbar')}
                      onDragOver={(e) => {
                        if (!isDraggingToolbarPin(e)) return
                        const curDrag = draggingPinIdRef.current
                        if (curDrag === pinId) return
                        e.preventDefault()
                        e.stopPropagation()
                        const rect = e.currentTarget.getBoundingClientRect()
                        const pos: 'before' | 'after' = e.clientX - rect.left < rect.width / 2 ? 'before' : 'after'
                        e.dataTransfer.dropEffect = isPinZoneFull ? 'none' : draggingPinSourceRef.current === 'toolbar' ? 'move' : 'copy'
                        if (!pinDropOver) setPinDropOver(true)
                        if (!pinReorderTarget || pinReorderTarget.id !== pinId || pinReorderTarget.pos !== pos) {
                          setPinReorderTarget({ id: pinId, pos })
                        }
                      }}
                      onDragLeave={(e) => {
                        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                          setPinReorderTarget((cur) => (cur?.id === pinId ? null : cur))
                        }
                      }}
                      onDrop={(e) => {
                        if (!isDraggingToolbarPin(e)) return
                        e.preventDefault()
                        e.stopPropagation()
                        const draggedId = resolveDraggedPinId(e)
                        const rect = e.currentTarget.getBoundingClientRect()
                        const pos: 'before' | 'after' = e.clientX - rect.left < rect.width / 2 ? 'before' : 'after'
                        endPinDrag()
                        if (!draggedId || draggedId === pinId) return
                        pinControl(draggedId, { targetId: pinId, pos })
                      }}
                      onDragEnd={endPinDrag}
                      onContextMenu={(e) => {
                        e.preventDefault()
                        e.stopPropagation()
                        cancelPinLongPress()
                        clearFloatingTooltips()
                        setFilterOpen(false)
                        setViewOpen(false)
                        setCardCtxMenu(null)
                        setPinCtxMenu({ x: e.clientX, y: e.clientY, id: pinId })
                      }}
                    >
                      <button
                        type="button"
                        className="fl-liv-pinned-main"
                        aria-pressed={activeState}
                        data-tooltip={
                          editingPins
                            ? '拖动可调整顺序 · 点右上角 × 移除固定'
                            : '点击切换 · 长按进入编辑态 · 拖动可调整顺序'
                        }
                        onClick={() => {
                          if (suppressNextPinClickRef.current === pinId) {
                            clearPinSuppress()
                            return
                          }
                          if (editingPins) return
                          togglePinControl(pinId)
                        }}
                      >
                        <span>{getPinLabel(pinId)}</span>
                      </button>
                      <button
                        type="button"
                        className={`fl-liv-pinned-unpin${editingPins ? ' is-badge' : ''}`}
                        draggable={false}
                        aria-label={`从顶栏取消固定：${getPinLabel(pinId)}`}
                        data-tooltip="从顶栏取消固定"
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation()
                          unpinControl(pinId)
                        }}
                      >
                        ×
                      </button>
                    </div>
                  )
                })}
                {showDropSlot && (
                  <button
                    type="button"
                    className={`fl-liv-pin-drop-slot${pinDropOver ? ' is-over' : ''}${isPinZoneFull || (editingPins && isAtLimit) ? ' is-full' : ''}${editingPins && !draggingPinId ? ' is-interactive' : ''}`}
                    data-tooltip={
                      isAtLimit
                        ? `顶栏最多固定 ${MAX_PINNED} 项，请先移除一项`
                        : '从「筛选」或「视图」弹层拖入或点选添加快捷项'
                    }
                    onClick={() => {
                      if (!editingPins) return
                      clearFloatingTooltips()
                      if (isAtLimit) {
                        notify('顶栏最多固定 3 个快捷项，请先移除一项再固定')
                        return
                      }
                      if (!filterOpen && !viewOpen) {
                        setFilterOpen(true)
                      }
                    }}
                  >
                    <span>
                      {isPinZoneFull
                        ? `已达 ${MAX_PINNED} 项上限`
                        : draggingPinId !== null
                          ? `拖到此处固定（${pinnedControls.length}/${MAX_PINNED}）`
                          : isAtLimit
                            ? `已满 (${pinnedControls.length}/${MAX_PINNED})`
                            : `+ 拖入或点选 (${pinnedControls.length}/${MAX_PINNED})`}
                    </span>
                  </button>
                )}
                {editingPins && (
                  <button
                    type="button"
                    className="fl-liv-pin-done-btn"
                    onClick={() => {
                      setEditingPins(false)
                      clearFloatingTooltips()
                    }}
                  >
                    完成
                  </button>
                )}
              </div>
            )
          })()}

          {udpCarOrdinal && (
            <button
              type="button"
              data-tb-flip="car"
              className={`fl-liv-chip fl-liv-current-car-btn${onlyCurrentCar ? ' active' : ''}`}
              aria-pressed={onlyCurrentCar}
              data-tooltip="仅显示当前正在驾驶或选中座驾的涂装"
              onClick={() => setOnlyCurrentCar((v) => !v)}
            >
              <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path d="M2.5 9.5 3.8 5.6A1.4 1.4 0 0 1 5.1 4.6h5.8a1.4 1.4 0 0 1 1.3 1l1.3 3.9v2.3a.8.8 0 0 1-.8.8h-.9a.8.8 0 0 1-.8-.8v-.6H5v.6a.8.8 0 0 1-.8.8h-.9a.8.8 0 0 1-.8-.8V9.5Z" stroke="currentColor" strokeWidth="1.25" strokeLinejoin="round" />
                <circle cx="4.8" cy="9.2" r="0.85" fill="currentColor" />
                <circle cx="11.2" cy="9.2" r="0.85" fill="currentColor" />
              </svg>
              <span>当前座驾</span>
            </button>
          )}

          <div className="fl-liv-actions-right">
            <span className="fl-liv-vsep" aria-hidden="true" />
            <input
              ref={importInputRef}
              type="file"
              multiple
              style={{ display: 'none' }}
              onChange={(e) => {
                void handleDropFiles(e.target.files)
                e.target.value = ''
              }}
            />
            <button
              type="button"
              className="btn-secondary"
              disabled={busy || !account || !backendReady}
              onClick={() => importInputRef.current?.click()}
            >
              导入涂装
            </button>

            <button
              type="button"
              className={`fl-liv-refresh-btn${manualRefreshing || loading ? ' is-spinning' : ''}`}
              disabled={manualRefreshing}
              aria-label="刷新涂装库与存档状态"
              data-tooltip="刷新涂装库与存档状态"
              onClick={() => void handleManualRefresh()}
            >
              <Icon name="refresh" size={14} />
            </button>

            <button
              type="button"
              className={`fl-liv-hot-toggle${autoRefresh ? ' active' : ''}`}
              aria-pressed={autoRefresh}
              data-tooltip="后台 3.5 秒无感监听存档变动"
              onClick={() => setAutoRefresh((v) => !v)}
            >
              <i className={`fl-liv-hot-dot${autoRefresh ? ' is-on' : ''}`} aria-hidden="true" />
              <span>热刷新</span>
            </button>
          </div>
        </div>

        {/* Active Filters Strip (0px footprint when idle or all active filters are already visible on toolbar) */}
        {visibleActiveChips.length > 0 && (
          <div className="fl-liv-active-bar" role="region" aria-label="已启用的筛选条件">
            <div className="fl-liv-active-chips">
              {visibleActiveChips.map((chip) => (
                <span
                  key={chip.id}
                  className={`fl-liv-active-pill${chip.tone ? ` is-${chip.tone}` : ''}`}
                >
                  <span>{chip.label}</span>
                  <button
                    type="button"
                    aria-label={`移除筛选：${chip.label}`}
                    onClick={() => {
                      chip.onRemove()
                      clearFloatingTooltips()
                    }}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
            {triageFilter === 'trash_candidate' && (() => {
              const trashGameItems = filteredItems.filter((it) => it.in_game && !it.archived)
              if (trashGameItems.length === 0) return null
              return (
                <button
                  type="button"
                  className="btn-secondary btn-compact fl-menu-danger"
                  disabled={busy || !canWriteGameSave}
                  data-tooltip={
                    !canWriteGameSave
                      ? gameStatus.detail || '请先关闭游戏再清理游戏存档槽位'
                      : `清理当前筛选出的 ${trashGameItems.length} 套待删游戏涂装（弹出确认）`
                  }
                  onClick={() => {
                    if (busy || !canWriteGameSave) return
                    setDeleteConfirm({ account, items: trashGameItems })
                  }}
                >
                  清理待删项 ({trashGameItems.length})
                </button>
              )
            })()}
            <button
              type="button"
              className="fl-liv-active-clear"
              onClick={resetAllFilters}
            >
              {activeFilterCount > visibleActiveChips.length ? `清除全部 (${activeFilterCount})` : '清除全部'}
            </button>
          </div>
        )}

        {/* Vault Offline Degraded Banner (safe read-only browsing fallback) */}
        {!vaultHealth.vault_available && (
          <div className="fl-liv-vault-warn" role="status">
            <strong>本地备份库暂不可用（已自动切换为只读浏览模式）</strong>
            <span>
              {vaultHealth.vault_error || '备份库数据目录暂未就绪，在线游戏涂装列表与实时封面仍可正常查看；本地备份、文件夹整理与恢复操作已暂时锁定。'}
            </span>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
              <button type="button" className="btn-secondary" style={{ height: 28, minHeight: 28, padding: '0 10px', lineHeight: 1, fontSize: 11.5 }} onClick={() => void loadAccountsAndFolders()}>
                重新检测
              </button>
              <button type="button" className="btn-primary" style={{ height: 28, minHeight: 28, padding: '0 10px', lineHeight: 1, fontSize: 11.5 }} onClick={() => go('settings')}>
                前往设置切换目录
              </button>
            </div>
          </div>
        )}

        <div
          className="fl-liv-scroll"
          onClick={(e) => {
            if (e.target === e.currentTarget && selectedKeys.length > 0) setSelectedKeys([])
          }}
        >
          {/* Active Folder Breadcrumb & 4-Thumb Mosaic Folder Shelf (MarkLibrary parity) */}
          {backendReady && !loading && !dupMode && (activeFolder || shelfFolders.length > 0) && (
            <div className="fl-liv-shelf-wrap">
              <div className="fl-liv-shelf-head">
                <div className="fl-liv-breadcrumb">
                  {activeFolder ? (
                    <>
                      <button
                        type="button"
                        className="fl-liv-crumb-btn"
                        onClick={() => exitFolder()}
                      >
                        全部涂装
                      </button>
                      {activeFolderParent && (
                        <>
                          <span className="fl-liv-crumb-sep">/</span>
                          <button type="button" className="fl-liv-crumb-btn" data-tooltip={activeFolderParent.name} onClick={() => setFolderId(activeFolderParent.id)}>
                            {activeFolderParent.name}
                          </button>
                        </>
                      )}
                      <span className="fl-liv-crumb-sep">/</span>
                      <strong className="fl-liv-crumb-current" data-tooltip={activeFolder.name}>{activeFolder.name}</strong>
                    </>
                  ) : (
                    <strong>文件夹货架（拖入卡片快速归类）</strong>
                  )}
                </div>
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  {activeFolder && !activeFolder.parent_id && vaultHealth.vault_available && (
                    <button
                      type="button"
                      className="fl-liv-chip"
                      onClick={() => {
                        setNewFolderName('')
                        setNewFolderParentId(activeFolder.id)
                        setNewFolderOpen(true)
                      }}
                    >
                      + 新建子文件夹
                    </button>
                  )}
                  {shelfFolders.length > 0 && (
                    <button
                      type="button"
                      className="fl-liv-chip"
                      onClick={() => setShelfCollapsed((v) => !v)}
                    >
                      {shelfCollapsed ? `展开 (${shelfFolders.length})` : '收起货架'}
                    </button>
                  )}
                </div>
              </div>
              <SmoothCollapse open={!shelfCollapsed && shelfFolders.length > 0}>
                {!shelfCollapsed && shelfFolders.length > 0 && (
                  <div className="fl-liv-folder-shelf">
                    {shelfFolders.map((f) => {
                      const fItems = folderItemsMap.get(f.id) || []
                      const subCount = (childFoldersByParent.get(f.id) || []).length
                      const thumbs = fItems.filter((it) => it.thumb_url).slice(0, 4)
                      return (
                        <div
                          key={f.id}
                          role="button"
                          tabIndex={0}
                          className={`fl-liv-folder-card${dragFolderTarget === f.id ? ' is-drop-target' : ''}`}
                          onClick={() => {
                            if (scope !== 'all') prevNonFolderScopeRef.current = scope
                            setScope('all')
                            setFolderId(f.id)
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault()
                              if (scope !== 'all') prevNonFolderScopeRef.current = scope
                              setScope('all')
                              setFolderId(f.id)
                            }
                          }}
                          onDragOver={(e) => {
                            if (e.dataTransfer.types.includes(LIVERY_DRAG_MIME)) {
                              e.preventDefault()
                              e.dataTransfer.dropEffect = 'copy'
                              setDragFolderTarget(f.id)
                            }
                          }}
                          onDragLeave={() => setDragFolderTarget((cur) => (cur === f.id ? null : cur))}
                          onDrop={(e) => void handleDropSlotsToFolder(e, f.id)}
                        >
                          <div className="fl-liv-folder-mosaic">
                            {[0, 1, 2, 3].map((slotIdx) => {
                              const sample = thumbs[slotIdx]
                              return (
                                <div key={slotIdx} className="fl-liv-folder-mosaic-cell">
                                  {sample ? <LiveryThumb url={sample.thumb_url} alt={sample.name} /> : null}
                                </div>
                              )
                            })}
                          </div>
                          <div className="fl-liv-folder-card-meta">
                            <strong data-tooltip={f.name}>{f.name}</strong>
                            <span>
                              {fItems.length} 套{subCount > 0 ? ` · ${subCount} 子夹` : ''}
                            </span>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}
              </SmoothCollapse>
            </div>
          )}
          {!backendReady ? (
            <div className="fl-liv-empty">
              <EmptyStarterCard
                icon={
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                    <rect x="3.5" y="5" width="17" height="14" rx="3" />
                    <path d="M8 10h8M8 14h5" />
                  </svg>
                }
                kicker="SERVICE STANDBY"
                title="涂装库后端服务暂未就绪"
                description="当前引擎尚未启用涂装库服务；你可以先前往「工程与草稿」管理本地 3D 涂装草稿。"
                actions={
                  canOpenProjects
                    ? [
                        {
                          label: '前往整车涂装草稿',
                          primary: true,
                          onClick: () => {
                            if (!pageAvailable('projects', settings)) {
                              notify('请先在设置中启用「工程列表」模块')
                              return
                            }
                            openProjectsTab('liveries')
                            go('projects')
                          },
                        },
                      ]
                    : undefined
                }
              />
            </div>
          ) : loading && items.length === 0 ? (
            <div className="fl-liv-empty">
              <LatticeLoader label="正在扫描 FH6 存档涂装库…" size={20} showTimer />
            </div>
          ) : dupMode ? (
            duplicateGroups.length === 0 ? (
              <div className="fl-liv-empty">
                <EmptyStarterCard
                  icon={<Icon name="check" size={20} />}
                  kicker="ALL UNIQUE"
                  title="未发现疑似重复或多版本涂装"
                  description="当前视图下的每套涂装都是独一无二的，没有需要清理的重复副本。"
                  actions={[
                    { label: '退出查重视图', primary: true, onClick: () => setDupMode(false) },
                  ]}
                />
              </div>
            ) : (
              <>
                <div className="fl-liv-group-bar">
                  <span>共发现 {duplicateGroups.length} 组疑似重复 · 优先保留「已上车 / 已上传」版本，其余建议移入本地备份库腾出游戏槽位</span>
                </div>
                {duplicateGroups.map((group, idx) => (
                  <div key={idx} className="fl-liv-dup-group">
                    <div className="fl-liv-dup-header">
                      <strong>
                        第 {idx + 1} 组 · {group[0].car_name || `车型 #${group[0].car_id}`}（{group.length} 套相似/多版本）
                      </strong>
                    </div>
                    <div
                      className="fl-liv-grid"
                      onClick={(e) => {
                        if (e.target === e.currentTarget && selectedKeys.length > 0) setSelectedKeys([])
                      }}
                    >
                      {group.map(renderCard)}
                    </div>
                  </div>
                ))}
              </>
            )
          ) : filteredItems.length === 0 ? (
            <div className="fl-liv-empty">
              {activeFilterCount > 0 || query.trim() ? (
                <EmptyStarterCard
                  icon={<Icon name="search" size={20} />}
                  kicker="NO MATCHES"
                  title="没有匹配的涂装"
                  description="试试更换关键词或清除筛选条件。"
                  actions={[
                    {
                      label: '重置筛选条件',
                      primary: true,
                      onClick: () => {
                        setQuery('')
                        resetAllFilters()
                      },
                    },
                  ]}
                />
              ) : activeFolder ? (
                <EmptyStarterCard
                  icon={<Icon name="folder" size={20} />}
                  kicker="EMPTY FOLDER"
                  title={`文件夹「${activeFolder.name}」还是空的`}
                  description="可以从全部涂装里直接把涂装卡片拖进此文件夹归类整理。"
                  actions={[
                    { label: '返回全部涂装', primary: true, onClick: () => exitFolder() },
                  ]}
                />
              ) : !account ? (
                <EmptyStarterCard
                  icon={
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                      <circle cx="12" cy="8.5" r="3.5" />
                      <path d="M5 19.5c1.4-3.3 4.1-5 7-5s5.6 1.7 7 5" />
                    </svg>
                  }
                  kicker={accountIssue ? 'SAVE UNAVAILABLE' : 'NO ACCOUNT'}
                  title={accountIssue ? '暂时无法访问游戏存档' : '尚未选择涂装库账号'}
                  description={accountIssue || '请先在上方选择本机游戏存档账号，或重新扫描检测 FH6 存档目录。'}
                  actions={[
                    {
                      label: '刷新扫描游戏涂装',
                      primary: true,
                      disabled: loading || manualRefreshing,
                      onClick: () => void loadAccountsAndFolders(),
                    },
                    { label: '前往设置', onClick: () => go('settings') },
                  ]}
                />
              ) : scope === 'archived' ? (
                <EmptyStarterCard
                  icon={
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M4 7.5h16v11a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-11Z" />
                      <path d="M3 4.5h18v3H3v-3Z" />
                      <path d="M9.5 12.5h5" />
                    </svg>
                  }
                  kicker="ARCHIVE VAULT"
                  title="本地备份库还是空的"
                  description="在游戏涂装卡片右键选择「归档备份」，或直接导入外部涂装包后就会保存在这里。"
                  actions={[
                    { label: '返回游戏涂装', primary: true, onClick: () => setScope('own_original') },
                    {
                      label: '导入涂装',
                      disabled: busy || !account || !backendReady,
                      onClick: () => importInputRef.current?.click(),
                    },
                  ]}
                  hint="提示：也可以直接把 .zip 涂装包拖进窗口导入。"
                />
              ) : (
                <EmptyStarterCard
                  icon={
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M3.5 14.5 5.4 9.1A2 2 0 0 1 7.3 7.8h9.4a2 2 0 0 1 1.9 1.3l1.9 5.4v3a1.2 1.2 0 0 1-1.2 1.2h-1.3a1.2 1.2 0 0 1-1.2-1.2v-.8H7.2v.8a1.2 1.2 0 0 1-1.2 1.2H4.7a1.2 1.2 0 0 1-1.2-1.2v-3Z" />
                      <circle cx="7.2" cy="14" r="1.1" fill="currentColor" stroke="none" />
                      <circle cx="16.8" cy="14" r="1.1" fill="currentColor" stroke="none" />
                    </svg>
                  }
                  kicker="READY TO CREATE"
                  title="涂装库还是空的"
                  description="还没有扫描到当前账号的原创整车涂装，可刷新扫描存档，或前往涂装编辑器开始创作。"
                  actions={(() => {
                    const acts: EmptyStarterAction[] = [
                      {
                        label: '刷新扫描游戏涂装',
                        primary: true,
                        disabled: manualRefreshing || loading || !account || !backendReady,
                        onClick: () => void handleManualRefresh(),
                      },
                    ]
                    if (canOpenLivery3D) {
                      acts.push({
                        label: '打开涂装编辑器',
                        onClick: () => go('livery3d'),
                      })
                    }
                    return acts
                  })()}
                  hint="提示：也可以点击右上角「导入涂装」或直接把 .zip 涂装包拖进窗口导入。"
                />
              )}
            </div>
          ) : groupByCar ? (
            <div className="fl-liv-car-groups">
              <div className="fl-liv-group-toolbar">
                <span>
                  已按车型分组 · 共 <strong>{carGroups.length}</strong> 款车型，{filteredItems.length} 套涂装
                </span>
                <div className="fl-liv-group-toolbar-acts">
                  <button
                    type="button"
                    className="fl-liv-icon-btn"
                    onClick={() => setCollapsedCarGroups({})}
                  >
                    全部展开
                  </button>
                  <button
                    type="button"
                    className="fl-liv-icon-btn"
                    onClick={() => {
                      const next: Record<string, boolean> = {}
                      for (const g of carGroups) next[g.key] = true
                      setCollapsedCarGroups(next)
                    }}
                  >
                    全部折叠
                  </button>
                </div>
              </div>
              {carGroups.map((group) => {
                const isCollapsed = Boolean(collapsedCarGroups[group.key])
                return (
                  <section key={group.key} className={`fl-liv-car-group${isCollapsed ? ' is-collapsed' : ''}`}>
                    <button
                      type="button"
                      className="fl-liv-car-group-head"
                      aria-expanded={!isCollapsed}
                      onClick={() =>
                        setCollapsedCarGroups((prev) => ({ ...prev, [group.key]: !prev[group.key] }))
                      }
                    >
                      <span className="fl-liv-car-group-title">
                        <span className="fl-liv-car-group-arrow" aria-hidden="true">▾</span>
                        <strong className="fl-liv-car-group-name" data-tooltip={group.carName}>{group.carName}</strong>
                        {group.make && <span className="fl-liv-car-group-make">{group.make}</span>}
                      </span>
                      <span className="fl-liv-car-group-count">{group.items.length} 套</span>
                    </button>
                    {!isCollapsed && (
                      <div
                        className="fl-liv-grid"
                        onClick={(e) => {
                          if (e.target === e.currentTarget && selectedKeys.length > 0) setSelectedKeys([])
                        }}
                      >
                        {group.items.map(renderCard)}
                      </div>
                    )}
                  </section>
                )
              })}
            </div>
          ) : (
            <>
              {sortBy === 'custom' && vaultHealth.vault_available && filteredItems.length > 1 && (
                <div className="fl-liv-reorder-hint">
                  <span>
                    自定义排序已启用：直接按住并拖动卡片即可自由调整顺序，顺序将自动保存至当前
                    {activeFolder ? `文件夹「${activeFolder.name}」` : '视图'}。
                  </span>
                  {Boolean((customOrders[customOrderScopeKey] || []).length) && (
                    <button
                      type="button"
                      className="btn-secondary btn-compact"
                      onClick={() => void handleResetCustomOrder()}
                    >
                      重置顺序
                    </button>
                  )}
                </div>
              )}
              <div
                className="fl-liv-grid"
                onClick={(e) => {
                  if (e.target === e.currentTarget && selectedKeys.length > 0) setSelectedKeys([])
                }}
              >
                {filteredItems.slice(0, renderLimit).map(renderCard)}
              </div>
              {renderLimit < filteredItems.length && (
                <div ref={gridTailRef} className="fl-vinyl-tail" aria-hidden="true" />
              )}
            </>
          )}
        </div>

        {/* Floating Batch Action Bar */}
        {selectedItems.length > 0 && !previewItem && (
          <div className="fl-liv-float-bar" role="region" aria-label="批量操作">
            <span style={{ fontSize: 12.5, fontWeight: 600 }}>已选 {selectedItems.length} 套</span>
            {selectedItems.length === 1 && selectedItems[0].own_original && (
              <>
                <button
                  type="button"
                  className="btn-primary"
                  disabled={busy}
                  data-tooltip={!canOpenLivery3D ? '需先在设置中启用「涂装编辑器」模块' : undefined}
                  onClick={() => void handleOpenIn3D(selectedItems[0])}
                >
                  在涂装编辑器中打开
                </button>
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={busy}
                  onClick={() => openTransplantFromItem(selectedItems[0])}
                >
                  移植到其他车
                </button>
                {selectedItems[0].in_game && !selectedItems[0].archived && (
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={busy || !canWriteGameSave}
                    data-tooltip={!canWriteGameSave ? writeBlockedReason : undefined}
                    onClick={() => {
                      if (!canWriteGameSave || busy) return
                      setRenameTarget({ account, item: selectedItems[0], name: selectedItems[0].name })
                    }}
                  >
                    重命名
                  </button>
                )}
              </>
            )}
            {selectedItems.some((i) => i.own_original) && (
              <button
                type="button"
                className="btn-secondary"
                disabled={busy}
                onClick={() => void handleBatchExportZip(selectedItems)}
              >
                {selectedItems.filter((i) => i.own_original).length > 1
                  ? `批量导出 (${selectedItems.filter((i) => i.own_original).length})`
                  : '导出分享包'}
              </button>
            )}
            {selectedItems.some((i) => i.own_original && i.in_game && !i.archived) && vaultHealth.vault_available && (
              <>
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={busy}
                  onClick={() => void handleArchive(selectedItems, false)}
                >
                  备份
                </button>
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={busy || !canWriteGameSave}
                  data-tooltip={!canWriteGameSave ? writeBlockedReason : undefined}
                  onClick={() => void handleArchive(selectedItems, true)}
                >
                  备份并移出游戏
                </button>
              </>
            )}
            {selectedItems.length === 1 && selectedItems[0].archived && !selectedItems[0].in_game && (() => {
              const occupied = isSlotOccupied(selectedItems[0])
              return (
                <button
                  type="button"
                  className="btn-primary"
                  disabled={busy || !canWriteGameSave || occupied}
                  data-tooltip={occupied ? SLOT_OCCUPIED_RESTORE_TIP : !canWriteGameSave ? writeBlockedReason : undefined}
                  onClick={() => void handleRestore(selectedItems[0])}
                >
                  恢复到游戏
                </button>
              )
            })()}
            {selectedItems.some((i) => i.in_game && !i.archived) && (
              <button
                type="button"
                className="btn-secondary fl-liv-danger-btn"
                disabled={busy || !canWriteGameSave}
                data-tooltip={!canWriteGameSave ? writeBlockedReason : undefined}
                onClick={() => {
                  if (!canWriteGameSave) {
                    notify(writeBlockedReason)
                    return
                  }
                  const targets = selectedItems.filter((i) => i.in_game && !i.archived)
                  if (targets.length) setDeleteConfirm({ account, items: targets })
                }}
              >
                清理游戏槽位
              </button>
            )}
            {visibleFolders.length > 0 && vaultHealth.vault_available && (
              <SelectMenu
                className="fl-select-compact"
                aria-label="批量归入自定义文件夹"
                value=""
                onValueChange={(fid) => {
                  if (!fid) return
                  void handleBatchFolders(selectedItems, fid, 'add')
                }}
              >
                <Choice value="">{selectedItems.length > 1 ? '批量归入文件夹…' : '归入文件夹…'}</Choice>
                {rootFolders.flatMap((f) => [
                  <Choice key={f.id} value={f.id}>
                    {f.name}
                  </Choice>,
                  ...(childFoldersByParent.get(f.id) || []).map((ch) => (
                    <Choice key={ch.id} value={ch.id}>
                      └ {ch.name}
                    </Choice>
                  )),
                ])}
              </SelectMenu>
            )}
            {activeFolder && vaultHealth.vault_available && (
              <button
                type="button"
                className="btn-secondary"
                disabled={busy}
                onClick={() => void handleBatchFolders(selectedItems, activeFolder.id, 'remove')}
              >
                移出文件夹
              </button>
            )}
            <button
              type="button"
              className="fl-liv-icon-btn"
              onClick={() => setSelectedKeys([])}
            >
              取消
            </button>
          </div>
        )}
      </section>

      {/* Advanced Filter Popover (Pure Filter Conditions Only) */}
      {filterPresence.mounted &&
        createPortal(
          <div
            ref={filterPopoverRef}
            className={`fl-liv-popover${editingPins ? ' is-edit-pins' : ''}${draggingPinId !== null && draggingPinSource === 'popover' ? ' is-pin-dragging' : ''}${filterPresence.exiting ? ' fl-pop-exiting' : ''}`}
            role="dialog"
            aria-label="条件筛选"
            style={{ top: filterPos.top, left: filterPos.left, width: filterPos.width }}
          >
            <div className="fl-liv-pop-section">
              <div className="fl-liv-pop-label">
                <span>状态筛选</span>
                {editingPins && <span className="fl-liv-pop-edit-tag">点选固定</span>}
              </div>
              <div className="fl-liv-pop-pills">
                {(
                  [
                    { id: 'applied', label: '已上车', tone: ' is-amber' },
                    { id: 'favorite', label: '★ 收藏', tone: ' is-amber' },
                    { id: 'safe_archive', label: '可收纳', tone: ' is-emerald' },
                    { id: 'trash', label: '待清理', tone: ' is-warn' },
                  ] as Array<{ id: LiveryPinId; label: string; tone: string }>
                ).map((entry) => {
                  const activeItem = isPinActive(entry.id)
                  const isPinned = pinnedSet.has(entry.id)
                  const maxDimmed = editingPins && !isPinned && pinnedControls.length >= MAX_PINNED
                  return (
                    <div
                      key={entry.id}
                      draggable
                      className={`fl-liv-pinnable-chip${entry.tone}${activeItem && !editingPins ? ' active' : ''}${isPinned ? ' is-pinned' : ''}${editingPins ? ' is-edit-mode' : ''}${maxDimmed ? ' is-max-dimmed' : ''}${draggingPinId === entry.id ? ' is-dragging' : ''}`}
                      onDragStart={(e) => startPinDrag(e, entry.id, 'popover')}
                      onDragEnd={endPinDrag}
                    >
                      <button
                        type="button"
                        className="fl-liv-pinnable-main"
                        aria-pressed={editingPins ? isPinned : activeItem}
                        onClick={() => {
                          if (editingPins) {
                            togglePinAssignment(entry.id)
                          } else {
                            togglePinControl(entry.id)
                          }
                        }}
                      >
                        {entry.label}
                      </button>
                      <button
                        type="button"
                        className={`fl-liv-pin-btn${isPinned ? ' is-pinned' : ''}${editingPins ? ' is-edit-badge' : ''}${maxDimmed ? ' is-max-dimmed' : ''}`}
                        draggable={false}
                        aria-label={isPinned ? `取消固定「${entry.label}」` : `固定「${entry.label}」到顶栏`}
                        data-tooltip={
                          isPinned
                            ? '已固定到顶栏（点击取消）'
                            : maxDimmed
                              ? '已达 3 项上限，请先移除一项'
                              : '固定到顶栏（或直接拖到顶栏）'
                        }
                        onClick={(e) => {
                          e.stopPropagation()
                          togglePinAssignment(entry.id)
                        }}
                      >
                        {editingPins ? (
                          <span className="fl-liv-pin-glyph" aria-hidden="true">{isPinned ? '✓' : '+'}</span>
                        ) : (
                          <svg width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                            <path
                              d="M5.5 2.5h5l-.6 3.6 2.1 2.2v1.2H8.7V14l-.7.8-.7-.8V9.5H4V8.3l2.1-2.2-.6-3.6Z"
                              fill={isPinned ? 'currentColor' : 'none'}
                              stroke="currentColor"
                              strokeWidth="1.4"
                              strokeLinejoin="round"
                            />
                          </svg>
                        )}
                      </button>
                    </div>
                  )
                })}
              </div>
            </div>

            <div className="fl-liv-pop-section">
              <div className="fl-liv-pop-label">分享与规格</div>
              <div className="fl-liv-pop-row">
                <div className="fl-liv-seg-mini" role="radiogroup" aria-label="分享状态筛选">
                  <button
                    type="button"
                    role="radio"
                    aria-checked={shareFilter === 'all'}
                    disabled={editingPins}
                    className={`fl-liv-seg-opt${shareFilter === 'all' && !editingPins ? ' active' : ''}`}
                    onClick={() => {
                      if (!editingPins) setShareFilter('all')
                    }}
                  >
                    全部
                  </button>
                  {(
                    [
                      ['shared', `已分享 (${filterStats.shared})`],
                      ['unshared', `未分享 (${filterStats.unshared})`],
                    ] as Array<['shared' | 'unshared', string]>
                  ).map(([val, lbl]) => {
                    const isPinned = pinnedSet.has(val)
                    const activeOpt = shareFilter === val
                    const maxDimmed = editingPins && !isPinned && pinnedControls.length >= MAX_PINNED
                    return (
                      <div
                        key={val}
                        draggable
                        className={`fl-liv-seg-cell${activeOpt && !editingPins ? ' active' : ''}${isPinned ? ' is-pinned' : ''}${editingPins ? ' is-edit-mode' : ''}${maxDimmed ? ' is-max-dimmed' : ''}${draggingPinId === val ? ' is-dragging' : ''}`}
                        onDragStart={(e) => startPinDrag(e, val, 'popover')}
                        onDragEnd={endPinDrag}
                      >
                        <button
                          type="button"
                          role={editingPins ? undefined : 'radio'}
                          aria-checked={editingPins ? undefined : activeOpt}
                          aria-pressed={editingPins ? isPinned : undefined}
                          className={`fl-liv-seg-opt${(editingPins ? isPinned : activeOpt) ? ' active' : ''}`}
                          onClick={() => {
                            if (editingPins) {
                              togglePinAssignment(val)
                            } else {
                              setShareFilter(val)
                            }
                          }}
                        >
                          {lbl}
                        </button>
                        <button
                          type="button"
                          className={`fl-liv-pin-btn is-seg${isPinned ? ' is-pinned' : ''}${editingPins ? ' is-edit-badge' : ''}${maxDimmed ? ' is-max-dimmed' : ''}`}
                          draggable={false}
                          aria-label={isPinned ? `取消固定「${val === 'shared' ? '已分享' : '未分享'}」` : `固定「${val === 'shared' ? '已分享' : '未分享'}」到顶栏`}
                          data-tooltip={
                            isPinned
                              ? '已固定到顶栏（点击取消）'
                              : maxDimmed
                                ? '已达 3 项上限，请先移除一项'
                                : '固定到顶栏（或直接拖到顶栏）'
                          }
                          onClick={(e) => {
                            e.stopPropagation()
                            togglePinAssignment(val)
                          }}
                        >
                          {editingPins ? (
                            <span className="fl-liv-pin-glyph" aria-hidden="true">{isPinned ? '✓' : '+'}</span>
                          ) : (
                            <svg width="10" height="10" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                              <path
                                d="M5.5 2.5h5l-.6 3.6 2.1 2.2v1.2H8.7V14l-.7.8-.7-.8V9.5H4V8.3l2.1-2.2-.6-3.6Z"
                                fill={isPinned ? 'currentColor' : 'none'}
                                stroke="currentColor"
                                strokeWidth="1.45"
                                strokeLinejoin="round"
                              />
                            </svg>
                          )}
                        </button>
                      </div>
                    )
                  })}
                </div>

                {(() => {
                  const isPinned = pinnedSet.has('ultra')
                  const maxDimmed = editingPins && !isPinned && pinnedControls.length >= MAX_PINNED
                  return (
                    <div
                      draggable
                      className={`fl-liv-pinnable-chip is-ultra${onlyUltra && !editingPins ? ' active' : ''}${isPinned ? ' is-pinned' : ''}${editingPins ? ' is-edit-mode' : ''}${maxDimmed ? ' is-max-dimmed' : ''}${draggingPinId === 'ultra' ? ' is-dragging' : ''}`}
                      onDragStart={(e) => startPinDrag(e, 'ultra', 'popover')}
                      onDragEnd={endPinDrag}
                    >
                      <button
                        type="button"
                        className="fl-liv-pinnable-main"
                        aria-pressed={editingPins ? isPinned : onlyUltra}
                        data-tooltip={editingPins ? undefined : '筛选任意车面突破原生层数上限的涂装'}
                        onClick={() => {
                          if (editingPins) {
                            togglePinAssignment('ultra')
                          } else {
                            togglePinControl('ultra')
                          }
                        }}
                      >
                        超限 30K (MAX){filterStats.ultra > 0 ? ` · ${filterStats.ultra}` : ''}
                      </button>
                      <button
                        type="button"
                        className={`fl-liv-pin-btn${isPinned ? ' is-pinned' : ''}${editingPins ? ' is-edit-badge' : ''}${maxDimmed ? ' is-max-dimmed' : ''}`}
                        draggable={false}
                        aria-label={isPinned ? '取消固定「MAX 30K」' : '固定「MAX 30K」到顶栏'}
                        data-tooltip={
                          isPinned
                            ? '已固定到顶栏（点击取消）'
                            : maxDimmed
                              ? '已达 3 项上限，请先移除一项'
                              : '固定到顶栏（或直接拖到顶栏）'
                        }
                        onClick={(e) => {
                          e.stopPropagation()
                          togglePinAssignment('ultra')
                        }}
                      >
                        {editingPins ? (
                          <span className="fl-liv-pin-glyph" aria-hidden="true">{isPinned ? '✓' : '+'}</span>
                        ) : (
                          <svg width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                            <path
                              d="M5.5 2.5h5l-.6 3.6 2.1 2.2v1.2H8.7V14l-.7.8-.7-.8V9.5H4V8.3l2.1-2.2-.6-3.6Z"
                              fill={isPinned ? 'currentColor' : 'none'}
                              stroke="currentColor"
                              strokeWidth="1.4"
                              strokeLinejoin="round"
                            />
                          </svg>
                        )}
                      </button>
                    </div>
                  )
                })()}
              </div>
            </div>

            {filterStats.makes.length > 0 && (
              <div className={`fl-liv-pop-section${editingPins ? ' is-edit-muted' : ''}`}>
                <div className="fl-liv-pop-label">
                  <span>按品牌筛选</span>
                  <span className="fl-liv-pop-hint">{filterStats.makes.length} 个品牌</span>
                </div>
                <div className="fl-liv-make-scroll">
                  <button
                    type="button"
                    className={`fl-liv-chip is-sm${!makeFilter ? ' active' : ''}`}
                    disabled={editingPins}
                    onClick={() => setMakeFilter('')}
                  >
                    全部品牌
                  </button>
                  {filterStats.makes.map(({ make, count }) => (
                    <button
                      key={make}
                      type="button"
                      className={`fl-liv-chip is-sm${makeFilter === make ? ' active' : ''}`}
                      disabled={editingPins}
                      onClick={() => setMakeFilter((cur) => (cur === make ? '' : make))}
                    >
                      <span>{make}</span>
                      <span className="fl-liv-chip-cnt">{count}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="fl-liv-pop-foot">
              <span className="fl-liv-pop-summary">
                {editingPins
                  ? <>点选或拖至顶栏固定 <strong>{pinnedControls.length}</strong> / {MAX_PINNED}</>
                  : <>命中 <strong>{filteredItems.length}</strong> / {scopeOrderedItems.length} 套</>}
              </span>
              <div className="fl-liv-pop-foot-acts">
                <button
                  type="button"
                  className={`fl-liv-pop-custom-btn${editingPins ? ' active' : ''}`}
                  onClick={() => {
                    setEditingPins((v) => !v)
                    clearFloatingTooltips()
                  }}
                >
                  {editingPins ? '完成自定义' : '自定义顶栏'}
                </button>
                <button
                  type="button"
                  className="btn-secondary btn-compact"
                  disabled={filterOnlyCount === 0}
                  onClick={resetFilterConditions}
                >
                  重置筛选
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}

      {/* View Popover (Sort + Mutually Exclusive Display Mode) */}
      {viewPresence.mounted &&
        createPortal(
          <div
            ref={viewPopoverRef}
            className={`fl-liv-popover fl-liv-view-popover${editingPins ? ' is-edit-pins' : ''}${draggingPinId !== null && draggingPinSource === 'popover' ? ' is-pin-dragging' : ''}${viewPresence.exiting ? ' fl-pop-exiting' : ''}`}
            role="dialog"
            aria-label="排序与展示视图"
            style={{ top: viewPos.top, left: viewPos.left, width: viewPos.width }}
          >
            <div className={`fl-liv-pop-section${editingPins ? ' is-edit-muted' : ''}`}>
              <div className="fl-liv-pop-label">
                <span>排序方式</span>
                <span className="fl-liv-pop-hint">{currentSortMeta.label}</span>
              </div>
              <div className="fl-liv-sort-grid" role="radiogroup" aria-label="排序方式">
                {LIVERY_SORT_OPTIONS.map((opt) => {
                  const selected = sortBy === opt.value
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      disabled={editingPins}
                      className={`fl-liv-sort-opt${selected ? ' active' : ''}`}
                      onClick={() => handleSortChange(opt.value)}
                    >
                      <span>{opt.label}</span>
                    </button>
                  )
                })}
              </div>
            </div>

            <div className="fl-liv-pop-section">
              <div className="fl-liv-pop-label">
                <span>展示模式</span>
                {editingPins && <span className="fl-liv-pop-edit-tag">点选固定</span>}
              </div>
              <div className="fl-liv-mode-list" role="radiogroup" aria-label="展示模式">
                <button
                  type="button"
                  role="radio"
                  aria-checked={!groupByCar && !dupMode}
                  disabled={editingPins}
                  className={`fl-liv-mode-row${!groupByCar && !dupMode && !editingPins ? ' active' : ''}`}
                  onClick={() => {
                    setGroupByCar(false)
                    setDupMode(false)
                  }}
                >
                  <span className="fl-liv-mode-row-lead">
                    <i className={`fl-liv-radio-dot${!groupByCar && !dupMode ? ' is-on' : ''}`} aria-hidden="true" />
                    <span>平铺网格</span>
                  </span>
                  <span className="fl-liv-mode-row-meta">默认</span>
                </button>

                {(() => {
                  const isPinned = pinnedSet.has('group_car')
                  const maxDimmed = editingPins && !isPinned && pinnedControls.length >= MAX_PINNED
                  return (
                    <div
                      draggable
                      className={`fl-liv-mode-row-wrap${(editingPins ? isPinned : groupByCar) ? ' active' : ''}${isPinned ? ' is-pinned' : ''}${editingPins ? ' is-edit-mode' : ''}${maxDimmed ? ' is-max-dimmed' : ''}${draggingPinId === 'group_car' ? ' is-dragging' : ''}`}
                      onDragStart={(e) => startPinDrag(e, 'group_car', 'popover')}
                      onDragEnd={endPinDrag}
                    >
                      <button
                        type="button"
                        role={editingPins ? undefined : 'radio'}
                        aria-checked={editingPins ? undefined : groupByCar}
                        aria-pressed={editingPins ? isPinned : undefined}
                        className="fl-liv-mode-row-main"
                        onClick={() => {
                          if (editingPins) {
                            togglePinAssignment('group_car')
                          } else {
                            setGroupByCar(true)
                            setDupMode(false)
                          }
                        }}
                      >
                        <span className="fl-liv-mode-row-lead">
                          <i className={`fl-liv-radio-dot${groupByCar ? ' is-on' : ''}`} aria-hidden="true" />
                          <span>按车型分组折叠</span>
                        </span>
                      </button>
                      <button
                        type="button"
                        className={`fl-liv-pin-btn${isPinned ? ' is-pinned' : ''}${editingPins ? ' is-edit-badge' : ''}${maxDimmed ? ' is-max-dimmed' : ''}`}
                        draggable={false}
                        aria-label={isPinned ? '取消固定「按车型分组」' : '固定「按车型分组」到顶栏'}
                        data-tooltip={
                          isPinned
                            ? '已固定到顶栏（点击取消）'
                            : maxDimmed
                              ? '已达 3 项上限，请先移除一项'
                              : '固定到顶栏（或直接拖到顶栏）'
                        }
                        onClick={(e) => {
                          e.stopPropagation()
                          togglePinAssignment('group_car')
                        }}
                      >
                        {editingPins ? (
                          <span className="fl-liv-pin-glyph" aria-hidden="true">{isPinned ? '✓' : '+'}</span>
                        ) : (
                          <svg width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                            <path
                              d="M5.5 2.5h5l-.6 3.6 2.1 2.2v1.2H8.7V14l-.7.8-.7-.8V9.5H4V8.3l2.1-2.2-.6-3.6Z"
                              fill={isPinned ? 'currentColor' : 'none'}
                              stroke="currentColor"
                              strokeWidth="1.4"
                              strokeLinejoin="round"
                            />
                          </svg>
                        )}
                      </button>
                    </div>
                  )
                })()}

                {(() => {
                  const isPinned = pinnedSet.has('dup')
                  const maxDimmed = editingPins && !isPinned && pinnedControls.length >= MAX_PINNED
                  return (
                    <div
                      draggable
                      className={`fl-liv-mode-row-wrap${(editingPins ? isPinned : dupMode) ? ' active' : ''}${isPinned ? ' is-pinned' : ''}${editingPins ? ' is-edit-mode' : ''}${maxDimmed ? ' is-max-dimmed' : ''}${draggingPinId === 'dup' ? ' is-dragging' : ''}`}
                      onDragStart={(e) => startPinDrag(e, 'dup', 'popover')}
                      onDragEnd={endPinDrag}
                    >
                      <button
                        type="button"
                        role={editingPins ? undefined : 'radio'}
                        aria-checked={editingPins ? undefined : dupMode}
                        aria-pressed={editingPins ? isPinned : undefined}
                        className="fl-liv-mode-row-main"
                        onClick={() => {
                          if (editingPins) {
                            togglePinAssignment('dup')
                          } else {
                            setDupMode(true)
                            setGroupByCar(false)
                          }
                        }}
                      >
                        <span className="fl-liv-mode-row-lead">
                          <i className={`fl-liv-radio-dot${dupMode ? ' is-on' : ''}`} aria-hidden="true" />
                          <span>按疑似重复聚组</span>
                        </span>
                        <span className="fl-liv-mode-row-meta">{duplicateGroups.length} 组</span>
                      </button>
                      <button
                        type="button"
                        className={`fl-liv-pin-btn${isPinned ? ' is-pinned' : ''}${editingPins ? ' is-edit-badge' : ''}${maxDimmed ? ' is-max-dimmed' : ''}`}
                        draggable={false}
                        aria-label={isPinned ? '取消固定「查重复」' : '固定「查重复」到顶栏'}
                        data-tooltip={
                          isPinned
                            ? '已固定到顶栏（点击取消）'
                            : maxDimmed
                              ? '已达 3 项上限，请先移除一项'
                              : '固定到顶栏（或直接拖到顶栏）'
                        }
                        onClick={(e) => {
                          e.stopPropagation()
                          togglePinAssignment('dup')
                        }}
                      >
                        {editingPins ? (
                          <span className="fl-liv-pin-glyph" aria-hidden="true">{isPinned ? '✓' : '+'}</span>
                        ) : (
                          <svg width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                            <path
                              d="M5.5 2.5h5l-.6 3.6 2.1 2.2v1.2H8.7V14l-.7.8-.7-.8V9.5H4V8.3l2.1-2.2-.6-3.6Z"
                              fill={isPinned ? 'currentColor' : 'none'}
                              stroke="currentColor"
                              strokeWidth="1.4"
                              strokeLinejoin="round"
                            />
                          </svg>
                        )}
                      </button>
                    </div>
                  )
                })()}
              </div>
            </div>

            <div className="fl-liv-pop-foot">
              <span className="fl-liv-pop-summary">
                {editingPins
                  ? <>点选或拖至顶栏固定 <strong>{pinnedControls.length}</strong> / {MAX_PINNED}</>
                  : <>可拖至顶栏固定 · <strong>{pinnedControls.length}</strong> / {MAX_PINNED}</>}
              </span>
              <button
                type="button"
                className={`fl-liv-pop-custom-btn${editingPins ? ' active' : ''}`}
                onClick={() => {
                  setEditingPins((v) => !v)
                  clearFloatingTooltips()
                }}
              >
                {editingPins ? '完成自定义' : '自定义顶栏'}
              </button>
            </div>
          </div>,
          document.body,
        )}

      {/* Pinned Toolbar Chip Context Menu */}
      {active && pinCtxMenu &&
        createPortal(
          (() => {
            const left = Math.max(8, Math.min(pinCtxMenu.x, window.innerWidth - 184))
            const top = Math.max(8, Math.min(pinCtxMenu.y, window.innerHeight - 104))
            const close = () => setPinCtxMenu(null)
            return (
              <>
                <div
                  className="fl-liv-pin-ctx-scrim"
                  onClick={close}
                  onContextMenu={(e) => {
                    e.preventDefault()
                    close()
                  }}
                />
                <div
                  className="fl-liv-pin-ctx-menu"
                  role="menu"
                  aria-label="固定项快捷菜单"
                  style={{ left, top }}
                >
                  <button
                    type="button"
                    role="menuitem"
                    className="fl-liv-pin-ctx-item"
                    onClick={() => {
                      unpinControl(pinCtxMenu.id)
                      close()
                    }}
                  >
                    从顶栏取消固定
                  </button>
                  {pinnedControls.length > 1 && (
                    <button
                      type="button"
                      role="menuitem"
                      className="fl-liv-pin-ctx-item is-muted"
                      onClick={() => {
                        clearFloatingTooltips()
                        updatePinnedControls(() => [])
                        close()
                      }}
                    >
                      清空全部固定项
                    </button>
                  )}
                </div>
              </>
            )
          })(),
          document.body,
        )}

      {/* Zoomable Detail & 11-Section Preview Modal */}
      {active && previewItem &&
        createPortal(
          <div className="fl-hard-alert-backdrop" onClick={() => setPreviewItem(null)}>
            <div
              ref={previewModalRef}
              className="fl-hard-alert-card fl-ed3d-modal-shell"
              style={{ width: 'min(760px, 92vw)', maxWidth: 760 }}
              role="dialog"
              aria-modal="true"
              aria-label="涂装详情预览"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="fl-ed3d-modal-head">
                <div style={{ minWidth: 0, flex: 1 }}>
                  <strong
                    style={{
                      display: 'block',
                      fontSize: 15,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                    data-tooltip={previewItem.name || 'Forza Livery'}
                  >
                    {previewItem.name || 'Forza Livery'}
                  </strong>
                  <div
                    style={{
                      fontSize: 12,
                      color: 'var(--text-2)',
                      marginTop: 2,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                    data-tooltip={`${previewItem.car_name || `车型 #${previewItem.car_id}`} · ${previewItem.total_layers} 层 · ${previewItem.own_original ? '本账号原创（可编辑）' : `只读（作者：${previewItem.creator || '未知'}）`}`}
                  >
                    {previewItem.car_name || `车型 #${previewItem.car_id}`} · {previewItem.total_layers} 层 ·{' '}
                    {previewItem.own_original ? '本账号原创（可编辑）' : `只读（作者：${previewItem.creator || '未知'}）`}
                    {previewItem.applied_on_car === true ? ' · 已上车' : ''}
                    {previewItem.is_shared ? ' · 已上传社区' : ''}
                  </div>
                </div>
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flex: 'none' }}>
                  {(() => {
                    const navItems = visibleList
                    const previewKey = itemKeyOf(previewItem)
                    const idx = navItems.findIndex((x) => itemKeyOf(x) === previewKey)
                    if (idx < 0 || navItems.length <= 1) return null
                    return (
                      <>
                        <button
                          type="button"
                          className="btn-secondary"
                          style={{ height: 28, minHeight: 28, padding: '0 10px', lineHeight: 1, fontSize: 12 }}
                          onClick={() => {
                            const prev = navItems[(idx - 1 + navItems.length) % navItems.length]
                            setPreviewZoom(1)
                            setPreviewPan({ x: 0, y: 0 })
                            setPreviewItem(prev)
                          }}
                        >
                          ← 上一套
                        </button>
                        <span className="fl-ed3d-mono" style={{ fontSize: 11, color: 'var(--text-3)' }}>
                          {idx + 1} / {navItems.length}
                        </span>
                        <button
                          type="button"
                          className="btn-secondary"
                          style={{ height: 28, minHeight: 28, padding: '0 10px', lineHeight: 1, fontSize: 12 }}
                          onClick={() => {
                            const next = navItems[(idx + 1) % navItems.length]
                            setPreviewZoom(1)
                            setPreviewPan({ x: 0, y: 0 })
                            setPreviewItem(next)
                          }}
                        >
                          下一套 →
                        </button>
                      </>
                    )
                  })()}
                  <button type="button" className="btn-secondary" onClick={() => setPreviewItem(null)}>
                    关闭
                  </button>
                </div>
              </div>

              <div className="fl-ed3d-modal-body">
                <div
                  ref={previewStageRef}
                  className="fl-zoom-stage"
                  style={{ height: 'clamp(220px, 44vh, 360px)', flex: 'none', cursor: previewZoom > 1 ? 'grab' : 'default' }}
                  onPointerDown={(e) => {
                    if (previewZoom <= 1) return
                    e.currentTarget.setPointerCapture(e.pointerId)
                    panDragRef.current = { x: e.clientX, y: e.clientY, px: previewPan.x, py: previewPan.y }
                  }}
                  onPointerMove={(e) => {
                    if (!panDragRef.current) return
                    setPreviewPan({
                      x: panDragRef.current.px + (e.clientX - panDragRef.current.x),
                      y: panDragRef.current.py + (e.clientY - panDragRef.current.y),
                    })
                  }}
                  onPointerUp={(e) => {
                    panDragRef.current = null
                    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                      e.currentTarget.releasePointerCapture(e.pointerId)
                    }
                  }}
                  onPointerCancel={(e) => {
                    panDragRef.current = null
                    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                      e.currentTarget.releasePointerCapture(e.pointerId)
                    }
                  }}
                  onLostPointerCapture={() => {
                    panDragRef.current = null
                  }}
                >
                  <div
                    style={{
                      width: '100%',
                      height: '100%',
                      transform: `translate(${previewPan.x}px, ${previewPan.y}px) scale(${previewZoom})`,
                      transformOrigin: 'center center',
                    }}
                  >
                    <LiveryThumb url={previewItem.thumb_url} alt={previewItem.name} />
                  </div>
                  <div className="fl-zoom-controls">
                    <span>{Math.round(previewZoom * 100)}%</span>
                    <button
                      type="button"
                      className="fl-liv-icon-btn"
                      style={{ color: '#fff', height: 20 }}
                      onClick={() => {
                        setPreviewZoom(1)
                        setPreviewPan({ x: 0, y: 0 })
                      }}
                    >
                      重置
                    </button>
                  </div>
                </div>

                {previewItem.section_counts && (
                  <div className="fl-liv-section-bars">
                    {Object.entries(previewItem.section_counts).map(([sec, cnt]) => (
                      <div key={sec} className="fl-liv-sec-bar-row">
                        <span>{SECTION_LABELS_ZH[sec] || sec}</span>
                        <span className="fl-ed3d-mono">{cnt} 层</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {previewItem.own_original && (
                <div className="fl-ed3d-modal-foot">
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={busy}
                    onClick={() => void handleExportZip(previewItem)}
                  >
                    导出分享包
                  </button>
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={busy}
                    onClick={() => {
                      if (busyCountRef.current > 0) return
                      const target = previewItem
                      setPreviewItem(null)
                      openTransplantFromItem(target)
                    }}
                  >
                    移植到其他车
                  </button>
                  <button
                    type="button"
                    className="btn-primary"
                    disabled={busy}
                    onClick={() => {
                      if (busyCountRef.current > 0) return
                      const target = previewItem
                      setPreviewItem(null)
                      void handleOpenIn3D(target)
                    }}
                  >
                    在涂装编辑器中打开
                  </button>
                </div>
              )}
            </div>
          </div>,
          document.body,
        )}

      {/* Batch Delete Confirmation with Applied-on-Car Guard */}
      {active && deleteConfirm &&
        createPortal(
          <div className="fl-hard-alert-backdrop" onClick={() => setDeleteConfirm(null)}>
            <div
              ref={deleteModalRef}
              className="fl-hard-alert-card fl-ed3d-modal-shell"
              role="alertdialog"
              aria-modal="true"
              aria-label="确认清理游戏涂装槽位"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="fl-ed3d-modal-head">
                <strong style={{ fontSize: 15 }}>确认从游戏存档清理 {deleteConfirm.items.length} 套涂装？</strong>
              </div>
              <div className="fl-ed3d-modal-body">
                {deleteConfirm.items.some((i) => i.applied_on_car === true) && (
                  <div className="fl-persistent-receipt is-warn">
                    <span className="fl-receipt-dot">!</span>
                    <div className="fl-receipt-body">
                      <strong>注意：选中项中包含当前正喷涂在实车上的涂装！</strong>
                      <span>如果这些是你的主力车涂装，建议先取消勾选或仅归档闲置旧版。</span>
                    </div>
                  </div>
                )}
                {deleteConfirm.items.some((i) => i.is_shared === true) && (
                  <div className="fl-persistent-receipt is-warn">
                    <span className="fl-receipt-dot">!</span>
                    <div className="fl-receipt-body">
                      <strong>注意：选中项中包含已上传至游戏社区的涂装！</strong>
                      <span>清理本地槽位后游戏「我的设计」将失去对应分享管理入口，建议优先保留或先备份进本地库。</span>
                    </div>
                  </div>
                )}
                {deleteConfirm.items.some((i) => Boolean(i.readonly_external || !i.own_original)) && (
                  <div className="fl-persistent-receipt is-warn">
                    <span className="fl-receipt-dot">!</span>
                    <div className="fl-receipt-body">
                      <strong>注意：选中项中包含社区下载的他人涂装！</strong>
                      <span>清理时不会为外部下载项创建本地备份，移除后无法从织形本地库恢复。</span>
                    </div>
                  </div>
                )}
                {!canWriteGameSave && (
                  <div style={{ fontSize: 12, color: 'var(--warn-ink, var(--warn))' }}>{writeBlockedReason}</div>
                )}
                <ul className="fl-hard-alert-list">
                  {deleteConfirm.items.map((it) => {
                    const isDownloaded = Boolean(it.readonly_external || !it.own_original)
                    return (
                      <li key={liveryItemKey(deleteConfirm.account, it)}>
                        {it.name}（{it.car_name || `#${it.car_id}`}）
                        {it.applied_on_car === true ? ' — 【已上车】' : ''}
                        {it.is_shared === true ? ' — 【已上传】' : ''}
                        {isDownloaded ? ' — 【社区下载 · 不备份】' : ''}
                      </li>
                    )
                  })}
                </ul>
              </div>
              <div className="fl-ed3d-modal-foot">
                <button type="button" className="btn-secondary" onClick={() => setDeleteConfirm(null)}>
                  取消
                </button>
                <button
                  type="button"
                  className="btn-primary fl-liv-danger-solid"
                  disabled={busy || !canWriteGameSave}
                  onClick={() => void handleConfirmDelete()}
                >
                  确认清理槽位
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}

      {/* New 3D Livery Draft Modal */}
      {active && newDraftOpen &&
        createPortal(
          <div className="fl-hard-alert-backdrop" onClick={() => setNewDraftOpen(false)}>
            <div
              ref={newDraftModalRef}
              className="fl-hard-alert-card fl-ed3d-modal-shell"
              style={{ width: 'min(480px, 90vw)' }}
              role="dialog"
              aria-modal="true"
              aria-label="新建整车涂装"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="fl-ed3d-modal-head">
                <strong style={{ fontSize: 15 }}>新建 3D 整车涂装</strong>
              </div>
              <div className="fl-ed3d-modal-body">
                <div className="fl-ed3d-field">
                  <label className="fl-ed3d-field-row">涂装名称</label>
                  <input
                    className="fl-liv-search"
                    style={{ width: '100%', flex: 'none' }}
                    value={newDraftName}
                    onChange={(e) => setNewDraftName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !busy && newDraftCar) {
                        e.preventDefault()
                        void handleCreateDraft()
                      }
                    }}
                  />
                </div>
                <div className="fl-ed3d-field">
                  <label className="fl-ed3d-field-row">选择车型</label>
                  <input
                    className="fl-liv-search"
                    style={{ width: '100%', flex: 'none', marginBottom: 6 }}
                    placeholder="搜索车名或编号，例如 Civic / Revuelto / GT-R…"
                    value={vehicleSearch}
                    onChange={(e) => setVehicleSearch(e.target.value)}
                  />
                  <div className="fl-liv-veh-list" role="listbox" aria-label="车型列表">
                    {vehicles
                      .filter((v) => !vehicleSearch.trim() || v.name.toLowerCase().includes(vehicleSearch.toLowerCase()) || String(v.ordinal).includes(vehicleSearch))
                      .slice(0, 150)
                      .map((v) => (
                        <button
                          key={v.ordinal}
                          type="button"
                          role="option"
                          aria-selected={newDraftCar === v.ordinal}
                          className={`fl-liv-veh-opt${newDraftCar === v.ordinal ? ' active' : ''}`}
                          onClick={() => setNewDraftCar(v.ordinal)}
                        >
                          <span>{v.name}</span>
                        </button>
                      ))}
                  </div>
                </div>
              </div>
              <div className="fl-ed3d-modal-foot">
                <button type="button" className="btn-secondary" onClick={() => setNewDraftOpen(false)}>
                  取消
                </button>
                <button type="button" className="btn-primary" disabled={busy || !newDraftCar} onClick={() => void handleCreateDraft()}>
                  进入涂装编辑器
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}

      {/* Rename Own Livery Modal */}
      {active && renameTarget &&
        createPortal(
          <div className="fl-hard-alert-backdrop" onClick={() => setRenameTarget(null)}>
            <div
              ref={renameModalRef}
              className="fl-hard-alert-card"
              style={{ width: 'min(400px, 88vw)' }}
              role="dialog"
              aria-modal="true"
              aria-label="重命名涂装"
              onClick={(e) => e.stopPropagation()}
            >
              <strong style={{ fontSize: 15 }}>重命名涂装</strong>
              <input
                className="fl-liv-search"
                style={{ width: '100%', flex: 'none' }}
                value={renameTarget.name}
                onChange={(e) => setRenameTarget({ ...renameTarget, name: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !busy && canWriteGameSave && renameTarget.name.trim()) {
                    e.preventDefault()
                    void handleConfirmRename()
                  }
                }}
              />
              {!canWriteGameSave && (
                <div style={{ fontSize: 12, color: 'var(--warn-ink, var(--warn))' }}>
                  {writeBlockedReason}
                </div>
              )}
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button type="button" className="btn-secondary" onClick={() => setRenameTarget(null)}>
                  取消
                </button>
                <button
                  type="button"
                  className="btn-primary"
                  disabled={busy || !canWriteGameSave || !renameTarget.name.trim()}
                  onClick={() => void handleConfirmRename()}
                >
                  确认改名
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}

      {/* Livery Card Right-Click Context Menu */}
      {active && cardCtxMenu &&
        createPortal(
          (() => {
            const it = cardCtxMenu.item
            const left = Math.max(8, Math.min(cardCtxMenu.x, window.innerWidth - 210))
            const top = Math.max(8, Math.min(cardCtxMenu.y, window.innerHeight - 360))
            const close = () => setCardCtxMenu(null)
            return (
              <>
                <div
                  className="fl-ed3d-ctx-scrim"
                  onClick={close}
                  onContextMenu={(e) => {
                    e.preventDefault()
                    close()
                  }}
                />
                <div
                  className="fl-ed3d-ctx-menu"
                  role="menu"
                  aria-label="涂装卡片快捷菜单"
                  style={{ left, top, maxHeight: 'calc(100vh - 24px)', overflowY: 'auto' }}
                >
                  {it.own_original && (
                    <>
                      <button
                        type="button"
                        role="menuitem"
                        disabled={busy}
                        onClick={() => {
                          if (busy) return
                          close()
                          void handleOpenIn3D(it)
                        }}
                      >
                        <span>在涂装编辑器中打开</span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        disabled={busy}
                        onClick={() => {
                          if (busy) return
                          close()
                          openTransplantFromItem(it)
                        }}
                      >
                        <span>移植到其他车</span>
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      close()
                      setPreviewZoom(1)
                      setPreviewPan({ x: 0, y: 0 })
                      setPreviewItem(it)
                    }}
                  >
                    <span>查看大图与 11 面分布</span>
                    <kbd>Space</kbd>
                  </button>
                  <div className="fl-ed3d-ctx-sep" />
                  <button
                    type="button"
                    role="menuitem"
                    disabled={!vaultHealth.vault_available}
                    data-tooltip={!vaultHealth.vault_available ? '本地备份库暂不可用（只读浏览模式）' : undefined}
                    onClick={() => {
                      if (!vaultHealth.vault_available) return
                      close()
                      void handleToggleMeta(it, { pinned: !it.pinned })
                    }}
                  >
                    <span>{it.pinned ? '取消置顶' : '置顶到最前'}</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    disabled={!vaultHealth.vault_available}
                    data-tooltip={!vaultHealth.vault_available ? '本地备份库暂不可用（只读浏览模式）' : undefined}
                    onClick={() => {
                      if (!vaultHealth.vault_available) return
                      close()
                      void handleToggleMeta(it, { favorite: !it.favorite })
                    }}
                  >
                    <span>{it.favorite ? '取消收藏' : '★ 标为收藏'}</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    disabled={!vaultHealth.vault_available}
                    data-tooltip={!vaultHealth.vault_available ? '本地备份库暂不可用（只读浏览模式）' : undefined}
                    onClick={() => {
                      if (!vaultHealth.vault_available) return
                      close()
                      void handleToggleMeta(it, {
                        triage: it.triage === 'trash_candidate' ? 'none' : 'trash_candidate',
                      })
                    }}
                  >
                    <span>{it.triage === 'trash_candidate' ? '取消待清理标记' : '标为待清理'}</span>
                  </button>
                  {activeFolder && vaultHealth.vault_available && (
                    <button
                      type="button"
                      role="menuitem"
                      disabled={busy}
                      onClick={() => {
                        if (busy) return
                        close()
                        void handleBatchFolders([it], activeFolder.id, 'remove')
                      }}
                    >
                      <span>移出文件夹</span>
                    </button>
                  )}
                  {vaultHealth.vault_available && visibleFolders.length > 0 && (() => {
                    const assigned = new Set(it.folder_ids || [])
                    const available: Array<{ id: string; label: string }> = []
                    for (const rf of rootFolders) {
                      if (!assigned.has(rf.id)) available.push({ id: rf.id, label: rf.name })
                      for (const ch of childFoldersByParent.get(rf.id) || []) {
                        if (!assigned.has(ch.id)) available.push({ id: ch.id, label: `└ ${ch.name}` })
                      }
                    }
                    if (!available.length) return null
                    return (
                      <>
                        <div className="fl-ed3d-ctx-sep" />
                        <span
                          style={{
                            display: 'block',
                            padding: '4px 10px 2px',
                            fontSize: 11,
                            color: 'var(--text-3)',
                            userSelect: 'none',
                          }}
                        >
                          归入文件夹
                        </span>
                        {available.slice(0, 10).map((f) => (
                          <button
                            key={f.id}
                            type="button"
                            role="menuitem"
                            disabled={busy}
                            onClick={() => {
                              if (busy) return
                              close()
                              void handleBatchFolders([it], f.id, 'add')
                            }}
                          >
                            <span>{f.label}</span>
                          </button>
                        ))}
                      </>
                    )
                  })()}
                  <div className="fl-ed3d-ctx-sep" />
                  {it.own_original && (
                    <>
                      {it.in_game && !it.archived && (
                        <button
                          type="button"
                          role="menuitem"
                          disabled={busy || !canWriteGameSave}
                          data-tooltip={!canWriteGameSave ? writeBlockedReason : undefined}
                          onClick={() => {
                            if (busy || !canWriteGameSave) return
                            close()
                            setRenameTarget({ account, item: it, name: it.name })
                          }}
                        >
                          <span>
                            {canWriteGameSave
                              ? '重命名'
                              : gameStatus.access === 'readonly'
                                ? gameStatus.running
                                  ? '重命名（需关闭游戏）'
                                  : '重命名（存档只读）'
                                : '重命名（待核实状态）'}
                          </span>
                        </button>
                      )}
                      <button
                        type="button"
                        role="menuitem"
                        disabled={busy}
                        onClick={() => {
                          if (busy) return
                          close()
                          void handleExportZip(it)
                        }}
                      >
                        <span>导出整车分享包 (ZIP)</span>
                      </button>
                    </>
                  )}
                  {it.own_original && it.in_game && !it.archived && vaultHealth.vault_available && (
                    <>
                      <button
                        type="button"
                        role="menuitem"
                        disabled={busy}
                        onClick={() => {
                          if (busy) return
                          close()
                          void handleArchive([it], false)
                        }}
                      >
                        <span>备份</span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        disabled={busy || !canWriteGameSave}
                        data-tooltip={!canWriteGameSave ? writeBlockedReason : undefined}
                        onClick={() => {
                          if (busy || !canWriteGameSave) return
                          close()
                          void handleArchive([it], true)
                        }}
                      >
                        <span>备份并移出游戏</span>
                      </button>
                    </>
                  )}
                  {it.archived && !it.in_game && (() => {
                    const occupied = isSlotOccupied(it)
                    return (
                      <button
                        type="button"
                        role="menuitem"
                        disabled={busy || !canWriteGameSave || occupied}
                        data-tooltip={occupied ? SLOT_OCCUPIED_RESTORE_TIP : !canWriteGameSave ? writeBlockedReason : undefined}
                        onClick={() => {
                          if (busy || !canWriteGameSave || occupied) return
                          close()
                          void handleRestore(it)
                        }}
                      >
                        <span>恢复到游戏</span>
                      </button>
                    )
                  })()}
                  {it.in_game && !it.archived && (
                    <>
                      <div className="fl-ed3d-ctx-sep" />
                      <button
                        type="button"
                        role="menuitem"
                        className="is-danger"
                        disabled={busy || !canWriteGameSave}
                        data-tooltip={!canWriteGameSave ? writeBlockedReason : undefined}
                        onClick={() => {
                          if (busy || !canWriteGameSave) return
                          close()
                          setDeleteConfirm({ account, items: [it] })
                        }}
                      >
                        <span>清理游戏槽位</span>
                      </button>
                    </>
                  )}
                </div>
              </>
            )
          })(),
          document.body,
        )}

      {/* New Custom Folder Modal (Supports 2-Level Subfolders) */}
      {active && newFolderOpen &&
        createPortal(
          <div className="fl-hard-alert-backdrop" onClick={() => { if (!busy) setNewFolderOpen(false) }}>
            <div
              ref={newFolderModalRef}
              className="fl-hard-alert-card"
              style={{ width: 'min(400px, 88vw)' }}
              role="dialog"
              aria-modal="true"
              aria-label="新建涂装分类文件夹"
              onClick={(e) => e.stopPropagation()}
            >
              <strong style={{ fontSize: 15 }}>
                {newFolderParentId
                  ? `在「${folderById.get(newFolderParentId)?.name || '目录'}」下新建子文件夹`
                  : '新建涂装分类文件夹'}
              </strong>
              <input
                className="fl-liv-search"
                style={{ width: '100%', flex: 'none' }}
                placeholder="例如：痛车成品 / 赛用涂装 / 角色系列"
                value={newFolderName}
                onChange={(e) => setNewFolderName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !busy && newFolderName.trim() && account) {
                    e.preventDefault()
                    void handleCreateFolder()
                  }
                }}
              />
              {rootFolders.length > 0 && (
                <div className="fl-ed3d-field">
                  <label className="fl-ed3d-field-row">上级目录（可选，最多支持两级）</label>
                  <SelectMenu
                    className="fl-select-compact"
                    aria-label="选择上级文件夹"
                    value={newFolderParentId}
                    onValueChange={setNewFolderParentId}
                  >
                    <Choice value="">作为一级根目录</Choice>
                    {rootFolders.map((rf) => (
                      <Choice key={rf.id} value={rf.id}>
                        放入「{rf.name}」下
                      </Choice>
                    ))}
                  </SelectMenu>
                </div>
              )}
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button type="button" className="btn-secondary" disabled={busy} onClick={() => setNewFolderOpen(false)}>
                  取消
                </button>
                <button
                  type="button"
                  className="btn-primary"
                  disabled={busy || !newFolderName.trim() || !account}
                  onClick={() => void handleCreateFolder()}
                >
                  创建
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}

      {/* Rename / Move Folder Modal */}
      {active && editFolderTarget &&
        createPortal(
          <div className="fl-hard-alert-backdrop" onClick={() => { if (!busy) setEditFolderTarget(null) }}>
            <div
              ref={editFolderModalRef}
              className="fl-hard-alert-card"
              style={{ width: 'min(400px, 88vw)' }}
              role="dialog"
              aria-modal="true"
              aria-label="编辑涂装文件夹"
              onClick={(e) => e.stopPropagation()}
            >
              <strong style={{ fontSize: 15 }}>编辑文件夹</strong>
              <input
                className="fl-liv-search"
                style={{ width: '100%', flex: 'none' }}
                value={editFolderTarget.name}
                onChange={(e) => setEditFolderTarget({ ...editFolderTarget, name: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !busy && editFolderTarget.name.trim() && account) {
                    e.preventDefault()
                    void handleSaveEditFolder()
                  }
                }}
              />
              {!(childFoldersByParent.get(editFolderTarget.id)?.length) && (
                <div className="fl-ed3d-field">
                  <label className="fl-ed3d-field-row">所属层级</label>
                  <SelectMenu
                    className="fl-select-compact"
                    aria-label="修改上级文件夹"
                    value={editFolderTarget.parentId}
                    onValueChange={(v) => setEditFolderTarget({ ...editFolderTarget, parentId: v })}
                  >
                    <Choice value="">提升为一级根目录</Choice>
                    {rootFolders
                      .filter((rf) => rf.id !== editFolderTarget.id)
                      .map((rf) => (
                        <Choice key={rf.id} value={rf.id}>
                          移至「{rf.name}」下
                        </Choice>
                      ))}
                  </SelectMenu>
                </div>
              )}
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button type="button" className="btn-secondary" disabled={busy} onClick={() => setEditFolderTarget(null)}>
                  取消
                </button>
                <button
                  type="button"
                  className="btn-primary"
                  disabled={busy || !editFolderTarget.name.trim() || !account}
                  onClick={() => void handleSaveEditFolder()}
                >
                  保存
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}

      <TransplantLiveryModal
        open={active && Boolean(transplantSource)}
        source={transplantSource}
        onClose={() => setTransplantSource(null)}
        onSuccess={(res) => {
          setTransplantSource(null)
          notifyExternalLibraryRefresh()
          void loadDrafts()
          if (pageAvailable('livery3d', settings)) {
            dispatchLivery3DTransfer({ kind: 'open_document', documentId: res.document_id })
            go('livery3d')
          } else {
            notify(
              `已为「${res.target_car_name}」生成移植草稿（迁入 ${res.copied_layers.toLocaleString()} 层），请先在「设置」中开启涂装编辑器或前往「工程与草稿」查看`,
            )
          }
        }}
      />
    </div>
  )
}
