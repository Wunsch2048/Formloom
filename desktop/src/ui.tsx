import { Fragment, useLayoutEffect, useRef, type ReactNode } from 'react'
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
export function RailGlyph({ id, size = 19 }: { id: Page; size?: number }) {
  const paths: Record<string, string> = {
    // 选车排雷: 车身轮廓 + 双轮
    '01': 'M3.2 14.2 5.3 8.8A2.2 2.2 0 0 1 7.3 7.5h9.4a2.2 2.2 0 0 1 2 1.3l2.1 5.4M3 14.2h18v3.1a1.2 1.2 0 0 1-1.2 1.2h-1.2a1.9 1.9 0 0 1-3.8 0H9.2a1.9 1.9 0 0 1-3.8 0H4.2A1.2 1.2 0 0 1 3 17.3v-3.1Zm3.3 1.4h1.4m8.6 0h1.4',
    // 抠图配色: 裁剪剪刀
    '02': 'M6.2 7.5a2.3 2.3 0 1 0 0 .01Zm0 9a2.3 2.3 0 1 0 0 .01ZM8.3 8.9 19.2 16.5M8.3 15.1 19.2 7.5',
    // 立绘生图: AI 星芒生成
    '03': 'M11.2 3.2 13 8.4l5.2 1.8L13 12l-1.8 5.2L9.4 12 4.2 10.2 9.4 8.4 11.2 3.2Zm6.6 11.6.9 2.5 2.5.9-2.5.9-.9 2.5-.9-2.5-2.5-.9 2.5-.9.9-2.5Z',
    // 车标字标: 盾牌车标徽章 + 中心折徽
    '04': 'M12 3.2 19 6.2v5.3c0 4.5-3 7.8-7 9.3-4-1.5-7-4.8-7-9.3V6.2l7-3Zm-2.5 9.6 2.5-4.3 2.5 4.3m-4-1.3h3',
    // 导入游戏: 托盘向下导入箭头
    '05': 'M12 4.2v11m0 0-3.8-3.8M12 15.2l3.8-3.8M4.5 14.8v3.4a1.8 1.8 0 0 0 1.8 1.8h11.4a1.8 1.8 0 0 0 1.8-1.8v-3.4',
    // 贴图库: 相册/图片卡片
    library: 'M4.5 5.2h15a1.5 1.5 0 0 1 1.5 1.5v10.6a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.3V6.7a1.5 1.5 0 0 1 1.5-1.5Zm.8 12.1 4.6-4.7 3.1 3.1 2.4-2.4 3.3 4M8.8 9.7a1 1 0 1 0 0 .01Z',
    // 贴图编辑器: 铅笔 + 画布底线
    '06': 'm4.2 16.5 9.8-9.8 3.3 3.3-9.8 9.8H4.2v-3.3Zm11.3-11.3 1.4-1.4a1.7 1.7 0 0 1 2.4 0l.9.9a1.7 1.7 0 0 1 0 2.4l-1.4 1.4M13.5 19.8h6.5',
    // 涂装库: 车库展厅叠层卡片
    liveries: 'M3.5 9.5 12 4.5l8.5 5v9.2a1.3 1.3 0 0 1-1.3 1.3H4.8a1.3 1.3 0 0 1-1.3-1.3V9.5Zm3 5.5h11m-9.5-2.8 1.4-2.4h5.2l1.4 2.4M7.2 17.5h1.8m6 0h1.8',
    // 涂装编辑器: 3D 立方体车身喷绘
    livery3d: 'M12 3.2 19.6 7.6v8.8L12 20.8l-7.6-4.4V7.6L12 3.2Zm0 0v8.8m0 0 7.6-4.4M12 12 4.4 7.6M12 12v8.8',
  }
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={paths[id] || paths['01']} />
    </svg>
  )
}
