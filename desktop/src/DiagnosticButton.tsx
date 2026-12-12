import { useRef, useState } from 'react'
import { inHost, exportDiagnosticBundle } from './api'
import { Info } from './controls'

export function DiagnosticButton({ page }: { page: string }) {
  const pending = useRef(false)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState('')
  async function exportBundle() {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    setResult('')
    try {
      if (await exportDiagnosticBundle(page)) setResult('诊断包已保存')
    } catch {
      setResult('诊断包保存失败')
    } finally {
      pending.current = false
      setBusy(false)
    }
  }
  return <div className="fl-diagnostic-action">
    <Info text="诊断包包含系统与显卡信息、近期错误和日志片段，可能保留文件名及部分路径。仅保存到你选择的位置，分享前请先检查内容。" />
    <button type="button" className="btn-secondary" disabled={!inHost || busy}
      aria-busy={busy} onClick={() => void exportBundle()}>{busy ? '正在保存…' : '导出诊断包'}</button>
    {result && <span role="status">{result}</span>}
  </div>
}
