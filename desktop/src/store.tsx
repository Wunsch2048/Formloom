import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { api, ApiError, backendDisconnected, ready } from './api'
import { observeDiagnosticResponse, observeModelReadiness } from './diagnostics'
import { clearProjectFaceEffects, finishFaceEffects, flushFaceEffects, hasPendingFaceEffects } from './effectQueue'
import { editorDraftKey } from './editorModel'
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
  ambientGlow: 'soft',
  startPage: '01',
  canvasBg: 'neutral',
  simpleMode: false,
  splash: true,
  notifications: true,
  lab: false,
  safeLimit: 3000,
  udpPort: 5500,
  pgsPath: '',
  deliveryPath: '',
  mediaPath: '',
  psPath: '',
}
export const fullStartupPages: { value: StartPage; label: string }[] = [
  { value: '01', label: '选车' },
  { value: '02', label: '抠图' },
  { value: '03', label: '生图' },
  { value: '04', label: '车标' },
  { value: 'library', label: '贴图库' },
  { value: '06', label: '编辑器' },
]
export const minimalStartupPages = fullStartupPages.filter(({ value }) => value === '03' || value === '04' || value === 'library')
export const handdrawStartupPages = fullStartupPages.filter(({ value }) => value === '06' || value === 'library')
export function resolveWorkspaceMode(s: Pick<Settings, 'workspaceMode' | 'simpleMode'>): WorkspaceMode {
  if (s.workspaceMode === 'full' || s.workspaceMode === 'minimal' || s.workspaceMode === 'handdraw') {
    return s.workspaceMode
  }
  return s.simpleMode ? 'minimal' : 'full'
}
export function pageAvailable(page: Page, modeOrSimple: WorkspaceMode | boolean) {
  const mode: WorkspaceMode = typeof modeOrSimple === 'boolean' ? (modeOrSimple ? 'minimal' : 'full') : modeOrSimple
  if (mode === 'handdraw') {
    return page === '06' || page === 'library' || page === 'settings'
  }
  if (mode === 'minimal') {
    return page === '03' || page === '04' || page === '05' || page === 'library' || page === 'projects' || page === 'settings'
  }
  return true
}

function normalizeStartupPage(startPage: unknown, modeOrSimple: WorkspaceMode | boolean): StartPage {
  const mode: WorkspaceMode = typeof modeOrSimple === 'boolean' ? (modeOrSimple ? 'minimal' : 'full') : modeOrSimple
  const options = mode === 'handdraw' ? handdrawStartupPages : mode === 'minimal' ? minimalStartupPages : fullStartupPages
  const fallback: StartPage = mode === 'handdraw' ? '06' : mode === 'minimal' ? '03' : '01'
  return options.find(({ value }) => value === startPage)?.value ?? fallback
}

function initialSettings(): Settings {
  const saved = recall<Partial<Settings>>('settings', {})
  const rawInstall = (window as Window & { __FORMLOOM_INSTALL_MODE__?: string }).__FORMLOOM_INSTALL_MODE__
  const installMode: WorkspaceMode = rawInstall === 'minimal' || rawInstall === 'handdraw' ? rawInstall : 'full'
  const savedMode: WorkspaceMode | undefined =
    saved.workspaceMode === 'full' || saved.workspaceMode === 'minimal' || saved.workspaceMode === 'handdraw'
      ? saved.workspaceMode
      : typeof saved.simpleMode === 'boolean'
        ? (saved.simpleMode ? 'minimal' : 'full')
        : undefined
  const simpleModePreference = saved.simpleModePreference ??
    (savedMode && !(savedMode === installMode && installMode !== 'full') ? 'manual' : 'automatic')
  const workspaceMode: WorkspaceMode = simpleModePreference === 'manual' ? (savedMode ?? 'full') : installMode
  const simpleMode = workspaceMode === 'minimal'
  const result: Settings = { ...defaults, ...saved, simpleMode, workspaceMode, simpleModePreference,
    startPage: normalizeStartupPage(saved.startPage, workspaceMode) }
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
  ['complete', 'completed', 'succeeded', 'finished', 'done', 'failed', 'cancelled', 'canceled', 'interrupted']
    .includes(jobState(row))
const queueKey = (kind: JobKind, id: string) => kind + ':' + id
export type WorkspaceName = { id: string; revision: number; name: string }
export type EditorSaveOptions = { project?: WorkspaceName; name?: string; exiting?: boolean; combined?: boolean }
type WorkspaceSlot = { project: string; lease: string; name: string; page: Page; side: Side; document?: string; document_revision?: number }
type EditorWorkspace = { id: string; revision: number; project?: string; name?: string; dirty: boolean; recoverable: boolean }
function useAppState() {
  const recoverySession = recovery.workspaceSession ??= crypto.randomUUID().replaceAll('-', '')
  const recoveryLease = useRef<WorkspaceSlot | null>(null)
  const [workspaceRecovery, setWorkspaceRecovery] = useState<WorkspaceSlot | null>(null)
  const [editorWorkspace, setEditorWorkspace] = useState<EditorWorkspace | null>(null)
  const restoreWorkspace = useRef(recovery.workspace)
  const [projectRestoring, setProjectRestoring] = useState(() => !!restoreWorkspace.current?.project)
  const [restorePortraitView, setRestoringPortrait] = useState(() => restoreWorkspace.current?.page === '03')
  const [settings, writeSettings] = useState<Settings>(initialSettings)
  const setSettings = useCallback(
    (patch: Partial<Settings>) => writeSettings((previous) => {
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
      return { ...next, startPage: normalizeStartupPage(next.startPage, mode) }
    }),
    [],
  )
  const applyInstallMode = useCallback((mode: string) => {
    if (mode !== 'full' && mode !== 'minimal' && mode !== 'handdraw') return
    writeSettings(previous => {
      if (previous.simpleModePreference === 'manual') return previous
      const currentMode = resolveWorkspaceMode(previous)
      if (currentMode === mode) return previous
      const simpleMode = mode === 'minimal'
      return { ...previous, workspaceMode: mode, simpleMode, startPage: normalizeStartupPage(previous.startPage, mode) }
    })
  }, [])
  // Make the native decision available before legacy child effects can query
  // model readiness and change the first visible route.
  useLayoutEffect(() => persist('settings', settings), [settings])
  const [page, setPage] = useState<Page>(() => {
    const restored = recovery.page ?? restoreWorkspace.current?.page
    const mode = resolveWorkspaceMode(settings)
    if (restored && pageAvailable(restored, mode)) return restored
    return settings.startPage
  })
  const [artworkCue, setArtworkCue] = useState(0)
  const cueArtwork = useCallback(() => setArtworkCue((n) => n + 1), [])
  const leaveArtwork = useRef<(() => void) | null>(null)
  const go = useCallback((next: Page) => {
    if (!pageAvailable(next, resolveWorkspaceMode(settings))) return false
    if (page === '02' && next !== '02') leaveArtwork.current?.()
    if (next !== page) {
      setRestoringPortrait(false)
      recovery.page = next
      if (recovery.workspace) recovery.workspace = { ...recovery.workspace, page: next }
      void savePortraitRecovery()
    }
    setPage(next)
    return true
  }, [page, settings.simpleMode, settings.workspaceMode])
  const visibleMark = useRef('')
  const [upgradeDataTarget, setUpgradeDataTarget] = useState<string | null>(null)
  const upgradeTargetOffered = useRef(false)
  const dismissUpgradeDataTarget = () => {
    if (upgradeDataTarget) {
      try { sessionStorage.setItem('formloom.dismissedUpgradeTarget', upgradeDataTarget) } catch {}
      setUpgradeDataTarget(null)
    }
  }
  const [project, assign] = useState<Data | null>(null),
    proj = useRef<Data | null>(null)
  const [projectEpoch, epoch] = useState(0),
    [side, assignSide] = useState<Side>(() => restoreWorkspace.current?.side ?? 'left')
  const [caps, setCaps] = useState<Data | null>(null),
    [models, setModels] = useState<Data | null>(null),
    [bootError, setBootError] = useState('')
  const [toast, setToast] = useState<{ id: number; text: string }>({
    id: 0,
    text: '',
  })
  const notify = useCallback(
    (message: string) => setToast((t) => ({ id: t.id + 1, text: message })),
    [],
  )
  const setSide = useCallback((next: Side) => {
    if (next !== side && (window as Data).__FORMLOOM_ARTWORK_DIRTY__) {
      notify('请先到「抠图配色」应用或清空当前车面的修改')
      return false
    }
    assignSide(next)
    return true
  }, [side, notify])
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
  const queueJobs = jobs.filter(j => !(finishedJob(j.row) && clearedJobKeys.has(queueKey(j.kind, j.id))))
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
    if (prevId !== p?.id) {
      if (prevId) clearProjectFaceEffects(prevId)
      openSequence.current += 1
      epoch((n) => n + 1)
    }
    proj.current = p
    assign(p)
    if (p?.id) {
      persist('last', p.id)
      setLastProject(p.id)
    }
  }, [cancelProjectRestore])
  const createProject = useCallback(async (selection: Data) => {
    if (proj.current && (window as Data).__FORMLOOM_ARTWORK_DIRTY__)
      throw Error('请先到「抠图配色」应用或清空修改，再新建工程')
    const fresh = await api('/projects', { ...selection, temporary: true, workspace_session: recoverySession })
    recoveryLease.current = fresh.recovery
    setProject(fresh)
    return fresh
  }, [recoverySession, setProject])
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
    async (id: string) => {
      if (proj.current?.id !== id && (window as Data).__FORMLOOM_ARTWORK_DIRTY__)
        throw Error('请先到「抠图配色」应用或清空修改，再切换工程')
      const ticket = ++openSequence.current
      cancelProjectRestore()
      const claim = await api<WorkspaceSlot>('/workspace-recovery/claim', { project: id, session: recoverySession })
      const p = await api('/projects/' + encodeURIComponent(id))
      if (ticket !== openSequence.current) return p
      recoveryLease.current = claim
      setRestoringPortrait(false)
      if (proj.current?.id !== id) {
        const saved = recall<{ side?: Side }>('workspace.' + id, {})
        assignSide(saved.side ?? 'left')
      }
      setProject(p)
      return p
    },
    [cancelProjectRestore, recoverySession, setProject],
  )
  const editorSave = useRef<((options: EditorSaveOptions) => Promise<Data | null>) | null>(null)
  const editorReload = useRef<((removed: boolean) => Promise<void>) | null>(null)
  const registerEditorSave = useCallback((save: ((options: EditorSaveOptions) => Promise<Data | null>) | null) => {
    editorSave.current = save
  }, [])
  const saveEditor = useCallback((options: EditorSaveOptions = {}) => editorSave.current?.(options) ?? Promise.resolve(null), [])
  const registerEditorReload = useCallback((reload: ((removed: boolean) => Promise<void>) | null) => {
    editorReload.current = reload
  }, [])
  const checkWorkspaceSave = useCallback((expected: { id: string; revision: number }) => {
    const current = proj.current
    if (!current || current.id !== expected.id || current.revision !== expected.revision)
      throw new Error('当前工程已更新，请取消并重新打开保存确认')
    return current
  }, [])
  const prepareProjectSave = useCallback(async (expected: WorkspaceName) => {
    const current = checkWorkspaceSave(expected)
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
    localStorage.setItem(
      'formloom.workspace.' + fresh.id,
      JSON.stringify({ side, revision: fresh.revision, saved: Date.now() }),
    )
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
    if (editor) await editorReload.current?.(result.document_removed)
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
      writeOptions((o) => ({ ...o, [target]: { ...o[target], ...patch } })),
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
  const removeItem = useCallback(
    (id: string) => setRemovedItems((old) => new Set(old).add(id)),
    [],
  )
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
      notify('当前工作区模式未开启离线编辑器，请在「设置」切换为完整工作站或纯手绘模式')
      return
    }
    requestEditor((r) => ({ source, key: (r?.key ?? 0) + 1 }))
  }, [go, notify])
  const [libraryPicker, setLibraryPicker] = useState<'load'|'insert'|null>(null)
  const [librarySavedRequest, setLibrarySavedRequest] = useState(0)
  const openLibrarySaves = useCallback(() => {
    setLibraryPicker(null)
    setLibrarySavedRequest((n) => n + 1)
    go('library')
  }, [go])
  const pickLibraryGroups = useCallback((insert=false) => {
    setLibraryPicker(insert?'insert':'load')
    go('library')
  }, [go])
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
    setJobs((old) => {
      const index = old.findIndex((j) => j.kind === kind && j.id === id)
      const prev = old[index]?.row ?? {}
      const entry = { kind, id, row: { ...prev, ...row } }
      if (index < 0) return [entry, ...old]
      const next = old.slice()
      next[index] = entry
      return next
    })
    wakeQueuePoll.current?.()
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
        if (old?.layers === r.result.layers && old?.meta?.version === version)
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
          meta: { version },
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
  const boot = useCallback(async (restart = false) => {
    const ticket = ++bootSequence.current
    setBootAttempt(ticket)
    setCapabilityReady(false)
    setCaps(null)
    setModels(null)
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
          setPage('settings')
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
    const timeout = window.setTimeout(() => fallback('恢复工程超时，可从工程列表重新打开。'), 6000)
    const url = '/projects/' + encodeURIComponent(ws.project)
    void api<WorkspaceSlot>('/workspace-recovery/claim', { project: ws.project, session: recoverySession }).then(async slot => {
      if (!current()) return
      const project = await api(url)
      if (current()) {
        recoveryLease.current = slot
        restoreWorkspace.current = undefined
        assignSide(ws.side)
        setProject(project)
        setProjectRestoring(false)
      }
    }).catch(() => fallback('未能恢复工程，可从工程列表重新打开。'))
      .finally(() => window.clearTimeout(timeout))
    return () => {
      live = false
      window.clearTimeout(timeout)
    }
  }, [cancelProjectRestore, capabilityReady, notify, recoverySession, setProject])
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
      assignSide(old.side)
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
  }, [workspaceRecovery, recoverySession, setProject, go, clearProjectOptions])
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
        const [portraits, ...marks] = await Promise.all([
          api<Data[]>('/jobs'),
          ...activeMarks.map(async (j) => {
            try {
              return await api('/module-c/jobs/' + j.id)
            } catch {
              return null
            }
          }),
        ])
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
        for (const row of marks as (Data | null)[]) {
          if (!row) continue
          entries.push({
            id: String(row.id ?? row.job_id),
            kind: 'mark',
            row,
          })
        }
        for (const j of entries) {
          const st = jobState(j.row)
          if (activeJob(st)) hasActive = true
          if (settings.notifications) {
            const before = priorByKey.get(j.kind + ':' + j.id)
            if (
              before &&
              !(j.kind === 'mark' && visibleMark.current === j.id && document.hasFocus()) &&
              activeJob(jobState(before.row)) &&
              (st === 'complete' || st === 'completed' || st === 'succeeded' || st === 'finished' || st === 'done')
            ) {
              notify((j.kind === 'portrait' ? '立绘' : '图标') + '已生成')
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
              ? 2000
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
  }, [caps, settings.notifications, notify])
  const freshPortraits = restorePortraitView && page === '03' && project?.id
    ? jobs.filter(j => j.kind === 'portrait' && j.row.studio?.project === project.id && j.row.studio.side === side &&
        recovery.portraits[j.row.request_key])
      .sort((a, b) => Number(b.row.created) - Number(a.row.created))
    : []
  const newest = freshPortraits[0]
  const splitId = newest?.row.studio?.split
  const recoveredSection = splitId ? recovery.selectedSections?.[splitId] ?? newest.row.studio.primarySection : undefined
  const restoringPortrait = (splitId
    ? freshPortraits.find(j => j.row.studio.split === splitId && j.row.studio.section === recoveredSection) ?? newest
    : newest)?.id ?? null
  return {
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
    toast,
    notify,
    jobs,
    trackJob,
    submitStudioSplit,
    rememberPortraitSection,
    restoringPortrait,
    clearQueue,
    queueJobs,
    removeJob,
    items,
    removedItems,
    addItem,
    removeItem,
    openEditor,
    libraryPicker,
    pickLibraryGroups,
    librarySavedRequest,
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
  }
}
const Context = createContext<ReturnType<typeof useAppState> | null>(null)
export function AppProvider({ children }: { children: ReactNode }) {
  const value = useAppState()
  return <Context.Provider value={value}>{children}</Context.Provider>
}
export function useApp() {
  const value = useContext(Context)
  if (!value) throw new Error('应用尚未初始化')
  return value
}
