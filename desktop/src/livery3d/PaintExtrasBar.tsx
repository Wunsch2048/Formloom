/**
 * Compact Paint Extras Bar:
 * - Left: Independent Paint Undo / Redo buttons
 * - Center: A / B / C quick-compare paint snapshot pills (save / instant switch / overwrite / clear)
 * - Right: Paint Finish Dictionary button with unnamed-finish badge + popover for
 *   hot-reloading the public dictionary and naming/categorizing locally learned unknown finish_codes.
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
} from 'react'
import { createPortal } from 'react-dom'
import { Icon } from '../ui'
import { useModalFocus } from '../useModalFocus'
import {
  deleteLearnedPaintFinish,
  fetchPaintCatalog,
  refreshPaintFinishDictionary,
  saveLearnedPaintFinish,
} from './liveryApi'
import {
  getLearnedFinishPresets,
  PAINT_CATEGORY_LABELS,
  type PaintCategory,
  type PaintFinishDictionaryMeta,
  type PaintFinishPreset,
} from './paintCatalog'
import {
  PAINT_SNAPSHOT_SLOTS,
  type PaintSnapshotEntry,
  type PaintSnapshotSlotId,
} from './paintHistory'

export interface PaintExtrasBarProps {
  canUndo: boolean
  canRedo: boolean
  undoCount?: number
  redoCount?: number
  onUndo: () => void
  onRedo: () => void
  snapshots: Record<PaintSnapshotSlotId, PaintSnapshotEntry | null>
  activeSlot: PaintSnapshotSlotId | null
  onSaveSlot: (slot: PaintSnapshotSlotId) => void
  onApplySlot: (slot: PaintSnapshotSlotId) => void
  onClearSlot: (slot: PaintSnapshotSlotId) => void
  /** Invoked after dictionary refresh, learned finish naming, or deletion so host refreshes presets */
  onCatalogUpdated?: () => void
  /** Optional host toast notifier */
  onNotify?: (message: string) => void
  /** Optional initial dictionary metadata if already fetched by host */
  initialDictionaryMeta?: PaintFinishDictionaryMeta | null
  /** Optional revision counter bumped by host whenever new liveries are decoded */
  catalogRevision?: number
  /** Disable paint mutation actions (e.g. readonly external livery) */
  disabled?: boolean
  className?: string
}

interface LearnedDraftRow {
  label: string
  category: PaintCategory
}

interface SlotContextMenuState {
  slot: PaintSnapshotSlotId
  x: number
  y: number
}

const CATEGORY_OPTIONS: PaintCategory[] = ['normal', 'two_tone', 'metal', 'carbon', 'pattern']

function clearGlobalTooltips(): void {
  window.dispatchEvent(new CustomEvent('formloom:clear-tooltip'))
}

function formatDictionaryUpdatedAt(meta: PaintFinishDictionaryMeta | null): string {
  if (!meta) return '尚未检查云端更新'
  if (meta.updated_at) {
    const raw = meta.updated_at.trim()
    const parsed = Date.parse(raw)
    if (Number.isFinite(parsed)) {
      const d = new Date(parsed)
      const yyyy = d.getFullYear()
      const mm = String(d.getMonth() + 1).padStart(2, '0')
      const dd = String(d.getDate()).padStart(2, '0')
      const hh = String(d.getHours()).padStart(2, '0')
      const mi = String(d.getMinutes()).padStart(2, '0')
      return `${yyyy}-${mm}-${dd} ${hh}:${mi}`
    }
    return raw.slice(0, 19)
  }
  if (typeof meta.fetched_at === 'number' && Number.isFinite(meta.fetched_at)) {
    const ms = meta.fetched_at < 1e12 ? meta.fetched_at * 1000 : meta.fetched_at
    const d = new Date(ms)
    const mm = String(d.getMonth() + 1).padStart(2, '0')
    const dd = String(d.getDate()).padStart(2, '0')
    const hh = String(d.getHours()).padStart(2, '0')
    const mi = String(d.getMinutes()).padStart(2, '0')
    return `${mm}-${dd} ${hh}:${mi}`
  }
  return meta.source === 'bundled' ? '内置字典' : '已同步'
}

function swatchBackground(primary: string, secondary?: string | null): string {
  if (secondary && secondary !== primary) {
    return `linear-gradient(135deg, ${primary} 0%, ${primary} 50%, ${secondary} 50%, ${secondary} 100%)`
  }
  return primary
}

function sortLearnedPresets(list: PaintFinishPreset[]): PaintFinishPreset[] {
  return [...list].sort((a, b) => {
    const aUnnamed = a.userNamed === false ? 0 : 1
    const bUnnamed = b.userNamed === false ? 0 : 1
    if (aUnnamed !== bUnnamed) return aUnnamed - bUnnamed
    return (a.finishCode ?? 0) - (b.finishCode ?? 0)
  })
}

export function PaintExtrasBar({
  canUndo,
  canRedo,
  undoCount = 0,
  redoCount = 0,
  onUndo,
  onRedo,
  snapshots,
  activeSlot,
  onSaveSlot,
  onApplySlot,
  onClearSlot,
  onCatalogUpdated,
  onNotify,
  initialDictionaryMeta = null,
  catalogRevision = 0,
  disabled = false,
  className = '',
}: PaintExtrasBarProps) {
  const [learnedPresets, setLearnedPresets] = useState<PaintFinishPreset[]>(() =>
    sortLearnedPresets(getLearnedFinishPresets()),
  )
  const [dictMeta, setDictMeta] = useState<PaintFinishDictionaryMeta | null>(initialDictionaryMeta)
  const [dictOpen, setDictOpen] = useState(false)
  const [refreshingDict, setRefreshingDict] = useState(false)
  const [loadingCatalog, setLoadingCatalog] = useState(false)
  const [savingCode, setSavingCode] = useState<number | null>(null)
  const [deletingCode, setDeletingCode] = useState<number | null>(null)
  const [dictStatus, setDictStatus] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)
  const [drafts, setDrafts] = useState<Record<number, LearnedDraftRow>>({})
  const [slotMenu, setSlotMenu] = useState<SlotContextMenuState | null>(null)
  const [popoverPos, setPopoverPos] = useState<{ top: number; left: number; width: number }>({
    top: 80,
    left: 80,
    width: 368,
  })

  const dictBtnRef = useRef<HTMLButtonElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)
  const slotMenuRef = useRef<HTMLDivElement>(null)
  const hasFetchedCatalogRef = useRef(Boolean(initialDictionaryMeta))
  const onCatalogUpdatedRef = useRef(onCatalogUpdated)
  onCatalogUpdatedRef.current = onCatalogUpdated

  const closeDict = useCallback(() => {
    clearGlobalTooltips()
    setDictOpen(false)
  }, [])

  useModalFocus(popoverRef, dictOpen, closeDict)

  const syncLocalLearned = useCallback(() => {
    const next = sortLearnedPresets(getLearnedFinishPresets())
    setLearnedPresets(next)
    setDrafts((prev) => {
      const merged: Record<number, LearnedDraftRow> = {}
      for (const item of next) {
        const code = item.finishCode
        if (typeof code !== 'number') continue
        const existing = prev[code]
        merged[code] = existing ?? {
          label: item.userNamed ? item.label : '',
          category: item.category,
        }
      }
      return merged
    })
  }, [])

  useEffect(() => {
    if (initialDictionaryMeta) {
      setDictMeta(initialDictionaryMeta)
      hasFetchedCatalogRef.current = true
    }
  }, [initialDictionaryMeta])

  useEffect(() => {
    syncLocalLearned()
  }, [catalogRevision, syncLocalLearned])

  // Quietly hydrate paint finish dictionary on first mount so unnamed-finish badges appear immediately.
  useEffect(() => {
    if (hasFetchedCatalogRef.current) return
    let alive = true
    setLoadingCatalog(true)
    void fetchPaintCatalog()
      .then((res) => {
        if (!alive) return
        hasFetchedCatalogRef.current = true
        if (res?.dictionary_meta) setDictMeta(res.dictionary_meta)
        syncLocalLearned()
        onCatalogUpdatedRef.current?.()
      })
      .catch(() => {
        // Keep local learned cache usable even if backend catalog fetch is temporarily unavailable.
      })
      .finally(() => {
        if (alive) setLoadingCatalog(false)
      })
    return () => {
      alive = false
    }
  }, [syncLocalLearned])

  // Refresh local learned list whenever popover opens.
  useEffect(() => {
    if (!dictOpen) return
    syncLocalLearned()
  }, [dictOpen, syncLocalLearned])

  // Position the dictionary popover cleanly inside viewport bounds.
  useLayoutEffect(() => {
    if (!dictOpen) return
    clearGlobalTooltips()
    const updatePos = () => {
      const btn = dictBtnRef.current
      if (!btn) return
      const rect = btn.getBoundingClientRect()
      const vw = window.innerWidth
      const vh = window.innerHeight
      const width = Math.min(380, Math.max(300, vw - 24))
      const estHeight = Math.min(440, vh - 32)
      let left = rect.right - width
      if (left < 12) left = 12
      if (left + width > vw - 12) left = Math.max(12, vw - width - 12)
      let top = rect.bottom + 8
      if (top + estHeight > vh - 12 && rect.top - estHeight - 8 >= 12) {
        top = rect.top - estHeight - 8
      } else if (top + estHeight > vh - 12) {
        top = Math.max(12, vh - estHeight - 12)
      }
      setPopoverPos({ top, left, width })
    }
    updatePos()
    window.addEventListener('resize', updatePos)
    window.addEventListener('scroll', updatePos, true)
    return () => {
      window.removeEventListener('resize', updatePos)
      window.removeEventListener('scroll', updatePos, true)
    }
  }, [dictOpen])

  // Close popover or context menu on outside click.
  useEffect(() => {
    if (!dictOpen && !slotMenu) return
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null
      if (
        dictOpen &&
        popoverRef.current &&
        !popoverRef.current.contains(target) &&
        dictBtnRef.current &&
        !dictBtnRef.current.contains(target)
      ) {
        closeDict()
      }
      if (slotMenu && slotMenuRef.current && !slotMenuRef.current.contains(target)) {
        setSlotMenu(null)
      }
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && slotMenu) {
        setSlotMenu(null)
      }
    }
    window.addEventListener('mousedown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('mousedown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [dictOpen, slotMenu, closeDict])

  const unnamedCount = useMemo(
    () => learnedPresets.filter((p) => p.userNamed === false).length,
    [learnedPresets],
  )

  const handleRefreshDictionary = useCallback(async () => {
    if (refreshingDict) return
    setRefreshingDict(true)
    setDictStatus(null)
    try {
      const res = await refreshPaintFinishDictionary()
      hasFetchedCatalogRef.current = true
      if (res?.dictionary_meta) setDictMeta(res.dictionary_meta)
      syncLocalLearned()
      onCatalogUpdated?.()
      if (res?.dictionary_meta?.error) {
        const msg = `未能连接云端字典（已保留本地缓存）：${res.dictionary_meta.error}`
        setDictStatus({ kind: 'err', text: msg })
        onNotify?.(msg)
      } else {
        const count = res?.remote_finishes?.length ?? res?.dictionary_meta?.remote_count ?? 0
        const msg =
          count > 0
            ? `车漆字典已更新，云端收录 ${count} 种扩展材质`
            : '车漆字典已是最新状态'
        setDictStatus({ kind: 'ok', text: msg })
        onNotify?.(msg)
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '检查新车漆字典失败'
      setDictStatus({ kind: 'err', text: msg })
      onNotify?.(msg)
    } finally {
      setRefreshingDict(false)
    }
  }, [refreshingDict, syncLocalLearned, onCatalogUpdated, onNotify])

  const handleSaveLearned = useCallback(
    async (preset: PaintFinishPreset) => {
      const code = preset.finishCode
      if (typeof code !== 'number' || savingCode !== null) return
      const draft = drafts[code]
      const label = (draft?.label ?? '').trim()
      if (!label) {
        setDictStatus({ kind: 'err', text: `请先为编码 #${code} 输入中文名称` })
        return
      }
      const category = draft?.category ?? preset.category
      setSavingCode(code)
      setDictStatus(null)
      try {
        await saveLearnedPaintFinish({
          code,
          label,
          category,
          twoTone: category === 'two_tone' ? true : preset.twoTone,
          defaultHex: preset.sampleHex || preset.defaultHex,
          defaultSecondaryHex: preset.sampleSecondaryHex ?? preset.defaultSecondaryHex ?? null,
          sampleHex: preset.sampleHex || preset.defaultHex,
          sampleSecondaryHex: preset.sampleSecondaryHex ?? null,
        })
        syncLocalLearned()
        setDrafts((prev) => ({
          ...prev,
          [code]: { label, category },
        }))
        onCatalogUpdated?.()
        const msg = `已将新车漆 #${code} 命名为「${label}」，现可在车漆预设中直接选用`
        setDictStatus({ kind: 'ok', text: msg })
        onNotify?.(msg)
      } catch (err) {
        const msg = err instanceof Error ? err.message : '保存车漆命名失败'
        setDictStatus({ kind: 'err', text: msg })
        onNotify?.(msg)
      } finally {
        setSavingCode(null)
      }
    },
    [drafts, savingCode, syncLocalLearned, onCatalogUpdated, onNotify],
  )

  const handleDeleteLearned = useCallback(
    async (code: number) => {
      if (deletingCode !== null) return
      setDeletingCode(code)
      setDictStatus(null)
      try {
        await deleteLearnedPaintFinish(code)
        syncLocalLearned()
        onCatalogUpdated?.()
        const msg = `已移除本地收录的车漆编码 #${code}`
        setDictStatus({ kind: 'ok', text: msg })
        onNotify?.(msg)
      } catch (err) {
        const msg = err instanceof Error ? err.message : '删除车漆条目失败'
        setDictStatus({ kind: 'err', text: msg })
        onNotify?.(msg)
      } finally {
        setDeletingCode(null)
      }
    },
    [deletingCode, syncLocalLearned, onCatalogUpdated, onNotify],
  )

  const handleSlotClick = (
    slot: PaintSnapshotSlotId,
    e: ReactMouseEvent<HTMLButtonElement>,
  ) => {
    if (disabled) return
    const entry = snapshots[slot]
    if (!entry || e.shiftKey) {
      onSaveSlot(slot)
      return
    }
    onApplySlot(slot)
  }

  const handleSlotContextMenu = (
    slot: PaintSnapshotSlotId,
    e: ReactMouseEvent<HTMLButtonElement>,
  ) => {
    e.preventDefault()
    if (disabled) return
    clearGlobalTooltips()
    const vw = window.innerWidth
    const vh = window.innerHeight
    const x = Math.min(e.clientX, vw - 156)
    const y = Math.min(e.clientY, vh - 92)
    setSlotMenu({ slot, x: Math.max(8, x), y: Math.max(8, y) })
  }

  const barStyle: CSSProperties = {
    display: 'flex',
    flexDirection: 'column',
    gap: 7,
    padding: '7px 8px',
    borderRadius: 10,
    border: '1px solid var(--border)',
    background: 'var(--surface-solid)',
    flex: 'none',
  }

  const topRowStyle: CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
    minWidth: 0,
  }

  const slotsGridStyle: CSSProperties = {
    display: 'grid',
    gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
    gap: 5,
    minWidth: 0,
  }

  const historyWrapStyle: CSSProperties = {
    display: 'inline-flex',
    alignItems: 'center',
    borderRadius: 8,
    border: '1px solid var(--border)',
    background: 'var(--surface-subtle)',
    padding: 2,
    gap: 1,
    flex: 'none',
  }

  const historyBtnStyle: CSSProperties = {
    width: 24,
    height: 22,
    borderRadius: 6,
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    color: 'var(--text-1)',
    transition: 'background 120ms ease, opacity 120ms ease',
  }

  return (
    <div
      className={`fl-livery3d-paint-extras ${className}`.trim()}
      style={barStyle}
      role="toolbar"
      aria-label="车漆历史、方案对比与材质字典"
    >
      {/* Row 1: Paint Undo / Redo (Left) + Paint Dictionary Trigger (Right) */}
      <div className="fl-livery3d-paint-extras-top" style={topRowStyle}>
        <div className="fl-livery3d-paint-extras-history" style={historyWrapStyle}>
          <button
            type="button"
            className="fl-livery3d-paint-extras-hist-btn"
            style={historyBtnStyle}
            disabled={disabled || !canUndo}
            aria-label="撤销车漆修改"
            data-tooltip={
              canUndo
                ? `撤销车漆修改（可撤 ${undoCount} 步）`
                : '暂无可撤销的车漆修改'
            }
            onClick={onUndo}
          >
            <Icon name="undo" size={13} />
          </button>
          <button
            type="button"
            className="fl-livery3d-paint-extras-hist-btn"
            style={historyBtnStyle}
            disabled={disabled || !canRedo}
            aria-label="重做车漆修改"
            data-tooltip={
              canRedo
                ? `重做车漆修改（可恢复 ${redoCount} 步）`
                : '暂无可重做的车漆修改'
            }
            onClick={onRedo}
          >
            <Icon name="redo" size={13} />
          </button>
        </div>

        {/* Right: Paint Dictionary Trigger */}
        <button
          ref={dictBtnRef}
          type="button"
          className={`fl-livery3d-paint-extras-dict-btn${dictOpen ? ' is-open' : ''}${unnamedCount > 0 ? ' has-unnamed' : ''}`}
          aria-expanded={dictOpen}
          aria-haspopup="dialog"
          data-tooltip={
            unnamedCount > 0
              ? `发现 ${unnamedCount} 个未命名的游戏新车漆，点击命名或刷新云端字典`
              : '查看本机收录的新车漆或同步云端车漆字典'
          }
          onClick={() => {
            clearGlobalTooltips()
            setDictOpen((v) => !v)
          }}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            height: 26,
            padding: '0 9px',
            borderRadius: 999,
            border:
              unnamedCount > 0
                ? '1px solid color-mix(in srgb, var(--nothing-red) 48%, var(--border-strong))'
                : dictOpen
                  ? '1px solid color-mix(in srgb, var(--accent) 44%, var(--border-strong))'
                  : '1px solid var(--border-strong)',
            background:
              unnamedCount > 0
                ? 'color-mix(in srgb, var(--nothing-red) 11%, var(--surface-subtle))'
                : dictOpen
                  ? 'color-mix(in srgb, var(--accent) 12%, var(--surface-subtle))'
                  : 'var(--surface-subtle)',
            color:
              unnamedCount > 0
                ? 'var(--nothing-red-ink, var(--nothing-red))'
                : 'var(--text-1)',
            fontSize: 11,
            fontWeight: unnamedCount > 0 || dictOpen ? 600 : 500,
            whiteSpace: 'nowrap',
            flex: 'none',
            transition: 'background 120ms ease, border-color 120ms ease',
          }}
        >
          {unnamedCount > 0 ? (
            <span
              aria-hidden="true"
              style={{
                width: 6,
                height: 6,
                borderRadius: '50%',
                background: 'var(--nothing-red)',
                flex: 'none',
              }}
            />
          ) : (
            <svg
              aria-hidden="true"
              width={12}
              height={12}
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
              <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" />
            </svg>
          )}
          <span>{unnamedCount > 0 ? `新车漆 (${unnamedCount})` : '车漆字典'}</span>
        </button>
      </div>

      {/* Row 2: A / B / C Quick-Compare Snapshot Pills (3-column equal grid) */}
      <div
        className="fl-livery3d-paint-extras-slots"
        style={slotsGridStyle}
      >
        {PAINT_SNAPSHOT_SLOTS.map((slot) => {
          const entry = snapshots[slot]
          const isActive = Boolean(entry && activeSlot === slot)
          const pillStyle: CSSProperties = {
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 4,
            height: 26,
            padding: entry ? '0 4px 0 7px' : '0 6px',
            borderRadius: 999,
            border: isActive
              ? '1px solid color-mix(in srgb, var(--accent) 46%, var(--border-strong))'
              : entry
                ? '1px solid var(--border-strong)'
                : '1px dashed var(--border-strong)',
            background: isActive
              ? 'color-mix(in srgb, var(--accent) 12%, var(--surface-subtle))'
              : entry
                ? 'var(--surface-subtle)'
                : 'transparent',
            color: isActive ? 'var(--text-1)' : entry ? 'var(--text-1)' : 'var(--text-3)',
            fontSize: 11,
            fontWeight: isActive ? 600 : 500,
            lineHeight: 1,
            transition: 'background 120ms ease, border-color 120ms ease, color 120ms ease',
            minWidth: 0,
          }

          return (
            <div
              key={slot}
              className={`fl-livery3d-paint-extras-slot${isActive ? ' is-active' : ''}${entry ? ' is-saved' : ''}`}
              style={pillStyle}
            >
              <button
                type="button"
                disabled={disabled}
                onClick={(e) => handleSlotClick(slot, e)}
                onContextMenu={(e) => handleSlotContextMenu(slot, e)}
                data-tooltip={
                  entry
                    ? `${entry.label} · 点击瞬时切换对比，右键或 Shift+点击覆盖/清空`
                    : `点击将当前整车漆面存入方案 ${slot}`
                }
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 5,
                  flex: '1 1 auto',
                  minWidth: 0,
                  height: '100%',
                  color: 'inherit',
                  fontSize: 'inherit',
                  fontWeight: 'inherit',
                  whiteSpace: 'nowrap',
                }}
              >
                <span
                  aria-hidden="true"
                  style={{
                    width: 9,
                    height: 9,
                    borderRadius: '50%',
                    flex: 'none',
                    border: entry
                      ? '1px solid color-mix(in srgb, var(--text-1) 28%, transparent)'
                      : '1px dashed var(--text-3)',
                    background: entry
                      ? swatchBackground(entry.previewHex, entry.secondaryHex)
                      : 'transparent',
                  }}
                />
                <span>{`方案 ${slot}`}</span>
              </button>
              {entry && (
                <button
                  type="button"
                  disabled={disabled}
                  aria-label={`清空方案 ${slot}`}
                  data-tooltip={`清空方案 ${slot}`}
                  onClick={(e) => {
                    e.stopPropagation()
                    onClearSlot(slot)
                  }}
                  style={{
                    width: 15,
                    height: 15,
                    borderRadius: '50%',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    color: 'var(--text-3)',
                    flex: 'none',
                  }}
                >
                  <Icon name="close" size={9} />
                </button>
              )}
            </div>
          )
        })}
      </div>

      {/* Context Menu for Overwriting / Clearing a Snapshot Slot */}
      {slotMenu &&
        createPortal(
          <div
            ref={slotMenuRef}
            className="fl-livery3d-paint-extras-slot-menu"
            role="menu"
            style={{
              position: 'fixed',
              top: slotMenu.y,
              left: slotMenu.x,
              zIndex: 9600,
              minWidth: 148,
              padding: 4,
              borderRadius: 10,
              border: '1px solid var(--border-strong)',
              background: 'var(--surface-solid)',
              boxShadow: 'var(--shadow-float)',
              display: 'flex',
              flexDirection: 'column',
              gap: 2,
            }}
          >
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                onSaveSlot(slotMenu.slot)
                setSlotMenu(null)
              }}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 7,
                padding: '6px 9px',
                borderRadius: 7,
                fontSize: 12,
                color: 'var(--text-1)',
                textAlign: 'left',
              }}
            >
              <Icon name="check" size={12} />
              <span>{snapshots[slotMenu.slot] ? `覆盖方案 ${slotMenu.slot}` : `存入方案 ${slotMenu.slot}`}</span>
            </button>
            {snapshots[slotMenu.slot] && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  onClearSlot(slotMenu.slot)
                  setSlotMenu(null)
                }}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 7,
                  padding: '6px 9px',
                  borderRadius: 7,
                  fontSize: 12,
                  color: 'var(--nothing-red-ink, var(--nothing-red))',
                  textAlign: 'left',
                }}
              >
                <Icon name="trash" size={12} />
                <span>{`清空方案 ${slotMenu.slot}`}</span>
              </button>
            )}
          </div>,
          document.body,
        )}

      {/* Dictionary & Learned Unknown Finishes Popover */}
      {dictOpen &&
        createPortal(
          <div
            ref={popoverRef}
            className="fl-livery3d-paint-dict-popover"
            role="dialog"
            aria-modal="true"
            aria-label="车漆字典与未知新车漆管理"
            style={{
              position: 'fixed',
              top: popoverPos.top,
              left: popoverPos.left,
              width: popoverPos.width,
              maxHeight: 'min(480px, calc(100vh - 28px))',
              zIndex: 9500,
              borderRadius: 14,
              border: '1px solid var(--border-strong)',
              background: 'var(--surface-solid)',
              boxShadow: 'var(--shadow-float)',
              display: 'flex',
              flexDirection: 'column',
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
                padding: '10px 12px',
                borderBottom: '1px solid var(--border)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
                <strong style={{ fontSize: 13, color: 'var(--text-1)' }}>车漆材质字典</strong>
                {unnamedCount > 0 && (
                  <span
                    style={{
                      fontSize: 10.5,
                      fontWeight: 600,
                      padding: '2px 7px',
                      borderRadius: 999,
                      background: 'color-mix(in srgb, var(--nothing-red) 14%, transparent)',
                      color: 'var(--nothing-red-ink, var(--nothing-red))',
                    }}
                  >
                    {`${unnamedCount} 项待命名`}
                  </span>
                )}
              </div>
              <button
                type="button"
                aria-label="关闭车漆字典"
                onClick={closeDict}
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

            {/* Cloud Sync Strip */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                padding: '8px 12px',
                background: 'var(--surface-subtle)',
                borderBottom: '1px solid var(--border)',
              }}
            >
              <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
                <span style={{ fontSize: 11, color: 'var(--text-2)' }}>
                  {`云端字典：${loadingCatalog ? '读取中…' : formatDictionaryUpdatedAt(dictMeta)}`}
                </span>
                <span
                  style={{
                    fontSize: 10.5,
                    color: 'var(--text-3)',
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  {`云端扩展 ${dictMeta?.remote_count ?? 0} 种 · 本机收录 ${learnedPresets.length} 种`}
                </span>
              </div>
              <button
                type="button"
                disabled={refreshingDict}
                onClick={() => void handleRefreshDictionary()}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  height: 28,
                  padding: '0 10px',
                  borderRadius: 8,
                  border: '1px solid var(--border-strong)',
                  background: 'var(--surface-solid)',
                  color: 'var(--text-1)',
                  fontSize: 11.5,
                  fontWeight: 500,
                  whiteSpace: 'nowrap',
                  flex: 'none',
                }}
              >
                <Icon name="refresh" size={12} />
                <span>{refreshingDict ? '检查中…' : '检查新车漆字典'}</span>
              </button>
            </div>

            {dictStatus && (
              <div
                role="status"
                style={{
                  padding: '7px 12px',
                  fontSize: 11.5,
                  lineHeight: 1.4,
                  borderBottom: '1px solid var(--border)',
                  color:
                    dictStatus.kind === 'ok'
                      ? 'var(--ok, #16a34a)'
                      : 'var(--nothing-red-ink, var(--nothing-red))',
                  background:
                    dictStatus.kind === 'ok'
                      ? 'color-mix(in srgb, var(--ok, #16a34a) 9%, var(--surface-solid))'
                      : 'color-mix(in srgb, var(--nothing-red) 9%, var(--surface-solid))',
                }}
              >
                {dictStatus.text}
              </div>
            )}

            {/* Learned Unknown Finishes List */}
            <div
              style={{
                flex: '1 1 auto',
                overflowY: 'auto',
                padding: 10,
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              {learnedPresets.length === 0 ? (
                <div
                  style={{
                    padding: '20px 12px',
                    textAlign: 'center',
                    color: 'var(--text-3)',
                    fontSize: 12,
                    lineHeight: 1.55,
                  }}
                >
                  当前暂未发现未知车漆编码。
                  <br />
                  打开包含游戏新赛季特殊材质的涂装时，织形会自动收录编码并在此提醒命名。
                </div>
              ) : (
                learnedPresets.map((preset) => {
                  const code = preset.finishCode ?? 0
                  const draft = drafts[code] ?? {
                    label: preset.userNamed ? preset.label : '',
                    category: preset.category,
                  }
                  const isSaving = savingCode === code
                  const isDeleting = deletingCode === code
                  const primaryHex = preset.sampleHex || preset.defaultHex
                  const secondaryHex = preset.sampleSecondaryHex ?? preset.defaultSecondaryHex ?? null
                  const isUnnamed = preset.userNamed === false

                  return (
                    <div
                      key={code}
                      style={{
                        padding: '9px 10px',
                        borderRadius: 10,
                        border: isUnnamed
                          ? '1px solid color-mix(in srgb, var(--nothing-red) 35%, var(--border))'
                          : '1px solid var(--border)',
                        background: 'var(--surface-subtle)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 8,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
                        <span
                          aria-hidden="true"
                          style={{
                            width: 24,
                            height: 24,
                            borderRadius: 7,
                            flex: 'none',
                            border: '1px solid var(--border-strong)',
                            background: swatchBackground(primaryHex, secondaryHex),
                          }}
                        />
                        <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            <span
                              className="dot-num"
                              style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-1)' }}
                            >
                              {`编码 #${code}`}
                            </span>
                            <span
                              style={{
                                fontSize: 10,
                                fontWeight: 600,
                                padding: '1px 6px',
                                borderRadius: 999,
                                background: isUnnamed
                                  ? 'color-mix(in srgb, var(--nothing-red) 14%, transparent)'
                                  : 'color-mix(in srgb, var(--ok, #16a34a) 14%, transparent)',
                                color: isUnnamed
                                  ? 'var(--nothing-red-ink, var(--nothing-red))'
                                  : 'var(--ok, #16a34a)',
                              }}
                            >
                              {isUnnamed ? '待命名' : '已命名'}
                            </span>
                            {preset.seenCount && preset.seenCount > 1 && (
                              <span style={{ fontSize: 10.5, color: 'var(--text-3)' }}>
                                {`出现 ${preset.seenCount} 次`}
                              </span>
                            )}
                          </div>
                          <span
                            style={{
                              fontSize: 11,
                              color: 'var(--text-3)',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                            title={[preset.sampleCar, preset.sampleLivery].filter(Boolean).join(' · ')}
                          >
                            {[
                              preset.sampleCar ? `来源车型：${preset.sampleCar}` : null,
                              preset.sampleLivery ? `涂装：${preset.sampleLivery}` : null,
                            ]
                              .filter(Boolean)
                              .join(' · ') || '来自游戏涂装自动收录'}
                          </span>
                        </div>
                        <button
                          type="button"
                          disabled={isDeleting || isSaving}
                          aria-label={`删除车漆编码 #${code}`}
                          data-tooltip="移除此条收录记录"
                          onClick={() => void handleDeleteLearned(code)}
                          style={{
                            width: 24,
                            height: 24,
                            borderRadius: 6,
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            color: 'var(--text-3)',
                            flex: 'none',
                          }}
                        >
                          <Icon name="trash" size={12} />
                        </button>
                      </div>

                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <input
                          type="text"
                          value={draft.label}
                          maxLength={32}
                          placeholder="输入中文名（如：星夜珠光）"
                          aria-label={`车漆编码 #${code} 的中文名称`}
                          onChange={(e) => {
                            const nextLabel = e.target.value
                            setDrafts((prev) => ({
                              ...prev,
                              [code]: { label: nextLabel, category: draft.category },
                            }))
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault()
                              void handleSaveLearned(preset)
                            }
                          }}
                          style={{
                            flex: '1 1 120px',
                            minWidth: 0,
                            height: 28,
                            padding: '0 8px',
                            borderRadius: 7,
                            border: '1px solid var(--border-strong)',
                            background: 'var(--surface-solid)',
                            color: 'var(--text-1)',
                            fontSize: 12,
                            outline: 'none',
                          }}
                        />
                        <select
                          value={draft.category}
                          aria-label={`车漆编码 #${code} 的分类`}
                          onChange={(e) => {
                            const nextCategory = e.target.value as PaintCategory
                            setDrafts((prev) => ({
                              ...prev,
                              [code]: { label: draft.label, category: nextCategory },
                            }))
                          }}
                          style={{
                            height: 28,
                            padding: '0 6px',
                            borderRadius: 7,
                            border: '1px solid var(--border-strong)',
                            background: 'var(--surface-solid)',
                            color: 'var(--text-1)',
                            fontSize: 11.5,
                            outline: 'none',
                            flex: 'none',
                          }}
                        >
                          {CATEGORY_OPTIONS.map((cat) => (
                            <option
                              key={cat}
                              value={cat}
                              style={{
                                background: 'var(--surface-solid)',
                                color: 'var(--text-1)',
                              }}
                            >
                              {PAINT_CATEGORY_LABELS[cat]}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          disabled={isSaving || isDeleting || !draft.label.trim()}
                          onClick={() => void handleSaveLearned(preset)}
                          style={{
                            height: 28,
                            padding: '0 10px',
                            borderRadius: 7,
                            background: 'var(--accent)',
                            color: 'var(--accent-inv)',
                            fontSize: 11.5,
                            fontWeight: 600,
                            whiteSpace: 'nowrap',
                            flex: 'none',
                          }}
                        >
                          {isSaving ? '保存中…' : '保存命名'}
                        </button>
                      </div>
                    </div>
                  )
                })
              )}
            </div>
          </div>,
          document.body,
        )}
    </div>
  )
}
