import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { EditorSnapshot } from './editorSnapshots'
import { RoboText } from './RoboMaxBadge'
import { Seg } from './ui'
import { useModalFocus } from './useModalFocus'
import { useModalPresence } from './useModalPresence'
import './snapshotTimeline.css'

type SnapshotFilter = 'all' | 'manual' | 'auto'
type PreviewMode = 'single' | 'compare'

export interface SnapshotTimelineModalProps {
  open: boolean
  onClose: () => void
  docId?: string
  docName: string
  snapshots: EditorSnapshot[]
  loading?: boolean
  maxSnapshots?: number
  currentLayerCount: number
  currentFingerprint: string
  currentThumb?: string
  busy?: boolean
  onCreateSnapshot: (label?: string) => Promise<boolean>
  onRestoreSnapshot: (snap: EditorSnapshot) => Promise<void> | void
  onDeleteSnapshot: (snap: EditorSnapshot) => Promise<void> | void
  onClearSnapshots: () => Promise<void> | void
}

function formatRelativeTime(ts: number, now: number): string {
  const diff = Math.max(0, Math.floor((now - ts) / 1000))
  if (diff < 60) return '刚刚'
  if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`
  if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`
  return `${Math.floor(diff / 86400)} 天前`
}

function formatClockTime(ts: number): string {
  return new Date(ts).toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  })
}

function formatFullDateTime(ts: number): string {
  return new Date(ts).toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  })
}

function formatShortDateTime(ts: number): string {
  return new Date(ts).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  })
}

function describeDiff(snap: EditorSnapshot, currentCount: number, isCurrent: boolean): {
  badge: string
  detail: string
  tone: 'same' | 'plus' | 'minus' | 'changed'
} {
  if (isCurrent) {
    return { badge: '同当前', detail: '与当前画布完全一致', tone: 'same' }
  }
  const delta = snap.layerCount - currentCount
  if (delta > 0) {
    return { badge: `+${delta} 层`, detail: `比当前多 ${delta} 层`, tone: 'plus' }
  }
  if (delta < 0) {
    return { badge: `${delta} 层`, detail: `比当前少 ${Math.abs(delta)} 层`, tone: 'minus' }
  }
  return { badge: '±0 层 · 有改动', detail: '层数相同，画面内容不同', tone: 'changed' }
}

function snapshotDisplayName(snap: EditorSnapshot): string {
  if (snap.label && snap.label.trim()) return snap.label.trim()
  return snap.kind === 'manual' ? '手动里程碑' : '自动保存'
}

export function SnapshotTimelineModal({
  open,
  onClose,
  docId,
  docName,
  snapshots: rawSnapshots,
  loading = false,
  maxSnapshots = 20,
  currentLayerCount,
  currentFingerprint,
  currentThumb,
  busy = false,
  onCreateSnapshot,
  onRestoreSnapshot,
  onDeleteSnapshot,
  onClearSnapshots,
}: SnapshotTimelineModalProps) {
  const snapshots = useMemo(
    () => (docId ? rawSnapshots.filter((s) => s.docId === docId) : rawSnapshots),
    [docId, rawSnapshots],
  )
  const [filter, setFilter] = useState<SnapshotFilter>('all')
  const [previewMode, setPreviewMode] = useState<PreviewMode>('single')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [note, setNote] = useState('')
  const [creating, setCreating] = useState(false)
  const [restoring, setRestoring] = useState(false)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [clearing, setClearing] = useState(false)
  const [confirmClear, setConfirmClear] = useState(false)
  const [nowTick, setNowTick] = useState(() => Date.now())

  const dialogRef = useRef<HTMLDivElement>(null)
  const itemRefs = useRef(new Map<string, HTMLButtonElement>())
  const clearTimerRef = useRef<number | null>(null)
  const { mounted, closing } = useModalPresence(open, 145)

  useModalFocus(dialogRef, open, onClose)

  // Keep relative timestamps fresh while the modal remains open
  useEffect(() => {
    if (!open) return
    setNowTick(Date.now())
    const timer = window.setInterval(() => setNowTick(Date.now()), 30_000)
    return () => window.clearInterval(timer)
  }, [open])

  // Reset transient UI states on open/close
  useEffect(() => {
    if (!open) {
      setConfirmClear(false)
      if (clearTimerRef.current !== null) {
        window.clearTimeout(clearTimerRef.current)
        clearTimerRef.current = null
      }
      return
    }
    setFilter('all')
    setPreviewMode('single')
    setConfirmClear(false)
    setSelectedId(snapshots[0]?.id ?? null)
  }, [open])

  useEffect(() => {
    return () => {
      if (clearTimerRef.current !== null) {
        window.clearTimeout(clearTimerRef.current)
      }
    }
  }, [])

  const counts = useMemo(() => {
    let manual = 0
    let auto = 0
    for (const s of snapshots) {
      if (s.kind === 'manual') manual++
      else auto++
    }
    return { all: snapshots.length, manual, auto }
  }, [snapshots])

  const filtered = useMemo(() => {
    if (filter === 'all') return snapshots
    return snapshots.filter((s) => s.kind === filter)
  }, [snapshots, filter])

  // Ensure selectedId always points to an item in the active filtered list
  useEffect(() => {
    if (!filtered.length) {
      setSelectedId(null)
      return
    }
    if (!selectedId || !filtered.some((s) => s.id === selectedId)) {
      setSelectedId(filtered[0].id)
    }
  }, [filtered, selectedId])

  // Fall back to single preview if currentThumb is unavailable
  useEffect(() => {
    if (!currentThumb && previewMode === 'compare') {
      setPreviewMode('single')
    }
  }, [currentThumb, previewMode])

  // Cancel clear confirmation when snapshots become empty
  useEffect(() => {
    if (!snapshots.length && confirmClear) {
      setConfirmClear(false)
      if (clearTimerRef.current !== null) {
        window.clearTimeout(clearTimerRef.current)
        clearTimerRef.current = null
      }
    }
  }, [snapshots.length, confirmClear])

  const selectedSnap = useMemo(
    () => filtered.find((s) => s.id === selectedId) ?? filtered[0] ?? null,
    [filtered, selectedId],
  )

  const selectByIndex = useCallback(
    (nextIndex: number) => {
      if (!filtered.length) return
      const clamped = Math.max(0, Math.min(filtered.length - 1, nextIndex))
      const target = filtered[clamped]
      if (!target) return
      setSelectedId(target.id)
      const el = itemRefs.current.get(target.id)
      if (el) el.scrollIntoView({ block: 'nearest' })
    },
    [filtered],
  )

  // Keyboard ArrowUp / ArrowDown navigation across timeline nodes
  useEffect(() => {
    if (!open || !filtered.length) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing) return
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
      const active = document.activeElement as HTMLElement | null
      if (
        active &&
        (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable)
      ) {
        return
      }
      if (!dialogRef.current?.contains(active) && active !== document.body) return
      event.preventDefault()
      const idx = filtered.findIndex((s) => s.id === selectedSnap?.id)
      const base = idx >= 0 ? idx : 0
      selectByIndex(event.key === 'ArrowDown' ? base + 1 : base - 1)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, filtered, selectedSnap?.id, selectByIndex])

  const mutating = busy || loading || creating || restoring || clearing || deletingId !== null

  const handleCreate = async (customLabel?: string) => {
    if (mutating) return
    const labelToUse = (customLabel ?? note).trim()
    setCreating(true)
    try {
      const saved = await onCreateSnapshot(labelToUse || undefined)
      if (saved) {
        setNote('')
        if (filter === 'auto') setFilter('all')
        setSelectedId(null)
      }
    } finally {
      setCreating(false)
    }
  }

  const handleRestore = async () => {
    if (!selectedSnap || mutating) return
    if (selectedSnap.fingerprint === currentFingerprint) return
    setRestoring(true)
    try {
      await onRestoreSnapshot(selectedSnap)
    } finally {
      setRestoring(false)
    }
  }

  const handleDelete = async () => {
    if (!selectedSnap || mutating) return
    const currentIdx = filtered.findIndex((s) => s.id === selectedSnap.id)
    const fallbackNext = filtered[currentIdx + 1]?.id ?? filtered[currentIdx - 1]?.id ?? null
    setDeletingId(selectedSnap.id)
    try {
      await onDeleteSnapshot(selectedSnap)
      setSelectedId(fallbackNext)
    } finally {
      setDeletingId(null)
    }
  }

  const handleClearClick = async () => {
    if (mutating || !snapshots.length) return
    if (!confirmClear) {
      setConfirmClear(true)
      if (clearTimerRef.current !== null) window.clearTimeout(clearTimerRef.current)
      clearTimerRef.current = window.setTimeout(() => {
        setConfirmClear(false)
        clearTimerRef.current = null
      }, 3000)
      return
    }
    if (clearTimerRef.current !== null) {
      window.clearTimeout(clearTimerRef.current)
      clearTimerRef.current = null
    }
    setConfirmClear(false)
    setClearing(true)
    try {
      await onClearSnapshots()
      setSelectedId(null)
    } finally {
      setClearing(false)
    }
  }

  if (!mounted) return null

  const selectedIsCurrent = selectedSnap ? selectedSnap.fingerprint === currentFingerprint : false
  const selectedDiff = selectedSnap
    ? describeDiff(selectedSnap, currentLayerCount, selectedIsCurrent)
    : null
  const selectedHasRef = Boolean(
    selectedSnap?.reference?.mode && selectedSnap.reference.mode !== 'none',
  )
  const canCompare = Boolean(currentThumb)

  return createPortal(
    <div
      className="fl-hard-alert-backdrop"
      data-closing={closing ? 'true' : undefined}
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal={closing ? undefined : 'true'}
        aria-label="工程与贴图快照时间轴"
        className="fl-hard-alert-card fl-snap-tl-modal"
        data-closing={closing ? 'true' : undefined}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Header */}
        <div className="fl-engine-evo-head fl-snap-tl-head">
          <div className="fl-engine-evo-head-left">
            <span className="fl-engine-evo-kicker">FORMLOOM TIMELINE · 快照回滚</span>
            <div className="fl-engine-evo-title-row">
              <RoboText text="SNAPSHOTS" height={15} />
              <span className="fl-snap-tl-doc-pill" title={docName || '当前文档'}>
                {docName || '当前文档'}
              </span>
              <span className="fl-snap-tl-quota-pill dot-num">
                {snapshots.length} / {maxSnapshots}
              </span>
            </div>
          </div>
          <div className="fl-engine-evo-head-right">
            <span className="section-meta dot-num">当前画布 {currentLayerCount} 层</span>
            <button
              type="button"
              className="fl-engine-evo-close"
              onClick={onClose}
              aria-label="关闭快照时间轴"
            >
              ×
            </button>
          </div>
        </div>

        {/* Quick Milestone Bar */}
        <form
          className="fl-snap-tl-create-bar"
          onSubmit={(e) => {
            e.preventDefault()
            void handleCreate()
          }}
        >
          <input
            type="text"
            className="text-input fl-snap-tl-note-input"
            value={note}
            maxLength={32}
            disabled={mutating}
            placeholder="为当前画布添加里程碑备注（可选，如：线稿定稿、改色前备份）…"
            aria-label="里程碑备注名称"
            onChange={(e) => setNote(e.target.value)}
          />
          <button
            type="submit"
            className="btn-primary fl-snap-tl-create-btn"
            disabled={mutating}
          >
            {creating ? '保存中…' : '存为里程碑'}
          </button>
        </form>

        {/* Main Locked-Height Stage (410px, 0px height jump across states) */}
        <div className="fl-snap-tl-body">
          {snapshots.length === 0 ? (
            <div className="fl-snap-tl-empty-state">
              <div className="fl-snap-tl-empty-glyph" aria-hidden="true">
                <svg viewBox="0 0 48 48" width="40" height="40" fill="none">
                  <path
                    d="M14 9V39"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeOpacity="0.32"
                  />
                  <circle cx="14" cy="14" r="4" fill="currentColor" />
                  <circle
                    cx="14"
                    cy="25"
                    r="3.5"
                    fill="var(--surface-solid, #16181c)"
                    stroke="currentColor"
                    strokeWidth="2"
                  />
                  <circle
                    cx="14"
                    cy="35"
                    r="3.5"
                    fill="var(--surface-solid, #16181c)"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeOpacity="0.45"
                  />
                  <rect x="23" y="10.5" width="16" height="7" rx="3.5" fill="currentColor" fillOpacity="0.16" />
                  <rect x="23" y="21.5" width="13" height="7" rx="3.5" fill="currentColor" fillOpacity="0.10" />
                  <rect x="23" y="31.5" width="10" height="7" rx="3.5" fill="currentColor" fillOpacity="0.07" />
                </svg>
              </div>
              <strong className="fl-snap-tl-empty-title">暂无历史快照</strong>
              <p className="fl-snap-tl-empty-desc">
                每 5 分钟自动存档，按 Ctrl+S 同步留档，也可直接在上方存为手动里程碑。
              </p>
            </div>
          ) : (
            <div className="fl-snap-tl-split">
              {/* Left Column: Visual Vertical Timeline */}
              <div className="fl-snap-tl-left">
                <div className="fl-snap-tl-filter-bar">
                  <Seg<SnapshotFilter>
                    className="full"
                    value={filter}
                    onChange={setFilter}
                    options={[
                      { value: 'all', label: `全部 ${counts.all}` },
                      { value: 'manual', label: `手动里程碑 ${counts.manual}` },
                      { value: 'auto', label: `自动保存 ${counts.auto}` },
                    ]}
                  />
                </div>

                <div className="fl-snap-tl-rail">
                  {filtered.length === 0 ? (
                    <div className="fl-snap-tl-filter-empty">
                      <strong>该分类下暂无快照</strong>
                      <span>
                        {filter === 'manual'
                          ? '点击上方「存为里程碑」即可记下关键进度节点。'
                          : '编辑满 5 分钟后系统会自动生成保护快照。'}
                      </span>
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={() => setFilter('all')}
                      >
                        查看全部快照
                      </button>
                    </div>
                  ) : (
                    <div
                      className="fl-snap-tl-list"
                      role="listbox"
                      aria-label="历史快照时间轴列表"
                    >
                      {filtered.map((snap) => {
                        const isSelected = selectedSnap?.id === snap.id
                        const isCurrent = snap.fingerprint === currentFingerprint
                        const diff = describeDiff(snap, currentLayerCount, isCurrent)
                        const title = snapshotDisplayName(snap)
                        const rel = formatRelativeTime(snap.savedAt, nowTick)
                        const clock = formatClockTime(snap.savedAt)

                        return (
                          <div
                            key={snap.id}
                            className={
                              'fl-snap-tl-item' +
                              (isSelected ? ' is-selected' : '') +
                              (snap.kind === 'manual' ? ' is-manual' : ' is-auto')
                            }
                          >
                            <div className="fl-snap-tl-node-col" aria-hidden="true">
                              <span
                                className={
                                  'fl-snap-tl-dot' +
                                  (snap.kind === 'manual' ? ' is-solid' : ' is-hollow') +
                                  (isSelected ? ' is-active' : '')
                                }
                              />
                            </div>
                            <button
                              ref={(el) => {
                                if (el) itemRefs.current.set(snap.id, el)
                                else itemRefs.current.delete(snap.id)
                              }}
                              type="button"
                              role="option"
                              aria-selected={isSelected}
                              className={'fl-snap-tl-card' + (isSelected ? ' is-selected' : '')}
                              onClick={() => setSelectedId(snap.id)}
                            >
                              <div className="fl-snap-tl-thumb">
                                {snap.thumb ? (
                                  <img src={snap.thumb} alt="" draggable={false} />
                                ) : (
                                  <span className="fl-snap-tl-thumb-fallback dot-num">
                                    {snap.layerCount === 0 ? '空白' : `${snap.layerCount}层`}
                                  </span>
                                )}
                              </div>
                              <div className="fl-snap-tl-card-info">
                                <div className="fl-snap-tl-card-top">
                                  <span className="fl-snap-tl-card-name" title={title}>
                                    {title}
                                  </span>
                                  {Boolean(snap.label && snap.label.trim()) && (
                                    <span
                                      className={
                                        'fl-snap-tl-kind-tag' +
                                        (snap.kind === 'manual' ? ' is-manual' : '')
                                      }
                                    >
                                      {snap.kind === 'manual' ? '里程碑' : '自动'}
                                    </span>
                                  )}
                                </div>
                                <div className="fl-snap-tl-card-time dot-num" title={formatFullDateTime(snap.savedAt)}>
                                  {rel} · {clock}
                                </div>
                                <div className="fl-snap-tl-card-bottom">
                                  <span className="fl-snap-tl-layer-num dot-num">
                                    {snap.layerCount} 层
                                  </span>
                                  <span
                                    className={`fl-snap-tl-diff-badge is-${diff.tone} dot-num`}
                                  >
                                    {diff.badge}
                                  </span>
                                </div>
                              </div>
                            </button>
                          </div>
                        )
                      })}
                    </div>
                  )}
                </div>
              </div>

              {/* Right Column: Visual Preview & One-Click Rollback Deck */}
              <div className="fl-snap-tl-right">
                {selectedSnap && selectedDiff ? (
                  <>
                    <div className="fl-snap-tl-preview-head">
                      <div className="fl-snap-tl-preview-title">
                        <strong title={snapshotDisplayName(selectedSnap)}>
                          {snapshotDisplayName(selectedSnap)}
                        </strong>
                        <span className="dot-num">
                          {formatShortDateTime(selectedSnap.savedAt)}
                        </span>
                      </div>
                      {canCompare && (
                        <Seg<PreviewMode>
                          value={previewMode}
                          onChange={setPreviewMode}
                          options={[
                            { value: 'single', label: '仅看快照' },
                            { value: 'compare', label: '当前画布对比' },
                          ]}
                        />
                      )}
                    </div>

                    <div
                      className={
                        'fl-snap-tl-stage' +
                        (previewMode === 'compare' && canCompare ? ' is-compare' : '')
                      }
                    >
                      {previewMode === 'compare' && canCompare ? (
                        <>
                          <div className="fl-snap-tl-stage-pane">
                            <span className="fl-snap-tl-stage-chip">
                              目标快照 · <b className="dot-num">{selectedSnap.layerCount}</b> 层
                            </span>
                            {selectedSnap.thumb ? (
                              <img
                                className="fl-snap-tl-stage-img"
                                src={selectedSnap.thumb}
                                alt="选中快照预览"
                                draggable={false}
                              />
                            ) : (
                              <div className="fl-snap-tl-stage-empty">
                                <strong className="dot-num">
                                  {selectedSnap.layerCount === 0 ? '空白画布' : `${selectedSnap.layerCount} 个图层`}
                                </strong>
                                <span>此快照未包含缩略图预览</span>
                              </div>
                            )}
                          </div>
                          <div className="fl-snap-tl-stage-pane">
                            <span className="fl-snap-tl-stage-chip">
                              当前画布 · <b className="dot-num">{currentLayerCount}</b> 层
                            </span>
                            {currentThumb ? (
                              <img
                                className="fl-snap-tl-stage-img"
                                src={currentThumb}
                                alt="当前画布预览"
                                draggable={false}
                              />
                            ) : (
                              <div className="fl-snap-tl-stage-empty">
                                <strong className="dot-num">
                                  {currentLayerCount === 0 ? '空白画布' : `${currentLayerCount} 个图层`}
                                </strong>
                                <span>暂无当前画布缩略图</span>
                              </div>
                            )}
                          </div>
                        </>
                      ) : (
                        <div className="fl-snap-tl-stage-pane is-single">
                          {selectedHasRef && (
                            <div className="fl-snap-tl-stage-badges">
                              <span className="fl-snap-tl-stage-chip">含参考底图</span>
                            </div>
                          )}
                          {selectedSnap.thumb ? (
                            <img
                              className="fl-snap-tl-stage-img"
                              src={selectedSnap.thumb}
                              alt="快照预览大图"
                              draggable={false}
                            />
                          ) : (
                            <div className="fl-snap-tl-stage-empty">
                              <strong className="dot-num">
                                {selectedSnap.layerCount === 0
                                  ? '空白画布'
                                  : `${selectedSnap.layerCount} 个图层`}
                              </strong>
                              <span>此快照记录了完整图层树，可直接回滚恢复</span>
                            </div>
                          )}
                        </div>
                      )}
                    </div>

                    <div className="fl-snap-tl-meta-grid">
                      <div className="fl-snap-tl-meta-cell">
                        <span className="fl-snap-tl-meta-label">图层数量</span>
                        <strong className="fl-snap-tl-meta-val dot-num">
                          {selectedSnap.layerCount} 层
                        </strong>
                      </div>
                      <div className="fl-snap-tl-meta-cell">
                        <span className="fl-snap-tl-meta-label">与当前对比</span>
                        <strong
                          className={
                            'fl-snap-tl-meta-val' + (selectedIsCurrent ? ' is-match' : '')
                          }
                        >
                          {selectedIsCurrent ? '与当前画布一致' : selectedDiff.detail}
                        </strong>
                      </div>
                    </div>

                    <div className="fl-snap-tl-actions">
                      <span className="fl-snap-tl-safe-hint">
                        回滚前优先自动备份当前进度，满额或空间不足时将提示确认
                      </span>
                      <div className="fl-snap-tl-action-btns">
                        <button
                          type="button"
                          className="btn-secondary"
                          disabled={mutating}
                          onClick={() => void handleDelete()}
                        >
                          {deletingId === selectedSnap.id ? '删除中…' : '删除此快照'}
                        </button>
                        <button
                          type="button"
                          className="btn-primary"
                          disabled={selectedIsCurrent || mutating}
                          onClick={() => void handleRestore()}
                        >
                          {selectedIsCurrent
                            ? '已是当前状态'
                            : restoring
                              ? '正在回滚…'
                              : '回滚到此快照'}
                        </button>
                      </div>
                    </div>
                  </>
                ) : (
                  <div className="fl-snap-tl-right-empty">
                    <strong>请选择左侧时间轴节点</strong>
                    <span>选中后可放大预览透明底画布并一键回滚。</span>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Bottom Footer */}
        <div className="fl-engine-evo-foot fl-snap-tl-foot">
          <div className="fl-snap-tl-foot-left">
            {snapshots.length > 0 ? (
              <button
                type="button"
                className={'fl-snap-tl-clear-btn' + (confirmClear ? ' is-confirm' : '')}
                disabled={mutating}
                onClick={() => void handleClearClick()}
              >
                {clearing
                  ? '正在清空…'
                  : confirmClear
                    ? `确认清空全部 ${snapshots.length} 份？`
                    : '清空全部快照'}
              </button>
            ) : (
              <span className="section-meta">本地离线存储于当前设备 · 最多保留 {maxSnapshots} 份</span>
            )}
          </div>
          <div className="fl-snap-tl-foot-right">
            <span className="section-meta fl-snap-tl-kbd-hint">
              ↑ / ↓ 切换节点 · Ctrl+Z 随时撤回
            </span>
            <button type="button" className="btn-secondary" onClick={onClose}>
              关闭
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  )
}
