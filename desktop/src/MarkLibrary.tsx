import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { api, fileToBase64, pickVinylImportSource } from './api'
import { ArtImage, faces } from './artTools'
import { Choice, Info, SelectMenu } from './controls'
import { FolderFloat, LoadingIndicator, MorphHeight } from './motion/MicroPrimitives'
import { useApp } from './store'
import type { Data, Side } from './types'
import { Icon, Seg } from './ui'
import './markLibrary.css'

const VINYL_DRAG_MIME = 'application/x-formloom-vinyl-slots'

type CustomFolder = {
  id: string
  name: string
  created: number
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
  'archive-delete': '备份并移出游戏存档',
  archive: '备份至织形本地库',
  restore: '恢复到游戏存档',
}
const canDo = (action: Action, row: Data) => {
  if (action === 'restore') return Boolean(row.can_write && row.archived && row.in_game === false)
  if (action === 'archive') return Boolean(row.revision && row.in_game && !row.archived)
  if (action === 'archive-delete') return Boolean(row.can_write && row.revision && row.in_game && !row.archived)
  if (action === 'delete' && row.archived && !row.in_game) return Boolean(row.revision)
  return Boolean(row.can_write && row.in_game && (row.live_revision || row.revision))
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
  const { project, side, jobs, items, mutateProject, notify, openEditor, libraryPicker, closeLibraryPicker, librarySavedRequest, page } = useApp()
  const [accounts, setAccounts] = useState<Data[]>([])
  const [account, setAccount] = useState('')
  const [scope, setScope] = useState(librarySavedRequest ? 'editor' : 'all')
  const [query, setQuery] = useState('')
  const [customFolders, setCustomFolders] = useState<CustomFolder[]>([])
  const [foldersCollapsed, setFoldersCollapsed] = useState(false)
  const [creatingFolder, setCreatingFolder] = useState(false)
  const [newFolderName, setNewFolderName] = useState('')
  const [renamingFolder, setRenamingFolder] = useState<{ id: string; name: string } | null>(null)
  const [folderMenu, setFolderMenu] = useState<FolderMenuState | null>(null)
  const [draftMenu, setDraftMenu] = useState<{ x: number; y: number; doc: Data } | null>(null)
  const [confirmDraft, setConfirmDraft] = useState<Data | null>(null)
  const [checkedDrafts, setCheckedDrafts] = useState<string[]>([])
  const [confirmBatchDrafts, setConfirmBatchDrafts] = useState<Data[] | null>(null)
  const [dropFolderId, setDropFolderId] = useState('')
  const [droppedFolderId, setDroppedFolderId] = useState('')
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
  const [rows, setRows] = useState<Data[]>([]), [checked, setChecked] = useState<string[]>([])
  const [limit, setLimit] = useState(pageSize), [multiple, setMultiple] = useState(false)
  const [busy, setBusy] = useState(false), [reading, setReading] = useState(true), [error, setError] = useState('')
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
  const saveImportReceipt = (next: { time: string; summary: string; detail?: string; tone: 'ok' | 'warn' } | null) => {
    const receipt = next && { ...next, account }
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
          setDraftCursors(cursors => cursors.slice(0, -1))
          return
        }
        setEditorDocs(res.items)
        setNextDraftCursor(res.next_before)
      })
      .catch((err) => {
        if (live && scope === 'editor') notify('读取编辑器保存列表失败 · ' + String(err))
      })
      .finally(() => { if (live) setEditorLoading(false) })
    return () => { live = false }
  }, [page, scope, draftCursor, refresh, notify])
  useEffect(() => {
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

  useEffect(() => {
    let live = true
    if (page !== 'library') return
    api<Data[]>('/vinyl-library/accounts').then(list => {
      if (!live) return
      setAccounts(list)
      setAccount(current => list.some(item => item.account === current)
        ? current : list.length === 1 ? list[0].account : '')
      if (list.length !== 1 && !list.some(item => item.account === accountRef.current)) {
        setReading(false)
        setRows([])
        setCustomFolders([])
        setError('')
      }
    }).catch(err => { if (live) { setError(err.message); setReading(false) } })
    return () => { live = false }
  }, [page, refresh])

  const reloadFolders = useCallback(async (acct: string) => {
    if (!acct) return
    const epoch = listEpochs.current.get(acct)
    try {
      const res = await api<{ folders: CustomFolder[] }>('/vinyl-library/' + encodeURIComponent(acct) + '/folders')
      if (acct !== accountRef.current || epoch !== listEpochs.current.get(acct)) return
      const list = res.folders || []
      setCustomFolders(list)
      setScope(cur => (cur.startsWith('folder:') && !list.some(f => 'folder:' + f.id === cur) ? 'all' : cur))
    } catch {
      /* ignore background folder fetch error */
    }
  }, [])

  useEffect(() => {
    if (!account || page !== 'library') return
    void reloadFolders(account)
  }, [account, page, refresh, reloadFolders])

  useEffect(() => {
    if (!account || page !== 'library') return
    let live = true, active = false
    const cached = listCache.get(account)
    setRows(cached || [])
    setReading(!cached)
    const reconcile = async () => {
      if (active || document.hidden) return
      active = true
      const epoch = listEpochs.current.get(account)
      try {
        const list = await api<Data[]>('/vinyl-library/' + encodeURIComponent(account) + '/groups')
        if (!live || epoch !== listEpochs.current.get(account)) return
        listCache.set(account, list)
        setRows(list)
        setError('')
        const current = new Set(list.map(keyOf))
        setChecked(old => old.filter(key => current.has(key)))
        setMenu(old => old && current.has(keyOf(old.row)) ? old : null)
      } catch (err) {
        if (live && epoch === listEpochs.current.get(account)) setError((err as Error).message)
      } finally {
        active = false
        if (live) setReading(false)
      }
    }
    void reconcile()
    const timer = window.setInterval(reconcile, 12000)
    window.addEventListener('focus', reconcile)
    document.addEventListener('visibilitychange', reconcile)
    return () => {
      live = false
      window.clearInterval(timer)
      window.removeEventListener('focus', reconcile)
      document.removeEventListener('visibilitychange', reconcile)
    }
  }, [account, page, refresh])

  useEffect(() => { setChecked([]); setLimit(pageSize) }, [account, query, scope, libraryPicker])
  useEffect(() => {
    setMenu(null)
    setFolderMenu(null)
    setCreatingFolder(false)
    setRenamingFolder(null)
    setNewFolderName('')
    setConfirm(null)
    setDuplicateAlert(null)
    setDuplicateImport(false)
  }, [account])
  useEffect(() => {
    if (!failures.length) return
    const timer = window.setTimeout(() => setFailures([]), 6000)
    return () => window.clearTimeout(timer)
  }, [failures])
  useEffect(() => {
    setFailures([])
  }, [account, scope])
  useEffect(() => {
    if ((!confirm && !confirmDraft && !confirmBatchDrafts) || !dialog.current) return
    dialog.current.showModal()
    return () => dialog.current?.close()
  }, [confirm, confirmDraft, confirmBatchDrafts])
  useEffect(() => {
    if (!menu && !folderMenu && !draftMenu) return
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
        if (folderMenu) folderMenuAnchor.current?.focus({ preventScroll: true })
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

  const scopeRows = useMemo(() => {
    if (activeFolder) {
      return activeFolder.slots.map(s => rowBySlot.get(s)).filter((r): r is Data => Boolean(r))
    }
    if (scope === 'in_game') return inGameRows
    if (scope === 'archived') return archivedRows
    return baseRows
  }, [activeFolder, scope, rowBySlot, inGameRows, archivedRows, baseRows])

  const needle = query.toLocaleLowerCase().replace(/\s/g, '')
  const filtered = useMemo(
    () => scopeRows.filter(row => (row.name + ' ' + row.label).toLocaleLowerCase().replace(/\s/g, '').includes(needle)),
    [scopeRows, needle],
  )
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

  function select(row: Data) {
    if (libraryPicker && !eligible(row)) return
    const key = keyOf(row)
    setChecked(old => old.includes(key) ? old.filter(value => value !== key)
      : multi ? [...old, key].slice(-50) : [key])
  }
  function edit(targets: Data[]) {
    const refs = targets.map(row => groupRef(account, row))
    if (libraryPicker) closeLibraryPicker(refs)
    else openEditor({ kind: 'vinyl_library', groups: refs })
  }
  async function addToFace(targets: Data[]) {
    if (!project) return
    await perform(targets, async row => {
      await mutateProject('/projects/' + project.id + '/faces/' + face + '/marks', {
        account, slot: row.slot, source_revision: row.revision, allow_online: !row.archived,
      })
    }, '已添加到' + faces.find(item => item.value === face)?.label)
  }
  async function perform(targets: Data[], task: (row: Data) => Promise<void>, verb: string) {
    setBusy(true)
    setFailures([])
    const errors: string[] = []
    for (const row of targets) {
      try { await task(row) }
      catch (error) { errors.push((row.name || row.label) + '：' + (error as Error).message) }
    }
    if (accountRef.current === account) setFailures(errors)
    setBusy(false)
    notify(verb + ' ' + (targets.length - errors.length) + ' 组')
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
  function run(action: Action, targets: Data[]) {
    setMenu(null)
    if (action === 'delete' || action === 'archive-delete') {
      setConfirm({ action, rows: targets, account })
      return
    }
    void execute(action, targets)
  }
  async function execute(action: Action, targets: Data[], deletion?: DeleteTarget) {
    if (action === 'delete') {
      if (!deletion) return
      if (deletion === 'game') targets = targets.filter(row => row.in_game)
      if (deletion === 'local') targets = targets.filter(row => row.archived && !row.in_game)
      if (!targets.length) return
    }
    await perform(targets, async row => {
      const path = pathOf(account, row, row.revision)
      if (action === 'archive' || action === 'archive-delete') {
        await api(path + '/archive', {})
        await syncSlot(account, row, 'archive')
      }
      if (action === 'archive-delete') {
        await api(path + '/remove-from-game', {})
        await syncSlot(account, { ...row, archived: true }, 'remove')
      }
      if (action === 'delete') {
        if (row.archived && !row.in_game && deletion !== 'game') {
          await api(path + '/delete-archived', {})
          await syncSlot(account, row, 'delete-archive')
        } else if (row.in_game && deletion !== 'local') {
          await api(row.live_revision ? pathOf(account, row, row.live_revision) + '/delete-current' : path + '/delete-verified', {})
          await syncSlot(account, row, 'remove')
          if (deletion === 'both' && row.archived && row.revision) {
            try {
              await api(path + '/delete-archived', {})
              await syncSlot(account, { ...row, in_game: false }, 'delete-archive')
            } catch (error) {
              throw Error('已从游戏移出，本地备份未删除。' + (error as Error).message)
            }
          }
        }
      }
      if (action === 'restore') {
        const restored = await api(path + '/restore', {})
        await syncSlot(account, { ...row, slot: restored.slot ?? row.slot, revision: restored.revision ?? row.revision }, 'restore')
      }
    }, deletion === 'game' ? '已从游戏移出' : deletion === 'local' ? '已从本地库删除' : actionText[action])
  }
  async function executeDeleteDrafts(docs: Data[]) {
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
      notify('已删除 ' + removed + ' 份编辑器草稿' + (failed.length ? '，' + failed.length + ' 份未删除' : ''))
    } finally {
      setBusy(false)
    }
  }

  async function handleCreateFolder() {
    const clean = newFolderName.trim()
    if (!clean || busy || !account) return
    setBusy(true)
    try {
      const created = await api<CustomFolder>('/vinyl-library/' + encodeURIComponent(account) + '/folders', { name: clean })
      setCustomFolders(prev => [...prev, created])
      setNewFolderName('')
      setCreatingFolder(false)
      setScope('folder:' + created.id)
      notify(`已新建文件夹「${created.name}」`)
    } catch (err) {
      notify('新建文件夹失败 · ' + ((err as Error).message || String(err)))
    } finally {
      setBusy(false)
    }
  }

  async function handleRenameFolder() {
    if (!renamingFolder || busy || !account) return
    const clean = renamingFolder.name.trim()
    if (!clean) {
      setRenamingFolder(null)
      return
    }
    setBusy(true)
    try {
      const res = await api<{ id: string; name: string }>(
        '/vinyl-library/' + encodeURIComponent(account) + '/folders/' + encodeURIComponent(renamingFolder.id) + '/rename',
        { name: clean },
      )
      setCustomFolders(prev => prev.map(f => (f.id === res.id ? { ...f, name: res.name } : f)))
      setRenamingFolder(null)
      notify(`已重命名为「${res.name}」`)
    } catch (err) {
      notify('重命名失败 · ' + ((err as Error).message || String(err)))
    } finally {
      setBusy(false)
    }
  }

  async function handleDeleteFolder(folder: CustomFolder) {
    if (busy || !account) return
    setFolderMenu(null)
    setBusy(true)
    try {
      await api('/vinyl-library/' + encodeURIComponent(account) + '/folders/' + encodeURIComponent(folder.id) + '/delete', {})
      setCustomFolders(prev => prev.filter(f => f.id !== folder.id))
      if (scope === 'folder:' + folder.id) setScope('all')
      notify(`已删除文件夹「${folder.name}」（贴图本身已保留）`)
    } catch (err) {
      notify('删除文件夹失败 · ' + ((err as Error).message || String(err)))
    } finally {
      setBusy(false)
    }
  }

  async function modifyFolderItems(folderId: string, folderName: string, slots: string[], action: 'add' | 'remove') {
    const uniqueSlots = Array.from(new Set(slots.filter(Boolean)))
    if (!uniqueSlots.length || busy || !account) return
    setMenu(null)
    setBusy(true)
    try {
      await api('/vinyl-library/' + encodeURIComponent(account) + '/folders/' + encodeURIComponent(folderId) + '/items', {
        slots: uniqueSlots,
        action,
      })
      await reloadFolders(account)
      notify(
        action === 'add'
          ? `已将 ${uniqueSlots.length} 组贴图归入「${folderName}」`
          : `已从「${folderName}」移出 ${uniqueSlots.length} 组贴图`,
      )
    } catch (err) {
      notify('更新文件夹失败 · ' + ((err as Error).message || String(err)))
    } finally {
      setBusy(false)
    }
  }

  async function handleImportPayload(payload: { path?: string; data_base64?: string; filename: string; folder_id?: string }, duplicate = false) {
    if (!account || account !== accountRef.current) { notify('请先选择要导入的贴图库'); return }
    const targetFolderId = payload.folder_id ?? (activeFolder ? activeFolder.id : undefined)
    setBusy(true)
    try {
      const res = await api<Data>('/vinyl-library/import', {
        ...payload,
        account,
        folder_id: targetFolderId,
        deduplicate: !duplicate,
      })
      listCache.delete(res.account)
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
          time: clock,
          summary,
          detail: payload.filename,
          tone: 'ok',
        })
      }
    } catch (err) {
      notify('导入贴图失败 · ' + ((err as Error).message || String(err)))
    } finally {
      setBusy(false)
    }
  }
  async function handleImportClick(targetFolderId?: string, duplicate = false) {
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
  const safe = !busy && !error && !!account

  return <div
    className={'m04-sub active fl-file-drop' + (dragOver ? ' fl-file-over' : '')}
    onDragOver={(e) => {
      if (e.dataTransfer.types.includes('Files') && !e.dataTransfer.types.includes(VINYL_DRAG_MIME)) {
        e.preventDefault()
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
      const f = e.dataTransfer.files?.[0]
      if (!f || busy) return
      const buf = new Uint8Array(await f.arrayBuffer())
      await handleImportPayload({ data_base64: fileToBase64(buf), filename: f.name })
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
              ...(!libraryPicker && (draftTotal > 0 || scope === 'editor')
                ? [{ value: 'editor', label: `草稿 ${draftTotal}` }]
                : []),
            ]}
            onChange={(next) => {
              if (next) setScope(next)
            }}
          />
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
          <button type="button" className="btn-secondary" disabled={busy || !account}
            data-tooltip="支持导入 Forza Painter (.json)、织形贴图包 (.zip)、原生 C_group / .vinyl（也可直接拖入窗口或文件夹）"
            onClick={() => void handleImportClick()}>导入贴图</button>
          {duplicateImport && <button type="button" className="btn-secondary" disabled={busy}
            onClick={() => void handleImportClick(undefined, true)}>导入副本</button>}
          <button type="button" className="btn-secondary" disabled={busy || reading || editorLoading}
            onClick={() => setRefresh(n => n + 1)}>刷新</button>
          {!libraryPicker && <button type="button" className="btn-secondary" aria-pressed={multiple}
            onClick={() => { setMultiple(value => !value); setChecked([]); setCheckedDrafts([]) }}>批量编辑</button>}
        </div>
      </div>

      <MorphHeight>
      {activeFolder ? (
        <div className="fl-folder-crumb" role="navigation" aria-label="当前文件夹路径">
          <div className="fl-inline">
            <button type="button" className="btn-secondary" onClick={() => setScope('all')}>
              ← 全部贴图
            </button>
            <span className="fl-crumb-sep" aria-hidden="true">/</span>
            <strong className="fl-crumb-name">{activeFolder.name}</strong>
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
      ) : account && scope !== 'editor' && !foldersCollapsed ? (
      <div className="fl-folder-shelf" role="navigation" aria-label="自定义贴图文件夹" tabIndex={0}>
        {customFolders.map((folder) => {
          const folderRows = folder.slots.map(s => rowBySlot.get(s)).filter((r): r is Data => Boolean(r))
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
                  <button type="button" className="btn-secondary" onClick={() => setRenamingFolder(null)}>取消</button>
                  <button type="submit" className="btn-primary" disabled={!renamingFolder.name.trim() || busy}>保存</button>
                </div>
              </form>
            )
          }
          return (
            <FolderFloat
              key={folder.id}
              title={folder.name}
              subtitle={`${folderRows.length} 组`}
              active={scope === 'folder:' + folder.id}
              dropActive={dropFolderId === folder.id}
              dropSuccess={droppedFolderId === folder.id}
              peeks={folderRows.slice(0, 3).map(row => <PeekThumb key={keyOf(row)} account={account} row={row} />)}
              onClick={() => setScope('folder:' + folder.id)}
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
                if (e.dataTransfer.types.includes(VINYL_DRAG_MIME)) {
                  try {
                    const slots = JSON.parse(e.dataTransfer.getData(VINYL_DRAG_MIME) || '[]') as string[]
                    if (Array.isArray(slots) && slots.length) {
                      await modifyFolderItems(folder.id, folder.name, slots, 'add')
                      pulseFolderDrop(folder.id)
                    }
                  } catch { /* ignore malformed drag payload */ }
                } else if (e.dataTransfer.files?.[0] && !busy) {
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
                void handleCreateFolder()
              }}
            >
              <input
                className="text-input"
                autoFocus
                maxLength={40}
                value={newFolderName}
                placeholder="输入文件夹名称…"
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
                <button type="button" className="btn-secondary" onClick={() => { setCreatingFolder(false); setNewFolderName('') }}>取消</button>
                <button type="submit" className="btn-primary" disabled={!newFolderName.trim() || busy}>新建</button>
              </div>
            </form>
          ) : (
            <button
              type="button"
              className="rb-folder-new"
              onClick={() => { setRenamingFolder(null); setCreatingFolder(true) }}
              data-tooltip="创建自定义贴图分类文件夹，可将贴图直接拖入归类"
            >
              <Icon name="plus" size={16} />
              <span>新建文件夹</span>
            </button>
          )
        )}
        {!customFolders.length && !creatingFolder && (
          <span className="section-meta fl-folder-empty-hint">
            新建自定义分类文件夹后，可直接把下方贴图拖进去归类整理
          </span>
        )}
      </div>
      ) : null}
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
          const allChecked = allKeys.length > 0 && selected.length === allKeys.length
          return (
            <>
              <button
                type="button"
                className="btn-secondary"
                disabled={!allKeys.length || busy}
                onClick={() => setChecked(allChecked ? [] : allKeys)}
              >
                {allChecked ? '取消全选' : '全选'}
              </button>
              <button
                type="button"
                className="btn-secondary"
                disabled={!allKeys.length || busy}
                onClick={() => {
                  const cur = new Set(checked)
                  setChecked(allKeys.filter((k) => !cur.has(k)))
                }}
              >
                反选
              </button>
            </>
          )
        })()}
        {libraryPicker ? <>
          <button type="button" className="btn-secondary" onClick={() => closeLibraryPicker()}>返回</button>
          <button type="button" className={'btn-primary' + (!safe || !selected.length ? ' is-disabled-hint' : '')}
            aria-disabled={!safe || !selected.length}
            onClick={() => {
              if (!safe || !selected.length) { notify('请先在下方点选至少 1 组贴图'); return }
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
              {customFolders.map(f => <Choice key={f.id} value={f.id}>{f.name}</Choice>)}
            </SelectMenu>
          )}
          {activeFolder && selected.length > 0 && (
            <button
              type="button"
              className="btn-secondary"
              disabled={!safe}
              onClick={() => void modifyFolderItems(activeFolder.id, activeFolder.name, selected.map(r => r.slot), 'remove')}
            >
              移出此文件夹
            </button>
          )}
          <SelectMenu aria-label="目标车面" value={face} onValueChange={value => setFace(value as Side)}>
            {faces.map(item => <Choice key={item.value} value={item.value}>{item.label}</Choice>)}
          </SelectMenu>
          <button type="button"
            className={'btn-primary' + (!safe || !project || !selected.length ? ' is-disabled-hint' : '')}
            aria-disabled={!safe || !project || !selected.length}
            onClick={() => {
              if (!project) { notify('请先在「01 选车排雷」绑定车型或新建工程'); return }
              if (!selected.length) { notify('请先在下方点选要添加的贴图'); return }
              if (!safe) return
              void addToFace(selected)
            }}>添加到车面</button>
          <Info text="贴图库会自动过滤社区锁定贴图，仅显示游戏内允许编辑的贴图。可将贴图直接拖入上方文件夹整理，右键贴图或文件夹可执行更多操作。" />
          {multiple && <>
            <button type="button"
              className={'btn-secondary' + (!safe || !selected.length || !selected.every(eligible) ? ' is-disabled-hint' : '')}
              aria-disabled={!safe || !selected.length || !selected.every(eligible)}
              onClick={() => {
                if (!selected.length) { notify('请先点选要编辑的贴图'); return }
                if (!safe || !selected.every(eligible)) return
                edit(selected)
              }}>进入离线编辑器</button>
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
      </div>
      )}
      {error && <p role="alert">贴图库未能刷新 · {error}</p>}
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
                data-tooltip={title + ' · ' + details}
                onClick={() => {
                  if (multiple) {
                    setCheckedDrafts(list => list.includes(doc.id) ? list.filter(id => id !== doc.id) : [...list, doc.id])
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
                    x: Math.min(event.clientX, innerWidth - 208),
                    y: Math.min(event.clientY, innerHeight - 140),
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
              <LoadingIndicator label="读取编辑器草稿…" size={16} showBar />
            </div>
          )}
          {!editorDocs.length && !editorLoading && (
            <div className="fl-empty" style={{ gridColumn: '1 / -1' }}>暂无已保存的编辑器草稿</div>
          )}
        </div>
      ) : (
      <>
      <div className="fl-vinyl-grid">
        {filtered.slice(0, limit).map(row => {
          const isSelected = checked.includes(keyOf(row))
          const title = row.name || row.label || '未命名贴图'
          const location = row.in_game ? (row.archived ? '游戏内 · 已备份' : '游戏内') : '织形本地库'
          const details = [location, row.label !== title && row.label].filter(Boolean).join(' · ')
          const version = row.revision || row.live_revision
          return <button type="button" key={account + keyOf(row)} className={'art-slot' + (isSelected ? ' active' : '')}
            draggable={!libraryPicker}
            onDragStart={(e) => {
              if (libraryPicker) return
              const dragSlots = isSelected && selected.length > 0 ? selected.map(r => r.slot) : [row.slot]
              e.dataTransfer.setData(VINYL_DRAG_MIME, JSON.stringify(dragSlots))
              e.dataTransfer.effectAllowed = 'copyMove'
            }}
            onDragEnd={() => setDropFolderId('')}
            aria-pressed={isSelected} onClick={() => select(row)}
            onContextMenu={event => {
              if (libraryPicker) return
              event.preventDefault()
              setFolderMenu(null)
              setDraftMenu(null)
              setMenu({ row, x: Math.min(event.clientX, innerWidth - 228), y: Math.min(event.clientY, innerHeight - 310) })
            }}
            onKeyDown={event => {
              if (libraryPicker || (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10'))) return
              event.preventDefault()
              const box = event.currentTarget.getBoundingClientRect()
              setFolderMenu(null)
              setDraftMenu(null)
              setMenu({ row, x: Math.min(box.left, innerWidth - 228), y: Math.min(box.bottom, innerHeight - 310) })
            }}>
            <TileImage account={account} row={row} />
            <span className="art-slot-foot">
              <strong title={title}>{title}</strong>
              <span className="section-meta fl-lib-card-info" title={version ? `${details} · 版本 ${version.slice(0, 8)}` : details}>{details}</span>
            </span>
          </button>
        })}
      </div>
      <div ref={tail} className="fl-vinyl-tail" aria-hidden="true" />
      {!count && !error && (
        <div className="fl-empty">
          {reading
            ? <LoadingIndicator label="读取贴图库…" size={16} showBar />
            : !account ? '请先选择贴图库' : activeFolder
              ? `文件夹「${activeFolder.name}」为空，可将贴图或外部文件直接拖入此文件夹`
              : '没有匹配贴图'}
        </div>
      )}
      </>
      )}
      </div>
    </div>

    {folderMenu && createPortal(
      <div className="fl-vinyl-menu" role="group" aria-label="文件夹操作" style={{ left: folderMenu.x, top: folderMenu.y }}>
        {folderMenu.kind === 'custom' ? (
          <>
            <button ref={folderMenuButton} type="button" className="btn-secondary" onClick={() => {
              setScope('folder:' + folderMenu.folder.id)
              setFolderMenu(null)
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
              onClick={() => void handleDeleteFolder(folderMenu.folder)}>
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
              listCache.delete(account)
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
            <button type="button" className="btn-secondary" onClick={() => {
              setFolderMenu(null)
              setRenamingFolder(null)
              setCreatingFolder(true)
            }}>
              新建自定义文件夹
            </button>
          </>
        )}
      </div>, document.body
    )}

    {draftMenu && (
      <div className="fl-vinyl-menu" role="group" aria-label="草稿操作" style={{ left: draftMenu.x, top: draftMenu.y }}>
        <button type="button" className="btn-secondary" onClick={() => {
          const id = draftMenu.doc.id
          setDraftMenu(null)
          openEditor({ document: id })
        }}>
          打开离线编辑
        </button>
        <div className="fl-vinyl-menu-sep" role="separator" />
        <button type="button" className="btn-secondary fl-menu-danger" disabled={busy} onClick={() => {
          const doc = draftMenu.doc
          setDraftMenu(null)
          setConfirmDraft(doc)
        }}>
          删除草稿
        </button>
      </div>
    )}

    {menu && <div className="fl-vinyl-menu" role="group" aria-label="贴图操作" style={{ left: menu.x, top: menu.y }}>
      <button ref={menuButton} type="button" className="btn-secondary" disabled={!safe || !eligible(menu.row)}
        onClick={() => { edit([menu.row]); setMenu(null) }}>进入离线编辑器</button>
      <button type="button"
        className={'btn-secondary' + (!project ? ' is-disabled-hint' : '')}
        aria-disabled={!safe || !project}
        onClick={() => {
          if (!project) { setMenu(null); notify('请先在「01 选车排雷」绑定车型或新建工程'); return }
          const target = menu.row
          setMenu(null)
          void addToFace([target])
        }}>添加到{faces.find(item => item.value === face)?.label || '车面'}</button>

      <div className="fl-vinyl-menu-sep" role="separator" />

      {menu.row.in_game && !menu.row.archived && (
        <>
          <button type="button" className="btn-secondary" disabled={!safe || !canDo('archive', menu.row)}
            onClick={() => run('archive', [menu.row])}>备份至织形本地库</button>
          <button type="button" className="btn-secondary" disabled={!safe || !canDo('archive-delete', menu.row)}
            onClick={() => run('archive-delete', [menu.row])}>备份并移出游戏存档</button>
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
          onClick={() => run('restore', [menu.row])}>恢复到游戏存档</button>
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
      {customFolders.filter(f => !f.slots.includes(menu.row.slot)).length > 0 && (
        <>
          <span className="fl-vinyl-menu-label">归入文件夹</span>
          {customFolders
            .filter(f => !f.slots.includes(menu.row.slot))
            .slice(0, 6)
            .map(f => (
              <button
                key={f.id}
                type="button"
                className="btn-secondary"
                disabled={!safe}
                onClick={() => void modifyFolderItems(f.id, f.name, [menu.row.slot], 'add')}
              >
                {f.name}
              </button>
            ))}
        </>
      )}

      <div className="fl-vinyl-menu-sep" role="separator" />
      <button type="button" className="btn-secondary fl-menu-danger" disabled={!safe || !canDo('delete', menu.row)}
        onClick={() => run('delete', [menu.row])}>
        {menu.row.in_game ? '从游戏存档删除' : '从本地库永久删除'}
      </button>
    </div>}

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
              void execute(confirm.action, confirm.rows, target)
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
    {page === 'library' && duplicateAlert && createPortal(
      <div className="fl-hard-alert-backdrop" role="alertdialog" aria-modal="true" aria-label="重复导入提醒">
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
            <button type="button" className="btn-secondary" onClick={() => {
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
