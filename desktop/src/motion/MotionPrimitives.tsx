import { useEffect, useRef, useState } from 'react'
import type { CSSProperties, MouseEvent, PointerEvent, ReactNode } from 'react'

const reducedMotion = () =>
  typeof window !== 'undefined' &&
  window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

/** Throttled pointer tracker for SpotlightCard — updates CSS vars only (zero React re-renders). */
export function onSpotlightMove(e: PointerEvent<HTMLElement>) {
  const el = e.currentTarget
  const r = el.getBoundingClientRect()
  el.style.setProperty('--spot-x', `${(e.clientX - r.left).toFixed(1)}px`)
  el.style.setProperty('--spot-y', `${(e.clientY - r.top).toFixed(1)}px`)
}

/** Imperative ClickSpark burst for milestone actions (Adopt / Export / Favorite). */
export function triggerClickSpark(
  e: Pick<MouseEvent, 'clientX' | 'clientY'>,
  count = 7,
  radius = 22,
) {
  if (reducedMotion() || typeof document === 'undefined') return
  const x = e.clientX
  const y = e.clientY
  if (!Number.isFinite(x) || !Number.isFinite(y) || (x === 0 && y === 0)) return
  const host = document.createElement('div')
  host.className = 'rb-spark-layer'
  host.style.left = `${x}px`
  host.style.top = `${y}px`
  const baseAngle = Math.random() * Math.PI * 2
  for (let i = 0; i < count; i++) {
    const angle = baseAngle + (i * Math.PI * 2) / count + (Math.random() - 0.5) * 0.28
    const dist = radius * (0.72 + Math.random() * 0.45)
    const dot = document.createElement('span')
    dot.className = 'rb-spark-dot'
    dot.style.setProperty('--sx', `${(Math.cos(angle) * dist).toFixed(1)}px`)
    dot.style.setProperty('--sy', `${(Math.sin(angle) * dist).toFixed(1)}px`)
    host.appendChild(dot)
  }
  document.body.appendChild(host)
  window.setTimeout(() => host.remove(), 320)
}

/** React Bits CountUp — smooth tabular numeric interpolation without layout jitter. */
export function CountUp({
  value,
  decimals = 0,
  suffix = '',
  duration = 320,
  className = '',
}: {
  value: number
  decimals?: number
  suffix?: string
  duration?: number
  className?: string
}) {
  const [shown, setShown] = useState(value)
  const prevRef = useRef(value)

  useEffect(() => {
    const from = prevRef.current
    const to = value
    prevRef.current = to
    if (!Number.isFinite(to) || from === to || reducedMotion()) {
      setShown(to)
      return
    }
    let raf = 0
    const start = performance.now()
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / duration)
      const eased = 1 - Math.pow(1 - t, 3)
      setShown(from + (to - from) * eased)
      if (t < 1) raf = requestAnimationFrame(tick)
      else setShown(to)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [value, duration])

  const formatted = Number.isFinite(shown)
    ? decimals > 0
      ? shown.toFixed(decimals)
      : String(Math.round(shown))
    : '0'

  return (
    <span className={`rb-countup${className ? ` ${className}` : ''}`}>
      {formatted}
      {suffix}
    </span>
  )
}

/** React Bits ShinyText — pure CSS sweep for active generation stage text. */
export function ShinyText({
  children,
  active = true,
  className = '',
}: {
  children: ReactNode
  active?: boolean
  className?: string
}) {
  if (!active) return <span className={className}>{children}</span>
  return (
    <span className={`rb-shiny-text${className ? ` ${className}` : ''}`}>
      {children}
    </span>
  )
}

/** React Bits AnimatedContent — unified subtle fade + 6px rise wrapper. */
export function AnimatedContent({
  children,
  className = '',
  style,
}: {
  children: ReactNode
  className?: string
  style?: CSSProperties
}) {
  return (
    <div className={`fl-motion-enter${className ? ` ${className}` : ''}`} style={style}>
      {children}
    </div>
  )
}

/** Helper to compute bounded stagger delay for AnimatedList rows (capped at 8 items = 200ms). */
export function staggerStyle(index: number, stepMs = 25, maxIndex = 8): CSSProperties {
  return {
    ['--rb-stagger' as string]: `${Math.min(index, maxIndex) * stepMs}ms`,
  }
}
