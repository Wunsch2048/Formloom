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
import { LatticeLoader } from '../motion/MicroPrimitives'
import { pageAvailable, useApp } from '../store'
import type { Data } from '../types'
import { useModalFocus } from '../useModalFocus'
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
import './livery3d.css'

const LIVERY_REORDER_MIME = 'application/x-formloom-livery-reorder'

const LIVERY_DRAG_MIME = 'application/x-formloom-livery-slots'
const SLOT_OCCUPIED_RESTORE_TIP = '该槽位当前已被在线涂装占用，请先归档或移出在线槽位后再恢复'
type ScopeMode = LiveryView

function isSlotOccupied(item: LiveryLibraryItem): boolean {
  return (item as { slot_occupied?: boolean }).slot_occupied === true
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

function evictUnusedThumbCache() {
  if (liveryThumbCache.size <= LIVERY_THUMB_CACHE_MAX) return
  for (const [key, blobUrl] of liveryThumbCache) {
    if (liveryThumbCache.size <= LIVERY_THUMB_CACHE_MAX) break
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
      evictUnusedThumbCache()
      return blob
    })
    .catch((err) => {
      liveryThumbPending.delete(url)
      throw err
    })
  liveryThumbPending.set(url, promise)
  return promise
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
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisible(true)
          io.disconnect()
        }
      },
      { rootMargin: '240px' },
    )
    io.observe(el)
    return () => io.disconnect()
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
      onError={() => {
        if (url) liveryThumbCache.delete(url)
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

function writeLiverySnapshot(snap: Omit<LiveryLibrarySnapshot, 'v'> | null): void {
  try {
    if (!snap || !snap.account) {
      localStorage.removeItem(LIVERY_SNAP_KEY)
      return
    }
    localStorage.setItem(
      LIVERY_SNAP_KEY,
      JSON.stringify({
        v: 1,
        account: snap.account,
        accounts: snap.accounts,
        scope: snap.scope,
        items: snap.items.slice(0, 600),
        folders: snap.folders,
        customOrders: snap.customOrders,
      }),
    )
  } catch {
    // ignore storage quota errors
  }
}

export function LiveryLibrary() {
  const app = useApp()
  const { page, go, notify, settings } = app
  const active = page === 'liveries'
  const ultraMode = Boolean(app.settings?.ultraLayers)
  const initialSnap = useMemo(() => readLiverySnapshot(), [])

  const [accounts, setAccounts] = useState<LiveryAccountInfo[]>(() => initialSnap?.accounts ?? [])
  const accountsRef = useRef<LiveryAccountInfo[]>(initialSnap?.accounts ?? [])
  accountsRef.current = accounts
  const [account, setAccount] = useState(() => initialSnap?.account ?? '')
  const [gameStatus, setGameStatus] = useState<LiveryGameWriteStatus>({
    access: 'unknown',
    running: null,
    canWrite: null,
    detail: '正在核实游戏运行与存档可写状态…',
  })
  const [backendReady, setBackendReady] = useState(true)
  const [vaultHealth, setVaultHealth] = useState<LiveryVaultHealth>({ vault_available: true })
  const [teleOrdinal, setTeleOrdinal] = useState<number | null>(null)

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
  const [folders, setFolders] = useState<LiveryFolder[]>(() => initialSnap?.folders ?? [])
  const [shelfCollapsed, setShelfCollapsed] = useState(false)
  const [dragFolderTarget, setDragFolderTarget] = useState<string | null>(null)
  const [cardCtxMenu, setCardCtxMenu] = useState<{ x: number; y: number; item: LiveryLibraryItem } | null>(null)

  const [items, setItems] = useState<LiveryLibraryItem[]>(() => initialSnap?.items ?? [])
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
  const [dupMode, setDupMode] = useState(false)
  const [onlyCurrentCar, setOnlyCurrentCar] = useState(false)
  const [autoRefresh, setAutoRefresh] = useState(true)

  const [selectedKeys, setSelectedKeys] = useState<string[]>([])
  const [previewItem, setPreviewItem] = useState<LiveryLibraryItem | null>(null)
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
  const [folderDeleteConfirm, setFolderDeleteConfirm] = useState<{
    id: string
    name: string
    parentId?: string | null
    isChild?: boolean
  } | null>(null)
  const [dropOver, setDropOver] = useState(false)
  const [busy, setBusy] = useState(false)

  const previewModalRef = useRef<HTMLDivElement>(null)
  const previewStageRef = useRef<HTMLDivElement>(null)
  const deleteModalRef = useRef<HTMLDivElement>(null)
  const folderDeleteModalRef = useRef<HTMLDivElement>(null)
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
  const statusSeqRef = useRef(0)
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
  useModalFocus(folderDeleteModalRef, active && !!folderDeleteConfirm, () => setFolderDeleteConfirm(null))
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
    setFolderId('')
    setPreviewItem(null)
    setRenameTarget(null)
    setDeleteConfirm(null)
    setFolderDeleteConfirm(null)
    setNewFolderOpen(false)
    setEditFolderTarget(null)
    setCardCtxMenu(null)
  }, [account])

  useLayoutEffect(() => {
    if (!vaultHealth.vault_available) {
      setNewFolderOpen(false)
      setEditFolderTarget(null)
      setFolderId('')
      setScope((prev) => (prev === 'archived' ? 'own_original' : prev))
    }
  }, [vaultHealth.vault_available])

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
    void refreshGameStatus()
    try {
      const [accRes, healthRes] = await Promise.all([
        fetchLiveryAccounts(),
        fetchLiveryVaultHealth().catch(() => ({ vault_available: true })),
      ])
      setBackendReady(true)
      setVaultHealth(healthRes)
      const list = accRes.accounts || []
      setAccounts(list)
      const chosen = accRes.active || list[0]?.key || ''
      if (!chosen) writeLiverySnapshot(null)
      setAccount((prev) => (prev && list.some((a) => a.key === prev) ? prev : chosen))
    } catch (err: any) {
      if (err?.status === 404) {
        setBackendReady(false)
      }
    }
    void api<Data>('/vehicles/telemetry')
      .then((t) => {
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
  }, [])

  // Only account/scope/page state changes may update activeQueryKeyRef and bump epochs.
  useLayoutEffect(() => {
    if (prevAccountRef.current !== account) {
      prevAccountRef.current = account
      accountEpochRef.current += 1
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
          fetchLiveryFolders(reqAccount).catch(() => ({ folders: [] })),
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
        const nextFolders = folRes.folders || []
        const nextItems = livRes.items || []
        const nextCustomOrders = normalizeCustomOrdersMap(livRes.custom_orders)
        listCacheRef.current.set(reqKey, {
          items: nextItems,
          folders: nextFolders,
          customOrders: nextCustomOrders,
        })
        if (reqScope === 'own_original') {
          writeLiverySnapshot({
            account: reqAccount,
            accounts: accountsRef.current,
            scope: 'own_original',
            items: nextItems,
            folders: nextFolders,
            customOrders: nextCustomOrders,
          })
        }
        setItems(nextItems)
        committedCustomOrdersRef.current = nextCustomOrders
        latestCustomOrdersRef.current = nextCustomOrders
        setCustomOrders(nextCustomOrders)
        setPreviewItem((prev) => {
          if (!prev) return null
          const prevKey = liveryItemKey(reqAccount, prev)
          const exact = nextItems.find((x) => liveryItemKey(reqAccount, x) === prevKey)
          if (exact) return exact
          if (!prev.archived) {
            const byLiveSlot = nextItems.find((x) => !x.archived && x.slot === prev.slot)
            if (byLiveSlot) return byLiveSlot
          } else {
            const byArchivedRef = nextItems.find(
              (x) => Boolean(x.archived) && x.slot === prev.slot && (x.stamp || '') === (prev.stamp || ''),
            )
            if (byArchivedRef) return byArchivedRef
          }
          return prev
        })
        setFolders(nextFolders)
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
        setFolderId((cur) => (cur && !nextFolders.some((f) => f.id === cur) ? '' : cur))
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
        if (err?.status === 404) setBackendReady(false)
        else if (!silent) notify(err instanceof Error ? err.message : '读取涂装库失败')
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
    [account, backendReady, scope, notify],
  )
  loadLiveriesRef.current = loadLiveries

  useEffect(() => {
    if (!active) return
    void loadAccountsAndFolders()
    void loadDrafts()
  }, [active, loadAccountsAndFolders, loadDrafts])

  useEffect(() => {
    if (!active || !account || !backendReady) {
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
      if (selfDispatchingRefreshRef.current) return
      void loadDrafts()
      if (activeRef.current) {
        void loadLiveriesRef.current?.(true)
      }
    }
    window.addEventListener(LIVERY_LIBRARY_REFRESH_EVENT, onRefresh)
    return () => window.removeEventListener(LIVERY_LIBRARY_REFRESH_EVENT, onRefresh)
  }, [loadDrafts])

  // Non-overlapping 5-second silent hot-refresh polling while page is active and visible
  useEffect(() => {
    if (!active || !account || !backendReady) return
    let alive = true
    let timer: number | null = null
    const schedule = () => {
      if (!alive || !autoRefresh) return
      if (timer !== null) window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        timer = null
        void tick()
      }, 5000)
    }
    const tick = async () => {
      if (!alive || document.hidden) return
      try {
        await Promise.all([loadLiveries(true), refreshGameStatus()])
      } finally {
        schedule()
      }
    }
    schedule()
    const onWake = () => {
      if (!document.hidden) void tick()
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

  const rootFolders = useMemo(() => folders.filter((f) => !f.parent_id), [folders])
  const childFoldersByParent = useMemo(() => {
    const map = new Map<string, LiveryFolder[]>()
    for (const f of folders) {
      if (!f.parent_id) continue
      const arr = map.get(f.parent_id) || []
      arr.push(f)
      map.set(f.parent_id, arr)
    }
    return map
  }, [folders])
  const folderById = useMemo(() => new Map(folders.map((f) => [f.id, f])), [folders])
  const activeFolder = folderId ? folderById.get(folderId) || null : null
  const activeFolderParent = activeFolder?.parent_id ? folderById.get(activeFolder.parent_id) || null : null

  const folderItemsMap = useMemo(() => {
    const map = new Map<string, LiveryLibraryItem[]>()
    for (const f of folders) map.set(f.id, [])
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
  }, [folders, items, rootFolders, childFoldersByParent, itemKeyOf])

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
      if (q) {
        const hay = `${it.name} ${it.car_name || ''} ${it.car_make || ''} ${it.creator || ''} ${it.car_id}`.toLowerCase()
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
    deferredQuery,
  ])

  // Group duplicate / multi-revision liveries using pHash + same-car/layer-count clustering
  const duplicateGroups = useMemo(() => {
    if (!dupMode) return []
    const n = filteredItems.length
    const parent = Array.from({ length: n }, (_, i) => i)
    const find = (x: number): number => (parent[x] === x ? x : (parent[x] = find(parent[x])))
    const union = (a: number, b: number) => {
      const ra = find(a)
      const rb = find(b)
      if (ra !== rb) parent[ra] = rb
    }
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const a = filteredItems[i]
        const b = filteredItems[j]
        if (a.car_id !== b.car_id) continue
        const pDist = phashHamming(a.thumb_phash, b.thumb_phash)
        const sameLayer = a.total_layers > 0 && a.total_layers === b.total_layers
        const sameName = a.name.trim().toLowerCase() === b.name.trim().toLowerCase() && a.name.trim() !== 'Forza Livery'
        if (pDist <= 8 || sameLayer || sameName) {
          union(i, j)
        }
      }
    }
    const buckets = new Map<number, LiveryLibraryItem[]>()
    for (let i = 0; i < n; i++) {
      const r = find(i)
      const list = buckets.get(r) || []
      list.push(filteredItems[i])
      buckets.set(r, list)
    }
    return [...buckets.values()].filter((g) => g.length >= 2)
  }, [dupMode, filteredItems])

  const visibleList = useMemo(
    () => (dupMode ? duplicateGroups.flat() : filteredItems),
    [dupMode, duplicateGroups, filteredItems],
  )

  const selectedItems = useMemo(
    () => visibleList.filter((i) => selectedKeys.includes(itemKeyOf(i))),
    [visibleList, selectedKeys, itemKeyOf],
  )

  useEffect(() => {
    setSelectedKeys([])
    lastAnchorKeyRef.current = ''
  }, [scope, folderId, onlyApplied, onlySafeArchive, onlyFav, triageFilter, onlyCurrentCar, dupMode, deferredQuery])

  // Spacebar Lightbox + ArrowLeft / ArrowRight navigation + Escape to close menu / clear selection
  useEffect(() => {
    if (!active) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && cardCtxMenu) {
        setCardCtxMenu(null)
        return
      }
      const tag = (e.target as HTMLElement)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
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
        e.key === 'Escape' &&
        !deleteConfirm &&
        !folderDeleteConfirm &&
        !newDraftOpen &&
        !renameTarget &&
        !newFolderOpen &&
        !editFolderTarget &&
        selectedKeys.length > 0
      ) {
        setSelectedKeys([])
        return
      } else if (
        e.key === ' ' &&
        !deleteConfirm &&
        !folderDeleteConfirm &&
        !newDraftOpen &&
        !renameTarget &&
        !newFolderOpen &&
        !editFolderTarget
      ) {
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
    editFolderTarget,
    visibleList,
    folderDeleteConfirm,
    itemKeyOf,
    newDraftOpen,
    newFolderOpen,
    previewItem,
    renameTarget,
    selectedItems,
    selectedKeys.length,
  ])

  const handleBatchFolders = async (
    targets: LiveryLibraryItem[],
    targetFolderId: string,
    mode: 'add' | 'remove',
  ) => {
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
    e.preventDefault()
    e.stopPropagation()
    setDragFolderTarget(null)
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
    loadSeqRef.current += 1
    inFlightKeyRef.current = null
    pendingRefreshRef.current = false
    setLoading(false)
    patchCachedItems(reqAccount, reqEpoch, (x) => (liveryItemKey(reqAccount, x) === targetKey ? { ...x, ...patch } : x))
    try {
      await updateLiveryItemMeta(reqAccount, refOf(item), patch)
      notifyExternalLibraryRefresh()
    } catch {
      invalidateAccountCaches(reqAccount)
      if (isSameContext(reqAccount, reqEpoch)) {
        void loadLiveriesRef.current?.(true, { forceNew: true, expectedAccountEpoch: reqEpoch })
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

    loadSeqRef.current += 1
    inFlightKeyRef.current = null
    pendingRefreshRef.current = false
    latestCustomOrdersRef.current = nextMap
    setCustomOrders(nextMap)
    syncCachedCustomOrders(reqAccount, nextMap)

    const mutationKey = `${reqAccount}|${reqScopeKey}`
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
    }
  }

  const handleResetCustomOrder = async () => {
    if (!vaultHealth.vault_available || !account) return
    const reqAccount = account
    const reqEpoch = accountEpochRef.current
    const reqScopeKey = customOrderScopeKey
    const prevCustomOrders = latestCustomOrdersRef.current
    const nextMap = { ...prevCustomOrders, [reqScopeKey]: [] }

    loadSeqRef.current += 1
    inFlightKeyRef.current = null
    pendingRefreshRef.current = false
    latestCustomOrdersRef.current = nextMap
    setCustomOrders(nextMap)
    syncCachedCustomOrders(reqAccount, nextMap)

    const mutationKey = `${reqAccount}|${reqScopeKey}`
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
    }
  }

  const handleArchive = async (targets: LiveryLibraryItem[], releaseSlot: boolean) => {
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
    if (!deleteConfirm?.items.length) return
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
    beginBusy()
    try {
      await batchDeleteLiverySlots(
        reqAccount,
        snapshot.items.map((it) => refOf(it)),
      )
      notifyExternalLibraryRefresh()
      if (!isSameContext(reqAccount, reqEpoch)) {
        invalidateAccountCaches(reqAccount)
        return
      }
      notify(`已安全清理 ${snapshot.items.length} 个游戏涂装槽位`)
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
    if (busy || !canWriteGameSave || !renameTarget?.name.trim()) return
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
    if (busy || !newFolderName.trim() || !account) return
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

  const handleConfirmDeleteFolder = async () => {
    if (busy || !folderDeleteConfirm || !account) return
    const target = folderDeleteConfirm
    const reqAccount = account
    const reqEpoch = accountEpochRef.current
    beginBusy()
    try {
      await deleteLiveryFolder(reqAccount, target.id)
      notifyExternalLibraryRefresh()
      if (!isSameContext(reqAccount, reqEpoch)) {
        invalidateAccountCaches(reqAccount)
        return
      }
      if (folderId === target.id) setFolderId(target.parentId || '')
      setFolderDeleteConfirm(null)
      notify(`已删除${target.isChild ? '子' : ''}文件夹「${target.name}」`)
      invalidateAccountCaches(reqAccount)
      await loadLiveriesRef.current?.(true, { forceNew: true, expectedAccountEpoch: reqEpoch })
    } catch (err) {
      if (isSameContext(reqAccount, reqEpoch)) {
        notify(err instanceof Error ? err.message : String(err))
      }
    } finally {
      endBusy()
    }
  }

  const handleSaveEditFolder = async () => {
    if (busy || !editFolderTarget?.name.trim() || !account) return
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
    if (!item.own_original) {
      notify('仅支持导出本账号原创涂装分享包')
      return
    }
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
    }
  }

  const handleBatchExportZip = async (targets: LiveryLibraryItem[]) => {
    if (busy) return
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
    if (!files?.length || !account) return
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
    try {
      let okCount = 0
      if (rawLivery && rawHeader) {
        const [clBuf, hdBuf] = await Promise.all([rawLivery.arrayBuffer(), rawHeader.arrayBuffer()])
        await importLiveryPack(reqAccount, {
          c_livery_base64: fileToBase64(new Uint8Array(clBuf)),
          header_base64: fileToBase64(new Uint8Array(hdBuf)),
          mode,
          allow_ultra_layers: ultraMode,
        })
        okCount++
      } else if (rawLivery && !rawHeader) {
        notify('已跳过缺少配对 header 的 C_livery 原件，仅导入同批 .zip 涂装包')
      }
      for (const zf of zipFiles) {
        const buf = new Uint8Array(await zf.arrayBuffer())
        await importLiveryPack(reqAccount, {
          zip_base64: fileToBase64(buf),
          mode,
          allow_ultra_layers: ultraMode,
        })
        okCount++
      }
      if (okCount) {
        await loadDrafts()
        notifyExternalLibraryRefresh()
        if (!isSameContext(reqAccount, reqEpoch)) {
          invalidateAccountCaches(reqAccount)
          return
        }
        notify(
          mode === 'archive'
            ? `已导入 ${okCount} 份整车涂装包至本地备份库`
            : `已将 ${okCount} 份整车涂装包导入为 3D 涂装草稿`,
        )
        invalidateAccountCaches(reqAccount)
        await loadLiveriesRef.current?.(true, { forceNew: true, expectedAccountEpoch: reqEpoch })
      }
    } catch (err) {
      if (isSameContext(reqAccount, reqEpoch)) {
        notify(err instanceof Error ? err.message : '导入整车包失败')
      }
    } finally {
      endBusy()
    }
  }

  const handleCreateDraft = async () => {
    if (busy) return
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
    const canReorder = sortBy === 'custom' && !dupMode && vaultHealth.vault_available
    return (
      <article
        key={key}
        className={`fl-liv-card${isSel ? ' selected' : ''}${item.pinned ? ' is-pinned' : ''}${dragReorderKey === orderKey ? ' is-dragging' : ''}${dragOverKey === orderKey ? ' is-drag-over' : ''}`}
        draggable={vaultHealth.vault_available && (folders.length > 0 || canReorder)}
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
              <span className="fl-liv-badge is-pinned" data-tooltip="已置顶显示在涂装库最前">
                置顶
              </span>
            )}
            {item.archived && !item.in_game && (
              <span className="fl-liv-badge is-archived" data-tooltip="仅存于本地备份库的备份版本">
                本地备份
              </span>
            )}
            {item.applied_on_car === true && (
              <span className="fl-liv-badge is-applied" data-tooltip="当前正喷涂在车库实车上">
                已上车
              </span>
            )}
            {item.is_shared && (
              <span className="fl-liv-badge is-shared" data-tooltip="已上传至游戏社区（清理槽位时请注意保留）">
                已上传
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
            className="fl-liv-card-actions"
            onClick={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', gap: 2 }}>
              <button
                type="button"
                className={`fl-liv-icon-btn${item.pinned ? ' is-pin' : ''}`}
                aria-label={item.pinned ? '取消置顶' : '置顶'}
                data-tooltip={item.pinned ? '取消置顶' : '置顶到最前'}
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
                data-tooltip={item.favorite ? '取消收藏' : '收藏'}
                onClick={() => void handleToggleMeta(item, { favorite: !item.favorite })}
              >
                {item.favorite ? '★' : '☆'}
              </button>
              <button
                type="button"
                className={`fl-liv-icon-btn${item.triage === 'trash_candidate' ? ' is-trash' : ''}`}
                data-tooltip={item.triage === 'trash_candidate' ? '取消待清理标记' : '标为待清理'}
                onClick={() =>
                  void handleToggleMeta(item, {
                    triage: item.triage === 'trash_candidate' ? 'none' : 'trash_candidate',
                  })
                }
              >
                清理
              </button>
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
                style={{ color: 'var(--accent)', fontWeight: 600 }}
                disabled={busy}
                data-tooltip={!canOpenLivery3D ? '需先在设置中启用「涂装编辑器」模块' : undefined}
                onClick={() => void handleOpenIn3D(item)}
              >
                3D 编辑
              </button>
            ) : (
              <span style={{ fontSize: 11, color: 'var(--text-3)' }}>
                {item.creator || '社区作者'}
              </span>
            )}
          </div>
        </div>
      </article>
    )
  }

  return (
    <div
      className={`fl-liv-shell${dropOver ? ' fl-file-over' : ''}`}
      data-drop-label="拖放整车涂装包（.zip / C_livery）导入涂装库"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault()
          setDropOver(true)
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setDropOver(false)
      }}
      onDrop={(e) => {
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
              data-tooltip="前往「工程与草稿 → 整车涂装草稿」继续编辑或管理未发布草稿"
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
                          setFolderId('')
                          setScope(prevNonFolderScopeRef.current)
                        } else {
                          setScope('all')
                          setFolderId(f.id)
                        }
                      }}
                    >
                      <span>{f.name}</span>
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
                        onClick={() => {
                          setFolderDeleteConfirm({ id: f.id, name: f.name, isChild: false })
                        }}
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
                              setFolderId('')
                              setScope(prevNonFolderScopeRef.current)
                            } else {
                              setScope('all')
                              setFolderId(ch.id)
                            }
                          }}
                        >
                          <span>└ {ch.name}</span>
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
                            onClick={() => {
                              setFolderDeleteConfirm({ id: ch.id, name: ch.name, parentId: f.id, isChild: true })
                            }}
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
        <div className="fl-liv-toolbar">
          <input
            type="search"
            className="fl-liv-search"
            placeholder="搜索涂装名、车型、品牌或作者…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <SelectMenu
            className="fl-select-compact"
            aria-label="排序方式"
            value={sortBy}
            onValueChange={(v) => {
              const next = v as LiverySort
              setSortBy(next)
              try {
                localStorage.setItem('liveryLibrary.sortBy', next)
              } catch {}
            }}
          >
            <Choice value="updated">排序：更新时间</Choice>
            <Choice value="in_game">排序：游戏内排位</Choice>
            <Choice value="custom">排序：自定义</Choice>
            <Choice value="layers">排序：层数</Choice>
            <Choice value="car">排序：车型</Choice>
            <Choice value="name">排序：名称</Choice>
          </SelectMenu>

          <button
            type="button"
            className={`fl-liv-chip is-amber${onlyApplied ? ' active' : ''}`}
            onClick={() => {
              const next = !onlyApplied
              setOnlyApplied(next)
              if (next) setOnlySafeArchive(false)
            }}
            data-tooltip="仅查看当前正喷在实车上的涂装"
          >
            已上车
          </button>
          <button
            type="button"
            className={`fl-liv-chip is-emerald${onlySafeArchive ? ' active' : ''}`}
            onClick={() => {
              const next = !onlySafeArchive
              setOnlySafeArchive(next)
              if (next) {
                setOnlyApplied(false)
                setOnlyFav(false)
              }
            }}
            data-tooltip="一键筛出未上车、未上传社区且未收藏的闲置原创涂装，可放心批量备份并移出游戏腾出槽位"
          >
            可收纳
          </button>
          <button
            type="button"
            className={`fl-liv-chip${onlyFav ? ' active' : ''}`}
            onClick={() => {
              const next = !onlyFav
              setOnlyFav(next)
              if (next) setOnlySafeArchive(false)
            }}
          >
            ★ 收藏
          </button>
          <button
            type="button"
            className={`fl-liv-chip is-warn${triageFilter === 'trash_candidate' ? ' active' : ''}`}
            onClick={() => setTriageFilter((t) => (t === 'trash_candidate' ? 'none' : 'trash_candidate'))}
          >
            待清理
          </button>
          <button
            type="button"
            className={`fl-liv-chip${dupMode ? ' active' : ''}`}
            onClick={() => setDupMode((v) => !v)}
            data-tooltip="按同车型 + 封面感知哈希 / 同层数聚组疑似重复与多版本"
          >
            {dupMode ? `查重复 (${duplicateGroups.length})` : '查重复'}
          </button>
          {udpCarOrdinal && (
            <button
              type="button"
              className={`fl-liv-chip${onlyCurrentCar ? ' active' : ''}`}
              onClick={() => setOnlyCurrentCar((v) => !v)}
              data-tooltip="联动当前驾驶/工程车型"
            >
              当前座驾
            </button>
          )}
          <button
            type="button"
            className={`fl-liv-chip${autoRefresh ? ' active' : ''}`}
            onClick={() => setAutoRefresh((v) => !v)}
            data-tooltip="后台 3.5 秒无感监听存档变动"
          >
            热刷新
          </button>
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
            data-tooltip="选择整车涂装包（.zip）或原件 C_livery + header（也可直接拖入窗口）"
            onClick={() => importInputRef.current?.click()}
          >
            导入涂装
          </button>
          <button
            type="button"
            className="btn-secondary"
            onClick={() => {
              void refreshGameStatus()
              void loadLiveries(items.length > 0, { forceNew: true })
            }}
          >
            刷新
          </button>
        </div>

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
                        onClick={() => {
                          setFolderId('')
                          if (scope === 'all') setScope(prevNonFolderScopeRef.current)
                        }}
                      >
                        全部涂装
                      </button>
                      {activeFolderParent && (
                        <>
                          <span className="fl-liv-crumb-sep">/</span>
                          <button type="button" className="fl-liv-crumb-btn" onClick={() => setFolderId(activeFolderParent.id)}>
                            {activeFolderParent.name}
                          </button>
                        </>
                      )}
                      <span className="fl-liv-crumb-sep">/</span>
                      <strong>{activeFolder.name}</strong>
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
                          setScope('all')
                          setFolderId(f.id)
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault()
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
            </div>
          )}
          {!backendReady ? (
            <div className="fl-liv-empty">
              <strong>涂装库后端服务正在接入中</strong>
              <span>当前引擎尚未启用涂装库服务；你可以先前往「工程与草稿」管理本地 3D 涂装草稿。</span>
              {canOpenProjects && (
                <button
                  type="button"
                  className="btn-primary"
                  onClick={() => {
                    if (!pageAvailable('projects', settings)) {
                      notify('请先在设置中启用「工程列表」模块')
                      return
                    }
                    openProjectsTab('liveries')
                    go('projects')
                  }}
                >
                  前往整车涂装草稿
                </button>
              )}
            </div>
          ) : loading && items.length === 0 ? (
            <div className="fl-liv-empty">
              <LatticeLoader label="正在扫描 FH6 存档涂装库…" size={20} showTimer />
            </div>
          ) : dupMode ? (
            duplicateGroups.length === 0 ? (
              <div className="fl-liv-empty">
                <strong>未发现疑似重复或同车多版本涂装</strong>
                <span>当前筛选下每套涂装都是独一无二的~</span>
              </div>
            ) : (
              duplicateGroups.map((group, idx) => (
                <div key={idx} className="fl-liv-dup-group">
                  <div className="fl-liv-dup-header">
                    <strong>
                      第 {idx + 1} 组 · {group[0].car_name || `车型 #${group[0].car_id}`}（{group.length} 套相似/多版本）
                    </strong>
                    <span>优先保留「已上车 / 已上传」版本，其余多余副本建议先移入本地备份库腾出游戏槽位</span>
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
              ))
            )
          ) : filteredItems.length === 0 ? (
            <div className="fl-liv-empty">
              <strong>当前筛选下没有匹配的涂装</strong>
              <span>试试清空关键字或切换左侧视图。</span>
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
                {filteredItems.map(renderCard)}
              </div>
            </>
          )}
        </div>

        {/* Floating Batch Action Bar */}
        {selectedItems.length > 0 && (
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
            {folders.length > 0 && vaultHealth.vault_available && (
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

      {/* Zoomable Detail & 11-Section Preview Modal */}
      {active && previewItem &&
        createPortal(
          <div className="fl-hard-alert-backdrop" onClick={() => setPreviewItem(null)}>
            <div
              ref={previewModalRef}
              className="fl-hard-alert-card"
              style={{ width: 'min(760px, 92vw)', maxWidth: 760 }}
              role="dialog"
              aria-modal="true"
              aria-label="涂装详情预览"
              onClick={(e) => e.stopPropagation()}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
                <div>
                  <strong style={{ fontSize: 15 }}>{previewItem.name || 'Forza Livery'}</strong>
                  <div style={{ fontSize: 12, color: 'var(--text-2)', marginTop: 2 }}>
                    {previewItem.car_name || `车型 #${previewItem.car_id}`} · {previewItem.total_layers} 层 ·{' '}
                    {previewItem.own_original ? '本账号原创（可编辑）' : `只读（作者：${previewItem.creator || '未知'}）`}
                    {previewItem.applied_on_car === true ? ' · 已上车' : ''}
                    {previewItem.is_shared ? ' · 已上传社区' : ''}
                  </div>
                </div>
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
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

              <div
                ref={previewStageRef}
                className="fl-zoom-stage"
                style={{ height: 360, cursor: previewZoom > 1 ? 'grab' : 'default' }}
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
                onPointerUp={() => {
                  panDragRef.current = null
                }}
                onPointerCancel={() => {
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

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 6 }}>
                {previewItem.own_original && (
                  <>
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={() => void handleExportZip(previewItem)}
                    >
                      导出分享包
                    </button>
                    <button
                      type="button"
                      className="btn-primary"
                      onClick={() => {
                        setPreviewItem(null)
                        void handleOpenIn3D(previewItem)
                      }}
                    >
                      在涂装编辑器中打开
                    </button>
                  </>
                )}
              </div>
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
              className="fl-hard-alert-card"
              role="alertdialog"
              aria-modal="true"
              aria-label="确认清理游戏涂装槽位"
              onClick={(e) => e.stopPropagation()}
            >
              <strong style={{ fontSize: 15 }}>确认从游戏存档清理 {deleteConfirm.items.length} 套涂装？</strong>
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
              {!canWriteGameSave && (
                <div style={{ fontSize: 12, color: 'var(--warn, #f59e0b)' }}>{writeBlockedReason}</div>
              )}
              <ul className="fl-hard-alert-list">
                {deleteConfirm.items.map((it) => (
                  <li key={liveryItemKey(deleteConfirm.account, it)}>
                    {it.name}（{it.car_name || `#${it.car_id}`}）
                    {it.applied_on_car === true ? ' — 【当前正喷在车上】' : ''}
                    {it.is_shared === true ? ' — 【已上传社区】' : ''}
                  </li>
                ))}
              </ul>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button type="button" className="btn-secondary" onClick={() => setDeleteConfirm(null)}>
                  取消
                </button>
                <button
                  type="button"
                  className="btn-primary"
                  style={{ background: '#dc2626', borderColor: '#dc2626' }}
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
              className="fl-hard-alert-card"
              style={{ width: 'min(480px, 90vw)' }}
              role="dialog"
              aria-modal="true"
              aria-label="新建整车涂装"
              onClick={(e) => e.stopPropagation()}
            >
              <strong style={{ fontSize: 15 }}>新建 3D 整车涂装</strong>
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
                <label className="fl-ed3d-field-row">选择车型（支持搜索名称或编号）</label>
                <input
                  className="fl-liv-search"
                  style={{ width: '100%', flex: 'none', marginBottom: 6 }}
                  placeholder="搜车型，例如 Civic / Revuelto / GT-R…"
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
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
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
                <div style={{ fontSize: 12, color: 'var(--warn, #f59e0b)' }}>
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
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        close()
                        void handleOpenIn3D(it)
                      }}
                    >
                      <span>在涂装编辑器中打开</span>
                    </button>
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
                    onClick={() => {
                      close()
                      void handleToggleMeta(it, { pinned: !it.pinned })
                    }}
                  >
                    <span>{it.pinned ? '取消置顶' : '置顶到最前'}</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      close()
                      void handleToggleMeta(it, { favorite: !it.favorite })
                    }}
                  >
                    <span>{it.favorite ? '取消收藏' : '★ 标为收藏'}</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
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
                      onClick={() => {
                        close()
                        void handleBatchFolders([it], activeFolder.id, 'remove')
                      }}
                    >
                      <span>移出文件夹</span>
                    </button>
                  )}
                  {vaultHealth.vault_available && folders.length > 0 && (() => {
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
                            onClick={() => {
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
                        onClick={() => {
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
                        onClick={() => {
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

      {/* Delete Custom Folder Confirmation Modal */}
      {active && folderDeleteConfirm &&
        createPortal(
          <div className="fl-hard-alert-backdrop" onClick={() => setFolderDeleteConfirm(null)}>
            <div
              ref={folderDeleteModalRef}
              className="fl-hard-alert-card"
              role="alertdialog"
              aria-modal="true"
              aria-label="确认删除涂装文件夹"
              onClick={(e) => e.stopPropagation()}
            >
              <strong style={{ fontSize: 15 }}>
                确认删除{folderDeleteConfirm.isChild ? '子' : ''}文件夹「{folderDeleteConfirm.name}」？
              </strong>
              <p style={{ margin: 0, fontSize: 12.5, color: 'var(--text-2)', lineHeight: 1.55 }}>
                仅移除该分类文件夹，不会删除文件夹内的任何涂装或存档槽位。
              </p>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button type="button" className="btn-secondary" onClick={() => setFolderDeleteConfirm(null)}>
                  取消
                </button>
                <button
                  type="button"
                  className="btn-primary fl-liv-danger-solid"
                  disabled={busy}
                  onClick={() => void handleConfirmDeleteFolder()}
                >
                  确认删除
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
    </div>
  )
}
