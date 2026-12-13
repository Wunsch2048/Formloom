import { Component, type ReactNode } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { TooltipLayer } from './controls'
import { DiagnosticButton } from './DiagnosticButton'
import { recordDiagnostic } from './diagnostics'

const isTauri = () => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window

export class AppRecovery extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  componentDidCatch(error: Error) {
    recordDiagnostic('window_error', error)
    if (isTauri()) {
      void invoke('arm_close_guard', { armed: false }).catch(() => {})
    }
  }

  closeWindow = () => {
    if (isTauri()) {
      void invoke('arm_close_guard', { armed: false })
        .catch(() => {})
        .finally(() => {
          void getCurrentWindow().close().catch(() => {
            void getCurrentWindow().destroy().catch(() => {})
          })
        })
    } else {
      window.close()
    }
  }

  render() {
    if (!this.state.failed) return this.props.children
    return (
      <div className="splash-overlay fl-splash-static" data-tauri-drag-region>
        <div className="fl-splash-status" role="alert">
          <span>页面显示异常，可尝试恢复页面、导出诊断包或关闭窗口后重开。</span>
          <div className="fl-diagnostic-actions">
            <button type="button" className="btn-primary" onClick={() => location.reload()}>恢复页面</button>
            <DiagnosticButton page="recovery" />
            <button type="button" className="btn-secondary" onClick={this.closeWindow}>关闭窗口</button>
          </div>
        </div>
        <TooltipLayer />
      </div>
    )
  }
}
