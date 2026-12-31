import { useEffect, useId, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { RoboText } from './RoboMaxBadge'
import { Seg } from './ui'
import { useModalFocus } from './useModalFocus'
import { useModalPresence } from './useModalPresence'

type MarkTab = 'precision' | 'pipeline' | 'routing'
type MarkGenId = '1.0' | '2.0' | '2.1'

type MarkMilestone = {
  id: MarkGenId
  code: string
  tag: string
  era: string
  headline: string
  summary: string
  scoreLabel: string
  /** Overall vector/badge quality index 0..100 */
  precisionScore: number
  /** Layer efficiency / compactness index 0..100 */
  compactScore: number
  pipelineNote: string
  routingNote: string
  current?: boolean
}

const MARK_MILESTONES: MarkMilestone[] = [
  {
    id: '1.0',
    code: '1.0',
    tag: '初代探路',
    era: '早期版本',
    headline: '单路基础拟形起步',
    summary: '首次打通图片转车标导出链路，但多字整标容易笔画坍缩，紧挨无重叠拼块受抗锯齿透射影响易现 25% 细缝。',
    scoreLabel: '基础可用 · 42 分',
    precisionScore: 42,
    compactScore: 38,
    pipelineNote: '纯单路拟形缺少像素、字体与纯色矢量分流，简单字标也会消耗较多冗余图层。',
    routingNote: '单通道求解，尚未建立自动 / CPU / GPU 三路切换与复杂徽章分流门禁。',
  },
  {
    id: '2.0',
    code: '2.0',
    tag: '分治双路底座',
    era: '架构定型',
    headline: '分色拆块与重叠红线定型',
    summary: '确立分色拆块独立拟形与同色笔画实质重叠红线，彻底根除拼块细缝与眼孔填死，上线 GPU / CPU 自动双路求解。',
    scoreLabel: '稳定主力 · 76 分',
    precisionScore: 76,
    compactScore: 70,
    pipelineNote: '复杂阵营徽章与多色车标完整度显著跃升，并严禁自动穿透蒙版避免擦穿车漆底片。',
    routingNote: '成型自动 / CPU / GPU 三路入口与常驻求解服务，兼容无独显环境平稳出标。',
  },
  {
    id: '2.1',
    code: '2.1',
    tag: '三阶段解析引擎',
    era: '当前实装',
    headline: '像素网格 · 原生字标 · 洋葱剥壳三合一',
    summary: '在 2.0 底座前加入三态多色像素网格、11 套 FH6 原生字体单字 1 层盲配、28 图元遮挡感知洋葱剥壳与 XY-Cut 拆块救援，经 96/320px 双尺度回读闸门放行。',
    scoreLabel: '当前主力 · 96 分',
    precisionScore: 96,
    compactScore: 95,
    pipelineNote: '像素图严格 1 层实心底板且保前景字孔，英文原生字标单字 1 层精准命中，几何矢量大幅省层并严守真透明镂空。',
    routingNote: '确定性前端秒级解决像素、字标与几何标；高复杂摄影/渐变徽章平滑转交常驻 GPU / CPU 求解器兜底。',
    current: true,
  },
]

const MARK_HIGHLIGHTS = [
  {
    name: '原生字标省层效率',
    before: '多笔拼合',
    after: '单字 1 层',
    delta: '11 套字库',
    afterPct: 95,
  },
  {
    name: '纯色矢量洋葱剥壳',
    before: '零散碎片',
    after: '28 种图元',
    delta: '真透明镂空',
    afterPct: 92,
  },
  {
    name: '出图前双尺度回读',
    before: '无门禁',
    after: '96 / 320px',
    delta: '双闸门校验',
    afterPct: 96,
  },
] as const

const MARK_ROUTING_PILLS = [
  {
    k: '像素网格直出',
    v: '1× – 16×',
    d: '三态多色还原，容忍压缩噪点与宽幅像素图，1 层底板不糊边',
  },
  {
    k: '原生字体盲配',
    v: '11 套 FH6',
    d: '自动识别并匹配游戏原生字形单字 1 层输出，缺库自动降级',
  },
  {
    k: '遮挡洋葱剥壳',
    v: '28 种图元',
    d: '支持复杂几何嵌套与 XY-Cut 拆块救援，严守真透明镂空红线',
  },
  {
    k: '双端接力兜底',
    v: 'GPU / CPU',
    d: '高复杂徽章无缝交常驻求解器，有独显加速、无独显也能稳跑',
  },
] as const

function SpotlightCard({
  className = '',
  children,
}: {
  className?: string
  children: ReactNode
}) {
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect()
    e.currentTarget.style.setProperty('--spot-x', `${e.clientX - rect.left}px`)
    e.currentTarget.style.setProperty('--spot-y', `${e.clientY - rect.top}px`)
  }
  return (
    <div className={'fl-spot-card ' + className} onPointerMove={onPointerMove}>
      {children}
    </div>
  )
}

function smoothPath(pts: Array<{ x: number; y: number }>): string {
  if (!pts.length) return ''
  if (pts.length === 1) return `M ${pts[0].x} ${pts[0].y}`
  let d = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i]
    const p1 = pts[i + 1]
    const dx = (p1.x - p0.x) * 0.42
    d += ` C ${(p0.x + dx).toFixed(1)} ${p0.y.toFixed(1)}, ${(p1.x - dx).toFixed(1)} ${p1.y.toFixed(1)}, ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`
  }
  return d
}

function MarkPrecisionChart({
  selectedId,
  onSelect,
}: {
  selectedId: MarkGenId
  onSelect: (id: MarkGenId) => void
}) {
  const uid = useId().replace(/:/g, '')
  const W = 680
  const H = 178
  const padL = 52
  const padR = 36
  const padT = 30
  const padB = 30
  const plotW = W - padL - padR
  const plotH = H - padT - padB

  const pts = MARK_MILESTONES.map((m, idx) => ({
    ...m,
    x: padL + (plotW * idx) / (MARK_MILESTONES.length - 1),
    y: padT + plotH * (1 - m.precisionScore / 100),
  }))

  const lineD = smoothPath(pts)
  const areaD = `${lineD} L ${pts[pts.length - 1].x.toFixed(1)} ${(padT + plotH).toFixed(1)} L ${pts[0].x.toFixed(1)} ${(padT + plotH).toFixed(1)} Z`
  const curSegD = smoothPath([pts[1], pts[2]])
  const active = pts.find((p) => p.id === selectedId) ?? pts[pts.length - 1]
  const yTicks = [25, 50, 75, 100]

  const calloutW = 148
  const calloutX = Math.max(padL + 4, Math.min(W - padR - calloutW, active.x - calloutW / 2))
  const calloutY = Math.max(4, active.y - 36)

  return (
    <div className="fl-evo-chart-card">
      <div className="fl-evo-chart-head">
        <span className="fl-evo-chart-title">车标与字标综合求解精度演进（越高越锐利干净）</span>
        <span className="fl-evo-chart-legend">
          <i className="is-solid" aria-hidden="true" />
          <span>综合求解指数</span>
        </span>
      </div>
      <svg
        className="fl-evo-svg"
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="xMidYMid meet"
        shapeRendering="geometricPrecision"
        role="img"
        aria-label="图标引擎 Mark 1.0 至 2.1 求解精度演进曲线"
      >
        <defs>
          <linearGradient id={`mark-prec-area-${uid}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--nothing-red-ink, var(--nothing-red))" stopOpacity="0.25" />
            <stop offset="78%" stopColor="var(--nothing-red-ink, var(--nothing-red))" stopOpacity="0.04" />
            <stop offset="100%" stopColor="var(--nothing-red-ink, var(--nothing-red))" stopOpacity="0" />
          </linearGradient>
        </defs>

        {yTicks.map((val) => {
          const gy = padT + plotH * (1 - val / 100)
          return (
            <g key={val}>
              <line x1={padL} y1={gy} x2={W - padR} y2={gy} className="fl-evo-grid-line" />
              <text x={padL - 10} y={gy + 4} textAnchor="end" className="fl-evo-axis-label dot-num">
                {val}%
              </text>
            </g>
          )
        })}

        <line x1={active.x} y1={padT} x2={active.x} y2={padT + plotH} className="fl-evo-crosshair" />

        <path d={areaD} fill={`url(#mark-prec-area-${uid})`} className="fl-evo-area-in" />
        <path d={lineD} fill="none" className="fl-evo-curve-base fl-evo-line-draw" />
        <path d={curSegD} fill="none" className="fl-evo-curve-accent fl-evo-line-draw" />

        {pts.map((pt) => {
          const isSel = pt.id === selectedId
          return (
            <g
              key={pt.id}
              className="fl-evo-point-group"
              onMouseEnter={() => onSelect(pt.id)}
              onClick={() => onSelect(pt.id)}
            >
              <rect x={pt.x - 56} y={padT - 12} width={112} height={plotH + 34} fill="transparent" />
              {isSel && <circle cx={pt.x} cy={pt.y} r={10} className="fl-evo-node-halo" />}
              <circle
                cx={pt.x}
                cy={pt.y}
                r={isSel ? 5.2 : 4}
                className={'fl-evo-node-dot' + (pt.current || isSel ? ' is-accent' : '')}
              />
              <text
                x={pt.x}
                y={H - 8}
                textAnchor="middle"
                className={'fl-evo-x-label dot-num' + (isSel ? ' is-active' : '')}
              >
                Mark {pt.code}
              </text>
            </g>
          )
        })}

        <g className="fl-evo-callout" transform={`translate(${calloutX}, ${calloutY})`}>
          <rect width={calloutW} height={24} rx={12} className="fl-evo-callout-bg" />
          <text x={calloutW / 2} y={15.5} textAnchor="middle" className="fl-evo-callout-text dot-num">
            {active.scoreLabel}
          </text>
        </g>
      </svg>
    </div>
  )
}

function MarkPipelineDualChart({
  selectedId,
  onSelect,
}: {
  selectedId: MarkGenId
  onSelect: (id: MarkGenId) => void
}) {
  const uid = useId().replace(/:/g, '')
  const W = 680
  const H = 178
  const padL = 52
  const padR = 36
  const padT = 30
  const padB = 30
  const plotW = W - padL - padR
  const plotH = H - padT - padB

  const pts = MARK_MILESTONES.map((m, idx) => ({
    ...m,
    x: padL + (plotW * idx) / (MARK_MILESTONES.length - 1),
    y: padT + plotH * (1 - m.precisionScore / 100),
    cy: padT + plotH * (1 - m.compactScore / 100),
  }))

  const pLineD = smoothPath(pts.map((p) => ({ x: p.x, y: p.y })))
  const cLineD = smoothPath(pts.map((p) => ({ x: p.x, y: p.cy })))
  const pAreaD = `${pLineD} L ${pts[pts.length - 1].x.toFixed(1)} ${(padT + plotH).toFixed(1)} L ${pts[0].x.toFixed(1)} ${(padT + plotH).toFixed(1)} Z`

  const active = pts.find((p) => p.id === selectedId) ?? pts[pts.length - 1]
  const yTicks = [25, 50, 75, 100]

  const calloutW = 166
  const topY = Math.min(active.y, active.cy)
  const calloutX = Math.max(padL + 4, Math.min(W - padR - calloutW, active.x - calloutW / 2))
  const calloutY = Math.max(4, topY - 34)

  return (
    <div className="fl-evo-chart-card">
      <div className="fl-evo-chart-head">
        <span className="fl-evo-chart-title">几何还原保真度与图层紧凑度双曲线</span>
        <span className="fl-evo-chart-legend">
          <i className="is-solid" aria-hidden="true" />
          <span>还原保真</span>
          <i className="is-dashed" aria-hidden="true" />
          <span>省层紧凑度</span>
        </span>
      </div>
      <svg
        className="fl-evo-svg"
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="xMidYMid meet"
        shapeRendering="geometricPrecision"
        role="img"
        aria-label="图标引擎还原保真度与省层紧凑度双曲线"
      >
        <defs>
          <linearGradient id={`mark-dual-area-${uid}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--nothing-red-ink, var(--nothing-red))" stopOpacity="0.22" />
            <stop offset="85%" stopColor="var(--nothing-red-ink, var(--nothing-red))" stopOpacity="0.02" />
            <stop offset="100%" stopColor="var(--nothing-red-ink, var(--nothing-red))" stopOpacity="0" />
          </linearGradient>
        </defs>

        {yTicks.map((val) => {
          const gy = padT + plotH * (1 - val / 100)
          return (
            <g key={val}>
              <line x1={padL} y1={gy} x2={W - padR} y2={gy} className="fl-evo-grid-line" />
              <text x={padL - 10} y={gy + 4} textAnchor="end" className="fl-evo-axis-label dot-num">
                {val}%
              </text>
            </g>
          )
        })}

        <line x1={active.x} y1={padT} x2={active.x} y2={padT + plotH} className="fl-evo-crosshair" />

        <path d={pAreaD} fill={`url(#mark-dual-area-${uid})`} className="fl-evo-area-in" />
        <path d={cLineD} fill="none" className="fl-evo-curve-dashed fl-evo-line-draw" />
        <path d={pLineD} fill="none" className="fl-evo-curve-accent fl-evo-line-draw" />

        {pts.map((pt) => {
          const isSel = pt.id === selectedId
          return (
            <g
              key={pt.id}
              className="fl-evo-point-group"
              onMouseEnter={() => onSelect(pt.id)}
              onClick={() => onSelect(pt.id)}
            >
              <rect x={pt.x - 56} y={padT - 12} width={112} height={plotH + 34} fill="transparent" />
              {isSel && <circle cx={pt.x} cy={pt.cy} r={8.5} className="fl-evo-node-halo is-muted" />}
              <circle cx={pt.x} cy={pt.cy} r={isSel ? 4.4 : 3.4} className="fl-evo-node-dot is-secondary" />
              {isSel && <circle cx={pt.x} cy={pt.y} r={9.5} className="fl-evo-node-halo" />}
              <circle
                cx={pt.x}
                cy={pt.y}
                r={isSel ? 5.2 : 4}
                className={'fl-evo-node-dot' + (pt.current || isSel ? ' is-accent' : '')}
              />
              <text
                x={pt.x}
                y={H - 8}
                textAnchor="middle"
                className={'fl-evo-x-label dot-num' + (isSel ? ' is-active' : '')}
              >
                Mark {pt.code}
              </text>
            </g>
          )
        })}

        <g className="fl-evo-callout" transform={`translate(${calloutX}, ${calloutY})`}>
          <rect width={calloutW} height={24} rx={12} className="fl-evo-callout-bg" />
          <text x={calloutW / 2} y={15.5} textAnchor="middle" className="fl-evo-callout-text dot-num">
            保真 {active.precisionScore}% · 省层 {active.compactScore}%
          </text>
        </g>
      </svg>
    </div>
  )
}

export function MarkEvolutionModal({
  open,
  backendLabel,
  onClose,
}: {
  open: boolean
  backendLabel: string
  onClose: () => void
}) {
  const [tab, setTab] = useState<MarkTab>('precision')
  const [selectedId, setSelectedId] = useState<MarkGenId>('2.1')
  const dialogRef = useRef<HTMLDivElement>(null)
  const { mounted, closing } = useModalPresence(open, 145)

  useModalFocus(dialogRef, open, onClose)

  useEffect(() => {
    if (!open) return
    setTab('precision')
    setSelectedId('2.1')
  }, [open])

  if (!mounted) return null

  const activeMilestone = MARK_MILESTONES.find((m) => m.id === selectedId) ?? MARK_MILESTONES[MARK_MILESTONES.length - 1]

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
        aria-label="织形图标引擎 · 演进档案"
        className="fl-hard-alert-card fl-engine-evo-modal"
        data-closing={closing ? 'true' : undefined}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="fl-engine-evo-head">
          <div className="fl-engine-evo-head-left">
            <span className="fl-engine-evo-kicker">FORMLOOM MARK ENGINE · 演进档案</span>
            <div className="fl-engine-evo-title-row">
              <RoboText text="1.0 - 2.1" height={15} accent label="图标引擎 1.0 至 2.1" />
              <span className="fl-engine-evo-live-pill">
                <i aria-hidden="true" />
                <span>当前实装 · Mark 2.1 三阶段求解</span>
              </span>
            </div>
          </div>
          <div className="fl-engine-evo-head-right">
            <span className="section-meta">{backendLabel}</span>
            <button
              type="button"
              className="fl-engine-evo-close"
              onClick={onClose}
              aria-label="关闭图标引擎演进档案"
            >
              ×
            </button>
          </div>
        </div>

        <div className="fl-engine-evo-body">
          <div className="fl-engine-evo-kpis">
            <SpotlightCard className="fl-engine-evo-kpi is-hero">
              <span className="fl-engine-evo-kpi-k">原生字标省层</span>
              <strong className="fl-engine-evo-kpi-v dot-num">单字 1 层</strong>
              <span className="fl-engine-evo-kpi-s">11 套 FH6 原生字体自动盲配</span>
            </SpotlightCard>
            <SpotlightCard className="fl-engine-evo-kpi">
              <span className="fl-engine-evo-kpi-k">几何洋葱剥壳</span>
              <strong className="fl-engine-evo-kpi-v dot-num">28 种图元</strong>
              <span className="fl-engine-evo-kpi-s">遮挡感知解析 · 守住真透明镂空</span>
            </SpotlightCard>
            <SpotlightCard className="fl-engine-evo-kpi">
              <span className="fl-engine-evo-kpi-k">双尺度回读闸门</span>
              <strong className="fl-engine-evo-kpi-v dot-num">96 / 320px</strong>
              <span className="fl-engine-evo-kpi-s">像素 / 字体 / 几何 / GPU 四路接力</span>
            </SpotlightCard>
          </div>

          <div className="fl-engine-evo-toolbar">
            <span className="fl-engine-evo-sec-title">代际演进趋势</span>
            <Seg<MarkTab>
              value={tab}
              onChange={setTab}
              options={[
                { value: 'precision', label: '求解精度' },
                { value: 'pipeline', label: '解析管线' },
                { value: 'routing', label: '路由与兼容' },
              ]}
            />
          </div>

          <div className="fl-engine-evo-stage">
            {tab === 'precision' && (
              <div key="precision" className="fl-engine-evo-panel">
                <MarkPrecisionChart selectedId={selectedId} onSelect={setSelectedId} />
                <div className="fl-engine-evo-bench-grid">
                  {MARK_HIGHLIGHTS.map((item) => (
                    <div key={item.name} className="fl-engine-evo-bench-item">
                      <div className="fl-engine-evo-bench-top">
                        <span>{item.name}</span>
                        <em className="dot-num">{item.delta}</em>
                      </div>
                      <div className="fl-engine-evo-bench-track" aria-hidden="true">
                        <span className="fl-engine-evo-bench-old" style={{ width: '100%' }} />
                        <span className="fl-engine-evo-bench-new" style={{ width: `${item.afterPct}%` }} />
                      </div>
                      <div className="fl-engine-evo-bench-nums dot-num">
                        <span>旧版: {item.before}</span>
                        <span>2.1: <strong>{item.after}</strong></span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {tab === 'pipeline' && (
              <div key="pipeline" className="fl-engine-evo-panel">
                <MarkPipelineDualChart selectedId={selectedId} onSelect={setSelectedId} />
                <div className="fl-engine-evo-compare">
                  <SpotlightCard className="fl-engine-evo-compare-col">
                    <span className="fl-engine-evo-compare-k">Mark 2.0 双路优化底座</span>
                    <strong>分色拆块 + 实质重叠</strong>
                    <p>
                      把多色图案拆成独立色块拟形并保持同色笔画内部重叠，根治紧挨拼块的 25% 抗锯齿细缝；严禁自动开启穿透蒙版避免擦穿车漆。
                    </p>
                  </SpotlightCard>
                  <SpotlightCard className="fl-engine-evo-compare-col is-accent">
                    <span className="fl-engine-evo-compare-k">Mark 2.1 三阶段前端（当前）</span>
                    <strong>像素 / 字标 / 矢量确定性秒解</strong>
                    <p>
                      先用三态像素网格、11 套原生字体与 28 图元洋葱剥壳把规则图案压到极致省层，再用 XY-Cut 拆块救援与双尺度回读把关，复杂徽章无缝转交 GPU 兜底。
                    </p>
                  </SpotlightCard>
                </div>
              </div>
            )}

            {tab === 'routing' && (
              <div key="routing" className="fl-engine-evo-panel">
                <div className="fl-engine-evo-hw-grid">
                  {MARK_ROUTING_PILLS.map((item) => (
                    <SpotlightCard key={item.k} className="fl-engine-evo-hw-card">
                      <span className="fl-engine-evo-hw-k">{item.k}</span>
                      <strong className="fl-engine-evo-hw-v dot-num">{item.v}</strong>
                      <span className="fl-engine-evo-hw-d">{item.d}</span>
                    </SpotlightCard>
                  ))}
                </div>
                <div className="fl-engine-evo-hw-note">
                  <strong>为什么 Mark 2.1 同时保留自动 / CPU / GPU 三路？</strong>
                  <span>
                    经 24 张陌生徽章对照验证，强制全交纯 GPU 或全自动强挑反而会让部分干净矢量耗时暴涨且细节粘连；由确定性前端优先解规则图标、复杂渐变交常驻求解器，既快又稳。
                  </span>
                </div>
              </div>
            )}
          </div>

          <div className="fl-engine-evo-timeline is-3col" role="tablist" aria-label="图标引擎代际时间轴">
            {MARK_MILESTONES.map((m) => {
              const isSel = m.id === selectedId
              return (
                <button
                  key={m.id}
                  type="button"
                  role="tab"
                  aria-selected={isSel}
                  className={'fl-engine-evo-node' + (isSel ? ' is-active' : '') + (m.current ? ' is-current' : '')}
                  onClick={() => setSelectedId(m.id)}
                >
                  <span className="fl-engine-evo-node-top">
                    <strong className="dot-num">Mark {m.code}</strong>
                    <em>{m.era}</em>
                  </span>
                  <span className="fl-engine-evo-node-sub">{m.tag}</span>
                </button>
              )
            })}
          </div>

          <div className="fl-engine-evo-detail">
            <div className="fl-engine-evo-detail-head">
              <strong className="dot-num">Mark {activeMilestone.code}</strong>
              <span className="fl-engine-evo-detail-sep" aria-hidden="true">·</span>
              <span>{activeMilestone.headline}</span>
            </div>
            <p className="fl-engine-evo-detail-copy">
              {tab === 'pipeline'
                ? activeMilestone.pipelineNote
                : tab === 'routing'
                  ? activeMilestone.routingNote
                  : activeMilestone.summary}
            </p>
          </div>
        </div>

        <div className="fl-engine-evo-foot">
          <span className="section-meta">
            数据口径：基于历史 43 项车标字标实测实验与 96/320px 双尺度回读验收沉淀。
          </span>
          <button type="button" className="btn-primary" onClick={onClose}>
            收起档案
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
