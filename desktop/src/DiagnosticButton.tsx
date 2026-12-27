import { useEffect, useRef, useState } from 'react'
import { inHost, exportDiagnosticBundle } from './api'
import { Info } from './controls'

export function DiagnosticButton({ page }: { page: string }) {
  const pending = useRef(false)
  const timerRef = useRef<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ text: string; error?: boolean } | null>(null)

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    }
  }, [])

  const showResult = (text: string, error = false) => {
    setResult({ text, error })
    if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null
      setResult(null)
    }, error ? 7000 : 4500)
  }

  async function exportBundle() {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    setResult(null)
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
    try {
      if (await exportDiagnosticBundle(page)) showResult('诊断包已保存')
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err || '')
      const summary = detail.trim().slice(0, 80)
      showResult(summary ? `诊断包保存失败：${summary}` : '诊断包保存失败', true)
    } finally {
      pending.current = false
      setBusy(false)
    }
  }

  const disabledTip = !inHost
    ? '仅桌面客户端支持导出本机诊断包'
    : busy
      ? '正在采集并保存诊断包…'
      : undefined

  return <div className="fl-diagnostic-action">
    <Info text="诊断包包含系统与显卡信息、近期错误和日志片段，可能保留文件名及部分路径。仅保存到你选择的位置，分享前请先检查内容。" />
    <button
      type="button"
      className="btn-secondary"
      disabled={!inHost || busy}
      data-tooltip={disabledTip}
      aria-busy={busy}
      onClick={() => void exportBundle()}
    >
      {busy ? '正在保存…' : '导出诊断包'}
    </button>
    {result && (
      <span role={result.error ? 'alert' : 'status'} className={result.error ? 'fl-warn' : undefined}>
        {result.text}
      </span>
    )}
  </div>
}
