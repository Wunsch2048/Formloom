import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { KeyboardEvent, MouseEvent, PointerEvent } from 'react'
import { api } from './api'
import { useArtImage } from './artTools'
import type { Data } from './types'
import { Seg } from './ui'
import { Info } from './controls'
import { RollingNumber, LoadingIndicator } from './motion/MicroPrimitives'
import { useMatteZoom } from './useMatteZoom'
import { useModalFocus } from './useModalFocus'
import './photoExtract.css'

type XY = [number, number]
type Box = [number, number, number, number]
type Tool = 'box' | 'foreground' | 'background' | 'quad'
type Point = { x: number; y: number; label: 'foreground' | 'background' }
type BoxHandle = 'move' | 'n' | 's' | 'w' | 'e' | 'nw' | 'ne' | 'sw' | 'se'
type DragOp =
  | { kind: 'new_box'; pointerId: number; start: XY; startClient: XY; moved: boolean }
  | { kind: 'box_edit'; pointerId: number; handle: BoxHandle; start: XY; origin: Box }
  | { kind: 'point'; pointerId: number; index: number; origin: XY }
  | { kind: 'quad'; pointerId: number; index: number; origin: XY }
type HoverItem =
  | { kind: 'point'; index: number }
  | { kind: 'quad'; index: number }
  | { kind: 'handle'; handle: BoxHandle }
  | null

const MAX_POINTS_PER_LABEL = 16

function clamp(v: number, lo: number, hi: number) {
  return Math.min(hi, Math.max(lo, v))
}

export function PhotoExtract({ input, cancel, keepOriginal, commit }: {
  input: Data
  cancel: () => void
  keepOriginal: () => void
  commit: (asset: string) => Promise<void>
}) {
  const [box, setBox] = useState<Box | null>(null)
  const [draftNewBox, setDraftNewBox] = useState<Box | null>(null)
  const [points, setPoints] = useState<Point[]>([])
  const [quad, setQuad] = useState<XY[]>([])
  const [tool, setTool] = useState<Tool>('box')
  const [result, setResult] = useState<Data | null>(null)
  const [working, setWorking] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [applying, setApplying] = useState(false)
  const [error, setError] = useState('')
  const [hover, setHover] = useState<HoverItem>(null)
  const [svgBaseW, setSvgBaseW] = useState(420)
  const version = useRef(0)
  const mounted = useRef(true)
  const session = useRef<Promise<string> | null>(null)
  const timer = useRef<number | null>(null)
  const drag = useRef<DragOp | null>(null)
  const rightPanOrigin = useRef<XY | null>(null)
  const rightPanMoved = useRef(false)
  const svgRef = useRef<SVGSVGElement>(null)
  const [w, h] = input.photo.oriented_size
  const dialog = useRef<HTMLElement>(null)
  const [cursor, setCursor] = useState<XY>(() => [Math.floor(w / 2), Math.floor(h / 2)])
  const [anchor, setAnchor] = useState<XY | null>(null)
  const [keyboard, setKeyboard] = useState(false)
  useModalFocus(dialog, true, () => { if (!applying) dismiss(cancel) })
  const asset = input.photo.source_asset_id as string
  const original = useArtImage(input.photo.image_url)
  const preview = useArtImage(result?.preview_url, undefined, result?.preview_sha256, false, true)
  const zoom = useMatteZoom(Boolean(original), asset, false, { allowInModal: true })

  useEffect(() => {
    const el = svgRef.current
    if (!el || !original) return
    const measure = () => {
      const bw = el.clientWidth
      if (bw > 0) setSvgBaseW(bw)
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [original])

  const closeSession = useCallback(() => {
    const current = session.current
    session.current = null
    version.current += 1
    if (timer.current !== null) window.clearTimeout(timer.current)
    if (current) void current.then(key => api('/module-c/extract-sessions/' + key + '/close', {})).catch(() => {})
  }, [])
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      closeSession()
    }
  }, [closeSession])
  function dismiss(action: () => void) {
    mounted.current = false
    closeSession()
    action()
  }
  function invalidate() {
    version.current += 1
    if (timer.current !== null) window.clearTimeout(timer.current)
    setResult(null)
    setWorking(false)
    setError('')
  }
  function mark(event: PointerEvent<SVGElement> | MouseEvent<SVGElement>): XY {
    const bounds = svgRef.current!.getBoundingClientRect()
    return [
      Math.min(w - 1, Math.max(0, Math.round((event.clientX - bounds.x) * w / bounds.width))),
      Math.min(h - 1, Math.max(0, Math.round((event.clientY - bounds.y) * h / bounds.height))),
    ]
  }
  function insideBox(b: Box, x: number, y: number) {
    return x >= b[0] && x < b[2] && y >= b[1] && y < b[3]
  }
  function clampPointsToBox(nextBox: Box) {
    setPoints(old => old.filter(p => insideBox(nextBox, p.x, p.y)))
    setQuad(old => old.map(([qx, qy]): XY => [
      clamp(qx, nextBox[0], nextBox[2] - 1),
      clamp(qy, nextBox[1], nextBox[3] - 1),
    ]))
  }
  function putPoint(x: number, y: number) {
    if (tool === 'box') return
    if (!box || !insideBox(box, x, y)) {
      setError('请先在原图框选，再在框内标点。')
      return
    }
    invalidate()
    if (tool === 'quad') setQuad(old => old.length === 4 ? [[x, y]] : [...old, [x, y]])
    else setPoints(old => {
      const rest = old.filter(p => p.label !== tool && (p.x !== x || p.y !== y))
      const prior = old.filter(p => p.label === tool && (p.x !== x || p.y !== y)).slice(-(MAX_POINTS_PER_LABEL - 1))
      return [...rest, ...prior, { x, y, label: tool }]
    })
  }
  function between([a, b]: XY, [x, y]: XY): Box {
    return [Math.min(a, x), Math.min(b, y), Math.max(a, x) + 1, Math.max(b, y) + 1]
  }
  function applyBoxEdit(handle: BoxHandle, origin: Box, start: XY, cur: XY): Box {
    const [ox0, oy0, ox1, oy1] = origin
    if (handle === 'move') {
      const bw = ox1 - ox0
      const bh = oy1 - oy0
      const nx0 = clamp(ox0 + (cur[0] - start[0]), 0, w - bw)
      const ny0 = clamp(oy0 + (cur[1] - start[1]), 0, h - bh)
      return [nx0, ny0, nx0 + bw, ny0 + bh]
    }
    let x0 = ox0
    let y0 = oy0
    let x1 = ox1 - 1
    let y1 = oy1 - 1
    if (handle.includes('w')) x0 = cur[0]
    if (handle.includes('e')) x1 = cur[0]
    if (handle.includes('n')) y0 = cur[1]
    if (handle.includes('s')) y1 = cur[1]
    let [bx0, by0, bx1, by1] = between([x0, y0], [x1, y1])
    const minW = Math.min(8, w)
    const minH = Math.min(8, h)
    if (bx1 - bx0 < minW) {
      if (handle.includes('w') && !handle.includes('e')) bx0 = Math.max(0, bx1 - minW)
      else bx1 = Math.min(w, bx0 + minW)
      if (bx1 - bx0 < minW) bx0 = Math.max(0, bx1 - minW)
    }
    if (by1 - by0 < minH) {
      if (handle.includes('n') && !handle.includes('s')) by0 = Math.max(0, by1 - minH)
      else by1 = Math.min(h, by0 + minH)
      if (by1 - by0 < minH) by0 = Math.max(0, by1 - minH)
    }
    return [bx0, by0, bx1, by1]
  }
  function resetBox() {
    invalidate()
    setPoints([])
    setQuad([])
  }
  function startBoxHandle(event: PointerEvent<SVGElement>, handle: BoxHandle) {
    if (applying || event.button !== 0 || zoom.spaceDown || !box || drag.current) return
    event.stopPropagation()
    const at = mark(event)
    setKeyboard(false)
    setAnchor(null)
    setCursor(at)
    invalidate()
    drag.current = { kind: 'box_edit', pointerId: event.pointerId, handle, start: at, origin: box }
    setDragging(true)
    svgRef.current?.setPointerCapture(event.pointerId)
  }
  function startPointDrag(event: PointerEvent<SVGElement>, kind: 'point' | 'quad', index: number) {
    if (applying || event.button !== 0 || zoom.spaceDown || !box || drag.current) return
    event.stopPropagation()
    const origin: XY = kind === 'point' ? [points[index].x, points[index].y] : quad[index]
    setKeyboard(false)
    setAnchor(null)
    invalidate()
    drag.current = { kind, pointerId: event.pointerId, index, origin }
    setDragging(true)
    svgRef.current?.setPointerCapture(event.pointerId)
  }
  function removePointByContext(event: MouseEvent<SVGElement>, kind: 'point' | 'quad', index: number) {
    event.preventDefault()
    event.stopPropagation()
    if (applying || rightPanMoved.current) return
    invalidate()
    if (kind === 'point') setPoints(old => old.filter((_, i) => i !== index))
    else setQuad(old => old.filter((_, i) => i !== index))
    setHover(null)
  }
  function down(event: PointerEvent<SVGSVGElement>) {
    if (event.button === 2) {
      rightPanOrigin.current = [event.clientX, event.clientY]
      rightPanMoved.current = false
    }
    if (zoom.startPan(event)) return
    if (applying || event.button !== 0 || drag.current) return
    const at = mark(event)
    setKeyboard(false)
    setAnchor(null)
    setCursor(at)
    if (tool !== 'box') { putPoint(...at); return }
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = {
      kind: 'new_box',
      pointerId: event.pointerId,
      start: at,
      startClient: [event.clientX, event.clientY],
      moved: false,
    }
    setDragging(true)
  }
  function move(event: PointerEvent<SVGSVGElement>) {
    if (rightPanOrigin.current) {
      const dist = Math.hypot(event.clientX - rightPanOrigin.current[0], event.clientY - rightPanOrigin.current[1])
      if (dist >= 4) rightPanMoved.current = true
    }
    if (zoom.movePan(event)) return
    const op = drag.current
    if (!op || op.pointerId !== event.pointerId) return
    const at = mark(event)
    if (op.kind === 'new_box') {
      if (!op.moved) {
        const dist = Math.hypot(event.clientX - op.startClient[0], event.clientY - op.startClient[1])
        if (dist < 4) return
        op.moved = true
      }
      setDraftNewBox(between(op.start, at))
      return
    }
    if (op.kind === 'box_edit') {
      setBox(applyBoxEdit(op.handle, op.origin, op.start, at))
      return
    }
    if (!box) return
    const clamped: XY = [clamp(at[0], box[0], box[2] - 1), clamp(at[1], box[1], box[3] - 1)]
    if (op.kind === 'point') {
      setPoints(old => old.map((pt, i) => (i === op.index ? { ...pt, x: clamped[0], y: clamped[1] } : pt)))
    } else {
      setQuad(old => old.map((pt, i) => (i === op.index ? clamped : pt)))
    }
  }
  function endDrag(event: PointerEvent<SVGSVGElement>, cancelled = false) {
    zoom.endPan(event)
    if (cancelled || event.button === 2) {
      rightPanOrigin.current = null
      if (cancelled) rightPanMoved.current = false
    }
    const op = drag.current
    if (!op || op.pointerId !== event.pointerId) return
    drag.current = null
    setDragging(false)
    if (op.kind === 'new_box') {
      setDraftNewBox(null)
      if (!cancelled && op.moved) {
        const nextBox = between(op.start, mark(event))
        if (nextBox[2] - nextBox[0] >= 8 && nextBox[3] - nextBox[1] >= 8) {
          resetBox()
          setBox(nextBox)
        }
      }
      return
    }
    if (op.kind === 'box_edit') {
      if (cancelled) {
        setBox(op.origin)
      } else {
        const nextBox = applyBoxEdit(op.handle, op.origin, op.start, mark(event))
        setBox(nextBox)
        clampPointsToBox(nextBox)
      }
      return
    }
    if (cancelled) {
      if (op.kind === 'point') {
        setPoints(old => old.map((pt, i) => (i === op.index ? { ...pt, x: op.origin[0], y: op.origin[1] } : pt)))
      } else {
        setQuad(old => old.map((pt, i) => (i === op.index ? op.origin : pt)))
      }
    }
  }
  function keyMark(event: KeyboardEvent<SVGSVGElement>) {
    if (applying || drag.current || event.altKey || event.metaKey || event.ctrlKey) return
    if (event.key === ' ' && zoom.percent > 100) return
    const step = event.shiftKey ? 10 : 1
    const [x, y] = cursor
    let next: XY
    switch (event.key) {
      case 'ArrowLeft': next = [Math.max(0, x - step), y]; break
      case 'ArrowRight': next = [Math.min(w - 1, x + step), y]; break
      case 'ArrowUp': next = [x, Math.max(0, y - step)]; break
      case 'ArrowDown': next = [x, Math.min(h - 1, y + step)]; break
      case 'Home': next = [0, 0]; break
      case 'End': next = [w - 1, h - 1]; break
      case 'Enter':
      case ' ':
        event.preventDefault()
        if (event.repeat) return
        setKeyboard(true)
        if (tool !== 'box') putPoint(x, y)
        else if (anchor) { setBox(between(anchor, cursor)); setAnchor(null) }
        else { resetBox(); setBox(null); setAnchor(cursor) }
        return
      default: return
    }
    event.preventDefault()
    setKeyboard(true)
    setCursor(next)
  }
  const request = useCallback(async () => {
    if (!box || box[2] - box[0] < 8 || box[3] - box[1] < 8 || (quad.length !== 0 && quad.length !== 4)) return
    if (timer.current !== null) window.clearTimeout(timer.current)
    const ticket = ++version.current
    setWorking(true)
    setError('')
    setResult(null)
    try {
      const openSession = () => {
        const opening = api<{session: string}>('/module-c/extract-sessions', { asset_id: asset }).then(r => r.session)
        session.current = opening
        void opening.then(key => {
          if (!mounted.current || (ticket !== version.current && session.current !== opening)) {
            if (session.current === opening) session.current = null
            void api('/module-c/extract-sessions/' + key + '/close', {}).catch(() => {})
          }
        }).catch(() => {
          if (session.current === opening) session.current = null
        })
        return opening
      }
      let usedSession = session.current
      const runPreview = async () => {
        if (ticket !== version.current || !mounted.current) return null
        const currentSession = session.current || openSession()
        usedSession = currentSession
        const key = await currentSession
        if (ticket !== version.current || !mounted.current) {
          if (!mounted.current) {
            if (session.current === currentSession) session.current = null
            void api('/module-c/extract-sessions/' + key + '/close', {}).catch(() => {})
          }
          return null
        }
        return api('/module-c/extract-sessions/' + key + '/preview', {
          asset_id: asset, box, points, generation: ticket,
          ...(quad.length === 4 ? { quad } : {}),
        })
      }
      let data: Data | null
      try {
        data = await runPreview()
      } catch (err) {
        if (ticket !== version.current) return
        const status = (err as { status?: number })?.status
        if (status === 410 && session.current === usedSession) {
          session.current = null
          data = await runPreview()
        } else {
          throw err
        }
      }
      if (data && ticket === version.current && data.source_asset_id === asset) setResult(data)
    } catch (e) {
      if (ticket === version.current) setError(e instanceof Error ? e.message : String(e))
    } finally {
      if (ticket === version.current) setWorking(false)
    }
  }, [asset, box, points, quad])
  useEffect(() => {
    if (dragging || !box || box[2] - box[0] < 8 || box[3] - box[1] < 8 || (quad.length > 0 && quad.length < 4)) return
    timer.current = window.setTimeout(() => void request(), 320)
    return () => {
      if (timer.current !== null) window.clearTimeout(timer.current)
      timer.current = null
    }
  }, [box, dragging, quad.length, request])
  const hasVisibleForeground = typeof result?.visible_pixels === 'number'
    ? result.visible_pixels > 0
    : Boolean(result?.preview_url)
  const needsPointHint = Boolean(result && result.status === 'needs_points')
  const canConfirm = Boolean(
    !applying &&
    !working &&
    preview &&
    result &&
    result.source_asset_id === asset &&
    (result.status === 'preview' || (result.status === 'needs_points' && hasVisibleForeground)),
  )
  async function confirm() {
    if (!canConfirm || !result) return
    setApplying(true)
    try {
      const key = await session.current
      if (!key) throw Error('请重新提取预览')
      const adopted = await api<{asset_id: string}>('/module-c/extract-sessions/' + key + '/confirm', {
        generation: result.generation,
        sha256: result.preview_sha256,
      })
      session.current = null
      await commit(adopted.asset_id)
    } catch (e) {
      closeSession()
      setResult(null)
      setApplying(false)
      setError(e instanceof Error ? e.message : String(e))
    }
  }
  const tools: [Tool, string][] = [['box', '框选'], ['foreground', '前景点'], ['background', '背景点'], ['quad', '透视四点']]
  const shownBox = draftNewBox ?? (anchor ? between(anchor, cursor) : box)
  const scaleFactor = Math.max(1, zoom.percent / 100)
  const unitPerPx = w / Math.max(120, svgBaseW * scaleFactor)
  const handleR = 3.0 * unitPerPx
  const handleHitR = 8.5 * unitPerPx
  const edgeHit = 9.0 * unitPerPx
  const dotR = 3.4 * unitPerPx
  const dotHitR = 9.0 * unitPerPx
  const handleOpacity = dragging ? 0.16 : 0.88
  const canEditBox = Boolean(box && !draftNewBox && !anchor && !applying && !zoom.spaceDown)
  const keyHelp = '方向键移动，Shift 加速，Home / End 到图角；' +
    (tool === 'box' ? '按两次 Enter 定两个对角。' : '按 Enter 标点。')
  return createPortal(<div className="fl-photo-shade">
    <section ref={dialog} role="dialog" tabIndex={-1} aria-modal="true" aria-label="框选提标" className="panel fl-photo-dialog">
      <header className="fl-photo-head">
        <h2 className="fl-help-label">框选提标 <Info text="滚轮放大细节、空格/右键平移；拖出选框后可拉边角微调不丢标点，已有标点支持直接拖动微调或右键单删。" /></h2>
        <button type="button" className="btn-secondary" disabled={applying} onClick={() => dismiss(cancel)}>取消</button>
      </header>
      <div className="fl-photo-tools">
        <Seg value={tool} options={tools.map(([value, label]) => ({ value, label, disabled: applying }))}
          onChange={next => { setTool(next); setAnchor(null) }} label="提标标记工具" />
        <button type="button" className="btn-secondary" disabled={applying || (!points.length && !quad.length)} onClick={() => { invalidate(); setPoints([]); setQuad([]) }}>清除标点</button>
        {(tool === 'quad' || (quad.length > 0 && quad.length < 4)) && (
          <span className="fl-help-label">
            {quad.length}/4{tool !== 'quad' ? '（透视四点未标满）' : ''}{' '}
            <Info text="依次标记左上、右上、右下和左下；放错点可直接拖动微调或右键删除。" />
          </span>
        )}
      </div>
      <div className="fl-photo-panes">
        <div>
          <h3>原图</h3>
          <div className="fl-photo-frame" ref={zoom.frame}>
            {original && zoom.percent > 100 && (
              <button
                type="button"
                className="btn-secondary fl-photo-zoom-reset"
                aria-label="恢复适应画布"
                data-tooltip="滚轮以指针为中心缩放，空格/右键/中键平移；点击恢复全图"
                onClick={zoom.reset}
              >
                <RollingNumber value={zoom.percent} suffix="%" />
              </button>
            )}
            <div className="fl-photo-canvas" style={zoom.style}>
              {original && <img src={original} data-current="true" alt="提标原图" draggable={false} />}
              {original && <svg ref={svgRef} role="application" aria-label="原图选区画布" aria-describedby="fl-photo-key-help"
                  tabIndex={applying ? -1 : 0} viewBox={'0 0 ' + w + ' ' + h}
                  style={{ cursor: zoom.panning ? 'grabbing' : zoom.spaceDown && zoom.percent > 100 ? 'grab' : 'crosshair' }}
                  onFocus={e => setKeyboard(e.currentTarget.matches(':focus-visible'))}
                  onBlur={() => setKeyboard(false)} onKeyDown={keyMark}
                  onContextMenu={e => { if (zoom.percent > 100) e.preventDefault() }}
                  onPointerDown={down} onPointerMove={move}
                  onPointerUp={e => endDrag(e, false)}
                  onLostPointerCapture={e => endDrag(e, true)}
                  onPointerCancel={e => endDrag(e, true)}>
                {shownBox && (() => {
                  const [bx0, by0, bx1, by1] = shownBox
                  const bw = bx1 - bx0
                  const bh = by1 - by0
                  const corners: { h: BoxHandle; x: number; y: number; cur: string }[] = [
                    { h: 'nw', x: bx0, y: by0, cur: 'nwse-resize' },
                    { h: 'ne', x: bx1, y: by0, cur: 'nesw-resize' },
                    { h: 'sw', x: bx0, y: by1, cur: 'nesw-resize' },
                    { h: 'se', x: bx1, y: by1, cur: 'nwse-resize' },
                  ]
                  const edges: { h: BoxHandle; x1: number; y1: number; x2: number; y2: number; cur: string }[] = [
                    { h: 'n', x1: bx0, y1: by0, x2: bx1, y2: by0, cur: 'ns-resize' },
                    { h: 's', x1: bx0, y1: by1, x2: bx1, y2: by1, cur: 'ns-resize' },
                    { h: 'w', x1: bx0, y1: by0, x2: bx0, y2: by1, cur: 'ew-resize' },
                    { h: 'e', x1: bx1, y1: by0, x2: bx1, y2: by1, cur: 'ew-resize' },
                  ]
                  return (
                    <g>
                      <rect
                        x={bx0} y={by0} width={bw} height={bh}
                        fill={dragging ? '#73acff18' : '#73acff28'}
                        stroke="#56a2ff"
                        strokeOpacity={dragging ? 0.55 : 0.95}
                        strokeWidth="1.8"
                        vectorEffect="non-scaling-stroke"
                        style={{ cursor: canEditBox && tool === 'box' ? 'move' : undefined }}
                        pointerEvents={canEditBox && tool === 'box' ? 'fill' : 'none'}
                        onPointerDown={e => { if (canEditBox && tool === 'box') startBoxHandle(e, 'move') }}
                      />
                      {canEditBox && edges.map(ed => (
                        <line
                          key={ed.h}
                          x1={ed.x1} y1={ed.y1} x2={ed.x2} y2={ed.y2}
                          stroke="transparent"
                          strokeWidth={edgeHit}
                          pointerEvents="stroke"
                          style={{ cursor: ed.cur }}
                          onPointerEnter={() => setHover({ kind: 'handle', handle: ed.h })}
                          onPointerLeave={() => setHover(null)}
                          onPointerDown={e => startBoxHandle(e, ed.h)}
                        />
                      ))}
                      {canEditBox && corners.map(c => (
                        <g key={c.h}>
                          <circle
                            cx={c.x} cy={c.y} r={handleR}
                            className={'fl-photo-handle' + (hover?.kind === 'handle' && hover.handle === c.h ? ' is-hover' : '')}
                            style={{ opacity: handleOpacity }}
                            pointerEvents="none"
                          />
                          <circle
                            cx={c.x} cy={c.y} r={handleHitR}
                            fill="transparent"
                            style={{ cursor: c.cur }}
                            onPointerEnter={() => setHover({ kind: 'handle', handle: c.h })}
                            onPointerLeave={() => setHover(null)}
                            onPointerDown={e => startBoxHandle(e, c.h)}
                          />
                        </g>
                      ))}
                    </g>
                  )
                })()}
                {!!quad.length && <polyline points={(quad.length === 4 ? [...quad, quad[0]] : quad).map(p => p.join(',')).join(' ')}
                  fill="none" stroke="#ffd26b" strokeOpacity={dragging ? 0.55 : 0.95} strokeWidth="1.8" vectorEffect="non-scaling-stroke" pointerEvents="none" />}
                {points.map((pt, i) => {
                  const isHov = hover?.kind === 'point' && hover.index === i
                  const fill = pt.label === 'foreground' ? '#5df29e' : '#f6728a'
                  return (
                    <g key={'p' + i}>
                      {isHov && (
                        <circle
                          cx={pt.x} cy={pt.y} r={dotR * 1.85}
                          fill="none" stroke={fill} strokeWidth="1.4" strokeOpacity={0.85}
                          vectorEffect="non-scaling-stroke" pointerEvents="none"
                        />
                      )}
                      <circle
                        cx={pt.x} cy={pt.y} r={dotR}
                        fill={fill} stroke="#1d222e" strokeWidth="1.4"
                        vectorEffect="non-scaling-stroke"
                        style={{ opacity: dragging ? 0.35 : 0.95 }}
                        pointerEvents="none"
                      />
                      <circle
                        cx={pt.x} cy={pt.y} r={dotHitR}
                        fill="transparent"
                        style={{ cursor: zoom.spaceDown ? 'grab' : 'grab' }}
                        onPointerEnter={() => setHover({ kind: 'point', index: i })}
                        onPointerLeave={() => setHover(null)}
                        onPointerDown={e => startPointDrag(e, 'point', i)}
                        onContextMenu={e => removePointByContext(e, 'point', i)}
                      />
                    </g>
                  )
                })}
                {quad.map(([qx, qy], i) => {
                  const isHov = hover?.kind === 'quad' && hover.index === i
                  return (
                    <g key={'q' + i}>
                      {isHov && (
                        <circle
                          cx={qx} cy={qy} r={dotR * 1.85}
                          fill="none" stroke="#ffd26b" strokeWidth="1.4" strokeOpacity={0.9}
                          vectorEffect="non-scaling-stroke" pointerEvents="none"
                        />
                      )}
                      <circle
                        cx={qx} cy={qy} r={dotR}
                        fill="#ffd26b" stroke="#1d222e" strokeWidth="1.4"
                        vectorEffect="non-scaling-stroke"
                        style={{ opacity: dragging ? 0.35 : 0.95 }}
                        pointerEvents="none"
                      />
                      <circle
                        cx={qx} cy={qy} r={dotHitR}
                        fill="transparent"
                        style={{ cursor: 'grab' }}
                        onPointerEnter={() => setHover({ kind: 'quad', index: i })}
                        onPointerLeave={() => setHover(null)}
                        onPointerDown={e => startPointDrag(e, 'quad', i)}
                        onContextMenu={e => removePointByContext(e, 'quad', i)}
                      />
                    </g>
                  )
                })}
                {keyboard && <g aria-hidden="true" className="fl-photo-crosshair">
                  <path d={`M0 ${cursor[1] + 0.5}H${w} M${cursor[0] + 0.5} 0V${h}`} />
                  <path d={`M0 ${cursor[1] + 0.5}H${w} M${cursor[0] + 0.5} 0V${h}`} />
                </g>}
              </svg>}
            </div>
          </div>
        </div>
        <div><h3>透明预览</h3><div className="fl-photo-frame fl-photo-preview">
          {preview ? (
            <img src={preview} alt="提取透明预览" />
          ) : working ? (
            <LoadingIndicator label="提取中…" size={16} inline />
          ) : (
            <span>暂无预览</span>
          )}
        </div></div>
      </div>
      <div aria-live="polite" className="fl-photo-status">
        {error || (needsPointHint
          ? (hasVisibleForeground
            ? '边缘或背景较复杂，可继续补点；若预览满意也可直接确认提取'
            : '未检测到有效前景，请调整选框或补充前景点')
          : result && result.status !== 'preview' ? '提取需补标' :
          anchor ? '已定起点，请移到对角并按 Enter。' :
          hover?.kind === 'point' || hover?.kind === 'quad' ? '拖动微调标点位置 · 右键删除此点' :
          box ? (box[2] - box[0]) + ' × ' + (box[3] - box[1]) + ' px · 可拉边角微调，滚轮放大细节' : '拖出选框，滚轮可放大定位小车标')}
        {result && result.status !== 'preview' && result.message && <Info text={result.message} />}
        <span id="fl-photo-key-help" hidden={!keyboard}>{' ' + keyHelp}</span>
        {keyboard && <span className="dot-num"> · {cursor[0]}, {cursor[1]}</span>}
      </div>
      <footer className="fl-photo-actions">
        <button type="button" className="btn-secondary" disabled={applying} onClick={() => dismiss(keepOriginal)}>保留原图</button>
        <div className="fl-photo-actions-right">
          <button type="button" className="btn-secondary" disabled={!box || box[2] - box[0] < 8 || box[3] - box[1] < 8 || working || applying || (quad.length > 0 && quad.length < 4)}
            onClick={request}>提取预览</button>
          <button type="button" className="btn-primary" disabled={!canConfirm}
            onClick={() => void confirm()}>确认提取</button>
        </div>
      </footer>
    </section>
  </div>, document.body)
}
