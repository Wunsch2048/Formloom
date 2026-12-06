import { useEffect, useMemo, useRef, useState } from 'react'
import { api, blobUrl, bytes, subscribeJob } from './api'
import type { Data } from './types'

export function useReplay(id: string | undefined, status: string | undefined) {
  const [snapshot, setSnapshot] = useState<{id?: string; frames: Data; regions: Data}>({ frames: {}, regions: {} }),
    [sequence, setSequence] = useState<Data[]>([])
  const frames = id && snapshot.id === id ? snapshot.frames : {}
  const regionsMap = id && snapshot.id === id ? snapshot.regions : {}
  const [cursor, setCursor] = useState<number | null>(null),
    [playing, setPlaying] = useState(false),
    [preloaded, setPreloaded] = useState<Record<string, string>>({})
  const end = useRef(status)
  const prevStatus = useRef(status)
  end.current = status

  useEffect(() => {
    setSnapshot({ frames: {}, regions: {} })
    setSequence([])
    setCursor(null)
    setPlaying(false)
    if (!id) return
    let live = true,
      after = 0,
      unsubscribe: (() => void) | undefined,
      timer: ReturnType<typeof setTimeout>
    let log: Data[] = [],
      finalChecks = 0
    const route = '/jobs/' + id
    function consume(event: Data) {
      if (!live) return
      if (Array.isArray(event)) {
        event.forEach(consume)
        return
      }
      const seq = Number(event.seq)
      if (!Number.isInteger(seq) || seq <= 0 || log.some((e) => e.seq === seq))
        return
      log = [...log, event].sort((a, b) => a.seq - b.seq)
      setSequence(log)
    }
    async function tick() {
      const [events, images, regions] = await Promise.allSettled([
        api<Data[]>(route + '/events?after=' + after),
        api(route + '/replay/frames.json'),
        api(route + '/replay/regions.json'),
      ])
      if (!live) return
      if (events.status === 'fulfilled') {
        events.value.forEach(consume)
        after = events.value.at(-1)?.seq ?? after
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
      subscribeJob(id, 0, consume)
        .then((stop) => {
          if (live) unsubscribe = stop
          else stop()
        })
        .catch(() => {})
    }
    return () => {
      live = false
      clearTimeout(timer)
      unsubscribe?.()
    }
  }, [id])

  useEffect(() => {
    const was = prevStatus.current
    prevStatus.current = status
    if (!id || status !== 'complete') return
    if (was !== 'complete') {
      setCursor(null)
      setPlaying(false)
    }
    let live = true,
      tries = 0,
      timer: ReturnType<typeof setTimeout>
    const route = '/jobs/' + id
    async function refreshFinal() {
      const [images, regions] = await Promise.allSettled([
        api(route + '/replay/frames.json'),
        api(route + '/replay/regions.json'),
      ])
      if (!live) return
      if (images.status === 'fulfilled' || regions.status === 'fulfilled') {
        setSnapshot((old) => ({
          id,
          frames: images.status === 'fulfilled' ? images.value : (old.id === id ? old.frames : {}),
          regions: regions.status === 'fulfilled' ? regions.value : (old.id === id ? old.regions : {}),
        }))
      }
      if ((images.status !== 'fulfilled' || !images.value.final) && tries++ < 15) {
        timer = setTimeout(refreshFinal, 400)
      }
    }
    void refreshFinal()
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [id, status])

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

  // Preload lightweight layer-buildup WebP frames so scrubbing and playback are 0ms flicker-free.
  useEffect(() => {
    if (!buildupPathsKey) {
      setPreloaded({})
      return
    }
    let live = true
    const urls: string[] = []
    const map: Record<string, string> = {}
    const paths = buildupPathsKey.split('|').filter(Boolean)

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
        if (!live) {
          for (const item of settled) {
            if (item.status === 'fulfilled' && item.value) URL.revokeObjectURL(item.value[1])
          }
          break
        }
        let added = false
        for (const item of settled) {
          if (item.status === 'fulfilled' && item.value) {
            const [p, url] = item.value
            urls.push(url)
            map[p] = url
            added = true
          }
        }
        if (added) setPreloaded({ ...map })
      }
    })()

    return () => {
      live = false
      for (const u of urls) URL.revokeObjectURL(u)
      setPreloaded({})
    }
  }, [buildupPathsKey])

  const index =
    cursor === null
      ? Math.max(0, accessible.length - 1)
      : Math.min(cursor, Math.max(0, accessible.length - 1))
  const frame = accessible[index]?.[1]
  const framePath = frame?.src ? root + frame.src : undefined
  const source = frames.source
  const [timeline, setTimeline] = useState<{ id: string; frame?: Data }>()
  useEffect(() => {
    if (!id || !source?.src) return
    let current = true
    api(root + 'timeline.json').then((data) => {
      if (current) setTimeline({ id, frame: data.framing })
    }).catch(() => { if (current) setTimeline({ id }) })
    return () => { current = false }
  }, [id, root, source?.src, status])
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
    if (!playing) return
    const intervalMs = hasBuildup ? 170 : 650
    const timer = setInterval(
      () =>
        setCursor((i) => {
          const next = (i ?? -1) + 1
          if (next >= accessible.length) {
            setPlaying(false)
            return Math.max(0, accessible.length - 1)
          }
          return next
        }),
      intervalMs,
    )
    return () => clearInterval(timer)
  }, [playing, accessible.length, hasBuildup])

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
    framing: timeline?.id === id ? timeline?.frame : undefined,
    framingLoading: !!id && !!source?.src && timeline?.id !== id,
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
