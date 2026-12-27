import { useEffect, useState } from 'react'

/**
 * Keeps a modal backdrop/card mounted briefly on close so its CSS exit
 * animation can finish cleanly before React unmounts the portal.
 * Mirrors the `data-open` -> `data-closed` lifecycle without external motion deps.
 */
export function useModalPresence(open: boolean, exitMs = 145): { mounted: boolean; closing: boolean } {
  const [mounted, setMounted] = useState(open)
  const [closing, setClosing] = useState(false)

  useEffect(() => {
    if (open) {
      setMounted(true)
      setClosing(false)
      return
    }
    if (!mounted) return
    const reduced =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    if (reduced || exitMs <= 0) {
      setClosing(false)
      setMounted(false)
      return
    }
    setClosing(true)
    const timer = window.setTimeout(() => {
      setClosing(false)
      setMounted(false)
    }, exitMs)
    return () => window.clearTimeout(timer)
  }, [open, mounted, exitMs])

  return { mounted, closing }
}
