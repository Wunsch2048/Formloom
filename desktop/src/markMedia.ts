import { api, bytes, blobUrl, importPng, readPickedFile } from './api'
import { leafCount } from './backingColor'
import type { Data, DeliveryItem } from './types'

function canvas2d(width: number, height: number) {
  const c = document.createElement('canvas')
  c.width = Math.max(1, Math.round(width))
  c.height = Math.max(1, Math.round(height))
  const ctx = c.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw Error('无法启动图像画布')
  return { c, ctx }
}
function png(c: HTMLCanvasElement) {
  return new Promise<Blob>((resolve, reject) =>
    c.toBlob(
      (b) => (b ? resolve(b) : reject(Error('PNG 编码失败'))),
      'image/png',
    ),
  )
}
export async function bitmapAsset(path: string) {
  if (!path.toLowerCase().endsWith('.svg')) return api('/assets', { path })
  return rasterizeSvg(await readPickedFile(path))
}
function parseSvgLength(raw: string | null): number | null {
  if (!raw) return null
  const text = raw.trim()
  if (!text || text.includes('%')) return null
  const match = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*(px|pt|pc|in|cm|mm)?$/i.exec(text)
  if (!match) return null
  const value = Number(match[1])
  if (!Number.isFinite(value) || value <= 0) return null
  switch ((match[2] || 'px').toLowerCase()) {
    case 'pt': return value * (96 / 72)
    case 'pc': return value * 16
    case 'in': return value * 96
    case 'cm': return value * (96 / 2.54)
    case 'mm': return value * (96 / 25.4)
    default: return value
  }
}

function parseSvgViewBox(raw: string | null): [number, number] | null {
  if (!raw) return null
  const parts = raw.trim().split(/[\s,]+/).map(Number)
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return null
  const [, , vw, vh] = parts
  if (vw <= 0 || vh <= 0) return null
  return [vw, vh]
}

export async function rasterizeSvg(raw: Uint8Array) {
  const doc = new DOMParser().parseFromString(
    new TextDecoder().decode(raw),
    'image/svg+xml',
  )
  if (
    doc.documentElement.localName !== 'svg' ||
    doc.querySelector('parsererror')
  )
    throw Error('SVG 格式不正确')
  // Rasterize in the browser image sandbox. Relative or remote references cannot contribute unverified pixels.
  if (
    Array.from(doc.querySelectorAll('[href], [*|href]')).some((n) =>
      [...n.attributes].some(
        (a) =>
          a.localName === 'href' &&
          !a.value.startsWith('#') &&
          !a.value.startsWith('data:image/'),
      ),
    )
  )
    throw Error('请将外部图像嵌入 SVG 后导入')

  const root = doc.documentElement
  const attrW = parseSvgLength(root.getAttribute('width'))
  const attrH = parseSvgLength(root.getAttribute('height'))
  const vb = parseSvgViewBox(root.getAttribute('viewBox'))

  let baseW = 0
  let baseH = 0
  if (attrW && attrH) {
    baseW = attrW
    baseH = attrH
  } else if (attrW && vb) {
    baseW = attrW
    baseH = attrW * (vb[1] / vb[0])
  } else if (attrH && vb) {
    baseH = attrH
    baseW = attrH * (vb[0] / vb[1])
  } else if (vb) {
    baseW = vb[0]
    baseH = vb[1]
  }

  let payload: Uint8Array = raw
  let targetW = 0
  let targetH = 0
  if (baseW > 0 && baseH > 0) {
    const maxDim = Math.max(baseW, baseH)
    const targetMax = maxDim < 1024 ? 1024 : Math.min(2048, maxDim)
    const scale = targetMax / maxDim
    targetW = Math.max(1, Math.round(baseW * scale))
    targetH = Math.max(1, Math.round(baseH * scale))
    const cloned = doc.cloneNode(true) as Document
    const svg = cloned.documentElement
    if (!vb) {
      svg.setAttribute('viewBox', `0 0 ${baseW} ${baseH}`)
    }
    svg.setAttribute('width', String(targetW))
    svg.setAttribute('height', String(targetH))
    payload = new TextEncoder().encode(new XMLSerializer().serializeToString(cloned))
  }

  const url = blobUrl(payload, 'image/svg+xml')
  try {
    const i = new Image()
    i.src = url
    await i.decode()
    if (!Number.isFinite(i.naturalWidth) || !Number.isFinite(i.naturalHeight) || i.naturalWidth <= 0 || i.naturalHeight <= 0) {
      throw Error('SVG 缺少有效尺寸（width/height 或 viewBox），无法导入')
    }
    if (!targetW || !targetH) {
      const maxDim = Math.max(i.naturalWidth, i.naturalHeight)
      const targetMax = maxDim < 1024 ? 1024 : Math.min(2048, maxDim)
      const scale = targetMax / maxDim
      targetW = Math.max(1, Math.round(i.naturalWidth * scale))
      targetH = Math.max(1, Math.round(i.naturalHeight * scale))
    }
    const { c, ctx } = canvas2d(targetW, targetH)
    ctx.drawImage(i, 0, 0, c.width, c.height)
    return importPng(new Uint8Array(await (await png(c)).arrayBuffer()))
  } finally {
    URL.revokeObjectURL(url)
  }
}
export async function textAsset(input: string, family: string) {
  const text = input.replace(/[\x00-\x1F\x7F-\x9F\u2028\u2029]/g, '').trim()
  if (!text) throw Error('请输入字标')
  const font = '160px "' + family.replace(/["\\]/g, '') + '"'
  const a = canvas2d(1, 1)
  a.ctx.font = font
  const m = a.ctx.measureText(text)
  const left = Math.ceil(Math.max(0, m.actualBoundingBoxLeft || 0))
  const right = Math.ceil(Math.max(1, m.actualBoundingBoxRight || m.width || 1))
  let up = Math.ceil(Math.max(0, Number.isFinite(m.actualBoundingBoxAscent) ? m.actualBoundingBoxAscent : 0))
  let down = Math.ceil(Math.max(0, Number.isFinite(m.actualBoundingBoxDescent) ? m.actualBoundingBoxDescent : 0))
  if (up + down <= 0) {
    up = Math.ceil(Math.max(1, m.fontBoundingBoxAscent || 150))
    down = Math.ceil(Math.max(0, m.fontBoundingBoxDescent || 16))
  }
  const w = left + right + 20,
    h = up + down + 20,
    k = Math.min(1, 4096 / Math.max(1, w, h))
  const { c, ctx } = canvas2d(w * k, h * k)
  ctx.scale(k, k)
  ctx.font = font
  ctx.fillStyle = '#FFFFFF'
  ctx.fillText(text, 10 + left, 10 + up)
  return importPng(new Uint8Array(await (await png(c)).arrayBuffer()))
}
type Tile = {
  x: number
  y: number
  w: number
  h: number
  url: string
  blob: Blob
}
export async function posterTiles(revision: string, asset: string): Promise<Tile[]> {
  const matte = await bytes('/module-c/poster-matte', { asset_id: asset }),
    raw = matte.byteLength ? matte : await bytes('/artwork/' + revision + '/image'),
    img = await createImageBitmap(new Blob([raw], { type: 'image/png' }))
  // Read row and column projections only inside each text row. This keeps separate strokes in the same crop.
  try {
    const { c, ctx } = canvas2d(img.width, img.height)
    ctx.drawImage(img, 0, 0)
    const { data } = ctx.getImageData(0, 0, c.width, c.height),
      { width: w, height: h } = c
    const corners = [0, 4 * (w - 1), 4 * (h - 1) * w, 4 * (w * h - 1)]
    const key = corners
      .map((i) => [...data.slice(i, i + 4)])
      .sort((a, b) => a[3] - b[3])[1]
    const bgTransparent = key[3] < 80
    const mask = new Uint8Array(w * h),
      rows = new Uint8Array(h)
    for (let i = 0; i < mask.length; i++) {
      const j = i * 4
      const f =
        data[j + 3] > 32 &&
        (bgTransparent ||
          Math.max(...[0, 1, 2].map((d) => Math.abs(data[j + d] - key[d]))) >
            42)
      if (f) {
        mask[i] = 1
        rows[Math.floor(i / w)] = 1
      }
    }
    const runs = (v: Uint8Array, gap: number) => {
      const out: number[][] = []
      let start = -1,
        end = -1
      for (let n = 0; n <= v.length; n++) {
        if (n < v.length && v[n]) {
          if (start < 0) start = n
          end = n
        } else if (start >= 0 && (n - end > gap || n === v.length)) {
          out.push([start, end + 1])
          start = -1
        }
      }
      return out
    }
    const pending: {
      x: number
      y: number
      w: number
      h: number
      blob: Promise<Blob>
    }[] = []
    const rowSpans = runs(rows, 1).filter(([start, end]) => end - start >= 4)
    for (const [row, [y, y2]] of rowSpans.entries()) {
      if (y2 - y < 4) continue
      const cols = new Uint8Array(w)
      for (let iy = y; iy < y2; iy++)
        for (let x = 0; x < w; x++) cols[x] |= mask[iy * w + x]
      const colSpans = runs(
        cols,
        Math.max(1, Math.floor((y2 - y) * 0.02)),
      ).filter(([start, end]) => end - start >= 2)
      for (const [column, [x, x2]] of colSpans.entries()) {
        if (pending.length >= 256)
          throw Error('检测超过 256 个字块，请选择更紧凑的海报')
        const tile = canvas2d(x2 - x + 4, y2 - y + 4),
          pixels = tile.ctx.createImageData(tile.c.width, tile.c.height)
        // The mask locates the glyph. Copy coverage separately so a faint
        // edge survives splitting, and let neighbouring tiles share no pixels.
        const top = Math.max(0, y - 2, row ? Math.floor((rowSpans[row - 1][1] + y) / 2) : 0)
        const bottom = Math.min(h, y2 + 2, row + 1 < rowSpans.length ? Math.floor((y2 + rowSpans[row + 1][0]) / 2) : h)
        const left = Math.max(0, x - 2, column ? Math.floor((colSpans[column - 1][1] + x) / 2) : 0)
        const right = Math.min(w, x2 + 2, column + 1 < colSpans.length ? Math.floor((x2 + colSpans[column + 1][0]) / 2) : w)
        for (let sy = top; sy < bottom; sy++)
          for (let sx = left; sx < right; sx++) {
            const i = sy * w + sx,
              j = 4 * ((sy - y + 2) * tile.c.width + sx - x + 2)
            if (bgTransparent ? data[4 * i + 3] > 0 : mask[i])
              pixels.data.set(data.subarray(i * 4, i * 4 + 4), j)
          }
        tile.ctx.putImageData(pixels, 0, 0)
        pending.push({ x, y, w: x2 - x, h: y2 - y, blob: png(tile.c) })
      }
    }
    if (!pending.length) throw Error('海报中未识别到可分离字块')
    const blobs = await Promise.all(pending.map((t) => t.blob))
    return pending.map((t, i) => ({
      ...t,
      blob: blobs[i],
      url: URL.createObjectURL(blobs[i]),
    }))
  } finally {
    img.close()
  }
}
export type PosterTile = Tile

export async function mergeMarks(rows: DeliveryItem[], cap: number, packName = 'FLmarks') {
  if (!rows.length) throw Error('请选择要合包的图组')
  const declared = rows.reduce((sum, row) => sum + row.layers, 0)
  if (declared > cap)
    throw Error('已选 ' + declared + ' 层，超过 ' + cap + ' 层安全上限')
  const docs: Data[] = []
  for (const item of rows) {
    docs.push(
      item.meta?.document
        ? await api('/editor/documents/' + item.meta.document)
        : await api('/editor/documents/imports', { source: item.source }),
    )
  }
  const count = docs.reduce((n, d) => n + leafCount(d.layers), 0)
  if (count > cap)
    throw Error('实际 ' + count + ' 层，超过 ' + cap + ' 层安全上限')
  if (count < 3) throw Error('游戏贴图组至少需要 3 个图层')
  const cols = Math.ceil(Math.sqrt(docs.length)),
    height = Math.ceil(docs.length / cols)
  const unit = 256
  const canvas = {
    width: Math.min(1024, cols * unit),
    height: Math.min(1024, height * unit),
    world_width: cols * unit,
    world_height: height * unit,
    center_x: 0,
    center_y: 0,
  }
  const layers = docs.map((d, i) => {
    const view = d.views?.['320'] || d.canvas
    const k = (unit - 16) / Math.max(view.world_width, view.world_height)
    const x = ((i % cols) + 0.5 - cols / 2) * unit - k * (view.center_x || 0),
      y =
        (height / 2 - Math.floor(i / cols) - 0.5) * unit -
        k * (view.center_y || 0)
    return {
      type: 'group',
      x,
      y,
      rot: 0,
      sx: k,
      sy: k,
      z: i,
      children: d.layers,
    }
  })
  const doc = await api('/editor/documents', {
    source: { kind: 'blank' },
    canvas,
    temporary: true,
  })
  const prefix = '/editor/documents/' + doc.id
  const updated = await api(prefix + '/layers', {
    revision: doc.revision,
    canvas,
    layers,
    keep_temporary: true,
  })
  const cleanName = (packName || '').replace(/[\x00-\x1F]/g, '').trim()
  const exportName = cleanName && cleanName.length <= 11 ? cleanName : 'FLmarks'
  const exportRow = await api(prefix + '/export', {
    revision: updated.revision,
    name: exportName,
  })
  return {
    document: doc.id,
    count,
    url: exportRow.download_url,
    revision: updated.revision,
  }
}
