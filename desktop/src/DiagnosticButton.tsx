import { useRef, useState } from 'react'
import { inHost, exportDiagnosticBundle } from './api'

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
    <button type="button" className="btn-secondary" disabled={!inHost || busy}
      aria-busy={busy} onClick={() => void exportBundle()}>导出诊断包</button>
    {result && <span role="status">{result}</span>}
  </div>
}
