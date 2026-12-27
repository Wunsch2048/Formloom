import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError, api, blobUrl, bytes } from './api'

export type MarkProgress = {
  stage?: string | null
  route?: string | null
  step?: number | null
  total_steps?: number | null
  layers?: number | null
  eta_seconds?: number | null
  live_seq?: number | null
  live_step?: number | null
}

export type MarkReplayFrame = {
  layers: number
  url: string
}

export type MarkReplayManifest = {
  job_id: string
  revision: number
  group_sha256?: string
  width?: number
  height?: number
  total_layers: number
  sampling?: string
  frames: MarkReplayFrame[]
}

type DisplayedReplayFrame = {
  jobId: string
  revision: number
  index: number
  layers: number
  url: string
}

export const MARK_STAGE_LABELS: Record<string, string> = {
  queued: '排队等待中',
  prepare: '准备输入素材',
  compact_probe: '尝试快速生成',
  generate: '正在生成图形',
  cpu_cover: 'CPU 图形生成中',
  arbitrate: '挑选最佳效果',
  cuda_prepare: '准备生成',
  cuda_optimize: '迭代优化中',
  vulkan_prepare: 'Vulkan 准备生成',
  vulkan_optimize: 'Vulkan 迭代优化中',
  package: '打包游戏贴图组',
  verify: '成品质量检查',
  recovery: '小图优化模式',
  complete: '生成完成',
  failed: '生成失败',
  cancelled: '已取消',
}

export function describeMarkStage(stage?: string | null, status?: string | null, route?: string | null): string {
  // Older Vulkan workers shared CUDA stage IDs. Use the job's own route for those records.
  if (stage === 'cuda_prepare' || stage === 'cuda_optimize') {
    const prefix = route === 'vulkan' ? 'Vulkan ' : route === 'cuda' ? 'CUDA ' : ''
    return prefix + MARK_STAGE_LABELS[stage]
  }
  if (stage && MARK_STAGE_LABELS[stage]) return MARK_STAGE_LABELS[stage]
  if (status === 'queued') return '排队等待中'
  if (status === 'running') return '正在生成图形'
  if (status === 'complete') return '生成完成'
  if (status === 'failed') return '生成失败'
  if (status === 'cancelled') return '已取消'
  return '等待任务状态'
}

async function decodeImageUrl(url: string): Promise<void> {
  const img = new Image()
  img.src = url
  try {
    await img.decode()
    if (img.naturalWidth <= 0 || img.naturalHeight <= 0) {
      throw new Error('empty decoded replay image')
    }
  } catch (err) {
    // Only fall back to onload if the image actually finished loading with valid pixels;
    // reject cleanly on corrupted bytes or onerror so bad images are never marked displayed.
    await new Promise<void>((resolve, reject) => {
      if (img.complete) {
        if (img.naturalWidth > 0 && img.naturalHeight > 0) resolve()
        else reject(err instanceof Error ? err : new Error('corrupted replay image'))
        return
      }
      img.onload = () => {
        if (img.naturalWidth > 0 && img.naturalHeight > 0) resolve()
        else reject(new Error('empty replay image'))
      }
      img.onerror = () => reject(new Error('corrupted replay image'))
    })
  }
}

export function useMarkPlayback({
  jobId,
  status,
  progress,
  deliver,
  revision,
  active = true,
}: {
  jobId: string | undefined
  status: string | undefined
  progress: MarkProgress | undefined
  deliver: boolean
  revision: number
  active?: boolean
}) {
  const running = status === 'queued' || status === 'running'
  const activeKey = `${jobId || ''}@${revision}`

  // ── 1. Live preview during generation ──────────────────────────────────────
  const [livePreview, setLivePreview] = useState<{
    jobId: string
    seq: number
    step: number | null
    url: string
  } | null>(null)
  const liveUrlRef = useRef<string | null>(null)
  const liveReqKeyRef = useRef('')
  const activeJobRef = useRef(jobId)
  activeJobRef.current = jobId
  const activeKeyRef = useRef(activeKey)
  activeKeyRef.current = activeKey

  const clearLivePreview = useCallback(() => {
    liveReqKeyRef.current = ''
    if (liveUrlRef.current) {
      URL.revokeObjectURL(liveUrlRef.current)
      liveUrlRef.current = null
    }
    setLivePreview(null)
  }, [])

  useEffect(() => () => {
    if (liveUrlRef.current) {
      URL.revokeObjectURL(liveUrlRef.current)
      liveUrlRef.current = null
    }
  }, [])

  const liveSeq = typeof progress?.live_seq === 'number' && progress.live_seq > 0 ? progress.live_seq : null
  const liveStep = typeof progress?.live_step === 'number' ? progress.live_step : null
  const liveStepRef = useRef<number | null>(liveStep)
  liveStepRef.current = liveStep

  useEffect(() => {
    if (!jobId || !running || liveSeq == null) {
      clearLivePreview()
      return
    }
    if (!active) return
    const reqKey = `${jobId}#${liveSeq}`
    if (liveReqKeyRef.current === reqKey) return

    let cancelled = false
    const reqJob = jobId
    const reqSeq = liveSeq
    const reqStep = liveStepRef.current

    void bytes(`/module-c/jobs/${encodeURIComponent(reqJob)}/live-preview.png?seq=${reqSeq}`)
      .then((data) => {
        if (cancelled || activeJobRef.current !== reqJob) return
        if (!data || data.length === 0) return // 204 No Content
        const nextUrl = blobUrl(data, 'image/png')
        liveReqKeyRef.current = reqKey
        setLivePreview((prev) => {
          if (prev && prev.jobId === reqJob && prev.seq > reqSeq) {
            URL.revokeObjectURL(nextUrl)
            return prev
          }
          if (liveUrlRef.current && liveUrlRef.current !== nextUrl) {
            URL.revokeObjectURL(liveUrlRef.current)
          }
          liveUrlRef.current = nextUrl
          return { jobId: reqJob, seq: reqSeq, step: reqStep, url: nextUrl }
        })
      })
      .catch(() => {
        // Ignore transient 204/404 or network blips; next live_seq will refresh.
      })

    return () => {
      cancelled = true
    }
  }, [jobId, running, liveSeq, active, clearLivePreview])

  // ── 2. Completed native layer buildup replay ───────────────────────────────
  const [manifest, setManifest] = useState<MarkReplayManifest | null>(null)
  const [indexState, setIndexState] = useState<{ key: string; value: number }>({ key: '', value: 0 })
  const [playingKey, setPlayingKey] = useState<string | null>(null)
  const [displayedFrame, setDisplayedFrame] = useState<DisplayedReplayFrame | null>(null)
  const [loadingTargetKey, setLoadingTargetKey] = useState<string | null>(null)
  const [frameError, setFrameError] = useState<string | null>(null)
  const [retryNonce, setRetryNonce] = useState(0)

  const frameCacheRef = useRef<Map<string, string>>(new Map())
  const playingKeyRef = useRef<string | null>(null)
  playingKeyRef.current = playingKey
  const indexStateRef = useRef(indexState)
  indexStateRef.current = indexState
  const displayedFrameRef = useRef<DisplayedReplayFrame | null>(null)
  displayedFrameRef.current = displayedFrame

  const clearReplayCache = useCallback(() => {
    for (const url of frameCacheRef.current.values()) {
      URL.revokeObjectURL(url)
    }
    frameCacheRef.current.clear()
    setDisplayedFrame(null)
    setLoadingTargetKey(null)
    setFrameError(null)
  }, [])

  useEffect(() => () => {
    for (const url of frameCacheRef.current.values()) {
      URL.revokeObjectURL(url)
    }
    frameCacheRef.current.clear()
  }, [])

  // Pause autoplay when tab/page becomes inactive
  useEffect(() => {
    if (!active) {
      setPlayingKey(null)
    }
  }, [active])

  // Reset cache & manifest only when target job/revision/deliver changes
  useEffect(() => {
    setPlayingKey(null)
    clearReplayCache()
    setManifest(null)
  }, [deliver, jobId, revision, clearReplayCache])

  const hasActiveManifest = Boolean(
    deliver && manifest && manifest.job_id === jobId && manifest.revision === revision,
  )

  // Fetch replay manifest only when active (pauses in background tabs/other pages)
  useEffect(() => {
    if (!active || !deliver || !jobId || hasActiveManifest) return
    let cancelled = false
    const reqJob = jobId
    const reqRev = revision
    const reqKey = `${reqJob}@${reqRev}`
    const path = `/module-c/jobs/${encodeURIComponent(reqJob)}/replay/frames.json?revision=${reqRev}`
    void api<MarkReplayManifest>(path)
      .then((data) => {
        if (cancelled || activeKeyRef.current !== reqKey) return
        if (!data || data.job_id !== reqJob || !Array.isArray(data.frames) || data.frames.length === 0) {
          setManifest(null)
          return
        }
        setManifest({ ...data, revision: reqRev })
        setIndexState({ key: reqKey, value: data.frames.length - 1 })
      })
      .catch(() => {
        if (!cancelled && activeKeyRef.current === reqKey) {
          setManifest(null)
        }
      })
    return () => {
      cancelled = true
    }
  }, [active, deliver, jobId, revision, hasActiveManifest])

  // Synchronously gate ALL replay state by current jobId + revision so switching
  // tasks NEVER flashes stale frames, stale layer counts, or stale playback state.
  const activeManifest =
    deliver && manifest && manifest.job_id === jobId && manifest.revision === revision
      ? manifest
      : null
  const frames = activeManifest?.frames ?? []
  const lastIndex = Math.max(0, frames.length - 1)
  const rawIndex = indexState.key === activeKey ? indexState.value : lastIndex
  const clampedIndex = frames.length ? Math.max(0, Math.min(lastIndex, rawIndex)) : 0
  const atEnd = frames.length === 0 || clampedIndex >= lastIndex
  const playing = playingKey === activeKey && frames.length > 1
  const currentFrame = frames[clampedIndex]
  const targetLayers = currentFrame?.layers ?? activeManifest?.total_layers ?? null
  const totalLayers = activeManifest?.total_layers ?? null

  const activeDisplayedFrame =
    !atEnd &&
    displayedFrame &&
    displayedFrame.jobId === jobId &&
    displayedFrame.revision === revision
      ? displayedFrame
      : null

  // The layer count and URL MUST strictly match the image actually rendered on screen:
  // - If we have a decoded prefix frame for the current job/revision, show it & its layers.
  // - Otherwise the <img> is showing the final delivered readback, so report totalLayers (never targetLayers!).
  const showingPrefix = Boolean(activeDisplayedFrame)
  const displayedUrl = activeDisplayedFrame ? activeDisplayedFrame.url : null
  const displayedLayers = activeDisplayedFrame
    ? activeDisplayedFrame.layers
    : totalLayers
  const isCurrentFrameReady = atEnd || Boolean(activeDisplayedFrame && activeDisplayedFrame.index === clampedIndex)
  const targetFrameKey = currentFrame ? `${activeKey}#${clampedIndex}` : ''
  const loadingFrame = !atEnd && loadingTargetKey === targetFrameKey && !isCurrentFrameReady

  // Fetch & decode the target replay frame (with 503 Retry-After handling)
  useEffect(() => {
    if (!active) {
      setLoadingTargetKey(null)
      return
    }
    if (!deliver || !jobId || !activeManifest || !currentFrame || atEnd) {
      setLoadingTargetKey(null)
      if (atEnd) {
        setDisplayedFrame(null)
        setFrameError(null)
      }
      return
    }
    const reqJob = jobId
    const reqRev = revision
    const reqKey = activeKey
    const reqIndex = clampedIndex
    const reqLayers = currentFrame.layers
    const targetUrl = currentFrame.url
    const frameKey = `${reqKey}#${reqIndex}`

    const cached = frameCacheRef.current.get(targetUrl)
    if (cached) {
      setDisplayedFrame({
        jobId: reqJob,
        revision: reqRev,
        index: reqIndex,
        layers: reqLayers,
        url: cached,
      })
      setFrameError(null)
      setLoadingTargetKey(null)
      return
    }

    let cancelled = false
    let retryTimer: number | null = null
    setLoadingTargetKey(frameKey)
    setFrameError(null)

    const fetchFrame = (attempt: number) => {
      void bytes(targetUrl)
        .then(async (data) => {
          if (cancelled || activeKeyRef.current !== reqKey) return
          if (!data || data.length === 0) throw new Error('empty replay frame')
          const url = blobUrl(data, 'image/png')
          try {
            await decodeImageUrl(url)
          } catch (decodeErr) {
            URL.revokeObjectURL(url)
            throw decodeErr
          }
          if (cancelled || activeKeyRef.current !== reqKey) {
            URL.revokeObjectURL(url)
            return
          }
          const prev = frameCacheRef.current.get(targetUrl)
          if (prev && prev !== url) URL.revokeObjectURL(prev)
          frameCacheRef.current.set(targetUrl, url)
          setDisplayedFrame({
            jobId: reqJob,
            revision: reqRev,
            index: reqIndex,
            layers: reqLayers,
            url,
          })
          setFrameError(null)
          setLoadingTargetKey((cur) => (cur === frameKey ? null : cur))
        })
        .catch((err) => {
          if (cancelled || activeKeyRef.current !== reqKey) return
          if (err instanceof ApiError && err.status === 503 && attempt < 8) {
            retryTimer = window.setTimeout(() => fetchFrame(attempt + 1), 1000)
            return
          }
          // Failed to load target frame: keep showing the last valid image, stop autoplay,
          // surface a concise hint, and realign index to the actually displayed image.
          setLoadingTargetKey((cur) => (cur === frameKey ? null : cur))
          setPlayingKey((cur) => (cur === reqKey ? null : cur))
          setFrameError('回放帧暂不可用，已对齐当前画面')
          const shown = displayedFrameRef.current
          const fallbackIndex =
            shown && shown.jobId === reqJob && shown.revision === reqRev
              ? shown.index
              : lastIndex
          setIndexState({ key: reqKey, value: fallbackIndex })
        })
    }
    fetchFrame(0)

    return () => {
      cancelled = true
      if (retryTimer !== null) window.clearTimeout(retryTimer)
    }
  }, [active, deliver, jobId, revision, activeKey, activeManifest, currentFrame, clampedIndex, lastIndex, atEnd, retryNonce])

  // Frame-gated autoplay: ONLY start the 420ms dwell timer AFTER the current frame
  // has actually been fetched, decoded, and painted on screen. Stop immediately on lastIndex.
  useEffect(() => {
    if (!active || !playing || frames.length < 2 || !isCurrentFrameReady) return
    if (clampedIndex >= lastIndex) {
      setPlayingKey(null)
      return
    }
    const timer = window.setTimeout(() => {
      const next = Math.min(lastIndex, clampedIndex + 1)
      setIndexState({ key: activeKey, value: next })
      if (next >= lastIndex) {
        setPlayingKey(null)
      }
    }, 420)
    return () => window.clearTimeout(timer)
  }, [active, playing, frames.length, isCurrentFrameReady, activeKey, lastIndex, clampedIndex])

  const seek = useCallback((nextIndex: number) => {
    setPlayingKey(null)
    setFrameError(null)
    setIndexState({
      key: activeKeyRef.current,
      value: Math.max(0, Math.min(Math.max(0, frames.length - 1), nextIndex)),
    })
    setRetryNonce((n) => n + 1)
  }, [frames.length])

  const snapToEnd = useCallback(() => {
    setPlayingKey(null)
    setFrameError(null)
    setIndexState({
      key: activeKeyRef.current,
      value: Math.max(0, frames.length - 1),
    })
  }, [frames.length])

  const togglePlay = useCallback(() => {
    if (frames.length < 2) return
    const key = activeKeyRef.current
    if (playingKeyRef.current === key) {
      setPlayingKey(null)
      return
    }
    setFrameError(null)
    const cur = indexStateRef.current.key === key ? indexStateRef.current.value : lastIndex
    setIndexState({ key, value: cur >= lastIndex ? 0 : cur })
    setRetryNonce((n) => n + 1)
    setPlayingKey(key)
  }, [frames.length, lastIndex])

  const hasReliableSteps =
    typeof progress?.step === 'number' &&
    typeof progress?.total_steps === 'number' &&
    progress.total_steps > 0
  const stepPct = hasReliableSteps
    ? Math.max(0, Math.min(100, Math.round((progress!.step! / progress!.total_steps!) * 100)))
    : null

  return {
    running,
    stageLabel: describeMarkStage(progress?.stage, status, progress?.route),
    stageCode: progress?.stage ?? null,
    route: progress?.route ?? null,
    step: hasReliableSteps ? progress!.step! : null,
    totalSteps: hasReliableSteps ? progress!.total_steps! : null,
    stepPct,
    activeLayers: typeof progress?.layers === 'number' && progress.layers > 0 ? progress.layers : null,
    etaSeconds: typeof progress?.eta_seconds === 'number' && progress.eta_seconds > 0 ? progress.eta_seconds : null,
    liveUrl: running && livePreview && livePreview.jobId === jobId ? livePreview.url : null,
    liveStep: running && livePreview && livePreview.jobId === jobId ? livePreview.step : null,
    frames,
    index: clampedIndex,
    atEnd,
    playing,
    loadingFrame,
    frameError,
    showingPrefix,
    frameUrl: displayedUrl,
    currentLayers: displayedLayers,
    targetLayers,
    totalLayers,
    seek,
    snapToEnd,
    togglePlay,
  }
}
