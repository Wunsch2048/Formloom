import { Component, type ReactNode } from 'react'
import { DiagnosticButton } from './DiagnosticButton'
import { recordDiagnostic } from './diagnostics'

export class AppRecovery extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  componentDidCatch(error: Error) {
    recordDiagnostic('window_error', error)
  }

  render() {
    if (!this.state.failed) return this.props.children
    return (
      <div className="splash-overlay fl-splash-static">
        <div className="fl-splash-status" role="alert">
          <span>页面显示异常</span>
          <div className="fl-diagnostic-actions">
            <button type="button" className="btn-secondary" onClick={() => location.reload()}>恢复页面</button>
            <DiagnosticButton page="recovery" />
          </div>
        </div>
      </div>
    )
  }
}
