import { useEffect, useMemo, useRef, useState } from 'react'
import { api, blobUrl, bytes, subscribeJob } from './api'
import type { Data } from './types'

export function useReplay(id: string | undefined, status: string | undefined, active = true) {
  const [snapshot, setSnapshot] = useState<{id?: string; frames: Data; regions: Data}>({ frames: {}, regions: {} }),
    [sequence, setSequence] = useState<Data[]>([])
  const frames = id && snapshot.id === id ? snapshot.frames : {}
  const regionsMap = id && snapshot.id === id ? snapshot.regions : {}
  const [cursor, setCursor] = useState<number | null>(null),
    [playing, setPlaying] = useState(false),
    [preloaded, setPreloaded] = useState<Record<string, string>>({})
  const end = useRef(status)
  const prevStatus = useRef(status)
  const eventStateRef = useRef<{ id?: string; after: number; log: Data[] }>({ after: 0, log: [] })
  end.current = status

  // Reset per-job state only when id changes.
  useEffect(() => {
    setSnapshot({ frames: {}, regions: {} })
    setSequence([])
    setCursor(null)
    setPlaying(false)
    eventStateRef.current = { id, after: 0, log: [] }
  }, [id])

  // Snap to latest frame when a running job transitions to complete.
  useEffect(() => {
    const was = prevStatus.current
    prevStatus.current = status
    if (!id || status !== 'complete') return
    if (was !== 'complete') {
      setCursor(null)
      setPlaying(false)
    }
  }, [id, status])

  // Unified polling & SSE subscription: suspended while hidden (!active), syncs immediately on resume.
  useEffect(() => {
    if (!id || !active) return
    if (eventStateRef.current.id !== id) {
      eventStateRef.current = { id, after: 0, log: [] }
    }
    let live = true,
      unsubscribe: (() => void) | undefined,
      timer: ReturnType<typeof setTimeout> | undefined
    let finalChecks = 0
    const route = '/jobs/' + id
    function consume(event: Data) {
      if (!live) return
      if (Array.isArray(event)) {
        event.forEach(consume)
        return
      }
      const seq = Number(event.seq)
      const st = eventStateRef.current
      if (!Number.isInteger(seq) || seq <= 0 || st.log.some((e) => e.seq === seq))
        return
      st.log = [...st.log, event].sort((a, b) => a.seq - b.seq)
      if (seq > st.after) st.after = seq
      setSequence(st.log)
    }
    async function tick() {
      const [events, images, regions] = await Promise.allSettled([
        api<Data[]>(route + '/events?after=' + eventStateRef.current.after),
        api(route + '/replay/frames.json'),
        api(route + '/replay/regions.json'),
      ])
      if (!live) return
      if (events.status === 'fulfilled') {
        events.value.forEach(consume)
        const lastSeq = events.value.at(-1)?.seq
        if (typeof lastSeq === 'number' && lastSeq > eventStateRef.current.after) {
          eventStateRef.current.after = lastSeq
        }
      }
      if (images.status === 'fulfilled' || regions.status === 'fulfilled') {
        setSnapshot((old) => ({
          id,
          frames: images.status === 'fulfilled' ? images.value : (old.id === id ? old.frames : {}),
          regions: regions.status === 'fulfilled' ? regions.value : (old.id === id ? old.regions : {}),
        }))
      }
      const done = ['complete', 'failed', 'cancelled', 'interrupted'].includes(
        end.current || '',
      )
      const awaitingFinal =
        end.current === 'complete' &&
        (images.status !== 'fulfilled' || !images.value.final) &&
        finalChecks++ < 15
      if (
        !done ||
        awaitingFinal ||
        (events.status === 'fulfilled' && events.value.length === 256)
      )
        timer = setTimeout(tick, done ? 400 : 1800)
    }
    void tick()
    if (
      !['complete', 'failed', 'cancelled', 'interrupted'].includes(
        end.current || '',
      )
    ) {
      subscribeJob(id, eventStateRef.current.after, consume)
        .then((stop) => {
          if (live) unsubscribe = stop
          else stop()
        })
        .catch(() => {})
    }
    return () => {
      live = false
      if (timer != null) clearTimeout(timer)
      unsubscribe?.()
    }
  }, [id, active, status])

  const hasBuildup = useMemo(
    () => Object.values(frames).some((data) => data?.kind === 'layer_buildup'),
    [frames],
  )

  const accessible = useMemo(
    () =>
      Object.entries(frames)
        .filter(([key, data]) => {
          if (key === 'original' || key === 'source' || data.crop) return false
          if (hasBuildup) return data.kind === 'layer_buildup' || key === 'final'
          return true
        })
        .sort(([a, da], [b, db]) => {
          if (hasBuildup) {
            const oa = typeof da.order === 'number' ? da.order : a === 'final' ? 1e9 : 0
            const ob = typeof db.order === 'number' ? db.order : b === 'final' ? 1e9 : 0
            return oa - ob
          }
          return a === 'final' ? 1 : b === 'final' ? -1 : 0
        }),
    [frames, hasBuildup],
  )

  const root = '/jobs/' + id + '/replay/'
  const buildupPathsKey = useMemo(
    () =>
      hasBuildup && id
        ? accessible
            .filter(([, d]) => d?.kind === 'layer_buildup' && d?.src)
            .map(([, d]) => root + d.src)
            .join('|')
        : '',
    [accessible, hasBuildup, id, root],
  )

  // Track preloaded blob URLs per buildupPathsKey and pause fetching while hidden (!active).
  const preloadedMapRef = useRef<{ key: string; map: Record<string, string> }>({ key: '', map: {} })
  useEffect(() => {
    const owned = preloadedMapRef.current.map
    preloadedMapRef.current = { key: buildupPathsKey, map: {} }
    for (const u of Object.values(owned)) URL.revokeObjectURL(u)
    setPreloaded({})
    return () => {
      const current = preloadedMapRef.current.map
      preloadedMapRef.current = { key: '', map: {} }
      for (const u of Object.values(current)) URL.revokeObjectURL(u)
    }
  }, [buildupPathsKey])

  useEffect(() => {
    if (!active || !buildupPathsKey) return
    let live = true
    const paths = buildupPathsKey
      .split('|')
      .filter((p) => Boolean(p) && !preloadedMapRef.current.map[p])
    if (!paths.length) return

    void (async () => {
      const BATCH = 4
      for (let i = 0; i < paths.length && live; i += BATCH) {
        const chunk = paths.slice(i, i + BATCH)
        const settled = await Promise.allSettled(
          chunk.map(async (p) => {
            const raw = await bytes(p)
            if (!live) return null
            const url = blobUrl(raw, 'image/webp')
            const img = new Image()
            img.src = url
            try {
              await img.decode()
            } catch {
              /* Fallback to browser decode on paint */
            }
            return [p, url] as const
          }),
        )
        if (!live || preloadedMapRef.current.key !== buildupPathsKey) {
          for (const item of settled) {
            if (item.status === 'fulfilled' && item.value) URL.revokeObjectURL(item.value[1])
          }
          break
        }
        let added = false
        for (const item of settled) {
          if (item.status === 'fulfilled' && item.value) {
            const [p, url] = item.value
            if (preloadedMapRef.current.map[p]) {
              URL.revokeObjectURL(url)
            } else {
              preloadedMapRef.current.map[p] = url
              added = true
            }
          }
        }
        if (added) setPreloaded({ ...preloadedMapRef.current.map })
      }
    })()

    return () => {
      live = false
    }
  }, [buildupPathsKey, active])

  const index =
    cursor === null
      ? Math.max(0, accessible.length - 1)
      : Math.min(cursor, Math.max(0, accessible.length - 1))
  const indexRef = useRef(index)
  indexRef.current = index
  const frame = accessible[index]?.[1]
  const framePath = frame?.src ? root + frame.src : undefined
  const source = frames.source
  const fitFrame = [frames.final, frames.first, frame].find((f) =>
    f?.src && source?.kind === 'aligned_source' &&
    source.coordinate_space === 'working' && f.coordinate_space === 'working' &&
    !f.crop && f.width === source.width && f.height === source.height &&
    (f.kind === 'independent_readback' || f.kind === 'first_native_readback' || f.kind === 'solver_preview'),
  )
  const regions: Data[] = Object.entries(regionsMap)
    .map(([key, value]): Data => ({ id: key, ...(value as Data) }))
    .filter((r) => Array.isArray(r.focus_bbox) && r.focus_bbox.length === 4)

  useEffect(() => {
    if (!playing || !active) return
    const intervalMs = hasBuildup ? 170 : 650
    const timer = setInterval(() => {
      const next = indexRef.current + 1
      if (next >= accessible.length) {
        setPlaying(false)
        setCursor(Math.max(0, accessible.length - 1))
      } else {
        setCursor(next)
      }
    }, intervalMs)
    return () => clearInterval(timer)
  }, [playing, active, accessible.length, hasBuildup])

  const totalLayers =
    typeof frame?.total_layers === 'number'
      ? frame.total_layers
      : typeof frames.final?.layers === 'number'
        ? frames.final.layers
        : undefined
  const currentLayers =
    typeof frame?.layers === 'number' ? frame.layers : undefined
  const currentPct =
    typeof frame?.pct === 'number' ? frame.pct : undefined

  return {
    selectedFrame: accessible[index]?.[0],
    frame: framePath,
    cachedFrameUrl: framePath ? preloaded[framePath] : undefined,
    original: frames.source?.src ? root + frames.source.src : undefined,
    workingAspect: source?.width > 0 && source?.height > 0 ? source.width / source.height : undefined,
    native: fitFrame ? root + fitFrame.src : undefined,
    nativeStage: fitFrame?.kind,
    isLayerBuildup: hasBuildup,
    currentLayers,
    totalLayers,
    currentPct,
    atEnd: accessible.length === 0 || index >= accessible.length - 1,
    regions,
    frames: accessible.length,
    index,
    sequence,
    playing,
    seek: (n: number) => {
      setCursor(n)
      setPlaying(false)
    },
    snapToEnd: () => {
      setPlaying(false)
      setCursor(null)
    },
    play: () => {
      if (!playing && index >= accessible.length - 1) setCursor(0)
      setPlaying((v) => !v)
    },
  }
}
