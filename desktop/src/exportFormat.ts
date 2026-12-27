import { useEffect, useState } from 'react'
import { api, saveFile } from './api'
import { asBase64, fileName } from './deliveryPack'

export type ExportFormat = 'json' | 'fp_json' | 'svg' | 'zip'

const EXPORT_FORMAT_KEY = 'formloom.exportFormat'
const EXPORT_FORMAT_EVENT = 'formloom:export-format'

export const EXPORT_FORMAT_LABELS: Record<
  ExportFormat,
  { menu: string; button: string; short: string }
> = {
  json: { menu: '贴图 JSON (.json)', button: '导出 JSON', short: 'JSON' },
  fp_json: { menu: 'FH4 / FH5 兼容 JSON (.json)', button: '导出 FH4/5 JSON', short: 'FH4/5 JSON' },
  svg: { menu: 'SVG 图像 (.svg)', button: '导出 SVG', short: 'SVG' },
  zip: { menu: '织形原生包 (.zip)', button: '导出原生包 (.zip)', short: 'ZIP' },
}

export function readSavedExportFormat(): ExportFormat {
  try {
    const saved = window.localStorage.getItem(EXPORT_FORMAT_KEY)
    if (saved === 'json' || saved === 'fp_json' || saved === 'svg' || saved === 'zip') return saved
  } catch {}
  return 'json'
}

export function writeSavedExportFormat(next: string): ExportFormat {
  const valid: ExportFormat = next === 'fp_json' || next === 'svg' || next === 'zip' ? next : 'json'
  try {
    window.localStorage.setItem(EXPORT_FORMAT_KEY, valid)
    window.dispatchEvent(new Event(EXPORT_FORMAT_EVENT))
  } catch {}
  return valid
}

export function useExportFormat(): [ExportFormat, (next: string) => void] {
  const [format, setFormat] = useState<ExportFormat>(readSavedExportFormat)
  useEffect(() => {
    const sync = () => setFormat(readSavedExportFormat())
    window.addEventListener(EXPORT_FORMAT_EVENT, sync)
    return () => window.removeEventListener(EXPORT_FORMAT_EVENT, sync)
  }, [])
  return [
    format,
    (next: string) => {
      setFormat(writeSavedExportFormat(next))
    },
  ]
}

function fromBase64(encoded: string): Uint8Array {
  const bin = atob(encoded)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

export function defaultExportFilename(
  stem: string,
  format: ExportFormat,
  multiGroup = false,
): string {
  const cleanStem = fileName((stem || '').replace(/\.zip$/i, '') || 'Formloom')
  if (format === 'zip' || multiGroup) return cleanStem + '.zip'
  if (format === 'svg') return cleanStem + '.svg'
  return cleanStem + '.json'
}

export async function saveFormattedBundle(
  baseName: string,
  zipBytes: Uint8Array,
  format: ExportFormat,
  exclusive = false,
  destinationTicket?: number,
): Promise<{ path: string | null; filename: string; count: number; rasterized: number }> {
  const stem = baseName.replace(/\.zip$/i, '') || 'Formloom'
  if (format === 'zip') {
    const filename = fileName(stem) + '.zip'
    const path = await saveFile(filename, zipBytes, exclusive, destinationTicket)
    return { path, filename, count: 1, rasterized: 0 }
  }
  if (zipBytes.byteLength > 64 * 1024 * 1024) {
    throw Error('导出包超过 64 MB，请分批导出')
  }
  const converted = await api<{
    filename: string
    content_base64: string
    count: number
    format: string
    rasterized?: number
  }>('/editor/documents/convert-export', {
    format,
    name: stem,
    zip_base64: asBase64(zipBytes),
  })
  const path = await saveFile(
    converted.filename,
    fromBase64(converted.content_base64),
    exclusive,
    destinationTicket,
  )
  return { path, filename: converted.filename, count: converted.count, rasterized: converted.rasterized ?? 0 }
}
