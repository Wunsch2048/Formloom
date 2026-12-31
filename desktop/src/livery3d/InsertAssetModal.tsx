/**
 * In-Place 4-Tab Asset Insertion Drawer for the 3D Livery Editor (涂装编辑器).
 * Lets players stamp decals onto the active 3D car face WITHOUT leaving the showroom:
 *  1. 贴图库 (vinyl_library)
 *  2. 立绘与车标成品 (project_face / portrait_job / module_c)
 *  3. 贴图编辑器草稿 (editor_document)
 *  4. 本地贴图包 (.zip / .json / C_group)
 */
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { api, blobUrl, bytes, fileToBase64 } from '../api'
import { Choice, SelectMenu } from '../controls'
import { LoadingIndicator } from '../motion/MicroPrimitives'
import { useApp } from '../store'
import type { Data } from '../types'
import { Icon, Seg } from '../ui'
import { useModalFocus } from '../useModalFocus'
import type { SectionId } from './liveryAtlasBaker'

type InsertTab = 'vinyl' | 'finished' | 'drafts' | 'local'

export interface InsertAssetRequest {
  source: Data
  name: string
  section: SectionId
}

export interface InsertAssetModalProps {
  open: boolean
  activeSection: SectionId
  availableSections: Array<{ id: SectionId; label: string }>
  busy?: boolean
  onClose: () => void
  onInsert: (req: InsertAssetRequest) => Promise<boolean>
}

const portraitReplayUrlCache = new Map<string, string | null>()

async function resolvePortraitReplayThumbUrl(jobId: string): Promise<string | null> {
  if (portraitReplayUrlCache.has(jobId)) {
    return portraitReplayUrlCache.get(jobId) ?? null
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
    portraitReplayUrlCache.set(jobId, resolved)
    return resolved
  } catch {
    return null
  }
}

function LazyThumb({ url, portraitJobId, alt }: { url?: string | null; portraitJobId?: string | null; alt: string }) {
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
      { rootMargin: '140px' },
    )
    io.observe(el)
    return () => io.disconnect()
  }, [visible])

  useEffect(() => {
    if ((!url && !portraitJobId) || !visible) {
      setSrc('')
      setFailed(false)
      return
    }
    setSrc('')
    setFailed(false)
    let alive = true
    let obj = ''
    void (async () => {
      const targetUrl = url || (portraitJobId ? await resolvePortraitReplayThumbUrl(portraitJobId) : null)
      if (!alive) return
      if (!targetUrl) {
        setSrc('')
        setFailed(true)
        return
      }
      const raw = await bytes(targetUrl)
      if (!alive) return
      obj = blobUrl(raw, 'image/png')
      setSrc(obj)
    })().catch(() => {
      if (alive) {
        setSrc('')
        setFailed(true)
      }
    })
    return () => {
      alive = false
      if (obj) URL.revokeObjectURL(obj)
    }
  }, [url, portraitJobId, visible])

  if (!failed && src) return <img src={src} alt={alt} draggable={false} />
  return (
    <span ref={hostRef} className="fl-ins-thumb-ph">
      {failed ? '无预览' : '…'}
    </span>
  )
}

function isVinylEditable(row: Data): boolean {
  if (row.editable === false || row.locked === true || row.readonly === true) return false
  if (row.own_original === false) return false
  return Boolean(row.revision || row.live_revision)
}

export function InsertAssetModal({
  open,
  activeSection,
  availableSections,
  busy = false,
  onClose,
  onInsert,
}: InsertAssetModalProps) {
  const { project, items, notify } = useApp()
  const modalRef = useRef<HTMLDivElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  const [tab, setTab] = useState<InsertTab>('vinyl')
  const [targetSection, setTargetSection] = useState<SectionId>(activeSection)
  const [insertedCount, setInsertedCount] = useState(0)
  const [insertingKey, setInsertingKey] = useState<string | null>(null)
  const [dragOver, setDragOver] = useState(false)

  const closeLocked = Boolean(busy || insertingKey)
  const handleClose = useCallback(() => {
    if (!closeLocked) onClose()
  }, [closeLocked, onClose])
  useModalFocus(modalRef, open, handleClose)

  // Tab 1: Vinyl Library
  const [vinylAccounts, setVinylAccounts] = useState<Data[]>([])
  const [vinylAccount, setVinylAccount] = useState('')
  const [vinylRows, setVinylRows] = useState<Data[]>([])
  const [vinylQuery, setVinylQuery] = useState('')
  const deferredVinylQuery = useDeferredValue(vinylQuery)
  const [vinylLoading, setVinylLoading] = useState(false)

  // Tab 2: Finished portraits & marks
  const [jobsList, setJobsList] = useState<Data[]>([])
  const [jobsLoading, setJobsLoading] = useState(false)

  // Tab 3: Editor documents
  const [editorDocs, setEditorDocs] = useState<Data[]>([])
  const [docsLoading, setDocsLoading] = useState(false)

  const wasOpenRef = useRef(false)
  useEffect(() => {
    if (open && !wasOpenRef.current) {
      setTargetSection(activeSection)
      setInsertedCount(0)
    }
    wasOpenRef.current = open
  }, [open, activeSection])

  // Load Tab 1 accounts once when opening the vinyl tab
  useEffect(() => {
    if (!open || tab !== 'vinyl') return
    let alive = true
    setVinylLoading(true)
    void api<Data>('/vinyl-library/accounts')
      .then((res) => {
        if (!alive) return
        const accs: Data[] = Array.isArray(res) ? res : (res?.accounts || [])
        setVinylAccounts(accs)
        const idOf = (a?: Data) => String(a?.account || a?.key || '')
        setVinylAccount((prev) => {
          if (prev && accs.some((a) => idOf(a) === prev)) return prev
          return String(res?.active || idOf(accs[0]) || '')
        })
        if (!accs.length) {
          setVinylRows([])
          setVinylLoading(false)
        }
      })
      .catch(() => {
        if (alive) {
          setVinylRows([])
          setVinylLoading(false)
        }
      })
    return () => {
      alive = false
    }
  }, [open, tab])

  // Load Tab 1 groups whenever active vinylAccount is ready
  useEffect(() => {
    if (!open || tab !== 'vinyl' || !vinylAccount) return
    let alive = true
    setVinylLoading(true)
    void api<Data>(`/vinyl-library/${encodeURIComponent(vinylAccount)}/groups`)
      .then((grp) => {
        if (!alive) return
        const rows: Data[] = Array.isArray(grp) ? grp : (grp?.groups || grp?.items || [])
        setVinylRows(rows)
      })
      .catch(() => {
        if (alive) setVinylRows([])
      })
      .finally(() => {
        if (alive) setVinylLoading(false)
      })
    return () => {
      alive = false
    }
  }, [open, tab, vinylAccount])

  // Load Tab 2 completed jobs
  useEffect(() => {
    if (!open || tab !== 'finished') return
    let alive = true
    setJobsLoading(true)
    void api<Data>('/jobs')
      .then((res) => {
        if (!alive) return
        const rows: Data[] = res.jobs || res.items || (Array.isArray(res) ? res : [])
        setJobsList(rows.filter((j) => j.status === 'complete' || j.state === 'complete'))
      })
      .catch(() => {
        if (alive) setJobsList([])
      })
      .finally(() => {
        if (alive) setJobsLoading(false)
      })
    return () => {
      alive = false
    }
  }, [open, tab])

  // Load Tab 3 editor documents
  useEffect(() => {
    if (!open || tab !== 'drafts') return
    let alive = true
    setDocsLoading(true)
    void api<Data>('/editor/documents')
      .then((res) => {
        if (!alive) return
        const rows: Data[] = res.documents || res.items || (Array.isArray(res) ? res : [])
        setEditorDocs(rows.filter((d) => !d.temporary))
      })
      .catch(() => {
        if (alive) setEditorDocs([])
      })
      .finally(() => {
        if (alive) setDocsLoading(false)
      })
    return () => {
      alive = false
    }
  }, [open, tab])

  const filteredVinyls = useMemo(() => {
    const q = deferredVinylQuery.trim().toLowerCase()
    return vinylRows
      .filter((r) => isVinylEditable(r))
      .filter((r) => {
        if (!q) return true
        const hay = `${r.name || ''} ${r.label || ''} ${r.slot || ''}`.toLowerCase()
        return hay.includes(q)
      })
      .slice(0, 120)
  }, [vinylRows, deferredVinylQuery])

  // Combine current project's accepted faces + deliveries (marks/portraits) + completed /jobs
  const finishedItems = useMemo(() => {
    const out: Array<{
      key: string
      title: string
      badge: string
      meta: string
      thumbUrl?: string
      portraitJobId?: string
      source: Data
    }> = []
    const seen = new Set<string>()

    // 1. Current project's accepted faces
    if (project?.id && project.faces) {
      const faceNames: Record<string, string> = {
        left: '左面立绘',
        right: '右面立绘',
        top: '顶面立绘',
        top_rear: '车顶立绘',
        hood: '引擎盖立绘',
        front: '前脸立绘',
        rear: '车尾立绘',
      }
      for (const [side, face] of Object.entries(project.faces as Record<string, Data>)) {
        if (!face?.accepted?.job_id && !face?.accepted?.job) continue
        const key = `pf:${project.id}:${side}`
        if (seen.has(key)) continue
        seen.add(key)
        out.push({
          key,
          title: `${project.name || '当前工程'} · ${faceNames[side] || side}`,
          badge: '工程成品',
          meta: face.accepted.layers ? `${face.accepted.layers} 层` : '已采纳',
          thumbUrl: `/projects/${encodeURIComponent(project.id)}/faces/${encodeURIComponent(side)}/delivery-preview?revision=${project.revision}`,
          source: { kind: 'project_face', project: project.id, side },
        })
      }
    }

    // 2. Deliveries (includes module_c marks and portrait jobs)
    for (const d of items || []) {
      const src = (d as Data).source as Data | undefined
      if (!src || (src.kind !== 'module_c' && src.kind !== 'portrait_job')) continue
      const jid = String(src.job || '')
      if (!jid) continue
      const key = `${src.kind}:${jid}`
      if (seen.has(key)) continue
      seen.add(key)
      out.push({
        key,
        title: String((d as Data).label || (d as Data).name || (src.kind === 'module_c' ? '车标成品' : '立绘成品')),
        badge: src.kind === 'module_c' ? '车标' : '立绘',
        meta: (d as Data).layers ? `${(d as Data).layers} 层` : '已就绪',
        thumbUrl:
          src.kind === 'module_c'
            ? `/module-c/jobs/${encodeURIComponent(jid)}/readback-320.png`
            : undefined,
        portraitJobId: src.kind === 'portrait_job' ? jid : undefined,
        source: { kind: src.kind, job: jid },
      })
    }

    // 3. Completed portrait jobs from /jobs
    for (const j of jobsList) {
      const jid = String(j.id || j.job_id || '')
      if (!jid) continue
      const key = `portrait_job:${jid}`
      if (seen.has(key)) continue
      seen.add(key)
      out.push({
        key,
        title: String(j.name || j.label || '立绘成品'),
        badge: '历史立绘',
        meta: j.layers || j.layer_count ? `${j.layers || j.layer_count} 层` : '已完成',
        portraitJobId: jid,
        source: { kind: 'portrait_job', job: jid },
      })
    }
    return out.slice(0, 60)
  }, [project, items, jobsList])

  const triggerInsert = useCallback(
    async (key: string, req: InsertAssetRequest) => {
      if (insertingKey || busy) return
      setInsertingKey(key)
      try {
        const ok = await onInsert(req)
        if (ok) setInsertedCount((c) => c + 1)
      } finally {
        setInsertingKey(null)
      }
    },
    [busy, insertingKey, onInsert],
  )

  const handleLocalFile = useCallback(
    async (file: File | undefined) => {
      if (!file) return
      try {
        const rawBytes = new Uint8Array(await file.arrayBuffer())
        const data_base64 = await fileToBase64(rawBytes)
        const cleanName = file.name.replace(/\.(zip|json|bin)$/i, '') || '本地贴图包'
        await triggerInsert(`local:${file.name}`, {
          source: { kind: 'c_group', data_base64 },
          name: cleanName,
          section: targetSection,
        })
      } catch (err) {
        notify(err instanceof Error ? err.message : '读取本地贴图包失败')
      }
    },
    [notify, targetSection, triggerInsert],
  )

  if (!open) return null

  return createPortal(
    <div className="fl-hard-alert-backdrop" onClick={handleClose}>
      <div
        ref={modalRef}
        className="fl-ins-modal"
        role="dialog"
        aria-modal="true"
        aria-label="插入贴图到当前车身"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="fl-ins-head">
          <div className="fl-ins-head-left">
            <strong>插入贴图素材</strong>
            {insertedCount > 0 && (
              <span className="fl-ins-badge">本次已贴入 {insertedCount} 项</span>
            )}
          </div>
          <div className="fl-ins-head-right">
            <span style={{ fontSize: 11.5, color: 'var(--text-3)' }}>目标面</span>
            <SelectMenu
              className="fl-select-compact"
              aria-label="贴入目标车身面"
              value={targetSection}
              onValueChange={(v) => setTargetSection(v as SectionId)}
            >
              {availableSections.map((s) => (
                <Choice key={s.id} value={s.id}>
                  {s.label}
                </Choice>
              ))}
            </SelectMenu>
            <button type="button" className="fl-ed3d-row-act" aria-label="关闭" disabled={closeLocked} onClick={handleClose}>
              <Icon name="close" size={14} />
            </button>
          </div>
        </div>

        <Seg<InsertTab>
          label="贴图素材来源"
          className="fl-ed3d-seg fl-ed3d-seg-full"
          value={tab}
          onChange={setTab}
          options={[
            { value: 'vinyl', label: '贴图库' },
            { value: 'finished', label: '立绘与车标' },
            { value: 'drafts', label: '贴图编辑器草稿' },
            { value: 'local', label: '本地压缩包' },
          ]}
        />

        {/* Tab 1: Vinyl Library */}
        {tab === 'vinyl' && (
          <div className="fl-ins-panel">
            <div className="fl-ins-filter-row">
              <input
                type="search"
                className="fl-liv-search"
                style={{ flex: 1 }}
                placeholder="搜索贴图名称或槽位…"
                value={vinylQuery}
                onChange={(e) => setVinylQuery(e.target.value)}
              />
              {vinylAccounts.length > 1 && (
                <SelectMenu
                  className="fl-select-compact"
                  aria-label="贴图库账号"
                  value={vinylAccount}
                  onValueChange={setVinylAccount}
                >
                  {vinylAccounts.map((a) => {
                    const id = String(a.account || a.key || '')
                    return (
                      <Choice key={id} value={id}>
                        {String(a.gamertag || a.label || id)}
                      </Choice>
                    )
                  })}
                </SelectMenu>
              )}
            </div>
            <div className="fl-ins-grid">
              {vinylLoading ? (
                <div className="fl-ins-empty">
                  <LoadingIndicator label="正在加载游戏贴图库…" size={16} />
                </div>
              ) : filteredVinyls.length === 0 ? (
                <div className="fl-ins-empty">未找到可编辑的原创贴图，可切到「立绘与车标」或「本地压缩包」。</div>
              ) : (
                filteredVinyls.map((row) => {
                  const slot = String(row.slot || '')
                  const version = row.revision || row.thumbnail_revision
                  const key = `vinyl:${slot}:${row.revision || row.live_revision || version || ''}`
                  const thumb = version
                    ? `/vinyl-library/${encodeURIComponent(vinylAccount)}/${encodeURIComponent(slot)}/${encodeURIComponent(String(version))}/${row.revision ? 'thumbnail' : 'local-thumbnail'}`
                    : undefined
                  const groupRef = {
                    account: vinylAccount,
                    slot,
                    revision: row.revision || null,
                    live_revision: row.live_revision || null,
                  }
                  const title = String(row.name || row.label || slot)
                  return (
                    <button
                      key={key}
                      type="button"
                      className="fl-ins-card"
                      disabled={Boolean(insertingKey) || busy}
                      onClick={() =>
                        void triggerInsert(key, {
                          source: { kind: 'vinyl_library', groups: [groupRef] },
                          name: title,
                          section: targetSection,
                        })
                      }
                    >
                      <div className="fl-ins-thumb">
                        <LazyThumb url={thumb} alt={title} />
                      </div>
                      <div className="fl-ins-card-meta">
                        <strong data-tooltip={title}>{title}</strong>
                        <span>
                          {insertingKey === key
                            ? '正在贴入…'
                            : row.layers || row.layer_count
                              ? `${row.layers || row.layer_count} 层`
                              : '点击贴入'}
                        </span>
                      </div>
                    </button>
                  )
                })
              )}
            </div>
          </div>
        )}

        {/* Tab 2: Finished Portraits & Marks */}
        {tab === 'finished' && (
          <div className="fl-ins-panel">
            <div className="fl-ins-grid">
              {jobsLoading && finishedItems.length === 0 ? (
                <div className="fl-ins-empty">
                  <LoadingIndicator label="正在读取已完成的立绘与车标…" size={16} />
                </div>
              ) : finishedItems.length === 0 ? (
                <div className="fl-ins-empty">暂无已完成的立绘或车标成品，可在「立绘生图」或「车标字标」生成后直接点此贴入。</div>
              ) : (
                finishedItems.map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    className="fl-ins-card"
                    disabled={Boolean(insertingKey) || busy}
                    onClick={() =>
                      void triggerInsert(item.key, {
                        source: item.source,
                        name: item.title,
                        section: targetSection,
                      })
                    }
                  >
                    <div className="fl-ins-thumb">
                      <LazyThumb url={item.thumbUrl} portraitJobId={item.portraitJobId} alt={item.title} />
                      <em className="fl-ins-tag">{item.badge}</em>
                    </div>
                    <div className="fl-ins-card-meta">
                      <strong data-tooltip={item.title}>{item.title}</strong>
                      <span>{insertingKey === item.key ? '正在贴入…' : item.meta}</span>
                    </div>
                  </button>
                ))
              )}
            </div>
          </div>
        )}

        {/* Tab 3: Editor Documents */}
        {tab === 'drafts' && (
          <div className="fl-ins-panel">
            <div className="fl-ins-grid">
              {docsLoading ? (
                <div className="fl-ins-empty">
                  <LoadingIndicator label="正在读取贴图编辑器草稿…" size={16} />
                </div>
              ) : editorDocs.length === 0 ? (
                <div className="fl-ins-empty">暂无已保存的贴图编辑器草稿。</div>
              ) : (
                editorDocs.map((d) => {
                  const id = String(d.id)
                  const key = `ed:${id}`
                  const title = String(d.name || '未命名贴图')
                  return (
                    <button
                      key={key}
                      type="button"
                      className="fl-ins-card"
                      disabled={Boolean(insertingKey) || busy}
                      onClick={() =>
                        void triggerInsert(key, {
                          source: { kind: 'editor_document', id, revision: d.revision },
                          name: title,
                          section: targetSection,
                        })
                      }
                    >
                      <div className="fl-ins-thumb">
                        <LazyThumb url={`/editor/documents/${encodeURIComponent(id)}/thumbnail`} alt={title} />
                      </div>
                      <div className="fl-ins-card-meta">
                        <strong data-tooltip={title}>{title}</strong>
                        <span>
                          {insertingKey === key
                            ? '正在贴入…'
                            : d.layer_count != null
                              ? `${d.layer_count} 层`
                              : '点击贴入'}
                        </span>
                      </div>
                    </button>
                  )
                })
              )}
            </div>
          </div>
        )}

        {/* Tab 4: Local ZIP / JSON / C_group Dropzone */}
        {tab === 'local' && (
          <div className="fl-ins-panel">
            <input
              ref={fileRef}
              type="file"
              accept=".zip,.json,*"
              style={{ display: 'none' }}
              onChange={(e) => {
                void handleLocalFile(e.target.files?.[0])
                e.target.value = ''
              }}
            />
            <div
              className={`fl-ins-dropzone${dragOver ? ' is-over' : ''}`}
              onDragOver={(e) => {
                e.preventDefault()
                setDragOver(true)
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => {
                e.preventDefault()
                setDragOver(false)
                void handleLocalFile(e.dataTransfer.files?.[0])
              }}
              onClick={() => fileRef.current?.click()}
            >
              <Icon name="upload" size={24} />
              <strong>拖入 .zip / .json 贴图包，或点击选择文件</strong>
              <span>将直接作为可编辑图层组贴入「{availableSections.find((s) => s.id === targetSection)?.label || targetSection}」</span>
            </div>
          </div>
        )}

        <div className="fl-ins-foot">
          <span style={{ fontSize: 11.5, color: 'var(--text-3)' }}>
            {tab === 'local' ? '' : '可连续贴入多张素材，完成后返回展厅调摆位'}
          </span>
          <button
            type="button"
            className="btn-primary"
            style={{ height: 30, minHeight: 30, padding: '0 14px', lineHeight: 1, fontSize: 12 }}
            disabled={closeLocked}
            onClick={handleClose}
          >
            {closeLocked ? '正在贴入…' : '完成'}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
