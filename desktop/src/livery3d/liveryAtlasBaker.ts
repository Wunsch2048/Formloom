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
}

type DrawItem =
  | { kind: 'leaf'; leaf: FlatLeaf }
  | { kind: 'group_sprite'; node: Layer; path: Path; pose: DOMMatrix; leaves: FlatLeaf[] }

const FEATHER_WORD = 228
const LARGE_GROUP_THRESHOLD = 100
const TIME_SLICE_MS = 8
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

// Keyed by immutable Layer[] children reference — dragging/scaling/rotating the parent group
// preserves the exact children array reference -> instant O(1) sprite hit and automatic GC!
const groupSpriteCache = new WeakMap<Layer[], GroupSpriteEntry>()

export function cloneGroupSpriteCache(
  srcChildren: Layer[] | undefined,
  dstChildren: Layer[] | undefined,
): void {
  if (!Array.isArray(srcChildren) || !Array.isArray(dstChildren)) return
  const entry = groupSpriteCache.get(srcChildren)
  if (entry) groupSpriteCache.set(dstChildren, entry)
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

export function getCachedNodePreview(node: Layer, large = false): string | null {
  return (large ? nodeThumbCacheLarge : nodeThumbCacheSmall).get(node) ?? null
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
  // Fast path: if this is a large group whose sprite was already baked by LiveryAtlasBaker, blit in <0.1ms!
  if (node.type === 'group' && Array.isArray(node.children)) {
    const sprite = groupSpriteCache.get(node.children)
    if (sprite) {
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
  const hit = cache.get(node)
  if (hit) return hit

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
          const image = await decodeDataImage('data:image/png;base64,' + res.png)
          if (!image) {
            missingNativeDecals.add(id)
            return
          }
          nativeDecalCache.set(id, { image, bounds: res.bounds })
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

/**
 * Build top-level draw list: large mask-free groups (>=100 leaves) stay collapsed as O(1) cached sprites,
 * while individual layers & mask-bearing groups remain exact vector leaves.
 */
function buildDrawItems(layers: Layer[]): DrawItem[] {
  const items: DrawItem[] = []
  for (let i = 0; i < layers.length; i++) {
    const node = layers[i]
    if (!node || node.hidden) continue
    const pose = localMatrix(node)
    if (node.type === 'group' && Array.isArray(node.children)) {
      const localLeaves: FlatLeaf[] = []
      const hasMask = flattenLeavesLocal(node.children, [i], new DOMMatrix(), localLeaves)
      if (!hasMask && localLeaves.length >= LARGE_GROUP_THRESHOLD) {
        items.push({ kind: 'group_sprite', node, path: [i], pose, leaves: localLeaves })
      } else {
        for (const leaf of localLeaves) {
          items.push({
            kind: 'leaf',
            leaf: { ...leaf, pose: pose.multiply(leaf.pose) },
          })
        }
      }
    } else {
      items.push({ kind: 'leaf', leaf: { node, path: [i], pose } })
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

async function ensureGroupSprite(
  childrenRef: Layer[],
  leaves: FlatLeaf[],
  tier: QualityTier,
  isStale: () => boolean,
): Promise<GroupSpriteEntry | null> {
  const existing = groupSpriteCache.get(childrenRef)
  if (existing && existing.tier === tier) return existing

  const [minX, minY, worldW, worldH] = estimateLocalBounds(leaves)
  const maxDim = tier === 'fast' ? 1024 : tier === 'balanced' ? 1536 : 2048
  const scale = Math.min(maxDim / Math.max(worldW, worldH), tier === 'sharp' ? 4 : 2.5)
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

  const entry: GroupSpriteEntry = { canvas, minX, minY, worldW, worldH, tier }
  groupSpriteCache.set(childrenRef, entry)
  return entry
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
  maskUrl: string | null
  bounds: [number, number, number, number]
  dx: number
  dy: number
  dw: number
  dh: number
  dragKey: string | null
  belowCanvas: HTMLCanvasElement | null
  aboveCanvas: HTMLCanvasElement | null
  epoch: number
}

export class LiveryAtlasBaker {
  private layout: LiveryLayoutSpec
  private quality: QualityTier
  private atlasW: number
  private atlasH: number
  private paintCanvas: HTMLCanvasElement
  private paintCtx: CanvasRenderingContext2D
  private glassCanvas: HTMLCanvasElement
  private glassCtx: CanvasRenderingContext2D

  public readonly paintTexture: T.CanvasTexture
  public readonly glassTexture: T.CanvasTexture

  private sections = new Map<SectionId, SectionRenderCache>()
  private sectionSpecs = new Map<SectionId, LiverySectionSpec>()
  private layersBySection = new Map<SectionId, Layer[]>()
  private interactivePlanes = new Set<0 | 1>()
  private dirtySubUploads = new Map<0 | 1, Map<SectionId, { dx: number; dy: number; canvas: HTMLCanvasElement }>>()
  private pendingMipmapRestores = new Set<0 | 1>()
  private disposed = false

  public consumeDirtySubUploads(plane: 0 | 1): Array<{ dx: number; dy: number; canvas: HTMLCanvasElement }> {
    const map = this.dirtySubUploads.get(plane)
    if (!map || map.size === 0) return []
    const list = Array.from(map.values())
    map.clear()
    return list
  }

  public consumeMipmapRestores(): Array<0 | 1> {
    if (this.pendingMipmapRestores.size === 0) return []
    const list = Array.from(this.pendingMipmapRestores)
    this.pendingMipmapRestores.clear()
    return list
  }

  constructor(layout: LiveryLayoutSpec, quality: QualityTier = 'balanced') {
    this.layout = layout
    this.quality = quality
    const { w, h } = this.computeAtlasDimensions(quality)
    this.atlasW = w
    this.atlasH = h

    this.paintCanvas = document.createElement('canvas')
    this.paintCanvas.width = w
    this.paintCanvas.height = h
    this.paintCtx = this.paintCanvas.getContext('2d')!

    this.glassCanvas = document.createElement('canvas')
    this.glassCanvas.width = w
    this.glassCanvas.height = h
    this.glassCtx = this.glassCanvas.getContext('2d')!

    this.paintTexture = new T.CanvasTexture(this.paintCanvas)
    this.paintTexture.flipY = false
    this.paintTexture.colorSpace = T.SRGBColorSpace
    this.paintTexture.anisotropy = 8
    this.paintTexture.generateMipmaps = true

    this.glassTexture = new T.CanvasTexture(this.glassCanvas)
    this.glassTexture.flipY = false
    this.glassTexture.colorSpace = T.SRGBColorSpace
    this.glassTexture.anisotropy = 8
    this.glassTexture.generateMipmaps = true

    for (const spec of layout.sections) {
      if (spec.available) this.sectionSpecs.set(spec.id, spec)
    }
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

  public getQuality(): QualityTier {
    return this.quality
  }

  public async setQuality(tier: QualityTier): Promise<void> {
    if (this.disposed || this.quality === tier) return
    this.quality = tier
    this.dirtySubUploads.clear()
    this.interactivePlanes.clear()
    this.pendingMipmapRestores.clear()
    // Dispose existing WebGL textures BEFORE resizing backing canvases so WebGL2 allocates fresh texStorage2D at (w, h)
    this.paintTexture.dispose()
    this.glassTexture.dispose()
    const { w, h } = this.computeAtlasDimensions(tier)
    this.atlasW = w
    this.atlasH = h
    this.paintCanvas.width = w
    this.paintCanvas.height = h
    this.glassCanvas.width = w
    this.glassCanvas.height = h
    this.paintTexture.needsUpdate = true
    this.glassTexture.needsUpdate = true
    for (const cache of this.sections.values()) {
      cache.dragKey = null
      cache.belowCanvas = null
      cache.aboveCanvas = null
    }
    await this.bakeAll()
  }

  public setSectionLayers(sectionId: SectionId, layers: Layer[]): void {
    this.layersBySection.set(sectionId, layers)
    const cache = this.sections.get(sectionId)
    if (cache) cache.dragKey = null
  }

  private async ensureSectionCache(spec: LiverySectionSpec): Promise<SectionRenderCache> {
    const [srcW, srcH] = this.layout.atlas_size_px
    const sx = this.atlasW / Math.max(1, srcW)
    const sy = this.atlasH / Math.max(1, srcH)
    const [l, t, r, b] = spec.atlas_bounds_inclusive_xyxy
    const dx = Math.max(0, Math.min(this.atlasW - 1, Math.floor(l * sx)))
    const dy = Math.max(0, Math.min(this.atlasH - 1, Math.floor(t * sy)))
    const dw = Math.max(1, Math.min(this.atlasW - dx, Math.ceil((r + 1) * sx) - dx))
    const dh = Math.max(1, Math.min(this.atlasH - dy, Math.ceil((b + 1) * sy) - dy))

    let entry = this.sections.get(spec.id)
    if (!entry) {
      const canvas = document.createElement('canvas')
      canvas.width = dw
      canvas.height = dh
      entry = {
        canvas,
        ctx: canvas.getContext('2d')!,
        maskImage: null,
        maskUrl: null,
        bounds: spec.atlas_bounds_inclusive_xyxy,
        dx,
        dy,
        dw,
        dh,
        dragKey: null,
        belowCanvas: null,
        aboveCanvas: null,
        epoch: 0,
      }
      this.sections.set(spec.id, entry)
    } else if (entry.canvas.width !== dw || entry.canvas.height !== dh || entry.dx !== dx || entry.dy !== dy) {
      if (entry.canvas.width !== dw) entry.canvas.width = dw
      if (entry.canvas.height !== dh) entry.canvas.height = dh
      entry.dx = dx
      entry.dy = dy
      entry.dw = dw
      entry.dh = dh
      entry.dragKey = null
      entry.belowCanvas = null
      entry.aboveCanvas = null
    }

    if (spec.mask_url && entry.maskUrl !== spec.mask_url) {
      entry.maskUrl = spec.mask_url
      try {
        const raw = await bytes(spec.mask_url)
        const blobUrl = URL.createObjectURL(new Blob([raw], { type: 'image/png' }))
        const img = await decodeDataImage(blobUrl)
        URL.revokeObjectURL(blobUrl)
        if (!this.disposed && img) entry.maskImage = img
      } catch {
        // Proceed unclipped if mask temporarily unavailable
      }
    }

    return entry
  }

  private sectionBaseMatrix(spec: LiverySectionSpec, cache: SectionRenderCache): DOMMatrix {
    const [srcW, srcH] = this.layout.atlas_size_px
    const sx = this.atlasW / Math.max(1, srcW)
    const sy = this.atlasH / Math.max(1, srcH)
    const [a, b, tx, c, d, ty] = spec.editor_to_atlas
    return new DOMMatrix([
      a * sx,
      c * sy,
      b * sx,
      d * sy,
      (tx + 0.5) * sx - cache.dx,
      (ty + 0.5) * sy - cache.dy,
    ])
  }

  private clipToMask(cache: SectionRenderCache): void {
    if (!cache.maskImage) return
    const [srcW, srcH] = this.layout.atlas_size_px
    const [l, t, r, b] = cache.bounds
    const mw = cache.maskImage.naturalWidth
    const mh = cache.maskImage.naturalHeight
    const sx = mw / Math.max(1, srcW)
    const sy = mh / Math.max(1, srcH)
    cache.ctx.save()
    cache.ctx.setTransform(1, 0, 0, 1, 0, 0)
    cache.ctx.globalCompositeOperation = 'destination-in'
    cache.ctx.globalAlpha = 1
    // livery-mask/{section}.png is full-atlas sized; slice the exact [l, t, r, b] section window.
    cache.ctx.drawImage(
      cache.maskImage,
      l * sx,
      t * sy,
      (r - l + 1) * sx,
      (b - t + 1) * sy,
      0,
      0,
      cache.dw,
      cache.dh,
    )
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

  private compositePlane(plane: 0 | 1, dirtySectionId?: SectionId): void {
    const targetCtx = plane === 0 ? this.paintCtx : this.glassCtx
    targetCtx.setTransform(1, 0, 0, 1, 0, 0)

    if (dirtySectionId) {
      const dirtySpec = this.sectionSpecs.get(dirtySectionId)
      const dirtyCache = this.sections.get(dirtySectionId)
      if (dirtySpec && dirtySpec.plane === plane && dirtyCache) {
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
        if (!overlaps) {
          targetCtx.clearRect(dirtyCache.dx, dirtyCache.dy, dirtyCache.dw, dirtyCache.dh)
          const dirtyLayers = this.layersBySection.get(dirtySectionId)
          if (dirtyLayers?.length) {
            targetCtx.drawImage(dirtyCache.canvas, dirtyCache.dx, dirtyCache.dy, dirtyCache.dw, dirtyCache.dh)
          }
          if (this.interactivePlanes.has(plane)) {
            let map = this.dirtySubUploads.get(plane)
            if (!map) {
              map = new Map()
              this.dirtySubUploads.set(plane, map)
            }
            map.set(dirtySectionId, { dx: dirtyCache.dx, dy: dirtyCache.dy, canvas: dirtyCache.canvas })
          } else {
            if (plane === 0) this.paintTexture.needsUpdate = true
            else this.glassTexture.needsUpdate = true
          }
          return
        }
      }
    }

    targetCtx.clearRect(0, 0, this.atlasW, this.atlasH)

    for (const [id, spec] of this.sectionSpecs) {
      if (spec.plane !== plane) continue
      const cache = this.sections.get(id)
      const layers = this.layersBySection.get(id)
      if (!cache || !layers?.length) continue
      targetCtx.drawImage(cache.canvas, cache.dx, cache.dy, cache.dw, cache.dh)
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

    const cache = await this.ensureSectionCache(spec)
    if (this.disposed) return
    const myEpoch = ++cache.epoch
    const isStale = () => this.disposed || cache.epoch !== myEpoch

    const ids = collectShapeIds(activeLayers)
    const nativeIds = collectNativeDecalIds(activeLayers)
    await Promise.all([
      ids.size ? ensureShapesLoaded(ids) : Promise.resolve(false),
      nativeIds.size ? ensureNativeDecalsLoaded(nativeIds) : Promise.resolve(false),
    ])
    if (isStale()) return

    cache.dragKey = null
    const items = buildDrawItems(activeLayers)

    // Pre-build any large-group cached sprites via time-sliced async rasterization
    const spriteMap = new Map<Layer[], GroupSpriteEntry>()
    for (const item of items) {
      if (item.kind === 'group_sprite') {
        const sprite = await ensureGroupSprite(item.node.children, item.leaves, this.quality, isStale)
        if (isStale()) return
        if (sprite) spriteMap.set(item.node.children, sprite)
      }
    }

    cache.ctx.setTransform(1, 0, 0, 1, 0, 0)
    cache.ctx.clearRect(0, 0, cache.dw, cache.dh)

    if (items.length) {
      const base = this.sectionBaseMatrix(spec, cache)
      let sliceStart = performance.now()
      for (let i = 0; i < items.length; i++) {
        const item = items[i]
        if (item.kind === 'group_sprite') {
          const sprite = spriteMap.get(item.node.children)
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

    this.setPlaneInteractive(spec.plane, false)
    this.compositePlane(spec.plane, sectionId)
  }

  /**
   * 60fps synchronous interactive drag bake:
   * - Large groups (>=100 leaves) blit from their WeakMap bitmap sprite in <1ms (even for 30,000-layer portraits!)
   * - Static below/above stacks are cached once per drag session
   * - Suspends GPU mipmap regeneration during drag and restores full trilinear mipmaps on release
   */
  public bakeSectionInteractive(sectionId: SectionId, layers: Layer[], movingPaths: Path[]): void {
    if (this.disposed) return
    const spec = this.sectionSpecs.get(sectionId)
    const cache = this.sections.get(sectionId)
    if (!spec || !cache) return
    this.layersBySection.set(sectionId, layers)
    cache.epoch++
    this.setPlaneInteractive(spec.plane, true)

    const base = this.sectionBaseMatrix(spec, cache)
    const items = buildDrawItems(layers)

    const drawItemSync = (ctx: CanvasRenderingContext2D, item: DrawItem) => {
      if (item.kind === 'group_sprite') {
        const sprite = groupSpriteCache.get(item.node.children)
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
    let hasMaskInAboveOrMoving = false
    for (let i = 0; i < items.length; i++) {
      const it = items[i]
      const itPath = it.kind === 'group_sprite' ? it.path : it.leaf.path
      const isMoving = movingPaths.length > 0 && pathMatchesAny(itPath, movingPaths)
      const isMask = it.kind === 'leaf' && !!it.leaf.node.is_mask
      if (isMoving) {
        if (firstMoving === -1) firstMoving = i
        lastMoving = i
        if (isMask) hasMaskInAboveOrMoving = true
      } else if (firstMoving !== -1 && isMask) {
        hasMaskInAboveOrMoving = true
      }
    }

    const dragKey =
      !hasMaskInAboveOrMoving && firstMoving !== -1
        ? `${items.length}:${firstMoving}:${lastMoving}:${movingPaths.map((p) => p.join('.')).join(',')}`
        : null

    cache.ctx.setTransform(1, 0, 0, 1, 0, 0)
    cache.ctx.clearRect(0, 0, cache.dw, cache.dh)

    if (!dragKey || items.length < 24) {
      for (const it of items) drawItemSync(cache.ctx, it)
      this.clipToMask(cache)
      this.compositePlane(spec.plane, sectionId)
      return
    }

    if (cache.dragKey !== dragKey) {
      cache.dragKey = dragKey
      if (!cache.belowCanvas) cache.belowCanvas = document.createElement('canvas')
      if (!cache.aboveCanvas) cache.aboveCanvas = document.createElement('canvas')
      cache.belowCanvas.width = cache.dw
      cache.belowCanvas.height = cache.dh
      cache.aboveCanvas.width = cache.dw
      cache.aboveCanvas.height = cache.dh

      const bCtx = cache.belowCanvas.getContext('2d')!
      bCtx.clearRect(0, 0, cache.dw, cache.dh)
      for (let i = 0; i < firstMoving; i++) drawItemSync(bCtx, items[i])

      const aCtx = cache.aboveCanvas.getContext('2d')!
      aCtx.clearRect(0, 0, cache.dw, cache.dh)
      for (let i = lastMoving + 1; i < items.length; i++) drawItemSync(aCtx, items[i])
    }

    if (firstMoving > 0 && cache.belowCanvas) cache.ctx.drawImage(cache.belowCanvas, 0, 0)
    for (let i = firstMoving; i <= lastMoving; i++) drawItemSync(cache.ctx, items[i])
    if (lastMoving < items.length - 1 && cache.aboveCanvas) cache.ctx.drawImage(cache.aboveCanvas, 0, 0)

    this.clipToMask(cache)
    this.compositePlane(spec.plane, sectionId)
  }

  public endInteractiveDrag(sectionId: SectionId): void {
    const cache = this.sections.get(sectionId)
    if (cache) cache.dragKey = null
    const spec = this.sectionSpecs.get(sectionId)
    if (spec) {
      this.dirtySubUploads.get(spec.plane)?.clear()
      this.setPlaneInteractive(spec.plane, false)
      this.pendingMipmapRestores.add(spec.plane)
    }
  }

  public async bakeAll(): Promise<void> {
    if (this.disposed) return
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
    if (this.disposed) return

    for (const spec of this.sectionSpecs.values()) {
      await this.bakeSection(spec.id)
      if (this.disposed) return
    }
  }

  public dispose(): void {
    this.disposed = true
    this.dirtySubUploads.clear()
    this.interactivePlanes.clear()
    this.pendingMipmapRestores.clear()
    this.paintTexture.dispose()
    this.glassTexture.dispose()
    this.paintCanvas.width = 0
    this.paintCanvas.height = 0
    this.glassCanvas.width = 0
    this.glassCanvas.height = 0
    for (const cache of this.sections.values()) {
      cache.canvas.width = 0
      cache.canvas.height = 0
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
    }
    this.sections.clear()
    this.layersBySection.clear()
  }
}
