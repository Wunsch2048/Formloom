import { useEffect, useState, useRef } from 'react'
import { bytes, blobUrl } from './api'
import { useArtImageStatus } from './artTools'

export type ImageLoadStatus = 'idle' | 'loading' | 'loaded' | 'error'

export function useImageState(path?: string): { src: string; status: ImageLoadStatus; retry: () => void } {
  const [nonce, setNonce] = useState(0)
  const [state, setState] = useState<{ path: string; nonce: number; src: string; status: ImageLoadStatus }>({
    path: '',
    nonce: 0,
    src: '',
    status: 'idle',
  })
  useEffect(() => {
    if (!path) {
      setState({ path: '', nonce: 0, src: '', status: 'idle' })
      return
    }
    let live = true,
      resource = ''
    setState({ path, nonce, src: '', status: 'loading' })
    const mime = /\.webp($|\?)|\/thumbnail$/.test(path)
      ? 'image/webp'
      : 'image/png'
    bytes(path)
      .then((data) => {
        if (live) {
          resource = blobUrl(data, mime)
          setState({ path, nonce, src: resource, status: 'loaded' })
        }
      })
      .catch(() => {
        if (live) setState({ path, nonce, src: '', status: 'error' })
      })
    return () => {
      live = false
      if (resource) URL.revokeObjectURL(resource)
    }
  }, [path, nonce])
  const retry = () => setNonce((n) => n + 1)
  if (!path) return { src: '', status: 'idle', retry }
  if (state.path !== path || state.nonce !== nonce) return { src: '', status: 'loading', retry }
  return { src: state.src, status: state.status, retry }
}

export function useImage(path?: string) {
  return useImageState(path).src
}

const resourceImageCallbacks = new WeakMap<Element, () => void>()
let resourceImageObserver: IntersectionObserver | null = null

function observeResourceImage(el: Element, onVisible: () => void): () => void {
  if (!resourceImageObserver) {
    resourceImageObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue
          const cb = resourceImageCallbacks.get(entry.target)
          if (cb) {
            resourceImageCallbacks.delete(entry.target)
            resourceImageObserver?.unobserve(entry.target)
            cb()
          }
        }
      },
      { rootMargin: '80px' },
    )
  }
  resourceImageCallbacks.set(el, onVisible)
  resourceImageObserver.observe(el)
  return () => {
    resourceImageCallbacks.delete(el)
    resourceImageObserver?.unobserve(el)
  }
}

export function ResourceImage({
  path,
  alt = '',
  eager = false,
  version,
  placeholder,
  errorPlaceholder = '缩略图不可用',
}: {
  path?: string
  alt?: string
  eager?: boolean
  version?: string
  placeholder?: string
  errorPlaceholder?: string
}) {
  const holder = useRef<HTMLSpanElement>(null),
    [visible, setVisible] = useState(eager)
  useEffect(() => {
    if (visible || !holder.current) return
    return observeResourceImage(holder.current, () => setVisible(true))
  }, [visible])
  const { url: src, status } = useArtImageStatus(visible ? path : undefined, version)
  return (
    <span ref={holder} className="studio-resource">
      {src ? (
        <img src={src} alt={alt} decoding="async" draggable={false} />
      ) : status === 'error' ? (
        <span className="studio-no-photo is-error">{errorPlaceholder}</span>
      ) : placeholder ? (
        <span className="studio-no-photo">{placeholder}</span>
      ) : null}
    </span>
  )
}
