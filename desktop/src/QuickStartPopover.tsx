import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { pageAvailable } from './store'
import { Icon, Seg } from './ui'
import type { Page, Settings } from './types'

type GuideTab = 'flows' | 'tips'

type FlowIconKind = 'itasha' | 'mark' | 'livery3d' | 'garage'

interface FlowCardDef {
  id: string
  icon: FlowIconKind
  title: string
  desc: string
  nodes: readonly Page[]
  sequential: boolean
}

interface TipEntry {
  title: string
  detail: string
}

interface ShortcutItem {
  kbd: string
  label: string
}

interface PageTipConfig {
  summary: string
  tips: readonly [TipEntry, TipEntry, TipEntry]
  shortcuts: readonly ShortcutItem[]
}

const PAGE_LABELS: Record<Page, string> = {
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

const FLOW_CARDS: readonly FlowCardDef[] = [
  {
    id: 'itasha',
    icon: 'itasha',
    title: '从零做一台痛车',
    desc: '选车排雷（支持 UDP 5500 实时识车）→ 抠图配色 → 立绘生图 → 一键导入游戏存档。',
    nodes: ['01', '02', '03', '05'],
    sequential: true,
  },
  {
    id: 'mark',
    icon: 'mark',
    title: '做车标 / 通用贴纸',
    desc: '在车标字标将文字或图片转矢量徽标，或到贴图编辑器里精修单张贴纸。',
    nodes: ['04', '06'],
    sequential: false,
  },
  {
    id: 'livery3d',
    icon: 'livery3d',
    title: '3D 整车涂装 & 外观改件',
    desc: '11 分区实时贴纸、换车漆、点车身热点无感热换外观改件并直写游戏。',
    nodes: ['livery3d'],
    sequential: false,
  },
  {
    id: 'garage',
    icon: 'garage',
    title: '管理存档 & 车库战报',
    desc: '在涂装库与贴图库分组整理备份，去车库仪表盘看执照段位、色盘 DNA 与成就墙。',
    nodes: ['liveries', 'library', 'telemetry'],
    sequential: false,
  },
]

const PAGE_TIPS: Record<Page, PageTipConfig> = {
  '01': {
    summary: '先绑车壳再排查拉伸，避免立绘上车后跨缝变形',
    tips: [
      {
        title: 'FH6 UDP 5500 实时识车',
        detail: '在游戏内开启 Data Out 指向本机 5500 端口（避开 5200–5300 保留段），换车即自动锁定对应车型。',
      },
      {
        title: '提前排查 3D 曲面畸变',
        detail: '转动 3D 展厅核对车面拉伸与接缝走向，尽量避开高畸变曲面再安排主立绘构图。',
      },
      {
        title: '绑定车型并核对改件',
        detail: '确认车身与原厂外观套件后绑定到当前工程，后续抠图、生图与 3D 涂装会自动继承该车壳。',
      },
    ],
    shortcuts: [
      { kbd: '左键拖', label: '旋转展厅' },
      { kbd: '滚轮', label: '缩放视角' },
      { kbd: '右键拖', label: '平移视角' },
    ],
  },
  '02': {
    summary: '先把边缘和主色修干净，生成立绘时能省下大量图层',
    tips: [
      {
        title: 'AI 粗抠配合笔刷精修',
        detail: '拖入图片后自动分离主体，可用前景 / 背景引导笔刷补发丝，或切到局部区域精准重抠与擦除。',
      },
      {
        title: '边缘净化与主色提取',
        detail: '应用抠图后可微调羽化与去溢色，同时顺手拿到主色调色板，方便车漆与辅助贴纸呼应。',
      },
      {
        title: '确认采用同步至当前车面',
        detail: '满意后点击采用即可写入当前工程对应车面，切到立绘生图后直接读取无需重复导入。',
      },
    ],
    shortcuts: [
      { kbd: '[ / ]', label: '调笔刷大小' },
      { kbd: 'Ctrl+Enter', label: '应用当前修改' },
      { kbd: 'Ctrl+Z', label: '撤销笔迹' },
      { kbd: 'Esc', label: '清空局部选区' },
    ],
  },
  '03': {
    summary: '平衡层数预算与细节，最多可独立生成 5 个车面',
    tips: [
      {
        title: '质量档精绘 · 性能档试稿',
        detail: '正式出图首选质量档获取更细腻的边缘过渡；调整构图和裁剪时可先用性能档快速预览效果。',
      },
      {
        title: '灵活调配单面层数与 MAX',
        detail: '常规单面默认 3,000 层上限；需要极致细节时可在设置实验室开启 MAX 模式释放更高预算。',
      },
      {
        title: '独立回读所见即所得',
        detail: '生成的成品均为游戏贴图包真实回读效果，可直接叠加车标或送到导入游戏与涂装编辑器排版。',
      },
    ],
    shortcuts: [
      { kbd: 'Ctrl+S', label: '保存当前工程' },
      { kbd: '右上任务队列', label: '查看 / 插队后台任务' },
    ],
  },
  '04': {
    summary: '字形直出零畸变，复杂图标也能自动转矢量形状',
    tips: [
      {
        title: '游戏原生字形直接打字',
        detail: '输入文字可直接调用游戏全量矢量字形拼装，无需图像拟合，寥寥数层就能得到锐利硬边。',
      },
      {
        title: '透明 PNG 与 SVG 转徽标',
        detail: '支持直接拖入透明位图或矢量 SVG（自动展开路径）求解为游戏基础形状，边缘干净不发糊。',
      },
      {
        title: '生成即入库并可二次精修',
        detail: '完成的车标与字标会自动收入贴图库，也可挂载到当前车面或一键送进贴图编辑器微调。',
      },
    ],
    shortcuts: [
      { kbd: '拖放图片 / SVG', label: '快速导入素材' },
      { kbd: 'Ctrl+S', label: '保存当前工程' },
    ],
  },
  '05': {
    summary: '集中核对成品命名与层数，安全写入 FH6 本地存档',
    tips: [
      {
        title: '写回前建议暂停或退出游戏',
        detail: '写入本地存档前最好先关闭游戏，避免云同步回滚覆盖；织形在写入前会自动完成备份校验。',
      },
      {
        title: '多面汇总或直接拖入贴图包',
        detail: '既可勾选当前工程里的多面立绘与车标批量写入，也可直接拖入已有贴图包自定义命名后入库。',
      },
      {
        title: '一键转入 3D 涂装编辑器',
        detail: '如果想先把各面成品拼在车壳上预览与换漆，可直接从这里打包转入涂装编辑器继续制作。',
      },
    ],
    shortcuts: [
      { kbd: '拖放贴图包', label: '直接加入交付列表' },
      { kbd: 'Ctrl+S', label: '保存当前工程' },
    ],
  },
  library: {
    summary: '统一打理游戏内贴图组与本地保险库，随时回写备份',
    tips: [
      {
        title: '游戏内与本地备份双区联动',
        detail: '同步浏览游戏存档内的全部贴图组，将常用或超额贴图归档到本地备份库，需要时一键写回。',
      },
      {
        title: '分组、置顶与自由排序',
        detail: '支持自定义分类文件夹、收藏置顶、时间或自定义排序与关键词筛选，轻松管理上百组贴图。',
      },
      {
        title: '点选直进贴图编辑器精修',
        detail: '任意原创贴图组都可直接打开贴图编辑器精修细节，也支持拖入外部分享包快速导入。',
      },
    ],
    shortcuts: [
      { kbd: '拖放贴图包', label: '导入至贴图库' },
      { kbd: '点击贴图卡', label: '预览 / 进入编辑' },
    ],
  },
  '06': {
    summary: '纯矢量单张贴纸工作台，兼顾手绘临摹与细节精修',
    tips: [
      {
        title: '全量形状、1–9 键帽与参考底图',
        detail: '按数字键 1–9 快速落笔常用形状，支持导入参考底图对照手绘，880 字形均以纯矢量硬边渲染。',
      },
      {
        title: '防误触规则与精细操控',
        detail: '已移除 Backspace 删层防误触，删层请按 Delete；支持 Ctrl+点穿透编组与精细控点缩放。',
      },
      {
        title: '自动历史快照随时回溯',
        detail: '画布每 5 分钟自动留档、Ctrl+S 同步留档，恢复任意历史节点后依然可以用 Ctrl+Z 撤回。',
      },
    ],
    shortcuts: [
      { kbd: 'Delete', label: '删除所选层' },
      { kbd: 'Ctrl+X / C / V', label: '剪切复制粘贴' },
      { kbd: '[ / ]', label: '调图层层级' },
      { kbd: 'Ctrl+G', label: '编组' },
      { kbd: '?', label: '完整快捷键' },
    ],
  },
  liveries: {
    summary: '整车涂装资产总管，备份释槽、自由排序与打包分享',
    tips: [
      {
        title: '筛选排序与拖拽自定义顺序',
        detail: '支持按时间或自定义拖拽排序、品牌车型筛选以及置顶 / 收藏 / 待清理标记，百车涂装一目了然。',
      },
      {
        title: '原创归档释槽与一键恢复',
        detail: '可将游戏内原创涂装归档进本地备份库并释放游戏槽位，随时恢复或打包导出整车分享包。',
      },
      {
        title: '已分享涂装写回自动解绑',
        detail: '修改并写回曾分享过的原创涂装时，会自动解绑云端共享头避免冲突；支持拖放 .zip 直接导入。',
      },
    ],
    shortcuts: [
      { kbd: '拖放 .zip / 原件', label: '导入整车涂装包' },
      { kbd: '点击涂装卡', label: '进入 3D 涂装编辑器' },
    ],
  },
  livery3d: {
    summary: '实时 3D 展厅整车涂装台，11 分区 4K 超清编辑直写游戏',
    tips: [
      {
        title: '顶栏三模：贴纸 · 车漆 · 外观改件',
        detail: '在顶栏一键切换编辑模式；改件模式下直接点击车身 3D 热点即可后台预载、单帧无感热换套件。',
      },
      {
        title: '全车 11 面跨面剪切与粘贴',
        detail: '选中图层按 Ctrl+X / Ctrl+C，切到任意目标车面按 Ctrl+V 即可跨面落位，并支持实时对称镜像。',
      },
      {
        title: '防误触手感与安全删层',
        detail: '转动视角点车面不重置镜头、无误触瞬移；删除图层请按 Delete，按住 Alt 拖拽可直接克隆副本。',
      },
    ],
    shortcuts: [
      { kbd: 'Ctrl+X / C / V', label: '跨面剪切粘贴' },
      { kbd: 'Delete', label: '删层' },
      { kbd: 'Ctrl+D', label: '原位复制' },
      { kbd: 'Ctrl+\\', label: '专注看车' },
      { kbd: 'Ctrl+S', label: '保存草稿' },
    ],
  },
  telemetry: {
    summary: '用数据回顾你的涂装足迹、视觉风格与创作里程碑',
    tips: [
      {
        title: '12 级创作者执照与实车覆盖',
        detail: '实时汇总游戏内原创涂装、贴图组与累计图层数，追踪下一段位门槛与全车库覆盖率。',
      },
      {
        title: '色盘 DNA 与材质偏好画像',
        detail: '自动提炼你最常使用的车漆质感、主色色盘与基础形状，一目了然看见自己的视觉签名。',
      },
      {
        title: '四阶 3D 翻面成就墙',
        detail: '点击任意成就徽章即可翻转查看四阶解锁条件与当前进度，点选近期作品可直接跳转继续编辑。',
      },
    ],
    shortcuts: [
      { kbd: '点击成就徽章', label: '翻转查看四阶进度' },
      { kbd: '点击近期作品', label: '直达涂装编辑器' },
    ],
  },
  projects: {
    summary: '痛车工程、整车草稿与贴图草稿集中收纳，随时接续',
    tips: [
      {
        title: '三类创作草稿分栏直达',
        detail: '顶部分页统一汇集痛车工程、3D 整车涂装草稿与贴图编辑器草稿，无需到处翻找目录。',
      },
      {
        title: '编辑即自动保存检查点',
        detail: '非空工程修改时会自动刷新本地检查点，即使意外关闭下次打开也能安全恢复最近进度。',
      },
      {
        title: '筛选检索与批量整理',
        detail: '支持按名称或车型实时检索，点击「批量删除」可多选清理历史草稿，或右上角一键新建。',
      },
    ],
    shortcuts: [
      { kbd: '搜索框', label: '按工程 / 车型筛选' },
      { kbd: '批量删除', label: '多选清理旧草稿' },
    ],
  },
  settings: {
    summary: '按习惯定制工作区、路径与硬件能力，保持界面清爽',
    tips: [
      {
        title: '工作区模式按需裁剪侧栏',
        detail: '可在完整、精简、纯手绘或自定义工作区之间随时切换，只保留你真正用到的侧边栏模块。',
      },
      {
        title: '存档路径、UDP 端口与 MAX 超限',
        detail: '统一配置游戏存档路径、UDP 5500 识车端口、主题与强调色，或在实验室解锁 30,000 层上限。',
      },
      {
        title: '环境体检与版本无损升级',
        detail: '随时复检显卡引擎与 AI 模型状态、导出诊断报告，或在关于卡片内一键更新到最新稳定版。',
      },
    ],
    shortcuts: [
      { kbd: 'Esc', label: '关闭当前弹层' },
      { kbd: '工作区切换', label: '即时生效无需重启' },
    ],
  },
}

function FlowGlyph({ kind }: { kind: FlowIconKind }) {
  switch (kind) {
    case 'itasha':
      return (
        <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M11.5 3.4 13.2 8.3l4.9 1.7-4.9 1.7-1.7 4.9-1.7-4.9-4.9-1.7 4.9-1.7 1.7-4.9Z" />
          <path d="M18 15.2l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8.8-2.2Z" />
        </svg>
      )
    case 'mark':
      return (
        <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12 3.2 19 6.2v5.3c0 4.5-3 7.8-7 9.3-4-1.5-7-4.8-7-9.3V6.2l7-3Z" />
          <path d="M9.4 12.8 12 8.5l2.6 4.3m-4.1-1.3h3" />
        </svg>
      )
    case 'livery3d':
      return (
        <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12 3.3 19.4 7.6v8.8L12 20.7l-7.4-4.3V7.6L12 3.3Zm0 0v8.7m0 0 7.4-4.4M12 12 4.6 7.6m7.4 4.4v8.7" />
        </svg>
      )
    case 'garage':
      return (
        <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3.5 9.5 12 4.5l8.5 5v9.2a1.3 1.3 0 0 1-1.3 1.3H4.8a1.3 1.3 0 0 1-1.3-1.3V9.5Z" />
          <path d="M7.5 15.5h9M9 12.6h6" />
        </svg>
      )
  }
}

export interface QuickStartPopoverProps {
  page: Page
  settings: Settings
  pinned: boolean
  anchorRef: RefObject<HTMLElement | null>
  popoverRef?: RefObject<HTMLElement | null>
  onPin: () => void
  onTogglePin: () => void
  onClose: () => void
  onNavigate: (target: Page) => void
  onOpenFullGuide: () => void
  onOpenShortcuts?: () => void
  onMouseEnter: () => void
  onMouseLeave: () => void
}

function computePopoverStyle(anchor: HTMLElement | null): CSSProperties {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280
  const vh = typeof window !== 'undefined' ? window.innerHeight : 720
  const width = Math.min(560, Math.max(280, vw - 80))
  const maxHeight = Math.min(540, Math.max(260, vh - 28))
  const rect = anchor?.getBoundingClientRect()
  const rawLeft = rect ? Math.round(rect.right + 12) : 68
  const left = Math.max(12, Math.min(rawLeft, Math.max(12, vw - width - 12)))
  const rawBottom = rect ? Math.round(vh - rect.bottom) : 14
  const maxBottom = Math.max(14, vh - maxHeight - 14)
  const bottom = Math.max(14, Math.min(rawBottom, maxBottom))
  return { left, bottom, width, maxHeight }
}

export function QuickStartPopover({
  page,
  settings,
  pinned,
  anchorRef,
  popoverRef,
  onPin,
  onTogglePin,
  onClose,
  onNavigate,
  onOpenFullGuide,
  onOpenShortcuts,
  onMouseEnter,
  onMouseLeave,
}: QuickStartPopoverProps) {
  const [tab, setTab] = useState<GuideTab>('flows')
  const [popoverStyle, setPopoverStyle] = useState<CSSProperties>(() => computePopoverStyle(anchorRef.current))
  const localAsideRef = useRef<HTMLElement | null>(null)
  const bindAsideRef = useCallback(
    (node: HTMLElement | null) => {
      localAsideRef.current = node
      if (popoverRef && 'current' in popoverRef) {
        ;(popoverRef as { current: HTMLElement | null }).current = node
      }
    },
    [popoverRef],
  )

  useLayoutEffect(() => {
    const updatePosition = () => {
      setPopoverStyle(computePopoverStyle(anchorRef.current))
    }
    updatePosition()
    window.addEventListener('resize', updatePosition)
    window.addEventListener('scroll', updatePosition, true)
    return () => {
      window.removeEventListener('resize', updatePosition)
      window.removeEventListener('scroll', updatePosition, true)
    }
  }, [anchorRef])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing || e.defaultPrevented) return
      if (document.querySelector('[aria-modal="true"], dialog[open]')) return
      e.preventDefault()
      e.stopPropagation()
      onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  const currentPageLabel = PAGE_LABELS[page] || '当前页面'
  const tipConfig = PAGE_TIPS[page] || PAGE_TIPS['01']

  const tabOptions: readonly { value: GuideTab; label: ReactNode }[] = [
    { value: 'flows', label: '你想做什么？' },
    {
      value: 'tips',
      label: (
        <span className="fl-quick-start-tab-label">
          <span>当前页贴士</span>
          <span className="fl-quick-start-page-badge">{currentPageLabel}</span>
        </span>
      ),
    },
  ]

  const handleTabChange = (next: GuideTab) => {
    onPin()
    setTab(next)
  }

  const handleGo = (target: Page) => {
    onNavigate(target)
  }

  return createPortal(
    <aside
      ref={bindAsideRef}
      className={'fl-quick-start is-rail-pop' + (pinned ? ' is-pinned' : '')}
      id="quick-start"
      role="dialog"
      aria-label="快速上手向导"
      style={popoverStyle}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      onBlur={(e) => {
        if (pinned) return
        const next = e.relatedTarget as Node | null
        if (!next) return
        if (localAsideRef.current?.contains(next) || anchorRef.current?.contains(next)) return
        onClose()
      }}
    >
      <div className="fl-quick-start-head">
        <Seg
          value={tab}
          options={tabOptions}
          onChange={handleTabChange}
          className="fl-quick-start-seg"
          label="快速上手页签"
        />
        <div className="fl-quick-start-head-actions">
          <button
            type="button"
            className={'fl-quick-start-pin-btn' + (pinned ? ' is-active' : '')}
            aria-pressed={pinned}
            aria-label={pinned ? '取消钉住快速上手浮窗' : '钉住快速上手浮窗'}
            data-tooltip={pinned ? '已钉住 · 点击取消钉住' : '点击钉住浮窗'}
            onClick={onTogglePin}
          >
            <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M9.8 2.4 13.6 6.2l-1.5 1.5-1.1-.4-2.5 2.5.4 1.6-1.1 1.1-2.2-2.2-2.8 2.8 2.8-2.8-2.2-2.2 1.1-1.1 1.6.4 2.5-2.5-.4-1.1 1.6-1.4Z" />
            </svg>
          </button>
          <button
            type="button"
            className="fl-quick-start-close-btn"
            aria-label="关闭快速上手"
            onClick={onClose}
          >
            <Icon name="close" size={12} />
          </button>
        </div>
      </div>

      <div className="fl-quick-start-body">
        {tab === 'flows' ? (
          <div className="fl-quick-start-flows" role="region" aria-label="常用创作动线">
            {FLOW_CARDS.map((card) => {
              const availableNodes = card.nodes.filter((id) => pageAvailable(id, settings))
              const primaryTarget: Page = availableNodes[0] ?? 'settings'
              const allDisabled = availableNodes.length === 0
              const primaryLabel = allDisabled ? '去设置' : ''
              const triggerTip = allDisabled
                ? '当前工作区未启用此动线，点击前往设置调整工作区'
                : availableNodes[0] === card.nodes[0]
                  ? `点击直达「${PAGE_LABELS[primaryTarget]}」`
                  : `当前工作区已自动从「${PAGE_LABELS[primaryTarget]}」开始`

              return (
                <div
                  key={card.id}
                  className={'fl-quick-start-flow' + (allDisabled ? ' is-unavailable' : '')}
                >
                  <div className="fl-quick-start-flow-top">
                    <span className="fl-quick-start-flow-ico">
                      <FlowGlyph kind={card.icon} />
                    </span>
                    <button
                      type="button"
                      className="fl-quick-start-flow-trigger"
                      data-tooltip={triggerTip}
                      onClick={() => handleGo(primaryTarget)}
                      aria-label={`${card.title}，前往${allDisabled ? '设置切换工作区' : PAGE_LABELS[primaryTarget]}`}
                    >
                      <span className="fl-quick-start-flow-title">{card.title}</span>
                      <span className="fl-quick-start-flow-go">
                        {primaryLabel && <span>{primaryLabel}</span>}
                        <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <path d="M5 11 11 5M6.5 5H11v4.5" />
                        </svg>
                      </span>
                    </button>
                  </div>
                  <p className="fl-quick-start-flow-desc">
                    {allDisabled
                      ? '当前工作区未开启此动线模块，点此前往设置自由勾选或切换工作区。'
                      : card.desc}
                  </p>
                  <div className="fl-quick-start-nodes">
                    {card.nodes.map((nodeId, idx) => {
                      const enabled = pageAvailable(nodeId, settings)
                      const isCurrent = page === nodeId
                      return (
                        <span
                          key={nodeId}
                          style={{ display: 'inline-flex', alignItems: 'center', gap: 4, whiteSpace: 'nowrap' }}
                        >
                          {idx > 0 && (
                            <span className="fl-quick-start-node-sep" aria-hidden="true">
                              {card.sequential ? '→' : '·'}
                            </span>
                          )}
                          <button
                            type="button"
                            className={
                              'fl-quick-start-node' +
                              (isCurrent ? ' is-current' : '') +
                              (!enabled ? ' is-off' : '')
                            }
                            aria-disabled={!enabled || undefined}
                            tabIndex={enabled ? 0 : -1}
                            data-tooltip={
                              enabled ? undefined : `当前工作区未启用「${PAGE_LABELS[nodeId]}」，可在设置中开启`
                            }
                            onClick={(e) => {
                              e.stopPropagation()
                              if (!enabled) return
                              handleGo(nodeId)
                            }}
                          >
                            {isCurrent && <span className="fl-quick-start-node-dot" aria-hidden="true" />}
                            <span>{PAGE_LABELS[nodeId]}</span>
                          </button>
                        </span>
                      )
                    })}
                  </div>
                </div>
              )
            })}
          </div>
        ) : (
          <div className="fl-quick-start-tips-panel" role="region" aria-label={`${currentPageLabel}实操贴士`}>
            <div className="fl-quick-start-tips-lead">
              <span className="fl-quick-start-tips-page">{currentPageLabel}</span>
              <span className="fl-quick-start-tips-summary">{tipConfig.summary}</span>
            </div>
            <ol className="fl-quick-start-tips-list">
              {tipConfig.tips.map((tip, idx) => (
                <li key={tip.title} className="fl-quick-start-tip">
                  <span className="fl-quick-start-tip-idx" aria-hidden="true">{idx + 1}</span>
                  <div className="fl-quick-start-tip-copy">
                    <strong>{tip.title}</strong>
                    <p>{tip.detail}</p>
                  </div>
                </li>
              ))}
            </ol>
            <div className="fl-quick-start-keys" aria-label="核心快捷键与操作">
              <span className="fl-quick-start-keys-label">快捷</span>
              <div className="fl-quick-start-keys-row">
                {tipConfig.shortcuts.map((item) => (
                  <span key={item.kbd + item.label} className="fl-quick-start-key-chip">
                    <kbd className="fl-quick-start-kbd">{item.kbd}</kbd>
                    <span>{item.label}</span>
                  </span>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>

      <div className="fl-quick-start-foot">
        <span className="fl-quick-start-hint">
          <span className={'fl-quick-start-hint-dot' + (pinned ? ' is-pinned' : '')} aria-hidden="true" />
          <span>{pinned ? '已钉住 · 点击外部或 Esc 关闭' : '悬停速览 · 点击钉住 · Esc 关闭'}</span>
        </span>
        <div className="fl-quick-start-foot-actions">
          {onOpenShortcuts && (
            <button
              type="button"
              className="fl-quick-start-guide-btn"
              onClick={onOpenShortcuts}
            >
              <span>快捷键速查</span>
              <kbd className="fl-quick-start-kbd">Ctrl+/</kbd>
            </button>
          )}
          <button
            type="button"
            className="fl-quick-start-guide-btn"
            onClick={onOpenFullGuide}
          >
            <span>完整使用说明</span>
            <svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M5 11 11 5M6.5 5H11v4.5" />
            </svg>
          </button>
        </div>
      </div>
    </aside>,
    document.body,
  )
}
