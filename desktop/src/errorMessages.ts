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
  return '本机服务未能完成操作。请重试；若再次出现，请在设置中导出诊断包。'
}

export function markFailure(error?: Data) {
  const code = String(error?.code ?? '').toLowerCase()
  if (code === 'engine_disconnected' || code === 'interrupted')
    return '生成引擎已中断。可重试此项；若再次中断，请在设置中导出诊断包。'
  if (code === 'no_structure_preserving_package' ||
      (code === 'no_verified_package' && String(error?.message).includes('no real package preserves identifiable source holes and bodies')))
    return '生成的图组未能保留原图轮廓。可换清晰原图，或缩小选区后再试。'
  if (code === 'no_verified_package')
    return '此项已送入生成引擎，但没有图组通过成品校验。请检查所选图案，或换清晰原图再试。'
  if (/invalid.*(budget|capacity)|(budget|capacity).*invalid/.test(code))
    return '层数设置超出允许范围，请调整层数后再试。'
  if (/budget|capacity/.test(code))
    return '当前图层预算不足。可在允许范围内增加层数，或缩小选区后再试。'
  return apiErrorMessage(500, error?.message)
}
