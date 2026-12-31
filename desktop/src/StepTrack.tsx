import type { CSSProperties } from 'react'
import './stepTrack.css'

export type StepStatus = 'pending' | 'active' | 'done' | 'error'

export type StepNode = {
  id: string
  label: string
  detail?: string
  status: StepStatus
}

type SegmentState = 'pending' | 'done' | 'error'

function segmentState(prev: StepNode | undefined, curr: StepNode | undefined): SegmentState {
  if (!prev || !curr) return 'pending'
  if (curr.status === 'error' && (prev.status === 'done' || prev.status === 'active')) {
    return 'error'
  }
  if (prev.status === 'done' && curr.status !== 'pending') {
    return 'done'
  }
  return 'pending'
}

function StepDotGlyph({ status, compact }: { status: StepStatus; compact?: boolean }) {
  const iconSize = compact ? 8 : 11
  if (status === 'done') {
    return (
      <svg
        className="fl-step-glyph"
        viewBox="0 0 16 16"
        width={iconSize}
        height={iconSize}
        fill="none"
        aria-hidden="true"
      >
        <path
          d="M3.6 8.3 6.6 11.3 12.6 5.1"
          stroke="currentColor"
          strokeWidth={compact ? 2.4 : 2.1}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    )
  }
  if (status === 'error') {
    return (
      <svg
        className="fl-step-glyph"
        viewBox="0 0 16 16"
        width={iconSize}
        height={iconSize}
        fill="none"
        aria-hidden="true"
      >
        <path
          d="M5 5 11 11M11 5 5 11"
          stroke="currentColor"
          strokeWidth={compact ? 2.4 : 2.1}
          strokeLinecap="round"
        />
      </svg>
    )
  }
  if (status === 'active') {
    return <span className="fl-step-core" aria-hidden="true" />
  }
  return null
}

export function StepTrack({
  steps,
  compact = false,
  className,
}: {
  steps: StepNode[]
  compact?: boolean
  className?: string
}) {
  if (!steps.length) return null
  const showDetailRow = !compact && steps.some((step) => Boolean(step.detail))
  const trackStyle = { '--fl-step-count': steps.length } as CSSProperties

  return (
    <ol
      className={
        'fl-step-track' +
        (compact ? ' is-compact' : '') +
        (className ? ' ' + className : '')
      }
      style={trackStyle}
      aria-label="步骤进度"
    >
      {steps.map((step, index) => {
        const leftState = index > 0 ? segmentState(steps[index - 1], step) : null
        const rightState = index < steps.length - 1 ? segmentState(step, steps[index + 1]) : null
        const tooltip = step.detail ? `${step.label}：${step.detail}` : undefined

        return (
          <li
            key={step.id}
            className={`fl-step-node is-${step.status}`}
            aria-current={step.status === 'active' ? 'step' : undefined}
            data-tooltip={compact && tooltip ? tooltip : undefined}
          >
            <div className="fl-step-rail-row" aria-hidden="true">
              <span
                className={
                  'fl-step-rail is-left' +
                  (leftState ? ` is-${leftState}` : ' is-hidden')
                }
              />
              <span className={`fl-step-dot is-${step.status}`}>
                <StepDotGlyph status={step.status} compact={compact} />
              </span>
              <span
                className={
                  'fl-step-rail is-right' +
                  (rightState ? ` is-${rightState}` : ' is-hidden')
                }
              />
            </div>
            <div className="fl-step-copy">
              <span className="fl-step-label">{step.label}</span>
              {showDetailRow && (
                <span
                  className="fl-step-detail"
                  data-tooltip={step.detail || undefined}
                >
                  {step.detail || '\u00A0'}
                </span>
              )}
            </div>
          </li>
        )
      })}
    </ol>
  )
}
