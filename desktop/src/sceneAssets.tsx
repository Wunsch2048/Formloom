import { useEffect, useState, useRef } from 'react'
import { bytes, blobUrl } from './api'
import { useArtImage } from './artTools'

export function useImage(path?: string) {
  const [state, setState] = useState({ path: '', src: '' })
  useEffect(() => {
    if (!path) return
    let live = true,
      resource = ''
    const mime = /\.webp($|\?)|\/thumbnail$/.test(path)
      ? 'image/webp'
      : 'image/png'
    bytes(path)
      .then((data) => {
        if (live) {
          resource = blobUrl(data, mime)
          setState({ path, src: resource })
        }
      })
      .catch(() => {
        if (live) setState({ path, src: '' })
      })
    return () => {
      live = false
      if (resource) URL.revokeObjectURL(resource)
    }
  }, [path])
  return path && state.path === path ? state.src : ''
}

export function ResourceImage({
  path,
  alt = '',
  eager = false,
  version,
  placeholder,
}: {
  path?: string
  alt?: string
  eager?: boolean
  version?: string
  placeholder?: string
}) {
  const holder = useRef<HTMLSpanElement>(null),
    [visible, setVisible] = useState(eager)
  useEffect(() => {
    if (visible || !holder.current) return
    const ob = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisible(true)
          ob.disconnect()
        }
      },
      { rootMargin: '80px' },
    )
    ob.observe(holder.current)
    return () => ob.disconnect()
  }, [visible])
  const src = useArtImage(visible ? path : undefined, version)
  return (
    <span ref={holder} className="studio-resource">
      {src ? <img src={src} alt={alt} draggable={false} /> : placeholder ? <span className="studio-no-photo">{placeholder}</span> : null}
    </span>
  )
}
