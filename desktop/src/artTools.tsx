import { Range, SliderReset } from './controls'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { bytes, blobUrl } from './api'
import type { Side } from './types'

export const faces: { value: Side; label: string }[] = [
  { value: 'left', label: '左车身' },
  { value: 'right', label: '右车身' },
  { value: 'top_rear', label: '顶·后背' },
  { value: 'rear', label: '车尾' },
  { value: 'front', label: '车头' },
]
export const choices = (pairs: string[][]) =>
  pairs.map(([value, label]) => ({ value, label }))

type ReadyImage = { url: string; ready: Promise<void>; users: number; bytes: number; decoded?: HTMLImageElement }
const readyImages = new Map<string, ReadyImage>()

export function isArtImageReady(path: string) {
  return !!readyImages.get(JSON.stringify([path, null, null]))?.url
}

function trimImages() {
  let size = [...readyImages.values()].reduce((sum, image) => sum + image.bytes, 0)
  for (const [key, image] of readyImages) {
    if (readyImages.size <= 256 && size <= 160 * 1024 * 1024) break
    if (image.users || !image.url) continue
    readyImages.delete(key)
    URL.revokeObjectURL(image.url)
    size -= image.bytes
  }
}

async function prepareImage(path: string, expectedSha: string | undefined, image: ReadyImage) {
  const permanentThumbnail = /^\/vinyl-library\/[a-f0-9]{64}\/LayerGroup_[^/]+\/[a-f0-9]{64}\/(?:local-)?thumbnail$/.test(path)
  const disk = permanentThumbnail ? await window.caches?.open('formloom-vinyl-thumbs-v1').catch(() => undefined) : undefined
  const cacheKey = new URL(path, window.location.origin).href
  const hit = await disk?.match(cacheKey).catch(() => undefined)
  const data = hit ? new Uint8Array(await hit.arrayBuffer()) : await bytes(path)
  if (expectedSha) {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data))
    const actual = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('')
    if (actual !== expectedSha) throw new Error('提取预览内容已变化')
  }
  const webp = data[0]===82 && data[1]===73 && data[2]===70 && data[3]===70
  const url = blobUrl(data, webp ? 'image/webp' : 'image/png')
  try {
    const decoded = new Image()
    decoded.src = url
    await decoded.decode()
    image.decoded = decoded
    image.bytes = data.byteLength + 4 * decoded.naturalWidth * decoded.naturalHeight
    image.url = url
    if (!hit && disk && data.byteLength <= 512 * 1024) {
      void disk.put(cacheKey, new Response(data)).then(async () => {
        const keys = await disk.keys()
        await Promise.all(keys.slice(0, Math.max(0, keys.length - 384)).map(key => disk.delete(key)))
      }).catch(() => {})
    }
  } catch (error) {
    URL.revokeObjectURL(url)
    throw error
  }
}

export function useArtImage(path?: string, version?: string | number, expectedSha?: string, keepPrevious = false, transient = false) {
  const [record, set] = useState({ key: '', url: '' })
  const key = JSON.stringify([path, version, expectedSha])
  const retained = useRef<ReadyImage | null>(null)
  useLayoutEffect(() => () => {
    if (retained.current) retained.current.users--
    trimImages()
  }, [])
  const reusable = !transient && !!(keepPrevious || expectedSha || version != null || path && /^\/artwork\/[a-f0-9]{64}\/image$/.test(path))
  useLayoutEffect(() => {
    if (!path) {
      if (retained.current) retained.current.users--
      retained.current = null
      set({ key: '', url: '' })
      return
    }
    let active = true
    let image = reusable ? readyImages.get(key) : undefined
    if (!image) {
      const pending: ReadyImage = { url: '', users: 0, bytes: 0, ready: Promise.resolve() }
      pending.ready = prepareImage(path, expectedSha, pending).catch(error => {
        if (readyImages.get(key) === pending) readyImages.delete(key)
        throw error
      })
      image = pending
    }
    const entry = image
    if (reusable) {
      readyImages.delete(key)
      readyImages.set(key, entry)
    }
    entry.users++
    void entry.ready.then(() => {
      if (active) {
        if (keepPrevious && retained.current !== entry) {
          if (retained.current) retained.current.users--
          entry.users++
          retained.current = entry
        }
        set({ key, url: entry.url })
      }
      trimImages()
    }, () => { if (active) set({ key, url: '' }) })
    return () => {
      active = false
      entry.users--
      if (!reusable) void entry.ready.then(() => URL.revokeObjectURL(entry.url), () => {})
      else trimImages()
    }
  }, [path, key, expectedSha, reusable, keepPrevious])
  if (reusable) return path ? readyImages.get(key)?.url || (keepPrevious ? retained.current?.url : '') || '' : ''
  return record.key === key ? record.url : ''
}
export function ArtImage({
  path,
  alt,
  version,
}: {
  path?: string
  alt: string
  version?: number | string
}) {
  const url = useArtImage(path, version)
  return url ? <img draggable="false" src={url} alt={alt} /> : null
}
export function Slider({
  label,
  value,
  min,
  max,
  unit = '',
  onChange,
  step = 1,
  defaultValue,
}: {
  label: string
  value: number
  min: number
  max: number
  unit?: string
  step?: number
  defaultValue?: number
  onChange: (n: number) => void
}) {
  const initRef = useRef(defaultValue ?? value)
  const resetTarget = defaultValue ?? initRef.current
  return (
    <label className="slider-row">
      <span className="slider-top">
        <span className="ctrl-label">{label}</span>
        <span className="fl-slider-val-wrap">
          <output className="slider-val">
            {value}
            {unit}
          </output>
          <SliderReset
            dirty={Math.abs(value - resetTarget) > 1e-6}
            onReset={() => onChange(resetTarget)}
          />
        </span>
      </span>
      <Range
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(+e.target.value)}
      />
    </label>
  )
}
export function ColorSelector({
  value,
  swatches,
  onChange,
}: {
  value: string
  swatches: string[]
  onChange: (s: string) => void
}) {
  const [open, setOpen] = useState(false),
    [hex, setHex] = useState(value),
    [error, setError] = useState('')
  const button = useRef<HTMLButtonElement>(null),
    panel = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ left: 0, top: 0 })
  useLayoutEffect(() => {
    if (!open) return
    const place = () => {
      const r = button.current!.getBoundingClientRect(),
        h = panel.current?.offsetHeight || 170
      setPos({
        left: Math.max(8, Math.min(innerWidth - 228, r.right - 220)),
        top:
          r.bottom + h + 12 <= innerHeight
            ? r.bottom + 6
            : Math.max(8, r.top - h - 6),
      })
    }
    place()
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    const down = (e: PointerEvent) => {
      if (
        !panel.current?.contains(e.target as Node) &&
        !button.current?.contains(e.target as Node)
      )
        setOpen(false)
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false)
        button.current?.focus()
      }
    }
    window.addEventListener('pointerdown', down)
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
      window.removeEventListener('pointerdown', down)
      window.removeEventListener('keydown', key)
    }
  }, [open])
  function choose(s: string) {
    onChange(s.toUpperCase())
    setOpen(false)
  }
  return (
    <div className="color-dots">
      {['#000000', '#404040', '#FFFFFF'].map((c, i) => (
        <button
          key={c}
          className={'color-dot ' + (value.toUpperCase() === c ? 'active' : '')}
          style={{ background: c }}
          aria-label={['黑', '灰', '白'][i]}
          onClick={() => choose(c)}
        />
      ))}
      <button
        ref={button}
        className="color-dot custom-trigger"
        aria-expanded={open}
        aria-label="自定义颜色"
        onClick={() => {
          setHex(value)
          setError('')
          setOpen(!open)
        }}
      />
      {open &&
        createPortal(
          <div
            ref={panel}
            role="dialog"
            aria-label="自定义色卡"
            className="fl-color-pop"
            style={pos}
          >
            <div className="ctrl-label">自定义颜色</div>
            <div className="fl-inline">
              {swatches.map((c, i) => (
                <button
                  key={i}
                  aria-label={'采用色卡 ' + c}
                  className="color-dot"
                  style={{ background: c }}
                  onClick={() => choose(c)}
                />
              ))}
            </div>
            <div className="fl-inline">
              <input
                type="color"
                aria-label="系统调色盘"
                value={/^#[a-f0-9]{6}$/i.test(hex) ? hex : '#000000'}
                onChange={(e) => setHex(e.target.value)}
              />
              <input
                autoFocus
                className="text-input"
                aria-label="Hex 颜色"
                value={hex}
                onChange={(e) => setHex(e.target.value)}
                maxLength={7}
              />
            </div>
            <div className="fl-inline">
              <button
                className="btn-secondary"
                onClick={async () => {
                  const Picker = (
                    window as unknown as {
                      EyeDropper?: new () => {
                        open(): Promise<{ sRGBHex: string }>
                      }
                    }
                  ).EyeDropper
                  if (!Picker) {
                    setError('此环境请使用系统调色盘')
                    return
                  }
                  try {
                    const r = await new Picker().open()
                    choose(r.sRGBHex)
                  } catch (e) {
                    if ((e as Error).name !== 'AbortError') setError(String(e))
                  }
                }}
              >
                屏幕吸管
              </button>
              <button
                className="btn-primary"
                disabled={!/^#[0-9a-f]{6}$/i.test(hex)}
                onClick={() => choose(hex)}
              >
                应用
              </button>
            </div>
            {error && <small role="status">{error}</small>}
          </div>,
          document.body,
        )}
    </div>
  )
}
