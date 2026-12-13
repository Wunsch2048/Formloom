import { Children, isValidElement, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties, InputHTMLAttributes, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import './controls.css'

type ChoiceProps = { value: string | number; children: ReactNode; disabled?: boolean; title?: string }
export function Choice(_: ChoiceProps) { return null }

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
  const id = useId(), button = useRef<HTMLButtonElement>(null), list = useRef<HTMLDivElement>(null), glide = useRef<HTMLDivElement>(null), placedGlide = useRef(false)
  useEffect(() => {
    if (!menu) {
      placedGlide.current = false
      return
    }
    const outside = (event: PointerEvent) => {
      if (!button.current?.contains(event.target as Node) && !list.current?.contains(event.target as Node)) setMenu(undefined)
    }
    const close = () => setMenu(undefined)
    document.addEventListener('pointerdown', outside, true)
    window.addEventListener('resize', close)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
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
    const maxHeight = Math.min(290, above ? rect.top - 10 : available)
    const height = Math.min(maxHeight, options.length * 34 + 10)
    setMenu({ left: Math.max(8, Math.min(rect.left, innerWidth - 8 - width)),
      top: above ? rect.top - height - 5 : rect.bottom + 5, width, maxHeight })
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
      disabled={disabled || !options.length} onBlur={() => setMenu(undefined)}
      onClick={() => menu ? setMenu(undefined) : open()}
      onKeyDown={e => {
        if (e.key === 'Escape' && menu) { e.preventDefault(); e.stopPropagation(); setMenu(undefined); return }
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter', ' '].includes(e.key) && e.key.length !== 1) return
        if (e.key === 'Tab') return
        e.preventDefault()
        if (!menu) { open(); return }
        if (e.key === 'Enter' || e.key === ' ') { choose(active); return }
        const order = options.map((_, i) => i).filter(i => !options[i].disabled)
        const current = order.indexOf(active)
        if (e.key === 'ArrowDown') setActive(order[(current + 1) % order.length])
        else if (e.key === 'ArrowUp') setActive(order[(current + order.length - 1) % order.length])
        else if (e.key === 'Home') setActive(order[0])
        else if (e.key === 'End') setActive(order.at(-1) ?? -1)
        else {
          const next = order.find(i => String(options[i].children).toLocaleLowerCase().startsWith(e.key.toLocaleLowerCase()))
          if (next !== undefined) setActive(next)
        }
      }}>
      <span>{options[selected]?.children ?? '请选择'}</span><svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M2 4l4 4 4-4" fill="none" stroke="currentColor" /></svg>
    </button>
    {menu && createPortal(<div id={id} ref={list} role="listbox" className="fl-select-list" style={menu} aria-label={label}>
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
    </div>, document.body)}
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
const nativeInputValueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set

export interface RangeProps extends InputHTMLAttributes<HTMLInputElement> {
  onScrubStart?: () => void
  onScrubEnd?: (cancelled?: boolean) => void
}

export function Range({
  style, className = '', onInput, onChange, onScrubStart, onScrubEnd,
  min = 0, max = 100, step, value, defaultValue, disabled, ...props
}: RangeProps) {
  const isWipe = className.includes('studio-wipe')
  const node = useRef<HTMLInputElement>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const tickRefs = useRef<(HTMLSpanElement | null)[]>([])
  const [tickCount, setTickCount] = useState(DEFAULT_WAKE_TICKS)
  const dragState = useRef<{ pointerId: number | null; lastX: number; lastT: number; vel: number }>({
    pointerId: null, lastX: 0, lastT: 0, vel: 0,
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

  const paintTicks = (r: number) => {
    const clamped = Math.max(0, Math.min(1, Number.isFinite(r) ? r : 0))
    const denom = Math.max(1, tickCount - 1)
    for (let i = 0; i < tickCount; i++) {
      const tick = tickRefs.current[i]
      if (!tick) continue
      const filled = i / denom <= clamped + 1e-4
      tick.classList.toggle('is-filled', filled)
    }
  }

  function syncFromInput(input: HTMLInputElement) {
    const lo = Number(input.min || 0), hi = Number(input.max || 100)
    const r = hi > lo ? Math.max(0, Math.min(1, (input.valueAsNumber - lo) / (hi - lo))) : 0
    input.style.setProperty('--range-fill', (r * 100) + '%')
    if (!isWipe) paintTicks(r)
  }

  useLayoutEffect(() => {
    tickRefs.current.length = tickCount
    if (node.current) syncFromInput(node.current)
  }, [value, min, max, step, isWipe, tickCount])

  if (isWipe) {
    return <input {...props} ref={node} type="range" min={min} max={max} step={step} value={value} defaultValue={defaultValue}
      disabled={disabled} className={className} style={style as CSSProperties}
      onInput={e => { syncFromInput(e.currentTarget); onInput?.(e) }}
      onChange={e => { syncFromInput(e.currentTarget); onChange?.(e) }} />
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
    paintTicks((nextVal - lo) / (hi - lo))
    const nextStr = String(nextVal)
    if (input.value !== nextStr && nativeInputValueSetter) {
      nativeInputValueSetter.call(input, nextStr)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    }
  }

  const applyWake = (clientX: number, boost: number) => {
    const el = wrapRef.current
    if (!el || disabled) return
    const rect = el.getBoundingClientRect()
    if (!rect.width) return
    const norm = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width))
    const spreadPx = Math.max(20, Math.min(44, rect.width * 0.16))
    const spread = spreadPx / rect.width
    const amp = Math.min(1.22, 0.78 + boost * 0.45)
    const denom = Math.max(1, tickCount - 1)
    const focalIdx = Math.round(norm * denom)
    for (let i = 0; i < tickCount; i++) {
      const tick = tickRefs.current[i]
      if (!tick) continue
      const pos = i / denom
      const dist = (pos - norm) / spread
      const wave = Math.exp(-0.5 * dist * dist)
      tick.style.transform = `scaleY(${(1 + wave * amp).toFixed(3)})`
      tick.style.setProperty('--wake', wave.toFixed(3))
      tick.classList.toggle('is-focal', i === focalIdx)
    }
  }

  const clearWake = () => {
    dragState.current.vel = 0
    wrapRef.current?.classList.remove('is-dragging')
    for (let i = 0; i < tickCount; i++) {
      const tick = tickRefs.current[i]
      if (tick) {
        tick.style.transform = ''
        tick.style.removeProperty('--wake')
        tick.classList.remove('is-focal')
      }
    }
  }

  const loInit = Number(min || 0), hiInit = Number(max || 100)
  const vInit = Number(value ?? defaultValue ?? loInit)
  const ratioInit = hiInit > loInit ? Math.max(0, Math.min(1, (vInit - loInit) / (hiInit - loInit))) : 0
  const denomInit = Math.max(1, tickCount - 1)

  return (
    <div
      ref={wrapRef}
      className={'fl-wake-slider ' + (disabled ? 'is-disabled ' : '') + className}
      style={style as CSSProperties}
      onPointerDown={e => {
        if (disabled || e.button !== 0) return
        e.preventDefault()
        dragState.current.pointerId = e.pointerId
        dragState.current.lastX = e.clientX
        dragState.current.lastT = performance.now()
        wrapRef.current?.classList.add('is-dragging')
        try { e.currentTarget.setPointerCapture(e.pointerId) } catch { /* ignore */ }
        node.current?.focus({ preventScroll: true })
        onScrubStart?.()
        scrubAt(e.clientX)
        applyWake(e.clientX, 0.6)
      }}
      onPointerMove={e => {
        if (disabled) return
        const now = performance.now()
        const dt = Math.max(8, now - dragState.current.lastT)
        const speed = Math.min(1, Math.abs(e.clientX - dragState.current.lastX) / dt * 0.9)
        dragState.current.lastX = e.clientX
        dragState.current.lastT = now
        dragState.current.vel = dragState.current.vel * 0.55 + speed * 0.45
        const dragging = dragState.current.pointerId === e.pointerId
        if (dragging) scrubAt(e.clientX)
        applyWake(e.clientX, dragging ? 0.42 + dragState.current.vel : 0.18 + dragState.current.vel * 0.72)
      }}
      onPointerUp={e => {
        if (dragState.current.pointerId === e.pointerId) {
          dragState.current.pointerId = null
          wrapRef.current?.classList.remove('is-dragging')
          try { e.currentTarget.releasePointerCapture(e.pointerId) } catch { /* ignore */ }
          onScrubEnd?.(false)
          const rect = wrapRef.current?.getBoundingClientRect()
          if (!rect || e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) {
            clearWake()
          }
        }
      }}
      onPointerLeave={() => { if (dragState.current.pointerId === null) clearWake() }}
      onPointerCancel={e => {
        if (dragState.current.pointerId === e.pointerId) {
          dragState.current.pointerId = null
          onScrubEnd?.(true)
        }
        clearWake()
      }}
    >
      <div className="fl-wake-ticks" aria-hidden="true">
        {Array.from({ length: tickCount }, (_, i) => {
          const active = i / denomInit <= ratioInit + 1e-4
          return (
            <span
              key={i}
              ref={el => { tickRefs.current[i] = el }}
              className={'fl-wake-tick' + (active ? ' is-filled' : '')}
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
        onInput={e => { syncFromInput(e.currentTarget); onInput?.(e) }}
        onChange={e => { syncFromInput(e.currentTarget); onChange?.(e) }}
        onBlur={clearWake}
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

export function TooltipLayer() {
  const tipId = useId()
  const [tip, setTip] = useState<{ element: HTMLElement; text: string; warm: boolean }>()
  const bubble = useRef<HTMLDivElement>(null)
  const warmUntil = useRef(0)
  const mountedTip = useRef(false)
  useEffect(() => {
    let showTimer = 0, hideTimer = 0, target: HTMLElement | null = null
    const clearNow = () => {
      window.clearTimeout(showTimer)
      window.clearTimeout(hideTimer)
      target = null
      mountedTip.current = false
      setTip(undefined)
    }
    const enter = (event: Event) => {
      const item = (event.target as Element | null)?.closest<HTMLElement>('[data-tooltip]')
      if (!item?.dataset.tooltip || item === target) return
      window.clearTimeout(showTimer)
      window.clearTimeout(hideTimer)
      const isWarm = mountedTip.current || performance.now() < warmUntil.current
      target = item
      const delay = isWarm ? 0 : 120
      const commit = () => {
        if (item.isConnected && target === item) {
          warmUntil.current = performance.now() + 450
          mountedTip.current = true
          setTip({ element: item, text: item.dataset.tooltip!, warm: isWarm })
        }
      }
      if (delay === 0) commit()
      else showTimer = window.setTimeout(commit, delay)
    }
    const leave = (event: Event) => {
      const next = (event as FocusEvent).relatedTarget
      if (next instanceof Node && target?.contains(next)) return
      if (target?.contains(event.target as Node)) {
        window.clearTimeout(showTimer)
        warmUntil.current = performance.now() + 360
        target = null
        hideTimer = window.setTimeout(() => {
          if (!target) {
            mountedTip.current = false
            setTip(undefined)
          }
        }, 140)
      }
    }
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') clearNow() }
    document.addEventListener('pointerover', enter)
    document.addEventListener('pointerout', leave)
    document.addEventListener('focusin', enter)
    document.addEventListener('focusout', leave)
    document.addEventListener('keydown', key)
    document.addEventListener('dragstart', clearNow, true)
    document.addEventListener('contextmenu', clearNow, true)
    window.addEventListener('scroll', clearNow, true)
    window.addEventListener('resize', clearNow)
    return () => {
      clearNow()
      document.removeEventListener('pointerover', enter)
      document.removeEventListener('pointerout', leave)
      document.removeEventListener('focusin', enter)
      document.removeEventListener('focusout', leave)
      document.removeEventListener('keydown', key)
      document.removeEventListener('dragstart', clearNow, true)
      document.removeEventListener('contextmenu', clearNow, true)
      window.removeEventListener('scroll', clearNow, true)
      window.removeEventListener('resize', clearNow)
    }
  }, [])
  useLayoutEffect(() => {
    if (!tip || !bubble.current) return
    const el = bubble.current
    const rect = tip.element.getBoundingClientRect()
    const { offsetWidth: width, offsetHeight: height } = el
    const left = Math.max(8, Math.min(innerWidth - width - 8, rect.x + (rect.width - width) / 2))
    let anchorTop = rect.top
    if (tip.element.closest('.ed-dock')) {
      const hotbar = tip.element.closest('.ed-canvas-wrap')?.querySelector('.ed-hotbar')?.getBoundingClientRect()
      if (
        hotbar &&
        left < hotbar.right &&
        left + width > hotbar.left &&
        hotbar.bottom >= anchorTop - height - 18 &&
        hotbar.top <= rect.bottom
      ) {
        anchorTop = Math.min(anchorTop, hotbar.top)
      }
    }
    const placeAbove = anchorTop >= height + 18
    const top = placeAbove
      ? anchorTop - height - 10
      : Math.max(8, Math.min(innerHeight - height - 8, rect.bottom + 10))
    const arrowX = Math.max(12, Math.min(width - 12, rect.x + rect.width / 2 - left))
    el.dataset.side = placeAbove ? 'top' : 'bottom'
    el.style.left = left + 'px'
    el.style.top = top + 'px'
    el.style.setProperty('--tip-arrow-x', arrowX.toFixed(1) + 'px')
    const described = document.activeElement && tip.element.contains(document.activeElement) ? document.activeElement : tip.element
    const before = described.getAttribute('aria-describedby')
    described.setAttribute('aria-describedby', [before, tipId].filter(Boolean).join(' '))
    const watch = new MutationObserver(() => {
      const text = tip.element.dataset.tooltip
      setTip(current => current?.element === tip.element && text !== current.text ? (text ? { ...current, text } : undefined) : current)
    })
    watch.observe(tip.element, { attributes: true, attributeFilter: ['data-tooltip'] })
    return () => {
      watch.disconnect()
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
      className="fl-tooltip"
      ref={bubble}
      data-warm={tip.warm ? 'true' : undefined}
    >
      <span className="fl-tooltip-text">{parsed.label}</span>
      {parsed.kbd && <kbd className="fl-tooltip-kbd">{parsed.kbd}</kbd>}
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
