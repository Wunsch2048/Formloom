import { useEffect, useRef } from 'react'

export const TICK_GAUGE_COUNT = 49
const MAJOR_STEP = 8

interface TickScrub {
  min: number
  max: number
  value: number
  disabled?: boolean
  ariaLabel: string
  onChange: (value: number) => void
}

/**
 * Precision vertical tick gauge shared by Studio & Marks generation/replay docks.
 * Shares the exact 2.5px vertical LED-tick language as WakeSlider, with:
 * - Symmetrical major graduations (every 8th tick across 49 ticks: 0/17/33/50/67/83/100%)
 * - Zero-re-render pointer hover wake on scrubbable playback
 * - Smooth ping-pong radar sweep in indeterminate scanning stages
 */
export function TickProgressBar({
  filledCount,
  ticks = TICK_GAUGE_COUNT,
  scanning = false,
  live = false,
  scrub,
  ariaLabel,
  ariaValueNow,
}: {
  filledCount: number
  ticks?: number
  scanning?: boolean
  live?: boolean
  scrub?: TickScrub
  ariaLabel?: string
  ariaValueNow?: number
}) {
  const trackRef = useRef<HTMLDivElement | null>(null)
  const hoverIdxRef = useRef<number>(-1)

  const clearHover = () => {
    const el = trackRef.current
    if (!el || hoverIdxRef.current < 0) return
    hoverIdxRef.current = -1
    const items = el.querySelectorAll<HTMLElement>('[data-hover]')
    for (const node of items) node.removeAttribute('data-hover')
  }

  const updateHover = (clientX: number) => {
    if (!scrub || scrub.disabled || scanning) return
    const el = trackRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    if (rect.width <= 0) return
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width))
    const idx = Math.max(0, Math.min(ticks - 1, Math.round(ratio * (ticks - 1))))
    if (idx === hoverIdxRef.current) return
    hoverIdxRef.current = idx
    const cols = el.querySelectorAll<HTMLElement>('.fl-tick-col')
    for (let i = 0; i < cols.length; i++) {
      const dist = Math.abs(i - idx)
      if (dist === 0) cols[i].setAttribute('data-hover', 'focal')
      else if (dist === 1) cols[i].setAttribute('data-hover', 'near')
      else if (cols[i].hasAttribute('data-hover')) cols[i].removeAttribute('data-hover')
    }
  }

  useEffect(() => {
    const el = trackRef.current
    if (!el || !scanning) return
    const cols = Array.from(el.querySelectorAll<HTMLElement>('.fl-tick-col'))
    const count = cols.length
    if (!count) return
    const clearAll = () => {
      for (const col of cols) {
        if (col.hasAttribute('data-scan')) col.removeAttribute('data-scan')
      }
    }
    const reduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    if (reduced) {
      const mid = Math.floor(count / 2)
      cols.forEach((col, i) => {
        const state =
          i === mid || i === mid - 1
            ? 'head'
            : i === mid - 2 || i === mid + 1
              ? 't2'
              : ''
        if (state) col.setAttribute('data-scan', state)
        else col.removeAttribute('data-scan')
      })
      return clearAll
    }
    let raf = 0
    let pos = 0
    let dir = 1
    let lastTs = 0
    const stepMs = 46
    const render = (head: number, d: number) => {
      for (let i = 0; i < count; i++) {
        let state = ''
        if (i === head) state = 'head'
        else if (i === head - d) state = 't1'
        else if (i === head - d * 2) state = 't2'
        else if (i === head - d * 3) state = 't3'
        if (state) cols[i].setAttribute('data-scan', state)
        else if (cols[i].hasAttribute('data-scan')) cols[i].removeAttribute('data-scan')
      }
    }
    render(pos, dir)
    const tick = (ts: number) => {
      if (ts - lastTs >= stepMs) {
        lastTs = ts
        pos += dir
        if (pos >= count - 1) {
          pos = count - 1
          dir = -1
        } else if (pos <= 0) {
          pos = 0
          dir = 1
        }
        render(pos, dir)
      }
      raf = window.requestAnimationFrame(tick)
    }
    raf = window.requestAnimationFrame(tick)
    return () => {
      window.cancelAnimationFrame(raf)
      clearAll()
    }
  }, [scanning, ticks])

  const clampedFill = Math.max(0, Math.min(ticks, Math.round(filledCount)))
  const showRange = Boolean(scrub && !scanning)
  const isScrubbable = Boolean(showRange && !scrub?.disabled)

  useEffect(() => {
    if (!isScrubbable) clearHover()
  }, [isScrubbable, ticks])

  return (
    <div
      ref={trackRef}
      className={
        'fl-tick-gauge' +
        (scanning ? ' is-scanning' : '') +
        (live ? ' is-live' : '') +
        (isScrubbable ? ' is-scrubbable' : '') +
        (!scanning && clampedFill === 0 ? ' is-idle' : '')
      }
      role={showRange ? undefined : 'progressbar'}
      aria-label={showRange ? undefined : ariaLabel}
      aria-valuemin={showRange ? undefined : 0}
      aria-valuemax={showRange ? undefined : 100}
      aria-valuenow={showRange ? undefined : ariaValueNow}
      onPointerMove={(e) => updateHover(e.clientX)}
      onPointerLeave={clearHover}
      onPointerCancel={clearHover}
    >
      {Array.from({ length: ticks }, (_, idx) => {
        const isMajor = idx === 0 || idx === ticks - 1 || idx % MAJOR_STEP === 0
        const stateCls = scanning
          ? ''
          : clampedFill > 0 && idx === clampedFill - 1
            ? ' is-head'
            : idx < clampedFill
              ? ' is-filled'
              : ''
        return (
          <span
            key={idx}
            className={'fl-tick-col' + (isMajor ? ' is-major' : '') + stateCls}
            aria-hidden="true"
          >
            <i />
          </span>
        )
      })}
      {showRange && scrub && (
        <input
          type="range"
          aria-label={scrub.ariaLabel}
          min={scrub.min}
          max={scrub.max}
          step={1}
          value={scrub.value}
          disabled={scrub.disabled}
          onChange={(e) => scrub.onChange(e.target.valueAsNumber)}
        />
      )}
    </div>
  )
}
