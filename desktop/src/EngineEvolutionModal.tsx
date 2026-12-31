import { useEffect, useId, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { RoboText } from './RoboMaxBadge'
import { Seg } from './ui'
import { useModalFocus } from './useModalFocus'
import { useModalPresence } from './useModalPresence'

type MetricTab = 'speed' | 'quality' | 'hardware'
type GenId = '1.0' | '1.1' | '1.2' | '1.2-r5'

type Milestone = {
  id: GenId
  code: string
  tag: string
  era: string
  headline: string
  summary: string
  speedLabel: string
  speedSub: string
  /** Throughput multiplier relative to 1.0 baseline (1.0x -> 11.2x) */
  speedMultiplier: number
  /** Visual fidelity index on unified 0..100 scale */
  qualityScore: number
  /** Run-to-run bit reproducibility index on 0..100 scale */
  stabilityScore: number
  qualityTag: string
  qualityNote: string
  hardwareTag: string
  hardwareNote: string
  current?: boolean
}

const MILESTONES: Milestone[] = [
  {
    id: '1.0',
    code: '1.0',
    tag: '初代起步',
    era: '早期版本',
    headline: '自研立绘管线从零跑通',
    summary: '首次实现独立立绘生成与游戏原生导出，支持标准 3,000 层单面涂装，但单张通常要等 10–16 分钟。',
    speedLabel: '约 10–16 分钟',
    speedSub: '初代基准 1.0×',
    speedMultiplier: 1.0,
    qualityScore: 46,
    stabilityScore: 42,
    qualityTag: '基础还原',
    qualityNote: '单阶段逐层寻优，大色块能成形，但精细发丝和眼部细节还不够稳。',
    hardwareTag: '基础单路管线',
    hardwareNote: '常规 3,000 层输出，还未引入显存常驻渲染，等待时间偏长。',
  },
  {
    id: '1.1',
    code: '1.1',
    tag: '管线提速',
    era: '中代迭代',
    headline: 'GPU 调度提速与透明直出',
    summary: '重构显卡调度把单张耗时压到 3–4 分钟，同时打通透明背景原生回读与跨车面分面裁切基础。',
    speedLabel: '约 3–4 分钟',
    speedSub: '效率约 3.5×',
    speedMultiplier: 3.5,
    qualityScore: 68,
    stabilityScore: 60,
    qualityTag: '透明直出',
    qualityNote: '透明背景不再带脏灰边，整体轮廓与贴合度较初代明显干净。',
    hardwareTag: 'CUDA 提速起步',
    hardwareNote: '成型多档预算调度，为后续双引擎与局部补画打下底座。',
  },
  {
    id: '1.2',
    code: '1.2',
    tag: 'Tile16 主力引擎',
    era: '主力架构',
    headline: '显存常驻零拷贝 · 单张进 90 秒',
    summary: '升级 Tile16 显存常驻架构与多图元联合优化，单张跃进至 80–96 秒；同步推出 Vulkan H2 通用引擎与 MAX 30K 超限切片。',
    speedLabel: '约 80–96 秒',
    speedSub: '效率约 9.0×',
    speedMultiplier: 9.0,
    qualityScore: 95,
    stabilityScore: 76,
    qualityTag: '高保真主力',
    qualityNote: '五官锐度、透明边缘与发丝层次大幅跃升；不过显卡并发计算顺序不固定，同图复跑偶有细微起伏。',
    hardwareTag: '双引擎 + 30K',
    hardwareNote: '显存常驻大幅减少数据来回搬运，开放 Vulkan H2 通用显卡支持与 30,000 层超限切片。',
  },
  {
    id: '1.2-r5',
    code: '1.2 R5',
    tag: '确定性提速补丁',
    era: '当前实装',
    headline: '固定顺序加速 · 更快且每次分毫不差',
    summary: '用固定顺序的整数归约替代高争用浮点写入，直接消灭显卡排队瓶颈：出图再快 12.5%–24.2%，同时同一张图反复生成逐字节一致、画质零妥协。',
    speedLabel: '约 60–80 秒',
    speedSub: '效率约 11.2×（+24.2%）',
    speedMultiplier: 11.2,
    qualityScore: 95,
    stabilityScore: 100,
    qualityTag: '零损 · 100% 一致',
    qualityNote: '彻底消除复跑时的五官偶发波动，同图同参数次次完全一致，并自带溢出自动回退保护。',
    hardwareTag: '显存增量 < 1 MB',
    hardwareNote: '额外显存开销几乎为零；NVIDIA 算力 7.5+（GTX 16 系起）均可开启 CUDA，其他显卡走 Vulkan H2。',
    current: true,
  },
]

const R5_BENCH_PAIRS = [
  {
    name: '标准人像 A · 同配方',
    before: '67.9 s',
    after: '59.4 s',
    delta: '-12.5%',
    afterPct: 87.5,
  },
  {
    name: '复杂细节 B · 同配方',
    before: '87.2 s',
    after: '71.4 s',
    delta: '-18.2%',
    afterPct: 81.8,
  },
  {
    name: '2,500 层端到端峰值',
    before: '1.00×',
    after: '1.24×',
    delta: '+24.25%',
    afterPct: 80.5,
  },
] as const

const HARDWARE_PILLS = [
  {
    k: 'R5 额外显存',
    v: '< 1 MB',
    d: '几乎零额外占用，不抬高原有显存门槛',
  },
  {
    k: 'CUDA 支持范围',
    v: 'GTX 16 / RTX',
    d: 'NVIDIA 算力 7.5 及以上显卡均可开启标准引擎',
  },
  {
    k: '通用显卡方案',
    v: 'Vulkan H2',
    d: 'AMD / Intel 与核显通过通用引擎平稳运行',
  },
  {
    k: '超限切片上限',
    v: 'MAX 30K',
    d: '双引擎均支持单面最高 30,000 层自动对齐',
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

/** Build a smooth monotone-like cubic Bezier path through ordered points */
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

function SpeedAreaChart({
  selectedId,
  onSelect,
}: {
  selectedId: GenId
  onSelect: (id: GenId) => void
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
  const maxVal = 12.5

  const pts = MILESTONES.map((m, idx) => {
    const x = padL + (plotW * idx) / (MILESTONES.length - 1)
    const y = padT + plotH * (1 - m.speedMultiplier / maxVal)
    return { ...m, x, y }
  })

  const lineD = smoothPath(pts)
  const areaD = `${lineD} L ${pts[pts.length - 1].x.toFixed(1)} ${(padT + plotH).toFixed(1)} L ${pts[0].x.toFixed(1)} ${(padT + plotH).toFixed(1)} Z`
  const r5SegD = smoothPath([pts[2], pts[3]])
  const active = pts.find((p) => p.id === selectedId) ?? pts[pts.length - 1]
  const yTicks = [0, 4, 8, 12]

  const calloutW = 148
  const calloutX = Math.max(padL + 4, Math.min(W - padR - calloutW, active.x - calloutW / 2))
  const calloutY = Math.max(4, active.y - 36)

  return (
    <div className="fl-evo-chart-card">
      <div className="fl-evo-chart-head">
        <span className="fl-evo-chart-title">相对生成效率曲线（以 1.0 为 1× 基准，越高越快）</span>
        <span className="fl-evo-chart-legend">
          <i className="is-solid" aria-hidden="true" />
          <span>2,500 层吞吐倍率</span>
        </span>
      </div>
      <svg
        className="fl-evo-svg"
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="xMidYMid meet"
        shapeRendering="geometricPrecision"
        role="img"
        aria-label="立绘引擎 1.0 至 1.2 R5 生成速度演进曲线"
      >
        <defs>
          <linearGradient id={`evo-speed-area-${uid}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--nothing-red-ink, var(--nothing-red))" stopOpacity="0.26" />
            <stop offset="78%" stopColor="var(--nothing-red-ink, var(--nothing-red))" stopOpacity="0.04" />
            <stop offset="100%" stopColor="var(--nothing-red-ink, var(--nothing-red))" stopOpacity="0" />
          </linearGradient>
        </defs>

        {yTicks.map((val) => {
          const gy = padT + plotH * (1 - val / maxVal)
          return (
            <g key={val}>
              <line
                x1={padL}
                y1={gy}
                x2={W - padR}
                y2={gy}
                className="fl-evo-grid-line"
              />
              <text x={padL - 10} y={gy + 4} textAnchor="end" className="fl-evo-axis-label dot-num">
                {val}×
              </text>
            </g>
          )
        })}

        <line
          x1={active.x}
          y1={padT}
          x2={active.x}
          y2={padT + plotH}
          className="fl-evo-crosshair"
        />

        <path d={areaD} fill={`url(#evo-speed-area-${uid})`} className="fl-evo-area-in" />
        <path d={lineD} fill="none" className="fl-evo-curve-base fl-evo-line-draw" />
        <path d={r5SegD} fill="none" className="fl-evo-curve-accent fl-evo-line-draw" />

        {pts.map((pt) => {
          const isSel = pt.id === selectedId
          return (
            <g
              key={pt.id}
              className="fl-evo-point-group"
              onMouseEnter={() => onSelect(pt.id)}
              onClick={() => onSelect(pt.id)}
            >
              <rect
                x={pt.x - 42}
                y={padT - 12}
                width={84}
                height={plotH + 34}
                fill="transparent"
              />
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
                {pt.code}
              </text>
            </g>
          )
        })}

        <g className="fl-evo-callout" transform={`translate(${calloutX}, ${calloutY})`}>
          <rect width={calloutW} height={24} rx={12} className="fl-evo-callout-bg" />
          <text x={calloutW / 2} y={15.5} textAnchor="middle" className="fl-evo-callout-text dot-num">
            {active.speedLabel} · {active.speedMultiplier.toFixed(1)}×
          </text>
        </g>
      </svg>
    </div>
  )
}

function QualityDualChart({
  selectedId,
  onSelect,
}: {
  selectedId: GenId
  onSelect: (id: GenId) => void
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

  const qPts = MILESTONES.map((m, idx) => ({
    ...m,
    x: padL + (plotW * idx) / (MILESTONES.length - 1),
    y: padT + plotH * (1 - m.qualityScore / 100),
    sy: padT + plotH * (1 - m.stabilityScore / 100),
  }))

  const qLineD = smoothPath(qPts.map((p) => ({ x: p.x, y: p.y })))
  const sLineD = smoothPath(qPts.map((p) => ({ x: p.x, y: p.sy })))
  const qAreaD = `${qLineD} L ${qPts[qPts.length - 1].x.toFixed(1)} ${(padT + plotH).toFixed(1)} L ${qPts[0].x.toFixed(1)} ${(padT + plotH).toFixed(1)} Z`

  const active = qPts.find((p) => p.id === selectedId) ?? qPts[qPts.length - 1]
  const yTicks = [25, 50, 75, 100]

  const calloutW = 164
  const topY = Math.min(active.y, active.sy)
  const calloutX = Math.max(padL + 4, Math.min(W - padR - calloutW, active.x - calloutW / 2))
  const calloutY = Math.max(4, topY - 34)

  return (
    <div className="fl-evo-chart-card">
      <div className="fl-evo-chart-head">
        <span className="fl-evo-chart-title">还原保真度与复跑一致性演进</span>
        <span className="fl-evo-chart-legend">
          <i className="is-solid" aria-hidden="true" />
          <span>还原保真</span>
          <i className="is-dashed" aria-hidden="true" />
          <span>复跑一致性</span>
        </span>
      </div>
      <svg
        className="fl-evo-svg"
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="xMidYMid meet"
        shapeRendering="geometricPrecision"
        role="img"
        aria-label="立绘引擎还原保真度与复跑一致性双曲线"
      >
        <defs>
          <linearGradient id={`evo-qual-area-${uid}`} x1="0" y1="0" x2="0" y2="1">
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

        <path d={qAreaD} fill={`url(#evo-qual-area-${uid})`} className="fl-evo-area-in" />
        <path d={sLineD} fill="none" className="fl-evo-curve-dashed fl-evo-line-draw" />
        <path d={qLineD} fill="none" className="fl-evo-curve-accent fl-evo-line-draw" />

        {qPts.map((pt) => {
          const isSel = pt.id === selectedId
          return (
            <g
              key={pt.id}
              className="fl-evo-point-group"
              onMouseEnter={() => onSelect(pt.id)}
              onClick={() => onSelect(pt.id)}
            >
              <rect x={pt.x - 42} y={padT - 12} width={84} height={plotH + 34} fill="transparent" />
              {isSel && <circle cx={pt.x} cy={pt.sy} r={8.5} className="fl-evo-node-halo is-muted" />}
              <circle cx={pt.x} cy={pt.sy} r={isSel ? 4.4 : 3.4} className="fl-evo-node-dot is-secondary" />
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
                {pt.code}
              </text>
            </g>
          )
        })}

        <g className="fl-evo-callout" transform={`translate(${calloutX}, ${calloutY})`}>
          <rect width={calloutW} height={24} rx={12} className="fl-evo-callout-bg" />
          <text x={calloutW / 2} y={15.5} textAnchor="middle" className="fl-evo-callout-text dot-num">
            {active.current ? '画质零损 · 100% 一致' : `${active.qualityTag} · 稳定 ${active.stabilityScore}%`}
          </text>
        </g>
      </svg>
    </div>
  )
}

export function EngineEvolutionModal({
  open,
  backendLabel,
  onClose,
}: {
  open: boolean
  backendLabel: string
  onClose: () => void
}) {
  const [tab, setTab] = useState<MetricTab>('speed')
  const [selectedId, setSelectedId] = useState<GenId>('1.2-r5')
  const dialogRef = useRef<HTMLDivElement>(null)
  const { mounted, closing } = useModalPresence(open, 145)

  useModalFocus(dialogRef, open, onClose)

  useEffect(() => {
    if (!open) return
    setTab('speed')
    setSelectedId('1.2-r5')
  }, [open])

  if (!mounted) return null

  const activeMilestone = MILESTONES.find((m) => m.id === selectedId) ?? MILESTONES[MILESTONES.length - 1]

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
        aria-label="织形立绘引擎 · 演进档案"
        className="fl-hard-alert-card fl-engine-evo-modal"
        data-closing={closing ? 'true' : undefined}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="fl-engine-evo-head">
          <div className="fl-engine-evo-head-left">
            <span className="fl-engine-evo-kicker">FORMLOOM PORTRAIT ENGINE · 演进档案</span>
            <div className="fl-engine-evo-title-row">
              <RoboText text="1.0 - 1.2 R5" height={15} accent label="立绘引擎 1.0 至 1.2 R5" />
              <span className="fl-engine-evo-live-pill">
                <i aria-hidden="true" />
                <span>当前实装 · R5 加速内核</span>
              </span>
            </div>
          </div>
          <div className="fl-engine-evo-head-right">
            <span className="section-meta">{backendLabel}</span>
            <button
              type="button"
              className="fl-engine-evo-close"
              aria-label="关闭演进档案"
              onClick={onClose}
            >
              ×
            </button>
          </div>
        </div>

        <div className="fl-engine-evo-body">
          <div className="fl-engine-evo-kpis">
            <SpotlightCard className="fl-engine-evo-kpi is-hero">
              <span className="fl-engine-evo-kpi-k">R5 实测提速</span>
              <strong className="fl-engine-evo-kpi-v dot-num">+12.5% ~ 24.2%</strong>
              <span className="fl-engine-evo-kpi-s">消灭显卡并发排队 · 2,500 层更快出图</span>
            </SpotlightCard>
            <SpotlightCard className="fl-engine-evo-kpi">
              <span className="fl-engine-evo-kpi-k">画质与一致性</span>
              <strong className="fl-engine-evo-kpi-v">零损耗 · 每次一致</strong>
              <span className="fl-engine-evo-kpi-s">同图反复生成分毫不差 · 告别偶发起伏</span>
            </SpotlightCard>
            <SpotlightCard className="fl-engine-evo-kpi">
              <span className="fl-engine-evo-kpi-k">显存开销</span>
              <strong className="fl-engine-evo-kpi-v dot-num">&lt; 1 MB</strong>
              <span className="fl-engine-evo-kpi-s">几乎零额外占用 · 自带溢出回退保护</span>
            </SpotlightCard>
          </div>

          <div className="fl-engine-evo-toolbar">
            <span className="fl-engine-evo-sec-title">代际演进趋势</span>
            <Seg<MetricTab>
              value={tab}
              onChange={setTab}
              options={[
                { value: 'speed', label: '生成速度' },
                { value: 'quality', label: '画质与复现' },
                { value: 'hardware', label: '显存与硬件' },
              ]}
            />
          </div>

          <div className="fl-engine-evo-stage">
            {tab === 'speed' && (
              <div key="speed" className="fl-engine-evo-panel">
                <SpeedAreaChart selectedId={selectedId} onSelect={setSelectedId} />
                <div className="fl-engine-evo-bench-grid">
                  {R5_BENCH_PAIRS.map((row) => (
                    <SpotlightCard key={row.name} className="fl-engine-evo-bench-item">
                      <div className="fl-engine-evo-bench-top">
                        <span>{row.name}</span>
                        <em className="dot-num">{row.delta}</em>
                      </div>
                      <div className="fl-engine-evo-bench-track" aria-hidden="true">
                        <span className="fl-engine-evo-bench-old" style={{ width: '100%' }} />
                        <span className="fl-engine-evo-bench-new" style={{ width: `${row.afterPct}%` }} />
                      </div>
                      <div className="fl-engine-evo-bench-nums dot-num">
                        <span>1.2：{row.before}</span>
                        <strong>R5：{row.after}</strong>
                      </div>
                    </SpotlightCard>
                  ))}
                </div>
              </div>
            )}

            {tab === 'quality' && (
              <div key="quality" className="fl-engine-evo-panel">
                <QualityDualChart selectedId={selectedId} onSelect={setSelectedId} />
                <div className="fl-engine-evo-compare">
                  <SpotlightCard className="fl-engine-evo-compare-col">
                    <span className="fl-engine-evo-compare-k">1.2 原版并发计算</span>
                    <strong>同一张图复跑，五官偶有细微起伏</strong>
                    <p>成千上万个显卡线程同时累加结果时顺序随机，几千步累积后偶尔会让眼部、脸颊走出略有差异的细节。</p>
                  </SpotlightCard>
                  <SpotlightCard className="fl-engine-evo-compare-col is-accent">
                    <span className="fl-engine-evo-compare-k">1.2 R5 固定序内核（当前）</span>
                    <strong>从首步到导出，100% 逐字节一致</strong>
                    <p>改用顺序无关的定点整数归约，全流程 6,230 步结果完全可复现，提速的同时不牺牲一丝还原度。</p>
                  </SpotlightCard>
                </div>
              </div>
            )}

            {tab === 'hardware' && (
              <div key="hardware" className="fl-engine-evo-panel">
                <div className="fl-engine-evo-hw-grid">
                  {HARDWARE_PILLS.map((item) => (
                    <SpotlightCard key={item.k} className="fl-engine-evo-hw-card">
                      <span className="fl-engine-evo-hw-k">{item.k}</span>
                      <strong className="fl-engine-evo-hw-v dot-num">{item.v}</strong>
                      <span className="fl-engine-evo-hw-d">{item.d}</span>
                    </SpotlightCard>
                  ))}
                </div>
                <div className="fl-engine-evo-hw-note">
                  <strong>显存与兼容性说明</strong>
                  <span>
                    1.2 起通过显存常驻架构换取近 10 倍提速并打通 30K 超限切片；本次 R5 加速补丁额外显存增量不足 1 MB，既不拔高显存要求，也已放开 GTX 16 系等算力 7.5+ NVIDIA 显卡支持。
                  </span>
                </div>
              </div>
            )}
          </div>

          <div className="fl-engine-evo-timeline" role="tablist" aria-label="立绘引擎代际时间轴">
            {MILESTONES.map((m) => {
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
                    <strong className="dot-num">{m.code}</strong>
                    <em>{m.era}</em>
                  </span>
                  <span className="fl-engine-evo-node-sub">{m.tag}</span>
                </button>
              )
            })}
          </div>

          <div className="fl-engine-evo-detail">
            <div className="fl-engine-evo-detail-head">
              <strong className="dot-num">Formloom {activeMilestone.code}</strong>
              <span className="fl-engine-evo-detail-sep" aria-hidden="true">·</span>
              <span>{activeMilestone.headline}</span>
            </div>
            <p className="fl-engine-evo-detail-copy">
              {tab === 'quality'
                ? activeMilestone.qualityNote
                : tab === 'hardware'
                  ? activeMilestone.hardwareNote
                  : activeMilestone.summary}
            </p>
          </div>
        </div>

        <div className="fl-engine-evo-foot">
          <span className="section-meta">
            数据口径：统一 2,500 层标准立绘实测（1.2 → R5 为同机同配方对照，不掺估算数据）。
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
