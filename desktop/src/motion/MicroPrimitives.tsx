import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

export type MicroStatus = 'idle' | 'queued' | 'running' | 'complete' | 'error'

/**
 * React Bits Micro: Status Mark
 * Compact state indicator: 2×2 dual-capsule crawl with accent lead when running, crisp SVG ring/check/error otherwise.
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
      style={{ width: size, height: size, '--rb-sm-sz': `${size}px` } as CSSProperties}
      aria-hidden="true"
    >
      {status === 'running' ? (
        <span className="rb-sm-crawl">
          <i className="rb-sm-pill is-a" />
          <i className="rb-sm-pill is-b" />
        </span>
      ) : (
        <svg viewBox="0 0 18 18" width={size} height={size}>
          <circle className="rb-sm-track" cx="9" cy="9" r="6.8" fill="none" strokeWidth="1.8" />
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
      )}
    </span>
  )
}

type LatticePattern = 'orbit' | 'ripple' | 'dots' | 'spiral'

const LATTICE_PATTERNS: Record<
  LatticePattern,
  { seq: (number | null)[]; loop: number; scale: number; lit: '62' | '45' | '35' }
> = {
  orbit: { seq: [0, 1, 2, 7, null, 3, 6, 5, 4], loop: 8, scale: 1.2, lit: '62' },
  ripple: { seq: [2, 1, 2, 1, 0, 1, 2, 1, 2], loop: 4.8, scale: 1.45, lit: '62' },
  dots: { seq: [0, 1, 2, 0, 1, 2, 0, 1, 2], loop: 3, scale: 2.2, lit: '45' },
  spiral: { seq: [0, 1, 2, 7, 8, 3, 6, 5, 4], loop: 9, scale: 1.15, lit: '35' },
}

const LATTICE_DONE_CELLS = new Set([2, 3, 5, 7])
const LATTICE_ERR_CELLS = new Set([0, 2, 4, 6, 8])

function formatStopwatch(ms: number): string {
  const sec = ms / 1000
  if (sec < 60) return `${sec.toFixed(1)}s`
  const m = Math.floor(sec / 60)
  const rem = sec - m * 60
  return `${m}m ${rem.toFixed(1)}s`
}

/**
 * React Bits Micro: Lattice Loader
 * Bespoke Nothing OS 3×3 circular dot-matrix wave loader with optional done/error dot marks
 * and zero-rerender FormloomNdot stopwatch timer.
 */
export function LatticeLoader({
  label,
  status = 'running',
  pattern = 'orbit',
  size = 18,
  showTimer = false,
  inline = false,
  className = '',
}: {
  label?: string
  status?: 'running' | 'done' | 'error'
  pattern?: LatticePattern
  size?: number
  showTimer?: boolean
  inline?: boolean
  className?: string
}) {
  const timerRef = useRef<HTMLSpanElement>(null)
  const startedAtRef = useRef<number>(performance.now())

  useEffect(() => {
    if (!showTimer || status !== 'running') return
    startedAtRef.current = performance.now()
    const el = timerRef.current
    if (el) el.textContent = '0.0s'
    const id = window.setInterval(() => {
      if (timerRef.current) {
        timerRef.current.textContent = formatStopwatch(performance.now() - startedAtRef.current)
      }
    }, 100)
    return () => window.clearInterval(id)
  }, [showTimer, status])

  const pat = LATTICE_PATTERNS[pattern]
  const stepMs = 85
  const d = stepMs * pat.scale
  const cycleMs = Math.round(pat.loop * d)
  const gap = Math.max(1.5, Math.round(size * 0.11 * 10) / 10)
  const cell = Math.max(2.5, Math.round(((size - gap * 2) / 3) * 10) / 10)

  return (
    <span
      className={`rb-lattice${inline ? ' is-inline' : ''} is-${status} ${className}`.trim()}
      role="status"
      style={
        {
          '--rb-lat-cell': `${cell}px`,
          '--rb-lat-gap': `${gap}px`,
          '--rb-lat-cycle': `${cycleMs}ms`,
        } as CSSProperties
      }
    >
      <span className="rb-lattice-grid" aria-hidden="true">
        <span className={`rb-lattice-layer is-run lit-${pat.lit}`}>
          {pat.seq.map((unit, idx) =>
            unit === null ? (
              <i key={idx} className="rb-lattice-dot is-hole" />
            ) : (
              <i
                key={idx}
                className="rb-lattice-dot"
                style={{ animationDelay: `${Math.round(unit * d) - cycleMs * 2}ms` }}
              />
            ),
          )}
        </span>
        <span className="rb-lattice-layer is-mark">
          {Array.from({ length: 9 }, (_, idx) => {
            const lit =
              status === 'done'
                ? LATTICE_DONE_CELLS.has(idx)
                : status === 'error'
                  ? LATTICE_ERR_CELLS.has(idx)
                  : false
            return <i key={idx} className={`rb-lattice-dot${lit ? ' is-mark-lit' : ''}`} />
          })}
        </span>
      </span>
      {label && <span className="rb-lattice-label">{label}</span>}
      {showTimer && (
        <span ref={timerRef} className="rb-lattice-timer dot-num">
          0.0s
        </span>
      )}
    </span>
  )
}

/**
 * Unified Formloom loading indicator backed by the 3×3 circular dot-matrix LatticeLoader.
 */
export function LoadingIndicator({
  label,
  size = 18,
  showTimer = false,
  inline = false,
  className = '',
}: {
  label?: string
  size?: number
  showBar?: boolean
  showTimer?: boolean
  inline?: boolean
  className?: string
}) {
  return (
    <LatticeLoader
      label={label}
      size={Math.max(15, size)}
      showTimer={showTimer}
      inline={inline}
      className={className}
    />
  )
}

export type SwipeAction = {
  label: string
  tone?: 'neutral' | 'danger'
  dismiss?: boolean
  onClick: () => void | Promise<unknown>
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
  onAction?: () => void | Promise<unknown>
  className?: string
  children: ReactNode
}) {
  const [offset, setOffset] = useState(0)
  const offsetRef = useRef(0)
  const suppressClickRef = useRef(false)
  const busyRef = useRef(false)
  const timerRef = useRef(0)
  const mountedRef = useRef(true)
  const [dragging, setDragging] = useState(false)
  const [dismissing, setDismissing] = useState(false)
  const rowRef = useRef<HTMLDivElement>(null)
  const drag = useRef<{ id: number; startX: number; startY: number; base: number; locked?: 'x' | 'y'; moved: boolean } | null>(null)

  const applyOffset = (next: number) => {
    offsetRef.current = next
    setOffset(next)
  }

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (timerRef.current) {
        window.clearTimeout(timerRef.current)
        timerRef.current = 0
      }
    }
  }, [])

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
    if (disabled || busyRef.current) return
    busyRef.current = true
    const restore = () => {
      if (!mountedRef.current) return
      setDismissing(false)
      applyOffset(0)
    }
    const invokeAction = () => {
      let result: unknown
      try {
        result = item.onClick()
      } catch {
        restore()
        busyRef.current = false
        return
      }
      if (result && typeof (result as PromiseLike<unknown>).then === 'function') {
        Promise.resolve(result).then(
          (val) => {
            if (!mountedRef.current) return
            if (val === false && item.dismiss) restore()
            busyRef.current = false
          },
          () => {
            restore()
            busyRef.current = false
          },
        )
      } else {
        if (result === false && item.dismiss) restore()
        busyRef.current = false
      }
    }
    if (item.dismiss) {
      setDismissing(true)
      applyOffset(-260)
      timerRef.current = window.setTimeout(() => {
        timerRef.current = 0
        if (!mountedRef.current) return
        invokeAction()
      }, 190)
    } else {
      applyOffset(0)
      invokeAction()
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
  prefix,
  badge,
  title,
  duration,
  running,
  steps,
  defaultOpen = true,
  className = '',
}: {
  prefix?: ReactNode
  badge?: ReactNode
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
  const hasPrefix = Boolean(prefix)
  const cleanTitle = hasPrefix ? title.replace(/^·\s*/, '') : title
  return (
    <div className={`rb-thought-line ${running ? 'is-running ' : ''}${open ? 'is-open ' : ''}${hasPrefix ? 'has-prefix ' : ''}${className}`.trim()}>
      <button
        type="button"
        className="rb-thought-head"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        {hasPrefix ? (
          <>
            <span className="rb-thought-head-top">
              <span className="rb-thought-spark" aria-hidden="true">✦</span>
              <span className="rb-thought-prefix">{prefix}</span>
              {badge && <span className="rb-thought-badge">{badge}</span>}
              <svg className="rb-thought-chev" viewBox="0 0 12 12" width="11" height="11" aria-hidden="true">
                <path d="M2.5 4.2 6 7.8 9.5 4.2" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </span>
            <span className="rb-thought-head-sub">
              <span className={`rb-thought-title${running ? ' rb-shiny-text' : ''}`}>{cleanTitle}</span>
              {duration && <span className="rb-thought-dur dot-num">{duration}</span>}
            </span>
          </>
        ) : (
          <>
            <span className="rb-thought-spark" aria-hidden="true">✦</span>
            {badge && <span className="rb-thought-badge">{badge}</span>}
            <span className={`rb-thought-title${running ? ' rb-shiny-text' : ''}`}>{title}</span>
            {duration && <span className="rb-thought-dur dot-num">{duration}</span>}
            <svg className="rb-thought-chev" viewBox="0 0 12 12" width="11" height="11" aria-hidden="true">
              <path d="M2.5 4.2 6 7.8 9.5 4.2" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </>
        )}
      </button>
      <SmoothCollapse open={open} gapTop={8}>
        <ul className="rb-thought-list">
          {steps.map((s, idx) => (
            <li key={idx} className={`rb-thought-step is-${s.status}`}>
              <StatusMark status={s.status} size={13} />
              <span className={`rb-thought-step-label${s.status === 'running' ? ' rb-shiny-text' : ''}`}>{s.label}</span>
            </li>
          ))}
        </ul>
      </SmoothCollapse>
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

function RollingDigit({ char, dir }: { char: string; dir?: 'up' | 'down' }) {
  const prevRef = useRef(char)
  const [roll, setRoll] = useState<{ from: string; dir: 'up' | 'down'; seq: number } | null>(null)

  useEffect(() => {
    const prev = prevRef.current
    if (prev === char) return
    prevRef.current = char
    const reduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    if (reduced) {
      setRoll(null)
      return
    }
    const rollDir: 'up' | 'down' = dir ?? (char > prev ? 'up' : 'down')
    setRoll((old) => ({ from: prev, dir: rollDir, seq: (old?.seq ?? 0) + 1 }))
  }, [char, dir])

  useEffect(() => {
    if (!roll) return
    const gpuBusy = document.documentElement.dataset.gpuBusy === 'true'
    const ms = gpuBusy ? 100 : 210
    const timer = window.setTimeout(() => setRoll(null), ms)
    return () => window.clearTimeout(timer)
  }, [roll])

  return (
    <span className="fl-odo-col">
      <span
        key={roll ? `in-${roll.seq}` : 'idle'}
        className={roll ? `fl-odo-cur is-enter-${roll.dir}` : 'fl-odo-cur'}
      >
        {char}
      </span>
      {roll && (
        <span
          key={`out-${roll.seq}`}
          className={`fl-odo-prev is-exit-${roll.dir}`}
          aria-hidden="true"
        >
          {roll.from}
        </span>
      )}
    </span>
  )
}

/**
 * Zero-drift odometer rolling counter — inherits parent font family (pixel dot-matrix
 * in display KPIs, crisp tabular sans in body UI) and keeps every resting digit on the
 * exact native text baseline with 0.000px drift across 0–9 at any DPI scale.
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
  const rawText = typeof value === 'number'
    ? String(Number.isFinite(value) ? value : 0)
    : (() => {
        const s = String(value)
        return s === 'NaN' || s === 'Infinity' || s === '-Infinity' ? '0' : s
      })()
  const numericVal = typeof value === 'number'
    ? (Number.isFinite(value) ? value : 0)
    : Number(rawText.replace(/,/g, ''))
  const hasNumeric = Number.isFinite(numericVal)
  const trendRef = useRef<{ prev: number; dir: 'up' | 'down' }>({
    prev: hasNumeric ? numericVal : 0,
    dir: 'up',
  })
  if (hasNumeric && numericVal !== trendRef.current.prev) {
    trendRef.current = {
      prev: numericVal,
      dir: numericVal >= trendRef.current.prev ? 'up' : 'down',
    }
  }
  const rollDir = hasNumeric ? trendRef.current.dir : undefined
  const chars = rawText.split('')
  const dotIdx = rawText.indexOf('.')
  const intEnd = dotIdx >= 0 ? dotIdx : chars.length
  return (
    <span className={'fl-odometer' + (className ? ' ' + className : '')} aria-label={rawText + suffix}>
      <span className="fl-odometer-track" aria-hidden="true">
        {chars.map((ch, idx) => {
          const code = ch.charCodeAt(0)
          const isDigit = code >= 48 && code <= 57
          if (idx === dotIdx) {
            return <span key="dot" className="fl-odo-sep">{ch}</span>
          }
          const slotKey = idx < intEnd
            ? (isDigit ? `int-${intEnd - idx}` : `isep-${intEnd - idx}`)
            : (isDigit ? `frac-${idx - dotIdx}` : `fsep-${idx - dotIdx}`)
          if (isDigit) {
            return <RollingDigit key={slotKey} char={ch} dir={rollDir} />
          }
          return <span key={slotKey} className="fl-odo-sep">{ch}</span>
        })}
        {suffix && <span className="fl-odo-sep">{suffix}</span>}
      </span>
    </span>
  )
}

/**
 * React Bits Micro: usePresence
 * Keeps conditional popovers/drawers mounted briefly during exit so close transitions
 * play smoothly without delaying enter focus/measurement or leaving ghost clicks.
 */
export function usePresence(
  open: boolean,
  exitMs = 155,
): { mounted: boolean; exiting: boolean } {
  const [kept, setKept] = useState(open)
  const timerRef = useRef(0)

  useEffect(() => {
    window.clearTimeout(timerRef.current)
    if (open) {
      setKept(true)
      return
    }
    const reduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    if (reduced) {
      setKept(false)
      return
    }
    const gpuBusy = document.documentElement.dataset.gpuBusy === 'true'
    const dur = gpuBusy ? Math.min(80, exitMs) : exitMs
    timerRef.current = window.setTimeout(() => {
      setKept(false)
    }, dur)
    return () => {
      window.clearTimeout(timerRef.current)
    }
  }, [open, exitMs])

  const mounted = open || kept
  return { mounted, exiting: !open && kept }
}

/**
 * React Bits Micro: Smooth Collapse
 * Universal zero-jitter CSS Grid (0fr <-> 1fr) expand/collapse wrapper with opacity + subtle vertical glide,
 * exit-frame presence retention (so null-cleared panels animate closed smoothly), inert focus shielding,
 * reduced-motion and GPU-busy degradation.
 */
export function SmoothCollapse({
  open,
  children,
  className = '',
  bodyClassName = '',
  gapTop,
  unmountOnExit = true,
}: {
  open: boolean
  children: ReactNode
  className?: string
  bodyClassName?: string
  gapTop?: number
  unmountOnExit?: boolean
}) {
  const [mounted, setMounted] = useState(open)
  const [shown, setShown] = useState(open)
  const hostRef = useRef<HTMLDivElement>(null)
  const lastChildrenRef = useRef<ReactNode>(open ? children : null)
  const raf1Ref = useRef(0)
  const raf2Ref = useRef(0)
  const timerRef = useRef(0)

  if (open && children !== null && children !== undefined && children !== false) {
    lastChildrenRef.current = children
  }

  useEffect(() => {
    cancelAnimationFrame(raf1Ref.current)
    cancelAnimationFrame(raf2Ref.current)
    window.clearTimeout(timerRef.current)

    const reduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

    if (open) {
      setMounted(true)
      if (reduced) {
        setShown(true)
      } else {
        raf1Ref.current = requestAnimationFrame(() => {
          raf2Ref.current = requestAnimationFrame(() => {
            setShown(true)
          })
        })
      }
    } else {
      setShown(false)
      if (unmountOnExit) {
        if (reduced) {
          setMounted(false)
        } else {
          const gpuBusy = document.documentElement.dataset.gpuBusy === 'true'
          timerRef.current = window.setTimeout(() => {
            setMounted(false)
          }, gpuBusy ? 115 : 255)
        }
      }
    }

    return () => {
      cancelAnimationFrame(raf1Ref.current)
      cancelAnimationFrame(raf2Ref.current)
      window.clearTimeout(timerRef.current)
    }
  }, [open, unmountOnExit])

  const shouldRender = open || mounted || !unmountOnExit

  useEffect(() => {
    const el = hostRef.current as (HTMLDivElement & { inert?: boolean }) | null
    if (!el) return
    el.inert = !shown
  }, [shown, shouldRender])

  if (!shouldRender) return null

  const content = open ? children : lastChildrenRef.current

  return (
    <div
      ref={hostRef}
      className={`rb-collapse${shown ? ' is-open' : ''}${className ? ` ${className}` : ''}`}
      aria-hidden={!shown || undefined}
    >
      <div className="rb-collapse-inner">
        <div
          className={`rb-collapse-body${bodyClassName ? ` ${bodyClassName}` : ''}`}
          style={gapTop ? { paddingTop: gapTop } : undefined}
        >
          {content}
        </div>
      </div>
    </div>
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

/**
 * React Bits Micro: Scrub Field
 * Compact industrial numeric control: drag horizontally to scrub with Shift (10×) / Alt (0.1×)
 * modifier rebasing, logarithmic rubber-band overshoot + spring snap-back at bounds, and a
 * floating FormloomNdot delta pill; click (<3px) to type an exact value.
 */
export function ScrubField({
  label,
  value,
  onChange,
  onScrubEnd,
  min = -Infinity,
  max = Infinity,
  step = 1,
  precision = 1,
  sensitivity = 2,
  unit = '',
  coarseMultiplier = 10,
  fineMultiplier = 0.1,
  rubberReach = 8,
  disabled = false,
  className = '',
}: {
  label: string
  value: number
  onChange: (next: number, commit: boolean) => void
  onScrubEnd?: () => void
  min?: number
  max?: number
  step?: number
  precision?: number
  sensitivity?: number
  unit?: string
  coarseMultiplier?: number
  fineMultiplier?: number
  rubberReach?: number
  disabled?: boolean
  className?: string
}) {
  const chipRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const ghostRef = useRef<HTMLSpanElement>(null)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [scrubbing, setScrubbing] = useState(false)
  const [displayVal, setDisplayVal] = useState(value)
  const [overBound, setOverBound] = useState(false)
  const snapRafRef = useRef(0)
  const leanRef = useRef(0)

  const hasBounds = Number.isFinite(min) && Number.isFinite(max) && max > min
  const clampVal = (v: number) => Math.min(max, Math.max(min, v))
  const roundVal = (v: number) => Number(v.toFixed(precision))
  const reach = hasBounds ? Math.max(step, (rubberReach / 100) * (max - min)) : 0

  const bendVal = (raw: number): number => {
    if (!hasBounds || reach <= 0) return raw
    if (raw < min) return min - reach * Math.log1p((min - raw) / reach)
    if (raw > max) return max + reach * Math.log1p((raw - max) / reach)
    return raw
  }

  const unbendVal = (disp: number): number => {
    if (!hasBounds || reach <= 0) return disp
    if (disp < min) return min - reach * Math.expm1((min - disp) / reach)
    if (disp > max) return max + reach * Math.expm1((disp - max) / reach)
    return disp
  }

  useEffect(() => {
    if (!scrubbing && !editing) {
      setDisplayVal(value)
    }
  }, [value, scrubbing, editing])

  useEffect(() => {
    return () => {
      if (snapRafRef.current) cancelAnimationFrame(snapRafRef.current)
      if (dragRef.current?.active) document.documentElement.style.cursor = ''
    }
  }, [])

  const applyLean = (disp: number) => {
    const chip = chipRef.current
    if (!chip) return
    if (!hasBounds || reach <= 0) {
      if (leanRef.current !== 0) {
        leanRef.current = 0
        chip.style.transform = ''
      }
      return
    }
    const clamped = clampVal(disp)
    const over = disp - clamped
    const leanPx = Math.max(-1, Math.min(1, over / reach)) * 4
    leanRef.current = leanPx
    chip.style.transform = Math.abs(leanPx) > 0.05 ? `translateX(${leanPx.toFixed(2)}px)` : ''
  }

  const animateSnapBack = (fromDisp: number, toBound: number) => {
    if (snapRafRef.current) cancelAnimationFrame(snapRafRef.current)
    const start = performance.now()
    const dur = 260
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / dur)
      const ease = 1 - Math.pow(1 - t, 3)
      const cur = fromDisp + (toBound - fromDisp) * ease
      setDisplayVal(cur)
      applyLean(cur)
      if (t < 1) {
        snapRafRef.current = requestAnimationFrame(tick)
      } else {
        snapRafRef.current = 0
        setOverBound(false)
        setDisplayVal(toBound)
        applyLean(toBound)
      }
    }
    snapRafRef.current = requestAnimationFrame(tick)
  }

  const dragRef = useRef<{
    pointerId: number
    startX: number
    anchorX: number
    lastClientX: number
    anchorRaw: number
    before: number
    lastDisp: number
    left: number
    active: boolean
    mult: number
  } | null>(null)

  const multOf = (e: { shiftKey?: boolean; altKey?: boolean }) =>
    e.shiftKey ? coarseMultiplier : e.altKey ? fineMultiplier : 1

  const callbacksRef = useRef({ onChange, onScrubEnd, multOf, unbendVal, applyLean })
  callbacksRef.current = { onChange, onScrubEnd, multOf, unbendVal, applyLean }

  const updateGhost = (clientX: number, delta: number) => {
    const g = ghostRef.current
    const drag = dragRef.current
    if (!g || !drag) return
    const relX = Math.max(8, Math.min((chipRef.current?.offsetWidth ?? 120) - 8, clientX - drag.left))
    g.style.translate = `calc(${relX.toFixed(1)}px - 50%) -100%`
    const sign = delta > 0 ? '+' : delta < 0 ? '−' : '±'
    g.textContent = `${sign}${Math.abs(delta).toFixed(precision)}${unit}`
  }

  useEffect(() => {
    if (!scrubbing) return
    const onMod = (e: KeyboardEvent) => {
      const d = dragRef.current
      if (!d || !d.active) return
      const cb = callbacksRef.current
      const nextMult = cb.multOf(e)
      if (nextMult !== d.mult) {
        d.anchorRaw = cb.unbendVal(d.lastDisp)
        d.anchorX = d.lastClientX
        d.mult = nextMult
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        dragRef.current = null
        const chip = chipRef.current
        try {
          if (chip?.hasPointerCapture(d.pointerId)) {
            chip.releasePointerCapture(d.pointerId)
          }
        } catch {
          /* ignore */
        }
        document.documentElement.style.cursor = ''
        setScrubbing(false)
        setOverBound(false)
        setDisplayVal(d.before)
        cb.applyLean(d.before)
        cb.onChange(d.before, true)
        cb.onScrubEnd?.()
      }
    }
    window.addEventListener('keydown', onMod, true)
    window.addEventListener('keyup', onMod)
    return () => {
      window.removeEventListener('keydown', onMod, true)
      window.removeEventListener('keyup', onMod)
    }
  }, [scrubbing])

  const commitDraft = (rawText: string) => {
    setEditing(false)
    const parsed = Number(rawText.trim())
    if (Number.isFinite(parsed)) {
      const next = roundVal(clampVal(parsed))
      setDisplayVal(next)
      onChange(next, true)
    } else {
      setDisplayVal(value)
    }
  }

  const shown = Number.isFinite(displayVal) ? displayVal : 0
  const fillPct = hasBounds ? Math.max(0, Math.min(100, ((clampVal(shown) - min) / (max - min)) * 100)) : 0

  return (
    <div
      ref={chipRef}
      className={`rb-scrub-field${scrubbing ? ' is-scrubbing' : ''}${editing ? ' is-editing' : ''}${disabled ? ' is-disabled' : ''} ${className}`.trim()}
      data-over={overBound ? 'true' : undefined}
      onPointerDown={(e) => {
        if (disabled || editing || e.button !== 0) return
        if (snapRafRef.current) {
          cancelAnimationFrame(snapRafRef.current)
          snapRafRef.current = 0
        }
        e.preventDefault()
        const rect = e.currentTarget.getBoundingClientRect()
        try {
          e.currentTarget.setPointerCapture(e.pointerId)
        } catch {
          /* ignore */
        }
        const safeStart = Number.isFinite(value) ? value : (Number.isFinite(min) ? min : 0)
        dragRef.current = {
          pointerId: e.pointerId,
          startX: e.clientX,
          anchorX: e.clientX,
          lastClientX: e.clientX,
          anchorRaw: safeStart,
          before: safeStart,
          lastDisp: safeStart,
          left: rect.left,
          active: false,
          mult: multOf(e),
        }
      }}
      onPointerMove={(e) => {
        const d = dragRef.current
        if (!d || d.pointerId !== e.pointerId) return
        d.lastClientX = e.clientX
        const slack = e.pointerType === 'touch' ? 8 : 3
        if (!d.active) {
          if (Math.abs(e.clientX - d.startX) < slack) return
          d.active = true
          d.anchorX = e.clientX
          setScrubbing(true)
          document.documentElement.style.cursor = 'ew-resize'
        }
        const m = multOf(e)
        if (m !== d.mult) {
          d.anchorRaw = unbendVal(d.lastDisp)
          d.anchorX = e.clientX
          d.mult = m
        }
        const steps = Math.round((e.clientX - d.anchorX) / sensitivity)
        const raw = d.anchorRaw + steps * step * d.mult
        const disp = bendVal(raw)
        const clamped = roundVal(clampVal(disp))
        d.lastDisp = disp
        setDisplayVal(disp)
        const isOver = hasBounds && (disp < min - 1e-6 || disp > max + 1e-6)
        setOverBound(isOver)
        applyLean(disp)
        updateGhost(e.clientX, clamped - d.before)
        onChange(clamped, false)
      }}
      onPointerUp={(e) => {
        const d = dragRef.current
        if (!d || d.pointerId !== e.pointerId) return
        dragRef.current = null
        try {
          e.currentTarget.releasePointerCapture(e.pointerId)
        } catch {
          /* ignore */
        }
        document.documentElement.style.cursor = ''
        if (!d.active) {
          setDraft(shown.toFixed(precision).replace(/\.0+$/, '').replace(/(\.\d*?)0+$/, '$1'))
          setEditing(true)
          requestAnimationFrame(() => {
            inputRef.current?.focus()
            inputRef.current?.select()
          })
          return
        }
        setScrubbing(false)
        const finalClamped = roundVal(clampVal(d.lastDisp))
        if (hasBounds && Math.abs(d.lastDisp - finalClamped) > 1e-5) {
          animateSnapBack(d.lastDisp, finalClamped)
        } else {
          setOverBound(false)
          setDisplayVal(finalClamped)
          applyLean(finalClamped)
        }
        onChange(finalClamped, true)
        onScrubEnd?.()
      }}
      onPointerCancel={(e) => {
        const d = dragRef.current
        if (!d || d.pointerId !== e.pointerId) return
        dragRef.current = null
        document.documentElement.style.cursor = ''
        setScrubbing(false)
        setOverBound(false)
        setDisplayVal(d.before)
        applyLean(d.before)
        onChange(d.before, true)
        onScrubEnd?.()
      }}
    >
      {hasBounds && min >= 0 && <span className="rb-scrub-fill" style={{ width: `${fillPct}%` }} aria-hidden="true" />}
      <span ref={ghostRef} className="rb-scrub-ghost dot-num" aria-hidden="true" />
      <span className="rb-scrub-label">{label}</span>
      {editing ? (
        <input
          ref={inputRef}
          type="text"
          inputMode="decimal"
          className="rb-scrub-input"
          aria-label={label}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => commitDraft(draft)}
          onKeyDown={(e) => {
            e.stopPropagation()
            if (e.key === 'Enter') {
              e.preventDefault()
              commitDraft(draft)
            } else if (e.key === 'Escape') {
              e.preventDefault()
              setEditing(false)
              setDisplayVal(value)
            } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'PageUp' || e.key === 'PageDown') {
              e.preventDefault()
              const dir = e.key === 'ArrowUp' || e.key === 'PageUp' ? 1 : -1
              const mul = e.key === 'PageUp' || e.key === 'PageDown' ? coarseMultiplier : multOf(e)
              const cur = Number(draft)
              const base = Number.isFinite(cur) ? cur : value
              const next = roundVal(clampVal(base + dir * step * mul))
              setDraft(String(next))
              setDisplayVal(next)
              onChange(next, true)
            }
          }}
        />
      ) : (
        <span className="rb-scrub-val">
          {shown.toFixed(precision)}
          {unit}
        </span>
      )}
    </div>
  )
}

/**
 * Restrained Warm Peek Card container for continuous Layer Tree hover previews.
 * Glides smoothly along Y when scanning across adjacent layer groups with a subtle
 * ±2.2° left-pivot inertial lean — never dizzying, never flashing between rows.
 */
export function WarmPeekCard({
  x,
  y,
  className = '',
  children,
}: {
  x: number
  y: number
  className?: string
  children: ReactNode
}) {
  const shellRef = useRef<HTMLDivElement>(null)
  const cardRef = useRef<HTMLDivElement>(null)
  const springRef = useRef<{
    inited: boolean
    x: number
    y: number
    vy: number
    targetX: number
    targetY: number
    lean: number
    vLean: number
    raf: number
    lastTs: number
  }>({
    inited: false,
    x,
    y,
    vy: 0,
    targetX: x,
    targetY: y,
    lean: 0,
    vLean: 0,
    raf: 0,
    lastTs: 0,
  })

  useLayoutEffect(() => {
    const s = springRef.current
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    s.targetX = x
    s.targetY = y
    if (!s.inited || reduced) {
      s.inited = true
      s.x = x
      s.y = y
      s.vy = 0
      s.lean = 0
      s.vLean = 0
      if (shellRef.current) shellRef.current.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`
      if (cardRef.current) cardRef.current.style.transform = 'rotate(0deg)'
      return
    }
    if (s.raf) return
    s.lastTs = performance.now()
    const tick = (now: number) => {
      s.raf = 0
      const rawDt = Math.min(0.05, Math.max(0.001, (now - s.lastTs) / 1000))
      s.lastTs = now
      const steps = Math.max(1, Math.ceil(rawDt / 0.008))
      const dt = rawDt / steps
      let active = false
      for (let i = 0; i < steps; i++) {
        // Horizontal snaps quickly, vertical glides on spring
        s.x += (s.targetX - s.x) * Math.min(1, dt * 28)
        const ay = -340 * (s.y - s.targetY) - 32 * s.vy
        s.vy += ay * dt
        s.y += s.vy * dt
        const rawLean = Math.tanh((s.y - s.targetY) / 72)
        const aLean = (-300 * (s.lean - rawLean) - 24 * s.vLean) / 0.65
        s.vLean += aLean * dt
        s.lean += s.vLean * dt
        if (
          Math.abs(s.y - s.targetY) > 0.08 ||
          Math.abs(s.vy) > 0.08 ||
          Math.abs(s.lean) > 0.005 ||
          Math.abs(s.vLean) > 0.01
        ) {
          active = true
        }
      }
      if (!active) {
        s.x = s.targetX
        s.y = s.targetY
        s.vy = 0
        s.lean = 0
        s.vLean = 0
      }
      if (shellRef.current) {
        shellRef.current.style.transform = `translate3d(${s.x.toFixed(2)}px, ${s.y.toFixed(2)}px, 0)`
      }
      if (cardRef.current) {
        const deg = s.lean * 2.2
        cardRef.current.style.transform = Math.abs(deg) > 0.03 ? `rotate(${deg.toFixed(2)}deg)` : 'none'
      }
      if (active) s.raf = requestAnimationFrame(tick)
    }
    s.raf = requestAnimationFrame(tick)
  }, [x, y])

  useEffect(() => {
    return () => {
      if (springRef.current.raf) cancelAnimationFrame(springRef.current.raf)
    }
  }, [])

  return createPortal(
    <div ref={shellRef} className="rb-warm-peek-shell" role="tooltip">
      <div ref={cardRef} className={`rb-warm-peek-card ${className}`.trim()}>
        {children}
      </div>
    </div>,
    document.body,
  )
}
