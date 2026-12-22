import type { Data, Side } from './types'

export const faceNames: Record<Side, string> = {
  left: '左车身', right: '右车身', top_rear: '顶·后背', rear: '车尾', front: '车头',
}

const deliveryReasons: Record<string, string> = {
  no_asset: '尚未添加素材', not_adopted: '尚未采用成品', adoption_stale: '请重新采用当前成品',
  asset_missing: '缺少素材', mark_unavailable: '图库图组不可用',
  capacity_exceeded: '超出车面层数上限', portrait_budget_exceeds_available: '超出可用层数',
  insufficient_portrait_capacity: '剩余层数不足', delivery_unavailable: '成品包不可用',
  backing_unavailable: '底影不可用',
}

export function deliveryReason(code: string) {
  return deliveryReasons[code] ?? '请回到车面检查素材和已采用的成品'
}

export function apiErrorMessage(status: number, detail: unknown): string {
  const data = detail && typeof detail === 'object' ? detail as Data : undefined
  const message = typeof detail === 'string' ? detail : data?.message
  if (typeof message === 'string' && /[\u3400-\u9fff]/.test(message)) return message
  if (data?.faces && typeof data.faces === 'object') {
    const entries = Object.entries(faceNames).filter(([side]) => data.faces[side])
    if (entries.length) return entries.map(([side, name]) => {
      const reasons = data.faces[side]?.reasons
      return name + '：' + (Array.isArray(reasons) && reasons.length ?
        reasons.map(deliveryReason).join('、') : '请重新检查此车面')
    }).join('；')
  }
  if (status === 422) return '提交的内容不符合要求，请检查输入后重试。'
  if (status === 404) return '未找到所选文件或记录，请重新选择。'
  if (status === 409) return '当前状态无法完成操作，请刷新后再试。'
  if (status === 403) return '没有执行此操作的权限，请检查当前账号和目录设置。'
  return '本地引擎未能完成操作。请重试；若再次出现，请在设置中导出诊断包。'
}

export function markFailure(error?: Data) {
  const code = String(error?.code ?? '').toLowerCase()
  if (code === 'engine_runtime_corrupted')
    return '车标引擎运行组件缺失或已损坏（可能被杀毒软件拦截或解压不完整）。请检查拦截记录、重新解压覆盖，或在设置中导出诊断包。'
  if (code === 'engine_disconnected' || code === 'interrupted')
    return '生成引擎已中断。可重试此项；若再次中断，请在设置中导出诊断包。'
  if (code === 'no_structure_preserving_package')
    return '图组未能保留原图轮廓或字孔。可增加层数，或框选提标后合并。'
  if (code === 'visible_needle')
    return '图组仍有明显越界笔画。请尝试框选提标，分块生成后合并。'
  if (code === 'cpu_fit_failed')
    return 'CPU 未能生成有效的图层。请切换到自动生成，或分块生成后合并。'
  if (['engine_execution_failed', 'module_c_dispatch_failed', 'native_quality_check_failed',
    'module_c_failed', 'generation_failed', 'quality_arbitration_failed'].includes(code))
    return '生成引擎执行或检查异常。请重试，若仍失败请在设置中导出诊断包。'
  if (code === 'no_verified_package')
    return '未能生成合格的贴图组。请切换计算方式重试，若仍失败请在设置中导出诊断包。'
  if (/invalid.*(budget|capacity)|(budget|capacity).*invalid/.test(code))
    return '层数设置超出允许范围，请调整层数后再试。'
  if (/budget|capacity/.test(code))
    return '当前图层预算不足。可在允许范围内增加层数，或缩小选区后再试。'
  return apiErrorMessage(500, error?.message)
}
