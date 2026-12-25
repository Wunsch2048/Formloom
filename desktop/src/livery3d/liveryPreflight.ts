/**
 * Pure TypeScript pre-writeback "Factory Preflight" (出厂体检) analyzer and one-click fixer.
 *
 * Scans all 11 FH6 livery sections without side effects or DOM dependencies:
 * - Hidden waste layers (`hidden === true`)
 * - Zero-alpha non-mask waste layers (`alpha <= 0 && !is_mask`)
 * - Zero-scale degenerate non-mask waste layers (`|sx| < 1e-4 || |sy| < 1e-4`)
 * - Mirrored native text layers (880 FH6 font glyph IDs with negative cumulative matrix determinant)
 * - Native per-section layer limit warnings (3,000 for Left/Right/Top, 1,000 for other 8 sections)
 */
import type { Layer } from '../editorModel'
import type { SectionId } from './liveryAtlasBaker'
import { NATIVE_FONTS } from './nativeFontsData'

export type PreflightIssueKind =
  | 'hidden_layers'
  | 'zero_alpha_layers'
  | 'zero_scale_layers'
  | 'mirrored_text'
  | 'section_over_native_limit'
  | 'unloaded_sections'

export type PreflightSeverity = 'info' | 'warning' | 'error'

export const SECTION_ORDER: readonly SectionId[] = [
  'Left',
  'Right',
  'Top',
  'Front',
  'Back',
  'Wing',
  'Glass_Left',
  'Glass_Right',
  'Glass_Front',
  'Glass_Back',
  'Glass_Top',
] as const

export const SECTION_LABELS: Record<SectionId, string> = {
  Left: '左车身',
  Right: '右车身',
  Top: '车顶',
  Front: '车头',
  Back: '车尾',
  Wing: '尾翼',
  Glass_Left: '左车窗',
  Glass_Right: '右车窗',
  Glass_Front: '前风挡',
  Glass_Back: '后风挡',
  Glass_Top: '玻璃车顶',
}

export const SECTION_NATIVE_LIMITS: Record<SectionId, number> = {
  Left: 3000,
  Right: 3000,
  Top: 3000,
  Front: 1000,
  Back: 1000,
  Wing: 1000,
  Glass_Left: 1000,
  Glass_Right: 1000,
  Glass_Front: 1000,
  Glass_Back: 1000,
  Glass_Top: 1000,
}

export const SECTION_ULTRA_LIMIT = 30000

const ZERO_SCALE_EPS = 1e-4
const NEGATIVE_DET_EPS = -1e-10

type Affine2D = readonly [number, number, number, number, number, number]
const IDENTITY_AFFINE: Affine2D = [1, 0, 0, 1, 0, 0]

// Build full 880-glyph FH6 native text ID set (11 font families × upper/lower banks × 40 glyphs)
// plus reverse glyph-to-character map for human-readable previews.
const _nativeTextGlyphIds = new Set<number>()
const _nativeGlyphChars = new Map<number, string>()

for (const glyphMap of Object.values(NATIVE_FONTS.families)) {
  const banks = new Set<number>()
  for (const [ch, id] of Object.entries(glyphMap)) {
    if (typeof id === 'number' && Number.isFinite(id)) {
      _nativeTextGlyphIds.add(id)
      if (!_nativeGlyphChars.has(id)) _nativeGlyphChars.set(id, ch)
      banks.add(Math.floor(id / 100) * 100)
    }
  }
  for (const bank of banks) {
    for (let offset = 1; offset <= 40; offset++) {
      _nativeTextGlyphIds.add(bank + offset)
    }
  }
}

export const NATIVE_TEXT_GLYPH_IDS: ReadonlySet<number> = _nativeTextGlyphIds

export function isNativeTextGlyphId(type: unknown, nativeWord?: unknown): boolean {
  if (nativeWord) return false
  return typeof type === 'number' && _nativeTextGlyphIds.has(type)
}

export interface MirroredTextHit {
  section: SectionId
  sectionLabel: string
  groupName: string
  path: number[]
  glyphCount: number
  previewText: string
}

export interface SectionLimitWarning {
  section: SectionId
  sectionLabel: string
  layerCount: number
  visibleLayerCount: number
  nativeLimit: number
  ultraLimit: number
  overNative: boolean
  overUltra: boolean
}

export interface PreflightIssue {
  kind: PreflightIssueKind
  severity: PreflightSeverity
  title: string
  detail: string
  count: number
  sections: SectionId[]
  fixable: boolean
}

export interface UnloadedSectionInfo {
  section: SectionId
  layerCount: number
  reason?: string
}

export interface UnloadedSectionSummary {
  section: SectionId
  sectionLabel: string
  layerCount: number
  reason?: string
}

export interface PreflightReport {
  ok: boolean
  hasErrors: boolean
  hasWarnings: boolean
  totalLayers: number
  visibleLayers: number
  hiddenLayers: number
  zeroAlphaLayers: number
  zeroScaleLayers: number
  wasteLayers: number
  wasteBySection: Record<string, number>
  mirroredTextCount: number
  mirroredTextHits: MirroredTextHit[]
  overNativeSections: SectionLimitWarning[]
  unloadedSections: UnloadedSectionSummary[]
  issues: PreflightIssue[]
  maxMode: boolean
}

export interface CleanWasteResult {
  sections: Record<string, Layer[]>
  removedCount: number
  removedBySection: Record<string, number>
}

export interface FixMirroredTextResult {
  sections: Record<string, Layer[]>
  fixedCount: number
  fixedGlyphCount: number
  fixedBySection: Record<string, number>
}

function isGroupNode(node: Layer | null | undefined): boolean {
  return Boolean(node && node.type === 'group' && Array.isArray(node.children))
}

function nodeLocalAffine(node: Layer): Affine2D {
  const rotDeg = Number(node.rot ?? 0)
  const rad = Number.isFinite(rotDeg) ? (rotDeg * Math.PI) / 180 : 0
  const c = Math.cos(rad)
  const s = Math.sin(rad)
  const sx = Number(node.sx ?? 1)
  const sy = isGroupNode(node) ? Number(node.sy ?? sx) : Number(node.sy ?? 1)
  const skew = isGroupNode(node) ? 0 : Number(node.skew ?? 0)
  const x = Number(node.x ?? 0)
  const y = Number(node.y ?? 0)
  return [
    sx * c,
    sx * s,
    sy * (c * skew - s),
    sy * (s * skew + c),
    x,
    y,
  ]
}

function mulAffine(p: Affine2D, l: Affine2D): Affine2D {
  return [
    p[0] * l[0] + p[2] * l[1],
    p[1] * l[0] + p[3] * l[1],
    p[0] * l[2] + p[2] * l[3],
    p[1] * l[2] + p[3] * l[3],
    p[0] * l[4] + p[2] * l[5] + p[4],
    p[1] * l[4] + p[3] * l[5] + p[5],
  ]
}

function applyAffine(m: Affine2D, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]
}

function affineDet(m: Affine2D): number {
  return m[0] * m[3] - m[1] * m[2]
}

function isScaleDegenerate(sxRaw: unknown, syRaw: unknown): boolean {
  const sx = Number(sxRaw ?? 1)
  const sy = Number(syRaw ?? 1)
  return !Number.isFinite(sx) || !Number.isFinite(sy) || Math.abs(sx) < ZERO_SCALE_EPS || Math.abs(sy) < ZERO_SCALE_EPS
}

function isLeafZeroAlpha(node: Layer): boolean {
  if (node.is_mask) return false
  const alpha = Number(node.alpha ?? 255)
  return !Number.isFinite(alpha) || alpha <= 0
}

function sectionLabelOf(section: string): string {
  return SECTION_LABELS[section as SectionId] || section
}

function nativeLimitOf(section: string): number {
  return SECTION_NATIVE_LIMITS[section as SectionId] ?? 1000
}

function orderedSectionKeys(sections: Record<string, Layer[]>): string[] {
  const keys = Object.keys(sections || {})
  const known = SECTION_ORDER.filter((s) => keys.includes(s))
  const extra = keys.filter((k) => !(SECTION_ORDER as readonly string[]).includes(k))
  return [...known, ...extra]
}

interface PureMirroredTextInspection {
  isPureMirroredText: boolean
  glyphCount: number
  previewText: string
}

/**
 * Check if a group contains ONLY visible non-mask native text glyphs that ALL have
 * negative cumulative determinant (det < 0). Such a group can be reported as a single
 * mirrored text entry and flipped cleanly in-place as a whole unit.
 */
function inspectPureMirroredTextGroup(
  group: Layer,
  groupCumulativePose: Affine2D,
  ancestorZeroScale: boolean,
): PureMirroredTextInspection {
  let glyphCount = 0
  let hasNonTextOrUprightVisibleLeaf = false
  const chars: string[] = []

  const walk = (nodes: Layer[], parentPose: Affine2D, parentZero: boolean): void => {
    for (const child of nodes) {
      if (!child || child.hidden === true) continue
      const pose = mulAffine(parentPose, nodeLocalAffine(child))
      if (isGroupNode(child)) {
        const gSx = Number(child.sx ?? 1)
        const gSy = Number(child.sy ?? gSx)
        const gZero = parentZero || isScaleDegenerate(gSx, gSy)
        walk(child.children, pose, gZero)
        if (hasNonTextOrUprightVisibleLeaf) return
        continue
      }
      if (child.is_mask) {
        hasNonTextOrUprightVisibleLeaf = true
        return
      }
      if (isLeafZeroAlpha(child)) continue
      if (parentZero || isScaleDegenerate(child.sx ?? 1, child.sy ?? 1)) continue
      const det = affineDet(pose)
      if (!isNativeTextGlyphId(child.type, child.native_word) || !(det < NEGATIVE_DET_EPS)) {
        hasNonTextOrUprightVisibleLeaf = true
        return
      }
      glyphCount += 1
      if (chars.length < 24) {
        chars.push(_nativeGlyphChars.get(child.type as number) ?? '?')
      }
    }
  }

  walk(group.children, groupCumulativePose, ancestorZeroScale)
  return {
    isPureMirroredText: !hasNonTextOrUprightVisibleLeaf && glyphCount > 0,
    glyphCount,
    previewText: chars.join(''),
  }
}

export function analyzeLiveryPreflight(
  sections: Record<string, Layer[]>,
  opts?: { maxMode?: boolean; unloadedSections?: UnloadedSectionInfo[] },
): PreflightReport {
  const maxMode = Boolean(opts?.maxMode)
  let totalLayers = 0
  let visibleLayers = 0
  let hiddenLayers = 0
  let zeroAlphaLayers = 0
  let zeroScaleLayers = 0
  let mirroredTextCount = 0

  const hiddenSections = new Set<SectionId>()
  const zeroAlphaSections = new Set<SectionId>()
  const zeroScaleSections = new Set<SectionId>()
  const mirroredTextSections = new Set<SectionId>()
  const wasteBySection: Record<string, number> = {}
  const mirroredTextHits: MirroredTextHit[] = []
  const overNativeSections: SectionLimitWarning[] = []
  const unloadedSections: UnloadedSectionSummary[] = []

  const sectionKeys = orderedSectionKeys(sections)
  const loadedSectionSet = new Set<string>(sectionKeys)

  for (const sectionKey of sectionKeys) {
    const layers = Array.isArray(sections?.[sectionKey]) ? sections[sectionKey] : []
    const secId = sectionKey as SectionId
    const secLabel = sectionLabelOf(sectionKey)

    let secTotal = 0
    let secVisible = 0
    let secWaste = 0

    // Pass 1: Leaf counts & mutually-exclusive waste classification (hidden > zero_alpha > zero_scale)
    const scanWaste = (nodes: Layer[], ancestorHidden: boolean, ancestorZeroScale: boolean): void => {
      for (const node of nodes) {
        if (!node) continue
        const effectiveHidden = ancestorHidden || node.hidden === true
        if (isGroupNode(node)) {
          const gSx = Number(node.sx ?? 1)
          const gSy = Number(node.sy ?? gSx)
          const gZero = ancestorZeroScale || isScaleDegenerate(gSx, gSy)
          scanWaste(node.children, effectiveHidden, gZero)
          continue
        }
        secTotal += 1
        totalLayers += 1
        if (effectiveHidden) {
          hiddenLayers += 1
          secWaste += 1
          hiddenSections.add(secId)
          continue
        }
        secVisible += 1
        visibleLayers += 1
        if (node.is_mask) {
          continue
        }
        if (isLeafZeroAlpha(node)) {
          zeroAlphaLayers += 1
          secWaste += 1
          zeroAlphaSections.add(secId)
          continue
        }
        if (ancestorZeroScale || isScaleDegenerate(node.sx ?? 1, node.sy ?? 1)) {
          zeroScaleLayers += 1
          secWaste += 1
          zeroScaleSections.add(secId)
        }
      }
    }

    scanWaste(layers, false, false)

    if (secWaste > 0) {
      wasteBySection[sectionKey] = secWaste
    }

    // Pass 2: Mirrored native text detection via cumulative affine determinant (det < 0)
    const scanMirroredText = (
      nodes: Layer[],
      parentPose: Affine2D,
      parentZeroScale: boolean,
      prefix: number[],
      nearestGroupName: string,
    ): void => {
      for (let i = 0; i < nodes.length; i++) {
        const node = nodes[i]
        if (!node || node.hidden === true) continue
        const path = [...prefix, i]
        const pose = mulAffine(parentPose, nodeLocalAffine(node))

        if (isGroupNode(node)) {
          const gSx = Number(node.sx ?? 1)
          const gSy = Number(node.sy ?? gSx)
          const gZero = parentZeroScale || isScaleDegenerate(gSx, gSy)
          if (gZero) continue

          const check = inspectPureMirroredTextGroup(node, pose, gZero)
          if (check.isPureMirroredText) {
            mirroredTextCount += check.glyphCount
            mirroredTextSections.add(secId)
            const explicitName = typeof node.name === 'string' && node.name.trim() ? node.name.trim() : ''
            const groupName = explicitName || (check.previewText ? `文字「${check.previewText}」` : `文字图组 #${i + 1}`)
            mirroredTextHits.push({
              section: secId,
              sectionLabel: secLabel,
              groupName,
              path,
              glyphCount: check.glyphCount,
              previewText: check.previewText,
            })
            continue
          }

          const nextName =
            typeof node.name === 'string' && node.name.trim()
              ? node.name.trim()
              : nearestGroupName
          scanMirroredText(node.children, pose, gZero, path, nextName)
          continue
        }

        if (node.is_mask || isLeafZeroAlpha(node)) continue
        if (parentZeroScale || isScaleDegenerate(node.sx ?? 1, node.sy ?? 1)) continue
        if (!isNativeTextGlyphId(node.type, node.native_word)) continue

        const det = affineDet(pose)
        if (det < NEGATIVE_DET_EPS) {
          const ch = _nativeGlyphChars.get(node.type as number) ?? ''
          mirroredTextCount += 1
          mirroredTextSections.add(secId)
          const explicitName = typeof node.name === 'string' && node.name.trim() ? node.name.trim() : ''
          const groupName = explicitName || nearestGroupName || (ch ? `字符「${ch}」` : `文字层 #${i + 1}`)
          mirroredTextHits.push({
            section: secId,
            sectionLabel: secLabel,
            groupName,
            path,
            glyphCount: 1,
            previewText: ch,
          })
        }
      }
    }

    scanMirroredText(layers, IDENTITY_AFFINE, false, [], '')

    const nativeLimit = nativeLimitOf(sectionKey)
    const overNative = secTotal > nativeLimit
    const overUltra = secTotal > SECTION_ULTRA_LIMIT
    if (overNative) {
      overNativeSections.push({
        section: secId,
        sectionLabel: secLabel,
        layerCount: secTotal,
        visibleLayerCount: secVisible,
        nativeLimit,
        ultraLimit: SECTION_ULTRA_LIMIT,
        overNative,
        overUltra,
      })
    }
  }

  if (Array.isArray(opts?.unloadedSections) && opts.unloadedSections.length > 0) {
    const seenUnloaded = new Set<string>()
    for (const item of opts.unloadedSections) {
      if (!item || !item.section || loadedSectionSet.has(item.section) || seenUnloaded.has(item.section)) {
        continue
      }
      seenUnloaded.add(item.section)
      const secId = item.section
      const secLabel = sectionLabelOf(secId)
      const count = Math.max(0, Math.round(Number(item.layerCount) || 0))
      totalLayers += count
      unloadedSections.push({
        section: secId,
        sectionLabel: secLabel,
        layerCount: count,
        reason: item.reason,
      })
      const nativeLimit = nativeLimitOf(secId)
      const overNative = count > nativeLimit
      const overUltra = count > SECTION_ULTRA_LIMIT
      if (overNative) {
        overNativeSections.push({
          section: secId,
          sectionLabel: secLabel,
          layerCount: count,
          visibleLayerCount: count,
          nativeLimit,
          ultraLimit: SECTION_ULTRA_LIMIT,
          overNative,
          overUltra,
        })
      }
    }
  }

  const issues: PreflightIssue[] = []

  if (unloadedSections.length > 0) {
    const summaryList = unloadedSections
      .map((s) =>
        `${s.sectionLabel}（${s.layerCount.toLocaleString()} 层${s.reason ? ` · ${s.reason}` : ''}）`,
      )
      .join('、')
    issues.push({
      kind: 'unloaded_sections',
      severity: 'error',
      title: `${unloadedSections.length} 个分区未能完成图层深度体检`,
      detail: `${summaryList}。未能读取完整图层树，无法核验其中的废层与镜像倒字，建议返回重试读取后再写回。`,
      count: unloadedSections.length,
      sections: unloadedSections.map((s) => s.section),
      fixable: false,
    })
  }

  if (overNativeSections.length > 0) {
    const anyOverUltra = overNativeSections.some((s) => s.overUltra)
    const severity: PreflightSeverity = anyOverUltra ? 'error' : maxMode ? 'info' : 'error'
    const summaryList = overNativeSections
      .map((s) => `${s.sectionLabel} ${s.layerCount.toLocaleString()}/${s.nativeLimit.toLocaleString()} 层`)
      .join('、')
    issues.push({
      kind: 'section_over_native_limit',
      severity,
      title: anyOverUltra
        ? `${overNativeSections.length} 个分区超过超限 30,000 层上限`
        : maxMode
          ? `${overNativeSections.length} 个分区高于游戏原生上限（已启用 MAX 超限模式）`
          : `${overNativeSections.length} 个分区超出游戏原生层数上限`,
      detail: anyOverUltra
        ? `${summaryList}，已超出单面 30,000 层极限，请精简后再写回。`
        : maxMode
          ? `${summaryList}，当前将按 MAX 超限模式写回游戏。`
          : `${summaryList}。可一键清理废层释放名额，或在设置中开启 MAX 超限模式。`,
      count: overNativeSections.length,
      sections: overNativeSections.map((s) => s.section),
      fixable: false,
    })
  }

  if (mirroredTextCount > 0) {
    const sectionsList = Array.from(mirroredTextSections)
    const hitLabels = mirroredTextHits
      .slice(0, 4)
      .map((h) => `${h.sectionLabel}·${h.groupName}`)
      .join('、')
    const suffix = mirroredTextHits.length > 4 ? ` 等 ${mirroredTextHits.length} 处` : ''
    issues.push({
      kind: 'mirrored_text',
      severity: 'warning',
      title: `检测到 ${mirroredTextCount} 个镜像倒字原生文字层`,
      detail: `${hitLabels}${suffix} 经过了奇数次镜像翻转，游戏内文字将左右倒置，可一键就地翻正。`,
      count: mirroredTextCount,
      sections: sectionsList,
      fixable: true,
    })
  }

  if (hiddenLayers > 0) {
    const sectionsList = Array.from(hiddenSections)
    issues.push({
      kind: 'hidden_layers',
      severity: 'warning',
      title: `发现 ${hiddenLayers.toLocaleString()} 个隐藏废层`,
      detail: `分布在 ${sectionsList.map(sectionLabelOf).join('、')}，隐藏层不会显示但仍占草稿名额，可一键清理瘦身。`,
      count: hiddenLayers,
      sections: sectionsList,
      fixable: true,
    })
  }

  if (zeroAlphaLayers > 0) {
    const sectionsList = Array.from(zeroAlphaSections)
    issues.push({
      kind: 'zero_alpha_layers',
      severity: 'warning',
      title: `发现 ${zeroAlphaLayers.toLocaleString()} 个全透明废层`,
      detail: `分布在 ${sectionsList.map(sectionLabelOf).join('、')}（已自动跳过遮罩层），透明度为 0 不可见，可一键清理省名额。`,
      count: zeroAlphaLayers,
      sections: sectionsList,
      fixable: true,
    })
  }

  if (zeroScaleLayers > 0) {
    const sectionsList = Array.from(zeroScaleSections)
    issues.push({
      kind: 'zero_scale_layers',
      severity: 'warning',
      title: `发现 ${zeroScaleLayers.toLocaleString()} 个零尺寸退化废层`,
      detail: `分布在 ${sectionsList.map(sectionLabelOf).join('、')}，缩放接近 0 无法渲染，可一键清理省名额。`,
      count: zeroScaleLayers,
      sections: sectionsList,
      fixable: true,
    })
  }

  const wasteLayers = hiddenLayers + zeroAlphaLayers + zeroScaleLayers
  const hasErrors = issues.some((i) => i.severity === 'error')
  const hasWarnings = issues.some((i) => i.severity === 'warning')

  return {
    ok: !hasErrors && !hasWarnings,
    hasErrors,
    hasWarnings,
    totalLayers,
    visibleLayers,
    hiddenLayers,
    zeroAlphaLayers,
    zeroScaleLayers,
    wasteLayers,
    wasteBySection,
    mirroredTextCount,
    mirroredTextHits,
    overNativeSections,
    unloadedSections,
    issues,
    maxMode,
  }
}

function countAllLeaves(nodes: Layer[]): number {
  let count = 0
  for (const n of nodes) {
    if (!n) continue
    count += isGroupNode(n) ? countAllLeaves(n.children) : 1
  }
  return count
}

function cloneNodeShallow(node: Layer): Layer {
  const out: Layer = { ...node }
  if (Array.isArray(node.color)) out.color = [...node.color]
  return out
}

function cloneSubtree(nodes: Layer[]): Layer[] {
  return nodes.map((n, idx) => {
    const copy = cloneNodeShallow(n)
    copy.z = idx
    if (isGroupNode(n)) {
      copy.children = cloneSubtree(n.children)
    }
    return copy
  })
}

/**
 * Recursively remove hidden, zero-alpha (non-mask), and zero-scale (non-mask) waste layers
 * along with any groups that become empty as a result. Never deletes visible `is_mask` layers
 * or normal visible artwork, and never mutates the input object.
 */
export function cleanPreflightWasteLayers(sections: Record<string, Layer[]>): CleanWasteResult {
  const nextSections: Record<string, Layer[]> = {}
  const removedBySection: Record<string, number> = {}
  let removedCount = 0

  for (const [secKey, rawLayers] of Object.entries(sections || {})) {
    const layers = Array.isArray(rawLayers) ? rawLayers : []
    let secRemoved = 0

    const prune = (nodes: Layer[], ancestorHidden: boolean, ancestorZeroScale: boolean): Layer[] => {
      const kept: Layer[] = []
      for (const node of nodes) {
        if (!node) continue
        const effectiveHidden = ancestorHidden || node.hidden === true

        if (isGroupNode(node)) {
          if (effectiveHidden) {
            secRemoved += countAllLeaves(node.children)
            continue
          }
          const gSx = Number(node.sx ?? 1)
          const gSy = Number(node.sy ?? gSx)
          const gZero = ancestorZeroScale || isScaleDegenerate(gSx, gSy)
          const cleanedChildren = prune(node.children, false, gZero)
          if (cleanedChildren.length === 0) {
            continue
          }
          const copy = cloneNodeShallow(node)
          copy.children = cleanedChildren
          kept.push(copy)
          continue
        }

        if (effectiveHidden) {
          secRemoved += 1
          continue
        }
        if (node.is_mask) {
          kept.push(cloneNodeShallow(node))
          continue
        }
        if (isLeafZeroAlpha(node) || ancestorZeroScale || isScaleDegenerate(node.sx ?? 1, node.sy ?? 1)) {
          secRemoved += 1
          continue
        }
        kept.push(cloneNodeShallow(node))
      }

      for (let i = 0; i < kept.length; i++) {
        kept[i].z = i
      }
      return kept
    }

    const cleaned = prune(layers, false, false)
    nextSections[secKey] = cleaned
    if (secRemoved > 0) {
      removedBySection[secKey] = secRemoved
      removedCount += secRemoved
    }
  }

  return {
    sections: nextSections,
    removedCount,
    removedBySection,
  }
}

function groupLocalLeafCentroid(group: Layer): [number, number] {
  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity

  const walk = (nodes: Layer[], relPose: Affine2D): void => {
    for (const child of nodes) {
      if (!child || child.hidden === true) continue
      const pose = mulAffine(relPose, nodeLocalAffine(child))
      if (isGroupNode(child)) {
        walk(child.children, pose)
        continue
      }
      if (child.is_mask || isLeafZeroAlpha(child)) continue
      const cx = pose[4]
      const cy = pose[5]
      if (Number.isFinite(cx) && Number.isFinite(cy)) {
        if (cx < minX) minX = cx
        if (cx > maxX) maxX = cx
        if (cy < minY) minY = cy
        if (cy > maxY) maxY = cy
      }
    }
  }

  walk(group.children, IDENTITY_AFFINE)
  if (!Number.isFinite(minX)) return [0, 0]
  return [(minX + maxX) * 0.5, (minY + maxY) * 0.5]
}

/**
 * Un-mirror all mirrored native text layers in-place (`sx = -sx`).
 *
 * - For a pure mirrored-text group (e.g. a mirrored native text word group), flips the
 *   group's `sx` while keeping its visual center fixed in place — restoring both letter
 *   reading order and individual glyph orientation in one operation.
 * - For standalone or mixed-group mirrored text glyphs, flips each glyph's `sx` in-place
 *   without disturbing surrounding non-text graphics.
 */
export function fixMirroredTextLayers(sections: Record<string, Layer[]>): FixMirroredTextResult {
  const nextSections: Record<string, Layer[]> = {}
  const fixedBySection: Record<string, number> = {}
  let fixedCount = 0
  let fixedGlyphCount = 0

  for (const [secKey, rawLayers] of Object.entries(sections || {})) {
    const layers = Array.isArray(rawLayers) ? rawLayers : []
    const cloned = cloneSubtree(layers)
    let secFixedGlyphs = 0

    const visit = (nodes: Layer[], parentPose: Affine2D, parentZeroScale: boolean): void => {
      for (const node of nodes) {
        if (!node || node.hidden === true) continue
        const pose = mulAffine(parentPose, nodeLocalAffine(node))

        if (isGroupNode(node)) {
          const gSx = Number(node.sx ?? 1)
          const gSy = Number(node.sy ?? gSx)
          const gZero = parentZeroScale || isScaleDegenerate(gSx, gSy)
          if (gZero) continue

          const check = inspectPureMirroredTextGroup(node, pose, gZero)
          if (check.isPureMirroredText) {
            const [localCx, localCy] = groupLocalLeafCentroid(node)
            const beforeLocal = applyAffine(nodeLocalAffine(node), localCx, localCy)
            node.sx = -gSx
            node.sy = gSy
            const afterLocal = applyAffine(nodeLocalAffine(node), localCx, localCy)
            const dx = beforeLocal[0] - afterLocal[0]
            const dy = beforeLocal[1] - afterLocal[1]
            if (Number.isFinite(dx) && Number.isFinite(dy)) {
              node.x = Number(node.x ?? 0) + dx
              node.y = Number(node.y ?? 0) + dy
            }
            fixedCount += 1
            fixedGlyphCount += check.glyphCount
            secFixedGlyphs += check.glyphCount
            continue
          }

          visit(node.children, pose, gZero)
          continue
        }

        if (node.is_mask || isLeafZeroAlpha(node)) continue
        if (parentZeroScale || isScaleDegenerate(node.sx ?? 1, node.sy ?? 1)) continue
        if (!isNativeTextGlyphId(node.type, node.native_word)) continue

        if (affineDet(pose) < NEGATIVE_DET_EPS) {
          const oldSx = Number(node.sx ?? 1)
          const oldSy = Number(node.sy ?? 1)
          node.sx = -oldSx
          node.sy = oldSy
          if (typeof node.skew === 'number' && Math.abs(node.skew) > 1e-6) {
            node.skew = -node.skew
          }
          fixedCount += 1
          fixedGlyphCount += 1
          secFixedGlyphs += 1
        }
      }
    }

    visit(cloned, IDENTITY_AFFINE, false)
    nextSections[secKey] = cloned
    if (secFixedGlyphs > 0) {
      fixedBySection[secKey] = secFixedGlyphs
    }
  }

  return {
    sections: nextSections,
    fixedCount,
    fixedGlyphCount,
    fixedBySection,
  }
}
