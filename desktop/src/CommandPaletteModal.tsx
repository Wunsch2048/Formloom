import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { api, saveHostTheme } from './api'
import { RoboText } from './RoboMaxBadge'
import { defaultPageForSettings, pageAvailable, resolveWorkspaceMode, useApp } from './store'
import type { Data, Page, ThemeMode, WorkspaceMode } from './types'
import { Icon, RailGlyph, Seg } from './ui'
import { useModalFocus } from './useModalFocus'
import { useModalPresence } from './useModalPresence'
import './commandPalette.css'

export type CommandPaletteModalProps = {
  open: boolean
  onClose: () => void
  onOpenShortcuts: () => void
  onOpenChronicle: () => void
  onOpenEngineEvo: () => void
  onOpenMarkEvo: () => void
  onReplayOnboarding: () => void
}

type CommandGroup = 'nav' | 'projects' | 'actions' | 'theme'
type CommandTab = 'all' | CommandGroup

type CommandItem = {
  id: string
  group: CommandGroup
  groupLabel: string
  title: string
  subtitle: string
  keywords: string
  badge?: string
  keys?: string[]
  icon: ReactNode
  run: () => void | Promise<void>
}

const RECENT_STORAGE_KEY = 'formloom.cmdpalette.recent'
const MAX_RECENT = 4
const MAX_PROJECTS = 8

const TAB_ORDER: readonly CommandTab[] = ['all', 'nav', 'projects', 'actions', 'theme']

const TAB_OPTIONS: ReadonlyArray<{ value: CommandTab; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'nav', label: '页面导航' },
  { value: 'projects', label: '最近工程' },
  { value: 'actions', label: '快捷动作' },
  { value: 'theme', label: '主题与外观' },
]

const GROUP_LABELS: Record<CommandGroup, string> = {
  nav: '页面导航',
  projects: '最近工程',
  actions: '快捷动作',
  theme: '主题与外观',
}

const WORKSPACE_MODE_LABELS: Record<WorkspaceMode, string> = {
  full: '全功能',
  minimal: '极简',
  handdraw: '纯手绘',
  custom: '自定义',
}

type NavDef = {
  page: Page
  title: string
  subtitle: string
  keywords: string
}

const NAV_DEFS: readonly NavDef[] = [
  {
    page: 'telemetry',
    title: '车库仪表盘',
    subtitle: '创作统计、色盘 DNA、成就墙与车库总览',
    keywords: 'cheku yibiaopan ybp garage dashboard telemetry tongji chengjiu 仪表盘 统计 成就 车库',
  },
  {
    page: 'projects',
    title: '工程与草稿',
    subtitle: '管理全部多面工程、整车涂装草稿与贴图草稿',
    keywords: 'gongcheng caogao gc projects draft liebiao 工程列表 草稿 项目',
  },
  {
    page: 'livery3d',
    title: '涂装编辑器',
    subtitle: '3D 实车 11 分区实时贴图、车漆与外观改件',
    keywords: 'tuzhuang bianjiqi tzbjq 3d livery editor cheqi 整车 涂装 车身',
  },
  {
    page: 'liveries',
    title: '涂装库',
    subtitle: '浏览、筛选与管理已发布的整车涂装资产',
    keywords: 'tuzhuangku tzk livery library 涂装 作品库 整车库',
  },
  {
    page: '06',
    title: '贴图编辑器',
    subtitle: '2D 矢量图元编辑、编组、参考底图与精修',
    keywords: 'tietu bianjiqi ttbjq 2d editor vinyl sticker shiliang 手绘 贴图 编辑器',
  },
  {
    page: 'library',
    title: '贴图库',
    subtitle: '管理个人贴图组、立绘成品与自定义快捷栏',
    keywords: 'tietuku ttk library sticker mark gallery 贴图 资产库 素材',
  },
  {
    page: '01',
    title: '选车排雷',
    subtitle: '检索 FH6 全库实车 UV 拉伸、车窗玻璃与面板排雷',
    keywords: 'xuanche pailei xcpl car vehicle garage uv fh6 车型 选车 排雷',
  },
  {
    page: '02',
    title: '抠图配色',
    subtitle: '智能主体抠图、局部笔刷修补与车身色板提取',
    keywords: 'koutu peise ktps artwork cutout matting palette 抠图 调色 修补 配色',
  },
  {
    page: '03',
    title: '立绘生图',
    subtitle: 'GPU 多面痛车立绘矢量化拟合与局部补画',
    keywords: 'lihui shengtu lhst studio portrait generate gpu cuda vulkan 立绘 生图 拟合',
  },
  {
    page: '04',
    title: '车标字标',
    subtitle: '矢量车标、赞助商 Logo 与字标高精度求解',
    keywords: 'chebiao zibiao cbzb mark logo vector font svg 车标 字标 标志',
  },
  {
    page: '05',
    title: '导入游戏',
    subtitle: '打包交付文件并一键导入 Forza Horizon 6',
    keywords: 'daoru youxi dryx export delivery import game fh6 导入 导出 交付 游戏',
  },
  {
    page: 'settings',
    title: '全局与设置',
    subtitle: '外观主题、工作区模式、高容量、UDP 与数据目录',
    keywords: 'quanju shezhi qjsz settings preferences config theme udp 设置 外观 偏好 配置',
  },
]

// Module-level cache prevents flash when reopening the command palette.
let cachedProjects: Data[] | null = null

function readRecentIds(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((x): x is string => typeof x === 'string').slice(0, MAX_RECENT)
  } catch {
    return []
  }
}

function writeRecentIds(ids: string[]) {
  try {
    localStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(ids.slice(0, MAX_RECENT)))
  } catch {
    // Ignore storage quota errors.
  }
}

function formatRelTime(ts?: number): string {
  if (!ts) return ''
  const diff = Math.max(0, Math.floor(Date.now() / 1000 - ts))
  if (diff < 60) return '刚刚'
  if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`
  if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`
  if (diff < 172800) return '昨天'
  const d = new Date(ts * 1000)
  if (Number.isNaN(d.getTime())) return ''
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function fuzzySubsequenceScore(needle: string, haystack: string): number {
  if (!needle || !haystack) return 0
  let ni = 0
  let streak = 0
  let bestStreak = 0
  let firstHit = -1
  for (let hi = 0; hi < haystack.length && ni < needle.length; hi++) {
    if (haystack[hi] === needle[ni]) {
      if (firstHit < 0) firstHit = hi
      ni++
      streak++
      if (streak > bestStreak) bestStreak = streak
    } else {
      streak = 0
    }
  }
  if (ni < needle.length) return 0
  const density = bestStreak / needle.length
  const earlyBonus = firstHit >= 0 ? Math.max(0, 24 - firstHit) : 0
  return Math.round(90 + density * 60 + earlyBonus)
}

function scoreToken(token: string, titleLower: string, subLower: string, keyTokens: string[], fullHay: string): number {
  if (titleLower === token) return 1000
  if (titleLower.startsWith(token)) return 720
  const titleIdx = titleLower.indexOf(token)
  if (titleIdx >= 0) return 540 - Math.min(80, titleIdx * 4)
  for (const kt of keyTokens) {
    if (kt === token) return 460
    if (kt.startsWith(token)) return 390
  }
  if (subLower.includes(token)) return 310
  if (fullHay.includes(token)) return 260
  return fuzzySubsequenceScore(token, fullHay)
}

function scoreCommand(item: CommandItem, rawQuery: string): number {
  const q = rawQuery.trim().toLowerCase()
  if (!q) return 1
  const tokens = q.split(/\s+/).filter(Boolean)
  const titleLower = item.title.toLowerCase()
  const subLower = item.subtitle.toLowerCase()
  const keyLower = `${item.groupLabel} ${item.keywords}`.toLowerCase()
  const keyTokens = keyLower.split(/\s+/).filter(Boolean)
  const fullHay = `${titleLower} ${subLower} ${keyLower}`

  let total = 0
  for (const tok of tokens) {
    const s = scoreToken(tok, titleLower, subLower, keyTokens, fullHay)
    if (s <= 0) return 0
    total += s
  }
  return total
}

function CmdGlyph({ kind }: { kind: 'keyboard' | 'chronicle' | 'engine' | 'mark' | 'onboarding' | 'sun' | 'moon' | 'system' | 'palette' | 'project' | 'new-project' | 'refresh' }) {
  switch (kind) {
    case 'keyboard':
      return (
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="2.5" y="5.5" width="19" height="13" rx="2.5" />
          <path d="M6.5 9.5h.01M10 9.5h.01M13.5 9.5h.01M17 9.5h.01M7 13h.01M10.5 13h.01M14 13h.01M17.5 13h.01M8.5 16h7" />
        </svg>
      )
    case 'chronicle':
      return (
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v16.5H6.5A2.5 2.5 0 0 0 4 22V5.5Z" />
          <path d="M8.5 8h7M8.5 12h5.5" />
        </svg>
      )
    case 'engine':
      return (
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3 17l5.5-5.5 4 4L21 7" />
          <path d="M15.5 7H21v5.5" />
        </svg>
      )
    case 'mark':
      return (
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12 3l7.5 4.2v9.6L12 21l-7.5-4.2V7.2L12 3Z" />
          <path d="M12 8.5v7M8.5 12h7" />
        </svg>
      )
    case 'onboarding':
      return (
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="9" />
          <path d="M10 8.5l5.5 3.5L10 15.5v-7Z" />
        </svg>
      )
    case 'sun':
      return (
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2.5v2.2M12 19.3v2.2M4.9 4.9l1.6 1.6M17.5 17.5l1.6 1.6M2.5 12h2.2M19.3 12h2.2M4.9 19.1l1.6-1.6M17.5 6.5l1.6-1.6" />
        </svg>
      )
    case 'moon':
      return (
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M20.2 14.4A8.2 8.2 0 1 1 9.6 3.8a6.6 6.6 0 0 0 10.6 10.6Z" />
        </svg>
      )
    case 'system':
      return (
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="3" y="4" width="18" height="12" rx="2" />
          <path d="M8 20h8M12 16v4" />
        </svg>
      )
    case 'palette':
      return (
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12 3a9 9 0 1 0 0 18h1.5a2.5 2.5 0 0 0 0-5h-.8a1.7 1.7 0 0 1-1.7-1.7c0-.9.8-1.7 1.7-1.7H15a6 6 0 0 0 6-6A6 6 0 0 0 15 3h-3Z" />
          <circle cx="8" cy="10" r="1" fill="currentColor" />
          <circle cx="11.5" cy="7.5" r="1" fill="currentColor" />
          <circle cx="15.5" cy="9" r="1" fill="currentColor" />
        </svg>
      )
    case 'project':
      return <RailGlyph id="projects" size={16} />
    case 'new-project':
      return <Icon name="plus" size={16} />
    case 'refresh':
      return <Icon name="refresh" size={15} />
  }
}

export function CommandPaletteModal({
  open,
  onClose,
  onOpenShortcuts,
  onOpenChronicle,
  onOpenEngineEvo,
  onOpenMarkEvo,
  onReplayOnboarding,
}: CommandPaletteModalProps) {
  const {
    page,
    go,
    project,
    settings,
    setSettings,
    openProject,
    createProject,
    editorWorkspace,
    refreshCapabilities,
    notify,
  } = useApp()

  const [tab, setTab] = useState<CommandTab>('all')
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const [projects, setProjects] = useState<Data[]>(() => cachedProjects ?? [])
  const [projectsLoading, setProjectsLoading] = useState(false)
  const [recentIds, setRecentIds] = useState<string[]>(() => readRecentIds())

  const dialogRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([])
  const lastPointerRef = useRef<{ x: number; y: number } | null>(null)
  const allowHoverSelectRef = useRef(false)

  const { mounted, closing } = useModalPresence(open, 145)
  useModalFocus(dialogRef, open, onClose)

  // Reset state & lightly refresh projects when opening
  useEffect(() => {
    if (!open) return
    setQuery('')
    setTab('all')
    setActiveIndex(0)
    setRecentIds(readRecentIds())
    allowHoverSelectRef.current = false
    lastPointerRef.current = null

    const focusTimer = window.setTimeout(() => {
      searchRef.current?.focus({ preventScroll: true })
    }, 30)

    const ctrl = new AbortController()
    const currentSuffix = project?.id ? '?current=' + encodeURIComponent(project.id) : ''
    if (!cachedProjects) setProjectsLoading(true)
    void api<Data[]>('/projects' + currentSuffix, undefined, undefined, { signal: ctrl.signal })
      .then((rows) => {
        if (ctrl.signal.aborted || !Array.isArray(rows)) return
        cachedProjects = rows
        setProjects(rows)
      })
      .catch(() => {
        // Keep cached projects if backend is busy or offline.
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setProjectsLoading(false)
      })

    return () => {
      window.clearTimeout(focusTimer)
      ctrl.abort()
    }
  }, [open, project?.id])

  const recordRecent = useCallback((id: string) => {
    setRecentIds((prev) => {
      const next = [id, ...prev.filter((x) => x !== id)].slice(0, MAX_RECENT)
      writeRecentIds(next)
      return next
    })
  }, [])

  const navigateToProjectWorkPage = useCallback(() => {
    if (go(settings.simpleMode ? '03' : '02')) return
    if (go('03')) return
    if (go('02')) return
    if (go('01')) return
    go(defaultPageForSettings(settings))
  }, [go, settings])

  const handleOpenProjectRow = useCallback(
    async (row: Data) => {
      const label = row.name || row.vehicle?.display_name || row.vehicle?.model || '未命名工程'
      if (row.id === project?.id) {
        navigateToProjectWorkPage()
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
      if (editorWorkspace?.dirty) {
        notify('贴图编辑器有未保存修改，已前往「工程与草稿」安全切换')
        go('projects')
        return
      }
      try {
        await openProject(row.id)
        navigateToProjectWorkPage()
        notify(`已切换工程「${label}」`)
      } catch (err) {
        notify(String(err))
      }
    },
    [editorWorkspace?.dirty, go, navigateToProjectWorkPage, notify, openProject, project?.id],
  )

  const handleCreateStandaloneProject = useCallback(async () => {
    if ((window as Data).__FORMLOOM_ARTWORK_DIRTY__) {
      notify('请先到「抠图配色」应用或清空修改，再新建工程')
      return
    }
    if ((window as Data).__FORMLOOM_PATCH_RUNNING__ || (window as Data).__FORMLOOM_PATCH_DIRTY__) {
      notify('局部精修尚在运行或有未提交的选区，请先完成或关闭局部精修后再新建工程')
      return
    }
    if (editorWorkspace?.dirty) {
      notify('贴图编辑器有未保存修改，请先处理后再新建工程')
      go('projects')
      return
    }
    try {
      await createProject({ name: '二维立绘', ordinal: 0, source: 'standalone' })
      navigateToProjectWorkPage()
      notify('已新建二维立绘工程')
    } catch (err) {
      notify(String(err))
    }
  }, [createProject, editorWorkspace?.dirty, go, navigateToProjectWorkPage, notify])

  const applyTheme = useCallback(
    (mode: ThemeMode, label: string) => {
      setSettings({ theme: mode })
      void saveHostTheme(mode).catch(() => {})
      notify(label)
    },
    [notify, setSettings],
  )

  const allCommands = useMemo<CommandItem[]>(() => {
    const list: CommandItem[] = []

    // 1. Page Navigation (filtered dynamically by workspace mode)
    for (const nav of NAV_DEFS) {
      if (!pageAvailable(nav.page, settings)) continue
      list.push({
        id: `nav:${nav.page}`,
        group: 'nav',
        groupLabel: GROUP_LABELS.nav,
        title: nav.title,
        subtitle: nav.subtitle,
        keywords: nav.keywords,
        badge: page === nav.page ? '当前页' : undefined,
        icon: <RailGlyph id={nav.page} size={16} />,
        run: () => {
          go(nav.page)
        },
      })
    }

    // 2. Recent Projects + New Standalone Project
    if (pageAvailable('02', settings) || pageAvailable('03', settings)) {
      list.push({
        id: 'project:new-standalone',
        group: 'projects',
        groupLabel: GROUP_LABELS.projects,
        title: '新建二维立绘工程',
        subtitle: '创建独立贴图工程并直接进入抠图 / 立绘工作区',
        keywords: 'xinjian erwei lihui gongcheng new project standalone create 新建 工程 立绘',
        icon: <CmdGlyph kind="new-project" />,
        run: handleCreateStandaloneProject,
      })
    }

    const sortedProjects = [...projects]
      .sort((a, b) => Number(b.updated ?? b.created ?? 0) - Number(a.updated ?? a.created ?? 0))
      .slice(0, MAX_PROJECTS)

    for (const row of sortedProjects) {
      const id = String(row.id || '')
      if (!id) continue
      const isCurrent = project?.id === id
      const effectiveName =
        isCurrent && project?.name
          ? String(project.name)
          : String(row.name || row.vehicle?.display_name || row.vehicle?.model || '未命名工程')
      const vehicleName = row.vehicle?.display_name || row.vehicle?.model || ''
      const rel = formatRelTime(Number(isCurrent ? (project?.updated ?? row.updated ?? row.created) : (row.updated ?? row.created)))
      const subParts = [vehicleName || '独立二维立绘', rel ? `更新于 ${rel}` : ''].filter(Boolean)
      list.push({
        id: `project:${id}`,
        group: 'projects',
        groupLabel: GROUP_LABELS.projects,
        title: effectiveName,
        subtitle: subParts.join(' · '),
        keywords: `gongcheng project ${effectiveName} ${vehicleName} ${row.vehicle?.short_en || ''} 工程`,
        badge: isCurrent ? '当前工程' : undefined,
        icon: <CmdGlyph kind="project" />,
        run: () => handleOpenProjectRow(row),
      })
    }

    // 3. Quick Actions
    list.push(
      {
        id: 'action:shortcuts',
        group: 'actions',
        groupLabel: GROUP_LABELS.actions,
        title: '打开快捷键速查表',
        subtitle: '查看全局、涂装编辑器、贴图编辑器与抠图全部键位',
        keywords: 'kuaijiejian sucha keymap shortcut help ? 快捷键 键位 速查',
        keys: ['Ctrl', '/'],
        icon: <CmdGlyph kind="keyboard" />,
        run: onOpenShortcuts,
      },
      {
        id: 'action:engine-evo',
        group: 'actions',
        groupLabel: GROUP_LABELS.actions,
        title: '查看立绘引擎演进档案',
        subtitle: '回顾立绘求解引擎的代际演进、性能与架构里程碑',
        keywords: 'lihui yinqing yanjin dangan engine evolution portrait cuda vulkan r5 演进 档案 算法',
        icon: <CmdGlyph kind="engine" />,
        run: onOpenEngineEvo,
      },
      {
        id: 'action:mark-evo',
        group: 'actions',
        groupLabel: GROUP_LABELS.actions,
        title: '查看车标引擎演进档案',
        subtitle: '查看车标与字标矢量拟合引擎的历代精度与速度演进',
        keywords: 'chebiao yinqing yanjin dangan mark evolution logo vector 车标 演进 档案',
        icon: <CmdGlyph kind="mark" />,
        run: onOpenMarkEvo,
      },
      {
        id: 'action:chronicle',
        group: 'actions',
        groupLabel: GROUP_LABELS.actions,
        title: '查看研发纪事（Formloom Chronicle）',
        subtitle: '翻阅织形研发里程碑、实验全景与演化脉络',
        keywords: 'yanfa jishi chronicle history dev milestone sankey 研发 纪事 历程 里程碑',
        icon: <CmdGlyph kind="chronicle" />,
        run: onOpenChronicle,
      },
      {
        id: 'action:onboarding',
        group: 'actions',
        groupLabel: GROUP_LABELS.actions,
        title: '重温首次使用引导',
        subtitle: '重新打开织形快速导览，重温核心创作流程',
        keywords: 'chongwen shouci yindao onboarding guide tutorial welcome 引导 新手 教程 首次',
        icon: <CmdGlyph kind="onboarding" />,
        run: onReplayOnboarding,
      },
      {
        id: 'action:refresh-caps',
        group: 'actions',
        groupLabel: GROUP_LABELS.actions,
        title: '刷新引擎与硬件状态',
        subtitle: '重新检测本机 GPU 计算后端、AI 模型与服务状态',
        keywords: 'shuaxin yinqing yingjian zhuangtai refresh capabilities gpu cuda vulkan reload 刷新 检测 硬件',
        icon: <CmdGlyph kind="refresh" />,
        run: async () => {
          await refreshCapabilities()
          notify('已刷新引擎与硬件状态')
        },
      },
    )

    // 4. Theme & Appearance
    const modeLabel = WORKSPACE_MODE_LABELS[resolveWorkspaceMode(settings)]
    list.push(
      {
        id: 'theme:light',
        group: 'theme',
        groupLabel: GROUP_LABELS.theme,
        title: '切换浅色主题',
        subtitle: '明亮清爽的日间工作界面',
        keywords: 'qianse zhuti light theme day bright baitian 浅色 亮色 主题 白天 外观',
        badge: settings.theme === 'light' ? '当前生效' : undefined,
        icon: <CmdGlyph kind="sun" />,
        run: () => applyTheme('light', '已切换为浅色主题'),
      },
      {
        id: 'theme:dark',
        group: 'theme',
        groupLabel: GROUP_LABELS.theme,
        title: '切换深色主题',
        subtitle: '沉稳低眩光的暗色创作环境',
        keywords: 'shense zhuti dark theme night anse heise 深色 暗色 主题 夜间 外观',
        badge: settings.theme === 'dark' ? '当前生效' : undefined,
        icon: <CmdGlyph kind="moon" />,
        run: () => applyTheme('dark', '已切换为深色主题'),
      },
      {
        id: 'theme:system',
        group: 'theme',
        groupLabel: GROUP_LABELS.theme,
        title: '主题跟随系统',
        subtitle: '自动同步 Windows 系统深浅色外观设置',
        keywords: 'gensui xitong system auto theme appearance 自动 系统 跟随 主题 外观',
        badge: settings.theme === 'system' ? '当前生效' : undefined,
        icon: <CmdGlyph kind="system" />,
        run: () => applyTheme('system', '主题已设为跟随系统'),
      },
      {
        id: 'theme:workspace-settings',
        group: 'theme',
        groupLabel: GROUP_LABELS.theme,
        title: '外观与工作区模式设置',
        subtitle: `当前为「${modeLabel}」模式 · 前往调整强调色、环境光与侧栏模块`,
        keywords: 'waiguan gongzuoqu moshi accent color glow workspace mode handdraw minimal custom 外观 强调色 工作区 模式 纯手绘 极简',
        icon: <CmdGlyph kind="palette" />,
        run: () => {
          go('settings')
        },
      },
    )

    return list
  }, [
    applyTheme,
    go,
    handleCreateStandaloneProject,
    handleOpenProjectRow,
    notify,
    onOpenChronicle,
    onOpenEngineEvo,
    onOpenMarkEvo,
    onOpenShortcuts,
    onReplayOnboarding,
    page,
    project?.id,
    project?.name,
    project?.updated,
    projects,
    refreshCapabilities,
    settings,
  ])

  const sections = useMemo(() => {
    const q = query.trim()
    const scoped = tab === 'all' ? allCommands : allCommands.filter((c) => c.group === tab)

    if (q) {
      const scored = scoped
        .map((item, idx) => ({ item, score: scoreCommand(item, q), idx }))
        .filter((entry) => entry.score > 0)
        .sort((a, b) => (b.score !== a.score ? b.score - a.score : a.idx - b.idx))
        .map((entry) => entry.item)

      if (scored.length === 0) return []
      return [{ id: 'search', label: '搜索结果', items: scored }]
    }

    if (tab !== 'all') {
      if (scoped.length === 0) return []
      return [{ id: tab, label: GROUP_LABELS[tab], items: scoped }]
    }

    // Empty query + 'all' tab: show Recent Commands first, then remaining groups without duplicates
    const result: Array<{ id: string; label: string; items: CommandItem[] }> = []
    const byId = new Map(allCommands.map((c) => [c.id, c]))
    const recentItems = recentIds
      .map((id) => byId.get(id))
      .filter((item): item is CommandItem => Boolean(item))
    const recentSet = new Set(recentItems.map((i) => i.id))

    if (recentItems.length > 0) {
      result.push({ id: 'recent', label: '最近使用', items: recentItems })
    }

    const groupOrder: CommandGroup[] = ['nav', 'projects', 'actions', 'theme']
    for (const g of groupOrder) {
      const items = allCommands.filter((c) => c.group === g && !recentSet.has(c.id))
      if (items.length > 0) {
        result.push({ id: g, label: GROUP_LABELS[g], items })
      }
    }
    return result
  }, [allCommands, query, recentIds, tab])

  const flatItems = useMemo(() => sections.flatMap((s) => s.items), [sections])

  // Clamp activeIndex when list changes
  useEffect(() => {
    setActiveIndex(0)
  }, [query, tab])

  useEffect(() => {
    if (flatItems.length === 0) {
      setActiveIndex(0)
    } else if (activeIndex >= flatItems.length) {
      setActiveIndex(flatItems.length - 1)
    }
  }, [activeIndex, flatItems.length])

  // Keep active row scrolled into view
  useEffect(() => {
    if (!open || flatItems.length === 0) return
    const node = itemRefs.current[activeIndex]
    node?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex, flatItems.length, open])

  const executeItem = useCallback(
    (item: CommandItem) => {
      recordRecent(item.id)
      onClose()
      void Promise.resolve(item.run()).catch(() => {})
    },
    [onClose, recordRecent],
  )

  // Capture-phase keyboard handler on window so Tab switches tabs before useModalFocus's document capture listener
  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing) return
      const dialog = dialogRef.current
      if (!dialog) return

      if (e.key === 'Tab') {
        e.preventDefault()
        e.stopImmediatePropagation()
        setTab((prev) => {
          const idx = TAB_ORDER.indexOf(prev)
          const delta = e.shiftKey ? -1 : 1
          return TAB_ORDER[(idx + delta + TAB_ORDER.length) % TAB_ORDER.length]
        })
        searchRef.current?.focus({ preventScroll: true })
        return
      }

      if (e.key === 'ArrowDown') {
        if (flatItems.length === 0) return
        e.preventDefault()
        allowHoverSelectRef.current = false
        setActiveIndex((prev) => (prev + 1) % flatItems.length)
        return
      }

      if (e.key === 'ArrowUp') {
        if (flatItems.length === 0) return
        e.preventDefault()
        allowHoverSelectRef.current = false
        setActiveIndex((prev) => (prev - 1 + flatItems.length) % flatItems.length)
        return
      }

      if (e.key === 'Home') {
        if (flatItems.length === 0) return
        e.preventDefault()
        allowHoverSelectRef.current = false
        setActiveIndex(0)
        return
      }

      if (e.key === 'End') {
        if (flatItems.length === 0) return
        e.preventDefault()
        allowHoverSelectRef.current = false
        setActiveIndex(flatItems.length - 1)
        return
      }

      if (e.key === 'Enter') {
        const activeEl = document.activeElement
        if (activeEl instanceof HTMLButtonElement && activeEl.classList.contains('fl-engine-evo-close')) {
          return
        }
        const target = flatItems[activeIndex]
        if (!target) return
        e.preventDefault()
        executeItem(target)
      }
    }

    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [activeIndex, executeItem, flatItems, open])

  if (!mounted) return null

  let runningIndex = 0
  itemRefs.current.length = flatItems.length

  return createPortal(
    <div
      className="fl-hard-alert-backdrop"
      data-closing={closing ? 'true' : undefined}
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal={closing ? undefined : 'true'}
        aria-label="织形全局命令面板"
        className="fl-hard-alert-card fl-cmdp-modal"
        data-closing={closing ? 'true' : undefined}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="fl-engine-evo-head fl-cmdp-head">
          <div className="fl-engine-evo-head-left">
            <span className="fl-engine-evo-kicker">FORMLOOM · 快速跳转</span>
            <div className="fl-engine-evo-title-row">
              <RoboText text="COMMAND" height={15} />
              <span className="fl-cmdp-kbd-pill">
                <i className="fl-cmdp-kbd-dot" aria-hidden="true" />
                <span>CTRL+K</span>
              </span>
            </div>
          </div>
          <div className="fl-engine-evo-head-right">
            <span className="section-meta dot-num">{flatItems.length} 项可用</span>
            <button
              type="button"
              className="fl-engine-evo-close"
              onClick={onClose}
              aria-label="关闭命令面板"
            >
              ×
            </button>
          </div>
        </div>

        <div className="fl-cmdp-body">
          <div className="fl-cmdp-search-box">
            <span className="fl-cmdp-search-icon" aria-hidden="true">
              <Icon name="search" size={15} />
            </span>
            <input
              ref={searchRef}
              data-modal-initial-focus=""
              type="text"
              className="fl-cmdp-search-input"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="输入页面、工程名、动作或拼音首字母（如：涂装、3d、koutu、深色、演进）…"
              aria-label="搜索命令"
              aria-autocomplete="list"
              aria-controls="fl-cmdp-listbox"
              aria-activedescendant={flatItems[activeIndex] ? `fl-cmdp-opt-${flatItems[activeIndex].id}` : undefined}
              spellCheck={false}
              autoComplete="off"
            />
            {query && (
              <button
                type="button"
                className="fl-cmdp-clear-btn"
                aria-label="清空搜索"
                onClick={() => {
                  setQuery('')
                  searchRef.current?.focus({ preventScroll: true })
                }}
              >
                ×
              </button>
            )}
          </div>

          <div className="fl-cmdp-tabs-row">
            <Seg<CommandTab>
              value={tab}
              onChange={(next) => {
                setTab(next)
                searchRef.current?.focus({ preventScroll: true })
              }}
              className="fl-cmdp-seg"
              label="命令分组筛选"
              options={TAB_OPTIONS}
            />
          </div>

          <div
            id="fl-cmdp-listbox"
            className="fl-cmdp-list"
            role="listbox"
            aria-label="命令列表"
            onPointerMove={(e) => {
              const prev = lastPointerRef.current
              if (!prev || Math.abs(prev.x - e.clientX) > 1 || Math.abs(prev.y - e.clientY) > 1) {
                lastPointerRef.current = { x: e.clientX, y: e.clientY }
                allowHoverSelectRef.current = true
              }
            }}
          >
            {flatItems.length === 0 ? (
              <div className="fl-cmdp-empty">
                <strong>
                  {tab === 'projects' && projectsLoading ? '正在读取最近工程…' : '没有匹配的命令'}
                </strong>
                <span>
                  {query.trim()
                    ? '换个关键词试试，或按 Tab 切换到「全部」分组查看所有可用指令。'
                    : '当前分组暂无可展示条目。'}
                </span>
              </div>
            ) : (
              sections.map((section) => (
                <div key={section.id} className="fl-cmdp-section" role="group" aria-label={section.label}>
                  <div className="fl-cmdp-section-label">
                    <span>{section.label}</span>
                    <span className="fl-cmdp-section-count">{section.items.length}</span>
                  </div>
                  {section.items.map((item) => {
                    const idx = runningIndex++
                    const isActive = idx === activeIndex
                    return (
                      <button
                        key={item.id}
                        id={`fl-cmdp-opt-${item.id}`}
                        ref={(el) => {
                          itemRefs.current[idx] = el
                        }}
                        type="button"
                        role="option"
                        aria-selected={isActive}
                        tabIndex={-1}
                        className={'fl-cmdp-item' + (isActive ? ' is-active' : '')}
                        onMouseEnter={() => {
                          if (allowHoverSelectRef.current) setActiveIndex(idx)
                        }}
                        onClick={() => executeItem(item)}
                      >
                        <span className="fl-cmdp-item-left">
                          <span className="fl-cmdp-item-icon" aria-hidden="true">
                            {item.icon}
                          </span>
                          <span className="fl-cmdp-item-text">
                            <span className="fl-cmdp-item-title-row">
                              <span className="fl-cmdp-item-title">{item.title}</span>
                              {item.badge && <span className="fl-cmdp-tag">{item.badge}</span>}
                            </span>
                            <span className="fl-cmdp-item-sub">{item.subtitle}</span>
                          </span>
                        </span>

                        <span className="fl-cmdp-item-right">
                          {item.keys && item.keys.length > 0 ? (
                            <span className="fl-kbd-caps" aria-label={item.keys.join(' + ')}>
                              {item.keys.map((k, kIdx) => (
                                <span key={`${k}-${kIdx}`} className="fl-kbd-cap-wrap">
                                  {kIdx > 0 && <em className="fl-kbd-plus">+</em>}
                                  <kbd className="fl-kbd-cap dot-num">{k}</kbd>
                                </span>
                              ))}
                            </span>
                          ) : (
                            (section.id === 'recent' || section.id === 'search') && (
                              <span className="fl-cmdp-meta-group">{item.groupLabel}</span>
                            )
                          )}
                          <span className="fl-cmdp-enter-cue" aria-hidden="true">↵</span>
                        </span>
                      </button>
                    )
                  })}
                </div>
              ))
            )}
          </div>
        </div>

        <div className="fl-cmdp-foot">
          <div className="fl-cmdp-hints" aria-hidden="true">
            <span className="fl-cmdp-hint-item">
              <kbd className="fl-cmdp-mini-kbd">↑</kbd>
              <kbd className="fl-cmdp-mini-kbd">↓</kbd>
              <span>选择</span>
            </span>
            <span className="fl-cmdp-hint-sep">·</span>
            <span className="fl-cmdp-hint-item">
              <kbd className="fl-cmdp-mini-kbd">Enter</kbd>
              <span>执行</span>
            </span>
            <span className="fl-cmdp-hint-sep">·</span>
            <span className="fl-cmdp-hint-item">
              <kbd className="fl-cmdp-mini-kbd">Tab</kbd>
              <span>切分组</span>
            </span>
            <span className="fl-cmdp-hint-sep">·</span>
            <span className="fl-cmdp-hint-item">
              <kbd className="fl-cmdp-mini-kbd">Esc</kbd>
              <span>关闭</span>
            </span>
          </div>
          <span className="fl-cmdp-foot-meta">
            {project?.name ? `当前工程：${project.name}` : `${WORKSPACE_MODE_LABELS[resolveWorkspaceMode(settings)]}工作区`}
          </span>
        </div>
      </div>
    </div>,
    document.body,
  )
}
