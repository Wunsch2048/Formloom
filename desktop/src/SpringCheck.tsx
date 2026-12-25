import { useEffect, useRef } from 'react'

export interface SpringCheckProps {
  checked: boolean
  indeterminate?: boolean
  disabled?: boolean
  size?: number
  onChange: (checked: boolean) => void
  ariaLabel?: string
  className?: string
}

/**
 * Circular spring-animated checkbox with SVG stroke-draw checkmark & indeterminate bar.
 * Wraps a native accessible `<input type="checkbox">` so `<label>` click & Space work natively.
 */
export function SpringCheck({
  checked,
  indeterminate = false,
  disabled = false,
  size = 16,
  onChange,
  ariaLabel,
  className = '',
}: SpringCheckProps) {
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (inputRef.current) {
      inputRef.current.indeterminate = indeterminate && !checked
    }
  }, [indeterminate, checked])

  const stateClass = checked
    ? ' is-checked'
    : indeterminate
      ? ' is-indeterminate'
      : ''

  return (
    <span
      className={`fl-spring-check${stateClass}${disabled ? ' is-disabled' : ''}${className ? ' ' + className : ''}`}
      style={{ width: size, height: size }}
    >
      <input
        ref={inputRef}
        type="checkbox"
        className="fl-spring-check-input"
        checked={checked}
        disabled={disabled}
        aria-label={ariaLabel}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className="fl-spring-check-box" aria-hidden="true">
        {checked && (
          <svg
            className="fl-spring-check-svg"
            viewBox="0 0 16 16"
            fill="none"
          >
            <path
              className="fl-spring-check-tick"
              d="M3.6 8.3 6.7 11.3 12.6 4.9"
              stroke="currentColor"
              strokeWidth="2.1"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        )}
        {!checked && indeterminate && (
          <svg
            className="fl-spring-check-svg"
            viewBox="0 0 16 16"
            fill="none"
          >
            <path
              className="fl-spring-check-dash"
              d="M4.5 8h7"
              stroke="currentColor"
              strokeWidth="2.1"
              strokeLinecap="round"
            />
          </svg>
        )}
      </span>
    </span>
  )
}
