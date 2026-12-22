import { invoke, isTauri } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import type { Data } from './types'
import { apiErrorMessage } from './errorMessages'
import { diagnosticRoute, diagnosticSnapshot, observeDiagnosticResponse, recordDiagnostic } from './diagnostics'
export class ApiError extends Error {
  constructor(
    public status: number,
    public detail: any,
  ) {
    super(apiErrorMessage(status, detail))
  }
}
export const inHost = isTauri()
export function exportDiagnosticBundle(page: string) {
  return invoke<boolean>('export_diagnostic_bundle', { snapshot: diagnosticSnapshot(page) })
}
export function backendDisconnected(error: unknown) {
  return !(error instanceof ApiError) &&
    (error instanceof Error ? error.message : error) === '无法读取本机服务响应'
}
export async function ready(restart = false) {
  if (!inHost) throw new Error('请从织形桌面启动器连接本机服务')
  try {
    return await invoke<{ ready: boolean; capabilities?: Data; upgrade_data_target?: string }>('host_ready', { restart })
  } catch (error) {
    recordDiagnostic('startup_failure', error)
    throw error
  }
}
export function saveHostTheme(theme: string) {
  return invoke<void>('save_theme', { theme })
}
export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
export async function api<T = Data>(path: string, body?: unknown, method?: HttpMethod): Promise<T> {
  const route = diagnosticRoute(path)
  const resolved = method ?? methodFor(body)
  const r = await httpInvoke<{ status: number; body: any }>('http_json', path, body, resolved)
  if (r.status < 200 || r.status >= 300) {
    const detail = r.body?.detail ?? r.body
    failedResponse(path, body, r.status, detail, resolved)
    throw new ApiError(r.status, detail)
  }
  observeDiagnosticResponse(route, r.body)
  return r.body as T
}
const methodFor = (body: unknown): HttpMethod => body === undefined ? 'GET' : 'POST'
async function httpInvoke<T>(command: string, path: string, body: unknown, explicitMethod?: HttpMethod) {
  const method = explicitMethod ?? methodFor(body)
  try {
    return await invoke<T>(command, { path, method, body })
  } catch (error) {
    recordDiagnostic('api_failure', error, { path: diagnosticRoute(path), method })
    observeDiagnosticResponse(diagnosticRoute(path))
    throw error
  }
}
function failedResponse(path: string, body: unknown, status: number, detail: unknown, explicitMethod?: HttpMethod) {
  const route = diagnosticRoute(path)
  recordDiagnostic('api_failure', detail, { path: route, method: explicitMethod ?? methodFor(body), status })
  observeDiagnosticResponse(route)
}
function decode64(s: string) {
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
}
function encode64(bytes: Uint8Array) {
  const chunks: string[] = []
  for (let i = 0; i < bytes.length; i += 16384)
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + 16384)))
  return btoa(chunks.join(''))
}
export async function bytes(
  path: string,
  body?: unknown,
): Promise<Uint8Array<ArrayBuffer>> {
  const r = await httpInvoke<{
    status: number
    contentType: string
    dataBase64: string
  }>('http_binary', path, body)
  const data = decode64(r.dataBase64)
  if (r.status < 200 || r.status >= 300) {
    let message = new TextDecoder().decode(data)
    try {
      message = JSON.parse(message).detail ?? message
    } catch {
      /* Some errors are plain text. */
    }
    failedResponse(path, body, r.status, message)
    throw new ApiError(r.status, message)
  }
  return data
}
export function blobUrl(data: Uint8Array, mime = 'image/png') {
  return URL.createObjectURL(new Blob([new Uint8Array(data)], { type: mime }))
}
export function pickFile(
  kind: 'image' | 'font' | 'c_group' | 'vinyl_import' | 'executable' = 'image',
) {
  return invoke<string | null>('choose_path', { kind })
}
export async function pickVinylImportSource(): Promise<{ path?: string; data_base64?: string; filename: string } | null> {
  if (inHost) {
    const path = await pickFile('vinyl_import')
    if (!path) return null
    const parts = path.split(/[/\\]/)
    return { path, filename: parts[parts.length - 1] || 'imported.json' }
  }
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = '.json,.zip,.vinyl'
    input.onchange = async () => {
      const f = input.files?.[0]
      if (!f) { resolve(null); return }
      const buf = new Uint8Array(await f.arrayBuffer())
      resolve({ data_base64: encode64(buf), filename: f.name })
    }
    input.click()
  })
}
export function fileToBase64(bytes: Uint8Array) {
  return encode64(bytes)
}
export async function pickGroupSource() {
  const path = await pickFile('c_group')
  if (!path) return null
  const data_base64 = await invoke<string>('read_picked_file', { path })
  return { kind: 'c_group', data_base64 }
}
export function pickDirectory() {
  return invoke<string | null>('choose_path', { kind: 'directory' })
}
export function workingCopyEditor() {
  return invoke<string | null>('working_copy_editor')
}
export function clearWorkingCopyEditor() {
  return invoke<void>('clear_working_copy_editor')
}
export function launchWorkingCopy(program: string, handle: string) {
  return invoke<void>('launch_working_copy', { program, handle })
}
export async function readPickedFile(path: string) {
  return decode64(await invoke<string>('read_picked_file', { path }))
}
export function importPng(data: Uint8Array) {
  return invoke<{ asset_id: string }>('import_png', {
    dataBase64: encode64(data),
  })
}
export async function readExportBundle(folder: string) {
  return decode64(await invoke<string>('read_export_bundle', { folder }))
}
export function openExportFolder(folder: string) {
  return invoke<void>('open_export_folder', { folder })
}
export function openDataFolder() {
  return invoke<void>('open_data_folder')
}
export type DataLocation = {
  path: string
  source: 'default' | 'configured' | 'environment'
  migration_available: boolean
}
export function dataLocation() {
  return invoke<DataLocation>('data_location')
}
export type HostEnvironmentPaths = {
  program_dir: string
  program_in_temp: boolean
  program_disk_free_bytes: number | null
  data_dir: string | null
  data_source: string | null
  data_error: string | null
  data_disk_free_bytes: number | null
  whitelist_text: string
}
export function hostEnvironmentPaths() {
  return invoke<HostEnvironmentPaths>('host_environment_paths')
}
export function chooseDataLocation() {
  return invoke<string | null>('choose_data_location')
}
export function migrateDataLocation(path: string) {
  return invoke<{ path: string; restart_required: boolean }>('migrate_data_location', { path })
}
export function changeDeliveryLocation(directory: string, previousDirectory: string, migrate: boolean) {
  return invoke<{ directory: string; migrated: number; retained: number; skipped: number }>(
    'change_delivery_location', { directory, previousDirectory, migrate },
  )
}
function savedDeliveryDirectory() {
  let directory = ''
  try {
    directory =
      JSON.parse(localStorage.getItem('formloom.settings') || '{}')
        .deliveryPath || ''
  } catch {}
  return directory || undefined
}
export function selectDeliveryDestination(name: string) {
  return invoke<number | null>('select_delivery_destination', { name, directory: savedDeliveryDirectory() })
}
export function saveFile(name: string, data: Uint8Array, exclusive = false, destinationTicket?: number) {
  return invoke<string | null>('save_file', {
    name,
    dataBase64: encode64(data),
    directory: savedDeliveryDirectory(),
    exclusive,
    destinationTicket,
  })
}
export function setPgsRoot(path: string) {
  return invoke<void>('set_pgs_root', { path })
}
export async function subscribeJob(
  jobId: string,
  after: number,
  fn: (row: Data) => void,
): Promise<() => void> {
  let streamId = '',
    finished = false
  const early: Data[] = []
  const deliver = (v: Data) => {
    if (v.streamId !== streamId || finished) return
    if (v.state === 'message') {
      const row = typeof v.data === 'string' ? JSON.parse(v.data) : v.data
      if (row) fn(row)
    }
  }
  const unlisten = await listen<Data>('formloom-job-stream', (e) => {
    if (e.payload.jobId !== jobId) return
    if (!streamId) early.push(e.payload)
    else deliver(e.payload)
  })
  try {
    const result = await invoke<{ streamId: string }>('job_stream_open', {
      jobId,
      after,
    })
    streamId = result.streamId
    early.forEach(deliver)
  } catch (err) {
    unlisten()
    throw err
  }
  return () => {
    if (finished) return
    finished = true
    unlisten()
    void invoke('job_stream_close', { streamId }).catch(() => {})
  }
}
