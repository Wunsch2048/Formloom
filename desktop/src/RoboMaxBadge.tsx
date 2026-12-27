import type { CSSProperties } from 'react'

/**
 * Exact 1:1 ROBO FONT vector micro-typeface (normalized height = 100, stroke = 20).
 * Calibrated directly against the official ROBO FONT specimen sheet:
 * - Signature 20x20 checkerboard corner-to-corner pixel cutouts at junctions (B/C/D/E/F/G/H/K/L/P/Q/R/T/U/Y/Z & 1-9).
 * - Monochrome `--text-1` wide-stance industrial stencil geometry, with at most ONE crisp
 *   `--nothing-red` focal accent ("横梁 / 切口 / 圆心点睛") per nameplate.
 */
interface RoboGlyphDef {
  w: number
  paths: Array<{ d: string; evenOdd?: boolean }>
  accent?: string
  accentPriority?: 1 | 2
}

const ROBO_GLYPHS: Record<string, RoboGlyphDef> = {
  '0': {
    w: 174,
    paths: [
      {
        d: 'M 50,0 H 124 A 50,50 0 0 1 124,100 H 50 A 50,50 0 0 1 50,0 Z M 50,20 A 30,30 0 0 0 50,80 H 124 A 30,30 0 0 0 124,20 Z',
        evenOdd: true,
      },
    ],
    accent: 'M 77,40 H 97 V 60 H 77 Z',
    accentPriority: 1,
  },
  '1': {
    w: 44,
    paths: [
      { d: 'M 0,20 H 20 V 40 H 0 Z' },
      { d: 'M 20,40 H 40 V 100 H 20 Z' },
    ],
    accent: 'M 20,0 H 40 V 20 H 20 Z',
    accentPriority: 2,
  },
  '2': {
    w: 154,
    paths: [
      {
        d: 'M 0,0 H 124 A 30,30 0 0 1 124,60 H 30 A 10,10 0 0 0 20,70 V 80 H 0 V 70 A 30,30 0 0 1 30,40 H 124 A 10,10 0 0 0 124,20 H 0 Z',
      },
      { d: 'M 20,80 H 154 V 100 H 20 Z' },
    ],
    accent: 'M 30,40 H 124 V 60 H 30 Z',
    accentPriority: 2,
  },
  '3': {
    w: 154,
    paths: [
      { d: 'M 0,0 H 114 A 40,40 0 0 1 154,40 H 134 A 20,20 0 0 0 114,20 H 0 Z' },
      { d: 'M 134,60 H 154 A 40,40 0 0 1 114,100 H 0 V 80 H 114 A 20,20 0 0 0 134,60 Z' },
    ],
    accent: 'M 22,40 H 134 V 60 H 22 Z',
    accentPriority: 1,
  },
  '4': {
    w: 156,
    paths: [
      { d: 'M 0,0 H 20 V 30 A 10,10 0 0 0 30,40 H 136 V 60 H 30 A 30,30 0 0 1 0,30 Z' },
      { d: 'M 136,0 H 156 V 40 H 136 Z' },
      { d: 'M 136,60 H 156 V 100 H 136 Z' },
    ],
    accent: 'M 30,40 H 136 V 60 H 30 Z',
    accentPriority: 1,
  },
  '5': {
    w: 154,
    paths: [
      { d: 'M 20,0 H 154 V 20 H 20 Z' },
      { d: 'M 0,20 H 20 V 40 H 124 A 30,30 0 0 1 124,100 H 0 V 80 H 124 A 10,10 0 0 0 124,60 H 0 Z' },
    ],
    accent: 'M 20,0 H 154 V 20 H 20 Z',
    accentPriority: 2,
  },
  '6': {
    w: 154,
    paths: [
      { d: 'M 40,0 H 154 V 20 H 40 A 20,20 0 0 0 20,40 H 0 A 40,40 0 0 1 40,0 Z' },
      {
        d: 'M 20,40 H 124 A 30,30 0 0 1 124,100 H 40 A 40,40 0 0 1 0,60 H 20 A 20,20 0 0 0 40,80 H 124 A 10,10 0 0 0 124,60 H 20 Z',
      },
    ],
    accent: 'M 20,40 H 124 V 60 H 20 Z',
    accentPriority: 2,
  },
  '7': {
    w: 154,
    paths: [
      { d: 'M 0,0 H 128 V 20 H 0 Z' },
      { d: 'M 128,20 H 154 L 78,100 H 52 Z' },
    ],
  },
  '8': {
    w: 154,
    paths: [
      {
        d: 'M 28,0 H 126 A 28,28 0 0 1 143.32,50 A 28,28 0 0 1 126,100 H 28 A 28,28 0 0 1 10.68,50 A 28,28 0 0 1 28,0 Z M 28,18 A 9,9 0 0 0 28,36 H 126 A 9,9 0 0 0 126,18 Z M 28,64 A 9,9 0 0 0 28,82 H 126 A 9,9 0 0 0 126,64 Z',
        evenOdd: true,
      },
    ],
    accent: 'M 28,42 H 126 V 58 H 28 Z',
    accentPriority: 2,
  },
  '9': {
    w: 154,
    paths: [
      {
        d: 'M 30,0 H 114 A 40,40 0 0 1 154,40 H 134 A 20,20 0 0 0 114,20 H 30 A 10,10 0 0 0 30,40 H 134 V 60 H 30 A 30,30 0 0 1 30,0 Z',
      },
      { d: 'M 134,60 H 154 A 40,40 0 0 1 114,100 H 0 V 80 H 114 A 20,20 0 0 0 134,60 Z' },
    ],
    accent: 'M 30,40 H 134 V 60 H 30 Z',
    accentPriority: 2,
  },
  '.': {
    w: 28,
    paths: [],
    accent: 'M 4,80 H 24 V 100 H 4 Z',
    accentPriority: 2,
  },
  '-': {
    w: 76,
    paths: [{ d: 'M 6,40 H 70 V 60 H 6 Z' }],
  },
  '/': {
    w: 84,
    paths: [{ d: 'M 58,0 H 82 L 26,100 H 2 Z' }],
  },
  A: {
    w: 156,
    paths: [
      { d: 'M 0,50 A 50,50 0 0 1 50,0 H 106 A 50,50 0 0 1 156,50 H 136 A 30,30 0 0 0 106,20 H 50 A 30,30 0 0 0 20,50 Z' },
      { d: 'M 0,70 H 20 V 100 H 0 Z' },
      { d: 'M 136,70 H 156 V 100 H 136 Z' },
    ],
    accent: 'M 20,50 H 136 V 70 H 20 Z',
    accentPriority: 1,
  },
  B: {
    w: 156,
    paths: [
      {
        d: 'M 0,0 H 126 A 30,30 0 0 1 148.36,50 A 30,30 0 0 1 126,100 H 0 V 60 H 20 V 40 H 0 Z M 20,20 V 40 H 126 A 10,10 0 0 0 126,20 Z M 20,60 V 80 H 126 A 10,10 0 0 0 126,60 Z',
        evenOdd: true,
      },
    ],
    accent: 'M 20,40 H 126 V 60 H 20 Z',
    accentPriority: 1,
  },
  C: {
    w: 152,
    paths: [
      { d: 'M 20,0 H 152 V 20 H 20 Z' },
      { d: 'M 0,20 H 20 V 50 A 30,30 0 0 0 50,80 H 152 V 100 H 50 A 50,50 0 0 1 0,50 Z' },
    ],
    accent: 'M 20,0 H 152 V 20 H 20 Z',
    accentPriority: 2,
  },
  D: {
    w: 156,
    paths: [
      {
        d: 'M 0,0 H 106 A 50,50 0 0 1 106,100 H 20 V 80 H 106 A 30,30 0 0 0 106,20 H 20 V 80 H 0 Z',
      },
    ],
    accent: 'M 0,0 H 20 V 80 H 0 Z',
    accentPriority: 2,
  },
  E: {
    w: 148,
    paths: [
      { d: 'M 0,0 H 148 V 20 H 20 V 40 H 0 Z' },
      { d: 'M 0,60 H 20 V 80 H 148 V 100 H 0 Z' },
    ],
    accent: 'M 20,40 H 130 V 60 H 20 Z',
    accentPriority: 1,
  },
  F: {
    w: 148,
    paths: [
      { d: 'M 0,0 H 148 V 20 H 20 V 40 H 0 Z' },
      { d: 'M 0,60 H 20 V 100 H 0 Z' },
    ],
    accent: 'M 20,40 H 130 V 60 H 20 Z',
    accentPriority: 1,
  },
  G: {
    w: 158,
    paths: [
      {
        d: 'M 50,0 H 138 V 20 H 50 A 30,30 0 0 0 50,80 H 118 A 20,20 0 0 0 138,60 H 158 A 40,40 0 0 1 118,100 H 50 A 50,50 0 0 1 50,0 Z',
      },
    ],
    accent: 'M 84,40 H 138 V 60 H 84 Z',
    accentPriority: 1,
  },
  H: {
    w: 152,
    paths: [
      { d: 'M 0,0 H 20 V 40 H 0 Z' },
      { d: 'M 0,60 H 20 V 100 H 0 Z' },
      { d: 'M 132,0 H 152 V 40 H 132 Z' },
      { d: 'M 132,60 H 152 V 100 H 132 Z' },
    ],
    accent: 'M 20,40 H 132 V 60 H 20 Z',
    accentPriority: 1,
  },
  I: {
    w: 22,
    paths: [{ d: 'M 1,0 H 21 V 100 H 1 Z' }],
  },
  J: {
    w: 148,
    paths: [
      { d: 'M 128,0 H 148 V 50 A 50,50 0 0 1 98,100 H 0 V 80 H 98 A 30,30 0 0 0 128,50 Z' },
    ],
  },
  K: {
    w: 158,
    paths: [
      { d: 'M 0,0 H 20 V 40 H 0 Z' },
      { d: 'M 0,60 H 20 V 100 H 0 Z' },
      { d: 'M 20,40 H 92 L 132,0 H 158 L 108,50 L 158,100 H 132 L 92,60 H 20 Z' },
    ],
    accent: 'M 20,40 H 92 V 60 H 20 Z',
    accentPriority: 1,
  },
  L: {
    w: 144,
    paths: [
      { d: 'M 0,0 H 20 V 80 H 0 Z' },
      { d: 'M 20,80 H 144 V 100 H 20 Z' },
    ],
    accent: 'M 20,80 H 144 V 100 H 20 Z',
    accentPriority: 2,
  },
  M: {
    w: 172,
    paths: [
      { d: 'M 0,0 H 30 L 86,80 H 62 L 20,20 V 100 H 0 Z' },
      { d: 'M 142,0 H 172 V 100 H 152 V 20 L 110,80 H 86 Z' },
    ],
  },
  N: {
    w: 156,
    paths: [
      { d: 'M 0,0 H 20 V 100 H 0 Z' },
      { d: 'M 136,0 H 156 V 100 H 136 Z' },
      { d: 'M 20,0 H 46 L 136,100 H 110 Z' },
    ],
  },
  O: {
    w: 172,
    paths: [
      {
        d: 'M 50,0 H 122 A 50,50 0 0 1 122,100 H 50 A 50,50 0 0 1 50,0 Z M 50,20 A 30,30 0 0 0 50,80 H 122 A 30,30 0 0 0 122,20 Z',
        evenOdd: true,
      },
    ],
  },
  P: {
    w: 154,
    paths: [
      {
        d: 'M 0,0 H 119 A 35,35 0 0 1 119,70 H 20 V 50 H 119 A 15,15 0 0 0 119,20 H 20 V 50 H 0 Z',
      },
      { d: 'M 0,70 H 20 V 100 H 0 Z' },
    ],
    accent: 'M 20,50 H 119 V 70 H 20 Z',
    accentPriority: 1,
  },
  Q: {
    w: 172,
    paths: [
      {
        d: 'M 76,100 H 50 A 50,50 0 0 1 50,0 H 122 A 50,50 0 0 1 122,100 H 96 V 80 H 122 A 30,30 0 0 0 122,20 H 50 A 30,30 0 0 0 50,80 H 76 Z',
      },
      { d: 'M 76,100 H 96 V 118 H 76 Z' },
    ],
    accent: 'M 76,60 H 96 V 80 H 76 Z',
    accentPriority: 1,
  },
  R: {
    w: 156,
    paths: [
      {
        d: 'M 0,0 H 119 A 35,35 0 0 1 119,70 H 20 V 50 H 119 A 15,15 0 0 0 119,20 H 20 V 50 H 0 Z',
      },
      { d: 'M 0,70 H 20 V 100 H 0 Z' },
      { d: 'M 94,70 H 118 L 154,100 H 130 Z' },
    ],
    accent: 'M 20,50 H 119 V 70 H 20 Z',
    accentPriority: 1,
  },
  S: {
    w: 154,
    paths: [
      {
        d: 'M 30,0 H 154 V 20 H 30 A 10,10 0 0 0 30,40 H 124 A 30,30 0 0 1 124,100 H 0 V 80 H 124 A 10,10 0 0 0 124,60 H 30 A 30,30 0 0 1 30,0 Z',
      },
    ],
    accent: 'M 30,40 H 124 V 60 H 30 Z',
    accentPriority: 1,
  },
  T: {
    w: 160,
    paths: [
      { d: 'M 0,0 H 70 V 20 H 0 Z' },
      { d: 'M 90,0 H 160 V 20 H 90 Z' },
    ],
    accent: 'M 70,20 H 90 V 100 H 70 Z',
    accentPriority: 1,
  },
  U: {
    w: 156,
    paths: [
      { d: 'M 0,0 H 20 V 50 A 30,30 0 0 0 50,80 H 136 V 100 H 50 A 50,50 0 0 1 0,50 Z' },
      { d: 'M 136,0 H 156 V 80 H 136 Z' },
    ],
    accent: 'M 136,0 H 156 V 80 H 136 Z',
    accentPriority: 2,
  },
  V: {
    w: 156,
    paths: [
      { d: 'M 0,0 H 24 L 78,100 H 54 Z' },
      { d: 'M 132,0 H 156 L 102,100 H 78 Z' },
    ],
  },
  W: {
    w: 196,
    paths: [
      { d: 'M 0,0 H 22 L 50,80 L 76,0 H 98 L 62,100 H 38 Z' },
      { d: 'M 98,0 H 120 L 146,80 L 174,0 H 196 L 158,100 H 134 Z' },
    ],
  },
  X: {
    w: 156,
    paths: [
      { d: 'M 0,0 H 26 L 78,50 L 26,100 H 0 L 52,50 Z' },
      { d: 'M 130,0 H 156 L 104,50 L 156,100 H 130 L 78,50 Z' },
    ],
  },
  Y: {
    w: 152,
    paths: [
      { d: 'M 0,0 H 20 V 30 A 10,10 0 0 0 30,40 H 66 V 60 H 30 A 30,30 0 0 1 0,30 Z' },
      { d: 'M 132,0 H 152 V 30 A 30,30 0 0 1 122,60 H 86 V 40 H 122 A 10,10 0 0 0 132,30 Z' },
    ],
    accent: 'M 66,60 H 86 V 100 H 66 Z',
    accentPriority: 1,
  },
  Z: {
    w: 154,
    paths: [
      { d: 'M 0,0 H 134 V 20 H 0 Z' },
      {
        d: 'M 134,20 H 154 V 30 A 30,30 0 0 1 124,60 H 30 A 10,10 0 0 0 20,70 V 80 H 0 V 70 A 30,30 0 0 1 30,40 H 124 A 10,10 0 0 0 134,30 Z',
      },
      { d: 'M 20,80 H 154 V 100 H 20 Z' },
    ],
    accent: 'M 30,40 H 124 V 60 H 30 Z',
    accentPriority: 1,
  },
}

/**
 * Reusable ROBO industrial nameplate renderer for versions & engine codes (e.g., "V2.0.0", "FL 1.2", "MARK 2.1", "CUDA").
 * Automatically limits `--nothing-red` accent to at most ONE focal element per nameplate so every badge stays restrained.
 */
export function RoboText({
  text,
  height = 12,
  accent = true,
  tracking: trackingProp,
  className = '',
  style,
  label,
}: {
  text: string
  height?: number
  accent?: boolean
  tracking?: number
  className?: string
  style?: CSSProperties
  label?: string
}) {
  const chars = text.toUpperCase().split('')
  const tracking = trackingProp ?? (height <= 10 ? 40 : 30)
  const spaceW = trackingProp !== undefined ? Math.round(trackingProp * 2.6) : 80
  const items: Array<{ ch: string; x: number; def: RoboGlyphDef }> = []
  let cursor = 0
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]
    if (ch === ' ' || ch === '_') {
      cursor += spaceW
      continue
    }
    const def = ROBO_GLYPHS[ch]
    if (!def) continue
    if (items.length > 0 && chars[i - 1] !== ' ' && chars[i - 1] !== '_') cursor += tracking
    items.push({ ch, x: cursor, def })
    cursor += def.w
  }
  if (!items.length) return null

  // Pick at most ONE accent glyph for restrained "横梁 / 切口 / 圆心点睛" signature:
  // 1) Iconic core/crossbar glyphs (0, A, E, F, H, B, G, P, Q, R)
  // 2) Secondary notched bars (K, S, T, Y, Z, 3, 4)
  // 3) Fallback pixel accents (C, D, L, U, digits, dot)
  const tier1 = '0AEFHBG PQR'
  let accentIdx = -1
  if (accent) {
    accentIdx = items.findIndex((it) => it.def.accent && tier1.includes(it.ch))
    if (accentIdx < 0) accentIdx = items.findIndex((it) => it.def.accent && it.def.accentPriority === 1)
    if (accentIdx < 0) accentIdx = items.findIndex((it) => it.def.accent && it.ch !== '.')
    if (accentIdx < 0) accentIdx = items.findIndex((it) => it.def.accent)
  }

  const vbW = Math.max(10, cursor)

  return (
    <svg
      className={'fl-robo-svg ' + className}
      style={{
        height: `var(--fl-robo-h, ${height}px)`,
        width: 'auto',
        aspectRatio: `${vbW} / 100`,
        display: 'block',
        flexShrink: 0,
        overflow: 'visible',
        ...style,
      }}
      viewBox={`0 0 ${vbW} 100`}
      preserveAspectRatio="xMinYMid meet"
      shapeRendering="geometricPrecision"
      fill="none"
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      {items.map((it, idx) => (
        <g key={`${idx}-${it.ch}`} transform={`translate(${it.x}, 0)`}>
          {it.def.paths.map((p, pi) => (
            <path
              key={pi}
              d={p.d}
              fill="currentColor"
              fillRule={p.evenOdd ? 'evenodd' : undefined}
            />
          ))}
          {it.def.accent && (
            <path
              d={it.def.accent}
              fill={idx === accentIdx ? 'var(--nothing-red)' : 'currentColor'}
            />
          )}
        </g>
      ))}
    </svg>
  )
}

/**
 * Exact 1:1 ROBO FONT vector glyphs (normalized height = 100, stroke = 20).
 * Style: "横梁点睛" — M, A arch/legs, X in monochrome `--text-1`,
 * with ONLY A's detached floating crossbar lit in `--nothing-red`.
 */
export function RoboMaxMark({
  height = 10,
  accent = true,
  tracking,
  className = '',
  style,
}: {
  height?: number
  accent?: boolean
  tracking?: number
  className?: string
  style?: CSSProperties
}) {
  return (
    <RoboText
      text="MAX"
      height={height}
      accent={accent}
      tracking={tracking}
      className={className}
      style={{ color: 'var(--text-1)', ...style }}
    />
  )
}

/**
 * Exact 1:1 ROBO FONT vector glyphs for capacity (30K / custom cap).
 * Style: "圆心点睛" — 3, 0 outer ring, K in monochrome `--text-1`,
 * with ONLY 0's floating center pixel block lit in `--nothing-red`.
 */
export function RoboCapMark({
  maxCapacity,
  height = 10,
  accent = true,
  tracking,
  className = '',
  style,
}: {
  maxCapacity: number
  height?: number
  accent?: boolean
  tracking?: number
  className?: string
  style?: CSSProperties
}) {
  const is30k = maxCapacity >= 29500 && maxCapacity <= 30500
  const capStr = is30k
    ? '30K'
    : maxCapacity >= 1000
      ? `${Math.round(maxCapacity / 1000)}K`
      : String(maxCapacity)
  return (
    <RoboText
      text={capStr}
      height={height}
      accent={accent}
      tracking={tracking}
      className={className}
      style={{ color: 'var(--text-1)', ...style }}
    />
  )
}

/**
 * Scheme R3: Top-right status bar dual capsule (`ROBO MAX | 30K`).
 */
export function RoboUltraPill({
  maxCapacity,
  onClick,
  asTag = false,
  variant = 'pill',
  muted = false,
  className = '',
}: {
  maxCapacity: number
  onClick?: () => void
  asTag?: boolean
  variant?: 'pill' | 'brand' | 'inline'
  muted?: boolean
  className?: string
}) {
  const capText = maxCapacity.toLocaleString('en-US')
  const markH = 10
  const variantCls = variant === 'brand' ? ' is-brand' : variant === 'inline' ? ' is-inline' : ''
  const mutedCls = muted ? ' is-muted' : ''
  const content = (
    <>
      <RoboMaxMark height={markH} accent={!muted} />
      <span className="fl-robo-sep" aria-hidden="true" />
      <RoboCapMark maxCapacity={maxCapacity} height={markH} accent={!muted} className="fl-robo-cap" />
    </>
  )
  if (asTag || !onClick) {
    return (
      <span
        className={'fl-ultra-pill is-static' + variantCls + mutedCls + (className ? ' ' + className : '')}
        aria-label={`高容量模式 ${capText} 层`}
      >
        {content}
      </span>
    )
  }
  return (
    <button
      type="button"
      className={'fl-ultra-pill' + variantCls + mutedCls + (className ? ' ' + className : '')}
      aria-label={`高容量模式已开启，单面最高 ${capText} 层，点击前往设置管理`}
      data-tooltip={`高容量模式（单面最高 ${capText} 层）· 点击管理`}
      onClick={onClick}
    >
      {content}
    </button>
  )
}
