import { Fragment, useEffect, useLayoutEffect, useRef, type ReactNode } from 'react'
import icons from './design/toolbar-icons.json'
import type { Page } from './types'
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
      strokeWidth="1.9"
      strokeLinejoin="round"
      strokeLinecap="round"
      shapeRendering="geometricPrecision"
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
    last = useRef<T | null>(null),
    lastX = useRef<number | null>(null),
    placed = useRef(false),
    suppressClick = useRef(false),
    valueRef = useRef(value),
    snapBackTimer = useRef<number | null>(null),
    dragRef = useRef<{
      pointerId: number
      startX: number
      active: boolean
      thumbX: number
      thumbW: number
      targetValue: T | null
      minX: number
      maxRight: number
      rectLeft: number
      scrollLeft: number
      buttons: Array<{ left: number; width: number; center: number; disabled: boolean; value: T }>
    } | null>(null)
  valueRef.current = value
  const optionKey = options
    .map(
      (o) =>
        String(o.value) +
        (o.disabled ? '!' : '') +
        (typeof o.label === 'string' || typeof o.label === 'number' ? ':' + o.label : ''),
    )
    .join('|')
  useEffect(() => {
    if (snapBackTimer.current !== null) {
      window.clearTimeout(snapBackTimer.current)
      snapBackTimer.current = null
    }
  }, [value])
  useEffect(() => {
    return () => {
      if (snapBackTimer.current !== null) {
        window.clearTimeout(snapBackTimer.current)
        snapBackTimer.current = null
      }
    }
  }, [])
  const moveHover = (btn: HTMLButtonElement | null) => {
    const pill = hoverPill.current
    if (!pill) return
    if (dragRef.current?.active || !btn || btn.disabled) {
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
      if (dragRef.current?.active) return
      const btn = node.querySelector<HTMLButtonElement>('button.active')
      slide.hidden = !btn
      if (!btn || !node.offsetWidth) {
        placed.current = false
        return
      }
      const x = btn.offsetLeft,
        w = btn.offsetWidth
      const prevX = lastX.current
      const shouldAnimate = animate && placed.current
      if (!shouldAnimate) slide.style.transition = 'none'
      slide.style.width = w + 'px'
      const allowStretch =
        shouldAnimate && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
      if (allowStretch) {
        const dist = prevX !== null ? Math.abs(x - prevX) : 60
        const sx = +(1 + Math.min(0.15, Math.max(0.045, dist / 240))).toFixed(3)
        const sy = +(1 - (sx - 1) * 0.72).toFixed(3)
        slide.style.transform = `translateX(${x}px) scaleX(${sx}) scaleY(${sy})`
        clearTimeout(stretchTimer)
        stretchTimer = setTimeout(() => {
          if (alive && slide && !dragRef.current?.active) {
            slide.style.transform = 'translateX(' + x + 'px)'
          }
        }, 125)
      } else {
        slide.style.transform = 'translateX(' + x + 'px)'
      }
      if (!shouldAnimate) {
        void slide.offsetWidth
        slide.style.transition = ''
      }
      lastX.current = x
      placed.current = true
    }
    const resize = () => {
      clearTimeout(timer)
      const wait = until.current - performance.now()
      if (wait > 0) timer = setTimeout(() => measure(false), wait + 8)
      else measure(false)
    }
    const changed = last.current !== null && last.current !== value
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
  }, [value, optionKey])

  const snapBackThumb = (targetBtn?: HTMLButtonElement | null) => {
    const node = group.current
    const slide = thumb.current
    if (!node || !slide) return
    node.classList.remove('is-rubber-dragging')
    const btn = targetBtn ?? node.querySelector<HTMLButtonElement>('button.active')
    if (!btn) return
    slide.style.transition = ''
    slide.style.width = btn.offsetWidth + 'px'
    slide.style.transform = `translateX(${btn.offsetLeft}px)`
    lastX.current = btn.offsetLeft
  }

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || options.length < 2) return
    const node = group.current
    const slide = thumb.current
    if (!node || !slide) return
    const activeBtn = node.querySelector<HTMLButtonElement>('button.active')
    if (!activeBtn) return
    const btnEls = Array.from(node.querySelectorAll<HTMLButtonElement>('button.seg-item'))
    if (btnEls.length === 0) return
    const rect = node.getBoundingClientRect()
    const buttons = btnEls.map((btn, idx) => {
      const left = btn.offsetLeft
      const width = btn.offsetWidth
      return {
        left,
        width,
        center: left + width * 0.5,
        disabled: btn.disabled || !options[idx] || Boolean(options[idx].disabled),
        value: options[idx]?.value ?? value,
      }
    })
    const first = buttons[0]
    const lastBtn = buttons[buttons.length - 1]
    dragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      active: false,
      thumbX: activeBtn.offsetLeft,
      thumbW: activeBtn.offsetWidth,
      targetValue: value,
      minX: first.left,
      maxRight: lastBtn.left + lastBtn.width,
      rectLeft: rect.left,
      scrollLeft: node.scrollLeft,
      buttons,
    }
  }

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== e.pointerId) return
    const node = group.current
    const slide = thumb.current
    if (!node || !slide) return
    if (e.pointerType === 'mouse' && (e.buttons & 1) === 0) {
      dragRef.current = null
      try {
        if (node.hasPointerCapture(e.pointerId)) node.releasePointerCapture(e.pointerId)
      } catch {
        // ignore
      }
      snapBackThumb()
      return
    }
    const dx = e.clientX - drag.startX
    if (!drag.active) {
      if (Math.abs(dx) < 6) return
      drag.active = true
      node.classList.add('is-rubber-dragging')
      moveHover(null)
      try {
        node.setPointerCapture(e.pointerId)
      } catch {
        // ignore if pointer capture unavailable
      }
    }
    const { buttons, minX, maxRight, rectLeft, scrollLeft } = drag
    if (buttons.length === 0) return

    // Find closest enabled button to pointer x inside the seg bar (using cached geometry, zero DOM reads)
    const localX = e.clientX - rectLeft + scrollLeft
    let chosenIdx = -1
    let bestDist = Infinity
    for (let idx = 0; idx < buttons.length; idx++) {
      const btn = buttons[idx]
      if (btn.disabled) continue
      const d = Math.abs(localX - btn.center)
      if (d < bestDist) {
        bestDist = d
        chosenIdx = idx
      }
    }
    const targetBtn = chosenIdx >= 0 ? buttons[chosenIdx] : buttons[0]
    const targetW = targetBtn.width
    const maxX = Math.max(minX, maxRight - targetW)

    let rawX = drag.thumbX + dx
    let overStretch = 0
    if (rawX < minX) {
      const over = minX - rawX
      rawX = minX - over * 0.22
      overStretch = Math.min(0.11, over * 0.0024)
    } else if (rawX > maxX) {
      const over = rawX - maxX
      rawX = maxX + over * 0.22
      overStretch = Math.min(0.11, over * 0.0024)
    }

    const sx = +(1 + overStretch + Math.min(0.05, Math.abs(dx) * 0.0004)).toFixed(3)
    const sy = +(1 - (sx - 1) * 0.65).toFixed(3)
    slide.style.transition = 'width 130ms cubic-bezier(0.22, 1, 0.36, 1)'
    slide.style.width = targetW + 'px'
    slide.style.transform = `translateX(${rawX.toFixed(1)}px) scaleX(${sx}) scaleY(${sy})`
    if (chosenIdx >= 0) {
      drag.targetValue = buttons[chosenIdx].value
    }
  }

  const finishDrag = (e: React.PointerEvent<HTMLDivElement>, cancelled = false) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== e.pointerId) return
    dragRef.current = null
    const node = group.current
    if (node && drag.active) {
      try {
        if (node.hasPointerCapture(e.pointerId)) node.releasePointerCapture(e.pointerId)
      } catch {
        // ignore
      }
    }
    if (!drag.active) return
    suppressClick.current = true
    window.setTimeout(() => {
      suppressClick.current = false
    }, 60)
    if (!cancelled && drag.targetValue !== null && drag.targetValue !== value) {
      node?.classList.remove('is-rubber-dragging')
      const slide = thumb.current
      if (slide) slide.style.transition = ''
      const prevValue = value
      onChange(drag.targetValue)
      if (snapBackTimer.current !== null) window.clearTimeout(snapBackTimer.current)
      snapBackTimer.current = window.setTimeout(() => {
        snapBackTimer.current = null
        if (valueRef.current === prevValue && !dragRef.current?.active) {
          snapBackThumb()
        }
      }, 140)
    } else {
      snapBackThumb()
    }
  }

  return (
    <div
      ref={group}
      id={id}
      className={'spring-seg ' + className}
      role="group"
      aria-label={label}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={(e) => finishDrag(e, false)}
      onPointerCancel={(e) => finishDrag(e, true)}
      onLostPointerCapture={(e) => finishDrag(e, true)}
      onPointerLeave={() => {
        moveHover(null)
        if (dragRef.current && !dragRef.current.active) {
          dragRef.current = null
        }
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) moveHover(null)
      }}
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
            onClick={() => {
              if (suppressClick.current) return
              onChange(o.value)
            }}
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
export type RailGlyphId = Page | 'help' | 'update'

/** Official Solar Bold (CC BY 4.0) solid monochrome sidebar glyphs on a unified 24x24 optical grid. */
export function RailGlyph({ id, size = 18 }: { id: RailGlyphId; size?: number }) {
  const renderBody = () => {
    switch (id) {
      // 选车排雷: solar:car-bold
      case '01':
        return (<><path fill="currentColor" d="M18.6865 18.4837V20.8431C18.6865 21.3883 18.6865 21.661 18.8559 21.8304C19.0253 21.9998 19.298 21.9998 19.8433 21.9998C20.3886 21.9998 20.6612 21.9998 20.8306 21.8304C21 21.661 21 21.3883 21 20.8431V18.1572C20.4966 18.4316 19.7825 18.4764 18.6865 18.4837Z"/><path fill="currentColor" d="M3 18.1572V20.8431C3 21.3883 3 21.661 3.1694 21.8304C3.3388 21.9998 3.61145 21.9998 4.15674 21.9998C4.70203 21.9998 4.97468 21.9998 5.14408 21.8304C5.31348 21.661 5.31348 21.3883 5.31348 20.8431V18.4837C4.21747 18.4764 3.50341 18.4316 3 18.1572Z"/><path fill="currentColor" fillRule="evenodd" d="M18 9.51465C19.8856 9.51465 20.8283 9.51501 21.4141 10.1719C21.9997 10.8287 22 11.8857 22 14C22 16.1143 21.9997 17.1713 21.4141 17.8281C20.8283 18.485 19.8856 18.4854 18 18.4854H6C4.11438 18.4854 3.17172 18.485 2.58594 17.8281C2.00026 17.1713 2 16.1143 2 14C2 11.8857 2.00026 10.8287 2.58594 10.1719C3.17172 9.51501 4.11438 9.51465 6 9.51465H18ZM5.50586 11.5C4.67743 11.5 4.00586 12.1716 4.00586 13C4.00586 13.8284 4.67743 14.5 5.50586 14.5C6.33429 14.5 7.00586 13.8284 7.00586 13C7.00586 12.1716 6.33429 11.5 5.50586 11.5ZM18.5244 11.5C17.696 11.5 17.0244 12.1716 17.0244 13C17.0244 13.8284 17.696 14.5 18.5244 14.5C19.3528 14.5 20.0244 13.8284 20.0244 13C20.0244 12.1716 19.3528 11.5 18.5244 11.5Z" clipRule="evenodd"/><path fill="currentColor" d="M12.7666 2C16.0028 2 17.1879 2.0003 18.1934 2.73535C19.0943 3.39435 20.2816 6.54292 20.5195 8.89258C20.4495 8.87858 20.3785 8.86631 20.3066 8.85547C19.6932 8.76299 18.9191 8.76465 18 8.76465H6C5.08088 8.76465 4.3068 8.76299 3.69336 8.85547C3.62084 8.86641 3.54914 8.87842 3.47852 8.89258C3.71648 6.54293 4.90572 3.3944 5.80664 2.73535C6.81212 2.00027 7.99779 2 11.2344 2H12.7666Z"/></>)
      // 抠图配色: solar:scissors-square-bold
      case '02':
        return (<><path fill="currentColor" fillRule="evenodd" d="M3.46447 3.46447C2 4.92893 2 7.28595 2 12C2 16.714 2 19.0711 3.46447 20.5355C4.92893 22 7.28595 22 12 22C16.714 22 19.0711 22 20.5355 20.5355C22 19.0711 22 16.714 22 12C22 7.28595 22 4.92893 20.5355 3.46447C19.0711 2 16.714 2 12 2C7.28595 2 4.92893 2 3.46447 3.46447ZM16.379 5.35294C16.0216 5.14361 15.5622 5.26367 15.3528 5.62109L12.0001 11.3457L8.64742 5.62109C8.43809 5.26367 7.97864 5.14361 7.62121 5.35294C7.26379 5.56227 7.14373 6.02172 7.35306 6.37915L11.131 12.8298L10.0195 14.7277C9.53906 14.0703 8.74784 13.6501 7.875 13.6501C6.4544 13.6501 5.25 14.7632 5.25 16.2001C5.25 17.637 6.4544 18.7501 7.875 18.7501C8.86733 18.7501 9.75417 18.207 10.1987 17.3898L12.0001 14.3139L13.8015 17.3898C14.2461 18.207 15.1329 18.7501 16.1252 18.7501C17.5458 18.7501 18.7502 17.637 18.7502 16.2001C18.7502 14.7632 17.5458 13.6501 16.1252 13.6501C15.2524 13.6501 14.4612 14.0703 13.9808 14.7277L12.8693 12.8298L16.6472 6.37915C16.8565 6.02172 16.7365 5.56227 16.379 5.35294Z" clipRule="evenodd"/></>)
      // 立绘生图: solar:stars-bold
      case '03':
        return (<><path fill="currentColor" d="M16.9246 13.3914C17.1306 12.8694 17.869 12.8694 18.075 13.3914L18.9763 15.6756C19.0392 15.8346 19.165 15.9603 19.324 16.0232L21.6082 16.9246C22.1302 17.1306 22.1302 17.869 21.6082 18.075L19.324 18.9763C19.165 19.0392 19.0392 19.165 18.9763 19.324L18.075 21.6082C17.869 22.1302 17.1306 22.1302 16.9246 21.6082L16.0232 19.324C15.9603 19.165 15.8346 19.0392 15.6756 18.9763L13.3914 18.075C12.8694 17.869 12.8694 17.1306 13.3914 16.9246L15.6756 16.0232C15.8346 15.9603 15.9603 15.8346 16.0232 15.6756L16.9246 13.3914Z"/><path fill="currentColor" d="M7.4529 2.71267C7.82766 1.76244 9.17189 1.76244 9.54665 2.71267L10.7088 5.657C10.8232 5.94704 11.0525 6.17637 11.3425 6.29079L14.2869 7.4529C15.2371 7.82766 15.2371 9.17189 14.2869 9.54665L11.3425 10.7088C11.0525 10.8232 10.8232 11.0525 10.7088 11.3425L9.54665 14.2869C9.17189 15.2371 7.82766 15.2371 7.4529 14.2869L6.29079 11.3425C6.17637 11.0525 5.94704 10.8232 5.657 10.7088L2.71267 9.54665C1.76244 9.17189 1.76244 7.82766 2.71267 7.4529L5.657 6.29079C5.94704 6.17637 6.17637 5.94704 6.29079 5.657L7.4529 2.71267Z"/></>)
      // 车标字标: solar:shield-star-bold
      case '04':
        return (<><path fill="currentColor" fillRule="evenodd" d="M3.37752 5.08241C3 5.62028 3 7.21907 3 10.4167V11.9914C3 17.6294 7.23896 20.3655 9.89856 21.5273C10.62 21.8424 10.9807 22 12 22C13.0193 22 13.38 21.8424 14.1014 21.5273C16.761 20.3655 21 17.6294 21 11.9914V10.4167C21 7.21907 21 5.62028 20.6225 5.08241C20.245 4.54454 18.7417 4.02996 15.7351 3.00079L15.1623 2.80472C13.595 2.26824 12.8114 2 12 2C11.1886 2 10.405 2.26824 8.83772 2.80472L8.26491 3.00079C5.25832 4.02996 3.75503 4.54454 3.37752 5.08241ZM10.8613 8.36335L10.7302 8.59849C10.5862 8.85677 10.5142 8.98591 10.402 9.07112C10.2897 9.15633 10.1499 9.18796 9.87035 9.25122L9.61581 9.30881C8.63194 9.53142 8.14001 9.64273 8.02297 10.0191C7.90593 10.3955 8.2413 10.7876 8.91204 11.572L9.08557 11.7749C9.27617 11.9978 9.37147 12.1092 9.41435 12.2471C9.45722 12.385 9.44281 12.5336 9.41399 12.831L9.38776 13.1018C9.28635 14.1482 9.23565 14.6715 9.54206 14.9041C9.84847 15.1367 10.3091 14.9246 11.2303 14.5005L11.4686 14.3907C11.7304 14.2702 11.8613 14.2099 12 14.2099C12.1387 14.2099 12.2696 14.2702 12.5314 14.3907L12.7697 14.5005C13.6909 14.9246 14.1515 15.1367 14.4579 14.9041C14.7644 14.6715 14.7136 14.1482 14.6122 13.1018L14.586 12.831C14.5572 12.5337 14.5428 12.385 14.5857 12.2471C14.6285 12.1092 14.7238 11.9978 14.9144 11.7749L15.088 11.572C15.7587 10.7876 16.0941 10.3955 15.977 10.0191C15.86 9.64273 15.3681 9.53142 14.3842 9.30881L14.1296 9.25122C13.8501 9.18796 13.7103 9.15633 13.598 9.07112C13.4858 8.98592 13.4138 8.85678 13.2698 8.5985L13.1387 8.36335C12.6321 7.45445 12.3787 7 12 7C11.6213 7 11.3679 7.45445 10.8613 8.36335Z" clipRule="evenodd"/></>)
      // 导入游戏: solar:download-square-bold
      case '05':
        return (<><path fill="currentColor" fillRule="evenodd" d="M2 12C2 7.28595 2 4.92893 3.46447 3.46447C4.92893 2 7.28595 2 12 2C16.714 2 19.0711 2 20.5355 3.46447C22 4.92893 22 7.28595 22 12C22 16.714 22 19.0711 20.5355 20.5355C19.0711 22 16.714 22 12 22C7.28595 22 4.92893 22 3.46447 20.5355C2 19.0711 2 16.714 2 12ZM12 6.25C12.4142 6.25 12.75 6.58579 12.75 7V12.1893L14.4697 10.4697C14.7626 10.1768 15.2374 10.1768 15.5303 10.4697C15.8232 10.7626 15.8232 11.2374 15.5303 11.5303L12.5303 14.5303C12.3897 14.671 12.1989 14.75 12 14.75C11.8011 14.75 11.6103 14.671 11.4697 14.5303L8.46967 11.5303C8.17678 11.2374 8.17678 10.7626 8.46967 10.4697C8.76256 10.1768 9.23744 10.1768 9.53033 10.4697L11.25 12.1893V7C11.25 6.58579 11.5858 6.25 12 6.25ZM8 16.25C7.58579 16.25 7.25 16.5858 7.25 17C7.25 17.4142 7.58579 17.75 8 17.75H16C16.4142 17.75 16.75 17.4142 16.75 17C16.75 16.5858 16.4142 16.25 16 16.25H8Z" clipRule="evenodd"/></>)
      // 贴图库: solar:gallery-bold
      case 'library':
        return (<><path fill="currentColor" d="M18 8C18 9.10457 17.1046 10 16 10C14.8954 10 14 9.10457 14 8C14 6.89543 14.8954 6 16 6C17.1046 6 18 6.89543 18 8Z"/><path fill="currentColor" fillRule="evenodd" d="M11.9426 1.25H12.0574C14.3658 1.24999 16.1748 1.24998 17.5863 1.43975C19.031 1.63399 20.1711 2.03933 21.0659 2.93414C21.9607 3.82895 22.366 4.96897 22.5603 6.41371C22.75 7.82519 22.75 9.63423 22.75 11.9426V12.0309C22.75 13.9397 22.75 15.5023 22.6463 16.7745C22.5422 18.0531 22.3287 19.1214 21.8509 20.0087C21.6401 20.4001 21.3812 20.7506 21.0659 21.0659C20.1711 21.9607 19.031 22.366 17.5863 22.5603C16.1748 22.75 14.3658 22.75 12.0574 22.75H11.9426C9.63423 22.75 7.82519 22.75 6.41371 22.5603C4.96897 22.366 3.82895 21.9607 2.93414 21.0659C2.14086 20.2726 1.7312 19.2852 1.51335 18.0604C1.29935 16.8573 1.2602 15.3603 1.25207 13.5015C1.25 13.0287 1.25 12.5286 1.25 12.001V11.9426C1.24999 9.63424 1.24998 7.82519 1.43975 6.41371C1.63399 4.96897 2.03933 3.82895 2.93414 2.93414C3.82895 2.03933 4.96897 1.63399 6.41371 1.43975C7.82519 1.24998 9.63424 1.24999 11.9426 1.25ZM6.61358 2.92637C5.33517 3.09825 4.56445 3.42514 3.9948 3.9948C3.42514 4.56445 3.09825 5.33517 2.92637 6.61358C2.75159 7.91356 2.75 9.62178 2.75 12C2.75 12.2905 2.75 12.5715 2.75034 12.8435L3.75148 11.9675C4.66275 11.1702 6.03617 11.2159 6.89238 12.0721L11.1821 16.3618C11.8693 17.0491 12.9511 17.1428 13.7463 16.5839L14.0445 16.3744C15.1887 15.5702 16.7368 15.6634 17.7764 16.599L20.6068 19.1463C20.8917 18.548 21.0609 17.7618 21.1513 16.6527C21.2494 15.4482 21.25 13.9459 21.25 12C21.25 9.62178 21.2484 7.91356 21.0736 6.61358C20.9018 5.33517 20.5749 4.56445 20.0052 3.9948C19.4355 3.42514 18.6648 3.09825 17.3864 2.92637C16.0864 2.75159 14.3782 2.75 12 2.75C9.62178 2.75 7.91356 2.75159 6.61358 2.92637Z" clipRule="evenodd"/></>)
      // 贴图编辑器: solar:pen-2-bold
      case '06':
        return (<><path fill="currentColor" d="M20 21.2495C20.4142 21.2495 20.75 21.5853 20.75 21.9995C20.75 22.4138 20.4142 22.7495 20 22.7495H4C3.58579 22.7495 3.25 22.4138 3.25 21.9995C3.25 21.5853 3.58579 21.2495 4 21.2495H20Z"/><path fill="currentColor" d="M12.9883 4.56302C13.3234 5.36823 13.8735 6.32221 14.7754 7.22416C15.6774 8.12616 16.6313 8.67708 17.4365 9.01224L11.5205 14.9283C11.0589 15.3899 10.8278 15.6213 10.5732 15.8199C10.273 16.0541 9.94729 16.2547 9.60352 16.4185C9.31229 16.5572 9.00264 16.6605 8.38379 16.8667L5.11621 17.9556C4.81144 18.0571 4.47519 17.9786 4.24805 17.7515C4.0209 17.5244 3.94248 17.1881 4.04395 16.8833L5.13281 13.6158C5.3391 12.9969 5.4423 12.6873 5.58105 12.396C5.74489 12.0523 5.94548 11.7266 6.17969 11.4263C6.37821 11.1718 6.60965 10.9407 7.07129 10.479L12.9883 4.56302Z"/><path fill="currentColor" d="M14.6299 2.92142C15.8584 1.69286 17.8496 1.69286 19.0781 2.92142C20.3067 4.14999 20.3067 6.1411 19.0781 7.36966L18.3691 8.07963C18.34 8.06997 18.3102 8.05974 18.2803 8.04935C17.5306 7.78925 16.5472 7.29874 15.624 6.37552C14.7011 5.45251 14.2103 4.46988 13.9502 3.72025C13.9397 3.69011 13.9296 3.65975 13.9199 3.63041L14.6299 2.92142Z"/></>)
      // 涂装库: solar:garage-bold
      case 'liveries':
        return (<><path fill="currentColor" fillRule="evenodd" d="M4.00691 9.10496L10.0069 3.77163C11.1436 2.76126 12.8564 2.76126 13.9931 3.77163L19.9931 9.10496C20.6336 9.67426 21 10.4903 21 11.3472V21.25H22C22.4142 21.25 22.75 21.5858 22.75 22C22.75 22.4142 22.4142 22.75 22 22.75H2C1.58579 22.75 1.25 22.4142 1.25 22C1.25 21.5858 1.58579 21.25 2 21.25H3V11.3472C3 10.4903 3.36644 9.67426 4.00691 9.10496ZM9.25 8.99999C9.25 8.58578 9.58579 8.24999 10 8.24999H14C14.4142 8.24999 14.75 8.58578 14.75 8.99999C14.75 9.4142 14.4142 9.74999 14 9.74999H10C9.58579 9.74999 9.25 9.4142 9.25 8.99999ZM14.052 11.25C14.9505 11.25 15.6997 11.2499 16.2945 11.3299C16.9223 11.4143 17.4891 11.6 17.9445 12.0554C18.4 12.5109 18.5857 13.0777 18.6701 13.7055C18.7501 14.3003 18.75 15.0495 18.75 15.948L18.75 21.25H17.25V16C17.25 15.036 17.2484 14.3884 17.1835 13.9054C17.1214 13.4439 17.0142 13.2464 16.8839 13.1161C16.7536 12.9858 16.5561 12.8786 16.0946 12.8165C15.6116 12.7516 14.964 12.75 14 12.75H10C9.03599 12.75 8.38843 12.7516 7.90539 12.8165C7.44393 12.8786 7.24643 12.9858 7.11612 13.1161C6.9858 13.2464 6.87858 13.4439 6.81654 13.9054C6.75159 14.3884 6.75 15.036 6.75 16V21.25H5.25L5.25 15.948C5.24997 15.0495 5.24994 14.3003 5.32991 13.7055C5.41432 13.0777 5.59999 12.5109 6.05546 12.0554C6.51093 11.6 7.07773 11.4143 7.70552 11.3299C8.3003 11.2499 9.04952 11.25 9.948 11.25H14.052ZM8.25 15.5C8.25 15.0858 8.58579 14.75 9 14.75H15C15.4142 14.75 15.75 15.0858 15.75 15.5C15.75 15.9142 15.4142 16.25 15 16.25H9C8.58579 16.25 8.25 15.9142 8.25 15.5ZM8.25 18.5C8.25 18.0858 8.58579 17.75 9 17.75H15C15.4142 17.75 15.75 18.0858 15.75 18.5C15.75 18.9142 15.4142 19.25 15 19.25H9C8.58579 19.25 8.25 18.9142 8.25 18.5Z" clipRule="evenodd"/></>)
      // 涂装编辑器: solar:box-minimalistic-bold
      case 'livery3d':
        return (<><path fill="currentColor" d="M17.5777 4.43152L15.5777 3.38197C13.8221 2.46066 12.9443 2 12 2C11.0557 2 10.1779 2.46066 8.42229 3.38197L6.42229 4.43152C4.64855 5.36234 3.6059 5.9095 2.95969 6.64132L12 11.1615L21.0403 6.64132C20.3941 5.9095 19.3515 5.36234 17.5777 4.43152Z"/><path fill="currentColor" d="M21.7484 7.96435L12.75 12.4635V21.904C13.4679 21.7252 14.2848 21.2965 15.5777 20.618L17.5777 19.5685C19.7294 18.4393 20.8052 17.8748 21.4026 16.8603C22 15.8458 22 14.5833 22 12.0585V11.9415C22 10.0489 22 8.86558 21.7484 7.96435Z"/><path fill="currentColor" d="M11.25 21.904V12.4635L2.25164 7.96434C2 8.86557 2 10.0489 2 11.9415V12.0585C2 14.5833 2 15.8458 2.5974 16.8603C3.19479 17.8748 4.27063 18.4393 6.42229 19.5685L8.42229 20.618C9.71524 21.2965 10.5321 21.7252 11.25 21.904Z"/></>)
      // 车库仪表盘: solar:speedometer-max-bold
      case 'telemetry':
        return (<><path fill="currentColor" fillRule="evenodd" d="M12.7521 3.97525C12.7521 4.39004 12.4154 4.72629 12 4.72629C11.5846 4.72629 11.2479 4.39004 11.2479 3.97525V2C9.04427 2.16317 7.03884 3.03751 5.46094 4.39401L7.01653 5.94744C7.31023 6.24074 7.31023 6.71627 7.01653 7.00957C6.72282 7.30287 6.24663 7.30287 5.95292 7.00957L4.39733 5.45614C3.03895 7.03185 2.16339 9.0345 2 11.2351H3.97778C4.39314 11.2351 4.72986 11.5713 4.72986 11.9861C4.72986 12.4009 4.39314 12.7372 3.97778 12.7372H2C2.16339 14.9378 3.03895 16.9404 4.39733 18.5161L5.95292 16.9627C6.24663 16.6694 6.72282 16.6694 7.01653 16.9627C7.31023 17.256 7.31023 17.7315 7.01653 18.0248L5.46094 19.5783C7.21662 21.0876 9.50161 22 12 22C14.4984 22 16.7834 21.0876 18.5391 19.5783L16.9835 18.0248C16.6898 17.7315 16.6898 17.256 16.9835 16.9627C17.2772 16.6694 17.7534 16.6694 18.0471 16.9627L19.6027 18.5161C20.9611 16.9404 21.8366 14.9378 22 12.7372H20.022C19.6066 12.7372 19.2699 12.4009 19.2699 11.9861C19.2699 11.5713 19.6066 11.2351 20.022 11.2351H22C21.8366 9.0345 20.9611 7.03185 19.6027 5.45614L18.0471 7.00957C17.7534 7.30287 17.2772 7.30287 16.9835 7.00957C16.6898 6.71627 16.6898 6.24074 16.9835 5.94744L18.5391 4.39401C16.9612 3.03751 14.9557 2.16317 12.7521 2V3.97525ZM10.1149 10.1041C8.94008 11.2773 8.94008 13.1794 10.1149 14.3526C10.5618 14.7989 11.4895 15.1106 12.4675 15.3255C13.9301 15.6468 14.6614 15.8075 15.2438 15.2259C15.8262 14.6443 15.6653 13.914 15.3435 12.4535C15.1283 11.4768 14.8162 10.5504 14.3693 10.1041C13.1945 8.93091 11.2897 8.93091 10.1149 10.1041Z" clipRule="evenodd"/></>)
      // 工程列表: solar:folder-with-files-bold
      case 'projects':
        return (<><path fill="currentColor" fillRule="evenodd" d="M6.9502 2C7.33657 2 7.53009 2.00021 7.71582 2.01758C8.51677 2.09253 9.27617 2.40751 9.89551 2.9209C10.0392 3.04 10.1768 3.17677 10.4502 3.4502L11 4C11.8156 4.81562 12.2236 5.22336 12.7119 5.49512C12.9802 5.6444 13.2653 5.76251 13.5605 5.84668C14.098 5.99985 14.6748 6 15.8281 6H16.2021C18.8343 6 20.1503 6.0002 21.0059 6.76953C21.0846 6.84031 21.1597 6.91545 21.2305 6.99414C21.9998 7.84966 22 9.16566 22 11.7979V14C22 17.7712 21.9997 19.6566 20.8281 20.8281C19.6566 21.9997 17.7712 22 14 22H10C6.22876 22 4.34345 21.9997 3.17188 20.8281C2.0003 19.6566 2 17.7712 2 14V6.9502C2 6.06798 2.00006 5.62628 2.06934 5.25879C2.37463 3.64071 3.64071 2.37463 5.25879 2.06934C5.62628 2.00006 6.06798 2 6.9502 2ZM13 9.25C12.5858 9.25 12.25 9.58579 12.25 10C12.25 10.4142 12.5858 10.75 13 10.75H18C18.4142 10.75 18.75 10.4142 18.75 10C18.75 9.58579 18.4142 9.25 18 9.25H13Z" clipRule="evenodd"/><path fill="currentColor" d="M16.2832 3C16.6487 3 16.8319 2.99961 16.9854 3.02051C18.004 3.15942 18.8144 3.96313 19 5C18.8521 4.96584 18.6985 4.93971 18.5391 4.91895C17.8997 4.83568 17.0913 4.83495 16.0889 4.83496H15.7549C14.8133 4.83496 14.4563 4.82942 14.1309 4.7334C13.942 4.67763 13.7595 4.59987 13.5879 4.50098C13.2921 4.33053 13.0361 4.07268 12.3701 3.38281L12 3H16.2832Z"/></>)
      // 快速上手: solar:question-circle-bold
      case 'help':
        return (<><path fill="currentColor" fillRule="evenodd" d="M22 12C22 17.5228 17.5228 22 12 22C6.47715 22 2 17.5228 2 12C2 6.47715 6.47715 2 12 2C17.5228 2 22 6.47715 22 12ZM12 7.75C11.3787 7.75 10.875 8.25368 10.875 8.875C10.875 9.28921 10.5392 9.625 10.125 9.625C9.71079 9.625 9.375 9.28921 9.375 8.875C9.375 7.42525 10.5503 6.25 12 6.25C13.4497 6.25 14.625 7.42525 14.625 8.875C14.625 9.58584 14.3415 10.232 13.883 10.704C13.7907 10.7989 13.7027 10.8869 13.6187 10.9708C13.4029 11.1864 13.2138 11.3753 13.0479 11.5885C12.8289 11.8699 12.75 12.0768 12.75 12.25V13C12.75 13.4142 12.4142 13.75 12 13.75C11.5858 13.75 11.25 13.4142 11.25 13V12.25C11.25 11.5948 11.555 11.0644 11.8642 10.6672C12.0929 10.3733 12.3804 10.0863 12.6138 9.85346C12.6842 9.78321 12.7496 9.71789 12.807 9.65877C13.0046 9.45543 13.125 9.18004 13.125 8.875C13.125 8.25368 12.6213 7.75 12 7.75ZM12 17C12.5523 17 13 16.5523 13 16C13 15.4477 12.5523 15 12 15C11.4477 15 11 15.4477 11 16C11 16.5523 11.4477 17 12 17Z" clipRule="evenodd"/></>)
      // 新版本下载: solar:round-arrow-down-bold
      case 'update':
        return (<><path fill="currentColor" fillRule="evenodd" d="M2 12C2 17.5228 6.47715 22 12 22C17.5228 22 22 17.5228 22 12C22 6.47715 17.5228 2 12 2C6.47715 2 2 6.47715 2 12ZM15.5303 12.4697C15.8232 12.7626 15.8232 13.2374 15.5303 13.5303L12.5303 16.5303C12.2374 16.8232 11.7626 16.8232 11.4697 16.5303L8.46967 13.5303C8.17678 13.2374 8.17678 12.7626 8.46967 12.4697C8.76256 12.1768 9.23744 12.1768 9.53033 12.4697L11.25 14.1893V8C11.25 7.58579 11.5858 7.25 12 7.25C12.4142 7.25 12.75 7.58579 12.75 8V14.1893L14.4697 12.4697C14.7626 12.1768 15.2374 12.1768 15.5303 12.4697Z" clipRule="evenodd"/></>)
      // 设置: solar:settings-bold
      case 'settings':
        return (<><path fill="currentColor" fillRule="evenodd" d="M14.2788 2.15224C13.9085 2 13.439 2 12.5 2C11.561 2 11.0915 2 10.7212 2.15224C10.2274 2.35523 9.83509 2.74458 9.63056 3.23463C9.53719 3.45834 9.50065 3.7185 9.48635 4.09799C9.46534 4.65568 9.17716 5.17189 8.69017 5.45093C8.20318 5.72996 7.60864 5.71954 7.11149 5.45876C6.77318 5.2813 6.52789 5.18262 6.28599 5.15102C5.75609 5.08178 5.22018 5.22429 4.79616 5.5472C4.47814 5.78938 4.24339 6.1929 3.7739 6.99993C3.30441 7.80697 3.06967 8.21048 3.01735 8.60491C2.94758 9.1308 3.09118 9.66266 3.41655 10.0835C3.56506 10.2756 3.77377 10.437 4.0977 10.639C4.57391 10.936 4.88032 11.4419 4.88029 12C4.88026 12.5581 4.57386 13.0639 4.0977 13.3608C3.77372 13.5629 3.56497 13.7244 3.41645 13.9165C3.09108 14.3373 2.94749 14.8691 3.01725 15.395C3.06957 15.7894 3.30432 16.193 3.7738 17C4.24329 17.807 4.47804 18.2106 4.79606 18.4527C5.22008 18.7756 5.75599 18.9181 6.28589 18.8489C6.52778 18.8173 6.77305 18.7186 7.11133 18.5412C7.60852 18.2804 8.2031 18.27 8.69012 18.549C9.17714 18.8281 9.46533 19.3443 9.48635 19.9021C9.50065 20.2815 9.53719 20.5417 9.63056 20.7654C9.83509 21.2554 10.2274 21.6448 10.7212 21.8478C11.0915 22 11.561 22 12.5 22C13.439 22 13.9085 22 14.2788 21.8478C14.7726 21.6448 15.1649 21.2554 15.3694 20.7654C15.4628 20.5417 15.4994 20.2815 15.5137 19.902C15.5347 19.3443 15.8228 18.8281 16.3098 18.549C16.7968 18.2699 17.3914 18.2804 17.8886 18.5412C18.2269 18.7186 18.4721 18.8172 18.714 18.8488C19.2439 18.9181 19.7798 18.7756 20.2038 18.4527C20.5219 18.2105 20.7566 17.807 21.2261 16.9999C21.6956 16.1929 21.9303 15.7894 21.9827 15.395C22.0524 14.8691 21.9088 14.3372 21.5835 13.9164C21.4349 13.7243 21.2262 13.5628 20.9022 13.3608C20.4261 13.0639 20.1197 12.558 20.1197 11.9999C20.1197 11.4418 20.4261 10.9361 20.9022 10.6392C21.2263 10.4371 21.435 10.2757 21.5836 10.0835C21.9089 9.66273 22.0525 9.13087 21.9828 8.60497C21.9304 8.21055 21.6957 7.80703 21.2262 7C20.7567 6.19297 20.522 5.78945 20.2039 5.54727C19.7799 5.22436 19.244 5.08185 18.7141 5.15109C18.4722 5.18269 18.2269 5.28136 17.8887 5.4588C17.3915 5.71959 16.7969 5.73002 16.3099 5.45096C15.8229 5.17191 15.5347 4.65566 15.5136 4.09794C15.4993 3.71848 15.4628 3.45833 15.3694 3.23463C15.1649 2.74458 14.7726 2.35523 14.2788 2.15224ZM12.5 15C14.1695 15 15.5228 13.6569 15.5228 12C15.5228 10.3431 14.1695 9 12.5 9C10.8305 9 9.47716 10.3431 9.47716 12C9.47716 13.6569 10.8305 15 12.5 15Z" clipRule="evenodd"/></>)
      default:
        return null
    }
  }
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" aria-hidden="true">
      {renderBody()}
    </svg>
  )
}
