import { version as appVersion } from '../package.json'
import { Check, TooltipLayer } from './controls'
import { Component, Fragment, Suspense, lazy, memo, useDeferredValue, useEffect, useLayoutEffect, useMemo, useState, useRef, useCallback, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { listen } from '@tauri-apps/api/event'
import { invoke } from '@tauri-apps/api/core'
import { describeMarkStage } from './useMarkPlayback'
import { installedEngine, markRoutes, portraitDevice, stripLeadingPortraitNotice } from './computeCapabilities'
import { useApp, activeJob, contrastForegroundForColor, defaultPageForSettings, finishedJob, jobState, pageAvailable, persist, recall, surfaceReadableAccentColor } from './store'
import { api, saveHostTheme } from './api'
import { appearanceKey } from './Appearance'
import { editorProjectsRemovedEvent } from './editorModel'
import { sideNames, type Data, type Page, type ThemeMode, type JobRef } from './types'
import { Seg, Icon, RailGlyph } from './ui'
import { staggerStyle } from './motion/MotionPrimitives'
import { StatusMark, LoadingIndicator, SwipeRow, usePresence, type MicroStatus, type SwipeAction } from './motion/MicroPrimitives'
import { JobStepTrack, StudioTasks } from './studioTasks'
import { EmptyStarterCard } from './EmptyStarterCard'
import { SeasonalAutoPopup, SeasonalBannerCard } from './SeasonalBannerCard'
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

const loadGarage = () => import('./Garage')
const loadArtwork = () => import('./Artwork')
const loadStudio = () => import('./Studio')
const loadMarks = () => import('./Marks')
const loadMarkLibrary = () => import('./MarkLibrary')
const loadExport = () => import('./Export')
const loadEditor = () => import('./Editor')
const loadLiveryLibrary = () => import('./livery3d/LiveryLibrary')
const loadLiveryEditor3D = () => import('./livery3d/LiveryEditor3D')
const loadTelemetry = () => import('./GarageTelemetry')

const PAGE_PRELOADERS: Partial<Record<Page, () => Promise<unknown>>> = {
  '01': loadGarage,
  '02': loadArtwork,
  '03': loadStudio,
  '04': loadMarks,
  library: loadMarkLibrary,
  '05': loadExport,
  '06': loadEditor,
  liveries: loadLiveryLibrary,
  livery3d: loadLiveryEditor3D,
  telemetry: loadTelemetry,
}
const preloadedPages = new Set<Page>()
function preloadPage(id: Page) {
  if (preloadedPages.has(id)) return
  const fn = PAGE_PRELOADERS[id]
  if (!fn) return
  preloadedPages.add(id)
  void fn().catch(() => { preloadedPages.delete(id) })
}

const Garage = lazy(() => loadGarage().then((m) => ({ default: m.Garage })))
const Artwork = lazy(() => loadArtwork().then((m) => ({ default: m.Artwork })))
const Generation = lazy(() => loadStudio().then((m) => ({ default: m.Generation })))
const Marks = lazy(() => loadMarks().then((m) => ({ default: m.Marks })))
const MarkLibrary = lazy(() => loadMarkLibrary().then((m) => ({ default: m.MarkLibrary })))
const Delivery = lazy(() => loadExport().then((m) => ({ default: m.Delivery })))
const Editor = lazy(() => loadEditor().then((m) => ({ default: m.Editor })))
const LiveryLibrary = lazy(() => loadLiveryLibrary().then((m) => ({ default: m.LiveryLibrary })))
const LiveryEditor3D = lazy(() => loadLiveryEditor3D().then((m) => ({ default: m.LiveryEditor3D })))
const GarageTelemetry = lazy(() => loadTelemetry().then((m) => ({ default: m.GarageTelemetry })))
import { markFailure } from './errorMessages'
import { formatUpgradeSummary, type UpdateInfo } from './Settings'
import { DiagnosticButton, FailureHelpActions } from './DiagnosticButton'
import { recordDiagnostic } from './diagnostics'
import { useModalFocus } from './useModalFocus'
import { BootBackdrop } from './BootBackdrop'
import { HomeSilkCorner } from './HomeSilkCorner'
import { Onboarding } from './Onboarding'
import { QuickStartPopover } from './QuickStartPopover'
import { ShortcutHelpModal } from './ShortcutHelpModal'
import { CommandPaletteModal } from './CommandPaletteModal'
import { ToastStack } from './ToastStack'
import {
  consumeUnverifiedExitDeletes,
  flushUndoableDeletesBeforeExit,
  getPendingDeleteKeys,
  hasPendingUndoableDeletes,
  isPendingDelete,
  scheduleUndoableDelete,
  subscribePendingDeletes,
} from './undoDelete'
import { EngineEvolutionModal } from './EngineEvolutionModal'
import { MarkEvolutionModal } from './MarkEvolutionModal'
import { DevChronicleModal } from './DevChronicleModal'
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

const BUILTIN_ACCENT_FG: Record<string, { light: '#111317' | '#FFFFFF'; dark: '#111317' | '#FFFFFF' }> = {
  red: { light: '#FFFFFF', dark: '#FFFFFF' },
  orange: { light: '#FFFFFF', dark: '#111317' },
  blue: { light: '#FFFFFF', dark: '#FFFFFF' },
  emerald: { light: '#FFFFFF', dark: '#111317' },
  violet: { light: '#FFFFFF', dark: '#FFFFFF' },
  mono: { light: '#FFFFFF', dark: '#111317' },
}

const KeepAlivePane = memo(
  function KeepAlivePane({
    id,
    active,
    children,
  }: {
    id: Page
    active: boolean
    children: ReactNode
  }) {
    return (
      <section
        id={id === 'settings' ? 'page-settings' : 'page-m' + id}
        aria-hidden={!active}
        className={'page ' + (active ? 'active' : '')}
      >
        {children}
      </section>
    )
  },
  (prev, next) => !prev.active && !next.active && prev.id === next.id,
)

function ToastHost() {
  return <ToastStack />
}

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
const SPLASH_FADE_MS = 780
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
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('keydown', key)
    }
  }, [manual, skip, done])
  const handleDismiss = manual ? close : skip
  return (
    <div className={'splash-overlay fl-splash-webgl is-' + tone + ' ' + (motion ? 'anim-play' : 'fl-splash-static') + (done ? ' done' : '') + (passthrough && done && !manual && !error ? ' is-passthrough' : '')}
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

const ONBOARDING_DONE_KEY = 'formloom:onboarding-done-v2'
const dispatchTelemetryDirty = () => {
  window.dispatchEvent(new Event('formloom:telemetry-dirty'))
}

function projectNameIssue(raw: string): string {
  const clean = raw.trim()
  if (!clean) return '名称不能为空'
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i)
    if (code < 32 || code === 0x7f) return '名称不能包含控制字符'
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < raw.length ? raw.charCodeAt(i + 1) : 0
      if (next >= 0xdc00 && next <= 0xdfff) i += 1
      else return '名称包含无效字符'
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return '名称包含无效字符'
    }
  }
  return ''
}

function formatFullDateTime(ts?: number): string {
  if (!ts) return ''
  const d = new Date(ts * 1000)
  if (Number.isNaN(d.getTime())) return ''
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  return `${y}-${m}-${day} ${hh}:${mm}`
}

function ProjectNameField({ value, disabled, change, label = '工程名称' }: {
  value: string; disabled: boolean; change: (value: string) => void; label?: string
}) {
  const issue = projectNameIssue(value)
  return (
    <label style={{ display: 'grid', gap: 6, width: '100%' }}>
      <span className="section-meta">{label}</span>
      <input
        className={'text-input' + (issue ? ' is-invalid' : '')}
        value={value}
        disabled={disabled}
        maxLength={100}
        aria-invalid={issue ? 'true' : undefined}
        onChange={(event) => change(event.target.value)}
      />
      {issue && <span className="fl-field-error">{issue}</span>}
    </label>
  )
}

function Projects({ resume }: { resume: () => void }) {
  const { page, project, settings, jobs, openProject, setProject, notify, go, openEditor, projectSwitchStatus, discardCurrentWorkspace,
    saveWorkspace, createProject, editorWorkspace, saveEditor, discardStandaloneEditor } = useApp(),
    [projTab, setProjTab] = useState<'projects' | 'liveries' | 'stickers'>('projects'),
    [liveryDrafts, setLiveryDrafts] = useState<LiveryDocument[] | null>(null),
    [liveryErr, setLiveryErr] = useState(''),
    [stickerDrafts, setStickerDrafts] = useState<Data[] | null>(null),
    [stickerNextBefore, setStickerNextBefore] = useState<number | null>(null),
    [stickerTotal, setStickerTotal] = useState<number | null>(null),
    [stickerLoadingMore, setStickerLoadingMore] = useState(false),
    [stickerErr, setStickerErr] = useState(''),
    [rows, setRows] = useState<Data[] | null>(null),
    rowsRef = useRef<Data[] | null>(null),
    liveryDraftsRef = useRef<LiveryDocument[] | null>(null),
    stickerDraftsRef = useRef<Data[] | null>(null),
    [err, error] = useState(''),
    [reloadSeq, setReloadSeq] = useState(0),
    [liveryReloadSeq, setLiveryReloadSeq] = useState(0),
    [stickerReloadSeq, setStickerReloadSeq] = useState(0),
    [opening, setOpening] = useState(false),
    [query, setQuery] = useState(''),
    [filter, setFilter] = useState<'all' | 'vehicle' | 'standalone'>('all'),
    [menu, setMenu] = useState<{ x: number; y: number; row: Data; anchor?: HTMLButtonElement } | null>(null),
    [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null),
    [confirmDel, setConfirmDel] = useState<{ rows: Data[]; reason?: 'cleanup' } | null>(null),
    [pendingDraftDeleteTick, setPendingDraftDeleteTick] = useState(0),
    [batch, setBatch] = useState(false),
    [selected, setSelected] = useState<Set<string>>(new Set()),
    [deleting, setDeleting] = useState(false),
    [change, setChange] = useState<{ target: Data | null; source: Data | null; revision: number;
      editor?: NonNullable<typeof editorWorkspace>; name: string; editorName?: string; projectDirty: boolean } | null>(null),
    [busyId, setBusyId] = useState('')
  const editorWorkspaceIdRef = useRef<string | undefined>(editorWorkspace?.id)
  editorWorkspaceIdRef.current = editorWorkspace?.id
  rowsRef.current = rows
  liveryDraftsRef.current = liveryDrafts
  stickerDraftsRef.current = stickerDrafts

  // Refresh drafts if MarkLibrary committed a 2D draft deletion while Projects is kept alive
  useEffect(() => {
    const onExternalDraftDeleted = (e: Event) => {
      const ids = (e as CustomEvent<string[]>).detail
      if (!Array.isArray(ids) || !ids.length) return
      const removed = new Set(ids.map(String))
      setStickerDrafts((prev) => {
        if (!prev) return prev
        const next = prev.filter((x) => !removed.has(String(x.id)))
        const delta = prev.length - next.length
        if (delta > 0) {
          setStickerTotal((tot) => (tot != null ? Math.max(0, tot - delta) : tot))
        }
        return next
      })
    }
    window.addEventListener('formloom:sticker-drafts-deleted', onExternalDraftDeleted)
    return () => window.removeEventListener('formloom:sticker-drafts-deleted', onExternalDraftDeleted)
  }, [])

  useEffect(() => subscribePendingDeletes(() => setPendingDraftDeleteTick((n) => n + 1)), [])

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
        if (!live) return
        if (rowsRef.current !== null) {
          notify('刷新工程列表失败 · ' + String(e))
        } else {
          error(String(e))
        }
      })
    return () => {
      live = false
    }
  }, [page, project?.id, reloadSeq, notify])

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
      if (page === 'projects') {
        setReloadSeq((s) => s + 1)
        setLiveryReloadSeq((s) => s + 1)
        setStickerReloadSeq((s) => s + 1)
      }
    }
    window.addEventListener(LIVERY_LIBRARY_REFRESH_EVENT, onRefresh)
    return () => window.removeEventListener(LIVERY_LIBRARY_REFRESH_EVENT, onRefresh)
  }, [page])

  // Load 3D livery drafts when opening Projects workspace
  useEffect(() => {
    if (page !== 'projects') return
    let live = true
    setLiveryErr('')
    void listLiveryDocuments()
      .then((res) => {
        if (live) {
          setLiveryErr('')
          setLiveryDrafts(res.documents || [])
        }
      })
      .catch((e) => {
        if (!live) return
        if (liveryDraftsRef.current !== null) {
          notify('刷新整车涂装草稿失败 · ' + String(e))
        } else {
          setLiveryErr(String(e))
        }
      })
    return () => {
      live = false
    }
  }, [page, reloadSeq, liveryReloadSeq, notify])

  // Load 2D sticker drafts with next_before cursor pagination
  useEffect(() => {
    if (page !== 'projects') return
    let live = true
    setStickerErr('')
    void api<{ items?: Data[]; total?: number; next_before?: number | null }>('/editor/documents?limit=100')
      .then((res) => {
        if (live) {
          setStickerErr('')
          const items = res.items || []
          setStickerDrafts(items)
          setStickerNextBefore(typeof res.next_before === 'number' ? res.next_before : null)
          setStickerTotal(typeof res.total === 'number' ? res.total : items.length)
        }
      })
      .catch((e) => {
        if (!live) return
        if (stickerDraftsRef.current !== null) {
          notify('刷新贴图草稿失败 · ' + String(e))
        } else {
          setStickerErr(String(e))
        }
      })
    return () => {
      live = false
    }
  }, [page, reloadSeq, stickerReloadSeq, notify])

  const loadMoreStickers = async () => {
    if (stickerLoadingMore || stickerNextBefore == null) return
    setStickerLoadingMore(true)
    try {
      const res = await api<{ items?: Data[]; total?: number; next_before?: number | null }>(
        `/editor/documents?limit=100&before=${encodeURIComponent(String(stickerNextBefore))}`,
      )
      const incoming = res.items || []
      setStickerDrafts((prev) => {
        const list = prev ? [...prev] : []
        const seen = new Set(list.map((d) => String(d.id)))
        for (const item of incoming) {
          if (!seen.has(String(item.id))) list.push(item)
        }
        return list
      })
      setStickerNextBefore(typeof res.next_before === 'number' ? res.next_before : null)
      if (typeof res.total === 'number') setStickerTotal(res.total)
    } catch (e) {
      notify('加载更多贴图草稿失败 · ' + String(e))
    } finally {
      setStickerLoadingMore(false)
    }
  }

  const dialog = useRef<HTMLElement>(null)
  const deleteDialog = useRef<HTMLDivElement>(null)
  const switchDialog = useRef<HTMLDivElement>(null)
  const menuBox = useRef<HTMLDivElement>(null)
  useModalFocus(deleteDialog, page === 'projects' && !!confirmDel, () => { if (!deleting) setConfirmDel(null) })
  useModalFocus(switchDialog, page === 'projects' && !!change, () => { if (!opening) setChange(null) })
  useEffect(() => {
    if (page !== 'projects') {
      setMenu(null)
      setRenaming(null)
      setChange(null)
      setConfirmDel(null)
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
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing) return
      e.preventDefault()
      e.stopPropagation()
      setMenu(null)
    }
    window.addEventListener('pointerdown', dismiss)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('pointerdown', dismiss)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [menu])

  const deferredQuery = useDeferredValue(query)
  const needle = deferredQuery.trim().toLowerCase()
  const filtered = useMemo(() => {
    if (projTab !== 'projects') return []
    return (rows || []).map((row) =>
      project && project.id === row.id && project.revision >= row.revision
        ? { ...row, name: project.name, revision: project.revision, updated: project.updated }
        : row,
    ).filter((p) => {
      const isVeh = Boolean(p.vehicle?.ordinal)
      if (filter === 'vehicle' && !isVeh) return false
      if (filter === 'standalone' && isVeh) return false
      if (!needle) return true
      const text = `${p.name || ''} ${p.vehicle?.model || ''} ${p.vehicle?.display_name || ''} ${p.vehicle?.short_en || ''}`.toLowerCase()
      return text.includes(needle)
    })
  }, [projTab, rows, project, filter, needle])

  const visibleLiveryDrafts = useMemo(() => {
    void pendingDraftDeleteTick
    if (!liveryDrafts) return null
    return liveryDrafts.filter((d) => !isPendingDelete(`livery-draft:${d.id}`))
  }, [liveryDrafts, pendingDraftDeleteTick])

  const visibleStickerDrafts = useMemo(() => {
    void pendingDraftDeleteTick
    if (!stickerDrafts) return null
    const batchIds = new Set<string>()
    for (const batchKey of getPendingDeleteKeys('mark-draft-batch:')) {
      for (const id of batchKey.slice('mark-draft-batch:'.length).split(',')) {
        if (id) batchIds.add(id)
      }
    }
    return stickerDrafts.filter((d) => {
      const id = String(d.id)
      return !isPendingDelete(`mark-draft:${id}`) && !batchIds.has(id)
    })
  }, [stickerDrafts, pendingDraftDeleteTick])

  const filteredLiveries = useMemo(() => {
    if (projTab !== 'liveries') return []
    return (visibleLiveryDrafts || []).filter((d) => {
      if (!needle) return true
      const text = `${d.name || ''} ${d.vehicle?.display_name || ''} ${d.vehicle?.ordinal || ''}`.toLowerCase()
      return text.includes(needle)
    })
  }, [projTab, visibleLiveryDrafts, needle])

  const filteredStickers = useMemo(() => {
    if (projTab !== 'stickers') return []
    return (visibleStickerDrafts || []).filter((d) => {
      if (!needle) return true
      const text = `${d.name || ''} ${d.source_kind || ''} ${d.id || ''}`.toLowerCase()
      return text.includes(needle)
    })
  }, [projTab, visibleStickerDrafts, needle])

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
    if ((window as Data).__FORMLOOM_PATCH_RUNNING__ || (window as Data).__FORMLOOM_PATCH_DIRTY__) {
      notify('局部精修尚在运行或有未提交的选区，请先完成或关闭局部精修后再切换工程')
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
    if (!renaming || busyId) return
    const issue = projectNameIssue(renaming.name)
    if (issue) {
      notify(issue)
      return
    }
    const clean = renaming.name.trim()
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
  const currentHasRunningJob = Boolean(
    project?.id &&
      jobs.some(
        (j) =>
          activeJob(jobState(j.row)) &&
          (j.row.studio?.project === project.id || j.row.uiProject === project.id),
      ),
  )
  const checkCurrentProjectDeletable = async (): Promise<string | null> => {
    if (!project?.id) return null
    if (currentHasRunningJob || (window as Data).__FORMLOOM_PATCH_RUNNING__) {
      return '当前工程还有运行中的生成或补画任务，请等待结束或取消后再删除'
    }
    if ((window as Data).__FORMLOOM_ARTWORK_DIRTY__ || (window as Data).__FORMLOOM_PATCH_DIRTY__) {
      return '当前工程还有未应用的抠图或局部精修修改，请先处理后再删除'
    }
    if (editorWorkspace?.dirty && editorWorkspace.project === project.id) {
      return '当前工程在贴图编辑器中仍有未保存的修改，请先保存或舍弃后再删除'
    }
    try {
      const status = await projectSwitchStatus(project.id)
      if (status.dirty) {
        return '当前工程有未保存的修改，请先保存或舍弃修改后再删除'
      }
    } catch (e) {
      return '无法核对当前工程保存状态 · ' + String(e)
    }
    return null
  }
  const toggleSelected = (id: string) => {
    if (id === project?.id || deleting) return
    setSelected((before) => {
      const after = new Set(before)
      if (after.has(id)) after.delete(id)
      else after.add(id)
      return after
    })
  }
  const checkLiveryDraftDeletable = (docId: string): string | null => {
    const activeLiveryId = (window as Data).__FORMLOOM_LIVERY3D_ACTIVE_ID__
    if (activeLiveryId && activeLiveryId === docId) {
      return (window as Data).__FORMLOOM_LIVERY3D_DIRTY__
        ? '涂装编辑器正在编辑此草稿且有未保存修改，请先保存或切换其他涂装后再删除'
        : '涂装编辑器当前正打开此草稿，请先关闭或切换其他涂装后再删除'
    }
    return null
  }
  const scheduleLiveryDraftDelete = (doc: LiveryDocument) => {
    const blocked = checkLiveryDraftDeletable(doc.id)
    if (blocked) {
      notify(blocked)
      return
    }
    const key = `livery-draft:${doc.id}`
    if (isPendingDelete(key)) return
    const label = doc.name || '未命名整车涂装'
    const detail = [doc.vehicle?.display_name || '整车涂装', `${doc.total_layers ?? 0} 层`]
      .filter(Boolean)
      .join(' · ')
    scheduleUndoableDelete({
      key,
      label: `已删除整车涂装草稿「${label}」`,
      detail,
      durationMs: 5000,
      payload: doc,
      onOptimisticRemove: () => {
        setPendingDraftDeleteTick((n) => n + 1)
      },
      onRestore: () => {
        setPendingDraftDeleteTick((n) => n + 1)
      },
      onCommit: async () => {
        const commitBlocked = checkLiveryDraftDeletable(doc.id)
        if (commitBlocked) throw new Error(commitBlocked)
        await deleteLiveryDocument(doc.id, doc.revision)
        setLiveryDrafts((prev) => prev?.filter((x) => x.id !== doc.id) ?? null)
        dispatchLiveryLibraryRefresh()
        dispatchTelemetryDirty()
      },
      onCommitSuccess: () => {
        setPendingDraftDeleteTick((n) => n + 1)
      },
      onCommitError: () => {
        setPendingDraftDeleteTick((n) => n + 1)
      },
    })
  }
  const scheduleStickerDraftDelete = (doc: Data, title: string) => {
    const id = String(doc.id)
    if (editorWorkspaceIdRef.current === id) {
      notify('当前正在编辑此草稿，请先切换或关闭后再删除')
      return
    }
    const key = `mark-draft:${id}`
    if (isPendingDelete(key)) return
    const expectedRevision = typeof doc.revision === 'number' ? doc.revision : undefined
    if (expectedRevision === undefined) {
      notify('贴图草稿缺少版本号，已为您刷新列表，请刷新后再删除')
      setStickerReloadSeq((n) => n + 1)
      return
    }
    const detail =
      typeof doc.layer_count === 'number'
        ? `${doc.layer_count} 层 · r${expectedRevision}`
        : `r${expectedRevision}`
    scheduleUndoableDelete({
      key,
      label: `已删除贴图草稿「${title}」`,
      detail,
      durationMs: 5000,
      payload: doc,
      onOptimisticRemove: () => {
        setPendingDraftDeleteTick((n) => n + 1)
      },
      onRestore: () => {
        setPendingDraftDeleteTick((n) => n + 1)
      },
      onCommit: async () => {
        if (editorWorkspaceIdRef.current === id) {
          throw new Error('当前正在编辑此草稿，无法删除')
        }
        await api(
          '/editor/documents/' + encodeURIComponent(id) + '/delete',
          { revision: expectedRevision },
        )
        setStickerDrafts((prev) => prev?.filter((x) => String(x.id) !== id) ?? null)
        setStickerTotal((prev) => (prev != null ? Math.max(0, prev - 1) : prev))
        window.dispatchEvent(new CustomEvent('formloom:sticker-drafts-deleted', { detail: [id] }))
        dispatchTelemetryDirty()
      },
      onCommitSuccess: () => {
        setPendingDraftDeleteTick((n) => n + 1)
      },
      onCommitError: () => {
        setPendingDraftDeleteTick((n) => n + 1)
        setStickerReloadSeq((n) => n + 1)
      },
    })
  }
  useEffect(() => {
    const unverified = consumeUnverifiedExitDeletes()
    if (unverified.length === 0) return
    setStickerReloadSeq((n) => n + 1)
    dispatchLiveryLibraryRefresh()
    notify('上次退出时有未确认的删除操作，已为您自动刷新最新列表以供核对')
  }, [notify])
  const executeDelete = async () => {
    if (!confirmDel || deleting) return
    setDeleting(true)
    const deleted = new Set<string>()
    const failed: string[] = []
    let cleanup = false
    let deletedCurrent = false
    for (const target of confirmDel.rows) {
      try {
        if (target.id === project?.id) {
          const reason = await checkCurrentProjectDeletable()
          if (reason) throw Error(reason)
        }
        const result = await api('/projects/' + target.id + '/delete', {})
        deleted.add(target.id)
        if (target.id === project?.id) deletedCurrent = true
        cleanup ||= !!result.cleanup_pending
      } catch (error) {
        failed.push(titleOf(target) + '：' + String(error))
      }
    }
    if (deleted.size) {
      window.dispatchEvent(new CustomEvent(editorProjectsRemovedEvent, { detail: deleted }))
      dispatchTelemetryDirty()
    }
    if (deletedCurrent) setProject(null)
    setRows((previous) => previous?.filter((row) => !deleted.has(row.id)) ?? null)
    setSelected((previous) => new Set([...previous].filter((id) => !deleted.has(id))))
    setConfirmDel(null)
    setDeleting(false)
    if (deleted.size === 0 && failed.length > 0) {
      notify('删除失败 · ' + failed.join('；'))
    } else {
      notify('已删除 ' + deleted.size + ' 份工程'
        + (cleanup ? '，占用中的文件将在下次启动时继续清理' : '')
        + (failed.length ? '，' + failed.length + ' 份未删除 · ' + failed.join('；') : ''))
    }
  }

  const projScrollRef = useRef<HTMLDivElement>(null)
  const [projRowHeight, setProjRowHeight] = useState(214)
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
  }, [page])
  useEffect(() => {
    if (projScrollRef.current) projScrollRef.current.scrollTop = 0
    setProjViewport((prev) => (prev.scrollTop === 0 ? prev : { ...prev, scrollTop: 0 }))
  }, [query, filter, projTab])
  const projGap = 10
  const projCols = Math.max(1, Math.floor((projViewport.width + projGap) / (188 + projGap)))
  const projRowStride = projRowHeight + projGap
  const projTotalRows = Math.ceil(filtered.length / projCols)
  useEffect(() => {
    if (projTab !== 'projects') return
    const totalHeight = Math.max(0, projTotalRows * projRowStride - projGap)
    const maxScroll = Math.max(0, totalHeight - projViewport.height)
    if (projViewport.scrollTop > maxScroll) {
      if (projScrollRef.current) projScrollRef.current.scrollTop = maxScroll
      setProjViewport((prev) => (prev.scrollTop <= maxScroll ? prev : { ...prev, scrollTop: maxScroll }))
    }
  }, [projTab, projTotalRows, projRowStride, projViewport.height, projViewport.scrollTop])
  const projStartRow = Math.max(0, Math.floor(projViewport.scrollTop / projRowStride) - 2)
  const projEndRow = Math.min(
    projTotalRows,
    Math.ceil((projViewport.scrollTop + projViewport.height) / projRowStride) + 2,
  )
  const visibleProjects = filtered.slice(projStartRow * projCols, projEndRow * projCols)
  const projTopPad = projStartRow * projRowStride
  const projBottomPad = Math.max(0, (projTotalRows - projEndRow) * projRowStride)
  const pendingStickerCount =
    stickerDrafts && visibleStickerDrafts
      ? Math.max(0, stickerDrafts.length - visibleStickerDrafts.length)
      : 0
  const adjustedStickerTotal =
    stickerTotal != null ? Math.max(0, stickerTotal - pendingStickerCount) : null
  const stickerTabCount = visibleStickerDrafts
    ? stickerNextBefore != null
      ? `${visibleStickerDrafts.length}+`
      : `${visibleStickerDrafts.length}`
    : ''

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
                setRenaming(null)
                setBatch(false)
                setSelected(new Set())
              }}
              options={[
                { value: 'projects', label: `痛车工程${rows ? ` (${rows.length})` : ''}` },
                { value: 'liveries', label: `整车涂装草稿${visibleLiveryDrafts ? ` (${visibleLiveryDrafts.length})` : ''}` },
                { value: 'stickers', label: `贴图草稿${stickerTabCount ? ` (${stickerTabCount})` : ''}` },
              ]}
            />
            {projTab === 'projects' && rows && filtered.length < rows.length && (
              <span className="section-meta dot-num">命中 {filtered.length} / {rows.length} 份</span>
            )}
            {projTab === 'liveries' && visibleLiveryDrafts && filteredLiveries.length < visibleLiveryDrafts.length && (
              <span className="section-meta dot-num">命中 {filteredLiveries.length} / {visibleLiveryDrafts.length} 套</span>
            )}
            {projTab === 'stickers' && visibleStickerDrafts && (filteredStickers.length < (adjustedStickerTotal ?? visibleStickerDrafts.length) || stickerNextBefore != null) && (
              <span className="section-meta dot-num">
                {filteredStickers.length} / {adjustedStickerTotal ?? visibleStickerDrafts.length} 组
                {stickerNextBefore != null ? `（已载入 ${visibleStickerDrafts.length}）` : ''}
              </span>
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
                data-tooltip={batch ? '退出批量删除模式后可新建工程' : undefined}
                onClick={() => void requestTarget(null)}
              >
                + 新建二维工程
              </button>
              {!batch && (() => {
                const emptyRows = (rows ?? []).filter(
                  (row) =>
                    row.id !== project?.id &&
                    !row.asset_count &&
                    !row.adopted_count &&
                    !row.mark_count &&
                    !row.has_custom_appearance &&
                    !appearanceKey(row.vehicle?.appearance) &&
                    !row.has_palette,
                )
                if (!emptyRows.length) return null
                return (
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={deleting}
                    onClick={() => { setMenu(null); setRenaming(null); setConfirmDel({ rows: emptyRows, reason: 'cleanup' }) }}
                  >
                    清理空工程（{emptyRows.length}）
                  </button>
                )
              })()}
              <button type="button" className="btn-secondary" disabled={!rows || deleting}
                onClick={() => { setMenu(null); setRenaming(null); setSelected(new Set()); setBatch(!batch) }}>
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
                      onClick={() => setConfirmDel({ rows: rows?.filter((row) => selected.has(row.id) && row.id !== project?.id) ?? [] })}>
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
          liveryErr && !liveryDrafts ? (
            <div className="fl-empty">
              <div style={{ display: 'grid', justifyItems: 'center', gap: 10 }}>
                <span>读取整车涂装草稿失败 · {liveryErr}</span>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => {
                    setLiveryErr('')
                    setLiveryReloadSeq((n) => n + 1)
                  }}
                >
                  重试
                </button>
              </div>
            </div>
          ) : !visibleLiveryDrafts ? (
            <div className="fl-empty"><LoadingIndicator label="读取整车涂装草稿中…" size={16} showBar /></div>
          ) : filteredLiveries.length === 0 ? (
            <EmptyStarterCard
              kicker={visibleLiveryDrafts.length === 0 ? 'LIVERY DRAFTS' : 'NO MATCHES'}
              title={visibleLiveryDrafts.length === 0 ? '还没有本地 3D 涂装草稿' : '没有匹配的整车涂装草稿'}
              description={
                visibleLiveryDrafts.length === 0
                  ? '可以在涂装库里打开任意游戏涂装继续精修，或直接打开涂装编辑器新建一套整车作品。'
                  : '试试换个关键词，或者清空筛选查看全部草稿。'
              }
              actions={
                visibleLiveryDrafts.length === 0
                  ? [
                      ...(pageAvailable('livery3d', settings)
                        ? [{ label: '打开涂装编辑器', primary: true, onClick: () => go('livery3d') }]
                        : []),
                      ...(pageAvailable('liveries', settings)
                        ? [{ label: '前往涂装库', onClick: () => go('liveries') }]
                        : []),
                    ]
                  : [{ label: '清空搜索', primary: true, onClick: () => setQuery('') }]
              }
            />
          ) : (
            <div
              className="fl-proj-grid"
              style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(188px, 1fr))' }}
            >
              {filteredLiveries.map((doc) => (
                <div
                  key={doc.id}
                  className="fl-proj-card"
                  role="button"
                  tabIndex={0}
                  onClick={() => {
                    if (!pageAvailable('livery3d', settings)) {
                      notify('当前工作区模式未开启「涂装编辑器」，请在「设置」切换工作区模式或在自定义模式中勾选开启')
                      return
                    }
                    dispatchLivery3DTransfer({ kind: 'open_document', documentId: doc.id })
                    go('livery3d')
                  }}
                  onKeyDown={(e) => {
                    if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                      if (e.key === ' ') e.preventDefault()
                      if (!pageAvailable('livery3d', settings)) {
                        notify('当前工作区模式未开启「涂装编辑器」，请在「设置」切换工作区模式或在自定义模式中勾选开启')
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
                      <span className="fl-proj-slot-badge">已绑游戏槽</span>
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
                          formatFullDateTime(typeof doc.updated_at === 'number' ? doc.updated_at : undefined) ||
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
                          scheduleLiveryDraftDelete(doc)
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
          stickerErr && !stickerDrafts ? (
            <div className="fl-empty">
              <div style={{ display: 'grid', justifyItems: 'center', gap: 10 }}>
                <span>读取贴图草稿失败 · {stickerErr}</span>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => {
                    setStickerErr('')
                    setStickerReloadSeq((n) => n + 1)
                  }}
                >
                  重试
                </button>
              </div>
            </div>
          ) : !visibleStickerDrafts ? (
            <div className="fl-empty"><LoadingIndicator label="读取贴图草稿中…" size={16} showBar /></div>
          ) : filteredStickers.length === 0 ? (
            <EmptyStarterCard
              kicker={visibleStickerDrafts.length === 0 ? 'STICKER DRAFTS' : 'NO MATCHES'}
              title={visibleStickerDrafts.length === 0 ? '还没有保存的 2D 贴图草稿' : '没有匹配的贴图草稿'}
              description={
                visibleStickerDrafts.length === 0
                  ? '在贴图编辑器中绘制或精修任意贴图并保存，草稿会归档在这里方便随时续画。'
                  : stickerNextBefore != null
                    ? '当前已载入的贴图草稿里没有匹配项，可以加载更多历史草稿或清空搜索。'
                    : '试试换个关键词，或者清空搜索查看全部贴图草稿。'
              }
              actions={
                visibleStickerDrafts.length === 0
                  ? [
                      ...(pageAvailable('06', settings)
                        ? [{ label: '新建空白贴图', primary: true, onClick: () => openEditor({ kind: 'blank' }) }]
                        : []),
                      ...(pageAvailable('library', settings)
                        ? [{ label: '前往贴图库', onClick: () => go('library') }]
                        : []),
                    ]
                  : [
                      ...(stickerNextBefore != null
                        ? [{ label: stickerLoadingMore ? '加载中…' : '加载更多贴图草稿', primary: true, disabled: stickerLoadingMore, onClick: () => void loadMoreStickers() }]
                        : []),
                      { label: '清空搜索', primary: stickerNextBefore == null, onClick: () => setQuery('') },
                    ]
              }
            />
          ) : (
            <>
              <div
                className="fl-proj-grid"
                style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(188px, 1fr))' }}
              >
                {filteredStickers.map((doc) => {
                  const title = String(doc.name || doc.source_name || `贴图草稿 ${String(doc.id).slice(0, 6)}`)
                  const metaText = `${typeof doc.layer_count === 'number' ? `${doc.layer_count} 层` : '贴图草稿'}${doc.updated_at ? ` · ${formatRelTime(doc.updated_at)}` : ''}`
                  const metaTip = [
                    typeof doc.layer_count === 'number' ? `${doc.layer_count} 层` : '贴图草稿',
                    formatFullDateTime(typeof doc.updated_at === 'number' ? doc.updated_at : undefined),
                  ].filter(Boolean).join(' · ')
                  return (
                    <div
                      key={doc.id}
                      className="fl-proj-card"
                      role="button"
                      tabIndex={0}
                      onClick={() => openEditor({ document: doc.id })}
                      onKeyDown={(e) => {
                        if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                          if (e.key === ' ') e.preventDefault()
                          openEditor({ document: doc.id })
                        }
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
                          <span className="section-meta dot-num" data-tooltip={metaTip}>
                            {metaText}
                          </span>
                          <button
                            type="button"
                            className="btn-secondary btn-compact"
                            onClick={(e) => {
                              e.stopPropagation()
                              scheduleStickerDraftDelete(doc, title)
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
              {stickerNextBefore != null && (
                <div style={{ display: 'flex', justifyContent: 'center', padding: '14px 0 6px' }}>
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={stickerLoadingMore}
                    onClick={() => void loadMoreStickers()}
                  >
                    {stickerLoadingMore
                      ? '加载中…'
                      : `加载更多贴图草稿（已载入 ${visibleStickerDrafts.length}${adjustedStickerTotal != null ? ` / ${adjustedStickerTotal}` : ''}）`}
                  </button>
                </div>
              )}
            </>
          )
        ) : err && !rows ? (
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
          <EmptyStarterCard
            kicker={rows.length === 0 ? 'READY TO CREATE' : 'NO MATCHES'}
            title={rows.length === 0 ? '还没有保存的痛车工程' : '没有匹配的工程'}
            description={
              rows.length === 0
                ? '可以从选车排雷绑定一辆实车开始整车痛车，或者直接新建一份二维立绘工程快速出图。'
                : '试试调整筛选分类或清空搜索词，查看全部已保存工程。'
            }
            actions={
              rows.length === 0
                ? [
                    { label: '新建二维立绘工程', primary: true, onClick: () => void requestTarget(null) },
                    ...(pageAvailable('01', settings)
                      ? [{ label: '去选车排雷', onClick: () => go('01') }]
                      : []),
                  ]
                : [
                    {
                      label: '清除筛选与搜索',
                      primary: true,
                      onClick: () => {
                        setQuery('')
                        setFilter('all')
                      },
                    },
                  ]
            }
          />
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
                    if (node && node.offsetHeight >= 140 && Math.abs(node.offsetHeight - projRowHeight) > 2) {
                      setProjRowHeight(node.offsetHeight)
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
                    if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ') && renaming?.id !== p.id) {
                      if (e.key === ' ') e.preventDefault()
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
                        <span>当前</span>
                      </span>
                    )}
                    {batch ? <span
                      className="fl-proj-select"
                      data-tooltip={isCurrent ? '当前工程不参与批量删除，可在操作菜单单独删除' : undefined}
                      onClick={(e) => e.stopPropagation()}
                    ><Check
                      aria-label={'选择 ' + title}
                      disabled={isCurrent || deleting}
                      checked={selected.has(p.id)}
                      onChange={() => toggleSelected(p.id)}
                    /></span> : <button
                      type="button"
                      className="fl-proj-more"
                      aria-label="工程操作"
                      data-tooltip="工程操作"
                      aria-expanded={menu?.row.id === p.id}
                      onClick={(e) => openMenu(e, p)}
                      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') e.stopPropagation() }}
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
                          className={'text-input' + (projectNameIssue(renaming.name) ? ' is-invalid' : '')}
                          autoFocus
                          maxLength={100}
                          aria-invalid={projectNameIssue(renaming.name) ? 'true' : undefined}
                          value={renaming.name}
                          onChange={(e) => setRenaming({ id: p.id, name: e.target.value })}
                          onKeyDown={(e) => {
                            if (e.key === 'Escape') {
                              e.stopPropagation()
                              setRenaming(null)
                            }
                          }}
                        />
                        <button
                          type="submit"
                          className="btn-primary btn-compact"
                          disabled={Boolean(projectNameIssue(renaming.name)) || busyId === p.id}
                        >
                          保存
                        </button>
                        <button
                          type="button"
                          className="btn-secondary btn-compact"
                          disabled={busyId === p.id}
                          onClick={() => setRenaming(null)}
                        >
                          取消
                        </button>
                      </form>
                    ) : (
                      <strong className="fl-proj-title" data-tooltip={title}>{title}</strong>
                    )}
                    <span className="fl-proj-sub" data-tooltip={isVeh && p.vehicle?.model && p.vehicle.model !== title ? p.vehicle.model : undefined}>
                      {isVeh ? (p.vehicle?.model && p.vehicle.model !== title ? p.vehicle.model : '3D 车壳') : (title === '二维立绘' ? '独立贴图' : '二维立绘')}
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
            className="btn-secondary fl-menu-danger"
            onClick={() => {
              const target = menu.row
              setMenu(null)
              if (target.id === project?.id) {
                void checkCurrentProjectDeletable().then((reason) => {
                  if (reason) {
                    notify(reason)
                    return
                  }
                  setConfirmDel({ rows: [target] })
                })
                return
              }
              setConfirmDel({ rows: [target] })
            }}
          >
            删除工程
          </button>
        </div>
      )}

      {page === 'projects' && confirmDel && createPortal(
        <div className="fl-scrim" onClick={() => { if (!deleting) setConfirmDel(null) }}>
          <div ref={deleteDialog} className="panel fl-confirm" role="alertdialog" aria-modal="true" aria-label="删除工程" onClick={(e) => e.stopPropagation()}>
            <strong>{confirmDel.reason === 'cleanup' ? `清理 ${confirmDel.rows.length} 份空工程？` : `删除 ${confirmDel.rows.length} 份工程？`}</strong>
            <span className="section-meta">
              {confirmDel.reason === 'cleanup'
                ? '以下工程未导入原图、未生成车标、未配置外观改件且未配色板（不含当前打开的工程）。确认后将永久删除这些空工程记录。'
                : '将永久删除以下工程及其专属生成文件。共享素材、外置原图、另存的 ZIP 和图库归档会保留。'}
            </span>
            <ul className="fl-proj-delete-list">
              {confirmDel.rows.map((row) => <li key={row.id}>{titleOf(row)}</li>)}
            </ul>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="btn-secondary" disabled={deleting} onClick={() => setConfirmDel(null)}>取消</button>
              <button
                type="button"
                className="btn-primary fl-btn-danger"
                disabled={deleting || confirmDel.rows.length === 0}
                onClick={() => void executeDelete()}
              >
                {deleting ? '删除中…' : '确认删除'}
              </button>
            </div>
          </div>
        </div>, document.body,
      )}
      {page === 'projects' && change && createPortal(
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
              <button
                type="button"
                className="btn-primary"
                disabled={
                  opening ||
                  (change.projectDirty && Boolean(projectNameIssue(change.name))) ||
                  (change.editorName !== undefined && Boolean(projectNameIssue(change.editorName)))
                }
                onClick={() => void finishSwitch(true)}
              >
                保存并切换
              </button>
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
  unreachable: '状态失联',
}
function Queue({
  close,
  act,
  onMark,
  exiting = false,
}: {
  close: () => void
  act: (j: JobRef, a: 'first' | 'cancel') => void
  onMark: (id: string, scope: string) => void
  exiting?: boolean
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
      className={'panel queue-drawer open fl-drawer-slide' + (exiting ? ' is-exiting' : '')}
      role="region"
      aria-label="生图任务队列"
    >
      <div className="section-head">
        <span className="section-title">生图队列</span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {jobs.length > 0 && (
            <span className="section-meta">{live.length} 项进行中 · 左滑操作</span>
          )}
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
                notify('当前工作区模式未开启「立绘生图」，请在「设置」切换工作区模式或在自定义模式中勾选开启')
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
                notify('当前工作区模式未开启「车标字标」，请在「设置」切换工作区模式或在自定义模式中勾选开启')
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
                  {st === 'failed' && (
                    <div style={{ marginTop: 6 }}>
                      <FailureHelpActions page={j.kind === 'mark' ? '04' : '03'} compact stopPropagation />
                    </div>
                  )}
                  {!finishedJob(j.row) && <JobStepTrack job={j} />}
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
    queuePresence = usePresence(queue, 155),
    quickPresence = usePresence(quickStart, 145),
    [quickPinnedState, setQuickPinnedState] = useState(false),
    [cancel, confirmCancel] = useState<JobRef | null>(null)
  const [maximized, setMaximized] = useState(false)
  const [exitRisks, setExitRisks] = useState<{
    risks: string[]; editable: boolean; documents: number; offline?: boolean
    artworkDirty?: boolean; liveryDirty?: boolean; hiddenProjectsDirty?: boolean; modelsInstalling?: boolean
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
  const completedJobKeysRef = useRef<Set<string> | null>(null)
  useEffect(() => {
    const doneKeys = new Set<string>()
    for (const j of jobs) {
      const st = jobState(j.row)
      if (['complete', 'completed', 'succeeded', 'finished', 'done'].includes(st)) {
        doneKeys.add(`${j.kind}:${j.id}`)
      }
    }
    if (completedJobKeysRef.current === null) {
      completedJobKeysRef.current = doneKeys
      return
    }
    let hasNewComplete = false
    for (const key of doneKeys) {
      if (!completedJobKeysRef.current.has(key)) {
        hasNewComplete = true
        break
      }
    }
    completedJobKeysRef.current = doneKeys
    if (hasNewComplete) dispatchTelemetryDirty()
  }, [jobs])
  const collectExitRisks = useCallback(() => {
    const risks: string[] = []
    const running = jobsRef.current.filter((j) => activeJob(jobState(j.row)))
    if (running.length > 0) {
      risks.push(`${running.length} 个生成任务正在运行`)
    }
    if ((window as Data).__FORMLOOM_MODELS_INSTALLING__) {
      risks.push('正在下载或补装本地 AI 模型')
    }
    if ((window as Data).__FORMLOOM_PATCH_RUNNING__) {
      risks.push('局部补画任务正在运行')
    }
    if ((window as Data).__FORMLOOM_ARTWORK_DIRTY__) {
      risks.push('抠图配色有未应用的修改（无法自动保存，请先返回应用或清空）')
    }
    if ((window as Data).__FORMLOOM_PATCH_DIRTY__) {
      risks.push('局部精修工作台有未提交的圈选区域')
    }
    if ((window as Data).__FORMLOOM_EDITOR_DIRTY__) {
      risks.push('贴图编辑器有未保存的图层修改')
    }
    if ((window as Data).__FORMLOOM_LIVERY3D_DIRTY__) {
      risks.push('涂装编辑器有未保存的漆面或图层修改')
    }
    return risks
  }, [])
  const closeNow = useCallback(() => {
    try {
      const flush = (window as Data).__FORMLOOM_FLUSH_EDITOR_DRAFT__
      if (typeof flush === 'function') flush()
    } catch {}
    if (!isTauriEnv() || forceExitRef.current) return
    forceExitRef.current = true
    const destroyWindow = () => {
      void invoke('arm_close_guard', { armed: false }).catch(() => {})
      const win = getCurrentWindow()
      void win.destroy().catch(() => win.close().catch(() => {}))
    }
    if (hasPendingUndoableDeletes()) {
      void flushUndoableDeletesBeforeExit(1500).finally(destroyWindow)
      return
    }
    destroyWindow()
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
      const artworkDirty = Boolean((window as Data).__FORMLOOM_ARTWORK_DIRTY__)
      const modelsInstalling = Boolean((window as Data).__FORMLOOM_MODELS_INSTALLING__)
      const editorDirty = Boolean((window as Data).__FORMLOOM_EDITOR_DIRTY__)
      let liveryDirty = Boolean((window as Data).__FORMLOOM_LIVERY3D_DIRTY__)
      const work = readyToInspect.current ? await getExitWork()
        : { projects: 0, documents: 0, controls: false, cleanup: false, project: undefined }
      if (!liveryDirty && Boolean((window as Data).__FORMLOOM_LIVERY3D_DIRTY__)) {
        liveryDirty = true
        risks.push('涂装编辑器尚有未保存的整车漆面或图层修改，直接退出将丢失未保存内容')
      }
      const doc = app.editorWorkspace
      const editor = doc?.dirty
        ? { id: doc.id, name: doc.name || '未命名贴图', attached: !!doc.project, projectId: doc.project }
        : undefined
      const boundProject = editor?.attached && project && doc?.project === project.id
        ? { id: project.id, revision: project.revision, name: project.name } : undefined
      const resolvedProject = work.project ?? boundProject
      const hiddenProjectsDirty = work.projects > 0 && !resolvedProject
      if (hiddenProjectsDirty) {
        risks.push('车库中存在其他尚未保存的工程修改，请先切回对应工程手动保存，或选择放弃更改')
      } else if (work.projects || work.controls) {
        risks.push('当前工程还有尚未保存的修改')
      }
      if (work.documents && !editorDirty) risks.push('贴图编辑器有尚未保存为草稿的内容')
      if ((window as Data).__FORMLOOM_EDITOR_RECOVERY_PENDING__) {
        const win = getCurrentWindow()
        void win.unminimize().catch(() => {})
        void win.show().catch(() => {})
        void win.setFocus().catch(() => {})
        if (go('06')) {
          notify('贴图编辑器有待恢复的草稿，请先在「贴图编辑器」处理后再退出织形')
          return
        }
        risks.push('贴图编辑器有待恢复的草稿，请先到「设置」开启贴图编辑器并处理，或选择仍要退出')
      }
      if (risks.length > 0) {
        const win = getCurrentWindow()
        void win.unminimize().catch(() => {})
        void win.show().catch(() => {})
        void win.setFocus().catch(() => {})
        setExitRisks({
          risks,
          editable: Boolean(editorDirty || liveryDirty || work.projects || work.documents || work.controls),
          documents: work.documents,
          artworkDirty,
          liveryDirty,
          hiddenProjectsDirty,
          modelsInstalling,
          project: resolvedProject,
          editor,
        })
      } else {
        if (work.cleanup) await finishExitWork(false)
        await flushUndoableDeletesBeforeExit()
        await discardEphemeralLiveryDrafts()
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
  }, [closeNow, collectExitRisks, finishExitWork, getExitWork, go, notify, app.editorWorkspace, app.workspaceRecovery, project])
  const acceptExit = async (save: boolean) => {
    if (!exitRisks || exitAction.current) return
    if (exitRisks.offline) {
      setExitRisks(null)
      closeNow()
      return
    }
    if (save) {
      if (exitRisks.modelsInstalling || (window as Data).__FORMLOOM_MODELS_INSTALLING__) {
        notify('正在下载 AI 运行模型，请等待下载完成后再退出')
        return
      }
      if (exitRisks.artworkDirty || (window as Data).__FORMLOOM_ARTWORK_DIRTY__) {
        notify('抠图配色还有未应用的修改，请先返回「抠图配色」应用或清空')
        return
      }
      if (exitRisks.hiddenProjectsDirty) {
        notify('存在未在当前打开的脏工程，请先切回工程列表手动保存，或选择放弃更改')
        return
      }
      if (exitRisks.project) {
        const issue = projectNameIssue(exitRisks.project.name)
        if (issue) {
          notify('工程名称无效：' + issue)
          return
        }
      }
      if (exitRisks.editor && !exitRisks.editor.attached) {
        const issue = projectNameIssue(exitRisks.editor.name || '')
        if (issue) {
          notify('贴图名称无效：' + issue)
          return
        }
      }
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
      if (readyToInspect.current) await finishExitWork(save, save ? exitRisks.project : undefined,
        save && editor ? { name: editor.attached ? undefined : editor.name, project: editorProject } : undefined)
      // Flush pending undoable deletes & clean up ephemeral 3D livery drafts before window teardown
      await flushUndoableDeletesBeforeExit()
      await discardEphemeralLiveryDrafts()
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
  const readOnboardingDone = useCallback(() => {
    try {
      const stored = localStorage.getItem(ONBOARDING_DONE_KEY)
      if (stored === '1') return true
      if (stored === null && recall<boolean>('termsAcceptedV2', false)) {
        localStorage.setItem(ONBOARDING_DONE_KEY, '1')
        return true
      }
    } catch { /* ignore storage restrictions */ }
    return false
  }, [])
  const markOnboardingDone = useCallback(() => {
    try { localStorage.setItem(ONBOARDING_DONE_KEY, '1') } catch {}
  }, [])
  const [termsChecked, setTermsChecked] = useState(() => recall<boolean>('termsAcceptedV2', false) && readOnboardingDone())
  const [termsError, setTermsError] = useState('')
  const [termsRetrySeq, setTermsRetrySeq] = useState(0)
  const [acceptedForUpdates, setAcceptedForUpdates] = useState(() => recall<boolean>('termsAcceptedV2', false))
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
      const collectUpgradeBlockers = (work?: { projects: number; documents: number; controls: boolean }) => {
        const list: string[] = []
        if (app.workspaceRecovery) list.push('有待恢复的痛车工程')
        if ((window as Data).__FORMLOOM_EDITOR_RECOVERY_PENDING__) list.push('贴图编辑器有待恢复的草稿')
        list.push(...collectExitRisks())
        if (work && (work.projects || work.controls)) list.push('痛车工程有尚未保存的修改')
        if (work && work.documents && !(window as Data).__FORMLOOM_EDITOR_DIRTY__) list.push('贴图编辑器有尚未保存为草稿的内容')
        return list
      }
      const preBlockers = collectUpgradeBlockers()
      if (preBlockers.length) {
        throw Error('暂无法升级，请先处理：' + preBlockers.join('；'))
      }
      const work = await getExitWork()
      const blockers = collectUpgradeBlockers(work)
      if (blockers.length) {
        throw Error('暂无法升级，请先处理：' + blockers.join('；'))
      }
      if (work.cleanup) await finishExitWork(false)
      const recheck = collectUpgradeBlockers()
      if (recheck.length) {
        throw Error('检测到新的未保存编辑或运行中任务，已取消更新：' + recheck.join('；'))
      }
      await discardEphemeralLiveryDrafts()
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
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false)
  const [quickEngineEvoOpen, setQuickEngineEvoOpen] = useState(false)
  const [quickMarkEvoOpen, setQuickMarkEvoOpen] = useState(false)
  const [quickChronicleOpen, setQuickChronicleOpen] = useState(false)
  const openShortcuts = useCallback(() => {
    hideQuick()
    setShortcutsOpen(true)
  }, [hideQuick])
  useEffect(() => () => {
    if (quickStartTimer.current != null) window.clearTimeout(quickStartTimer.current)
  }, [])
  const ultraTopMax =
    settings.ultraLayers && caps?.ultra_layers?.supported
      ? Math.min(30000, Number(caps.ultra_layers.max_capacity))
      : 0
  const carLabel = app.projectRestoring
    ? '正在恢复工程'
    : project?.vehicle?.ordinal ? project.vehicle.model || '已绑定车型' : '通用平面模式'
  const carMeasureRef = useRef<HTMLSpanElement>(null)
  const [carLabelWidth, setCarLabelWidth] = useState<number | undefined>(undefined)
  const measureCarLabel = useCallback(() => {
    const el = carMeasureRef.current
    if (!el) return
    const rectW = el.getBoundingClientRect().width
    const natural = Math.ceil(Math.max(rectW, el.scrollWidth)) + 2
    if (natural > 2) {
      const reserved = 560 + (ultraTopMax > 3000 ? 116 : 0)
      const cap = Math.max(100, Math.min(480, window.innerWidth - reserved))
      setCarLabelWidth(Math.min(natural, cap))
    }
  }, [ultraTopMax])
  useLayoutEffect(() => {
    measureCarLabel()
  }, [carLabel, measureCarLabel])
  useEffect(() => {
    let alive = true
    const onResize = () => { if (alive) measureCarLabel() }
    window.addEventListener('resize', onResize, { passive: true })
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(onResize) : null
    if (ro && carMeasureRef.current) ro.observe(carMeasureRef.current)
    void document.fonts?.ready.then(() => { if (alive) measureCarLabel() }).catch(() => {})
    const onFontsDone = () => { if (alive) measureCarLabel() }
    document.fonts?.addEventListener?.('loadingdone', onFontsDone)
    return () => {
      alive = false
      window.removeEventListener('resize', onResize)
      ro?.disconnect()
      document.fonts?.removeEventListener?.('loadingdone', onFontsDone)
    }
  }, [measureCarLabel])
  const [elapsedAttempt, setElapsedAttempt] = useState(-1)
  const [bootDismissed, setBootDismissed] = useState(false)
  const [hasBootedOnce, setHasBootedOnce] = useState(false)
  const [bootMountReady, setBootMountReady] = useState(false)
  useEffect(() => {
    if (caps && !hasBootedOnce) setHasBootedOnce(true)
  }, [caps, hasBootedOnce])
  useEffect(() => {
    if (!bootDismissed) return
    const timer = window.setTimeout(() => {
      for (const id of ['01', 'library', 'liveries', 'telemetry'] as Page[]) {
        preloadPage(id)
      }
    }, 1200)
    return () => window.clearTimeout(timer)
  }, [bootDismissed])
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
    if (!settings.splash || reduceMotion || bootDismissed) {
      setBootMountReady(true)
      return
    }
    const timer = window.setTimeout(() => setElapsedAttempt(app.bootAttempt), SPLASH_MS)
    const mountTimer = window.setTimeout(() => setBootMountReady(true), 1050)
    return () => {
      window.clearTimeout(timer)
      window.clearTimeout(mountTimer)
    }
  }, [app.bootAttempt, settings.splash, reduceMotion, bootDismissed])
  const [onboardingOpen, setOnboardingOpen] = useState(false)
  const [onboardingReplay, setOnboardingReplay] = useState(false)
  const [onboardingStartStep, setOnboardingStartStep] = useState<1 | 2 | 3 | 4>(1)
  const [termsOpen, setTermsOpen] = useState(false)
  useModalFocus(termsDialogRef, termsOpen, () => setTermsOpen(false))
  const motion = settings.splash && !reduceMotion
  const elapsed = !motion || elapsedAttempt === app.bootAttempt
  const bootDone = elapsed && app.capabilityReady && !!caps && !app.bootError && termsChecked
  const pagesMounted = (hasBootedOnce || Boolean(caps)) && (bootMountReady || elapsed || bootDone || bootDismissed)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return
      const target = e.target as HTMLElement | null
      const inEditable = Boolean(
        target &&
          (target.tagName === 'INPUT' ||
            target.tagName === 'TEXTAREA' ||
            target.tagName === 'SELECT' ||
            target.isContentEditable),
      )
      const bootBlocked = !bootDismissed || !bootDone || splash || onboardingOpen || !termsChecked
      const hasOpenModal = () => Boolean(document.querySelector('[aria-modal="true"]:not([data-closing="true"])'))
      const isCtrlK = (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (e.key.toLowerCase() === 'k' || e.code === 'KeyK')
      if (isCtrlK) {
        if (commandPaletteOpen) {
          e.preventDefault()
          setCommandPaletteOpen(false)
          return
        }
        if (bootBlocked || hasOpenModal()) return
        e.preventDefault()
        hideQuick()
        setCommandPaletteOpen(true)
        return
      }
      const isCtrlSlash = (e.ctrlKey || e.metaKey) && !e.altKey && (e.key === '/' || e.code === 'Slash')
      const isQuestion = !e.ctrlKey && !e.metaKey && !e.altKey && e.key === '?' && page !== '06'
      if (!isCtrlSlash && !isQuestion) return
      if (inEditable) return
      if (shortcutsOpen) {
        if (isCtrlSlash) {
          e.preventDefault()
          setShortcutsOpen(false)
        }
        return
      }
      if (bootBlocked || hasOpenModal()) return
      e.preventDefault()
      hideQuick()
      setShortcutsOpen(true)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [
    bootDismissed,
    bootDone,
    commandPaletteOpen,
    hideQuick,
    onboardingOpen,
    page,
    shortcutsOpen,
    splash,
    termsChecked,
  ])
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
    const replayOnboarding = () => {
      setOnboardingStartStep(1)
      setOnboardingReplay(true)
      setOnboardingOpen(true)
    }
    window.addEventListener('formloom:open-terms', openManual)
    window.addEventListener('formloom:replay-onboarding', replayOnboarding)
    return () => {
      window.removeEventListener('formloom:open-terms', openManual)
      window.removeEventListener('formloom:replay-onboarding', replayOnboarding)
    }
  }, [])
  useEffect(() => {
    if (!app.capabilityReady) return
    const doneBefore = readOnboardingDone()
    let alive = true
    setTermsError('')
    void api('/legal/terms')
      .then((res) => {
        if (!alive) return
        setTermsError('')
        if (res?.accepted) {
          persist('termsAcceptedV2', true)
          setAcceptedForUpdates(true)
          if (!doneBefore) setOnboardingStartStep(3)
          setOnboardingOpen(!doneBefore)
        } else {
          persist('termsAcceptedV2', false)
          try {
            window.localStorage.removeItem(ONBOARDING_DONE_KEY)
          } catch {}
          setAcceptedForUpdates(false)
          setOnboardingStartStep(1)
          setOnboardingOpen(true)
        }
        setTermsChecked(true)
      })
      .catch((err) => {
        if (!alive) return
        if (recall<boolean>('termsAcceptedV2', false) && doneBefore) {
          setTermsError('')
          setTermsChecked(true)
          return
        }
        setTermsError(String(err instanceof Error ? err.message : err))
      })
    return () => { alive = false }
  }, [app.capabilityReady, readOnboardingDone, termsRetrySeq])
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
    if (!app.capabilityReady) return
    let alive = true
    void fetchAiModelsStatus().then((st) => {
      if (alive && st) app.applyInstallMode(st.mode)
    })
    return () => { alive = false }
  }, [app.applyInstallMode, app.capabilityReady])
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
      if (root.style.getPropertyValue('--nothing-red')) root.style.removeProperty('--nothing-red')
      if (root.style.getPropertyValue('--nothing-red-ink')) root.style.removeProperty('--nothing-red-ink')
      const staticFg = BUILTIN_ACCENT_FG[mode]?.[resolvedTheme]
      if (staticFg) {
        if (root.style.getPropertyValue('--nothing-red-fg') !== staticFg) {
          root.style.setProperty('--nothing-red-fg', staticFg)
        }
      } else if (root.style.getPropertyValue('--nothing-red-fg')) {
        root.style.removeProperty('--nothing-red-fg')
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
  const anyGlobalModalOpen = Boolean(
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
    projects: <Projects resume={() => {
      const flow2d: Page[] = ['01', '02', '03', '04', '05', '06']
      const prev = previousWorkspace.current
      if (!settings.simpleMode && flow2d.includes(prev) && go(prev)) return
      for (const candidate of (settings.simpleMode ? (['03', '02', '01'] as Page[]) : (['02', '03', '01'] as Page[]))) {
        if (go(candidate)) return
      }
      go(defaultPageForSettings(settings))
    }} />,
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
    if (page === 'settings' || page === 'library' || page === 'liveries' || page === 'telemetry' || page === 'projects') {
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
      const activeEl = document.activeElement as HTMLElement | null
      if (activeEl?.closest('.ed-shortcut-help, .fl-proj-rename, .fl-accent-popover')) {
        event.preventDefault()
        return
      }
      if (quickStart || document.querySelector('.fl-accent-popover')) {
        event.preventDefault()
        return
      }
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
      if (page === 'settings' || page === 'library' || page === 'liveries' || page === 'telemetry' || page === 'projects') {
        return
      }
      if (!event.repeat && !document.querySelector('[aria-modal=true], dialog[open]')) void requestSave()
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [requestSave, page, bootDismissed, splash, onboardingOpen, quickStart])
  return (
    <>
      <TooltipLayer />
      <ShortcutHelpModal open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
      <CommandPaletteModal
        open={commandPaletteOpen}
        onClose={() => setCommandPaletteOpen(false)}
        onOpenShortcuts={() => setShortcutsOpen(true)}
        onOpenChronicle={() => setQuickChronicleOpen(true)}
        onOpenEngineEvo={() => setQuickEngineEvoOpen(true)}
        onOpenMarkEvo={() => setQuickMarkEvoOpen(true)}
        onReplayOnboarding={() => window.dispatchEvent(new Event('formloom:replay-onboarding'))}
      />
      <EngineEvolutionModal
        open={quickEngineEvoOpen}
        backendLabel={installedEngine(caps).profile === 'vulkan' ? '通用引擎 · Vulkan H2' : '标准引擎 · CUDA'}
        onClose={() => setQuickEngineEvoOpen(false)}
      />
      <MarkEvolutionModal
        open={quickMarkEvoOpen}
        backendLabel={
          markRoutes(caps).gpuAvailable
            ? `自动切换 · ${installedEngine(caps).profile === 'vulkan' ? 'Vulkan' : 'CUDA'} / CPU`
            : '文字直出 · CPU'
        }
        onClose={() => setQuickMarkEvoOpen(false)}
      />
      <DevChronicleModal
        open={quickChronicleOpen}
        onClose={() => setQuickChronicleOpen(false)}
      />
      <div className="ambient-bg">
        <HomeSilkCorner
          bootActive={!bootDismissed && !bootDone}
          paused={
            (!bootDismissed && !bootDone) ||
            onboardingOpen ||
            splash ||
            page === 'livery3d' ||
            page === '06' ||
            page === '02' ||
            page === '03' ||
            page === '04'
          }
        />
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
                type="button"
                className={'car-badge' + (project?.vehicle?.ordinal ? '' : ' planar')}
                data-tooltip={project?.vehicle?.ordinal ? carLabel : '点击绑定 3D 车壳'}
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
            <div className={'top-queue-pill' + (live.length > 0 ? ' is-running' : '')}>
              <button
                type="button"
                className="queue-toggle-btn"
                aria-expanded={queue}
                onClick={() => setQueue((s) => !s)}
              >
                <StatusMark status={live.length ? 'running' : app.queueJobs.some((j) => jobState(j.row) === 'complete') ? 'complete' : 'idle'} size={14} />
                <span>队列 · {live.length}</span>
              </button>
              <button
                type="button"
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
              type="button"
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
                            onPointerEnter={(e) => { moveRailHover(e.currentTarget); preloadPage(id) }}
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
                            onPointerEnter={(e) => { moveRailHover(e.currentTarget); preloadPage(id) }}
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
                  <RailGlyph id="update" size={17} />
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
                  onPointerEnter={(e) => { moveRailHover(e.currentTarget); preloadPage('telemetry') }}
                  onClick={() => go('telemetry')}
                >
                  <RailGlyph id="telemetry" size={18} />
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
                  <RailGlyph id="projects" size={18} />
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
                  <RailGlyph id="help" size={18} />
                </button>
                {quickPresence.mounted && (
                  <QuickStartPopover
                    page={page}
                    settings={settings}
                    pinned={quickPinnedState}
                    exiting={quickPresence.exiting}
                    anchorRef={quickAnchor}
                    popoverRef={quickPopoverRef}
                    onPin={pinQuickStart}
                    onTogglePin={toggleQuickPin}
                    onClose={hideQuick}
                    onNavigate={navigateFromQuick}
                    onOpenFullGuide={openFullGuide}
                    onOpenShortcuts={openShortcuts}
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
                  if (page === 'settings') {
                    if (!go(previous.current)) {
                      go(defaultPageForSettings(settings))
                    }
                  } else {
                    go('settings')
                  }
                }}
              >
                <RailGlyph id="settings" size={18} />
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
            {(!onboardingOpen || onboardingReplay) && termsChecked && visited.concat(visited.includes(page) ? [] : [page]).filter((id) => pageAvailable(id, settings) || (id === 'livery3d' && Boolean((window as Data).__FORMLOOM_LIVERY3D_DIRTY__))).map((id) => (
              <KeepAlivePane key={id} id={id} active={id === page}>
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
              </KeepAlivePane>
            ))}
          </main>
        </div>
        {(!onboardingOpen || onboardingReplay) && termsChecked && pagesMounted && <StudioTasks />}
        {queuePresence.mounted && (
          <Queue
            close={hideQueue}
            act={action}
            exiting={queuePresence.exiting}
            onMark={(id, scope) => setMarkSelection({id, scope})}
          />
        )}
      </div>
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
                type="button"
                className="btn-secondary"
                onClick={() => confirmCancel(null)}
              >
                继续生成
              </button>{' '}
              <button
                type="button"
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
      <SeasonalAutoPopup ready={bootDismissed && !onboardingOpen} />
      {updateModalOpen && updateInfo.state === 'manual' && createPortal(
        <div
          className="fl-hard-alert-backdrop"
          onClick={() => { if (!launchingUpgrade) setUpdateModalOpen(false) }}
        >
          <div
            ref={updateDialogRef}
            className="fl-hard-alert-card fl-reading-modal is-release"
            role="dialog"
            aria-modal="true"
            aria-label="软件更新详情"
            onClick={(e) => e.stopPropagation()}
          >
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
                      height={15}
                      accent
                      label={`发现新版本 ${updateLabels.latestLabel}`}
                    />
                  </span>
                </div>
              </div>
              <span className="fl-release-pair-pill dot-num">{updateLabels.pairLabel}</span>
            </div>
            <div className="fl-reading-scroll">
              <SeasonalBannerCard />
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
            revealDelayMs={onboardingOpen && bootDone ? 0 : 1080}
          />
        </div>,
        document.body,
      )}
      {onboardingOpen && createPortal(
        <Onboarding
          active={bootDone}
          initialStep={onboardingStartStep}
          isReplay={onboardingReplay}
          tone={tone}
          reducedMotion={reduceMotion}
          changeTheme={changeTheme}
          onAcceptTerms={acceptTerms}
          onExit={() => void requestCloseWindow()}
          onCancelReplay={() => {
            setOnboardingReplay(false)
            setOnboardingOpen(false)
          }}
          onFinish={() => {
            markOnboardingDone()
            setOnboardingReplay(false)
            setOnboardingOpen(false)
          }}
        />,
        document.body,
      )}
      {termsOpen && createPortal(
        <div
          className="fl-hard-alert-backdrop"
          onClick={() => setTermsOpen(false)}
        >
          <div
            ref={termsDialogRef}
            className="fl-hard-alert-card fl-reading-modal is-terms"
            role="dialog"
            aria-modal="true"
            aria-label="使用约定与免责声明"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="fl-hard-alert-head">
              <span className="fl-hard-alert-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M12 3 4 7v5c0 4.8 3.4 8.7 8 10 4.6-1.3 8-5.2 8-10V7l-8-4Zm0 6v4m0 3.5h.01" />
                </svg>
              </span>
              <strong className="fl-hard-alert-title">使用约定与风险提示</strong>
            </div>
            <div className="fl-reading-scroll">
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
        <div className="fl-hard-alert-backdrop">
          <div
            ref={recoveryDialog}
            className="fl-hard-alert-card"
            role="alertdialog"
            aria-modal="true"
            aria-label="恢复未保存的工程"
          >
            <strong className="fl-hard-alert-title">上次退出时有未保存的工程</strong>
            <p className="fl-hard-alert-body">「{app.workspaceRecovery.name}」留有未保存的编辑记录，恢复后可继续编辑或另行保存。</p>
            <div className="fl-hard-alert-actions">
              <button type="button" className="btn-secondary" disabled={recoveryBusy}
                onClick={() => void resolveRecovery('discard')}>舍弃</button>
              <button type="button" className="btn-primary" disabled={recoveryBusy}
                onClick={() => void resolveRecovery('recover')}>恢复工程</button>
            </div>
          </div>
        </div>, document.body,
      )}
      {exitRisks && createPortal(
        <div className="fl-hard-alert-backdrop">
          <div
            ref={exitDialog}
            className="fl-hard-alert-card"
            role="alertdialog"
            aria-modal="true"
            aria-label="退出高危提醒"
            onClick={(e) => e.stopPropagation()}
          >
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
              {exitRisks.artworkDirty && pageAvailable('02', settings) && (
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={exitBusy}
                  onClick={() => {
                    setExitRisks(null)
                    go('02')
                  }}
                >
                  返回抠图配色
                </button>
              )}
              {exitRisks.editable && (() => {
                const nameBlocked = Boolean(
                  (exitRisks.project && projectNameIssue(exitRisks.project.name)) ||
                  (exitRisks.editor && !exitRisks.editor.attached && projectNameIssue(exitRisks.editor.name || '')),
                )
                const saveDisabled = Boolean(
                  exitBusy ||
                  exitRisks.artworkDirty ||
                  exitRisks.hiddenProjectsDirty ||
                  exitRisks.modelsInstalling ||
                  nameBlocked,
                )
                const saveDisabledTip = exitRisks.modelsInstalling
                  ? 'AI 模型正在下载，请等待完成后再保存退出'
                  : exitRisks.artworkDirty
                    ? '抠图配色仍有未应用的修改，请先返回「抠图配色」应用或清空'
                    : exitRisks.hiddenProjectsDirty
                      ? '存在未在当前打开的脏工程，请先切回对应工程手动保存'
                      : undefined
                const saveLabel =
                  exitRisks.liveryDirty && !exitRisks.project && !exitRisks.editor
                    ? '保存涂装并退出'
                    : exitRisks.editor && !exitRisks.editor.attached && !exitRisks.project && !exitRisks.liveryDirty
                      ? '保存贴图并退出'
                      : exitRisks.liveryDirty && (exitRisks.project || exitRisks.editor)
                        ? '保存全部并退出'
                        : '保存工程并退出'
                return (
                  <button
                    type="button"
                    className="btn-primary"
                    disabled={saveDisabled}
                    data-tooltip={saveDisabledTip}
                    onClick={() => void acceptExit(true)}
                  >
                    {saveLabel}
                  </button>
                )
              })()}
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
      <ToastHost />
      {!bootDismissed && <Splash tone={tone} motion={motion} ready={app.capabilityReady && !!caps && !app.bootError && !termsError} done={bootDone}
        passthrough={bootDone && !onboardingOpen}
        error={app.bootError || (termsError ? `无法确认使用约定状态：${termsError}` : undefined)}
        retry={() => {
          if (app.bootError) void app.boot(true)
          else setTermsRetrySeq((n) => n + 1)
        }}
        skip={app.capabilityReady && !!caps && !app.bootError && !termsError && !bootDone ? () => setElapsedAttempt(app.bootAttempt) : undefined} />}
      {bootDismissed && splash && <Splash key={'replay-' + splashKey}
        tone={tone} motion={motion} manual close={hideSplash} />}
    </>
  )
}
