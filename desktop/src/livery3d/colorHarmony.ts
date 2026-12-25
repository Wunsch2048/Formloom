/**
 * Intelligent Itasha & Livery Color Harmony Engine (OKLab / OKLCH).
 *
 * Capabilities:
 *  1. 8-10 color semantic palette extraction from character art (skin/lineart down-weighting +
 *     small-area vivid accent capture for eyes/accessories/effects).
 *  2. 5 automotive-grade full-car paint recipes (Clear Itasha, Liquid Two-Tone, Night Track,
 *     Metallic Hero, Street Split) with non-muddy analogous two-tone flop math, warm/cool wheel
 *     metal matching, and body-vs-vinyl gloss contrast pairing.
 *  3. Decal-vs-body "melt risk" diagnostic (OKLab ΔE) with 1-click deepen/lift rescue.
 *  4. Semantic group/selection smart recolor preserving subtle shading depth & skipping masks/native decals.
 *  5. 5-step perceptual OKLab gradient ramp for multi-layer geometric stripes.
 */

import type { Layer } from '../editorModel'
import {
  type CorePaintZone,
  type LiveryPaintState,
  type PaintSlot,
  ZONE_HASH_TO_ZONE,
  fnv1a64Hex,
  hexToHsb,
  resolveFinishPreset,
  syncZoneAdvancedGroups,
  vinylGlossToRoughness,
} from './paintCatalog'

export interface Oklab {
  L: number
  a: number
  b: number
}

export interface Oklch {
  L: number
  C: number
  /** Hue in degrees [0, 360) */
  h: number
}

export type SemanticRoleKey =
  | 'cleanLight'
  | 'anchorDark'
  | 'heroPrimary'
  | 'supportSecondary'
  | 'popAccent'
  | 'readableText'

export interface SemanticRoleSwatch {
  role: SemanticRoleKey
  label: string
  hint: string
  hex: string
}

export interface SemanticPalette {
  source: 'image' | 'project' | 'car'
  sourceLabel: string
  warmth: 'warm' | 'cool' | 'neutral'
  roles: Record<SemanticRoleKey, SemanticRoleSwatch>
  orderedRoles: SemanticRoleSwatch[]
  extended: string[]
  gradientRamp: string[]
}

export interface SmartPaintRecipe {
  id: 'clean_itasha' | 'liquid_twotone' | 'night_track' | 'metallic_hero' | 'street_split'
  name: string
  tag: string
  summary: string
  /** 4 mini preview dots: [bodyBase, bodyHighlightOrHood, rims, brakes] */
  previewDots: [string, string, string, string]
  body: PaintSlot
  hood: PaintSlot
  wing: PaintSlot
  mirror: PaintSlot
  rims: PaintSlot
  brakes: PaintSlot
  windowTintOpacity: number
  windowTintHex: string
  vinylGloss: number
}

export interface MeltRiskDiagnosis {
  atRisk: boolean
  closestDecalHex: string
  deltaE: number
  darkerFixHex: string
  lighterFixHex: string
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))

export function normalizeHex(hex: string | undefined | null, fallback = '#E5E7EB'): string {
  const s = (hex || '').trim().toUpperCase()
  if (/^#[0-9A-F]{6}$/.test(s)) return s
  if (/^#[0-9A-F]{3}$/.test(s)) {
    return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`
  }
  return fallback
}

export function hexToRgb(hex: string): [number, number, number] {
  const c = normalizeHex(hex).slice(1)
  return [
    parseInt(c.slice(0, 2), 16),
    parseInt(c.slice(2, 4), 16),
    parseInt(c.slice(4, 6), 16),
  ]
}

export function rgbToHex(r: number, g: number, b: number): string {
  const h = (n: number) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, '0').toUpperCase()
  return `#${h(r)}${h(g)}${h(b)}`
}

function srgbToLinear(c: number): number {
  const v = c / 255
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)
}

function linearToSrgb(v: number): number {
  const c = clamp(v, 0, 1)
  return Math.round((c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055) * 255)
}

export function rgbToOklab(r: number, g: number, b: number): Oklab {
  const lr = srgbToLinear(r)
  const lg = srgbToLinear(g)
  const lb = srgbToLinear(b)

  const l = 0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb
  const m = 0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb
  const s = 0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb

  const l_ = Math.cbrt(Math.max(0, l))
  const m_ = Math.cbrt(Math.max(0, m))
  const s_ = Math.cbrt(Math.max(0, s))

  return {
    L: 0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_,
    a: 1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_,
    b: 0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_,
  }
}

export function oklabToRgb(lab: Oklab): [number, number, number] {
  const l_ = lab.L + 0.3963377774 * lab.a + 0.2158037573 * lab.b
  const m_ = lab.L - 0.1055613458 * lab.a - 0.0638541728 * lab.b
  const s_ = lab.L - 0.0894841775 * lab.a - 1.2914855480 * lab.b

  const l = l_ * l_ * l_
  const m = m_ * m_ * m_
  const s = s_ * s_ * s_

  const lr = +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s
  const lg = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s
  const lb = -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s

  return [linearToSrgb(lr), linearToSrgb(lg), linearToSrgb(lb)]
}

export function hexToOklab(hex: string): Oklab {
  const [r, g, b] = hexToRgb(hex)
  return rgbToOklab(r, g, b)
}

export function oklabToHex(lab: Oklab): string {
  const [r, g, b] = oklabToRgb(lab)
  return rgbToHex(r, g, b)
}

export function oklabToOklch(lab: Oklab): Oklch {
  const C = Math.hypot(lab.a, lab.b)
  let h = (Math.atan2(lab.b, lab.a) * 180) / Math.PI
  if (h < 0) h += 360
  return { L: lab.L, C, h }
}

export function oklchToOklab(lch: Oklch): Oklab {
  const rad = (lch.h * Math.PI) / 180
  return {
    L: clamp(lch.L, 0, 1),
    a: Math.max(0, lch.C) * Math.cos(rad),
    b: Math.max(0, lch.C) * Math.sin(rad),
  }
}

export function hexToOklch(hex: string): Oklch {
  return oklabToOklch(hexToOklab(hex))
}

/** Gamut-safe OKLCH -> Hex conversion (reduces chroma gracefully until in sRGB gamut). */
export function oklchToHex(lch: Oklch): string {
  const L = clamp(lch.L, 0.04, 0.98)
  let C = clamp(lch.C, 0, 0.34)
  const rad = (((lch.h % 360) + 360) % 360) * (Math.PI / 180)
  for (let step = 0; step < 12; step++) {
    const lab: Oklab = { L, a: C * Math.cos(rad), b: C * Math.sin(rad) }
    const l_ = lab.L + 0.3963377774 * lab.a + 0.2158037573 * lab.b
    const m_ = lab.L - 0.1055613458 * lab.a - 0.0638541728 * lab.b
    const s_ = lab.L - 0.0894841775 * lab.a - 1.2914855480 * lab.b
    const l = l_ * l_ * l_
    const m = m_ * m_ * m_
    const s = s_ * s_ * s_
    const lr = +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s
    const lg = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s
    const lb = -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s
    if (lr >= -0.005 && lr <= 1.005 && lg >= -0.005 && lg <= 1.005 && lb >= -0.005 && lb <= 1.005) {
      return rgbToHex(linearToSrgb(lr), linearToSrgb(lg), linearToSrgb(lb))
    }
    C *= 0.86
  }
  return oklabToHex(oklchToOklab({ L, C, h: lch.h }))
}

export function oklabDeltaE(hexA: string, hexB: string): number {
  const a = hexToOklab(hexA)
  const b = hexToOklab(hexB)
  return Math.hypot(a.L - b.L, a.a - b.a, a.b - b.b)
}

export function hueDistanceDeg(h1: number, h2: number): number {
  const d = Math.abs((((h1 - h2) % 360) + 360) % 360)
  return d > 180 ? 360 - d : d
}

export function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex)
  return 0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b)
}

export function readableTextOn(bgHex: string): string {
  const lum = relativeLuminance(bgHex)
  return (lum + 0.05) / 0.05 >= 1.05 / (lum + 0.05) ? '#12151C' : '#F4F6FA'
}

export function oklabLerpHex(hexA: string, hexB: string, t: number): string {
  const a = hexToOklab(hexA)
  const b = hexToOklab(hexB)
  const k = clamp(t, 0, 1)
  return oklabToHex({
    L: a.L + (b.L - a.L) * k,
    a: a.a + (b.a - a.a) * k,
    b: a.b + (b.b - a.b) * k,
  })
}

/** Detect anime/portrait peach-beige skin zone so it doesn't hijack body/caliper paint. */
export function isSkinToneHex(hex: string): boolean {
  const hsb = hexToHsb(hex)
  const lch = hexToOklch(hex)
  const deg = hsb.h * 360
  return (
    deg >= 9 &&
    deg <= 44 &&
    hsb.s >= 0.11 &&
    hsb.s <= 0.56 &&
    lch.L >= 0.54 &&
    lch.L <= 0.93 &&
    lch.C >= 0.025 &&
    lch.C <= 0.13
  )
}

function classifyWarmth(hex: string): 'warm' | 'cool' | 'neutral' {
  const lch = hexToOklch(hex)
  if (lch.C < 0.03) return 'neutral'
  // OKLCH warm zone: red / orange / yellow / warm magenta (~0..115 or >= 325)
  if (lch.h <= 112 || lch.h >= 328) return 'warm'
  return 'cool'
}

/** Generate a crisp 5-step OKLab stripe ramp connecting primary -> secondary -> accent. */
export function generateStripeRamp(primaryHex: string, secondaryHex: string, accentHex: string): string[] {
  return [
    primaryHex,
    oklabLerpHex(primaryHex, secondaryHex, 0.5),
    secondaryHex,
    oklabLerpHex(secondaryHex, accentHex, 0.5),
    accentHex,
  ]
}

interface ColorCluster {
  hex: string
  lab: Oklab
  lch: Oklch
  weight: number
  isSkin: boolean
}

function assignSemanticRoles(
  clusters: ColorCluster[],
  source: SemanticPalette['source'],
  sourceLabel: string,
  explicitRoles?: Partial<Record<'paint' | 'primary' | 'secondary' | 'accent' | 'text', string>>,
): SemanticPalette {
  const valid = clusters.filter((c) => /^#[0-9A-F]{6}$/.test(c.hex))
  if (valid.length === 0) {
    valid.push(
      { hex: '#2B59C3', lab: hexToOklab('#2B59C3'), lch: hexToOklch('#2B59C3'), weight: 0.5, isSkin: false },
      { hex: '#38BDF8', lab: hexToOklab('#38BDF8'), lch: hexToOklch('#38BDF8'), weight: 0.3, isSkin: false },
      { hex: '#F43F5E', lab: hexToOklab('#F43F5E'), lch: hexToOklch('#F43F5E'), weight: 0.2, isSkin: false },
    )
  }

  // 1. Hero Primary: visually prominent chromatic character color (down-weight skin & pure gray/black/white)
  const scoreHero = (c: ColorCluster): number => {
    const chromaFactor = c.lch.C < 0.03 ? 0.18 : 0.65 + Math.min(c.lch.C / 0.16, 1.5)
    const lumFactor = c.lch.L < 0.14 || c.lch.L > 0.93 ? 0.28 : 1.0
    const skinPenalty = c.isSkin ? 0.16 : 1.0
    return Math.pow(Math.max(c.weight, 0.002), 0.58) * chromaFactor * lumFactor * skinPenalty
  }
  const heroPool = [...valid].sort((a, b) => scoreHero(b) - scoreHero(a))
  const explicitHero =
    explicitRoles?.primary && !isSkinToneHex(explicitRoles.primary) && hexToOklch(explicitRoles.primary).C >= 0.04
      ? explicitRoles.primary
      : null
  const heroHex = normalizeHex(explicitHero || heroPool[0].hex)
  const heroLch = hexToOklch(heroHex)

  // 2. Pop Accent (small-area high-chroma hunter: eyes / ribbons / glow)
  const scorePop = (c: ColorCluster): number => {
    const dE = oklabDeltaE(c.hex, heroHex)
    const hDiff = hueDistanceDeg(c.lch.h, heroLch.h)
    const distinctBonus = dE >= 0.14 || hDiff >= 32 ? 1.45 : dE >= 0.08 ? 0.7 : 0.15
    const skinPenalty = c.isSkin ? 0.12 : 1.0
    const lumSweet = c.lch.L >= 0.42 && c.lch.L <= 0.86 ? 1.25 : 0.72
    return Math.pow(c.lch.C, 1.85) * distinctBonus * skinPenalty * lumSweet * Math.pow(Math.max(c.weight, 0.0015), 0.16)
  }
  const popCandidates = [...valid].sort((a, b) => scorePop(b) - scorePop(a))
  const bestPop = popCandidates[0]
  let popHex: string
  if (explicitRoles?.accent && !isSkinToneHex(explicitRoles.accent) && hexToOklch(explicitRoles.accent).C >= 0.09) {
    popHex = normalizeHex(explicitRoles.accent)
  } else if (bestPop && bestPop.lch.C >= 0.085 && !bestPop.isSkin && oklabDeltaE(bestPop.hex, heroHex) >= 0.09) {
    popHex = bestPop.hex
  } else {
    // Synthesize a punchy vivid caliper/trim accent shifted nicely from hero
    popHex = oklchToHex({
      L: 0.67,
      C: Math.max(0.18, heroLch.C * 1.25),
      h: (heroLch.h + (heroLch.C < 0.03 ? 25 : 42)) % 360,
    })
  }
  const popLch = hexToOklch(popHex)

  // 3. Support Secondary: harmonious companion color for two-tone flop or secondary stripes
  const scoreSupport = (c: ColorCluster): number => {
    const dHero = oklabDeltaE(c.hex, heroHex)
    const dPop = oklabDeltaE(c.hex, popHex)
    if (dHero < 0.07) return 0.001
    const hDiff = hueDistanceDeg(c.lch.h, heroLch.h)
    // Prefer analogous / split-harmonious angles (24°..125°), avoid muddy direct opposite
    const angleBonus = hDiff >= 20 && hDiff <= 125 ? 1.35 : hDiff > 145 ? 0.55 : 0.9
    const popPenalty = dPop < 0.06 ? 0.45 : 1.0
    const skinPenalty = c.isSkin ? 0.25 : 1.0
    return (
      Math.pow(Math.max(c.weight, 0.002), 0.45) *
      (0.45 + c.lch.C * 4.2) *
      angleBonus *
      popPenalty *
      skinPenalty
    )
  }
  const supportCandidates = [...valid].sort((a, b) => scoreSupport(b) - scoreSupport(a))
  const bestSupport = supportCandidates[0]
  let supportHex: string
  if (
    explicitRoles?.secondary &&
    !isSkinToneHex(explicitRoles.secondary) &&
    oklabDeltaE(explicitRoles.secondary, heroHex) >= 0.09
  ) {
    supportHex = normalizeHex(explicitRoles.secondary)
  } else if (bestSupport && oklabDeltaE(bestSupport.hex, heroHex) >= 0.09 && bestSupport.lch.C >= 0.04) {
    supportHex = bestSupport.hex
  } else {
    // Analogous luminous sibling
    supportHex = oklchToHex({
      L: clamp(heroLch.L + (heroLch.L > 0.62 ? -0.14 : 0.14), 0.35, 0.82),
      C: clamp(Math.max(heroLch.C, 0.1), 0.08, 0.22),
      h: (heroLch.h + 34) % 360,
    })
  }

  // 4. Anchor Dark: deep sculptural dark paint (subtle hue kiss from hero so it looks rich, not dead charcoal)
  const darkCandidates = valid
    .filter((c) => c.lch.L <= 0.34)
    .sort((a, b) => b.weight - a.weight)
  let anchorDarkHex: string
  if (darkCandidates.length > 0 && darkCandidates[0].lch.L >= 0.13) {
    const d = darkCandidates[0].lch
    anchorDarkHex = oklchToHex({
      L: clamp(d.L, 0.17, 0.28),
      C: clamp(Math.max(d.C, 0.022), 0.015, 0.085),
      h: d.C >= 0.02 ? d.h : heroLch.h,
    })
  } else {
    anchorDarkHex = oklchToHex({
      L: 0.21,
      C: clamp(heroLch.C * 0.38, 0.015, 0.068),
      h: heroLch.h,
    })
  }

  // 5. Clean Light: ultra-clean pearl / alabaster / ice tint that never swallows portrait edges
  const lightCandidates = valid
    .filter((c) => c.lch.L >= 0.84 && c.lch.C <= 0.055 && !c.isSkin)
    .sort((a, b) => b.weight - a.weight)
  let cleanLightHex: string
  if (lightCandidates.length > 0) {
    const l = lightCandidates[0].lch
    cleanLightHex = oklchToHex({ L: clamp(l.L, 0.90, 0.96), C: Math.min(l.C, 0.024), h: l.h })
  } else if (explicitRoles?.paint && hexToOklch(explicitRoles.paint).L >= 0.84 && !isSkinToneHex(explicitRoles.paint)) {
    cleanLightHex = normalizeHex(explicitRoles.paint)
  } else {
    cleanLightHex = oklchToHex({
      L: 0.94,
      C: heroLch.C >= 0.03 ? 0.014 : 0.004,
      h: heroLch.h,
    })
  }

  const textHex = explicitRoles?.text ? normalizeHex(explicitRoles.text) : readableTextOn(heroHex)

  const roles: Record<SemanticRoleKey, SemanticRoleSwatch> = {
    cleanLight: {
      role: 'cleanLight',
      label: '清透浅底',
      hint: '高净度白/珠光底漆，不吞立绘细节',
      hex: cleanLightHex,
    },
    anchorDark: {
      role: 'anchorDark',
      label: '压阵深色',
      hint: '暗夜底漆 / 双色暗基底 / 深色重心',
      hex: anchorDarkHex,
    },
    heroPrimary: {
      role: 'heroPrimary',
      label: '角色主色',
      hint: '车身主题色 / 主拉花色块',
      hex: heroHex,
    },
    supportSecondary: {
      role: 'supportSecondary',
      label: '角色辅色',
      hint: '双色高光翻色 / 辅拉花 / 撞色套件',
      hex: supportHex,
    },
    popAccent: {
      role: 'popAccent',
      label: '高光点睛',
      hint: '刹车卡钳 / 后视镜 / 细条纹灵魂点缀',
      hex: popHex,
    },
    readableText: {
      role: 'readableText',
      label: '反差文字',
      hint: '赞助商字标 / 车号高对比色',
      hex: textHex,
    },
  }

  const orderedRoles: SemanticRoleSwatch[] = [
    roles.cleanLight,
    roles.anchorDark,
    roles.heroPrimary,
    roles.supportSecondary,
    roles.popAccent,
    roles.readableText,
  ]

  // Curated 8-10 unique extended swatches (roles first, then remaining rich clusters)
  const extended: string[] = []
  const pushUnique = (hex: string) => {
    const h = normalizeHex(hex)
    if (extended.every((e) => oklabDeltaE(e, h) >= 0.048)) extended.push(h)
  }
  for (const r of orderedRoles) pushUnique(r.hex)
  for (const c of [...valid].sort((a, b) => b.weight - a.weight)) {
    if (extended.length >= 10) break
    pushUnique(c.hex)
  }

  const warmth =
    classifyWarmth(heroHex) !== 'neutral'
      ? classifyWarmth(heroHex)
      : classifyWarmth(popLch.C >= 0.05 ? popHex : supportHex)

  return {
    source,
    sourceLabel,
    warmth,
    roles,
    orderedRoles,
    extended,
    gradientRamp: generateStripeRamp(heroHex, supportHex, popHex),
  }
}

/**
 * Extract 8-10 perceptual OKLab clusters from an uploaded portrait/reference image.
 * Combines area coverage with small-area high-chroma seeding so eyes/hairpins never vanish.
 */
export function extractSemanticPaletteFromImage(
  img: HTMLImageElement,
  maxClusters = 10,
): SemanticPalette {
  const maxDim = 144
  const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1))
  const w = Math.max(1, Math.round((img.naturalWidth || 1) * scale))
  const h = Math.max(1, Math.round((img.naturalHeight || 1) * scale))
  const cv = document.createElement('canvas')
  cv.width = w
  cv.height = h
  const ctx = cv.getContext('2d')
  if (!ctx) return buildSemanticPaletteFromSwatches({ source: 'image', sourceLabel: '参考图提色' })
  ctx.drawImage(img, 0, 0, w, h)
  const data = ctx.getImageData(0, 0, w, h).data

  // Quantize into 16x16x16 RGB bins, accumulating alpha-weighted RGB sums
  const bins = new Map<number, { r: number; g: number; b: number; w: number }>()
  let totalW = 0
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3]
    if (a < 24) continue
    const r = data[i]
    const g = data[i + 1]
    const b = data[i + 2]
    const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4)
    const wt = a / 255
    totalW += wt
    const cur = bins.get(key)
    if (cur) {
      cur.r += r * wt
      cur.g += g * wt
      cur.b += b * wt
      cur.w += wt
    } else {
      bins.set(key, { r: r * wt, g: g * wt, b: b * wt, w: wt })
    }
  }
  if (!bins.size || totalW <= 0) {
    return buildSemanticPaletteFromSwatches({ source: 'image', sourceLabel: '参考图提色' })
  }

  const cells: Array<{ lab: Oklab; C: number; w: number }> = []
  for (const b of bins.values()) {
    const lab = rgbToOklab(b.r / b.w, b.g / b.w, b.b / b.w)
    cells.push({ lab, C: Math.hypot(lab.a, lab.b), w: b.w / totalW })
  }

  // Hybrid k-means++ seeding in OKLab:
  // First 6 seeds by area * distance^2, last 4 seeds boosted by chroma^2.2 to hunt small eye/accent details!
  const k = Math.min(maxClusters, cells.length)
  const centers: Oklab[] = []
  let best0 = cells[0]
  for (const c of cells) if (c.w > best0.w) best0 = c
  centers.push({ ...best0.lab })

  const areaSeeds = Math.min(6, k)
  while (centers.length < k) {
    const accentPhase = centers.length >= areaSeeds
    let bestCell = cells[0]
    let bestScore = -1
    for (const c of cells) {
      let minD2 = Infinity
      for (const ctr of centers) {
        const d2 =
          (c.lab.L - ctr.L) * (c.lab.L - ctr.L) +
          (c.lab.a - ctr.a) * (c.lab.a - ctr.a) +
          (c.lab.b - ctr.b) * (c.lab.b - ctr.b)
        if (d2 < minD2) minD2 = d2
      }
      const score = accentPhase
        ? minD2 * Math.pow(c.C + 0.01, 2.3) * Math.pow(Math.max(c.w, 0.0004), 0.25)
        : minD2 * c.w
      if (score > bestScore) {
        bestScore = score
        bestCell = c
      }
    }
    centers.push({ ...bestCell.lab })
  }

  // 8 iterations of weighted OKLab k-means
  const assign = new Int32Array(cells.length)
  for (let iter = 0; iter < 8; iter++) {
    const sumL = new Float64Array(k)
    const sumA = new Float64Array(k)
    const sumB = new Float64Array(k)
    const sumW = new Float64Array(k)
    for (let i = 0; i < cells.length; i++) {
      const c = cells[i]
      let bestIdx = 0
      let bestD2 = Infinity
      for (let j = 0; j < k; j++) {
        const ctr = centers[j]
        const d2 =
          (c.lab.L - ctr.L) ** 2 + (c.lab.a - ctr.a) ** 2 + (c.lab.b - ctr.b) ** 2
        if (d2 < bestD2) {
          bestD2 = d2
          bestIdx = j
        }
      }
      assign[i] = bestIdx
      sumL[bestIdx] += c.lab.L * c.w
      sumA[bestIdx] += c.lab.a * c.w
      sumB[bestIdx] += c.lab.b * c.w
      sumW[bestIdx] += c.w
    }
    for (let j = 0; j < k; j++) {
      if (sumW[j] > 0) {
        centers[j] = {
          L: sumL[j] / sumW[j],
          a: sumA[j] / sumW[j],
          b: sumB[j] / sumW[j],
        }
      }
    }
  }

  const finalW = new Float64Array(k)
  for (let i = 0; i < cells.length; i++) finalW[assign[i]] += cells[i].w

  const clusters: ColorCluster[] = []
  for (let j = 0; j < k; j++) {
    if (finalW[j] <= 0.0003) continue
    const hex = oklabToHex(centers[j])
    clusters.push({
      hex,
      lab: centers[j],
      lch: oklabToOklch(centers[j]),
      weight: finalW[j],
      isSkin: isSkinToneHex(hex),
    })
  }

  return assignSemanticRoles(clusters, 'image', `立绘提色 · ${clusters.length}色`)
}

/** Build SemanticPalette from existing 02-project palette and/or live car decal layer colors. */
export function buildSemanticPaletteFromSwatches(opts: {
  source: SemanticPalette['source']
  sourceLabel: string
  projectRoles?: Partial<Record<'paint' | 'primary' | 'secondary' | 'accent' | 'text', string>>
  extraSwatches?: Array<{ hex: string; weight?: number }>
}): SemanticPalette {
  const clusters: ColorCluster[] = []
  const roleWeights: Record<string, number> = {
    paint: 0.34,
    primary: 0.30,
    secondary: 0.20,
    accent: 0.12,
    text: 0.04,
  }
  if (opts.projectRoles) {
    for (const [k, raw] of Object.entries(opts.projectRoles)) {
      if (!raw) continue
      const hex = normalizeHex(raw)
      const lab = hexToOklab(hex)
      clusters.push({
        hex,
        lab,
        lch: oklabToOklch(lab),
        weight: roleWeights[k] ?? 0.1,
        isSkin: isSkinToneHex(hex),
      })
    }
  }
  if (opts.extraSwatches) {
    for (let i = 0; i < opts.extraSwatches.length; i++) {
      const item = opts.extraSwatches[i]
      const hex = normalizeHex(item.hex)
      const lab = hexToOklab(hex)
      clusters.push({
        hex,
        lab,
        lch: oklabToOklch(lab),
        weight: item.weight ?? Math.max(0.02, 0.25 - i * 0.022),
        isSkin: isSkinToneHex(hex),
      })
    }
  }
  return assignSemanticRoles(clusters, opts.source, opts.sourceLabel, opts.projectRoles)
}

function isNativeDecalNode(node: Layer): boolean {
  const nw = (node as { native_word?: number }).native_word
  return typeof nw === 'number' && nw !== 0
}

function readLayerRgb(raw: unknown): [number, number, number] {
  if (typeof raw === 'string' && raw.trim().startsWith('#')) {
    return hexToRgb(raw)
  }
  if (Array.isArray(raw) && raw.length >= 3) {
    return [Number(raw[0]) || 0, Number(raw[1]) || 0, Number(raw[2]) || 0]
  }
  return [255, 255, 255]
}

/** Collect weighted decal layer colors across sections (skips masks & 0x8000 native brand logos). */
export function collectCarDecalColorWeights(
  layersBySection: Partial<Record<string, Layer[]>>,
): Array<{ hex: string; weight: number }> {
  const counts = new Map<string, number>()
  let total = 0
  const walk = (nodes: Layer[]) => {
    for (const n of nodes) {
      if (n.hidden) continue
      if (n.type === 'group') {
        if (Array.isArray(n.children)) walk(n.children)
        continue
      }
      if (n.is_mask || (n.alpha ?? 255) < 35) continue
      if (isNativeDecalNode(n)) continue
      const c = readLayerRgb(n.color)
      // Quantize mildly (step 8) so near-identical shading layers group cleanly
      const qr = Math.min(255, Math.round(c[0] / 8) * 8)
      const qg = Math.min(255, Math.round(c[1] / 8) * 8)
      const qb = Math.min(255, Math.round(c[2] / 8) * 8)
      const hex = rgbToHex(qr, qg, qb)
      const areaProxy = clamp(Math.abs(n.sx ?? 1) * Math.abs(n.sy ?? 1), 0.15, 6.0)
      counts.set(hex, (counts.get(hex) || 0) + areaProxy)
      total += areaProxy
    }
  }
  for (const list of Object.values(layersBySection)) {
    if (Array.isArray(list)) walk(list)
  }
  if (total <= 0) return []
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 24)
    .map(([hex, w]) => ({ hex, weight: w / total }))
}

function makePaintSlot(
  presetId: string,
  hex: string,
  opts?: { secondaryHex?: string | null; mode?: PaintSlot['mode'] },
): PaintSlot {
  const preset = resolveFinishPreset(presetId)
  return {
    mode: opts?.mode ?? 'custom',
    hex: normalizeHex(hex),
    secondary_hex: preset.twoTone ? normalizeHex(opts?.secondaryHex || preset.defaultSecondaryHex || hex) : null,
    finish: preset.id,
    finish_code: preset.finishCode ?? null,
    metallic: preset.metallic,
    roughness: preset.roughness,
    clearcoat: preset.clearcoat,
    flake_intensity: preset.flakeIntensity,
  }
}

/**
 * Compute a non-muddy two-tone pair (Base + Highlight Flop).
 * Keeps hue separation in the luminous analogous sweet spot (24°..72°) instead of 160°..180° mud.
 */
function computeTwoTonePair(
  baseSeedHex: string,
  highlightSeedHex: string,
  darkBase = false,
): { base: string; highlight: string } {
  const bLch = hexToOklch(baseSeedHex)
  const hLch = hexToOklch(highlightSeedHex)

  const base = oklchToHex({
    L: darkBase ? clamp(bLch.L, 0.16, 0.28) : clamp(bLch.L * 0.78, 0.24, 0.46),
    C: darkBase ? clamp(Math.max(bLch.C, 0.035), 0.03, 0.12) : clamp(Math.max(bLch.C, 0.09), 0.08, 0.22),
    h: bLch.h,
  })

  const diff = hueDistanceDeg(bLch.h, hLch.h)
  let targetHue = hLch.h
  if (hLch.C < 0.04 || diff < 18) {
    targetHue = (bLch.h + 38) % 360
  } else if (diff > 118) {
    // Pull complementary highlight toward a luminous jewel-analogous angle to prevent grey mid-band
    const dir = (((hLch.h - bLch.h) % 360) + 360) % 360 <= 180 ? 1 : -1
    targetHue = (bLch.h + dir * 56 + 360) % 360
  }
  const highlight = oklchToHex({
    L: clamp(Math.max(hLch.L, 0.64), 0.60, 0.82),
    C: clamp(Math.max(hLch.C, 0.14), 0.12, 0.25),
    h: targetHue,
  })
  return { base, highlight }
}

/** Pick tasteful automotive rim finish by palette temperature (never loud neon by default). */
function computeRimSlot(warmth: SemanticPalette['warmth'], tone: 'bright' | 'dark' | 'metal'): PaintSlot {
  if (tone === 'dark') {
    if (warmth === 'warm') return makePaintSlot('semigloss', '#3B342E') // dark warm bronze-charcoal
    return makePaintSlot('semigloss', '#252A33') // satin gunmetal obsidian
  }
  if (tone === 'metal') {
    if (warmth === 'warm') return makePaintSlot('metallic', '#B59B70') // champagne gold
    return makePaintSlot('aluminum_polished', '#BFC8D6') // ice machined silver
  }
  if (warmth === 'warm') return makePaintSlot('metallic', '#C8BA9E') // light champagne silver
  return makePaintSlot('aluminum_polished', '#CDD4DF') // crisp bright alloy
}

/** Generate 5 distinct full-car smart paint recipes from a SemanticPalette. */
export function generateSmartPaintRecipes(palette: SemanticPalette): SmartPaintRecipe[] {
  const { cleanLight, anchorDark, heroPrimary, supportSecondary, popAccent } = palette.roles
  const w = palette.warmth

  const liquidPair = computeTwoTonePair(heroPrimary.hex, supportSecondary.hex, false)
  const nightPair = computeTwoTonePair(anchorDark.hex, popAccent.hex, true)
  const carbonSlot = makePaintSlot('carbon_polished', '#181B20')
  const heroDeepHex = oklchToHex({
    L: clamp(hexToOklch(heroPrimary.hex).L * 0.74, 0.22, 0.50),
    C: clamp(hexToOklch(heroPrimary.hex).C * 0.95, 0.05, 0.22),
    h: hexToOklch(heroPrimary.hex).h,
  })

  const cleanRims = computeRimSlot(w, 'bright')
  const metalRims = computeRimSlot(w, 'metal')
  const darkRims = computeRimSlot(w, 'dark')

  return [
    {
      id: 'clean_itasha',
      name: '清透痛车',
      tag: '最显立绘',
      summary: '高净度珠光浅底不吃立绘细节，碳纤机盖压重心，瞳色点睛卡钳与后视镜。',
      previewDots: [cleanLight.hex, '#181B20', cleanRims.hex, popAccent.hex],
      body: makePaintSlot('gloss', cleanLight.hex),
      hood: carbonSlot,
      wing: carbonSlot,
      mirror: makePaintSlot('gloss', popAccent.hex),
      rims: cleanRims,
      brakes: makePaintSlot('gloss', popAccent.hex),
      windowTintHex: '#10141C',
      windowTintOpacity: 0.72,
      vinylGloss: -0.22,
    },
    {
      id: 'liquid_twotone',
      name: '液态双色',
      tag: '丝绸翻色',
      summary: '双色抛光科学配对（邻近色相防发灰），曲面泛角色高光，微哑光贴纸拉出质感反差。',
      previewDots: [liquidPair.base, liquidPair.highlight, metalRims.hex, popAccent.hex],
      body: makePaintSlot('two_tone_polished', liquidPair.base, { secondaryHex: liquidPair.highlight }),
      hood: { ...makePaintSlot('two_tone_polished', liquidPair.base, { secondaryHex: liquidPair.highlight }), mode: 'inherit_body' },
      wing: carbonSlot,
      mirror: makePaintSlot('two_tone_polished', liquidPair.base, { secondaryHex: liquidPair.highlight }),
      rims: metalRims,
      brakes: makePaintSlot('gloss', popAccent.hex),
      windowTintHex: '#0F131B',
      windowTintOpacity: 0.76,
      vinylGloss: -0.36,
    },
    {
      id: 'night_track',
      name: '暗夜赛道',
      tag: '哑漆亮贴',
      summary: '压阵深色双色哑光 + 抛光碳纤套件 + 荧光点睛卡钳，贴纸自动切亮光做浮雕反光。',
      previewDots: [nightPair.base, nightPair.highlight, darkRims.hex, popAccent.hex],
      body: makePaintSlot('two_tone_matte', nightPair.base, { secondaryHex: nightPair.highlight }),
      hood: carbonSlot,
      wing: carbonSlot,
      mirror: makePaintSlot('gloss', popAccent.hex),
      rims: darkRims,
      brakes: makePaintSlot('gloss', popAccent.hex),
      windowTintHex: '#090B10',
      windowTintOpacity: 0.84,
      vinylGloss: 0.65,
    },
    {
      id: 'metallic_hero',
      name: '官痛金属',
      tag: '主题高光',
      summary: '角色主色金属车漆 + 同色系压深机盖 + 按色温自动匹配香槟/冰银轮毂。',
      previewDots: [heroPrimary.hex, heroDeepHex, metalRims.hex, popAccent.hex],
      body: makePaintSlot('metallic', heroPrimary.hex),
      hood: makePaintSlot('metallic', heroDeepHex),
      wing: carbonSlot,
      mirror: makePaintSlot('metallic', heroDeepHex),
      rims: metalRims,
      brakes: makePaintSlot('gloss', popAccent.hex),
      windowTintHex: '#101319',
      windowTintOpacity: 0.74,
      vinylGloss: -0.15,
    },
    {
      id: 'street_split',
      name: '街车撞色',
      tag: '主辅分色',
      summary: '主色车身 + 辅色引擎盖/尾翼/后视镜做明快撞色节奏，适合海报与机能拉花。',
      previewDots: [heroPrimary.hex, supportSecondary.hex, darkRims.hex, popAccent.hex],
      body: makePaintSlot('gloss', heroPrimary.hex),
      hood: makePaintSlot('semigloss', supportSecondary.hex),
      wing: makePaintSlot('gloss', supportSecondary.hex),
      mirror: makePaintSlot('gloss', supportSecondary.hex),
      rims: darkRims,
      brakes: makePaintSlot('gloss', popAccent.hex),
      windowTintHex: '#11141B',
      windowTintOpacity: 0.7,
      vinylGloss: 0.0,
    },
  ]
}

export function applySmartPaintRecipe(
  current: LiveryPaintState,
  recipe: SmartPaintRecipe,
): LiveryPaintState {
  let next: LiveryPaintState = {
    ...current,
    body: { ...recipe.body },
    hood: { ...recipe.hood },
    wing: { ...recipe.wing },
    mirror: { ...recipe.mirror },
    rims: { ...recipe.rims },
    brakes: { ...recipe.brakes },
    window_tint: {
      ...current.window_tint,
      hex: recipe.windowTintHex,
      opacity: recipe.windowTintOpacity,
    },
    vinyl_finish: {
      ...current.vinyl_finish,
      gloss: recipe.vinylGloss,
      roughness: vinylGlossToRoughness(recipe.vinylGloss),
    },
  }
  let adv = current.advanced_groups
  const zones: CorePaintZone[] = ['body', 'hood', 'wing', 'mirror', 'rims', 'brakes']
  for (const z of zones) {
    const slot = next[z]
    if (slot) adv = syncZoneAdvancedGroups(adv, z, slot)
  }
  return { ...next, advanced_groups: adv }
}

const WINDOW_TINT_HASH = fnv1a64Hex('WindowTint')
const RIMS_LIP_HASH = fnv1a64Hex('RimsLip')
const TRIM_ACCENT_HASHES = new Set<string>([fnv1a64Hex('Trim1'), fnv1a64Hex('Trim2')])

/** One-click batch action for cars with many advanced_groups (aero carbonization or accent trim). */
export function applyAdvancedGroupsQuickStyle(
  current: LiveryPaintState,
  kind: 'aero_carbon' | 'trim_accent',
  accentHex: string,
): { next: LiveryPaintState; touched: number } {
  if (!current.advanced_groups) return { next: current, touched: 0 }
  const updated: Record<string, PaintSlot> = { ...current.advanced_groups }
  const nextTop: Partial<Pick<LiveryPaintState, 'hood' | 'wing' | 'mirror'>> = {}
  const carbon = makePaintSlot('carbon_polished', '#181B20')
  const accent = makePaintSlot('gloss', accentHex)
  let touched = 0

  const applyToHash = (hash: string, zone: CorePaintZone | undefined, style: PaintSlot) => {
    updated[hash] = { ...style }
    if (zone === 'hood' || zone === 'wing' || zone === 'mirror') {
      nextTop[zone] = { ...style }
    }
    touched++
  }

  for (const [hash] of Object.entries(current.advanced_groups)) {
    const key = hash.toLowerCase()
    const zone = ZONE_HASH_TO_ZONE[key]
    if (zone === 'body' || zone === 'brakes' || key === WINDOW_TINT_HASH) continue

    if (kind === 'aero_carbon') {
      if (zone === 'rims') continue
      // Match hood/wing + non-core exterior hashes (exclude mirror and trim accents on primary pass)
      const isAero =
        zone === 'hood' ||
        zone === 'wing' ||
        (!zone && !TRIM_ACCENT_HASHES.has(key))
      if (isAero) {
        applyToHash(hash, zone, carbon)
      }
    } else {
      // Match mirror / Trim1 / Trim2 / RimsLip explicitly; exclude all other Rims* hashes
      if (zone === 'rims' && key !== RIMS_LIP_HASH) continue
      const isTrim =
        zone === 'mirror' ||
        TRIM_ACCENT_HASHES.has(key) ||
        key === RIMS_LIP_HASH
      if (isTrim) {
        applyToHash(hash, zone, accent)
      }
    }
  }

  if (touched === 0) {
    // Fallback: only style safe non-core secondary groups; strictly exclude Body*, WindowTint, Brakes, Rims*
    for (const [hash] of Object.entries(current.advanced_groups)) {
      const key = hash.toLowerCase()
      const zone = ZONE_HASH_TO_ZONE[key]
      if (zone === 'body' || zone === 'brakes' || zone === 'rims' || key === WINDOW_TINT_HASH) continue
      applyToHash(hash, zone, kind === 'aero_carbon' ? carbon : accent)
      if (kind === 'trim_accent' && touched >= 3) break
    }
  }

  return { next: { ...current, ...nextTop, advanced_groups: updated }, touched }
}

/** Diagnose whether body paint is perceptually too close to dominant decals (risk of melting). */
export function diagnoseMeltRisk(
  bodyHex: string,
  carColorWeights: Array<{ hex: string; weight: number }>,
): MeltRiskDiagnosis | null {
  if (!carColorWeights.length) return null
  const top = carColorWeights.slice(0, 5)
  let minDE = Infinity
  let closest = top[0].hex
  for (const item of top) {
    if (item.weight < 0.06) continue
    const dE = oklabDeltaE(bodyHex, item.hex)
    if (dE < minDE) {
      minDE = dE
      closest = item.hex
    }
  }
  if (!Number.isFinite(minDE)) return null
  const bLch = hexToOklch(bodyHex)
  const darkerFixHex = oklchToHex({
    L: clamp(bLch.L - 0.24, 0.14, 0.72),
    C: clamp(bLch.C * 0.9, 0.01, 0.22),
    h: bLch.h,
  })
  const lighterFixHex = oklchToHex({
    L: clamp(bLch.L + 0.24, 0.35, 0.95),
    C: clamp(bLch.C * 0.55, 0.008, 0.15),
    h: bLch.h,
  })
  return {
    atRisk: minDE < 0.115,
    closestDecalHex: closest,
    deltaE: minDE,
    darkerFixHex,
    lighterFixHex,
  }
}

/**
 * Smartly recolor a layer or group tree using the semantic palette.
 * Maps original colors by perceptual lightness + chroma roles while preserving subtle shading
 * depth, skipping masks (`is_mask`) and native manufacturer brand logos (`native_word`).
 */
export function recolorLayerNodeByPalette(node: Layer, palette: SemanticPalette): { node: Layer; changed: number } {
  const leafColors: Array<{ lab: Oklab; lch: Oklch }> = []
  const scan = (n: Layer) => {
    if (n.type === 'group') {
      if (Array.isArray(n.children)) n.children.forEach(scan)
      return
    }
    if (n.is_mask || isNativeDecalNode(n)) return
    const c = readLayerRgb(n.color)
    const lab = rgbToOklab(c[0], c[1], c[2])
    leafColors.push({ lab, lch: oklabToOklch(lab) })
  }
  scan(node)
  if (!leafColors.length) return { node, changed: 0 }

  // Single leaf: directly cycle to heroPrimary -> supportSecondary -> popAccent -> readableText
  if (leafColors.length === 1 && node.type !== 'group') {
    const curRgb = readLayerRgb(node.color)
    const curHex = rgbToHex(curRgb[0], curRgb[1], curRgb[2])
    const cycle = [
      palette.roles.heroPrimary.hex,
      palette.roles.supportSecondary.hex,
      palette.roles.popAccent.hex,
      palette.roles.cleanLight.hex,
      palette.roles.anchorDark.hex,
    ]
    const curIdx = cycle.findIndex((h) => oklabDeltaE(h, curHex) < 0.05)
    const nextHex = cycle[(curIdx + 1) % cycle.length]
    const [r, g, b] = hexToRgb(nextHex)
    return { node: { ...node, color: [r, g, b] }, changed: 1 }
  }

  // Multi-layer group: rank lightness & chroma distribution across the group
  const sortedL = leafColors.map((x) => x.lch.L).sort((a, b) => a - b)
  const p25L = sortedL[Math.floor(sortedL.length * 0.25)]
  const p75L = sortedL[Math.floor(sortedL.length * 0.75)]
  const maxC = Math.max(...leafColors.map((x) => x.lch.C), 0.04)

  const targetAnchor = hexToOklch(palette.roles.anchorDark.hex)
  const targetHero = hexToOklch(palette.roles.heroPrimary.hex)
  const targetSupport = hexToOklch(palette.roles.supportSecondary.hex)
  const targetPop = hexToOklch(palette.roles.popAccent.hex)
  const targetLight = hexToOklch(palette.roles.cleanLight.hex)

  let changed = 0
  const mapNode = (n: Layer): Layer => {
    if (n.type === 'group') {
      return {
        ...n,
        children: Array.isArray(n.children) ? n.children.map(mapNode) : [],
      }
    }
    if (n.is_mask || isNativeDecalNode(n)) return n
    const c = readLayerRgb(n.color)
    const lch = oklabToOklch(rgbToOklab(c[0], c[1], c[2]))

    let chosen: Oklch
    if (lch.C >= Math.max(0.11, maxC * 0.76) && lch.L >= 0.38) {
      // Highest-chroma stripes / highlights -> Pop Accent
      chosen = targetPop
    } else if (lch.L >= Math.max(0.84, p75L + 0.05) && lch.C < 0.06) {
      // Crisp bright accents / white text -> Clean Light
      chosen = targetLight
    } else if (lch.L <= Math.min(0.24, p25L)) {
      // Darkest anchor shapes -> Anchor Dark
      chosen = targetAnchor
    } else if (lch.L <= (p25L + p75L) * 0.5) {
      chosen = targetHero
    } else {
      chosen = targetSupport
    }

    // Preserve mild intra-role lightness variation so layered decals retain depth
    const jitter = clamp((lch.L - 0.5) * 0.14, -0.06, 0.06)
    const mappedHex = oklchToHex({
      L: clamp(chosen.L + jitter, 0.08, 0.97),
      C: chosen.C,
      h: chosen.h,
    })
    const [r, g, b] = hexToRgb(mappedHex)
    changed++
    return { ...n, color: [r, g, b] }
  }

  return { node: mapNode(node), changed }
}
