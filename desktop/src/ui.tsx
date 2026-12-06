import { Fragment, useLayoutEffect, useRef, type ReactNode } from 'react'
import icons from './design/toolbar-icons.json'
export function Icon({ name, size = 16 }: { name: string; size?: number }) {
  const known = (icons as Record<string, string>)[name]
  if (known)
    return (
      <span
        className="fl-icon"
        style={{ width: size, height: size }}
        aria-hidden="true"
        dangerouslySetInnerHTML={{ __html: known }}
      />
    )
  const strokes: Record<string, string> = {
    bookmark: 'M6 4h12v17l-6-4-6 4z',
    search: 'M20 20l-5-5 M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0',
    plus: 'M12 5v14M5 12h14',
    close: 'M6 6l12 12M18 6L6 18',
    help: 'M8.4 8a3.6 3.6 0 1 1 5.6 3c-1.4 1-2 1.7-2 3m0 3.7h.01',
    download: 'M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5',
    upload: 'M12 17V4m-5 5 5-5 5 5M4 16v5h16v-5',
    arrow: 'M4 12h16m-7-7 7 7-7 7',
    check: 'm4 12 5 5L20 6',
    trash: 'M4 6h16M7 6l1 15h8l1-15M9 6V3h6v3',
    refresh: 'M20 10a8 8 0 1 0-1 8 M20 3v7h-7',
    image: 'M3 3h18v18H3zM4 18l6-6 4 4 3-3 4 5',
    undo: 'M4 6v6h6M4 12c5-8 14-8 16 3',
    redo: 'M20 6v6h-6M20 12C15 4 6 4 4 15',
    eye: 'M2 12q10-14 20 0-10 14-20 0z M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  }
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinejoin="round"
      strokeLinecap="round"
    >
      <path d={strokes[name] ?? strokes.image} />
    </svg>
  )
}
type Option<T> = {
  value: T
  label: ReactNode
  disabled?: boolean
  title?: string
  separate?: boolean
}
export function Seg<T extends string>({
  value,
  options,
  onChange,
  id,
  className = '',
  label,
}: {
  value: T
  options: readonly Option<T>[]
  onChange: (value: T) => void
  id?: string
  className?: string
  label?: string
}) {
  const group = useRef<HTMLDivElement>(null),
    thumb = useRef<HTMLSpanElement>(null),
    hoverPill = useRef<HTMLSpanElement>(null),
    until = useRef(0),
    last = useRef(''),
    placed = useRef(false)
  const moveHover = (btn: HTMLButtonElement | null) => {
    const pill = hoverPill.current
    if (!pill) return
    if (!btn || btn.disabled) {
      pill.style.opacity = '0'
      return
    }
    pill.style.width = btn.offsetWidth + 'px'
    pill.style.transform = 'translateX(' + btn.offsetLeft + 'px)'
    pill.style.opacity = btn.classList.contains('active') ? '0' : '1'
  }
  useLayoutEffect(() => {
    const node = group.current,
      slide = thumb.current
    if (!node || !slide) return
    let timer: ReturnType<typeof setTimeout>,
      stretchTimer: ReturnType<typeof setTimeout>,
      alive = true
    const measure = (animate: boolean) => {
      const btn = node.querySelector<HTMLButtonElement>('button.active')
      slide.hidden = !btn
      if (!btn || !node.offsetWidth) {
        placed.current = false
        return
      }
      const x = btn.offsetLeft,
        w = btn.offsetWidth
      const shouldAnimate = animate && placed.current
      if (!shouldAnimate) slide.style.transition = 'none'
      slide.style.width = w + 'px'
      if (shouldAnimate) {
        slide.style.transform = 'translateX(' + x + 'px) scaleX(1.09) scaleY(0.92)'
        clearTimeout(stretchTimer)
        stretchTimer = setTimeout(() => {
          if (alive && slide) slide.style.transform = 'translateX(' + x + 'px)'
        }, 120)
      } else {
        slide.style.transform = 'translateX(' + x + 'px)'
      }
      if (!shouldAnimate) {
        void slide.offsetWidth
        slide.style.transition = ''
      }
      placed.current = true
    }
    const resize = () => {
      clearTimeout(timer)
      const wait = until.current - performance.now()
      if (wait > 0) timer = setTimeout(() => measure(false), wait + 8)
      else measure(false)
    }
    const changed = last.current !== '' && last.current !== value
    last.current = value
    if (changed && placed.current) until.current = performance.now() + 320
    measure(changed)
    const observer = new ResizeObserver(resize)
    observer.observe(node)
    for (const child of node.querySelectorAll('button')) observer.observe(child)
    void document.fonts.ready.then(() => {
      if (alive) resize()
    })
    return () => {
      alive = false
      observer.disconnect()
      clearTimeout(timer)
      clearTimeout(stretchTimer)
    }
  }, [value, options.length])
  return (
    <div
      ref={group}
      id={id}
      className={'spring-seg ' + className}
      role="group"
      aria-label={label}
      onPointerLeave={() => moveHover(null)}
    >
      <span ref={hoverPill} className="spring-hover-pill" aria-hidden="true" />
      <span ref={thumb} className="spring-thumb" aria-hidden="true" />
      {options.map((o) => (
        <Fragment key={o.value}>
          {o.separate && <span className="nav-sep" aria-hidden="true" />}
          <button
            className={'seg-item' + (value === o.value ? ' active' : '')}
            aria-pressed={value === o.value}
            type="button"
            data-tooltip={o.title}
            disabled={o.disabled}
            onPointerEnter={(e) => moveHover(e.currentTarget)}
            onFocus={(e) => moveHover(e.currentTarget)}
            onClick={() => onChange(o.value)}
          >
            {o.label}
          </button>
        </Fragment>
      ))}
    </div>
  )
}
export function Switch({
  label,
  checked,
  onChange,
  disabled,
}: {
  label: string
  checked: boolean
  onChange: (v: boolean) => void
  disabled?: boolean
}) {
  return (
    <button
      className="switch"
      type="button"
      role="switch"
      aria-label={label}
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    />
  )
}
