import { Range, SliderReset } from './controls'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { bytes, blobUrl } from './api'
import { HsvControls, colorHex, rgbHex, type RGB } from './editorTools'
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

let diskCacheWrites = 0

const VEHICLE_THUMB_RE = /^\/vehicles\/\d+\/thumbnail(?:\?.*)?$/

function isDiskCacheableThumb(path: string): boolean {
  return (
    /^\/vinyl-library\/[a-f0-9]{64}\/LayerGroup_[^/]+\/[a-f0-9]{64}\/(?:local-)?thumbnail$/.test(path) ||
    /^\/livery-library\/[^?#]*\/thumb(?:nail)?(?:\/[^?#]*)?(?:\?.*)?$/i.test(path) ||
    VEHICLE_THUMB_RE.test(path)
  )
}

function isReusableArtPath(path: string): boolean {
  return (
    /^\/artwork\/[a-f0-9]{64}\/image$/.test(path) ||
    isDiskCacheableThumb(path) ||
    /\/[a-f0-9]{64}(?:\/|$|\?)/.test(path) ||
    /[?&](?:v|ver|rev|revision|sha|seq|hash)=[^&]+/i.test(path)
  )
}

async function prepareImage(path: string, expectedSha: string | undefined, image: ReadyImage, version?: string | number) {
  const isVehicleThumb = VEHICLE_THUMB_RE.test(path)
  const versionStr = version != null && String(version) !== '' ? String(version) : ''
  const permanentThumbnail = isDiskCacheableThumb(path) && (!isVehicleThumb || versionStr !== '')
  const disk = permanentThumbnail ? await window.caches?.open('formloom-vinyl-thumbs-v1').catch(() => undefined) : undefined
  const cachePath = isVehicleThumb && versionStr
    ? path + (path.includes('?') ? '&' : '?') + 'v=' + encodeURIComponent(versionStr)
    : path
  const cacheKey = new URL(cachePath, window.location.origin).href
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
        if (++diskCacheWrites % 16 !== 0) return
        const keys = await disk.keys()
        await Promise.all(keys.slice(0, Math.max(0, keys.length - 384)).map(key => disk.delete(key)))
      }).catch(() => {})
    }
  } catch (error) {
    URL.revokeObjectURL(url)
    throw error
  }
}

export type ArtImageStatus = 'idle' | 'loading' | 'loaded' | 'error'

function useArtImageState(
  path?: string,
  version?: string | number,
  expectedSha?: string,
  keepPrevious = false,
  transient = false,
  keepScope?: string,
): { url: string; status: ArtImageStatus } {
  const [record, set] = useState<{ key: string; url: string; status: ArtImageStatus }>({
    key: '',
    url: '',
    status: 'idle',
  })
  const key = JSON.stringify([path, version, expectedSha])
  const retained = useRef<ReadyImage | null>(null)
  const retainedScope = useRef<string | undefined>(keepScope)
  if (retainedScope.current !== keepScope) {
    if (retained.current) {
      retained.current.users--
      retained.current = null
      trimImages()
    }
    retainedScope.current = keepScope
  }
  useLayoutEffect(() => () => {
    if (retained.current) retained.current.users--
    retained.current = null
    trimImages()
  }, [])
  const reusable = !transient && !!(keepPrevious || expectedSha || version != null || (path && isReusableArtPath(path)))
  useLayoutEffect(() => {
    if (!path) {
      if (retained.current) retained.current.users--
      retained.current = null
      set({ key: '', url: '', status: 'idle' })
      return
    }
    let active = true
    let image = reusable ? readyImages.get(key) : undefined
    if (!image) {
      const pending: ReadyImage = { url: '', users: 0, bytes: 0, ready: Promise.resolve() }
      pending.ready = prepareImage(path, expectedSha, pending, version).catch(error => {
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
    if (!entry.url) {
      set(prev => (prev.key === key && prev.status === 'loading' ? prev : { key, url: '', status: 'loading' }))
    }
    void entry.ready.then(() => {
      if (active) {
        if (keepPrevious && retained.current !== entry) {
          if (retained.current) retained.current.users--
          entry.users++
          retained.current = entry
        }
        set({ key, url: entry.url, status: 'loaded' })
      }
      trimImages()
    }, () => {
      if (active) {
        if (retained.current) {
          retained.current.users--
          retained.current = null
        }
        set({ key, url: '', status: 'error' })
      }
      trimImages()
    })
    return () => {
      active = false
      entry.users--
      if (!reusable) void entry.ready.then(() => URL.revokeObjectURL(entry.url), () => {})
      else trimImages()
    }
  }, [path, key, expectedSha, reusable, keepPrevious, keepScope])
  if (!path) return { url: '', status: 'idle' }
  if (reusable) {
    const cachedUrl = readyImages.get(key)?.url
    if (cachedUrl) return { url: cachedUrl, status: 'loaded' }
    if (record.key === key && record.status === 'error') return { url: '', status: 'error' }
    return { url: (keepPrevious ? retained.current?.url : '') || '', status: 'loading' }
  }
  if (record.key === key) return { url: record.url, status: record.status }
  return { url: '', status: 'loading' }
}

export function useArtImage(
  path?: string,
  version?: string | number,
  expectedSha?: string,
  keepPrevious = false,
  transient = false,
  keepScope?: string,
) {
  return useArtImageState(path, version, expectedSha, keepPrevious, transient, keepScope).url
}

export function useArtImageStatus(
  path?: string,
  version?: string | number,
  expectedSha?: string,
  keepPrevious = false,
  transient = false,
  keepScope?: string,
) {
  return useArtImageState(path, version, expectedSha, keepPrevious, transient, keepScope)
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
  return url ? <img draggable="false" decoding="async" src={url} alt={alt} /> : null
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
function parseHexRgb(value: string): RGB {
  const clean = value.trim().replace(/^#/, '')
  if (/^[\da-f]{6}$/i.test(clean)) return rgbHex('#' + clean)
  if (/^[\da-f]{3}$/i.test(clean)) return rgbHex('#' + [...clean].map((c) => c + c).join(''))
  return [0, 0, 0]
}

const PRESET_SHADOW_COLORS = ['#000000', '#404040', '#FFFFFF'] as const

export function ColorSelector({
  value,
  swatches,
  onChange,
  active = true,
}: {
  value: string
  swatches: string[]
  onChange: (s: string) => void
  active?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [hex, setHex] = useState(value)
  const [previewHex, setPreviewHex] = useState<string | null>(null)
  const [hexDraft, setHexDraft] = useState<string | null>(null)
  const [error, setError] = useState('')
  const button = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ left: 16, top: 16 })
  const hasEyeDropper = typeof window !== 'undefined' && 'EyeDropper' in window

  useEffect(() => {
    if (!active) {
      setOpen(false)
      setPreviewHex(null)
      setHexDraft(null)
      setError('')
    }
  }, [active])

  useLayoutEffect(() => {
    if (!open || !active) return
    const place = () => {
      const btn = button.current
      const pop = panel.current
      if (!btn || !pop) return
      const r = btn.getBoundingClientRect()
      const w = pop.offsetWidth || 250
      const h = pop.offsetHeight || 340
      const gap = 10
      const leftBeside = r.left - w - gap
      const left =
        leftBeside >= gap
          ? leftBeside
          : Math.max(gap, Math.min(r.right - w, window.innerWidth - w - gap))
      const top = Math.max(gap, Math.min(r.top - 24, window.innerHeight - h - gap))
      setPos({ left, top })
    }
    place()
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    const down = (e: PointerEvent) => {
      const target = e.target as Node
      if (!panel.current?.contains(target) && !button.current?.contains(target)) {
        setOpen(false)
        setPreviewHex(null)
        setHexDraft(null)
        setError('')
      }
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        setOpen(false)
        setPreviewHex(null)
        setHexDraft(null)
        setError('')
        button.current?.focus()
      }
    }
    window.addEventListener('pointerdown', down, true)
    window.addEventListener('keydown', key, true)
    return () => {
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
      window.removeEventListener('pointerdown', down, true)
      window.removeEventListener('keydown', key, true)
    }
  }, [open, active])

  const eyeDropperAbortRef = useRef<AbortController | null>(null)
  useEffect(() => {
    if (!open || !active) eyeDropperAbortRef.current?.abort()
    return () => {
      eyeDropperAbortRef.current?.abort()
    }
  }, [open, active])

  function closePop() {
    eyeDropperAbortRef.current?.abort()
    setOpen(false)
    setPreviewHex(null)
    setHexDraft(null)
    setError('')
  }

  function choose(s: string) {
    onChange(s.toUpperCase())
    closePop()
  }

  function commitHexDraft(raw: string): string | null {
    const cleaned = raw.trim().replace(/^#/, '')
    if (/^[\da-f]{6}$/i.test(cleaned)) return '#' + cleaned.toUpperCase()
    if (/^[\da-f]{3}$/i.test(cleaned)) {
      return '#' + [...cleaned].map((c) => c + c).join('').toUpperCase()
    }
    return null
  }

  const normalizedValue = (value || '#000000').toUpperCase()
  const isCustomActive = !PRESET_SHADOW_COLORS.includes(
    normalizedValue as (typeof PRESET_SHADOW_COLORS)[number],
  )
  const liveHex = (previewHex || hex || '#000000').toUpperCase()
  const uniqueSwatches = Array.from(
    new Set(
      swatches
        .map((c) => String(c || '').trim().toUpperCase())
        .filter((c) => /^#[0-9A-F]{6}$/.test(c)),
    ),
  )

  return (
    <div className="color-dots">
      {PRESET_SHADOW_COLORS.map((c, i) => (
        <button
          key={c}
          type="button"
          className={'color-dot ' + (normalizedValue === c ? 'active' : '')}
          style={{ background: c }}
          aria-label={['黑', '灰', '白'][i]}
          onClick={() => choose(c)}
        />
      ))}
      <button
        ref={button}
        type="button"
        className={'color-dot custom-trigger' + (isCustomActive ? ' active' : '')}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label="自定义颜色"
        data-tooltip={isCustomActive ? `自定义颜色 (${normalizedValue})` : '自定义颜色'}
        onClick={() => {
          if (open) {
            closePop()
            return
          }
          setHex(normalizedValue)
          setPreviewHex(null)
          setHexDraft(null)
          setError('')
          setOpen(true)
        }}
      />
      {active &&
        open &&
        createPortal(
          <div
            ref={panel}
            role="dialog"
            aria-label="自定义底影颜色"
            className="ed-popup ed-hsv-popup"
            style={{ left: pos.left, top: pos.top }}
          >
            <div className="ed-hsv-head">
              <span className="ctrl-label">
                <i
                  className="m02-hsv-chip"
                  style={{ background: liveHex }}
                  aria-hidden="true"
                />
                底影颜色 · {liveHex}
              </span>
              <button
                type="button"
                className="ed-icon-action"
                aria-label="关闭拾色器"
                onClick={closePop}
              >
                ×
              </button>
            </div>
            <HsvControls
              value={parseHexRgb(hex)}
              disabled={false}
              onPreview={(rgb) => setPreviewHex(rgb ? colorHex(rgb).toUpperCase() : null)}
              apply={(rgb) => {
                const next = colorHex(rgb).toUpperCase()
                setPreviewHex(null)
                setHexDraft(null)
                setError('')
                setHex(next)
              }}
            />
            {uniqueSwatches.length > 0 && (
              <div className="fl-inline m02-hsv-swatches">
                {uniqueSwatches.map((c) => (
                  <button
                    key={c}
                    type="button"
                    aria-label={'采用色卡 ' + c}
                    data-tooltip={c}
                    className={'color-dot' + (liveHex === c ? ' active' : '')}
                    style={{ background: c }}
                    onClick={() => {
                      setHex(c)
                      setPreviewHex(null)
                      setHexDraft(null)
                      setError('')
                    }}
                  />
                ))}
              </div>
            )}
            <div className="fl-inline m02-hsv-hex-row">
              <span className="section-meta">HEX</span>
              <input
                className="text-input dot-num"
                aria-label="Hex 颜色"
                spellCheck={false}
                autoComplete="off"
                value={hexDraft ?? liveHex}
                maxLength={7}
                onChange={(e) => {
                  const raw = e.target.value
                  setHexDraft(raw)
                  setError('')
                  const valid = commitHexDraft(raw)
                  if (valid) {
                    setHex(valid)
                    setPreviewHex(null)
                  }
                }}
                onBlur={() => {
                  if (hexDraft !== null) {
                    const valid = commitHexDraft(hexDraft)
                    if (valid) {
                      setHex(valid)
                      setHexDraft(null)
                    } else {
                      setError('请输入有效的 6 位十六进制色号')
                    }
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && hexDraft !== null) {
                    e.preventDefault()
                    const valid = commitHexDraft(hexDraft)
                    if (valid) choose(valid)
                    else setError('请输入有效的 6 位十六进制色号')
                  }
                }}
              />
            </div>
            <div className="fl-ed-actions" style={{ justifyContent: 'space-between' }}>
              {hasEyeDropper ? (
                <button
                  type="button"
                  className="btn-secondary btn-compact"
                  onClick={async () => {
                    const Picker = (
                      window as unknown as {
                        EyeDropper?: new () => {
                          open(options?: { signal?: AbortSignal }): Promise<{ sRGBHex: string }>
                        }
                      }
                    ).EyeDropper
                    if (!Picker) {
                      setError('当前环境不支持屏幕吸管')
                      return
                    }
                    eyeDropperAbortRef.current?.abort()
                    const ctl = new AbortController()
                    eyeDropperAbortRef.current = ctl
                    try {
                      const r = await new Picker().open({ signal: ctl.signal })
                      if (ctl.signal.aborted) return
                      const picked = r.sRGBHex.toUpperCase()
                      setPreviewHex(null)
                      setHexDraft(null)
                      setError('')
                      setHex(picked)
                    } catch (e) {
                      if ((e as Error).name !== 'AbortError') setError(String(e))
                    } finally {
                      if (eyeDropperAbortRef.current === ctl) eyeDropperAbortRef.current = null
                    }
                  }}
                >
                  屏幕吸管
                </button>
              ) : (
                <span />
              )}
              <div className="fl-inline" style={{ gap: 6 }}>
                <button
                  type="button"
                  className="btn-secondary btn-compact"
                  onClick={closePop}
                >
                  取消
                </button>
                <button
                  type="button"
                  className="btn-primary btn-compact"
                  disabled={!/^#[0-9A-F]{6}$/i.test(liveHex)}
                  onClick={() => choose(liveHex)}
                >
                  应用
                </button>
              </div>
            </div>
            {error && <small role="status" className="fl-warn">{error}</small>}
          </div>,
          document.body,
        )}
    </div>
  )
}
