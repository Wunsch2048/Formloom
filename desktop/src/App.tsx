import { version as appVersion } from '../package.json'
import { Check, TooltipLayer } from './controls'
import { Component, Fragment, Suspense, lazy, memo, useEffect, useLayoutEffect, useState, useRef, useCallback, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { listen } from '@tauri-apps/api/event'
import { invoke } from '@tauri-apps/api/core'
import { describeMarkStage } from './useMarkPlayback'
import { portraitDevice, stripLeadingPortraitNotice } from './computeCapabilities'
import { useApp, activeJob, contrastForegroundForColor, defaultPageForSettings, finishedJob, jobState, pageAvailable, persist, recall, surfaceReadableAccentColor } from './store'
import { api, saveHostTheme } from './api'
import { editorProjectsRemovedEvent } from './editorModel'
import { sideNames, type Data, type Page, type ThemeMode, type JobRef } from './types'
import { Seg, Icon, RailGlyph } from './ui'
import { staggerStyle } from './motion/MotionPrimitives'
import { StatusMark, LoadingIndicator, SwipeRow, type MicroStatus, type SwipeAction } from './motion/MicroPrimitives'
import { StudioTasks } from './studioTasks'
import { ResourceImage } from './sceneAssets'
import {
  consumePendingProjectsTab,
  deleteLiveryDocument,
  discardEphemeralLiveryDrafts,
  dispatchLivery3DTransfer,
  dispatchLiveryLibraryRefresh,
  LIVERY_LIBRARY_REFRESH_EVENT,
  listLiveryDocuments,
  PROJECTS_TAB_EVENT,
  type LiveryDocument,
  type ProjectsTab,
} from './livery3d/liveryApi'
import { Preferences } from './Settings'

const Garage = lazy(() => import('./Garage').then((m) => ({ default: m.Garage })))
const Artwork = lazy(() => import('./Artwork').then((m) => ({ default: m.Artwork })))
const Generation = lazy(() => import('./Studio').then((m) => ({ default: m.Generation })))
const Marks = lazy(() => import('./Marks').then((m) => ({ default: m.Marks })))
const MarkLibrary = lazy(() => import('./MarkLibrary').then((m) => ({ default: m.MarkLibrary })))
const Delivery = lazy(() => import('./Export').then((m) => ({ default: m.Delivery })))
const Editor = lazy(() => import('./Editor').then((m) => ({ default: m.Editor })))
const LiveryLibrary = lazy(() => import('./livery3d/LiveryLibrary').then((m) => ({ default: m.LiveryLibrary })))
const LiveryEditor3D = lazy(() => import('./livery3d/LiveryEditor3D').then((m) => ({ default: m.LiveryEditor3D })))
const GarageTelemetry = lazy(() => import('./GarageTelemetry').then((m) => ({ default: m.GarageTelemetry })))
import { markFailure } from './errorMessages'
import { formatUpgradeSummary, type UpdateInfo } from './Settings'
import { DiagnosticButton } from './DiagnosticButton'
import { recordDiagnostic } from './diagnostics'
import { useModalFocus } from './useModalFocus'
import { BootBackdrop } from './BootBackdrop'
import { HomeSilkCorner } from './HomeSilkCorner'
import { Onboarding } from './Onboarding'
import { QuickStartPopover } from './QuickStartPopover'
import { nextSplashQuote } from './splashQuotes'
import { fetchAiModelsStatus } from './aiModels'
import { RoboText, RoboUltraPill } from './RoboMaxBadge'
import wordmark from './design/wordmark.svg?raw'
import splashMark from './design/splash.svg?raw'
const pages: [Page, string][] = [
  ['01', '选车排雷'],
  ['02', '抠图配色'],
  ['03', '立绘生图'],
  ['04', '车标字标'],
  ['05', '导入游戏'],
  ['library', '贴图库'],
  ['06', '贴图编辑器'],
  ['liveries', '涂装库'],
  ['livery3d', '涂装编辑器'],
]
const pageTitles: Record<Page, string> = {
  '01': '选车排雷',
  '02': '抠图配色',
  '03': '立绘生图',
  '04': '车标字标',
  '05': '导入游戏',
  library: '贴图库',
  '06': '贴图编辑器',
  liveries: '涂装库',
  livery3d: '涂装编辑器',
  projects: '工程列表',
  telemetry: '车库仪表盘',
  settings: '设置',
}
const isTauriEnv = () => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window

class PageErrorBoundary extends Component<
  { pageId: Page; pageTitle: string; onGoSettings: () => void; children: ReactNode },
  { error: Error | null; retryKey: number }
> {
  state: { error: Error | null; retryKey: number } = { error: null, retryKey: 0 }

  static getDerivedStateFromError(error: Error) {
    return { error }
  }

  componentDidCatch(error: Error) {
    recordDiagnostic('window_error', error, { path: 'page/' + this.props.pageId })
  }

  retry = () => {
    this.setState((prev) => ({ error: null, retryKey: prev.retryKey + 1 }))
  }

  render() {
    if (this.state.error) {
      return (
        <div className="fl-page-error-wrap">
          <div className="panel fl-page-error-card" role="alert">
            <strong>「{this.props.pageTitle}」页面加载或渲染异常</strong>
            <p className="section-meta">
              其他已打开页面的未保存内容不受影响。你可以尝试重新加载此页，或先切到设置页排查环境与导出诊断包。
            </p>
            {this.state.error.message && (
              <code className="fl-page-error-detail">{this.state.error.message}</code>
            )}
            <div className="fl-diagnostic-actions">
              <button type="button" className="btn-primary" onClick={this.retry}>
                重试加载此页
              </button>
              {this.props.pageId !== 'settings' && (
                <button type="button" className="btn-secondary" onClick={this.props.onGoSettings}>
                  切到设置
                </button>
              )}
            </div>
          </div>
        </div>
      )
    }
    return <Fragment key={this.state.retryKey}>{this.props.children}</Fragment>
  }
}
const resolved = (mode: ThemeMode) =>
  mode === 'system'
    ? document.documentElement.dataset.hostTheme === 'dark' ||
      (!document.documentElement.dataset.hostTheme && matchMedia('(prefers-color-scheme: dark)').matches)
      ? 'dark'
      : 'light'
    : mode
function useTheme() {
  const { settings, setSettings } = useApp()
  const pos = useRef({ x: window.innerWidth / 2, y: 30 }),
    active = useRef<ViewTransition | null>(null),
    applySeq = useRef(0)
  const [tone, setTone] = useState(() => resolved(settings.theme))
  useEffect(() => {
    function pointer(e: PointerEvent) {
      pos.current = { x: e.clientX, y: e.clientY }
    }
    document.addEventListener('pointerdown', pointer, true)
    return () => document.removeEventListener('pointerdown', pointer, true)
  }, [])
  const apply = useCallback((mode: ThemeMode, animate: boolean) => {
    const seq = ++applySeq.current
    const next = resolved(mode),
      root = document.documentElement
    root.dataset.themeMode = mode
    if (!active.current && root.dataset.theme === next) {
      setTone(next)
      return
    }
    const update = () => {
      if (seq !== applySeq.current) return
      root.dataset.themeSwitching = '1'
      root.dataset.theme = next
      root.style.colorScheme = next
      setTone(next)
    }
    if (
      !animate ||
      !document.startViewTransition ||
      matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      active.current?.skipTransition()
      active.current = null
      update()
      delete root.dataset.themeSwitching
      return
    }
    active.current?.skipTransition()
    const t = document.startViewTransition(update)
    active.current = t
    const { x, y } = pos.current,
      r = Math.ceil(
        Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y)),
      )
    void t.ready
      .then(() =>
        root.animate(
          {
            clipPath: [
              'circle(0px at ' + x + 'px ' + y + 'px)',
              'circle(' + r + 'px at ' + x + 'px ' + y + 'px)',
            ],
          },
          {
            duration: 400,
            easing: 'ease-out',
            pseudoElement: '::view-transition-new(root)',
          },
        ),
      )
      .catch(() => {})
    void t.finished
      .finally(() => {
        if (active.current === t) {
          active.current = null
          delete root.dataset.themeSwitching
        }
      })
      .catch(() => {})
  }, [])
  const mounted = useRef(false)
  useEffect(() => {
    apply(settings.theme, mounted.current)
    mounted.current = true
    const media = matchMedia('(prefers-color-scheme: dark)')
    const sync = () => {
      delete document.documentElement.dataset.hostTheme
      if (settings.theme === 'system') apply('system', true)
    }
    media.addEventListener('change', sync)
    return () => media.removeEventListener('change', sync)
  }, [settings.theme, apply])
  return { tone, changeTheme: (theme: ThemeMode) => setSettings({ theme }) }
}
const SPLASH_MS = 2800
const SPLASH_FADE_MS = 520
const splashSvg = { __html: splashMark }
const SplashMark = memo(function SplashMark() {
  return <div className="splash-stage" dangerouslySetInnerHTML={splashSvg} />
})

function Splash({ tone, motion, manual, ready, done, error, retry, close, skip, passthrough }: {
  tone: 'dark' | 'light'
  motion: boolean
  manual?: boolean
  ready?: boolean
  done?: boolean
  error?: string
  retry?: () => void
  close?: () => void
  skip?: () => void
  passthrough?: boolean
}) {
  type StartupCheck = {
    kind: 'missing' | 'data' | 'occupied' | 'interrupted' | 'diagnostic'
    detail: string
    missing: string[]
    component_bytes: number
    cached: boolean
  }
  const [quote] = useState(() => nextSplashQuote())
  const [startupCheck, setStartupCheck] = useState<StartupCheck>()
  const [repairMessage, setRepairMessage] = useState('')
  const [repairBusy, setRepairBusy] = useState(false)
  const checkSequence = useRef(0)
  const [confirmDataReset, setConfirmDataReset] = useState(false)
  const copyWhitelistPaths = async () => {
    try {
      const info = await invoke<{ whitelist_text: string }>('host_environment_paths')
      if (!info?.whitelist_text) {
        setRepairMessage('未能读取程序或数据目录路径。')
        return
      }
      await navigator.clipboard.writeText(info.whitelist_text)
      setRepairMessage('已复制程序与数据目录路径，可粘贴添加到安全软件白名单后重试。')
    } catch {
      setRepairMessage('未能复制到剪贴板，请导出诊断包查看完整路径。')
    }
  }
  useEffect(() => {
    setStartupCheck(undefined)
    setRepairMessage('')
    setConfirmDataReset(false)
    const sequence = ++checkSequence.current
    if (!error || !isTauriEnv()) return
    let cancelled = false
    void invoke<StartupCheck>('check_startup_repair').then(result => {
      if (!cancelled && sequence === checkSequence.current) setStartupCheck(result)
    }).catch(() => { /* Keep the original error and manual retry available. */ })
    return () => { cancelled = true; checkSequence.current++ }
  }, [error])
  const isDataError = startupCheck ? startupCheck.kind === 'data' : [
    '已设置的数据目录不可用', '织形数据目录指向', '数据目录需要', '无法读取织形的数据目录设置',
    '无法检查织形的数据目录设置', '没有 LOCALAPPDATA', 'Windows 的 LOCALAPPDATA 路径无效',
  ].some(prefix => error?.includes(prefix))
  const resetDataLocation = async () => {
    checkSequence.current++
    setRepairBusy(true)
    setRepairMessage('正在恢复默认数据目录…')
    try {
      await invoke<string>('reset_data_location')
      setConfirmDataReset(false)
      setStartupCheck(undefined)
      setRepairMessage('')
      retry?.()
    } catch (failure) {
      setRepairMessage(String(failure))
    } finally {
      setRepairBusy(false)
    }
  }
  const inspectStartup = async () => {
    const sequence = ++checkSequence.current
    setRepairBusy(true)
    setRepairMessage('')
    try {
      const result = await invoke<StartupCheck>('check_startup_repair')
      if (sequence === checkSequence.current) setStartupCheck(result)
    } catch {
      setRepairMessage('未能完成检查。请导出诊断。')
    } finally {
      setRepairBusy(false)
    }
  }
  const repairRuntime = async () => {
    setRepairBusy(true)
    setRepairMessage('正在准备基础运行环境…')
    let stop: (() => void) | undefined
    try {
      stop = await listen<string>('formloom://runtime-repair', event => setRepairMessage(event.payload))
      await invoke('repair_runtime')
      retry?.()
    } catch (failure) {
      setRepairMessage(String(failure))
    } finally {
      stop?.()
      setRepairBusy(false)
    }
  }
  useEffect(() => {
    if (!manual || !close) return
    const timeout = window.setTimeout(close, SPLASH_MS)
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape' || e.key === ' ') { e.preventDefault(); close() } }
    window.addEventListener('keydown', key)
    return () => {
      window.clearTimeout(timeout)
      window.removeEventListener('keydown', key)
    }
  }, [manual, close])
  useEffect(() => {
    if (manual || !skip || done) return
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === ' ') {
        e.preventDefault()
        skip()
      }
    }
    const interact = () => {
      if (passthrough) skip()
    }
    window.addEventListener('keydown', key)
    if (passthrough) window.addEventListener('pointerdown', interact, { passive: true, capture: true })
    return () => {
      window.removeEventListener('keydown', key)
      if (passthrough) window.removeEventListener('pointerdown', interact, { capture: true })
    }
  }, [manual, skip, done, passthrough])
  const handleDismiss = manual ? close : skip
  return (
    <div className={'splash-overlay fl-splash-webgl is-' + tone + ' ' + (motion ? 'anim-play' : 'fl-splash-static') + (done ? ' done' : '') + (passthrough && !manual && !error ? ' is-passthrough' : '')}
      style={{ cursor: handleDismiss ? 'pointer' : 'default' }}
      role={manual ? 'dialog' : 'status'}
      aria-label={handleDismiss ? '织形启动动画，点击跳过' : '织形启动'}
      onClick={handleDismiss}>
      {!manual && (
        <div className="fl-splash-bar" data-tauri-drag-region onClick={(e) => e.stopPropagation()}>
          <div className="fl-splash-win-controls">
            <button
              type="button"
              className="fl-win-btn"
              aria-label="最小化"
              onClick={() => { if (isTauriEnv()) void getCurrentWindow().minimize().catch(() => {}) }}
            >
              <svg viewBox="0 0 12 12" width="12" height="12" stroke="currentColor" strokeWidth="1.35" aria-hidden="true">
                <line x1="2" y1="6" x2="10" y2="6" />
              </svg>
            </button>
            <button
              type="button"
              className="fl-win-btn is-close"
              aria-label="退出织形"
              onClick={() => { if (isTauriEnv()) void getCurrentWindow().close().catch(() => {}) }}
            >
              <svg viewBox="0 0 12 12" width="12" height="12" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" aria-hidden="true">
                <line x1="2.5" y1="2.5" x2="9.5" y2="9.5" />
                <line x1="9.5" y1="2.5" x2="2.5" y2="9.5" />
              </svg>
            </button>
          </div>
        </div>
      )}
      <div className="splash-emblem"><img src="/formloom.webp" alt="" /></div>
      <SplashMark />
      <div className={'splash-foot' + (ready || manual ? ' is-ready' : error ? ' is-error' : ' is-booting')}>
        <span className="splash-pulse-dot" />
        <RoboText text={`V${appVersion}`} height={10} accent style={{ opacity: 0.92 }} />
        <span aria-hidden="true" style={{ opacity: 0.35 }}>//</span>
        <span>
          {manual
            ? '点击返回'
            : error
              ? '本机引擎未就绪'
              : ready
                ? '引擎已就绪 · 点击跳过'
                : '正在唤醒本机引擎…'}
        </span>
      </div>
      {!error && quote.text && (
        <figure className="fl-splash-quote">
          <blockquote>{quote.text}</blockquote>
          {quote.author && <figcaption>—— {quote.author}</figcaption>}
        </figure>
      )}
      {error && (
        <div className="fl-splash-status" role="alert" onClick={(e) => e.stopPropagation()}>
          <span>{repairMessage || startupCheck?.detail || error}</span>
          {startupCheck?.kind === 'missing' && <div className="fl-muted">
            {startupCheck.missing.join('、')} · 官方基础包 {(startupCheck.component_bytes / (1024 * 1024)).toFixed(1)} MiB
            {startupCheck.cached ? ' · 先校验现有缓存' : ' · 确认后下载'}
          </div>}
          {isDataError && isTauriEnv() && confirmDataReset && (
            <div className="fl-splash-confirm-box" role="group" aria-label="确认恢复默认数据目录">
              <div className="fl-muted">若原磁盘只是暂时拔出，请先插回磁盘再点「重新连接」。恢复默认目录仅清除失效路径指向，不会删除原磁盘上的任何文件；确定切回默认数据目录并重新启动吗？</div>
              <div className="fl-diagnostic-actions">
                <button type="button" className="btn-secondary" disabled={repairBusy} onClick={() => setConfirmDataReset(false)}>取消</button>
                <button type="button" className="btn-primary" disabled={repairBusy} onClick={() => void resetDataLocation()}>确认恢复默认并重连</button>
              </div>
            </div>
          )}
          <div className="fl-diagnostic-actions">
            {startupCheck?.kind === 'missing' ? <button type="button" className="btn-primary"
              disabled={repairBusy} onClick={() => void repairRuntime()}>确认补装</button>
              : startupCheck?.kind === 'interrupted' ? <button type="button" className="btn-primary"
                onClick={() => void invoke('open_recovery_release').catch(failure => setRepairMessage(String(failure)))}>打开官方修复入口</button>
              : isDataError && isTauriEnv() ? (!confirmDataReset && <button type="button" className="btn-primary"
                disabled={repairBusy} onClick={() => setConfirmDataReset(true)}>恢复默认数据目录</button>)
              : isTauriEnv() && <button type="button" className="btn-primary"
                disabled={repairBusy} onClick={() => void inspectStartup()}>检查并修复</button>}
            <button type="button" className="btn-secondary" disabled={repairBusy} onClick={retry}>重新连接</button>
            {isTauriEnv() && (
              <button type="button" className="btn-secondary" disabled={repairBusy} onClick={() => void copyWhitelistPaths()}>
                复制白名单路径
              </button>
            )}
            <DiagnosticButton page="startup" />
            <button
              type="button"
              className="btn-secondary fl-menu-danger"
              onClick={() => { if (isTauriEnv()) void getCurrentWindow().close().catch(() => {}) }}
            >
              退出织形
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
const projSides: [string, string][] = [
  ['left', '左'],
  ['right', '右'],
  ['top_rear', '顶'],
  ['front', '前'],
  ['rear', '后'],
]

function formatRelTime(ts?: number): string {
  if (!ts) return ''
  const diff = Math.max(0, Math.floor(Date.now() / 1000 - ts))
  if (diff < 60) return '刚刚'
  if (diff < 3600) return Math.floor(diff / 60) + ' 分钟前'
  if (diff < 86400) return Math.floor(diff / 3600) + ' 小时前'
  if (diff < 172800) return '昨天'
  const d = new Date(ts * 1000)
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function ProjectNameField({ value, disabled, change, label = '工程名称' }: {
  value: string; disabled: boolean; change: (value: string) => void; label?: string
}) {
  return (
    <label style={{ display: 'grid', gap: 6, width: '100%' }}>
      <span className="section-meta">{label}</span>
      <input className="text-input" value={value} disabled={disabled} maxLength={100}
        onChange={(event) => change(event.target.value)} />
    </label>
  )
}

function Projects({ resume }: { resume: () => void }) {
  const { page, project, settings, openProject, setProject, notify, go, openEditor, projectSwitchStatus, discardCurrentWorkspace,
    saveWorkspace, createProject, editorWorkspace, saveEditor, discardStandaloneEditor } = useApp(),
    [projTab, setProjTab] = useState<'projects' | 'liveries' | 'stickers'>('projects'),
    [liveryDrafts, setLiveryDrafts] = useState<LiveryDocument[] | null>(null),
    [stickerDrafts, setStickerDrafts] = useState<Data[] | null>(null),
    [rows, setRows] = useState<Data[] | null>(null),
    [err, error] = useState(''),
    [reloadSeq, setReloadSeq] = useState(0),
    [opening, setOpening] = useState(false),
    [query, setQuery] = useState(''),
    [filter, setFilter] = useState<'all' | 'vehicle' | 'standalone'>('all'),
    [menu, setMenu] = useState<{ x: number; y: number; row: Data; anchor?: HTMLButtonElement } | null>(null),
    [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null),
    [confirmDel, setConfirmDel] = useState<Data[] | null>(null),
    [confirmDraftDel, setConfirmDraftDel] = useState<
      | { kind: 'livery'; id: string; revision: number; label: string }
      | { kind: 'sticker'; id: string; label: string }
      | null
    >(null),
    [deletingDraft, setDeletingDraft] = useState(false),
    [batch, setBatch] = useState(false),
    [selected, setSelected] = useState<Set<string>>(new Set()),
    [deleting, setDeleting] = useState(false),
    [change, setChange] = useState<{ target: Data | null; source: Data | null; revision: number;
      editor?: NonNullable<typeof editorWorkspace>; name: string; editorName?: string; projectDirty: boolean } | null>(null),
    [busyId, setBusyId] = useState('')

  useEffect(() => {
    if (page !== 'projects') return
    let live = true
    error('')
    void api<Data[]>('/projects' + (project?.id ? '?current=' + encodeURIComponent(project.id) : ''))
      .then((p) => {
        if (live) {
          error('')
          setRows(p)
        }
      })
      .catch((e) => {
        if (live) error(String(e))
      })
    return () => {
      live = false
    }
  }, [page, project?.id, reloadSeq])

  // Consume cross-page tab jump intent (e.g. from LiveryLibrary / MarkLibrary "未发布草稿 →")
  useEffect(() => {
    const onTab = (e: Event) => {
      const next = consumePendingProjectsTab() || (e as CustomEvent<ProjectsTab>).detail
      if (next) setProjTab(next)
    }
    window.addEventListener(PROJECTS_TAB_EVENT, onTab)
    return () => window.removeEventListener(PROJECTS_TAB_EVENT, onTab)
  }, [])

  useEffect(() => {
    if (page !== 'projects') return
    const pending = consumePendingProjectsTab()
    if (pending) setProjTab(pending)
  }, [page])

  useEffect(() => {
    const onRefresh = () => {
      if (page === 'projects') setReloadSeq((s) => s + 1)
    }
    window.addEventListener(LIVERY_LIBRARY_REFRESH_EVENT, onRefresh)
    return () => window.removeEventListener(LIVERY_LIBRARY_REFRESH_EVENT, onRefresh)
  }, [page])

  // Load 3D livery drafts & 2D sticker drafts when opening Projects workspace
  useEffect(() => {
    if (page !== 'projects') return
    let live = true
    void listLiveryDocuments()
      .then((res) => {
        if (live) setLiveryDrafts(res.documents || [])
      })
      .catch(() => {
        if (live) setLiveryDrafts([])
      })
    void api<{ items?: Data[] }>('/editor/documents?limit=100')
      .then((res) => {
        if (live) setStickerDrafts(res.items || [])
      })
      .catch(() => {
        if (live) setStickerDrafts([])
      })
    return () => {
      live = false
    }
  }, [page, reloadSeq])

  const dialog = useRef<HTMLElement>(null)
  const deleteDialog = useRef<HTMLDivElement>(null)
  const draftDeleteDialog = useRef<HTMLDivElement>(null)
  const switchDialog = useRef<HTMLDivElement>(null)
  const menuBox = useRef<HTMLDivElement>(null)
  useModalFocus(deleteDialog, page === 'projects' && !!confirmDel, () => { if (!deleting) setConfirmDel(null) })
  useModalFocus(draftDeleteDialog, page === 'projects' && !!confirmDraftDel, () => { if (!deletingDraft) setConfirmDraftDel(null) })
  useModalFocus(switchDialog, page === 'projects' && !!change, () => { if (!opening) setChange(null) })
  useEffect(() => {
    if (page !== 'projects') {
      setMenu(null)
      setChange(null)
      setConfirmDel(null)
      setConfirmDraftDel(null)
      setBatch(false)
      setSelected(new Set())
    }
  }, [page])

  useLayoutEffect(() => {
    const container = dialog.current
    const popup = menuBox.current
    if (!menu || !container || !popup) return
    const place = () => {
      const frame = container.getBoundingClientRect()
      const anchor = menu.anchor?.getBoundingClientRect()
      const left = frame.left + container.clientLeft
      const top = frame.top + container.clientTop
      const gap = 8
      const right = container.clientWidth - popup.offsetWidth - gap
      const bottom = container.clientHeight - popup.offsetHeight - gap
      const x = anchor ? anchor.right - left - popup.offsetWidth : menu.x - left
      const below = anchor ? anchor.bottom - top + gap : menu.y - top
      const y = anchor && below > bottom ? anchor.top - top - popup.offsetHeight - gap : below
      popup.style.left = Math.max(gap, Math.min(x, right)) + 'px'
      popup.style.top = Math.max(gap, Math.min(y, bottom)) + 'px'
    }
    place()
    window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
  }, [menu])

  useEffect(() => {
    if (!menu) return
    const dismiss = (e: PointerEvent) => {
      if (e.target instanceof Node && !menuBox.current?.contains(e.target) && !menu.anchor?.contains(e.target)) setMenu(null)
    }
    window.addEventListener('pointerdown', dismiss)
    return () => window.removeEventListener('pointerdown', dismiss)
  }, [menu])

  const needle = query.trim().toLowerCase()
  const filtered = (rows || []).map((row) =>
    project && project.id === row.id && project.revision >= row.revision
      ? { ...row, name: project.name, revision: project.revision, updated: project.updated }
      : row,
  ).filter((p) => {
    const isVeh = Boolean(p.vehicle?.ordinal)
    if (filter === 'vehicle' && !isVeh) return false
    if (filter === 'standalone' && isVeh) return false
    if (!needle) return true
    const text = `${p.name || ''} ${p.vehicle?.model || ''} ${p.vehicle?.short_en || ''}`.toLowerCase()
    return text.includes(needle)
  })

  const filteredLiveries = (liveryDrafts || []).filter((d) => {
    if (!needle) return true
    const text = `${d.name || ''} ${d.vehicle?.display_name || ''} ${d.vehicle?.ordinal || ''}`.toLowerCase()
    return text.includes(needle)
  })

  const filteredStickers = (stickerDrafts || []).filter((d) => {
    if (!needle) return true
    const text = `${d.name || ''} ${d.source_kind || ''} ${d.id || ''}`.toLowerCase()
    return text.includes(needle)
  })

  const openMenu = (e: React.MouseEvent, row: Data) => {
    e.preventDefault()
    e.stopPropagation()
    const anchor = e.currentTarget instanceof HTMLButtonElement ? e.currentTarget : undefined
    const position = { row, x: e.clientX, y: e.clientY, anchor }
    setMenu((previous) => anchor && previous?.anchor === anchor ? null : position)
  }

  const loadTarget = async (target: Data | null) => {
    if (target) await openProject(target.id)
    else await createProject({ name: '二维立绘', ordinal: 0, source: 'standalone' })
    setChange(null)
    if (!go(settings.simpleMode ? '03' : '02')) {
      if (!go('03')) {
        if (!go('02')) {
          if (!go('01')) go(defaultPageForSettings(settings))
        }
      }
    }
  }
  const confirmTargetExists = async (target: Data | null) => {
    if (target) await api('/projects/' + encodeURIComponent(target.id))
  }
  const requestTarget = async (target: Data | null) => {
    if (opening) return
    if (target && target.id === project?.id) {
      resume()
      return
    }
    if ((window as Data).__FORMLOOM_ARTWORK_DIRTY__) {
      notify('请先到「抠图配色」应用或清空修改，再切换工程')
      return
    }
    setOpening(true)
    try {
      await confirmTargetExists(target)
      const editor = editorWorkspace?.dirty && (!editorWorkspace.project || editorWorkspace.project === project?.id)
        ? editorWorkspace : undefined
      const status = project ? await projectSwitchStatus(project.id) : null
      const projectDirty = !!project && (!!status?.dirty || (!!editor?.project && editor.project === project.id))
      if (projectDirty || editor) {
        setChange({ target, source: project, revision: status?.revision ?? 0, editor,
          name: project?.name || '', editorName: editor && !editor.project ? editor.name || '未命名贴图' : undefined,
          projectDirty })
        return
      }
      await loadTarget(target)
    } catch (error) {
      notify(String(error))
    } finally {
      setOpening(false)
    }
  }
  const finishSwitch = async (save: boolean) => {
    if (!change || opening) return
    setOpening(true)
    try {
      await confirmTargetExists(change.target)
      if (change.projectDirty && (!project || project.id !== change.source?.id || project.revision !== change.revision))
        throw Error('当前工程已更新，请取消并重新核对')
      if (change.editor && (editorWorkspace?.id !== change.editor.id || editorWorkspace.revision !== change.editor.revision))
        throw Error('编辑文档已更新，请取消并重新核对')
      if (change.projectDirty && change.source) {
        if (save) await saveWorkspace({ id: change.source.id, revision: change.revision, name: change.name },
          !!change.editor, change.editorName)
        else await discardCurrentWorkspace(change.source.id, change.revision, change.editor)
      } else if (change.editor) {
        if (save && !await saveEditor({ name: change.editorName })) throw Error('编辑文档尚未打开')
        if (!save) await discardStandaloneEditor(change.editor)
      }
      await loadTarget(change.target)
    } catch (error) {
      notify(String(error))
    } finally {
      setOpening(false)
    }
  }

  const submitRename = async () => {
    if (!renaming) return
    const clean = renaming.name.trim()
    if (!clean) {
      setRenaming(null)
      return
    }
    setBusyId(renaming.id)
    try {
      const updated = await api<Data>('/projects/' + renaming.id + '/rename', { name: clean })
      setRows((prev) =>
        prev?.map((r) => (r.id === renaming.id ? { ...r, name: updated.name, revision: updated.revision, updated: updated.updated } : r)) || null,
      )
      if (project?.id === renaming.id) setProject(updated)
      notify('已重命名为「' + updated.name + '」')
      setRenaming(null)
    } catch (e) {
      notify('重命名失败 · ' + String(e))
    } finally {
      setBusyId('')
    }
  }

  const titleOf = (row: Data) => row.name || row.vehicle?.model || row.id.slice(0, 6)
  const toggleSelected = (id: string) => {
    if (id === project?.id || deleting) return
    setSelected((before) => {
      const after = new Set(before)
      if (after.has(id)) after.delete(id)
      else after.add(id)
      return after
    })
  }
  const executeDraftDelete = async () => {
    if (!confirmDraftDel || deletingDraft) return
    setDeletingDraft(true)
    try {
      if (confirmDraftDel.kind === 'livery') {
        await deleteLiveryDocument(confirmDraftDel.id, confirmDraftDel.revision)
        setLiveryDrafts((prev) => prev?.filter((x) => x.id !== confirmDraftDel.id) ?? null)
        dispatchLiveryLibraryRefresh()
        notify(`已删除整车涂装草稿「${confirmDraftDel.label}」`)
      } else {
        await api('/editor/documents/' + encodeURIComponent(confirmDraftDel.id) + '/delete', {})
        setStickerDrafts((prev) => prev?.filter((x) => x.id !== confirmDraftDel.id) ?? null)
        notify(`已删除贴图草稿「${confirmDraftDel.label}」`)
      }
      setConfirmDraftDel(null)
    } catch (err) {
      notify(String(err))
    } finally {
      setDeletingDraft(false)
    }
  }
  const executeDelete = async () => {
    if (!confirmDel || deleting) return
    setDeleting(true)
    const deleted = new Set<string>()
    const failed: string[] = []
    let cleanup = false
    for (const target of confirmDel) {
      try {
        if (target.id === project?.id) throw Error('当前工程受保护')
        const result = await api('/projects/' + target.id + '/delete', {})
        deleted.add(target.id)
        cleanup ||= !!result.cleanup_pending
      } catch (error) {
        failed.push(titleOf(target) + '：' + String(error))
      }
    }
    if (deleted.size) window.dispatchEvent(new CustomEvent(editorProjectsRemovedEvent, { detail: deleted }))
    setRows((previous) => previous?.filter((row) => !deleted.has(row.id)) ?? null)
    setSelected((previous) => new Set([...previous].filter((id) => !deleted.has(id))))
    setConfirmDel(null)
    setDeleting(false)
    notify('已删除 ' + deleted.size + ' 份工程'
      + (cleanup ? '，占用中的文件将在下次启动时继续清理' : '')
      + (failed.length ? '，' + failed.length + ' 份未删除 · ' + failed.join('；') : ''))
  }

  const projScrollRef = useRef<HTMLDivElement>(null)
  const projRowHeightRef = useRef(214)
  const [projViewport, setProjViewport] = useState({ width: 960, height: 640, scrollTop: 0 })
  useEffect(() => {
    const el = projScrollRef.current
    if (!el || page !== 'projects') return
    const sync = () => {
      setProjViewport((prev) => {
        const w = el.clientWidth || prev.width
        const h = el.clientHeight || prev.height
        const st = el.scrollTop
        return prev.width === w && prev.height === h && prev.scrollTop === st
          ? prev
          : { width: w, height: h, scrollTop: st }
      })
    }
    sync()
    const ro = new ResizeObserver(sync)
    ro.observe(el)
    return () => ro.disconnect()
  }, [page, rows !== null])
  useEffect(() => {
    if (projScrollRef.current) projScrollRef.current.scrollTop = 0
    setProjViewport((prev) => (prev.scrollTop === 0 ? prev : { ...prev, scrollTop: 0 }))
  }, [query, filter])
  const projGap = 10
  const projCols = Math.max(1, Math.floor((projViewport.width + projGap) / (188 + projGap)))
  const projRowStride = projRowHeightRef.current + projGap
  const projTotalRows = Math.ceil(filtered.length / projCols)
  const projStartRow = Math.max(0, Math.floor(projViewport.scrollTop / projRowStride) - 2)
  const projEndRow = Math.min(
    projTotalRows,
    Math.ceil((projViewport.scrollTop + projViewport.height) / projRowStride) + 2,
  )
  const visibleProjects = filtered.slice(projStartRow * projCols, projEndRow * projCols)
  const projTopPad = projStartRow * projRowStride
  const projBottomPad = Math.max(0, (projTotalRows - projEndRow) * projRowStride)

  return (
    <section
      ref={dialog}
      className="panel fl-project-browser fl-project-workspace"
      aria-label="工程列表"
    >
      <div className="fl-proj-head">
        <div className="section-head">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <span className="section-title">工程与草稿</span>
            <Seg<'projects' | 'liveries' | 'stickers'>
              label="工程分类页签"
              value={projTab}
              onChange={(v) => {
                setProjTab(v)
                setMenu(null)
                setBatch(false)
                setSelected(new Set())
              }}
              options={[
                { value: 'projects', label: `痛车工程${rows ? ` (${rows.length})` : ''}` },
                { value: 'liveries', label: `整车涂装草稿${liveryDrafts ? ` (${liveryDrafts.length})` : ''}` },
                { value: 'stickers', label: `贴图草稿${stickerDrafts ? ` (${stickerDrafts.length})` : ''}` },
              ]}
            />
            {projTab === 'projects' && rows && (
              <span className="section-meta dot-num">{filtered.length} / {rows.length} 份</span>
            )}
            {projTab === 'liveries' && liveryDrafts && (
              <span className="section-meta dot-num">{filteredLiveries.length} / {liveryDrafts.length} 套</span>
            )}
            {projTab === 'stickers' && stickerDrafts && (
              <span className="section-meta dot-num">{filteredStickers.length} / {stickerDrafts.length} 组</span>
            )}
          </div>
        </div>
        <div className="fl-proj-toolbar">
          <input
            className="text-input"
            placeholder={
              projTab === 'liveries'
                ? '搜索整车涂装名或车型…'
                : projTab === 'stickers'
                  ? '搜索贴图草稿名…'
                  : '搜索工程名或车型…'
            }
            aria-label="搜索工程与草稿"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {projTab === 'projects' ? (
            <>
              <Seg
                value={filter}
                onChange={setFilter}
                options={[
                  { value: 'all', label: '全部' },
                  { value: 'vehicle', label: '3D 车壳' },
                  { value: 'standalone', label: '二维立绘' },
                ]}
              />
              <button
                type="button"
                className="btn-secondary"
                disabled={!rows || opening || batch}
                onClick={() => void requestTarget(null)}
              >
                + 新建二维工程
              </button>
              {!batch && (() => {
                const emptyRows = (rows ?? []).filter(
                  (row) => row.id !== project?.id && !row.asset_count && !row.adopted_count && !row.mark_count,
                )
                if (!emptyRows.length) return null
                return (
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={deleting}
                    data-tooltip="一键清理没有导入任何图片的空历史工程"
                    onClick={() => { setMenu(null); setConfirmDel(emptyRows) }}
                  >
                    清理空工程（{emptyRows.length}）
                  </button>
                )
              })()}
              <button type="button" className="btn-secondary" disabled={!rows || deleting}
                onClick={() => { setMenu(null); setSelected(new Set()); setBatch(!batch) }}>
                {batch ? '退出选择' : '批量删除'}
              </button>
              {batch && (() => {
                const selectableIds = filtered.filter((row) => row.id !== project?.id).map((row) => row.id)
                const allSelected = selectableIds.length > 0 && selectableIds.every((id) => selected.has(id))
                return (
                  <>
                    <button
                      type="button"
                      className="btn-secondary"
                      disabled={!selectableIds.length || deleting}
                      onClick={() => setSelected(allSelected ? new Set() : new Set(selectableIds))}
                    >
                      {allSelected ? '取消全选' : '全选'}
                    </button>
                    <button
                      type="button"
                      className="btn-secondary"
                      disabled={!selectableIds.length || deleting}
                      onClick={() =>
                        setSelected(new Set(selectableIds.filter((id) => !selected.has(id))))
                      }
                    >
                      反选
                    </button>
                    <button type="button" className="btn-secondary fl-menu-danger" disabled={!selected.size || deleting}
                      onClick={() => setConfirmDel(rows?.filter((row) => selected.has(row.id) && row.id !== project?.id) ?? [])}>
                      删除所选（{selected.size}）
                    </button>
                  </>
                )
              })()}
            </>
          ) : projTab === 'liveries' ? (
            <>
              {pageAvailable('liveries', settings) && (
                <button type="button" className="btn-secondary" onClick={() => go('liveries')}>
                  前往涂装库
                </button>
              )}
              {pageAvailable('livery3d', settings) && (
                <button type="button" className="btn-primary" onClick={() => go('livery3d')}>
                  + 打开涂装编辑器
                </button>
              )}
            </>
          ) : (
            <>
              {pageAvailable('library', settings) && (
                <button type="button" className="btn-secondary" onClick={() => go('library')}>
                  前往贴图库
                </button>
              )}
              {pageAvailable('06', settings) && (
                <button type="button" className="btn-primary" onClick={() => openEditor({ kind: 'blank' })}>
                  + 新建空白贴图
                </button>
              )}
            </>
          )}
        </div>
      </div>

      <div
        ref={projScrollRef}
        className="fl-proj-scroll"
        onScroll={(e) => {
          setMenu(null)
          const st = e.currentTarget.scrollTop
          setProjViewport((prev) => (prev.scrollTop === st ? prev : { ...prev, scrollTop: st }))
        }}
      >
        {projTab === 'liveries' ? (
          !liveryDrafts ? (
            <div className="fl-empty"><LoadingIndicator label="读取整车涂装草稿中…" size={16} showBar /></div>
          ) : filteredLiveries.length === 0 ? (
            <div className="fl-empty">
              {liveryDrafts.length === 0
                ? '暂无本地 3D 整车涂装草稿，可在「涂装库」打开游戏涂装或进入「涂装编辑器」新建'
                : '没有匹配的整车涂装草稿'}
            </div>
          ) : (
            <div
              className="fl-proj-grid"
              style={{ gridTemplateColumns: `repeat(${projCols}, minmax(0, 1fr))` }}
            >
              {filteredLiveries.map((doc) => (
                <div
                  key={doc.id}
                  className="fl-proj-card"
                  role="button"
                  tabIndex={0}
                  onClick={() => {
                    if (!pageAvailable('livery3d', settings)) {
                      notify('当前工作区模式未开启「涂装编辑器」，请在「设置」中开启后再打开草稿')
                      return
                    }
                    dispatchLivery3DTransfer({ kind: 'open_document', documentId: doc.id })
                    go('livery3d')
                  }}
                  onKeyDown={(e) => {
                    if (e.target === e.currentTarget && e.key === 'Enter') {
                      if (!pageAvailable('livery3d', settings)) {
                        notify('当前工作区模式未开启「涂装编辑器」，请在「设置」中开启后再打开草稿')
                        return
                      }
                      dispatchLivery3DTransfer({ kind: 'open_document', documentId: doc.id })
                      go('livery3d')
                    }
                  }}
                >
                  <div className={`fl-proj-thumb ${doc.thumb_url ? 'is-snapshot' : 'is-stock'}`}>
                    {doc.thumb_url ? (
                      <ResourceImage
                        path={doc.thumb_url}
                        version={`r${doc.revision}`}
                        alt={doc.name || doc.vehicle?.display_name || '整车涂装'}
                      />
                    ) : doc.vehicle?.ordinal && doc.vehicle.ordinal > 0 ? (
                      <ResourceImage
                        path={'/vehicles/' + doc.vehicle.ordinal + '/thumbnail'}
                        alt={doc.vehicle.display_name || doc.name || '整车涂装'}
                      />
                    ) : (
                      <span className="fl-proj-placeholder" aria-hidden="true">
                        <Icon name="image" size={24} />
                      </span>
                    )}
                    {doc.source_livery_slot && (
                      <span className="badge ok" style={{ position: 'absolute', top: 8, right: 8 }}>已绑游戏槽</span>
                    )}
                  </div>
                  <div className="fl-proj-card-body">
                    <div className="fl-proj-card-head">
                      <strong className="fl-proj-name" data-tooltip={doc.name || '未命名整车涂装'}>{doc.name || '未命名整车涂装'}</strong>
                    </div>
                    <div className="fl-proj-card-meta">
                      <span
                        className="section-meta dot-num"
                        data-tooltip={[
                          doc.vehicle?.display_name || '整车涂装',
                          `${doc.total_layers ?? 0} 层`,
                          formatRelTime(typeof doc.updated_at === 'number' ? doc.updated_at : undefined),
                        ].filter(Boolean).join(' · ')}
                      >
                        {[
                          doc.vehicle?.display_name || '整车涂装',
                          `${doc.total_layers ?? 0} 层`,
                          formatRelTime(typeof doc.updated_at === 'number' ? doc.updated_at : undefined),
                        ].filter(Boolean).join(' · ')}
                      </span>
                      <button
                        type="button"
                        className="btn-secondary btn-compact"
                        onClick={(e) => {
                          e.stopPropagation()
                          const label = doc.name || '未命名整车涂装'
                          setConfirmDraftDel({ kind: 'livery', id: doc.id, revision: doc.revision, label })
                        }}
                      >
                        删除
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )
        ) : projTab === 'stickers' ? (
          !stickerDrafts ? (
            <div className="fl-empty"><LoadingIndicator label="读取贴图草稿中…" size={16} showBar /></div>
          ) : filteredStickers.length === 0 ? (
            <div className="fl-empty">
              {stickerDrafts.length === 0
                ? '暂无已保存的 2D 贴图草稿，可在「贴图编辑器」创作或精修贴图后保存'
                : '没有匹配的贴图草稿'}
            </div>
          ) : (
            <div
              className="fl-proj-grid"
              style={{ gridTemplateColumns: `repeat(${projCols}, minmax(0, 1fr))` }}
            >
              {filteredStickers.map((doc) => {
                const title = String(doc.name || doc.source_name || `贴图草稿 ${String(doc.id).slice(0, 6)}`)
                return (
                  <div
                    key={doc.id}
                    className="fl-proj-card"
                    role="button"
                    tabIndex={0}
                    onClick={() => openEditor({ document: doc.id })}
                    onKeyDown={(e) => {
                      if (e.target === e.currentTarget && e.key === 'Enter') openEditor({ document: doc.id })
                    }}
                  >
                    <div className="fl-proj-thumb is-sticker">
                      <ResourceImage
                        path={'/editor/documents/' + encodeURIComponent(doc.id) + '/thumbnail'}
                        version={'r' + (doc.revision ?? 0)}
                        alt={title}
                      />
                    </div>
                    <div className="fl-proj-card-body">
                      <div className="fl-proj-card-head">
                        <strong className="fl-proj-name" data-tooltip={title}>{title}</strong>
                      </div>
                      <div className="fl-proj-card-meta">
                        <span className="section-meta dot-num">
                          {typeof doc.layer_count === 'number' ? `${doc.layer_count} 层` : '贴图草稿'}
                          {doc.updated_at ? ` · ${formatRelTime(doc.updated_at)}` : ''}
                        </span>
                        <button
                          type="button"
                          className="btn-secondary btn-compact"
                          onClick={(e) => {
                            e.stopPropagation()
                            if (editorWorkspace?.id === doc.id) {
                              notify('当前正在编辑此草稿，请先切换或关闭后再删除')
                              return
                            }
                            setConfirmDraftDel({ kind: 'sticker', id: doc.id, label: title })
                          }}
                        >
                          删除
                        </button>
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          )
        ) : err ? (
          <div className="fl-empty">
            <div style={{ display: 'grid', justifyItems: 'center', gap: 10 }}>
              <span>{err}</span>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => {
                  error('')
                  setRows(null)
                  setReloadSeq((n) => n + 1)
                }}
              >
                重试
              </button>
            </div>
          </div>
        ) : !rows ? (
          <div className="fl-empty"><LoadingIndicator label="读取工程列表中…" size={16} showBar /></div>
        ) : filtered.length === 0 ? (
          <div className="fl-empty">{rows.length === 0 ? '暂无已保存工程，可点击右上角新建二维工程或在选车排雷绑定车型' : '没有匹配的工程'}</div>
        ) : (
          <div
            className="fl-proj-grid"
            style={{
              paddingTop: projTopPad,
              paddingBottom: projBottomPad,
              gridTemplateColumns: `repeat(${projCols}, minmax(0, 1fr))`,
            }}
          >
            {visibleProjects.map((p, visibleIdx) => {
              const isCurrent = p.id === project?.id
              const isVeh = Boolean(p.vehicle?.ordinal)
              const title = p.name || p.vehicle?.model || '未命名工程'
              const summary: Record<string, string> = p.faces_summary || {}
              return (
                <div
                  key={p.id}
                  ref={visibleIdx === 0 ? (node) => {
                    if (node && node.offsetHeight >= 140) {
                      projRowHeightRef.current = node.offsetHeight
                    }
                  } : undefined}
                  className={'fl-proj-card' + (isCurrent ? ' is-current' : '') + (selected.has(p.id) ? ' is-picked' : '')}
                  role="button"
                  tabIndex={0}
                  onClick={() => {
                    if (renaming?.id === p.id || busyId === p.id) return
                    if (batch) toggleSelected(p.id)
                    else void requestTarget(p)
                  }}
                  onKeyDown={(e) => {
                    if (e.target === e.currentTarget && e.key === 'Enter' && renaming?.id !== p.id) {
                      if (batch) toggleSelected(p.id)
                      else void requestTarget(p)
                    }
                  }}
                  onContextMenu={(e) => openMenu(e, p)}
                >
                  <div className="fl-proj-cover">
                    {p.cover_url ? (
                      <ResourceImage path={p.cover_url} />
                    ) : (
                      <span className="fl-proj-placeholder" aria-hidden="true">
                        <Icon name="image" size={24} />
                      </span>
                    )}
                    {isCurrent && (
                      <span className="fl-proj-current-pill">
                        <i aria-hidden="true" />
                        当前
                      </span>
                    )}
                    {batch ? <span className="fl-proj-select" onClick={(e) => e.stopPropagation()}><Check
                      aria-label={'选择 ' + title}
                      disabled={isCurrent || deleting}
                      checked={selected.has(p.id)}
                      onChange={() => toggleSelected(p.id)}
                    /></span> : <button
                      type="button"
                      className="fl-proj-more"
                      aria-label="工程操作"
                      aria-expanded={menu?.row.id === p.id}
                      onClick={(e) => openMenu(e, p)}
                      onKeyDown={(e) => { if (e.key === 'Enter') e.stopPropagation() }}
                    >
                      ⋯
                    </button>}
                  </div>

                  <div className="fl-proj-body">
                    {renaming && renaming.id === p.id ? (
                      <form
                        className="fl-proj-rename"
                        onClick={(e) => e.stopPropagation()}
                        onSubmit={(e) => {
                          e.preventDefault()
                          void submitRename()
                        }}
                      >
                        <input
                          className="text-input"
                          autoFocus
                          maxLength={80}
                          value={renaming.name}
                          onChange={(e) => setRenaming({ id: p.id, name: e.target.value })}
                          onKeyDown={(e) => {
                            if (e.key === 'Escape') {
                              e.stopPropagation()
                              setRenaming(null)
                            }
                          }}
                        />
                        <button type="submit" className="btn-primary btn-compact" disabled={!renaming.name.trim() || busyId === p.id}>
                          保存
                        </button>
                      </form>
                    ) : (
                      <strong className="fl-proj-title" data-tooltip={title}>{title}</strong>
                    )}
                    <span className="fl-proj-sub" data-tooltip={isVeh ? p.vehicle?.model : '通用二维立绘'}>
                      {isVeh ? (p.vehicle?.model || '3D 车壳') : '二维立绘'}
                    </span>
                    <div className="fl-proj-foot">
                      <span className="fl-proj-faces" aria-label="各车面进度">
                        {projSides.map(([k, lbl]) => {
                          const st = summary[k] || 'empty'
                          const tip = `${lbl}面：${st === 'adopted' ? '已采纳成品' : st === 'asset' ? '已导入原图' : '未开始'}`
                          return (
                            <i
                              key={k}
                              className={'fl-face-dot is-' + st}
                              data-tooltip={tip}
                            />
                          )
                        })}
                      </span>
                      <span className="section-meta dot-num">
                        {formatRelTime(p.updated) || '刚刚'}
                      </span>
                    </div>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>

      {menu && (
        <div ref={menuBox} className="fl-vinyl-menu fl-proj-menu" role="group" aria-label="工程操作">
          <button
            type="button"
            className="btn-secondary"
            onClick={() => {
              const target = menu.row
              setMenu(null)
              void requestTarget(target)
            }}
          >
            打开工程
          </button>
          <button
            type="button"
            className="btn-secondary"
            onClick={() => {
              setRenaming({ id: menu.row.id, name: menu.row.name || menu.row.vehicle?.model || '' })
              setMenu(null)
            }}
          >
            重命名
          </button>
          <div className="fl-vinyl-menu-sep" role="separator" />
          <button
            type="button"
            className={'btn-secondary fl-menu-danger' + (menu.row.id === project?.id ? ' is-disabled-hint' : '')}
            onClick={() => {
              const target = menu.row
              setMenu(null)
              if (target.id === project?.id) {
                notify('不能删除当前正在编辑的工程，请先切换或新建其他工程')
                return
              }
              setConfirmDel([target])
            }}
          >
            删除工程
          </button>
        </div>
      )}

      {page === 'projects' && confirmDel && createPortal(
        <div className="fl-scrim" onClick={() => { if (!deleting) setConfirmDel(null) }}>
          <div ref={deleteDialog} className="panel fl-confirm" role="alertdialog" aria-modal="true" aria-label="删除工程" onClick={(e) => e.stopPropagation()}>
            <strong>删除 {confirmDel.length} 份工程？</strong>
            <span className="section-meta">
              将永久删除以下工程及其专属生成文件。
              共享素材、外置原图、另存的 ZIP 和图库归档会保留。
            </span>
            <ul className="fl-proj-delete-list">
              {confirmDel.map((row) => <li key={row.id}>{titleOf(row)}</li>)}
            </ul>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="btn-secondary" disabled={deleting} onClick={() => setConfirmDel(null)}>取消</button>
              <button
                type="button"
                className="btn-primary fl-btn-danger"
                disabled={deleting || confirmDel.length === 0}
                onClick={() => void executeDelete()}
              >
                确认删除
              </button>
            </div>
          </div>
        </div>, document.body,
      )}
      {page === 'projects' && confirmDraftDel && createPortal(
        <div className="fl-scrim" onClick={() => { if (!deletingDraft) setConfirmDraftDel(null) }}>
          <div
            ref={draftDeleteDialog}
            className="panel fl-confirm"
            role="alertdialog"
            aria-modal="true"
            aria-label={confirmDraftDel.kind === 'livery' ? '删除整车涂装草稿' : '删除贴图草稿'}
            onClick={(e) => e.stopPropagation()}
          >
            <strong>
              {confirmDraftDel.kind === 'livery'
                ? `删除整车涂装草稿「${confirmDraftDel.label}」？`
                : `删除贴图草稿「${confirmDraftDel.label}」？`}
            </strong>
            <span className="section-meta">
              此操作不可撤销，草稿文件将被永久移除（已写入游戏存档或备份到资源库的作品不受影响）。
            </span>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button
                type="button"
                className="btn-secondary"
                disabled={deletingDraft}
                onClick={() => setConfirmDraftDel(null)}
              >
                取消
              </button>
              <button
                type="button"
                className="btn-primary fl-btn-danger"
                disabled={deletingDraft}
                onClick={() => void executeDraftDelete()}
              >
                {deletingDraft ? '删除中…' : '确认删除'}
              </button>
            </div>
          </div>
        </div>, document.body,
      )}
      {change && createPortal(
        <div className="fl-scrim" onClick={() => { if (!opening) setChange(null) }}>
          <div ref={switchDialog} className="panel fl-confirm" role="alertdialog" aria-modal="true"
            aria-label="切换工程" onClick={(e) => e.stopPropagation()}>
            <strong>{change.projectDirty ? '当前工程有未保存的修改' : '当前贴图有未保存的修改'}</strong>
            <span className="section-meta">
              {change.projectDirty && change.source ? '当前「' + titleOf(change.source) + '」，' : ''}
              目标「{change.target ? titleOf(change.target) : '新建二维工程'}」。
              {change.editor?.project ? '工程车面的编辑稿也会按所选操作处理。' : ''}
            </span>
            {change.projectDirty && <ProjectNameField value={change.name} disabled={opening}
              change={(name) => setChange({ ...change, name })} />}
            {change.editorName !== undefined && <ProjectNameField label="贴图名称" value={change.editorName} disabled={opening}
              change={(editorName) => setChange({ ...change, editorName })} />}
            <div className="fl-proj-confirm-actions">
              <button type="button" className="btn-secondary" disabled={opening} onClick={() => setChange(null)}>取消</button>
              <button type="button" className="btn-secondary" disabled={opening} onClick={() => void finishSwitch(false)}>舍弃并加载</button>
              <button type="button" className="btn-primary" disabled={opening} onClick={() => void finishSwitch(true)}>保存并切换</button>
            </div>
          </div>
        </div>, document.body,
      )}
    </section>
  )
}
const stateLabels: Record<string, string> = {
  queued: '排队中',
  running: '生成中',
  stopping: '中止中',
  cancelling: '中止中',
  cancelled: '已中止',
  completed: '已完成',
  complete: '已完成',
  succeeded: '已完成',
  failed: '失败',
  paused: '已暂停',
  interrupted: '已中断',
}
function Queue({
  close,
  act,
  onMark,
}: {
  close: () => void
  act: (j: JobRef, a: 'first' | 'cancel') => void
  onMark: (id: string, scope: string) => void
}) {
  const { queueJobs: jobs, project, setSide, go, notify, clearQueue, removeJob, retryMark } = useApp(),
    live = jobs
      .filter((j) => activeJob(jobState(j.row)))
      .sort((a, b) =>
        Number(jobState(a.row) === 'queued') - Number(jobState(b.row) === 'queued') ||
        (a.row.rank ?? 0) - (b.row.rank ?? 0)),
    held = jobs.filter((j) => !activeJob(jobState(j.row)) && !finishedJob(j.row)),
    recent = jobs
      .filter((j) => finishedJob(j.row))
      .sort(
        (a, b) =>
          (b.row.updated ?? b.row.created ?? 0) -
          (a.row.updated ?? a.row.created ?? 0),
      )
      .slice(0, 8)
  const card = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const outside = (e: PointerEvent) => {
      if (
        e.target instanceof Element &&
        !card.current?.contains(e.target) &&
        !e.target.closest('.top-queue-pill')
      )
        close()
    }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [close])
  const queueLabel = (j: JobRef) => {
    if (j.row.uiLabel) return j.row.uiLabel
    if (j.kind === 'mark') return j.row.label || '车标 · ' + (j.row.name || j.id.slice(0, 6))
    const s = j.row.studio?.side as keyof typeof sideNames | undefined
    const sLabel = s ? sideNames[s] || s : '立绘'
    const car =
      j.row.studio?.project === project?.id
        ? project?.vehicle?.model || project?.name
        : undefined
    return (car ? car + ' · ' : '') + sLabel
  }
  const queueThumb = (j: JobRef) => {
    if (j.kind === 'mark') {
      if (j.row.package_status === 'exported') return '/module-c/jobs/' + j.id + '/readback-96.png'
      if (j.row.progress?.live_seq) {
        return '/module-c/jobs/' + j.id + '/live-preview.png?seq=' + j.row.progress.live_seq
      }
      if (j.row.uiRevision) return '/artwork/' + j.row.uiRevision + '/image'
      if (j.row.result?.native_font) return '/module-c/jobs/' + j.id + '/versions/0/flat.png'
      return undefined
    }
    if (j.kind !== 'portrait') return undefined
    const s = j.row.studio?.side as string | undefined
    if (s && j.row.studio?.project === project?.id) {
      const rev = project?.faces?.[s]?.artwork_revision
      if (rev) return '/artwork/' + rev + '/image'
    }
    return '/jobs/' + j.id + '/replay/frames/source.png'
  }
  return (
    <div
      ref={card}
      className="panel queue-drawer open"
      role="region"
      aria-label="生图任务队列"
    >
      <div className="section-head">
        <span className="section-title">生图队列</span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span className="section-meta">{live.length} 项进行中{jobs.length > 0 ? ' · 左滑操作' : ''}</span>
          <button type="button" className="btn-secondary btn-compact"
            disabled={!jobs.some((job) => finishedJob(job.row))} onClick={clearQueue}>
            一键清除已结束记录
          </button>
        </div>
      </div>
      <div className="q-list">
        {!jobs.length && <span className="section-meta">队列为空</span>}
        {[...live, ...held, ...recent].map((j, idx) => {
          const thumb = queueThumb(j)
          const st = jobState(j.row)
          const markStatus: MicroStatus =
            st === 'running' || (activeJob(st) && st !== 'queued' && st !== 'waiting') ? 'running'
              : st === 'queued' || st === 'waiting' ? 'queued'
              : st === 'complete' ? 'complete'
              : ['failed', 'cancelled', 'interrupted', 'unreachable'].includes(st) ? 'error'
              : 'idle'
          const markLayers = j.kind === 'mark' ? (j.row.result?.layers ?? j.row.budget) : undefined
          const cap = j.kind === 'mark'
            ? (Number.isFinite(markLayers) ? markLayers + ' 层' : '')
            : (j.row.capacity ? j.row.capacity + ' 层' : '')
          const markStep = j.kind === 'mark' && activeJob(st) && j.row.progress?.total_steps
            ? Math.min(100, Math.round(((j.row.progress.step ?? 0) / Math.max(1, j.row.progress.total_steps)) * 100)) + '%'
            : ''
          const statusText = j.kind === 'mark' && activeJob(st) && j.row.progress?.stage
            ? describeMarkStage(j.row.progress.stage, st, j.row.progress.route)
            : (stateLabels[st] || st)
          const openSide = () => {
            if (j.kind === 'portrait' && j.row.studio?.side) {
              if (j.row.studio.project && j.row.studio.project !== project?.id) {
                notify('此任务属于其他工程，请先打开原工程')
                return
              }
              if (!setSide(j.row.studio.side)) return
              if (!go('03')) {
                notify('当前工作区模式未开启立绘生图，请在「设置」切回完整工作站或极简模式')
                return
              }
              close()
            } else if (j.kind === 'mark') {
              const scope = j.row.uiProject || ''
              if (scope !== (project?.id || '')) {
                notify('此项属于其他工作区，请打开原工程后查看')
                return
              }
              if (!go('04')) {
                notify('当前工作区模式未开启车标字标，请在「设置」切回完整工作站或极简模式')
                return
              }
              onMark(j.id, scope)
              close()
            }
          }
          const swipeActions: SwipeAction[] =
            j.kind === 'portrait' && st === 'queued'
              ? [
                  { label: '置顶', tone: 'neutral', onClick: () => act(j, 'first') },
                  { label: '取消', tone: 'danger', dismiss: true, onClick: () => act(j, 'cancel') },
                ]
              : j.kind === 'portrait' && st === 'running'
                ? [
                    { label: '查看', tone: 'neutral', onClick: openSide },
                    { label: '中止', tone: 'danger', onClick: () => act(j, 'cancel') },
                  ]
                : [
                    ...(j.kind === 'portrait' && j.row.studio?.side
                      ? [{ label: '查看', tone: 'neutral' as const, onClick: openSide }]
                      : j.kind === 'mark'
                        ? [{ label: '查看', tone: 'neutral' as const, onClick: openSide }]
                        : []),
                    ...(finishedJob(j.row)
                      ? [{ label: '移除', tone: 'danger' as const, dismiss: true, onClick: () => removeJob(j.kind, j.id) }]
                      : []),
                  ]
          return (
            <SwipeRow
              key={j.kind + j.id}
              actions={swipeActions}
            >
              <div
                className={`fl-job rb-animated-item${markStatus === 'running' ? ' rb-star-border' : ''}`}
                style={{ ...staggerStyle(idx), gap: 10, cursor: (j.kind === 'portrait' && j.row.studio?.side) || j.kind === 'mark' ? 'pointer' : undefined }}
                onClick={openSide}
              >
                {thumb && (
                  <span
                    style={{
                      width: 38,
                      height: 38,
                      borderRadius: 6,
                      overflow: 'hidden',
                      flex: 'none',
                      background: 'var(--surface-subtle)',
                      display: 'grid',
                      placeItems: 'center',
                    }}
                  >
                    <ResourceImage path={thumb} />
                  </span>
                )}
                <div style={{ flex: 1, minWidth: 0 }}>
                  <strong style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {queueLabel(j)}
                  </strong>
                  <span>
                    {[j.row.pollIssue || statusText, markStep, cap].filter(Boolean).join(' · ')}
                  </span>
                  {j.kind === 'mark' && st === 'failed' && <span className="section-meta" style={{display:'block'}}>
                    {markFailure(j.row.error)}
                  </span>}
                </div>
                {j.kind === 'mark' && j.row.pollIssue && (
                  <button type="button" className="btn-secondary btn-compact"
                    data-tooltip={`连续查询失败 ${j.row.pollFailures} 次` + (j.row.pollHttp ? ' · HTTP ' + j.row.pollHttp : '')}
                    onClick={e => { e.stopPropagation(); void retryMark(j.id) }}>重试</button>
                )}
                <StatusMark status={markStatus} size={15} />
              </div>
            </SwipeRow>
          )
        })}
      </div>
    </div>
  )
}
export default function App() {
  const app = useApp(),
    { page, go, settings, project, caps, notify, jobs, getExitWork, finishExitWork } = app,
    { tone, changeTheme } = useTheme()
  const [splash, setSplash] = useState(false),
    [splashKey, replay] = useState(0),
    [queue, setQueue] = useState(false),
    [quickStart, setQuickStart] = useState(false),
    [quickPinnedState, setQuickPinnedState] = useState(false),
    [cancel, confirmCancel] = useState<JobRef | null>(null)
  const [maximized, setMaximized] = useState(false)
  const [saveConfirm, setSaveConfirm] = useState<
    { editor: true; id: string; title: string; name: string }
    | { editor: false; id: string; revision: number; title: string; name: string; withEditor: boolean } | null
  >(null)
  const [saving, setSaving] = useState(false)
  const manualSaveDialog = useRef<HTMLDivElement>(null)
  useModalFocus(manualSaveDialog, !!saveConfirm, () => { if (!saving) setSaveConfirm(null) })
  const [exitRisks, setExitRisks] = useState<{
    risks: string[]; editable: boolean; documents: number; offline?: boolean
    project?: { id: string; revision: number; name: string }
    editor?: { id: string; name?: string; attached: boolean; projectId?: string }
  } | null>(null)
  const exitRisksRef = useRef(exitRisks)
  exitRisksRef.current = exitRisks
  const recoveryDialog = useRef<HTMLDivElement>(null)
  const [recoveryBusy, setRecoveryBusy] = useState(false)
  useModalFocus(recoveryDialog, !!app.workspaceRecovery, () => {})
  const resolveRecovery = async (action: 'recover' | 'discard') => {
    if (recoveryBusy) return
    setRecoveryBusy(true)
    try { await app.resolveWorkspaceRecovery(action) }
    catch (error) { notify(String(error)) }
    finally { setRecoveryBusy(false) }
  }
  const [exitBusy, setExitBusy] = useState(false)
  const exitDialog = useRef<HTMLDivElement>(null)
  const exitChecking = useRef(false)
  const exitAction = useRef(false)
  const readyToInspect = useRef(app.capabilityReady)
  readyToInspect.current = app.capabilityReady
  const forceExitRef = useRef(false)
  useModalFocus(exitDialog, !!exitRisks, () => { if (!exitAction.current) setExitRisks(null) })
  const jobsRef = useRef(jobs)
  jobsRef.current = jobs
  const collectExitRisks = useCallback(() => {
    const risks: string[] = []
    const running = jobsRef.current.filter((j) => activeJob(jobState(j.row)))
    if (running.length > 0) {
      risks.push(`当前有 ${running.length} 个生成任务正在运行，直接退出将中断生成进度`)
    }
    if ((window as Data).__FORMLOOM_PATCH_RUNNING__) {
      risks.push('当前有局部补画任务正在运行，直接退出将中断补画进度')
    }
    if ((window as Data).__FORMLOOM_ARTWORK_DIRTY__) {
      risks.push('抠图配色还有未应用的修改，保存工程不会保留这些草稿。请取消退出并返回「抠图配色」应用修改。')
    }
    if ((window as Data).__FORMLOOM_PATCH_DIRTY__) {
      risks.push('局部精修工作台尚有未提交的圈选区域，直接退出将丢失本次选区')
    }
    if ((window as Data).__FORMLOOM_EDITOR_DIRTY__) {
      risks.push('贴图编辑器尚有未保存的图层修改，直接退出将丢失未保存内容')
    }
    if ((window as Data).__FORMLOOM_LIVERY3D_DIRTY__) {
      risks.push('涂装编辑器尚有未保存的整车漆面或图层修改，直接退出将丢失未保存内容')
    }
    return risks
  }, [])
  const closeNow = useCallback(() => {
    if (!isTauriEnv() || forceExitRef.current) return
    forceExitRef.current = true
    void invoke('arm_close_guard', { armed: false }).catch(() => {})
    const win = getCurrentWindow()
    void win.destroy().catch(() => win.close().catch(() => {}))
  }, [])
  const requestCloseWindow = useCallback(async () => {
    if (!isTauriEnv() || forceExitRef.current || exitChecking.current || exitAction.current) return
    if (exitRisksRef.current) {
      const win = getCurrentWindow()
      void win.unminimize().catch(() => {})
      void win.show().catch(() => {})
      void win.setFocus().catch(() => {})
      return
    }
    if (app.workspaceRecovery) { closeNow(); return }
    exitChecking.current = true
    try {
      const risks = collectExitRisks()
      const editorDirty = Boolean((window as Data).__FORMLOOM_EDITOR_DIRTY__)
      let liveryDirty = Boolean((window as Data).__FORMLOOM_LIVERY3D_DIRTY__)
      const work = readyToInspect.current ? await getExitWork()
        : { projects: 0, documents: 0, controls: false, cleanup: false, project: undefined }
      if (!liveryDirty && Boolean((window as Data).__FORMLOOM_LIVERY3D_DIRTY__)) {
        liveryDirty = true
        risks.push('涂装编辑器尚有未保存的整车漆面或图层修改，直接退出将丢失未保存内容')
      }
      if (work.projects || work.controls) risks.push('有工程修改尚未保存')
      if (work.documents && !editorDirty) risks.push('贴图编辑器有尚未保存为草稿的内容')
      if ((window as Data).__FORMLOOM_EDITOR_RECOVERY_PENDING__) {
        if (risks.length) notify('请先处理待恢复的贴图，再退出织形')
        else closeNow()
        return
      }
      if (risks.length > 0) {
        const win = getCurrentWindow()
        void win.unminimize().catch(() => {})
        void win.show().catch(() => {})
        void win.setFocus().catch(() => {})
        const doc = app.editorWorkspace
        const editor = doc?.dirty
          ? { id: doc.id, name: doc.name || '未命名贴图', attached: !!doc.project, projectId: doc.project }
          : undefined
        const boundProject = editor?.attached && project && doc?.project === project.id
          ? { id: project.id, revision: project.revision, name: project.name } : undefined
        setExitRisks({ risks, editable: Boolean(editorDirty || liveryDirty || work.projects || work.documents || work.controls),
          documents: work.documents, project: work.project ?? boundProject, editor })
      } else {
        await discardEphemeralLiveryDrafts()
        if (work.cleanup) await finishExitWork(false)
        closeNow()
      }
    } catch (error) {
      setExitRisks({
        risks: [...collectExitRisks(), '无法检查待保存内容 · ' + String(error)],
        editable: false, documents: 0, offline: true,
      })
    } finally {
      exitChecking.current = false
    }
  }, [closeNow, collectExitRisks, finishExitWork, getExitWork, notify, app.editorWorkspace, app.workspaceRecovery, project])
  const acceptExit = async (save: boolean) => {
    if (!exitRisks || exitAction.current) return
    if (exitRisks.offline) {
      setExitRisks(null)
      closeNow()
      return
    }
    exitAction.current = true
    setExitBusy(true)
    try {
      const editor = exitRisks.editor
      if (save && editor && editor.id !== app.editorWorkspace?.id) throw Error('编辑内容已切换，请重新打开退出确认')
      let editorProject: { id: string; revision: number; name: string } | undefined
      if (save && editor?.attached && editor.projectId && editor.projectId !== exitRisks.project?.id) {
        const owner = await api<Data>('/projects/' + encodeURIComponent(editor.projectId))
        editorProject = { id: owner.id, revision: owner.revision, name: owner.name }
      }
      if (save && (window as Data).__FORMLOOM_LIVERY3D_DIRTY__) {
        const saveLivery = (window as Data).__FORMLOOM_LIVERY3D_SAVE__ as (() => Promise<boolean>) | undefined
        if (typeof saveLivery !== 'function') {
          throw Error('涂装编辑器尚未准备就绪，已取消退出，请返回涂装编辑器手动保存')
        }
        let ok = false
        try {
          ok = Boolean(await saveLivery())
        } catch (err) {
          throw Error('涂装编辑器草稿保存失败：' + (err instanceof Error ? err.message : String(err)))
        }
        if (!ok || (window as Data).__FORMLOOM_LIVERY3D_DIRTY__) {
          throw Error('涂装编辑器草稿保存未完成，已取消退出')
        }
      }
      // Clean up any newly created 3D livery drafts that were never explicitly saved (or explicitly discarded on exit)
      await discardEphemeralLiveryDrafts()
      if (readyToInspect.current) await finishExitWork(save, save ? exitRisks.project : undefined,
        save && editor ? { name: editor.attached ? undefined : editor.name, project: editorProject } : undefined)
      setExitRisks(null)
      closeNow()
    } catch (error) {
      notify((save ? '保存未完成 · ' : '放弃未完成 · ') + String(error))
    } finally {
      exitAction.current = false
      setExitBusy(false)
    }
  }
  const requestCloseWindowRef = useRef(requestCloseWindow)
  requestCloseWindowRef.current = requestCloseWindow
  useEffect(() => {
    if (!isTauriEnv()) return
    const win = getCurrentWindow()
    let active = true
    let unlistenNative: (() => void) | undefined
    let unlistenTauri: (() => void) | undefined
    const handleNativeClose = () => { void requestCloseWindowRef.current() }
    void listen('formloom://close-requested', handleNativeClose)
      .then((fn) => {
        if (!active) {
          fn()
          return
        }
        unlistenNative = fn
        void invoke('arm_close_guard', { armed: true }).catch(() => {})
      })
      .catch(() => {})
    void win.onCloseRequested((event) => {
      if (forceExitRef.current) return
      event.preventDefault()
      void requestCloseWindowRef.current()
    }).then((fn) => {
      if (!active) {
        fn()
        return
      }
      unlistenTauri = fn
    }).catch(() => {})
    return () => {
      active = false
      unlistenNative?.()
      unlistenTauri?.()
      void invoke('arm_close_guard', { armed: false }).catch(() => {})
    }
  }, [])
  const railRef = useRef<HTMLElement>(null),
    railMainRef = useRef<HTMLDivElement>(null),
    railThumbRef = useRef<HTMLSpanElement>(null),
    railAccentRef = useRef<HTMLSpanElement>(null),
    railHoverRef = useRef<HTMLSpanElement>(null),
    railHoverAccentRef = useRef<HTMLSpanElement>(null),
    railHoverInside = useRef(false),
    railHoverBtnRef = useRef<HTMLButtonElement | null>(null),
    railMeasureRef = useRef<((animate: boolean) => void) | null>(null),
    railBeaconTimer = useRef<ReturnType<typeof setTimeout> | null>(null),
    railPlaced = useRef(false),
    railLastPage = useRef<string>(''),
    railLastY = useRef<number | null>(null)
  const isRailBtnVisible = useCallback((btn: HTMLButtonElement) => {
    const main = railMainRef.current
    if (!main || !main.contains(btn)) return true
    const mb = main.getBoundingClientRect()
    const bb = btn.getBoundingClientRect()
    return bb.top >= mb.top - 2 && bb.bottom <= mb.bottom + 2
  }, [])
  const moveRailHover = useCallback((btn: HTMLButtonElement | null) => {
    const pill = railHoverRef.current,
      hoverAccent = railHoverAccentRef.current,
      rail = railRef.current
    if (!pill || !rail) return
    if (btn && btn === railHoverBtnRef.current && btn.isConnected && !btn.disabled && isRailBtnVisible(btn)) {
      return
    }
    if (railBeaconTimer.current) {
      clearTimeout(railBeaconTimer.current)
      railBeaconTimer.current = null
    }
    if (!btn || btn.disabled || !btn.isConnected || !isRailBtnVisible(btn)) {
      railHoverBtnRef.current = null
      railHoverInside.current = false
      pill.style.opacity = '0'
      if (hoverAccent) hoverAccent.style.opacity = '0'
      return
    }
    railHoverBtnRef.current = btn
    const rb = rail.getBoundingClientRect(),
      bb = btn.getBoundingClientRect()
    const x = Math.round(bb.left - rb.left),
      y = Math.round(bb.top - rb.top)
    const hoverAccentH = hoverAccent?.offsetHeight || 18
    const hy = Math.round(y + (bb.height - hoverAccentH) / 2)
    const isActivePage = btn.classList.contains('active') && btn.dataset.railPage === 'true'
    const coldEnter = !railHoverInside.current
    railHoverInside.current = true
    if (coldEnter) {
      pill.style.transition = 'none'
      if (hoverAccent) hoverAccent.style.transition = 'none'
    }
    pill.style.transform = `translate3d(${x}px, ${y}px, 0)`
    if (hoverAccent) {
      hoverAccent.style.transform = `translate3d(0px, ${hy}px, 0)`
    }
    if (coldEnter) {
      void pill.offsetHeight
      pill.style.transition = ''
      if (hoverAccent) hoverAccent.style.transition = ''
    }
    pill.style.opacity = isActivePage ? '0' : '1'
    if (hoverAccent) {
      hoverAccent.style.opacity = btn.dataset.railPage === 'true' && !isActivePage ? '1' : '0'
    }
  }, [isRailBtnVisible])
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo>({ state: 'idle' })
  const hasRailUpdateBtn = updateInfo.state === 'manual' && !updateInfo.error
  useLayoutEffect(() => {
    const rail = railRef.current,
      thumb = railThumbRef.current,
      accent = railAccentRef.current,
      hoverPill = railHoverRef.current,
      hoverAccent = railHoverAccentRef.current
    if (!rail || !thumb) return
    let stretchTimer: ReturnType<typeof setTimeout> | null = null,
      accentTimer: ReturnType<typeof setTimeout> | null = null,
      alive = true
    let lastSize = `${rail.clientWidth}x${rail.clientHeight}`
    const clearMotionTimers = () => {
      if (stretchTimer !== null) {
        clearTimeout(stretchTimer)
        stretchTimer = null
      }
      if (accentTimer !== null) {
        clearTimeout(accentTimer)
        accentTimer = null
      }
      if (railBeaconTimer.current) {
        clearTimeout(railBeaconTimer.current)
        railBeaconTimer.current = null
      }
    }
    const readActiveMetrics = () => {
      const btn = rail.querySelector<HTMLButtonElement>('button[data-rail-page="true"].active')
      if (!btn || !rail.offsetWidth || !isRailBtnVisible(btn)) return null
      const rb = rail.getBoundingClientRect(),
        bb = btn.getBoundingClientRect()
      const x = Math.round(bb.left - rb.left),
        y = Math.round(bb.top - rb.top)
      const accentH = accent?.offsetHeight || 20
      const accentY = Math.round(y + (bb.height - accentH) / 2)
      const hoverAccentH = hoverAccent?.offsetHeight || 18
      const hoverY = Math.round(y + (bb.height - hoverAccentH) / 2)
      return { x, y, accentY, hoverY }
    }
    const hideActive = (resetPlaced: boolean) => {
      thumb.style.opacity = '0'
      if (accent) accent.style.opacity = '0'
      if (resetPlaced) {
        railPlaced.current = false
        railLastY.current = null
      }
    }
    const measure = (animate: boolean) => {
      clearMotionTimers()
      const btn = rail.querySelector<HTMLButtonElement>('button[data-rail-page="true"].active')
      if (!btn || !rail.offsetWidth) {
        hideActive(true)
        return
      }
      if (!isRailBtnVisible(btn)) {
        hideActive(false)
        return
      }
      const metrics = readActiveMetrics()
      if (!metrics) {
        hideActive(false)
        return
      }
      const { x, y, accentY, hoverY } = metrics
      const prevY = railLastY.current
      const dist = prevY !== null ? Math.abs(y - prevY) : 0
      const shouldAnimate = animate && railPlaced.current && dist > 1
      if (!shouldAnimate) {
        thumb.style.transition = 'none'
        if (accent) accent.style.transition = 'none'
      }
      thumb.style.opacity = '1'
      if (accent) accent.style.opacity = '1'
      if (shouldAnimate) {
        if (hoverPill) hoverPill.style.opacity = '0'
        if (hoverAccent) {
          if (!railHoverInside.current) {
            hoverAccent.style.transition = 'none'
            hoverAccent.style.transform = `translate3d(0px, ${hoverY}px, 0)`
            void hoverAccent.offsetHeight
            hoverAccent.style.transition = ''
            hoverAccent.style.opacity = '0.9'
          }
          railBeaconTimer.current = setTimeout(() => {
            railBeaconTimer.current = null
            if (alive && hoverAccent) hoverAccent.style.opacity = '0'
          }, 130)
        }
        thumb.style.transform = `translate3d(${x}px, ${y}px, 0) scaleY(1.10) scaleX(0.93)`
        stretchTimer = setTimeout(() => {
          stretchTimer = null
          if (!alive || !thumb) return
          const livePos = readActiveMetrics()
          if (!livePos) {
            hideActive(false)
            return
          }
          thumb.style.transform = `translate3d(${livePos.x}px, ${livePos.y}px, 0)`
          railLastY.current = livePos.y
        }, 125)
        if (accent) {
          const stretchY = Math.min(2.25, 1.32 + dist / 340)
          accent.style.transform = `translate3d(0px, ${accentY}px, 0) scaleY(${stretchY.toFixed(2)})`
          accentTimer = setTimeout(() => {
            accentTimer = null
            if (!alive || !accent) return
            const livePos = readActiveMetrics()
            if (!livePos) {
              hideActive(false)
              return
            }
            accent.style.transform = `translate3d(0px, ${livePos.accentY}px, 0)`
            railLastY.current = livePos.y
          }, 145)
        }
      } else {
        thumb.style.transform = `translate3d(${x}px, ${y}px, 0)`
        if (accent) accent.style.transform = `translate3d(0px, ${accentY}px, 0)`
      }
      if (!shouldAnimate) {
        void thumb.offsetHeight
        thumb.style.transition = ''
        if (accent) accent.style.transition = ''
      }
      railPlaced.current = true
      railLastY.current = y
    }
    railMeasureRef.current = measure
    if (railHoverBtnRef.current && (!rail.contains(railHoverBtnRef.current) || !railHoverBtnRef.current.isConnected)) {
      moveRailHover(null)
    }
    const changed = railLastPage.current !== '' && railLastPage.current !== page
    railLastPage.current = page
    measure(changed)
    const ro = new ResizeObserver(() => {
      const nextSize = `${rail.clientWidth}x${rail.clientHeight}`
      if (nextSize === lastSize) return
      lastSize = nextSize
      moveRailHover(null)
      measure(false)
    })
    ro.observe(rail)
    if (railMainRef.current) ro.observe(railMainRef.current)
    return () => {
      alive = false
      if (railMeasureRef.current === measure) railMeasureRef.current = null
      ro.disconnect()
      clearMotionTimers()
    }
  }, [page, settings.workspaceMode, settings.simpleMode, settings.customPages, hasRailUpdateBtn, isRailBtnVisible, moveRailHover])
  const [markSelection, setMarkSelection] = useState<{ id: string; scope: string } | null>(null)
  const [termsChecked, setTermsChecked] = useState(() => recall<boolean>('termsAcceptedV2', false))
  const [acceptedForUpdates, setAcceptedForUpdates] = useState(termsChecked)
  const pendingCheck = useRef<Promise<UpdateInfo> | null>(null)
  const checkUpdate = useCallback(() => {
    if (pendingCheck.current) return pendingCheck.current
    const request = api<UpdateInfo>('/update/check', {})
      .catch((): UpdateInfo => ({ state: 'idle', error: '无法获取更新状态' }))
      .then(result => {
        setUpdateInfo(prev => (
          result.error && !result.current_identity && prev.current_identity
            ? { ...prev, ...result, current_identity: prev.current_identity, current_version: prev.current_version }
            : result
        ))
        return result
      })
      .finally(() => { pendingCheck.current = null })
    pendingCheck.current = request
    return request
  }, [])
  const [updateModalOpen, setUpdateModalOpen] = useState(false)
  const updateDialogRef = useRef<HTMLDivElement>(null)
  const termsDialogRef = useRef<HTMLDivElement>(null)
  const [localUpgradeAvailable, setLocalUpgradeAvailable] = useState(false)
  const [launchingUpgrade, setLaunchingUpgrade] = useState(false)
  useModalFocus(updateDialogRef, updateModalOpen && updateInfo.state === 'manual', () => {
    if (!launchingUpgrade) setUpdateModalOpen(false)
  })
  const updateLabels = formatUpgradeSummary(updateInfo, appVersion)
  useEffect(() => {
    if (isTauriEnv()) void invoke<boolean>('available').then(setLocalUpgradeAvailable).catch(() => {})
  }, [])
  const startNativeUpgrade = async () => {
    const targetVersion = updateInfo.latest_identity?.version || updateInfo.latest_version
    if (!updateInfo.native_upgrade || !targetVersion || launchingUpgrade) return
    setLaunchingUpgrade(true)
    try {
      if (Boolean((window as Data).__FORMLOOM_EDITOR_RECOVERY_PENDING__) || app.workspaceRecovery) {
        throw Error('请先处理待恢复的贴图或工程，再更新织形。')
      }
      const work = await getExitWork()
      if (
        collectExitRisks().length ||
        Boolean((window as Data).__FORMLOOM_EDITOR_RECOVERY_PENDING__) ||
        work.projects ||
        work.documents ||
        work.controls
      ) {
        throw Error('请先保存未完成的编辑并结束生成任务，再更新织形。')
      }
      await discardEphemeralLiveryDrafts()
      if (work.cleanup) await finishExitWork(false)
      if (
        collectExitRisks().length ||
        Boolean((window as Data).__FORMLOOM_EDITOR_RECOVERY_PENDING__)
      ) {
        throw Error('检测到新的未保存编辑或运行中任务，已取消更新，请先处理后再试。')
      }
      await invoke('launch_versioned_upgrade', { version: targetVersion })
      closeNow()
    } catch (error) {
      notify(String(error))
      setLaunchingUpgrade(false)
    }
  }
  useEffect(() => {
    const openModal = () => setUpdateModalOpen(true)
    window.addEventListener('formloom:open-update-modal', openModal)
    return () => window.removeEventListener('formloom:open-update-modal', openModal)
  }, [])
  const openReleasePage = async () => {
    try {
      await api('/system/open-url', { url: updateInfo.release_page })
    } catch (error) {
      notify('无法打开官方发布页：' + String(error))
    }
  }
  useEffect(() => {
    if (!app.capabilityReady) return
    let active = true
    void api<UpdateInfo>('/update/status')
      .then((status) => {
        if (!active) return
        setUpdateInfo((prev) => {
          if (prev.checked_at) return prev
          if (prev.error) {
            return {
              ...prev,
              current_version: status.current_version || prev.current_version,
              current_identity: status.current_identity ?? prev.current_identity,
              latest_version: prev.latest_version || status.latest_version,
              latest_identity: prev.latest_identity ?? status.latest_identity,
              release_page: prev.release_page || status.release_page,
            }
          }
          return status
        })
      })
      .catch(() => {})
    if (acceptedForUpdates) void checkUpdate()
    return () => { active = false }
  }, [app.capabilityReady, checkUpdate, acceptedForUpdates])
  useEffect(() => {
    if (!isTauriEnv()) return
    const win = getCurrentWindow()
    let alive = true
    void win.isMaximized().then((m) => { if (alive) setMaximized(m) }).catch(() => {})
    let unlisten: (() => void) | undefined
    void win.onResized(() => {
      void win.isMaximized().then((m) => { if (alive) setMaximized(m) }).catch(() => {})
    }).then((fn) => { unlisten = fn }).catch(() => {})
    return () => {
      alive = false
      unlisten?.()
    }
  }, [])
  const cancelDialog = useRef<HTMLDivElement>(null)
  useModalFocus(cancelDialog, !!cancel, () => confirmCancel(null))
  const quickStartTimer = useRef<number | null>(null)
  const quickAnchor = useRef<HTMLDivElement>(null)
  const quickPopoverRef = useRef<HTMLElement>(null)
  const quickPinned = useRef(false)
  const hideQuick = useCallback(() => {
    if (quickStartTimer.current != null) {
      window.clearTimeout(quickStartTimer.current)
      quickStartTimer.current = null
    }
    quickPinned.current = false
    setQuickPinnedState(false)
    setQuickStart(false)
  }, [])
  useEffect(() => {
    if (!quickStart) return
    const outside = (e: PointerEvent) => {
      const target = e.target as Node | null
      if (
        !quickAnchor.current?.contains(target) &&
        !quickPopoverRef.current?.contains(target)
      ) {
        hideQuick()
      }
    }
    document.addEventListener('pointerdown', outside, true)
    return () => document.removeEventListener('pointerdown', outside, true)
  }, [quickStart, hideQuick])
  const openQuickStart = useCallback(() => {
    if (quickStartTimer.current != null) {
      window.clearTimeout(quickStartTimer.current)
      quickStartTimer.current = null
    }
    setQuickStart(true)
  }, [])
  const pinQuickStart = useCallback(() => {
    quickPinned.current = true
    setQuickPinnedState(true)
    openQuickStart()
  }, [openQuickStart])
  const toggleQuickPin = useCallback(() => {
    if (quickPinned.current) {
      quickPinned.current = false
      setQuickPinnedState(false)
    } else {
      pinQuickStart()
    }
  }, [pinQuickStart])
  const closeQuickStartSoon = useCallback(() => {
    if (quickStartTimer.current != null) window.clearTimeout(quickStartTimer.current)
    quickStartTimer.current = window.setTimeout(() => {
      quickStartTimer.current = null
      if (!quickPinned.current) setQuickStart(false)
    }, 160)
  }, [])
  const navigateFromQuick = useCallback((target: Page) => {
    hideQuick()
    go(target)
  }, [go, hideQuick])
  const openFullGuide = useCallback(() => {
    hideQuick()
    const url = 'https://github.com/Wunsch2048/Formloom'
    void api('/system/open-url', { url }).catch(() => {
      const opened = window.open(url, '_blank', 'noopener,noreferrer')
      if (!opened) notify('无法打开完整使用说明，请稍后在浏览器访问：' + url)
    })
  }, [hideQuick, notify])
  useEffect(() => () => {
    if (quickStartTimer.current != null) window.clearTimeout(quickStartTimer.current)
  }, [])
  const carLabel = app.projectRestoring
    ? '正在恢复工程'
    : project?.vehicle?.ordinal ? project.vehicle.model || '已绑定车型' : '通用平面模式'
  const carMeasureRef = useRef<HTMLSpanElement>(null)
  const [carLabelWidth, setCarLabelWidth] = useState<number | undefined>(undefined)
  useLayoutEffect(() => {
    const el = carMeasureRef.current
    if (!el) return
    const cap = window.innerWidth <= 1340 ? 105 : 140
    setCarLabelWidth(Math.min(Math.ceil(el.scrollWidth), cap))
  }, [carLabel])
  useEffect(() => {
    const onResize = () => {
      const el = carMeasureRef.current
      if (!el) return
      const cap = window.innerWidth <= 1340 ? 105 : 140
      setCarLabelWidth(Math.min(Math.ceil(el.scrollWidth), cap))
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [carLabel])
  const [elapsedAttempt, setElapsedAttempt] = useState(-1)
  const [bootDismissed, setBootDismissed] = useState(false)
  const [hasBootedOnce, setHasBootedOnce] = useState(false)
  useEffect(() => {
    if (caps && !hasBootedOnce) setHasBootedOnce(true)
  }, [caps, hasBootedOnce])
  const pagesMounted = hasBootedOnce || Boolean(caps)
  const [reduceMotion, setReduceMotion] = useState(
    () => matchMedia('(prefers-reduced-motion: reduce)').matches,
  )
  useEffect(() => {
    const query = matchMedia('(prefers-reduced-motion: reduce)')
    const change = () => setReduceMotion(query.matches)
    query.addEventListener('change', change)
    return () => query.removeEventListener('change', change)
  }, [])
  useEffect(() => {
    if (!settings.splash || reduceMotion || bootDismissed) return
    const timer = window.setTimeout(() => setElapsedAttempt(app.bootAttempt), SPLASH_MS)
    return () => window.clearTimeout(timer)
  }, [app.bootAttempt, settings.splash, reduceMotion, bootDismissed])
  const [onboardingOpen, setOnboardingOpen] = useState(false)
  const [termsOpen, setTermsOpen] = useState(false)
  useModalFocus(termsDialogRef, termsOpen, () => setTermsOpen(false))
  const motion = settings.splash && !reduceMotion
  const elapsed = !motion || elapsedAttempt === app.bootAttempt
  const bootDone = elapsed && app.capabilityReady && !!caps && !app.bootError && termsChecked
  useEffect(() => {
    if (!bootDone || bootDismissed) return
    if (!motion) {
      setBootDismissed(true)
      return
    }
    const timer = window.setTimeout(() => setBootDismissed(true), SPLASH_FADE_MS)
    return () => window.clearTimeout(timer)
  }, [bootDone, bootDismissed, motion])
  useEffect(() => {
    const openManual = () => setTermsOpen(true)
    window.addEventListener('formloom:open-terms', openManual)
    return () => window.removeEventListener('formloom:open-terms', openManual)
  }, [])
  useEffect(() => {
    if (!app.capabilityReady) return
    if (recall<boolean>('termsAcceptedV2', false)) {
      setTermsChecked(true)
      return
    }
    let alive = true
    void api('/legal/terms')
      .then((res) => {
        if (!alive) return
        if (res?.accepted) {
          persist('termsAcceptedV2', true)
          setAcceptedForUpdates(true)
          setOnboardingOpen(false)
        } else {
          setOnboardingOpen(true)
        }
        setTermsChecked(true)
      })
      .catch(() => {
        if (alive) { setOnboardingOpen(true); setTermsChecked(true) }
      })
    return () => { alive = false }
  }, [app.capabilityReady])
  const acceptTerms = useCallback(async () => {
    try {
      await api('/legal/terms/accept', {})
      persist('termsAcceptedV2', true)
      setAcceptedForUpdates(true)
      return true
    } catch (err) {
      notify('保存确认状态失败：' + String(err))
      return false
    }
  }, [notify])
  useEffect(() => {
    let alive = true
    void fetchAiModelsStatus().then((st) => {
      if (alive && st) app.applyInstallMode(st.mode)
    })
    return () => { alive = false }
  }, [app.applyInstallMode])
  const workspaceMode = settings.workspaceMode ?? (settings.simpleMode ? 'minimal' : 'full')
  useEffect(() => {
    if (!pageAvailable(page, settings)) {
      go(defaultPageForSettings(settings))
    }
  }, [settings.workspaceMode, settings.simpleMode, settings.customPages, page, go])
  useEffect(() => {
    void saveHostTheme(settings.theme).catch(() => {})
    try { sessionStorage.setItem('formloom.window-theme', settings.theme) } catch {}
  }, [settings.theme])
  useEffect(() => {
    const mode = settings.accentColor || 'red'
    const root = document.documentElement
    root.dataset.accent = mode
    const resolvedTheme: 'light' | 'dark' = tone === 'dark' ? 'dark' : 'light'
    if (mode === 'custom') {
      const raw = (settings.customAccent || '#0EA5E9').trim().replace(/^#/, '')
      const valid = /^[0-9a-fA-F]{3}$/.test(raw)
        ? '#' + raw.split('').map((c) => c + c).join('').toUpperCase()
        : /^[0-9a-fA-F]{6}$/.test(raw)
          ? '#' + raw.toUpperCase()
          : '#0EA5E9'
      root.style.setProperty('--nothing-red', valid)
      root.style.setProperty('--nothing-red-fg', contrastForegroundForColor(valid))
      root.style.setProperty('--nothing-red-ink', surfaceReadableAccentColor(valid, resolvedTheme))
    } else {
      root.style.removeProperty('--nothing-red')
      root.style.removeProperty('--nothing-red-fg')
      root.style.removeProperty('--nothing-red-ink')
      const computed = getComputedStyle(root).getPropertyValue('--nothing-red').trim()
      if (computed) {
        root.style.setProperty('--nothing-red-fg', contrastForegroundForColor(computed))
      }
    }
    root.dataset.glow = settings.ambientGlow || 'soft'
  }, [settings.accentColor, settings.customAccent, settings.ambientGlow, tone])
  const [gpuNoticeDismissed, setGpuNoticeDismissed] = useState(false)
  const portrait = portraitDevice(caps)
  const deviceMissing = caps && pageAvailable('03', settings) && (!portrait.ready || !(caps.modes?.quality?.max_capacity > 0))
  const deviceWarning = portrait.ready ? '立绘计算能力尚未就绪，请重新检测。' : portrait.warning
  function showHealth() {
    if (!go('settings')) return
    requestAnimationFrame(() => {
      const panel = document.querySelector<HTMLElement>('.page.active .fl-env-health-panel')
      panel?.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')?.click()
      panel?.scrollIntoView({ block: 'start' })
    })
  }
  const [showToast, toggleToast] = useState(false)
  const [visited, setVisited] = useState<Page[]>(() => [page])
  const previous = useRef<Page>(page === 'settings' ? '01' : page)
  const previousWorkspace = useRef<Page>(page === 'projects' || page === 'telemetry' || page === 'settings' ? '02' : page)
  const hideSplash = useCallback(() => setSplash(false), []),
    hideQueue = useCallback(() => setQueue(false), [])
  useEffect(() => {
    setVisited((p) => (p.includes(page) ? p : [...p, page]))
    if (page !== 'settings') previous.current = page
    if (page !== 'settings' && page !== 'projects' && page !== 'telemetry') previousWorkspace.current = page
    setQueue(false)
  }, [page])
  useEffect(() => {
    if (!app.toast.text) return
    toggleToast(true)
    const t = setTimeout(() => toggleToast(false), 4000)
    return () => clearTimeout(t)
  }, [app.toast])
  const anyGlobalModalOpen = Boolean(
    saveConfirm ||
      cancel ||
      (updateModalOpen && updateInfo.state === 'manual') ||
      onboardingOpen ||
      termsOpen ||
      app.workspaceRecovery ||
      exitRisks ||
      (bootDismissed && splash),
  )
  useEffect(() => {
    if (anyGlobalModalOpen && quickStart) {
      hideQuick()
    }
  }, [anyGlobalModalOpen, quickStart, hideQuick])
  useEffect(() => {
    const f = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (e.isComposing || e.defaultPrevented || document.querySelector('[aria-modal="true"], dialog[open]')) return
        setQueue(false)
        hideQuick()
        confirmCancel(null)
      }
    }
    const blockNativeMenu = (e: MouseEvent) => {
      const el = e.target as HTMLElement | null
      if (el && el.closest('input:not([type="range"]):not([type="checkbox"]):not([type="radio"]), textarea, [contenteditable="true"]')) {
        return
      }
      e.preventDefault()
    }
    window.addEventListener('keydown', f)
    window.addEventListener('contextmenu', blockNativeMenu)
    return () => {
      window.removeEventListener('keydown', f)
      window.removeEventListener('contextmenu', blockNativeMenu)
    }
  }, [])
  const applyQueue = async (j: JobRef, a: 'first' | 'cancel') => {
    try {
      const row = await api('/jobs/' + j.id + '/' + a, {})
      app.trackJob('portrait', row)
      notify(a === 'first' ? '任务已移至队首' : '中止请求已提交')
    } catch (e) {
      notify(String(e))
    }
  }
  const action = (j: JobRef, a: 'first' | 'cancel') => {
    if (a === 'cancel' && jobState(j.row) !== 'queued') confirmCancel(j)
    else void applyQueue(j, a)
  }
  const live = jobs.filter((j) => activeJob(jobState(j.row))),
    current = live.find(
      (j) => j.kind === 'portrait' && jobState(j.row) === 'running',
    ),
    hasRunning = live.some((j) => {
      const st = jobState(j.row)
      return st !== 'queued' && st !== 'waiting'
    })
  useEffect(() => {
    document.documentElement.dataset.gpuBusy = hasRunning ? 'true' : 'false'
  }, [hasRunning])
  const body: Record<Page, ReactNode> = {
    '01': <Garage />,
    '02': <Artwork />,
    '03': <Generation />,
    '04': <Marks queueSelection={markSelection} />,
    '05': <Delivery />,
    library: <MarkLibrary />,
    '06': <Editor />,
    liveries: <LiveryLibrary />,
    livery3d: <LiveryEditor3D />,
    projects: <Projects resume={() => { if (!go(settings.simpleMode ? '03' : previousWorkspace.current)) go(defaultPageForSettings(settings)) }} />,
    telemetry: <GarageTelemetry />,
    settings: <Preferences changeTheme={changeTheme} update={updateInfo} checkUpdate={checkUpdate} />,
  }
  const quickSaving = useRef(false)
  const requestSave = useCallback(async () => {
    if (page === '06') {
      window.dispatchEvent(new CustomEvent('formloom:editor-save'))
      return
    }
    if (page === 'livery3d') {
      window.dispatchEvent(new CustomEvent('formloom:livery3d-save'))
      return
    }
    if ((window as Data).__FORMLOOM_ARTWORK_DIRTY__) {
      notify('抠图配色的修改尚未应用，请先应用或清空')
      return
    }
    if ((window as Data).__FORMLOOM_PATCH_DIRTY__ || (window as Data).__FORMLOOM_PATCH_RUNNING__) {
      notify('局部精修还未提交，请先完成精修')
      return
    }
    if (!project) { notify('尚未打开工程'); return }
    if (quickSaving.current) return
    quickSaving.current = true
    notify('正在保存工程…')
    try {
      const saved = await app.saveWorkspace({ id: project.id, revision: project.revision, name: project.name })
      const status = await app.projectSwitchStatus(saved.id)
      notify(status.dirty || status.revision !== saved.revision
        ? '工程有新的修改，请再次保存'
        : '工程「' + saved.name + '」已保存' + (app.editorWorkspace?.dirty ? '，编辑器的图层仍需单独保存' : ''))
    } catch (error) {
      notify('工程保存未完成，' + String(error))
    } finally {
      quickSaving.current = false
    }
  }, [page, project, notify, app.saveWorkspace, app.projectSwitchStatus, app.editorWorkspace?.dirty])
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.key.toLowerCase() !== 's') return
      if (!bootDismissed || splash || onboardingOpen) {
        event.preventDefault()
        return
      }
      if (document.activeElement?.closest('.ed-shortcut-help')) return
      if (event.shiftKey) {
        if (page === '06') {
          event.preventDefault()
          if (!event.repeat && !document.querySelector('[aria-modal=true], dialog[open]')) {
            window.dispatchEvent(new CustomEvent('formloom:editor-export'))
          }
        }
        return
      }
      event.preventDefault()
      if (!event.repeat && !document.querySelector('[aria-modal=true], dialog[open]')) void requestSave()
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [requestSave, page, bootDismissed, splash, onboardingOpen])
  const save = async () => {
    if (!saveConfirm || saving) return
    setSaving(true)
    try {
      if (saveConfirm.editor) {
        if (app.editorWorkspace?.id !== saveConfirm.id) throw Error('编辑文档已切换，请重新保存')
        const draft = await app.saveEditor({ name: saveConfirm.name.trim() })
        if (!draft) throw Error('编辑文档尚未打开')
        notify('贴图已保存')
      } else {
        if (project?.id !== saveConfirm.id) throw Error('当前工程已切换，请重新打开保存确认')
        await app.saveWorkspace(saveConfirm, saveConfirm.withEditor)
        notify('工程已保存')
      }
      setSaveConfirm(null)
    } catch (e) {
      notify(String(e))
    } finally {
      setSaving(false)
    }
  }
  const ultraTopMax =
    settings.ultraLayers && caps?.ultra_layers?.supported
      ? Math.min(30000, Number(caps.ultra_layers.max_capacity))
      : 0
  return (
    <>
      <TooltipLayer />
      <div className="ambient-bg">
        <HomeSilkCorner paused={!bootDismissed || onboardingOpen || splash || page === 'livery3d'} />
      </div>
      <div className="app-shell fl-frameless-shell">
        <header className="topbar fl-titlebar" data-tauri-drag-region>
          <div className="fl-titlebar-left">
            <button
              type="button"
              className="brand-btn"
              data-tooltip="重播启动动画"
              onClick={() => {
                replay((k) => k + 1)
                setSplash(true)
              }}
            >
              <span className="brand-icon-wrap">
                <img src="/formloom.webp" alt="" />
              </span>
              <span className="brand-name">
                <span>织形</span>
                <span
                  className="brand-wm"
                  dangerouslySetInnerHTML={{ __html: wordmark }}
                />
              </span>
            </button>
            {ultraTopMax > 3000 && (
              <RoboUltraPill
                variant="brand"
                maxCapacity={ultraTopMax}
                onClick={() => {
                  go('settings')
                  window.setTimeout(() => {
                    window.dispatchEvent(new CustomEvent('formloom:focus-ultra'))
                  }, 60)
                }}
              />
            )}
            <span className="fl-crumb-sep" aria-hidden="true" />
            <span className="fl-page-crumb" data-tauri-drag-region>
              {pageTitles[page]}
            </span>
          </div>

          <div
            className="fl-titlebar-drag"
            data-tauri-drag-region
            onDoubleClick={() => {
              if (isTauriEnv()) void getCurrentWindow().toggleMaximize().catch(() => {})
            }}
          />

          <div className="top-actions">
            {pageAvailable('01', settings) && (
              <button
                className={'car-badge' + (project?.vehicle?.ordinal ? '' : ' planar')}
                data-tooltip={project?.vehicle?.ordinal ? '切换车型' : '点击绑定 3D 车壳'}
                onClick={() => go('01')}
              >
                <span className="live-dot" aria-hidden="true" />
                <span
                  className="car-badge-text-wrap"
                  style={carLabelWidth != null ? { width: carLabelWidth } : undefined}
                >
                  <span className="car-badge-text">{carLabel}</span>
                </span>
                <span ref={carMeasureRef} className="car-badge-measure" aria-hidden="true">{carLabel}</span>
              </button>
            )}
            <div className="top-queue-pill">
              <button
                className="queue-toggle-btn"
                aria-expanded={queue}
                onClick={() => setQueue((s) => !s)}
                data-tooltip="生图队列"
              >
                <StatusMark status={live.length ? 'running' : app.queueJobs.some((j) => jobState(j.row) === 'complete') ? 'complete' : 'idle'} size={14} />
                <span>队列 · {live.length}</span>
              </button>
              <button
                className={'queue-stop' + (current ? ' running' : ' is-disabled-hint')}
                aria-label="中止当前任务"
                data-tooltip={current ? '中止当前任务' : hasRunning ? '图标生成暂不支持中途中止' : '当前无运行中任务'}
                aria-disabled={!current}
                onClick={() => {
                  if (!current) {
                    notify(hasRunning ? '图标生成暂不支持中途中止，请等待当前任务完成' : '当前没有正在运行中的生图任务')
                    return
                  }
                  action(current, 'cancel')
                }}
              >
                <span />
              </button>
            </div>
            <button
              className="theme-switch"
              aria-label={tone === 'dark' ? '切换到日间主题' : '切换到夜间主题'}
              aria-pressed={tone === 'dark'}
              onClick={() => changeTheme(tone === 'dark' ? 'light' : 'dark')}
            >
              <span className="theme-switch-thumb" />
              <span className="theme-switch-icon sun">
                <Icon name="sun" size={14} />
              </span>
              <span className="theme-switch-icon moon">
                <Icon name="moon" size={13} />
              </span>
            </button>
            <span className="fl-win-sep" aria-hidden="true" />
            <div className="fl-win-controls" aria-label="窗口控制">
              <button
                type="button"
                className="fl-win-btn"
                aria-label="最小化"
                onClick={() => { if (isTauriEnv()) void getCurrentWindow().minimize().catch(() => {}) }}
              >
                <svg viewBox="0 0 12 12" width="12" height="12" stroke="currentColor" strokeWidth="1.35" aria-hidden="true">
                  <line x1="2" y1="6" x2="10" y2="6" />
                </svg>
              </button>
              <button
                type="button"
                className="fl-win-btn"
                aria-label={maximized ? '还原窗口' : '最大化'}
                onClick={() => { if (isTauriEnv()) void getCurrentWindow().toggleMaximize().catch(() => {}) }}
              >
                {maximized ? (
                  <svg viewBox="0 0 12 12" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.25" aria-hidden="true">
                    <rect x="2" y="3.6" width="6.4" height="6.4" rx="1" />
                    <path d="M4 3.6V2.4a1 1 0 0 1 1-1h4.6a1 1 0 0 1 1 1V7a1 1 0 0 1-1 1H8.4" />
                  </svg>
                ) : (
                  <svg viewBox="0 0 12 12" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.25" aria-hidden="true">
                    <rect x="2" y="2" width="8" height="8" rx="1.2" />
                  </svg>
                )}
              </button>
              <button
                type="button"
                className="fl-win-btn is-close"
                aria-label="关闭"
                onClick={requestCloseWindow}
              >
                <svg viewBox="0 0 12 12" width="12" height="12" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" aria-hidden="true">
                  <line x1="2.5" y1="2.5" x2="9.5" y2="9.5" />
                  <line x1="9.5" y1="2.5" x2="2.5" y2="9.5" />
                </svg>
              </button>
            </div>
          </div>
        </header>

        <div className="fl-workspace-body">
          <nav
            ref={railRef}
            className="fl-rail"
            aria-label="主导航"
            onPointerMove={(e) => {
              const btn = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('button.fl-rail-btn') ?? null
              moveRailHover(btn)
            }}
            onPointerLeave={() => moveRailHover(null)}
          >
            <span ref={railHoverRef} className="fl-rail-hover-pill" aria-hidden="true" />
            <span ref={railHoverAccentRef} className="fl-rail-hover-accent" aria-hidden="true" />
            <span ref={railThumbRef} className="fl-rail-thumb" aria-hidden="true" />
            <span ref={railAccentRef} className="fl-rail-accent" aria-hidden="true" />
            <div
              ref={railMainRef}
              className="fl-rail-main"
              onScroll={() => {
                moveRailHover(null)
                railMeasureRef.current?.(false)
              }}
            >
              {(() => {
                const primaryRail = pages.slice(0, 5).filter(([id]) => pageAvailable(id, settings))
                const toolRail = pages.slice(5).filter(([id]) => pageAvailable(id, settings))
                return (
                  <>
                    {primaryRail.length > 0 && (
                      <div className="fl-rail-group">
                        {primaryRail.map(([id, label]) => (
                          <button
                            key={id}
                            type="button"
                            data-rail-page="true"
                            className={
                              'fl-rail-btn' +
                              (page === id ? ' active' : '') +
                              (id === '02' && app.artworkCue ? ' nav-artwork-cue' : '')
                            }
                            aria-label={label}
                            aria-current={page === id ? 'page' : undefined}
                            data-tooltip={label}
                            onPointerEnter={(e) => moveRailHover(e.currentTarget)}
                            onClick={() => go(id)}
                          >
                            <RailGlyph id={id} />
                          </button>
                        ))}
                      </div>
                    )}
                    {primaryRail.length > 0 && toolRail.length > 0 && (
                      <div className="fl-rail-sep" role="separator" />
                    )}
                    {toolRail.length > 0 && (
                      <div className="fl-rail-group">
                        {toolRail.map(([id, label]) => (
                          <button
                            key={id}
                            type="button"
                            data-rail-page="true"
                            className={'fl-rail-btn is-tool' + (page === id ? ' active' : '')}
                            aria-label={label}
                            aria-current={page === id ? 'page' : undefined}
                            data-tooltip={label}
                            onPointerEnter={(e) => moveRailHover(e.currentTarget)}
                            onClick={() => go(id)}
                          >
                            <RailGlyph id={id} />
                          </button>
                        ))}
                      </div>
                    )}
                  </>
                )
              })()}
            </div>
            <div className="fl-rail-bottom">
              {updateInfo.state === 'manual' && !updateInfo.error && (
                <button
                  type="button"
                  className="fl-rail-update-btn is-available"
                  aria-label={`查看新版本 ${updateLabels.latestLabel}`}
                  data-tooltip={`新版本 ${updateLabels.latestLabel}`}
                  onClick={() => setUpdateModalOpen(true)}
                >
                  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M12 4.8v10.2m0 0-3.8-3.8m3.8 3.8 3.8-3.8M5 17.8v.9A1.5 1.5 0 0 0 6.5 20.2h11a1.5 1.5 0 0 0 1.5-1.5v-.9" />
                  </svg>
                </button>
              )}
              {pageAvailable('telemetry', settings) && (
                <button
                  type="button"
                  data-rail-page="true"
                  className={'fl-rail-btn' + (page === 'telemetry' ? ' active' : '')}
                  aria-label="车库仪表盘"
                  data-tooltip="车库仪表盘"
                  aria-current={page === 'telemetry' ? 'page' : undefined}
                  onPointerEnter={(e) => moveRailHover(e.currentTarget)}
                  onClick={() => go('telemetry')}
                >
                  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M4.5 16.5a8.5 8.5 0 1 1 15 0" />
                    <path d="M12 14l4.2-4.6" />
                    <circle cx="12" cy="14" r="1.4" fill="currentColor" stroke="none" />
                    <path d="M7.5 18.5h9" />
                  </svg>
                </button>
              )}
              {pageAvailable('projects', settings) && (
                <button
                  type="button"
                  data-rail-page="true"
                  className={'fl-rail-btn' + (page === 'projects' ? ' active' : '')}
                  aria-label="工程列表"
                  data-tooltip="工程列表"
                  aria-current={page === 'projects' ? 'page' : undefined}
                  onPointerEnter={(e) => moveRailHover(e.currentTarget)}
                  onClick={() => go('projects')}
                >
                  <Icon name="folder" size={17} />
                </button>
              )}
              <div
                ref={quickAnchor}
                className="fl-quick-start-anchor is-rail"
                onMouseEnter={openQuickStart}
                onMouseLeave={closeQuickStartSoon}
              >
                <button
                  type="button"
                  className={'fl-rail-btn' + (quickPinnedState ? ' active' : '')}
                  aria-label="快速上手"
                  aria-expanded={quickStart}
                  aria-controls="quick-start"
                  onPointerEnter={(e) => moveRailHover(e.currentTarget)}
                  onFocus={openQuickStart}
                  onBlur={(e) => {
                    const next = e.relatedTarget as Node | null
                    if (
                      !quickAnchor.current?.contains(next) &&
                      !quickPopoverRef.current?.contains(next)
                    ) {
                      closeQuickStartSoon()
                    }
                  }}
                  onClick={() => {
                    if (quickPinned.current) hideQuick()
                    else pinQuickStart()
                  }}
                >
                  <Icon name="help" size={17} />
                </button>
                {quickStart && (
                  <QuickStartPopover
                    page={page}
                    settings={settings}
                    pinned={quickPinnedState}
                    anchorRef={quickAnchor}
                    popoverRef={quickPopoverRef}
                    onPin={pinQuickStart}
                    onTogglePin={toggleQuickPin}
                    onClose={hideQuick}
                    onNavigate={navigateFromQuick}
                    onOpenFullGuide={openFullGuide}
                    onMouseEnter={openQuickStart}
                    onMouseLeave={closeQuickStartSoon}
                  />
                )}
              </div>
              <button
                type="button"
                data-rail-page="true"
                className={'fl-rail-btn' + (page === 'settings' ? ' active' : '')}
                aria-label="设置"
                data-tooltip={deviceMissing && page !== '03' ? '设置 · ' + deviceWarning : '设置'}
                onPointerEnter={(e) => moveRailHover(e.currentTarget)}
                onClick={() => {
                  if (deviceMissing && page !== '03' && page !== 'settings') return showHealth()
                  if (page === 'settings') {
                    if (!go(previous.current)) {
                      go(defaultPageForSettings(settings))
                    }
                  } else {
                    go('settings')
                  }
                }}
              >
                <Icon name="settings" size={17} />
                {deviceMissing && page !== '03' && <span className="fl-device-dot" data-tooltip={deviceWarning}
                  onClick={e => { e.stopPropagation(); showHealth() }} />}
              </button>
            </div>
          </nav>

          <main className="fl-main-viewport">
            {bootDismissed && (app.connectionLost || app.bootError || !app.capabilityReady) && (
              <aside className="fl-gpu-notice fl-connection-notice" role={app.connectionLost || app.bootError ? 'alert' : 'status'}>
                <span>{app.bootError || (app.connectionLost ? '本机引擎已断开' : '正在连接本机引擎…')}</span>
                {(app.connectionLost || app.bootError) && <div className="fl-diagnostic-actions">
                  <button type="button" className="btn-primary" onClick={() => void app.boot(true)}>重新连接</button>
                  <DiagnosticButton page={page} />
                </div>}
              </aside>
            )}
            {deviceMissing && page === '03' && !gpuNoticeDismissed && (
              <aside className="fl-gpu-notice" role="status">
                <span><strong>立绘生图不可用</strong>　{stripLeadingPortraitNotice(deviceWarning)}</span>
                <div className="fl-diagnostic-actions">
                  <button type="button" className="btn-secondary" onClick={showHealth}>环境体检</button>
                  <button type="button" className="btn-secondary" onClick={() => setGpuNoticeDismissed(true)}>收起</button>
                </div>
              </aside>
            )}
            {!onboardingOpen && termsChecked && visited.concat(visited.includes(page) ? [] : [page]).filter((id) => pageAvailable(id, settings) || (id === 'livery3d' && Boolean((window as Data).__FORMLOOM_LIVERY3D_DIRTY__))).map((id) => (
              <section
                key={id}
                id={id === 'settings' ? 'page-settings' : 'page-m' + id}
                aria-hidden={id !== page}
                className={'page ' + (id === page ? 'active' : '')}
              >
                {(pagesMounted || id === 'settings') && (
                  <PageErrorBoundary
                    key={id}
                    pageId={id}
                    pageTitle={pageTitles[id] || id}
                    onGoSettings={() => go('settings')}
                  >
                    <Suspense fallback={<div className="fl-page-loading"><LoadingIndicator label="正在载入模块…" /></div>}>
                      {body[id]}
                    </Suspense>
                  </PageErrorBoundary>
                )}
              </section>
            ))}
          </main>
        </div>
        {!onboardingOpen && termsChecked && pagesMounted && <StudioTasks />}
        {queue && <Queue close={hideQueue} act={action} onMark={(id, scope) => setMarkSelection({id, scope})} />}
      </div>
      {saveConfirm && createPortal(
        <div className="fl-scrim" onClick={() => { if (!saving) setSaveConfirm(null) }}>
          <div ref={manualSaveDialog} className="panel fl-confirm" role="alertdialog" aria-modal="true" aria-label="确认保存"
            onClick={(e) => e.stopPropagation()}>
            <strong>保存「{saveConfirm.title}」？</strong>
            {(!saveConfirm.editor && saveConfirm.withEditor) && <span className="section-meta">同时保存本车面可继续编辑的图层。</span>}
            <ProjectNameField value={saveConfirm.name} disabled={saving} label={saveConfirm.editor ? '贴图名称' : '工程名称'}
              change={(name) => setSaveConfirm({ ...saveConfirm, name })} />
            <div className="fl-proj-confirm-actions">
              <button type="button" className="btn-secondary" disabled={saving} onClick={() => setSaveConfirm(null)}>取消</button>
              <button type="button" className="btn-primary" disabled={saving} onClick={() => void save()}>确认保存</button>
            </div>
          </div>
        </div>, document.body,
      )}
      {cancel && (
        <div className="fl-scrim">
          <div
            ref={cancelDialog}
            className="panel fl-confirm"
            role="alertdialog"
            aria-modal="true"
            aria-label="中止生成"
          >
            <strong>中止当前生成？</strong>
            <span className="section-meta">
              {cancel.row.uiLabel || cancel.id}
            </span>
            <div>
              <button
                className="btn-secondary"
                onClick={() => confirmCancel(null)}
              >
                继续生成
              </button>{' '}
              <button
                className="btn-primary"
                onClick={() => {
                  void applyQueue(cancel, 'cancel')
                  confirmCancel(null)
                }}
              >
                中止任务
              </button>
            </div>
          </div>
        </div>
      )}
      {updateModalOpen && updateInfo.state === 'manual' && createPortal(
        <div
          className="fl-hard-alert-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="软件更新详情"
          onClick={() => { if (!launchingUpgrade) setUpdateModalOpen(false) }}
        >
          <div ref={updateDialogRef} className="fl-hard-alert-card fl-reading-modal is-release" onClick={(e) => e.stopPropagation()}>
            <div className="fl-release-hero">
              <div className="fl-release-hero-left">
                <span className="fl-hard-alert-icon" aria-hidden="true">
                  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M12 4.5v10m0 0-3.8-3.8m3.8 3.8 3.8-3.8M5 17.5v1a1.5 1.5 0 0 0 1.5 1.5h11a1.5 1.5 0 0 0 1.5-1.5v-1" />
                  </svg>
                </span>
                <div className="fl-release-hero-titles">
                  <span className="fl-release-hero-kicker">发现新版本</span>
                  <span className="fl-release-robo-ver">
                    <RoboText
                      text={`V${updateInfo.latest_identity?.version || updateInfo.latest_version || ''}`}
                      height={12}
                      accent
                      label={`发现新版本 ${updateLabels.latestLabel}`}
                    />
                  </span>
                </div>
              </div>
              <span className="fl-release-pair-pill dot-num">{updateLabels.pairLabel}</span>
            </div>
            <div className="fl-reading-scroll">
              {(() => {
                const rawList = updateInfo.changelog && updateInfo.changelog.length > 0
                  ? updateInfo.changelog
                  : updateInfo.notes
                    ? updateInfo.notes.split(/\r?\n/).filter((s) => s.trim())
                    : ['包含体验优化与稳定性修复。']
                const lastLine = rawList.length > 1 ? rawList[rawList.length - 1].trim() : ''
                const closing = lastLine.startsWith('——') ? lastLine : ''
                const list = closing ? rawList.slice(0, -1) : rawList
                const lead = updateInfo.changelog && updateInfo.changelog.length > 0 && updateInfo.notes
                  ? updateInfo.notes.trim()
                  : ''
                const showLead = Boolean(lead && lead !== list[0]?.trim())
                return (
                  <>
                    {showLead && <p className="fl-update-lead">{lead}</p>}
                    <ul className="fl-hard-alert-list fl-update-changelog">
                      {list.map((line, i) => {
                        const colon = line.indexOf('：')
                        const hasLead = colon > 0 && colon <= 32
                        return (
                          <li key={i}>
                            {hasLead ? <><strong>{line.slice(0, colon)}</strong>{line.slice(colon)}</> : line}
                          </li>
                        )
                      })}
                    </ul>
                    {closing && <p className="fl-update-closing">{closing}</p>}
                  </>
                )
              })()}
            </div>
            <p className="fl-hard-alert-body">{updateInfo.native_upgrade && localUpgradeAvailable
              ? '织形将关闭当前窗口并打开升级向导。新版校验并能打开原工程后，才切换开始菜单入口。'
              : '请保存并关闭旧版，再将 Windows 安装包解压到新目录。原数据目录可以继续使用。'}</p>
            <div className="fl-hard-alert-actions">
              <button type="button" className="btn-secondary" disabled={launchingUpgrade} onClick={() => setUpdateModalOpen(false)}>稍后再说</button>
              {updateInfo.native_upgrade && localUpgradeAvailable ? <>
                <button type="button" className="btn-secondary" onClick={() => void openReleasePage()}>官方下载页</button>
                <button type="button" className="btn-primary" disabled={launchingUpgrade}
                  onClick={() => void startNativeUpgrade()}>更新并重启</button>
              </> : <button type="button" className="btn-primary" onClick={() => void openReleasePage()}>打开官方下载页</button>}
            </div>
          </div>
        </div>,
        document.body,
      )}
      {(!bootDismissed || onboardingOpen || (bootDismissed && splash)) && createPortal(
        <div
          className={
            'fl-boot-stage is-' +
            tone +
            (bootDone && !onboardingOpen && !(bootDismissed && splash) ? ' is-exiting' : '')
          }
          aria-hidden="true"
        >
          <BootBackdrop
            tone={tone}
            reducedMotion={!motion}
            centerDim={onboardingOpen && bootDone ? 0.22 : 0.28}
          />
        </div>,
        document.body,
      )}
      {onboardingOpen && createPortal(
        <Onboarding
          active={bootDone}
          tone={tone}
          reducedMotion={reduceMotion}
          changeTheme={changeTheme}
          onAcceptTerms={acceptTerms}
          onExit={closeNow}
          onFinish={() => setOnboardingOpen(false)}
        />,
        document.body,
      )}
      {termsOpen && createPortal(
        <div
          className="fl-hard-alert-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="使用约定与免责声明"
          onClick={() => setTermsOpen(false)}
        >
          <div ref={termsDialogRef} className="fl-hard-alert-card fl-reading-modal is-terms" onClick={(e) => e.stopPropagation()}>
            <div className="fl-hard-alert-head">
              <span className="fl-hard-alert-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M12 3 4 7v5c0 4.8 3.4 8.7 8 10 4.6-1.3 8-5.2 8-10V7l-8-4Zm0 6v4m0 3.5h.01" />
                </svg>
              </span>
              <strong className="fl-hard-alert-title">欢迎使用织形 Formloom · 使用约定与风险提示</strong>
            </div>
            <div className="fl-reading-scroll">
              <p className="fl-hard-alert-body">使用织形前，请知悉以下约定与风险提示：</p>
              <ul className="fl-hard-alert-list">
                <li><strong>非商业使用与手绘例外</strong>：本软件永久免费，禁止打包售卖本体。使用<strong>自动生图/拟合功能</strong>生成的结果（含在其基础上二次修图、微调的产物）仅供个人学习、交流与非商业用途，禁止有偿代制、倒卖或商业盈利；若创作者<strong>完全独立使用内置贴图编辑器或涂装编辑器进行人工手绘创作</strong>（不依赖自动生图），其原创作品权益归创作者本人所有，不受本非商用限制。</li>
                <li><strong>运行方式与账号风险</strong>：织形不挂载、不注入游戏进程，不修改运行内存，也不占用或模拟键鼠（支持后台运行），导出环节仅对本地存档文件进行读写，在机制上区别于传统内存注入或按键脚本类工具。但直接修改本地存档仍属第三方非官方操作，无法完全排除存档损坏、云同步冲突（尤其在游戏运行期间写入时）或官方风控/封禁风险，请务必提前备份并自行承担使用风险。</li>
                <li><strong>版权尊重与非官方声明</strong>：请仅导入拥有合法使用权的素材，切勿将机绘生成结果冒充纯手绘作品；本软件与 Playground Games / Turn 10 / Microsoft 无任何关联。</li>
              </ul>
            </div>
            <div className="fl-hard-alert-actions">
              <button
                type="button"
                className="btn-primary"
                onClick={() => setTermsOpen(false)}
              >
                我知道了
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}
      {app.workspaceRecovery && createPortal(
        <div ref={recoveryDialog} className="fl-hard-alert-backdrop" role="alertdialog" aria-modal="true"
          aria-label="恢复未保存的工程">
          <div className="fl-hard-alert-card">
            <strong className="fl-hard-alert-title">上次退出时有未保存的工程</strong>
            <p className="fl-hard-alert-body">「{app.workspaceRecovery.name}」有可恢复的编辑记录。
              恢复后，仍可继续编辑或另行保存。</p>
            <div className="fl-hard-alert-actions">
              <button type="button" className="btn-secondary" disabled={recoveryBusy}
                onClick={() => void resolveRecovery('discard')}>舍弃恢复内容</button>
              <button type="button" className="btn-primary" disabled={recoveryBusy}
                onClick={() => void resolveRecovery('recover')}>恢复工程</button>
            </div>
          </div>
        </div>, document.body,
      )}
      {exitRisks && createPortal(
        <div
          ref={exitDialog}
          className="fl-hard-alert-backdrop"
          role="alertdialog"
          aria-modal="true"
          aria-label="退出高危提醒"
        >
          <div className="fl-hard-alert-card" onClick={(e) => e.stopPropagation()}>
            <div className="fl-hard-alert-head">
              <span className="fl-hard-alert-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M12 9v4m0 4h.01M10.3 3.8 2.6 17.2A2 2 0 0 0 4.3 20h15.4a2 2 0 0 0 1.7-2.8L13.7 3.8a2 2 0 0 0-3.4 0Z" />
                </svg>
              </span>
              <strong className="fl-hard-alert-title">确认现在退出织形？</strong>
            </div>
            <p className="fl-hard-alert-body">{exitRisks.offline
              ? '本地引擎无法确认保存状态。仅关闭将保留可恢复的内容。'
              : '退出可能中断以下操作或丢失尚未保存的修改：'}</p>
            <ul className="fl-hard-alert-list">
              {exitRisks.risks.map((item) => <li key={item}>{item}</li>)}
            </ul>
            {exitRisks.project && <ProjectNameField value={exitRisks.project.name} disabled={exitBusy}
              change={(name) => {
                const project = exitRisks.project
                if (project) setExitRisks({ ...exitRisks, project: { ...project, name } })
              }} />}
            {exitRisks.editor && !exitRisks.editor.attached && <ProjectNameField label="贴图名称"
              value={exitRisks.editor.name || ''} disabled={exitBusy}
              change={(name) => {
                const editor = exitRisks.editor
                if (editor) setExitRisks({ ...exitRisks, editor: { ...editor, name } })
              }} />}
            <div className="fl-hard-alert-actions">
              <button
                type="button"
                className="btn-secondary"
                disabled={exitBusy}
                onClick={() => setExitRisks(null)}
              >
                {exitRisks.offline ? '返回重试' : '取消'}
              </button>
              {exitRisks.editable && (
                <button type="button" className="btn-primary" disabled={exitBusy} onClick={() => void acceptExit(true)}>
                  {exitRisks.editor && !exitRisks.editor.attached && !exitRisks.project ? '保存贴图并退出' : '保存工程并退出'}
                </button>
              )}
              <button
                type="button"
                className="btn-primary fl-btn-danger"
                disabled={exitBusy}
                onClick={() => void acceptExit(false)}
              >
                {exitRisks.offline ? '确认仅关闭' : exitRisks.editable ? '放弃更改并退出' : '仍要退出'}
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}
      <div className={'toast ' + (showToast ? 'show' : '')} role="status">
        {app.toast.text}
      </div>
      {!bootDismissed && <Splash tone={tone} motion={motion} ready={app.capabilityReady && !!caps && !app.bootError} done={bootDone}
        passthrough={app.capabilityReady && !!caps && !app.bootError && termsChecked && !onboardingOpen}
        error={app.bootError || undefined} retry={() => void app.boot(true)}
        skip={app.capabilityReady && !!caps && !app.bootError && !bootDone ? () => setElapsedAttempt(app.bootAttempt) : undefined} />}
      {bootDismissed && splash && <Splash key={'replay-' + splashKey}
        tone={tone} motion={motion} manual close={hideSplash} />}
    </>
  )
}
