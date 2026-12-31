import { Children, isValidElement, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties, InputHTMLAttributes, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { usePresence } from './motion/MicroPrimitives'
import './controls.css'

type ChoiceProps = { value: string | number; children: ReactNode; disabled?: boolean; title?: string }
export function Choice(_: ChoiceProps) { return null }

function extractNodeText(node: ReactNode): string {
  if (node == null || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(extractNodeText).join('')
  if (isValidElement<{ children?: ReactNode }>(node)) return extractNodeText(node.props?.children)
  return ''
}

export function SelectMenu({ value, children, onValueChange, disabled, className = '', 'aria-label': label }: {
  value?: string | number
  children: ReactNode
  onValueChange: (value: string) => void
  disabled?: boolean
  className?: string
  'aria-label'?: string
}) {
  const options = Children.toArray(children).flatMap(child =>
    isValidElement<ChoiceProps>(child) && child.type === Choice ? [child.props] : [])
  const selected = options.findIndex(item => String(item.value) === String(value))
  const [menu, setMenu] = useState<{ left: number; top: number; width: number; maxHeight: number }>()
  const [active, setActive] = useState(-1)
  const lastMenuRef = useRef<{ left: number; top: number; width: number; maxHeight: number } | undefined>(undefined)
  if (menu) lastMenuRef.current = menu
  const menuPresence = usePresence(Boolean(menu), 145)
  const id = useId(), button = useRef<HTMLButtonElement>(null), list = useRef<HTMLDivElement>(null), glide = useRef<HTMLDivElement>(null), placedGlide = useRef(false)
  const pointerInListRef = useRef(false)
  useEffect(() => {
    if (!menu) {
      placedGlide.current = false
      pointerInListRef.current = false
      return
    }
    const outside = (event: PointerEvent) => {
      if (!button.current?.contains(event.target as Node) && !list.current?.contains(event.target as Node)) setMenu(undefined)
    }
    const close = () => setMenu(undefined)
    const onScroll = (event: Event) => {
      const target = event.target as Node | null
      if (target && list.current && (target === list.current || list.current.contains(target))) return
      const btn = button.current
      if (!btn) {
        setMenu(undefined)
        return
      }
      const isAncestorScroll =
        target === document ||
        target === document.documentElement ||
        target === document.body ||
        (target instanceof Node && target.contains(btn))
      if (!isAncestorScroll) return
      const rect = btn.getBoundingClientRect()
      if (rect.bottom < 0 || rect.top > innerHeight || rect.right < 0 || rect.left > innerWidth) {
        setMenu(undefined)
        return
      }
      setMenu(undefined)
    }
    document.addEventListener('pointerdown', outside, true)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', close)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', close)
    }
  }, [menu])
  useLayoutEffect(() => {
    if (!menu || !list.current) return
    const items = list.current.querySelectorAll<HTMLElement>('[role="option"]')
    const currentEl = active >= 0 ? items[active] : undefined
    if (currentEl) currentEl.scrollIntoView({ block: 'nearest' })
    const pill = glide.current
    if (!pill) return
    if (!currentEl) {
      pill.style.opacity = '0'
      return
    }
    if (!placedGlide.current) pill.style.transition = 'none'
    pill.style.height = currentEl.offsetHeight + 'px'
    pill.style.transform = `translateY(${currentEl.offsetTop}px)`
    pill.style.opacity = '1'
    if (!placedGlide.current) {
      void pill.offsetHeight
      pill.style.transition = ''
      placedGlide.current = true
    }
  }, [menu, active])
  function open() {
    const rect = button.current!.getBoundingClientRect()
    const width = Math.min(innerWidth - 16, Math.max(170, rect.width))
    const available = innerHeight - rect.bottom - 12
    const above = available < 170 && rect.top > available
    const maxHeight = Math.max(40, Math.min(290, above ? rect.top - 13 : available))
    const height = Math.min(maxHeight, options.length * 34 + 10)
    setMenu({ left: Math.max(8, Math.min(rect.left, innerWidth - 8 - width)),
      top: above ? Math.max(8, rect.top - height - 5) : Math.max(8, Math.min(rect.bottom + 5, innerHeight - 8 - height)), width, maxHeight })
    setActive(selected >= 0 && !options[selected].disabled ? selected : options.findIndex(item => !item.disabled))
  }
  function choose(index: number) {
    if (!options[index] || options[index].disabled) return
    onValueChange(String(options[index].value))
    setMenu(undefined)
    button.current?.focus()
  }
  return <>
    <button ref={button} type="button" className={'fl-select ' + className} role="combobox"
      data-tooltip={options[selected]?.title}
      aria-label={label} aria-controls={menu ? id : undefined} aria-expanded={!!menu}
      aria-activedescendant={menu && active >= 0 ? id + '-' + active : undefined}
      disabled={disabled || !options.length}
      onBlur={(e) => {
        const next = e.relatedTarget as Node | null
        if (pointerInListRef.current || (next && list.current?.contains(next))) return
        setMenu(undefined)
      }}
      onClick={() => menu ? setMenu(undefined) : open()}
      onKeyDown={e => {
        if (e.key === 'Escape' && menu) { e.preventDefault(); e.stopPropagation(); setMenu(undefined); return }
        if (e.ctrlKey || e.metaKey || e.altKey) return
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter', ' '].includes(e.key) && e.key.length !== 1) return
        if (e.key === 'Tab') return
        e.preventDefault()
        e.stopPropagation()
        if (!menu) { open(); return }
        if (e.key === 'Enter' || e.key === ' ') { choose(active); return }
        const order = options.map((_, i) => i).filter(i => !options[i].disabled)
        if (!order.length) return
        const current = order.indexOf(active)
        if (e.key === 'ArrowDown') setActive(order[(current + 1) % order.length])
        else if (e.key === 'ArrowUp') setActive(order[current <= 0 ? order.length - 1 : current - 1])
        else if (e.key === 'Home') setActive(order[0])
        else if (e.key === 'End') setActive(order.at(-1) ?? -1)
        else {
          const needle = e.key.toLocaleLowerCase()
          const next = order.find(i => extractNodeText(options[i].children).trim().toLocaleLowerCase().startsWith(needle))
          if (next !== undefined) setActive(next)
        }
      }}>
      <span>{options[selected]?.children ?? '请选择'}</span><svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M2 4l4 4 4-4" fill="none" stroke="currentColor" /></svg>
    </button>
    {menuPresence.mounted && createPortal(<div id={id} ref={list} role="listbox" tabIndex={-1} className={'fl-select-list' + (menuPresence.exiting ? ' fl-pop-exiting' : '')} style={menu ?? lastMenuRef.current} aria-label={label}
      onPointerDown={(e) => {
        pointerInListRef.current = true
        e.preventDefault()
        window.setTimeout(() => { pointerInListRef.current = false }, 0)
      }}
      onPointerUp={() => { pointerInListRef.current = false }}>
      <div ref={glide} className="fl-select-glide" aria-hidden="true" />
      {options.map((item, n) => <div key={item.value} id={id + '-' + n} role="option"
        data-tooltip={item.title}
        aria-selected={n === selected} aria-disabled={item.disabled} data-active={n === active}
        onPointerMove={() => !item.disabled && active !== n && setActive(n)} onPointerDown={e => e.preventDefault()}
        onClick={() => choose(n)}>
        <span className="fl-select-opt-text">{item.children}</span>
        {n === selected && (
          <svg className="fl-select-opt-check" width="13" height="13" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M3.5 8.5 6.5 11.5 12.8 4.8" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        )}
      </div>)}
    </div>, button.current?.closest('dialog[open]') || document.body)}
  </>
}

export function Check({ checked, onChange, ...props }: {
  checked: boolean; onChange: (checked: boolean) => void; disabled?: boolean; 'aria-label'?: string
}) {
  return <button type="button" role="checkbox" {...props} aria-checked={checked}
    className="fl-check fl-spring-check" onClick={() => onChange(!checked)}>
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <path d="m3 8 3 3 7-7" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  </button>
}

const DEFAULT_WAKE_TICKS = 24
const WAKE_W0 = 9.23 / 0.28 // ~32.96 rad/s (critically damped head)
const WAKE_HEAD_K = WAKE_W0 * WAKE_W0
const WAKE_HEAD_C = 2 * WAKE_W0
const WAKE_WV = 2000 / 135 // ~14.8 rad/s (silky water-wake decay)
const WAKE_SPEED_K = WAKE_WV * WAKE_WV
const WAKE_SPEED_C = 2.4 * WAKE_WV
const WAKE_FULL_SPEED = 175 // %/sec for full wake amplitude under natural desktop drag
const WAKE_MIN_REACH = 1.5
const WAKE_MAX_REACH = 6.2
const WAKE_SKEW = 0.6
const WAKE_FLAT = 0.002

function wakeSmoothstep(s: number): number {
  const c = Math.max(0, Math.min(1, s))
  return c * c * (3 - 2 * c)
}

const nativeInputValueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set

export interface RangeProps extends InputHTMLAttributes<HTMLInputElement> {
  threshold?: number
  onScrubStart?: () => void
  onScrubEnd?: (cancelled?: boolean) => void
}

export function Range({
  style, className = '', threshold, onInput, onChange, onScrubStart, onScrubEnd,
  min = 0, max = 100, step, value, defaultValue, disabled, ...props
}: RangeProps) {
  const isWipe = className.includes('studio-wipe')
  const node = useRef<HTMLInputElement>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const tickRefs = useRef<(HTMLSpanElement | null)[]>([])
  const [tickCount, setTickCount] = useState(DEFAULT_WAKE_TICKS)
  const dragState = useRef<{ pointerId: number | null; focalIdx: number }>({
    pointerId: null,
    focalIdx: -1,
  })
  const reducedMotionRef = useRef(
    typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches),
  )
  const onScrubEndRef = useRef(onScrubEnd)
  onScrubEndRef.current = onScrubEnd
  useEffect(() => {
    const mq = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    if (!mq) return
    const sync = () => { reducedMotionRef.current = mq.matches }
    sync()
    mq.addEventListener('change', sync)
    return () => mq.removeEventListener('change', sync)
  }, [])
  useEffect(() => {
    if (!disabled) return
    const pid = dragState.current.pointerId
    if (pid !== null) {
      dragState.current.pointerId = null
      wrapRef.current?.classList.remove('is-dragging')
      try {
        if (wrapRef.current?.hasPointerCapture(pid)) wrapRef.current.releasePointerCapture(pid)
      } catch { /* ignore */ }
      onScrubEndRef.current?.(true)
    }
    const prev = dragState.current.focalIdx
    if (prev >= 0) {
      dragState.current.focalIdx = -1
      tickRefs.current[prev]?.classList.remove('is-focal')
    }
  }, [disabled])
  const physRef = useRef<{
    inited: boolean
    head: number
    headVel: number
    targetPct: number
    speed: number
    speedVel: number
    raf: number
    lastTs: number
    lastAmp: number
  }>({
    inited: false,
    head: 0,
    headVel: 0,
    targetPct: 0,
    speed: 0,
    speedVel: 0,
    raf: 0,
    lastTs: 0,
    lastAmp: 0,
  })

  useEffect(() => {
    if (isWipe) return
    const el = wrapRef.current
    if (!el) return
    const updateCount = (width: number) => {
      if (!(width > 0)) return
      const next = Math.max(10, Math.min(48, Math.round(width / 7)))
      setTickCount(prev => (prev === next ? prev : next))
    }
    updateCount(el.getBoundingClientRect().width)
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(entries => {
      for (const entry of entries) updateCount(entry.contentRect.width)
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [isWipe])

  const renderWakeFrame = (headPct: number, velPctPerSec: number) => {
    const denom = Math.max(1, tickCount - 1)
    const h = (Math.max(0, Math.min(100, headPct)) / 100) * denom
    const litIdx = Math.round(h + 0.001)
    const reduced = reducedMotionRef.current
    const amp = reduced ? 0 : wakeSmoothstep(Math.abs(velPctPerSec) / WAKE_FULL_SPEED)
    const dir = Math.sign(velPctPerSec) || 1
    const r = WAKE_MIN_REACH + (WAKE_MAX_REACH - WAKE_MIN_REACH) * amp
    const behind = r * (1 + WAKE_SKEW)
    const ahead = r * (1 - 0.5 * WAKE_SKEW)

    if (wrapRef.current) {
      wrapRef.current.dataset.wakeAmp = amp.toFixed(3)
    }

    for (let i = 0; i < tickCount; i++) {
      const tick = tickRefs.current[i]
      if (!tick) continue
      const filled = i <= litIdx && headPct > 0.001
      tick.classList.toggle('is-filled', filled)
      let lift = 0
      if (amp > WAKE_FLAT) {
        const d = i - h
        const reach = d * dir < 0 ? behind : ahead
        if (Math.abs(d) < reach) {
          const c = Math.cos((Math.PI * d) / (2 * reach))
          lift = amp * c * c
        }
      }
      if (lift > 0.004) {
        const isMark = tick.classList.contains('is-threshold-mark')
        const maxScale = isMark ? 1.72 : 2.55
        const sy = 1 + lift * (maxScale - 1)
        tick.style.transform = `scaleY(${sy.toFixed(3)})`
        tick.style.setProperty('--wake', lift.toFixed(3))
      } else {
        if (tick.style.transform) tick.style.transform = ''
        tick.style.removeProperty('--wake')
      }
    }
    physRef.current.lastAmp = amp
  }

  const startWakeLoop = () => {
    const p = physRef.current
    if (p.raf) return
    p.lastTs = performance.now()
    const tick = (now: number) => {
      p.raf = 0
      const rawDt = Math.min(0.05, Math.max(0.001, (now - p.lastTs) / 1000))
      p.lastTs = now
      const steps = Math.max(1, Math.ceil(rawDt / 0.006))
      const dt = rawDt / steps
      for (let i = 0; i < steps; i++) {
        // Stage 1: critically damped head chasing targetPct
        const ah = -WAKE_HEAD_K * (p.head - p.targetPct) - WAKE_HEAD_C * p.headVel
        p.headVel += ah * dt
        p.head += p.headVel * dt
        // Stage 2: overdamped velocity smoother chasing headVel
        const av = -WAKE_SPEED_K * (p.speed - p.headVel) - WAKE_SPEED_C * p.speedVel
        p.speedVel += av * dt
        p.speed += p.speedVel * dt
      }

      const settled =
        Math.abs(p.head - p.targetPct) < 0.03 &&
        Math.abs(p.headVel) < 0.08 &&
        Math.abs(p.speed) < 0.25 &&
        Math.abs(p.speedVel) < 0.25
      if (settled) {
        p.head = p.targetPct
        p.headVel = 0
        p.speed = 0
        p.speedVel = 0
      }

      renderWakeFrame(p.head, p.speed)
      if (!settled) {
        p.raf = requestAnimationFrame(tick)
      }
    }
    p.raf = requestAnimationFrame(tick)
  }

  const setFocalTick = (idx: number) => {
    if (dragState.current.focalIdx === idx) return
    const prev = dragState.current.focalIdx
    dragState.current.focalIdx = idx
    if (prev >= 0 && tickRefs.current[prev]) {
      tickRefs.current[prev]!.classList.remove('is-focal')
    }
    if (idx >= 0 && tickRefs.current[idx]) {
      tickRefs.current[idx]!.classList.add('is-focal')
    }
  }

  function syncFromInput(input: HTMLInputElement, animate = false) {
    const lo = Number(input.min || 0), hi = Number(input.max || 100)
    const r = hi > lo ? Math.max(0, Math.min(1, (input.valueAsNumber - lo) / (hi - lo))) : 0
    const pct = r * 100
    input.style.setProperty('--range-fill', pct + '%')
    if (isWipe) return
    const p = physRef.current
    if (!p.inited || !animate) {
      if (p.raf) {
        cancelAnimationFrame(p.raf)
        p.raf = 0
      }
      p.inited = true
      p.targetPct = pct
      p.head = pct
      p.headVel = 0
      p.speed = 0
      p.speedVel = 0
      renderWakeFrame(pct, 0)
    } else {
      p.targetPct = pct
      startWakeLoop()
    }
  }

  useLayoutEffect(() => {
    tickRefs.current.length = tickCount
    if (node.current) {
      // If user is actively dragging, keep the wake spring chasing smoothly; otherwise snap cleanly.
      syncFromInput(node.current, dragState.current.pointerId !== null)
    }
  }, [value, min, max, step, isWipe, tickCount])

  useEffect(() => {
    return () => {
      if (physRef.current.raf) cancelAnimationFrame(physRef.current.raf)
    }
  }, [])

  if (isWipe) {
    return <input {...props} ref={node} type="range" min={min} max={max} step={step} value={value} defaultValue={defaultValue}
      disabled={disabled} className={className} style={style as CSSProperties}
      onInput={e => { syncFromInput(e.currentTarget, false); onInput?.(e) }}
      onChange={e => { syncFromInput(e.currentTarget, false); onChange?.(e) }} />
  }

  const scrubAt = (clientX: number) => {
    const el = wrapRef.current, input = node.current
    if (!el || !input || disabled) return
    const rect = el.getBoundingClientRect()
    if (!rect.width) return
    const norm = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width))
    const lo = Number(min ?? 0), hi = Number(max ?? 100)
    if (!(hi > lo)) return
    const stepNum = step === 'any' ? 0 : Number(step || 1)
    let nextVal = lo + norm * (hi - lo)
    if (stepNum > 0 && Number.isFinite(stepNum)) {
      const steps = Math.round((nextVal - lo) / stepNum)
      const decimals = (String(stepNum).split('.')[1] || '').length
      nextVal = Number(Math.min(hi, Math.max(lo, lo + steps * stepNum)).toFixed(Math.min(8, decimals)))
    } else {
      nextVal = Math.min(hi, Math.max(lo, nextVal))
    }
    const nextPct = ((nextVal - lo) / (hi - lo)) * 100
    physRef.current.inited = true
    physRef.current.targetPct = nextPct
    startWakeLoop()
    const nextStr = String(nextVal)
    if (input.value !== nextStr && nativeInputValueSetter) {
      nativeInputValueSetter.call(input, nextStr)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    }
  }

  const updateHoverFocal = (clientX: number) => {
    const el = wrapRef.current
    if (!el || disabled) return
    const rect = el.getBoundingClientRect()
    if (!rect.width) return
    const norm = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width))
    const denom = Math.max(1, tickCount - 1)
    setFocalTick(Math.round(norm * denom))
  }

  const loInit = Number(min || 0), hiInit = Number(max || 100)
  const vInit = Number(value ?? defaultValue ?? loInit)
  const ratioInit = hiInit > loInit ? Math.max(0, Math.min(1, (vInit - loInit) / (hiInit - loInit))) : 0
  const denomInit = Math.max(1, tickCount - 1)
  const thresholdRatio =
    threshold != null && hiInit > loInit && threshold > loInit && threshold < hiInit
      ? (threshold - loInit) / (hiInit - loInit)
      : null
  const thresholdIdx =
    thresholdRatio != null ? Math.round(thresholdRatio * denomInit) : -1

  return (
    <div
      ref={wrapRef}
      className={'fl-wake-slider ' + (thresholdRatio != null ? 'has-threshold ' : '') + (disabled ? 'is-disabled ' : '') + className}
      data-wake-amp="0.000"
      style={style as CSSProperties}
      onPointerDown={e => {
        if (disabled || e.button !== 0) return
        e.preventDefault()
        dragState.current.pointerId = e.pointerId
        wrapRef.current?.classList.add('is-dragging')
        try { e.currentTarget.setPointerCapture(e.pointerId) } catch { /* ignore */ }
        node.current?.focus({ preventScroll: true })
        onScrubStart?.()
        updateHoverFocal(e.clientX)
        scrubAt(e.clientX)
      }}
      onPointerMove={e => {
        if (disabled) return
        updateHoverFocal(e.clientX)
        if (dragState.current.pointerId === e.pointerId) {
          scrubAt(e.clientX)
        }
      }}
      onPointerUp={e => {
        if (dragState.current.pointerId === e.pointerId) {
          dragState.current.pointerId = null
          wrapRef.current?.classList.remove('is-dragging')
          try { e.currentTarget.releasePointerCapture(e.pointerId) } catch { /* ignore */ }
          onScrubEnd?.(false)
          const rect = wrapRef.current?.getBoundingClientRect()
          if (!rect || e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) {
            setFocalTick(-1)
          }
        }
      }}
      onPointerLeave={() => {
        if (dragState.current.pointerId === null) setFocalTick(-1)
      }}
      onPointerCancel={e => {
        if (dragState.current.pointerId === e.pointerId) {
          dragState.current.pointerId = null
          wrapRef.current?.classList.remove('is-dragging')
          onScrubEnd?.(true)
        }
        setFocalTick(-1)
      }}
    >
      <div className="fl-wake-ticks" aria-hidden="true">
        {Array.from({ length: tickCount }, (_, i) => {
          const active = i / denomInit <= ratioInit + 1e-4 && ratioInit > 1e-4
          const isMark = thresholdIdx >= 0 && i === thresholdIdx
          const overThreshold = thresholdIdx >= 0 && i > thresholdIdx
          return (
            <span
              key={i}
              ref={el => { tickRefs.current[i] = el }}
              className={
                'fl-wake-tick' +
                (active ? ' is-filled' : '') +
                (isMark ? ' is-threshold-mark' : '') +
                (overThreshold ? ' is-over-threshold' : '')
              }
            />
          )
        })}
      </div>
      <input
        {...props}
        ref={node}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        defaultValue={defaultValue}
        disabled={disabled}
        className="fl-wake-input"
        onInput={e => {
          syncFromInput(e.currentTarget, dragState.current.pointerId !== null)
          onInput?.(e)
        }}
        onChange={e => {
          syncFromInput(e.currentTarget, dragState.current.pointerId !== null)
          onChange?.(e)
        }}
        onBlur={() => setFocalTick(-1)}
      />
    </div>
  )
}

function splitTooltipShortcut(raw: string): { label: string; kbd?: string } {
  const paren = raw.match(/^(.*?)\s*[（(]([A-Za-z0-9+/\-⌘⌥⇧⌃? ]{1,18})[）)]$/)
  if (paren && paren[1].trim()) return { label: paren[1].trim(), kbd: paren[2].trim() }
  const dot = raw.match(/^(.*?)\s*·\s*([A-Za-z0-9+/\-⌘⌥⇧⌃? ]{1,18})$/)
  if (dot && dot[1].trim()) return { label: dot[1].trim(), kbd: dot[2].trim() }
  return { label: raw }
}

type TipSide = 'top' | 'bottom' | 'left' | 'right'
interface Spring1D {
  val: number
  vel: number
  target: number
}

const TIP_GAP = 9
const TIP_MARGIN = 8
const TIP_COLD_DELAY = 340
const TIP_LEAVE_GRACE = 80
const TIP_WARM_WINDOW = 260
const TIP_OPEN_MS = 150
const TIP_CLOSE_MS = 125
const TIP_TRAVEL_MS = 320
const TIP_FREQ = 6000 / TIP_TRAVEL_MS // 18.75
const TIP_GLIDE_K = TIP_FREQ * TIP_FREQ // 351.56
const TIP_GLIDE_C = 1.76 * TIP_FREQ // 33
const TIP_LEAN_K = 320
const TIP_LEAN_C = 22
const TIP_LEAN_MASS = 0.62
const TIP_LEAN_DEG = 8
const TIP_LEAN_SCALE = 46
const TIP_RISE = 4
const TIP_POP_SCALE = 0.94
const TIP_POP_BLUR = 3.5

const TIP_SIGN: Record<TipSide, number> = { top: 1, bottom: -1, left: -1, right: 1 }
const TIP_ORIGIN: Record<TipSide, string> = {
  top: 'center bottom',
  bottom: 'center top',
  left: 'right center',
  right: 'left center',
}

function stepSpring(s: Spring1D, k: number, c: number, mass: number, dt: number): boolean {
  const acc = (-k * (s.val - s.target) - c * s.vel) / mass
  s.vel += acc * dt
  s.val += s.vel * dt
  if (Math.abs(s.val - s.target) < 0.035 && Math.abs(s.vel) < 0.035) {
    s.val = s.target
    s.vel = 0
    return false
  }
  return true
}

function easeOutCubicBezier(t: number): number {
  const u = Math.max(0, Math.min(1, t))
  return 1 - Math.pow(1 - u, 3)
}

function isUnclippedDuplicateTooltip(el: HTMLElement, text: string): boolean {
  const tipNorm = text.replace(/\s+/g, ' ').trim()
  if (!tipNorm) return true
  const rawVisible =
    el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement
      ? el.value
      : (el.textContent || '')
  const visibleNorm = rawVisible.replace(/\s+/g, ' ').trim()
  if (!visibleNorm || visibleNorm !== tipNorm) return false
  const isClipped = (node: HTMLElement) =>
    node.scrollWidth > node.clientWidth + 1 || node.scrollHeight > node.clientHeight + 1
  if (isClipped(el)) return false
  for (const child of Array.from(el.querySelectorAll<HTMLElement>('*'))) {
    if (isClipped(child)) return false
  }
  return true
}

function isHorizontalSide(side: TipSide): boolean {
  return side === 'top' || side === 'bottom'
}

function pickTooltipAnchor(
  el: HTMLElement,
  w: number,
  h: number,
): { side: TipSide; ax: number; ay: number } {
  const rect = el.getBoundingClientRect()
  const inLeftRail = Boolean(el.closest('.fl-rail, .rail, .fl-ed3d-hotbar.is-left'))
  const inRightRail = Boolean(el.closest('.fl-ed3d-hotbar.is-right'))
  if (inLeftRail && innerWidth - rect.right >= w + TIP_GAP + TIP_MARGIN) {
    return { side: 'right', ax: rect.right + TIP_GAP, ay: rect.top + rect.height / 2 }
  }
  if (inRightRail && rect.left >= w + TIP_GAP + TIP_MARGIN) {
    return { side: 'left', ax: rect.left - TIP_GAP, ay: rect.top + rect.height / 2 }
  }

  let anchorTop = rect.top
  const cx = rect.left + rect.width / 2
  const estLeft = Math.max(TIP_MARGIN, Math.min(innerWidth - w - TIP_MARGIN, cx - w / 2))
  if (el.closest('.ed-dock')) {
    const hotbar = el.closest('.ed-canvas-wrap')?.querySelector('.ed-hotbar')?.getBoundingClientRect()
    if (
      hotbar &&
      estLeft < hotbar.right &&
      estLeft + w > hotbar.left &&
      hotbar.bottom >= anchorTop - h - 18 &&
      hotbar.top <= rect.bottom
    ) {
      anchorTop = Math.min(anchorTop, hotbar.top)
    }
  }
  const placeAbove = anchorTop >= h + TIP_GAP + TIP_MARGIN + 4
  if (placeAbove) {
    return { side: 'top', ax: cx, ay: anchorTop - TIP_GAP }
  }
  return { side: 'bottom', ax: cx, ay: rect.bottom + TIP_GAP }
}

export function TooltipLayer() {
  const tipId = useId()
  const [tip, setTip] = useState<{
    element: HTMLElement
    text: string
    side: TipSide
    mode: 'cold' | 'warm' | 'move' | 'instant'
    swapKey: number
    swapDir: -1 | 0 | 1
    closing: boolean
  }>()
  const shellRef = useRef<HTMLDivElement>(null)
  const boxRef = useRef<HTMLDivElement>(null)
  const arrowRef = useRef<HTMLSpanElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)

  const stateRef = useRef<{
    target: HTMLElement | null
    open: boolean
    closing: boolean
    side: TipSide
    warmUntil: number
    swapSeq: number
    prevAxis: number | null
    ax: Spring1D
    ay: Spring1D
    w: Spring1D
    h: Spring1D
    lean: Spring1D
    pres: number
    presFrom: number
    presTo: number
    presStart: number
    presDur: number
    raf: number
    lastTs: number
    closeTimer: number
  }>({
    target: null,
    open: false,
    closing: false,
    side: 'top',
    warmUntil: 0,
    swapSeq: 0,
    prevAxis: null,
    ax: { val: 0, vel: 0, target: 0 },
    ay: { val: 0, vel: 0, target: 0 },
    w: { val: 64, vel: 0, target: 64 },
    h: { val: 28, vel: 0, target: 28 },
    lean: { val: 0, vel: 0, target: 0 },
    pres: 0,
    presFrom: 0,
    presTo: 0,
    presStart: 0,
    presDur: TIP_OPEN_MS,
    raf: 0,
    lastTs: 0,
    closeTimer: 0,
  })

  const applyFrame = (settled = false) => {
    const s = stateRef.current
    const shell = shellRef.current
    const box = boxRef.current
    const arrow = arrowRef.current
    if (!shell || !box) return

    const horiz = isHorizontalSide(s.side)
    const w = Math.max(24, s.w.val)
    const h = Math.max(20, s.h.val)
    let left = 0
    let top = 0
    if (horiz) {
      left = Math.max(TIP_MARGIN, Math.min(innerWidth - w - TIP_MARGIN, s.ax.val - w / 2))
      top = s.side === 'top' ? s.ay.val - h : s.ay.val
      top = Math.max(TIP_MARGIN, Math.min(innerHeight - h - TIP_MARGIN, top))
    } else {
      top = Math.max(TIP_MARGIN, Math.min(innerHeight - h - TIP_MARGIN, s.ay.val - h / 2))
      left = s.side === 'right' ? s.ax.val : s.ax.val - w
      left = Math.max(TIP_MARGIN, Math.min(innerWidth - w - TIP_MARGIN, left))
    }

    const p = Math.max(0, Math.min(1, s.pres))
    const crisp = settled && !s.closing && p >= 0.999
    if (crisp) {
      const rx = Math.round(left)
      const ry = Math.round(top)
      const rw = Math.ceil(w)
      const rh = Math.ceil(h)
      shell.style.transform = 'none'
      shell.style.left = `${rx}px`
      shell.style.top = `${ry}px`
      box.style.width = `${rw}px`
      box.style.height = `${rh}px`
      box.style.transformOrigin = TIP_ORIGIN[s.side]
      box.style.opacity = '1'
      box.style.transform = 'none'
      box.style.filter = 'none'
      box.dataset.tilt = '0.00'
      if (arrow) {
        if (horiz) {
          const axLocal = Math.round(Math.max(11, Math.min(rw - 11, s.ax.val - rx)))
          arrow.style.left = `${axLocal}px`
          arrow.style.top = ''
        } else {
          const ayLocal = Math.round(Math.max(10, Math.min(rh - 10, s.ay.val - ry)))
          arrow.style.top = `${ayLocal}px`
          arrow.style.left = ''
        }
      }
      return
    }

    shell.style.left = '0px'
    shell.style.top = '0px'
    shell.style.transform = `translate3d(${Math.round(left)}px, ${Math.round(top)}px, 0)`
    box.style.width = `${Math.ceil(w)}px`
    box.style.height = `${Math.ceil(h)}px`
    box.style.transformOrigin = TIP_ORIGIN[s.side]

    const scale = TIP_POP_SCALE + (1 - TIP_POP_SCALE) * p
    const rise = (1 - p) * TIP_RISE * TIP_SIGN[s.side] * (s.side === 'left' ? -1 : 1)
    const tx = horiz ? 0 : rise
    const ty = horiz ? rise : 0
    const rot = s.lean.val * TIP_LEAN_DEG * TIP_SIGN[s.side]
    const blur = TIP_POP_BLUR * (1 - p)

    box.style.opacity = p.toFixed(3)
    box.style.transform = `translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0) scale(${scale.toFixed(4)}) rotate(${rot.toFixed(2)}deg)`
    box.style.filter = blur > 0.08 ? `blur(${blur.toFixed(2)}px)` : 'none'
    box.dataset.tilt = rot.toFixed(2)

    if (arrow) {
      if (horiz) {
        const axLocal = Math.round(Math.max(11, Math.min(w - 11, s.ax.val - left)))
        arrow.style.left = `${axLocal}px`
        arrow.style.top = ''
      } else {
        const ayLocal = Math.round(Math.max(10, Math.min(h - 10, s.ay.val - top)))
        arrow.style.top = `${ayLocal}px`
        arrow.style.left = ''
      }
    }
  }

  const clearNowRef = useRef<() => void>(() => {})

  const startLoop = () => {
    const s = stateRef.current
    if (s.raf) return
    s.lastTs = performance.now()
    const tick = (now: number) => {
      s.raf = 0
      if (s.target && !s.target.isConnected) {
        clearNowRef.current()
        return
      }
      const rawDt = Math.min(0.05, Math.max(0.001, (now - s.lastTs) / 1000))
      s.lastTs = now

      let moving = false
      // Presence ramp
      if (s.presDur <= 0) {
        s.pres = s.presTo
      } else {
        const t = Math.min(1, (now - s.presStart) / s.presDur)
        s.pres = s.presFrom + (s.presTo - s.presFrom) * easeOutCubicBezier(t)
        if (t < 1) moving = true
      }

      // Sub-step springs for rock-solid stability even under heavy WebGL frames
      const steps = Math.max(1, Math.ceil(rawDt / 0.008))
      const dt = rawDt / steps
      const horiz = isHorizontalSide(s.side)
      for (let i = 0; i < steps; i++) {
        const mAx = stepSpring(s.ax, TIP_GLIDE_K, TIP_GLIDE_C, 1, dt)
        const mAy = stepSpring(s.ay, TIP_GLIDE_K, TIP_GLIDE_C, 1, dt)
        const mW = stepSpring(s.w, TIP_GLIDE_K, TIP_GLIDE_C, 1, dt)
        const mH = stepSpring(s.h, TIP_GLIDE_K, TIP_GLIDE_C, 1, dt)
        const delta = horiz ? s.ax.val - s.ax.target : s.ay.val - s.ay.target
        s.lean.target = Math.tanh(delta / TIP_LEAN_SCALE)
        const mLean = stepSpring(s.lean, TIP_LEAN_K, TIP_LEAN_C, TIP_LEAN_MASS, dt)
        if (mAx || mAy || mW || mH || mLean) moving = true
      }

      applyFrame(!moving)

      if (moving) {
        s.raf = requestAnimationFrame(tick)
      } else if (s.closing && s.pres <= 0.01) {
        s.open = false
        s.closing = false
        s.prevAxis = null
        setTip(undefined)
      }
    }
    s.raf = requestAnimationFrame(tick)
  }

  useEffect(() => {
    const s = stateRef.current
    let showTimer = 0
    let leaveTimer = 0
    let suppressFocusUntil = 0

    const clearHard = () => {
      window.clearTimeout(showTimer)
      window.clearTimeout(leaveTimer)
      window.clearTimeout(s.closeTimer)
      if (s.raf) {
        cancelAnimationFrame(s.raf)
        s.raf = 0
      }
      s.target = null
      s.open = false
      s.closing = false
      s.prevAxis = null
      s.lean = { val: 0, vel: 0, target: 0 }
      s.pres = 0
      setTip(undefined)
    }
    clearNowRef.current = clearHard

    const clearOnAction = () => {
      suppressFocusUntil = performance.now() + 340
      clearHard()
    }

    const beginClose = () => {
      if (!s.open || s.closing) return
      s.closing = true
      s.warmUntil = performance.now() + TIP_WARM_WINDOW
      const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
      if (reduced) {
        s.open = false
        s.closing = false
        s.prevAxis = null
        setTip(undefined)
        return
      }
      s.presFrom = s.pres
      s.presTo = 0
      s.presStart = performance.now()
      s.presDur = TIP_CLOSE_MS
      setTip((cur) => (cur ? { ...cur, closing: true } : undefined))
      startLoop()
      window.clearTimeout(s.closeTimer)
      s.closeTimer = window.setTimeout(() => {
        if (s.closing) {
          s.open = false
          s.closing = false
          s.prevAxis = null
          setTip(undefined)
        }
      }, TIP_CLOSE_MS + 40)
    }

    const enter = (event: Event) => {
      if (s.target && !s.target.isConnected) clearHard()
      const item = (event.target as Element | null)?.closest<HTMLElement>('[data-tooltip]')
      if (!item?.dataset.tooltip || item === s.target) return
      if (isUnclippedDuplicateTooltip(item, item.dataset.tooltip)) return
      const isFocus = event.type === 'focusin'
      if (isFocus && (performance.now() < suppressFocusUntil || !item.matches(':focus-visible'))) {
        return
      }
      window.clearTimeout(showTimer)
      window.clearTimeout(leaveTimer)
      window.clearTimeout(s.closeTimer)
      const wasOpen = s.open && !s.closing
      const isWarm = wasOpen || s.closing || performance.now() < s.warmUntil
      s.target = item

      const commit = () => {
        if (!item.isConnected || item.getClientRects().length === 0) {
          clearHard()
          return
        }
        if (s.target !== item) return
        const text = item.dataset.tooltip
        if (!text || isUnclippedDuplicateTooltip(item, text)) {
          clearHard()
          return
        }
        const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
        const mode: 'cold' | 'warm' | 'move' | 'instant' = reduced || isFocus
          ? 'instant'
          : wasOpen
            ? 'move'
            : isWarm
              ? 'warm'
              : 'cold'
        const rect = item.getBoundingClientRect()
        const prelimSide: TipSide = item.closest('.fl-rail, .rail, .fl-ed3d-hotbar.is-left')
          ? 'right'
          : item.closest('.fl-ed3d-hotbar.is-right')
            ? 'left'
            : rect.top >= 48
              ? 'top'
              : 'bottom'
        const curAxis = isHorizontalSide(prelimSide)
          ? rect.left + rect.width / 2
          : rect.top + rect.height / 2
        const swapDir: -1 | 0 | 1 =
          mode === 'move' && s.prevAxis !== null
            ? ((Math.sign(curAxis - s.prevAxis) || 1) as -1 | 1)
            : 0
        s.prevAxis = curAxis
        s.open = true
        s.closing = false
        s.warmUntil = performance.now() + TIP_WARM_WINDOW
        s.swapSeq += 1
        setTip({
          element: item,
          text,
          side: prelimSide,
          mode,
          swapKey: s.swapSeq,
          swapDir,
          closing: false,
        })
      }

      if (isFocus || isWarm) commit()
      else showTimer = window.setTimeout(commit, TIP_COLD_DELAY)
    }

    const leave = (event: Event) => {
      if (s.target && !s.target.isConnected) {
        clearHard()
        return
      }
      const next = (event as FocusEvent).relatedTarget
      if (next instanceof Node && s.target?.contains(next)) return
      if (s.target?.contains(event.target as Node)) {
        window.clearTimeout(showTimer)
        s.target = null
        if (s.open) {
          s.warmUntil = performance.now() + TIP_WARM_WINDOW
          leaveTimer = window.setTimeout(() => {
            if (!s.target) beginClose()
          }, TIP_LEAVE_GRACE)
        }
      }
    }

    const move = () => {
      if (s.target && !s.target.isConnected) clearHard()
    }

    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') clearOnAction()
      else if (event.key === 'Tab') suppressFocusUntil = 0
    }
    document.addEventListener('pointerover', enter)
    document.addEventListener('pointerout', leave)
    document.addEventListener('pointermove', move, { passive: true })
    document.addEventListener('pointerdown', clearOnAction, true)
    document.addEventListener('focusin', enter)
    document.addEventListener('focusout', leave)
    window.addEventListener('keydown', key, true)
    document.addEventListener('dragstart', clearOnAction, true)
    document.addEventListener('contextmenu', clearOnAction, true)
    window.addEventListener('scroll', clearHard, true)
    window.addEventListener('resize', clearHard)
    window.addEventListener('blur', clearOnAction)
    window.addEventListener('focus', clearOnAction)
    document.addEventListener('visibilitychange', clearOnAction)
    window.addEventListener('formloom:clear-tooltip', clearOnAction)
    return () => {
      clearHard()
      document.removeEventListener('pointerover', enter)
      document.removeEventListener('pointerout', leave)
      document.removeEventListener('pointermove', move)
      document.removeEventListener('pointerdown', clearOnAction, true)
      document.removeEventListener('focusin', enter)
      document.removeEventListener('focusout', leave)
      window.removeEventListener('keydown', key, true)
      document.removeEventListener('dragstart', clearOnAction, true)
      document.removeEventListener('contextmenu', clearOnAction, true)
      window.removeEventListener('scroll', clearHard, true)
      window.removeEventListener('resize', clearHard)
      window.removeEventListener('blur', clearOnAction)
      window.removeEventListener('focus', clearOnAction)
      document.removeEventListener('visibilitychange', clearOnAction)
      window.removeEventListener('formloom:clear-tooltip', clearOnAction)
    }
  }, [])

  useLayoutEffect(() => {
    if (!tip || tip.closing || !contentRef.current) return
    const s = stateRef.current
    if (!tip.element.isConnected || tip.element.getClientRects().length === 0) {
      window.clearTimeout(s.closeTimer)
      if (s.raf) {
        cancelAnimationFrame(s.raf)
        s.raf = 0
      }
      s.target = null
      s.open = false
      s.closing = false
      s.prevAxis = null
      s.lean = { val: 0, vel: 0, target: 0 }
      s.pres = 0
      setTip(undefined)
      return
    }
    const cw = Math.ceil(contentRef.current.offsetWidth)
    const ch = Math.ceil(contentRef.current.offsetHeight)
    const { side, ax, ay } = pickTooltipAnchor(tip.element, cw, ch)
    const prevSide = s.side
    s.side = side
    if (shellRef.current) shellRef.current.dataset.side = side
    if (boxRef.current) boxRef.current.dataset.side = side

    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    const sameSideMove = tip.mode === 'move' && prevSide === side && !reduced
    if (sameSideMove) {
      s.ax.target = ax
      s.ay.target = ay
      s.w.target = cw
      s.h.target = ch
      s.presFrom = s.pres
      s.presTo = 1
      s.presStart = performance.now()
      s.presDur = 110
    } else {
      s.ax = { val: ax, vel: 0, target: ax }
      s.ay = { val: ay, vel: 0, target: ay }
      s.w = { val: cw, vel: 0, target: cw }
      s.h = { val: ch, vel: 0, target: ch }
      s.lean = { val: 0, vel: 0, target: 0 }
      if (tip.mode === 'instant' || reduced) {
        s.pres = 1
        s.presFrom = 1
        s.presTo = 1
        s.presDur = 0
      } else {
        s.pres = 0
        s.presFrom = 0
        s.presTo = 1
        s.presStart = performance.now()
        s.presDur = TIP_OPEN_MS
      }
    }

    const needsLoop = sameSideMove || s.pres < 1
    applyFrame(!needsLoop)
    if (needsLoop) startLoop()

    const described =
      document.activeElement && tip.element.contains(document.activeElement)
        ? document.activeElement
        : tip.element
    const before = described.getAttribute('aria-describedby')
    described.setAttribute('aria-describedby', [before, tipId].filter(Boolean).join(' '))
    const watch = new MutationObserver(() => {
      const nextText = tip.element.dataset.tooltip
      if (!nextText) {
        s.target = null
        s.open = false
        s.closing = false
        s.prevAxis = null
        s.lean = { val: 0, vel: 0, target: 0 }
        s.pres = 0
        if (s.raf) {
          cancelAnimationFrame(s.raf)
          s.raf = 0
        }
        if (s.closeTimer) {
          window.clearTimeout(s.closeTimer)
          s.closeTimer = 0
        }
        setTip(undefined)
        return
      }
      setTip((current) =>
        current && current.element === tip.element && nextText !== current.text
          ? { ...current, text: nextText, swapKey: current.swapKey + 1, swapDir: 0 }
          : current,
      )
    })
    watch.observe(tip.element, { attributes: true, attributeFilter: ['data-tooltip'] })
    const removalWatch = new MutationObserver(() => {
      if (!tip.element.isConnected || tip.element.getClientRects().length === 0) {
        clearNowRef.current()
      }
    })
    // Observe only the closest non-root ancestors (max 2 levels) to avoid body-wide DOM mutation storms;
    // pointermove + rAF already guard disconnected targets as a fallback.
    let parent: Node | null = tip.element.parentNode
    let depth = 0
    while (parent && depth < 2) {
      if (parent === document.body || parent === document.documentElement) break
      if (parent.nodeType === Node.ELEMENT_NODE || parent.nodeType === Node.DOCUMENT_FRAGMENT_NODE) {
        removalWatch.observe(parent, { childList: true })
        depth += 1
      }
      parent = parent.parentNode
    }
    return () => {
      watch.disconnect()
      removalWatch.disconnect()
      if (before === null) described.removeAttribute('aria-describedby')
      else described.setAttribute('aria-describedby', before)
    }
  }, [tip, tipId])

  if (!tip) return null
  const parsed = splitTooltipShortcut(tip.text)
  return createPortal(
    <div
      id={tipId}
      role="tooltip"
      className="fl-tooltip-shell"
      ref={shellRef}
      data-side={tip.side}
    >
      <div className="fl-tooltip-box" ref={boxRef} data-side={tip.side}>
        <span className="fl-tooltip-arrow" ref={arrowRef} aria-hidden="true" />
        <div className="fl-tooltip-clip">
          <div
            key={tip.swapKey}
            ref={contentRef}
            className={
              'fl-tooltip-content' +
              (tip.swapDir > 0 ? ' is-swap-next' : tip.swapDir < 0 ? ' is-swap-prev' : '')
            }
          >
            <span className="fl-tooltip-text">{parsed.label}</span>
            {parsed.kbd && <kbd className="fl-tooltip-kbd">{parsed.kbd}</kbd>}
          </div>
        </div>
      </div>
    </div>,
    tip.element.closest('dialog[open]') || document.body,
  )
}

export function Info({ text }: { text: string }) {
  return <button type="button" className="fl-info" aria-label={text} data-tooltip={text}>
    <svg viewBox="0 0 14 14" width="14" height="14" fill="none" stroke="currentColor" aria-hidden="true">
      <circle cx="7" cy="7" r="6" /><path d="M7 6.25v3.75m0-6v.75" />
    </svg>
  </button>
}

export function SliderReset({
  dirty,
  disabled,
  label = '重置默认',
  onReset,
}: {
  dirty: boolean
  disabled?: boolean
  label?: string
  onReset: () => void
}) {
  return (
    <button
      type="button"
      className={'fl-slider-reset' + (dirty ? ' is-dirty' : '')}
      disabled={disabled || !dirty}
      aria-label={label}
      data-tooltip={label}
      onClick={(e) => {
        e.preventDefault()
        e.stopPropagation()
        onReset()
      }}
    >
      <svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M3.2 6.8A5 5 0 1 1 4.4 11.4" />
        <path d="M3 3.6v3.4h3.4" />
      </svg>
    </button>
  )
}
