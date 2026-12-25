/**
 * Collapsible Quick Asset Stamp Tray for the 3D Livery Editor (涂装编辑器).
 *
 * Provides 1-click stamping without opening the full InsertAssetModal:
 * - Tab 1: 「★ 常用收藏」 — Live starred stickers from `useFavoriteStickers()`
 * - Tab 2: 「本车素材」 — Current project's accepted portrait faces, delivery marks/portraits,
 *   and recent completed jobs via existing read-only backend endpoints (`/projects/{id}`, `/jobs`).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, blobUrl, bytes } from '../api'
import { useFavoriteStickers, type FavoriteStickerItem } from '../favoriteAssets'
import { useApp } from '../store'
import type { Data } from '../types'
import { Icon } from '../ui'

export type QuickAssetTrayTab = 'favorites' | 'project'

export interface QuickProjectAsset {
  key: string
  title: string
  kind: 'project_face' | 'portrait_job' | 'module_c'
  badge: string
  meta: string
  thumbUrl?: string | null
  portraitJobId?: string | null
  /** Standard source payload accepted by `importSourceIntoSection()` */
  source: Data
  projectId?: string | null
  carOrdinal?: number | null
}

export interface QuickAssetTrayProps {
  open: boolean
  onClose: () => void
  projectId?: string | null
  carOrdinal?: number | null
  account?: string | null
  onStampFavoriteSticker: (item: FavoriteStickerItem) => void
  onOpenInsertModal: () => void
  onStampProjectAsset?: (asset: QuickProjectAsset) => void
  /** Optional busy flag while host is importing a stamped asset */
  busy?: boolean
  /** Optional label for the currently active target face (e.g. '左车身') */
  activeSectionLabel?: string
  className?: string
}

const FACE_LABELS: Record<string, string> = {
  left: '左面立绘',
  right: '右面立绘',
  top: '顶面立绘',
  top_rear: '车顶立绘',
  hood: '引擎盖立绘',
  front: '前脸立绘',
  rear: '车尾立绘',
}

const replayThumbCache = new Map<string, string | null>()

async function resolvePortraitReplayThumbUrl(jobId: string): Promise<string | null> {
  if (replayThumbCache.has(jobId)) {
    return replayThumbCache.get(jobId) ?? null
  }
  try {
    const res = await api<Data>(`/jobs/${encodeURIComponent(jobId)}/replay/frames.json`)
    let srcPath = ''
    if (res && typeof res === 'object' && !Array.isArray(res)) {
      if (typeof res.final?.src === 'string') {
        srcPath = res.final.src
      } else if (typeof res.first?.src === 'string') {
        srcPath = res.first.src
      } else if (Array.isArray(res.frames)) {
        const last = res.frames[res.frames.length - 1]
        srcPath = typeof last === 'string' ? last : typeof last?.src === 'string' ? last.src : ''
      } else {
        const vals = Object.values(res) as Data[]
        for (let i = vals.length - 1; i >= 0; i--) {
          if (typeof vals[i]?.src === 'string') {
            srcPath = vals[i].src
            break
          }
        }
      }
    } else if (Array.isArray(res)) {
      const last = res[res.length - 1]
      srcPath = typeof last === 'string' ? last : typeof last?.src === 'string' ? last.src : ''
    }
    const resolved = srcPath
      ? `/jobs/${encodeURIComponent(jobId)}/replay/${srcPath.replace(/^\/+/, '')}`
      : null
    replayThumbCache.set(jobId, resolved)
    return resolved
  } catch {
    replayThumbCache.set(jobId, null)
    return null
  }
}

/**
 * Helper to convert a `FavoriteStickerItem` into the backend `importSourceIntoSection()` source shape.
 */
export function favoriteStickerToImportSource(item: FavoriteStickerItem): Data {
  return {
    kind: 'vinyl_library',
    groups: [
      {
        account: item.account,
        slot: item.slot,
        revision: item.revision || null,
        live_revision: item.liveRevision || null,
      },
    ],
  }
}

function clearGlobalTooltips(): void {
  window.dispatchEvent(new CustomEvent('formloom:clear-tooltip'))
}

function resolveFavoriteThumbUrl(item: FavoriteStickerItem): string | null {
  if (item.thumbUrl) return item.thumbUrl
  if (item.account && item.slot && item.revision) {
    return `/vinyl-library/${encodeURIComponent(item.account)}/${encodeURIComponent(item.slot)}/${encodeURIComponent(item.revision)}/thumbnail`
  }
  return null
}

function TrayLazyThumb({
  url,
  portraitJobId,
  alt,
}: {
  url?: string | null
  portraitJobId?: string | null
  alt: string
}) {
  const hostRef = useRef<HTMLSpanElement>(null)
  const [visible, setVisible] = useState(false)
  const [src, setSrc] = useState('')
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    const el = hostRef.current
    if (!el || visible) return
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisible(true)
          io.disconnect()
        }
      },
      { rootMargin: '120px' },
    )
    io.observe(el)
    return () => io.disconnect()
  }, [visible])

  useEffect(() => {
    if (!visible) {
      setSrc('')
      setFailed(false)
      return
    }
    if (!url && !portraitJobId) {
      setSrc('')
      setFailed(true)
      return
    }
    setSrc('')
    setFailed(false)
    let alive = true
    let objectUrl = ''
    void (async () => {
      const targetUrl =
        url || (portraitJobId ? await resolvePortraitReplayThumbUrl(portraitJobId) : null)
      if (!alive) return
      if (!targetUrl) {
        setFailed(true)
        return
      }
      const raw = await bytes(targetUrl)
      if (!alive) return
      objectUrl = blobUrl(raw, 'image/png')
      setSrc(objectUrl)
    })().catch(() => {
      if (alive) {
        setSrc('')
        setFailed(true)
      }
    })
    return () => {
      alive = false
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [url, portraitJobId, visible])

  if (!failed && src) {
    return (
      <img
        src={src}
        alt={alt}
        draggable={false}
        style={{
          width: '100%',
          height: '100%',
          objectFit: 'contain',
          display: 'block',
        }}
      />
    )
  }
  return (
    <span
      ref={hostRef}
      style={{
        fontSize: 10.5,
        color: 'var(--text-3)',
        userSelect: 'none',
      }}
    >
      {failed ? '无预览' : '…'}
    </span>
  )
}

function projectCarOrdinal(proj: Data | null | undefined): number | null {
  if (!proj || typeof proj !== 'object') return null
  const n = Number(proj.car_ordinal ?? proj.vehicle?.ordinal ?? proj.car?.ordinal ?? 0)
  return Number.isFinite(n) && n > 0 ? n : null
}

function extractProjectFaceAssets(
  proj: Data | null | undefined,
  badgeLabel: string,
): QuickProjectAsset[] {
  if (!proj?.id || !proj.faces || typeof proj.faces !== 'object') return []
  const projId = String(proj.id)
  const projOrdinal = projectCarOrdinal(proj)
  const out: QuickProjectAsset[] = []
  for (const [side, face] of Object.entries(proj.faces as Record<string, Data>)) {
    if (!face?.accepted?.job_id && !face?.accepted?.job) continue
    const layers = face.accepted?.layers
    out.push({
      key: `pf:${projId}:${side}`,
      title: `${proj.name || '当前工程'} · ${FACE_LABELS[side] || side}`,
      kind: 'project_face',
      badge: badgeLabel,
      meta: layers ? `${layers} 层` : '已采纳',
      thumbUrl: `/projects/${encodeURIComponent(projId)}/faces/${encodeURIComponent(side)}/delivery-preview?revision=${proj.revision ?? 0}`,
      source: { kind: 'project_face', project: projId, side },
      projectId: projId,
      carOrdinal: projOrdinal,
    })
  }
  return out
}

export function QuickAssetTray({
  open,
  onClose,
  projectId = null,
  carOrdinal = null,
  account = null,
  onStampFavoriteSticker,
  onOpenInsertModal,
  onStampProjectAsset,
  busy = false,
  activeSectionLabel,
  className = '',
}: QuickAssetTrayProps) {
  const { project: appProject, items: appDeliveries } = useApp()
  const favoriteStickers = useFavoriteStickers()

  const [tab, setTab] = useState<QuickAssetTrayTab>('favorites')
  const [remoteProject, setRemoteProject] = useState<Data | null>(null)
  const [jobsList, setJobsList] = useState<Data[]>([])
  const [loadingProjectAssets, setLoadingProjectAssets] = useState(false)
  const [refreshTick, setRefreshTick] = useState(0)

  // Load linked project (if distinct from active workspace project) & completed jobs when tray is open.
  useEffect(() => {
    if (!open) return
    let alive = true
    const needsRemoteProject = Boolean(projectId && appProject?.id !== projectId)

    setLoadingProjectAssets(true)
    const tasks: Array<Promise<void>> = [
      api<Data>('/jobs')
        .then((res) => {
          if (!alive) return
          const rows: Data[] = res?.jobs || res?.items || (Array.isArray(res) ? res : [])
          setJobsList(rows.filter((j) => j.status === 'complete' || j.state === 'complete'))
        })
        .catch(() => {
          if (alive) setJobsList([])
        }),
    ]

    if (needsRemoteProject && projectId) {
      tasks.push(
        api<Data>(`/projects/${encodeURIComponent(projectId)}`)
          .then((proj) => {
            if (alive) setRemoteProject(proj && typeof proj === 'object' ? proj : null)
          })
          .catch(() => {
            if (alive) setRemoteProject(null)
          }),
      )
    } else {
      setRemoteProject(null)
    }

    void Promise.all(tasks).finally(() => {
      if (alive) setLoadingProjectAssets(false)
    })

    return () => {
      alive = false
    }
  }, [open, projectId, appProject?.id, refreshTick])

  const orderedFavorites = useMemo(() => {
    const cleanAccount = (account || '').trim()
    if (!cleanAccount) return favoriteStickers.items
    return [...favoriteStickers.items].sort((a, b) => {
      const aMatch = a.account === cleanAccount ? 0 : 1
      const bMatch = b.account === cleanAccount ? 0 : 1
      if (aMatch !== bMatch) return aMatch - bMatch
      return b.starredAt - a.starredAt
    })
  }, [favoriteStickers.items, account])

  const projectAssets = useMemo<QuickProjectAsset[]>(() => {
    const out: QuickProjectAsset[] = []
    const seen = new Set<string>()
    const pushUnique = (item: QuickProjectAsset) => {
      if (seen.has(item.key)) return
      seen.add(item.key)
      out.push(item)
    }

    // 1. Linked document project faces (highest priority)
    const linkedProj =
      projectId && appProject?.id === projectId
        ? appProject
        : remoteProject?.id === projectId
          ? remoteProject
          : null
    if (linkedProj) {
      for (const item of extractProjectFaceAssets(linkedProj, '本车立绘')) {
        pushUnique(item)
      }
    }

    // 2. Active workspace project faces (highlighted if matching current vehicle)
    if (appProject?.id && appProject.id !== linkedProj?.id) {
      const appOrdinal = projectCarOrdinal(appProject)
      const sameCar = Boolean(carOrdinal && appOrdinal && carOrdinal === appOrdinal)
      for (const item of extractProjectFaceAssets(
        appProject,
        sameCar ? '本车工程' : '当前工程',
      )) {
        pushUnique(item)
      }
    }

    // 3. Ready delivery items (marks & portraits)
    for (const d of appDeliveries || []) {
      const row = d as Data
      const src = row.source as Data | undefined
      if (!src || (src.kind !== 'module_c' && src.kind !== 'portrait_job')) continue
      const jid = String(src.job || '')
      if (!jid) continue
      pushUnique({
        key: `${src.kind}:${jid}`,
        title: String(row.label || row.name || (src.kind === 'module_c' ? '车标成品' : '立绘成品')),
        kind: src.kind,
        badge: src.kind === 'module_c' ? '车标' : '立绘',
        meta: row.layers ? `${row.layers} 层` : '已就绪',
        thumbUrl:
          src.kind === 'module_c'
            ? `/module-c/jobs/${encodeURIComponent(jid)}/readback-320.png`
            : null,
        portraitJobId: src.kind === 'portrait_job' ? jid : null,
        source: { kind: src.kind, job: jid },
        projectId: typeof row.project === 'string' ? row.project : null,
        carOrdinal: null,
      })
    }

    // 4. Recent completed portrait jobs from /jobs (prioritizing same project/vehicle)
    const sortedJobs = [...jobsList].sort((a, b) => {
      const aMatch =
        (projectId && (a.project === projectId || a.project_id === projectId)) ||
        (carOrdinal && Number(a.car_ordinal ?? a.vehicle_ordinal ?? 0) === carOrdinal)
          ? 0
          : 1
      const bMatch =
        (projectId && (b.project === projectId || b.project_id === projectId)) ||
        (carOrdinal && Number(b.car_ordinal ?? b.vehicle_ordinal ?? 0) === carOrdinal)
          ? 0
          : 1
      if (aMatch !== bMatch) return aMatch - bMatch
      return Number(b.updated_at ?? b.created_at ?? 0) - Number(a.updated_at ?? a.created_at ?? 0)
    })

    for (const j of sortedJobs) {
      const jid = String(j.id || j.job_id || '')
      if (!jid) continue
      const jProj = typeof j.project === 'string' ? j.project : typeof j.project_id === 'string' ? j.project_id : null
      const jOrd = Number(j.car_ordinal ?? j.vehicle_ordinal ?? 0) || null
      const matched =
        (projectId && jProj === projectId) || (carOrdinal && jOrd === carOrdinal)
      pushUnique({
        key: `portrait_job:${jid}`,
        title: String(j.name || j.label || '立绘成品'),
        kind: 'portrait_job',
        badge: matched ? '本车立绘' : '近期立绘',
        meta: j.layers || j.layer_count ? `${j.layers || j.layer_count} 层` : '已完成',
        portraitJobId: jid,
        source: { kind: 'portrait_job', job: jid },
        projectId: jProj,
        carOrdinal: jOrd,
      })
    }

    return out.slice(0, 40)
  }, [projectId, carOrdinal, appProject, remoteProject, appDeliveries, jobsList])

  const handleStampAsset = useCallback(
    (asset: QuickProjectAsset) => {
      if (busy) return
      clearGlobalTooltips()
      if (onStampProjectAsset) {
        onStampProjectAsset(asset)
      } else {
        onOpenInsertModal()
      }
    },
    [busy, onStampProjectAsset, onOpenInsertModal],
  )

  const handleClose = useCallback(() => {
    clearGlobalTooltips()
    onClose()
  }, [onClose])

  if (!open) return null

  return (
    <aside
      className={`fl-livery3d-quick-tray ${className}`.trim()}
      aria-label="快捷素材盖章托盘"
      style={{
        width: 276,
        maxWidth: 'calc(100vw - 24px)',
        maxHeight: 'min(520px, calc(100vh - 140px))',
        display: 'flex',
        flexDirection: 'column',
        borderRadius: 14,
        border: '1px solid var(--border-strong)',
        background: 'var(--surface-solid)',
        boxShadow: 'var(--shadow-float)',
        overflow: 'hidden',
      }}
    >
      {/* Header */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          padding: '9px 11px',
          borderBottom: '1px solid var(--border)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
          <strong style={{ fontSize: 12.5, color: 'var(--text-1)', whiteSpace: 'nowrap' }}>
            快捷盖章托盘
          </strong>
          {activeSectionLabel && (
            <span
              style={{
                fontSize: 10.5,
                padding: '1px 6px',
                borderRadius: 999,
                background: 'var(--surface-subtle)',
                color: 'var(--text-2)',
                whiteSpace: 'nowrap',
              }}
            >
              {activeSectionLabel}
            </span>
          )}
        </div>
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
          {tab === 'project' && (
            <button
              type="button"
              aria-label="刷新本车素材"
              data-tooltip="刷新工程与近期成品"
              disabled={loadingProjectAssets}
              onClick={() => setRefreshTick((n) => n + 1)}
              style={{
                width: 24,
                height: 24,
                borderRadius: 7,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: 'var(--text-2)',
              }}
            >
              <Icon name="refresh" size={12} />
            </button>
          )}
          <button
            type="button"
            aria-label="收起快捷托盘"
            data-tooltip="收起托盘"
            onClick={handleClose}
            style={{
              width: 24,
              height: 24,
              borderRadius: 7,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: 'var(--text-2)',
            }}
          >
            <Icon name="close" size={13} />
          </button>
        </div>
      </div>

      {/* Compact 2-Tab Switcher */}
      <div
        role="tablist"
        aria-label="快捷素材分类"
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
          gap: 4,
          padding: '8px 10px 6px',
        }}
      >
        {(
          [
            { id: 'favorites', label: '★ 常用收藏', count: orderedFavorites.length },
            { id: 'project', label: '本车素材', count: projectAssets.length },
          ] as const
        ).map((item) => {
          const active = tab === item.id
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setTab(item.id)}
              style={{
                height: 28,
                padding: '0 8px',
                borderRadius: 8,
                border: active
                  ? '1px solid color-mix(in srgb, var(--accent) 40%, var(--border-strong))'
                  : '1px solid var(--border)',
                background: active
                  ? 'color-mix(in srgb, var(--accent) 12%, var(--surface-subtle))'
                  : 'var(--surface-subtle)',
                color: active ? 'var(--text-1)' : 'var(--text-2)',
                fontSize: 11.5,
                fontWeight: active ? 600 : 500,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 5,
                whiteSpace: 'nowrap',
              }}
            >
              <span>{item.label}</span>
              <span
                className="dot-num"
                style={{
                  fontSize: 10,
                  padding: '1px 5px',
                  borderRadius: 999,
                  background: active
                    ? 'color-mix(in srgb, var(--accent) 15%, transparent)'
                    : 'var(--surface-solid)',
                  color: active ? 'var(--text-1)' : 'var(--text-3)',
                }}
              >
                {item.count}
              </span>
            </button>
          )
        })}
      </div>

      {/* Scrollable 2-Column Thumbnail Grid */}
      <div
        style={{
          flex: '1 1 auto',
          minHeight: 160,
          overflowY: 'auto',
          padding: '4px 10px 10px',
        }}
      >
        {tab === 'favorites' ? (
          orderedFavorites.length === 0 ? (
            <div
              style={{
                padding: '24px 10px',
                textAlign: 'center',
                color: 'var(--text-3)',
                fontSize: 11.5,
                lineHeight: 1.6,
              }}
            >
              <div style={{ fontSize: 18, marginBottom: 6, opacity: 0.65 }}>★</div>
              在贴图库给常用署名、号牌框或拉花点 ★ 即可常驻此处
            </div>
          ) : (
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
                gap: 7,
              }}
            >
              {orderedFavorites.map((item) => {
                const thumbUrl = resolveFavoriteThumbUrl(item)
                const isOtherAccount = Boolean(account && item.account && item.account !== account)
                return (
                  <div
                    key={item.key}
                    className="fl-livery3d-quick-card"
                    style={{
                      position: 'relative',
                      borderRadius: 10,
                      border: '1px solid var(--border)',
                      background: 'var(--surface-subtle)',
                      overflow: 'hidden',
                      display: 'flex',
                      flexDirection: 'column',
                    }}
                  >
                    <button
                      type="button"
                      disabled={busy}
                      data-tooltip={`点击盖章插入「${item.name}」`}
                      onClick={() => {
                        clearGlobalTooltips()
                        onStampFavoriteSticker(item)
                      }}
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        width: '100%',
                        textAlign: 'left',
                      }}
                    >
                      <div
                        style={{
                          width: '100%',
                          aspectRatio: '16 / 10',
                          display: 'grid',
                          placeItems: 'center',
                          padding: 6,
                          background:
                            'repeating-conic-gradient(var(--checker-a) 0% 25%, var(--checker-b) 0% 50%) 50% / 12px 12px',
                          overflow: 'hidden',
                        }}
                      >
                        <TrayLazyThumb url={thumbUrl} alt={item.name} />
                      </div>
                      <div
                        style={{
                          padding: '6px 7px',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 2,
                        }}
                      >
                        <strong
                          style={{
                            fontSize: 11.5,
                            fontWeight: 600,
                            color: 'var(--text-1)',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {item.name}
                        </strong>
                        <span
                          style={{
                            fontSize: 10,
                            color: 'var(--text-3)',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {item.layers != null
                            ? `${item.layers} 层`
                            : '点击盖章'}
                          {isOtherAccount ? ' · 跨账号' : ''}
                        </span>
                      </div>
                    </button>
                    <button
                      type="button"
                      aria-label={`取消收藏「${item.name}」`}
                      data-tooltip="取消星标收藏"
                      onClick={(e) => {
                        e.stopPropagation()
                        favoriteStickers.toggle(item)
                      }}
                      style={{
                        position: 'absolute',
                        top: 4,
                        right: 4,
                        width: 20,
                        height: 20,
                        borderRadius: '50%',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        background: 'color-mix(in srgb, var(--surface-solid) 86%, transparent)',
                        border: '1px solid var(--border)',
                        color: 'var(--warn, #f59e0b)',
                        fontSize: 11,
                        lineHeight: 1,
                      }}
                    >
                      ★
                    </button>
                  </div>
                )
              })}
            </div>
          )
        ) : loadingProjectAssets && projectAssets.length === 0 ? (
          <div
            style={{
              padding: '28px 10px',
              textAlign: 'center',
              color: 'var(--text-3)',
              fontSize: 11.5,
            }}
          >
            正在读取工程立绘与车标成品…
          </div>
        ) : projectAssets.length === 0 ? (
          <div
            style={{
              padding: '24px 10px',
              textAlign: 'center',
              color: 'var(--text-3)',
              fontSize: 11.5,
              lineHeight: 1.6,
            }}
          >
            暂无已生成的立绘或车标成品。
            <br />
            在「立绘生图」或「车标字标」完成出图后，即可在此一键盖章上车。
          </div>
        ) : (
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
              gap: 7,
            }}
          >
            {projectAssets.map((asset) => (
              <button
                key={asset.key}
                type="button"
                disabled={busy}
                className="fl-livery3d-quick-card"
                data-tooltip={`点击盖章插入「${asset.title}」`}
                onClick={() => handleStampAsset(asset)}
                style={{
                  position: 'relative',
                  borderRadius: 10,
                  border: '1px solid var(--border)',
                  background: 'var(--surface-subtle)',
                  overflow: 'hidden',
                  display: 'flex',
                  flexDirection: 'column',
                  textAlign: 'left',
                  width: '100%',
                }}
              >
                <div
                  style={{
                    position: 'relative',
                    width: '100%',
                    aspectRatio: '16 / 10',
                    display: 'grid',
                    placeItems: 'center',
                    padding: 6,
                    background:
                      'repeating-conic-gradient(var(--checker-a) 0% 25%, var(--checker-b) 0% 50%) 50% / 12px 12px',
                    overflow: 'hidden',
                  }}
                >
                  <TrayLazyThumb
                    url={asset.thumbUrl}
                    portraitJobId={asset.portraitJobId}
                    alt={asset.title}
                  />
                  <span
                    style={{
                      position: 'absolute',
                      left: 4,
                      top: 4,
                      fontSize: 9.5,
                      fontWeight: 600,
                      padding: '1px 5px',
                      borderRadius: 999,
                      background: 'color-mix(in srgb, var(--surface-solid) 88%, transparent)',
                      border: '1px solid var(--border)',
                      color: 'var(--text-1)',
                      lineHeight: 1.35,
                    }}
                  >
                    {asset.badge}
                  </span>
                </div>
                <div
                  style={{
                    padding: '6px 7px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 2,
                  }}
                >
                  <strong
                    style={{
                      fontSize: 11.5,
                      fontWeight: 600,
                      color: 'var(--text-1)',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {asset.title}
                  </strong>
                  <span style={{ fontSize: 10, color: 'var(--text-3)' }}>
                    {busy ? '正在贴入…' : asset.meta}
                  </span>
                </div>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Footer: Jump to Full Insert Asset Modal */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          padding: '8px 10px',
          borderTop: '1px solid var(--border)',
          background: 'var(--surface-subtle)',
        }}
      >
        <span style={{ fontSize: 10.5, color: 'var(--text-3)' }}>
          点击缩略图即刻盖章
        </span>
        <button
          type="button"
          onClick={onOpenInsertModal}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            height: 26,
            padding: '0 9px',
            borderRadius: 7,
            border: '1px solid var(--border-strong)',
            background: 'var(--surface-solid)',
            color: 'var(--text-1)',
            fontSize: 11,
            fontWeight: 500,
            whiteSpace: 'nowrap',
          }}
        >
          <Icon name="plus" size={11} />
          <span>完整素材库</span>
        </button>
      </div>
    </aside>
  )
}
