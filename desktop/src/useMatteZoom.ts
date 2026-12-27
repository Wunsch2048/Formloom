import { useEffect, useRef, useState } from 'react'

const fitted = { scale: 1, x: 0, y: 0 }
const clampOffset = (offset: number, scale: number) => Math.min(0, Math.max(1 - scale, offset))

export function useMatteZoom(
  enabled: boolean,
  source: string,
  freeLeftPan = false,
  options?: { allowInModal?: boolean },
) {
  const allowInModal = options?.allowInModal === true
  const frame = useRef<HTMLDivElement>(null)
  const [view, setView] = useState(fitted)
  const [panning, setPanning] = useState(false)
  const [spaceDown, setSpaceDown] = useState(false)
  const spaceRef = useRef(false)
  const scaleRef = useRef(1)
  scaleRef.current = view.scale
  const pan = useRef<{ pointer: number; x: number; y: number; rect: DOMRect | null } | null>(null)
  const panRaf = useRef(0)
  const pendingPan = useRef<{ x: number; y: number } | null>(null)
  const cancelPanRaf = () => {
    if (panRaf.current) {
      cancelAnimationFrame(panRaf.current)
      panRaf.current = 0
    }
    pendingPan.current = null
  }
  const flushPanPoint = (pt: { x: number; y: number }) => {
    const drag = pan.current
    if (!drag) return
    const r = drag.rect
    if (!r || !r.width || !r.height) return
    const dx = (pt.x - drag.x) / r.width
    const dy = (pt.y - drag.y) / r.height
    drag.x = pt.x
    drag.y = pt.y
    if (dx === 0 && dy === 0) return
    setView(old => ({
      scale: old.scale,
      x: clampOffset(old.x + dx * old.scale, old.scale),
      y: clampOffset(old.y + dy * old.scale, old.scale),
    }))
  }
  const reset = () => { cancelPanRaf(); pan.current = null; setPanning(false); setView(fitted) }
  useEffect(reset, [source, enabled])
  useEffect(() => cancelPanRaf, [])

  useEffect(() => {
    if (!enabled) return
    const isEditable = (target: EventTarget | null) => {
      const el = target as HTMLElement | null
      if (!el) return false
      const tag = el.tagName
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable
    }
    const onDown = (e: KeyboardEvent) => {
      if (e.code !== 'Space') return
      if (isEditable(e.target)) return
      if (!allowInModal && document.querySelector('dialog[open], [aria-modal="true"]')) return
      if (scaleRef.current > 1) e.preventDefault()
      if (e.repeat) return
      spaceRef.current = true
      setSpaceDown(true)
    }
    const onUp = (e: KeyboardEvent) => {
      if (e.code !== 'Space') return
      if (spaceRef.current && scaleRef.current > 1 && !isEditable(e.target)) {
        e.preventDefault()
      }
      spaceRef.current = false
      setSpaceDown(false)
    }
    const onBlur = () => {
      spaceRef.current = false
      setSpaceDown(false)
    }
    window.addEventListener('keydown', onDown)
    window.addEventListener('keyup', onUp)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onDown)
      window.removeEventListener('keyup', onUp)
      window.removeEventListener('blur', onBlur)
      spaceRef.current = false
      setSpaceDown(false)
    }
  }, [enabled, allowInModal])

  useEffect(() => {
    const host = frame.current
    if (!enabled || !host) return
    function wheel(e: WheelEvent) {
      const photo = host?.querySelector<HTMLImageElement>('img[data-current="true"]')
      if (!photo || !e.deltaY || e.buttons) return
      e.preventDefault()
      const r = photo.getBoundingClientRect()
      if (!r.width || !r.height) return
      const u = Math.min(1, Math.max(0, (e.clientX-r.left)/r.width))
      const v = Math.min(1, Math.max(0, (e.clientY-r.top)/r.height))
      setView(old => {
        const scale = Math.min(12, Math.max(1, old.scale * (e.deltaY < 0 ? 1.25 : 0.8)))
        return {scale, x:clampOffset(old.x+(old.scale-scale)*u, scale),
          y:clampOffset(old.y+(old.scale-scale)*v, scale)}
      })
    }
    host.addEventListener('wheel', wheel, {passive:false})
    return () => host.removeEventListener('wheel',wheel)
  }, [enabled])

  function startPan(e: React.PointerEvent<SVGSVGElement>) {
    const allowPan =
      e.button === 1 ||
      e.button === 2 ||
      ((e.altKey || spaceRef.current || freeLeftPan) && e.button === 0)
    if (!enabled || view.scale === 1 || !allowPan) return false
    e.preventDefault()
    cancelPanRaf()
    const rect = e.currentTarget.getBoundingClientRect()
    pan.current = { pointer: e.pointerId, x: e.clientX, y: e.clientY, rect }
    setPanning(true)
    try { e.currentTarget.setPointerCapture(e.pointerId) } catch { /* ignore */ }
    return true
  }
  function movePan(e: React.PointerEvent) {
    const drag = pan.current
    if (!drag || drag.pointer !== e.pointerId) return false
    pendingPan.current = { x: e.clientX, y: e.clientY }
    if (!panRaf.current) {
      panRaf.current = requestAnimationFrame(() => {
        panRaf.current = 0
        const next = pendingPan.current
        pendingPan.current = null
        if (next) flushPanPoint(next)
      })
    }
    return true
  }
  function endPan(e: React.PointerEvent) {
    if (pan.current?.pointer === e.pointerId) {
      const next = pendingPan.current
      cancelPanRaf()
      if (next) flushPanPoint(next)
      pan.current = null
      setPanning(false)
    }
  }
  return {frame, reset, startPan, movePan, endPan, panning, spaceDown, percent:Math.round(view.scale*100),
    style:enabled ? {transformOrigin:'0 0', transform:
      'translate('+view.x*100+'%,'+view.y*100+'%) scale('+view.scale+')'} : undefined}
}
