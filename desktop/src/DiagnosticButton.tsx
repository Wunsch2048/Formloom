import { useEffect, useRef, useState } from 'react'
import { api, inHost, exportDiagnosticBundle } from './api'
import { Info } from './controls'
import { useApp } from './store'

export const FEEDBACK_ISSUES_URL = 'https://github.com/Wunsch2048/Formloom/issues/new/choose'

export function FailureHelpActions({
  page,
  compact,
  stopPropagation,
  className,
}: {
  page: string
  compact?: boolean
  stopPropagation?: boolean
  className?: string
}) {
  const { notify } = useApp()
  const pending = useRef(false)
  const [busy, setBusy] = useState(false)

  const openFeedbackPage = () => {
    void api('/system/open-url', { url: FEEDBACK_ISSUES_URL }).catch(() => {
      const opened = window.open(FEEDBACK_ISSUES_URL, '_blank', 'noopener,noreferrer')
      if (!opened) notify('无法自动打开反馈页：' + FEEDBACK_ISSUES_URL)
    })
  }

  const handleExportAndFeedback = async () => {
    if (pending.current) return
    if (!inHost) {
      openFeedbackPage()
      return
    }
    pending.current = true
    setBusy(true)
    try {
      const saved = await exportDiagnosticBundle(page)
      if (saved) {
        notify('诊断包已保存，正在打开反馈页（直接拖入刚保存的压缩包即可最快定位）')
        openFeedbackPage()
      }
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err || '')
      notify(detail.trim() ? `诊断包保存失败：${detail.trim().slice(0, 100)}` : '诊断包保存失败，请稍后在设置页导出')
    } finally {
      pending.current = false
      setBusy(false)
    }
  }

  return (
    <div
      className={`fl-fail-actions${compact ? ' is-compact' : ''}${className ? ' ' + className : ''}`}
      onClick={stopPropagation ? (e) => e.stopPropagation() : undefined}
    >
      <button
        type="button"
        className="btn-secondary btn-compact"
        disabled={busy}
        aria-busy={busy}
        data-tooltip={
          inHost
            ? '先保存脱敏诊断包（含显卡环境与报错日志），保存后自动打开反馈页'
            : '前往 GitHub Issues 反馈问题'
        }
        onClick={() => void handleExportAndFeedback()}
      >
        {busy ? '正在导出…' : '导出诊断并反馈'}
      </button>
    </div>
  )
}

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
