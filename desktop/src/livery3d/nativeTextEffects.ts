/**
 * FH6 Native Text Effects Engine (原生文字一键描边 / 投影 / 斜度 / 字距生成引擎)
 *
 * Generates 100% FH6-native editable vector glyph layers (type: shapeId) inside a single
 * named group, strictly adhering to backend `livery_documents.py` canonical rules:
 * - Native groups NEVER carry `skew` (must stay 0); skew is applied to every leaf glyph.
 * - Sibling `z` indices are strictly sequential starting at 0.
 * - Layer names are sanitized of control characters and capped at 80 chars.
 * - Z-order from bottom to top: Drop Shadow -> Outline Ring (4/8-dir) -> Main Text.
 */
import type { Layer } from '../editorModel'
import { NATIVE_FONTS } from './nativeFontsData'

export interface NativeTextStyleOptions {
  /** Input text (ASCII letters, digits, spaces supported by FH6 native fonts) */
  text: string
  /** Font family key in `NATIVE_FONTS.families` (falls back to `Arial`) */
  fontFamily: string
  /** Main fill color in hex (`#RRGGBB` or `#RGB`) */
  color: string
  /** Uniform group scale (typically `0.05 .. 10`) */
  scale: number
  /** Character tracking as a fraction of cap height (default `0.08`, range `-0.12 .. 0.60`) */
  tracking: number
  /**
   * Italic shear amount:
   * - Default (`skewUnit: 'shear'`): Forza editor native skew in `[-0.6, 0.6]`
   *   (positive tilts glyph tops to the right in FH6 Y-up coordinates).
   * - Angle mode (`skewUnit: 'deg'`): degrees in `[-30, 30]`, normalized via `tan(deg)`
   *   and clamped to `[-0.6, 0.6]`.
   */
  skew: number
  /** Optional unit qualifier for `skew`; defaults to `'shear'` (Forza native skew) */
  skewUnit?: 'shear' | 'deg'
  /** Enable pure-native multi-direction offset outline behind the text */
  strokeEnabled: boolean
  /** Outline color in hex (`#RRGGBB` or `#RGB`) */
  strokeColor: string
  /**
   * Outline thickness expressed as percentage of cap height (`2 .. 16`, e.g. `6` = 6% of cap height).
   * Scales proportionally with the parent text group.
   */
  strokeWidth: number
  /**
   * Number of ring offset copies used to synthesize the outline:
   * - `8` (default): smooth, round corners across curves and diagonals
   * - `4`: diagonal 4-way ring, halves outline layer budget for long strings
   */
  strokeDirections?: 4 | 8
  /**
   * Automatically downgrade 8-way outline to 4-way when character count reaches
   * `autoReduceStrokeThreshold` (default `16`), keeping layer budgets safe on long phrases.
   * Defaults to `true` when `strokeDirections` is omitted, and `false` when explicitly pinned.
   */
  autoReduceStroke?: boolean
  /** Character count threshold for automatic 8->4 outline reduction (default `16`) */
  autoReduceStrokeThreshold?: number
  /** Enable drop shadow underneath both text and outline */
  shadowEnabled: boolean
  /** Shadow color in hex (`#RRGGBB` or `#RGB`) */
  shadowColor: string
  /** Horizontal shadow offset in percent of cap height (`-30 .. 30`, positive = right) */
  shadowOffsetX: number
  /** Vertical shadow offset in percent of cap height (`-30 .. 30`, positive = down in UI) */
  shadowOffsetY: number
  /** Shadow opacity in `[0.1, 1.0]`, mapped to native alpha integer `26 .. 255` */
  shadowOpacity: number
  /** Optional initial `z` index for the returned root group (default `0`) */
  z?: number
  /** Optional custom root group name override (default `文字 · ${trimmed}`) */
  name?: string
}

export interface NativeTextAnalysis {
  glyphCount: number
  totalLayers: number
  baseLayers: number
  strokeLayers: number
  shadowLayers: number
  effectiveStrokeDirections: 0 | 4 | 8
  autoReducedStroke: boolean
  missingChars: string[]
}

export type BuildStyledNativeTextResult =
  | {
      ok: true
      group: Layer
      layerCount: number
      missingChars: string[]
    }
  | {
      ok: false
      error: string
      missingChars: string[]
    }

export const NATIVE_TEXT_LIMITS = {
  scale: { min: 0.05, max: 10, default: 1 },
  tracking: { min: -0.12, max: 0.6, default: 0.08 },
  skew: { min: -0.6, max: 0.6, default: 0 },
  skewDeg: { min: -30, max: 30, default: 0 },
  strokeWidth: { min: 2, max: 16, default: 6 },
  shadowOffset: { min: -30, max: 30, default: 8 },
  shadowOpacity: { min: 0.1, max: 1.0, default: 0.55 },
  autoReduceStrokeThreshold: 16,
} as const

export const DEFAULT_NATIVE_TEXT_STYLE_OPTIONS: NativeTextStyleOptions = {
  text: '',
  fontFamily: 'Arial',
  color: '#FFFFFF',
  scale: 1,
  tracking: 0.08,
  skew: 0,
  skewUnit: 'shear',
  strokeEnabled: false,
  strokeColor: '#111317',
  strokeWidth: 6,
  strokeDirections: 8,
  shadowEnabled: false,
  shadowColor: '#000000',
  shadowOffsetX: 8,
  shadowOffsetY: 8,
  shadowOpacity: 0.55,
}

const SQRT1_2 = Math.SQRT1_2

/** 8-way evenly spaced unit ring for smooth, gap-free outlines. */
const RING_8_DIRECTIONS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [SQRT1_2, SQRT1_2],
  [0, 1],
  [-SQRT1_2, SQRT1_2],
  [-1, 0],
  [-SQRT1_2, -SQRT1_2],
  [0, -1],
  [SQRT1_2, -SQRT1_2],
]

/**
 * 4-way diagonal ring (`45°, 135°, 225°, 315°`) slightly boosted so horizontal/vertical edges
 * maintain full visual thickness without notch artifacts at rectangular corners.
 */
const RING_4_DIRECTIONS: ReadonlyArray<readonly [number, number]> = [
  [0.85, 0.85],
  [-0.85, 0.85],
  [-0.85, -0.85],
  [0.85, -0.85],
]

function clamp(value: number, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.max(min, Math.min(max, value))
}

function roundCoord(value: number): number {
  const rounded = Number(value.toFixed(2))
  return Object.is(rounded, -0) ? 0 : rounded
}

function sanitizeLayerName(raw: string, fallback: string): string {
  const cleaned = raw
    .replace(/[\x00-\x1F\x7F]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return (cleaned || fallback).slice(0, 80)
}

function parseHexToRgb(hex: string, fallback: [number, number, number]): [number, number, number] {
  const raw = typeof hex === 'string' ? hex.trim().replace(/^#/, '') : ''
  const expanded =
    raw.length === 3 && /^[0-9a-fA-F]{3}$/.test(raw)
      ? raw[0] + raw[0] + raw[1] + raw[1] + raw[2] + raw[2]
      : raw
  if (expanded.length !== 6 || !/^[0-9a-fA-F]{6}$/.test(expanded)) {
    return [...fallback]
  }
  const n = parseInt(expanded, 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

/**
 * Normalize skew into Forza's native shear scalar clamped to `[-0.6, 0.6]`.
 * - When `unit === 'deg'`, treats input as degrees `[-30, 30]` and converts via `tan(deg)`.
 * - Otherwise clamps Forza native skew directly to `[-0.6, 0.6]`.
 */
export function normalizeSkewValue(skew: number, unit: 'shear' | 'deg' = 'shear'): number {
  if (typeof skew !== 'number' || !Number.isFinite(skew)) return 0
  const raw =
    unit === 'deg'
      ? Math.tan((clamp(skew, -30, 30, 0) * Math.PI) / 180)
      : skew
  const clamped = clamp(raw, NATIVE_TEXT_LIMITS.skew.min, NATIVE_TEXT_LIMITS.skew.max, 0)
  if (Math.abs(clamped) < 1e-4) return 0
  return Number(clamped.toFixed(4))
}

function resolveFontMap(fontFamily: string): Record<string, number> {
  return NATIVE_FONTS.families[fontFamily] || NATIVE_FONTS.families.Arial || {}
}

function resolveGlyphWord(codes: Record<string, number>, ch: string): number | undefined {
  const direct = codes[ch]
  if (typeof direct === 'number') return direct
  const upper = codes[ch.toUpperCase()]
  if (typeof upper === 'number') return upper
  const lower = codes[ch.toLowerCase()]
  if (typeof lower === 'number') return lower
  return undefined
}

function resolveStrokeDirections(
  opts: NativeTextStyleOptions,
  glyphCount: number,
): { directions: 0 | 4 | 8; autoReduced: boolean } {
  if (!opts.strokeEnabled || glyphCount <= 0) {
    return { directions: 0, autoReduced: false }
  }
  const width = clamp(
    opts.strokeWidth,
    0,
    NATIVE_TEXT_LIMITS.strokeWidth.max,
    NATIVE_TEXT_LIMITS.strokeWidth.default,
  )
  if (width <= 0) return { directions: 0, autoReduced: false }

  const threshold = Math.max(
    4,
    Math.round(opts.autoReduceStrokeThreshold ?? NATIVE_TEXT_LIMITS.autoReduceStrokeThreshold),
  )
  const requested: 4 | 8 = opts.strokeDirections === 4 ? 4 : 8
  const allowAutoReduce =
    typeof opts.autoReduceStroke === 'boolean'
      ? opts.autoReduceStroke
      : opts.strokeDirections === undefined

  if (requested === 4) {
    return { directions: 4, autoReduced: false }
  }
  if (allowAutoReduce && glyphCount >= threshold) {
    return { directions: 4, autoReduced: true }
  }
  return { directions: 8, autoReduced: false }
}

/**
 * Full real-time breakdown of layer cost, missing glyphs, and effective outline ring count.
 */
export function analyzeNativeTextStyle(opts: NativeTextStyleOptions): NativeTextAnalysis {
  const trimmed = (opts.text || '').trim()
  const codes = resolveFontMap(opts.fontFamily)
  const missingChars: string[] = []
  let glyphCount = 0

  for (const ch of trimmed) {
    if (/\s/.test(ch)) continue
    if (typeof resolveGlyphWord(codes, ch) === 'number') {
      glyphCount++
    } else if (!missingChars.includes(ch)) {
      missingChars.push(ch)
    }
  }

  if (glyphCount === 0) {
    return {
      glyphCount: 0,
      totalLayers: 0,
      baseLayers: 0,
      strokeLayers: 0,
      shadowLayers: 0,
      effectiveStrokeDirections: 0,
      autoReducedStroke: false,
      missingChars,
    }
  }

  const { directions, autoReduced } = resolveStrokeDirections(opts, glyphCount)
  const baseLayers = glyphCount
  const strokeLayers = directions > 0 ? glyphCount * directions : 0
  const shadowLayers = opts.shadowEnabled ? glyphCount : 0
  const totalLayers = baseLayers + strokeLayers + shadowLayers

  return {
    glyphCount,
    totalLayers,
    baseLayers,
    strokeLayers,
    shadowLayers,
    effectiveStrokeDirections: directions,
    autoReducedStroke: autoReduced,
    missingChars,
  }
}

/**
 * Real-time native layer count estimate for the given styled text configuration.
 * Matches the exact leaf count produced by `buildStyledNativeTextGroup(opts)`.
 */
export function estimateNativeTextLayers(opts: NativeTextStyleOptions): number {
  return analyzeNativeTextStyle(opts).totalLayers
}

interface PlacedGlyph {
  word: number
  ch: string
  x: number
  y: number
}

function makeGlyphLayer(
  glyph: PlacedGlyph,
  dx: number,
  dy: number,
  color: [number, number, number],
  alpha: number,
  skew: number,
  z: number,
): Layer {
  return {
    type: glyph.word,
    name: glyph.ch,
    x: roundCoord(glyph.x + dx),
    y: roundCoord(glyph.y + dy),
    sx: 1,
    sy: 1,
    rot: 0,
    skew,
    color: [...color],
    alpha,
    is_mask: false,
    z,
  }
}

function makeSubGroup(
  name: string,
  x: number,
  y: number,
  color: [number, number, number],
  alpha: number,
  z: number,
  children: Layer[],
): Layer {
  return {
    type: 'group',
    name,
    x: roundCoord(x),
    y: roundCoord(y),
    sx: 1,
    sy: 1,
    rot: 0,
    skew: 0,
    color: [...color],
    alpha,
    is_mask: false,
    z,
    children,
  }
}

/**
 * Build a 100% FH6-compatible native text group with optional outline, drop shadow,
 * custom tracking, and italic skew.
 */
export function buildStyledNativeTextGroup(
  opts: NativeTextStyleOptions,
): BuildStyledNativeTextResult {
  const trimmed = (opts.text || '').trim()
  if (!trimmed) {
    return {
      ok: false,
      error: '请先输入要生成的文字（字母或数字）',
      missingChars: [],
    }
  }

  const codes = resolveFontMap(opts.fontFamily)
  const hWord = codes['H'] ?? codes['A'] ?? Object.values(codes)[0]
  const capHeight =
    (hWord != null ? NATIVE_FONTS.metrics[String(hWord)]?.[1] : undefined) ?? 130
  const tracking = clamp(
    opts.tracking,
    NATIVE_TEXT_LIMITS.tracking.min,
    NATIVE_TEXT_LIMITS.tracking.max,
    NATIVE_TEXT_LIMITS.tracking.default,
  )
  const gap = capHeight * tracking
  const scale = clamp(
    opts.scale,
    NATIVE_TEXT_LIMITS.scale.min,
    NATIVE_TEXT_LIMITS.scale.max,
    NATIVE_TEXT_LIMITS.scale.default,
  )
  const normalizedSkew = normalizeSkewValue(opts.skew, opts.skewUnit ?? 'shear')

  let cursor = 0
  let minX = Infinity
  let maxX = -Infinity
  let top = -Infinity
  let bottom = Infinity
  const missingChars: string[] = []
  const rawGlyphs: Array<{ word: number; ch: string; rawX: number }> = []

  for (const ch of trimmed) {
    if (/\s/.test(ch)) {
      cursor += capHeight * 0.48
      continue
    }
    const word = resolveGlyphWord(codes, ch)
    if (typeof word !== 'number') {
      if (!missingChars.includes(ch)) missingChars.push(ch)
      continue
    }
    const metrics = NATIVE_FONTS.metrics[String(word)]
    const w = metrics ? metrics[0] : 100
    const h = metrics ? metrics[1] : 130
    const ox = metrics ? metrics[2] : -w / 2
    const oy = metrics ? metrics[3] : -h / 2
    const rawX = cursor - ox
    rawGlyphs.push({ word, ch, rawX })
    minX = Math.min(minX, rawX + ox)
    maxX = Math.max(maxX, rawX + ox + w)
    top = Math.max(top, -oy)
    bottom = Math.min(bottom, -oy - h)
    cursor += w + gap
  }

  if (!rawGlyphs.length) {
    return {
      ok: false,
      error: '当前字体不支持所输入的字符，请使用英文字母或数字',
      missingChars,
    }
  }

  const centerX = (minX + maxX) / 2
  const centerY = -(top + bottom) / 2
  const placed: PlacedGlyph[] = rawGlyphs.map((g) => ({
    word: g.word,
    ch: g.ch,
    x: roundCoord(g.rawX - centerX),
    y: roundCoord(centerY),
  }))

  const mainRgb = parseHexToRgb(opts.color, [255, 255, 255])
  const strokeRgb = parseHexToRgb(opts.strokeColor, [17, 19, 23])
  const shadowRgb = parseHexToRgb(opts.shadowColor, [0, 0, 0])

  const { directions: strokeDirs } = resolveStrokeDirections(opts, placed.length)
  const hasStroke = strokeDirs > 0
  const hasShadow = Boolean(opts.shadowEnabled)

  const mainChildren: Layer[] = placed.map((g, z) =>
    makeGlyphLayer(g, 0, 0, mainRgb, 255, normalizedSkew, z),
  )

  let rootChildren: Layer[]
  let layerCount = mainChildren.length

  if (!hasStroke && !hasShadow) {
    // Plain styled text (tracking/skew only): keep flat inside the root group.
    rootChildren = mainChildren
  } else {
    rootChildren = []
    let subZ = 0

    // 1. Bottom-most: Drop Shadow sub-group (single pass to avoid alpha overlap banding).
    if (hasShadow) {
      const offsetX = clamp(
        opts.shadowOffsetX,
        NATIVE_TEXT_LIMITS.shadowOffset.min,
        NATIVE_TEXT_LIMITS.shadowOffset.max,
        NATIVE_TEXT_LIMITS.shadowOffset.default,
      )
      const offsetY = clamp(
        opts.shadowOffsetY,
        NATIVE_TEXT_LIMITS.shadowOffset.min,
        NATIVE_TEXT_LIMITS.shadowOffset.max,
        NATIVE_TEXT_LIMITS.shadowOffset.default,
      )
      const opacity = clamp(
        opts.shadowOpacity,
        NATIVE_TEXT_LIMITS.shadowOpacity.min,
        NATIVE_TEXT_LIMITS.shadowOpacity.max,
        NATIVE_TEXT_LIMITS.shadowOpacity.default,
      )
      const shadowAlpha = Math.max(26, Math.min(255, Math.round(opacity * 255)))
      // Convert UI coordinates (+X right, +Y down) into FH6 world coordinates (+X right, +Y up).
      const dx = (capHeight * offsetX) / 100
      const dy = -(capHeight * offsetY) / 100
      const shadowGlyphs: Layer[] = placed.map((g, z) =>
        makeGlyphLayer(g, 0, 0, shadowRgb, shadowAlpha, normalizedSkew, z),
      )
      rootChildren.push(
        makeSubGroup('投影', dx, dy, shadowRgb, 255, subZ++, shadowGlyphs),
      )
      layerCount += shadowGlyphs.length
    }

    // 2. Middle: 4-way or 8-way Ring Outline sub-group.
    if (hasStroke) {
      const clampedWidth = clamp(
        opts.strokeWidth,
        NATIVE_TEXT_LIMITS.strokeWidth.min,
        NATIVE_TEXT_LIMITS.strokeWidth.max,
        NATIVE_TEXT_LIMITS.strokeWidth.default,
      )
      const radius = (capHeight * clampedWidth) / 100
      const ring = strokeDirs === 4 ? RING_4_DIRECTIONS : RING_8_DIRECTIONS
      const strokeGlyphs: Layer[] = []
      let sz = 0
      for (const [ux, uy] of ring) {
        const ox = ux * radius
        const oy = uy * radius
        for (const g of placed) {
          strokeGlyphs.push(
            makeGlyphLayer(g, ox, oy, strokeRgb, 255, normalizedSkew, sz++),
          )
        }
      }
      rootChildren.push(
        makeSubGroup('描边', 0, 0, strokeRgb, 255, subZ++, strokeGlyphs),
      )
      layerCount += strokeGlyphs.length
    }

    // 3. Top-most: Main Text sub-group.
    rootChildren.push(
      makeSubGroup('主体', 0, 0, mainRgb, 255, subZ++, mainChildren),
    )
  }

  const groupName = sanitizeLayerName(
    opts.name ?? `文字 · ${trimmed}`,
    '文字',
  )
  const rootScale = Number(scale.toFixed(3))
  const group: Layer = {
    type: 'group',
    name: groupName,
    x: 0,
    y: 0,
    sx: rootScale,
    sy: rootScale,
    rot: 0,
    skew: 0,
    color: [...mainRgb],
    alpha: 255,
    is_mask: false,
    z: typeof opts.z === 'number' && Number.isFinite(opts.z) ? Math.max(0, Math.round(opts.z)) : 0,
    children: rootChildren,
  }

  return {
    ok: true,
    group,
    layerCount,
    missingChars,
  }
}
