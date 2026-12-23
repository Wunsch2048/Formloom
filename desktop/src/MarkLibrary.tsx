import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { api, fileToBase64, pickVinylImportSource } from './api'
import { ArtImage, faces } from './artTools'
import { Choice, Info, SelectMenu } from './controls'
import { FolderFloat, LatticeLoader, MorphHeight } from './motion/MicroPrimitives'
import { pageAvailable, resolveWorkspaceMode, useApp } from './store'
import type { Data, Side } from './types'
import { Icon, Seg } from './ui'
import { useModalFocus } from './useModalFocus'
import { dispatchLivery3DTransfer, openProjectsTab } from './livery3d'
import './markLibrary.css'

const VINYL_DRAG_MIME = 'application/x-formloom-vinyl-slots'

function ViewportMenu({
  x,
  y,
  label,
  children,
}: {
  x: number
  y: number
  label: string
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
    <div
      ref={ref}
      className="fl-vinyl-menu"
      role="group"
      aria-label={label}
      style={{ left: pos.left, top: pos.top, maxHeight: 'calc(100vh - 24px)', overflowY: 'auto' }}
    >
      {children}
    </div>,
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

function writeVinylSnapshot(snap: Omit<VinylLibrarySnapshot, 'v'> | null): void {
  try {
    if (!snap || !snap.account) {
      localStorage.removeItem(VINYL_SNAP_KEY)
      return
    }
    localStorage.setItem(
      VINYL_SNAP_KEY,
      JSON.stringify({
        v: 1,
        account: snap.account,
        accounts: snap.accounts,
        rows: snap.rows.slice(0, 1000),
        folders: snap.folders,
      }),
    )
  } catch {
    // ignore storage quota errors
  }
}
const keyOf = (row: Data) => row.slot + ':' + (row.revision || row.live_revision || row.thumbnail_revision || '')
const eligible = (row: Data) => Boolean(row.revision || row.live_revision)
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

function TileImage({ account, row }: { account: string; row: Data }) {
  const ref = useRef<HTMLSpanElement>(null)
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        setVisible(true)
        observer.disconnect()
      }
    }, { rootMargin: '250px' })
    if (ref.current) observer.observe(ref.current)
    return () => observer.disconnect()
  }, [])
  const version = row.revision || row.thumbnail_revision
  return <span className="art-slot-img" ref={ref}>
    {version ? visible && <ArtImage path={pathOf(account, row, version) + (row.revision ? '/thumbnail' : '/local-thumbnail')}
      version={version} alt="" /> : <Icon name="image" size={28} />}
  </span>
}

function PeekThumb({ account, row }: { account: string; row: Data }) {
  const version = row.revision || row.thumbnail_revision
  if (!version || !account) return <Icon name="image" size={18} />
  return (
    <ArtImage
      path={pathOf(account, row, version) + (row.revision ? '/thumbnail' : '/local-thumbnail')}
      version={version}
      alt=""
    />
  )
}

export function MarkLibrary() {
  const { project, side, jobs, items, settings, mutateProject, notify, openEditor, libraryPicker, closeLibraryPicker, librarySavedRequest, page, go } = useApp()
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
  const [account, setAccount] = useState(() => initialVinylSnap?.account ?? '')
  const [scope, setScope] = useState(librarySavedRequest ? 'editor' : 'all')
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
  const [foldersCollapsed, setFoldersCollapsed] = useState(false)
  const [creatingFolder, setCreatingFolder] = useState(false)
  const [newFolderName, setNewFolderName] = useState('')
  const [renamingFolder, setRenamingFolder] = useState<{ id: string; name: string } | null>(null)
  const [confirmDeleteFolder, setConfirmDeleteFolder] = useState<CustomFolder | null>(null)
  const deleteFolderModalRef = useRef<HTMLDivElement>(null)
  const [folderMenu, setFolderMenu] = useState<FolderMenuState | null>(null)
  const [draftMenu, setDraftMenu] = useState<{ x: number; y: number; doc: Data } | null>(null)
  const [confirmDraft, setConfirmDraft] = useState<Data | null>(null)
  const [checkedDrafts, setCheckedDrafts] = useState<string[]>([])
  const [confirmBatchDrafts, setConfirmBatchDrafts] = useState<Data[] | null>(null)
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
  const [vinylMeta, setVinylMeta] = useState<Record<string, { fav?: boolean; trash?: boolean }>>(() => {
    try {
      const raw = localStorage.getItem('formloom.vinyl.meta.v1')
      return raw ? JSON.parse(raw) : {}
    } catch {
      return {}
    }
  })
  const getVinylMeta = useCallback(
    (slotKey: string) => {
      if (!slotKey) return undefined
      const scopedKey = account ? `${account}:${slotKey}` : slotKey
      return vinylMeta[scopedKey] ?? vinylMeta[slotKey]
    },
    [account, vinylMeta],
  )
  const toggleVinylMeta = useCallback((slotKey: string, field: 'fav' | 'trash') => {
    const scopedKey = account ? `${account}:${slotKey}` : slotKey
    setVinylMeta((prev) => {
      const cur = prev[scopedKey] ?? prev[slotKey] ?? {}
      const next = { ...prev, [scopedKey]: { ...cur, [field]: !cur[field] } }
      try { localStorage.setItem('formloom.vinyl.meta.v1', JSON.stringify(next)) } catch {}
      return next
    })
  }, [account])
  const sendToLivery3D = useCallback((row: Data) => {
    if (!pageAvailable('livery3d', settings)) {
      notify('当前工作区模式未开启「涂装编辑器」，请在「设置」中开启后再使用')
      return
    }
    if (!eligible(row)) {
      notify('仅支持将本账号可编辑贴图贴到涂装编辑器')
      return
    }
    const groupRef = row.revision
      ? { account, slot: row.slot, revision: row.revision }
      : { account, slot: row.slot, live_revision: row.live_revision || row.thumbnail_revision }
    dispatchLivery3DTransfer({
      kind: 'insert_vinyl',
      vinylSource: { kind: 'vinyl_library', groups: [groupRef] },
      vinylName: row.name || row.label || '贴图组',
    })
    go('livery3d')
  }, [account, go, notify, settings])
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
  const vaultUnavailable = vaultStatus?.available === false
  const vaultWritable = vaultStatus?.available === true
  const refreshSequence = useRef(0)
  const reconcileSeqRef = useRef(0)
  const reconcileInFlightRef = useRef(false)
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
  const [duplicateAlert, setDuplicateAlert] = useState<{
    payload: { path?: string; data_base64?: string; filename: string; folder_id?: string }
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
  const tail = useRef<HTMLDivElement>(null), dialog = useRef<HTMLDialogElement>(null)
  const menuButton = useRef<HTMLButtonElement>(null)
  const folderMenuButton = useRef<HTMLButtonElement>(null)
  const folderMenuAnchor = useRef<HTMLElement | null>(null)
  const multi = multiple || Boolean(libraryPicker)

  useEffect(() => { setFace(side) }, [side])
  useEffect(() => {
    if (librarySavedRequest) {
      setScope('editor')
    }
  }, [librarySavedRequest])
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

  useEffect(() => {
    if (page !== 'library') return
    let activeEffect = true
    let timer: number | null = null
    const scheduleNext = () => {
      if (!activeEffect || !hotRefresh) return
      if (timer !== null) window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        timer = null
        void reconcile(true)
      }, 5000)
    }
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
        scheduleNext()
      }
    }
    if (document.hidden) {
      setReading(false)
    } else {
      void reconcile(false)
    }
    const onWake = () => {
      if (!document.hidden) void reconcile(true)
    }
    window.addEventListener('focus', onWake)
    document.addEventListener('visibilitychange', onWake)
    return () => {
      activeEffect = false
      refreshSequence.current++
      reconcileSeqRef.current = 0
      reconcileInFlightRef.current = false
      if (timer !== null) window.clearTimeout(timer)
      window.removeEventListener('focus', onWake)
      document.removeEventListener('visibilitychange', onWake)
    }
  }, [account, page, refresh, hotRefresh])

  useLayoutEffect(() => {
    const latest = new Map(rows.map(row => [keyOf(row), row]))
    setPreviewRow(old => old ? latest.get(keyOf(old)) ?? null : null)
    setMenu(old => {
      const row = old && latest.get(keyOf(old.row))
      return old && row ? { ...old, row } : null
    })
  }, [rows])

  useEffect(() => { setChecked([]); setLimit(pageSize) }, [account, query, scope, libraryPicker])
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
  }, [account, vaultWritable, page])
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
    if ((!confirm && !confirmDraft && !confirmBatchDrafts) || !dialog.current) return
    dialog.current.showModal()
    return () => dialog.current?.close()
  }, [confirm, confirmDraft, confirmBatchDrafts])
  useEffect(() => {
    if (!menu && !folderMenu && !draftMenu) return
    window.dispatchEvent(new CustomEvent('formloom:clear-tooltip'))
    if (menu) menuButton.current?.focus({ preventScroll: true })
    if (folderMenu) folderMenuButton.current?.focus({ preventScroll: true })
    const dismiss = (event: PointerEvent) => {
      if (!(event.target as Element).closest('.fl-vinyl-menu')) {
        setMenu(null)
        setFolderMenu(null)
        setDraftMenu(null)
      }
    }
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (folderMenu) {
          window.dispatchEvent(new CustomEvent('formloom:clear-tooltip'))
          folderMenuAnchor.current?.focus({ preventScroll: true })
        }
        setMenu(null)
        setFolderMenu(null)
        setDraftMenu(null)
      }
    }
    window.addEventListener('pointerdown', dismiss)
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('pointerdown', dismiss)
      window.removeEventListener('keydown', key)
    }
  }, [menu, folderMenu, draftMenu])

  const baseRows = useMemo(() => rows.filter(row => {
    if (libraryPicker) {
      return eligible(row) && (row.in_game || row.archived)
    }
    return true
  }), [rows, libraryPicker])

  const rowBySlot = useMemo(() => new Map(baseRows.map(r => [r.slot, r])), [baseRows])
  const inGameRows = useMemo(() => baseRows.filter(r => r.in_game), [baseRows])
  const archivedRows = useMemo(() => baseRows.filter(r => r.archived && !r.in_game), [baseRows])

  const recentPeeks = useCallback((list: Data[]) =>
    [...list]
      .filter(row => Boolean(row.revision || row.thumbnail_revision))
      .sort((a, b) => Number(b.recent_key || 0) - Number(a.recent_key || 0))
      .slice(0, 3)
      .map(row => <PeekThumb key={keyOf(row)} account={account} row={row} />),
  [account])

  const editorPeeks = useMemo(() =>
    editorDocs.slice(0, 3).map(doc => (
      <ArtImage
        key={doc.id}
        path={'/editor/documents/' + encodeURIComponent(doc.id) + '/thumbnail'}
        version={'r' + doc.revision}
        alt=""
      />
    )),
  [editorDocs])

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
      return activeFolder.slots.map(s => rowBySlot.get(s)).filter((r): r is Data => Boolean(r))
    }
    if (scope === 'in_game') return inGameRows
    if (scope === 'archived') return archivedRows
    return baseRows
  }, [activeFolder, scope, rowBySlot, inGameRows, archivedRows, baseRows])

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

  const duplicateKeys = useMemo(() => {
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
    for (const list of groups.values()) {
      if (list.length >= 2) for (const k of list) set.add(k)
    }
    return set
  }, [scopeRows])

  const needle = deferredQuery.toLocaleLowerCase().replace(/\s/g, '')
  const filtered = useMemo(() => {
    const matched = scopeRows.filter(row => {
      const folderStr = (folderNamesBySlot.get(row.slot) || []).join(' ')
      if (!(row.name + ' ' + row.label + ' ' + folderStr).toLocaleLowerCase().replace(/\s/g, '').includes(needle)) return false
      const meta = getVinylMeta(row.slot)
      if (onlyFav && !meta?.fav) return false
      if (onlyTrash && !meta?.trash) return false
      if (dupOnly && !duplicateKeys.has(keyOf(row))) return false
      if (layerBand !== 'all') {
        const lc = typeof row.layer_count === 'number' ? row.layer_count : null
        if (lc === null) return false
        if (layerBand === 'light' && lc > 300) return false
        if (layerBand === 'mid' && (lc <= 300 || lc > 1000)) return false
        if (layerBand === 'heavy' && lc <= 1000) return false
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
  }, [scopeRows, needle, sortBy, folderNamesBySlot, getVinylMeta, onlyFav, onlyTrash, dupOnly, duplicateKeys, layerBand])
  const selected = filtered.filter(row => checked.includes(keyOf(row)))
  const count = filtered.length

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
    if (page !== 'library' || libraryPicker) return
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      const inInput = !!target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)
      if (inInput) return
      if (previewRow) {
        if (e.key === 'Escape' || e.key === ' ') {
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
      if (menu || folderMenu || draftMenu || confirm || confirmDraft || confirmBatchDrafts || confirmDeleteFolder || renamingVinyl || duplicateAlert) return
      if (e.key === ' ' && !multiple && selected.length === 1 && scope !== 'editor') {
        e.preventDefault()
        setPreviewRow(selected[0])
      } else if (e.key === 'Escape' && !multiple && checked.length > 0) {
        setChecked([])
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [page, libraryPicker, previewRow, filtered, menu, folderMenu, draftMenu, confirm, confirmDraft, confirmBatchDrafts, confirmDeleteFolder, renamingVinyl, duplicateAlert, multiple, selected, scope, checked.length])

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
      notify(verb + ' ' + (targets.length - errors.length) + ' 组')
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }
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
    if (accountRef.current !== acct) return
    const remaining = listCache.get(acct)
    if (remaining) {
      setRows(remaining)
      const valid = new Set(remaining.map(keyOf))
      setChecked(keys => keys.filter(key => valid.has(key)))
    } else {
      setRows(transform)
    }
    if (change === 'delete-archive' && updated?.length === 0) {
      setCustomFolders(folders => folders.map(folder => folder.slots.includes(row.slot)
        ? { ...folder, slots: folder.slots.filter(slot => slot !== row.slot) } : folder))
    }
    setMenu(menu => menu && menu.row.slot === row.slot ? null : menu)
  }
  function canWrite() {
    if (account && account === accountRef.current && currentVault.current.vaultWritable) return true
    notify('贴图库暂不可写或账号已切换，请刷新后重试')
    return false
  }
  function checkedTargets(action: Action, targets: Data[], owner = account) {
    if (owner !== account || !canWrite()) return null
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
  function run(action: Action, targets: Data[]) {
    if (!checkedTargets(action, targets)) return
    setMenu(null)
    if (action === 'delete' || action === 'archive-delete') {
      setConfirm({ action, rows: targets, account })
      return
    }
    void execute(action, targets)
  }
  async function execute(action: Action, targets: Data[], deletion?: DeleteTarget) {
    const fresh = checkedTargets(action, targets)
    if (!fresh) return
    targets = fresh
    if (action === 'delete') {
      if (!deletion) return
      if (deletion === 'game') targets = targets.filter(row => row.in_game)
      if (deletion === 'local') targets = targets.filter(row => row.archived && !row.in_game)
      if (!targets.length) return
    }
    await perform(targets, async row => {
      if (!checkedTargets(action, [row])) throw Error('贴图已变化，操作已停止')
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
  async function executeDeleteDrafts(docs: Data[]) {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    const failed: string[] = []
    let removed = 0
    try {
      for (const doc of docs) {
        try {
          await api('/editor/documents/' + doc.id + '/delete', {})
          draftEpoch.current += 1
          setEditorDocs(list => list.filter(item => item.id !== doc.id))
          setCheckedDrafts(ids => ids.filter(id => id !== doc.id))
          setDraftTotal(total => Math.max(0, total - 1))
          removed += 1
        } catch (err) {
          failed.push(draftTitle(doc) + '：' + (err as Error).message)
        }
      }
      setFailures(failed)
      if (removed > 0) setRefresh(n => n + 1)
      notify('已删除 ' + removed + ' 份编辑器草稿' + (failed.length ? '，' + failed.length + ' 份未删除' : ''))
    } finally {
      busyRef.current = false
      setBusy(false)
    }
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
        setCustomFolders(prev => [...prev, created])
        setNewFolderName('')
        setCreatingFolder(false)
        setScope('folder:' + created.id)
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
        setCustomFolders(prev => prev.map(f => (f.id === res.id ? { ...f, name: res.name } : f)))
        setRenamingFolder(null)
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
    if (!renamingVinyl || busyRef.current || !account) return
    const clean = renamingVinyl.name.trim()
    if (!clean || clean.length > 11) {
      notify('贴图名称须为 1–11 个字符')
      return
    }
    const row = renamingVinyl.row
    const rev = row.revision
    if (!rev) {
      notify('当前贴图尚未完成原创校验，无法重命名')
      return
    }
    busyRef.current = true
    setBusy(true)
    try {
      const res = await api<{ slot: string; name: string; revision: string; in_game_updated?: boolean; unchanged?: boolean }>(
        pathOf(account, row, rev) + '/rename',
        { name: clean },
      )
      setRenamingVinyl(null)
      if (res.unchanged) {
        notify('名称未改变')
        return
      }
      setChecked([])
      setRefresh(n => n + 1)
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
        setCustomFolders(prev => prev.map(f => {
          if (f.id === toFolder.id) {
            return { ...f, slots: Array.from(new Set([...uniqueSlots, ...f.slots])) }
          }
          if (f.id === fromFolder.id) {
            return { ...f, slots: f.slots.filter(s => !uniqueSlots.includes(s)) }
          }
          return f
        }))
      }
      notify(`已将 ${uniqueSlots.length} 组移入「${toFolder.name}」`)
    } catch (err) {
      bumpAccountEpoch(reqAccount)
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
        setCustomFolders(prev =>
          prev
            .filter(f => f.id !== folder.id)
            .map(f => (f.parent_id === folder.id ? { ...f, parent_id: null } : f)),
        )
        setScope(cur => (cur === 'folder:' + folder.id ? (folder.parent_id ? 'folder:' + folder.parent_id : 'all') : cur))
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
      if (accountRef.current === reqAccount) setRefresh(n => n + 1)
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

  async function handleImportPayload(payload: { path?: string; data_base64?: string; filename: string; folder_id?: string }, duplicate = false) {
    if (busyRef.current) return
    if (!canWrite()) return
    if (!account || account !== accountRef.current) { notify('请先选择要导入的贴图库'); return }
    const targetFolderId = payload.folder_id ?? (activeFolder ? activeFolder.id : undefined)
    busyRef.current = true
    setBusy(true)
    try {
      const res = await api<Data>('/vinyl-library/import', {
        ...payload,
        account,
        folder_id: targetFolderId,
        deduplicate: !duplicate,
      })
      const resolvedAccount = String(res.account || account)
      listCache.delete(resolvedAccount)
      if (res.account && res.account !== account) setAccount(res.account)
      if (targetFolderId) setScope('folder:' + targetFolderId)
      else if (scope === 'in_game' || scope === 'editor') setScope('archived')
      setRefresh((n) => n + 1)
      setDuplicateImport(res.existing_count > 0)
      const clock = new Date().toLocaleTimeString('zh-CN', { hour12: false })
      if (res.existing_count > 0) {
        const status = res.count ? `已导入 ${res.count} 个，另有 ${res.existing_count} 个已存在并跳过` : `检测到 ${res.existing_count} 个重复图组，未重复导入`
        notify(status)
        saveImportReceipt({
          account: resolvedAccount,
          time: clock,
          summary: res.count ? `部分导入成功：新增 ${res.count} 个，跳过 ${res.existing_count} 个重复项` : `未新增：${res.existing_count} 个图组已在贴图库中存在`,
          detail: payload.filename,
          tone: 'warn',
        })
        setDuplicateAlert({
          payload: { ...payload, folder_id: targetFolderId },
          addedCount: Number(res.count || 0),
          existingCount: Number(res.existing_count || 0),
          existingItems: Array.isArray(res.existing) ? res.existing : [],
        })
      } else {
        const summary = res.count > 1
          ? `导入成功：已导入 ${res.count} 个图组（共 ${res.layers} 层）`
          : `导入成功：「${res.name}」（${res.format} · ${res.layers} 层）`
        notify(summary)
        saveImportReceipt({
          account: resolvedAccount,
          time: clock,
          summary,
          detail: payload.filename,
          tone: 'ok',
        })
      }
    } catch (err) {
      notify('导入贴图失败 · ' + ((err as Error).message || String(err)))
    } finally {
      busyRef.current = false
      setBusy(false)
    }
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

  return <div
    className={'m04-sub active fl-file-drop' + (dragOver ? ' fl-file-over' : '')}
    data-drop-label="拖放贴图包（.zip / .json / C_group）导入贴图库"
    onDragOver={(e) => {
      if (e.dataTransfer.types.includes('Files') && !e.dataTransfer.types.includes(VINYL_DRAG_MIME)) {
        e.preventDefault()
        e.dataTransfer.dropEffect = 'copy'
        setDragOver(true)
      }
    }}
    onDragLeave={(e) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragOver(false)
    }}
    onDrop={async (e) => {
      if (!e.dataTransfer.types.includes('Files') || e.dataTransfer.types.includes(VINYL_DRAG_MIME)) return
      e.preventDefault()
      setDragOver(false)
      setDropFolderId('')
      if (!canWrite()) return
      const files = Array.from(e.dataTransfer.files || [])
      if (!files.length || busyRef.current) return
      for (const f of files) {
        const buf = new Uint8Array(await f.arrayBuffer())
        await handleImportPayload({ data_base64: fileToBase64(buf), filename: f.name })
      }
    }}
  >
    <div className="panel car-wall-box fl-lib-panel">
      <div className="fl-lib-sticky">
      <div className="fl-lib-bar">
        <div className="fl-inline fl-lib-query-tools">
          {libraryPicker && <strong>{libraryPicker === 'insert' ? '插入贴图库图组' : '从贴图库载入'}</strong>}
          <Seg
            label="贴图来源筛选"
            value={activeFolder ? '' : scope}
            options={[
              { value: 'all', label: `全部 ${baseRows.length}` },
              { value: 'in_game', label: `游戏内 ${inGameRows.length}` },
              { value: 'archived', label: `仅本地 ${archivedRows.length}` },
            ]}
            onChange={(next) => {
              if (next) setScope(next)
            }}
          />
          {!libraryPicker && canProjects && draftTotal > 0 && (
            <button
              type="button"
              className="btn-secondary"
              data-tooltip="前往「工程与草稿 → 贴图草稿」管理未发布的贴图草稿"
              onClick={() => {
                if (!pageAvailable('projects', settings)) {
                  notify('当前工作区模式未开启「工程列表」，请在「设置」中开启')
                  return
                }
                openProjectsTab('stickers')
                go('projects')
              }}
            >
              未发布草稿 ({draftTotal}) →
            </button>
          )}
          {scope === 'editor' ? <>
            {draftCursors.length > 0 && <button type="button" className="btn-secondary" disabled={editorLoading}
              onClick={() => setDraftCursors(cursors => cursors.slice(0, -1))}>上一页草稿</button>}
            <span className="section-meta">{draftTotal} 份草稿{draftCursors.length || nextDraftCursor ? ` · 第 ${draftCursors.length + 1} 页` : ''}</span>
            {nextDraftCursor != null && <button type="button" className="btn-secondary" disabled={editorLoading}
              onClick={() => setDraftCursors(cursors => [...cursors, nextDraftCursor])}>下一页草稿</button>}
          </> : (
            <div className="fl-lib-query-fields">
              <input className="text-input"
                placeholder={activeFolder ? `在「${activeFolder.name}」中搜索…` : '搜索贴图库…'}
                aria-label="搜索贴图库"
                value={query} onChange={event => setQuery(event.target.value)} />
              {accounts.length > 1 && <SelectMenu aria-label="贴图库账户" disabled={busy} value={account} onValueChange={value => {
                accountRef.current = value
                setRows(listCache.get(value) || [])
                setCustomFolders([])
                setScope('all')
                saveImportReceipt(null)
                setChecked([])
                setAccount(value)
              }}>
                <Choice value="" disabled>请选择贴图库</Choice>
                {accounts.map((item, index) => <Choice key={item.account} value={item.account}>{item.label || `本机账号 ${index + 1}`}</Choice>)}
              </SelectMenu>}
            </div>
          )}
        </div>
        <div className="fl-inline">
          {!activeFolder && scope !== 'editor' && (
            <button
              type="button"
              className="btn-secondary"
              aria-expanded={!foldersCollapsed}
              data-tooltip={foldersCollapsed ? '展开自定义动态文件夹' : '收起文件夹架以展示更多贴图'}
              onClick={() => setFoldersCollapsed(v => !v)}
            >
              {foldersCollapsed ? `展开文件夹 (${customFolders.length})` : `收起文件夹`}
            </button>
          )}
          <button type="button" className="btn-secondary" disabled={busy || !account || !vaultWritable}
            data-tooltip={!vaultWritable ? '本地备份库暂不可用，请先恢复或前往设置切换目录' : '支持导入 Forza Painter (.json)、织形贴图包 (.zip)、原生 C_group / .vinyl（也可直接拖入窗口或文件夹）'}
            onClick={() => void handleImportClick()}>导入贴图</button>
          {duplicateImport && <button type="button" className="btn-secondary" disabled={busy || !vaultWritable}
            onClick={() => void handleImportClick(undefined, true)}>导入副本</button>}
          <button type="button" className="btn-secondary" disabled={busy || reading || editorLoading}
            onClick={() => setRefresh(n => n + 1)}>刷新</button>
          {!libraryPicker && <button type="button" className="btn-secondary" aria-pressed={multiple}
            onClick={() => { setMultiple(value => !value); setChecked([]); setCheckedDrafts([]) }}>批量编辑</button>}
        </div>
      </div>

      <MorphHeight>
      {(() => {
        const renderFolderShelf = (foldersToShow: CustomFolder[], parentForNew: string | null) => (
          <div className="fl-folder-shelf" role="navigation" aria-label={parentForNew ? '子文件夹' : '自定义贴图文件夹'} tabIndex={0}>
            {foldersToShow.map((folder) => {
              const directRows = folder.slots.map(s => rowBySlot.get(s)).filter((r): r is Data => Boolean(r))
              const children = !folder.parent_id ? childFoldersOf(folder.id) : []
              const subCount = children.length
              const peekRows: Data[] = []
              const seenSlots = new Set<string>()
              for (const r of directRows) {
                if (!seenSlots.has(r.slot)) { seenSlots.add(r.slot); peekRows.push(r) }
              }
              for (const child of children) {
                for (const s of child.slots) {
                  if (seenSlots.has(s)) continue
                  const r = rowBySlot.get(s)
                  if (r) { seenSlots.add(s); peekRows.push(r) }
                }
              }
              const totalInTree = seenSlots.size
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
                  onDragOver={!libraryPicker ? (e) => {
                    if (e.dataTransfer.types.includes(VINYL_DRAG_MIME) || e.dataTransfer.types.includes('Files')) {
                      e.preventDefault()
                      e.stopPropagation()
                      setDropFolderId(folder.id)
                    }
                  } : undefined}
                  onDragLeave={!libraryPicker ? (e) => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                      setDropFolderId(cur => (cur === folder.id ? '' : cur))
                    }
                  } : undefined}
                  onDrop={!libraryPicker ? async (e) => {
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
                    } else if (e.dataTransfer.files?.[0] && !busyRef.current) {
                      const f = e.dataTransfer.files[0]
                      const buf = new Uint8Array(await f.arrayBuffer())
                      await handleImportPayload({
                        data_base64: fileToBase64(buf),
                        filename: f.name,
                        folder_id: folder.id,
                      })
                      pulseFolderDrop(folder.id)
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
                  data-tooltip={!vaultWritable ? '本地备份库暂不可用，请先恢复或前往设置切换目录' : parentForNew ? '在当前分类下新建二级子文件夹（最多支持两级）' : '创建自定义贴图分类文件夹，可将贴图直接拖入归类'}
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
                    onDragOver={!libraryPicker ? (e) => {
                      if (e.dataTransfer.types.includes(VINYL_DRAG_MIME)) {
                        e.preventDefault()
                        e.stopPropagation()
                        setDropCrumb('all')
                      }
                    } : undefined}
                    onDragLeave={() => setDropCrumb(c => (c === 'all' ? '' : c))}
                    onDrop={!libraryPicker ? async (e) => {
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
                        onDragOver={!libraryPicker ? (e) => {
                          if (e.dataTransfer.types.includes(VINYL_DRAG_MIME)) {
                            e.preventDefault()
                            e.stopPropagation()
                            setDropCrumb('parent')
                          }
                        } : undefined}
                        onDragLeave={() => setDropCrumb(c => (c === 'parent' ? '' : c))}
                        onDrop={!libraryPicker ? async (e) => {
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
                    <strong className="fl-crumb-name">{activeFolder.name}</strong>
                  )}
                  <span className="section-meta">{count} 组</span>
                </div>
                {!libraryPicker && (
                  <div className="fl-inline">
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={(e) => openFolderMenu(e, activeFolder)}
                    >
                      管理文件夹 ⋯
                    </button>
                  </div>
                )}
              </div>
              {isTopLevel && renderFolderShelf(subFolders, activeFolder.id)}
            </>
          )
        }
        if (account && scope !== 'editor' && !foldersCollapsed) {
          return renderFolderShelf(topFolders, null)
        }
        return null
      })()}
      </MorphHeight>

      {importReceipt?.account === account && (
        <div className={'fl-persistent-receipt ' + (importReceipt.tone === 'ok' ? 'is-ok' : 'is-warn')} role="status">
          <span className="fl-receipt-dot" aria-hidden="true">{importReceipt.tone === 'ok' ? '✓' : '!'}</span>
          <div className="fl-receipt-body">
            <strong>{importReceipt.summary}</strong>
            <span className="section-meta">{importReceipt.time}{importReceipt.detail ? ' · ' + importReceipt.detail : ''}</span>
          </div>
          <button type="button" className="btn-secondary fl-receipt-close" onClick={() => saveImportReceipt(null)}>我知道了</button>
        </div>
      )}

      {scope === 'editor' && !libraryPicker && multiple && (
      <div className="fl-lib-actions">
        <span>已选 {checkedDrafts.length} / {editorDocs.length} 份草稿</span>
        <button type="button" className="btn-secondary" onClick={() => {
          setCheckedDrafts(checkedDrafts.length === editorDocs.length ? [] : editorDocs.map(d => d.id))
        }}>{checkedDrafts.length === editorDocs.length && editorDocs.length > 0 ? '取消全选' : '全选'}</button>
        <button type="button" className="btn-secondary" disabled={!editorDocs.length} onClick={() => {
          const cur = new Set(checkedDrafts)
          setCheckedDrafts(editorDocs.map(d => d.id).filter(id => !cur.has(id)))
        }}>反选</button>
        <button type="button"
          className={'btn-secondary fl-menu-danger' + (!checkedDrafts.length ? ' is-disabled-hint' : '')}
          aria-disabled={!checkedDrafts.length}
          onClick={() => {
            const targets = editorDocs.filter(d => checkedDrafts.includes(d.id))
            if (!targets.length) { notify('请先点选要删除的草稿'); return }
            setConfirmBatchDrafts(targets)
          }}>删除选中草稿</button>
      </div>
      )}

      {scope !== 'editor' && (
      <div className="fl-lib-actions">
        <span>
          {activeFolder ? `「${activeFolder.name}」 · ` : ''}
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
          {customFolders.length > 0 && selected.length > 0 && (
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
            </>
          )}
          <Info text="贴图库会自动过滤社区锁定贴图，仅显示游戏内允许编辑的贴图。可将贴图直接拖入上方文件夹整理，右键贴图或文件夹可执行更多操作。" />
          {multiple && <>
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
              const ok = safe && selected.length > 0 && selected.every(row => canDo(action, row))
              return (
                <button key={action} type="button"
                  className={'btn-secondary' + (action === 'delete' ? ' fl-menu-danger' : '') + (!ok ? ' is-disabled-hint' : '')}
                  aria-disabled={!ok}
                  onClick={() => {
                    if (!selected.length) { notify('请先点选要操作的贴图'); return }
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
        <div className="fl-lib-quick-filters" style={{ width: '100%', paddingTop: 4 }}>
          {(
            [
              ['all', '全部层数'],
              ['light', '轻标 ≤300'],
              ['mid', '中等 ≤1000'],
              ['heavy', '立绘 >1000'],
            ] as const
          ).map(([k, lbl]) => (
            <button
              key={k}
              type="button"
              className={`fl-lib-quick-pill${layerBand === k ? ' active' : ''}`}
              onClick={() => setLayerBand(k)}
            >
              {lbl}
            </button>
          ))}
          <button
            type="button"
            className={`fl-lib-quick-pill${onlyFav ? ' active' : ''}`}
            onClick={() => setOnlyFav((v) => !v)}
          >
            ★ 收藏
          </button>
          <button
            type="button"
            className={`fl-lib-quick-pill${onlyTrash ? ' active' : ''}`}
            onClick={() => setOnlyTrash((v) => !v)}
          >
            待清理
          </button>
          <button
            type="button"
            className={`fl-lib-quick-pill${dupOnly ? ' active' : ''}`}
            onClick={() => setDupOnly((v) => !v)}
            data-tooltip="聚组显示疑似重复或同名前缀多版本贴图"
          >
            查重复 ({duplicateKeys.size})
          </button>
          <button
            type="button"
            className={`fl-lib-quick-pill${hotRefresh ? ' active' : ''}`}
            onClick={() => setHotRefresh((v) => !v)}
            data-tooltip="3.5 秒后台自动感知游戏存档贴图增删"
          >
            热刷新
          </button>
          <div style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center' }}>
            <SelectMenu
              className="fl-select-compact"
              aria-label="贴图列表排序方式"
              value={sortBy}
              onValueChange={(value) => {
                const next = (value === 'recent' || value === 'layers' ? value : 'name') as 'name' | 'recent' | 'layers'
                setSortBy(next)
                try { localStorage.setItem('library.sortBy', next) } catch {}
              }}
            >
              <Choice value="name">排序：名称</Choice>
              <Choice value="recent">排序：最近修改</Choice>
              <Choice value="layers">排序：层数从高到低</Choice>
            </SelectMenu>
          </div>
        </div>
      </div>
      )}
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
              前往设置切换目录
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
          {editorDocs.map((doc) => {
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
                  <ArtImage
                    path={'/editor/documents/' + encodeURIComponent(doc.id) + '/thumbnail'}
                    version={'r' + doc.revision}
                    alt=""
                  />
                </span>
                <span className="art-slot-foot">
                  <strong>{title}</strong>
                  <span className="section-meta dot-num">{details}</span>
                </span>
              </button>
            )
          })}
          {!editorDocs.length && editorLoading && (
            <div className="fl-empty" style={{ gridColumn: '1 / -1' }}>
              <LatticeLoader label="读取编辑器草稿…" size={20} />
            </div>
          )}
          {!editorDocs.length && !editorLoading && (
            <div className="fl-empty" style={{ gridColumn: '1 / -1' }}>暂无已保存的编辑器草稿</div>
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
          const isSelected = checked.includes(keyOf(row))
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
          const version = row.revision || row.live_revision
          const layers = typeof row.layer_count === 'number' ? row.layer_count : null
          return <button type="button" key={account + keyOf(row)} className={'art-slot' + (isSelected ? ' active' : '')}
            aria-label={[title, layers !== null ? `${layers} 层` : '', fullDetails].filter(Boolean).join(' · ')}
            draggable={!libraryPicker}
            onDragStart={(e) => {
              if (libraryPicker) return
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
              if (libraryPicker || (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10'))) return
              event.preventDefault()
              const box = event.currentTarget.getBoundingClientRect()
              setFolderMenu(null)
              setDraftMenu(null)
              setMenu({ row, x: box.left, y: box.bottom })
            }}>
            <span className="fl-lib-thumb-wrap">
              <TileImage account={account} row={row} />
              {(() => {
                const rowMeta = getVinylMeta(row.slot)
                return (rowMeta?.fav || rowMeta?.trash) && (
                  <span
                    style={{
                      position: 'absolute',
                      top: 6,
                      left: 6,
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                      pointerEvents: 'none',
                    }}
                  >
                    {rowMeta?.fav && (
                      <span
                        style={{
                          padding: '1px 6px',
                          borderRadius: 999,
                          fontSize: 10,
                          lineHeight: 1.45,
                          color: '#fbbf24',
                          background: 'rgba(15, 17, 21, 0.76)',
                          border: '1px solid rgba(251, 191, 36, 0.45)',
                          backdropFilter: 'blur(6px)',
                        }}
                      >
                        ★
                      </span>
                    )}
                    {rowMeta?.trash && (
                      <span
                        style={{
                          padding: '1px 6px',
                          borderRadius: 999,
                          fontSize: 10,
                          lineHeight: 1.45,
                          color: '#ffd7d9',
                          background: 'rgba(127, 29, 29, 0.78)',
                          border: '1px solid rgba(239, 68, 68, 0.5)',
                          backdropFilter: 'blur(6px)',
                        }}
                      >
                        待清理
                      </span>
                    )}
                  </span>
                )
              })()}
              {layers !== null && (
                <span className={'fl-lib-layer-pill dot-num' + (layers > 3000 ? ' is-heavy' : '')}>
                  {layers} 层
                </span>
              )}
            </span>
            <span className="art-slot-foot">
              <strong>{title}</strong>
              <span className="section-meta fl-lib-card-info">{details}</span>
            </span>
          </button>
        })}
      </div>
      <div ref={tail} className="fl-vinyl-tail" aria-hidden="true" />
      {!count && !error && (
        <div
          className="fl-empty"
          style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6, textAlign: 'center' }}
        >
          {reading ? (
            <LatticeLoader label="正在扫描贴图库…" size={20} showTimer />
          ) : !account ? (
            <>
              <strong style={{ fontSize: 14, color: 'var(--text-1)' }}>尚未选择贴图库账号</strong>
              <span className="section-meta">请在上方选择本机游戏存档账号，或确认游戏存档目录已就绪。</span>
            </>
          ) : query.trim() || layerBand !== 'all' || onlyFav || onlyTrash || dupOnly ? (
            <>
              <strong style={{ fontSize: 14, color: 'var(--text-1)' }}>当前筛选下没有匹配的贴图</strong>
              <span className="section-meta">试试调整搜索关键字或筛选条件，或一键重置全部筛选。</span>
              <button
                type="button"
                className="btn-secondary btn-compact"
                style={{ marginTop: 4 }}
                onClick={() => {
                  setQuery('')
                  setLayerBand('all')
                  setOnlyFav(false)
                  setOnlyTrash(false)
                  setDupOnly(false)
                }}
              >
                清空筛选
              </button>
            </>
          ) : activeFolder ? (
            <>
              <strong style={{ fontSize: 14, color: 'var(--text-1)' }}>文件夹「{activeFolder.name}」还是空的</strong>
              <span className="section-meta">可将贴图或外部文件直接拖入此文件夹归类整理。</span>
            </>
          ) : (
            <>
              <strong style={{ fontSize: 14, color: 'var(--text-1)' }}>当前视图暂无贴图</strong>
              <span className="section-meta">点击右上角「导入贴图」或直接拖入 .zip / .json / C_group 文件即可导入。</span>
            </>
          )}
        </div>
      )}
      </>
      )}
      </div>
    </div>

    {folderMenu && (
      <ViewportMenu x={folderMenu.x} y={folderMenu.y} label="文件夹操作">
        {folderMenu.kind === 'custom' ? (
          <>
            <button ref={folderMenuButton} type="button" className="btn-secondary" onClick={() => {
              setScope('folder:' + folderMenu.folder.id)
              setFolderMenu(null)
              window.dispatchEvent(new CustomEvent('formloom:clear-tooltip'))
              folderMenuAnchor.current?.focus({ preventScroll: true })
            }}>
              打开文件夹
            </button>
            <button type="button" className="btn-secondary" disabled={!safe} onClick={() => {
              setRenamingFolder({ id: folderMenu.folder.id, name: folderMenu.folder.name })
              setFolderMenu(null)
            }}>
              重命名文件夹
            </button>
            <button type="button" className="btn-secondary" disabled={!safe} onClick={() => {
              const fid = folderMenu.folder.id
              setFolderMenu(null)
              void handleImportClick(fid)
            }}>
              导入贴图到此文件夹…
            </button>
            <div className="fl-vinyl-menu-sep" role="separator" />
            <button type="button" className="btn-secondary fl-menu-danger" disabled={!safe}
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
            <button ref={folderMenuButton} type="button" className="btn-secondary" onClick={() => { setScope(folderMenu.scope); setFolderMenu(null) }}>
              打开「{folderMenu.title}」
            </button>
            <button type="button" className="btn-secondary" disabled={busy || reading || editorLoading} onClick={() => {
              setFolderMenu(null)
              setRefresh(n => n + 1)
            }}>
              刷新列表
            </button>
            {folderMenu.scope !== 'editor' && (
              <button type="button" className="btn-secondary" disabled={!safe} onClick={() => {
                setFolderMenu(null)
                void handleImportClick()
              }}>
                导入贴图…
              </button>
            )}
            <div className="fl-vinyl-menu-sep" role="separator" />
            <button type="button" className="btn-secondary" disabled={!safe} onClick={() => {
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
      <ViewportMenu x={draftMenu.x} y={draftMenu.y} label="草稿操作">
        {canEditor && (
          <>
            <button type="button" className="btn-secondary" onClick={() => {
              const id = draftMenu.doc.id
              setDraftMenu(null)
              openEditor({ document: id })
            }}>
              打开贴图编辑
            </button>
            <div className="fl-vinyl-menu-sep" role="separator" />
          </>
        )}
        <button type="button" className="btn-secondary fl-menu-danger" disabled={busy} onClick={() => {
          const doc = draftMenu.doc
          setDraftMenu(null)
          setConfirmDraft(doc)
        }}>
          删除草稿
        </button>
      </ViewportMenu>
    )}

    {menu && <ViewportMenu x={menu.x} y={menu.y} label="贴图操作">
      {canEditor && (
        <button ref={menuButton} type="button" className="btn-secondary" disabled={!canRead || !eligible(menu.row)}
          onClick={() => { edit([menu.row]); setMenu(null) }}>进入贴图编辑器</button>
      )}
      {canLivery3D && (
        <button ref={!canEditor ? menuButton : undefined} type="button" className="btn-secondary" disabled={!canRead || !eligible(menu.row)}
          onClick={() => { const t = menu.row; setMenu(null); sendToLivery3D(t) }}>贴到涂装编辑器</button>
      )}
      <button ref={!canEditor && !canLivery3D ? menuButton : undefined} type="button" className="btn-secondary"
        onClick={() => { toggleVinylMeta(menu.row.slot, 'fav'); setMenu(null) }}>
        {getVinylMeta(menu.row.slot)?.fav ? '★ 取消收藏' : '☆ 标记收藏'}
      </button>
      <button type="button" className="btn-secondary"
        onClick={() => { toggleVinylMeta(menu.row.slot, 'trash'); setMenu(null) }}>
        {getVinylMeta(menu.row.slot)?.trash ? '取消待清理标记' : '标记为待清理'}
      </button>
      <button type="button" className="btn-secondary" disabled={!safe || !eligible(menu.row) || !menu.row.revision}
        onClick={() => {
          const row = menu.row
          setMenu(null)
          setRenamingVinyl({ row, name: row.name || '' })
        }}>重命名{menu.row.in_game ? '（同步游戏）' : ''}</button>
      {canAddToFace && (
        <button type="button"
          className={'btn-secondary' + (!safe || !project ? ' is-disabled-hint' : '')}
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
          <button type="button" className="btn-secondary" disabled={!safe || !canDo('archive', menu.row)}
            onClick={() => run('archive', [menu.row])}>备份</button>
          <button type="button" className="btn-secondary" disabled={!safe || !canDo('archive-delete', menu.row)}
            onClick={() => run('archive-delete', [menu.row])}>备份并移出游戏</button>
        </>
      )}
      {menu.row.in_game && menu.row.archived && (
        <button type="button" className="btn-secondary is-disabled-hint" aria-disabled="true"
          onClick={() => { setMenu(null); notify('该贴图当前版本已在织形本地库中有备份') }}>
          ✓ 已备份至织形
        </button>
      )}
      {!menu.row.in_game && menu.row.archived && (
        <button type="button" className="btn-secondary" disabled={!safe || !canDo('restore', menu.row)}
          onClick={() => run('restore', [menu.row])}>恢复到游戏</button>
      )}

      {(activeFolder || customFolders.filter(f => !f.slots.includes(menu.row.slot)).length > 0) && (
        <div className="fl-vinyl-menu-sep" role="separator" />
      )}
      {activeFolder && (
        <button
          type="button"
          className="btn-secondary"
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
                className="btn-secondary"
                disabled={!safe}
                onClick={() => void modifyFolderItems(folder.id, folder.name, [menu.row.slot], 'add')}
              >
                {label}
              </button>
            ))}
        </>
      )}

      <div className="fl-vinyl-menu-sep" role="separator" />
      <button type="button" className="btn-secondary fl-menu-danger" disabled={!safe || !canDo('delete', menu.row)}
        onClick={() => run('delete', [menu.row])}>
        {menu.row.in_game ? '从游戏存档删除' : '从本地库永久删除'}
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
                        disabled={!safe}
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
                        disabled={!safe}
                        data-tooltip="备份到织形本地库并从游戏存档中移出，腾出游戏槽位"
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
                  <span className="fl-lib-dock-pill">{activeFolders[0]}</span>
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
                data-tooltip="高清大图快览（Space）"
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
                  data-tooltip="发送到 3D 涂装编辑器贴到车身上"
                  onClick={() => sendToLivery3D(activeRow)}
                >
                  贴到涂装编辑器 →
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
                disabled={!safe || !eligible(activeRow) || !activeRow.revision}
                data-tooltip={!vaultWritable ? '本地备份库暂不可用，请先恢复或前往设置切换目录' : activeRow.in_game ? '直接修改游戏存档中的贴图名称（需先退出游戏）' : '修改织形本地库中的贴图名称'}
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
                  disabled={!safe || !canDo('restore', activeRow)}
                  onClick={() => run('restore', [activeRow])}
                >
                  写回游戏
                </button>
              )}
              <button
                type="button"
                className="btn-secondary btn-compact fl-menu-danger"
                disabled={!safe || !canDo('delete', activeRow)}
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
          <div className="fl-inline" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="btn-secondary" disabled={busy} onClick={() => setRenamingVinyl(null)}>
              取消
            </button>
            <button
              type="submit"
              className="btn-primary"
              disabled={busy || !renamingVinyl.name.trim() || renamingVinyl.name.trim().length > 11}
            >
              {busy ? '保存中…' : '确认重命名'}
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
        const pMeta = getVinylMeta(previewRow.slot)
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
                    <strong>{pTitle}</strong>
                    {pLayers !== null && (
                      <span className={'fl-lib-dock-pill dot-num' + (pLayers > 3000 ? ' is-warn' : '')}>
                        {pLayers} 层
                      </span>
                    )}
                    {pFolders.map(name => (
                      <span key={name} className="fl-lib-dock-pill">{name}</span>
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
                onPointerUp={() => { previewPanDrag.current = null }}
                onPointerCancel={() => { previewPanDrag.current = null }}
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
                    <ArtImage
                      path={pathOf(account, previewRow, pVer) + (previewRow.revision ? '/thumbnail' : '/local-thumbnail')}
                      version={pVer}
                      alt={pTitle}
                    />
                  ) : (
                    <Icon name="image" size={48} />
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
              <div className="fl-lib-lightbox-foot">
                <span className="section-meta">滚轮缩放细节 · 左右方向键切图 · 空格或 Esc 关闭</span>
                <div className="fl-inline">
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => toggleVinylMeta(previewRow.slot, 'fav')}
                  >
                    {pMeta?.fav ? '★ 已收藏' : '☆ 收藏'}
                  </button>
                  {canLivery3D && (
                    <button
                      type="button"
                      className="btn-secondary"
                      disabled={!canRead || !eligible(previewRow)}
                      onClick={() => { const t = previewRow; setPreviewRow(null); sendToLivery3D(t) }}
                    >
                      贴到涂装编辑器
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
                      disabled={!safe || !canDo('restore', previewRow)}
                      onClick={() => { const t = previewRow; setPreviewRow(null); run('restore', [t]) }}
                    >
                      恢复到游戏
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn-secondary fl-menu-danger"
                    disabled={!safe || !canDo('delete', previewRow)}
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

    {(confirm || confirmDraft || confirmBatchDrafts) && (
      <dialog ref={dialog} className="fl-project-dialog fl-vinyl-confirm" onCancel={() => { setConfirm(null); setConfirmDraft(null); setConfirmBatchDrafts(null) }}>
        {confirm ? (
          (() => {
            const deleting = confirm.action === 'delete'
            const game = confirm.rows.filter(row => row.in_game).length
            const local = confirm.rows.filter(row => row.archived).length
            const unbacked = confirm.rows.filter(row => row.in_game && !row.archived).length
            const submit = (target?: DeleteTarget) => {
              setConfirm(null)
              if (confirm.account !== accountRef.current) { notify('贴图库已切换，请重新选择'); return }
              const fresh = checkedTargets(confirm.action, confirm.rows, confirm.account)
              if (fresh) void execute(confirm.action, fresh, target)
            }
            return (
              <>
                <h2>{actionText[confirm.action]} · {confirm.rows.length} 组</h2>
                <span className="section-meta">{accounts.find(item => item.account === confirm.account)?.label}</span>
                <ul>{confirm.rows.map(row => <li key={keyOf(row)}>{row.name || row.label}
                  <span className="section-meta">　{row.in_game ? row.archived ? '游戏和本地' : '仅游戏' : '仅本地'}</span>
                </li>)}</ul>
                {deleting && <p className="section-meta" style={{ margin: 0 }}>
                  {game > 0 && local > 0 && `仅移出游戏将移出 ${game} 组，保留全部 ${local} 份本地备份。`}
                  {unbacked > 0 && `其中 ${unbacked} 组游戏贴图没有本地备份，删除后无法恢复。`}
                  {local > 0 && '彻底删除会永久删除所选的本地备份。'}
                </p>}
                <div className="fl-inline" style={{ justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                  <button type="button" className="btn-secondary" autoFocus onClick={() => setConfirm(null)}>取消</button>
                  {deleting && game > 0 && local > 0 && (
                    <button type="button" className="btn-secondary" onClick={() => submit('game')}>仅移出游戏</button>
                  )}
                  {deleting ? (
                    <button type="button" className="btn-primary fl-btn-danger"
                      onClick={() => submit(game ? local ? 'both' : 'game' : 'local')}>
                      {game ? local ? '彻底删除（含本地备份）' : '从游戏存档删除' : '彻底删除本地备份'}
                    </button>
                  ) : <button type="button" className="btn-primary" onClick={() => submit()}>{actionText[confirm.action]}</button>}
                </div>
              </>
            )
          })()
        ) : confirmBatchDrafts ? (
          <>
            <h2>批量删除编辑器草稿 · {confirmBatchDrafts.length} 份</h2>
            <ul>{confirmBatchDrafts.map(doc => <li key={doc.id}>{draftTitle(doc)} · #{doc.id.slice(0, 8)}</li>)}</ul>
            <p className="section-meta" style={{ margin: 0 }}>此操作不可恢复，确定永久删除以上草稿吗？</p>
            <div className="fl-inline" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="btn-secondary" autoFocus onClick={() => setConfirmBatchDrafts(null)}>取消</button>
              <button type="button" className="btn-primary fl-btn-danger" onClick={async () => {
                const docs = confirmBatchDrafts
                setConfirmBatchDrafts(null)
                await executeDeleteDrafts(docs)
              }}>确认删除</button>
            </div>
          </>
        ) : confirmDraft ? (
          <>
            <h2>删除编辑器草稿</h2>
            <p className="section-meta" style={{ margin: 0 }}>
              确定永久删除「{draftTitle(confirmDraft)} · #{confirmDraft.id.slice(0, 8)} · {confirmDraft.layer_count} 层 (r{confirmDraft.revision})」吗？此操作不可恢复。
            </p>
            <div className="fl-inline" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="btn-secondary" autoFocus onClick={() => setConfirmDraft(null)}>取消</button>
              <button type="button" className="btn-primary fl-btn-danger" onClick={() => {
                const doc = confirmDraft
                setConfirmDraft(null)
                void executeDeleteDrafts([doc])
              }}>确认删除</button>
            </div>
          </>
        ) : null}
      </dialog>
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
              className="btn-primary fl-btn-danger"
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
              const req = duplicateAlert.payload
              setDuplicateAlert(null)
              void handleImportPayload(req, true)
            }}>仍作为副本强制导入</button>
            <button type="button" className="btn-primary" onClick={() => setDuplicateAlert(null)}>知道了</button>
          </div>
        </div>
      </div>,
      document.body,
    )}
  </div>
}
