import type { ReactNode } from 'react'
import './emptyStarter.css'

export type EmptyStarterAction = {
  label: string
  onClick: () => void
  primary?: boolean
  disabled?: boolean
}

export type EmptyStarterCardProps = {
  icon?: ReactNode
  kicker?: string
  title: string
  description: string
  actions?: EmptyStarterAction[]
  hint?: string
  compact?: boolean
  className?: string
}

export function EmptyStarterCard({
  icon,
  kicker,
  title,
  description,
  actions,
  hint,
  compact = false,
  className = '',
}: EmptyStarterCardProps) {
  const validActions = actions?.filter(Boolean) ?? []
  return (
    <div
      className={`fl-empty-starter${compact ? ' is-compact' : ''}${className ? ` ${className}` : ''}`}
      role="status"
    >
      {icon && (
        <div className="fl-empty-starter-icon" aria-hidden="true">
          {icon}
        </div>
      )}
      {kicker && <div className="fl-empty-starter-kicker">{kicker}</div>}
      <h3 className="fl-empty-starter-title">{title}</h3>
      <p className="fl-empty-starter-desc">{description}</p>
      {validActions.length > 0 && (
        <div className="fl-empty-starter-actions">
          {validActions.map((act, idx) => (
            <button
              key={`${act.label}-${idx}`}
              type="button"
              className={act.primary ? 'btn-primary' : 'btn-secondary'}
              disabled={act.disabled}
              onClick={act.onClick}
            >
              {act.label}
            </button>
          ))}
        </div>
      )}
      {hint && <p className="fl-empty-starter-hint">{hint}</p>}
    </div>
  )
}
