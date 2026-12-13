import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'

export type MicroStatus = 'idle' | 'queued' | 'running' | 'complete' | 'error'

/**
 * React Bits Micro: Status Mark
 * Compact circular SVG state indicator that morphs smoothly between idle / queued / running / complete / error.
 */
export function StatusMark({
  status,
  size = 15,
  className = '',
}: {
  status: MicroStatus
  size?: number
  className?: string
}) {
  return (
    <span
      className={`rb-status-mark is-${status} ${className}`.trim()}
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <svg viewBox="0 0 18 18" width={size} height={size}>
        <circle className="rb-sm-track" cx="9" cy="9" r="6.8" fill="none" strokeWidth="1.8" />
        {status === 'running' && (
          <circle className="rb-sm-arc" cx="9" cy="9" r="6.8" fill="none" strokeWidth="1.9" strokeLinecap="round" />
        )}
        {status === 'queued' && (
          <circle className="rb-sm-dot" cx="9" cy="9" r="2.2" />
        )}
        {status === 'complete' && (
          <path className="rb-sm-check" d="M5.6 9.2 8 11.6 12.6 6.8" fill="none" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
        )}
        {status === 'error' && (
          <path className="rb-sm-err" d="M6.4 6.4 11.6 11.6M11.6 6.4 6.4 11.6" fill="none" strokeWidth="1.8" strokeLinecap="round" />
        )}
      </svg>
    </span>
  )
}

/**
 * Two-stage loading indicator:
 *  Stage 1: spinning StatusMark ring
 *  Stage 2: sleek indeterminate sweeping progress bar (optional, enabled by default)
 */
export function LoadingIndicator({
  label,
  size = 16,
  inline = false,
  className = '',
}: {
  label?: string
  size?: number
  showBar?: boolean
  inline?: boolean
  className?: string
}) {
  return (
    <span className={`rb-loading${inline ? ' is-inline' : ''} ${className}`.trim()} role="status">
      <span className="rb-loading-row">
        <StatusMark status="running" size={size} className="fl-boot-ring" />
        {label && <span className="rb-loading-label">{label}</span>}
      </span>
    </span>
  )
}

export type SwipeAction = {
  label: string
  tone?: 'neutral' | 'danger'
  dismiss?: boolean
  onClick: () => void
}

/**
 * React Bits Micro: Swipe Row
 * Horizontal pointer-swipe row that snaps open on left drag to reveal 1–2 action buttons
 * without accidentally auto-deleting on over-drag.
 */
export function SwipeRow({
  actions,
  actionLabel = '移除',
  danger = true,
  disabled = false,
  onAction,
  className = '',
  children,
}: {
  actions?: SwipeAction[]
  actionLabel?: string
  danger?: boolean
  disabled?: boolean
  onAction?: () => void
  className?: string
  children: ReactNode
}) {
  const [offset, setOffset] = useState(0)
  const offsetRef = useRef(0)
  const suppressClickRef = useRef(false)
  const [dragging, setDragging] = useState(false)
  const [dismissing, setDismissing] = useState(false)
  const rowRef = useRef<HTMLDivElement>(null)
  const drag = useRef<{ id: number; startX: number; startY: number; base: number; locked?: 'x' | 'y'; moved: boolean } | null>(null)

  const applyOffset = (next: number) => {
    offsetRef.current = next
    setOffset(next)
  }

  const items: SwipeAction[] = actions && actions.length > 0
    ? actions
    : [{ label: actionLabel, tone: danger ? 'danger' : 'neutral', dismiss: true, onClick: () => onAction?.() }]

  const BTN_W = 68
  const TRAY_W = items.length * BTN_W

  useEffect(() => {
    if (offset >= -2) return
    const closeOutside = (e: PointerEvent) => {
      if (e.target instanceof Node && !rowRef.current?.contains(e.target)) {
        applyOffset(0)
      }
    }
    document.addEventListener('pointerdown', closeOutside)
    return () => document.removeEventListener('pointerdown', closeOutside)
  }, [offset])

  const triggerAction = (item: SwipeAction) => {
    if (item.dismiss) {
      setDismissing(true)
      applyOffset(-260)
      window.setTimeout(() => item.onClick(), 190)
    } else {
      applyOffset(0)
      item.onClick()
    }
  }

  return (
    <div ref={rowRef} className={`rb-swipe-row ${dismissing ? 'is-dismissing ' : ''}${className}`.trim()}>
      <div
        className="rb-swipe-back"
        aria-hidden={offset >= -2}
        style={{ opacity: offset < -2 ? 1 : 0, visibility: offset < -2 ? 'visible' : 'hidden' }}
      >
        {items.map((item, i) => (
          <button
            key={i}
            type="button"
            className={`rb-swipe-action is-${item.tone ?? 'neutral'}`}
            style={{ width: BTN_W }}
            tabIndex={offset < -20 ? 0 : -1}
            onClick={(e) => {
              e.stopPropagation()
              triggerAction(item)
            }}
          >
            {item.label}
          </button>
        ))}
      </div>
      <div
        className={`rb-swipe-front${dragging ? ' is-dragging' : ''}`}
        style={{ transform: `translate3d(${offset}px, 0, 0)` }}
        onDragStart={(e) => e.preventDefault()}
        onPointerDown={(e) => {
          if (disabled || dismissing || e.button !== 0) return
          if ((e.target as HTMLElement | null)?.closest('button')) return
          suppressClickRef.current = false
          drag.current = { id: e.pointerId, startX: e.clientX, startY: e.clientY, base: offsetRef.current, moved: false }
        }}
        onPointerMove={(e) => {
          const d = drag.current
          if (!d || d.id !== e.pointerId) return
          const dx = e.clientX - d.startX
          const dy = e.clientY - d.startY
          if (!d.locked) {
            if (Math.hypot(dx, dy) < 6) return
            if (Math.abs(dx) > Math.abs(dy) * 1.15) {
              d.locked = 'x'
              d.moved = true
              setDragging(true)
              window.getSelection?.()?.removeAllRanges()
              try {
                e.currentTarget.setPointerCapture(e.pointerId)
              } catch {
                /* ignore */
              }
            } else {
              d.locked = 'y'
              drag.current = null
              return
            }
          }
          if (d.locked === 'x') {
            let next = d.base + dx
            if (next > 0) next *= 0.2
            if (next < -TRAY_W) next = -TRAY_W + (next + TRAY_W) * 0.22
            applyOffset(next)
          }
        }}
        onPointerUp={(e) => {
          const d = drag.current
          drag.current = null
          if (!d || d.locked !== 'x') return
          suppressClickRef.current = true
          setDragging(false)
          try {
            e.currentTarget.releasePointerCapture(e.pointerId)
          } catch {
            /* ignore */
          }
          if (offsetRef.current <= -TRAY_W * 0.32) {
            applyOffset(-TRAY_W)
          } else {
            applyOffset(0)
          }
        }}
        onPointerCancel={() => {
          drag.current = null
          setDragging(false)
          applyOffset(offsetRef.current <= -TRAY_W * 0.5 ? -TRAY_W : 0)
        }}
        onClickCapture={(e) => {
          if (suppressClickRef.current) {
            suppressClickRef.current = false
            e.stopPropagation()
            e.preventDefault()
            return
          }
          if (offsetRef.current < -10) {
            e.stopPropagation()
            applyOffset(0)
          }
        }}
      >
        {children}
      </div>
    </div>
  )
}

/**
 * React Bits Micro: Thought Line
 * Collapsible live pipeline trace showing real solver stages + elapsed duration.
 */
export function ThoughtLine({
  title,
  duration,
  running,
  steps,
  defaultOpen = true,
  className = '',
}: {
  title: string
  duration?: string
  running?: boolean
  steps: { label: string; detail?: string; status: MicroStatus }[]
  defaultOpen?: boolean
  className?: string
}) {
  const [open, setOpen] = useState(defaultOpen)
  useEffect(() => {
    if (running) setOpen(true)
  }, [running])
  return (
    <div className={`rb-thought-line ${running ? 'is-running ' : ''}${open ? 'is-open ' : ''}${className}`.trim()}>
      <button
        type="button"
        className="rb-thought-head"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="rb-thought-spark" aria-hidden="true">✦</span>
        <span className={`rb-thought-title${running ? ' rb-shiny-text' : ''}`}>{title}</span>
        {duration && <span className="rb-thought-dur dot-num">{duration}</span>}
        <svg className="rb-thought-chev" viewBox="0 0 12 12" width="11" height="11" aria-hidden="true">
          <path d="M2.5 4.2 6 7.8 9.5 4.2" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && (
        <ul className="rb-thought-list">
          {steps.map((s, idx) => (
            <li key={idx} className={`rb-thought-step is-${s.status}`}>
              <StatusMark status={s.status} size={13} />
              <span className={`rb-thought-step-label${s.status === 'running' ? ' rb-shiny-text' : ''}`}>{s.label}</span>
              {s.detail && <span className="rb-thought-step-detail dot-num">{s.detail}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/**
 * React Bits Micro: Call Chip
 * Compact telemetry pill for engine runs / verification checks (`✓ CUDA 1.1 · 2500 层 · 18:42`).
 */
export function CallChip({
  status,
  tag,
  detail,
  metric,
  className = '',
}: {
  status: MicroStatus
  tag: string
  detail?: string
  metric?: string
  className?: string
}) {
  return (
    <span className={`rb-call-chip is-${status} ${className}`.trim()}>
      <StatusMark status={status} size={13} />
      <strong className="rb-cc-tag">{tag}</strong>
      {detail && <span className="rb-cc-detail">{detail}</span>}
      {metric && <span className="rb-cc-metric dot-num">{metric}</span>}
    </span>
  )
}

/**
 * React Bits Micro: Fuse Button
 * Two-step armed confirmation button with a smooth countdown fuse bar to prevent accidental destructive clicks.
 */
export function FuseButton({
  label,
  confirmLabel,
  fuseMs = 3200,
  danger = false,
  disabled = false,
  className = 'btn-secondary',
  onConfirm,
}: {
  label: string
  confirmLabel: string
  fuseMs?: number
  danger?: boolean
  disabled?: boolean
  className?: string
  onConfirm: () => void
}) {
  const [armed, setArmed] = useState(false)
  const timer = useRef<number | undefined>(undefined)

  useEffect(() => {
    return () => {
      if (timer.current != null) window.clearTimeout(timer.current)
    }
  }, [])

  useEffect(() => {
    if (disabled && armed) setArmed(false)
  }, [disabled, armed])

  const handleClick = () => {
    if (disabled) return
    if (!armed) {
      setArmed(true)
      if (timer.current != null) window.clearTimeout(timer.current)
      timer.current = window.setTimeout(() => setArmed(false), fuseMs)
      return
    }
    if (timer.current != null) window.clearTimeout(timer.current)
    setArmed(false)
    onConfirm()
  }

  return (
    <button
      type="button"
      disabled={disabled}
      className={`${className} rb-fuse-btn${armed ? ' is-armed' : ''}${danger ? ' is-danger' : ''}`}
      style={{ '--rb-fuse-ms': `${fuseMs}ms` } as React.CSSProperties}
      onClick={handleClick}
    >
      <span className="rb-fuse-bar" aria-hidden="true" />
      <span className="rb-fuse-label">{armed ? confirmLabel : label}</span>
    </button>
  )
}

/**
 * React Bits Micro: Folder Float
 * Tactile 3D folder card whose front flap tilts open on hover while up to 3 recent item thumbnails
 * gently peek out (purely visual, pointer-events: none, zero misclicks).
 */
export function FolderFloat({
  title,
  subtitle,
  active = false,
  dropActive = false,
  dropSuccess = false,
  peeks = [],
  menuSlot,
  onClick,
  onContextMenu,
  onDragOver,
  onDragLeave,
  onDrop,
}: {
  title: string
  subtitle: string
  active?: boolean
  dropActive?: boolean
  dropSuccess?: boolean
  peeks?: ReactNode[]
  menuSlot?: ReactNode
  onClick: () => void
  onContextMenu?: (e: React.MouseEvent<HTMLDivElement>) => void
  onDragOver?: (e: React.DragEvent<HTMLDivElement>) => void
  onDragLeave?: (e: React.DragEvent<HTMLDivElement>) => void
  onDrop?: (e: React.DragEvent<HTMLDivElement>) => void
}) {
  const shownPeeks = peeks.slice(0, 3)
  return (
    <div
      className={
        'rb-folder-wrap' +
        (active ? ' is-active' : '') +
        (dropActive ? ' is-drop-over' : '') +
        (dropSuccess ? ' is-drop-bounce' : '') +
        (shownPeeks.length ? ' has-peeks' : '')
      }
      onContextMenu={onContextMenu}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <button
        type="button"
        className="rb-folder-hit"
        aria-label={title}
        aria-description={subtitle}
        aria-pressed={active}
        onClick={onClick}
      >
        <span className="rb-folder-stage" aria-hidden="true">
          <span className="rb-folder-back">
            <span className="rb-folder-tab" />
          </span>
          {shownPeeks.length > 0 && (
            <span className="rb-folder-peeks" data-count={shownPeeks.length}>
              {shownPeeks.map((node, i) => (
                <span key={i} className={`rb-folder-peek-card is-p${i}`}>
                  {node}
                </span>
              ))}
            </span>
          )}
          <span className="rb-folder-front">
            <span className="rb-folder-meta">
              <strong className="rb-folder-title">{title}</strong>
              <small className="rb-folder-sub dot-num">{subtitle}</small>
            </span>
          </span>
        </span>
      </button>
      {menuSlot && <div className="rb-folder-actions">{menuSlot}</div>}
    </div>
  )
}

const DIGIT_REEL = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9']

/**
 * Mechanical odometer rolling counter — digits roll independently along Y
 * without layout shift; snaps cleanly when reduced-motion or GPU-busy is active.
 */
export function RollingNumber({
  value,
  suffix = '',
  className = '',
}: {
  value: number | string
  suffix?: string
  className?: string
}) {
  const chars = String(value).split('')
  return (
    <span className={'fl-odometer dot-num' + (className ? ' ' + className : '')} aria-label={String(value) + suffix}>
      <span className="fl-odometer-track" aria-hidden="true">
        {chars.map((ch, idx) => {
          const code = ch.charCodeAt(0)
          if (code >= 48 && code <= 57) {
            const digit = code - 48
            return (
              <span key={chars.length - idx} className="fl-odo-col">
                <span className="fl-odo-reel" style={{ transform: `translate3d(0, -${digit * 10}%, 0)` }}>
                  {DIGIT_REEL.map((d) => (
                    <span key={d} className={d === ch ? 'fl-odo-digit is-current' : 'fl-odo-digit'}><i>{d}</i></span>
                  ))}
                </span>
              </span>
            )
          }
          return <span key={`sep-${idx}`} className="fl-odo-sep"><i>{ch}</i></span>
        })}
        {suffix && <span className="fl-odo-sep"><i>{suffix}</i></span>}
      </span>
    </span>
  )
}

/**
 * Hydraulic measured-height morph container for dock/panel resize transitions.
 * Smoothly animates both expand (240ms) and collapse (210ms) with mid-flight reversal safety,
 * releasing height back to auto when idle so window resizing stays fluid.
 */
export function MorphHeight({
  children,
  className = '',
}: {
  children: ReactNode
  className?: string
}) {
  const outerRef = useRef<HTMLDivElement>(null)
  const innerRef = useRef<HTMLDivElement>(null)
  const prevHeight = useRef<number | null>(null)
  const timerRef = useRef(0)

  useLayoutEffect(() => {
    const outer = outerRef.current
    const inner = innerRef.current
    if (!outer || !inner) return

    const sync = () => {
      const cs = getComputedStyle(outer)
      const extra = cs.boxSizing === 'border-box'
        ? (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0) +
          (parseFloat(cs.borderTopWidth) || 0) + (parseFloat(cs.borderBottomWidth) || 0)
        : 0
      const next = Math.ceil(inner.getBoundingClientRect().height + extra)
      if (prevHeight.current === null) {
        prevHeight.current = next
        return
      }
      const from = prevHeight.current
      if (Math.abs(next - from) < 1) return
      prevHeight.current = next

      const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
      if (reduced) {
        outer.style.transition = ''
        outer.style.height = ''
        outer.classList.remove('is-morphing')
        return
      }

      window.clearTimeout(timerRef.current)
      const startHeight = outer.classList.contains('is-morphing')
        ? Math.ceil(outer.getBoundingClientRect().height)
        : from
      outer.style.transition = 'none'
      outer.style.height = `${startHeight}px`
      outer.classList.add('is-morphing')
      void outer.offsetHeight

      const gpuBusy = document.documentElement.dataset.gpuBusy === 'true'
      const dur = gpuBusy ? 85 : next > from ? 240 : 210
      outer.style.transition = `height ${dur}ms cubic-bezier(0.22, 1, 0.36, 1)`
      outer.style.height = `${next}px`

      timerRef.current = window.setTimeout(() => {
        outer.style.transition = ''
        outer.style.height = ''
        outer.classList.remove('is-morphing')
      }, dur + 30)
    }

    sync()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(sync)
    ro.observe(inner)
    return () => {
      ro.disconnect()
      window.clearTimeout(timerRef.current)
    }
  }, [])

  return (
    <div ref={outerRef} className={'fl-morph-height' + (className ? ' ' + className : '')}>
      <div ref={innerRef} className="fl-morph-height-inner">
        {children}
      </div>
    </div>
  )
}
