import type { Data } from './types'
import { api, bytes } from './api'
import { getShapeZhName } from './shapeNamesZh'

export type Layer = Data
export type Path = number[]
export type Point = { x: number; y: number }
export type HitMap = Record<string, [number, number, number, number, string, Box?]>
export type Box = [number, number, number, number]
export type CanvasView = {
  width: number
  height: number
  center_x: number
  center_y: number
  world_width: number
  world_height: number
}

export function viewportPreview<T extends CanvasView>(
  canvas: T, view: {zoom: number; x: number; y: number},
  viewport: {width: number; height: number; ratio: number}, nativePortrait = false,
): T | null {
  if (view.zoom <= 1 || !viewport.width || !viewport.height) return null
  const w = canvas.width / view.zoom, h = canvas.height / view.zoom
  const scale = Math.min(viewport.width / w, viewport.height / h)
  const width = viewport.width / scale, height = viewport.height / scale
  const centerX = view.x + w / 2, centerY = view.y + h / 2
  // Align to a small viewport grid so adjacent pans can reuse the same raster.
  const density = scale * Math.min(viewport.ratio, 2)
  const pixelStep = 96 / density
  const left = Math.floor((centerX - width / 2) / pixelStep) * pixelStep
  const top = Math.floor((centerY - height / 2) / pixelStep) * pixelStep
  const right = Math.ceil((centerX + width / 2) / pixelStep) * pixelStep
  const bottom = Math.ceil((centerY + height / 2) / pixelStep) * pixelStep
  const spanX = right - left, spanY = bottom - top
  // Use one native render during interaction. At this density a viewport
  // covers far fewer world units than the original whole-document image.
  const limit = Math.min(density, (nativePortrait ? 1000 : 1440) / spanX,
    (nativePortrait ? 688 : 1024) / spanY)
  const outWidth = Math.max(1, Math.round(spanX * limit))
  const outHeight = Math.max(1, Math.round(spanY * limit))
  const world_width = spanX * canvas.world_width / canvas.width
  const world_height = spanY * canvas.world_height / canvas.height
  const center_x = canvas.center_x + ((left + right) / (2 * canvas.width) - .5) * canvas.world_width
  const center_y = canvas.center_y + (.5 - (top + bottom) / (2 * canvas.height)) * canvas.world_height
  if (
    !Number.isFinite(outWidth) || !Number.isFinite(outHeight) ||
    ![world_width, world_height, center_x, center_y].every(n => Number.isFinite(n) && Math.abs(n) <= 1e7) ||
    world_width <= 0 || world_height <= 0
  ) {
    return null
  }
  return {...canvas,
    width: outWidth,
    height: outHeight,
    world_width,
    world_height,
    center_x,
    center_y,
  }
}

export function previewFrame<T extends CanvasView>(canvas: T, rows: HitRow[]): T {
  const left = canvas.center_x - canvas.world_width / 2
  const bottom = canvas.center_y - canvas.world_height / 2
  const right = left + canvas.world_width
  const top = bottom + canvas.world_height
  let l = left, b = bottom, r = right, t = top
  for (const { node, box } of rows) {
    if (node.is_mask || node.alpha === 0 || !box.every(Number.isFinite)) continue
    l = Math.min(l, box[0])
    b = Math.min(b, box[1])
    r = Math.max(r, box[2])
    t = Math.max(t, box[3])
  }
  if (l === left && b === bottom && r === right && t === top) return canvas
  const pixelsX = canvas.width / canvas.world_width
  const pixelsY = canvas.height / canvas.world_height
  // Extend on the original raster grid, and give the outlying ink a margin.
  const extend = (world: number, density: number) => world > 0 ? Math.ceil(world * density) + 4 : 0
  const addLeft = extend(left-l, pixelsX), addRight = extend(r-right,pixelsX)
  const addBottom = extend(bottom-b,pixelsY), addTop = extend(t-top,pixelsY)
  const w = canvas.width + addLeft + addRight, h = canvas.height + addBottom + addTop
  const world_width = w / pixelsX, world_height = h / pixelsY
  const center_x = canvas.center_x + (addRight-addLeft) / (2*pixelsX)
  const center_y = canvas.center_y + (addTop-addBottom) / (2*pixelsY)
  // The native preview API validates these world-coordinate and image limits.
  if ([world_width,world_height,center_x,center_y].some(n=>!Number.isFinite(n)||Math.abs(n)>1e7)) return canvas
  const scale = Math.min(1, 4096/w, 4096/h, Math.sqrt(4194304/(w*h)))
  return {...canvas, world_width,world_height,center_x,center_y,
    width:Math.max(1,Math.floor(w*scale)), height:Math.max(1,Math.floor(h*scale))}
}
export const shapeNames: Record<number, string> = {
  101: '矩形',
  102: '椭圆',
  103: '三角',
  112: '圆环',
  136: '月牙',
  128: '水滴',
  105: '六边',
  228: '柔边',
}
export const countLayers = (nodes: Layer[], visibleOnly = false): number =>
  nodes.reduce((sum, node) => {
    if (visibleOnly && node.hidden) return sum
    return sum + (node.type === 'group' ? countLayers(node.children, visibleOnly) : 1)
  }, 0)
export const validName = (s: string) =>
  s.length > 0 &&
  s.length <= 11 &&
  !!s.trim() &&
  !/[\x00-\x1F]/.test(s) &&
  Array.from(s).every((c) => c.length === 2 || !/[\uD800-\uDFFF]/.test(c))
export const label = (n: Layer): string =>
  n.name || (n.type === 'group' ? '子组' : typeof n.type === 'number' ? getShapeZhName(n.type) : '形状 ' + n.type)
export const emptySource = { kind: 'blank' }
export const editorDraftKey = 'formloom.editor.active.v1'
export const editorProjectsRemovedEvent = 'formloom:editor-projects-removed'
export const newDocument = (source: Data, temporary = false) =>
  api('/editor/documents', { source, temporary })
export const openDocument = (id: string) =>
  api('/editor/documents/' + encodeURIComponent(id))
export async function publishDocument(doc: Data, name: string) {
  const manifest = await api('/editor/documents/' + doc.id + '/export', {
    revision: doc.revision,
    name,
  })
  return { manifest, zip: await bytes(manifest.download_url) }
}
export function lookup(layers: Layer[], path: Path | null): Layer | undefined {
  if (!path?.length) return
  let node = layers[path[0]]
  for (const i of path.slice(1)) node = node?.children?.[i]
  return node
}
export function siblings(layers: Layer[], path: Path): Layer[] {
  return path.length > 1 ? lookup(layers, path.slice(0, -1))!.children : layers
}
export function nextZ(layers: Layer[]) {
  return layers.reduce((n, l) => Math.max(n, l.z + 1), 0)
}
export function reindex(layers: Layer[]) {
  layers.forEach((n, i) => {
    n.z = i
  })
}
export function localMatrix(n: Layer) {
  const r = ((n.rot ?? 0) * Math.PI) / 180,
    c = Math.cos(r),
    s = Math.sin(r),
    k = n.skew ?? 0
  return new DOMMatrix([
    n.sx * c,
    n.sx * s,
    n.sy * (c * k - s),
    n.sy * (s * k + c),
    n.x,
    n.y,
  ])
}
export function parentMatrix(layers: Layer[], path: Path) {
  let matrix = new DOMMatrix()
  for (let k = 1; k < path.length; k++)
    matrix = matrix.multiply(localMatrix(lookup(layers, path.slice(0, k))!))
  return matrix
}
export function lockedPath(layers: Layer[], path: Path) {
  return path.some((_, index) => !!lookup(layers, path.slice(0, index+1))?.locked)
}
export function setLocalMatrix(node: Layer, pose: DOMMatrix): boolean {
  const scale = Math.hypot(pose.a, pose.b)
  if (scale < 1e-8) return false
  // Keep the existing horizontal reflection when there is a choice of decomposition.
  const sx = node.sx < 0 ? -scale : scale
  const sy = (pose.a * pose.d - pose.b * pose.c) / sx
  if (!Number.isFinite(sy) || Math.abs(sy) < 1e-8) return false
  const cosine = pose.a / sx, sine = pose.b / sx
  const skew = (cosine * pose.c + sine * pose.d) / sy
  if (node.type === 'group' && Math.abs(skew) >= 1e-7 && Array.isArray(node.children) && node.children.length > 0) {
    const local = localMatrix(node)
    const pass = local.inverse().multiply(pose)
    if (![pass.a, pass.b, pass.c, pass.d, pass.e, pass.f].every(Number.isFinite)) return false
    const nextChildren: Layer[] = structuredClone(node.children)
    if (!nextChildren.every((child: Layer) => setLocalMatrix(child, pass.multiply(localMatrix(child))))) {
      return false
    }
    node.children = nextChildren
    return true
  }
  Object.assign(node, { x: pose.e, y: pose.f, sx, sy, rot: Math.atan2(sine, cosine) * 180 / Math.PI })
  if (node.type !== 'group') node.skew = skew
  return true
}
export function shiftWorld(
  node: Layer,
  parent: DOMMatrix,
  dx: number,
  dy: number,
) {
  const i = parent.inverse()
  if (!Number.isFinite(i.a)) return
  node.x += i.a * dx + i.c * dy
  node.y += i.b * dx + i.d * dy
}
export type HitRow = { node: Layer; path: Path; pose: DOMMatrix; box: Box; locked: boolean }
const hitMaskCache = new Map<string, Uint8Array>()
function hitMaskBits(encoded: string): Uint8Array {
  let decoded = hitMaskCache.get(encoded)
  if (!decoded) {
    const raw = atob(encoded)
    decoded = new Uint8Array(raw.length)
    for (let i = 0; i < raw.length; i++) decoded[i] = raw.charCodeAt(i)
    hitMaskCache.set(encoded, decoded)
  }
  return decoded
}
export function flatten(layers: Layer[], catalog: HitMap): HitRow[] {
  const rows: HitRow[] = []
  function walk(nodes: Layer[], prefix: Path, parent: DOMMatrix, ancestorLocked: boolean) {
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i],
        path = [...prefix, i],
        pose = parent.multiply(localMatrix(n))
      if (n.hidden) continue
      const locked = ancestorLocked || !!n.locked
      if (n.type === 'group') {
        walk(n.children, path, pose, locked)
        continue
      }
      const entry = catalog[n.type]
      const [l, b, r, t] = entry?.[5] ?? entry ?? [-64, -64, 64, 64]
      const corners = [
        [l, b],
        [r, b],
        [l, t],
        [r, t],
      ].map(([x, y]) => pose.transformPoint({ x, y }))
      rows.push({
        node: n,
        path,
        pose,
        locked,
        box: [
          Math.min(...corners.map((p) => p.x)),
          Math.min(...corners.map((p) => p.y)),
          Math.max(...corners.map((p) => p.x)),
          Math.max(...corners.map((p) => p.y)),
        ],
      })
    }
  }
  walk(layers, [], new DOMMatrix(), false)
  return rows
}
export function hitTestRow(row: HitRow, catalog: HitMap, point: Point): boolean {
  const { node, box, pose } = row
  if (
    point.x < box[0] ||
    point.y < box[1] ||
    point.x > box[2] ||
    point.y > box[3]
  )
    return false
  const entry = catalog[node.type]
  if (!entry) return true
  const [l, b, r, t, bits] = entry
  const p = pose.inverse().transformPoint(point)
  if (!Number.isFinite(p.x) || p.x < l || p.x > r || p.y < b || p.y > t)
    return false
  const x = Math.round((31 * (p.x - l)) / (r - l || 1))
  const y = Math.round((31 * (p.y - b)) / (t - b || 1))
  const mask = hitMaskBits(bits)
  return Boolean(mask[y * 4 + (x >> 3)] & (128 >> (x % 8)))
}
export type StackHitResult = {
  hits: HitRow[]
  lockedTop: HitRow | null
}
export function selectStackAt(
  rows: HitRow[],
  catalog: HitMap,
  point: Point,
): StackHitResult {
  const normal: HitRow[] = []
  const faint: HitRow[] = []
  let lockedTop: HitRow | null = null
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i]
    const alpha = row.node.alpha ?? 255
    if (alpha === 0 && !row.node.is_mask) continue
    if (!hitTestRow(row, catalog, point)) continue
    if (row.locked) {
      if (!lockedTop) lockedTop = row
      continue
    }
    if (!row.node.is_mask && alpha < 28) faint.push(row)
    else normal.push(row)
  }
  return { hits: [...normal, ...faint], lockedTop }
}
export function selectAt(
  rows: HitRow[],
  catalog: HitMap,
  point: Point,
): Path | null {
  return selectStackAt(rows, catalog, point).hits[0]?.path ?? null
}
export function selectionBox(rows: HitRow[], path: Path | null): Box | null {
  if (!path?.length) return null
  const kids = rows.filter((r) => path.every((k, i) => r.path[i] === k))
  if (!kids.length) return null
  return [
    Math.min(...kids.map((r) => r.box[0])),
    Math.min(...kids.map((r) => r.box[1])),
    Math.max(...kids.map((r) => r.box[2])),
    Math.max(...kids.map((r) => r.box[3])),
  ]
}
export function sourceGroup(layers: Layer[], z: number): Layer {
  return {
    type: 'group',
    x: 0,
    y: 0,
    sx: 1,
    sy: 1,
    rot: 0,
    flags: 32,
    state: 0,
    z,
    children: structuredClone(layers),
  }
}
