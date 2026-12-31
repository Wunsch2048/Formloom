import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { RoboText } from './RoboMaxBadge'
import { Seg } from './ui'
import { useModalFocus } from './useModalFocus'
import { useModalPresence } from './useModalPresence'

type ShortcutScope = 'all' | 'global' | 'livery3d' | 'editor2d' | 'artwork'

type ShortcutItem = {
  scope: Exclude<ShortcutScope, 'all'>
  scopeLabel: string
  keys: string[]
  action: string
  detail: string
}

const SHORTCUTS: ShortcutItem[] = [
  // 全局
  { scope: 'global', scopeLabel: '全局', keys: ['Ctrl', 'K'], action: '打开全局命令面板', detail: '模糊直达任意模块、快速切换工程、切换深浅主题或唤出工具弹窗' },
  { scope: 'global', scopeLabel: '全局', keys: ['Ctrl', '/'], action: '打开快捷键速查表', detail: '任意页面一键唤出或收起本面板（非贴图编辑页也可按 ?）' },
  { scope: 'global', scopeLabel: '全局', keys: ['Ctrl', 'S'], action: '保存当前工程 / 草稿', detail: '在工程、涂装编辑器与贴图编辑器中同步保存进度' },
  { scope: 'global', scopeLabel: '全局', keys: ['Esc'], action: '关闭弹窗 / 取消当前操作', detail: '收起浮层、退出框选或取消当前拖拽状态' },

  // 涂装编辑器 (3D)
  { scope: 'livery3d', scopeLabel: '涂装编辑器', keys: ['Ctrl', 'Z'], action: '撤销上一步', detail: '回退图层变换、删除、改漆或顺序调整' },
  { scope: 'livery3d', scopeLabel: '涂装编辑器', keys: ['Ctrl', 'Y'], action: '重做（或 Ctrl+Shift+Z）', detail: '恢复刚撤销的涂装操作' },
  { scope: 'livery3d', scopeLabel: '涂装编辑器', keys: ['Ctrl', 'X / C / V'], action: '跨面剪切 / 复制 / 粘贴', detail: '选中图层后可切换到车身任意 11 分区直接粘贴落位' },
  { scope: 'livery3d', scopeLabel: '涂装编辑器', keys: ['Ctrl', 'D'], action: '原位复制所选图层', detail: '快速生成同坐标副本，配合镜像或微调使用' },
  { scope: 'livery3d', scopeLabel: '涂装编辑器', keys: ['Ctrl', 'G'], action: '编组 / 拆组', detail: '多选后按 Ctrl+G 成组，画布双击组内图层可穿透编辑' },
  { scope: 'livery3d', scopeLabel: '涂装编辑器', keys: ['Shift', '点击 / 框选'], action: '多选或框选图层', detail: '在画布与图层树中批量勾选、统一平移缩放' },
  { scope: 'livery3d', scopeLabel: '涂装编辑器', keys: ['Ctrl', 'Shift', 'H'], action: '水平翻转所选层', detail: '一键镜像翻转选中图层或编组' },
  { scope: 'livery3d', scopeLabel: '涂装编辑器', keys: ['[', ']'], action: '上移 / 下移图层层级', detail: '按住 Ctrl+[ / Ctrl+] 可直接置底或置顶' },
  { scope: 'livery3d', scopeLabel: '涂装编辑器', keys: ['方向键'], action: '像素级微调位置', detail: '按住 Shift+方向键可大步距快速移动' },
  { scope: 'livery3d', scopeLabel: '涂装编辑器', keys: ['Delete'], action: '安全删除所选图层', detail: '防误触设计，删除请使用 Delete 键' },
  { scope: 'livery3d', scopeLabel: '涂装编辑器', keys: ['Ctrl', '\\'], action: '纯净看车模式', detail: '临时收起两侧工作栏，全屏审视车身涂装' },
  { scope: 'livery3d', scopeLabel: '涂装编辑器', keys: ['空格', '拖拽'], action: '2D 展平视图平移画布', detail: '在平面精修模式下按住空格拖动视口' },

  // 贴图编辑器 (2D)
  { scope: 'editor2d', scopeLabel: '贴图编辑器', keys: ['1 – 9'], action: '快速插入常用基础形状', detail: '对应底部快捷栏前 9 枚常用图元' },
  { scope: 'editor2d', scopeLabel: '贴图编辑器', keys: ['Ctrl', '点击'], action: '穿透编组直选子图层', detail: '跳过外层编组直接点选底层目标形状' },
  { scope: 'editor2d', scopeLabel: '贴图编辑器', keys: ['Ctrl', '拖边控点'], action: '斜切（Shear）变换', detail: '拖拽选框四边中点时按住 Ctrl 可做倾斜变形' },
  { scope: 'editor2d', scopeLabel: '贴图编辑器', keys: ['Delete'], action: '删除所选图层', detail: '已屏蔽 Backspace 防止打字误删图层' },
  { scope: 'editor2d', scopeLabel: '贴图编辑器', keys: ['\\'], action: '按住透视参考底图', detail: '临摹手绘时临时隐藏图元核对底层原图' },
  { scope: 'editor2d', scopeLabel: '贴图编辑器', keys: ['空格', '拖拽'], action: '平移画布', detail: '配合滚轮无级缩放细节' },
  { scope: 'editor2d', scopeLabel: '贴图编辑器', keys: ['?'], action: '贴图编辑器自带按键面板', detail: '查看并自定义贴图编辑器的全部键位绑定' },

  // 抠图配色
  { scope: 'artwork', scopeLabel: '抠图配色', keys: ['[', ']'], action: '缩小 / 放大画笔尺寸', detail: '手动修补模式下按 Shift+[ / ] 可 1px 精调笔刷大小' },
  { scope: 'artwork', scopeLabel: '抠图配色', keys: ['Enter'], action: '应用局部框选修补', detail: '框选模式下按回车确认当前区域，Ctrl+Enter 直接提交' },
  { scope: 'artwork', scopeLabel: '抠图配色', keys: ['Esc'], action: '取消未应用的局部草稿', detail: '丢弃当前局部框选草稿回到安全态' },
]

export function ShortcutHelpModal({
  open,
  onClose,
}: {
  open: boolean
  onClose: () => void
}) {
  const [scope, setScope] = useState<ShortcutScope>('all')
  const [query, setQuery] = useState('')
  const dialogRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const { mounted, closing } = useModalPresence(open, 145)

  useModalFocus(dialogRef, open, onClose)

  useEffect(() => {
    if (!open) return
    setQuery('')
    const id = window.setTimeout(() => searchRef.current?.focus({ preventScroll: true }), 40)
    return () => window.clearTimeout(id)
  }, [open])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return SHORTCUTS.filter((item) => {
      if (scope !== 'all' && item.scope !== scope) return false
      if (!q) return true
      const hay = `${item.scopeLabel} ${item.keys.join(' ')} ${item.action} ${item.detail}`.toLowerCase()
      return hay.includes(q)
    })
  }, [scope, query])

  if (!mounted) return null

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
        aria-label="织形快捷键速查表"
        className="fl-hard-alert-card fl-kbd-modal"
        data-closing={closing ? 'true' : undefined}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="fl-engine-evo-head">
          <div className="fl-engine-evo-head-left">
            <span className="fl-engine-evo-kicker">FORMLOOM SHORTCUTS · 快捷键速查</span>
            <div className="fl-engine-evo-title-row">
              <RoboText text="KEYMAP" height={15} />
              <span className="fl-engine-evo-live-pill">
                <i aria-hidden="true" />
                <span>Ctrl + /</span>
              </span>
            </div>
          </div>
          <div className="fl-engine-evo-head-right">
            <span className="section-meta dot-num">{filtered.length} / {SHORTCUTS.length} 项</span>
            <button
              type="button"
              className="fl-engine-evo-close"
              onClick={onClose}
              aria-label="关闭快捷键速查表"
            >
              ×
            </button>
          </div>
        </div>

        <div className="fl-kbd-body">
          <div className="fl-kbd-controls">
            <input
              ref={searchRef}
              type="search"
              className="text-input fl-kbd-search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索按键或功能（如：编组、镜像、Delete、画笔）"
              aria-label="搜索快捷键"
            />
            <Seg<ShortcutScope>
              value={scope}
              onChange={setScope}
              options={[
                { value: 'all', label: '全部' },
                { value: 'global', label: '全局' },
                { value: 'livery3d', label: '涂装 3D' },
                { value: 'editor2d', label: '贴图 2D' },
                { value: 'artwork', label: '抠图' },
              ]}
            />
          </div>

          <div className="fl-kbd-list" role="list">
            {filtered.length === 0 ? (
              <div className="fl-kbd-empty">
                <strong>没有匹配的快捷键</strong>
                <span>试试换个关键词，比如「复制」「画笔」「删除」或切换分组。</span>
              </div>
            ) : (
              filtered.map((item) => (
                <div key={`${item.scope}-${item.keys.join('-')}-${item.action}`} className="fl-kbd-row" role="listitem">
                  <div className="fl-kbd-row-main">
                    <div className="fl-kbd-row-top">
                      {scope === 'all' && <span className="fl-kbd-scope">{item.scopeLabel}</span>}
                      <strong>{item.action}</strong>
                    </div>
                    <span className="fl-kbd-detail">{item.detail}</span>
                  </div>
                  <div className="fl-kbd-caps" aria-label={item.keys.join(' + ')}>
                    {item.keys.map((k, idx) => (
                      <span key={`${k}-${idx}`} className="fl-kbd-cap-wrap">
                        {idx > 0 && <em className="fl-kbd-plus">+</em>}
                        <kbd className="fl-kbd-cap dot-num">{k}</kbd>
                      </span>
                    ))}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        <div className="fl-engine-evo-foot">
          <span className="section-meta">
            {scope !== 'editor2d' ? '提示：贴图编辑器的键位还支持在编辑器内按 ? 自定义改键。' : ''}
          </span>
          <button type="button" className="btn-primary" onClick={onClose}>
            知道了
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
