import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { api, bytes } from './api'
import { useModalFocus } from './useModalFocus'

type SeasonalBannerMeta = {
  active: boolean
  popup_once?: boolean
  id?: string
  title?: string
  caption?: string
  image_url?: string
  expires_at?: string | null
}

const SEASONAL_SEEN_PREFIX = 'formloom:seasonal-seen:'

function hasSeenSeasonalPopup(id: string): boolean {
  try {
    return localStorage.getItem(SEASONAL_SEEN_PREFIX + id) === '1'
  } catch {
    return false
  }
}

function markSeasonalPopupSeen(id: string): void {
  try {
    localStorage.setItem(SEASONAL_SEEN_PREFIX + id, '1')
  } catch {}
}

type LoadedBanner = {
  id: string
  title: string
  caption: string
  blobUrl: string
}

const SEASONAL_CHECK_MS = 60_000
let pendingMeta: Promise<SeasonalBannerMeta | null> | null = null
let cachedMeta: SeasonalBannerMeta | null = null
let metaValidUntil = 0
let cachedBlobPromise: Map<string, Promise<string | null>> = new Map()
let cachedBlobUrls: Map<string, string> = new Map()

export function nextSeasonalCheckDelay(): number {
  return metaValidUntil ? Math.max(1, metaValidUntil - Date.now()) : SEASONAL_CHECK_MS
}

export function loadSeasonalMeta(recheck = false): Promise<SeasonalBannerMeta | null> {
  if (pendingMeta) return pendingMeta
  if (!recheck && Date.now() < metaValidUntil) return Promise.resolve(cachedMeta)
  // Only recheck the local service. It owns the remote cache and the event window.
  pendingMeta = api<SeasonalBannerMeta>('/seasonal-banner')
    .then((res) => {
      const now = Date.now()
      // The service interprets ISO timestamps without an offset as UTC.
      const expiry = res?.expires_at?.trim() || ''
      const end = Date.parse(!expiry || /(?:Z|[+-]\d\d:?\d\d)$/i.test(expiry) ? expiry : expiry + 'Z')
      cachedMeta = res?.active && res.id && res.image_url && (!Number.isFinite(end) || end > now) ? res : null
      metaValidUntil = cachedMeta && Number.isFinite(end) ? Math.min(end, now + SEASONAL_CHECK_MS) : now + SEASONAL_CHECK_MS
      return cachedMeta
    })
    .catch(() => {
      metaValidUntil = 0
      return null
    })
    .finally(() => { pendingMeta = null })
  return pendingMeta
}

function sniffMime(data: Uint8Array): string {
  if (data.length >= 8 && data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47) return 'image/png'
  if (data.length >= 12 && data[0] === 0x52 && data[1] === 0x49 && data[2] === 0x46 && data[3] === 0x46) return 'image/webp'
  return 'image/jpeg'
}

function loadSeasonalImage(imageUrl: string): Promise<string | null> {
  const existing = cachedBlobUrls.get(imageUrl)
  if (existing) return Promise.resolve(existing)
  let pending = cachedBlobPromise.get(imageUrl)
  if (!pending) {
    pending = bytes(imageUrl)
      .then((raw) => {
        if (!raw || raw.byteLength < 64) return null
        const url = URL.createObjectURL(new Blob([raw], { type: sniffMime(raw) }))
        cachedBlobUrls.set(imageUrl, url)
        return url
      })
      .catch(() => null)
    cachedBlobPromise.set(imageUrl, pending)
  }
  return pending
}

export function SeasonalBannerCard() {
  const [banner, setBanner] = useState<LoadedBanner | null>(null)
  const [lightboxOpen, setLightboxOpen] = useState(false)
  const lightboxRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let alive = true
    void (async () => {
      const meta = await loadSeasonalMeta()
      if (!alive || !meta || !meta.active || !meta.id || !meta.image_url) return
      const blobUrl = await loadSeasonalImage(meta.image_url)
      if (!alive || !blobUrl) return
      setBanner({
        id: meta.id,
        title: meta.title || '织形节日纪念贺图',
        caption: meta.caption || '',
        blobUrl,
      })
    })()
    return () => { alive = false }
  }, [])

  // Capture Escape when lightbox is open so closing the lightbox doesn't dismiss the underlying release dialog.
  useEffect(() => {
    if (!lightboxOpen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        e.stopImmediatePropagation()
        setLightboxOpen(false)
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [lightboxOpen])

  useModalFocus(lightboxRef, lightboxOpen, () => setLightboxOpen(false))

  if (!banner) return null

  return (
    <>
      <button
        type="button"
        className="fl-seasonal-banner"
        onClick={() => setLightboxOpen(true)}
        aria-label={`${banner.title}（点击放大查看原图）`}
      >
        <img
          src={banner.blobUrl}
          alt={banner.title}
          className="fl-seasonal-banner-img"
          decoding="async"
        />
        <span className="fl-seasonal-banner-zoom" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
            <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />
          </svg>
          <span>查看大图</span>
        </span>
      </button>
      {lightboxOpen && createPortal(
        <div
          className="fl-seasonal-lightbox-backdrop"
          onClick={(e) => {
            e.stopPropagation()
            setLightboxOpen(false)
          }}
        >
          <div
            ref={lightboxRef}
            role="dialog"
            aria-modal="true"
            aria-label={banner.title}
            tabIndex={-1}
            className="fl-seasonal-lightbox-card"
            onClick={(e) => e.stopPropagation()}
          >
            <img
              src={banner.blobUrl}
              alt={banner.title}
              className="fl-seasonal-lightbox-img"
            />
            <div className="fl-seasonal-lightbox-bar">
              <div className="fl-seasonal-lightbox-meta">
                <strong>{banner.title}</strong>
                {banner.caption && <span>{banner.caption}</span>}
              </div>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setLightboxOpen(false)}
              >
                关闭
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  )
}

export function SeasonalAutoPopup({ ready }: { ready: boolean }) {
  const [banner, setBanner] = useState<LoadedBanner | null>(null)
  const [open, setOpen] = useState(false)
  const dialogRef = useRef<HTMLDivElement>(null)
  const checkedRef = useRef(false)

  useEffect(() => {
    if (!ready || checkedRef.current) return
    checkedRef.current = true
    let alive = true
    void (async () => {
      const meta = await loadSeasonalMeta()
      if (!alive || !meta || !meta.active || !meta.popup_once || !meta.id || !meta.image_url) return
      if (hasSeenSeasonalPopup(meta.id)) return
      const blobUrl = await loadSeasonalImage(meta.image_url)
      if (!alive || !blobUrl) return
      // Mark seen immediately on first presentation so closing via any path never re-triggers it.
      markSeasonalPopupSeen(meta.id)
      setBanner({
        id: meta.id,
        title: meta.title || '织形节日纪念贺图',
        caption: meta.caption || '',
        blobUrl,
      })
      setOpen(true)
    })()
    return () => { alive = false }
  }, [ready])

  useModalFocus(dialogRef, open, () => setOpen(false))

  if (!open || !banner) return null

  return createPortal(
    <div
      className="fl-seasonal-lightbox-backdrop"
      onClick={() => setOpen(false)}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={banner.title}
        tabIndex={-1}
        className="fl-seasonal-lightbox-card"
        onClick={(e) => e.stopPropagation()}
      >
        <img
          src={banner.blobUrl}
          alt={banner.title}
          className="fl-seasonal-lightbox-img"
        />
        <div className="fl-seasonal-lightbox-bar">
          <div className="fl-seasonal-lightbox-meta">
            <strong>{banner.title}</strong>
            {banner.caption && <span>{banner.caption}</span>}
          </div>
          <button
            type="button"
            className="btn-primary"
            onClick={() => setOpen(false)}
          >
            新年快乐
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}

export function SeasonalHonorBannerAction({ honorId }: { honorId: string }) {
  const [banner, setBanner] = useState<LoadedBanner | null>(null)
  const [open, setOpen] = useState(false)
  const dialogRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let alive = true
    void (async () => {
      const meta = await loadSeasonalMeta()
      if (!alive || !meta || !meta.active || meta.id !== honorId || !meta.image_url) return
      const blobUrl = await loadSeasonalImage(meta.image_url)
      if (!alive || !blobUrl) return
      setBanner({
        id: meta.id,
        title: meta.title || '织形节日纪念贺图',
        caption: meta.caption || '',
        blobUrl,
      })
    })()
    return () => { alive = false }
  }, [honorId])

  useModalFocus(dialogRef, open, () => setOpen(false))

  if (!banner) return null

  return (
    <>
      <button
        type="button"
        className="fl-tel-seasonal-btn"
        onClick={(e) => {
          e.stopPropagation()
          setOpen(true)
        }}
      >
        <span>重温贺图</span>
      </button>
      {open && createPortal(
        <div className="fl-seasonal-lightbox-backdrop" onClick={() => setOpen(false)}>
          <div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-label={banner.title}
            tabIndex={-1}
            className="fl-seasonal-lightbox-card"
            onClick={(e) => e.stopPropagation()}
          >
            <img src={banner.blobUrl} alt={banner.title} className="fl-seasonal-lightbox-img" />
            <div className="fl-seasonal-lightbox-bar">
              <div className="fl-seasonal-lightbox-meta">
                <strong>{banner.title}</strong>
                {banner.caption && <span>{banner.caption}</span>}
              </div>
              <button type="button" className="btn-secondary" onClick={() => setOpen(false)}>
                关闭
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  )
}
