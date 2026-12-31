import { useEffect, useState } from 'react'

/**
 * Keeps a modal backdrop/card mounted briefly on close so its CSS exit
 * animation can finish cleanly before React unmounts the portal.
 * Mirrors the `data-open` -> `data-closed` lifecycle without external motion deps.
 */
export function useModalPresence(open: boolean, exitMs = 145): { mounted: boolean; closing: boolean } {
  const [kept, setKept] = useState(open)

  useEffect(() => {
    if (open) {
      setKept(true)
      return
    }
    if (!kept) return
    const reduced =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    if (reduced || exitMs <= 0) {
      setKept(false)
      return
    }
    const timer = window.setTimeout(() => {
      setKept(false)
    }, exitMs)
    return () => window.clearTimeout(timer)
  }, [open, kept, exitMs])

  return { mounted: open || kept, closing: !open && kept }
}
