/**
 * High-speed dual-plane (body paint + window glass) 11-section decal atlas baker for the 3D Livery Editor.
 *
 * Key capabilities (including 30,000-layer Ultra mode):
 * - 3 live quality tiers: fast (1024), balanced (2048), sharp (4096)
 * - Strictly separates Plane 0 (body paint: Front/Back/Top/Left/Right/Wing) and Plane 1 (5 glass sections)
 * - Uses native Path2D + cached soft-coverage bitmaps from /editor/documents/shapes/paths (all 1400 FH6 shapes)
 * - Supports true FH6 mask layers via Canvas2D `destination-out` so underlying 3D carpaint/carbon/chrome shows through
 * - Clips each section against its exact native BC4-derived mask (`mask_url`) to prevent cross-section bleed
 * - Large-group (>100 leaves) WeakMap bitmap sprite cache: dragging/scaling/rotating a 30,000-layer portrait group
 *   executes ONE `drawImage` per frame (<2ms, locked 60fps) and auto-GCs when children mutate
 * - 8ms time-sliced async baking with epoch cancellation so opening a 30K section never freezes the UI thread
 * - `below / active / above` split caching for individual non-group interactive drags
 */
import * as T from 'three'
import { api, bytes } from '../api'
import { type Layer, type Path, localMatrix } from '../editorModel'
import { QUALITY_ATLAS_SIZE, type QualityTier } from './paintCatalog'

export type SectionId =
  | 'Front'
  | 'Back'
  | 'Top'
  | 'Left'
  | 'Right'
  | 'Wing'
  | 'Glass_Front'
  | 'Glass_Back'
  | 'Glass_Top'
  | 'Glass_Left'
  | 'Glass_Right'

export interface LiverySectionSpec {
  id: SectionId
  label: string
  plane: 0 | 1
  available: boolean
  atlas_bounds_inclusive_xyxy: [number, number, number, number]
  editor_to_atlas: [number, number, number, number, number, number]
  atlas_to_editor: [number, number, number, number, number, number]
  mask_url: string | null
  uv_guide_url: string | null
  limit?: number
  mirror_alignment?: { method?: string; offset_xy?: [number, number] }
}

export interface LiveryLayoutSpec {
  vehicle: {
    ordinal: number
    kit: string
    appearance?: Record<string, unknown> | null
    scene_version: string
  }
  model_url: string | null
  model_sha256: string | null
  atlas_size_px: [number, number]
  atlas_units_per_uv3: number
  sections: LiverySectionSpec[]
}

interface VectorShapePayload {
  d: string
  coverage?: { bounds: [number, number, number, number]; png: string }
}

interface CachedShape {
  path: Path2D
  bounds: [number, number, number, number]
  coverageBounds?: [number, number, number, number]
  coverageImage?: HTMLImageElement
}

interface CachedNativeDecal {
  image: HTMLImageElement
  src: string
  bounds: [number, number, number, number] // [minX, minY, width, height]
}

interface FlatLeaf {
  node: Layer
  path: Path
  pose: DOMMatrix
}

interface GroupSpriteEntry {
  canvas: HTMLCanvasElement
  minX: number
  minY: number
  worldW: number
  worldH: number
  tier: QualityTier
  leafCount: number
}

type DrawItem =
  | { kind: 'leaf'; leaf: FlatLeaf }
  | { kind: 'group_sprite'; node: Layer; path: Path; pose: DOMMatrix; leaves: FlatLeaf[]; runIndex: number }

const FEATHER_WORD = 228
const LARGE_GROUP_THRESHOLD = 48
const INTERACTIVE_GROUP_SPRITE_MIN = 8
const TIME_SLICE_MS = 8
const DIRTY_RECT_PAD_PX = 12
const FALLBACK_UNIT_RECT = new Path2D('M -64 -64 L 64 -64 L 64 64 L -64 64 Z')

const shapeCache = new Map<number, CachedShape>()
const missingShapes = new Set<number>()
const inflightShapes = new Map<number, Promise<void>>()

const nativeDecalCache = new Map<number, CachedNativeDecal>()
const missingNativeDecals = new Set<number>()
const inflightNativeDecals = new Map<number, Promise<void>>()

function parseSvgPathBounds(d: string, fallback?: [number, number, number, number]): [number, number, number, number] {
  const nums = d.match(/-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/gi)
  if (!nums || nums.length < 2) {
    if (fallback) return [fallback[0], fallback[1], fallback[0] + fallback[2], fallback[1] + fallback[3]]
    return [-64, -64, 64, 64]
  }
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (let i = 0; i + 1 < nums.length; i += 2) {
    const x = Number(nums[i])
    const y = Number(nums[i + 1])
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (y < minY) minY = y
    if (y > maxY) maxY = y
  }
  if (!Number.isFinite(minX)) return [-64, -64, 64, 64]
  if (fallback) {
    minX = Math.min(minX, fallback[0])
    minY = Math.min(minY, fallback[1])
    maxX = Math.max(maxX, fallback[0] + fallback[2])
    maxY = Math.max(maxY, fallback[1] + fallback[3])
  }
  return [minX, minY, maxX, maxY]
}

// Keyed by immutable Layer[] children reference -> map of contiguous non-mask runIndex -> sprite.
// Dragging/scaling/rotating the parent group preserves the exact children reference -> instant O(1) hit & auto-GC!
const groupSpriteCache = new WeakMap<Layer[], Map<number, GroupSpriteEntry>>()

function getGroupSprite(
  childrenRef: Layer[],
  runIndex: number,
  tier?: QualityTier,
): GroupSpriteEntry | undefined {
  const entry = groupSpriteCache.get(childrenRef)?.get(runIndex)
  if (!entry) return undefined
  if (tier && entry.tier !== tier) return undefined
  return entry
}

function setGroupSprite(childrenRef: Layer[], runIndex: number, entry: GroupSpriteEntry): void {
  let map = groupSpriteCache.get(childrenRef)
  if (!map) {
    map = new Map()
    groupSpriteCache.set(childrenRef, map)
  }
  map.set(runIndex, entry)
}

export function cloneGroupSpriteCache(
  srcChildren: Layer[] | undefined,
  dstChildren: Layer[] | undefined,
): void {
  if (!Array.isArray(srcChildren) || !Array.isArray(dstChildren)) return
  const srcMap = groupSpriteCache.get(srcChildren)
  if (srcMap && srcMap.size > 0) {
    groupSpriteCache.set(dstChildren, new Map(srcMap))
  }
  const len = Math.min(srcChildren.length, dstChildren.length)
  for (let i = 0; i < len; i++) {
    const s = srcChildren[i]
    const d = dstChildren[i]
    if (s?.type === 'group' && d?.type === 'group' && Array.isArray(s.children) && Array.isArray(d.children)) {
      cloneGroupSpriteCache(s.children, d.children)
    }
  }
}
const nodeThumbCacheSmall = new WeakMap<Layer, string>()
const nodeThumbCacheLarge = new WeakMap<Layer, string>()
const groupThumbCacheSmall = new WeakMap<Layer[], Map<string, string>>()
const groupThumbCacheLarge = new WeakMap<Layer[], Map<string, string>>()
const leafThumbContentCache = new Map<string, string>()
const MAX_LEAF_THUMB_CONTENT_CACHE = 512

function groupThumbTransformKey(node: Layer): string {
  const sx = Number(node.sx ?? 1) || 1
  const sy = Number(node.sy ?? 1) || 1
  const sgnX = sx < 0 ? '-' : '+'
  const sgnY = sy < 0 ? '-' : '+'
  const aspect = Math.round((Math.abs(sx) / Math.max(1e-4, Math.abs(sy))) * 20)
  const rot = Math.round((((Number(node.rot) || 0) % 360) + 360) % 360)
  return `${sgnX}${sgnY}|${aspect}|${rot}`
}

export function getCachedNodePreview(node: Layer, large = false): string | null {
  const direct = (large ? nodeThumbCacheLarge : nodeThumbCacheSmall).get(node)
  if (direct) return direct
  if (node.type === 'group' && Array.isArray(node.children)) {
    const gMap = (large ? groupThumbCacheLarge : groupThumbCacheSmall).get(node.children)
    const hit = gMap?.get(groupThumbTransformKey(node))
    if (hit) {
      ;(large ? nodeThumbCacheLarge : nodeThumbCacheSmall).set(node, hit)
      return hit
    }
  }
  return null
}

/**
 * Render an upright, auto-fitted composite thumbnail of any Layer or Group onto an offscreen canvas.
 * Reuses cached shape Path2Ds, native BC7 decals, and pre-baked large-group sprites so even
 * 30,000-layer portrait groups produce crisp previews in milliseconds without blocking 60fps UI.
 */
function estimatePreviewBounds(leaves: FlatLeaf[]): [number, number, number, number] {
  const visible = leaves.filter(({ node }) => {
    if (node.is_mask) return false
    if ((node.alpha ?? 255) <= 4) return false
    if (node.native_word && node.native_word !== 0x8000) return false
    return true
  })
  return estimateLocalBounds(visible.length ? visible : leaves)
}

function findAlphaBounds(
  canvas: HTMLCanvasElement,
  alphaThreshold = 14,
): [number, number, number, number] | null {
  const w = canvas.width
  const h = canvas.height
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx || w <= 0 || h <= 0) return null
  const data = ctx.getImageData(0, 0, w, h).data
  let minX = w
  let minY = h
  let maxX = -1
  let maxY = -1
  let anyMinX = w
  let anyMinY = h
  let anyMaxX = -1
  let anyMaxY = -1
  for (let y = 0; y < h; y++) {
    const row = y * w * 4
    for (let x = 0; x < w; x++) {
      const a = data[row + x * 4 + 3]
      if (a >= 1) {
        if (x < anyMinX) anyMinX = x
        if (x > anyMaxX) anyMaxX = x
        if (y < anyMinY) anyMinY = y
        if (y > anyMaxY) anyMaxY = y
        if (a >= alphaThreshold) {
          if (x < minX) minX = x
          if (x > maxX) maxX = x
          if (y < minY) minY = y
          if (y > maxY) maxY = y
        }
      }
    }
  }
  if (maxX >= minX && maxY >= minY) return [minX, minY, maxX, maxY]
  if (anyMaxX >= anyMinX && anyMaxY >= anyMinY) return [anyMinX, anyMinY, anyMaxX, anyMaxY]
  return null
}

async function drawPreviewPass(
  ctx: CanvasRenderingContext2D,
  node: Layer,
  leaves: FlatLeaf[],
  base: DOMMatrix,
  isLarge: boolean,
): Promise<void> {
  // Fast path: if this is a mask-free large group whose single sprite was already baked, blit in <0.1ms!
  if (node.type === 'group' && Array.isArray(node.children)) {
    const sprite = getGroupSprite(node.children, 0)
    if (sprite && sprite.leafCount === leaves.length) {
      blitGroupSprite(ctx, sprite, localMatrix(node), base)
      return
    }
  }

  // Adaptive sampling ceiling keeps 30K groups snappy even before full 3D bake finishes
  const maxDraw = isLarge ? 3000 : 720
  const stride = leaves.length > maxDraw ? leaves.length / maxDraw : 1
  let sliceStart = performance.now()
  if (stride <= 1) {
    for (let i = 0; i < leaves.length; i++) {
      drawLeaf(ctx, leaves[i], base)
      if ((i & 255) === 255 && performance.now() - sliceStart > TIME_SLICE_MS) {
        await yieldToMainThread()
        sliceStart = performance.now()
      }
    }
  } else {
    for (let k = 0; k < maxDraw; k++) {
      const idx = Math.min(leaves.length - 1, Math.floor(k * stride))
      drawLeaf(ctx, leaves[idx], base)
      if ((k & 255) === 255 && performance.now() - sliceStart > TIME_SLICE_MS) {
        await yieldToMainThread()
        sliceStart = performance.now()
      }
    }
  }
}

export async function renderLayerNodePreview(
  node: Layer,
  sizePx = 48,
): Promise<string | null> {
  const isLarge = sizePx >= 96
  const cache = isLarge ? nodeThumbCacheLarge : nodeThumbCacheSmall
  const hit = getCachedNodePreview(node, isLarge)
  if (hit) return hit

  // Fast upright path for single vector leaf shapes (no getImageData stall, shared LRU by content, visible masks!)
  if (node.type !== 'group' && !node.native_word && typeof node.type === 'number') {
    const shapeId = node.type
    await ensureShapesLoaded([shapeId])
    const cached = shapeCache.get(shapeId)
    if (!cached) return null
    const rawSx = Math.abs(Number(node.sx) || 1)
    const rawSy = Math.abs(Number(node.sy) || 1)
    const sgnX = (node.sx ?? 1) < 0 ? -1 : 1
    const sgnY = (node.sy ?? 1) < 0 ? -1 : 1
    const rotQ = (Math.round((((((Number(node.rot) || 0) % 360) + 360) % 360) / 5)) * 5) % 360
    const aspect = Math.max(0.25, Math.min(4.0, rawSx / Math.max(1e-4, rawSy)))
    const aspectQ = Math.round(aspect * 10) / 10
    const colorKey = node.is_mask ? 'MASK' : hexColorOf(node.color)
    const contentKey = `${shapeId}|${colorKey}|${aspectQ}|${sgnX}|${sgnY}|${rotQ}|${isLarge ? 'L' : 'S'}`
    const contentHit = leafThumbContentCache.get(contentKey)
    if (contentHit) {
      cache.set(node, contentHit)
      return contentHit
    }

    const ax = aspectQ >= 1 ? 1 : aspectQ
    const ay = aspectQ >= 1 ? 1 / aspectQ : 1
    const previewNode: Layer = node.is_mask
      ? {
          ...node,
          is_mask: false,
          color: [255, 90, 82],
          alpha: 240,
          x: 0,
          y: 0,
          sx: sgnX * ax,
          sy: sgnY * ay,
          rot: rotQ,
          skew: 0,
        }
      : {
          ...node,
          alpha: Math.max(180, Number(node.alpha ?? 255)),
          x: 0,
          y: 0,
          sx: sgnX * ax,
          sy: sgnY * ay,
          rot: rotQ,
          skew: 0,
        }
    const pose = localMatrix(previewNode)
    const [bx0, by0, bx1, by1] = cached.bounds
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (const [px, py] of [
      [bx0, by0],
      [bx1, by0],
      [bx1, by1],
      [bx0, by1],
    ] as const) {
      const tx = pose.a * px + pose.c * py + pose.e
      const ty = pose.b * px + pose.d * py + pose.f
      if (tx < minX) minX = tx
      if (tx > maxX) maxX = tx
      if (ty < minY) minY = ty
      if (ty > maxY) maxY = ty
    }
    const worldW = Math.max(1e-3, maxX - minX)
    const worldH = Math.max(1e-3, maxY - minY)
    const cx = (minX + maxX) * 0.5
    const cy = (minY + maxY) * 0.5
    const targetSize = isLarge ? Math.min(sizePx, 200) : sizePx
    const pad = isLarge ? 10 : 4
    const drawAspect = worldW / worldH
    const outW = drawAspect >= 1 ? targetSize : Math.max(16, Math.round(targetSize * drawAspect))
    const outH = drawAspect >= 1 ? Math.max(16, Math.round(targetSize / drawAspect)) : targetSize
    const scale = Math.min(
      Math.max(4, outW - pad * 2) / worldW,
      Math.max(4, outH - pad * 2) / worldH,
    )
    const base = new DOMMatrix([
      scale,
      0,
      0,
      -scale,
      outW / 2 - cx * scale,
      outH / 2 + cy * scale,
    ])
    const outCanvas = document.createElement('canvas')
    outCanvas.width = outW
    outCanvas.height = outH
    const outCtx = outCanvas.getContext('2d')
    if (!outCtx) return null
    drawLeaf(outCtx, { node: previewNode, path: [], pose }, base)
    const url = outCanvas.toDataURL('image/png')
    if (leafThumbContentCache.size >= MAX_LEAF_THUMB_CONTENT_CACHE) {
      const oldest = leafThumbContentCache.keys().next().value
      if (oldest !== undefined) leafThumbContentCache.delete(oldest)
    }
    leafThumbContentCache.set(contentKey, url)
    cache.set(node, url)
    return url
  }

  const shapeIds = collectShapeIds([node])
  const decalIds = collectNativeDecalIds([node])
  await Promise.all([
    shapeIds.size ? ensureShapesLoaded(shapeIds) : Promise.resolve(false),
    decalIds.size ? ensureNativeDecalsLoaded(decalIds) : Promise.resolve(false),
  ])

  const leaves: FlatLeaf[] = []
  flattenLeavesLocal([node], [], new DOMMatrix(), leaves)
  if (!leaves.length) return null

  const [minX, minY, worldW, worldH] = estimatePreviewBounds(leaves)
  const workSize = isLarge ? Math.max(sizePx, 320) : Math.max(sizePx, 96)
  const pad1 = Math.max(2, Math.round(workSize * 0.03))
  const avail1 = Math.max(4, workSize - pad1 * 2)
  const scale1 = Math.min(avail1 / Math.max(1e-3, worldW), avail1 / Math.max(1e-3, worldH))
  const cx1 = minX + worldW / 2
  const cy1 = minY + worldH / 2
  // Editor space is Y-up -> flip Y to draw upright on Canvas2D (Y-down)
  const base1 = new DOMMatrix([scale1, 0, 0, -scale1, workSize / 2 - cx1 * scale1, workSize / 2 + cy1 * scale1])

  const workCanvas = document.createElement('canvas')
  workCanvas.width = workSize
  workCanvas.height = workSize
  const workCtx = workCanvas.getContext('2d', { willReadFrequently: true })
  if (!workCtx) return null

  await drawPreviewPass(workCtx, node, leaves, base1, isLarge)

  const tight = findAlphaBounds(workCanvas, 14)
  if (!tight) {
    const url = workCanvas.toDataURL('image/png')
    cache.set(node, url)
    return url
  }

  const [bx0, by0, bx1, by1] = tight
  const bw = Math.max(1, bx1 - bx0 + 1)
  const bh = Math.max(1, by1 - by0 + 1)
  const bleedPx = isLarge ? 2 : 1
  const maxContent = Math.max(bw, bh)
  const aspect = bw / bh
  const outW = aspect >= 1 ? sizePx : Math.max(8, Math.round(sizePx * aspect))
  const outH = aspect >= 1 ? Math.max(8, Math.round(sizePx / aspect)) : sizePx

  const outCanvas = document.createElement('canvas')
  outCanvas.width = outW
  outCanvas.height = outH
  const outCtx = outCanvas.getContext('2d')
  if (!outCtx) return null

  // If visible pixels occupy <72% of the pass-1 work canvas (e.g. masks, wide decals, loose AABB),
  // map the pixel-tight rect back to world coords and re-render crisply at full target resolution!
  if (maxContent < workSize * 0.72) {
    const tightMinX = cx1 + (bx0 - workSize / 2) / scale1
    const tightMaxX = cx1 + (bx1 + 1 - workSize / 2) / scale1
    const tightMaxY = cy1 - (by0 - workSize / 2) / scale1
    const tightMinY = cy1 - (by1 + 1 - workSize / 2) / scale1
    const tightW = Math.max(1e-3, tightMaxX - tightMinX)
    const tightH = Math.max(1e-3, tightMaxY - tightMinY)
    const tightCx = (tightMinX + tightMaxX) / 2
    const tightCy = (tightMinY + tightMaxY) / 2
    const scale2 = Math.min(
      Math.max(4, outW - bleedPx * 2) / tightW,
      Math.max(4, outH - bleedPx * 2) / tightH,
    )
    const base2 = new DOMMatrix([
      scale2,
      0,
      0,
      -scale2,
      outW / 2 - tightCx * scale2,
      outH / 2 + tightCy * scale2,
    ])
    await drawPreviewPass(outCtx, node, leaves, base2, isLarge)
  } else {
    // Already high-resolution in workCanvas: tight-crop & high-quality downsample straight into outCanvas
    const sx0 = Math.max(0, bx0 - 1)
    const sy0 = Math.max(0, by0 - 1)
    const sx1 = Math.min(workSize - 1, bx1 + 1)
    const sy1 = Math.min(workSize - 1, by1 + 1)
    const sw = Math.max(1, sx1 - sx0 + 1)
    const sh = Math.max(1, sy1 - sy0 + 1)
    outCtx.imageSmoothingEnabled = true
    outCtx.imageSmoothingQuality = 'high'
    outCtx.drawImage(
      workCanvas,
      sx0,
      sy0,
      sw,
      sh,
      bleedPx,
      bleedPx,
      Math.max(1, outW - bleedPx * 2),
      Math.max(1, outH - bleedPx * 2),
    )
  }

  const url = outCanvas.toDataURL('image/png')
  cache.set(node, url)
  if (node.type === 'group' && Array.isArray(node.children)) {
    const gCache = isLarge ? groupThumbCacheLarge : groupThumbCacheSmall
    let gMap = gCache.get(node.children)
    if (!gMap) {
      gMap = new Map()
      gCache.set(node.children, gMap)
    }
    if (gMap.size > 12) gMap.clear()
    gMap.set(groupThumbTransformKey(node), url)
  }
  return url
}

function yieldToMainThread(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()))
}

function hexColorOf(raw: unknown): string {
  if (typeof raw === 'string') {
    if (raw.startsWith('#') && raw.length === 7) return raw
    if (raw.length === 6) return '#' + raw
  }
  if (Array.isArray(raw) && raw.length >= 3) {
    const c = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')
    return `#${c(Number(raw[0]))}${c(Number(raw[1]))}${c(Number(raw[2]))}`
  }
  return '#FFFFFF'
}

async function decodeDataImage(dataUrl: string): Promise<HTMLImageElement | undefined> {
  return new Promise((resolve) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => resolve(undefined)
    img.src = dataUrl
  })
}

export async function ensureShapesLoaded(ids: Iterable<number>): Promise<boolean> {
  const needed: number[] = []
  for (const id of ids) {
    if (!Number.isInteger(id) || id <= 0) continue
    if (shapeCache.has(id) || missingShapes.has(id) || inflightShapes.has(id)) continue
    needed.push(id)
  }
  if (!needed.length) {
    const waiting = [...ids].map((id) => inflightShapes.get(id)).filter(Boolean) as Promise<void>[]
    if (waiting.length) await Promise.all(waiting)
    return false
  }

  let loadedAny = false
  for (let i = 0; i < needed.length; i += 24) {
    const chunk = needed.slice(i, i + 24)
    const job = (async () => {
      try {
        const res = await api<{ paths: Record<number, VectorShapePayload> }>('/editor/documents/shapes/paths', {
          ids: chunk,
        })
        const paths = res?.paths || {}
        await Promise.all(
          chunk.map(async (id) => {
            const payload = paths[id]
            if (!payload?.d) {
              missingShapes.add(id)
              return
            }
            let coverageImage: HTMLImageElement | undefined
            if (payload.coverage?.png && id !== FEATHER_WORD) {
              coverageImage = await decodeDataImage('data:image/png;base64,' + payload.coverage.png)
            }
            shapeCache.set(id, {
              path: new Path2D(payload.d),
              bounds: parseSvgPathBounds(payload.d, payload.coverage?.bounds),
              coverageBounds: payload.coverage?.bounds,
              coverageImage,
            })
            loadedAny = true
          }),
        )
      } catch {
        // Retry allowed on later calls
      } finally {
        for (const id of chunk) inflightShapes.delete(id)
      }
    })()
    for (const id of chunk) inflightShapes.set(id, job)
    await job
  }
  return loadedAny
}

export async function ensureNativeDecalsLoaded(ids: Iterable<number>): Promise<boolean> {
  const needed: number[] = []
  for (const id of ids) {
    if (!Number.isInteger(id) || id <= 0) continue
    if (nativeDecalCache.has(id) || missingNativeDecals.has(id) || inflightNativeDecals.has(id)) continue
    needed.push(id)
  }
  if (!needed.length) {
    const waiting = [...ids].map((id) => inflightNativeDecals.get(id)).filter(Boolean) as Promise<void>[]
    if (waiting.length) await Promise.all(waiting)
    return false
  }

  let loadedAny = false
  await Promise.all(
    needed.map((id) => {
      const job = (async () => {
        try {
          const res = await api<{ bounds: [number, number, number, number]; png: string }>(
            `/livery-documents/native-decals/${id}`,
          )
          if (!res?.png || !Array.isArray(res.bounds) || res.bounds.length !== 4) {
            missingNativeDecals.add(id)
            return
          }
          const src = 'data:image/png;base64,' + res.png
          const image = await decodeDataImage(src)
          if (!image) {
            missingNativeDecals.add(id)
            return
          }
          nativeDecalCache.set(id, { image, src, bounds: res.bounds })
          loadedAny = true
        } catch {
          missingNativeDecals.add(id)
        } finally {
          inflightNativeDecals.delete(id)
        }
      })()
      inflightNativeDecals.set(id, job)
      return job
    }),
  )
  return loadedAny
}

export function getCachedNativeDecalSrc(id: number): string | null {
  return nativeDecalCache.get(id)?.src ?? null
}

export async function ensureNativeDecalSrc(id: number): Promise<string | null> {
  const hit = nativeDecalCache.get(id)
  if (hit) return hit.src
  await ensureNativeDecalsLoaded([id])
  return nativeDecalCache.get(id)?.src ?? null
}

export function collectShapeIds(layers: Layer[], out = new Set<number>()): Set<number> {
  for (const node of layers) {
    if (!node || node.hidden) continue
    if (node.type === 'group') {
      if (Array.isArray(node.children)) collectShapeIds(node.children, out)
    } else if (typeof node.type === 'number' && !node.native_word) {
      out.add(node.type)
    }
  }
  return out
}

export function collectNativeDecalIds(layers: Layer[], out = new Set<number>()): Set<number> {
  for (const node of layers) {
    if (!node || node.hidden) continue
    if (node.type === 'group') {
      if (Array.isArray(node.children)) collectNativeDecalIds(node.children, out)
    } else if (typeof node.type === 'number' && node.native_word === 0x8000) {
      out.add(node.type)
    }
  }
  return out
}

function flattenLeavesLocal(nodes: Layer[], prefix: Path, parent: DOMMatrix, out: FlatLeaf[]): boolean {
  let hasMask = false
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i]
    if (!node || node.hidden) continue
    const path = [...prefix, i]
    const pose = parent.multiply(localMatrix(node))
    if (node.type === 'group') {
      if (Array.isArray(node.children)) {
        if (flattenLeavesLocal(node.children, path, pose, out)) hasMask = true
      }
    } else {
      if (node.is_mask) hasMask = true
      out.push({ node, path, pose })
    }
  }
  return hasMask
}

interface CachedGroupFlatten {
  leaves: FlatLeaf[]
  hasMask: boolean
}

const groupFlattenCache = new WeakMap<Layer[], CachedGroupFlatten>()

function flattenGroupChildrenCached(children: Layer[], topIdx: number): CachedGroupFlatten {
  const hit = groupFlattenCache.get(children)
  if (hit) return hit
  const leaves: FlatLeaf[] = []
  const hasMask = flattenLeavesLocal(children, [topIdx], new DOMMatrix(), leaves)
  const entry: CachedGroupFlatten = { leaves, hasMask }
  groupFlattenCache.set(children, entry)
  return entry
}

/**
 * Build top-level draw list:
 * - Mask-free large groups (>=48 leaves, or >=8 leaves when actively moving) collapse into O(1) cached sprites.
 * - Mask-bearing large groups are split at each mask leaf so contiguous non-mask runs (>=48 leaves) STILL render
 *   via O(1) cached sprites while mask leaves stay exact `destination-out` operations in draw order!
 * - Memoizes local-space flattening per immutable `children` reference (O(1) WeakMap hit during 60fps drags).
 */
function buildDrawItems(layers: Layer[], movingPaths?: Path[]): DrawItem[] {
  const items: DrawItem[] = []
  for (let i = 0; i < layers.length; i++) {
    const node = layers[i]
    if (!node || node.hidden) continue
    const pose = localMatrix(node)
    const topPath: Path = [i]
    const isMovingTop = Boolean(
      movingPaths?.length && movingPaths.some((p) => p.length === 1 && p[0] === i),
    )
    const hasMovingDescendant = Boolean(
      movingPaths?.length && movingPaths.some((p) => p.length > 1 && p[0] === i),
    )
    if (node.type === 'group' && Array.isArray(node.children)) {
      const { leaves: cachedLeaves, hasMask } = flattenGroupChildrenCached(node.children, i)
      // Remap top index only if the group was reordered to a different top-level slot while keeping children ref
      const needsRemap = cachedLeaves.length > 0 && cachedLeaves[0].path[0] !== i
      const localLeaves = needsRemap
        ? cachedLeaves.map((leaf) => ({ ...leaf, path: [i, ...leaf.path.slice(1)] }))
        : cachedLeaves
      if (hasMovingDescendant && !isMovingTop) {
        for (const leaf of localLeaves) {
          items.push({ kind: 'leaf', leaf: { ...leaf, pose: pose.multiply(leaf.pose) } })
        }
        continue
      }
      const threshold = isMovingTop ? INTERACTIVE_GROUP_SPRITE_MIN : LARGE_GROUP_THRESHOLD
      if (!hasMask) {
        if (localLeaves.length >= threshold) {
          items.push({ kind: 'group_sprite', node, path: topPath, pose, leaves: localLeaves, runIndex: 0 })
        } else {
          for (const leaf of localLeaves) {
            items.push({ kind: 'leaf', leaf: { ...leaf, pose: pose.multiply(leaf.pose) } })
          }
        }
      } else {
        let runIdx = 0
        let run: FlatLeaf[] = []
        const flushRun = () => {
          if (!run.length) return
          if (run.length >= LARGE_GROUP_THRESHOLD) {
            items.push({ kind: 'group_sprite', node, path: topPath, pose, leaves: run, runIndex: runIdx })
          } else {
            for (const leaf of run) {
              items.push({ kind: 'leaf', leaf: { ...leaf, pose: pose.multiply(leaf.pose) } })
            }
          }
          runIdx += 1
          run = []
        }
        for (const leaf of localLeaves) {
          if (leaf.node.is_mask) {
            flushRun()
            items.push({ kind: 'leaf', leaf: { ...leaf, pose: pose.multiply(leaf.pose) } })
          } else {
            run.push(leaf)
          }
        }
        flushRun()
      }
    } else {
      items.push({ kind: 'leaf', leaf: { node, path: topPath, pose } })
    }
  }
  return items
}

function pathMatchesAny(itemPath: Path, targets: Path[]): boolean {
  for (const t of targets) {
    if (t.length <= itemPath.length && t.every((seg, idx) => itemPath[idx] === seg)) return true
  }
  return false
}

let softScratch: HTMLCanvasElement | null = null
let softScratchCtx: CanvasRenderingContext2D | null = null

function drawLeaf(ctx: CanvasRenderingContext2D, leaf: FlatLeaf, baseMatrix: DOMMatrix): void {
  const { node, pose } = leaf
  const alpha = node.is_mask ? 1 : Math.max(0, Math.min(1, (node.alpha ?? 255) / 255))
  if (alpha <= 0) return

  const shapeId = typeof node.type === 'number' ? node.type : -1
  const full = baseMatrix.multiply(pose)

  if (node.native_word) {
    if (node.native_word !== 0x8000) return
    const decal = nativeDecalCache.get(shapeId)
    if (!decal) return
    const [bx, by, bw, bh] = decal.bounds
    ctx.save()
    ctx.setTransform(full.a, full.b, full.c, full.d, full.e, full.f)
    ctx.globalCompositeOperation = node.is_mask ? 'destination-out' : 'source-over'
    ctx.globalAlpha = alpha
    // Native decals have uv.y = 0 at local +maxY, so flip Y locally before drawing upright PNG.
    ctx.scale(1, -1)
    ctx.drawImage(decal.image, bx, -(by + bh), bw, bh)
    ctx.restore()
    return
  }

  const cached = shapeCache.get(shapeId)

  ctx.save()
  ctx.setTransform(full.a, full.b, full.c, full.d, full.e, full.f)
  ctx.globalCompositeOperation = node.is_mask ? 'destination-out' : 'source-over'
  ctx.globalAlpha = alpha

  const color = node.is_mask ? '#000000' : hexColorOf(node.color)

  if (shapeId === FEATHER_WORD && !node.is_mask) {
    const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, 64)
    grad.addColorStop(0, color)
    grad.addColorStop(1, color + '00')
    ctx.fillStyle = grad
    ctx.fill(cached?.path ?? FALLBACK_UNIT_RECT, 'nonzero')
  } else if (cached?.coverageImage && cached.coverageBounds) {
    const [bx, by, bw, bh] = cached.coverageBounds
    const img = cached.coverageImage
    if (!softScratch) {
      softScratch = document.createElement('canvas')
      softScratchCtx = softScratch.getContext('2d')
    }
    if (softScratch && softScratchCtx) {
      if (softScratch.width !== img.naturalWidth || softScratch.height !== img.naturalHeight) {
        softScratch.width = Math.max(1, img.naturalWidth)
        softScratch.height = Math.max(1, img.naturalHeight)
      }
      softScratchCtx.clearRect(0, 0, softScratch.width, softScratch.height)
      softScratchCtx.globalCompositeOperation = 'source-over'
      softScratchCtx.drawImage(img, 0, 0)
      softScratchCtx.globalCompositeOperation = 'source-in'
      softScratchCtx.fillStyle = color
      softScratchCtx.fillRect(0, 0, softScratch.width, softScratch.height)
      ctx.drawImage(softScratch, bx, by, bw, bh)
    } else {
      ctx.fillStyle = color
      ctx.fill(cached.path, 'nonzero')
    }
  } else {
    ctx.fillStyle = color
    ctx.fill(cached?.path ?? FALLBACK_UNIT_RECT, 'nonzero')
  }

  ctx.restore()
}

function estimateLocalBounds(leaves: FlatLeaf[]): [number, number, number, number] {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const { node, pose } of leaves) {
    const id = typeof node.type === 'number' ? node.type : -1
    let x0 = -64
    let y0 = -64
    let x1 = 64
    let y1 = 64
    if (node.native_word === 0x8000) {
      const decal = nativeDecalCache.get(id)
      if (decal) {
        x0 = decal.bounds[0]
        y0 = decal.bounds[1]
        x1 = decal.bounds[0] + decal.bounds[2]
        y1 = decal.bounds[1] + decal.bounds[3]
      } else {
        x0 = -112
        y0 = -112
        x1 = 112
        y1 = 112
      }
    } else {
      const cached = shapeCache.get(id)
      if (cached) {
        ;[x0, y0, x1, y1] = cached.bounds
      }
    }
    const corners: [number, number][] = [
      [x0, y0],
      [x1, y0],
      [x1, y1],
      [x0, y1],
    ]
    for (const [cx, cy] of corners) {
      const px = pose.a * cx + pose.c * cy + pose.e
      const py = pose.b * cx + pose.d * cy + pose.f
      if (px < minX) minX = px
      if (px > maxX) maxX = px
      if (py < minY) minY = py
      if (py > maxY) maxY = py
    }
  }
  if (!Number.isFinite(minX)) return [-64, -64, 128, 128]
  const pad = 4
  return [minX - pad, minY - pad, Math.max(1, maxX - minX + pad * 2), Math.max(1, maxY - minY + pad * 2)]
}

function areGroupSpriteAssetsReady(leaves: FlatLeaf[]): boolean {
  for (let i = 0; i < leaves.length; i++) {
    const node = leaves[i].node
    if (node.type === 'group') continue
    const id = typeof node.type === 'number' ? node.type : 0
    if (!Number.isFinite(id) || id <= 0) continue
    if (node.native_word === 0x8000) {
      if (!nativeDecalCache.has(id) && !missingNativeDecals.has(id)) return false
    } else if (!shapeCache.has(id) && !missingShapes.has(id)) {
      return false
    }
  }
  return true
}

async function ensureGroupSprite(
  childrenRef: Layer[],
  runIndex: number,
  leaves: FlatLeaf[],
  tier: QualityTier,
  isStale: () => boolean,
): Promise<GroupSpriteEntry | null> {
  const existing = getGroupSprite(childrenRef, runIndex, tier)
  if (existing && existing.leafCount === leaves.length) return existing

  const [minX, minY, worldW, worldH] = estimateLocalBounds(leaves)
  const maxDim = tier === 'fast' ? 1024 : tier === 'balanced' ? 1536 : 2048
  const scale = Math.min(maxDim / Math.max(worldW, worldH), tier === 'sharp' ? 12 : 4)
  const pxW = Math.max(16, Math.min(maxDim, Math.ceil(worldW * scale)))
  const pxH = Math.max(16, Math.min(maxDim, Math.ceil(worldH * scale)))

  const canvas = document.createElement('canvas')
  canvas.width = pxW
  canvas.height = pxH
  const ctx = canvas.getContext('2d')!
  const sx = pxW / worldW
  const sy = pxH / worldH
  const base = new DOMMatrix([sx, 0, 0, sy, -minX * sx, -minY * sy])

  let sliceStart = performance.now()
  for (let i = 0; i < leaves.length; i++) {
    drawLeaf(ctx, leaves[i], base)
    if ((i & 255) === 255 && performance.now() - sliceStart > TIME_SLICE_MS) {
      await yieldToMainThread()
      if (isStale()) return null
      sliceStart = performance.now()
    }
  }

  const entry: GroupSpriteEntry = { canvas, minX, minY, worldW, worldH, tier, leafCount: leaves.length }
  if (areGroupSpriteAssetsReady(leaves)) {
    setGroupSprite(childrenRef, runIndex, entry)
  }
  return entry
}

function ensureGroupSpriteSync(
  childrenRef: Layer[],
  runIndex: number,
  leaves: FlatLeaf[],
  tier: QualityTier,
): GroupSpriteEntry | null {
  const existing = getGroupSprite(childrenRef, runIndex, tier)
  if (existing && existing.leafCount === leaves.length) return existing
  if (leaves.length > 512) return null

  const [minX, minY, worldW, worldH] = estimateLocalBounds(leaves)
  const maxDim = tier === 'fast' ? 768 : tier === 'balanced' ? 1280 : 1536
  const scale = Math.min(maxDim / Math.max(worldW, worldH), tier === 'sharp' ? 12 : 4)
  const pxW = Math.max(16, Math.min(maxDim, Math.ceil(worldW * scale)))
  const pxH = Math.max(16, Math.min(maxDim, Math.ceil(worldH * scale)))

  const canvas = document.createElement('canvas')
  canvas.width = pxW
  canvas.height = pxH
  const ctx = canvas.getContext('2d')!
  const sx = pxW / worldW
  const sy = pxH / worldH
  const base = new DOMMatrix([sx, 0, 0, sy, -minX * sx, -minY * sy])
  for (let i = 0; i < leaves.length; i++) {
    drawLeaf(ctx, leaves[i], base)
  }
  const entry: GroupSpriteEntry = { canvas, minX, minY, worldW, worldH, tier, leafCount: leaves.length }
  if (areGroupSpriteAssetsReady(leaves)) {
    setGroupSprite(childrenRef, runIndex, entry)
  }
  return entry
}

type PixelRect = [number, number, number, number] // [x, y, w, h]

function coalescePixelRects(rects: PixelRect[], gapPx = 24, maxRects = 12): PixelRect[] {
  if (rects.length <= 1) return rects
  const list: PixelRect[] = rects.map((r) => [r[0], r[1], r[2], r[3]])
  let mergedAny = true
  while (mergedAny) {
    mergedAny = false
    for (let i = 0; i < list.length; i++) {
      const a = list[i]
      for (let j = i + 1; j < list.length; j++) {
        const b = list[j]
        const overlapX = a[0] - gapPx <= b[0] + b[2] && b[0] - gapPx <= a[0] + a[2]
        const overlapY = a[1] - gapPx <= b[1] + b[3] && b[1] - gapPx <= a[1] + a[3]
        if (overlapX && overlapY) {
          list[i] = unionPixelRects(a, b)!
          list.splice(j, 1)
          mergedAny = true
          break
        }
      }
      if (mergedAny) break
    }
  }
  while (list.length > maxRects) {
    let bestI = 0
    let bestJ = 1
    let bestWaste = Infinity
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const u = unionPixelRects(list[i], list[j])!
        const waste = u[2] * u[3] - list[i][2] * list[i][3] - list[j][2] * list[j][3]
        if (waste < bestWaste) {
          bestWaste = waste
          bestI = i
          bestJ = j
        }
      }
    }
    list[bestI] = unionPixelRects(list[bestI], list[bestJ])!
    list.splice(bestJ, 1)
  }
  return list
}

function computeMovingItemRects(
  items: DrawItem[],
  movingIndices: number[],
  base: DOMMatrix,
  maxW: number,
  maxH: number,
): PixelRect[] {
  const out: PixelRect[] = []
  for (const idx of movingIndices) {
    const r = computeItemsSectionRect(items, idx, idx, base, maxW, maxH)
    if (r) out.push(r)
  }
  return coalescePixelRects(out, 16, 12)
}

function unionPixelRects(a: PixelRect | null, b: PixelRect | null): PixelRect | null {
  if (!a) return b
  if (!b) return a
  const x0 = Math.min(a[0], b[0])
  const y0 = Math.min(a[1], b[1])
  const x1 = Math.max(a[0] + a[2], b[0] + b[2])
  const y1 = Math.max(a[1] + a[3], b[1] + b[3])
  return [x0, y0, Math.max(1, x1 - x0), Math.max(1, y1 - y0)]
}

function computeItemsSectionRect(
  items: DrawItem[],
  startIdx: number,
  endIdx: number,
  base: DOMMatrix,
  maxW: number,
  maxH: number,
): PixelRect | null {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity

  const addLocalBox = (mat: DOMMatrix, x0: number, y0: number, x1: number, y1: number) => {
    const pts: [number, number][] = [
      [x0, y0],
      [x1, y0],
      [x1, y1],
      [x0, y1],
    ]
    for (const [cx, cy] of pts) {
      const px = mat.a * cx + mat.c * cy + mat.e
      const py = mat.b * cx + mat.d * cy + mat.f
      if (!Number.isFinite(px) || !Number.isFinite(py)) return
      if (px < minX) minX = px
      if (px > maxX) maxX = px
      if (py < minY) minY = py
      if (py > maxY) maxY = py
    }
  }

  for (let i = startIdx; i <= endIdx; i++) {
    const it = items[i]
    if (it.kind === 'group_sprite') {
      const full = base.multiply(it.pose)
      const sprite = getGroupSprite(it.node.children, it.runIndex)
      if (sprite) {
        addLocalBox(full, sprite.minX, sprite.minY, sprite.minX + sprite.worldW, sprite.minY + sprite.worldH)
      } else {
        const [bx, by, bw, bh] = estimateLocalBounds(it.leaves)
        addLocalBox(full, bx, by, bx + bw, by + bh)
      }
    } else {
      const { node, pose } = it.leaf
      const full = base.multiply(pose)
      const id = typeof node.type === 'number' ? node.type : -1
      if (node.native_word === 0x8000) {
        const decal = nativeDecalCache.get(id)
        if (decal) {
          const [bx, by, bw, bh] = decal.bounds
          addLocalBox(full, bx, by, bx + bw, by + bh)
        } else {
          addLocalBox(full, -120, -120, 120, 120)
        }
      } else {
        const cached = shapeCache.get(id)
        const [x0, y0, x1, y1] = cached?.bounds ?? [-120, -120, 120, 120]
        addLocalBox(full, x0, y0, x1, y1)
      }
    }
  }

  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return null
  const x0 = Math.max(0, Math.floor(minX) - DIRTY_RECT_PAD_PX)
  const y0 = Math.max(0, Math.floor(minY) - DIRTY_RECT_PAD_PX)
  const x1 = Math.min(maxW, Math.ceil(maxX) + DIRTY_RECT_PAD_PX)
  const y1 = Math.min(maxH, Math.ceil(maxY) + DIRTY_RECT_PAD_PX)
  if (x1 <= x0 || y1 <= y0) return null
  return [x0, y0, x1 - x0, y1 - y0]
}

function blitGroupSprite(
  ctx: CanvasRenderingContext2D,
  sprite: GroupSpriteEntry,
  pose: DOMMatrix,
  baseMatrix: DOMMatrix,
): void {
  const full = baseMatrix.multiply(pose)
  ctx.save()
  ctx.setTransform(full.a, full.b, full.c, full.d, full.e, full.f)
  ctx.globalCompositeOperation = 'source-over'
  ctx.globalAlpha = 1
  ctx.drawImage(sprite.canvas, sprite.minX, sprite.minY, sprite.worldW, sprite.worldH)
  ctx.restore()
}

interface SectionRenderCache {
  canvas: HTMLCanvasElement
  ctx: CanvasRenderingContext2D
  maskImage: HTMLImageElement | null
  maskData: ImageData | null
  maskUrl: string | null
  maskPromise: Promise<void> | null
  bounds: [number, number, number, number]
  /** Destination window inside plane's full atlas canvas */
  dx: number
  dy: number
  dw: number
  dh: number
  /** Backing pixel resolution of cache.canvas (equals dw/dh normally, or 4096-wide in sharp detail mode!) */
  cw: number
  ch: number
  isDetailMode: boolean
  dragKey: string | null
  belowCanvas: HTMLCanvasElement | null
  aboveCanvas: HTMLCanvasElement | null
  aboveHasMask: boolean
  lastMovingRects: PixelRect[] | null
  pendingDirtyRects: PixelRect[] | null
  uploadScratchPool: Array<{ canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D }>
  epoch: number
  bakedEpoch: number
}

export interface DetailUniformState {
  plane: number
  uvBounds: [number, number, number, number]
}

export class LiveryAtlasBaker {
  private layout: LiveryLayoutSpec
  private quality: QualityTier
  private atlasW: number
  private atlasH: number
  private glassAtlasW: number
  private glassAtlasH: number
  private paintCanvas: HTMLCanvasElement
  private paintCtx: CanvasRenderingContext2D
  private glassCanvas: HTMLCanvasElement
  private glassCtx: CanvasRenderingContext2D
  private detailPlaceholder: HTMLCanvasElement
  private detailMaskFallbackWhite: HTMLCanvasElement

  public readonly paintTexture: T.CanvasTexture
  public readonly glassTexture: T.CanvasTexture
  public readonly detailTexture: T.CanvasTexture
  public readonly detailMaskTexture: T.Texture

  private sections = new Map<SectionId, SectionRenderCache>()
  private sectionSpecs = new Map<SectionId, LiverySectionSpec>()
  private layersBySection = new Map<SectionId, Layer[]>()
  private activeDetailSection: SectionId | null = null
  private detailBoundSection: SectionId | null = null
  private detailMaskImageRef: HTMLImageElement | HTMLCanvasElement | null = null
  private detailDirtyUpload = false
  private pendingDetailMipmapRestore = false
  private interactivePlanes = new Set<0 | 1>()
  private dirtyPaintCanvasSections = new Set<SectionId>()
  private dirtySubUploads = new Map<0 | 1, Set<SectionId>>()
  private pendingMipmapRestores = new Set<0 | 1>()
  private qualityGen = 0
  private disposed = false

  public setMaxAnisotropy(maxAniso: number): void {
    const clamped = Math.max(1, Math.min(16, Math.floor(maxAniso || 8)))
    this.paintTexture.anisotropy = clamped
    this.glassTexture.anisotropy = clamped
    this.detailTexture.anisotropy = clamped
  }

  public getDetailUniformState(): DetailUniformState {
    if (this.quality !== 'sharp' || !this.detailBoundSection) {
      return { plane: 0, uvBounds: [0, 0, 1, 1] }
    }
    const spec = this.sectionSpecs.get(this.detailBoundSection)
    const cache = this.sections.get(this.detailBoundSection)
    if (!spec || !cache || !cache.isDetailMode) {
      return { plane: 0, uvBounds: [0, 0, 1, 1] }
    }
    const [srcW, srcH] = this.layout.atlas_size_px
    const [l, t, r, b] = spec.atlas_bounds_inclusive_xyxy
    const u0 = l / Math.max(1, srcW)
    const v0 = t / Math.max(1, srcH)
    const uSpan = Math.max(1e-6, (r - l + 1) / Math.max(1, srcW))
    const vSpan = Math.max(1e-6, (b - t + 1) / Math.max(1, srcH))
    return {
      plane: spec.plane === 0 ? 1 : 2,
      uvBounds: [u0, v0, 1 / uSpan, 1 / vSpan],
    }
  }

  private sectionOverlapsAny(sectionId: SectionId): boolean {
    const spec = this.sectionSpecs.get(sectionId)
    if (!spec) return false
    const [l1, t1, r1, b1] = spec.atlas_bounds_inclusive_xyxy
    for (const [id, other] of this.sectionSpecs) {
      if (id === sectionId || other.plane !== spec.plane) continue
      const [l2, t2, r2, b2] = other.atlas_bounds_inclusive_xyxy
      if (l1 <= r2 && r1 >= l2 && t1 <= b2 && b1 >= t2) return true
    }
    return false
  }

  private releaseUploadScratchPool(cache: SectionRenderCache): void {
    if (cache.uploadScratchPool.length === 0) return
    for (const slot of cache.uploadScratchPool) {
      slot.canvas.width = 0
      slot.canvas.height = 0
    }
    cache.uploadScratchPool = []
  }

  private releaseScratchCanvases(cache: SectionRenderCache, keepUploadScratch = false): void {
    if (cache.belowCanvas) {
      cache.belowCanvas.width = 0
      cache.belowCanvas.height = 0
      cache.belowCanvas = null
    }
    if (cache.aboveCanvas) {
      cache.aboveCanvas.width = 0
      cache.aboveCanvas.height = 0
      cache.aboveCanvas = null
    }
    if (!keepUploadScratch) {
      this.releaseUploadScratchPool(cache)
    }
  }

  private wantsDetailFor(sectionId: SectionId): boolean {
    if (this.quality !== 'sharp' || this.activeDetailSection !== sectionId) return false
    const spec = this.sectionSpecs.get(sectionId)
    if (!spec) return false
    const overlaps = this.sectionOverlapsAny(sectionId)
    if (!overlaps) return true
    if (!spec.mask_url) return false
    const cache = this.sections.get(sectionId)
    if (cache && cache.maskUrl === spec.mask_url && !cache.maskPromise && !cache.maskImage) {
      return false
    }
    return true
  }

  private unbindDetailTexture(): void {
    if (!this.detailBoundSection) return
    this.detailBoundSection = null
    this.detailMaskImageRef = null
    this.detailDirtyUpload = false
    this.pendingDetailMipmapRestore = false
    this.detailTexture.dispose()
    this.detailTexture.image = this.detailPlaceholder
    this.detailTexture.needsUpdate = true
    this.detailMaskTexture.dispose()
    this.detailMaskTexture.image = this.detailPlaceholder
    this.detailMaskTexture.needsUpdate = true
  }

  private bindDetailTexture(sectionId: SectionId, cache: SectionRenderCache): void {
    // Wait until maskImage is loaded when section overlaps another section's bbox
    if (!cache.maskImage && this.sectionOverlapsAny(sectionId)) {
      this.unbindDetailTexture()
      return
    }
    const needsRebind =
      this.detailBoundSection !== sectionId ||
      this.detailTexture.image !== cache.canvas
    const nextMaskImg = cache.maskImage || this.detailMaskFallbackWhite
    const needsMaskRebind = this.detailMaskImageRef !== nextMaskImg
    this.detailBoundSection = sectionId
    if (needsRebind) {
      this.detailTexture.dispose()
      this.detailTexture.image = cache.canvas
      this.detailTexture.needsUpdate = true
      this.detailDirtyUpload = false
    }
    if (needsMaskRebind) {
      this.detailMaskImageRef = nextMaskImg
      this.detailMaskTexture.dispose()
      this.detailMaskTexture.image = nextMaskImg
      this.detailMaskTexture.needsUpdate = true
    }
  }

  public async setActiveDetailSection(sectionId: SectionId | null): Promise<boolean> {
    if (this.disposed) return false
    const nextSec = sectionId && this.sectionSpecs.has(sectionId) ? sectionId : null
    if (this.activeDetailSection === nextSec) return false
    const prevSec = this.activeDetailSection
    this.activeDetailSection = nextSec

    if (this.quality !== 'sharp') return false

    // Release previous detail section's 4K backing canvas by downsampling its own strictly mask-clipped pixels
    let prevNeedsRebake: SectionId | null = null
    if (prevSec) {
      const prevSpec = this.sectionSpecs.get(prevSec)
      const prevCache = this.sections.get(prevSec)
      if (prevSpec && prevCache && prevCache.isDetailMode) {
        const hasCompleteDetailFrame = prevCache.bakedEpoch === prevCache.epoch
        prevCache.epoch += 1
        this.unbindDetailTexture()
        const dw = prevCache.dw
        const dh = prevCache.dh
        let tmp: HTMLCanvasElement | null = null
        if (
          hasCompleteDetailFrame &&
          prevCache.canvas.width > 0 &&
          prevCache.canvas.height > 0 &&
          dw > 0 &&
          dh > 0
        ) {
          tmp = document.createElement('canvas')
          tmp.width = dw
          tmp.height = dh
          const tmpCtx = tmp.getContext('2d')
          if (tmpCtx) {
            tmpCtx.imageSmoothingEnabled = true
            tmpCtx.imageSmoothingQuality = 'high'
            tmpCtx.drawImage(prevCache.canvas, 0, 0, dw, dh)
          } else {
            tmp.width = 0
            tmp.height = 0
            tmp = null
          }
        }
        // Shrink prevCache back to normal atlas window resolution to free ~22MB RAM immediately
        prevCache.canvas.width = dw
        prevCache.canvas.height = dh
        prevCache.cw = dw
        prevCache.ch = dh
        prevCache.isDetailMode = false
        prevCache.dragKey = null
        prevCache.lastMovingRects = null
        prevCache.pendingDirtyRects = null
        this.releaseScratchCanvases(prevCache)
        prevCache.ctx.setTransform(1, 0, 0, 1, 0, 0)
        prevCache.ctx.clearRect(0, 0, dw, dh)
        if (hasCompleteDetailFrame && tmp) {
          prevCache.ctx.drawImage(tmp, 0, 0)
          tmp.width = 0
          tmp.height = 0
          prevCache.bakedEpoch = prevCache.epoch
          this.flushSectionToTargetCanvas(prevSpec.plane, prevSec)
          if (prevSpec.plane === 0) this.paintTexture.needsUpdate = true
          else this.glassTexture.needsUpdate = true
        } else {
          if (tmp) {
            tmp.width = 0
            tmp.height = 0
          }
          prevCache.bakedEpoch = 0
          this.dirtyPaintCanvasSections.delete(prevSec)
          this.dirtySubUploads.get(prevSpec.plane)?.delete(prevSec)
          prevNeedsRebake = prevSec
        }
      }
    }

    if (prevNeedsRebake) {
      void this.bakeSection(prevNeedsRebake)
    }

    if (nextSec && this.wantsDetailFor(nextSec)) {
      await this.bakeSection(nextSec)
      return true
    }
    this.unbindDetailTexture()
    return true
  }

  public getSectionPreviewCanvas(sectionId: SectionId): HTMLCanvasElement | null {
    return this.sections.get(sectionId)?.canvas ?? null
  }

  private buildUploadPatches(
    cache: SectionRenderCache,
    offsetX: number,
    offsetY: number,
  ): Array<{ dx: number; dy: number; canvas: HTMLCanvasElement }> {
    const rects = cache.pendingDirtyRects
    cache.pendingDirtyRects = null
    if (!rects || rects.length === 0) {
      return [{ dx: offsetX, dy: offsetY, canvas: cache.canvas }]
    }
    const totalArea = rects.reduce((s, r) => s + r[2] * r[3], 0)
    if (
      (rects.length === 1 && rects[0][2] >= cache.cw && rects[0][3] >= cache.ch) ||
      totalArea > cache.cw * cache.ch * 0.72
    ) {
      return [{ dx: offsetX, dy: offsetY, canvas: cache.canvas }]
    }
    const patches: Array<{ dx: number; dy: number; canvas: HTMLCanvasElement }> = []
    for (let i = 0; i < rects.length; i++) {
      const [rx, ry, rw, rh] = rects[i]
      let slot = cache.uploadScratchPool[i]
      if (!slot) {
        const c = document.createElement('canvas')
        const ctx = c.getContext('2d')
        if (!ctx) return [{ dx: offsetX, dy: offsetY, canvas: cache.canvas }]
        slot = { canvas: c, ctx }
        cache.uploadScratchPool.push(slot)
      }
      if (slot.canvas.width !== rw) slot.canvas.width = rw
      if (slot.canvas.height !== rh) slot.canvas.height = rh
      slot.ctx.clearRect(0, 0, rw, rh)
      slot.ctx.drawImage(cache.canvas, rx, ry, rw, rh, 0, 0, rw, rh)
      patches.push({ dx: offsetX + rx, dy: offsetY + ry, canvas: slot.canvas })
    }
    return patches
  }

  public consumeDirtyDetailUploads(): Array<{ dx: number; dy: number; canvas: HTMLCanvasElement }> {
    if (!this.detailDirtyUpload || !this.detailBoundSection) return []
    this.detailDirtyUpload = false
    const cache = this.sections.get(this.detailBoundSection)
    if (!cache || !cache.isDetailMode) return []
    return this.buildUploadPatches(cache, 0, 0)
  }

  public consumeDetailMipmapRestore(): boolean {
    if (!this.pendingDetailMipmapRestore) return false
    this.pendingDetailMipmapRestore = false
    const secId = this.detailBoundSection
    if (secId) {
      const spec = this.sectionSpecs.get(secId)
      const cache = this.sections.get(secId)
      if (cache && (!spec || !this.interactivePlanes.has(spec.plane))) {
        this.releaseUploadScratchPool(cache)
      }
    }
    return Boolean(secId)
  }

  public consumeDirtySubUploads(plane: 0 | 1): Array<{ dx: number; dy: number; canvas: HTMLCanvasElement }> {
    const set = this.dirtySubUploads.get(plane)
    if (!set || set.size === 0) return []
    const list: Array<{ dx: number; dy: number; canvas: HTMLCanvasElement }> = []
    for (const secId of set) {
      const cache = this.sections.get(secId)
      if (!cache || cache.isDetailMode) continue
      list.push(...this.buildUploadPatches(cache, cache.dx, cache.dy))
    }
    set.clear()
    return list
  }

  public consumeMipmapRestores(): Array<0 | 1> {
    if (this.pendingMipmapRestores.size === 0) return []
    const list = Array.from(this.pendingMipmapRestores)
    this.pendingMipmapRestores.clear()
    for (const plane of list) {
      if (this.interactivePlanes.has(plane)) continue
      for (const [secId, spec] of this.sectionSpecs) {
        if (spec.plane !== plane) continue
        const cache = this.sections.get(secId)
        if (cache) this.releaseUploadScratchPool(cache)
      }
    }
    return list
  }

  public flushDirtyPlaneCanvas(plane: 0 | 1): void {
    const toFlush: SectionId[] = []
    for (const secId of this.dirtyPaintCanvasSections) {
      const spec = this.sectionSpecs.get(secId)
      if (spec && spec.plane === plane) toFlush.push(secId)
    }
    for (const secId of toFlush) {
      if (this.dirtyPaintCanvasSections.has(secId)) {
        this.flushSectionToTargetCanvas(plane, secId)
      }
    }
  }

  constructor(layout: LiveryLayoutSpec, quality: QualityTier = 'balanced') {
    this.layout = layout
    this.quality = quality
    const { w, h } = this.computeAtlasDimensions(quality)
    const { w: gw, h: gh } = this.computeGlassAtlasDimensions(quality)
    this.atlasW = w
    this.atlasH = h
    this.glassAtlasW = gw
    this.glassAtlasH = gh

    this.paintCanvas = document.createElement('canvas')
    this.paintCanvas.width = w
    this.paintCanvas.height = h
    this.paintCtx = this.paintCanvas.getContext('2d')!

    this.glassCanvas = document.createElement('canvas')
    this.glassCanvas.width = gw
    this.glassCanvas.height = gh
    this.glassCtx = this.glassCanvas.getContext('2d')!

    this.detailPlaceholder = document.createElement('canvas')
    this.detailPlaceholder.width = 1
    this.detailPlaceholder.height = 1

    this.detailMaskFallbackWhite = document.createElement('canvas')
    this.detailMaskFallbackWhite.width = 1
    this.detailMaskFallbackWhite.height = 1
    const mwCtx = this.detailMaskFallbackWhite.getContext('2d')!
    mwCtx.fillStyle = '#FFFFFF'
    mwCtx.fillRect(0, 0, 1, 1)

    this.paintTexture = new T.CanvasTexture(this.paintCanvas)
    this.paintTexture.flipY = false
    this.paintTexture.colorSpace = T.SRGBColorSpace
    this.paintTexture.anisotropy = 16
    this.paintTexture.generateMipmaps = true

    this.glassTexture = new T.CanvasTexture(this.glassCanvas)
    this.glassTexture.flipY = false
    this.glassTexture.colorSpace = T.SRGBColorSpace
    this.glassTexture.anisotropy = 16
    this.glassTexture.generateMipmaps = true

    this.detailTexture = new T.CanvasTexture(this.detailPlaceholder)
    this.detailTexture.flipY = false
    this.detailTexture.colorSpace = T.SRGBColorSpace
    this.detailTexture.anisotropy = 16
    this.detailTexture.generateMipmaps = true

    this.detailMaskTexture = new T.Texture(this.detailPlaceholder)
    this.detailMaskTexture.flipY = false
    this.detailMaskTexture.generateMipmaps = false
    this.detailMaskTexture.minFilter = T.NearestFilter
    this.detailMaskTexture.magFilter = T.NearestFilter

    for (const spec of layout.sections) {
      if (spec.available) {
        this.sectionSpecs.set(spec.id, spec)
        this.ensureSectionCacheSync(spec)
        if (spec.mask_url) void this.ensureSectionCache(spec)
      }
    }
  }

  private extractSectionMaskData(
    img: HTMLImageElement,
    bounds: [number, number, number, number],
  ): ImageData | null {
    const [srcW, srcH] = this.layout.atlas_size_px
    const [l, t, r, b] = bounds
    const mw = img.naturalWidth
    const mh = img.naturalHeight
    if (mw <= 0 || mh <= 0 || srcW <= 0 || srcH <= 0) return null
    const sx = mw / srcW
    const sy = mh / srcH
    const cropX = l * sx
    const cropY = t * sy
    const cropW = Math.max(1, (r - l + 1) * sx)
    const cropH = Math.max(1, (b - t + 1) * sy)
    const scale = Math.min(1, 1024 / Math.max(cropW, cropH))
    const outW = Math.max(1, Math.round(cropW * scale))
    const outH = Math.max(1, Math.round(cropH * scale))
    const tmp = document.createElement('canvas')
    tmp.width = outW
    tmp.height = outH
    const ctx = tmp.getContext('2d', { willReadFrequently: true })
    if (!ctx) return null
    ctx.drawImage(img, cropX, cropY, cropW, cropH, 0, 0, outW, outH)
    return ctx.getImageData(0, 0, outW, outH)
  }

  public isPointInSectionMask(section: SectionId, atlasX: number, atlasY: number): boolean | null {
    const spec = this.sectionSpecs.get(section)
    if (!spec) return null
    const [l, t, r, b] = spec.atlas_bounds_inclusive_xyxy
    if (atlasX < l || atlasX > r || atlasY < t || atlasY > b) return false
    const mask = this.sections.get(section)?.maskData
    if (!mask) return null
    const bw = Math.max(1, r - l + 1)
    const bh = Math.max(1, b - t + 1)
    const u = Math.max(0, Math.min(0.999999, (atlasX - l) / bw))
    const v = Math.max(0, Math.min(0.999999, (atlasY - t) / bh))
    const px = Math.min(mask.width - 1, Math.max(0, Math.floor(u * mask.width)))
    const py = Math.min(mask.height - 1, Math.max(0, Math.floor(v * mask.height)))
    const idx = (py * mask.width + px) * 4
    return mask.data[idx + 3] > 127 && mask.data[idx] > 127
  }

  private computeAtlasDimensions(tier: QualityTier): { w: number; h: number } {
    const [srcW, srcH] = this.layout.atlas_size_px
    const targetMax = QUALITY_ATLAS_SIZE[tier]
    const aspect = srcW > 0 && srcH > 0 ? srcW / srcH : 1
    if (aspect >= 1) {
      return { w: targetMax, h: Math.max(256, Math.round(targetMax / aspect)) }
    }
    return { w: Math.max(256, Math.round(targetMax * aspect)), h: targetMax }
  }

  private computeGlassAtlasDimensions(tier: QualityTier): { w: number; h: number } {
    // Cap background glass atlas at 2048 to save ~128MB RAM/VRAM in 4K mode;
    // whichever glass face is actively edited still gets full 4096-wide detail via detailTexture!
    const [srcW, srcH] = this.layout.atlas_size_px
    const targetMax = Math.min(2048, QUALITY_ATLAS_SIZE[tier])
    const aspect = srcW > 0 && srcH > 0 ? srcW / srcH : 1
    if (aspect >= 1) {
      return { w: targetMax, h: Math.max(256, Math.round(targetMax / aspect)) }
    }
    return { w: Math.max(256, Math.round(targetMax * aspect)), h: targetMax }
  }

  public getQuality(): QualityTier {
    return this.quality
  }

  public async setQuality(tier: QualityTier): Promise<void> {
    if (this.disposed || this.quality === tier) return
    this.qualityGen += 1
    this.quality = tier
    for (const cache of this.sections.values()) {
      cache.epoch += 1
      cache.bakedEpoch = 0
      cache.dragKey = null
      cache.isDetailMode = false
      cache.lastMovingRects = null
      cache.pendingDirtyRects = null
      this.releaseScratchCanvases(cache)
    }
    this.dirtySubUploads.clear()
    this.dirtyPaintCanvasSections.clear()
    this.interactivePlanes.clear()
    this.pendingMipmapRestores.clear()
    this.unbindDetailTexture()
    // Dispose existing WebGL textures BEFORE resizing backing canvases so WebGL2 allocates fresh texStorage2D at (w, h)
    this.paintTexture.dispose()
    this.glassTexture.dispose()
    const { w, h } = this.computeAtlasDimensions(tier)
    const { w: gw, h: gh } = this.computeGlassAtlasDimensions(tier)
    this.atlasW = w
    this.atlasH = h
    this.glassAtlasW = gw
    this.glassAtlasH = gh
    this.paintCanvas.width = w
    this.paintCanvas.height = h
    this.glassCanvas.width = gw
    this.glassCanvas.height = gh
    this.paintTexture.needsUpdate = true
    this.glassTexture.needsUpdate = true
    await this.bakeAll()
  }

  public setSectionLayers(sectionId: SectionId, layers: Layer[]): void {
    this.layersBySection.set(sectionId, layers)
    const cache = this.sections.get(sectionId)
    if (cache) cache.dragKey = null
  }

  private ensureSectionCacheSync(spec: LiverySectionSpec): SectionRenderCache {
    const [srcW, srcH] = this.layout.atlas_size_px
    const planeW = spec.plane === 0 ? this.atlasW : this.glassAtlasW
    const planeH = spec.plane === 0 ? this.atlasH : this.glassAtlasH
    const sx = planeW / Math.max(1, srcW)
    const sy = planeH / Math.max(1, srcH)
    const [l, t, r, b] = spec.atlas_bounds_inclusive_xyxy
    const dx = Math.max(0, Math.min(planeW - 1, Math.floor(l * sx)))
    const dy = Math.max(0, Math.min(planeH - 1, Math.floor(t * sy)))
    const dw = Math.max(1, Math.min(planeW - dx, Math.ceil((r + 1) * sx) - dx))
    const dh = Math.max(1, Math.min(planeH - dy, Math.ceil((b + 1) * sy) - dy))

    const isDetailMode = this.wantsDetailFor(spec.id)
    let cw = dw
    let ch = dh
    if (isDetailMode) {
      const spanW = Math.max(1, r - l + 1)
      const spanH = Math.max(1, b - t + 1)
      const detailLongEdge = 4096
      const scale = detailLongEdge / Math.max(spanW, spanH)
      cw = Math.max(dw, Math.min(4096, Math.round(spanW * scale)))
      ch = Math.max(dh, Math.min(4096, Math.round(spanH * scale)))
    }

    let entry = this.sections.get(spec.id)
    if (!entry) {
      const canvas = document.createElement('canvas')
      canvas.width = cw
      canvas.height = ch
      entry = {
        canvas,
        ctx: canvas.getContext('2d')!,
        maskImage: null,
        maskData: null,
        maskUrl: null,
        maskPromise: null,
        bounds: spec.atlas_bounds_inclusive_xyxy,
        dx,
        dy,
        dw,
        dh,
        cw,
        ch,
        isDetailMode,
        dragKey: null,
        belowCanvas: null,
        aboveCanvas: null,
        aboveHasMask: false,
        lastMovingRects: null,
        pendingDirtyRects: null,
        uploadScratchPool: [],
        epoch: 0,
        bakedEpoch: 0,
      }
      this.sections.set(spec.id, entry)
    } else if (
      entry.canvas.width !== cw ||
      entry.canvas.height !== ch ||
      entry.dx !== dx ||
      entry.dy !== dy ||
      entry.dw !== dw ||
      entry.dh !== dh ||
      entry.isDetailMode !== isDetailMode
    ) {
      if (this.detailBoundSection === spec.id && (entry.canvas.width !== cw || entry.canvas.height !== ch)) {
        this.unbindDetailTexture()
      }
      if (entry.canvas.width !== cw) entry.canvas.width = cw
      if (entry.canvas.height !== ch) entry.canvas.height = ch
      entry.dx = dx
      entry.dy = dy
      entry.dw = dw
      entry.dh = dh
      entry.cw = cw
      entry.ch = ch
      entry.isDetailMode = isDetailMode
      entry.bakedEpoch = 0
      entry.dragKey = null
      this.releaseScratchCanvases(entry)
      entry.aboveHasMask = false
      entry.lastMovingRects = null
      entry.pendingDirtyRects = null
    }

    return entry
  }

  private async ensureSectionCache(spec: LiverySectionSpec): Promise<SectionRenderCache> {
    const entry = this.ensureSectionCacheSync(spec)

    if (spec.mask_url) {
      if (entry.maskUrl !== spec.mask_url) {
        const targetEntry = entry
        const urlToLoad = spec.mask_url
        const bounds = spec.atlas_bounds_inclusive_xyxy
        targetEntry.maskUrl = urlToLoad
        targetEntry.maskImage = null
        targetEntry.maskData = null
        let loadTask: Promise<void> | null = null
        loadTask = (async () => {
          try {
            const raw = await bytes(urlToLoad)
            if (this.disposed || targetEntry.maskUrl !== urlToLoad) return
            const blobUrl = URL.createObjectURL(new Blob([raw], { type: 'image/png' }))
            const img = await decodeDataImage(blobUrl)
            URL.revokeObjectURL(blobUrl)
            if (!this.disposed && targetEntry.maskUrl === urlToLoad && img) {
              targetEntry.maskImage = img
              targetEntry.maskData = this.extractSectionMaskData(img, bounds)
            }
          } catch {
            // Proceed unclipped if mask temporarily unavailable
          } finally {
            if (targetEntry.maskPromise === loadTask) targetEntry.maskPromise = null
          }
        })()
        targetEntry.maskPromise = loadTask
      }
      if (entry.maskPromise) await entry.maskPromise
    }

    if (!this.disposed && entry.isDetailMode && !entry.maskImage && this.sectionOverlapsAny(spec.id)) {
      if (this.detailBoundSection === spec.id) this.unbindDetailTexture()
      entry.isDetailMode = false
      if (entry.canvas.width !== entry.dw) entry.canvas.width = entry.dw
      if (entry.canvas.height !== entry.dh) entry.canvas.height = entry.dh
      entry.cw = entry.dw
      entry.ch = entry.dh
      entry.bakedEpoch = 0
      entry.dragKey = null
      entry.lastMovingRects = null
      entry.pendingDirtyRects = null
      this.releaseScratchCanvases(entry)
    }

    return entry
  }

  private sectionBaseMatrix(spec: LiverySectionSpec, cache: SectionRenderCache): DOMMatrix {
    const [a, b, tx, c, d, ty] = spec.editor_to_atlas
    if (cache.isDetailMode) {
      const [l, t, r, bnd] = cache.bounds
      const sx = cache.cw / Math.max(1, r - l + 1)
      const sy = cache.ch / Math.max(1, bnd - t + 1)
      return new DOMMatrix([
        a * sx,
        c * sy,
        b * sx,
        d * sy,
        (tx + 0.5 - l) * sx,
        (ty + 0.5 - t) * sy,
      ])
    }
    const [srcW, srcH] = this.layout.atlas_size_px
    const planeW = spec.plane === 0 ? this.atlasW : this.glassAtlasW
    const planeH = spec.plane === 0 ? this.atlasH : this.glassAtlasH
    const sx = planeW / Math.max(1, srcW)
    const sy = planeH / Math.max(1, srcH)
    return new DOMMatrix([
      a * sx,
      c * sy,
      b * sx,
      d * sy,
      (tx + 0.5) * sx - cache.dx,
      (ty + 0.5) * sy - cache.dy,
    ])
  }

  private clipToMask(cache: SectionRenderCache, rects?: PixelRect[] | null): void {
    if (!cache.maskImage) return
    const [srcW, srcH] = this.layout.atlas_size_px
    const [l, t, r, b] = cache.bounds
    const mw = cache.maskImage.naturalWidth
    const mh = cache.maskImage.naturalHeight
    const sx = mw / Math.max(1, srcW)
    const sy = mh / Math.max(1, srcH)
    const mX0 = l * sx
    const mY0 = t * sy
    const mW = (r - l + 1) * sx
    const mH = (b - t + 1) * sy
    const list: PixelRect[] = rects && rects.length ? rects : [[0, 0, cache.cw, cache.ch]]
    const isClipped = Boolean(rects && rects.length)
    cache.ctx.save()
    cache.ctx.setTransform(1, 0, 0, 1, 0, 0)
    if (isClipped) {
      cache.ctx.beginPath()
      for (const [rx, ry, rw, rh] of list) cache.ctx.rect(rx, ry, rw, rh)
      cache.ctx.clip()
    }
    cache.ctx.globalCompositeOperation = 'destination-in'
    cache.ctx.globalAlpha = 1
    // livery-mask/{section}.png is full-atlas sized; slice each exact sub-window cleanly inside its clip.
    for (const [rx, ry, rw, rh] of list) {
      if (isClipped && list.length > 1) {
        cache.ctx.save()
        cache.ctx.beginPath()
        cache.ctx.rect(rx, ry, rw, rh)
        cache.ctx.clip()
      }
      cache.ctx.drawImage(
        cache.maskImage,
        mX0 + (rx / Math.max(1, cache.cw)) * mW,
        mY0 + (ry / Math.max(1, cache.ch)) * mH,
        (rw / Math.max(1, cache.cw)) * mW,
        (rh / Math.max(1, cache.ch)) * mH,
        rx,
        ry,
        rw,
        rh,
      )
      if (isClipped && list.length > 1) {
        cache.ctx.restore()
      }
    }
    cache.ctx.restore()
  }

  private setPlaneInteractive(plane: 0 | 1, interactive: boolean): void {
    const wasInteractive = this.interactivePlanes.has(plane)
    if (interactive === wasInteractive) return
    if (interactive) {
      this.interactivePlanes.add(plane)
      this.pendingMipmapRestores.delete(plane)
    } else {
      this.interactivePlanes.delete(plane)
      this.pendingMipmapRestores.add(plane)
    }
  }

  private flushSectionToTargetCanvas(plane: 0 | 1, sectionId: SectionId): void {
    const cache = this.sections.get(sectionId)
    if (!cache) return
    const targetCtx = plane === 0 ? this.paintCtx : this.glassCtx
    if (this.sectionOverlapsAny(sectionId)) {
      // Overlapping section bboxes share corner pixels on the plane canvas: composite all plane sections cleanly!
      const planeW = plane === 0 ? this.atlasW : this.glassAtlasW
      const planeH = plane === 0 ? this.atlasH : this.glassAtlasH
      targetCtx.save()
      targetCtx.setTransform(1, 0, 0, 1, 0, 0)
      targetCtx.clearRect(0, 0, planeW, planeH)
      targetCtx.imageSmoothingEnabled = true
      targetCtx.imageSmoothingQuality = 'high'
      for (const [id, spec] of this.sectionSpecs) {
        if (spec.plane !== plane) continue
        const c = this.sections.get(id)
        const layers = this.layersBySection.get(id)
        this.dirtyPaintCanvasSections.delete(id)
        if (!c || !layers?.length) continue
        targetCtx.drawImage(c.canvas, 0, 0, c.cw, c.ch, c.dx, c.dy, c.dw, c.dh)
      }
      targetCtx.restore()
      return
    }
    targetCtx.save()
    targetCtx.setTransform(1, 0, 0, 1, 0, 0)
    targetCtx.clearRect(cache.dx, cache.dy, cache.dw, cache.dh)
    const layers = this.layersBySection.get(sectionId)
    if (layers?.length) {
      targetCtx.imageSmoothingEnabled = true
      targetCtx.imageSmoothingQuality = 'high'
      targetCtx.drawImage(cache.canvas, 0, 0, cache.cw, cache.ch, cache.dx, cache.dy, cache.dw, cache.dh)
    }
    targetCtx.restore()
    this.dirtyPaintCanvasSections.delete(sectionId)
  }

  private compositePlane(plane: 0 | 1, dirtySectionId?: SectionId, dirtyRects?: PixelRect[] | null): void {
    const targetCtx = plane === 0 ? this.paintCtx : this.glassCtx
    const planeW = plane === 0 ? this.atlasW : this.glassAtlasW
    const planeH = plane === 0 ? this.atlasH : this.glassAtlasH
    targetCtx.setTransform(1, 0, 0, 1, 0, 0)

    const mergePending = (cache: SectionRenderCache, next: PixelRect[] | null | undefined) => {
      const incoming: PixelRect[] = next && next.length ? next : [[0, 0, cache.cw, cache.ch]]
      const combined = cache.pendingDirtyRects ? [...cache.pendingDirtyRects, ...incoming] : incoming
      cache.pendingDirtyRects = coalescePixelRects(combined, 24, 12)
    }

    if (dirtySectionId) {
      const dirtySpec = this.sectionSpecs.get(dirtySectionId)
      const dirtyCache = this.sections.get(dirtySectionId)
      if (dirtySpec && dirtySpec.plane === plane && dirtyCache) {
        if (dirtyCache.isDetailMode) {
          if (dirtySectionId === this.activeDetailSection && this.wantsDetailFor(dirtySectionId)) {
            this.bindDetailTexture(dirtySectionId, dirtyCache)
          }
          if (this.detailBoundSection === dirtySectionId) {
            if (this.interactivePlanes.has(plane)) {
              this.dirtyPaintCanvasSections.add(dirtySectionId)
              mergePending(dirtyCache, dirtyRects)
              this.detailDirtyUpload = true
            } else {
              this.flushSectionToTargetCanvas(plane, dirtySectionId)
              dirtyCache.pendingDirtyRects = null
              this.detailDirtyUpload = false
              this.detailTexture.needsUpdate = true
              if (plane === 0) this.paintTexture.needsUpdate = true
              else this.glassTexture.needsUpdate = true
            }
            return
          }
        }

        let overlaps = false
        for (const [id, spec] of this.sectionSpecs) {
          if (id === dirtySectionId || spec.plane !== plane) continue
          const other = this.sections.get(id)
          const layers = this.layersBySection.get(id)
          if (!other || !layers?.length) continue
          if (
            dirtyCache.dx < other.dx + other.dw &&
            dirtyCache.dx + dirtyCache.dw > other.dx &&
            dirtyCache.dy < other.dy + other.dh &&
            dirtyCache.dy + dirtyCache.dh > other.dy
          ) {
            overlaps = true
            break
          }
        }
        if (!dirtyCache.isDetailMode && !overlaps) {
          if (this.interactivePlanes.has(plane)) {
            // Skip 23MB full-section paintCanvas blit during interactive drag; sync once on release!
            this.dirtyPaintCanvasSections.add(dirtySectionId)
            mergePending(dirtyCache, dirtyRects)
            let set = this.dirtySubUploads.get(plane)
            if (!set) {
              set = new Set()
              this.dirtySubUploads.set(plane, set)
            }
            set.add(dirtySectionId)
          } else {
            this.flushSectionToTargetCanvas(plane, dirtySectionId)
            dirtyCache.pendingDirtyRects = null
            if (plane === 0) this.paintTexture.needsUpdate = true
            else this.glassTexture.needsUpdate = true
          }
          return
        }
      }
    }

    targetCtx.clearRect(0, 0, planeW, planeH)

    for (const [id, spec] of this.sectionSpecs) {
      if (spec.plane !== plane) continue
      const cache = this.sections.get(id)
      const layers = this.layersBySection.get(id)
      this.dirtyPaintCanvasSections.delete(id)
      if (cache) cache.pendingDirtyRects = null
      if (!cache || !layers?.length) continue
      targetCtx.drawImage(cache.canvas, 0, 0, cache.cw, cache.ch, cache.dx, cache.dy, cache.dw, cache.dh)
    }

    this.dirtySubUploads.get(plane)?.clear()
    if (plane === 0) this.paintTexture.needsUpdate = true
    else this.glassTexture.needsUpdate = true
  }

  /**
   * Time-sliced async full bake of a single section (smooth even at 30,000 layers).
   */
  public async bakeSection(sectionId: SectionId, layers?: Layer[]): Promise<void> {
    if (this.disposed) return
    const spec = this.sectionSpecs.get(sectionId)
    if (!spec) return
    if (layers) this.layersBySection.set(sectionId, layers)
    const activeLayers = this.layersBySection.get(sectionId) || []

    const myQualityGen = this.qualityGen
    const cache = await this.ensureSectionCache(spec)
    if (this.disposed || this.qualityGen !== myQualityGen) return
    const myEpoch = ++cache.epoch
    const isStale = () => this.disposed || this.qualityGen !== myQualityGen || cache.epoch !== myEpoch

    const ids = collectShapeIds(activeLayers)
    const nativeIds = collectNativeDecalIds(activeLayers)
    await Promise.all([
      ids.size ? ensureShapesLoaded(ids) : Promise.resolve(false),
      nativeIds.size ? ensureNativeDecalsLoaded(nativeIds) : Promise.resolve(false),
    ])
    if (isStale()) return

    cache.dragKey = null
    cache.lastMovingRects = null
    const items = buildDrawItems(activeLayers)

    // Pre-build any large-group cached sprites via time-sliced async rasterization
    const spriteMap = new Map<DrawItem, GroupSpriteEntry>()
    for (const item of items) {
      if (item.kind === 'group_sprite') {
        const sprite = await ensureGroupSprite(item.node.children, item.runIndex, item.leaves, this.quality, isStale)
        if (isStale()) return
        if (sprite) spriteMap.set(item, sprite)
      }
    }

    cache.ctx.setTransform(1, 0, 0, 1, 0, 0)
    cache.ctx.clearRect(0, 0, cache.cw, cache.ch)

    if (items.length) {
      const base = this.sectionBaseMatrix(spec, cache)
      let sliceStart = performance.now()
      for (let i = 0; i < items.length; i++) {
        const item = items[i]
        if (item.kind === 'group_sprite') {
          const sprite = spriteMap.get(item)
          if (sprite) blitGroupSprite(cache.ctx, sprite, item.pose, base)
        } else {
          drawLeaf(cache.ctx, item.leaf, base)
        }
        if ((i & 255) === 255 && performance.now() - sliceStart > TIME_SLICE_MS) {
          await yieldToMainThread()
          if (isStale()) return
          sliceStart = performance.now()
        }
      }
      this.clipToMask(cache)
    }

    cache.bakedEpoch = myEpoch
    this.setPlaneInteractive(spec.plane, false)
    this.compositePlane(spec.plane, sectionId)
  }

  /**
   * 60fps synchronous interactive drag bake (even at 4K on 30K mask-bearing liveries):
   * - Splits mask-bearing groups into O(1) cached non-mask sprites + exact mask leaves
   * - Always caches static `below` (0..firstMoving-1) and caches mask-free `above`
   * - Clips Canvas2D redraw, mask clip, AND WebGL texSubImage2D upload to the tight union dirty-rect
   * - Skips redundant 4K paintCanvas blit during drag (synced once in endInteractiveDrag)
   */
  public bakeSectionInteractive(sectionId: SectionId, layers: Layer[], movingPaths: Path[]): void {
    if (this.disposed) return
    const spec = this.sectionSpecs.get(sectionId)
    if (!spec) return
    const cache = this.sections.get(sectionId) ?? this.ensureSectionCacheSync(spec)
    this.layersBySection.set(sectionId, layers)
    cache.epoch++
    this.setPlaneInteractive(spec.plane, true)

    const base = this.sectionBaseMatrix(spec, cache)
    const items = buildDrawItems(layers, movingPaths)

    const drawItemSync = (ctx: CanvasRenderingContext2D, item: DrawItem) => {
      if (item.kind === 'group_sprite') {
        const sprite =
          getGroupSprite(item.node.children, item.runIndex, this.quality) ??
          getGroupSprite(item.node.children, item.runIndex) ??
          ensureGroupSpriteSync(item.node.children, item.runIndex, item.leaves, this.quality)
        if (sprite) {
          blitGroupSprite(ctx, sprite, item.pose, base)
          return
        }
        for (const leaf of item.leaves) {
          drawLeaf(ctx, { ...leaf, pose: item.pose.multiply(leaf.pose) }, base)
        }
      } else {
        drawLeaf(ctx, item.leaf, base)
      }
    }

    let firstMoving = -1
    let lastMoving = -1
    let aboveHasMask = false
    const movingIndices: number[] = []
    for (let i = 0; i < items.length; i++) {
      const it = items[i]
      const itPath = it.kind === 'group_sprite' ? it.path : it.leaf.path
      const isMoving = movingPaths.length > 0 && pathMatchesAny(itPath, movingPaths)
      const isMask = it.kind === 'leaf' && !!it.leaf.node.is_mask
      if (isMoving) {
        if (firstMoving === -1) firstMoving = i
        lastMoving = i
        movingIndices.push(i)
      } else if (firstMoving !== -1 && isMask) {
        aboveHasMask = true
      }
    }

    const dragKey =
      firstMoving !== -1
        ? `${items.length}:${firstMoving}:${lastMoving}:${aboveHasMask ? 1 : 0}:${movingPaths.map((p) => p.join('.')).join(',')}`
        : null

    if (!dragKey) {
      cache.dragKey = null
      cache.lastMovingRects = null
      cache.ctx.setTransform(1, 0, 0, 1, 0, 0)
      cache.ctx.clearRect(0, 0, cache.cw, cache.ch)
      for (const it of items) drawItemSync(cache.ctx, it)
      this.clipToMask(cache)
      cache.bakedEpoch = cache.epoch
      this.compositePlane(spec.plane, sectionId)
      return
    }

    // Ensure moving group sprites exist before computing exact moving bounds
    for (const idx of movingIndices) {
      const it = items[idx]
      if (it.kind === 'group_sprite' && !getGroupSprite(it.node.children, it.runIndex)) {
        ensureGroupSpriteSync(it.node.children, it.runIndex, it.leaves, this.quality)
      }
    }

    const curMovingRects = computeMovingItemRects(items, movingIndices, base, cache.cw, cache.ch)
    let isFirstFrameOfDrag = false

    if (cache.dragKey !== dragKey) {
      isFirstFrameOfDrag = true
      cache.dragKey = dragKey
      cache.aboveHasMask = aboveHasMask
      cache.lastMovingRects = null

      if (firstMoving > 0) {
        if (!cache.belowCanvas) cache.belowCanvas = document.createElement('canvas')
        if (cache.belowCanvas.width !== cache.cw) cache.belowCanvas.width = cache.cw
        if (cache.belowCanvas.height !== cache.ch) cache.belowCanvas.height = cache.ch
        const bCtx = cache.belowCanvas.getContext('2d')!
        bCtx.setTransform(1, 0, 0, 1, 0, 0)
        bCtx.clearRect(0, 0, cache.cw, cache.ch)
        for (let i = 0; i < firstMoving; i++) drawItemSync(bCtx, items[i])
      }

      if (!aboveHasMask && lastMoving < items.length - 1) {
        if (!cache.aboveCanvas) cache.aboveCanvas = document.createElement('canvas')
        if (cache.aboveCanvas.width !== cache.cw) cache.aboveCanvas.width = cache.cw
        if (cache.aboveCanvas.height !== cache.ch) cache.aboveCanvas.height = cache.ch
        const aCtx = cache.aboveCanvas.getContext('2d')!
        aCtx.setTransform(1, 0, 0, 1, 0, 0)
        aCtx.clearRect(0, 0, cache.cw, cache.ch)
        for (let i = lastMoving + 1; i < items.length; i++) drawItemSync(aCtx, items[i])
      }
    }

    let dirtyRects: PixelRect[] | null = null
    if (!isFirstFrameOfDrag && curMovingRects.length > 0) {
      const combined = coalescePixelRects(
        [...(cache.lastMovingRects || []), ...curMovingRects],
        24,
        12,
      )
      const totalArea = combined.reduce((s, r) => s + r[2] * r[3], 0)
      if (combined.length > 0 && totalArea <= cache.cw * cache.ch * 0.68) {
        dirtyRects = combined
      }
    }
    cache.lastMovingRects = curMovingRects.length > 0 ? curMovingRects : null

    const isFull = !dirtyRects
    const activeRects: PixelRect[] = dirtyRects ?? [[0, 0, cache.cw, cache.ch]]

    cache.ctx.save()
    cache.ctx.setTransform(1, 0, 0, 1, 0, 0)
    if (!isFull) {
      cache.ctx.beginPath()
      for (const [rx, ry, rw, rh] of activeRects) cache.ctx.rect(rx, ry, rw, rh)
      cache.ctx.clip()
    }
    for (const [rx, ry, rw, rh] of activeRects) {
      cache.ctx.clearRect(rx, ry, rw, rh)
    }

    if (firstMoving > 0 && cache.belowCanvas) {
      for (const [rx, ry, rw, rh] of activeRects) {
        cache.ctx.drawImage(cache.belowCanvas, rx, ry, rw, rh, rx, ry, rw, rh)
      }
    }
    for (let i = firstMoving; i <= lastMoving; i++) {
      drawItemSync(cache.ctx, items[i])
    }
    if (lastMoving < items.length - 1) {
      if (!aboveHasMask && cache.aboveCanvas) {
        cache.ctx.setTransform(1, 0, 0, 1, 0, 0)
        for (const [rx, ry, rw, rh] of activeRects) {
          cache.ctx.drawImage(cache.aboveCanvas, rx, ry, rw, rh, rx, ry, rw, rh)
        }
      } else {
        for (let i = lastMoving + 1; i < items.length; i++) {
          drawItemSync(cache.ctx, items[i])
        }
      }
    }
    cache.ctx.restore()

    this.clipToMask(cache, isFull ? null : activeRects)
    cache.bakedEpoch = cache.epoch
    this.compositePlane(spec.plane, sectionId, isFull ? null : activeRects)
  }

  public endInteractiveDrag(sectionId: SectionId): void {
    const cache = this.sections.get(sectionId)
    const spec = this.sectionSpecs.get(sectionId)
    if (cache) {
      cache.dragKey = null
      cache.lastMovingRects = null
      const hasPendingUpload = spec
        ? (cache.isDetailMode && this.detailBoundSection === sectionId && this.detailDirtyUpload) ||
          Boolean(this.dirtySubUploads.get(spec.plane)?.has(sectionId))
        : false
      this.releaseScratchCanvases(cache, hasPendingUpload)
    }
    if (spec) {
      if (this.dirtyPaintCanvasSections.has(sectionId)) {
        this.flushSectionToTargetCanvas(spec.plane, sectionId)
      }
      // Keep any unconsumed dirty uploads so the next tick uploads the final drag position before mipmap restore!
      this.setPlaneInteractive(spec.plane, false)
      if (cache?.isDetailMode && this.detailBoundSection === sectionId) {
        this.pendingDetailMipmapRestore = true
      } else {
        this.pendingMipmapRestores.add(spec.plane)
      }
    }
  }

  public async bakeAll(): Promise<void> {
    if (this.disposed) return
    const gen = this.qualityGen
    const allIds = new Set<number>()
    const allNativeIds = new Set<number>()
    for (const layers of this.layersBySection.values()) {
      collectShapeIds(layers, allIds)
      collectNativeDecalIds(layers, allNativeIds)
    }
    await Promise.all([
      allIds.size ? ensureShapesLoaded(allIds) : Promise.resolve(false),
      allNativeIds.size ? ensureNativeDecalsLoaded(allNativeIds) : Promise.resolve(false),
    ])
    if (this.disposed || this.qualityGen !== gen) return

    // Bake active detail section FIRST so the visible face snaps to crisp 4K detail immediately!
    const ordered = [...this.sectionSpecs.values()].sort((a, b) => {
      if (a.id === this.activeDetailSection) return -1
      if (b.id === this.activeDetailSection) return 1
      return 0
    })
    for (const spec of ordered) {
      await this.bakeSection(spec.id)
      if (this.disposed || this.qualityGen !== gen) return
    }
  }

  public dispose(): void {
    this.disposed = true
    this.dirtySubUploads.clear()
    this.dirtyPaintCanvasSections.clear()
    this.interactivePlanes.clear()
    this.pendingMipmapRestores.clear()
    this.detailDirtyUpload = false
    this.pendingDetailMipmapRestore = false
    this.detailBoundSection = null
    this.detailMaskImageRef = null
    this.activeDetailSection = null
    this.paintTexture.dispose()
    this.glassTexture.dispose()
    this.detailTexture.dispose()
    this.detailMaskTexture.dispose()
    this.paintCanvas.width = 0
    this.paintCanvas.height = 0
    this.glassCanvas.width = 0
    this.glassCanvas.height = 0
    this.detailPlaceholder.width = 0
    this.detailPlaceholder.height = 0
    this.detailMaskFallbackWhite.width = 0
    this.detailMaskFallbackWhite.height = 0
    for (const cache of this.sections.values()) {
      cache.maskImage = null
      cache.maskData = null
      cache.maskPromise = null
      cache.canvas.width = 0
      cache.canvas.height = 0
      cache.pendingDirtyRects = null
      cache.lastMovingRects = null
      this.releaseScratchCanvases(cache)
    }
    this.sections.clear()
    this.layersBySection.clear()
  }
}
