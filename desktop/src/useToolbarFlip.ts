import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'

interface FlipRect {
  left: number
  top: number
  width: number
}

const DURATION_MS = 230
const EASING = 'cubic-bezier(0.22, 1, 0.36, 1)'

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/**
 * Smooth toolbar layout FLIP + non-wrapping search bar glide.
 *
 * - Tag the flex-growing search wrapper with `data-tb-flip="search"` (and optional
 *   clear button with `data-tb-search-clear="1"`).
 * - Tag sibling controls / pin zones with unique `data-tb-flip="<id>"` keys.
 * - While siblings glide via GPU `translateX`, the `<input>` inside the search wrapper
 *   animates its real border-box width from `prev.width` to `next.width` while its
 *   outer flex item stays at the final width — zero risk of triggering line wrap and
 *   zero border-radius distortion.
 */
export function useToolbarFlip(
  containerRef: RefObject<HTMLElement | null>,
  deps: readonly unknown[],
): void {
  const prevWidthRef = useRef<number | null>(null)
  const prevRectsRef = useRef<Map<string, FlipRect>>(new Map())
  const activeCleanupRef = useRef<(() => void)[]>([])

  const cancelActive = () => {
    const cleanups = activeCleanupRef.current
    if (cleanups.length === 0) return
    activeCleanupRef.current = []
    for (const fn of cleanups) {
      try {
        fn()
      } catch {
        // ignore animation cleanup errors
      }
    }
  }

  useEffect(() => () => cancelActive(), [])

  useLayoutEffect(() => {
    const container = containerRef.current
    cancelActive()
    if (!container) {
      prevWidthRef.current = null
      prevRectsRef.current = new Map()
      return
    }

    const cw = container.clientWidth
    const nodes = Array.from(container.querySelectorAll<HTMLElement>('[data-tb-flip]'))
    const nextRects = new Map<string, FlipRect>()
    for (const el of nodes) {
      const key = el.getAttribute('data-tb-flip')
      if (!key) continue
      const r = el.getBoundingClientRect()
      if (r.width <= 0 && r.height <= 0) continue
      nextRects.set(key, { left: r.left, top: r.top, width: r.width })
    }

    const prevCw = prevWidthRef.current
    const prevRects = prevRectsRef.current
    prevWidthRef.current = cw
    prevRectsRef.current = nextRects

    // Skip animation on initial mount, container resize (window drag), or reduced motion
    if (
      prevCw === null ||
      Math.abs(cw - prevCw) > 1.5 ||
      prevRects.size === 0 ||
      prefersReducedMotion()
    ) {
      return
    }

    const cleanups: (() => void)[] = []

    for (const el of nodes) {
      const key = el.getAttribute('data-tb-flip')
      if (!key) continue
      const next = nextRects.get(key)
      if (!next) continue
      const prev = prevRects.get(key)

      if (key === 'search') {
        if (!prev) continue
        // Skip if search wrapped onto a different row
        if (Math.abs(prev.top - next.top) >= 6) continue
        const dw = prev.width - next.width
        const dx = prev.left - next.left
        const hasWidthChange = Math.abs(dw) >= 2
        const hasMove = Math.abs(dx) >= 1.5
        if (!hasWidthChange && !hasMove) continue

        const input = el.querySelector<HTMLInputElement>('input')
        const canAnimateInput = hasWidthChange && Boolean(input && typeof input.animate === 'function')
        const canAnimateMove = hasMove && typeof el.animate === 'function'
        if (!canAnimateInput && !canAnimateMove) continue

        const prevWrapOverflow = el.style.overflow
        const prevInputFlex = input?.style.flex ?? ''
        const prevInputMinWidth = input?.style.minWidth ?? ''

        let inputAnim: Animation | null = null
        let clearAnim: Animation | null = null
        if (canAnimateInput && input) {
          el.style.overflow = 'visible'
          input.style.flex = 'none'
          input.style.minWidth = '0px'

          inputAnim = input.animate(
            [{ width: `${prev.width}px` }, { width: `${next.width}px` }],
            { duration: DURATION_MS, easing: EASING },
          )

          const clearBtn = el.querySelector<HTMLElement>('[data-tb-search-clear]')
          clearAnim =
            clearBtn && typeof clearBtn.animate === 'function'
              ? clearBtn.animate(
                  [{ transform: `translateX(${dw}px)` }, { transform: 'translateX(0px)' }],
                  { duration: DURATION_MS, easing: EASING },
                )
              : null
        }

        const moveAnim = canAnimateMove
          ? el.animate(
              [{ transform: `translateX(${dx}px)` }, { transform: 'translateX(0px)' }],
              { duration: DURATION_MS, easing: EASING },
            )
          : null

        let cleaned = false
        const cleanup = () => {
          if (cleaned) return
          cleaned = true
          try { inputAnim?.cancel() } catch {}
          try { clearAnim?.cancel() } catch {}
          try { moveAnim?.cancel() } catch {}
          if (canAnimateInput && input) {
            el.style.overflow = prevWrapOverflow
            input.style.flex = prevInputFlex
            input.style.minWidth = prevInputMinWidth
          }
        }
        let remaining = (inputAnim ? 1 : 0) + (moveAnim ? 1 : 0)
        const onFinish = () => {
          if (--remaining <= 0) cleanup()
        }
        if (inputAnim) {
          inputAnim.onfinish = onFinish
          inputAnim.oncancel = cleanup
        }
        if (moveAnim) {
          moveAnim.onfinish = onFinish
          moveAnim.oncancel = cleanup
        }
        cleanups.push(cleanup)
        continue
      }

      if (typeof el.animate !== 'function') continue

      if (!prev) {
        // Newly mounted toolbar control / pin zone: crisp gentle scale+fade in
        const appearAnim = el.animate(
          [
            { opacity: 0, transform: 'scale(0.9)' },
            { opacity: 1, transform: 'scale(1)' },
          ],
          { duration: 190, easing: EASING },
        )
        const cleanup = () => {
          try { appearAnim.cancel() } catch {}
        }
        appearAnim.onfinish = cleanup
        appearAnim.oncancel = cleanup
        cleanups.push(cleanup)
        continue
      }

      // Skip horizontal FLIP when element wrapped across rows
      if (Math.abs(prev.top - next.top) >= 6) continue
      const dx = prev.left - next.left
      if (Math.abs(dx) < 1.5) continue

      const moveAnim = el.animate(
        [{ transform: `translateX(${dx}px)` }, { transform: 'translateX(0px)' }],
        { duration: DURATION_MS, easing: EASING },
      )
      const cleanup = () => {
        try { moveAnim.cancel() } catch {}
      }
      moveAnim.onfinish = cleanup
      moveAnim.oncancel = cleanup
      cleanups.push(cleanup)
    }

    activeCleanupRef.current = cleanups
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)
}
