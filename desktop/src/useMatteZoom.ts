import { useEffect, useRef, useState } from 'react'

const fitted = { scale: 1, x: 0, y: 0 }
const clampOffset = (offset: number, scale: number) => Math.min(0, Math.max(1 - scale, offset))

export function useMatteZoom(enabled: boolean, source: string, freeLeftPan = false) {
  const frame = useRef<HTMLDivElement>(null)
  const [view, setView] = useState(fitted)
  const [panning, setPanning] = useState(false)
  const [spaceDown, setSpaceDown] = useState(false)
  const spaceRef = useRef(false)
  const pan = useRef<{ pointer: number; x: number; y: number } | null>(null)
  const reset = () => { pan.current = null; setPanning(false); setView(fitted) }
  useEffect(reset, [source, enabled])

  useEffect(() => {
    if (!enabled) return
    const onDown = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || e.repeat) return
      const tag = (e.target as HTMLElement | null)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || (e.target as HTMLElement | null)?.isContentEditable) return
      spaceRef.current = true
      setSpaceDown(true)
    }
    const onUp = (e: KeyboardEvent) => {
      if (e.code !== 'Space') return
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
  }, [enabled])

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
    pan.current = {pointer:e.pointerId, x:e.clientX, y:e.clientY}
    setPanning(true)
    try { e.currentTarget.setPointerCapture(e.pointerId) } catch { /* ignore */ }
    return true
  }
  function movePan(e: React.PointerEvent) {
    const drag = pan.current
    if (!drag || drag.pointer !== e.pointerId) return false
    const r = e.currentTarget.getBoundingClientRect()
    const dx = (e.clientX-drag.x)/r.width, dy = (e.clientY-drag.y)/r.height
    drag.x = e.clientX
    drag.y = e.clientY
    setView(old => ({scale:old.scale, x:clampOffset(old.x+dx*old.scale,old.scale),
      y:clampOffset(old.y+dy*old.scale,old.scale)}))
    return true
  }
  function endPan(e: React.PointerEvent) {
    if (pan.current?.pointer === e.pointerId) {
      pan.current = null
      setPanning(false)
    }
  }
  return {frame, reset, startPan, movePan, endPan, panning, spaceDown, percent:Math.round(view.scale*100),
    style:enabled ? {transformOrigin:'0 0', transform:
      'translate('+view.x*100+'%,'+view.y*100+'%) scale('+view.scale+')'} : undefined}
}
