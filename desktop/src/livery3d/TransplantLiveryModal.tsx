/**
 * Cross-Vehicle Livery Transplant Modal (跨车型移植拉花 / 涂装).
 *
 * Highlights:
 * - Default "仅移植拉花与车漆（推荐）" mode automatically skips large portrait groups (>= 300 layers)
 *   while allowing manual override per section and per top-level layer/group.
 * - Optional "移植整车全部涂装" mode transfers every selected section cleanly.
 * - Searchable full FH6 vehicle catalog with brand/current-project highlighting.
 * - Uniform aspect-preserving centering onto the target vehicle's section layout.
 */
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useApp } from '../store'
import type { Data } from '../types'
import { Icon, Seg, Switch } from '../ui'
import { SpringCheck } from '../SpringCheck'
import { useModalFocus } from '../useModalFocus'
import {
  executeLiveryTransplant,
  fetchVehiclesCatalog,
  previewLiveryTransplant,
  type LiveryTransplantMode,
  type LiveryTransplantPreview,
  type LiveryTransplantResult,
  type LiveryTransplantSectionPreview,
  type LiveryTransplantSourceInput,
} from './liveryApi'
import type { SectionId } from './liveryAtlasBaker'

export type TransplantSource =
  | {
      kind: 'document'
      documentId: string
      name?: string
      carId?: number
      carName?: string
    }
  | {
      kind: 'library'
      account: string
      slot: string
      stamp?: string
      archived?: boolean
      name?: string
      carId?: number
      carName?: string
    }

export interface TransplantLiveryModalProps {
  open: boolean
  source: TransplantSource | null
  onClose: () => void
  onSuccess: (res: LiveryTransplantResult) => void
}

interface VehicleOption {
  ordinal: number
  name: string
  make: string
  year: number | null
  searchText: string
}

const PORTRAIT_THRESHOLD = 300

function sourceToApiInput(source: TransplantSource): LiveryTransplantSourceInput {
  if (source.kind === 'document') {
    return { source_document_id: source.documentId }
  }
  return {
    source_account: source.account,
    source_slot: source.slot,
    ...(source.stamp ? { source_stamp: source.stamp } : {}),
    source_archived: Boolean(source.archived),
  }
}

function sourceIdentityKey(source: TransplantSource | null): string {
  if (!source) return ''
  if (source.kind === 'document') return `doc:${source.documentId}`
  return `lib:${source.account}:${source.slot}:${source.stamp || ''}:${source.archived ? '1' : '0'}`
}

function buildInitialSelection(
  preview: LiveryTransplantPreview,
  mode: LiveryTransplantMode,
  skipPortraitGroups: boolean,
): Record<string, Set<number>> {
  const next: Record<string, Set<number>> = {}
  const filterPortraits = mode === 'decals_only' && skipPortraitGroups
  for (const sec of preview.sections) {
    const picked = new Set<number>()
    for (const item of sec.top_items) {
      if (item.leaf_count <= 0) continue
      if (filterPortraits && item.is_portrait_like) continue
      picked.add(item.index)
    }
    next[sec.section] = picked
  }
  return next
}

export function TransplantLiveryModal({
  open,
  source,
  onClose,
  onSuccess,
}: TransplantLiveryModalProps) {
  const { project, notify } = useApp()
  const containerRef = useRef<HTMLDivElement>(null)
  const [submitting, setSubmitting] = useState(false)

  const handleClose = useCallback(() => {
    if (!submitting) onClose()
  }, [onClose, submitting])

  useModalFocus(containerRef, open, handleClose)

  const [mode, setMode] = useState<LiveryTransplantMode>('decals_only')
  const [skipPortraitGroups, setSkipPortraitGroups] = useState(true)
  const [includePaint, setIncludePaint] = useState(true)
  const [autoFitAspect, setAutoFitAspect] = useState(true)
  const [targetName, setTargetName] = useState('')
  const [targetNameEdited, setTargetNameEdited] = useState(false)

  const modeRef = useRef<LiveryTransplantMode>(mode)
  modeRef.current = mode
  const skipPortraitGroupsRef = useRef<boolean>(skipPortraitGroups)
  skipPortraitGroupsRef.current = skipPortraitGroups
  const targetNameEditedRef = useRef<boolean>(targetNameEdited)
  targetNameEditedRef.current = targetNameEdited

  const [preview, setPreview] = useState<LiveryTransplantPreview | null>(null)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [previewError, setPreviewError] = useState<string | null>(null)

  const [vehicles, setVehicles] = useState<VehicleOption[]>([])
  const [vehiclesLoading, setVehiclesLoading] = useState(false)
  const [vehicleQuery, setVehicleQuery] = useState('')
  const deferredVehicleQuery = useDeferredValue(vehicleQuery)
  const [targetCarId, setTargetCarId] = useState<number>(0)

  const [selectedBySection, setSelectedBySection] = useState<Record<string, Set<number>>>({})
  const [expandedSections, setExpandedSections] = useState<Record<string, boolean>>({})
  const [submitError, setSubmitError] = useState<string | null>(null)

  const srcKey = sourceIdentityKey(source)
  const projectCarOrdinal = Number((project as Data | null)?.vehicle?.ordinal || 0)

  // Reset modal session state whenever opened for a source
  useEffect(() => {
    if (!open || !source) return
    modeRef.current = 'decals_only'
    skipPortraitGroupsRef.current = true
    targetNameEditedRef.current = false
    setMode('decals_only')
    setSkipPortraitGroups(true)
    setIncludePaint(true)
    setAutoFitAspect(true)
    setTargetNameEdited(false)
    setVehicleQuery('')
    setTargetCarId(0)
    setExpandedSections({})
    setSubmitError(null)
    const hintName = (source.name || '').trim()
    setTargetName(hintName ? `${hintName}（拉花移植）` : '')
  }, [open, srcKey])

  // Load preview analysis from backend
  useEffect(() => {
    if (!open || !source) return
    let alive = true
    setPreview(null)
    setPreviewError(null)
    setPreviewLoading(true)
    void previewLiveryTransplant({
      ...sourceToApiInput(source),
      portrait_threshold: PORTRAIT_THRESHOLD,
    })
      .then((res) => {
        if (!alive) return
        const latestMode = modeRef.current
        const latestSkip = skipPortraitGroupsRef.current
        setPreview(res)
        setSelectedBySection(buildInitialSelection(res, latestMode, latestSkip))
        // Auto-expand the first section that contains a detected portrait group so users immediately see what is skipped
        const firstPortraitSec = res.sections.find((s) => s.portrait_group_count > 0)
        if (firstPortraitSec) {
          setExpandedSections({ [firstPortraitSec.section]: true })
        }
        if (!targetNameEditedRef.current) {
          const suffix = latestMode === 'decals_only' ? '（拉花移植）' : '（整车移植）'
          setTargetName(`${res.source_name}${suffix}`)
        }
      })
      .catch((err) => {
        if (!alive) return
        setPreviewError(err instanceof Error ? err.message : '无法解析源涂装结构')
      })
      .finally(() => {
        if (alive) setPreviewLoading(false)
      })
    return () => {
      alive = false
    }
  }, [open, srcKey])

  // Load full FH6 vehicle catalog once
  useEffect(() => {
    if (!open || vehicles.length > 0) return
    let alive = true
    setVehiclesLoading(true)
    void fetchVehiclesCatalog()
      .then((res) => {
        if (!alive) return
        const rawList: Data[] = Array.isArray(res) ? res : res.vehicles || res.items || []
        const mapped: VehicleOption[] = rawList
          .map((v: Data) => {
            const ordinal = Number(v.ordinal || v.car_id || 0)
            const name = String(
              v.short_zh || v.full_name || v.short_en || v.display_name || v.name || v.media_name || `#${ordinal}`,
            )
            const make = String(v.make_zh || v.make || v.brand || '').trim()
            const yearNum = Number(v.year || 0)
            const year = Number.isFinite(yearNum) && yearNum > 1900 ? yearNum : null
            const searchParts = [
              name,
              make,
              v.short_en,
              v.full_name,
              v.model,
              v.media_name,
              year ? String(year) : '',
              String(ordinal),
            ]
              .filter(Boolean)
              .join(' ')
              .toLowerCase()
            return { ordinal, name, make, year, searchText: searchParts }
          })
          .filter((v) => v.ordinal > 0)
        setVehicles(mapped)
      })
      .catch(() => {
        if (alive) setVehicles([])
      })
      .finally(() => {
        if (alive) setVehiclesLoading(false)
      })
    return () => {
      alive = false
    }
  }, [open, vehicles.length])

  const sourceCarId = preview?.source_car_id ?? source?.carId ?? 0
  const sourceVehicle = useMemo(
    () => vehicles.find((v) => v.ordinal === sourceCarId) || null,
    [vehicles, sourceCarId],
  )
  const sourceMake = sourceVehicle?.make || ''

  // Pick a sensible initial target car (prefer current project car if different from source, else same-brand different car, else first different car)
  useEffect(() => {
    if (!open || vehicles.length === 0) return
    setTargetCarId((prev) => {
      if (prev > 0 && vehicles.some((v) => v.ordinal === prev)) return prev
      if (projectCarOrdinal > 0 && projectCarOrdinal !== sourceCarId && vehicles.some((v) => v.ordinal === projectCarOrdinal)) {
        return projectCarOrdinal
      }
      if (sourceMake) {
        const sibling = vehicles.find((v) => v.make === sourceMake && v.ordinal !== sourceCarId)
        if (sibling) return sibling.ordinal
      }
      const other = vehicles.find((v) => v.ordinal !== sourceCarId)
      return other ? other.ordinal : vehicles[0].ordinal
    })
  }, [open, vehicles, projectCarOrdinal, sourceCarId, sourceMake])

  const handleModeChange = useCallback(
    (nextMode: LiveryTransplantMode) => {
      modeRef.current = nextMode
      setMode(nextMode)
      const nextSkip = nextMode === 'decals_only'
      skipPortraitGroupsRef.current = nextSkip
      setSkipPortraitGroups(nextSkip)
      const suffix = nextMode === 'decals_only' ? '（拉花移植）' : '（整车移植）'
      if (preview) {
        setSelectedBySection(buildInitialSelection(preview, nextMode, nextSkip))
        if (!targetNameEditedRef.current) {
          setTargetName(`${preview.source_name}${suffix}`)
        }
      } else if (!targetNameEditedRef.current) {
        const hintName = (source?.name || '').trim()
        if (hintName) setTargetName(`${hintName}${suffix}`)
      }
    },
    [preview, source?.name],
  )

  const handleToggleSkipPortraits = useCallback(
    (checked: boolean) => {
      skipPortraitGroupsRef.current = checked
      setSkipPortraitGroups(checked)
      if (!preview) return
      setSelectedBySection((prev) => {
        const next: Record<string, Set<number>> = {}
        for (const sec of preview.sections) {
          const cur = new Set(prev[sec.section] ?? [])
          for (const item of sec.top_items) {
            if (!item.is_portrait_like) continue
            if (checked) cur.delete(item.index)
            else if (item.leaf_count > 0) cur.add(item.index)
          }
          next[sec.section] = cur
        }
        return next
      })
    },
    [preview],
  )

  const toggleSectionAll = useCallback((sec: LiveryTransplantSectionPreview) => {
    setSelectedBySection((prev) => {
      const cur = prev[sec.section] ?? new Set<number>()
      const anySelected = cur.size > 0
      const nextSet = new Set<number>()
      if (!anySelected) {
        const filterPortraits = mode === 'decals_only' && skipPortraitGroups
        for (const item of sec.top_items) {
          if (item.leaf_count <= 0) continue
          if (filterPortraits && item.is_portrait_like) continue
          nextSet.add(item.index)
        }
        // If all items in this section were portrait-like and user explicitly clicked the section pill, select all of them
        if (nextSet.size === 0) {
          for (const item of sec.top_items) {
            if (item.leaf_count > 0) nextSet.add(item.index)
          }
        }
      }
      return { ...prev, [sec.section]: nextSet }
    })
  }, [mode, skipPortraitGroups])

  const toggleTopItem = useCallback((section: SectionId, index: number) => {
    setSelectedBySection((prev) => {
      const nextSet = new Set(prev[section] ?? [])
      if (nextSet.has(index)) nextSet.delete(index)
      else nextSet.add(index)
      return { ...prev, [section]: nextSet }
    })
  }, [])

  const applyQuickSelection = useCallback(
    (kind: 'decals' | 'all' | 'none') => {
      if (!preview) return
      if (kind === 'none') {
        const empty: Record<string, Set<number>> = {}
        for (const sec of preview.sections) empty[sec.section] = new Set()
        setSelectedBySection(empty)
        return
      }
      if (kind === 'decals') {
        setSelectedBySection(buildInitialSelection(preview, 'decals_only', true))
        return
      }
      setSelectedBySection(buildInitialSelection(preview, 'full', false))
    },
    [preview],
  )

  const filteredVehicles = useMemo(() => {
    const q = deferredVehicleQuery.trim().toLowerCase()
    const terms = q ? q.split(/\s+/).filter(Boolean) : []
    const matched = terms.length
      ? vehicles.filter((v) => terms.every((t) => v.searchText.includes(t)))
      : vehicles

    const rank = (v: VehicleOption): number => {
      if (v.ordinal === targetCarId && !terms.length) return 0
      if (projectCarOrdinal > 0 && v.ordinal === projectCarOrdinal && v.ordinal !== sourceCarId) return 1
      if (sourceMake && v.make === sourceMake && v.ordinal !== sourceCarId) return 2
      if (v.ordinal === sourceCarId) return 4
      return 3
    }
    const sorted = [...matched].sort((a, b) => {
      const ra = rank(a)
      const rb = rank(b)
      if (ra !== rb) return ra - rb
      return a.name.localeCompare(b.name, 'zh-CN')
    })
    return {
      total: sorted.length,
      items: sorted.slice(0, 80),
    }
  }, [vehicles, deferredVehicleQuery, targetCarId, projectCarOrdinal, sourceCarId, sourceMake])

  const selectedVehicle = useMemo(
    () => vehicles.find((v) => v.ordinal === targetCarId) || null,
    [vehicles, targetCarId],
  )

  // Live selected/skipped layer counters
  const summary = useMemo(() => {
    if (!preview) {
      return {
        copiedLayers: 0,
        skippedLayers: 0,
        activeSections: 0,
        portraitGroupsDetected: 0,
        portraitLayersDetected: 0,
      }
    }
    let copiedLayers = 0
    let skippedLayers = 0
    let activeSections = 0
    let portraitGroupsDetected = 0
    let portraitLayersDetected = 0

    for (const sec of preview.sections) {
      const picked = selectedBySection[sec.section] ?? new Set<number>()
      let secCopied = 0
      for (const item of sec.top_items) {
        if (item.is_portrait_like) {
          portraitGroupsDetected += 1
          portraitLayersDetected += item.leaf_count
        }
        if (picked.has(item.index)) {
          copiedLayers += item.leaf_count
          secCopied += item.leaf_count
        } else {
          skippedLayers += item.leaf_count
        }
      }
      if (secCopied > 0) activeSections += 1
    }
    return {
      copiedLayers,
      skippedLayers,
      activeSections,
      portraitGroupsDetected,
      portraitLayersDetected,
    }
  }, [preview, selectedBySection])

  const canSubmit =
    !submitting &&
    !previewLoading &&
    Boolean(preview) &&
    targetCarId > 0 &&
    (summary.copiedLayers > 0 || includePaint)

  const handleSubmit = useCallback(async () => {
    if (!source || !preview || !canSubmit) return
    setSubmitting(true)
    setSubmitError(null)
    try {
      const selectedSections: SectionId[] = []
      const selectedTopIndices: Record<string, number[]> = {}
      for (const sec of preview.sections) {
        const picked = Array.from(selectedBySection[sec.section] ?? []).sort((a, b) => a - b)
        selectedTopIndices[sec.section] = picked
        if (picked.length > 0) selectedSections.push(sec.section)
      }
      const res = await executeLiveryTransplant({
        ...sourceToApiInput(source),
        target_car_id: targetCarId,
        target_name: targetName.trim() || undefined,
        mode,
        include_paint: includePaint,
        skip_portrait_groups: mode === 'decals_only' ? skipPortraitGroups : false,
        portrait_threshold: PORTRAIT_THRESHOLD,
        selected_sections: selectedSections,
        selected_top_indices: selectedTopIndices,
        auto_fit_aspect: autoFitAspect,
      })
      notify(`已为「${res.target_car_name}」生成移植草稿（迁入 ${res.copied_layers.toLocaleString()} 层）`)
      onSuccess(res)
      onClose()
    } catch (err) {
      const msg = err instanceof Error ? err.message : '跨车型移植失败，请稍后重试'
      setSubmitError(msg)
      notify(msg)
    } finally {
      setSubmitting(false)
    }
  }, [
    autoFitAspect,
    canSubmit,
    includePaint,
    mode,
    notify,
    onClose,
    onSuccess,
    preview,
    selectedBySection,
    skipPortraitGroups,
    source,
    targetCarId,
    targetName,
  ])

  if (!open || !source) return null

  const sourceTitle = preview?.source_name || source.name || '未命名涂装'
  const sourceCarLabel = preview?.source_car_name || source.carName || (sourceCarId ? `车型 #${sourceCarId}` : '')

  return createPortal(
    <div className="fl-hard-alert-backdrop" onClick={handleClose}>
      <div
        ref={containerRef}
        className="fl-ins-modal"
        style={{ width: 'min(880px, 94vw)', height: 'min(680px, 88vh)', maxHeight: '88vh' }}
        role="dialog"
        aria-modal="true"
        aria-label="跨车型移植拉花与涂装"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="fl-ins-head">
          <div className="fl-ins-head-left" style={{ minWidth: 0 }}>
            <strong style={{ fontSize: 15, whiteSpace: 'nowrap' }}>跨车型移植涂装</strong>
            <span
              className="fl-ins-badge"
              style={{ maxWidth: 360, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
              title={`${sourceTitle}${sourceCarLabel ? ` · ${sourceCarLabel}` : ''}`}
            >
              {sourceTitle}
              {sourceCarLabel ? ` · ${sourceCarLabel}` : ''}
            </span>
            {preview && (
              <span style={{ fontSize: 11.5, color: 'var(--text-3)', fontVariantNumeric: 'tabular-nums' }}>
                源涂装共 {preview.total_layers.toLocaleString()} 层
              </span>
            )}
          </div>
          <div className="fl-ins-head-right">
            <button
              type="button"
              className="fl-ed3d-row-act"
              aria-label="关闭"
              disabled={submitting}
              onClick={handleClose}
            >
              <Icon name="close" size={14} />
            </button>
          </div>
        </div>

        {/* Mode Switcher */}
        <Seg<LiveryTransplantMode>
          label="涂装移植模式"
          className="fl-ed3d-seg fl-ed3d-seg-full"
          value={mode}
          onChange={handleModeChange}
          options={[
            { value: 'decals_only', label: '仅移植拉花与车漆（推荐）' },
            { value: 'full', label: '移植整车全部涂装' },
          ]}
        />

        {/* Body: Two-Column Workspace */}
        <div
          style={{
            flex: '1 1 0',
            minHeight: 0,
            display: 'grid',
            gridTemplateColumns: 'minmax(270px, 0.95fr) minmax(320px, 1.15fr)',
            gap: 14,
            overflow: 'hidden',
          }}
        >
          {/* Left Column: Target Vehicle Picker & Draft Name */}
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
              minHeight: 0,
              padding: 12,
              borderRadius: 12,
              border: '1px solid var(--border)',
              background: 'var(--surface-subtle)',
              overflow: 'hidden',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-1)' }}>1. 选择目标车型</span>
              <span style={{ fontSize: 11, color: 'var(--text-3)', fontVariantNumeric: 'tabular-nums' }}>
                {vehiclesLoading ? '加载车库…' : `匹配 ${filteredVehicles.total} 台`}
              </span>
            </div>

            <input
              type="search"
              data-modal-initial-focus=""
              className="fl-liv-search"
              style={{ width: '100%', boxSizing: 'border-box', flex: 'none', height: 34, minHeight: 34 }}
              placeholder="搜索品牌、车名、年份或编号…"
              value={vehicleQuery}
              onChange={(e) => setVehicleQuery(e.target.value)}
            />

            <div
              style={{
                flex: '1 1 0',
                minHeight: 0,
                overflowY: 'auto',
                display: 'flex',
                flexDirection: 'column',
                gap: 5,
                paddingRight: 2,
              }}
            >
              {vehiclesLoading && vehicles.length === 0 ? (
                <div style={{ padding: '28px 12px', textAlign: 'center', fontSize: 12, color: 'var(--text-3)' }}>
                  正在读取本机实车目录…
                </div>
              ) : filteredVehicles.items.length === 0 ? (
                <div style={{ padding: '28px 12px', textAlign: 'center', fontSize: 12, color: 'var(--text-3)' }}>
                  未找到匹配车型，请换个关键词试试。
                </div>
              ) : (
                filteredVehicles.items.map((car) => {
                  const isSelected = car.ordinal === targetCarId
                  const isCurrentProject = projectCarOrdinal > 0 && car.ordinal === projectCarOrdinal
                  const isSameBrand = Boolean(sourceMake && car.make === sourceMake && car.ordinal !== sourceCarId)
                  const isSourceCar = car.ordinal === sourceCarId
                  return (
                    <button
                      key={car.ordinal}
                      type="button"
                      onClick={() => setTargetCarId(car.ordinal)}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        width: '100%',
                        padding: '8px 10px',
                        borderRadius: 9,
                        border: isSelected
                          ? '1px solid var(--accent)'
                          : '1px solid var(--border)',
                        background: isSelected
                          ? 'color-mix(in srgb, var(--accent) 13%, var(--surface-solid))'
                          : 'var(--surface-solid)',
                        color: 'var(--text-1)',
                        textAlign: 'left',
                        cursor: 'pointer',
                        transition: 'border-color 120ms ease, background 120ms ease',
                      }}
                    >
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div
                          style={{
                            fontSize: 12.5,
                            fontWeight: isSelected ? 600 : 500,
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                          }}
                        >
                          {car.name}
                        </div>
                        <div style={{ fontSize: 11, color: 'var(--text-3)', marginTop: 1 }}>
                          {[car.make, car.year ? `${car.year}` : '', `#${car.ordinal}`].filter(Boolean).join(' · ')}
                        </div>
                      </div>
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5, flex: 'none' }}>
                        {isCurrentProject && !isSourceCar && (
                          <span
                            style={{
                              fontSize: 10.5,
                              padding: '1px 6px',
                              borderRadius: 999,
                              background: 'color-mix(in srgb, var(--accent) 16%, transparent)',
                              color: 'var(--nothing-red-ink, var(--accent))',
                              fontWeight: 600,
                            }}
                          >
                            当前工程推荐
                          </span>
                        )}
                        {!isCurrentProject && isSameBrand && (
                          <span
                            style={{
                              fontSize: 10.5,
                              padding: '1px 6px',
                              borderRadius: 999,
                              background: 'var(--surface-subtle)',
                              border: '1px solid var(--border)',
                              color: 'var(--text-2)',
                            }}
                          >
                            同品牌推荐
                          </span>
                        )}
                        {isSourceCar && (
                          <span
                            style={{
                              fontSize: 10.5,
                              padding: '1px 6px',
                              borderRadius: 999,
                              background: 'var(--surface-subtle)',
                              color: 'var(--text-3)',
                            }}
                          >
                            源车型
                          </span>
                        )}
                        {isSelected && <Icon name="check" size={14} />}
                      </div>
                    </button>
                  )
                })
              )}
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, paddingTop: 6, borderTop: '1px solid var(--border)' }}>
              <label htmlFor="fl-transplant-draft-name" style={{ fontSize: 11.5, color: 'var(--text-2)' }}>
                新涂装草稿名称
              </label>
              <input
                id="fl-transplant-draft-name"
                type="text"
                className="fl-liv-search"
                style={{ width: '100%', boxSizing: 'border-box', flex: 'none', height: 34, minHeight: 34 }}
                maxLength={100}
                placeholder="输入新草稿名称…"
                value={targetName}
                onChange={(e) => {
                  targetNameEditedRef.current = true
                  setTargetName(e.target.value)
                  setTargetNameEdited(true)
                }}
              />
            </div>
          </div>

          {/* Right Column: Options & Section/Group Checklist */}
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
              minHeight: 0,
              padding: 12,
              borderRadius: 12,
              border: '1px solid var(--border)',
              background: 'var(--surface-subtle)',
              overflow: 'hidden',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-1)' }}>2. 移植规则与分区筛选</span>
              {preview && preview.sections.length > 0 && (
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 11 }}>
                  <button
                    type="button"
                    onClick={() => applyQuickSelection('decals')}
                    style={{ background: 'none', border: 'none', padding: 0, color: 'var(--nothing-red-ink, var(--accent))', cursor: 'pointer', fontSize: 11 }}
                  >
                    仅留拉花
                  </button>
                  <button
                    type="button"
                    onClick={() => applyQuickSelection('all')}
                    style={{ background: 'none', border: 'none', padding: 0, color: 'var(--text-2)', cursor: 'pointer', fontSize: 11 }}
                  >
                    全选
                  </button>
                  <button
                    type="button"
                    onClick={() => applyQuickSelection('none')}
                    style={{ background: 'none', border: 'none', padding: 0, color: 'var(--text-3)', cursor: 'pointer', fontSize: 11 }}
                  >
                    清空
                  </button>
                </div>
              )}
            </div>

            {/* Control Switches */}
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
                padding: '9px 11px',
                borderRadius: 10,
                background: 'var(--surface-solid)',
                border: '1px solid var(--border)',
                flex: 'none',
              }}
            >
              {mode === 'decals_only' && (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 12, fontWeight: 500, color: 'var(--text-1)' }}>
                      自动跳过超大立绘组（≥ {PORTRAIT_THRESHOLD} 层）
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--text-3)' }}>
                      {summary.portraitGroupsDetected > 0
                        ? `已识别 ${summary.portraitGroupsDetected} 组疑似立绘（共 ${summary.portraitLayersDetected.toLocaleString()} 层），下方仍可单独勾回`
                        : '当前源涂装未检测到 ≥ 300 层的立绘大组'}
                    </div>
                  </div>
                  <Switch
                    label="自动跳过超大立绘组"
                    checked={skipPortraitGroups}
                    onChange={handleToggleSkipPortraits}
                    disabled={submitting || !preview}
                  />
                </div>
              )}

              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <span style={{ fontSize: 12, fontWeight: 500, color: 'var(--text-1)' }}>同步移植整车车漆</span>
                    {preview?.paint_summary?.body_hex && (
                      <span
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4,
                          padding: '1px 6px 1px 4px',
                          borderRadius: 999,
                          border: '1px solid var(--border)',
                          background: 'var(--surface-subtle)',
                          fontSize: 10,
                          color: 'var(--text-3)',
                          fontFamily: 'var(--font-mono, monospace)',
                          lineHeight: 1.4,
                        }}
                      >
                        <span
                          aria-hidden="true"
                          style={{
                            width: 8,
                            height: 8,
                            borderRadius: '50%',
                            flex: 'none',
                            background: preview.paint_summary.body_hex,
                            border: '1px solid var(--border-strong)',
                          }}
                        />
                        {preview.paint_summary.body_hex.toUpperCase()}
                      </span>
                    )}
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--text-3)' }}>
                    {preview?.has_custom_paint
                      ? '迁移车身/机盖/尾翼/轮毂/卡钳/车窗与贴纸光泽，并自动解绑云端共享头'
                      : '源涂装使用默认车漆，可按需一并带入'}
                  </div>
                </div>
                <Switch
                  label="同步移植整车车漆"
                  checked={includePaint}
                  onChange={setIncludePaint}
                  disabled={submitting}
                />
              </div>

              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 12, fontWeight: 500, color: 'var(--text-1)' }}>按目标车比例等比居中适配</div>
                  <div style={{ fontSize: 11, color: 'var(--text-3)' }}>
                    温和缩放至目标车身尺寸（0.65×–1.45×），保持所有圆形车标长宽比不拉扁
                  </div>
                </div>
                <Switch
                  label="按目标车比例等比居中适配"
                  checked={autoFitAspect}
                  onChange={setAutoFitAspect}
                  disabled={submitting}
                />
              </div>
            </div>

            {/* Section Capsules & Expandable Top-Level Groups */}
            <div
              style={{
                flex: '1 1 0',
                minHeight: 0,
                overflowY: 'auto',
                display: 'flex',
                flexDirection: 'column',
                gap: 7,
                paddingRight: 2,
              }}
            >
              {previewLoading ? (
                <div style={{ padding: '32px 12px', textAlign: 'center', fontSize: 12, color: 'var(--text-3)' }}>
                  正在分析源涂装的 11 个分区与图层组…
                </div>
              ) : previewError ? (
                <div
                  style={{
                    padding: '14px 12px',
                    borderRadius: 10,
                    background: 'color-mix(in srgb, var(--accent) 10%, var(--surface-solid))',
                    border: '1px solid color-mix(in srgb, var(--accent) 32%, transparent)',
                    fontSize: 12,
                    color: 'var(--text-1)',
                  }}
                >
                  {previewError}
                </div>
              ) : !preview || preview.sections.length === 0 ? (
                <div style={{ padding: '28px 12px', textAlign: 'center', fontSize: 12, color: 'var(--text-3)' }}>
                  源涂装暂无贴图层，开启「同步移植整车车漆」后可将车漆方案直接迁入新车。
                </div>
              ) : (
                preview.sections.map((sec) => {
                  const picked = selectedBySection[sec.section] ?? new Set<number>()
                  const secCopied = sec.top_items.reduce(
                    (acc, it) => acc + (picked.has(it.index) ? it.leaf_count : 0),
                    0,
                  )
                  const active = secCopied > 0
                  const expanded = Boolean(expandedSections[sec.section])

                  return (
                    <div
                      key={sec.section}
                      style={{
                        borderRadius: 10,
                        border: active
                          ? '1px solid color-mix(in srgb, var(--accent) 42%, var(--border))'
                          : '1px solid var(--border)',
                        background: 'var(--surface-solid)',
                        overflow: 'hidden',
                        flex: 'none',
                      }}
                    >
                      {/* Section Header Row */}
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                          padding: '7px 10px',
                        }}
                      >
                        <label
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 8,
                            cursor: 'pointer',
                            minWidth: 0,
                            flex: 1,
                          }}
                        >
                          <SpringCheck
                            checked={active && secCopied >= sec.total_layers}
                            indeterminate={active && secCopied < sec.total_layers}
                            size={16}
                            ariaLabel={`选择${sec.label}分区`}
                            onChange={() => toggleSectionAll(sec)}
                          />
                          <strong style={{ fontSize: 12.5, color: active ? 'var(--text-1)' : 'var(--text-3)' }}>
                            {sec.label}
                          </strong>
                          <span
                            style={{
                              fontSize: 11,
                              color: 'var(--text-3)',
                              fontVariantNumeric: 'tabular-nums',
                            }}
                          >
                            {secCopied.toLocaleString()} / {sec.total_layers.toLocaleString()} 层
                          </span>
                          {sec.portrait_group_count > 0 && (
                            <span
                              style={{
                                fontSize: 10.5,
                                padding: '1px 6px',
                                borderRadius: 999,
                                background: 'color-mix(in srgb, var(--accent) 13%, var(--surface-subtle))',
                                color: 'var(--nothing-red-ink, var(--accent))',
                                fontWeight: 600,
                              }}
                            >
                              含 {sec.portrait_group_count} 组疑似立绘
                            </span>
                          )}
                        </label>

                        <button
                          type="button"
                          onClick={() =>
                            setExpandedSections((prev) => ({ ...prev, [sec.section]: !prev[sec.section] }))
                          }
                          aria-expanded={expanded}
                          style={{
                            background: 'var(--surface-subtle)',
                            border: '1px solid var(--border)',
                            borderRadius: 999,
                            padding: '2px 8px',
                            fontSize: 11,
                            color: 'var(--text-2)',
                            cursor: 'pointer',
                            flex: 'none',
                          }}
                        >
                          {expanded ? '收起' : `明细 (${sec.top_items.length})`}
                        </button>
                      </div>

                      {/* Expanded Top-Level Items */}
                      {expanded && (
                        <div
                          style={{
                            borderTop: '1px solid var(--border)',
                            padding: '6px 10px 8px',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 4,
                            maxHeight: 180,
                            overflowY: 'auto',
                            background: 'color-mix(in srgb, var(--surface-subtle) 55%, var(--surface-solid))',
                          }}
                        >
                          {sec.top_items.map((item) => {
                            const checked = picked.has(item.index)
                            return (
                              <label
                                key={item.index}
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'space-between',
                                  gap: 8,
                                  padding: '4px 6px',
                                  borderRadius: 7,
                                  cursor: 'pointer',
                                  background: checked ? 'transparent' : 'color-mix(in srgb, var(--border) 22%, transparent)',
                                  opacity: checked ? 1 : 0.72,
                                }}
                              >
                                <span
                                  style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: 7,
                                    minWidth: 0,
                                    flex: 1,
                                  }}
                                >
                                  <SpringCheck
                                    checked={checked}
                                    size={15}
                                    ariaLabel={`选择${item.name}`}
                                    onChange={() => toggleTopItem(sec.section, item.index)}
                                  />
                                  <span
                                    style={{
                                      fontSize: 11.5,
                                      color: 'var(--text-1)',
                                      whiteSpace: 'nowrap',
                                      overflow: 'hidden',
                                      textOverflow: 'ellipsis',
                                    }}
                                    title={item.name}
                                  >
                                    {item.name}
                                  </span>
                                  {item.hidden && (
                                    <span style={{ fontSize: 10, color: 'var(--text-3)' }}>已隐藏</span>
                                  )}
                                </span>
                                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flex: 'none' }}>
                                  {item.is_portrait_like && (
                                    <span
                                      style={{
                                        fontSize: 10.5,
                                        padding: '1px 6px',
                                        borderRadius: 999,
                                        background: 'color-mix(in srgb, var(--accent) 16%, var(--surface-solid))',
                                        border: '1px solid color-mix(in srgb, var(--accent) 34%, transparent)',
                                        color: 'var(--nothing-red-ink, var(--accent))',
                                        fontWeight: 600,
                                        fontVariantNumeric: 'tabular-nums',
                                      }}
                                    >
                                      疑似立绘 · {item.leaf_count.toLocaleString()} 层
                                    </span>
                                  )}
                                  {!item.is_portrait_like && (
                                    <span
                                      style={{
                                        fontSize: 11,
                                        color: 'var(--text-3)',
                                        fontVariantNumeric: 'tabular-nums',
                                      }}
                                    >
                                      {item.leaf_count.toLocaleString()} 层
                                    </span>
                                  )}
                                </span>
                              </label>
                            )
                          })}
                        </div>
                      )}
                    </div>
                  )
                })
              )}
            </div>
          </div>
        </div>

        {submitError && (
          <div
            role="alert"
            style={{
              padding: '8px 12px',
              borderRadius: 9,
              background: 'color-mix(in srgb, var(--accent) 12%, var(--surface-subtle))',
              border: '1px solid color-mix(in srgb, var(--accent) 38%, transparent)',
              fontSize: 12,
              color: 'var(--text-1)',
              flex: 'none',
            }}
          >
            {submitError}
          </div>
        )}

        {/* Footer */}
        <div className="fl-ins-foot">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
            <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-1)', fontVariantNumeric: 'tabular-nums' }}>
              预计迁入 {summary.copiedLayers.toLocaleString()} 层
              {summary.skippedLayers > 0 ? `（跳过 ${summary.skippedLayers.toLocaleString()} 层）` : ''}
              {summary.activeSections > 0 ? ` · ${summary.activeSections} 个分区` : ''}
              {includePaint ? ' · 含车漆' : ' · 不含车漆'}
            </div>
            <div style={{ fontSize: 11, color: 'var(--text-3)' }}>
              {selectedVehicle
                ? `目标车型：${selectedVehicle.name}（将生成全新本机草稿，不影响原涂装）`
                : '请先在左侧选择目标车型'}
            </div>
          </div>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flex: 'none' }}>
            <button
              type="button"
              className="btn-ghost"
              style={{ height: 32, minHeight: 32, padding: '0 14px', fontSize: 12 }}
              disabled={submitting}
              onClick={handleClose}
            >
              取消
            </button>
            <button
              type="button"
              className="btn-primary"
              style={{ height: 32, minHeight: 32, padding: '0 16px', lineHeight: 1, fontSize: 12 }}
              disabled={!canSubmit}
              onClick={() => void handleSubmit()}
            >
              {submitting ? '正在生成新车草稿…' : '生成新车草稿并进入 3D 编辑器'}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  )
}
