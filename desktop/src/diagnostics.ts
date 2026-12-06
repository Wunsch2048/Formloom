import type { Data } from './types'

type EventKind = 'window_error' | 'unhandled_rejection' | 'api_failure' | 'startup_failure'
type Event = { at: number; kind: EventKind; message: string; method?: string; path?: string; status?: number }
const recent: Event[] = []
const capacity = 200
let next = 0
let capabilities: Data | null = null
const fh6: Data = {}

function summary(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  if (error && typeof error === 'object') {
    for (const name of ['message', 'msg', 'code', 'detail']) {
      const value = (error as Data)[name]
      if (typeof value === 'string') return value
    }
  }
  return Array.isArray(error) ? '请求参数或响应格式无效' : '未知错误'
}

function modelStates(report?: Data) {
  const states: Record<string, boolean> = {}
  for (const [name, info] of Object.entries(report?.models ?? {})) {
    if (typeof (info as Data)?.ready === 'boolean') states[name] = (info as Data).ready
  }
  return states
}

export function recordDiagnostic(kind: EventKind, error: unknown, request?: Pick<Event,'method'|'path'|'status'>) {
  // Only keep a human-readable summary. Request and response payloads stay out of the buffer.
  recent[next] = { at: Date.now(), kind, ...request, message: summary(error).slice(0, 1200) }
  next = (next + 1) % capacity
}

export function diagnosticRoute(path: string) {
  return path.split(/[?#]/, 1)[0]
}

export function observeDiagnosticResponse(path: string, value?: Data) {
  if (path === '/capabilities' && value && typeof value === 'object') {
    const gpu = value.gpu ?? value.gpu_platform
    capabilities = {
      at: Date.now(),
      apiVersion: value.api_version,
      gpu: gpu ? {
        available: gpu.available, status: gpu.status, driver: gpu.driver,
        devices: Array.isArray(gpu.devices) ? gpu.devices.slice(0, 16).map((device: Data) => ({
          name: device.name, compute: device.compute, supported: !!device.supported,
        })) : [],
      } : undefined,
      modelProviderReady: value.models?.provider_ready,
      models: modelStates(value.models),
    }
  }
  if (path === '/vehicles/sources') {
    fh6.discovery = Array.isArray(value?.sources) ? 'checked' : 'failed'
    if (Array.isArray(value?.sources)) fh6.sourceCount = value.sources.length
  }
  if (path === '/vehicles/index' && value && typeof value.count === 'number') {
    fh6.indexed = Boolean(value.version || value.media_dir)
    fh6.vehicleCount = value.count
    fh6.rescanRequired = value.rescan_required
  }
}

export function observeModelReadiness(value: Data) {
  if (!capabilities) return
  capabilities.modelProviderReady = value.provider_ready
  capabilities.models = modelStates(value)
}

export function diagnosticSnapshot(page: string) {
  const events = recent.length < capacity ? recent.slice() : [...recent.slice(next), ...recent.slice(0, next)]
  return { page, events, capabilities, fh6: { ...fh6 } }
}

window.addEventListener('error', event => {
  if (event instanceof ErrorEvent) recordDiagnostic('window_error', event.error ?? event.message)
})
window.addEventListener('unhandledrejection', event => recordDiagnostic('unhandled_rejection', event.reason))
