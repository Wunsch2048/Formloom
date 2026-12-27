import { useEffect, useState } from 'react'
import type { DragEvent } from 'react'
import { api, importPng, pickFile } from './api'
import { bitmapAsset, rasterizeSvg } from './markMedia'

const extension = /\.(png|jpe?g|webp|bmp|svg)$/i
const supportedMime = /^image\/(png|jpeg|webp|bmp|svg\+xml)$/i

export function isSupportedImageFile(file: File) {
  if (extension.test(file.name)) return true
  const hasExt = /\.[a-z0-9]{1,8}$/i.test(file.name)
  return !hasExt && supportedMime.test(file.type)
}

function hasPngSignature(bytes: Uint8Array) {
  return (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  )
}

export async function droppedImage(file: File) {
  if (!isSupportedImageFile(file)) throw Error('请选择 PNG、JPG、WEBP、BMP 或 SVG 图片')
  if (/\.svg$/i.test(file.name) || file.type === 'image/svg+xml')
    return rasterizeSvg(new Uint8Array(await file.arrayBuffer()))
  const bitmap = await createImageBitmap(file).catch(() => {
    throw Error(`无法读取「${file.name}」，请重新保存为 PNG 或 JPG 后再试`)
  })
  try {
    if (Math.max(bitmap.width, bitmap.height) > 8192)
      throw Error('图像边长不能超过 8192 像素')
    // Keep original PNG bytes and straight-alpha values only when the file is truly a valid PNG.
    // WebP/JPEG files saved with a .png extension (or non-standard PNG chunks) fall back to canvas re-encode.
    if (/\.png$/i.test(file.name)) {
      const raw = new Uint8Array(await file.arrayBuffer())
      if (hasPngSignature(raw)) {
        try {
          return await importPng(raw)
        } catch {
          // Fall through to lossless canvas PNG re-encode below.
        }
      }
    }
    const canvas = document.createElement('canvas')
    canvas.width = bitmap.width
    canvas.height = bitmap.height
    const context = canvas.getContext('2d')
    if (!context) throw Error('无法解码图像')
    context.drawImage(bitmap, 0, 0)
    const png = await new Promise<Blob>((ok, fail) =>
      canvas.toBlob(blob => blob ? ok(blob) : fail(Error('PNG 编码失败')), 'image/png'))
    return importPng(new Uint8Array(await png.arrayBuffer()))
  } finally { bitmap.close() }
}

export async function prepareArtwork(source?: File | string) {
  const file = source instanceof File ? source : undefined
  const path = typeof source === 'string' ? source : file ? null : await pickFile('image')
  if (!file && !path) return null
  const { asset_id } = file ? await droppedImage(file) : await bitmapAsset(path!)
  const artwork = await api('/assets/' + asset_id + '/prepare', {})
  const { size, components } = await api('/artwork/' + artwork.id + '/components')
  if (!components.length) throw Error('图片完全透明，请选择含有可见内容的图片')
  return { assetId: asset_id, artwork, size }
}

export function useImageDrop(active: boolean, load: (file: File) => void, onReject?: (name: string) => void) {
  const [over, setOver] = useState(false)
  useEffect(() => { if (!active) setOver(false) }, [active])
  useEffect(() => {
    if (!over) return
    const reset = () => setOver(false)
    window.addEventListener('dragend', reset, true)
    window.addEventListener('drop', reset, true)
    return () => {
      window.removeEventListener('dragend', reset, true)
      window.removeEventListener('drop', reset, true)
    }
  }, [over])
  const files = (event: DragEvent) => active && event.dataTransfer.types.includes('Files')
  return {
    className: over ? ' fl-file-over' : '',
    clear: () => setOver(false),
    events: {
      onDragOver(event: DragEvent<HTMLElement>) {
        if (!files(event)) return
        event.preventDefault()
        event.dataTransfer.dropEffect = 'copy'
        setOver(true)
      },
      onDragLeave(event: DragEvent<HTMLElement>) {
        if (!event.relatedTarget || !(event.relatedTarget instanceof Node) ||
            !event.currentTarget.contains(event.relatedTarget)) setOver(false)
      },
      onDrop(event: DragEvent<HTMLElement>) {
        if (!files(event)) return
        event.preventDefault()
        setOver(false)
        const dropped = [...event.dataTransfer.files]
        const file = dropped.find(isSupportedImageFile)
        if (file) load(file)
        else if (dropped[0] && onReject) onReject(dropped[0].name)
      },
    },
  }
}
