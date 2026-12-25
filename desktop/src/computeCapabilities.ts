import type { Data } from './types'

function matchDefaultDevice(gpu?: Data | null): Data | undefined {
  const devices: Data[] = Array.isArray(gpu?.devices) ? gpu.devices : []
  if (gpu?.default_device != null) {
    const matched = devices.find((device) => device.index === gpu.default_device)
    if (matched) return matched
  }
  if (devices.length === 1) return devices[0]
  return devices.find((device) => device?.available !== false && Boolean(device?.name)) ?? devices[0]
}

export function installedEngine(caps?: Data | null) {
  const engine = caps?.engine
  const rawProfile = typeof engine?.profile === 'string' ? engine.profile : null
  const legacyGpu = caps?.gpu ?? caps?.gpu_platform
  const legacyVk =
    legacyGpu?.backend === 'vulkan' ||
    (Array.isArray(caps?.module_c?.routes) && caps.module_c.routes.includes('vulkan'))
  const profile: 'cuda' | 'vulkan' =
    rawProfile === 'vulkan' || rawProfile === 'cuda'
      ? rawProfile
      : legacyVk
        ? 'vulkan'
        : 'cuda'
  const experimental = typeof engine?.experimental === 'boolean' ? engine.experimental : false
  const label = profile === 'vulkan' ? '通用引擎（Vulkan）' : '标准引擎（CUDA · 推荐）'
  const shortLabel = profile === 'vulkan' ? 'Vulkan 通用包' : 'CUDA 标准包'
  const activeBackend: 'cuda' | 'vulkan' | 'none' =
    engine?.backend === 'vulkan' || engine?.backend === 'cuda' || engine?.backend === 'none'
      ? engine.backend
      : legacyGpu?.available
        ? profile
        : 'none'
  const deviceName =
    typeof engine?.device_name === 'string' && engine.device_name
      ? engine.device_name
      : legacyGpu?.available
        ? matchDefaultDevice(legacyGpu)?.name || legacyGpu?.name || legacyGpu?.device || null
        : null
  return { profile, experimental, label, shortLabel, activeBackend, deviceName }
}

export function portraitDevice(caps?: Data | null) {
  const mod03 = caps?.engine?.modules?.['03']
  if (mod03) {
    const ready = Boolean(mod03.available)
    const backend =
      mod03.backend === 'vulkan'
        ? 'Vulkan'
        : mod03.backend === 'cuda'
          ? 'CUDA'
          : '显卡'
    const experimental = false
    const badge = ready
      ? backend === 'Vulkan'
        ? 'Vulkan'
        : backend === 'CUDA'
          ? 'CUDA'
          : '已就绪'
      : '立绘不可用'
    return {
      ready,
      backend,
      experimental,
      badge,
      status: String(mod03.status || (ready ? 'ready' : 'unavailable')),
      name: mod03.device_name || (ready ? backend + ' 已就绪' : ''),
      warning: mod03.message || '立绘生成不可用，请检查显卡驱动和运行组件。',
    }
  }
  const gpu = caps?.gpu ?? caps?.gpu_platform
  const ready = Boolean(gpu?.available)
  const active = matchDefaultDevice(gpu)
  const backend =
    gpu?.backend === 'vulkan'
      ? 'Vulkan'
      : gpu?.backend === 'cuda' || active?.compute
        ? 'CUDA'
        : '显卡'
  const experimental = false
  const badge = ready
    ? backend === 'Vulkan'
      ? 'Vulkan'
      : backend === 'CUDA'
        ? 'CUDA'
        : '已就绪'
    : '立绘不可用'
  return {
    ready,
    backend,
    experimental,
    badge,
    status: String(gpu?.status || (ready ? 'ready' : 'unavailable')),
    name: active?.name || gpu?.name || gpu?.device || (ready ? backend + ' 已就绪' : ''),
    warning: gpu?.message || '立绘生成不可用，请检查显卡驱动和运行组件。',
  }
}

export function markRoutes(caps?: Data | null) {
  // Module C probes its own runtime. The portrait device can be unavailable independently.
  const mark = caps?.module_c
  const mod04 = caps?.engine?.modules?.['04']
  const routes: string[] = Array.isArray(mark?.routes) ? mark.routes : []
  const imageWorkerAvailable = mark?.available !== false && routes.length > 0
  const installed = installedEngine(caps)
  const vk =
    routes.includes('vulkan') ||
    mod04?.backend === 'vulkan' ||
    (!routes.includes('cuda') &&
      (mark?.gpu_platform?.backend === 'vulkan' || installed.profile === 'vulkan'))
  const gpu = vk ? 'vulkan' : 'cuda'
  const label = vk ? 'Vulkan' : 'CUDA'
  const gpuAvailable =
    imageWorkerAvailable &&
    routes.includes(gpu) &&
    (mod04 ? Boolean(mod04.available) : mark?.gpu_platform?.available !== false)
  const options = [
    { value: 'auto', label: '自动' },
    { value: 'cpu', label: 'CPU' },
    { value: gpu, label },
  ].map((option) => ({
    ...option,
    disabled:
      !imageWorkerAvailable ||
      !routes.includes(option.value) ||
      (option.value === gpu && !gpuAvailable),
  }))
  const badge = gpuAvailable
    ? vk
      ? 'Vulkan'
      : 'CUDA'
    : imageWorkerAvailable
      ? '车标自动使用 CPU'
      : '车标图片不可用'
  const deviceName =
    mod04?.device_name ||
    (gpuAvailable ? matchDefaultDevice(mark?.gpu_platform)?.name || null : null)
  const help = !imageWorkerAvailable
    ? mod04?.message || '车标图片生成组件不可用。'
    : options[2].disabled
      ? mod04?.message || label + ' 不可用，自动模式使用 CPU。'
      : '自动按图形特征选择计算方式。CPU 适合规整字形和简单图标，' + label + ' 适合复杂图形。'
  function requireRoute(value: string) {
    if (!options.some((option) => option.value === value && !option.disabled)) {
      throw Error('原计算方式不可用，请重新选择后再生成。')
    }
    return value
  }
  return {
    options,
    help,
    gpu,
    label,
    badge,
    gpuAvailable,
    imageWorkerAvailable,
    deviceName,
    experimental: false,
    requireRoute,
  }
}

export function stripLeadingPortraitNotice(message: string): string {
  return message.replace(/^0?3?\s*立绘(?:生图|生成)不可用[。：:，,\s]*/, '').trim() || message
}
