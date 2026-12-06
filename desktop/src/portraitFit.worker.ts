import { unzlibSync } from 'fflate'

function paeth(left: number, above: number, corner: number) {
  const guess = left + above - corner
  const dl = Math.abs(guess - left), da = Math.abs(guess - above), dc = Math.abs(guess - corner)
  if (dl <= da && dl <= dc) return left
  return da <= dc ? above : corner
}

async function decodeFallback(blob: Blob) {
  const bitmap = await createImageBitmap(blob)
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
  const ctx = canvas.getContext('2d')
  if (!ctx) {
    bitmap.close()
    throw Error('OffscreenCanvas unavailable')
  }
  ctx.drawImage(bitmap, 0, 0)
  const { width, height, data } = ctx.getImageData(0, 0, bitmap.width, bitmap.height)
  bitmap.close()
  return { width, height, pixels: new Uint8Array(data.buffer, data.byteOffset, data.byteLength) }
}

// The runtime writes noninterlaced 8-bit RGB(A) PNGs. Browser image decoders can
// round premultiplied edge colors even with color management disabled. Decode
// the PNG scanline filters directly so the desktop and reference use identical bytes.
async function rgba(url: string, native: boolean, allowNonPng = false) {
  const res = await fetch(url)
  const encoded = await res.arrayBuffer()
  const png = new Uint8Array(encoded)
  const view = new DataView(encoded)
  const isPng =
    encoded.byteLength >= 33 &&
    view.getUint32(0) === 0x89504e47 &&
    view.getUint32(4) === 0x0d0a1a0a &&
    view.getUint32(12) === 0x49484452
  if (!isPng) {
    if (allowNonPng) return decodeFallback(new Blob([encoded]))
    throw Error('Unsupported frame')
  }
  if (
    png[24] !== 8 ||
    png[28] !== 0 ||
    (png[25] !== 6 && (native || png[25] !== 2))
  )
    throw Error('Unsupported frame')
  const width = view.getUint32(16), height = view.getUint32(20), bpp = png[25] === 6 ? 4 : 3
  const blocks: Uint8Array[] = []
  let length = 0
  for (let offset = 8; offset + 12 <= png.length;) {
    const size = view.getUint32(offset), end = offset + 8 + size
    if (end + 4 > png.length) throw Error('Incomplete frame')
    if (view.getUint32(offset + 4) === 0x49444154) {
      blocks.push(png.subarray(offset + 8, end))
      length += size
    }
    offset = end + 4
  }
  const packed = new Uint8Array(length)
  let pos = 0
  for (const bytes of blocks) { packed.set(bytes, pos); pos += bytes.length }
  const rows = unzlibSync(packed), stride = bpp * width
  if (rows.length !== (stride + 1) * height) throw Error('Incorrect scanline size')
  const pixels = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) {
    const row = y * (stride + 1) + 1, prior = row - stride - 1, filter = rows[row - 1]
    if (filter > 4) throw Error('Unknown PNG filter')
    for (let x = 0; x < stride; x++) {
      const left = x >= bpp ? rows[row + x - bpp] : 0
      const above = y > 0 ? rows[prior + x] : 0
      const corner = y > 0 && x >= bpp ? rows[prior + x - bpp] : 0
      if (filter === 1) rows[row + x] += left
      else if (filter === 2) rows[row + x] += above
      else if (filter === 3) rows[row + x] += (left + above) >>> 1
      else if (filter === 4) rows[row + x] += paeth(left, above, corner)
    }
    if (bpp === 4) pixels.set(rows.subarray(row, row + stride), y * stride)
    else for (let x = 0; x < width; x++) {
      const dest = (y * width + x) * 4, src = row + x * 3
      pixels[dest] = rows[src]; pixels[dest + 1] = rows[src + 1]
      pixels[dest + 2] = rows[src + 2]; pixels[dest + 3] = 255
    }
  }
  return { width, height, pixels }
}

const linear = Float64Array.from({ length: 256 }, (_, i) => {
  const n = i / 255
  return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4
})

self.onmessage = async ({ data }: MessageEvent<{ source: string; native: string; isPreview?: boolean }>) => {
  try {
    const isPreview = Boolean(data.isPreview)
    const [a, b] = await Promise.all([rgba(data.source, false), rgba(data.native, !isPreview, isPreview)])
    if (a.width !== b.width || a.height !== b.height) throw Error('Unaligned frames')
    let count = 0, error = 0
    for (let i = 0; i < a.pixels.length; i += 4) {
      const srcAlpha = a.pixels[i + 3] / 255, nativeAlpha = b.pixels[i + 3] / 255
      if (srcAlpha === 0 && nativeAlpha === 0) continue
      count++
      error += Math.abs(srcAlpha - nativeAlpha)
      // Formal readbacks have sRGB 72 composited in linear light; solver previews do not.
      const matte = isPreview ? 0 : linear[72] * (1 - nativeAlpha)
      for (let c = 0; c < 3; c++) {
        const native = isPreview
          ? linear[b.pixels[i + c]] * nativeAlpha
          : Math.min(nativeAlpha, Math.max(0, linear[b.pixels[i + c]] - matte))
        error += Math.abs(linear[a.pixels[i + c]] * srcAlpha - native)
      }
    }
    self.postMessage(count ? (1 - error / (count * 4)) * 100 : null)
  } catch {
    self.postMessage(null)
  }
}
export {}
