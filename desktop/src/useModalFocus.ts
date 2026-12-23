import { useLayoutEffect, useRef, type RefObject } from 'react'

const openDialogs: HTMLElement[] = []
const focusTarget = 'button, input:not([type=hidden]), select, textarea, a[href], [tabindex], [contenteditable=true]'

function isAvailable(element: HTMLElement) {
  return !element.matches(':disabled, [aria-disabled=true]') &&
    !element.closest('[inert], [hidden], [aria-hidden=true]') &&
    element.getClientRects().length > 0 && getComputedStyle(element).visibility === 'visible'
}

export function useModalFocus(ref: RefObject<HTMLElement | null>, open: boolean, onClose: () => void) {
  const close = useRef(onClose)
  useLayoutEffect(() => { close.current = onClose }, [onClose])

  useLayoutEffect(() => {
    const dialog = ref.current
    if (!open || !dialog) return
    const returnTo = document.activeElement instanceof HTMLElement ? document.activeElement : null
    window.dispatchEvent(new CustomEvent('formloom:clear-tooltip'))
    const addedTabIndex = !dialog.hasAttribute('tabindex')
    if (addedTabIndex) dialog.tabIndex = -1
    openDialogs.push(dialog)

    const isTop = () => openDialogs.at(-1) === dialog
    const targets = () => Array.from(dialog.querySelectorAll<HTMLElement>(focusTarget))
      .filter(element => element.tabIndex >= 0 && isAvailable(element))
    const focusFirst = () => {
      const preferred = dialog.querySelector<HTMLElement>('[data-modal-initial-focus], [autofocus]')
      const target = preferred && isAvailable(preferred) ? preferred : targets()[0] ?? dialog
      target.focus({ preventScroll: true })
    }
    const start = requestAnimationFrame(() => {
      if (isTop() && (dialog.querySelector('[data-modal-initial-focus]') ||
          !dialog.contains(document.activeElement) || document.activeElement === dialog)) focusFirst()
    })
    const keepFocus = (event: FocusEvent) => {
      if (isTop() && !dialog.contains(event.target as Node)) focusFirst()
    }
    const keydown = (event: KeyboardEvent) => {
      if (!isTop() || event.isComposing) return
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopImmediatePropagation()
        close.current()
      }
      if (event.key === 'Tab') {
        const items = targets()
        const current = items.indexOf(document.activeElement as HTMLElement)
        if (current < 0 || (event.shiftKey ? current === 0 : current === items.length - 1)) {
          event.preventDefault()
          const target = (event.shiftKey ? items.at(-1) : items[0]) ?? dialog
          target.focus({ preventScroll: true })
        }
      }
    }
    document.addEventListener('keydown', keydown, true)
    document.addEventListener('focusin', keepFocus)

    return () => {
      cancelAnimationFrame(start)
      document.removeEventListener('keydown', keydown, true)
      document.removeEventListener('focusin', keepFocus)
      const top = isTop()
      const index = openDialogs.lastIndexOf(dialog)
      if (index >= 0) openDialogs.splice(index, 1)
      if (addedTabIndex) dialog.removeAttribute('tabindex')
      if (top && returnTo) queueMicrotask(() => {
        window.dispatchEvent(new CustomEvent('formloom:clear-tooltip'))
        const current = openDialogs.at(-1)
        if (returnTo.isConnected && isAvailable(returnTo) && (!current || current.contains(returnTo))) {
          returnTo.focus({ preventScroll: true })
        }
      })
    }
  }, [open, ref])
}
