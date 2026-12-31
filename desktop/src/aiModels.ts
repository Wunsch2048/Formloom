import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'

export interface AiModelsStatus {
  mode: 'full' | 'minimal' | 'handdraw' | string
  status: 'not_installed' | 'incomplete' | 'installed' | string
  verified?: boolean
  cached?: boolean
  package_bytes?: number
  unpacked_bytes?: number
  installed_bytes?: number
  cache_bytes?: number
  download_bytes?: number
  missing_bytes?: number
  missing_files?: string[]
}

export interface AiModelsProgress {
  phase: string
  message: string
  completed_bytes: number
  total_bytes: number
}

const isTauriEnv = () => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window

export async function fetchAiModelsStatus(): Promise<AiModelsStatus | null> {
  if (!isTauriEnv()) return null
  try {
    return await invoke<AiModelsStatus>('ai_models_status')
  } catch {
    return null
  }
}

export async function runInstallAiModels(
  onProgress?: (progress: AiModelsProgress) => void,
): Promise<AiModelsStatus> {
  if (!isTauriEnv()) {
    throw new Error('仅桌面端支持在线补装本地 AI 模型')
  }
  const win = typeof window !== 'undefined' ? (window as unknown as Record<string, unknown>) : null
  const prevInstalling = Boolean(win?.__FORMLOOM_MODELS_INSTALLING__)
  if (win) win.__FORMLOOM_MODELS_INSTALLING__ = true
  let unlisten: (() => void) | undefined
  try {
    if (onProgress) {
      unlisten = await listen<AiModelsProgress>('formloom://ai-models-install', (event) => {
        if (event.payload) onProgress(event.payload)
      })
    }
    return await invoke<AiModelsStatus>('install_ai_models')
  } finally {
    unlisten?.()
    if (win && !prevInstalling) win.__FORMLOOM_MODELS_INSTALLING__ = false
  }
}

export async function runUninstallAiModels(
  opts: { targetMode: 'minimal' | 'handdraw'; removeCache?: boolean },
  onProgress?: (progress: AiModelsProgress) => void,
): Promise<AiModelsStatus> {
  if (!isTauriEnv()) {
    throw new Error('仅桌面端支持卸载本地 AI 模型')
  }
  const win = typeof window !== 'undefined' ? (window as unknown as Record<string, unknown>) : null
  const prevInstalling = Boolean(win?.__FORMLOOM_MODELS_INSTALLING__)
  if (win) win.__FORMLOOM_MODELS_INSTALLING__ = true
  let unlisten: (() => void) | undefined
  try {
    if (onProgress) {
      unlisten = await listen<AiModelsProgress>('formloom://ai-models-install', (event) => {
        if (event.payload) onProgress(event.payload)
      })
    }
    return await invoke<AiModelsStatus>('uninstall_ai_models', {
      targetMode: opts.targetMode,
      removeCache: Boolean(opts.removeCache),
    })
  } finally {
    unlisten?.()
    if (win && !prevInstalling) win.__FORMLOOM_MODELS_INSTALLING__ = false
  }
}

export function formatByteSize(bytes?: number | null): string | null {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return null
  if (bytes === 0) return '0 B'
  if (bytes >= 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + ' MiB'
  if (bytes >= 1024) return (bytes / 1024).toFixed(1) + ' KiB'
  return `${Math.round(bytes)} B`
}

export function formatMiB(bytes?: number | null): string {
  const formatted = formatByteSize(bytes)
  return formatted ?? '339.4 MiB'
}

export function describeAiModelsInstall(status: AiModelsStatus): string {
  const pkg = formatByteSize(status.package_bytes)
  const dl = formatByteSize(status.download_bytes)
  const suffix = '仅「抠图配色」需要；生图与导出不受影响。'
  if (status.download_bytes === 0) {
    return `${pkg ? `模型包 ${pkg} · ` : ''}已命中有效本地缓存（本次需下载 0 B），${suffix}`
  }
  if (dl && pkg && status.download_bytes !== status.package_bytes) {
    return `模型包 ${pkg} · 本次需下载 ${dl}，${suffix}`
  }
  if (dl) {
    return `本次需下载 ${dl}，${suffix}`
  }
  if (pkg) {
    return `模型包约 ${pkg}，${suffix}`
  }
  return `约 339.4 MiB，${suffix}`
}
