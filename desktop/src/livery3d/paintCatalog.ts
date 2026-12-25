/**
 * FH6 multi-part car paint data model, HSB <-> RGB conversion, and official finish catalog.
 * Matches backend/livery_documents.py Phase 2 schema and FH6 _fmnext/usercustomizable materials.
 */

export type PaintZone =
  | 'body'
  | 'hood'
  | 'wing'
  | 'mirror'
  | 'rims'
  | 'brakes'
  | 'window_tint'
  | 'none'

export type CorePaintZone = 'body' | 'hood' | 'wing' | 'mirror' | 'rims' | 'brakes'

export type PaintSlotMode = 'inherit_body' | 'stock' | 'manufacturer' | 'custom'

export type PaintPatternKind =
  | 'solid'
  | 'metallic'
  | 'two_tone'
  | 'flake'
  | 'prisma'
  | 'carbon'
  | 'kevlar'
  | 'brushed'
  | 'chrome'
  | 'camo'
  | 'wood'

export type PaintCategory = 'normal' | 'two_tone' | 'metal' | 'carbon' | 'pattern'

export type PaintFinishSource = 'builtin' | 'remote' | 'learned'

export type QualityTier = 'fast' | 'balanced' | 'sharp'

export const QUALITY_ATLAS_SIZE: Record<QualityTier, number> = {
  fast: 1024,
  balanced: 2048,
  sharp: 4096,
}

export interface HsbColor {
  /** Hue in [0, 1] matching FH6 fine-tune slider */
  h: number
  /** Saturation in [0, 1] */
  s: number
  /** Brightness / Value in [0, 1] */
  b: number
}

export interface PaintSlot {
  mode: PaintSlotMode
  manufacturer_color_index?: number | null
  hex: string
  secondary_hex?: string | null
  finish: string
  finish_code?: number | null
  metallic: number
  roughness: number
  clearcoat: number
  flake_intensity?: number
}

export interface WindowTintState {
  hex: string
  opacity: number
  finish_code?: number | null
}

export interface VinylFinishState {
  /** FH6 native vinyl finish slider in [-1.0 (matte), +1.0 (gloss)], 0.0 = factory satin */
  gloss: number
  roughness: number
  metallic: number
}

export interface LiveryPaintState {
  body: PaintSlot
  hood?: PaintSlot
  wing?: PaintSlot
  mirror?: PaintSlot
  rims?: PaintSlot
  brakes?: PaintSlot
  window_tint: WindowTintState
  vinyl_finish: VinylFinishState
  advanced_groups?: Record<string, PaintSlot>
  raw_stripes?: Array<Record<string, unknown>>
}

export interface PaintFinishPreset {
  id: string
  label: string
  category: PaintCategory
  materialName: string
  finishCode?: number
  twoTone: boolean
  tintable: boolean
  pattern: PaintPatternKind
  metallic: number
  roughness: number
  clearcoat: number
  clearcoatRoughness: number
  flopPower: number
  flakeIntensity: number
  flakeScale: number
  defaultHex: string
  defaultSecondaryHex?: string
  source?: PaintFinishSource
  userNamed?: boolean
  sampleCar?: string
  sampleLivery?: string
  sampleHex?: string
  sampleSecondaryHex?: string | null
  firstSeenAt?: string
  lastSeenAt?: string
  seenCount?: number
}

export interface RemotePaintFinishEntry {
  code: number
  id: string
  label: string
  category: PaintCategory
  materialName?: string
  twoTone?: boolean
  tintable?: boolean
  pattern?: PaintPatternKind
  metallic?: number
  roughness?: number
  clearcoat?: number
  clearcoatRoughness?: number
  flopPower?: number
  flakeIntensity?: number
  flakeScale?: number
  defaultHex?: string
  defaultSecondaryHex?: string | null
}

export interface LearnedPaintFinishEntry extends Partial<RemotePaintFinishEntry> {
  code: number
  label?: string
  category?: PaintCategory
  sampleHex?: string
  sampleSecondaryHex?: string | null
  sampleCar?: string
  sampleLivery?: string
  firstSeenAt?: string
  lastSeenAt?: string
  seenCount?: number
  userNamed?: boolean
}

export interface PaintFinishDictionaryMeta {
  source?: string
  updated_at?: string | null
  fetched_at?: number | null
  remote_count: number
  learned_count: number
  remote_url: string
  error?: string | null
}

export const PAINT_ZONE_LABELS: Record<CorePaintZone, string> = {
  body: '车身主漆',
  hood: '引擎盖',
  wing: '尾翼',
  mirror: '后视镜',
  rims: '轮毂',
  brakes: '刹车卡钳',
}

export const PAINT_CATEGORY_LABELS: Record<PaintCategory, string> = {
  normal: '常规车漆',
  two_tone: '双色 / 变色',
  metal: '金属质感',
  carbon: '碳纤 / 凯夫拉',
  pattern: '特殊纹路',
}

/**
 * Baseline physical parameters calibrated against FH6 _fmnext/usercustomizable/*.materialbin.
 * Can be enriched at runtime by GET /livery-library/paint-catalog.
 */
export const BUILTIN_FINISH_PRESETS: PaintFinishPreset[] = [
  // Normal
  {
    id: 'gloss',
    label: '普通亮光',
    category: 'normal',
    materialName: 'normalpaint',
    finishCode: 1,
    twoTone: false,
    tintable: true,
    pattern: 'solid',
    metallic: 0.06,
    roughness: 0.16,
    clearcoat: 1.0,
    clearcoatRoughness: 0.04,
    flopPower: 0,
    flakeIntensity: 0,
    flakeScale: 1,
    defaultHex: '#E8EAEE',
  },
  {
    id: 'semigloss',
    label: '半光漆',
    category: 'normal',
    materialName: 'normalpaintsemigloss',
    finishCode: 2,
    twoTone: false,
    tintable: true,
    pattern: 'solid',
    metallic: 0.04,
    roughness: 0.36,
    clearcoat: 0.38,
    clearcoatRoughness: 0.24,
    flopPower: 0,
    flakeIntensity: 0,
    flakeScale: 1,
    defaultHex: '#D4D8DF',
  },
  {
    id: 'matte',
    label: '哑光漆',
    category: 'normal',
    materialName: 'normalpaintmatte',
    finishCode: 7,
    twoTone: false,
    tintable: true,
    pattern: 'solid',
    metallic: 0.02,
    roughness: 0.72,
    clearcoat: 0.0,
    clearcoatRoughness: 0.6,
    flopPower: 0,
    flakeIntensity: 0,
    flakeScale: 1,
    defaultHex: '#2C313A',
  },
  {
    id: 'metallic',
    label: '金属漆',
    category: 'normal',
    materialName: 'metallicpaint',
    finishCode: 16,
    twoTone: false,
    tintable: true,
    pattern: 'metallic',
    metallic: 0.62,
    roughness: 0.24,
    clearcoat: 1.0,
    clearcoatRoughness: 0.05,
    flopPower: 1.8,
    flakeIntensity: 0.28,
    flakeScale: 110,
    defaultHex: '#335B8A',
  },
  {
    id: 'metallic_high_flake',
    label: '高颗粒金属',
    category: 'normal',
    materialName: 'metallicpainthighflake',
    twoTone: false,
    tintable: true,
    pattern: 'flake',
    metallic: 0.72,
    roughness: 0.22,
    clearcoat: 1.0,
    clearcoatRoughness: 0.04,
    flopPower: 2.1,
    flakeIntensity: 0.55,
    flakeScale: 85,
    defaultHex: '#9A2232',
  },
  {
    id: 'candy',
    label: '糖果漆',
    category: 'normal',
    materialName: 'candypaint',
    twoTone: true,
    tintable: true,
    pattern: 'two_tone',
    metallic: 0.78,
    roughness: 0.14,
    clearcoat: 1.0,
    clearcoatRoughness: 0.02,
    flopPower: 2.4,
    flakeIntensity: 0.24,
    flakeScale: 130,
    defaultHex: '#B60D28',
    defaultSecondaryHex: '#FF4E36',
  },

  // Two-tone / Color-shift
  {
    id: 'two_tone_polished',
    label: '双色抛光',
    category: 'two_tone',
    materialName: 'twotonepolished',
    finishCode: 51,
    twoTone: true,
    tintable: true,
    pattern: 'two_tone',
    metallic: 0.68,
    roughness: 0.16,
    clearcoat: 1.0,
    clearcoatRoughness: 0.04,
    flopPower: 2.2,
    flakeIntensity: 0.22,
    flakeScale: 120,
    defaultHex: '#183C8A',
    defaultSecondaryHex: '#3FE4D8',
  },
  {
    id: 'two_tone_semigloss',
    label: '双色半光',
    category: 'two_tone',
    materialName: 'twotonesemigloss',
    finishCode: 50,
    twoTone: true,
    tintable: true,
    pattern: 'two_tone',
    metallic: 0.62,
    roughness: 0.34,
    clearcoat: 0.42,
    clearcoatRoughness: 0.22,
    flopPower: 2.1,
    flakeIntensity: 0.16,
    flakeScale: 120,
    defaultHex: '#35226D',
    defaultSecondaryHex: '#D85EA8',
  },
  {
    id: 'two_tone_matte',
    label: '双色哑光',
    category: 'two_tone',
    materialName: 'twotonematte',
    finishCode: 52,
    twoTone: true,
    tintable: true,
    pattern: 'two_tone',
    metallic: 0.46,
    roughness: 0.66,
    clearcoat: 0.0,
    clearcoatRoughness: 0.55,
    flopPower: 2.0,
    flakeIntensity: 0.1,
    flakeScale: 120,
    defaultHex: '#1D3E4A',
    defaultSecondaryHex: '#59C79B',
  },
  {
    id: 'metal_flake',
    label: '金属片双色',
    category: 'two_tone',
    materialName: 'metalflakelarge',
    finishCode: 70,
    twoTone: true,
    tintable: true,
    pattern: 'flake',
    metallic: 0.78,
    roughness: 0.2,
    clearcoat: 1.0,
    clearcoatRoughness: 0.03,
    flopPower: 2.0,
    flakeIntensity: 0.78,
    flakeScale: 68,
    defaultHex: '#103556',
    defaultSecondaryHex: '#FFB636',
  },
  {
    id: 'prisma_black',
    label: '黑底棱镜变色',
    category: 'two_tone',
    materialName: 'prismacolor_black',
    twoTone: true,
    tintable: true,
    pattern: 'prisma',
    metallic: 0.85,
    roughness: 0.16,
    clearcoat: 1.0,
    clearcoatRoughness: 0.03,
    flopPower: 2.6,
    flakeIntensity: 0.45,
    flakeScale: 95,
    defaultHex: '#12151C',
    defaultSecondaryHex: '#6F5BFF',
  },
  {
    id: 'prisma_white',
    label: '白底棱镜变色',
    category: 'two_tone',
    materialName: 'prismacolor_white',
    twoTone: true,
    tintable: true,
    pattern: 'prisma',
    metallic: 0.55,
    roughness: 0.16,
    clearcoat: 1.0,
    clearcoatRoughness: 0.03,
    flopPower: 2.5,
    flakeIntensity: 0.42,
    flakeScale: 95,
    defaultHex: '#EDF1F7',
    defaultSecondaryHex: '#6EE7F9',
  },

  // Metals
  {
    id: 'chrome',
    label: '抛光镀铬',
    category: 'metal',
    materialName: 'chromiumpolished',
    twoTone: false,
    tintable: true,
    pattern: 'chrome',
    metallic: 1.0,
    roughness: 0.04,
    clearcoat: 0.4,
    clearcoatRoughness: 0.02,
    flopPower: 0,
    flakeIntensity: 0,
    flakeScale: 1,
    defaultHex: '#E6EBF2',
  },
  {
    id: 'gold',
    label: '抛光镀金',
    category: 'metal',
    materialName: 'goldpolished',
    twoTone: false,
    tintable: false,
    pattern: 'chrome',
    metallic: 1.0,
    roughness: 0.08,
    clearcoat: 0.35,
    clearcoatRoughness: 0.03,
    flopPower: 0,
    flakeIntensity: 0,
    flakeScale: 1,
    defaultHex: '#E8BD56',
  },
  {
    id: 'aluminum_polished',
    label: '抛光铝',
    category: 'metal',
    materialName: 'aluminumpolished',
    finishCode: 17,
    twoTone: false,
    tintable: true,
    pattern: 'chrome',
    metallic: 0.96,
    roughness: 0.14,
    clearcoat: 0.2,
    clearcoatRoughness: 0.08,
    flopPower: 0,
    flakeIntensity: 0,
    flakeScale: 1,
    defaultHex: '#C7CDD6',
  },
  {
    id: 'aluminum_brushed',
    label: '拉丝铝',
    category: 'metal',
    materialName: 'aluminumbrushed',
    twoTone: false,
    tintable: true,
    pattern: 'brushed',
    metallic: 0.94,
    roughness: 0.34,
    clearcoat: 0.08,
    clearcoatRoughness: 0.2,
    flopPower: 0,
    flakeIntensity: 0.08,
    flakeScale: 160,
    defaultHex: '#B6BDC7',
  },
  {
    id: 'brass',
    label: '黄铜',
    category: 'metal',
    materialName: 'brasspolished',
    twoTone: false,
    tintable: false,
    pattern: 'chrome',
    metallic: 0.96,
    roughness: 0.16,
    clearcoat: 0.15,
    clearcoatRoughness: 0.08,
    flopPower: 0,
    flakeIntensity: 0,
    flakeScale: 1,
    defaultHex: '#C9A24E',
  },
  {
    id: 'copper',
    label: '紫铜',
    category: 'metal',
    materialName: 'copperpolished',
    twoTone: false,
    tintable: false,
    pattern: 'chrome',
    metallic: 0.96,
    roughness: 0.15,
    clearcoat: 0.15,
    clearcoatRoughness: 0.08,
    flopPower: 0,
    flakeIntensity: 0,
    flakeScale: 1,
    defaultHex: '#C8724B',
  },
  {
    id: 'steel_brushed',
    label: '拉丝钢',
    category: 'metal',
    materialName: 'steelbrushed',
    twoTone: false,
    tintable: true,
    pattern: 'brushed',
    metallic: 0.92,
    roughness: 0.38,
    clearcoat: 0.05,
    clearcoatRoughness: 0.25,
    flopPower: 0,
    flakeIntensity: 0.08,
    flakeScale: 180,
    defaultHex: '#8E96A0',
  },

  // Carbon / Kevlar
  {
    id: 'carbon_polished',
    label: '抛光碳纤维',
    category: 'carbon',
    materialName: 'carbonfiberpolished',
    finishCode: 69,
    twoTone: false,
    tintable: true,
    pattern: 'carbon',
    metallic: 0.35,
    roughness: 0.26,
    clearcoat: 1.0,
    clearcoatRoughness: 0.04,
    flopPower: 0,
    flakeIntensity: 0,
    flakeScale: 140,
    defaultHex: '#181B20',
  },
  {
    id: 'carbon_matte',
    label: '哑光碳纤维',
    category: 'carbon',
    materialName: 'carbonfibermatte',
    finishCode: 6,
    twoTone: false,
    tintable: true,
    pattern: 'carbon',
    metallic: 0.28,
    roughness: 0.56,
    clearcoat: 0.14,
    clearcoatRoughness: 0.42,
    flopPower: 0,
    flakeIntensity: 0,
    flakeScale: 150,
    defaultHex: '#3A3E45',
  },
  {
    id: 'kevlar_polished',
    label: '抛光凯夫拉',
    category: 'carbon',
    materialName: 'carbonkevlarsquareweavepolished',
    twoTone: false,
    tintable: true,
    pattern: 'kevlar',
    metallic: 0.32,
    roughness: 0.28,
    clearcoat: 1.0,
    clearcoatRoughness: 0.05,
    flopPower: 0,
    flakeIntensity: 0,
    flakeScale: 130,
    defaultHex: '#5E4E24',
  },

  // Patterns
  {
    id: 'camo_polished',
    label: '抛光迷彩',
    category: 'pattern',
    materialName: 'camodigitalwoodlandpolished',
    twoTone: true,
    tintable: true,
    pattern: 'camo',
    metallic: 0.14,
    roughness: 0.22,
    clearcoat: 0.9,
    clearcoatRoughness: 0.06,
    flopPower: 0,
    flakeIntensity: 0,
    flakeScale: 18,
    defaultHex: '#46543F',
    defaultSecondaryHex: '#252B22',
  },
  {
    id: 'wood_satin',
    label: '缎面木纹',
    category: 'pattern',
    materialName: 'woodmediumsatin',
    twoTone: false,
    tintable: true,
    pattern: 'wood',
    metallic: 0.04,
    roughness: 0.42,
    clearcoat: 0.35,
    clearcoatRoughness: 0.25,
    flopPower: 0,
    flakeIntensity: 0,
    flakeScale: 24,
    defaultHex: '#6F4428',
  },
]

const builtinPresetById = new Map<string, PaintFinishPreset>(
  BUILTIN_FINISH_PRESETS.map((p) => [p.id, p]),
)
const builtinPresetByMaterial = new Map<string, PaintFinishPreset>(
  BUILTIN_FINISH_PRESETS.map((p) => [p.materialName.toLowerCase(), p]),
)
const builtinPresetByCode = new Map<number, PaintFinishPreset>(
  BUILTIN_FINISH_PRESETS.filter((p) => typeof p.finishCode === 'number').map((p) => [
    p.finishCode!,
    p,
  ]),
)

const VALID_PAINT_CATEGORIES = new Set<PaintCategory>([
  'normal',
  'two_tone',
  'metal',
  'carbon',
  'pattern',
])
const VALID_PAINT_PATTERNS = new Set<PaintPatternKind>([
  'solid',
  'metallic',
  'two_tone',
  'flake',
  'prisma',
  'carbon',
  'kevlar',
  'brushed',
  'chrome',
  'camo',
  'wood',
])
const SAFE_FINISH_ID_RE = /^[a-zA-Z][a-zA-Z0-9_-]{0,31}$/
const SAFE_HEX_RE = /^#[0-9a-fA-F]{6}$/

let dynamicRemotePresets: PaintFinishPreset[] = []
let dynamicLearnedPresets: PaintFinishPreset[] = []
let dynamicRemoteCodeSet = new Set<number>()
let mergedFinishPresets: PaintFinishPreset[] = [...BUILTIN_FINISH_PRESETS]
let presetById = new Map<string, PaintFinishPreset>(builtinPresetById)
let presetByMaterial = new Map<string, PaintFinishPreset>(builtinPresetByMaterial)
let presetByCode = new Map<number, PaintFinishPreset>(builtinPresetByCode)

function clampNumber(value: unknown, lo: number, hi: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.max(lo, Math.min(hi, value))
}

function safeHex(value: unknown, fallback?: string): string | undefined {
  if (typeof value === 'string' && SAFE_HEX_RE.test(value.trim())) {
    return value.trim().toUpperCase()
  }
  return fallback
}

function defaultPatternForCategory(category: PaintCategory, twoTone: boolean): PaintPatternKind {
  if (twoTone || category === 'two_tone') return 'two_tone'
  if (category === 'metal') return 'metallic'
  if (category === 'carbon') return 'carbon'
  if (category === 'pattern') return 'camo'
  return 'solid'
}

function normalizeDynamicFinishPreset(
  raw: RemotePaintFinishEntry | LearnedPaintFinishEntry | null | undefined,
  source: 'remote' | 'learned',
): PaintFinishPreset | null {
  if (!raw || typeof raw !== 'object') return null
  const code = raw.code
  if (typeof code !== 'number' || !Number.isInteger(code) || code < 1 || code > 4294967295) {
    return null
  }
  const rawLabel = typeof raw.label === 'string' ? raw.label.trim() : ''
  const label = rawLabel || (source === 'learned' ? `未知新车漆 #${code}` : '')
  if (!label) return null

  const rawId = typeof raw.id === 'string' ? raw.id.trim() : ''
  const id = SAFE_FINISH_ID_RE.test(rawId) ? rawId : `${source}_${code}`
  const category: PaintCategory =
    typeof raw.category === 'string' && VALID_PAINT_CATEGORIES.has(raw.category as PaintCategory)
      ? (raw.category as PaintCategory)
      : 'normal'

  const learnedRaw = raw as LearnedPaintFinishEntry
  const sampleHex = safeHex(learnedRaw.sampleHex)
  const sampleSecondaryHex = safeHex(learnedRaw.sampleSecondaryHex) ?? null
  const defaultHex = safeHex(raw.defaultHex, sampleHex ?? '#E8EAEE') ?? '#E8EAEE'
  const defaultSecondaryHex = safeHex(raw.defaultSecondaryHex, sampleSecondaryHex ?? undefined)
  const twoTone =
    typeof raw.twoTone === 'boolean' ? raw.twoTone : Boolean(defaultSecondaryHex || category === 'two_tone')
  const tintable = typeof raw.tintable === 'boolean' ? raw.tintable : true
  const pattern: PaintPatternKind =
    typeof raw.pattern === 'string' && VALID_PAINT_PATTERNS.has(raw.pattern as PaintPatternKind)
      ? (raw.pattern as PaintPatternKind)
      : defaultPatternForCategory(category, twoTone)

  const materialName =
    typeof raw.materialName === 'string' && raw.materialName.trim()
      ? raw.materialName.trim()
      : `${source}_finish_${code}`

  const preset: PaintFinishPreset = {
    id,
    label,
    category,
    materialName,
    finishCode: code,
    twoTone,
    tintable,
    pattern,
    metallic: clampNumber(raw.metallic, 0, 1, category === 'metal' ? 0.92 : twoTone ? 0.62 : 0.12),
    roughness: clampNumber(raw.roughness, 0, 1, category === 'carbon' ? 0.3 : 0.22),
    clearcoat: clampNumber(raw.clearcoat, 0, 1, category === 'metal' ? 0.3 : 0.9),
    clearcoatRoughness: clampNumber(raw.clearcoatRoughness, 0, 1, 0.06),
    flopPower: clampNumber(raw.flopPower, 0, 8, twoTone ? 2.1 : 0),
    flakeIntensity: clampNumber(raw.flakeIntensity, 0, 1, 0),
    flakeScale: clampNumber(raw.flakeScale, 0.1, 512, 1),
    defaultHex,
    ...(defaultSecondaryHex ? { defaultSecondaryHex } : {}),
    source,
  }

  if (source === 'learned') {
    preset.userNamed = Boolean(learnedRaw.userNamed)
    if (typeof learnedRaw.sampleCar === 'string' && learnedRaw.sampleCar.trim()) {
      preset.sampleCar = learnedRaw.sampleCar.trim()
    }
    if (typeof learnedRaw.sampleLivery === 'string' && learnedRaw.sampleLivery.trim()) {
      preset.sampleLivery = learnedRaw.sampleLivery.trim()
    }
    if (sampleHex) preset.sampleHex = sampleHex
    if (sampleSecondaryHex !== null) preset.sampleSecondaryHex = sampleSecondaryHex
    if (typeof learnedRaw.firstSeenAt === 'string') preset.firstSeenAt = learnedRaw.firstSeenAt
    if (typeof learnedRaw.lastSeenAt === 'string') preset.lastSeenAt = learnedRaw.lastSeenAt
    if (typeof learnedRaw.seenCount === 'number' && Number.isFinite(learnedRaw.seenCount)) {
      preset.seenCount = Math.max(1, Math.round(learnedRaw.seenCount))
    }
  }
  return preset
}

/**
 * Merge runtime remote hot-reload finishes and locally learned finishes on top of
 * immutable BUILTIN_FINISH_PRESETS without mutating the builtin array.
 */
export function mergeDynamicFinishPresets(
  remoteFinishes?: RemotePaintFinishEntry[] | null,
  learnedFinishes?: LearnedPaintFinishEntry[] | null,
): PaintFinishPreset[] {
  const nextById = new Map<string, PaintFinishPreset>(builtinPresetById)
  const nextByMaterial = new Map<string, PaintFinishPreset>(builtinPresetByMaterial)
  const nextByCode = new Map<number, PaintFinishPreset>(builtinPresetByCode)
  const nextMerged: PaintFinishPreset[] = [...BUILTIN_FINISH_PRESETS]

  const remoteByCode = new Map<number, PaintFinishPreset>()
  for (const item of remoteFinishes || []) {
    const preset = normalizeDynamicFinishPreset(item, 'remote')
    if (preset && typeof preset.finishCode === 'number') {
      remoteByCode.set(preset.finishCode, preset)
    }
  }
  const nextRemoteList = Array.from(remoteByCode.values()).sort(
    (a, b) => (a.finishCode ?? 0) - (b.finishCode ?? 0),
  )

  const ensureNonConflictingId = (
    preset: PaintFinishPreset,
    source: 'remote' | 'learned',
    code: number,
  ): PaintFinishPreset => {
    const existing = nextById.get(preset.id)
    if (!existing || existing.finishCode === code) {
      return preset
    }
    let fallbackId = `${source}_${code}`
    const fallbackExisting = nextById.get(fallbackId)
    if (fallbackExisting && fallbackExisting.finishCode !== code) {
      let suffix = 2
      while (nextById.has(`${fallbackId}_${suffix}`)) {
        suffix += 1
      }
      fallbackId = `${fallbackId}_${suffix}`
    }
    return { ...preset, id: fallbackId }
  }

  const resolvedRemoteList: PaintFinishPreset[] = []

  for (const rawPreset of nextRemoteList) {
    const code = rawPreset.finishCode!
    if (builtinPresetByCode.has(code)) continue

    // Hot-fill a codeless builtin preset when the remote dictionary matches its id.
    const builtinTarget = builtinPresetById.get(rawPreset.id)
    if (builtinTarget && builtinTarget.finishCode == null) {
      const currentTarget = nextById.get(builtinTarget.id)
      if (currentTarget && currentTarget.finishCode == null) {
        const enriched: PaintFinishPreset = { ...builtinTarget, finishCode: code }
        const idx = nextMerged.findIndex((p) => p.id === builtinTarget.id)
        if (idx >= 0) {
          nextMerged[idx] = enriched
        }
        nextById.set(enriched.id, enriched)
        nextByCode.set(code, enriched)
        nextByMaterial.set(enriched.materialName.toLowerCase(), enriched)
        resolvedRemoteList.push(enriched)
        continue
      }
    }

    const preset = ensureNonConflictingId(rawPreset, 'remote', code)
    if (!nextById.has(preset.id)) {
      nextMerged.push(preset)
      nextById.set(preset.id, preset)
    } else {
      const idx = nextMerged.findIndex((p) => p.id === preset.id)
      if (idx >= 0 && !builtinPresetById.has(preset.id)) {
        nextMerged[idx] = preset
        nextById.set(preset.id, preset)
      }
    }
    nextByCode.set(code, preset)
    const matKey = preset.materialName.toLowerCase()
    if (!builtinPresetByMaterial.has(matKey)) {
      nextByMaterial.set(matKey, preset)
    }
    resolvedRemoteList.push(preset)
  }

  const learnedByCode = new Map<number, PaintFinishPreset>()
  for (const item of learnedFinishes || []) {
    const preset = normalizeDynamicFinishPreset(item, 'learned')
    if (preset && typeof preset.finishCode === 'number') {
      learnedByCode.set(preset.finishCode, preset)
    }
  }
  const nextLearnedList = Array.from(learnedByCode.values()).sort(
    (a, b) => (a.finishCode ?? 0) - (b.finishCode ?? 0),
  )
  const resolvedLearnedList: PaintFinishPreset[] = []

  for (const rawPreset of nextLearnedList) {
    const code = rawPreset.finishCode!
    // Builtin coded presets (and remote-enriched codeless builtins) cannot be overwritten by learned entries.
    if (builtinPresetByCode.has(code)) {
      resolvedLearnedList.push(rawPreset)
      continue
    }
    const existingCodeOwner = nextByCode.get(code)
    if (existingCodeOwner && builtinPresetById.has(existingCodeOwner.id)) {
      resolvedLearnedList.push(rawPreset)
      continue
    }
    const isRemoteCode = remoteByCode.has(code)
    if (isRemoteCode && !rawPreset.userNamed) {
      resolvedLearnedList.push(rawPreset)
      continue
    }

    const existingIdx = nextMerged.findIndex(
      (p) => p.finishCode === code && !builtinPresetById.has(p.id),
    )
    if (existingIdx >= 0) {
      const prev = nextMerged[existingIdx]
      if (!builtinPresetById.has(prev.id)) {
        nextById.delete(prev.id)
      }
      const prevMatKey = prev.materialName.toLowerCase()
      if (!builtinPresetByMaterial.has(prevMatKey) && nextByMaterial.get(prevMatKey) === prev) {
        nextByMaterial.delete(prevMatKey)
      }
    }

    const preset = ensureNonConflictingId(rawPreset, 'learned', code)
    if (existingIdx >= 0) {
      nextMerged[existingIdx] = preset
    } else {
      nextMerged.push(preset)
    }
    if (!builtinPresetById.has(preset.id)) {
      nextById.set(preset.id, preset)
    }
    const matKey = preset.materialName.toLowerCase()
    if (!builtinPresetByMaterial.has(matKey)) {
      nextByMaterial.set(matKey, preset)
    }
    nextByCode.set(code, preset)
    resolvedLearnedList.push(preset)
  }

  dynamicRemotePresets = resolvedRemoteList
  dynamicLearnedPresets = resolvedLearnedList
  dynamicRemoteCodeSet = new Set<number>(remoteByCode.keys())
  mergedFinishPresets = nextMerged
  presetById = nextById
  presetByMaterial = nextByMaterial
  presetByCode = nextByCode
  return [...mergedFinishPresets]
}

export function getAllFinishPresets(): PaintFinishPreset[] {
  return [...mergedFinishPresets]
}

export function getRemoteFinishPresets(): PaintFinishPreset[] {
  return [...dynamicRemotePresets]
}

export function getLearnedFinishPresets(): PaintFinishPreset[] {
  return dynamicLearnedPresets.filter((p) => {
    const code = p.finishCode
    if (typeof code !== 'number') return false
    if (!p.userNamed && (builtinPresetByCode.has(code) || dynamicRemoteCodeSet.has(code))) {
      return false
    }
    return true
  })
}

export function getUnknownFinishCodes(): number[] {
  const codes: number[] = []
  for (const preset of dynamicLearnedPresets) {
    const code = preset.finishCode
    if (
      typeof code === 'number' &&
      !preset.userNamed &&
      !builtinPresetByCode.has(code) &&
      !dynamicRemoteCodeSet.has(code)
    ) {
      codes.push(code)
    }
  }
  return codes.sort((a, b) => a - b)
}

export function finishCodeToPreset(finishCode?: number | null): PaintFinishPreset | undefined {
  if (typeof finishCode !== 'number' || !Number.isFinite(finishCode)) return undefined
  return presetByCode.get(finishCode)
}

export function findFinishPreset(
  finish?: string | null,
  finishCode?: number | null,
): PaintFinishPreset | undefined {
  const key = (finish || '').toLowerCase().trim()
  // Decoded C_livery slots carry backend default finish='gloss' alongside an authoritative FH6 finish_code
  // (e.g. 6 = matte carbon fiber, 7 = matte, 16 = metallic, 50/51/52 = two-tone, or dynamic remote/learned codes).
  if (typeof finishCode === 'number' && finishCode > 1 && (!key || key === 'gloss' || key === 'normalpaint')) {
    const byCode = presetByCode.get(finishCode)
    if (byCode) return byCode
  }
  if (key) {
    const direct = presetById.get(key) || presetByMaterial.get(key)
    if (direct) return direct
    if (typeof finishCode === 'number') {
      const byCode = presetByCode.get(finishCode)
      if (byCode) return byCode
    }
    if (key.includes('carbon')) return key.includes('matte') ? presetById.get('carbon_matte') : presetById.get('carbon_polished')
    if (key.includes('kevlar')) return presetById.get('kevlar_polished')
    if (key.includes('chrome') || key.includes('chromium')) return presetById.get('chrome')
    if (key.includes('two') || key.includes('pearl')) return key.includes('matte') ? presetById.get('two_tone_matte') : presetById.get('two_tone_polished')
    if (key.includes('flake')) return presetById.get('metal_flake')
    if (key.includes('prisma')) return key.includes('white') ? presetById.get('prisma_white') : presetById.get('prisma_black')
    if (key.includes('brushed')) return presetById.get('aluminum_brushed')
    if (key.includes('matte')) return presetById.get('matte')
    if (key.includes('satin') || key.includes('semi')) return presetById.get('semigloss')
    if (key.includes('metal')) return presetById.get('metallic')
  }
  if (typeof finishCode === 'number') {
    const byCode = presetByCode.get(finishCode)
    if (byCode) return byCode
  }
  return undefined
}

export function resolveFinishPreset(
  finish?: string | null,
  finishCode?: number | null,
): PaintFinishPreset {
  return findFinishPreset(finish, finishCode) ?? BUILTIN_FINISH_PRESETS[0]
}

export function defaultPaintState(): LiveryPaintState {
  return {
    body: {
      mode: 'custom',
      hex: '#E8EAEE',
      secondary_hex: null,
      finish: 'gloss',
      finish_code: 1,
      metallic: 0.06,
      roughness: 0.16,
      clearcoat: 1.0,
      flake_intensity: 0,
    },
    hood: {
      mode: 'inherit_body',
      hex: '#E8EAEE',
      secondary_hex: null,
      finish: 'gloss',
      metallic: 0.06,
      roughness: 0.16,
      clearcoat: 1.0,
      flake_intensity: 0,
    },
    wing: {
      mode: 'inherit_body',
      hex: '#E8EAEE',
      secondary_hex: null,
      finish: 'gloss',
      metallic: 0.06,
      roughness: 0.16,
      clearcoat: 1.0,
      flake_intensity: 0,
    },
    mirror: {
      mode: 'inherit_body',
      hex: '#E8EAEE',
      secondary_hex: null,
      finish: 'gloss',
      metallic: 0.06,
      roughness: 0.16,
      clearcoat: 1.0,
      flake_intensity: 0,
    },
    rims: {
      mode: 'stock',
      hex: '#B8C0CA',
      secondary_hex: null,
      finish: 'aluminum_polished',
      metallic: 0.94,
      roughness: 0.18,
      clearcoat: 0.25,
      flake_intensity: 0,
    },
    brakes: {
      mode: 'stock',
      hex: '#C42026',
      secondary_hex: null,
      finish: 'gloss',
      metallic: 0.35,
      roughness: 0.24,
      clearcoat: 0.85,
      flake_intensity: 0,
    },
    window_tint: {
      hex: '#10141A',
      opacity: 0.52,
      finish_code: 0,
    },
    vinyl_finish: {
      gloss: 0.0,
      roughness: 0.28,
      metallic: 0.0,
    },
    advanced_groups: {},
    raw_stripes: [],
  }
}

export function normalizePaintState(raw?: Partial<LiveryPaintState> | null): LiveryPaintState {
  const base = defaultPaintState()
  if (!raw) return base
  const body: PaintSlot = {
    ...base.body,
    ...(raw.body || {}),
    mode: raw.body?.mode || 'custom',
  }
  const mergeSlot = (zone: Exclude<CorePaintZone, 'body'>): PaintSlot => {
    const src = raw[zone]
    return src ? { ...base[zone]!, ...src } : { ...base[zone]! }
  }
  const vfRaw = raw.vinyl_finish
  const gloss =
    typeof vfRaw?.gloss === 'number' && Number.isFinite(vfRaw.gloss)
      ? Math.max(-1, Math.min(1, vfRaw.gloss))
      : typeof vfRaw?.roughness === 'number'
        ? Math.max(-1, Math.min(1, 1 - vfRaw.roughness * 2))
        : 0
  return {
    body,
    hood: mergeSlot('hood'),
    wing: mergeSlot('wing'),
    mirror: mergeSlot('mirror'),
    rims: mergeSlot('rims'),
    brakes: mergeSlot('brakes'),
    window_tint: { ...base.window_tint, ...(raw.window_tint || {}) },
    vinyl_finish: {
      gloss,
      roughness: vfRaw?.roughness ?? vinylGlossToRoughness(gloss),
      metallic: vfRaw?.metallic ?? 0,
    },
    advanced_groups: raw.advanced_groups ? { ...raw.advanced_groups } : {},
    raw_stripes: Array.isArray(raw.raw_stripes) ? raw.raw_stripes : [],
  }
}

export function fnv1a64Hex(name: string): string {
  let value = 0xcbf29ce484222325n
  for (let i = 0; i < name.length; i++) {
    value ^= BigInt(name.charCodeAt(i) & 0xff)
    value = (value * 0x100000001b3n) & 0xffffffffffffffffn
  }
  return value.toString(16).padStart(16, '0')
}

const ZONE_MATERIAL_NAMES: Record<CorePaintZone, string[]> = {
  body: ['Body', ...Array.from({ length: 10 }, (_, i) => `Body${i}`)],
  hood: ['Hood'],
  mirror: ['Mirror'],
  wing: [
    'Wing',
    ...['', 'p_', 'u_'].flatMap((prefix) =>
      ['WingPlane', 'WingStruts', 'WingEndPlates'].map((part) => prefix + part),
    ),
  ],
  brakes: ['Brakes'],
  rims: [
    'Rims',
    ...Array.from({ length: 6 }, (_, i) => `Rims${i}`),
    'RimsInner',
    'RimsLip',
    'Wheel1',
    'Wheel2',
    ...['Front', 'Rear'].flatMap((axle) =>
      ['', '0', '1', '2', '3', '4', '5'].map((suffix) => `Rims_${axle}${suffix}`),
    ),
  ],
}

export const ZONE_HASH_TO_ZONE: Record<string, CorePaintZone> = (() => {
  const out: Record<string, CorePaintZone> = {}
  for (const [zone, names] of Object.entries(ZONE_MATERIAL_NAMES) as [CorePaintZone, string[]][]) {
    for (const name of names) out[fnv1a64Hex(name)] = zone
  }
  return out
})()

const HASH_FRIENDLY_LABELS: Record<string, string> = (() => {
  const out: Record<string, string> = {}
  out[fnv1a64Hex('Body')] = '车身主组'
  for (let i = 0; i < 10; i++) out[fnv1a64Hex(`Body${i}`)] = `车身涂装组 ${i + 1}`
  out[fnv1a64Hex('Hood')] = '引擎盖'
  out[fnv1a64Hex('Mirror')] = '后视镜'
  out[fnv1a64Hex('Wing')] = '尾翼主组'
  for (const [prefix, pLbl] of [['', ''], ['p_', '改件'], ['u_', '升级']] as const) {
    out[fnv1a64Hex(prefix + 'WingPlane')] = `${pLbl}尾翼翼面`
    out[fnv1a64Hex(prefix + 'WingStruts')] = `${pLbl}尾翼支架`
    out[fnv1a64Hex(prefix + 'WingEndPlates')] = `${pLbl}尾翼端板`
  }
  out[fnv1a64Hex('Brakes')] = '刹车卡钳'
  out[fnv1a64Hex('WindowTint')] = '车窗贴膜'
  out[fnv1a64Hex('Rims')] = '轮毂主组'
  for (let i = 0; i <= 5; i++) out[fnv1a64Hex(`Rims${i}`)] = `轮毂涂装组 ${i + 1}`
  out[fnv1a64Hex('RimsInner')] = '轮毂内桶'
  out[fnv1a64Hex('RimsLip')] = '轮毂外唇'
  out[fnv1a64Hex('Wheel1')] = '轮毂配色组 1'
  out[fnv1a64Hex('Wheel2')] = '轮毂配色组 2'
  for (const [axle, aLbl] of [['Front', '前轮毂'], ['Rear', '后轮毂']] as const) {
    out[fnv1a64Hex(`Rims_${axle}`)] = `${aLbl}主组`
    for (let i = 0; i <= 5; i++) out[fnv1a64Hex(`Rims_${axle}${i}`)] = `${aLbl}涂装组 ${i + 1}`
  }
  out[fnv1a64Hex('Trim1')] = '车身饰条 1'
  out[fnv1a64Hex('Trim2')] = '车身饰条 2'
  return out
})()

export function describePaintHash(hash: string): string {
  const key = hash.toLowerCase()
  return HASH_FRIENDLY_LABELS[key] || `特殊部位 ${key.slice(0, 6)}`
}

/**
 * Keep decoded C_livery `advanced_groups` hashes in sync when the user edits a high-level paint zone,
 * while preserving unrelated hashes (Trim1/2, Stripes, untouched multi-color rims, etc.).
 */
export function syncZoneAdvancedGroups(
  advancedGroups: Record<string, PaintSlot> | undefined,
  zone: CorePaintZone,
  nextSlot: PaintSlot,
): Record<string, PaintSlot> {
  if (!advancedGroups) return {}
  let changed = false
  const next: Record<string, PaintSlot> = { ...advancedGroups }
  for (const key of Object.keys(next)) {
    if (ZONE_HASH_TO_ZONE[key.toLowerCase()] === zone) {
      next[key] = { ...next[key], ...nextSlot }
      changed = true
    }
  }
  return changed ? next : advancedGroups
}

function resolveStockSpecialSlot(slot: PaintSlot): PaintSlot | null {
  // Non-tintable special finishes in FH6 (e.g. bare carbon fiber finish_code=6) decode with base=0 -> mode='stock'.
  if (typeof slot.finish_code === 'number' && slot.finish_code > 1) {
    const preset = presetByCode.get(slot.finish_code)
    if (preset && (preset.pattern === 'carbon' || preset.pattern === 'kevlar' || preset.pattern === 'brushed' || preset.pattern === 'chrome')) {
      return {
        ...slot,
        mode: 'custom',
        hex: preset.defaultHex,
        finish: preset.id,
        metallic: preset.metallic,
        roughness: preset.roughness,
        clearcoat: preset.clearcoat,
      }
    }
  }
  return null
}

/**
 * Resolve effective PaintSlot for a given mesh zone + optional 16-char carbin material hash.
 */
export function resolveEffectivePaintSlot(
  state: LiveryPaintState,
  zone: PaintZone,
  paintHash?: string | null,
): PaintSlot | null {
  if (zone === 'window_tint') return null
  if (paintHash && state.advanced_groups) {
    const override = state.advanced_groups[paintHash.toLowerCase()] || state.advanced_groups[paintHash]
    if (override) {
      if (override.mode === 'custom') return override
      if (override.mode === 'stock' || override.mode === 'manufacturer') {
        return resolveStockSpecialSlot(override)
      }
    }
  }
  if (zone === 'none') return null
  if (zone === 'body') {
    if (state.body.mode === 'stock' || state.body.mode === 'manufacturer') {
      return resolveStockSpecialSlot(state.body)
    }
    return state.body
  }
  const slot = state[zone]
  if (!slot || slot.mode === 'inherit_body') {
    if (state.body.mode === 'stock' || state.body.mode === 'manufacturer') {
      return resolveStockSpecialSlot(state.body)
    }
    return state.body
  }
  if (slot.mode === 'stock' || slot.mode === 'manufacturer') {
    return resolveStockSpecialSlot(slot)
  }
  return slot
}

/** Convert FH6 vinyl gloss [-1 matte .. +1 gloss] to physically plausible PBR roughness. */
export function vinylGlossToRoughness(gloss: number): number {
  const g = Math.max(-1, Math.min(1, gloss))
  // -1 -> 0.86 (dead matte vinyl), 0 -> 0.34 (semi-gloss), +1 -> 0.06 (wet gloss vinyl)
  return g <= 0 ? 0.34 - g * 0.52 : 0.34 - g * 0.28
}

export function vinylGlossToClearcoat(gloss: number): number {
  const g = Math.max(-1, Math.min(1, gloss))
  // -1 -> 0.0, 0 -> 0.32, +1 -> 1.0
  return g <= 0 ? Math.max(0, 0.32 * (1 + g)) : 0.32 + g * 0.68
}

export function hexToHsb(hex: string): HsbColor {
  const clean = hex.replace('#', '').trim()
  const v = clean.length === 6 ? parseInt(clean, 16) : 0xe8eaee
  const r = ((v >> 16) & 255) / 255
  const g = ((v >> 8) & 255) / 255
  const b = (v & 255) / 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const d = max - min
  let h = 0
  if (d > 1e-6) {
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6
    else if (max === g) h = ((b - r) / d + 2) / 6
    else h = ((r - g) / d + 4) / 6
  }
  const s = max > 1e-6 ? d / max : 0
  return { h, s, b: max }
}

export function hsbToHex(hsb: HsbColor): string {
  const h = ((hsb.h % 1) + 1) % 1
  const s = Math.max(0, Math.min(1, hsb.s))
  const v = Math.max(0, Math.min(1, hsb.b))
  const i = Math.floor(h * 6)
  const f = h * 6 - i
  const p = v * (1 - s)
  const q = v * (1 - f * s)
  const t = v * (1 - (1 - f) * s)
  let r = v, g = t, b = p
  switch (i % 6) {
    case 0: r = v; g = t; b = p; break
    case 1: r = q; g = v; b = p; break
    case 2: r = p; g = v; b = t; break
    case 3: r = p; g = q; b = v; break
    case 4: r = t; g = p; b = v; break
    case 5: r = v; g = p; b = q; break
  }
  const byte = (n: number) => Math.max(0, Math.min(255, Math.round(n * 255))).toString(16).padStart(2, '0')
  return `#${byte(r)}${byte(g)}${byte(b)}`.toUpperCase()
}
