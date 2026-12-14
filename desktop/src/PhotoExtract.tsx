import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { KeyboardEvent, PointerEvent } from 'react'
import { api } from './api'
import { useArtImage } from './artTools'
import type { Data } from './types'
import { Seg } from './ui'
import { Info } from './controls'
import { useModalFocus } from './useModalFocus'
import './photoExtract.css'

type XY = [number, number]
type Box = [number, number, number, number]
type Tool = 'box' | 'foreground' | 'background' | 'quad'
type Point = { x: number; y: number; label: 'foreground' | 'background' }

export function PhotoExtract({ input, cancel, keepOriginal, commit }: {
  input: Data
  cancel: () => void
  keepOriginal: () => void
  commit: (asset: string) => Promise<void>
}) {
  const [box, setBox] = useState<Box | null>(null)
  const [points, setPoints] = useState<Point[]>([])
  const [quad, setQuad] = useState<XY[]>([])
  const [tool, setTool] = useState<Tool>('box')
  const [result, setResult] = useState<Data | null>(null)
  const [working, setWorking] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [applying, setApplying] = useState(false)
  const [error, setError] = useState('')
  const version = useRef(0)
  const mounted = useRef(true)
  const session = useRef<Promise<string> | null>(null)
  const timer = useRef<number | null>(null)
  const drag = useRef<XY | null>(null)
  const [w, h] = input.photo.oriented_size
  const dialog = useRef<HTMLElement>(null)
  const [cursor, setCursor] = useState<XY>(() => [Math.floor(w / 2), Math.floor(h / 2)])
  const [anchor, setAnchor] = useState<XY | null>(null)
  const [keyboard, setKeyboard] = useState(false)
  useModalFocus(dialog, true, () => { if (!applying) dismiss(cancel) })
  const asset = input.photo.source_asset_id as string
  const original = useArtImage(input.photo.image_url)
  const preview = useArtImage(result?.preview_url, undefined, result?.preview_sha256, false, true)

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
  function mark(event: PointerEvent<SVGSVGElement>): XY {
    const bounds = event.currentTarget.getBoundingClientRect()
    return [
      Math.min(w - 1, Math.max(0, Math.round((event.clientX - bounds.x) * w / bounds.width))),
      Math.min(h - 1, Math.max(0, Math.round((event.clientY - bounds.y) * h / bounds.height))),
    ]
  }
  function putPoint(x: number, y: number) {
    if (tool === 'box') return
    if (!box || x < box[0] || x >= box[2] || y < box[1] || y >= box[3]) {
      setError('请先在原图框选，再在框内标点。')
      return
    }
    invalidate()
    if (tool === 'quad') setQuad(old => old.length === 4 ? [[x, y]] : [...old, [x, y]])
    else setPoints(old => {
      const rest = old.filter(p => p.label !== tool && (p.x !== x || p.y !== y))
      const prior = old.filter(p => p.label === tool && (p.x !== x || p.y !== y)).slice(-1)
      return [...rest, ...prior, { x, y, label: tool }]
    })
  }
  function between([a, b]: XY, [x, y]: XY): Box {
    return [Math.min(a,x), Math.min(b,y), Math.max(a,x)+1, Math.max(b,y)+1]
  }
  function resetBox() {
    invalidate()
    setPoints([])
    setQuad([])
  }
  function down(event: PointerEvent<SVGSVGElement>) {
    if (applying || event.button !== 0 || drag.current) return
    const at = mark(event)
    setKeyboard(false)
    setAnchor(null)
    setCursor(at)
    if (tool !== 'box') { putPoint(...at); return }
    event.currentTarget.setPointerCapture(event.pointerId)
    resetBox()
    drag.current = at
    setDragging(true)
    setBox(between(at, at))
  }
  function move(event: PointerEvent<SVGSVGElement>) {
    if (!drag.current) return
    setBox(between(drag.current, mark(event)))
  }
  function keyMark(event: KeyboardEvent<SVGSVGElement>) {
    if (applying || drag.current || event.altKey || event.metaKey || event.ctrlKey) return
    const step = event.shiftKey ? 10 : 1
    const [x,y] = cursor
    let next: XY
    switch (event.key) {
      case 'ArrowLeft': next = [Math.max(0, x-step), y]; break
      case 'ArrowRight': next = [Math.min(w-1, x+step), y]; break
      case 'ArrowUp': next = [x, Math.max(0, y-step)]; break
      case 'ArrowDown': next = [x, Math.min(h-1, y+step)]; break
      case 'Home': next = [0, 0]; break
      case 'End': next = [w-1, h-1]; break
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
    if (dragging || !box || box[2]-box[0]<8 || box[3]-box[1]<8 || (quad.length>0 && quad.length<4)) return
    timer.current=window.setTimeout(() => void request(), 320)
    return () => {
      if (timer.current !== null) window.clearTimeout(timer.current)
      timer.current=null
    }
  }, [box, dragging, quad.length, request])
  async function confirm() {
    if (applying || !preview || result?.status !== 'preview' || result.source_asset_id !== asset) return
    setApplying(true)
    try {
      const key = await session.current
      if (!key) throw Error('请重新提取预览')
      const adopted = await api<{asset_id: string}>('/module-c/extract-sessions/' + key + '/confirm', {
        generation: result.generation,
        sha256: result.preview_sha256,
      })
      await commit(adopted.asset_id)
    } catch (e) {
      session.current = null
      setResult(null)
      setApplying(false)
      setError(e instanceof Error ? e.message : String(e))
    }
  }
  const tools: [Tool, string][] = [['box','框选'],['foreground','前景点'],['background','背景点'],['quad','透视四点']]
  const shownBox = anchor ? between(anchor, cursor) : box
  const keyHelp = '方向键移动，Shift 加速，Home / End 到图角；' +
    (tool === 'box' ? '按两次 Enter 定两个对角。' : '按 Enter 标点。')
  return createPortal(<div className="fl-photo-shade">
    <section ref={dialog} role="dialog" tabIndex={-1} aria-modal="true" aria-label="框选提标" className="panel fl-photo-dialog">
      <header className="fl-photo-head">
        <h2 className="fl-help-label">框选提标 <Info text="拖出选框，保留标志四周少量背景。提取不完整时可补前景点或背景点。" /></h2>
        <button className="btn-secondary" disabled={applying} onClick={() => dismiss(cancel)}>取消</button>
      </header>
      <div className="fl-photo-tools">
        <Seg value={tool} options={tools.map(([value,label]) => ({value,label,disabled:applying}))}
          onChange={next => { setTool(next); setAnchor(null) }} label="提标标记工具" />
        <button className="btn-secondary" disabled={applying} onClick={() => { invalidate(); setPoints([]); setQuad([]) }}>清除标点</button>
        {tool==='quad' && <span className="fl-help-label">{quad.length}/4 <Info text="依次标记左上、右上、右下和左下。" /></span>}
      </div>
      <div className="fl-photo-panes">
        <div><h3>原图</h3><div className="fl-photo-frame"><div className="fl-photo-canvas">
          {original && <img src={original} alt="提标原图" draggable={false} />}
          {original && <svg role="application" aria-label="原图选区画布" aria-describedby="fl-photo-key-help"
              tabIndex={applying ? -1 : 0} viewBox={'0 0 '+w+' '+h}
              onFocus={e => setKeyboard(e.currentTarget.matches(':focus-visible'))}
              onBlur={() => setKeyboard(false)} onKeyDown={keyMark}
              onPointerDown={down} onPointerMove={move}
              onPointerUp={() => { drag.current = null; setDragging(false) }}
              onLostPointerCapture={() => { drag.current = null; setDragging(false) }}
              onPointerCancel={() => { drag.current = null; setDragging(false); setBox(null) }}>
            {shownBox && <rect x={shownBox[0]} y={shownBox[1]} width={shownBox[2]-shownBox[0]} height={shownBox[3]-shownBox[1]}
              fill="#73acff36" stroke="#56a2ff" strokeWidth="2" vectorEffect="non-scaling-stroke" />}
            {!!quad.length && <polyline points={(quad.length===4?[...quad,quad[0]]:quad).map(p => p.join(',')).join(' ')}
              fill="none" stroke="#ffd26b" strokeWidth="2" vectorEffect="non-scaling-stroke" />}
            {[...points.map(p => [p.x,p.y,p.label==='foreground'?'#5df29e':'#f6728a'] as const),
              ...quad.map(p => [p[0],p[1],'#ffd26b'] as const)].map(([x,y,fill],i) =>
               <circle key={i} cx={x} cy={y} r={Math.max(w,h)/110} fill={fill}
                 stroke="#252b39" strokeWidth="1.5" vectorEffect="non-scaling-stroke"/>)}
            {keyboard && <g aria-hidden="true" className="fl-photo-crosshair">
              <path d={`M0 ${cursor[1]+0.5}H${w} M${cursor[0]+0.5} 0V${h}`} />
              <path d={`M0 ${cursor[1]+0.5}H${w} M${cursor[0]+0.5} 0V${h}`} />
            </g>}
          </svg>}
        </div></div></div>
        <div><h3>透明预览</h3><div className="fl-photo-frame fl-photo-preview">
          {preview ? <img src={preview} alt="提取透明预览" /> : <span>{working?'提取中…':'暂无预览'}</span>}
        </div></div>
      </div>
      <div aria-live="polite" className="fl-photo-status">
        {error || (result && result.status !== 'preview' ? '提取需补标' :
          anchor ? '已定起点，请移到对角并按 Enter。' :
          box ? (box[2]-box[0])+' × '+(box[3]-box[1])+' px' : '')}
        {result && result.status !== 'preview' && result.message && <Info text={result.message} />}
        <span id="fl-photo-key-help" hidden={!keyboard}>{' ' + keyHelp}</span>
        {keyboard && <span className="dot-num"> · {cursor[0]}, {cursor[1]}</span>}
      </div>
      <footer className="fl-photo-actions">
        <button className="btn-secondary" disabled={applying} onClick={() => dismiss(keepOriginal)}>保留原图</button>
        <div className="fl-photo-actions-right">
          <button className="btn-secondary" disabled={!box || box[2]-box[0]<8 || box[3]-box[1]<8 || working || applying || (quad.length>0 && quad.length<4)}
            onClick={request}>提取预览</button>
          <button className="btn-primary" disabled={result?.status!=='preview' || !preview || applying}
            onClick={() => void confirm()}>确认提取</button>
        </div>
      </footer>
    </section>
  </div>, document.body)
}
