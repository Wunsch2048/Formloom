import { useEffect, useId, useMemo, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import chronicleData from './devChronicleData.json'
import { RoboText } from './RoboMaxBadge'
import { Seg } from './ui'
import { useModalFocus } from './useModalFocus'
import { useModalPresence } from './useModalPresence'

type ChronicleTab = 'sankey' | 'compute' | 'roadmap'
type ComputeMetric = 'tokens' | 'cost'
type OutcomeId = 'falsified' | 'diagnostic' | 'adopted' | 'shelved' | 'audit'

type VersionPoint = (typeof chronicleData.versions)[number]
type DomainNode = (typeof chronicleData.sankey.domains)[number]
type OutcomeNode = (typeof chronicleData.sankey.outcomes)[number]

const META = chronicleData.meta
const VERSIONS: VersionPoint[] = chronicleData.versions
const DOMAINS: DomainNode[] = chronicleData.sankey.domains
const OUTCOMES: OutcomeNode[] = chronicleData.sankey.outcomes
const SANKEY_META = chronicleData.sankey
const PLATFORM_SHARES = chronicleData.platforms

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

function sankeyRibbon(x0: number, y0Top: number, y0Bot: number, x1: number, y1Top: number, y1Bot: number): string {
  const mx = (x0 + x1) * 0.5
  return [
    `M ${x0.toFixed(1)} ${y0Top.toFixed(1)}`,
    `C ${mx.toFixed(1)} ${y0Top.toFixed(1)}, ${mx.toFixed(1)} ${y1Top.toFixed(1)}, ${x1.toFixed(1)} ${y1Top.toFixed(1)}`,
    `L ${x1.toFixed(1)} ${y1Bot.toFixed(1)}`,
    `C ${mx.toFixed(1)} ${y1Bot.toFixed(1)}, ${mx.toFixed(1)} ${y0Bot.toFixed(1)}, ${x0.toFixed(1)} ${y0Bot.toFixed(1)}`,
    'Z',
  ].join(' ')
}

function smoothCurve(pts: Array<{ x: number; y: number }>): string {
  if (!pts.length) return ''
  let d = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i]
    const p1 = pts[i + 1]
    const dx = (p1.x - p0.x) * 0.4
    d += ` C ${(p0.x + dx).toFixed(1)} ${p0.y.toFixed(1)}, ${(p1.x - dx).toFixed(1)} ${p1.y.toFixed(1)}, ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`
  }
  return d
}

function ExperimentSankeyPanel() {
  const [lockedDomain, setLockedDomain] = useState<string | null>(null)
  const [hoveredDomain, setHoveredDomain] = useState<string | null>(null)
  const [hoveredOutcome, setHoveredOutcome] = useState<OutcomeId | null>(null)

  const activeDomain = hoveredDomain ?? lockedDomain
  const lockedObj = lockedDomain ? DOMAINS.find((d) => d.id === lockedDomain) ?? null : null

  // Compute deterministic 3-column zero-crossing Sankey geometry
  const geom = useMemo(() => {
    const W = 740
    const H = 228
    const topY = 24
    const botY = 216
    const usableH = botY - topY
    const total = SANKEY_META.totalExperiments || 687
    const barW = 7

    const xL = 136
    const xM = 380
    const xR = 598

    // Left column (6 domains: eval domains on top, audit at bottom)
    const gapL = 8
    const scaleL = (usableH - gapL * (DOMAINS.length - 1)) / total
    let curY = topY
    const leftNodes = DOMAINS.map((d) => {
      const h = Math.max(13, d.count * scaleL)
      const node = { ...d, x: xL, y: curY, h }
      curY += h + gapL
      return node
    })
    const leftScaleFix = usableH / Math.max(1, curY - gapL - topY)
    curY = topY
    leftNodes.forEach((n) => {
      n.y = curY
      n.h = n.h * leftScaleFix
      curY += n.h + gapL * leftScaleFix
    })

    // Middle column (2 verification gates)
    const midDefs = [
      { id: 'eval' as const, label: '盲测与基准筛选', count: SANKEY_META.evalGateCount },
      { id: 'audit' as const, label: '工程审计验收', count: SANKEY_META.auditGateCount },
    ]
    const gapM = 14
    const scaleM = (usableH - gapM) / total
    let mY = topY
    const midNodes = midDefs.map((m) => {
      const h = m.count * scaleM
      const node = { ...m, x: xM, y: mY, h }
      mY += h + gapM
      return node
    })

    // Right column (5 outcomes: eval outcomes on top, audit at bottom -> 100% zero crossings!)
    const gapR = 9
    const rawR = OUTCOMES.map((o) =>
      Math.max(o.count <= 4 ? 7 : 13, (o.count / total) * (usableH - gapR * (OUTCOMES.length - 1))),
    )
    const rawRSum = rawR.reduce((a, b) => a + b, 0) + gapR * (OUTCOMES.length - 1)
    const rFix = usableH / rawRSum
    let rY = topY
    const rightNodes = OUTCOMES.map((o, idx) => {
      const h = rawR[idx] * rFix
      const node = { ...o, x: xR, y: rY, h }
      rY += h + gapR * rFix
      return node
    })

    // Stage 1 ribbons: Left -> Mid
    const midInCursor: Record<'eval' | 'audit', number> = {
      eval: midNodes[0].y,
      audit: midNodes[1].y,
    }
    const linksLM = leftNodes.map((ln) => {
      const midKey = ln.mid === 'audit' ? 'audit' : 'eval'
      const mNode = midKey === 'eval' ? midNodes[0] : midNodes[1]
      const targetH = (ln.count / Math.max(1, mNode.count)) * mNode.h
      const y1Top = midInCursor[midKey]
      midInCursor[midKey] += targetH
      return {
        id: `${ln.id}-${midKey}`,
        domainId: ln.id,
        midId: midKey,
        d: sankeyRibbon(ln.x + barW, ln.y, ln.y + ln.h, mNode.x, y1Top, y1Top + targetH),
      }
    })

    // Stage 2 ribbons: Mid -> Right (ordered strictly matching rightNodes order for zero crossings!)
    const midOutCursor: Record<'eval' | 'audit', number> = {
      eval: midNodes[0].y,
      audit: midNodes[1].y,
    }
    const rightInCursor = Object.fromEntries(rightNodes.map((r) => [r.id, r.y])) as Record<OutcomeId, number>
    const rightMap = Object.fromEntries(rightNodes.map((r) => [r.id, r])) as Record<OutcomeId, (typeof rightNodes)[number]>
    const linksMR: Array<{
      id: string
      domainId: string
      outcomeId: OutcomeId
      tone: string
      count: number
      d: string
    }> = []

    for (const rNode of rightNodes) {
      const oid = rNode.id as OutcomeId
      for (const dn of DOMAINS) {
        const cnt = dn.flows[oid] || 0
        if (!cnt) continue
        const midKey = dn.mid === 'audit' ? 'audit' : 'eval'
        const mNode = midKey === 'eval' ? midNodes[0] : midNodes[1]
        const srcH = (cnt / Math.max(1, mNode.count)) * mNode.h
        const dstH = (cnt / Math.max(1, rNode.count)) * rNode.h
        const y0 = midOutCursor[midKey]
        midOutCursor[midKey] += srcH
        const y1 = rightInCursor[oid]
        rightInCursor[oid] += dstH
        linksMR.push({
          id: `${dn.id}-${oid}`,
          domainId: dn.id,
          outcomeId: oid,
          tone: rNode.tone,
          count: cnt,
          d: sankeyRibbon(mNode.x + barW, y0, y0 + srcH, rightMap[oid].x, y1, y1 + dstH),
        })
      }
    }

    return { W, H, barW, xL, xM, xR, leftNodes, midNodes, rightNodes, linksLM, linksMR }
  }, [])

  const insight = useMemo(() => {
    if (hoveredOutcome) {
      const o = OUTCOMES.find((x) => x.id === hoveredOutcome)
      if (o) {
        return {
          title: `${o.label} · ${o.count} 项（占总实验 ${o.pct}）`,
          copy: o.note,
        }
      }
    }
    if (activeDomain) {
      const d = DOMAINS.find((x) => x.id === activeDomain)
      if (d) {
        return {
          title: `${d.label} · ${d.count} 项实测实验`,
          copy: d.note,
        }
      }
    }
    const adopted = OUTCOMES.find((x) => x.id === 'adopted')
    const falsified = OUTCOMES.find((x) => x.id === 'falsified')
    const diagnostic = OUTCOMES.find((x) => x.id === 'diagnostic')
    const audit = OUTCOMES.find((x) => x.id === 'audit')
    return {
      title: `${SANKEY_META.totalExperiments} 项归档实验 · ${SANKEY_META.routesTotal} 条核心路线大浪淘沙`,
      copy: `${falsified?.pct ?? '45.1%'} 的尝试被严苛盲审直接淘汰，${diagnostic?.pct ?? '31.4%'} 沉淀为机理基准，${audit?.pct ?? '18.8%'} 走完质量审计闭环，最终仅 ${adopted?.count ?? 30} 项（${adopted?.pct ?? '4.4%'}）优胜合入正式版。`,
    }
  }, [activeDomain, hoveredOutcome])

  return (
    <div key="sankey" className="fl-chronicle-panel">
      <div className="fl-evo-chart-card fl-chronicle-sankey-card">
        <div className="fl-chronicle-sankey-head">
          <span className="fl-evo-chart-title">历史实验分流与淘汰流向（悬停或点击节点锁定追踪）</span>
          <div className="fl-chronicle-sankey-tools">
            {lockedObj ? (
              <button
                type="button"
                className="fl-chronicle-chip is-active"
                onClick={() => setLockedDomain(null)}
              >
                已锁定：{lockedObj.short} ×
              </button>
            ) : (
              <span className="fl-evo-chart-legend">
                <i className="is-solid" aria-hidden="true" />
                <span>合入正式版</span>
                <i className="is-muted-bar" aria-hidden="true" />
                <span>淘汰 / 诊断 / 审计</span>
              </span>
            )}
          </div>
        </div>

        <svg
          className="fl-chronicle-sankey-svg"
          viewBox={`0 0 ${geom.W} ${geom.H}`}
          preserveAspectRatio="xMidYMid meet"
          shapeRendering="geometricPrecision"
          role="img"
          aria-label={`织形 ${SANKEY_META.totalExperiments} 项历史实验从研发方向经验证筛选流向最终去向的桑基图`}
        >
          <text x={geom.xL + geom.barW} y={13} textAnchor="end" className="fl-sankey-col-head">研发方向</text>
          <text x={geom.xM + geom.barW / 2} y={13} textAnchor="middle" className="fl-sankey-col-head">验证筛选</text>
          <text x={geom.xR} y={13} textAnchor="start" className="fl-sankey-col-head">最终去向</text>

          {/* Stage 1 ribbons */}
          {geom.linksLM.map((lk) => {
            const dimmed =
              (activeDomain !== null && lk.domainId !== activeDomain) ||
              (hoveredOutcome !== null && (DOMAINS.find((d) => d.id === lk.domainId)?.flows[hoveredOutcome] || 0) === 0)
            const hi = activeDomain === lk.domainId
            return (
              <path
                key={lk.id}
                d={lk.d}
                className={'fl-sankey-ribbon' + (hi ? ' is-hi' : '') + (dimmed ? ' is-dim' : '')}
                onMouseEnter={() => setHoveredDomain(lk.domainId)}
                onMouseLeave={() => setHoveredDomain(null)}
                onClick={() => setLockedDomain((cur) => (cur === lk.domainId ? null : lk.domainId))}
              />
            )
          })}

          {/* Stage 2 ribbons */}
          {geom.linksMR.map((lk) => {
            const matchDomain = activeDomain === null || lk.domainId === activeDomain
            const matchOut = hoveredOutcome === null || lk.outcomeId === hoveredOutcome
            const dimmed = !(matchDomain && matchOut)
            const isAdopted = lk.outcomeId === 'adopted'
            const hi = (activeDomain !== null || hoveredOutcome !== null) && matchDomain && matchOut
            return (
              <path
                key={lk.id}
                d={lk.d}
                className={
                  'fl-sankey-ribbon' +
                  (isAdopted ? ' is-adopted' : '') +
                  (hi ? ' is-hi' : '') +
                  (dimmed ? ' is-dim' : '')
                }
                onMouseEnter={() => setHoveredOutcome(lk.outcomeId)}
                onMouseLeave={() => setHoveredOutcome(null)}
              />
            )
          })}

          {/* Left nodes */}
          {geom.leftNodes.map((n) => {
            const isSel = activeDomain === n.id
            const isDim = activeDomain !== null && !isSel
            return (
              <g
                key={n.id}
                className={'fl-sankey-node' + (isSel ? ' is-active' : '') + (isDim ? ' is-dim' : '')}
                onMouseEnter={() => setHoveredDomain(n.id)}
                onMouseLeave={() => setHoveredDomain(null)}
                onClick={() => setLockedDomain((cur) => (cur === n.id ? null : n.id))}
              >
                <rect x={n.x} y={n.y} width={geom.barW} height={n.h} rx={2} className="fl-sankey-bar" />
                {n.h >= 24 ? (
                  <>
                    <text x={n.x - 8} y={n.y + n.h / 2 - 1} textAnchor="end" className="fl-sankey-lbl">
                      {n.label}
                    </text>
                    <text x={n.x - 8} y={n.y + n.h / 2 + 10} textAnchor="end" className="fl-sankey-num dot-num">
                      {n.count}
                    </text>
                  </>
                ) : (
                  <text x={n.x - 8} y={n.y + n.h / 2 + 3.5} textAnchor="end" className="fl-sankey-lbl">
                    {n.label}{' '}
                    <tspan className="fl-sankey-num dot-num">{n.count}</tspan>
                  </text>
                )}
              </g>
            )
          })}

          {/* Middle nodes */}
          {geom.midNodes.map((n) => (
            <g key={n.id} className="fl-sankey-node">
              <rect x={n.x} y={n.y} width={geom.barW} height={n.h} rx={2} className="fl-sankey-bar is-mid" />
              <rect x={n.x - 42} y={n.y + n.h / 2 - 15} width={91} height={30} rx={7} className="fl-sankey-mid-pill" />
              <text x={n.x + geom.barW / 2} y={n.y + n.h / 2 - 2} textAnchor="middle" className="fl-sankey-lbl">
                {n.label}
              </text>
              <text x={n.x + geom.barW / 2} y={n.y + n.h / 2 + 10} textAnchor="middle" className="fl-sankey-num dot-num">
                {n.count}
              </text>
            </g>
          ))}

          {/* Right nodes */}
          {geom.rightNodes.map((n) => {
            const oid = n.id as OutcomeId
            const isSel = hoveredOutcome === oid
            const isAdopted = oid === 'adopted'
            const isDim = hoveredOutcome !== null && !isSel
            return (
              <g
                key={n.id}
                className={'fl-sankey-node' + (isSel ? ' is-active' : '') + (isAdopted ? ' is-adopted' : '') + (isDim ? ' is-dim' : '')}
                onMouseEnter={() => setHoveredOutcome(oid)}
                onMouseLeave={() => setHoveredOutcome(null)}
              >
                <rect
                  x={n.x}
                  y={n.y}
                  width={geom.barW}
                  height={n.h}
                  rx={2}
                  className={'fl-sankey-bar' + (isAdopted ? ' is-accent' : '')}
                />
                {n.h >= 24 ? (
                  <>
                    <text x={n.x + geom.barW + 8} y={n.y + n.h / 2 - 1} textAnchor="start" className={'fl-sankey-lbl' + (isAdopted ? ' is-accent' : '')}>
                      {n.label}
                    </text>
                    <text x={n.x + geom.barW + 8} y={n.y + n.h / 2 + 10} textAnchor="start" className="fl-sankey-num dot-num">
                      {n.count} · {n.pct}
                    </text>
                  </>
                ) : (
                  <text x={n.x + geom.barW + 8} y={n.y + n.h / 2 + 3.5} textAnchor="start" className={'fl-sankey-lbl' + (isAdopted ? ' is-accent' : '')}>
                    {n.label}{' '}
                    <tspan className="fl-sankey-num dot-num">
                      {n.count} · {n.pct}
                    </tspan>
                  </text>
                )}
              </g>
            )
          })}
        </svg>
      </div>

      <div className="fl-chronicle-insight">
        <strong>{insight.title}</strong>
        <p>{insight.copy}</p>
      </div>
    </div>
  )
}

function ComputeFootprintPanel() {
  const [metric, setMetric] = useState<ComputeMetric>('tokens')
  const [selectedId, setSelectedId] = useState<string>(VERSIONS[VERSIONS.length - 1]?.id ?? 'v2.3')
  const uid = useId().replace(/:/g, '')

  const W = 740
  const H = 186
  const padL = 44
  const padR = 46
  const padT = 30
  const padB = 28
  const plotW = W - padL - padR
  const plotH = H - padT - padB

  const bars = useMemo(() => {
    const rawVals = VERSIONS.map((v) => (metric === 'tokens' ? v.totalB : v.equivUsd))
    const scaled = rawVals.map((val) => Math.pow(Math.max(val, 0.01), 0.45))
    const maxScaled = Math.max(...scaled)
    let cum = 0
    const cumVals = rawVals.map((val) => {
      cum += val
      return cum
    })
    const maxCum = cumVals[cumVals.length - 1] || 1
    const colW = plotW / VERSIONS.length
    const barW = Math.min(34, colW * 0.46)

    return VERSIONS.map((v, idx) => {
      const cx = padL + colW * (idx + 0.5)
      const totalH = Math.max(8, (scaled[idx] / maxScaled) * (plotH - 12))
      const yTop = padT + plotH - totalH
      const totTok = Math.max(v.totalB, 0.001)
      const hCodex = (v.codexB / totTok) * totalH
      const hAg = (v.agB / totTok) * totalH
      const hDs = Math.max(0, totalH - hCodex - hAg)
      const cumY = padT + plotH * (1 - cumVals[idx] / maxCum)
      return {
        ...v,
        cx,
        barX: cx - barW / 2,
        barW,
        yTop,
        totalH,
        hCodex,
        hAg,
        hDs,
        cumVal: cumVals[idx],
        cumY,
      }
    })
  }, [metric, plotH, plotW])

  const active = bars.find((b) => b.id === selectedId) ?? bars[bars.length - 1]
  const cumPath = smoothCurve(bars.map((b) => ({ x: b.cx, y: b.cumY })))
  const calloutW = 166
  const calloutX = Math.max(padL + 2, Math.min(W - padR - calloutW, active.cx - calloutW / 2))
  const calloutY = Math.max(3, Math.min(active.yTop, active.cumY) - 28)

  return (
    <div key="compute" className="fl-chronicle-panel">
      <div className="fl-evo-chart-card fl-chronicle-compute-card">
        <div className="fl-chronicle-sankey-head">
          <span className="fl-evo-chart-title">
            {metric === 'tokens'
              ? '各版本 Token 消耗与累计趋势（视觉压缩比例 · 悬停看精确值）'
              : '各版本等效 API 算力成本与累计曲线（USD）'}
          </span>
          <div className="fl-chronicle-chip-row">
            <button
              type="button"
              className={'fl-chronicle-chip' + (metric === 'tokens' ? ' is-active' : '')}
              onClick={() => setMetric('tokens')}
            >
              Token (B)
            </button>
            <button
              type="button"
              className={'fl-chronicle-chip' + (metric === 'cost' ? ' is-active' : '')}
              onClick={() => setMetric('cost')}
            >
              等效成本 ($)
            </button>
          </div>
        </div>

        <svg
          className="fl-chronicle-compute-svg"
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="xMidYMid meet"
          shapeRendering="geometricPrecision"
          role="img"
          aria-label="织形各版本算力消耗柱状图与累计趋势曲线"
        >
          <defs>
            <linearGradient id={`chr-bar-accent-${uid}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--nothing-red-ink, var(--nothing-red))" stopOpacity="0.95" />
              <stop offset="100%" stopColor="var(--nothing-red-ink, var(--nothing-red))" stopOpacity="0.62" />
            </linearGradient>
          </defs>

          {[0, 0.33, 0.66, 1].map((t) => {
            const gy = padT + plotH * (1 - t)
            const rLabel =
              metric === 'tokens'
                ? `${Math.round(META.axisMaxB * t)}B`
                : `$${Math.round(META.axisMaxKUsd * t)}k`
            return (
              <g key={t}>
                <line x1={padL} y1={gy} x2={W - padR} y2={gy} className="fl-evo-grid-line" />
                <text x={W - padR + 6} y={gy + 3.5} textAnchor="start" className="fl-evo-axis-label dot-num">
                  {rLabel}
                </text>
              </g>
            )
          })}

          {bars.map((b) => {
            const isSel = b.id === selectedId
            const yBase = padT + plotH
            const yCodex = yBase - b.hCodex
            const yAg = yCodex - b.hAg
            const yDs = yAg - b.hDs
            return (
              <g
                key={b.id}
                className="fl-evo-point-group"
                onMouseEnter={() => setSelectedId(b.id)}
                onClick={() => setSelectedId(b.id)}
              >
                <rect x={b.cx - 38} y={padT} width={76} height={plotH + 24} fill="transparent" />
                {isSel && (
                  <rect
                    x={b.barX - 4}
                    y={padT}
                    width={b.barW + 8}
                    height={plotH}
                    rx={6}
                    className="fl-chronicle-col-hi"
                  />
                )}
                {b.hCodex > 0.5 && (
                  <rect
                    x={b.barX}
                    y={yCodex}
                    width={b.barW}
                    height={b.hCodex}
                    rx={b.hAg <= 0.5 && b.hDs <= 0.5 ? 4 : 1.5}
                    fill={`url(#chr-bar-accent-${uid})`}
                    opacity={isSel ? 1 : 0.78}
                  />
                )}
                {b.hAg > 0.5 && (
                  <rect
                    x={b.barX}
                    y={yAg}
                    width={b.barW}
                    height={b.hAg}
                    rx={b.hDs <= 0.5 ? 4 : 1.5}
                    className={'fl-chronicle-bar-ag' + (isSel ? ' is-sel' : '')}
                  />
                )}
                {b.hDs > 0.5 && (
                  <rect
                    x={b.barX}
                    y={yDs}
                    width={b.barW}
                    height={b.hDs}
                    rx={3}
                    className={'fl-chronicle-bar-ds' + (isSel ? ' is-sel' : '')}
                  />
                )}
                <text
                  x={b.cx}
                  y={H - 7}
                  textAnchor="middle"
                  className={'fl-evo-x-label dot-num' + (isSel ? ' is-active' : '')}
                >
                  {b.label}
                </text>
              </g>
            )
          })}

          <path d={cumPath} fill="none" className="fl-chronicle-cum-line fl-evo-line-draw" />
          {bars.map((b) => {
            const isSel = b.id === selectedId
            return (
              <circle
                key={`dot-${b.id}`}
                cx={b.cx}
                cy={b.cumY}
                r={isSel ? 4.4 : 2.8}
                className={'fl-evo-node-dot' + (isSel ? ' is-accent' : '')}
                style={{ pointerEvents: 'none' }}
              />
            )
          })}

          <g className="fl-evo-callout" transform={`translate(${calloutX}, ${calloutY})`}>
            <rect width={calloutW} height={22} rx={11} className="fl-evo-callout-bg" />
            <text x={calloutW / 2} y={14.5} textAnchor="middle" className="fl-evo-callout-text dot-num">
              {metric === 'tokens'
                ? `${active.label} · ${active.totalB.toFixed(2)}B · 累计 ${active.cumVal.toFixed(1)}B`
                : `${active.label} · ~$${active.equivUsd.toLocaleString()} · 累计 $${(active.cumVal / 1000).toFixed(1)}k`}
            </text>
          </g>
        </svg>
      </div>

      <div className="fl-chronicle-plat-grid">
        {PLATFORM_SHARES.map((p) => {
          const costParts = p.costText.split(' · ')
          return (
            <div key={p.id} className="fl-chronicle-plat-item">
              <div className="fl-chronicle-plat-top">
                <span className="fl-chronicle-plat-name">
                  <i className={`is-${p.tone}`} aria-hidden="true" />
                  {p.name}
                </span>
                <span className="fl-chronicle-plat-val dot-num">
                  <strong>{p.tokensB.toFixed(2)}B</strong>
                  <small>{p.pct.toFixed(1)}%</small>
                </span>
              </div>
              <div className="fl-chronicle-plat-sub">{p.sub}</div>
              <div className="fl-chronicle-plat-cost dot-num">
                {costParts.length >= 2 ? (
                  <>
                    <span>{costParts[0]}</span>
                    <em>{costParts.slice(1).join(' · ')}</em>
                  </>
                ) : (
                  <em>{p.costText}</em>
                )}
              </div>
            </div>
          )
        })}
      </div>

      <div className="fl-chronicle-insight">
        <strong>
          {active.label}（{active.dateRange}）· {active.totalB.toFixed(2)}B Token · 等效 ~${active.equivUsd.toLocaleString()}
        </strong>
        <p>
          Codex {active.codexB.toFixed(2)}B · Antigravity {active.agB.toFixed(2)}B · DeepSeek {active.dsB.toFixed(2)}B
          {active.dsCny > 0 ? `（官付 ¥${active.dsCny.toFixed(2)}）` : ''} — {active.leadNote}。
        </p>
      </div>
    </div>
  )
}

function RoadmapPanel() {
  const [selectedId, setSelectedId] = useState<string>(VERSIONS[VERSIONS.length - 1]?.id ?? 'v2.3')
  const active = VERSIONS.find((v) => v.id === selectedId) ?? VERSIONS[VERSIONS.length - 1]

  return (
    <div key="roadmap" className="fl-chronicle-panel">
      <div className="fl-chronicle-road-grid" role="tablist" aria-label="织形历史开发版本路线图">
        {VERSIONS.map((v, idx) => {
          const isSel = v.id === selectedId
          const isLatest = idx === VERSIONS.length - 1
          return (
            <button
              key={v.id}
              type="button"
              role="tab"
              aria-selected={isSel}
              className={'fl-chronicle-road-card' + (isSel ? ' is-active' : '') + (isLatest ? ' is-latest' : '')}
              onClick={() => setSelectedId(v.id)}
              onMouseEnter={() => setSelectedId(v.id)}
            >
              <div className="fl-chronicle-road-top">
                <strong className="dot-num">{v.label}</strong>
                <span>{v.stage}</span>
              </div>
              <div className="fl-chronicle-road-title">{v.title}</div>
              <div className="fl-chronicle-road-foot dot-num">
                <span>{v.dateRange}</span>
                <em>{v.totalB.toFixed(2)}B</em>
              </div>
            </button>
          )
        })}
      </div>

      <div className="fl-chronicle-insight is-tall">
        <strong>
          {active.label} · {active.title}
          <span className="fl-chronicle-insight-tag dot-num">
            {active.commits > 0
              ? `${active.commits} 次提交 · +${active.insertionsK}k 行`
              : active.insertionsK > 0
                ? `在研增量 +${active.insertionsK}k 行 · 533 项清扫`
                : `${SANKEY_META.totalExperiments} 项算法实验打底`}
          </span>
        </strong>
        <p>{active.highlight}</p>
      </div>
    </div>
  )
}

export function DevChronicleModal({
  open,
  onClose,
}: {
  open: boolean
  onClose: () => void
}) {
  const [tab, setTab] = useState<ChronicleTab>('sankey')
  const dialogRef = useRef<HTMLDivElement>(null)
  const { mounted, closing } = useModalPresence(open, 145)

  useModalFocus(dialogRef, open, onClose)

  useEffect(() => {
    if (!open) return
    setTab('sankey')
  }, [open])

  if (!mounted) return null

  const adoptedOutcome = OUTCOMES.find((x) => x.id === 'adopted')
  const falsifiedOutcome = OUTCOMES.find((x) => x.id === 'falsified')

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
        aria-label="织形研发纪事"
        className="fl-hard-alert-card fl-chronicle-modal"
        data-closing={closing ? 'true' : undefined}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="fl-engine-evo-head">
          <div className="fl-engine-evo-head-left">
            <span className="fl-engine-evo-kicker">FORMLOOM CHRONICLE · 研发纪事</span>
            <div className="fl-engine-evo-title-row">
              <RoboText text={META.rangeRobo} height={15} />
              <span className="fl-engine-evo-live-pill">
                <i aria-hidden="true" />
                <span>{META.livePill}</span>
              </span>
            </div>
          </div>
          <div className="fl-engine-evo-head-right">
            <span className="section-meta">三平台联合研发</span>
            <button
              type="button"
              className="fl-engine-evo-close"
              onClick={onClose}
              aria-label="关闭研发纪事"
            >
              ×
            </button>
          </div>
        </div>

        <div className="fl-engine-evo-body">
          <div className="fl-chronicle-kpis">
            <SpotlightCard className="fl-engine-evo-kpi is-hero">
              <span className="fl-engine-evo-kpi-k">累计研发算力</span>
              <strong className="fl-engine-evo-kpi-v dot-num">{META.totalTokensLabel}</strong>
              <span className="fl-engine-evo-kpi-s">{META.totalTokensSub}</span>
            </SpotlightCard>
            <SpotlightCard className="fl-engine-evo-kpi">
              <span className="fl-engine-evo-kpi-k">等效 API 成本</span>
              <strong className="fl-engine-evo-kpi-v dot-num">{META.equivUsdLabel}</strong>
              <span className="fl-engine-evo-kpi-s">{META.equivSub}</span>
            </SpotlightCard>
            <SpotlightCard className="fl-engine-evo-kpi">
              <span className="fl-engine-evo-kpi-k">归档实测实验</span>
              <strong className="fl-engine-evo-kpi-v dot-num">{SANKEY_META.totalExperiments} 项</strong>
              <span className="fl-engine-evo-kpi-s">
                淘汰 {falsifiedOutcome?.count ?? 310} 项 · 合入 {adoptedOutcome?.count ?? 30} 项
              </span>
            </SpotlightCard>
            <SpotlightCard className="fl-engine-evo-kpi">
              <span className="fl-engine-evo-kpi-k">核心技术路线</span>
              <strong className="fl-engine-evo-kpi-v dot-num">{SANKEY_META.routesTotal} 条</strong>
              <span className="fl-engine-evo-kpi-s">
                采纳 {SANKEY_META.routesAdopted} 条 · 否证 {SANKEY_META.routesFalsified} 条
              </span>
            </SpotlightCard>
          </div>

          <div className="fl-engine-evo-toolbar">
            <span className="fl-engine-evo-sec-title">
              {tab === 'sankey'
                ? '实验大浪淘沙流向'
                : tab === 'compute'
                  ? '三平台分版本算力账本'
                  : '历史版本演进路线'}
            </span>
            <Seg<ChronicleTab>
              value={tab}
              onChange={setTab}
              options={[
                { value: 'sankey', label: '实验分流' },
                { value: 'compute', label: '算力足迹' },
                { value: 'roadmap', label: '版本路线' },
              ]}
            />
          </div>

          <div className="fl-chronicle-stage">
            {tab === 'sankey' && <ExperimentSankeyPanel />}
            {tab === 'compute' && <ComputeFootprintPanel />}
            {tab === 'roadmap' && <RoadmapPanel />}
          </div>
        </div>

        <div className="fl-engine-evo-foot">
          <span className="section-meta">{META.footnote}</span>
          <button type="button" className="btn-primary" onClick={onClose}>
            收起纪事
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
