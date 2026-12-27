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
  if (error instanceof ApiError) return false
  if (error instanceof DOMException && error.name === 'AbortError') return false
  if (error instanceof Error && error.name === 'AbortError') return false
  const raw = error instanceof Error ? error.message : String(error ?? '')
  const trimmed = raw.trim()
  if (trimmed === '无法读取本机服务响应' || trimmed === '服务响应传输中断') return true
  const lower = trimmed.toLowerCase()
  return (
    lower.includes('econnrefused') ||
    lower.includes('econnreset') ||
    lower.includes('connection refused') ||
    lower.includes('connection reset') ||
    lower.includes('broken pipe') ||
    lower.includes('failed to fetch') ||
    lower.includes('networkerror') ||
    lower.includes('本机服务未启动') ||
    lower.includes('本机服务无响应') ||
    lower.includes('无法连接本机服务') ||
    lower.includes('服务连接已断开')
  )
}
function createAbortError(): Error {
  try {
    return new DOMException('请求已取消', 'AbortError')
  } catch {
    const err = new Error('请求已取消')
    err.name = 'AbortError'
    return err
  }
}
function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === 'AbortError') ||
    (error instanceof Error && error.name === 'AbortError')
  )
}
function raceAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise
  if (signal.aborted) return Promise.reject(createAbortError())
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(createAbortError())
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (err) => {
        signal.removeEventListener('abort', onAbort)
        reject(err)
      },
    )
  })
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
export type RequestOptions = { signal?: AbortSignal }
export async function api<T = Data>(
  path: string,
  body?: unknown,
  method?: HttpMethod,
  options?: RequestOptions,
): Promise<T> {
  const signal = options?.signal
  if (signal?.aborted) throw createAbortError()
  const route = diagnosticRoute(path)
  const resolved = method ?? methodFor(body)
  const r = await httpInvoke<{ status: number; body: any }>('http_json', path, body, resolved, signal)
  if (signal?.aborted) throw createAbortError()
  if (r.status < 200 || r.status >= 300) {
    const detail = r.body?.detail ?? r.body
    failedResponse(path, body, r.status, detail, resolved)
    throw new ApiError(r.status, detail)
  }
  observeDiagnosticResponse(route, r.body)
  return r.body as T
}
const methodFor = (body: unknown): HttpMethod => body === undefined ? 'GET' : 'POST'
async function httpInvoke<T>(
  command: string,
  path: string,
  body: unknown,
  explicitMethod?: HttpMethod,
  signal?: AbortSignal,
) {
  const method = explicitMethod ?? methodFor(body)
  try {
    return await raceAbort(invoke<T>(command, { path, method, body }), signal)
  } catch (error) {
    if (!isAbortError(error)) {
      recordDiagnostic('api_failure', error, { path: diagnosticRoute(path), method })
      observeDiagnosticResponse(diagnosticRoute(path))
    }
    throw error
  }
}
function failedResponse(path: string, body: unknown, status: number, detail: unknown, explicitMethod?: HttpMethod) {
  const route = diagnosticRoute(path)
  recordDiagnostic('api_failure', detail, { path: route, method: explicitMethod ?? methodFor(body), status })
  observeDiagnosticResponse(route)
}
function decode64(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s)
  const len = bin.length
  const out = new Uint8Array(new ArrayBuffer(len))
  for (let i = 0; i < len; i++) {
    out[i] = bin.charCodeAt(i)
  }
  return out
}
function encode64(bytes: Uint8Array) {
  const chunks: string[] = []
  for (let i = 0; i < bytes.length; i += 16384)
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + 16384)))
  return btoa(chunks.join(''))
}
function isMissingBinaryRawError(error: unknown): boolean {
  const message = (error instanceof Error ? error.message : String(error ?? '')).toLowerCase()
  return (
    message.includes('http_binary_raw') ||
    /command\b[^.\n]*\bnot found/.test(message) ||
    message.includes('unknown command') ||
    message.includes('not mocked')
  )
}
export async function bytes(
  path: string,
  body?: unknown,
  options?: RequestOptions,
): Promise<Uint8Array<ArrayBuffer>> {
  const signal = options?.signal
  if (signal?.aborted) throw createAbortError()
  const method = methodFor(body)
  let status: number | null = null
  let data: Uint8Array<ArrayBuffer> | null = null
  let allowFallback = !inHost
  try {
    const raw = await raceAbort(invoke<unknown>('http_binary_raw', { path, method, body }), signal)
    let buf: ArrayBuffer | null = null
    let byteOffset = 0
    let byteLength = 0
    if (raw instanceof ArrayBuffer) {
      buf = raw
      byteLength = raw.byteLength
    } else if (ArrayBuffer.isView(raw) && raw.buffer instanceof ArrayBuffer) {
      buf = raw.buffer
      byteOffset = raw.byteOffset
      byteLength = raw.byteLength
    } else if (Array.isArray(raw)) {
      const copy = Uint8Array.from(raw)
      buf = copy.buffer
      byteLength = copy.byteLength
    }
    if (buf && byteLength >= 4) {
      const view = new DataView(buf, byteOffset, byteLength)
      const rawStatus = view.getUint16(0, true)
      const ctLen = view.getUint16(2, true)
      if (4 + ctLen <= byteLength) {
        status = rawStatus
        const payload = buf.slice(byteOffset + 4 + ctLen, byteOffset + byteLength)
        data = new Uint8Array(payload)
      }
    }
  } catch (error) {
    if (isAbortError(error)) throw error
    if (inHost && !isMissingBinaryRawError(error)) {
      recordDiagnostic('api_failure', error, { path: diagnosticRoute(path), method })
      observeDiagnosticResponse(diagnosticRoute(path))
      throw error
    }
    allowFallback = true
  }
  if (signal?.aborted) throw createAbortError()
  if ((status === null || data === null) && (allowFallback || method === 'GET')) {
    const r = await httpInvoke<{
      status: number
      contentType: string
      dataBase64: string
    }>('http_binary', path, body, undefined, signal)
    status = r.status
    data = decode64(r.dataBase64)
  }
  if (status === null || data === null) {
    throw new Error('二进制接口响应格式异常')
  }
  if (signal?.aborted) throw createAbortError()
  if (status < 200 || status >= 300) {
    let message = new TextDecoder().decode(data)
    try {
      message = JSON.parse(message).detail ?? message
    } catch {
      /* Some errors are plain text. */
    }
    failedResponse(path, body, status, message)
    throw new ApiError(status, message)
  }
  return data
}
export function blobUrl(data: Uint8Array, mime = 'image/png') {
  const part: BlobPart =
    data.buffer instanceof ArrayBuffer
      ? (data as Uint8Array<ArrayBuffer>)
      : new Uint8Array(data)
  return URL.createObjectURL(new Blob([part], { type: mime }))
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
    let settled = false
    const onCancel = () => finish(null)
    const finish = (value: { path?: string; data_base64?: string; filename: string } | null) => {
      if (settled) return
      settled = true
      input.onchange = null
      input.removeEventListener('cancel', onCancel)
      resolve(value)
    }
    input.addEventListener('cancel', onCancel, { once: true })
    input.onchange = async () => {
      try {
        const f = input.files?.[0]
        if (!f) { finish(null); return }
        const buf = new Uint8Array(await f.arrayBuffer())
        finish({ data_base64: encode64(buf), filename: f.name })
      } catch {
        finish(null)
      }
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
  options?: RequestOptions,
): Promise<() => void> {
  const signal = options?.signal
  let streamId = '',
    finished = false
  const early: Data[] = []
  let unlisten: (() => void) | undefined
  const onAbort = () => cleanup(true)
  const cleanup = (closeRemote: boolean) => {
    if (finished) return
    finished = true
    early.length = 0
    signal?.removeEventListener('abort', onAbort)
    unlisten?.()
    unlisten = undefined
    if (closeRemote && streamId) {
      const id = streamId
      streamId = ''
      void invoke('job_stream_close', { streamId: id }).catch(() => {})
    }
  }
  if (signal?.aborted) {
    finished = true
    return () => {}
  }
  signal?.addEventListener('abort', onAbort, { once: true })
  const deliver = (v: Data) => {
    if (v.streamId !== streamId || finished) return
    if (v.state === 'message') {
      let row: Data | null = null
      if (typeof v.data === 'string') {
        try {
          row = JSON.parse(v.data)
        } catch {
          return
        }
      } else {
        row = v.data
      }
      if (row) fn(row)
    } else if (v.state === 'closed' || v.state === 'error') {
      cleanup(false)
    }
  }
  unlisten = await listen<Data>('formloom-job-stream', (e) => {
    if (finished || e.payload.jobId !== jobId) return
    if (!streamId) early.push(e.payload)
    else deliver(e.payload)
  })
  if (finished || signal?.aborted) {
    cleanup(false)
    return () => {}
  }
  try {
    const result = await invoke<{ streamId: string }>('job_stream_open', {
      jobId,
      after,
    })
    streamId = result.streamId
    if (finished || signal?.aborted) {
      const id = streamId
      streamId = ''
      void invoke('job_stream_close', { streamId: id }).catch(() => {})
      return () => {}
    }
    const buffered = early.splice(0, early.length)
    buffered.forEach(deliver)
  } catch (err) {
    cleanup(false)
    throw err
  }
  return () => cleanup(true)
}
