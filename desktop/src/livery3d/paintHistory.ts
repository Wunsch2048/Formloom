/**
 * Independent Car Paint Undo/Redo History & A/B/C Snapshot Comparison Hook.
 *
 * Maintains a per-document deep-cloned paint history stack (up to 40 steps) plus
 * 3 quick-compare A/B/C snapshot slots persisted per document in sessionStorage
 * (with in-memory fallback when sessionStorage is unavailable).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  normalizePaintState,
  resolveFinishPreset,
  type LiveryPaintState,
} from './paintCatalog'

export type PaintSnapshotSlotId = 'A' | 'B' | 'C'

export interface PaintSnapshotEntry {
  id: PaintSnapshotSlotId
  label: string
  paint: LiveryPaintState
  savedAt: number
  previewHex: string
  secondaryHex?: string | null
}

export type PaintSnapshotMap = Record<PaintSnapshotSlotId, PaintSnapshotEntry | null>

export const PAINT_SNAPSHOT_SLOTS: readonly PaintSnapshotSlotId[] = ['A', 'B', 'C']
export const PAINT_HISTORY_LIMIT = 40

const STORAGE_PREFIX = 'formloom.paintSnapshots.v1.'
const memorySnapshotsByDoc = new Map<string, PaintSnapshotMap>()

function emptySnapshotMap(): PaintSnapshotMap {
  return { A: null, B: null, C: null }
}

function docStorageKey(docId: string | null | undefined): string {
  const clean = typeof docId === 'string' ? docId.trim() : ''
  return clean || '__untitled__'
}

export function clonePaintState(paint: LiveryPaintState): LiveryPaintState {
  try {
    return normalizePaintState(structuredClone(paint))
  } catch {
    return normalizePaintState(JSON.parse(JSON.stringify(paint)) as LiveryPaintState)
  }
}

function stablePaintSignature(paint: LiveryPaintState | null | undefined): string {
  if (!paint) return ''
  const norm = normalizePaintState(paint)
  const advEntries = Object.entries(norm.advanced_groups || {}).sort(([a], [b]) =>
    a.localeCompare(b),
  )
  return JSON.stringify({
    body: norm.body,
    hood: norm.hood,
    wing: norm.wing,
    mirror: norm.mirror,
    rims: norm.rims,
    brakes: norm.brakes,
    window_tint: norm.window_tint,
    vinyl_finish: norm.vinyl_finish,
    advanced_groups: advEntries,
    raw_stripes: norm.raw_stripes || [],
  })
}

export function paintStatesEqual(
  a: LiveryPaintState | null | undefined,
  b: LiveryPaintState | null | undefined,
): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return stablePaintSignature(a) === stablePaintSignature(b)
}

function normalizeHex(raw: unknown, fallback: string): string {
  if (typeof raw === 'string' && /^#[0-9a-fA-F]{6}$/.test(raw.trim())) {
    return raw.trim().toUpperCase()
  }
  return fallback
}

export function extractPaintPreviewColors(paint: LiveryPaintState): {
  previewHex: string
  secondaryHex: string | null
} {
  const norm = normalizePaintState(paint)
  const body = norm.body
  const preset = resolveFinishPreset(body.finish, body.finish_code)
  const previewHex = normalizeHex(body.hex, preset.defaultHex || '#E8EAEE')
  const secondaryHex = preset.twoTone
    ? normalizeHex(body.secondary_hex, preset.defaultSecondaryHex || '') || null
    : body.secondary_hex
      ? normalizeHex(body.secondary_hex, '') || null
      : null
  return { previewHex, secondaryHex }
}

function sanitizeStoredSnapshot(
  slot: PaintSnapshotSlotId,
  raw: unknown,
): PaintSnapshotEntry | null {
  if (!raw || typeof raw !== 'object') return null
  const obj = raw as Record<string, unknown>
  if (!obj.paint || typeof obj.paint !== 'object') return null
  const paint = normalizePaintState(obj.paint as Partial<LiveryPaintState>)
  const colors = extractPaintPreviewColors(paint)
  const label =
    typeof obj.label === 'string' && obj.label.trim()
      ? obj.label.trim().slice(0, 32)
      : `方案 ${slot}`
  const savedAt =
    typeof obj.savedAt === 'number' && Number.isFinite(obj.savedAt)
      ? obj.savedAt
      : Date.now()
  return {
    id: slot,
    label,
    paint,
    savedAt,
    previewHex: normalizeHex(obj.previewHex, colors.previewHex),
    secondaryHex:
      obj.secondaryHex === null
        ? null
        : typeof obj.secondaryHex === 'string'
          ? normalizeHex(obj.secondaryHex, colors.secondaryHex || '') || null
          : colors.secondaryHex,
  }
}

function loadSnapshotsForDoc(docKey: string): PaintSnapshotMap {
  try {
    const raw = sessionStorage.getItem(STORAGE_PREFIX + docKey)
    if (raw) {
      const parsed = JSON.parse(raw) as Record<string, unknown>
      if (parsed && typeof parsed === 'object') {
        const next: PaintSnapshotMap = {
          A: sanitizeStoredSnapshot('A', parsed.A),
          B: sanitizeStoredSnapshot('B', parsed.B),
          C: sanitizeStoredSnapshot('C', parsed.C),
        }
        memorySnapshotsByDoc.set(docKey, next)
        return next
      }
    }
  } catch {
    // Fall back to in-memory snapshot map.
  }
  const cached = memorySnapshotsByDoc.get(docKey)
  if (!cached) return emptySnapshotMap()
  return {
    A: cached.A ? { ...cached.A, paint: clonePaintState(cached.A.paint) } : null,
    B: cached.B ? { ...cached.B, paint: clonePaintState(cached.B.paint) } : null,
    C: cached.C ? { ...cached.C, paint: clonePaintState(cached.C.paint) } : null,
  }
}

function persistSnapshotsForDoc(docKey: string, map: PaintSnapshotMap): void {
  const cloned: PaintSnapshotMap = {
    A: map.A ? { ...map.A, paint: clonePaintState(map.A.paint) } : null,
    B: map.B ? { ...map.B, paint: clonePaintState(map.B.paint) } : null,
    C: map.C ? { ...map.C, paint: clonePaintState(map.C.paint) } : null,
  }
  memorySnapshotsByDoc.set(docKey, cloned)
  try {
    const hasAny = Boolean(cloned.A || cloned.B || cloned.C)
    if (!hasAny) {
      sessionStorage.removeItem(STORAGE_PREFIX + docKey)
    } else {
      sessionStorage.setItem(STORAGE_PREFIX + docKey, JSON.stringify(cloned))
    }
  } catch {
    // Ignore storage quota or private-mode restrictions; memory cache stays intact.
  }
}

export interface UsePaintHistoryResult {
  /** Push the previous paint state onto the undo stack before applying a paint mutation */
  recordPaintSnapshot: (prevPaint: LiveryPaintState) => void
  /** Revert to the previous paint state; returns true if a state was restored */
  undoPaint: () => boolean
  /** Re-apply the most recently undone paint state; returns true if a state was restored */
  redoPaint: () => boolean
  canUndoPaint: boolean
  canRedoPaint: boolean
  undoCount: number
  redoCount: number
  /** Clear undo/redo history for the active document (keeps A/B/C snapshots intact) */
  resetHistory: () => void
  /** Saved A/B/C quick-compare snapshots for the active document */
  snapshots: PaintSnapshotMap
  /** Slot ID whose saved paint currently matches `currentPaint`, or `null` */
  activeSlot: PaintSnapshotSlotId | null
  /** Save the current paint into slot A, B, or C */
  saveSlot: (slot: PaintSnapshotSlotId, customLabel?: string) => PaintSnapshotEntry
  /** Apply a saved slot (records current paint onto undo stack first so switching is undoable) */
  applySlot: (slot: PaintSnapshotSlotId) => boolean
  /** Clear a saved slot */
  clearSlot: (slot: PaintSnapshotSlotId) => void
}

export function usePaintHistory(
  docId: string | null | undefined,
  currentPaint: LiveryPaintState,
  onApplyPaint: (next: LiveryPaintState) => void,
): UsePaintHistoryResult {
  const docKey = docStorageKey(docId)

  const [undoStack, setUndoStack] = useState<LiveryPaintState[]>([])
  const [redoStack, setRedoStack] = useState<LiveryPaintState[]>([])
  const [snapshots, setSnapshots] = useState<PaintSnapshotMap>(() =>
    loadSnapshotsForDoc(docKey),
  )

  const docKeyRef = useRef(docKey)
  const currentPaintRef = useRef(currentPaint)
  const onApplyPaintRef = useRef(onApplyPaint)
  const undoStackRef = useRef<LiveryPaintState[]>(undoStack)
  const redoStackRef = useRef<LiveryPaintState[]>(redoStack)
  const snapshotsRef = useRef<PaintSnapshotMap>(snapshots)

  currentPaintRef.current = currentPaint
  onApplyPaintRef.current = onApplyPaint
  snapshotsRef.current = snapshots

  // Reset history stack and load target document's A/B/C snapshots whenever docId switches.
  useEffect(() => {
    if (docKeyRef.current === docKey) return
    docKeyRef.current = docKey
    undoStackRef.current = []
    redoStackRef.current = []
    setUndoStack([])
    setRedoStack([])
    const loaded = loadSnapshotsForDoc(docKey)
    snapshotsRef.current = loaded
    setSnapshots(loaded)
  }, [docKey])

  const recordPaintSnapshot = useCallback((prevPaint: LiveryPaintState) => {
    const snap = clonePaintState(prevPaint)
    const prevUndo = undoStackRef.current
    const top = prevUndo[prevUndo.length - 1]
    if (top && paintStatesEqual(top, snap)) {
      return
    }
    const nextUndo =
      prevUndo.length >= PAINT_HISTORY_LIMIT
        ? [...prevUndo.slice(prevUndo.length - PAINT_HISTORY_LIMIT + 1), snap]
        : [...prevUndo, snap]
    undoStackRef.current = nextUndo
    redoStackRef.current = []
    setUndoStack(nextUndo)
    setRedoStack([])
  }, [])

  const undoPaint = useCallback((): boolean => {
    const prevUndo = undoStackRef.current
    if (prevUndo.length === 0) return false
    const target = prevUndo[prevUndo.length - 1]
    const nextUndo = prevUndo.slice(0, -1)
    const currentSnap = clonePaintState(currentPaintRef.current)
    const prevRedo = redoStackRef.current
    const nextRedo =
      prevRedo.length >= PAINT_HISTORY_LIMIT
        ? [...prevRedo.slice(prevRedo.length - PAINT_HISTORY_LIMIT + 1), currentSnap]
        : [...prevRedo, currentSnap]

    undoStackRef.current = nextUndo
    redoStackRef.current = nextRedo
    setUndoStack(nextUndo)
    setRedoStack(nextRedo)
    onApplyPaintRef.current(clonePaintState(target))
    return true
  }, [])

  const redoPaint = useCallback((): boolean => {
    const prevRedo = redoStackRef.current
    if (prevRedo.length === 0) return false
    const target = prevRedo[prevRedo.length - 1]
    const nextRedo = prevRedo.slice(0, -1)
    const currentSnap = clonePaintState(currentPaintRef.current)
    const prevUndo = undoStackRef.current
    const nextUndo =
      prevUndo.length >= PAINT_HISTORY_LIMIT
        ? [...prevUndo.slice(prevUndo.length - PAINT_HISTORY_LIMIT + 1), currentSnap]
        : [...prevUndo, currentSnap]

    undoStackRef.current = nextUndo
    redoStackRef.current = nextRedo
    setUndoStack(nextUndo)
    setRedoStack(nextRedo)
    onApplyPaintRef.current(clonePaintState(target))
    return true
  }, [])

  const resetHistory = useCallback(() => {
    undoStackRef.current = []
    redoStackRef.current = []
    setUndoStack([])
    setRedoStack([])
  }, [])

  const saveSlot = useCallback(
    (slot: PaintSnapshotSlotId, customLabel?: string): PaintSnapshotEntry => {
      const paint = clonePaintState(currentPaintRef.current)
      const { previewHex, secondaryHex } = extractPaintPreviewColors(paint)
      const entry: PaintSnapshotEntry = {
        id: slot,
        label: customLabel?.trim() ? customLabel.trim().slice(0, 32) : `方案 ${slot}`,
        paint,
        savedAt: Date.now(),
        previewHex,
        secondaryHex,
      }
      const next: PaintSnapshotMap = {
        ...snapshotsRef.current,
        [slot]: entry,
      }
      snapshotsRef.current = next
      setSnapshots(next)
      persistSnapshotsForDoc(docKeyRef.current, next)
      return entry
    },
    [],
  )

  const applySlot = useCallback(
    (slot: PaintSnapshotSlotId): boolean => {
      const entry = snapshotsRef.current[slot]
      if (!entry) return false
      if (paintStatesEqual(currentPaintRef.current, entry.paint)) {
        return true
      }
      // Push pre-switch state onto undo stack so A/B/C switches are always undoable.
      recordPaintSnapshot(currentPaintRef.current)
      onApplyPaintRef.current(clonePaintState(entry.paint))
      return true
    },
    [recordPaintSnapshot],
  )

  const clearSlot = useCallback((slot: PaintSnapshotSlotId) => {
    if (!snapshotsRef.current[slot]) return
    const next: PaintSnapshotMap = {
      ...snapshotsRef.current,
      [slot]: null,
    }
    snapshotsRef.current = next
    setSnapshots(next)
    persistSnapshotsForDoc(docKeyRef.current, next)
  }, [])

  const currentSig = useMemo(() => stablePaintSignature(currentPaint), [currentPaint])

  const activeSlot = useMemo<PaintSnapshotSlotId | null>(() => {
    for (const slot of PAINT_SNAPSHOT_SLOTS) {
      const entry = snapshots[slot]
      if (entry && stablePaintSignature(entry.paint) === currentSig) {
        return slot
      }
    }
    return null
  }, [snapshots, currentSig])

  return {
    recordPaintSnapshot,
    undoPaint,
    redoPaint,
    canUndoPaint: undoStack.length > 0,
    canRedoPaint: redoStack.length > 0,
    undoCount: undoStack.length,
    redoCount: redoStack.length,
    resetHistory,
    snapshots,
    activeSlot,
    saveSlot,
    applySlot,
    clearSlot,
  }
}
