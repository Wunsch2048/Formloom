import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { api, fileToBase64, pickVinylImportSource } from './api'
import { faces, useArtImageStatus } from './artTools'
import { Choice, Info, SelectMenu } from './controls'
import { FolderFloat, LatticeLoader, MorphHeight, SmoothCollapse, usePresence } from './motion/MicroPrimitives'
import { pageAvailable, resolveWorkspaceMode, useApp } from './store'
import type { Data, Side } from './types'
import { Icon, Seg } from './ui'
import { useModalFocus } from './useModalFocus'
import { useToolbarFlip } from './useToolbarFlip'
import { dispatchLivery3DTransfer, openProjectsTab } from './livery3d'
import {
  favoriteStickerKey,
  upsertFavoriteStickers,
  useFavoriteStickers,
  type FavoriteStickerInput,
} from './favoriteAssets'
import {
  consumeUnverifiedExitDeletes,
  isUncertainDeleteError,
  PartialDeleteError,
  scheduleUndoableDelete,
  isPendingDelete,
  subscribePendingDeletes,
} from './undoDelete'
import { EmptyStarterCard, type EmptyStarterAction } from './EmptyStarterCard'
import './markLibrary.css'

function clearMarkTooltips(): void {
  window.dispatchEvent(new CustomEvent('formloom:clear-tooltip'))
}

function dispatchTelemetryDirty(): void {
  window.dispatchEvent(new Event('formloom:telemetry-dirty'))
}

const VINYL_DRAG_MIME = 'application/x-formloom-vinyl-slots'
const TOOLBAR_PIN_MIME = 'application/x-formloom-mark-pin'
const PINNED_CONTROLS_KEY = 'formloom.markLibrary.pinnedControls.v1'
const MAX_PINNED = 3

type MarkPinId =
  | 'fav'
  | 'trash'
  | 'size_light'
  | 'size_mid'
  | 'size_portrait'
  | 'dup'
  | 'folders'

const VALID_MARK_PINS: readonly MarkPinId[] = [
  'fav',
  'trash',
  'size_light',
  'size_mid',
  'size_portrait',
  'dup',
  'folders',
]

function readPinnedControls(): MarkPinId[] {
  try {
    const raw = localStorage.getItem(PINNED_CONTROLS_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const seen = new Set<MarkPinId>()
    const out: MarkPinId[] = []
    for (const item of parsed) {
      if (typeof item === 'string' && (VALID_MARK_PINS as readonly string[]).includes(item)) {
        const id = item as MarkPinId
        if (!seen.has(id)) {
          seen.add(id)
          out.push(id)
          if (out.length >= MAX_PINNED) break
        }
      }
    }
    return out
  } catch {
    return []
  }
}

function writePinnedControls(pins: MarkPinId[]): void {
  try {
    localStorage.setItem(PINNED_CONTROLS_KEY, JSON.stringify(pins.slice(0, MAX_PINNED)))
  } catch {
    // ignore storage quota errors
  }
}

function LibraryArtImage({
  path,
  version,
  alt,
  fallbackSize = 24,
}: {
  path?: string
  version?: number | string
  alt: string
  fallbackSize?: number
}) {
  const { url, status } = useArtImageStatus(path, version)
  if (url) return <img draggable="false" decoding="async" src={url} alt={alt} />
  if (status === 'error') {
    return (
      <span className="fl-lib-img-fallback" aria-hidden="true">
        <Icon name="image" size={fallbackSize} />
      </span>
    )
  }
  return null
}

function PinGlyph({ filled = false }: { filled?: boolean }) {
  return (
    <svg width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M5.5 2.5h5l-.6 3.6 2.1 2.2v1.2H8.7V14l-.7.8-.7-.8V9.5H4V8.3l2.1-2.2-.6-3.6Z"
        fill={filled ? 'currentColor' : 'none'}
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function ViewportMenu({
  x,
  y,
  label,
  onClose,
  children,
}: {
  x: number
  y: number
  label: string
  onClose: () => void
  children: ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ left: x, top: y })
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const margin = 12
    const rect = el.getBoundingClientRect()
    const vw = window.innerWidth
    const vh = window.innerHeight
    let left = x
    let top = y
    if (left + rect.width > vw - margin) {
      left = Math.max(margin, x - rect.width)
      if (left + rect.width > vw - margin) left = Math.max(margin, vw - rect.width - margin)
    }
    if (top + rect.height > vh - margin) {
      top = Math.max(margin, y - rect.height)
      if (top + rect.height > vh - margin) top = Math.max(margin, vh - rect.height - margin)
    }
    setPos({ left, top })
  }, [x, y])
  return createPortal(
    <>
      <div
        className="fl-vinyl-menu-scrim"
        onClick={onClose}
        onContextMenu={(e) => {
          e.preventDefault()
          onClose()
        }}
      />
      <div
        ref={ref}
        className="fl-vinyl-menu"
        role="menu"
        aria-label={label}
        style={{ left: pos.left, top: pos.top, maxHeight: 'calc(100vh - 24px)', overflowY: 'auto' }}
      >
        {children}
      </div>
    </>,
    document.body,
  )
}

type CustomFolder = {
  id: string
  name: string
  created: number
  parent_id?: string | null
  slots: string[]
}

type BuiltinFolderKey = 'all' | 'in_game' | 'archived' | 'editor'
type FolderMenuState =
  | { kind: 'custom'; x: number; y: number; folder: CustomFolder }
  | { kind: 'builtin'; x: number; y: number; scope: BuiltinFolderKey; title: string }

const editorSourceLabels: Record<string, string> = {
  portrait_job: '立绘成品',
  project_face: '车面成品',
  module_c: '车标成品',
  vinyl_library: '贴图库副本',
  c_group: '本地图组',
  blank: '空白画布',
}
const pageSize = 36
const listCache = new Map<string, Data[]>()
const VINYL_SNAP_KEY = 'formloom.vinylLibrary.snapshot.v1'

type VinylLibrarySnapshot = {
  v: 1
  account: string
  accounts: Data[]
  rows: Data[]
  folders: CustomFolder[]
}

function readVinylSnapshot(): VinylLibrarySnapshot | null {
  try {
    const raw = localStorage.getItem(VINYL_SNAP_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (
      !parsed ||
      parsed.v !== 1 ||
      typeof parsed.account !== 'string' ||
      !parsed.account ||
      !Array.isArray(parsed.accounts) ||
      !Array.isArray(parsed.rows) ||
      !Array.isArray(parsed.folders)
    ) {
      return null
    }
    return parsed as VinylLibrarySnapshot
  } catch {
    return null
  }
}

let vinylSnapTimer: ReturnType<typeof setTimeout> | null = null
let pendingVinylSnap: Omit<VinylLibrarySnapshot, 'v'> | null = null

function writeVinylSnapshot(snap: Omit<VinylLibrarySnapshot, 'v'> | null): void {
  if (vinylSnapTimer !== null) {
    clearTimeout(vinylSnapTimer)
    vinylSnapTimer = null
  }
  if (!snap || !snap.account) {
    pendingVinylSnap = null
    try {
      localStorage.removeItem(VINYL_SNAP_KEY)
    } catch {
      // ignore storage quota errors
    }
    return
  }
  pendingVinylSnap = snap
  vinylSnapTimer = setTimeout(() => {
    vinylSnapTimer = null
    const latest = pendingVinylSnap
    pendingVinylSnap = null
    if (!latest || !latest.account) return
    try {
      localStorage.setItem(
        VINYL_SNAP_KEY,
        JSON.stringify({
          v: 1,
          account: latest.account,
          accounts: latest.accounts,
          rows: latest.rows.slice(0, 300),
          folders: latest.folders,
        }),
      )
    } catch {
      // ignore storage quota errors
    }
  }, 500)
}
const keyOf = (row: Data) => row.slot + ':' + (row.revision || row.live_revision || row.thumbnail_revision || '')
const eligible = (row: Data) => Boolean(row.revision || row.live_revision)

const DRAFT_UNDO_PREFIX = 'mark-draft:'
const DRAFT_BATCH_UNDO_PREFIX = 'mark-draft-batch:'
const LOCAL_UNDO_PREFIX = 'mark-local:'
const LOCAL_BATCH_UNDO_PREFIX = 'mark-local-batch:'

const pendingDraftRegistry = new Map<string, Set<string>>()
const pendingLocalRegistry = new Map<string, Set<string>>()
const draftUndoKey = (id: string) => `${DRAFT_UNDO_PREFIX}${id}`
const localRowUndoKey = (acct: string, row: Data) => `${LOCAL_UNDO_PREFIX}${acct}:${keyOf(row)}`
const localPendingRowId = (acct: string, row: Data) => `${acct}\0${keyOf(row)}`

function prunePendingRegistry(registry: Map<string, Set<string>>): void {
  for (const key of registry.keys()) {
    if (!isPendingDelete(key)) registry.delete(key)
  }
}

function isDraftPendingDelete(docId: string): boolean {
  if (isPendingDelete(draftUndoKey(docId))) return true
  for (const [key, ids] of pendingDraftRegistry.entries()) {
    if (!isPendingDelete(key)) {
      pendingDraftRegistry.delete(key)
      continue
    }
    if (ids.has(docId)) return true
  }
  return false
}

function countPendingDraftDeletes(): number {
  prunePendingRegistry(pendingDraftRegistry)
  const unique = new Set<string>()
  for (const ids of pendingDraftRegistry.values()) {
    for (const id of ids) unique.add(id)
  }
  return unique.size
}

function isLocalRowPendingDelete(acct: string, row: Data): boolean {
  if (!acct) return false
  if (isPendingDelete(localRowUndoKey(acct, row))) return true
  const rowId = localPendingRowId(acct, row)
  for (const [key, ids] of pendingLocalRegistry.entries()) {
    if (!isPendingDelete(key)) {
      pendingLocalRegistry.delete(key)
      continue
    }
    if (ids.has(rowId)) return true
  }
  return false
}

type MarkLibraryInstanceHooks = {
  getEditorWorkspaceId: () => string | null
  onPendingTick: () => void
  onDraftsCommitted: (removedIds: Set<string>) => void
  onLocalRowsCommitted: (acct: string, removedRows: Data[]) => Promise<void>
  onFailures: (errors: string[], acct?: string) => void
}

const activeMarkLibraryInstances = new Set<MarkLibraryInstanceHooks>()

function getActiveEditorWorkspaceId(): string | null {
  for (const inst of activeMarkLibraryInstances) {
    const id = inst.getEditorWorkspaceId()
    if (id) return id
  }
  return null
}

function notifyMarkLibraryPendingTick(): void {
  for (const inst of activeMarkLibraryInstances) {
    inst.onPendingTick()
  }
}

function notifyMarkLibraryDraftsCommitted(removedIds: Set<string>): void {
  for (const inst of activeMarkLibraryInstances) {
    inst.onDraftsCommitted(removedIds)
  }
}

function notifyMarkLibraryFailures(errors: string[], acct?: string): void {
  for (const inst of activeMarkLibraryInstances) {
    inst.onFailures(errors, acct)
  }
}

async function applyCommittedLocalDeletes(acct: string, removedRows: Data[]): Promise<void> {
  if (activeMarkLibraryInstances.size > 0) {
    for (const inst of activeMarkLibraryInstances) {
      await inst.onLocalRowsCommitted(acct, removedRows)
    }
    return
  }
  const cached = listCache.get(acct)
  if (cached) {
    const removedSet = new Set(removedRows.map(keyOf))
    listCache.set(
      acct,
      cached.filter((item) => !(item.archived && !item.in_game && removedSet.has(keyOf(item)))),
    )
  }
  const snap = readVinylSnapshot()
  if (snap?.account === acct) writeVinylSnapshot(null)
}
const groupRef = (account: string, row: Data) => ({
  account, slot: row.slot, revision: row.revision || null, live_revision: row.live_revision || null,
})
const pathOf = (account: string, row: Data, version: string) =>
  '/vinyl-library/' + [account, row.slot, version].map(encodeURIComponent).join('/')
type Action = 'delete' | 'archive-delete' | 'archive' | 'restore'
type DeleteTarget = 'game' | 'local' | 'both'
const actionText: Record<Action, string> = {
  delete: '删除贴图',
  'archive-delete': '备份并移出游戏',
  archive: '备份',
  restore: '恢复到游戏',
}
const canDo = (action: Action, row: Data) => {
  if (action === 'restore') return Boolean(row.can_write && row.revision && row.archived && row.in_game === false)
  if (action === 'archive') return Boolean(row.revision && row.in_game && !row.archived)
  if (action === 'archive-delete') return Boolean(row.can_write && row.revision && row.in_game && !row.archived)
  if (action === 'delete' && row.archived && !row.in_game) return Boolean(row.revision)
  return Boolean(row.can_write && row.in_game && (row.revision || row.live_revision))
}

const tileImageCallbacks = new WeakMap<Element, () => void>()
let tileImageObserver: IntersectionObserver | null = null

function observeTileImage(el: Element, onVisible: () => void): () => void {
  if (!tileImageObserver) {
    tileImageObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue
          const cb = tileImageCallbacks.get(entry.target)
          if (cb) {
            tileImageCallbacks.delete(entry.target)
            tileImageObserver?.unobserve(entry.target)
            cb()
          }
        }
      },
      { rootMargin: '250px' },
    )
  }
  tileImageCallbacks.set(el, onVisible)
  tileImageObserver.observe(el)
  return () => {
    tileImageCallbacks.delete(el)
    tileImageObserver?.unobserve(el)
  }
}

function TileImage({ account, row }: { account: string; row: Data }) {
  const ref = useRef<HTMLSpanElement>(null)
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    if (visible || !ref.current) return
    return observeTileImage(ref.current, () => setVisible(true))
  }, [visible])
  const version = row.revision || row.thumbnail_revision
  return <span className="art-slot-img" ref={ref}>
    {version ? visible && <LibraryArtImage path={pathOf(account, row, version) + (row.revision ? '/thumbnail' : '/local-thumbnail')}
      version={version} alt="" fallbackSize={26} /> : <span className="fl-lib-img-fallback" aria-hidden="true"><Icon name="image" size={26} /></span>}
  </span>
}

function PeekThumb({ account, row }: { account: string; row: Data }) {
  const version = row.revision || row.thumbnail_revision
  if (!version || !account) return <Icon name="image" size={18} />
  return (
    <LibraryArtImage
      path={pathOf(account, row, version) + (row.revision ? '/thumbnail' : '/local-thumbnail')}
      version={version}
      alt=""
      fallbackSize={18}
    />
  )
}

export function MarkLibrary() {
  const { project, side, jobs, items, settings, mutateProject, notify, openEditor, libraryPicker, closeLibraryPicker, page, go, editorWorkspace } = useApp()
  const editorWorkspaceRef = useRef(editorWorkspace)
  editorWorkspaceRef.current = editorWorkspace
  const [pendingDeleteTick, setPendingDeleteTick] = useState(0)
  useEffect(() => subscribePendingDeletes(() => setPendingDeleteTick((n) => n + 1)), [])
  const canAddToFace = pageAvailable('05', settings)
  const canEditor = pageAvailable('06', settings)
  const canLivery3D = pageAvailable('livery3d', settings)
  const canProjects = pageAvailable('projects', settings)
  const initialVinylSnap = useMemo(() => {
    const snap = readVinylSnapshot()
    if (snap && snap.account && !listCache.has(snap.account)) {
      listCache.set(snap.account, snap.rows)
    }
    return snap
  }, [])
  const [accounts, setAccounts] = useState<Data[]>(() => initialVinylSnap?.accounts ?? [])
  const accountsRef = useRef<Data[]>(accounts)
  accountsRef.current = accounts
  const [account, setAccount] = useState(() => initialVinylSnap?.account ?? '')
  const [scope, setScope] = useState('all')
  const [query, setQuery] = useState('')
  const deferredQuery = useDeferredValue(query)
  const [sortBy, setSortBy] = useState<'name' | 'recent' | 'layers'>(() => {
    try {
      const saved = localStorage.getItem('library.sortBy')
      return saved === 'recent' || saved === 'layers' ? saved : 'name'
    } catch {
      return 'name'
    }
  })
  const [customFolders, setCustomFolders] = useState<CustomFolder[]>(() => initialVinylSnap?.folders ?? [])
  const customFoldersRef = useRef<CustomFolder[]>(customFolders)
  customFoldersRef.current = customFolders
  const [foldersCollapsed, setFoldersCollapsed] = useState(false)
  const [creatingFolder, setCreatingFolder] = useState(false)
  const [newFolderName, setNewFolderName] = useState('')
  const [renamingFolder, setRenamingFolder] = useState<{ id: string; name: string } | null>(null)
  const [confirmDeleteFolder, setConfirmDeleteFolder] = useState<CustomFolder | null>(null)
  const deleteFolderModalRef = useRef<HTMLDivElement>(null)
  const [folderMenu, setFolderMenu] = useState<FolderMenuState | null>(null)
  const [draftMenu, setDraftMenu] = useState<{ x: number; y: number; doc: Data } | null>(null)
  const [checkedDrafts, setCheckedDrafts] = useState<string[]>([])
  const [previewRow, setPreviewRow] = useState<Data | null>(null)
  const previewModalRef = useRef<HTMLDivElement>(null)
  const previewStageRef = useRef<HTMLDivElement>(null)
  useModalFocus(previewModalRef, page === 'library' && Boolean(previewRow), () => setPreviewRow(null))
  const [previewBg, setPreviewBg] = useState<'dark' | 'neutral' | 'light' | 'checker'>('dark')
  const [previewZoom, setPreviewZoom] = useState(1)
  const [previewPan, setPreviewPan] = useState({ x: 0, y: 0 })
  const previewPanDrag = useRef<{ x: number; y: number; px: number; py: number } | null>(null)
  useEffect(() => {
    setPreviewZoom(1)
    setPreviewPan({ x: 0, y: 0 })
    previewPanDrag.current = null
  }, [previewRow?.id, previewRow?.slot])
  useEffect(() => {
    if (page !== 'library' || !previewRow) return
    const el = previewStageRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18
      setPreviewZoom((z) => {
        const next = Math.max(0.5, Math.min(8, Number((z * factor).toFixed(2))))
        if (next <= 1.01) setPreviewPan({ x: 0, y: 0 })
        return next
      })
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [page, previewRow])
  const [layerBand, setLayerBand] = useState<'all' | 'light' | 'mid' | 'heavy'>('all')
  const [onlyFav, setOnlyFav] = useState(false)
  const [onlyTrash, setOnlyTrash] = useState(false)
  const [dupOnly, setDupOnly] = useState(false)
  const [hotRefresh, setHotRefresh] = useState(true)
  const [filterOpen, setFilterOpen] = useState(false)
  const [viewOpen, setViewOpen] = useState(false)
  const filterPresence = usePresence(page === 'library' && filterOpen && scope !== 'editor', 145)
  const viewPresence = usePresence(page === 'library' && viewOpen && scope !== 'editor', 145)
  const filterBtnRef = useRef<HTMLButtonElement>(null)
  const toolbarRef = useRef<HTMLDivElement>(null)
  const filterPopoverRef = useRef<HTMLDivElement>(null)
  const [filterPos, setFilterPos] = useState<{ top: number; left: number; width: number }>({ top: 0, left: 0, width: 356 })
  const viewBtnRef = useRef<HTMLButtonElement>(null)
  const viewPopoverRef = useRef<HTMLDivElement>(null)
  const [viewPos, setViewPos] = useState<{ top: number; left: number; width: number }>({ top: 0, left: 0, width: 328 })
  const [pinnedControls, setPinnedControls] = useState<MarkPinId[]>(() => readPinnedControls())
  const pinnedControlsRef = useRef<MarkPinId[]>(pinnedControls)
  pinnedControlsRef.current = pinnedControls
  const [editingPins, setEditingPins] = useState(false)
  const editingPinsRef = useRef(editingPins)
  editingPinsRef.current = editingPins
  const [pressingPinId, setPressingPinId] = useState<MarkPinId | null>(null)
  const pinLongPressRef = useRef<{ timer: number; id: MarkPinId; startX: number; startY: number } | null>(null)
  const suppressNextPinClickRef = useRef<MarkPinId | null>(null)
  const suppressClickClearTimerRef = useRef<number | null>(null)
  const suppressReleaseCleanupRef = useRef<(() => void) | null>(null)
  const pinZoneRef = useRef<HTMLDivElement>(null)
  const [draggingPin, setDraggingPin] = useState<{ id: MarkPinId; from: 'popover' | 'bar' } | null>(null)
  const draggingPinRef = useRef<{ id: MarkPinId; from: 'popover' | 'bar' } | null>(null)
  draggingPinRef.current = draggingPin
  const [pinZoneOver, setPinZoneOver] = useState(false)
  const [pinReorderOver, setPinReorderOver] = useState<{ id: MarkPinId; edge: 'before' | 'after' } | null>(null)
  const [pinCtxMenu, setPinCtxMenu] = useState<{ x: number; y: number; id: MarkPinId } | null>(null)

  const cancelPinLongPress = useCallback(() => {
    if (pinLongPressRef.current !== null) {
      window.clearTimeout(pinLongPressRef.current.timer)
      pinLongPressRef.current = null
    }
    setPressingPinId(null)
  }, [])

  const clearPinSuppress = useCallback(() => {
    if (suppressReleaseCleanupRef.current !== null) {
      const cleanup = suppressReleaseCleanupRef.current
      suppressReleaseCleanupRef.current = null
      cleanup()
    }
    if (suppressClickClearTimerRef.current !== null) {
      window.clearTimeout(suppressClickClearTimerRef.current)
      suppressClickClearTimerRef.current = null
    }
    suppressNextPinClickRef.current = null
  }, [])

  useEffect(() => {
    return () => {
      if (pinLongPressRef.current !== null) {
        window.clearTimeout(pinLongPressRef.current.timer)
        pinLongPressRef.current = null
      }
      if (suppressReleaseCleanupRef.current !== null) {
        const cleanup = suppressReleaseCleanupRef.current
        suppressReleaseCleanupRef.current = null
        cleanup()
      }
      if (suppressClickClearTimerRef.current !== null) {
        window.clearTimeout(suppressClickClearTimerRef.current)
        suppressClickClearTimerRef.current = null
      }
      suppressNextPinClickRef.current = null
    }
  }, [])

  useEffect(() => {
    writePinnedControls(pinnedControls)
  }, [pinnedControls])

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
      clearMarkTooltips()
    }
    window.addEventListener('pointerdown', onPointerDown)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown)
    }
  }, [editingPins, cancelPinLongPress, clearPinSuppress])

  useEffect(() => {
    if (!draggingPin) return
    const clearDrag = () => {
      draggingPinRef.current = null
      setDraggingPin(null)
      setPinZoneOver(false)
      setPinReorderOver(null)
    }
    window.addEventListener('dragend', clearDrag)
    window.addEventListener('drop', clearDrag)
    return () => {
      window.removeEventListener('dragend', clearDrag)
      window.removeEventListener('drop', clearDrag)
    }
  }, [draggingPin])

  const pinControl = useCallback((id: MarkPinId, insertAt?: { targetId: MarkPinId; edge: 'before' | 'after' }) => {
    const cur = pinnedControlsRef.current
    if (cur.includes(id)) {
      if (insertAt && insertAt.targetId !== id && cur.includes(insertAt.targetId)) {
        setPinnedControls((prev) => {
          if (!prev.includes(id) || !prev.includes(insertAt.targetId)) return prev
          const without = prev.filter((item) => item !== id)
          const idx = without.indexOf(insertAt.targetId)
          if (idx < 0) return prev
          without.splice(insertAt.edge === 'after' ? idx + 1 : idx, 0, id)
          return without
        })
      }
      return
    }
    if (cur.length >= MAX_PINNED) {
      notify('顶栏最多固定 3 个快捷项，请先移除一项再固定')
      return
    }
    setPinnedControls((prev) => {
      if (prev.includes(id) || prev.length >= MAX_PINNED) return prev
      if (insertAt) {
        const idx = prev.indexOf(insertAt.targetId)
        if (idx >= 0) {
          const next = [...prev]
          next.splice(insertAt.edge === 'after' ? idx + 1 : idx, 0, id)
          return next
        }
      }
      return [...prev, id]
    })
  }, [notify])

  const unpinControl = useCallback((id: MarkPinId) => {
    setPinnedControls((prev) => prev.filter((item) => item !== id))
    clearMarkTooltips()
  }, [])

  const togglePinControl = useCallback((id: MarkPinId) => {
    if (pinnedControlsRef.current.includes(id)) {
      unpinControl(id)
    } else {
      pinControl(id)
    }
  }, [pinControl, unpinControl])

  const reorderPinnedControl = useCallback((fromId: MarkPinId, targetId: MarkPinId, edge: 'before' | 'after') => {
    if (fromId === targetId) return
    setPinnedControls((prev) => {
      if (!prev.includes(fromId) || !prev.includes(targetId)) return prev
      const without = prev.filter((item) => item !== fromId)
      const targetIdx = without.indexOf(targetId)
      if (targetIdx < 0) return prev
      const insertIdx = edge === 'after' ? targetIdx + 1 : targetIdx
      without.splice(insertIdx, 0, fromId)
      return without
    })
  }, [])

  const isPinDragEvent = (dt: DataTransfer) =>
    Boolean(draggingPinRef.current) || dt.types.includes(TOOLBAR_PIN_MIME)

  const readDraggedPinId = (dt: DataTransfer): MarkPinId | null => {
    const raw = dt.getData(TOOLBAR_PIN_MIME) || draggingPinRef.current?.id || ''
    return (VALID_MARK_PINS as readonly string[]).includes(raw) ? (raw as MarkPinId) : null
  }

  const startPinDrag = (e: React.DragEvent, id: MarkPinId, from: 'popover' | 'bar') => {
    e.stopPropagation()
    cancelPinLongPress()
    clearMarkTooltips()
    e.dataTransfer.setData(TOOLBAR_PIN_MIME, id)
    e.dataTransfer.effectAllowed = from === 'bar' ? 'move' : 'copyMove'
    draggingPinRef.current = { id, from }
    setDraggingPin({ id, from })
  }
  const favoriteStickers = useFavoriteStickers()
  const [vinylMeta, setVinylMeta] = useState<Record<string, { fav?: boolean; trash?: boolean }>>(() => {
    try {
      const raw = localStorage.getItem('formloom.vinyl.meta.v1')
      return raw ? JSON.parse(raw) : {}
    } catch {
      return {}
    }
  })
  useEffect(() => {
    if (!account) return
    setVinylMeta((prev) => {
      const bareKeys = Object.keys(prev).filter((k) => !k.includes(':'))
      if (bareKeys.length === 0) return prev
      const next = { ...prev }
      for (const bare of bareKeys) {
        const scoped = `${account}:${bare}`
        if (!next[scoped]) next[scoped] = next[bare]
        delete next[bare]
      }
      try { localStorage.setItem('formloom.vinyl.meta.v1', JSON.stringify(next)) } catch {}
      return next
    })
  }, [account])
  const getVinylMeta = useCallback(
    (slotKey: string) => {
      if (!slotKey || !account) return undefined
      return vinylMeta[`${account}:${slotKey}`]
    },
    [account, vinylMeta],
  )
  const toggleVinylMeta = useCallback((slotKey: string, field: 'fav' | 'trash') => {
    if (!slotKey || !account) return
    const scopedKey = `${account}:${slotKey}`
    setVinylMeta((prev) => {
      const cur = prev[scopedKey] ?? {}
      const next = { ...prev, [scopedKey]: { ...cur, [field]: !cur[field] } }
      try { localStorage.setItem('formloom.vinyl.meta.v1', JSON.stringify(next)) } catch {}
      return next
    })
  }, [account])
  const toFavoriteInput = useCallback(
    (row: Data): FavoriteStickerInput => {
      const version = row.revision || row.thumbnail_revision
      const thumbUrl = version
        ? pathOf(account, row, version) + (row.revision ? '/thumbnail' : '/local-thumbnail')
        : null
      return {
        key: favoriteStickerKey(account, String(row.slot)),
        slot: String(row.slot),
        account,
        name: String(row.name || row.label || '未命名贴图'),
        layers: typeof row.layer_count === 'number' ? row.layer_count : null,
        thumbUrl,
        revision: row.revision ? String(row.revision) : null,
        liveRevision: row.live_revision ? String(row.live_revision) : null,
      }
    },
    [account],
  )
  const isRowFavorited = useCallback(
    (row: Data) => {
      if (!account || !row?.slot) return false
      return favoriteStickers.isFavorite(favoriteStickerKey(account, String(row.slot)))
    },
    [account, favoriteStickers],
  )
  const legacyFavMigratedRef = useRef(new Set<string>())
  const toggleRowFavorite = useCallback(
    (row: Data) => {
      if (!account || !row?.slot) return
      favoriteStickers.toggle(toFavoriteInput(row))
    },
    [account, favoriteStickers, toFavoriteInput],
  )
  const sendToLivery3D = useCallback((target: Data | Data[]) => {
    if (!pageAvailable('livery3d', settings)) {
      notify('当前工作区模式未开启「涂装编辑器」，请在「设置」中开启后再使用')
      return
    }
    if (!account) return
    const list = (Array.isArray(target) ? target : [target]).filter(eligible)
    if (!list.length) {
      notify('仅支持将本账号可编辑贴图送入 3D 涂装编辑器')
      return
    }
    if (list.length > 50) {
      notify('单次最多送入 50 组贴图，请缩小选中范围后重试')
      return
    }
    clearMarkTooltips()
    const vinylName =
      list.length === 1
        ? String(list[0].name || list[0].label || '贴图组')
        : `${String(list[0].name || list[0].label || '贴图组')} 等 ${list.length} 组`
    dispatchLivery3DTransfer({
      kind: 'insert_vinyl',
      vinylSource: { kind: 'vinyl_library', groups: list.map((row) => groupRef(account, row)) },
      vinylName,
    })
    go('livery3d')
  }, [account, go, notify, settings])
  const sendDraftToLivery3D = useCallback((doc: Data, label: string) => {
    if (!pageAvailable('livery3d', settings)) {
      notify('当前工作区模式未开启「涂装编辑器」，请在「设置」中开启后再使用')
      return
    }
    if (!doc?.id) return
    clearMarkTooltips()
    dispatchLivery3DTransfer({
      kind: 'insert_vinyl',
      vinylSource: {
        kind: 'editor_document',
        id: String(doc.id),
        ...(typeof doc.revision === 'number' ? { revision: doc.revision } : {}),
      },
      vinylName: label || '贴图草稿',
    })
    go('livery3d')
  }, [go, notify, settings])
  const lastAnchorRef = useRef('')
  const [dropFolderId, setDropFolderId] = useState('')
  const [droppedFolderId, setDroppedFolderId] = useState('')
  const [dropCrumb, setDropCrumb] = useState<'all' | 'parent' | ''>('')
  const [renamingVinyl, setRenamingVinyl] = useState<{ row: Data; name: string } | null>(null)
  const renameVinylModalRef = useRef<HTMLDivElement>(null)
  const duplicateAlertRef = useRef<HTMLDivElement>(null)
  const pulseFolderDrop = (id: string) => {
    setDroppedFolderId(id)
    window.setTimeout(() => setDroppedFolderId(cur => (cur === id ? '' : cur)), 460)
  }
  const [editorDocs, setEditorDocs] = useState<Data[]>([])
  const [draftTotal, setDraftTotal] = useState(0)
  const [draftCursors, setDraftCursors] = useState<number[]>([])
  const [nextDraftCursor, setNextDraftCursor] = useState<number | null>(null)
  const libraryScroll = useRef<HTMLDivElement>(null)
  const draftCursor = scope === 'editor' ? draftCursors.at(-1) : undefined
  const [draftProjects, setDraftProjects] = useState<Record<string, string>>({})
  const [editorLoading, setEditorLoading] = useState(false)
  const [rows, setRows] = useState<Data[]>(() => initialVinylSnap?.rows ?? []), [checked, setChecked] = useState<string[]>([])
  const [limit, setLimit] = useState(pageSize), [multiple, setMultiple] = useState(false)
  const [busy, setBusy] = useState(false), [reading, setReading] = useState(() => !initialVinylSnap), [error, setError] = useState('')
  const [vaultStatus, setVaultStatus] = useState<{ available: boolean; directory: string; custom: boolean; error?: string | null } | null>(null)
  const [gameStatus, setGameStatus] = useState<{ running: boolean | null; message: string }>({ running: null, message: '' })
  const gameRunning = gameStatus.running === true
  const gameWriteBlockedReason = gameStatus.message || '检测到 FH6 正在运行，已暂停修改或删除游戏存档；只读浏览与本地备份不受影响'
  const vaultUnavailable = vaultStatus?.available === false
  const vaultWritable = vaultStatus?.available === true
  const refreshSequence = useRef(0)
  const gameStatusSeqRef = useRef(0)
  const reconcileSeqRef = useRef(0)
  const reconcileInFlightRef = useRef(false)
  const reconcileFnRef = useRef<((silent?: boolean) => Promise<void>) | null>(null)
  const currentVault = useRef({ vaultWritable, rows })
  useLayoutEffect(() => {
    currentVault.current = { vaultWritable, rows }
  }, [vaultWritable, rows])
  const busyRef = useRef(false)
  const [duplicateImport, setDuplicateImport] = useState(false)
  const [importReceipt, setImportReceipt] = useState<{
    account: string
    time: string
    summary: string
    detail?: string
    tone: 'ok' | 'warn'
  } | null>(() => {
    try {
      const raw = sessionStorage.getItem('fl.lib.importReceipt')
      return raw ? JSON.parse(raw) : null
    } catch { return null }
  })
  type VinylImportPayload = { path?: string; data_base64?: string; filename: string; folder_id?: string }
  const [duplicateAlert, setDuplicateAlert] = useState<{
    payloads: VinylImportPayload[]
    addedCount: number
    existingCount: number
    existingItems: Data[]
  } | null>(null)
  useModalFocus(renameVinylModalRef, page === 'library' && !!renamingVinyl, () => { if (!busyRef.current) setRenamingVinyl(null) })
  useModalFocus(deleteFolderModalRef, page === 'library' && !!confirmDeleteFolder, () => { if (!busyRef.current) setConfirmDeleteFolder(null) })
  useModalFocus(duplicateAlertRef, page === 'library' && !!duplicateAlert, () => setDuplicateAlert(null))
  const saveImportReceipt = (
    next: { time: string; summary: string; detail?: string; tone: 'ok' | 'warn'; account?: string } | null,
  ) => {
    const receipt = next && { ...next, account: next.account || account }
    setImportReceipt(receipt)
    try {
      if (receipt) sessionStorage.setItem('fl.lib.importReceipt', JSON.stringify(receipt))
      else sessionStorage.removeItem('fl.lib.importReceipt')
    } catch { /* ignore */ }
  }
  const [refresh, setRefresh] = useState(0), [face, setFace] = useState<Side>(side)
  const [menu, setMenu] = useState<{ x: number; y: number; row: Data } | null>(null)
  const [confirm, setConfirm] = useState<{ action: Action; rows: Data[]; account: string } | null>(null)
  const [failures, setFailures] = useState<string[]>([])
  const accountRef = useRef(account)
  accountRef.current = account
  const listEpochs = useRef(new Map<string, number>())
  const draftEpoch = useRef(0)
  const tail = useRef<HTMLDivElement>(null), confirmModalRef = useRef<HTMLDivElement>(null)
  const menuButton = useRef<HTMLButtonElement>(null)
  const folderMenuButton = useRef<HTMLButtonElement>(null)
  const folderMenuAnchor = useRef<HTMLElement | null>(null)
  const multi = multiple || Boolean(libraryPicker)
  useModalFocus(confirmModalRef, page === 'library' && Boolean(confirm), () => {
    if (!busyRef.current) {
      setConfirm(null)
    }
  })

  useEffect(() => { setFace(side) }, [side])
  useEffect(() => {
    if (!libraryPicker) return
    if (scope === 'editor') setScope('all')
  }, [libraryPicker, scope])

  useEffect(() => {
    if (page !== 'library') return
    let live = true
    const epoch = draftEpoch.current
    setEditorLoading(true)
    setNextDraftCursor(null)
    const pageQuery = new URLSearchParams({ limit: String(scope === 'editor' ? pageSize : 3) })
    if (draftCursor !== undefined) pageQuery.set('before', String(draftCursor))
    api<{ items: Data[]; total: number; next_before: number | null }>('/editor/documents?' + pageQuery)
      .then(res => {
        if (!live || epoch !== draftEpoch.current) return
        setDraftTotal(res.total)
        if (!res.items.length && draftCursor !== undefined) {
          setCheckedDrafts([])
          setDraftCursors(cursors => cursors.slice(0, -1))
          return
        }
        const validIds = new Set(res.items.map(item => item.id))
        setEditorDocs(res.items)
        setCheckedDrafts(ids => ids.some(id => !validIds.has(id)) ? ids.filter(id => validIds.has(id)) : ids)
        setNextDraftCursor(res.next_before)
      })
      .catch((err) => {
        if (live && scope === 'editor') notify('读取编辑器保存列表失败 · ' + String(err))
      })
      .finally(() => { if (live) setEditorLoading(false) })
    return () => { live = false }
  }, [page, scope, draftCursor, refresh, notify])
  useEffect(() => {
    setCheckedDrafts([])
    if (scope === 'editor' && libraryScroll.current) libraryScroll.current.scrollTop = 0
  }, [scope, draftCursor])

  useEffect(() => {
    if (page !== 'library' || scope !== 'editor' ||
        !editorDocs.some(doc => doc.binding?.project && doc.binding.project !== project?.id)) return
    let live = true
    void api<Data[]>('/projects').then(projects => {
      if (live) setDraftProjects(Object.fromEntries(projects.map(p => [p.id, p.name])))
    }).catch(() => { /* Deleted projects retain their source ID and face in the draft. */ })
    return () => { live = false }
  }, [page, scope, editorDocs, project?.id])

  function draftTitle(doc: Data) {
    if (doc.name) return doc.name
    const { project: projectId, job, side: face } = doc.binding ?? {}
    if (projectId) {
      const name = (project?.id === projectId ? project?.name : draftProjects[projectId]) || '工程 ' + projectId.slice(0, 8)
      const location = faces.find(f => f.value === face)?.label
      return [name, location].filter(Boolean).join(' · ')
    }
    const kind = editorSourceLabels[doc.source_kind] || '草稿'
    if (job) {
      const work = items.find(item => item.source?.job === job)
      const actual = jobs.find(j => j.id === job)?.row.uiLabel
      return actual || work?.label || kind + ' · 任务 ' + job.slice(0, 8)
    }
    return kind
  }

  useLayoutEffect(() => {
    setVaultStatus(null)
    setPreviewRow(null)
  }, [page, account])

  const refreshGameStatus = useCallback(async () => {
    const seq = ++gameStatusSeqRef.current
    try {
      const res = await api<{ running?: boolean | null; message?: string }>('/vinyl-library/game-status')
      if (seq !== gameStatusSeqRef.current) return
      setGameStatus({
        running: typeof res?.running === 'boolean' ? res.running : null,
        message: typeof res?.message === 'string' ? res.message : '',
      })
    } catch {
      if (seq !== gameStatusSeqRef.current) return
      setGameStatus({ running: null, message: '' })
    }
  }, [])

  // Primary data load / manual refresh (independent of hotRefresh toggle)
  useEffect(() => {
    if (page !== 'library') return
    let activeEffect = true
    const reconcile = async (silent = false) => {
      if (!activeEffect || document.hidden) return
      // Never cancel or pile up behind an already running scan (prevents >3.5s livelock!)
      if (silent && reconcileInFlightRef.current) return
      const sequence = ++refreshSequence.current
      reconcileSeqRef.current = sequence
      const epoch = listEpochs.current.get(account)
      const current = () =>
        activeEffect &&
        sequence === refreshSequence.current &&
        accountRef.current === account &&
        epoch === listEpochs.current.get(account)
      reconcileInFlightRef.current = true
      if (!silent) setReading(!listCache.has(account))
      void refreshGameStatus()
      let status: typeof vaultStatus = null
      try {
        const loc = await api<NonNullable<typeof vaultStatus>>('/vinyl-library/location')
        if (!current()) return
        status = loc
        if (!loc.available) setVaultStatus(loc)
        const accounts = await api<Data[]>('/vinyl-library/accounts')
        if (!current()) return
        setAccounts(accounts)
        const active = accounts.some(a => a.account === account) ? account
          : accounts.length === 1 ? accounts[0].account : ''
        if (!active || active !== account) {
          if (!active) writeVinylSnapshot(null)
          setRows([])
          setCustomFolders([])
          setAccount(active)
          setVaultStatus(active ? null : loc)
          setError('')
          return
        }
        const base = '/vinyl-library/' + encodeURIComponent(account)
        const [list, folders] = await Promise.all([
          api<Data[]>(base + '/groups'),
          api<{ folders: CustomFolder[]; vault_available?: boolean; vault_error?: string }>(base + '/folders'),
        ])
        if (!current()) return
        const offline = !loc.available || folders.vault_available === false || list.some(row => row.vault_unavailable)
        setVaultStatus(offline ? { ...loc, available: false, error: folders.vault_error || loc.error } : loc)
        const categories = offline ? [] : folders.folders
        setCustomFolders(categories)
        setScope(cur => cur.startsWith('folder:') && !categories.some(f => 'folder:' + f.id === cur) ? 'all' : cur)
        listCache.set(account, list)
        setRows(list)
        setError('')
        writeVinylSnapshot({ account, accounts, rows: list, folders: categories })
        const keys = new Set(list.map(keyOf))
        setChecked(old => old.filter(key => keys.has(key)))
      } catch (err) {
        if (!current()) return
        setVaultStatus(status?.available === false ? status : null)
        setError((err as Error).message)
      } finally {
        if (reconcileSeqRef.current === sequence) {
          reconcileInFlightRef.current = false
          setReading(false)
        }
      }
    }
    reconcileFnRef.current = reconcile
    if (document.hidden) {
      setReading(false)
    } else {
      void reconcile(false)
    }
    return () => {
      activeEffect = false
      if (reconcileFnRef.current === reconcile) reconcileFnRef.current = null
      refreshSequence.current++
      gameStatusSeqRef.current++
      reconcileSeqRef.current = 0
      reconcileInFlightRef.current = false
    }
  }, [account, page, refresh, refreshGameStatus])

  // Separate non-overlapping 5-second hot-refresh polling & window-wake listener (strictly gated by hotRefresh)
  useEffect(() => {
    if (page !== 'library' || !hotRefresh) return
    let activeEffect = true
    let timer: number | null = null
    const scheduleNext = () => {
      if (!activeEffect) return
      if (timer !== null) window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        timer = null
        void tick()
      }, 5000)
    }
    const tick = async () => {
      if (!activeEffect || document.hidden) return
      try {
        await reconcileFnRef.current?.(true)
      } finally {
        scheduleNext()
      }
    }
    scheduleNext()
    const onWake = () => {
      if (!document.hidden && activeEffect) void tick()
    }
    window.addEventListener('focus', onWake)
    document.addEventListener('visibilitychange', onWake)
    return () => {
      activeEffect = false
      if (timer !== null) window.clearTimeout(timer)
      window.removeEventListener('focus', onWake)
      document.removeEventListener('visibilitychange', onWake)
    }
  }, [account, page, hotRefresh])

  useLayoutEffect(() => {
    const latest = new Map(rows.map(row => [keyOf(row), row]))
    setPreviewRow(old => old ? latest.get(keyOf(old)) ?? null : null)
    setMenu(old => {
      const row = old && latest.get(keyOf(old.row))
      return old && row ? { ...old, row } : null
    })
  }, [rows])

  useEffect(() => { setChecked([]); setLimit(pageSize) }, [account, query, scope, libraryPicker, onlyFav, onlyTrash, dupOnly, layerBand])
  useEffect(() => {
    if (page !== 'library' || scope === 'editor') {
      setFilterOpen(false)
      setViewOpen(false)
      setPinCtxMenu(null)
      setEditingPins(false)
      cancelPinLongPress()
      clearPinSuppress()
      draggingPinRef.current = null
      setDraggingPin(null)
      setPinZoneOver(false)
      setPinReorderOver(null)
    }
  }, [page, scope, cancelPinLongPress, clearPinSuppress])
  // One-time migration of legacy vinylMeta.fav -> favoriteAssets.ts so external callers
  // (e.g. 3D quick tray) can freely unstar without being overwritten by stale local meta.
  useEffect(() => {
    if (!account || rows.length === 0) return
    if (legacyFavMigratedRef.current.has(account)) return
    legacyFavMigratedRef.current.add(account)
    const bestLegacyByKey = new Map<string, Data>()
    const migratedScopedKeys = new Set<string>()
    for (const row of rows) {
      if (!row?.slot) continue
      const scopedKey = `${account}:${row.slot}`
      if (!vinylMeta[scopedKey]?.fav) continue
      migratedScopedKeys.add(scopedKey)
      const favKey = favoriteStickerKey(account, String(row.slot))
      const prev = bestLegacyByKey.get(favKey)
      if (!prev) {
        bestLegacyByKey.set(favKey, row)
      } else {
        const candInGame = Boolean(row.in_game)
        const prevInGame = Boolean(prev.in_game)
        if (candInGame !== prevInGame) {
          if (candInGame) bestLegacyByKey.set(favKey, row)
        } else if ((Number(row.recent_key) || 0) > (Number(prev.recent_key) || 0)) {
          bestLegacyByKey.set(favKey, row)
        }
      }
    }
    if (bestLegacyByKey.size > 0) {
      upsertFavoriteStickers(Array.from(bestLegacyByKey.values(), (row) => toFavoriteInput(row)))
      setVinylMeta((prev) => {
        const next = { ...prev }
        for (const k of migratedScopedKeys) {
          if (!next[k]) continue
          const { fav: _drop, ...rest } = next[k]
          if (Object.keys(rest).length === 0) delete next[k]
          else next[k] = rest
        }
        try { localStorage.setItem('formloom.vinyl.meta.v1', JSON.stringify(next)) } catch {}
        return next
      })
    }
  }, [account, rows, vinylMeta, toFavoriteInput])
  // Keep already-starred sticker metadata (name, layers, thumbUrl, revision) fresh on refresh.
  useEffect(() => {
    if (!account || rows.length === 0 || favoriteStickers.keys.size === 0) return
    const bestByKey = new Map<string, Data>()
    for (const row of rows) {
      if (!row?.slot) continue
      const favKey = favoriteStickerKey(account, String(row.slot))
      if (!favoriteStickers.keys.has(favKey)) continue
      const prev = bestByKey.get(favKey)
      if (!prev) {
        bestByKey.set(favKey, row)
        continue
      }
      const candInGame = Boolean(row.in_game)
      const prevInGame = Boolean(prev.in_game)
      if (candInGame !== prevInGame) {
        if (candInGame) bestByKey.set(favKey, row)
      } else if ((Number(row.recent_key) || 0) > (Number(prev.recent_key) || 0)) {
        bestByKey.set(favKey, row)
      }
    }
    if (bestByKey.size > 0) {
      upsertFavoriteStickers(Array.from(bestByKey.values(), (row) => toFavoriteInput(row)))
    }
  }, [account, rows, favoriteStickers.keys, toFavoriteInput])
  useLayoutEffect(() => {
    if (!filterOpen) return
    clearMarkTooltips()
    const updatePos = () => {
      const btn = filterBtnRef.current
      if (!btn) return
      const rect = btn.getBoundingClientRect()
      const vw = window.innerWidth
      const width = Math.min(368, Math.max(292, vw - 24))
      let left = rect.left
      if (left + width > vw - 12) left = Math.max(12, vw - width - 12)
      const top = Math.min(rect.bottom + 6, Math.max(12, window.innerHeight - 160))
      setFilterPos({ top, left, width })
    }
    updatePos()
    const onPointerDown = (e: PointerEvent) => {
      const t = e.target as Node | null
      if (
        filterPopoverRef.current?.contains(t) ||
        filterBtnRef.current?.contains(t) ||
        (editingPinsRef.current && pinZoneRef.current?.contains(t))
      ) {
        return
      }
      setFilterOpen(false)
      clearMarkTooltips()
    }
    window.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('resize', updatePos)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('resize', updatePos)
    }
  }, [filterOpen])
  useLayoutEffect(() => {
    if (!viewOpen) return
    clearMarkTooltips()
    const updatePos = () => {
      const btn = viewBtnRef.current
      if (!btn) return
      const rect = btn.getBoundingClientRect()
      const vw = window.innerWidth
      const width = Math.min(340, Math.max(288, vw - 24))
      let left = rect.left
      if (left + width > vw - 12) left = Math.max(12, vw - width - 12)
      const top = Math.min(rect.bottom + 6, Math.max(12, window.innerHeight - 180))
      setViewPos({ top, left, width })
    }
    updatePos()
    const onPointerDown = (e: PointerEvent) => {
      const t = e.target as Node | null
      if (
        viewPopoverRef.current?.contains(t) ||
        viewBtnRef.current?.contains(t) ||
        (editingPinsRef.current && pinZoneRef.current?.contains(t))
      ) {
        return
      }
      setViewOpen(false)
      clearMarkTooltips()
    }
    window.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('resize', updatePos)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('resize', updatePos)
    }
  }, [viewOpen])
  useLayoutEffect(() => {
    setRenamingVinyl(null)
    setMenu(null)
    setFolderMenu(null)
    setDraftMenu(null)
    setPinCtxMenu(null)
    setCreatingFolder(false)
    setRenamingFolder(null)
    setConfirmDeleteFolder(null)
    setNewFolderName('')
    setConfirm(null)
    setDuplicateAlert(null)
    setDuplicateImport(false)
  }, [account, page])
  useLayoutEffect(() => {
    if (vaultWritable) return
    setRenamingVinyl(null)
    setMenu(null)
    setFolderMenu(null)
    setCreatingFolder(false)
    setRenamingFolder(null)
    setConfirmDeleteFolder(null)
    setNewFolderName('')
    setConfirm(null)
    setDuplicateAlert(null)
    setDuplicateImport(false)
  }, [vaultWritable])
  useEffect(() => {
    if (!failures.length) return
    const timer = window.setTimeout(() => setFailures([]), 6000)
    return () => window.clearTimeout(timer)
  }, [failures])
  useEffect(() => {
    setFailures([])
    setRenamingFolder(null)
  }, [account, scope])
  useEffect(() => {
    if (!menu && !folderMenu && !draftMenu) return
    window.dispatchEvent(new CustomEvent('formloom:clear-tooltip'))
    if (menu) menuButton.current?.focus({ preventScroll: true })
    if (folderMenu) folderMenuButton.current?.focus({ preventScroll: true })
  }, [menu, folderMenu, draftMenu])

  const baseRows = useMemo(() => rows.filter(row => {
    if (isLocalRowPendingDelete(account, row)) return false
    if (libraryPicker) {
      return eligible(row) && (row.in_game || row.archived)
    }
    return true
  }), [rows, account, libraryPicker, pendingDeleteTick])

  const visibleEditorDocs = useMemo(
    () => editorDocs.filter((doc) => !isDraftPendingDelete(String(doc.id))),
    [editorDocs, pendingDeleteTick],
  )
  const visibleCheckedDrafts = useMemo(() => {
    const visibleIds = new Set(visibleEditorDocs.map((doc) => doc.id))
    return checkedDrafts.filter((id) => visibleIds.has(id))
  }, [checkedDrafts, visibleEditorDocs])
  const displayDraftTotal = useMemo(
    () => Math.max(0, draftTotal - countPendingDraftDeletes()),
    [draftTotal, pendingDeleteTick],
  )

  const rowsBySlot = useMemo(() => {
    const map = new Map<string, Data[]>()
    for (const r of baseRows) {
      const list = map.get(r.slot)
      if (list) list.push(r)
      else map.set(r.slot, [r])
    }
    return map
  }, [baseRows])
  const inGameRows = useMemo(() => baseRows.filter(r => r.in_game), [baseRows])
  const archivedRows = useMemo(() => baseRows.filter(r => r.archived && !r.in_game), [baseRows])
  const favRowsCount = useMemo(
    () => baseRows.filter((r) => isRowFavorited(r)).length,
    [baseRows, isRowFavorited],
  )

  const recentPeeks = useCallback((list: Data[]) =>
    [...list]
      .filter(row => Boolean(row.revision || row.thumbnail_revision))
      .sort((a, b) => Number(b.recent_key || 0) - Number(a.recent_key || 0))
      .slice(0, 3)
      .map(row => <PeekThumb key={keyOf(row)} account={account} row={row} />),
  [account])

  const editorPeeks = useMemo(() =>
    visibleEditorDocs.slice(0, 3).map(doc => (
      <LibraryArtImage
        key={doc.id}
        path={'/editor/documents/' + encodeURIComponent(doc.id) + '/thumbnail'}
        version={'r' + doc.revision}
        alt=""
        fallbackSize={18}
      />
    )),
  [visibleEditorDocs])

  const activeFolderId = scope.startsWith('folder:') ? scope.slice(7) : ''
  const activeFolder = useMemo(
    () => customFolders.find(f => f.id === activeFolderId) || null,
    [customFolders, activeFolderId],
  )
  const activeParent = useMemo(
    () => (activeFolder?.parent_id ? customFolders.find(f => f.id === activeFolder.parent_id) || null : null),
    [customFolders, activeFolder],
  )
  const topFolders = useMemo(() => {
    const validIds = new Set(customFolders.map(f => f.id))
    return customFolders.filter(f => !f.parent_id || !validIds.has(f.parent_id))
  }, [customFolders])
  const childFoldersOf = (parentId: string) => customFolders.filter(f => f.parent_id === parentId)
  const orderedFolders = useMemo(() => {
    const out: Array<{ folder: CustomFolder; label: string; isChild: boolean }> = []
    for (const parent of topFolders) {
      out.push({ folder: parent, label: parent.name, isChild: false })
      for (const child of customFolders) {
        if (child.parent_id === parent.id) {
          out.push({ folder: child, label: `└ ${child.name}`, isChild: true })
        }
      }
    }
    const seen = new Set(out.map(x => x.folder.id))
    for (const f of customFolders) {
      if (!seen.has(f.id)) out.push({ folder: f, label: f.name, isChild: false })
    }
    return out
  }, [customFolders, topFolders])

  const scopeRows = useMemo(() => {
    if (activeFolder) {
      const seen = new Set<string>()
      return activeFolder.slots.flatMap(s => rowsBySlot.get(s) ?? []).filter(r => {
        const k = keyOf(r)
        if (seen.has(k)) return false
        seen.add(k)
        return true
      })
    }
    if (scope === 'in_game') return inGameRows
    if (scope === 'archived') return archivedRows
    return baseRows
  }, [activeFolder, scope, rowsBySlot, inGameRows, archivedRows, baseRows])

  const foldersBySlot = useMemo(() => {
    const map = new Map<string, CustomFolder[]>()
    for (const f of customFolders) {
      for (const s of f.slots) {
        const list = map.get(s)
        if (list) list.push(f)
        else map.set(s, [f])
      }
    }
    // Prefer more specific child folders ahead of top-level parent folders
    for (const list of map.values()) {
      list.sort((a, b) => Number(Boolean(b.parent_id)) - Number(Boolean(a.parent_id)))
    }
    return map
  }, [customFolders])

  const folderNamesBySlot = useMemo(() => {
    const map = new Map<string, string[]>()
    for (const [slot, list] of foldersBySlot.entries()) {
      map.set(slot, list.map(f => f.name))
    }
    return map
  }, [foldersBySlot])

  const formatVinylTime = (ts?: unknown) => {
    const num = Number(ts)
    if (!Number.isFinite(num) || num < 1_000_000_000) return ''
    const d = new Date(num * 1000)
    const now = new Date()
    const hh = String(d.getHours()).padStart(2, '0')
    const mm = String(d.getMinutes()).padStart(2, '0')
    if (d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()) {
      return `今天 ${hh}:${mm}`
    }
    return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')} ${hh}:${mm}`
  }

  const inGameRankBySlot = useMemo(() => {
    const map = new Map<string, number>()
    const live = rows
      .filter((r) => r.in_game)
      .sort((a, b) => (Number(b.recent_key) || 0) - (Number(a.recent_key) || 0))
    live.forEach((r, i) => map.set(r.slot, i + 1))
    return map
  }, [rows])

  const needDupCluster = dupOnly || viewOpen || pinnedControls.includes('dup')
  const { duplicateKeys, duplicateGroupCount } = useMemo(() => {
    if (!needDupCluster) {
      return { duplicateKeys: new Set<string>(), duplicateGroupCount: 0 }
    }
    const groups = new Map<string, string[]>()
    for (const r of scopeRows) {
      const k = keyOf(r)
      const norm = String(r.name || r.label || '').toLowerCase().replace(/[\s_-]*(\(\d+\)|v\d+|#\d+|副本|copy|\d+)$/g, '').trim()
      if (!norm) continue
      const list = groups.get(norm) || []
      list.push(k)
      groups.set(norm, list)
    }
    const set = new Set<string>()
    let groupCount = 0
    for (const list of groups.values()) {
      if (list.length >= 2) {
        groupCount += 1
        for (const k of list) set.add(k)
      }
    }
    return { duplicateKeys: set, duplicateGroupCount: groupCount }
  }, [needDupCluster, scopeRows])

  const needle = deferredQuery.toLocaleLowerCase().replace(/\s/g, '')
  const filtered = useMemo(() => {
    const matched = scopeRows.filter(row => {
      const folderStr = (folderNamesBySlot.get(row.slot) || []).join(' ')
      if (!(row.name + ' ' + row.label + ' ' + folderStr).toLocaleLowerCase().replace(/\s/g, '').includes(needle)) return false
      const meta = getVinylMeta(row.slot)
      if (onlyFav && !isRowFavorited(row)) return false
      if (onlyTrash && !meta?.trash) return false
      if (dupOnly && !duplicateKeys.has(keyOf(row))) return false
      if (layerBand !== 'all') {
        const lc = typeof row.layer_count === 'number' ? row.layer_count : null
        if (lc === null) return false
        if (layerBand === 'light' && lc >= 100) return false
        if (layerBand === 'mid' && (lc < 100 || lc > 600)) return false
        if (layerBand === 'heavy' && lc <= 600) return false
      }
      return true
    })
    if (sortBy === 'name' && !dupOnly) return matched
    return [...matched].sort((a, b) => {
      if (dupOnly) {
        const na = String(a.name || '').toLowerCase()
        const nb = String(b.name || '').toLowerCase()
        const cmp = na.localeCompare(nb, 'zh-CN')
        if (cmp !== 0) return cmp
      }
      if (sortBy === 'layers') {
        const la = typeof a.layer_count === 'number' ? a.layer_count : -1
        const lb = typeof b.layer_count === 'number' ? b.layer_count : -1
        if (lb !== la) return lb - la
      } else if (sortBy === 'recent') {
        const ta = Number(a.recent_key) || 0
        const tb = Number(b.recent_key) || 0
        if (tb !== ta) return tb - ta
      }
      return String(a.name || '').localeCompare(String(b.name || ''), 'zh-CN')
    })
  }, [scopeRows, needle, sortBy, folderNamesBySlot, getVinylMeta, isRowFavorited, onlyFav, onlyTrash, dupOnly, duplicateKeys, layerBand])
  const checkedSet = useMemo(() => new Set(checked), [checked])
  const selected = useMemo(
    () => filtered.filter(row => checkedSet.has(keyOf(row))),
    [filtered, checkedSet],
  )
  const count = filtered.length

  const pureFilterCount = (onlyFav ? 1 : 0) + (onlyTrash ? 1 : 0) + (layerBand !== 'all' ? 1 : 0)
  const viewNonDefault = sortBy !== 'name' || dupOnly || foldersCollapsed
  const pinnedSet = useMemo(() => new Set<MarkPinId>(pinnedControls), [pinnedControls])

  const activeFilterChips = useMemo(() => {
    const chips: Array<{ id: string; pinId?: MarkPinId; label: string; tone?: 'amber' | 'warn'; onRemove: () => void }> = []
    if (onlyFav) {
      chips.push({ id: 'fav', pinId: 'fav', label: '★ 收藏', tone: 'amber', onRemove: () => setOnlyFav(false) })
    }
    if (layerBand === 'light') {
      chips.push({ id: 'layer_light', pinId: 'size_light', label: '轻标 (<100)', onRemove: () => setLayerBand('all') })
    } else if (layerBand === 'mid') {
      chips.push({ id: 'layer_mid', pinId: 'size_mid', label: '中等 (100–600)', onRemove: () => setLayerBand('all') })
    } else if (layerBand === 'heavy') {
      chips.push({ id: 'layer_heavy', pinId: 'size_portrait', label: '立绘 (>600)', onRemove: () => setLayerBand('all') })
    }
    if (onlyTrash) {
      chips.push({ id: 'trash', pinId: 'trash', label: '待清理', tone: 'warn', onRemove: () => setOnlyTrash(false) })
    }
    if (dupOnly) {
      chips.push({ id: 'dup', pinId: 'dup', label: '按疑似重复聚组', onRemove: () => setDupOnly(false) })
    }
    return chips
  }, [onlyFav, layerBand, onlyTrash, dupOnly])

  const activeFilterCount = activeFilterChips.length
  const visibleActiveFilterChips = useMemo(
    () => activeFilterChips.filter((chip) => !chip.pinId || !pinnedSet.has(chip.pinId)),
    [activeFilterChips, pinnedSet],
  )

  const resetPureFilters = useCallback(() => {
    setOnlyFav(false)
    setLayerBand('all')
    setOnlyTrash(false)
    clearMarkTooltips()
  }, [])

  const resetAllFilters = useCallback(() => {
    setOnlyFav(false)
    setLayerBand('all')
    setOnlyTrash(false)
    setDupOnly(false)
    clearMarkTooltips()
  }, [])

  useEffect(() => {
    if (page !== 'library' || limit >= count || !tail.current) return
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) setLimit(value => Math.min(value + pageSize, count))
    }, { rootMargin: '300px' })
    observer.observe(tail.current)
    return () => observer.disconnect()
  }, [page, count, limit])

  function select(row: Data, event?: React.MouseEvent) {
    if (libraryPicker && !eligible(row)) return
    const key = keyOf(row)
    if (event?.shiftKey && lastAnchorRef.current) {
      const keys = filtered.map(keyOf)
      const from = keys.indexOf(lastAnchorRef.current)
      const to = keys.indexOf(key)
      if (from >= 0 && to >= 0) {
        const [lo, hi] = from < to ? [from, to] : [to, from]
        const slice = filtered
          .slice(lo, hi + 1)
          .filter((item) => !libraryPicker || eligible(item))
          .map(keyOf)
        setChecked((old) => {
          const next = Array.from(new Set(event.ctrlKey || event.metaKey ? [...old, ...slice] : slice)).slice(-50)
          if (!libraryPicker && !multiple && next.length > 1) setMultiple(true)
          return next
        })
        return
      }
    }
    if ((event?.ctrlKey || event?.metaKey) && !libraryPicker) {
      lastAnchorRef.current = key
      setChecked((old) => {
        const next = old.includes(key) ? old.filter((value) => value !== key) : [...old, key].slice(-50)
        if (!multiple && next.length > 1) setMultiple(true)
        return next
      })
      return
    }
    lastAnchorRef.current = key
    setChecked(old => old.includes(key) ? old.filter(value => value !== key)
      : multi ? [...old, key].slice(-50) : [key])
  }
  useEffect(() => {
    if (page !== 'library') return
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing) return
      const target = e.target as HTMLElement | null
      const inInput = !!target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)
      if (previewRow) {
        if (inInput || libraryPicker) return
        if (e.key === ' ') {
          e.preventDefault()
          setPreviewRow(null)
          return
        }
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault()
          const idx = filtered.findIndex((r) => keyOf(r) === keyOf(previewRow))
          if (idx >= 0 && filtered.length > 1) {
            const nextIdx = (idx + (e.key === 'ArrowRight' ? 1 : -1) + filtered.length) % filtered.length
            const nextRow = filtered[nextIdx]
            setPreviewRow(nextRow)
            setChecked([keyOf(nextRow)])
            lastAnchorRef.current = keyOf(nextRow)
          }
          return
        }
        return
      }
      if (e.key === 'Escape') {
        if (
          e.defaultPrevented ||
          confirm ||
          confirmDeleteFolder ||
          renamingVinyl ||
          duplicateAlert ||
          document.querySelector('[aria-modal="true"], dialog[open]')
        ) {
          return
        }
        // Priority 1: Context menus
        if (menu || folderMenu || draftMenu || pinCtxMenu) {
          e.preventDefault()
          e.stopImmediatePropagation()
          if (folderMenu) {
            window.dispatchEvent(new CustomEvent('formloom:clear-tooltip'))
            folderMenuAnchor.current?.focus({ preventScroll: true })
          }
          setMenu(null)
          setFolderMenu(null)
          setDraftMenu(null)
          setPinCtxMenu(null)
          return
        }
        // Priority 2: Filter / View popovers
        if (filterOpen) {
          e.preventDefault()
          e.stopImmediatePropagation()
          setFilterOpen(false)
          clearMarkTooltips()
          filterBtnRef.current?.focus({ preventScroll: true })
          return
        }
        if (viewOpen) {
          e.preventDefault()
          e.stopImmediatePropagation()
          setViewOpen(false)
          clearMarkTooltips()
          viewBtnRef.current?.focus({ preventScroll: true })
          return
        }
        // Priority 3: Toolbar pin edit mode
        if (editingPins) {
          e.preventDefault()
          e.stopImmediatePropagation()
          setEditingPins(false)
          clearMarkTooltips()
          return
        }
        // Priority 4: Clear selection or exit multi-select mode
        if (!inInput && !libraryPicker && (checked.length > 0 || multiple)) {
          e.preventDefault()
          e.stopImmediatePropagation()
          setChecked([])
          setCheckedDrafts([])
          setMultiple(false)
        }
        return
      }
      if (inInput || libraryPicker) return
      if (
        filterOpen ||
        viewOpen ||
        editingPins ||
        menu ||
        folderMenu ||
        draftMenu ||
        pinCtxMenu ||
        confirm ||
        confirmDeleteFolder ||
        renamingVinyl ||
        duplicateAlert ||
        document.querySelector('[aria-modal="true"], dialog[open]')
      ) {
        return
      }
      if (e.key === ' ' && !multiple && selected.length === 1 && scope !== 'editor') {
        const interactive = target instanceof Element
          ? target.closest('button, a, [role="button"], [role="switch"], [role="checkbox"], [role="tab"], [role="option"], [role="menuitem"]')
          : null
        if (interactive && !interactive.matches('.fl-lib-card, .art-slot')) return
        e.preventDefault()
        setPreviewRow(selected[0])
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [page, libraryPicker, previewRow, filtered, filterOpen, viewOpen, editingPins, menu, folderMenu, draftMenu, pinCtxMenu, confirm, confirmDeleteFolder, renamingVinyl, duplicateAlert, multiple, selected, scope, checked.length])

  function edit(targets: Data[]) {
    const refs = targets.map(row => groupRef(account, row))
    if (libraryPicker) {
      closeLibraryPicker(refs)
      return
    }
    if (!pageAvailable('06', settings)) {
      notify('当前工作区模式未开启「贴图编辑器」，请在「设置」中开启后再编辑')
      return
    }
    openEditor({ kind: 'vinyl_library', groups: refs })
  }
  async function addToFace(targets: Data[]) {
    if (!canWrite()) return
    if (!project) return
    await perform(targets, async row => {
      await mutateProject('/projects/' + project.id + '/faces/' + face + '/marks', {
        account, slot: row.slot, source_revision: row.revision, allow_online: !row.archived,
      })
    }, '已添加到' + faces.find(item => item.value === face)?.label)
  }
  async function perform(targets: Data[], task: (row: Data) => Promise<void>, verb: string) {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setFailures([])
    const errors: string[] = []
    try {
      for (const row of targets) {
        try { await task(row) }
        catch (error) { errors.push((row.name || row.label) + '：' + (error as Error).message) }
      }
      if (accountRef.current === account) setFailures(errors)
      const okCount = targets.length - errors.length
      if (errors.length === 0) {
        notify(`${verb} ${okCount} 组`)
      } else if (okCount === 0) {
        notify(`${verb}失败（共 ${errors.length} 组未完成）`)
      } else {
        notify(`${verb} ${okCount} 组，另有 ${errors.length} 组失败`)
      }
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }
  const syncVinylSnapshot = useCallback(
    (acct: string, nextRows?: Data[], nextFolders?: CustomFolder[]) => {
      if (!acct) return
      if (accountRef.current === acct) {
        const rowsSnap = nextRows ?? listCache.get(acct) ?? currentVault.current.rows
        const foldersSnap = nextFolders ?? customFoldersRef.current
        writeVinylSnapshot({
          account: acct,
          accounts: accountsRef.current,
          rows: rowsSnap,
          folders: foldersSnap,
        })
        return
      }
      const existing = readVinylSnapshot()
      if (existing?.account === acct) writeVinylSnapshot(null)
    },
    [],
  )
  async function syncSlot(acct: string, row: Data, change: 'archive' | 'restore' | 'remove' | 'delete-archive') {
    const epochs = listEpochs.current
    epochs.set(acct, (epochs.get(acct) ?? 0) + 1)
    let updated: Data[] | undefined
    try {
      updated = await api<Data[]>('/vinyl-library/' + [acct, 'slots', row.slot].map(encodeURIComponent).join('/'))
    } catch {
      // The write succeeded. Keep a confirmed local change visible while the
      // normal background reconciliation obtains the authoritative slot list.
    }
    const transform = (list: Data[]) => {
      const previous = list.filter(item => item.slot === row.slot)
      const fallback = previous.flatMap(item => {
        if (change === 'delete-archive') return item.revision === row.revision && !item.in_game ? [] : [item]
        if (change === 'remove') {
          if (!item.in_game || keyOf(item) !== keyOf(row)) return [item]
          return item.archived ? [{ ...item, in_game: false, live_revision: null }] : []
        }
        if (item.revision !== row.revision) return [item]
        return [{ ...item, archived: true, ...(change === 'restore' ? { in_game: true } : {}) }]
      })
      const slot = updated ?? fallback
      const index = list.findIndex(item => item.slot === row.slot)
      if (index < 0) return slot.length ? [...list, ...slot] : list
      return [...list.slice(0, index), ...slot, ...list.slice(index).filter(item => item.slot !== row.slot)]
    }
    const before = listCache.get(acct)
    if (before) listCache.set(acct, transform(before))
    if (accountRef.current !== acct) {
      syncVinylSnapshot(acct)
      return
    }
    const nextRows = listCache.get(acct) ?? transform(currentVault.current.rows)
    currentVault.current = { ...currentVault.current, rows: nextRows }
    setRows(nextRows)
    const valid = new Set(nextRows.map(keyOf))
    setChecked(keys => keys.filter(key => valid.has(key)))
    let nextFolders = customFoldersRef.current
    if (change === 'delete-archive' && updated?.length === 0) {
      nextFolders = nextFolders.map(folder => folder.slots.includes(row.slot)
        ? { ...folder, slots: folder.slots.filter(slot => slot !== row.slot) } : folder)
      setCustomFolders(nextFolders)
    }
    syncVinylSnapshot(acct, nextRows, nextFolders)
    setMenu(menu => menu && menu.row.slot === row.slot ? null : menu)
  }
  function canWrite() {
    if (account && account === accountRef.current && currentVault.current.vaultWritable) return true
    notify('贴图库暂不可写或账号已切换，请刷新后重试')
    return false
  }
  function requiresGameWrite(action: Action, targets: Data[], deletion?: DeleteTarget): boolean {
    if (action === 'restore' || action === 'archive-delete') return true
    if (action === 'delete') {
      if (deletion === 'local') return false
      return targets.some(row => Boolean(row.in_game))
    }
    return false
  }
  function checkedTargets(action: Action, targets: Data[], owner = account, deletion?: DeleteTarget) {
    if (owner !== account || !canWrite()) return null
    if (gameRunning && requiresGameWrite(action, targets, deletion)) {
      notify(gameWriteBlockedReason)
      return null
    }
    const latest = new Map(currentVault.current.rows.map(row => [keyOf(row), row]))
    const result: Data[] = []
    for (const row of targets) {
      const next = latest.get(keyOf(row))
      if (!next || next.live_revision !== row.live_revision || next.revision !== row.revision ||
          next.in_game !== row.in_game || next.archived !== row.archived || !canDo(action, next)) {
        notify('贴图或权限已变化，请刷新后重新选择')
        return null
      }
      result.push(next)
    }
    return result
  }
  const syncSlotRef = useRef(syncSlot)
  syncSlotRef.current = syncSlot
  useEffect(() => {
    const hooks: MarkLibraryInstanceHooks = {
      getEditorWorkspaceId: () => editorWorkspaceRef.current?.id ?? null,
      onPendingTick: () => setPendingDeleteTick((n) => n + 1),
      onDraftsCommitted: (removedIds) => {
        draftEpoch.current += 1
        setEditorDocs((list) => list.filter((item) => !removedIds.has(String(item.id))))
        setCheckedDrafts((ids) => ids.filter((id) => !removedIds.has(id)))
        setDraftTotal((total) => Math.max(0, total - removedIds.size))
        setRefresh((n) => n + 1)
      },
      onLocalRowsCommitted: async (acct, removedRows) => {
        for (const row of removedRows) {
          await syncSlotRef.current(acct, row, 'delete-archive')
        }
      },
      onFailures: (errors, acct) => {
        if (!acct || accountRef.current === acct) setFailures(errors)
      },
    }
    activeMarkLibraryInstances.add(hooks)
    const unsubPending = subscribePendingDeletes(() => setPendingDeleteTick((n) => n + 1))
    const onExternalDraftDeleted = (e: Event) => {
      const ids = (e as CustomEvent<string[]>).detail
      if (!Array.isArray(ids) || !ids.length) return
      hooks.onDraftsCommitted(new Set(ids.map(String)))
    }
    window.addEventListener('formloom:sticker-drafts-deleted', onExternalDraftDeleted)
    const unverified = [
      ...consumeUnverifiedExitDeletes('mark-local:'),
      ...consumeUnverifiedExitDeletes('mark-local-batch:'),
      ...consumeUnverifiedExitDeletes('mark-draft:'),
      ...consumeUnverifiedExitDeletes('mark-draft-batch:'),
    ]
    if (unverified.length > 0) {
      notify('上次退出时有未确认的删除操作，已为您刷新贴图库最新状态')
    }
    return () => {
      activeMarkLibraryInstances.delete(hooks)
      unsubPending()
      window.removeEventListener('formloom:sticker-drafts-deleted', onExternalDraftDeleted)
    }
  }, [])
  function scheduleLocalRowsUndoDelete(acct: string, targets: Data[]) {
    const fresh = targets.filter((row) => !isLocalRowPendingDelete(acct, row))
    if (!fresh.length) return
    const allPureLocal = fresh.every((row) =>
      Boolean(row.archived && !row.in_game && typeof row.revision === 'string' && row.revision.trim()),
    )
    if (!allPureLocal) {
      setConfirm({ action: 'delete', rows: targets, account: acct })
      return
    }
    const key =
      fresh.length === 1
        ? localRowUndoKey(acct, fresh[0])
        : `${LOCAL_BATCH_UNDO_PREFIX}${acct}:${fresh.map(keyOf).sort().join(',')}`
    const names = fresh.map((row) => String(row.name || row.label || '未命名贴图'))
    const label =
      fresh.length === 1
        ? `已从本地库删除「${names[0]}」`
        : `已从本地库删除 ${fresh.length} 组贴图`
    const detail =
      fresh.length === 1
        ? (typeof fresh[0].layer_count === 'number' ? `${fresh[0].layer_count} 层` : undefined)
        : (fresh.length > 2 ? `${names.slice(0, 2).join('、')} 等 ${fresh.length} 组` : names.join('、'))
    const rowIds = fresh.map((row) => localPendingRowId(acct, row))
    const rowKeySet = new Set(fresh.map(keyOf))
    const removePendingLocalIds = (ids?: Set<string>) => {
      if (!ids) {
        pendingLocalRegistry.delete(key)
        return
      }
      const cur = pendingLocalRegistry.get(key)
      if (!cur) return
      for (const id of ids) cur.delete(id)
      if (cur.size === 0) pendingLocalRegistry.delete(key)
    }
    scheduleUndoableDelete({
      key,
      label,
      detail,
      durationMs: 5000,
      payload: { account: acct, rows: fresh },
      onOptimisticRemove: () => {
        pendingLocalRegistry.set(key, new Set(rowIds))
        setChecked((keys) => keys.filter((k) => !rowKeySet.has(k)))
        setPreviewRow((cur) => (cur && rowKeySet.has(keyOf(cur)) ? null : cur))
        setMenu((cur) => (cur && rowKeySet.has(keyOf(cur.row)) ? null : cur))
        setPendingDeleteTick((n) => n + 1)
      },
      onRestore: () => {
        pendingLocalRegistry.delete(key)
        notifyMarkLibraryPendingTick()
      },
      onCommit: async () => {
        if (accountRef.current === acct && !currentVault.current.vaultWritable) {
          throw Error('本地备份库暂不可写，已恢复贴图')
        }
        const removedRows: Data[] = []
        const removedRowIds = new Set<string>()
        const failed: string[] = []
        const uncertain: string[] = []
        for (const row of fresh) {
          const title = String(row.name || row.label || '未命名贴图')
          const fullRevision = typeof row.revision === 'string' && row.revision.trim() ? row.revision.trim() : ''
          if (!fullRevision) {
            failed.push(`${title}：贴图缺少完整内容版本，请刷新贴图库后重试`)
            continue
          }
          try {
            await api(pathOf(acct, row, fullRevision) + '/delete-archived', {})
            removedRows.push(row)
            removedRowIds.add(localPendingRowId(acct, row))
          } catch (err) {
            const msg = `${title}：${(err as Error).message || String(err)}`
            if (isUncertainDeleteError(err)) {
              uncertain.push(msg)
            } else {
              failed.push(msg)
            }
          }
        }
        const problems = [...uncertain, ...failed]
        if (removedRows.length > 0) {
          removePendingLocalIds(problems.length === 0 ? undefined : removedRowIds)
          await applyCommittedLocalDeletes(acct, removedRows)
          dispatchTelemetryDirty()
        }
        if (problems.length > 0) {
          notifyMarkLibraryFailures(problems, acct)
          if (uncertain.length > 0) {
            setRefresh((n) => n + 1)
          }
          throw new PartialDeleteError(
            removedRows.length,
            failed.length,
            problems.length === 1 ? problems[0] : `${problems.length} 组本地贴图删除未全部确认`,
            uncertain.length,
          )
        }
      },
      onCommitSuccess: () => {
        pendingLocalRegistry.delete(key)
        notifyMarkLibraryPendingTick()
      },
      onCommitError: () => {
        pendingLocalRegistry.delete(key)
        notifyMarkLibraryPendingTick()
      },
    })
  }
  function run(action: Action, targets: Data[]) {
    const fresh = checkedTargets(action, targets)
    if (!fresh) return
    setMenu(null)
    if (action === 'delete') {
      const pureLocalOnly =
        fresh.length > 0 &&
        fresh.every((row) =>
          Boolean(row.archived && !row.in_game && typeof row.revision === 'string' && row.revision.trim()),
        )
      if (pureLocalOnly) {
        scheduleLocalRowsUndoDelete(account, fresh)
        return
      }
      setConfirm({ action, rows: fresh, account })
      return
    }
    if (action === 'archive-delete') {
      setConfirm({ action, rows: fresh, account })
      return
    }
    void execute(action, fresh)
  }
  async function execute(action: Action, targets: Data[], deletion?: DeleteTarget) {
    const fresh = checkedTargets(action, targets, account, deletion)
    if (!fresh) return
    targets = fresh
    if (action === 'delete') {
      if (!deletion) return
      if (deletion === 'game') targets = targets.filter(row => row.in_game)
      if (deletion === 'local') targets = targets.filter(row => row.archived && !row.in_game)
      if (!targets.length) return
    }
    await perform(targets, async row => {
      if (!checkedTargets(action, [row], account, deletion)) throw Error('贴图已变化，操作已停止')
      const fullRevision = typeof row.revision === 'string' && row.revision.trim() ? row.revision.trim() : ''
      const path = fullRevision ? pathOf(account, row, fullRevision) : ''
      if (action === 'archive' || action === 'archive-delete') {
        if (!path) throw Error('贴图缺少完整内容版本，请刷新贴图库后重试')
        await api(path + '/archive', {})
        await syncSlot(account, row, 'archive')
      }
      if (action === 'archive-delete') {
        if (!canWrite()) throw Error('已停止移出游戏存档')
        if (!path) throw Error('贴图缺少完整内容版本，请刷新贴图库后重试')
        await api(path + '/remove-from-game', {})
        await syncSlot(account, { ...row, archived: true }, 'remove')
      }
      if (action === 'delete') {
        if (row.archived && !row.in_game && deletion !== 'game') {
          if (!path) throw Error('贴图缺少完整内容版本，请刷新贴图库后重试')
          await api(path + '/delete-archived', {})
          await syncSlot(account, row, 'delete-archive')
        } else if (row.in_game && deletion !== 'local') {
          // Prefer full content revision (`/delete-verified`) whenever available so backend
          // enforces full-bytes SHA-256 verification instead of stat-only live_stamp matching.
          if (path && row.verified_original !== false) {
            await api(path + '/delete-verified', {})
          } else if (row.live_revision) {
            await api(pathOf(account, row, row.live_revision) + '/delete-current', {})
          } else {
            throw Error('贴图缺少完整内容版本，请刷新贴图库后重试')
          }
          await syncSlot(account, row, 'remove')
          if (deletion === 'both' && row.archived && path) {
            try {
              if (!canWrite()) throw Error('已停止删除本地备份')
              await api(path + '/delete-archived', {})
              await syncSlot(account, { ...row, in_game: false }, 'delete-archive')
            } catch (error) {
              throw Error('已从游戏移出，本地备份未删除。' + (error as Error).message)
            }
          }
        }
      }
      if (action === 'restore') {
        if (!path) throw Error('贴图缺少完整内容版本，请刷新贴图库后重试')
        const restored = await api(path + '/restore', {})
        await syncSlot(account, { ...row, slot: restored.slot ?? row.slot, revision: restored.revision ?? row.revision }, 'restore')
      }
    }, deletion === 'game' ? '已从游戏移出' : deletion === 'local' ? '已从本地库删除' : actionText[action])
  }
  function scheduleDeleteDrafts(docs: Data[]) {
    const freshDocs = docs.filter((doc) => doc?.id && !isDraftPendingDelete(String(doc.id)))
    if (!freshDocs.length) return
    const editingDoc = freshDocs.find((doc) => editorWorkspaceRef.current?.id === doc.id)
    if (editingDoc) {
      notify(
        freshDocs.length === 1
          ? '当前正在编辑此草稿，请先切换或关闭后再删除'
          : `所选草稿包含正在编辑的「${draftTitle(editingDoc)}」，请先切换或关闭后再删除`,
      )
      return
    }
    const missingRev = freshDocs.some((doc) => typeof doc.revision !== 'number')
    if (missingRev) {
      notify('部分草稿缺少版本号，请先刷新贴图库后再删除')
      return
    }
    const docIds = freshDocs.map((doc) => String(doc.id))
    const docIdSet = new Set(docIds)
    const titleMap = new Map(freshDocs.map((doc) => [String(doc.id), draftTitle(doc)]))
    const key =
      freshDocs.length === 1
        ? draftUndoKey(docIds[0])
        : `${DRAFT_BATCH_UNDO_PREFIX}${[...docIds].sort().join(',')}`
    const label =
      freshDocs.length === 1
        ? `已删除草稿「${titleMap.get(docIds[0])}」`
        : `已删除 ${freshDocs.length} 份编辑器草稿`
    const detail =
      freshDocs.length === 1
        ? `${freshDocs[0].layer_count} 层 · r${freshDocs[0].revision}`
        : (() => {
            const names = freshDocs.slice(0, 2).map((doc) => titleMap.get(String(doc.id)) || '草稿').join('、')
            return freshDocs.length > 2 ? `${names} 等 ${freshDocs.length} 份` : names
          })()
    const removePendingDraftIds = (ids?: Set<string>) => {
      if (!ids) {
        pendingDraftRegistry.delete(key)
        return
      }
      const cur = pendingDraftRegistry.get(key)
      if (!cur) return
      for (const id of ids) cur.delete(id)
      if (cur.size === 0) pendingDraftRegistry.delete(key)
    }
    scheduleUndoableDelete({
      key,
      label,
      detail,
      durationMs: 5000,
      payload: { docs: freshDocs },
      onOptimisticRemove: () => {
        pendingDraftRegistry.set(key, new Set(docIds))
        setCheckedDrafts((ids) => ids.filter((id) => !docIdSet.has(id)))
        setPendingDeleteTick((n) => n + 1)
      },
      onRestore: () => {
        pendingDraftRegistry.delete(key)
        notifyMarkLibraryPendingTick()
      },
      onCommit: async () => {
        const removedIds = new Set<string>()
        const failed: string[] = []
        const uncertain: string[] = []
        for (const doc of freshDocs) {
          const id = String(doc.id)
          const title = titleMap.get(id) || '草稿'
          if (getActiveEditorWorkspaceId() === id) {
            failed.push(`${title}：当前正在编辑此草稿，无法删除`)
            continue
          }
          const expectedRevision = typeof doc.revision === 'number' ? doc.revision : undefined
          if (expectedRevision === undefined) {
            failed.push(`${title}：缺少草稿版本号，请刷新后再试`)
            continue
          }
          try {
            await api(
              '/editor/documents/' + encodeURIComponent(id) + '/delete',
              { revision: expectedRevision },
            )
            removedIds.add(id)
          } catch (err) {
            const msg = `${title}：${(err as Error).message || String(err)}`
            if (isUncertainDeleteError(err)) {
              uncertain.push(msg)
            } else {
              failed.push(msg)
            }
          }
        }
        const problems = [...uncertain, ...failed]
        if (removedIds.size > 0) {
          removePendingDraftIds(problems.length === 0 ? undefined : removedIds)
          notifyMarkLibraryDraftsCommitted(removedIds)
          window.dispatchEvent(new CustomEvent('formloom:sticker-drafts-deleted', { detail: [...removedIds] }))
          dispatchTelemetryDirty()
        }
        if (problems.length > 0) {
          notifyMarkLibraryFailures(problems)
          if (uncertain.length > 0) {
            setRefresh((n) => n + 1)
          }
          throw new PartialDeleteError(
            removedIds.size,
            failed.length,
            problems.length === 1 ? problems[0] : `${problems.length} 份编辑器草稿删除未全部确认`,
            uncertain.length,
          )
        }
      },
      onCommitSuccess: () => {
        pendingDraftRegistry.delete(key)
        notifyMarkLibraryPendingTick()
      },
      onCommitError: () => {
        pendingDraftRegistry.delete(key)
        notifyMarkLibraryPendingTick()
      },
    })
  }

  const bumpAccountEpoch = (reqAccount: string) => {
    refreshSequence.current += 1
    listEpochs.current.set(reqAccount, (listEpochs.current.get(reqAccount) || 0) + 1)
  }

  async function handleCreateFolder(parentId?: string | null) {
    if (!canWrite()) return
    const reqAccount = account
    const clean = newFolderName.trim()
    if (!clean || busyRef.current || !reqAccount) return
    busyRef.current = true
    setBusy(true)
    bumpAccountEpoch(reqAccount)
    try {
      const payload = parentId ? { name: clean, parent_id: parentId } : { name: clean }
      const created = await api<CustomFolder>('/vinyl-library/' + encodeURIComponent(reqAccount) + '/folders', payload)
      bumpAccountEpoch(reqAccount)
      if (accountRef.current === reqAccount) {
        const nextFolders = [...customFoldersRef.current, created]
        setCustomFolders(nextFolders)
        syncVinylSnapshot(reqAccount, undefined, nextFolders)
        setNewFolderName('')
        setCreatingFolder(false)
        setScope('folder:' + created.id)
      } else {
        syncVinylSnapshot(reqAccount)
      }
      notify(parentId ? `已新建子文件夹「${created.name}」` : `已新建文件夹「${created.name}」`)
    } catch (err) {
      notify('新建文件夹失败 · ' + ((err as Error).message || String(err)))
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  async function handleRenameFolder() {
    if (!canWrite()) return
    const reqAccount = account
    const targetFolder = renamingFolder
    if (!targetFolder || busyRef.current || !reqAccount) return
    const clean = targetFolder.name.trim()
    if (!clean) {
      setRenamingFolder(null)
      return
    }
    busyRef.current = true
    setBusy(true)
    bumpAccountEpoch(reqAccount)
    try {
      const res = await api<{ id: string; name: string }>(
        '/vinyl-library/' + encodeURIComponent(reqAccount) + '/folders/' + encodeURIComponent(targetFolder.id) + '/rename',
        { name: clean },
      )
      bumpAccountEpoch(reqAccount)
      if (accountRef.current === reqAccount) {
        const nextFolders = customFoldersRef.current.map(f => (f.id === res.id ? { ...f, name: res.name } : f))
        setCustomFolders(nextFolders)
        syncVinylSnapshot(reqAccount, undefined, nextFolders)
        setRenamingFolder(null)
      } else {
        syncVinylSnapshot(reqAccount)
      }
      notify(`已重命名为「${res.name}」`)
    } catch (err) {
      notify('重命名失败 · ' + ((err as Error).message || String(err)))
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  async function handleRenameVinyl() {
    if (!canWrite()) return
    const reqAccount = account
    if (!renamingVinyl || busyRef.current || !reqAccount) return
    const row = renamingVinyl.row
    if (row.in_game && gameRunning) {
      notify(gameWriteBlockedReason)
      return
    }
    const clean = renamingVinyl.name.trim()
    if (!clean || clean.length > 11) {
      notify('贴图名称须为 1–11 个字符')
      return
    }
    const rev = row.revision
    if (!rev) {
      notify('当前贴图尚未完成原创校验，无法重命名')
      return
    }
    busyRef.current = true
    setBusy(true)
    bumpAccountEpoch(reqAccount)
    try {
      const res = await api<{ slot: string; name: string; revision: string; in_game_updated?: boolean; unchanged?: boolean }>(
        pathOf(reqAccount, row, rev) + '/rename',
        { name: clean },
      )
      setRenamingVinyl(null)
      if (res.unchanged) {
        notify('名称未改变')
        return
      }
      bumpAccountEpoch(reqAccount)
      listCache.delete(reqAccount)
      const existingSnap = readVinylSnapshot()
      if (existingSnap?.account === reqAccount) writeVinylSnapshot(null)
      if (accountRef.current === reqAccount) {
        setChecked([])
        setRefresh(n => n + 1)
      }
      notify(res.in_game_updated ? `已重命名为「${res.name}」（已同步游戏存档）` : `已重命名为「${res.name}」`)
    } catch (err) {
      notify('重命名失败 · ' + ((err as Error).message || String(err)))
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  async function moveSlotsBetweenFolders(fromFolder: CustomFolder, toFolder: CustomFolder, slots: string[]) {
    if (!canWrite()) return
    const reqAccount = account
    const uniqueSlots = Array.from(new Set(slots.filter(Boolean)))
    if (!uniqueSlots.length || busyRef.current || !reqAccount) return
    busyRef.current = true
    setBusy(true)
    bumpAccountEpoch(reqAccount)
    try {
      await api('/vinyl-library/' + encodeURIComponent(reqAccount) + '/folders/' + encodeURIComponent(toFolder.id) + '/items', {
        slots: uniqueSlots,
        action: 'add',
      })
      if (!canWrite() || accountRef.current !== reqAccount) throw Error('已停止从原文件夹移出')
      await api('/vinyl-library/' + encodeURIComponent(reqAccount) + '/folders/' + encodeURIComponent(fromFolder.id) + '/items', {
        slots: uniqueSlots,
        action: 'remove',
      })
      bumpAccountEpoch(reqAccount)
      if (accountRef.current === reqAccount) {
        const nextFolders = customFoldersRef.current.map(f => {
          if (f.id === toFolder.id) {
            return { ...f, slots: Array.from(new Set([...uniqueSlots, ...f.slots])) }
          }
          if (f.id === fromFolder.id) {
            return { ...f, slots: f.slots.filter(s => !uniqueSlots.includes(s)) }
          }
          return f
        })
        setCustomFolders(nextFolders)
        syncVinylSnapshot(reqAccount, undefined, nextFolders)
      } else {
        syncVinylSnapshot(reqAccount)
      }
      notify(`已将 ${uniqueSlots.length} 组移入「${toFolder.name}」`)
    } catch (err) {
      bumpAccountEpoch(reqAccount)
      const existingSnap = readVinylSnapshot()
      if (existingSnap?.account === reqAccount) writeVinylSnapshot(null)
      if (accountRef.current === reqAccount) setRefresh(n => n + 1)
      notify('移动贴图失败 · ' + ((err as Error).message || String(err)))
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  async function handleDeleteFolder(folder: CustomFolder) {
    if (!canWrite()) return
    const reqAccount = account
    if (busyRef.current || !reqAccount) return
    setFolderMenu(null)
    busyRef.current = true
    setBusy(true)
    bumpAccountEpoch(reqAccount)
    try {
      await api('/vinyl-library/' + encodeURIComponent(reqAccount) + '/folders/' + encodeURIComponent(folder.id) + '/delete', {})
      bumpAccountEpoch(reqAccount)
      if (accountRef.current === reqAccount) {
        const nextFolders = customFoldersRef.current
          .filter(f => f.id !== folder.id)
          .map(f => (f.parent_id === folder.id ? { ...f, parent_id: null } : f))
        setCustomFolders(nextFolders)
        syncVinylSnapshot(reqAccount, undefined, nextFolders)
        setScope(cur => (cur === 'folder:' + folder.id ? (folder.parent_id ? 'folder:' + folder.parent_id : 'all') : cur))
      } else {
        syncVinylSnapshot(reqAccount)
      }
      notify(`已删除文件夹「${folder.name}」（贴图与子文件夹均已保留）`)
    } catch (err) {
      notify('删除文件夹失败 · ' + ((err as Error).message || String(err)))
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  async function modifyFolderItems(folderId: string, folderName: string, slots: string[], action: 'add' | 'remove') {
    if (!canWrite()) return
    const reqAccount = account
    const uniqueSlots = Array.from(new Set(slots.filter(Boolean)))
    if (!uniqueSlots.length || busyRef.current || !reqAccount) return
    setMenu(null)
    busyRef.current = true
    setBusy(true)
    bumpAccountEpoch(reqAccount)
    try {
      await api('/vinyl-library/' + encodeURIComponent(reqAccount) + '/folders/' + encodeURIComponent(folderId) + '/items', {
        slots: uniqueSlots,
        action,
      })
      bumpAccountEpoch(reqAccount)
      if (accountRef.current === reqAccount) {
        const nextFolders = customFoldersRef.current.map(f => {
          if (f.id !== folderId) return f
          return {
            ...f,
            slots: action === 'add'
              ? Array.from(new Set([...uniqueSlots, ...f.slots]))
              : f.slots.filter(s => !uniqueSlots.includes(s)),
          }
        })
        setCustomFolders(nextFolders)
        syncVinylSnapshot(reqAccount, undefined, nextFolders)
        setRefresh(n => n + 1)
      } else {
        syncVinylSnapshot(reqAccount)
      }
      notify(
        action === 'add'
          ? `已将 ${uniqueSlots.length} 组贴图归入「${folderName}」`
          : `已从「${folderName}」移出 ${uniqueSlots.length} 组贴图`,
      )
    } catch (err) {
      notify('更新文件夹失败 · ' + ((err as Error).message || String(err)))
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  async function importSinglePayload(
    reqAccount: string,
    payload: VinylImportPayload,
    duplicate = false,
  ): Promise<{
    resolvedAccount: string
    targetFolderId?: string
    addedCount: number
    existingCount: number
    existingItems: Data[]
    name?: string
    format?: string
    layers?: number
    duplicatePayload?: VinylImportPayload
  }> {
    const targetFolderId = payload.folder_id ?? (activeFolder ? activeFolder.id : undefined)
    const res = await api<Data>('/vinyl-library/import', {
      ...payload,
      account: reqAccount,
      folder_id: targetFolderId,
      deduplicate: !duplicate,
    })
    const resolvedAccount = String(res.account || reqAccount)
    const addedCount = Number(res.count || 0)
    const existingCount = Number(res.existing_count || 0)
    const existingItems = Array.isArray(res.existing) ? res.existing : []
    const dupPayload: VinylImportPayload | undefined = existingCount > 0 ? { ...payload, folder_id: targetFolderId } : undefined
    return {
      resolvedAccount,
      targetFolderId,
      addedCount,
      existingCount,
      existingItems,
      name: res.name ? String(res.name) : undefined,
      format: res.format ? String(res.format) : undefined,
      layers: typeof res.layers === 'number' ? res.layers : undefined,
      duplicatePayload: dupPayload,
    }
  }

  async function runImportBatch(
    payloads: VinylImportPayload[],
    duplicate = false,
    opts?: { targetFolderId?: string },
  ) {
    if (busyRef.current || !payloads.length) return
    if (!canWrite()) return
    const reqAccount = account
    if (!reqAccount || reqAccount !== accountRef.current) {
      notify('请先选择要导入的贴图库')
      return
    }
    busyRef.current = true
    setBusy(true)
    bumpAccountEpoch(reqAccount)
    let totalAdded = 0
    let totalExisting = 0
    let totalLayers = 0
    let lastSingle: { name?: string; format?: string; layers?: number } | null = null
    let lastResolvedAccount = reqAccount
    let lastFolderId = opts?.targetFolderId ?? payloads[0]?.folder_id ?? (activeFolder ? activeFolder.id : undefined)
    const allExistingItems: Data[] = []
    const dupPayloads: VinylImportPayload[] = []
    const failedNames: string[] = []
    const touchedAccounts = new Set<string>([reqAccount])
    try {
      for (const payload of payloads) {
        try {
          const itemPayload = opts?.targetFolderId && !payload.folder_id
            ? { ...payload, folder_id: opts.targetFolderId }
            : payload
          const result = await importSinglePayload(reqAccount, itemPayload, duplicate)
          touchedAccounts.add(result.resolvedAccount)
          lastResolvedAccount = result.resolvedAccount
          if (result.targetFolderId) lastFolderId = result.targetFolderId
          totalAdded += result.addedCount
          totalExisting += result.existingCount
          if (typeof result.layers === 'number') totalLayers += result.layers
          lastSingle = { name: result.name, format: result.format, layers: result.layers }
          if (result.existingItems.length) allExistingItems.push(...result.existingItems)
          if (result.duplicatePayload) dupPayloads.push(result.duplicatePayload)
        } catch (err) {
          failedNames.push(`${payload.filename}：${(err as Error).message || String(err)}`)
        }
      }
      for (const acct of touchedAccounts) {
        bumpAccountEpoch(acct)
        listCache.delete(acct)
        const existingSnap = readVinylSnapshot()
        if (existingSnap?.account === acct) writeVinylSnapshot(null)
      }
      if (accountRef.current === reqAccount) {
        if (lastResolvedAccount && lastResolvedAccount !== reqAccount) setAccount(lastResolvedAccount)
        if (totalAdded > 0) {
          if (lastFolderId) setScope('folder:' + lastFolderId)
          else if (scope === 'in_game' || scope === 'editor') setScope('archived')
        }
        if (totalAdded > 0 || totalExisting > 0) {
          setRefresh((n) => n + 1)
        }
        setDuplicateImport(totalExisting > 0)
        if (failedNames.length > 0) setFailures(failedNames)
        const clock = new Date().toLocaleTimeString('zh-CN', { hour12: false })
        const detailLabel = payloads.length === 1 ? payloads[0].filename : `${payloads.length} 个文件`
        if (totalExisting > 0) {
          const status = totalAdded > 0
            ? `已导入 ${totalAdded} 个，另有 ${totalExisting} 个已存在并跳过`
            : `检测到 ${totalExisting} 个重复图组，未重复导入`
          notify(status)
          saveImportReceipt({
            account: lastResolvedAccount,
            time: clock,
            summary: totalAdded > 0
              ? `部分导入成功：新增 ${totalAdded} 个，跳过 ${totalExisting} 个重复项`
              : `未新增：${totalExisting} 个图组已在贴图库中存在`,
            detail: detailLabel,
            tone: 'warn',
          })
          if (dupPayloads.length > 0) {
            setDuplicateAlert({
              payloads: dupPayloads,
              addedCount: totalAdded,
              existingCount: totalExisting,
              existingItems: allExistingItems,
            })
          }
        } else if (totalAdded > 0) {
          const summary = totalAdded === 1 && payloads.length === 1 && lastSingle?.name
            ? `导入成功：「${lastSingle.name}」（${lastSingle.format || '图组'} · ${lastSingle.layers ?? totalLayers} 层）`
            : `导入成功：已导入 ${totalAdded} 个图组${totalLayers > 0 ? `（共 ${totalLayers} 层）` : ''}`
          notify(failedNames.length ? `${summary}，另有 ${failedNames.length} 个文件失败` : summary)
          saveImportReceipt({
            account: lastResolvedAccount,
            time: clock,
            summary,
            detail: detailLabel,
            tone: failedNames.length ? 'warn' : 'ok',
          })
        } else if (failedNames.length > 0) {
          notify('导入贴图失败 · ' + failedNames[0])
        }
        if (opts?.targetFolderId && (totalAdded > 0 || totalExisting > 0)) {
          pulseFolderDrop(opts.targetFolderId)
        }
      }
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  async function handleImportPayload(payload: VinylImportPayload, duplicate = false) {
    await runImportBatch([payload], duplicate)
  }

  async function handleBatchDropImport(fileList: FileList | File[], targetFolderId?: string) {
    if (!canWrite()) return
    const files = Array.from(fileList || []).filter((f) => Boolean(f))
    if (!files.length || busyRef.current) return
    const payloads: VinylImportPayload[] = []
    for (const f of files) {
      const buf = new Uint8Array(await f.arrayBuffer())
      payloads.push({
        data_base64: fileToBase64(buf),
        filename: f.name,
        ...(targetFolderId ? { folder_id: targetFolderId } : {}),
      })
    }
    await runImportBatch(payloads, false, { targetFolderId })
  }
  async function handleImportClick(targetFolderId?: string, duplicate = false) {
    if (!canWrite()) return
    if (busyRef.current) return
    try {
      const picked = await pickVinylImportSource()
      if (!picked) return
      await handleImportPayload({ ...picked, folder_id: targetFolderId }, duplicate)
    } catch (err) {
      notify('选择文件失败 · ' + ((err as Error).message || String(err)))
    }
  }

  function openFolderMenu(e: React.MouseEvent, folder: CustomFolder) {
    e.preventDefault()
    e.stopPropagation()
    setMenu(null)
    setDraftMenu(null)
    folderMenuAnchor.current = e.currentTarget instanceof HTMLElement ? e.currentTarget : null
    const anchor = e.type === 'click' && e.detail === 0 ? e.currentTarget.getBoundingClientRect() : null
    setFolderMenu({
      kind: 'custom',
      folder,
      x: Math.min(anchor?.left ?? e.clientX, innerWidth - 216),
      y: Math.min(anchor?.bottom ?? e.clientY, innerHeight - 190),
    })
  }
  function openBuiltinFolderMenu(e: React.MouseEvent, targetScope: BuiltinFolderKey, title: string) {
    if (libraryPicker) return
    e.preventDefault()
    e.stopPropagation()
    setMenu(null)
    setDraftMenu(null)
    folderMenuAnchor.current = e.currentTarget instanceof HTMLElement ? e.currentTarget : null
    setFolderMenu({
      kind: 'builtin',
      scope: targetScope,
      title,
      x: Math.min(e.clientX, innerWidth - 216),
      y: Math.min(e.clientY, innerHeight - 190),
    })
  }

  const [dragOver, setDragOver] = useState(false)
  const canRead = !busy && !error && !!account
  const safe = canRead && vaultWritable

  const getPinMeta = (id: MarkPinId): {
    label: string
    active: boolean
    tone?: 'amber' | 'warn'
    tooltip: string
    onToggle: () => void
  } => {
    switch (id) {
      case 'fav':
        return {
          label: '★ 收藏',
          active: onlyFav,
          tone: 'amber',
          tooltip: onlyFav ? '已筛选收藏贴图（拖动排序，右键取消固定）' : '仅看收藏贴图（拖动排序，右键取消固定）',
          onToggle: () => setOnlyFav((v) => !v),
        }
      case 'trash':
        return {
          label: '待清理',
          active: onlyTrash,
          tone: 'warn',
          tooltip: onlyTrash ? '已筛选待清理贴图（拖动排序，右键取消固定）' : '仅看待清理贴图（拖动排序，右键取消固定）',
          onToggle: () => setOnlyTrash((v) => !v),
        }
      case 'size_light':
        return {
          label: '轻标',
          active: layerBand === 'light',
          tooltip: '筛选轻标 (<100 层)（拖动排序，右键取消固定）',
          onToggle: () => setLayerBand((v) => (v === 'light' ? 'all' : 'light')),
        }
      case 'size_mid':
        return {
          label: '中等',
          active: layerBand === 'mid',
          tooltip: '筛选中等 (100–600 层)（拖动排序，右键取消固定）',
          onToggle: () => setLayerBand((v) => (v === 'mid' ? 'all' : 'mid')),
        }
      case 'size_portrait':
        return {
          label: '立绘',
          active: layerBand === 'heavy',
          tooltip: '筛选立绘 (>600 层)（拖动排序，右键取消固定）',
          onToggle: () => setLayerBand((v) => (v === 'heavy' ? 'all' : 'heavy')),
        }
      case 'dup':
        return {
          label: duplicateGroupCount > 0 ? `查重复 (${duplicateGroupCount})` : '查重复',
          active: dupOnly,
          tooltip: '切换按疑似重复聚组展示（拖动排序，右键取消固定）',
          onToggle: () => setDupOnly((v) => !v),
        }
      case 'folders':
        return {
          label: foldersCollapsed ? '展开文件夹' : '文件夹',
          active: !foldersCollapsed,
          tooltip: foldersCollapsed ? '展开文件夹货架（拖动排序，右键取消固定）' : '收起文件夹货架（拖动排序，右键取消固定）',
          onToggle: () => setFoldersCollapsed((v) => !v),
        }
    }
  }

  const renderPinnableChip = ({
    pinId,
    label,
    countBadge,
    active,
    tone,
    onClick,
  }: {
    pinId: MarkPinId
    label: string
    countBadge?: ReactNode
    active: boolean
    tone?: 'amber' | 'warn'
    onClick: () => void
  }) => {
    const pinned = pinnedControls.includes(pinId)
    const isFullUnpinned = !pinned && pinnedControls.length >= MAX_PINNED
    const isDraggingThis = draggingPin?.id === pinId && draggingPin.from === 'popover'
    return (
      <div
        key={pinId}
        className={`fl-lib-pinnable-chip${active && !editingPins ? ' active' : ''}${tone && !editingPins ? ` is-${tone}` : ''}${pinned ? ' is-pinned' : ''}${editingPins ? ' is-edit-mode' : ''}${editingPins && isFullUnpinned ? ' is-edit-muted' : ''}${isDraggingThis ? ' is-dragging' : ''}`}
        draggable
        onDragStart={(e) => startPinDrag(e, pinId, 'popover')}
        onDragEnd={() => {
          setDraggingPin(null)
          setPinZoneOver(false)
          setPinReorderOver(null)
        }}
      >
        <button
          type="button"
          className="fl-lib-pinnable-main"
          aria-pressed={editingPins ? pinned : active}
          onClick={() => {
            if (editingPins) {
              togglePinControl(pinId)
              return
            }
            onClick()
          }}
        >
          <span>{label}</span>
          {countBadge !== undefined && countBadge !== null && (
            <span className="fl-lib-pop-cnt">{countBadge}</span>
          )}
        </button>
        {editingPins ? (
          <button
            type="button"
            className={`fl-lib-pin-state-badge${pinned ? ' is-pinned' : ''}${isFullUnpinned ? ' is-muted' : ''}`}
            aria-label={pinned ? `取消固定「${label}」` : `固定「${label}」到顶栏`}
            aria-pressed={pinned}
            data-tooltip={
              pinned
                ? '点击取消固定'
                : isFullUnpinned
                  ? `已达 ${MAX_PINNED} 项上限，请先移除一项`
                  : `点击固定到顶栏（${pinnedControls.length}/${MAX_PINNED}）`
            }
            onClick={(e) => {
              e.stopPropagation()
              togglePinControl(pinId)
            }}
          >
            {pinned ? '✓' : '+'}
          </button>
        ) : (
          <button
            type="button"
            className={`fl-lib-pin-toggle${pinned ? ' is-pinned' : ''}`}
            aria-label={pinned ? `取消固定「${label}」` : `固定「${label}」到顶栏`}
            aria-pressed={pinned}
            data-tooltip={pinned ? '取消固定到顶栏' : `固定到顶栏（${pinnedControls.length}/${MAX_PINNED}）`}
            onClick={(e) => {
              e.stopPropagation()
              togglePinControl(pinId)
            }}
          >
            <PinGlyph filled={pinned} />
          </button>
        )}
      </div>
    )
  }

  const showPinZone = pinnedControls.length > 0 || draggingPin !== null || editingPins
  const scopeSegValue = activeFolder
    ? ('' as 'all' | 'in_game' | 'archived')
    : scope === 'in_game' || scope === 'archived'
      ? scope
      : 'all'
  const sortLabelMap: Record<'name' | 'recent' | 'layers', string> = {
    name: '名称',
    recent: '最近修改',
    layers: '层数',
  }
  const viewButtonLabel = dupOnly
    ? '视图 · 查重复'
    : sortBy !== 'name'
      ? `视图 · ${sortLabelMap[sortBy]}`
      : '视图'

  useToolbarFlip(toolbarRef, [
    pinnedControls.join(','),
    editingPins,
    Boolean(draggingPin),
    pureFilterCount,
    sortBy,
    dupOnly,
    foldersCollapsed,
    accounts.length,
    displayDraftTotal > 0,
    scope,
  ])

  return <div
    className={'m04-sub active fl-file-drop' + (dragOver ? ' fl-file-over' : '')}
    data-drop-label="拖放贴图包（.zip / .json / C_group）导入贴图库"
    onDragOver={(e) => {
      if (isPinDragEvent(e.dataTransfer)) return
      if (vaultWritable && e.dataTransfer.types.includes('Files') && !e.dataTransfer.types.includes(VINYL_DRAG_MIME)) {
        e.preventDefault()
        e.dataTransfer.dropEffect = 'copy'
        setDragOver(true)
      }
    }}
    onDragLeave={(e) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragOver(false)
    }}
    onDrop={async (e) => {
      if (isPinDragEvent(e.dataTransfer)) return
      if (!e.dataTransfer.types.includes('Files') || e.dataTransfer.types.includes(VINYL_DRAG_MIME)) return
      e.preventDefault()
      setDragOver(false)
      setDropFolderId('')
      await handleBatchDropImport(e.dataTransfer.files)
    }}
  >
    <div className="panel car-wall-box fl-lib-panel">
      <div className="fl-lib-sticky">
      <div className="fl-lib-bar">
        {scope === 'editor' ? (
          <>
            <div className="fl-inline fl-lib-query-tools">
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setScope('all')}
              >
                ← 全部贴图
              </button>
              {draftCursors.length > 0 && (
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={editorLoading}
                  onClick={() => setDraftCursors(cursors => cursors.slice(0, -1))}
                >
                  上一页草稿
                </button>
              )}
              <span className="section-meta">
                {displayDraftTotal} 份草稿{draftCursors.length || nextDraftCursor ? ` · 第 ${draftCursors.length + 1} 页` : ''}
              </span>
              {nextDraftCursor != null && (
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={editorLoading}
                  onClick={() => setDraftCursors(cursors => [...cursors, nextDraftCursor])}
                >
                  下一页草稿
                </button>
              )}
            </div>
            <div className="fl-inline fl-lib-bar-right">
              <button
                type="button"
                className={`fl-lib-icon-btn${reading || editorLoading ? ' is-spinning' : ''}`}
                aria-label="刷新草稿列表"
                data-tooltip="刷新草稿列表"
                disabled={busy || reading || editorLoading}
                onClick={() => setRefresh(n => n + 1)}
              >
                <Icon name="refresh" size={14} />
              </button>
              {!libraryPicker && (
                <button
                  type="button"
                  className="btn-secondary"
                  aria-pressed={multiple}
                  onClick={() => { setMultiple(value => !value); setChecked([]); setCheckedDrafts([]) }}
                >
                  批量编辑
                </button>
              )}
            </div>
          </>
        ) : (
          <>
            <div ref={toolbarRef} className="fl-inline fl-lib-query-tools">
              {libraryPicker && (
                <strong className="fl-lib-picker-title">
                  {libraryPicker === 'insert' ? '插入贴图库图组' : '从贴图库载入'}
                </strong>
              )}
              <div className="fl-lib-nav-group">
                <Seg
                  className="fl-lib-scope-seg"
                  label="贴图范围筛选"
                  value={scopeSegValue}
                  onChange={(v) => {
                    setCreatingFolder(false)
                    setScope(v)
                    clearMarkTooltips()
                  }}
                  options={[
                    { value: 'all', label: '全部', title: `全部贴图 (${baseRows.length})` },
                    { value: 'in_game', label: '游戏内', title: `游戏内贴图 (${inGameRows.length})` },
                    { value: 'archived', label: '仅本地', title: `仅本地备份贴图 (${archivedRows.length})` },
                  ]}
                />
                {!libraryPicker && canProjects && displayDraftTotal > 0 && (
                  <button
                    type="button"
                    className="fl-lib-draft-pill"
                    data-tooltip={`查看 ${displayDraftTotal} 份未发布贴图草稿（前往工程与草稿）`}
                    onClick={() => {
                      clearMarkTooltips()
                      if (!pageAvailable('projects', settings)) {
                        notify('当前工作区模式未开启「工程列表」，请在「设置」中开启')
                        return
                      }
                      openProjectsTab('stickers')
                      go('projects')
                    }}
                  >
                    <span>草稿</span>
                    <span className="fl-lib-draft-count">({displayDraftTotal > 99 ? '99+' : displayDraftTotal})</span>
                  </button>
                )}
              </div>

              <div className="fl-lib-search-wrap" data-tb-flip="search">
                <svg className="fl-lib-search-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <circle cx="7.2" cy="7.2" r="4.8" stroke="currentColor" strokeWidth="1.5" />
                  <path d="M10.9 10.9L14 14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                </svg>
                <input
                  className="text-input fl-lib-search-input"
                  placeholder={activeFolder ? `在「${activeFolder.name}」中搜索…` : '搜索贴图名称或文件夹…'}
                  aria-label="搜索贴图库"
                  value={query}
                  onChange={event => setQuery(event.target.value)}
                />
                {query && (
                  <button
                    type="button"
                    className="fl-lib-search-clear"
                    data-tb-search-clear="1"
                    aria-label="清空搜索"
                    onClick={() => setQuery('')}
                  >
                    ×
                  </button>
                )}
              </div>

              {accounts.length > 1 && (
                <div className="fl-lib-account-wrap" data-tb-flip="account">
                  <SelectMenu
                    className="fl-select-compact fl-lib-account-select"
                    aria-label="贴图库账户"
                    disabled={busy}
                    value={account}
                    onValueChange={value => {
                      accountRef.current = value
                      setRows(listCache.get(value) || [])
                      setCustomFolders([])
                      setScope('all')
                      saveImportReceipt(null)
                      setChecked([])
                      setAccount(value)
                    }}
                  >
                    <Choice value="" disabled>请选择贴图库</Choice>
                    {accounts.map((item, index) => (
                      <Choice key={item.account} value={item.account}>{item.label || `本机账号 ${index + 1}`}</Choice>
                    ))}
                  </SelectMenu>
                </div>
              )}

              <button
                ref={filterBtnRef}
                type="button"
                data-tb-flip="filter"
                className={`fl-lib-filter-trigger${pureFilterCount > 0 ? ' active' : ''}${filterOpen ? ' is-open' : ''}`}
                aria-expanded={filterOpen}
                aria-haspopup="dialog"
                onClick={() => {
                  setViewOpen(false)
                  setPinCtxMenu(null)
                  setFilterOpen(v => !v)
                  clearMarkTooltips()
                }}
              >
                <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path d="M2.2 3.4h11.6L9.4 8.5v4.1l-2.8-1.4V8.5L2.2 3.4Z" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
                </svg>
                <span>{pureFilterCount > 0 ? `筛选 · ${pureFilterCount}` : '筛选'}</span>
                <span className="fl-lib-caret" aria-hidden="true">▾</span>
              </button>

              <button
                ref={viewBtnRef}
                type="button"
                data-tb-flip="view"
                className={`fl-lib-filter-trigger fl-lib-view-trigger${dupOnly ? ' active' : ''}${viewOpen ? ' is-open' : ''}${viewNonDefault ? ' has-indicator' : ''}`}
                aria-expanded={viewOpen}
                aria-haspopup="dialog"
                onClick={() => {
                  setFilterOpen(false)
                  setPinCtxMenu(null)
                  setViewOpen(v => !v)
                  clearMarkTooltips()
                }}
              >
                <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <rect x="2.2" y="2.4" width="4.7" height="4.7" rx="1.1" stroke="currentColor" strokeWidth="1.35" />
                  <rect x="9.1" y="2.4" width="4.7" height="4.7" rx="1.1" stroke="currentColor" strokeWidth="1.35" />
                  <rect x="2.2" y="9.1" width="4.7" height="4.7" rx="1.1" stroke="currentColor" strokeWidth="1.35" />
                  <rect x="9.1" y="9.1" width="4.7" height="4.7" rx="1.1" stroke="currentColor" strokeWidth="1.35" />
                </svg>
                <span>{viewButtonLabel}</span>
                {viewNonDefault && <i className="fl-lib-view-dot" aria-hidden="true" />}
                <span className="fl-lib-caret" aria-hidden="true">▾</span>
              </button>

              {showPinZone && (
                <div
                  ref={pinZoneRef}
                  data-tb-flip="pins"
                  className={`fl-lib-pin-zone${editingPins ? ' is-editing' : ''}${draggingPin?.from === 'popover' ? ' is-receiving' : ''}${pinZoneOver ? ' is-over' : ''}`}
                  role="group"
                  aria-label="已固定的快捷控制项"
                  onDragOver={(e) => {
                    if (!isPinDragEvent(e.dataTransfer)) return
                    e.preventDefault()
                    e.stopPropagation()
                    e.dataTransfer.dropEffect = draggingPinRef.current?.from === 'bar' ? 'move' : 'copy'
                    if (draggingPinRef.current?.from === 'popover') setPinZoneOver(true)
                  }}
                  onDragLeave={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                      setPinZoneOver(false)
                      setPinReorderOver(null)
                    }
                  }}
                  onDrop={(e) => {
                    if (!isPinDragEvent(e.dataTransfer)) return
                    e.preventDefault()
                    e.stopPropagation()
                    const pinId = readDraggedPinId(e.dataTransfer)
                    const from = draggingPinRef.current?.from
                    setPinZoneOver(false)
                    setPinReorderOver(null)
                    draggingPinRef.current = null
                    setDraggingPin(null)
                    if (!pinId) return
                    if (from !== 'bar') {
                      pinControl(pinId)
                    }
                  }}
                >
                  {pinnedControls.map((pinId) => {
                    const meta = getPinMeta(pinId)
                    const isOverThis = pinReorderOver?.id === pinId
                    const edgeClass = isOverThis ? (pinReorderOver?.edge === 'before' ? ' is-drop-before' : ' is-drop-after') : ''
                    const isDraggingThis = draggingPin?.id === pinId && draggingPin.from === 'bar'
                    const isPressingThis = pressingPinId === pinId
                    return (
                      <div
                        key={pinId}
                        className={`fl-lib-pinned-pill${editingPins ? ' is-editing' : ''}${meta.active ? ' active' : ''}${meta.tone ? ` is-${meta.tone}` : ''}${isPressingThis ? ' is-pressing' : ''}${isDraggingThis ? ' is-dragging' : ''}${edgeClass}`}
                        draggable
                        onPointerDown={(e) => {
                          if (e.button !== 0 || editingPins) return
                          if ((e.target as HTMLElement | null)?.closest('.fl-lib-pinned-remove, .fl-lib-pinned-badge-x')) return
                          cancelPinLongPress()
                          setPressingPinId(pinId)
                          const startX = e.clientX
                          const startY = e.clientY
                          const timer = window.setTimeout(() => {
                            pinLongPressRef.current = null
                            clearPinSuppress()
                            suppressNextPinClickRef.current = pinId
                            setPressingPinId(null)
                            setEditingPins(true)
                            clearMarkTooltips()
                            const onRelease = () => {
                              cleanup()
                              suppressClickClearTimerRef.current = window.setTimeout(() => {
                                suppressNextPinClickRef.current = null
                                suppressClickClearTimerRef.current = null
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
                          pinLongPressRef.current = { timer, id: pinId, startX, startY }
                        }}
                        onPointerMove={(e) => {
                          const cur = pinLongPressRef.current
                          if (!cur || cur.id !== pinId) return
                          if (Math.hypot(e.clientX - cur.startX, e.clientY - cur.startY) > 6) {
                            cancelPinLongPress()
                          }
                        }}
                        onPointerUp={cancelPinLongPress}
                        onPointerCancel={cancelPinLongPress}
                        onPointerLeave={cancelPinLongPress}
                        onDragStart={(e) => startPinDrag(e, pinId, 'bar')}
                        onDragEnd={() => {
                          draggingPinRef.current = null
                          setDraggingPin(null)
                          setPinZoneOver(false)
                          setPinReorderOver(null)
                        }}
                        onDragOver={(e) => {
                          if (!isPinDragEvent(e.dataTransfer)) return
                          const curDrag = draggingPinRef.current
                          if (curDrag?.id === pinId) return
                          e.preventDefault()
                          e.stopPropagation()
                          const rect = e.currentTarget.getBoundingClientRect()
                          const edge: 'before' | 'after' = e.clientX - rect.left < rect.width / 2 ? 'before' : 'after'
                          if (curDrag?.from === 'popover') setPinZoneOver(true)
                          setPinReorderOver((prev) =>
                            prev && prev.id === pinId && prev.edge === edge ? prev : { id: pinId, edge },
                          )
                        }}
                        onDragLeave={(e) => {
                          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                            setPinReorderOver((prev) => (prev?.id === pinId ? null : prev))
                          }
                        }}
                        onDrop={(e) => {
                          if (!isPinDragEvent(e.dataTransfer)) return
                          e.preventDefault()
                          e.stopPropagation()
                          const draggedId = readDraggedPinId(e.dataTransfer)
                          const from = draggingPinRef.current?.from
                          const rect = e.currentTarget.getBoundingClientRect()
                          const edge: 'before' | 'after' = e.clientX - rect.left < rect.width / 2 ? 'before' : 'after'
                          setPinZoneOver(false)
                          setPinReorderOver(null)
                          draggingPinRef.current = null
                          setDraggingPin(null)
                          if (!draggedId || draggedId === pinId) return
                          if (from === 'bar') {
                            reorderPinnedControl(draggedId, pinId, edge)
                          } else {
                            pinControl(draggedId, { targetId: pinId, edge })
                          }
                        }}
                        onContextMenu={(e) => {
                          e.preventDefault()
                          e.stopPropagation()
                          cancelPinLongPress()
                          clearMarkTooltips()
                          setFilterOpen(false)
                          setViewOpen(false)
                          setMenu(null)
                          setFolderMenu(null)
                          setDraftMenu(null)
                          setPinCtxMenu({ x: e.clientX, y: e.clientY, id: pinId })
                        }}
                      >
                        <button
                          type="button"
                          className="fl-lib-pinned-main"
                          aria-pressed={meta.active}
                          data-tooltip={editingPins ? '拖动调整顺序，点击右上角 × 移除' : `${meta.tooltip}（长按进入编辑）`}
                          onClick={(e) => {
                            if (suppressNextPinClickRef.current === pinId) {
                              e.preventDefault()
                              e.stopPropagation()
                              clearPinSuppress()
                              return
                            }
                            if (editingPins) {
                              e.preventDefault()
                              return
                            }
                            meta.onToggle()
                            clearMarkTooltips()
                          }}
                        >
                          {meta.label}
                        </button>
                        {editingPins ? (
                          <button
                            type="button"
                            className="fl-lib-pinned-badge-x"
                            aria-label={`移除固定「${meta.label}」`}
                            data-tooltip="移除固定"
                            onPointerDown={(e) => e.stopPropagation()}
                            onClick={(e) => {
                              e.stopPropagation()
                              unpinControl(pinId)
                            }}
                          >
                            ×
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="fl-lib-pinned-remove"
                            aria-label={`取消固定「${meta.label}」`}
                            data-tooltip="取消固定"
                            onPointerDown={(e) => e.stopPropagation()}
                            onClick={(e) => {
                              e.stopPropagation()
                              unpinControl(pinId)
                            }}
                          >
                            ×
                          </button>
                        )}
                      </div>
                    )
                  })}
                  {(draggingPin?.from === 'popover' || editingPins) && (() => {
                    if (draggingPin?.from === 'popover') {
                      const alreadyPinned = pinnedControls.includes(draggingPin.id)
                      const isFull = !alreadyPinned && pinnedControls.length >= MAX_PINNED
                      return (
                        <span
                          className={`fl-lib-pin-dropzone${isFull ? ' is-full' : ''}${pinZoneOver ? ' is-over' : ''}`}
                        >
                          {alreadyPinned
                            ? '已在顶栏固定'
                            : isFull
                              ? `已达 ${MAX_PINNED} 项上限`
                              : `拖到此处固定 (${pinnedControls.length}/${MAX_PINNED})`}
                        </span>
                      )
                    }
                    const isFull = pinnedControls.length >= MAX_PINNED
                    if (isFull) return null
                    return (
                      <button
                        type="button"
                        className={`fl-lib-pin-dropzone is-interactive${isFull ? ' is-full-idle' : ''}${pinZoneOver ? ' is-over' : ''}`}
                        data-tooltip={
                          isFull
                            ? `顶栏最多固定 ${MAX_PINNED} 项，请先移除一项`
                            : '从「筛选」或「视图」弹层拖入或点选添加快捷项'
                        }
                        onClick={() => {
                          clearMarkTooltips()
                          if (isFull) {
                            notify('顶栏最多固定 3 个快捷项，请先移除一项再固定')
                            return
                          }
                          if (!filterOpen && !viewOpen) {
                            setFilterOpen(true)
                          }
                        }}
                      >
                        {isFull
                          ? `已满 (${MAX_PINNED}/${MAX_PINNED})`
                          : `+ 拖入或点选 (${pinnedControls.length}/${MAX_PINNED})`}
                      </button>
                    )
                  })()}
                  {editingPins && (
                    <button
                      type="button"
                      className="fl-lib-pin-done-btn"
                      onClick={() => {
                        setEditingPins(false)
                        clearMarkTooltips()
                      }}
                    >
                      完成
                    </button>
                  )}
                </div>
              )}
            </div>

            <div className="fl-inline fl-lib-bar-right">
              <button
                type="button"
                className="btn-secondary fl-lib-bar-btn"
                disabled={busy || !account || !vaultWritable}
                data-tooltip={!vaultWritable ? '本地备份库暂不可用，请先恢复或前往设置切换目录' : undefined}
                onClick={() => void handleImportClick()}
              >
                导入贴图
              </button>
              {duplicateImport && importReceipt?.account !== account && (
                <button
                  type="button"
                  className="btn-secondary fl-lib-bar-btn"
                  disabled={busy || !vaultWritable}
                  data-tooltip="忽略去重检测，重新选择文件作为新副本导入"
                  onClick={() => void handleImportClick(undefined, true)}
                >
                  导入副本
                </button>
              )}
              {!libraryPicker && (
                <button
                  type="button"
                  className="btn-secondary fl-lib-bar-btn"
                  aria-pressed={multiple}
                  onClick={() => { setMultiple(value => !value); setChecked([]); setCheckedDrafts([]) }}
                >
                  批量编辑
                </button>
              )}
              <button
                type="button"
                className={`fl-lib-icon-btn${reading || editorLoading ? ' is-spinning' : ''}`}
                aria-label="刷新贴图库"
                data-tooltip="刷新贴图库"
                disabled={busy || reading || editorLoading}
                onClick={() => {
                  clearMarkTooltips()
                  setRefresh(n => n + 1)
                }}
              >
                <Icon name="refresh" size={14} />
              </button>
              <button
                type="button"
                className={`fl-lib-hot-toggle${hotRefresh ? ' is-on' : ''}`}
                aria-pressed={hotRefresh}
                data-tooltip={hotRefresh ? '后台监听贴图存档变动（已开启，点击关闭）' : '后台监听贴图存档变动（已关闭，点击开启）'}
                onClick={() => {
                  setHotRefresh((v) => !v)
                  clearMarkTooltips()
                }}
              >
                <i className={`fl-lib-status-dot${hotRefresh ? ' is-on' : ''}`} aria-hidden="true" />
                <span>热刷新</span>
              </button>
            </div>
          </>
        )}
      </div>

      {/* Active Filter Chips Strip (0px footprint when idle or all active filters are already pinned) */}
      {scope !== 'editor' && visibleActiveFilterChips.length > 0 && (
        <div className="fl-lib-active-bar" role="region" aria-label="已启用的贴图筛选条件">
          <div className="fl-lib-active-chips">
            {visibleActiveFilterChips.map((chip) => (
              <span
                key={chip.id}
                className={`fl-lib-active-pill${chip.tone ? ` is-${chip.tone}` : ''}`}
              >
                <span>{chip.label}</span>
                <button
                  type="button"
                  aria-label={`移除筛选：${chip.label}`}
                  onClick={() => {
                    chip.onRemove()
                    clearMarkTooltips()
                  }}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
          <button
            type="button"
            className="fl-lib-active-clear"
            onClick={resetAllFilters}
          >
            {activeFilterCount > visibleActiveFilterChips.length ? `清除全部 (${activeFilterCount})` : '清除全部'}
          </button>
        </div>
      )}

      {gameRunning && scope !== 'editor' && (
        <div className="fl-lib-game-warn" role="status">
          <i className="fl-lib-game-warn-dot" aria-hidden="true" />
          <span>
            <strong>FH6 运行中 · 游戏存档写入已保护</strong>：当前可正常浏览贴图、备份到本地库及整理文件夹；写回游戏、移出/删除游戏槽位与游戏内改名需先退出游戏。
          </span>
        </div>
      )}

      <MorphHeight>
      {(() => {
        const renderFolderShelf = (foldersToShow: CustomFolder[], parentForNew: string | null) => (
          <div className="fl-folder-shelf" role="navigation" aria-label={parentForNew ? '子文件夹' : '自定义贴图文件夹'} tabIndex={0}>
            {foldersToShow.map((folder) => {
              const seenDirect = new Set<string>()
              const directRows = folder.slots.flatMap(s => rowsBySlot.get(s) ?? []).filter(r => {
                const k = keyOf(r)
                if (seenDirect.has(k)) return false
                seenDirect.add(k)
                return true
              })
              const children = !folder.parent_id ? childFoldersOf(folder.id) : []
              const subCount = children.length
              const peekRows: Data[] = [...directRows]
              const seenKeys = new Set<string>(seenDirect)
              for (const child of children) {
                for (const r of child.slots.flatMap(s => rowsBySlot.get(s) ?? [])) {
                  const k = keyOf(r)
                  if (seenKeys.has(k)) continue
                  seenKeys.add(k)
                  peekRows.push(r)
                }
              }
              const totalInTree = seenKeys.size
              const subtitle = subCount > 0 ? `${subCount} 个子文件夹 · ${totalInTree} 组` : `${directRows.length} 组`
              if (renamingFolder?.id === folder.id) {
                return (
                  <form
                    key={folder.id}
                    className="rb-folder-new-form"
                    onSubmit={(e) => {
                      e.preventDefault()
                      void handleRenameFolder()
                    }}
                  >
                    <input
                      className="text-input"
                      autoFocus
                      maxLength={40}
                      value={renamingFolder.name}
                      placeholder="文件夹名称"
                      onChange={(e) => setRenamingFolder({ id: folder.id, name: e.target.value })}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') {
                          e.stopPropagation()
                          setRenamingFolder(null)
                        }
                      }}
                    />
                    <div className="fl-inline" style={{ justifyContent: 'flex-end' }}>
                      <button type="button" className="btn-secondary btn-mini" onClick={() => setRenamingFolder(null)}>取消</button>
                      <button type="submit" className="btn-primary btn-mini" disabled={!renamingFolder.name.trim() || busy}>保存</button>
                    </div>
                  </form>
                )
              }
              return (
                <FolderFloat
                  key={folder.id}
                  title={folder.name}
                  subtitle={subtitle}
                  active={scope === 'folder:' + folder.id}
                  dropActive={dropFolderId === folder.id}
                  dropSuccess={droppedFolderId === folder.id}
                  peeks={peekRows.slice(0, 3).map(row => <PeekThumb key={keyOf(row)} account={account} row={row} />)}
                  onClick={() => { setCreatingFolder(false); setScope('folder:' + folder.id) }}
                  onContextMenu={!libraryPicker ? (e) => openFolderMenu(e, folder) : undefined}
                  menuSlot={!libraryPicker ? (
                    <button
                      type="button"
                      className="rb-folder-more"
                      aria-label={`管理文件夹 ${folder.name}`}
                      data-tooltip="重命名或删除文件夹（贴图本身保留）"
                      onClick={(e) => openFolderMenu(e, folder)}
                    >
                      ⋯
                    </button>
                  ) : undefined}
                  onDragOver={!libraryPicker && vaultWritable ? (e) => {
                    if (isPinDragEvent(e.dataTransfer)) return
                    if (e.dataTransfer.types.includes(VINYL_DRAG_MIME) || e.dataTransfer.types.includes('Files')) {
                      e.preventDefault()
                      e.stopPropagation()
                      setDropFolderId(folder.id)
                    }
                  } : undefined}
                  onDragLeave={!libraryPicker && vaultWritable ? (e) => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                      setDropFolderId(cur => (cur === folder.id ? '' : cur))
                    }
                  } : undefined}
                  onDrop={!libraryPicker && vaultWritable ? async (e) => {
                    if (isPinDragEvent(e.dataTransfer)) return
                    e.preventDefault()
                    e.stopPropagation()
                    setDropFolderId('')
                    setDragOver(false)
                    if (!canWrite()) return
                    if (e.dataTransfer.types.includes(VINYL_DRAG_MIME)) {
                      try {
                        const slots = JSON.parse(e.dataTransfer.getData(VINYL_DRAG_MIME) || '[]') as string[]
                        if (Array.isArray(slots) && slots.length) {
                          if (activeFolder && activeFolder.id !== folder.id) {
                            await moveSlotsBetweenFolders(activeFolder, folder, slots)
                          } else {
                            await modifyFolderItems(folder.id, folder.name, slots, 'add')
                          }
                          pulseFolderDrop(folder.id)
                        }
                      } catch { /* ignore malformed drag payload */ }
                    } else if (e.dataTransfer.files?.length) {
                      await handleBatchDropImport(e.dataTransfer.files, folder.id)
                    }
                  } : undefined}
                />
              )
            })}

            {!libraryPicker && (
              creatingFolder ? (
                <form
                  className="rb-folder-new-form"
                  onSubmit={(e) => {
                    e.preventDefault()
                    void handleCreateFolder(parentForNew)
                  }}
                >
                  <input
                    className="text-input"
                    autoFocus
                    maxLength={40}
                    value={newFolderName}
                    placeholder={parentForNew ? '输入子文件夹名称…' : '输入文件夹名称…'}
                    onChange={(e) => setNewFolderName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        e.stopPropagation()
                        setCreatingFolder(false)
                        setNewFolderName('')
                      }
                    }}
                  />
                  <div className="fl-inline" style={{ justifyContent: 'flex-end' }}>
                    <button type="button" className="btn-secondary btn-mini" onClick={() => { setCreatingFolder(false); setNewFolderName('') }}>取消</button>
                    <button type="submit" className="btn-primary btn-mini" disabled={!newFolderName.trim() || busy}>新建</button>
                  </div>
                </form>
              ) : (
                <button
                  type="button"
                  className="rb-folder-new"
                  disabled={!vaultWritable}
                  onClick={() => {
                    if (!vaultWritable) { notify('本地贴图库暂不可用，请先恢复或前往设置切换目录'); return }
                    setRenamingFolder(null); setCreatingFolder(true)
                  }}
                  data-tooltip={!vaultWritable ? '本地备份库暂不可用，请先恢复或前往设置切换目录' : undefined}
                >
                  <Icon name="plus" size={16} />
                  <span>{parentForNew ? '新建子文件夹' : '新建文件夹'}</span>
                </button>
              )
            )}
          </div>
        )

        if (activeFolder) {
          const isTopLevel = !activeFolder.parent_id
          const subFolders = isTopLevel ? childFoldersOf(activeFolder.id) : []
          return (
            <>
              <div className="fl-folder-crumb" role="navigation" aria-label="当前文件夹路径">
                <div className="fl-inline">
                  <button
                    type="button"
                    className={'btn-secondary' + (dropCrumb === 'all' ? ' is-drop-target' : '')}
                    data-tooltip="返回全部贴图（也可将贴图拖到此按钮直接移出当前文件夹）"
                    onClick={() => { setCreatingFolder(false); setScope('all') }}
                    onDragOver={!libraryPicker && vaultWritable ? (e) => {
                      if (e.dataTransfer.types.includes(VINYL_DRAG_MIME)) {
                        e.preventDefault()
                        e.stopPropagation()
                        setDropCrumb('all')
                      }
                    } : undefined}
                    onDragLeave={() => setDropCrumb(c => (c === 'all' ? '' : c))}
                    onDrop={!libraryPicker && vaultWritable ? async (e) => {
                      e.preventDefault()
                      e.stopPropagation()
                      setDropCrumb('')
                      try {
                        const slots = JSON.parse(e.dataTransfer.getData(VINYL_DRAG_MIME) || '[]') as string[]
                        if (Array.isArray(slots) && slots.length) {
                          await modifyFolderItems(activeFolder.id, activeFolder.name, slots, 'remove')
                        }
                      } catch { /* ignore */ }
                    } : undefined}
                  >
                    ← 全部贴图
                  </button>
                  {activeParent && (
                    <>
                      <span className="fl-crumb-sep" aria-hidden="true">/</span>
                      <button
                        type="button"
                        className={'btn-secondary' + (dropCrumb === 'parent' ? ' is-drop-target' : '')}
                        data-tooltip={`返回「${activeParent.name}」（也可将贴图拖到此按钮移回上级）`}
                        onClick={() => { setCreatingFolder(false); setScope('folder:' + activeParent.id) }}
                        onDragOver={!libraryPicker && vaultWritable ? (e) => {
                          if (e.dataTransfer.types.includes(VINYL_DRAG_MIME)) {
                            e.preventDefault()
                            e.stopPropagation()
                            setDropCrumb('parent')
                          }
                        } : undefined}
                        onDragLeave={() => setDropCrumb(c => (c === 'parent' ? '' : c))}
                        onDrop={!libraryPicker && vaultWritable ? async (e) => {
                          e.preventDefault()
                          e.stopPropagation()
                          setDropCrumb('')
                          try {
                            const slots = JSON.parse(e.dataTransfer.getData(VINYL_DRAG_MIME) || '[]') as string[]
                            if (Array.isArray(slots) && slots.length) {
                              await moveSlotsBetweenFolders(activeFolder, activeParent, slots)
                            }
                          } catch { /* ignore */ }
                        } : undefined}
                      >
                        {activeParent.name}
                      </button>
                    </>
                  )}
                  <span className="fl-crumb-sep" aria-hidden="true">/</span>
                  {renamingFolder?.id === activeFolder.id ? (
                    <form
                      className="fl-inline"
                      onSubmit={(e) => {
                        e.preventDefault()
                        void handleRenameFolder()
                      }}
                    >
                      <input
                        className="text-input"
                        style={{ width: 176 }}
                        autoFocus
                        maxLength={40}
                        aria-label="文件夹名称"
                        value={renamingFolder.name}
                        placeholder="文件夹名称"
                        onChange={(e) => setRenamingFolder({ id: activeFolder.id, name: e.target.value })}
                        onKeyDown={(e) => {
                          if (e.key === 'Escape') {
                            e.stopPropagation()
                            setRenamingFolder(null)
                          }
                        }}
                      />
                      <button type="button" className="btn-secondary btn-mini" onClick={() => setRenamingFolder(null)}>取消</button>
                      <button type="submit" className="btn-primary btn-mini" disabled={!renamingFolder.name.trim() || busy}>保存</button>
                    </form>
                  ) : (
                    <strong className="fl-crumb-name" data-tooltip={activeFolder.name}>{activeFolder.name}</strong>
                  )}
                  <span className="section-meta">{count} 组</span>
                </div>
                <div className="fl-inline">
                  {isTopLevel && (
                    <button
                      type="button"
                      className="fl-folder-toggle-btn"
                      aria-expanded={!foldersCollapsed}
                      data-tooltip={foldersCollapsed ? '展开子文件夹货架' : '收起子文件夹货架'}
                      onClick={() => {
                        setFoldersCollapsed((v) => !v)
                        clearMarkTooltips()
                      }}
                    >
                      <span>{foldersCollapsed ? '展开子文件夹' : '收起子文件夹'}</span>
                      <span className="fl-folder-toggle-caret" aria-hidden="true">{foldersCollapsed ? '▾' : '▴'}</span>
                    </button>
                  )}
                  {!libraryPicker && (
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={(e) => openFolderMenu(e, activeFolder)}
                    >
                      管理文件夹 ⋯
                    </button>
                  )}
                </div>
              </div>
              {isTopLevel && !foldersCollapsed && renderFolderShelf(subFolders, activeFolder.id)}
            </>
          )
        }
        if (account && scope !== 'editor') {
          if (foldersCollapsed) {
            return (
              <div
                className="fl-folder-collapsed-bar"
                role="region"
                aria-label="已收起的文件夹货架"
                onDragOver={!libraryPicker && vaultWritable ? (e) => {
                  if (isPinDragEvent(e.dataTransfer)) return
                  if (e.dataTransfer.types.includes(VINYL_DRAG_MIME) || e.dataTransfer.types.includes('Files')) {
                    e.preventDefault()
                    setFoldersCollapsed(false)
                  }
                } : undefined}
              >
                <span className="fl-folder-collapsed-label">
                  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                    <path d="M2 4.4A1.4 1.4 0 0 1 3.4 3h2.8l1.3 1.5h5.1A1.4 1.4 0 0 1 14 5.9v5.7A1.4 1.4 0 0 1 12.6 13H3.4A1.4 1.4 0 0 1 2 11.6V4.4Z" stroke="currentColor" strokeWidth="1.35" strokeLinejoin="round" />
                  </svg>
                  <span>文件夹货架已收起{topFolders.length > 0 ? `（${topFolders.length} 个）` : ''}</span>
                </span>
                <button
                  type="button"
                  className="fl-folder-toggle-btn"
                  aria-expanded={false}
                  onClick={() => {
                    setFoldersCollapsed(false)
                    clearMarkTooltips()
                  }}
                >
                  <span>展开</span>
                  <span className="fl-folder-toggle-caret" aria-hidden="true">▾</span>
                </button>
              </div>
            )
          }
          return (
            <div className="fl-folder-shelf-wrap">
              {renderFolderShelf(topFolders, null)}
              <button
                type="button"
                className="fl-folder-toggle-btn fl-folder-edge-toggle"
                aria-expanded={true}
                data-tooltip="收起文件夹货架，释放更多贴图浏览空间"
                onClick={() => {
                  setFoldersCollapsed(true)
                  clearMarkTooltips()
                }}
              >
                <span>收起</span>
                <span className="fl-folder-toggle-caret" aria-hidden="true">▴</span>
              </button>
            </div>
          )
        }
        return null
      })()}
      </MorphHeight>

      {importReceipt?.account === account && !duplicateAlert && (
        <div className={'fl-persistent-receipt ' + (importReceipt.tone === 'ok' ? 'is-ok' : 'is-warn')} role="status">
          <span className="fl-receipt-dot" aria-hidden="true">{importReceipt.tone === 'ok' ? '✓' : '!'}</span>
          <div className="fl-receipt-body">
            <strong>{importReceipt.summary}</strong>
            <span className="section-meta">{importReceipt.time}{importReceipt.detail ? ' · ' + importReceipt.detail : ''}</span>
          </div>
          {duplicateImport && importReceipt.tone === 'warn' && (
            <button
              type="button"
              className="btn-secondary fl-receipt-close"
              disabled={busy || !vaultWritable}
              data-tooltip="忽略去重检测，重新选择文件作为新副本导入"
              onClick={() => void handleImportClick(undefined, true)}
            >
              导入副本
            </button>
          )}
          <button type="button" className="btn-secondary fl-receipt-close" onClick={() => saveImportReceipt(null)}>我知道了</button>
        </div>
      )}

      <SmoothCollapse open={scope === 'editor' && !libraryPicker && multiple}>
      {scope === 'editor' && !libraryPicker && multiple && (
      <div className="fl-lib-actions">
        <span>已选 {visibleCheckedDrafts.length} / {visibleEditorDocs.length} 份草稿</span>
        <button type="button" className="btn-secondary" onClick={() => {
          setCheckedDrafts(visibleCheckedDrafts.length === visibleEditorDocs.length ? [] : visibleEditorDocs.map(d => d.id))
        }}>{visibleCheckedDrafts.length === visibleEditorDocs.length && visibleEditorDocs.length > 0 ? '取消全选' : '全选'}</button>
        <button type="button" className="btn-secondary" disabled={!visibleEditorDocs.length} onClick={() => {
          const cur = new Set(visibleCheckedDrafts)
          setCheckedDrafts(visibleEditorDocs.map(d => d.id).filter(id => !cur.has(id)))
        }}>反选</button>
        <button type="button"
          className={'btn-secondary fl-menu-danger' + (!visibleCheckedDrafts.length ? ' is-disabled-hint' : '')}
          aria-disabled={!visibleCheckedDrafts.length}
          onClick={() => {
            const targets = visibleEditorDocs.filter(d => visibleCheckedDrafts.includes(d.id))
            if (!targets.length) { notify('请先点选要删除的草稿'); return }
            scheduleDeleteDrafts(targets)
          }}>删除选中草稿</button>
      </div>
      )}
      </SmoothCollapse>

      {scope !== 'editor' && (() => {
      const dockVisible = !libraryPicker && selected.length > 0 && !previewRow
      return (
      <div className="fl-lib-actions">
        <span>
          {multi ? '已选 ' + selected.length + ' / ' + count + ' 组' : count + ' 组'}
        </span>
        {multi && !libraryPicker && (() => {
          const allKeys = filtered.map(keyOf)
          const capKeys = allKeys.slice(0, 50)
          const allChecked = capKeys.length > 0 && selected.length >= capKeys.length
          return (
            <>
              <button
                type="button"
                className="btn-secondary"
                disabled={!allKeys.length || busy}
                onClick={() => {
                  if (allChecked) {
                    setChecked([])
                  } else {
                    setChecked(capKeys)
                    if (allKeys.length > 50) notify('批量操作单次最多选中 50 组，已选中前 50 组')
                  }
                }}
              >
                {allChecked ? '取消全选' : '全选'}
              </button>
              <button
                type="button"
                className="btn-secondary"
                disabled={!allKeys.length || busy}
                onClick={() => {
                  const cur = new Set(checked)
                  const inverted = allKeys.filter((k) => !cur.has(k))
                  setChecked(inverted.slice(0, 50))
                  if (inverted.length > 50) notify('批量操作单次最多选中 50 组，已反选前 50 组')
                }}
              >
                反选
              </button>
            </>
          )
        })()}
        {libraryPicker ? <>
          <button type="button" className="btn-secondary" onClick={() => closeLibraryPicker()}>返回</button>
          <button type="button" className={'btn-primary' + (!canRead || !selected.length ? ' is-disabled-hint' : '')}
            aria-disabled={!canRead || !selected.length}
            onClick={() => {
              if (!canRead || !selected.length) { notify('请先在下方点选至少 1 组贴图'); return }
              edit(selected)
            }}>{libraryPicker === 'insert' ? '确认插入' : '确认载入'}</button>
        </> : <>
          {!dockVisible && customFolders.length > 0 && selected.length > 0 && (
            <SelectMenu
              aria-label="归入文件夹"
              value=""
              disabled={!safe}
              onValueChange={(fid) => {
                const target = customFolders.find(f => f.id === fid)
                if (target) void modifyFolderItems(target.id, target.name, selected.map(r => r.slot), 'add')
              }}
            >
              <Choice value="" disabled>归入文件夹…</Choice>
              {orderedFolders.map(({ folder, label }) => <Choice key={folder.id} value={folder.id}>{label}</Choice>)}
            </SelectMenu>
          )}
          {activeFolder && selected.length > 0 && (
            <button
              type="button"
              className="btn-secondary"
              disabled={!safe}
              onClick={() => void modifyFolderItems(activeFolder.id, activeFolder.name, selected.map(r => r.slot), 'remove')}
            >
              移出文件夹
            </button>
          )}
          {canAddToFace && (
            <>
              <SelectMenu aria-label="目标车面" value={face} onValueChange={value => setFace(value as Side)}>
                {faces.map(item => <Choice key={item.value} value={item.value}>{item.label}</Choice>)}
              </SelectMenu>
              {!dockVisible && (
                <button type="button"
                  className={'btn-primary' + (!safe || !project || !selected.length ? ' is-disabled-hint' : '')}
                  aria-disabled={!safe || !project || !selected.length}
                  onClick={() => {
                    if (!vaultWritable) { notify('本地贴图库暂不可用，请先点击「重试连接」或前往设置切换目录'); return }
                    if (!project) { notify('请先在「选车排雷」绑定车型或新建工程'); return }
                    if (!selected.length) { notify('请先在下方点选要添加的贴图'); return }
                    if (!safe) return
                    void addToFace(selected)
                  }}>添加到车面</button>
              )}
            </>
          )}
          <Info text="贴图库会自动过滤社区锁定贴图，仅显示游戏内允许编辑的贴图。可将贴图直接拖入上方文件夹整理，右键贴图或文件夹可执行更多操作。" />
          {multiple && !dockVisible && <>
            {canEditor && (
              <button type="button"
                className={'btn-secondary' + (!canRead || !selected.length || !selected.every(eligible) ? ' is-disabled-hint' : '')}
                aria-disabled={!canRead || !selected.length || !selected.every(eligible)}
                onClick={() => {
                  if (!selected.length) { notify('请先点选要编辑的贴图'); return }
                  if (!canRead || !selected.every(eligible)) return
                  edit(selected)
                }}>进入贴图编辑器</button>
            )}
            {(['archive', 'archive-delete', 'delete'] as const).map(action => {
              const blockedByGame = gameRunning && requiresGameWrite(action, selected)
              const ok = safe && !blockedByGame && selected.length > 0 && selected.every(row => canDo(action, row))
              return (
                <button key={action} type="button"
                  className={'btn-secondary' + (action === 'delete' ? ' fl-menu-danger' : '') + (!ok ? ' is-disabled-hint' : '')}
                  aria-disabled={!ok}
                  data-tooltip={blockedByGame ? gameWriteBlockedReason : undefined}
                  onClick={() => {
                    if (!selected.length) { notify('请先点选要操作的贴图'); return }
                    if (blockedByGame) { notify(gameWriteBlockedReason); return }
                    if (!ok) {
                      if (action === 'archive' || action === 'archive-delete') notify('所选贴图中包含已备份或仅本地的贴图')
                      return
                    }
                    run(action, selected)
                  }}>{actionText[action]}</button>
              )
            })}
          </>}
        </>}
      </div>
      )
      })()}
      {vaultUnavailable && (
        <div className="fl-lib-vault-banner" role="alert">
          <div className="fl-lib-vault-copy">
            <strong>本地备份库暂不可用 · 当前以只读模式展示游戏内贴图</strong>
            <span>{vaultStatus?.error || `无法打开贴图本地库目录（${vaultStatus?.directory || '默认目录'}），请接回原目录或在设置中切换。`}</span>
            {error && error !== vaultStatus?.error && <span>{error}</span>}
            <span className="fl-lib-vault-hint">备份、分类文件夹、重命名、导入与删除功能已暂时锁定，防止覆盖原有备份。</span>
          </div>
          <div className="fl-lib-vault-actions">
            <button type="button" className="btn-secondary btn-compact" disabled={busy || reading} onClick={() => setRefresh(n => n + 1)}>
              重试连接
            </button>
            <button type="button" className="btn-primary btn-compact" onClick={() => go('settings')}>
              前往设置
            </button>
          </div>
        </div>
      )}
      {error && !vaultUnavailable && (
        <div className="fl-lib-vault-banner" role="alert">
          <div className="fl-lib-vault-copy">
            <strong>贴图库未能刷新</strong>
            <span>{error}</span>
          </div>
          <div className="fl-lib-vault-actions">
            <button type="button" className="btn-secondary btn-compact" disabled={busy || reading} onClick={() => setRefresh(n => n + 1)}>
              重试
            </button>
            <button type="button" className="btn-secondary btn-compact" onClick={() => go('settings')}>
              打开设置
            </button>
          </div>
        </div>
      )}
      {!!failures.length && (
        <div className="fl-lib-failures" role="alert">
          <ul>{failures.map((failure, index) => <li key={index}>{failure}</li>)}</ul>
          <button
            type="button"
            className="fl-win-btn"
            aria-label="关闭提示"
            onClick={() => setFailures([])}
          >
            <svg viewBox="0 0 12 12" width="10" height="10" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
              <line x1="2.5" y1="2.5" x2="9.5" y2="9.5" />
              <line x1="9.5" y1="2.5" x2="2.5" y2="9.5" />
            </svg>
          </button>
        </div>
      )}
      </div>

      <div className="fl-lib-scroll" ref={libraryScroll}>
      {scope === 'editor' && !libraryPicker ? (
        <div className="fl-vinyl-grid">
          {visibleEditorDocs.map((doc) => {
            const title = draftTitle(doc)
            const details = `${doc.layer_count} 层 · r${doc.revision} · #${doc.id.slice(0, 8)}`
            const picked = multiple && checkedDrafts.includes(doc.id)
            return (
              <button
                type="button"
                key={doc.id}
                className={'art-slot' + (picked ? ' active' : '')}
                aria-pressed={multiple ? picked : undefined}
                aria-label={title + ' · ' + details}
                onClick={() => {
                  if (multiple) {
                    setCheckedDrafts(list => list.includes(doc.id) ? list.filter(id => id !== doc.id) : [...list, doc.id])
                  } else if (!canEditor) {
                    notify('当前工作区模式未开启「贴图编辑器」，请在「设置」中开启后再打开草稿')
                  } else {
                    openEditor({ document: doc.id })
                  }
                }}
                onContextMenu={(event) => {
                  event.preventDefault()
                  setMenu(null)
                  setFolderMenu(null)
                  setDraftMenu({
                    doc,
                    x: event.clientX,
                    y: event.clientY,
                  })
                }}
              >
                <span className="art-slot-img">
                  <LibraryArtImage
                    path={'/editor/documents/' + encodeURIComponent(doc.id) + '/thumbnail'}
                    version={'r' + doc.revision}
                    alt=""
                    fallbackSize={26}
                  />
                </span>
                <span className="art-slot-foot">
                  <strong data-tooltip={title}>{title}</strong>
                  <span className="section-meta dot-num" data-tooltip={details}>{details}</span>
                </span>
              </button>
            )
          })}
          {!visibleEditorDocs.length && editorLoading && (
            <div className="fl-empty" style={{ gridColumn: '1 / -1' }}>
              <LatticeLoader label="读取编辑器草稿…" size={20} />
            </div>
          )}
          {!visibleEditorDocs.length && !editorLoading && (
            <div className="fl-empty" style={{ gridColumn: '1 / -1', padding: '32px 16px' }}>
              <EmptyStarterCard
                icon={
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                    <rect x="4" y="4" width="16" height="16" rx="3" />
                    <path d="M9 12h6M12 9v6" />
                  </svg>
                }
                kicker="STICKER DRAFTS"
                title="还没有贴图草稿"
                description="在贴图编辑器中绘制或调整图组并保存后，草稿会统一收录在这里。"
                actions={[
                  ...(canEditor
                    ? [{ label: '新建贴图画布', primary: true, onClick: () => go('06') }]
                    : []),
                  { label: '返回全部贴图', primary: !canEditor, onClick: () => setScope('all') },
                ]}
                hint="提示：也可以在任意贴图卡片右键选择「在贴图编辑器中打开」创建副本草稿。"
              />
            </div>
          )}
        </div>
      ) : (
      <>
      <div
        className="fl-vinyl-grid"
        onClick={(e) => {
          if (e.target === e.currentTarget && !multiple && !libraryPicker && checked.length > 0) {
            setChecked([])
          }
        }}
      >
        {filtered.slice(0, limit).map(row => {
          const isSelected = checkedSet.has(keyOf(row))
          const title = row.name || row.label || '未命名贴图'
          const shortLocation = row.in_game ? (row.archived ? '双存' : '游戏内') : '本地'
          const fullLocation = row.in_game ? (row.archived ? '游戏内 · 已备份' : '游戏内') : '织形本地库'
          const slotFolderObjs = foldersBySlot.get(row.slot) || []
          const slotFolders = slotFolderObjs.map(f => f.name)
          let folderHint = ''
          if (!activeFolder) {
            if (slotFolderObjs.length > 0) {
              folderHint = slotFolderObjs.length > 1
                ? `${slotFolderObjs[0].name} +${slotFolderObjs.length - 1}`
                : slotFolderObjs[0].name
            }
          } else if (!activeFolder.parent_id) {
            const subMatches = slotFolderObjs.filter(f => f.parent_id === activeFolder.id)
            if (subMatches.length > 0) {
              folderHint = subMatches.length > 1
                ? `${subMatches[0].name} +${subMatches.length - 1}`
                : subMatches[0].name
            }
          }
          const extraLabel = !activeFolder && slotFolderObjs.length === 0 && row.label && row.label !== title ? row.label : ''
          const details = [shortLocation, folderHint, extraLabel].filter(Boolean).join(' · ')
          const fullDetails = [
            fullLocation,
            slotFolders.join(' / '),
            row.label && row.label !== title && !slotFolders.includes(row.label) ? row.label : '',
          ].filter(Boolean).join(' · ')
          const layers = typeof row.layer_count === 'number' ? row.layer_count : null
          const rowMeta = getVinylMeta(row.slot)
          const isFav = isRowFavorited(row)
          return <div role="button" tabIndex={0} key={account + keyOf(row)} className={'art-slot' + (isSelected ? ' active' : '')}
            aria-label={[title, layers !== null ? `${layers} 层` : '', fullDetails].filter(Boolean).join(' · ')}
            draggable={!libraryPicker && vaultWritable}
            onDragStart={(e) => {
              if (libraryPicker || !vaultWritable) return
              const dragSlots = isSelected && selected.length > 0 ? selected.map(r => r.slot) : [row.slot]
              e.dataTransfer.setData(VINYL_DRAG_MIME, JSON.stringify(dragSlots))
              e.dataTransfer.effectAllowed = 'copyMove'
              if (dragSlots.length > 1) {
                const ghost = document.createElement('div')
                ghost.className = 'fl-lib-drag-badge'
                ghost.textContent = `拖动 ${dragSlots.length} 组贴图`
                document.body.appendChild(ghost)
                e.dataTransfer.setDragImage(ghost, 20, 18)
                requestAnimationFrame(() => ghost.remove())
              }
            }}
            onDragEnd={() => { setDropFolderId(''); setDropCrumb('') }}
            aria-pressed={isSelected}
            onClick={(event) => select(row, event)}
            onDoubleClick={() => {
              if (!libraryPicker && !multiple) setPreviewRow(row)
            }}
            onContextMenu={event => {
              if (libraryPicker) return
              event.preventDefault()
              setFolderMenu(null)
              setDraftMenu(null)
              setMenu({ row, x: event.clientX, y: event.clientY })
            }}
            onKeyDown={event => {
              if (event.target !== event.currentTarget) return
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault()
                select(row)
                return
              }
              if (libraryPicker || (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10'))) return
              event.preventDefault()
              const box = event.currentTarget.getBoundingClientRect()
              setFolderMenu(null)
              setDraftMenu(null)
              setMenu({ row, x: box.left, y: box.bottom })
            }}>
            <span className="fl-lib-thumb-wrap">
              <TileImage account={account} row={row} />
              {rowMeta?.trash && (
                <span className="fl-lib-card-badges-tl">
                  <span className="fl-lib-card-trash-pill">待清理</span>
                </span>
              )}
              <button
                type="button"
                className={'fl-lib-star-btn' + (isFav ? ' is-active' : '')}
                aria-label={isFav ? `取消收藏「${title}」` : `星标收藏「${title}」`}
                aria-pressed={isFav}
                data-tooltip={isFav ? '取消收藏' : '星标收藏（快捷筛选与 3D 快捷调用）'}
                onClick={(e) => {
                  e.stopPropagation()
                  toggleRowFavorite(row)
                }}
                onDoubleClick={(e) => e.stopPropagation()}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') e.stopPropagation()
                }}
              >
                {isFav ? '★' : '☆'}
              </button>
              {layers !== null && (
                <span className={'fl-lib-layer-pill dot-num' + (layers > 3000 ? ' is-heavy' : '')}>
                  {layers} 层
                </span>
              )}
            </span>
            <span className="art-slot-foot">
              <strong data-tooltip={title}>{title}</strong>
              <span className="section-meta fl-lib-card-info" data-tooltip={fullDetails || details}>{details}</span>
            </span>
          </div>
        })}
      </div>
      <div ref={tail} className="fl-vinyl-tail" aria-hidden="true" />
      {!count && !error && (
        <div className="fl-empty" style={{ padding: '32px 16px' }}>
          {reading ? (
            <LatticeLoader label="正在扫描贴图库…" size={20} showTimer />
          ) : !account ? (
            <EmptyStarterCard
              icon={
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="12" cy="8.5" r="3.5" />
                  <path d="M5 19.5c1.4-3.3 4.1-5 7-5s5.6 1.7 7 5" />
                </svg>
              }
              kicker="NO ACCOUNT"
              title="尚未选择贴图库账号"
              description="请在上方选择本机游戏存档账号，或确认游戏存档目录已经就绪。"
              actions={[
                { label: '重新扫描账号', primary: true, disabled: busy || reading, onClick: () => setRefresh(n => n + 1) },
                { label: '前往设置', onClick: () => go('settings') },
              ]}
            />
          ) : onlyFav && favRowsCount === 0 && !query.trim() && layerBand === 'all' && !onlyTrash && !dupOnly ? (
            <EmptyStarterCard
              icon={
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                  <path d="m12 3.5 2.6 5.3 5.9.8-4.3 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.3-4.1 5.9-.8L12 3.5Z" />
                </svg>
              }
              kicker="FAVORITES"
              title="还没有星标收藏的贴图"
              description="将鼠标悬停在任意贴图卡片右上角点亮星标，就能收进收藏夹以便随时调用。"
              actions={[
                { label: '查看全部贴图', primary: true, onClick: () => setOnlyFav(false) },
              ]}
            />
          ) : query.trim() || activeFilterCount > 0 ? (
            <EmptyStarterCard
              icon={<Icon name="search" size={20} />}
              kicker="NO MATCHES"
              title="没有匹配的贴图"
              description="当前搜索关键字或筛选条件下没有找到对应贴图，可调整条件或一键重置。"
              actions={[
                {
                  label: '清除全部筛选',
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
              description="直接把贴图卡片拖进此文件夹就能归类整理，也可以直接向这里导入贴图文件。"
              actions={(() => {
                const acts: EmptyStarterAction[] = []
                if (!libraryPicker && vaultWritable) {
                  acts.push({
                    label: '导入贴图到此文件夹',
                    primary: true,
                    disabled: busy || !account || !vaultWritable,
                    onClick: () => void handleImportClick(activeFolder.id),
                  })
                }
                acts.push({
                  label: '返回全部贴图',
                  primary: acts.length === 0,
                  onClick: () => {
                    setCreatingFolder(false)
                    setScope('all')
                  },
                })
                return acts
              })()}
              hint="提示：也可以直接把 .zip / .json / C_group 文件拖进窗口导入到此文件夹。"
            />
          ) : (scope === 'in_game' || scope === 'archived') && baseRows.length > 0 ? (
            <EmptyStarterCard
              icon={
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                  <path d="m12 3.5 8.5 4.7L12 13 3.5 8.2 12 3.5Z" />
                  <path d="m3.5 12.2 8.5 4.8 8.5-4.8" />
                  <path d="m3.5 16.2 8.5 4.8 8.5-4.8" />
                </svg>
              }
              kicker={scope === 'in_game' ? 'IN-GAME SLOTS' : 'LOCAL VAULT'}
              title={scope === 'in_game' ? '游戏内暂无贴图' : '本地备份库还是空的'}
              description={
                scope === 'in_game'
                  ? '当前账号的游戏存档里还没有贴图，可刷新扫描或切换查看全部贴图。'
                  : '将游戏贴图备份到本地，或直接导入外部贴图文件后就会保存在这里。'
              }
              actions={(() => {
                const acts: EmptyStarterAction[] = [
                  { label: '查看全部贴图', primary: true, onClick: () => setScope('all') },
                ]
                if (!libraryPicker && vaultWritable) {
                  acts.push({
                    label: '导入贴图',
                    disabled: busy || !account || !vaultWritable,
                    onClick: () => void handleImportClick(),
                  })
                } else {
                  acts.push({
                    label: '刷新扫描',
                    disabled: busy || reading,
                    onClick: () => setRefresh(n => n + 1),
                  })
                }
                return acts
              })()}
              hint="提示：也可以直接把 .zip / .json / C_group 文件拖进窗口导入。"
            />
          ) : (
            <EmptyStarterCard
              icon={
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                  <path d="m12 3.5 8.5 4.7L12 13 3.5 8.2 12 3.5Z" />
                  <path d="m3.5 12.2 8.5 4.8 8.5-4.8" />
                  <path d="m3.5 16.2 8.5 4.8 8.5-4.8" />
                </svg>
              }
              kicker="READY TO CREATE"
              title="贴图库还是空的"
              description="导入本地贴图文件，或在贴图编辑器里从零绘制你的第一组图组。"
              actions={(() => {
                const acts: EmptyStarterAction[] = []
                if (!libraryPicker && vaultWritable) {
                  acts.push({
                    label: '导入贴图',
                    primary: true,
                    disabled: busy || !account || !vaultWritable,
                    onClick: () => void handleImportClick(),
                  })
                } else {
                  acts.push({
                    label: '刷新扫描贴图库',
                    primary: true,
                    disabled: busy || reading,
                    onClick: () => setRefresh(n => n + 1),
                  })
                }
                if (!libraryPicker && canEditor) {
                  acts.push({
                    label: '打开贴图编辑器',
                    onClick: () => go('06'),
                  })
                }
                return acts
              })()}
              hint="提示：也可以直接把 .zip / .json / C_group 文件拖进窗口导入。"
            />
          )}
        </div>
      )}
      </>
      )}
      </div>
    </div>

    {filterPresence.mounted && createPortal(
      <div
        ref={filterPopoverRef}
        className={`fl-lib-popover${editingPins ? ' is-editing-pins' : ''}${draggingPin?.from === 'popover' ? ' is-drag-faded' : ''}${filterPresence.exiting ? ' fl-pop-exiting' : ''}`}
        role="dialog"
        aria-label="贴图库筛选"
        style={{ top: filterPos.top, left: filterPos.left, width: filterPos.width }}
      >
        <div className="fl-lib-pop-section">
          <div className="fl-lib-pop-label">收藏与清理</div>
          <div className="fl-lib-pop-pills">
            {renderPinnableChip({
              pinId: 'fav',
              label: '★ 收藏',
              countBadge: activeFolder ? scopeRows.filter((r) => isRowFavorited(r)).length : favRowsCount,
              active: onlyFav,
              tone: 'amber',
              onClick: () => setOnlyFav((v) => !v),
            })}
            {renderPinnableChip({
              pinId: 'trash',
              label: '待清理',
              active: onlyTrash,
              tone: 'warn',
              onClick: () => setOnlyTrash((v) => !v),
            })}
          </div>
        </div>

        <div className="fl-lib-pop-section">
          <div className="fl-lib-pop-label">层数规模</div>
          <div className="fl-lib-pop-pills">
            <button
              type="button"
              className={`fl-lib-pop-chip${layerBand === 'all' ? ' active' : ''}`}
              aria-pressed={layerBand === 'all'}
              onClick={() => setLayerBand('all')}
            >
              全部
            </button>
            {renderPinnableChip({
              pinId: 'size_light',
              label: '轻标 (<100)',
              active: layerBand === 'light',
              onClick: () => setLayerBand((v) => (v === 'light' ? 'all' : 'light')),
            })}
            {renderPinnableChip({
              pinId: 'size_mid',
              label: '中等 (100–600)',
              active: layerBand === 'mid',
              onClick: () => setLayerBand((v) => (v === 'mid' ? 'all' : 'mid')),
            })}
            {renderPinnableChip({
              pinId: 'size_portrait',
              label: '立绘 (>600)',
              active: layerBand === 'heavy',
              onClick: () => setLayerBand((v) => (v === 'heavy' ? 'all' : 'heavy')),
            })}
          </div>
        </div>

        <div className="fl-lib-pop-foot">
          <span className="fl-lib-pop-summary">
            {editingPins
              ? <>点选或拖至顶栏固定 <strong>{pinnedControls.length}</strong> / {MAX_PINNED}</>
              : <>命中 <strong>{count}</strong> / {scopeRows.length} 组</>}
          </span>
          <div className="fl-lib-pop-foot-acts">
            <button
              type="button"
              className={`fl-lib-pop-edit-btn${editingPins ? ' is-active' : ''}`}
              aria-pressed={editingPins}
              onClick={() => {
                setEditingPins((v) => !v)
                clearMarkTooltips()
              }}
            >
              {editingPins ? '完成自定义' : '自定义顶栏'}
            </button>
            <button
              type="button"
              className="btn-secondary btn-compact"
              disabled={pureFilterCount === 0}
              onClick={resetPureFilters}
            >
              重置筛选
            </button>
          </div>
        </div>
      </div>,
      document.body,
    )}

    {viewPresence.mounted && createPortal(
      <div
        ref={viewPopoverRef}
        className={`fl-lib-popover${editingPins ? ' is-editing-pins' : ''}${draggingPin?.from === 'popover' ? ' is-drag-faded' : ''}${viewPresence.exiting ? ' fl-pop-exiting' : ''}`}
        role="dialog"
        aria-label="贴图库视图与排序"
        style={{ top: viewPos.top, left: viewPos.left, width: viewPos.width }}
      >
        <div className="fl-lib-pop-section">
          <div className="fl-lib-pop-label">排序方式</div>
          <div className="fl-lib-pop-pills">
            {(
              [
                ['name', '名称'],
                ['recent', '最近修改'],
                ['layers', '层数'],
              ] as const
            ).map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                className={`fl-lib-pop-chip${sortBy === k ? ' active' : ''}`}
                aria-pressed={sortBy === k}
                onClick={() => {
                  setSortBy(k)
                  try { localStorage.setItem('library.sortBy', k) } catch {}
                }}
              >
                {lbl}
              </button>
            ))}
          </div>
        </div>

        <div className="fl-lib-pop-section">
          <div className="fl-lib-pop-label">展示模式</div>
          <div className="fl-lib-pop-pills">
            <button
              type="button"
              className={`fl-lib-pop-chip${!dupOnly ? ' active' : ''}`}
              aria-pressed={!dupOnly}
              onClick={() => setDupOnly(false)}
            >
              常规网格
            </button>
            {renderPinnableChip({
              pinId: 'dup',
              label: '按疑似重复聚组',
              countBadge: `${duplicateGroupCount} 组`,
              active: dupOnly,
              onClick: () => setDupOnly((v) => !v),
            })}
          </div>
        </div>

        <div className="fl-lib-pop-section">
          <div className="fl-lib-pop-label">文件夹货架</div>
          <div className="fl-lib-pop-pills">
            {renderPinnableChip({
              pinId: 'folders',
              label: foldersCollapsed ? '显示文件夹货架' : '收起文件夹货架',
              countBadge: customFolders.length,
              active: !foldersCollapsed,
              onClick: () => {
                setFoldersCollapsed((v) => !v)
                clearMarkTooltips()
              },
            })}
          </div>
        </div>

        <div className="fl-lib-pop-foot">
          <span className="fl-lib-pop-summary">
            {editingPins
              ? <>点选或拖至顶栏固定 <strong>{pinnedControls.length}</strong> / {MAX_PINNED}</>
              : <>可拖至顶栏固定 · <strong>{pinnedControls.length}</strong> / {MAX_PINNED}</>}
          </span>
          <button
            type="button"
            className={`fl-lib-pop-edit-btn${editingPins ? ' is-active' : ''}`}
            aria-pressed={editingPins}
            onClick={() => {
              setEditingPins((v) => !v)
              clearMarkTooltips()
            }}
          >
            {editingPins ? '完成自定义' : '自定义顶栏'}
          </button>
        </div>
      </div>,
      document.body,
    )}

    {page === 'library' && pinCtxMenu && createPortal(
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
                    clearMarkTooltips()
                    setPinnedControls([])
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

    {folderMenu && (
      <ViewportMenu x={folderMenu.x} y={folderMenu.y} label="文件夹操作" onClose={() => setFolderMenu(null)}>
        {folderMenu.kind === 'custom' ? (
          <>
            <button ref={folderMenuButton} type="button" role="menuitem" onClick={() => {
              setScope('folder:' + folderMenu.folder.id)
              setFolderMenu(null)
              window.dispatchEvent(new CustomEvent('formloom:clear-tooltip'))
              folderMenuAnchor.current?.focus({ preventScroll: true })
            }}>
              打开
            </button>
            <button type="button" role="menuitem" disabled={!safe} onClick={() => {
              setRenamingFolder({ id: folderMenu.folder.id, name: folderMenu.folder.name })
              setFolderMenu(null)
            }}>
              重命名
            </button>
            <button type="button" role="menuitem" disabled={!safe} onClick={() => {
              const fid = folderMenu.folder.id
              setFolderMenu(null)
              void handleImportClick(fid)
            }}>
              导入贴图到此目录…
            </button>
            <div className="fl-vinyl-menu-sep" role="separator" />
            <button type="button" role="menuitem" className="fl-menu-danger" disabled={!safe}
              onClick={() => {
                const target = folderMenu.folder
                setFolderMenu(null)
                setConfirmDeleteFolder(target)
              }}>
              删除文件夹（保留贴图）
            </button>
          </>
        ) : (
          <>
            <button ref={folderMenuButton} type="button" role="menuitem" onClick={() => { setScope(folderMenu.scope); setFolderMenu(null) }}>
              打开「{folderMenu.title}」
            </button>
            <button type="button" role="menuitem" disabled={busy || reading || editorLoading} onClick={() => {
              setFolderMenu(null)
              setRefresh(n => n + 1)
            }}>
              刷新列表
            </button>
            {folderMenu.scope !== 'editor' && (
              <button type="button" role="menuitem" disabled={!safe} onClick={() => {
                setFolderMenu(null)
                void handleImportClick()
              }}>
                导入贴图…
              </button>
            )}
            <div className="fl-vinyl-menu-sep" role="separator" />
            <button type="button" role="menuitem" disabled={!safe} onClick={() => {
              setFolderMenu(null)
              setRenamingFolder(null)
              setCreatingFolder(true)
            }}>
              新建自定义文件夹
            </button>
          </>
        )}
      </ViewportMenu>
    )}

    {draftMenu && (
      <ViewportMenu x={draftMenu.x} y={draftMenu.y} label="草稿操作" onClose={() => setDraftMenu(null)}>
        {canEditor && (
          <button type="button" role="menuitem" onClick={() => {
            const id = draftMenu.doc.id
            setDraftMenu(null)
            openEditor({ document: id })
          }}>
            打开贴图编辑
          </button>
        )}
        {!libraryPicker && canLivery3D && (
          <button type="button" role="menuitem" onClick={() => {
            const doc = draftMenu.doc
            setDraftMenu(null)
            sendDraftToLivery3D(doc, draftTitle(doc))
          }}>
            送入 3D 涂装
          </button>
        )}
        {(canEditor || (!libraryPicker && canLivery3D)) && (
          <div className="fl-vinyl-menu-sep" role="separator" />
        )}
        <button type="button" role="menuitem" className="fl-menu-danger" disabled={busy} onClick={() => {
          const doc = draftMenu.doc
          setDraftMenu(null)
          scheduleDeleteDrafts([doc])
        }}>
          删除草稿
        </button>
      </ViewportMenu>
    )}

    {menu && <ViewportMenu x={menu.x} y={menu.y} label="贴图操作" onClose={() => setMenu(null)}>
      {canEditor && (
        <button ref={menuButton} type="button" role="menuitem" disabled={!canRead || !eligible(menu.row)}
          onClick={() => { edit([menu.row]); setMenu(null) }}>进入贴图编辑器</button>
      )}
      {!libraryPicker && canLivery3D && (
        <button ref={!canEditor ? menuButton : undefined} type="button" role="menuitem" disabled={!canRead || !eligible(menu.row)}
          onClick={() => { const t = menu.row; setMenu(null); sendToLivery3D(t) }}>送入 3D 涂装</button>
      )}
      <button ref={!canEditor && (libraryPicker || !canLivery3D) ? menuButton : undefined} type="button" role="menuitem"
        onClick={() => { toggleRowFavorite(menu.row); setMenu(null) }}>
        {isRowFavorited(menu.row) ? '★ 取消收藏' : '☆ 标记收藏'}
      </button>
      <button type="button" role="menuitem"
        onClick={() => { toggleVinylMeta(menu.row.slot, 'trash'); setMenu(null) }}>
        {getVinylMeta(menu.row.slot)?.trash ? '取消待清理标记' : '标记为待清理'}
      </button>
      <button
        type="button"
        role="menuitem"
        disabled={!safe || !eligible(menu.row) || !menu.row.revision || (Boolean(menu.row.in_game) && gameRunning)}
        data-tooltip={menu.row.in_game && gameRunning ? gameWriteBlockedReason : undefined}
        onClick={() => {
          const row = menu.row
          setMenu(null)
          setRenamingVinyl({ row, name: row.name || '' })
        }}
      >
        重命名{menu.row.in_game ? (gameRunning ? '（需退出游戏）' : '（同步游戏）') : ''}
      </button>
      {canAddToFace && (
        <button type="button" role="menuitem"
          className={!safe || !project ? 'is-disabled-hint' : undefined}
          aria-disabled={!safe || !project}
          onClick={() => {
            if (!vaultWritable) { setMenu(null); notify('本地贴图库暂不可用，请先恢复或前往设置切换目录'); return }
            if (!project) { setMenu(null); notify('请先在「选车排雷」绑定车型或新建工程'); return }
            if (!safe) return
            const target = menu.row
            setMenu(null)
            void addToFace([target])
          }}>添加到{faces.find(item => item.value === face)?.label || '车面'}</button>
      )}

      <div className="fl-vinyl-menu-sep" role="separator" />

      {menu.row.in_game && !menu.row.archived && (
        <>
          <button type="button" role="menuitem" disabled={!safe || !canDo('archive', menu.row)}
            onClick={() => run('archive', [menu.row])}>备份</button>
          <button
            type="button"
            role="menuitem"
            disabled={!safe || gameRunning || !canDo('archive-delete', menu.row)}
            data-tooltip={gameRunning ? gameWriteBlockedReason : undefined}
            onClick={() => run('archive-delete', [menu.row])}
          >
            备份并移出游戏
          </button>
        </>
      )}
      {menu.row.in_game && menu.row.archived && (
        <button type="button" role="menuitem" className="is-disabled-hint" aria-disabled="true"
          onClick={() => { setMenu(null); notify('该贴图当前版本已在织形本地库中有备份') }}>
          ✓ 已备份至织形
        </button>
      )}
      {!menu.row.in_game && menu.row.archived && (
        <button
          type="button"
          role="menuitem"
          disabled={!safe || gameRunning || !canDo('restore', menu.row)}
          data-tooltip={gameRunning ? gameWriteBlockedReason : undefined}
          onClick={() => run('restore', [menu.row])}
        >
          恢复到游戏
        </button>
      )}

      {(activeFolder || customFolders.filter(f => !f.slots.includes(menu.row.slot)).length > 0) && (
        <div className="fl-vinyl-menu-sep" role="separator" />
      )}
      {activeFolder && (
        <button
          type="button"
          role="menuitem"
          disabled={!safe}
          onClick={() => void modifyFolderItems(activeFolder.id, activeFolder.name, [menu.row.slot], 'remove')}
        >
          移出「{activeFolder.name}」
        </button>
      )}
      {orderedFolders.filter(({ folder }) => !folder.slots.includes(menu.row.slot)).length > 0 && (
        <>
          <span className="fl-vinyl-menu-label">归入文件夹</span>
          {orderedFolders
            .filter(({ folder }) => !folder.slots.includes(menu.row.slot))
            .slice(0, 10)
            .map(({ folder, label }) => (
              <button
                key={folder.id}
                type="button"
                role="menuitem"
                disabled={!safe}
                onClick={() => void modifyFolderItems(folder.id, folder.name, [menu.row.slot], 'add')}
              >
                {label}
              </button>
            ))}
        </>
      )}

      <div className="fl-vinyl-menu-sep" role="separator" />
      <button
        type="button"
        role="menuitem"
        className="fl-menu-danger"
        disabled={!safe || !canDo('delete', menu.row) || (Boolean(menu.row.in_game) && gameRunning)}
        data-tooltip={menu.row.in_game && gameRunning ? gameWriteBlockedReason : undefined}
        onClick={() => run('delete', [menu.row])}
      >
        {menu.row.in_game ? '从游戏存档删除' : '从本地库删除'}
      </button>
    </ViewportMenu>}

    {page === 'library' && !libraryPicker && scope !== 'editor' && selected.length > 0 && !previewRow && createPortal(
      (() => {
        const faceLabel = faces.find((item) => item.value === face)?.label || '车面'
        if (selected.length > 1) {
          const totalLayers = selected.reduce((sum, r) => sum + (typeof r.layer_count === 'number' ? r.layer_count : 0), 0)
          const knownLayers = selected.filter(r => typeof r.layer_count === 'number').length
          const overLimit = totalLayers > 3000
          const restorable = selected.filter(r => !r.in_game && r.archived && canDo('restore', r))
          const archivable = selected.filter(r => r.in_game && !r.archived && canDo('archive', r))
          const removable = selected.filter(r => r.in_game && canDo('archive-delete', r))
          const sendable3D = selected.filter(eligible)
          return (
            <div className="fl-lib-action-dock" role="toolbar" aria-label="批量选中贴图快捷操作">
              <div className="fl-lib-dock-meta">
                <div className="fl-lib-dock-title-row">
                  <strong>已选 {selected.length} 组</strong>
                  {knownLayers > 0 && (
                    <span className={'fl-lib-dock-pill dot-num' + (overLimit ? ' is-warn' : '')}>
                      合计 {totalLayers} 层
                    </span>
                  )}
                </div>
                <span className="section-meta">
                  {overLimit ? '超出单面 3000 层上限，建议分面放置' : '支持直接拖到任意文件夹，或使用右侧批量操作'}
                </span>
              </div>
              <span className="fl-lib-dock-sep" aria-hidden="true" />
              <div className="fl-lib-dock-group" role="group" aria-label="归类与上车">
                {canLivery3D && sendable3D.length > 0 && (
                  <button
                    type="button"
                    className="btn-secondary btn-compact"
                    disabled={!canRead || sendable3D.length > 50}
                    data-tooltip={
                      sendable3D.length > 50
                        ? '单次最多送入 50 组贴图'
                        : undefined
                    }
                    onClick={() => sendToLivery3D(sendable3D)}
                  >
                    送入 3D 涂装
                  </button>
                )}
                {canAddToFace && (
                  <button
                    type="button"
                    className={(restorable.length > 0 ? 'btn-secondary' : 'btn-primary') + ' btn-compact' + (!safe || !project ? ' is-disabled-hint' : '')}
                    aria-disabled={!safe || !project}
                    onClick={() => {
                      if (!project) { notify('请先在「选车排雷」绑定车型或新建工程'); return }
                      if (!safe) return
                      void addToFace(selected)
                    }}
                  >
                    添加到{faceLabel}
                  </button>
                )}
                {orderedFolders.length > 0 && (
                  <SelectMenu
                    aria-label="批量归入文件夹"
                    value=""
                    disabled={!safe}
                    onValueChange={(fid) => {
                      const target = customFolders.find(f => f.id === fid)
                      if (target) void modifyFolderItems(target.id, target.name, selected.map(r => r.slot), 'add')
                    }}
                  >
                    <Choice value="" disabled>归入文件夹…</Choice>
                    {orderedFolders.map(({ folder, label }) => <Choice key={folder.id} value={folder.id}>{label}</Choice>)}
                  </SelectMenu>
                )}
              </div>
              {(restorable.length > 0 || archivable.length > 0 || removable.length > 0) && (
                <>
                  <span className="fl-lib-dock-sep" aria-hidden="true" />
                  <div className="fl-lib-dock-group" role="group" aria-label="存档同步">
                    {restorable.length > 0 && (
                      <button
                        type="button"
                        className="btn-primary btn-compact"
                        disabled={!safe || gameRunning}
                        data-tooltip={gameRunning ? gameWriteBlockedReason : undefined}
                        onClick={() => run('restore', restorable)}
                      >
                        写回游戏 ({restorable.length})
                      </button>
                    )}
                    {archivable.length > 0 && (
                      <button
                        type="button"
                        className="btn-secondary btn-compact"
                        disabled={!safe}
                        onClick={() => run('archive', archivable)}
                      >
                        备份 ({archivable.length})
                      </button>
                    )}
                    {removable.length > 0 && (
                      <button
                        type="button"
                        className="btn-secondary btn-compact"
                        disabled={!safe || gameRunning}
                        data-tooltip={gameRunning ? gameWriteBlockedReason : '备份到织形本地库并从游戏存档中移出，腾出游戏槽位'}
                        onClick={() => run('archive-delete', removable)}
                      >
                        移出游戏 ({removable.length})
                      </button>
                    )}
                  </div>
                </>
              )}
              <span className="fl-lib-dock-sep" aria-hidden="true" />
              <button
                type="button"
                className="fl-lib-dock-close"
                aria-label="取消选中"
                data-tooltip="取消选中（Esc）"
                onClick={() => { setChecked([]); setMultiple(false) }}
              >
                ×
              </button>
            </div>
          )
        }
        const activeRow = selected[0]
        const activeTitle = activeRow.name || activeRow.label || '未命名贴图'
        const activeLoc = activeRow.in_game ? (activeRow.archived ? '游戏内 · 已备份' : '游戏内 · 未备份') : '织形本地库'
        const activeTime = formatVinylTime(activeRow.recent_key)
        const activeFolders = folderNamesBySlot.get(activeRow.slot) || []
        const activeLayers = typeof activeRow.layer_count === 'number' ? activeRow.layer_count : null
        return (
          <div className="fl-lib-action-dock" role="toolbar" aria-label="已选贴图快捷操作">
            <div className="fl-lib-dock-meta">
              <div className="fl-lib-dock-title-row">
                <strong data-tooltip={activeTitle}>{activeTitle}</strong>
                {activeLayers !== null && (
                  <span className={'fl-lib-dock-pill dot-num' + (activeLayers > 3000 ? ' is-warn' : '')}>
                    {activeLayers} 层
                  </span>
                )}
                {activeFolders[0] && (
                  <span className="fl-lib-dock-pill" data-tooltip={activeFolders[0]}>{activeFolders[0]}</span>
                )}
              </div>
              <span className="section-meta">
                {activeLoc}
                {activeTime ? ` · ${activeTime}` : ''}
              </span>
            </div>
            <span className="fl-lib-dock-sep" aria-hidden="true" />
            <div className="fl-lib-dock-group" role="group" aria-label="查看与编辑">
              <button
                type="button"
                className="btn-secondary btn-compact"
                data-tooltip="Space"
                onClick={() => setPreviewRow(activeRow)}
              >
                查看大图
              </button>
              {canEditor && (
                <button
                  type="button"
                  className="btn-primary btn-compact"
                  disabled={!canRead || !eligible(activeRow)}
                  onClick={() => edit([activeRow])}
                >
                  进入贴图编辑器
                </button>
              )}
              {canLivery3D && eligible(activeRow) && (
                <button
                  type="button"
                  className="btn-secondary btn-compact"
                  disabled={!canRead}
                  onClick={() => sendToLivery3D(activeRow)}
                >
                  送入 3D 涂装
                </button>
              )}
              {canAddToFace && (
                <button
                  type="button"
                  className={'btn-secondary btn-compact' + (!safe || !project ? ' is-disabled-hint' : '')}
                  aria-disabled={!safe || !project}
                  onClick={() => {
                    if (!vaultWritable) { notify('本地贴图库暂不可用，请先恢复或前往设置切换目录'); return }
                    if (!project) { notify('请先在「选车排雷」绑定车型或新建工程'); return }
                    if (!safe) return
                    void addToFace([activeRow])
                  }}
                >
                  添加到{faceLabel}
                </button>
              )}
            </div>
            <span className="fl-lib-dock-sep" aria-hidden="true" />
            <div className="fl-lib-dock-group" role="group" aria-label="管理与存储">
              <button
                type="button"
                className="btn-secondary btn-compact"
                disabled={!safe || !eligible(activeRow) || !activeRow.revision || (Boolean(activeRow.in_game) && gameRunning)}
                data-tooltip={
                  !vaultWritable
                    ? '本地备份库暂不可用，请先恢复或前往设置切换目录'
                    : activeRow.in_game && gameRunning
                      ? gameWriteBlockedReason
                      : activeRow.in_game
                        ? '直接修改游戏存档中的贴图名称（需先退出游戏）'
                        : '修改织形本地库中的贴图名称'
                }
                onClick={() => setRenamingVinyl({ row: activeRow, name: activeRow.name || '' })}
              >
                重命名
              </button>
              {activeRow.in_game && !activeRow.archived && (
                <button
                  type="button"
                  className="btn-secondary btn-compact"
                  disabled={!safe || !canDo('archive', activeRow)}
                  onClick={() => run('archive', [activeRow])}
                >
                  备份
                </button>
              )}
              {!activeRow.in_game && activeRow.archived && (
                <button
                  type="button"
                  className="btn-secondary btn-compact"
                  disabled={!safe || gameRunning || !canDo('restore', activeRow)}
                  data-tooltip={gameRunning ? gameWriteBlockedReason : undefined}
                  onClick={() => run('restore', [activeRow])}
                >
                  写回游戏
                </button>
              )}
              <button
                type="button"
                className="btn-secondary btn-compact fl-menu-danger"
                disabled={!safe || !canDo('delete', activeRow) || (Boolean(activeRow.in_game) && gameRunning)}
                data-tooltip={activeRow.in_game && gameRunning ? gameWriteBlockedReason : undefined}
                onClick={() => run('delete', [activeRow])}
              >
                删除
              </button>
            </div>
            <span className="fl-lib-dock-sep" aria-hidden="true" />
            <button
              type="button"
              className="fl-lib-dock-close"
              aria-label="取消选中"
              data-tooltip="取消选中（Esc）"
              onClick={() => setChecked([])}
            >
              ×
            </button>
          </div>
        )
      })(),
      document.body,
    )}

    {page === 'library' && renamingVinyl && createPortal(
      <div
        ref={renameVinylModalRef}
        className="fl-hard-alert-backdrop"
        role="dialog"
        aria-modal="true"
        aria-label="重命名贴图"
        onClick={() => { if (!busyRef.current) setRenamingVinyl(null) }}
      >
        <form
          className="fl-ed-snap-modal fl-lib-rename-modal"
          onClick={(e) => e.stopPropagation()}
          onSubmit={(e) => {
            e.preventDefault()
            void handleRenameVinyl()
          }}
        >
          <div className="fl-ed-snap-head">
            <div className="fl-ed-snap-head-text">
              <div className="fl-ed-snap-title-row">
                <strong>重命名贴图</strong>
                <span className={'fl-ed-snap-quota dot-num' + (renamingVinyl.name.trim().length > 11 ? ' is-warn' : '')}>
                  {renamingVinyl.name.trim().length} / 11
                </span>
              </div>
              <span className="section-meta">
                {renamingVinyl.row.in_game
                  ? '将同步改写游戏存档中的贴图名（需先退出游戏，不改动矢量图形）'
                  : '仅修改织形本地库中的贴图名，下次写回游戏时自动生效'}
              </span>
            </div>
            <button
              type="button"
              className="fl-ed-snap-close"
              aria-label="关闭重命名窗口"
              disabled={busy}
              onClick={() => setRenamingVinyl(null)}
            >
              ×
            </button>
          </div>
          <input
            className="text-input"
            autoFocus
            maxLength={11}
            value={renamingVinyl.name}
            placeholder="输入 1–11 个字符的新名称…"
            onChange={(e) => setRenamingVinyl({ ...renamingVinyl, name: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && !busy) {
                e.stopPropagation()
                setRenamingVinyl(null)
              }
            }}
          />
          {renamingVinyl.row.in_game && gameRunning && (
            <div style={{ fontSize: 12, color: 'var(--warn-ink, var(--warn))' }}>{gameWriteBlockedReason}</div>
          )}
          <div className="fl-inline" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="btn-secondary" disabled={busy} onClick={() => setRenamingVinyl(null)}>
              取消
            </button>
            <button
              type="submit"
              className="btn-primary"
              disabled={
                busy ||
                !renamingVinyl.name.trim() ||
                renamingVinyl.name.trim().length > 11 ||
                (Boolean(renamingVinyl.row.in_game) && gameRunning)
              }
            >
              {busy ? '保存中…' : '保存'}
            </button>
          </div>
        </form>
      </div>,
      document.body,
    )}

    {page === 'library' && previewRow && createPortal(
      (() => {
        const pTitle = previewRow.name || previewRow.label || '未命名贴图'
        const pLoc = previewRow.in_game ? (previewRow.archived ? '游戏内 · 已备份' : '游戏内 · 未备份') : '织形本地库'
        const pTime = formatVinylTime(previewRow.recent_key)
        const pFolders = folderNamesBySlot.get(previewRow.slot) || []
        const pLayers = typeof previewRow.layer_count === 'number' ? previewRow.layer_count : null
        const pVer = previewRow.revision || previewRow.thumbnail_revision
        const pIdx = filtered.findIndex((r) => keyOf(r) === keyOf(previewRow))
        const pRank = inGameRankBySlot.get(previewRow.slot)
        const pFav = isRowFavorited(previewRow)
        const faceLabel = faces.find((item) => item.value === face)?.label || '车面'
        const stepPreview = (delta: number) => {
          if (pIdx < 0 || filtered.length < 2) return
          const nextRow = filtered[(pIdx + delta + filtered.length) % filtered.length]
          setPreviewRow(nextRow)
          setPreviewZoom(1)
          setPreviewPan({ x: 0, y: 0 })
          setChecked([keyOf(nextRow)])
          lastAnchorRef.current = keyOf(nextRow)
        }
        return (
          <div
            ref={previewModalRef}
            className="fl-lib-lightbox-backdrop"
            role="dialog"
            aria-modal="true"
            aria-label={'贴图大图预览 · ' + pTitle}
            onClick={() => setPreviewRow(null)}
          >
            <div className="fl-lib-lightbox" onClick={(e) => e.stopPropagation()}>
              <div className="fl-lib-lightbox-head">
                <div className="fl-lib-lightbox-title">
                  <div className="fl-lib-dock-title-row">
                    <strong data-tooltip={pTitle}>{pTitle}</strong>
                    {pLayers !== null && (
                      <span className={'fl-lib-dock-pill dot-num' + (pLayers > 3000 ? ' is-warn' : '')}>
                        {pLayers} 层
                      </span>
                    )}
                    {pFolders.map(name => (
                      <span key={name} className="fl-lib-dock-pill" data-tooltip={name}>{name}</span>
                    ))}
                  </div>
                  <span className="section-meta">
                    {pLoc}
                    {pRank ? ` · 游戏第 ${pRank} 位 (${Math.ceil(pRank / 4)}行${((pRank - 1) % 4) + 1}列)` : ''}
                    {pTime ? ` · ${pTime}` : ''}
                    {pVer ? ` · #${String(pVer).slice(0, 8)}` : ''}
                    {pIdx >= 0 ? ` · ${pIdx + 1} / ${filtered.length}` : ''}
                  </span>
                </div>
                <div className="fl-inline">
                  <Seg
                    value={previewBg}
                    onChange={(v) => setPreviewBg(v as 'dark' | 'neutral' | 'light' | 'checker')}
                    options={[
                      { value: 'dark', label: '深暗' },
                      { value: 'neutral', label: '中性灰' },
                      { value: 'light', label: '浅白' },
                      { value: 'checker', label: '棋盘格' },
                    ]}
                  />
                  <button
                    type="button"
                    className="btn-secondary"
                    aria-label="关闭大图预览"
                    onClick={() => setPreviewRow(null)}
                  >
                    关闭
                  </button>
                </div>
              </div>
              <div className="fl-lib-lightbox-body">
              <div
                ref={previewStageRef}
                className={'fl-lib-lightbox-stage is-' + previewBg}
                style={{ overflow: 'hidden', cursor: previewZoom > 1 ? 'grab' : 'default' }}
                onPointerDown={(e) => {
                  if (previewZoom <= 1) return
                  try { e.currentTarget.setPointerCapture(e.pointerId) } catch { /* ignore */ }
                  previewPanDrag.current = { x: e.clientX, y: e.clientY, px: previewPan.x, py: previewPan.y }
                }}
                onPointerMove={(e) => {
                  if (!previewPanDrag.current) return
                  setPreviewPan({
                    x: previewPanDrag.current.px + (e.clientX - previewPanDrag.current.x),
                    y: previewPanDrag.current.py + (e.clientY - previewPanDrag.current.y),
                  })
                }}
                onPointerUp={(e) => {
                  previewPanDrag.current = null
                  if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                    e.currentTarget.releasePointerCapture(e.pointerId)
                  }
                }}
                onPointerCancel={(e) => {
                  previewPanDrag.current = null
                  if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                    e.currentTarget.releasePointerCapture(e.pointerId)
                  }
                }}
                onLostPointerCapture={() => { previewPanDrag.current = null }}
              >
                {filtered.length > 1 && (
                  <button
                    type="button"
                    className="fl-lib-lightbox-nav is-prev"
                    aria-label="上一张"
                    onClick={() => stepPreview(-1)}
                  >
                    ‹
                  </button>
                )}
                <div
                  style={{
                    display: 'grid',
                    placeItems: 'center',
                    width: '100%',
                    height: '100%',
                    transform: `translate(${previewPan.x}px, ${previewPan.y}px) scale(${previewZoom})`,
                    transformOrigin: 'center center',
                  }}
                >
                  {pVer ? (
                    <LibraryArtImage
                      path={pathOf(account, previewRow, pVer) + (previewRow.revision ? '/thumbnail' : '/local-thumbnail')}
                      version={pVer}
                      alt={pTitle}
                      fallbackSize={48}
                    />
                  ) : (
                    <span className="fl-lib-img-fallback" aria-hidden="true">
                      <Icon name="image" size={48} />
                    </span>
                  )}
                </div>
                <div className="fl-zoom-controls">
                  <span>{Math.round(previewZoom * 100)}%</span>
                  {(previewZoom !== 1 || previewPan.x !== 0 || previewPan.y !== 0) && (
                    <button
                      type="button"
                      className="fl-liv-icon-btn"
                      style={{ color: '#fff', height: 20 }}
                      onClick={() => { setPreviewZoom(1); setPreviewPan({ x: 0, y: 0 }) }}
                    >
                      重置
                    </button>
                  )}
                </div>
                {filtered.length > 1 && (
                  <button
                    type="button"
                    className="fl-lib-lightbox-nav is-next"
                    aria-label="下一张"
                    onClick={() => stepPreview(1)}
                  >
                    ›
                  </button>
                )}
              </div>
              </div>
              <div className="fl-lib-lightbox-foot">
                <span className="section-meta">滚轮缩放细节 · 左右方向键切图 · 空格或 Esc 关闭</span>
                <div className="fl-inline">
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => toggleRowFavorite(previewRow)}
                  >
                    {pFav ? '★ 已收藏' : '☆ 收藏'}
                  </button>
                  {!libraryPicker && canLivery3D && (
                    <button
                      type="button"
                      className="btn-secondary"
                      disabled={!canRead || !eligible(previewRow)}
                      onClick={() => { const t = previewRow; setPreviewRow(null); sendToLivery3D(t) }}
                    >
                      送入 3D 涂装
                    </button>
                  )}
                  {canEditor && (
                    <button
                      type="button"
                      className="btn-primary"
                      disabled={!canRead || !eligible(previewRow)}
                      onClick={() => { const t = previewRow; setPreviewRow(null); edit([t]) }}
                    >
                      进入贴图编辑器
                    </button>
                  )}
                  {canAddToFace && (
                    <button
                      type="button"
                      className={'btn-secondary' + (!safe || !project ? ' is-disabled-hint' : '')}
                      aria-disabled={!safe || !project}
                      onClick={() => {
                        if (!vaultWritable) { notify('本地贴图库暂不可用，请先恢复或前往设置切换目录'); return }
                        if (!project) { notify('请先在「选车排雷」绑定车型或新建工程'); return }
                        if (!safe) return
                        const t = previewRow
                        setPreviewRow(null)
                        void addToFace([t])
                      }}
                    >
                      添加到{faceLabel}
                    </button>
                  )}
                  {previewRow.in_game && !previewRow.archived && (
                    <button
                      type="button"
                      className="btn-secondary"
                      disabled={!safe || !canDo('archive', previewRow)}
                      onClick={() => { const t = previewRow; setPreviewRow(null); run('archive', [t]) }}
                    >
                      备份
                    </button>
                  )}
                  {!previewRow.in_game && previewRow.archived && (
                    <button
                      type="button"
                      className="btn-secondary"
                      disabled={!safe || gameRunning || !canDo('restore', previewRow)}
                      data-tooltip={gameRunning ? gameWriteBlockedReason : undefined}
                      onClick={() => { const t = previewRow; setPreviewRow(null); run('restore', [t]) }}
                    >
                      恢复到游戏
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn-secondary fl-menu-danger"
                    disabled={!safe || !canDo('delete', previewRow) || (Boolean(previewRow.in_game) && gameRunning)}
                    data-tooltip={previewRow.in_game && gameRunning ? gameWriteBlockedReason : undefined}
                    onClick={() => { const t = previewRow; setPreviewRow(null); run('delete', [t]) }}
                  >
                    删除
                  </button>
                </div>
              </div>
            </div>
          </div>
        )
      })(),
      document.body,
    )}

    {page === 'library' && confirm && createPortal(
      <div
        className="fl-hard-alert-backdrop"
        onClick={() => {
          if (!busyRef.current) {
            setConfirm(null)
          }
        }}
      >
        <div
          ref={confirmModalRef}
          className="fl-hard-alert-card fl-ed3d-modal-shell"
          style={{ width: 'min(480px, 92vw)' }}
          role="alertdialog"
          aria-modal="true"
          aria-label={`${actionText[confirm.action]}确认`}
          onClick={(e) => e.stopPropagation()}
        >
          {(() => {
            const deleting = confirm.action === 'delete'
            const game = confirm.rows.filter(row => row.in_game).length
            const local = confirm.rows.filter(row => row.archived).length
            const unbacked = confirm.rows.filter(row => row.in_game && !row.archived).length
            const blockedByGame = gameRunning && requiresGameWrite(confirm.action, confirm.rows)
            const submit = (target?: DeleteTarget) => {
              setConfirm(null)
              if (confirm.account !== accountRef.current) { notify('贴图库已切换，请重新选择'); return }
              const fresh = checkedTargets(confirm.action, confirm.rows, confirm.account, target)
              if (fresh) void execute(confirm.action, fresh, target)
            }
            return (
              <>
                <div className="fl-ed3d-modal-head">
                  <div style={{ minWidth: 0 }}>
                    <strong className="fl-hard-alert-title">
                      {actionText[confirm.action]} · {confirm.rows.length} 组
                    </strong>
                    <div className="section-meta" style={{ marginTop: 2 }}>
                      {accounts.find(item => item.account === confirm.account)?.label}
                    </div>
                  </div>
                </div>
                <div className="fl-ed3d-modal-body">
                  {blockedByGame && (
                    <div style={{ fontSize: 12, color: 'var(--warn-ink, var(--warn))' }}>{gameWriteBlockedReason}</div>
                  )}
                  <ul className="fl-hard-alert-list">
                    {confirm.rows.map(row => (
                      <li key={keyOf(row)}>
                        {row.name || row.label}
                        <span className="section-meta">　{row.in_game ? row.archived ? '游戏和本地' : '仅游戏' : '仅本地'}</span>
                      </li>
                    ))}
                  </ul>
                  {deleting && (
                    <p className="section-meta" style={{ margin: 0, lineHeight: 1.5 }}>
                      {game > 0 && local > 0 && `仅移出游戏将移出 ${game} 组，保留全部 ${local} 份本地备份。`}
                      {unbacked > 0 && `其中 ${unbacked} 组游戏贴图没有本地备份，删除后无法恢复。`}
                      {local > 0 && '彻底删除会永久删除所选的本地备份。'}
                    </p>
                  )}
                </div>
                <div className="fl-ed3d-modal-foot" style={{ flexWrap: 'wrap' }}>
                  <button type="button" className="btn-secondary" data-modal-initial-focus="" onClick={() => setConfirm(null)}>
                    取消
                  </button>
                  {deleting && game > 0 && local > 0 && (
                    <button
                      type="button"
                      className="btn-secondary"
                      disabled={busy || gameRunning}
                      data-tooltip={gameRunning ? gameWriteBlockedReason : undefined}
                      onClick={() => submit('game')}
                    >
                      仅移出游戏
                    </button>
                  )}
                  {deleting ? (
                    <button
                      type="button"
                      className="btn-primary fl-lib-danger-solid"
                      disabled={busy || (game > 0 && gameRunning)}
                      data-tooltip={game > 0 && gameRunning ? gameWriteBlockedReason : undefined}
                      onClick={() => submit(game ? local ? 'both' : 'game' : 'local')}
                    >
                      {game ? local ? '彻底删除（含本地备份）' : '从游戏存档删除' : '彻底删除本地备份'}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn-primary"
                      disabled={busy || blockedByGame}
                      data-tooltip={blockedByGame ? gameWriteBlockedReason : undefined}
                      onClick={() => submit()}
                    >
                      {actionText[confirm.action]}
                    </button>
                  )}
                </div>
              </>
            )
          })()}
        </div>
      </div>,
      document.body,
    )}
    {page === 'library' && confirmDeleteFolder && createPortal(
      <div
        className="fl-hard-alert-backdrop"
        onClick={() => { if (!busyRef.current) setConfirmDeleteFolder(null) }}
      >
        <div
          ref={deleteFolderModalRef}
          className="fl-hard-alert-card"
          role="alertdialog"
          aria-modal="true"
          aria-label="确认删除自定义文件夹"
          onClick={(e) => e.stopPropagation()}
        >
          <strong className="fl-hard-alert-title">
            确认删除{confirmDeleteFolder.parent_id ? '子' : ''}文件夹「{confirmDeleteFolder.name}」？
          </strong>
          <p className="fl-hard-alert-body">
            仅移除该分类文件夹，不会删除文件夹内的任何贴图或子文件夹。
          </p>
          <div className="fl-hard-alert-actions">
            <button
              type="button"
              className="btn-secondary"
              disabled={busy}
              onClick={() => setConfirmDeleteFolder(null)}
            >
              取消
            </button>
            <button
              type="button"
              className="btn-primary fl-lib-danger-solid"
              disabled={busy}
              onClick={() => {
                const target = confirmDeleteFolder
                setConfirmDeleteFolder(null)
                void handleDeleteFolder(target)
              }}
            >
              确认删除
            </button>
          </div>
        </div>
      </div>,
      document.body,
    )}
    {page === 'library' && duplicateAlert && createPortal(
      <div ref={duplicateAlertRef} className="fl-hard-alert-backdrop" role="alertdialog" aria-modal="true" aria-label="重复导入提醒">
        <div className="fl-hard-alert-card" onClick={(e) => e.stopPropagation()}>
          <div className="fl-hard-alert-head">
            <span className="fl-hard-alert-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 9v4m0 4h.01M10.3 3.8 2.6 17.2A2 2 0 0 0 4.3 20h15.4a2 2 0 0 0 1.7-2.8L13.7 3.8a2 2 0 0 0-3.4 0Z" />
              </svg>
            </span>
            <strong className="fl-hard-alert-title">检测到重复导入</strong>
          </div>
          <p className="fl-hard-alert-body">
            {duplicateAlert.addedCount > 0
              ? `本次已新增 ${duplicateAlert.addedCount} 个图组，另有 ${duplicateAlert.existingCount} 个图组与贴图库中已有内容完全一致，已自动跳过。`
              : `所选文件中的 ${duplicateAlert.existingCount} 个图组已在贴图库中存在，本次未重复导入。`}
          </p>
          {duplicateAlert.existingItems.length > 0 && (
            <ul className="fl-hard-alert-list is-kv">
              {duplicateAlert.existingItems.slice(0, 6).map((item, idx) => (
                <li key={(item.slot || idx) + '/' + idx}>
                  <strong>{item.name || item.label || '未命名图组'}</strong>
                  <span className="section-meta">{item.layers ? `${item.layers} 层` : ''}{item.format ? ` · ${item.format}` : ''}</span>
                </li>
              ))}
              {duplicateAlert.existingItems.length > 6 && (
                <li className="section-meta">… 还有 {duplicateAlert.existingItems.length - 6} 个重复项</li>
              )}
            </ul>
          )}
          <div className="fl-hard-alert-actions">
            <button type="button" className="btn-secondary" disabled={busy} onClick={() => {
              const reqs = duplicateAlert.payloads
              setDuplicateAlert(null)
              void runImportBatch(reqs, true)
            }}>导入副本</button>
            <button type="button" className="btn-primary" onClick={() => setDuplicateAlert(null)}>知道了</button>
          </div>
        </div>
      </div>,
      document.body,
    )}
  </div>
}
