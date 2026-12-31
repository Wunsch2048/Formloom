/**
 * 3D Livery Editor (涂装编辑器) — Dedicated full-car livery & multi-part paint workbench.
 *
 * Highlights:
 * - Lazy per-section layer loading so 12,000+ layer full-car liveries open instantaneously
 * - 3D Showroom / 2D Flat / Split side-by-side editing with 60fps interactive baking
 * - Fast (1K) / Balanced (2K) / Sharp (4K) live quality switcher
 * - Full FH6 game-parity multi-part paint (Body/Hood/Wing/Mirror/Rims/Brakes/WindowTint/VinylGloss)
 *   with Base + Highlight dual HSB fine-tune sliders & 24 official finish presets
 * - 11-section selector, left<->right mirror with optional readable-text orientation preservation,
 *   partial selection export to Vinyl Library, and 1-click 670x376 cover capture + C_livery write-back
 */
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import { createPortal } from 'react-dom'
import { api, bytes, inHost, saveFile } from '../api'
import { appearanceKey, type Appearance } from '../Appearance'
import { Check, Choice, Range, SelectMenu, SliderReset } from '../controls'
import { LoadingIndicator, ScrubField, SmoothCollapse } from '../motion/MicroPrimitives'
import { countLayers, localMatrix, lockedPath, lookup, parentMatrix, setLocalMatrix, type Layer, type Path } from '../editorModel'
import { HsvControls, ToolGlyph, relocateLayers, type DropMode } from '../editorTools'
import type { FavoriteStickerItem } from '../favoriteAssets'
import { ResourceImage } from '../sceneAssets'
import { ShapeBank, ShapePreview } from '../ShapeBank'
import { getShapeZhName, useShapeCatalogVersion } from '../shapeNamesZh'
import { pageAvailable, resolveWorkspaceMode, useApp } from '../store'
import type { Data } from '../types'
import { Icon, Seg, Switch } from '../ui'
import { useModalFocus } from '../useModalFocus'
import {
  BranchedLayerTree,
  clonePathAncestorsForMutation,
  cloneTreePreservingSprites,
  duplicateLayerPaths,
  groupSiblingPaths,
  isAncestorPath,
  moveLayerToEdge,
  nudgeLayerPath,
  pathKey,
  pathsEqual,
  removeLayerPaths,
  ungroupAtPath,
  updateLayerAtPath,
} from './BranchedLayerTree'
import { NATIVE_FONTS } from './nativeFontsData'
import {
  analyzeNativeTextStyle,
  buildStyledNativeTextGroup,
  DEFAULT_NATIVE_TEXT_STYLE_OPTIONS,
  NATIVE_TEXT_LIMITS,
  type NativeTextStyleOptions,
} from './nativeTextEffects'
import {
  analyzeLiveryPreflight,
  cleanPreflightWasteLayers,
  fixMirroredTextLayers,
  type PreflightReport,
  type UnloadedSectionInfo,
} from './liveryPreflight'
import { PaintExtrasBar } from './PaintExtrasBar'
import { paintStatesEqual, usePaintHistory } from './paintHistory'
import {
  favoriteStickerToImportSource,
  QuickAssetTray,
  type QuickProjectAsset,
} from './QuickAssetTray'
import { TransplantLiveryModal } from './TransplantLiveryModal'
import {
  applyAdvancedGroupsQuickStyle,
  applySmartPaintRecipe,
  buildSemanticPaletteFromSwatches,
  collectCarDecalColorWeights,
  diagnoseMeltRisk,
  extractSemanticPaletteFromImage,
  generateSmartPaintRecipes,
  recolorLayerNodeByPalette,
  type SemanticPalette,
  type SmartPaintRecipe,
} from './colorHarmony'
import {
  browseLiveries,
  clearEphemeralLiveryDraft,
  consumeQueuedLivery3DTransfer,
  createLiveryDocument,
  decodeBase64ToBytes,
  deleteLiveryDocument,
  dispatchLiveryLibraryRefresh,
  exportLiverySection,
  fetchLiveryAccounts,
  fetchLiveryGameStatus,
  fetchPaintCatalog,
  fetchThumbBlobUrl,
  fetchUsedNativeDecals,
  fetchVehicleLiveryLayout,
  fetchVehiclesCatalog,
  getEphemeralLiveryDraftRevision,
  getLiveryDocument,
  getLiverySection,
  importSourceIntoSection,
  isEphemeralLiveryDraft,
  listLiveryDocuments,
  LIVERY_LIBRARY_REFRESH_EVENT,
  LIVERY_SAVE_SHORTCUT_EVENT,
  LIVERY_TRANSFER_EVENT,
  mergeSectionWriteIntoDoc,
  mirrorLiverySection,
  resolveLiveryGameWriteStatus,
  startLiveryVehiclePick,
  patchLiveryDocumentMeta,
  saveLiverySection,
  writeDocumentToGame,
  type LiveryAccountInfo,
  type LiveryDocument,
  type LiveryGameWriteStatus,
  type LiveryLibraryItem,
  type LiveryTransplantResult,
  type Pending3DTransfer,
  type UsedNativeDecalItem,
  type UsedNativeDecalsResponse,
} from './liveryApi'
import { InsertAssetModal, type InsertAssetRequest } from './InsertAssetModal'
import {
  cloneGroupSpriteCache,
  ensureNativeDecalSrc,
  ensureNativeDecalsLoaded,
  getCachedNativeDecalSrc,
  LiveryAtlasBaker,
  type LiveryLayoutSpec,
  type SectionId,
} from './liveryAtlasBaker'
import {
  type CorePaintZone,
  defaultPaintState,
  describePaintHash,
  getAllFinishPresets,
  hexToHsb,
  hsbToHex,
  type LiveryPaintState,
  normalizePaintState,
  PAINT_CATEGORY_LABELS,
  type PaintCategory,
  type PaintFinishDictionaryMeta,
  type PaintFinishPreset,
  type PaintSlot,
  type QualityTier,
  resolveFinishPreset,
  syncZoneAdvancedGroups,
  vinylGlossToRoughness,
} from './paintCatalog'
import {
  ShowroomCanvas,
  type CrossSeamSectionFit,
  type GizmoLayerBox,
  type GizmoPatch,
  type KitHotspotItem,
  type ShowroomCameraPreset,
  type ShowroomCanvasHandle,
  type SurfacePickHit,
} from './ShowroomCanvas'
import { STUDIO_PRESETS, isOutdoorPreset, type StudioPreset, type StudioTheme } from './studioEnv'
import './livery3d.css'

type ViewMode = '3d' | 'split' | '2d'
type StudioMode = 'decal' | 'paint' | 'kit'

type KitDisplayName = {
  label: string
  name_source?: 'game_exact' | 'game_preset' | 'game_category' | 'descriptive'
  description?: string
  text_key?: string
}
type KitPartOption = KitDisplayName & {
  id: number
  available: boolean
  unavailable_reason?: string
  default: boolean
  requires: Record<string, number>
}
type KitBodyOption = KitDisplayName & {
  id: number | null
  part_type: number
  choice_id: number | null
  stock: boolean
  available: boolean
  unavailable_reason?: string
  slot_label?: string
}
type KitCatalog = {
  ordinal: number
  bodies: KitBodyOption[]
  default_selection: Record<string, number>
  slots: { part_type: number; label: string; options: KitPartOption[] }[]
}

function formatKitOptionLabels<T extends KitDisplayName & { available: boolean; unavailable_reason?: string }>(
  options: T[],
) {
  const names = options.map((o) => (o.name_source ? o.label : '外观选项'))
  const detailed = names.map((name, i) => {
    const detail = options[i].description?.trim()
    return detail && detail !== name && names.indexOf(name) !== names.lastIndexOf(name) ? `${name} · ${detail}` : name
  })
  const seen = new Map<string, number>()
  return options.map((option, i) => {
    const base = detailed[i]
    const order = (seen.get(base) ?? 0) + 1
    seen.set(base, order)
    const sameName = detailed.indexOf(base) !== detailed.lastIndexOf(base)
    const reason = option.available === false ? option.unavailable_reason || '资源缺失' : ''
    const name = base + (sameName ? ` #${order}` : '')
    const detail = base === names[i] && option.description !== names[i] ? option.description : ''
    return {
      option,
      name: [name, reason].filter(Boolean).join(' · '),
      title: [name, detail, reason].filter(Boolean).join(' · '),
    }
  })
}

function kitAnchorMeta(
  partType: number,
  label: string,
): { anchor: [number, number, number]; sideAware?: boolean; camera: ShowroomCameraPreset } {
  if (partType === 2 || /套件|宽体|车身/.test(label)) {
    return { anchor: [0.92, -0.02, 0.16], sideAware: true, camera: 'hero' }
  }
  if (partType === 34 || /前保险杠|前杠|前唇/.test(label)) {
    return { anchor: [0, -0.34, 0.96], camera: 'Front' }
  }
  if (partType === 36 || /引擎盖|机盖/.test(label)) {
    return { anchor: [0, 0.16, 0.58], camera: 'paint_hood' }
  }
  if (partType === 37 || /侧裙|裙边/.test(label)) {
    return { anchor: [0.94, -0.58, -0.02], sideAware: true, camera: 'Left' }
  }
  if (partType === 9 || /尾翼|扰流|后盖/.test(label)) {
    return { anchor: [0, 0.34, -0.90], camera: 'paint_wing' }
  }
  if (partType === 35 || /后保险杠|后杠|扩散/.test(label)) {
    return { anchor: [0, -0.34, -0.96], camera: 'Back' }
  }
  return { anchor: [0.55, 0.42, -0.08], sideAware: true, camera: 'hero' }
}
type LiveryTool = 'select' | 'draw' | 'mask'
type PaintEditorTab = CorePaintZone | 'window_tint' | 'vinyl_finish'
type WriteToGameMode = 'overwrite_source' | 'replace_slot' | 'create_new'

/** Draw a sleek high-contrast top-left FL badge onto a 670x376 cover PNG (pure Canvas2D). */
function renderCornerBadgedCover(pngBase64: string): Promise<string> {
  if (!pngBase64) return Promise.resolve('')
  return new Promise((resolve) => {
    const img = new Image()
    img.onload = () => {
      const w = img.naturalWidth || 670
      const h = img.naturalHeight || 376
      const canvas = document.createElement('canvas')
      canvas.width = w
      canvas.height = h
      const ctx = canvas.getContext('2d')
      if (!ctx) {
        resolve(pngBase64)
        return
      }
      ctx.drawImage(img, 0, 0, w, h)
      const s = w / 670
      const padX = Math.round(14 * s)
      const padY = Math.round(14 * s)
      const badgeH = Math.round(36 * s)
      const flW = Math.round(44 * s)
      const labelW = Math.round(110 * s)
      const totalW = flW + labelW
      const r = Math.round(8 * s)

      const roundRectPath = (x: number, y: number, rw: number, rh: number, rad: number) => {
        ctx.beginPath()
        ctx.moveTo(x + rad, y)
        ctx.lineTo(x + rw - rad, y)
        ctx.quadraticCurveTo(x + rw, y, x + rw, y + rad)
        ctx.lineTo(x + rw, y + rh - rad)
        ctx.quadraticCurveTo(x + rw, y + rh, x + rw - rad, y + rh)
        ctx.lineTo(x + rad, y + rh)
        ctx.quadraticCurveTo(x, y + rh, x, y + rh - rad)
        ctx.lineTo(x, y + rad)
        ctx.quadraticCurveTo(x, y, x + rad, y)
        ctx.closePath()
      }

      ctx.save()
      ctx.shadowColor = 'rgba(0, 0, 0, 0.52)'
      ctx.shadowBlur = Math.round(14 * s)
      ctx.shadowOffsetY = Math.round(4 * s)
      roundRectPath(padX, padY, totalW, badgeH, r)
      ctx.fillStyle = 'rgba(13, 15, 20, 0.9)'
      ctx.fill()
      ctx.restore()

      ctx.save()
      roundRectPath(padX, padY, totalW, badgeH, r)
      ctx.clip()
      ctx.fillStyle = '#FF443A'
      ctx.fillRect(padX, padY, flW, badgeH)
      ctx.restore()

      roundRectPath(padX + 0.5, padY + 0.5, totalW - 1, badgeH - 1, r)
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)'
      ctx.lineWidth = Math.max(1, Math.round(1.2 * s))
      ctx.stroke()

      ctx.fillStyle = '#FFFFFF'
      ctx.font = `800 ${Math.round(18 * s)}px "Segoe UI", system-ui, sans-serif`
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText('FL', padX + flW / 2, padY + badgeH / 2 + 1 * s)

      ctx.fillStyle = '#F3F6FA'
      ctx.font = `700 ${Math.round(13.5 * s)}px "Segoe UI", system-ui, sans-serif`
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText('FORMLOOM', padX + flW + labelW / 2, padY + badgeH / 2 + 0.5 * s)

      try {
        const dataUrl = canvas.toDataURL('image/png')
        const comma = dataUrl.indexOf(',')
        resolve(comma >= 0 ? dataUrl.slice(comma + 1) : pngBase64)
      } catch {
        resolve(pngBase64)
      }
    }
    img.onerror = () => resolve(pngBase64)
    img.src = `data:image/png;base64,${pngBase64}`
  })
}

const ReplaceSlotThumb = memo(function ReplaceSlotThumb({
  url,
  alt,
}: {
  url?: string | null
  alt: string
}) {
  const [src, setSrc] = useState('')
  useEffect(() => {
    if (!url) {
      setSrc('')
      return
    }
    let alive = true
    let objectUrl = ''
    fetchThumbBlobUrl(url)
      .then((blob) => {
        if (!alive) {
          URL.revokeObjectURL(blob)
          return
        }
        objectUrl = blob
        setSrc(blob)
      })
      .catch(() => {
        if (alive) setSrc('')
      })
    return () => {
      alive = false
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [url])
  if (!src) return null
  return <img src={src} alt={alt} draggable={false} style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} />
})

type SectionLoadState =
  | { status: 'unloaded' }
  | { status: 'loading' }
  | { status: 'loaded' }
  | { status: 'error'; error: string }

type HotbarLanding = {
  x: number
  y: number
  w: number
  h: number
  nx: number
  ny: number
  orient: 'v' | 'h'
  snapped: boolean
}

type SurfacePickItem = {
  path: Path
  label: string
  colorHex: string | null
  isMask: boolean
  isGroup: boolean
  depth: number
  childCount: number
}

/** Transient symmetry & cross-seam transaction helpers (stripped before any API save/export so FH6 data stays 100% pure). */
type PairedLayerOp = {
  uid: string
  prevNode: Layer | null
  nextNode: Layer | null
  prevIndex?: number
  nextIndex?: number
}

type PairedSectionDelta = {
  docId: string
  section: SectionId
  ops: PairedLayerOp[]
  prevOrder?: string[]
  nextOrder?: string[]
}

let symIdSeq = 0
function genSymId(): string {
  symIdSeq += 1
  return `sym_${Date.now().toString(36)}_${symIdSeq}`
}

let txIdSeq = 0
function genTxId(): string {
  txIdSeq += 1
  return `tx_${Date.now().toString(36)}_${txIdSeq}`
}

function getSymId(node: Layer | null | undefined): string | undefined {
  const id = (node as (Layer & { __symId?: unknown }) | null | undefined)?.__symId
  return typeof id === 'string' && id.length > 0 ? id : undefined
}

function getLayerUid(node: Layer | null | undefined): string | undefined {
  const raw = node as (Layer & { __symId?: unknown; __txId?: unknown }) | null | undefined
  if (typeof raw?.__symId === 'string' && raw.__symId.length > 0) return raw.__symId
  if (typeof raw?.__txId === 'string' && raw.__txId.length > 0) return raw.__txId
  return undefined
}

function layerContentFingerprint(node: Layer): string {
  return JSON.stringify(node, (k, v) => (k === 'z' || k === '__symId' || k === '__txId' ? undefined : v))
}

function stripTransientLayerFields(nodes: Layer[]): Layer[] {
  return nodes.map((n) => {
    const raw = n as Layer & { __symId?: unknown; __txId?: unknown }
    if (raw.type === 'group' && Array.isArray(raw.children)) {
      const { __symId: _s, __txId: _t, ...rest } = raw
      return { ...rest, children: stripTransientLayerFields(raw.children) }
    }
    if ('__symId' in raw || '__txId' in raw) {
      const { __symId: _s, __txId: _t, ...rest } = raw
      return rest
    }
    return n
  })
}

function clearSymIdsOnNodes(nodes: Layer[]): { next: Layer[]; changed: boolean } {
  let changed = false
  const next = nodes.map((n) => {
    const raw = n as Layer & { __symId?: unknown }
    const hasSym = '__symId' in raw
    if (raw.type === 'group' && Array.isArray(raw.children)) {
      const childRes = clearSymIdsOnNodes(raw.children)
      if (!hasSym && !childRes.changed) return n
      changed = true
      const { __symId: _drop, ...rest } = raw
      return { ...rest, children: childRes.next }
    }
    if (!hasSym) return n
    changed = true
    const { __symId: _drop, ...rest } = raw
    return rest
  })
  return { next: changed ? next : nodes, changed }
}

function applyPairedSectionDeltaUndo(
  currentTarget: Layer[],
  delta: PairedSectionDelta,
): { next: Layer[]; inverse: PairedSectionDelta; changed: boolean } {
  const next = [...currentTarget]
  const invOps: PairedLayerOp[] = []
  let changed = false

  // 1. In-place modifications (order-independent by uid)
  for (const op of delta.ops) {
    if (op.prevNode === null || op.nextNode === null) continue
    const curIdx = next.findIndex((n) => getLayerUid(n) === op.uid)
    if (curIdx >= 0) {
      const curNode = next[curIdx]
      const restored = op.prevNode
      next[curIdx] = restored
      invOps.push({
        uid: op.uid,
        prevNode: curNode,
        nextNode: restored,
        prevIndex: curIdx,
        nextIndex: curIdx,
      })
      changed = true
    }
  }

  // 2. Undo creations -> delete created nodes by uid
  for (const op of delta.ops) {
    if (op.prevNode !== null) continue
    const curIdx = next.findIndex((n) => getLayerUid(n) === op.uid)
    if (curIdx >= 0) {
      const removed = next[curIdx]
      next.splice(curIdx, 1)
      invOps.push({
        uid: op.uid,
        prevNode: removed,
        nextNode: null,
        prevIndex: curIdx,
      })
      changed = true
    }
  }

  // 3. Undo deletions -> re-insert deleted nodes in ascending prevIndex order
  const reinsertOps = delta.ops
    .filter((op) => op.prevNode !== null && op.nextNode === null)
    .sort((a, b) => (a.prevIndex ?? Number.MAX_SAFE_INTEGER) - (b.prevIndex ?? Number.MAX_SAFE_INTEGER))
  for (const op of reinsertOps) {
    if (next.some((n) => getLayerUid(n) === op.uid)) continue
    const insertIdx = Math.max(0, Math.min(next.length, op.prevIndex ?? next.length))
    const restored = op.prevNode!
    next.splice(insertIdx, 0, restored)
    invOps.push({
      uid: op.uid,
      prevNode: null,
      nextNode: restored,
      nextIndex: insertIdx,
    })
    changed = true
  }

  // 4. Restore relative Z-order among paired UIDs only (never moving unpaired layers' slots)
  let invPrevOrder: string[] | undefined
  let invNextOrder: string[] | undefined
  if (delta.prevOrder && delta.prevOrder.length > 1) {
    const orderSet = new Set(delta.prevOrder)
    const curSlots: number[] = []
    const curOrder: string[] = []
    const nodeByUid = new Map<string, Layer>()
    for (let i = 0; i < next.length; i += 1) {
      const uid = getLayerUid(next[i])
      if (uid && orderSet.has(uid)) {
        curSlots.push(i)
        curOrder.push(uid)
        nodeByUid.set(uid, next[i])
      }
    }
    const desiredOrder = delta.prevOrder.filter((uid) => nodeByUid.has(uid))
    if (
      desiredOrder.length === curSlots.length &&
      desiredOrder.some((uid, idx) => uid !== curOrder[idx])
    ) {
      for (let i = 0; i < curSlots.length; i += 1) {
        next[curSlots[i]] = nodeByUid.get(desiredOrder[i])!
      }
      invPrevOrder = curOrder
      invNextOrder = desiredOrder
      changed = true
    }
  }

  if (changed) {
    for (let idx = 0; idx < next.length; idx += 1) {
      if (next[idx].z !== idx) next[idx] = { ...next[idx], z: idx }
    }
  }

  return {
    next,
    inverse: {
      docId: delta.docId,
      section: delta.section,
      ops: invOps,
      prevOrder: invPrevOrder,
      nextOrder: invNextOrder,
    },
    changed,
  }
}

/**
 * Apply an arbitrary 2D affine projection matrix to a layer or group.
 * For groups, decomposes `pose = G * S` so the group's pivot `(x, y, sx, sy, rot)` sits cleanly on the
 * destination section and only pure shear `S = [1, 0, skew, 1, 0, 0]` is pushed into children.
 */
function applyProjectedMatrix(node: Layer, pose: DOMMatrix): boolean {
  if (node.type !== 'group') {
    return setLocalMatrix(node, pose)
  }
  const scaleX = Math.hypot(pose.a, pose.b)
  if (!Number.isFinite(scaleX) || scaleX < 1e-8) return false
  const sx = (node.sx ?? 1) < 0 ? -scaleX : scaleX
  const sy = (pose.a * pose.d - pose.b * pose.c) / sx
  if (!Number.isFinite(sy) || Math.abs(sy) < 1e-8) return false
  const cos = pose.a / sx
  const sin = pose.b / sx
  const shear = (cos * pose.c + sin * pose.d) / sx
  node.x = pose.e
  node.y = pose.f
  node.sx = sx
  node.sy = sy
  node.rot = (Math.atan2(sin, cos) * 180) / Math.PI
  if (Math.abs(shear) >= 1e-7 && Array.isArray(node.children)) {
    const shearMat = new DOMMatrix([1, 0, shear, 1, 0, 0])
    const nextChildren = node.children.map((c) => ({ ...c }))
    for (const child of nextChildren) {
      if (!applyProjectedMatrix(child, shearMat.multiply(localMatrix(child)))) {
        return false
      }
    }
    node.children = nextChildren
  }
  return true
}

function mirrorLayerNode(
  node: Layer,
  preserveOrientation: boolean,
  offsetXy: [number, number] = [0, 0],
): Layer {
  const dx = Number.isFinite(offsetXy[0]) ? offsetXy[0] : 0
  const dy = Number.isFinite(offsetXy[1]) ? offsetXy[1] : 0
  if (preserveOrientation) {
    return {
      ...node,
      x: -(node.x ?? 0) + dx,
      y: (node.y ?? 0) + dy,
    }
  }
  const copy = structuredClone(node) as Layer
  const visit = (item: Layer, isRoot: boolean) => {
    item.x = isRoot ? -(item.x ?? 0) + dx : -(item.x ?? 0)
    if (isRoot) item.y = (item.y ?? 0) + dy
    item.rot = -(item.rot ?? 0)
    if (item.type === 'group' && Array.isArray(item.children)) {
      for (const child of item.children) visit(child, false)
    } else {
      item.skew = -(item.skew ?? 0)
      item.sx = -(item.sx ?? 1)
    }
  }
  visit(copy, true)
  return copy
}

function inLocalShapeBounds(shapeId: unknown, lx: number, ly: number, nativeWord?: number): boolean {
  if (nativeWord === 0x8000) {
    return Math.abs(lx) <= 108 && Math.abs(ly) <= 108
  }
  if (Math.abs(lx) > 60 || Math.abs(ly) > 60) return false
  if (shapeId === 102 || shapeId === 112 || shapeId === 228) {
    return lx * lx + ly * ly <= 60 * 60
  }
  if (shapeId === 103) {
    if (ly < -60 || ly > 60) return false
    const halfSpan = ((60 - ly) / 120) * 60
    return Math.abs(lx) <= halfSpan + 4
  }
  return true
}

/** Compute axis-aligned world bounds [minX, minY, maxX, maxY] for a visible node under parentMat. */
function computeLayerWorldBounds(
  node: Layer | undefined,
  parentMat: DOMMatrix,
  budgetRef: { n: number } = { n: 4000 },
): [number, number, number, number] | null {
  if (!node || node.hidden || budgetRef.n <= 0) return null
  budgetRef.n -= 1
  const worldMat = parentMat.multiply(localMatrix(node))
  if (node.type === 'group') {
    const kids = Array.isArray(node.children) ? node.children : []
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    if (kids.length > 0) {
      const stride = Math.max(1, Math.floor(kids.length / 200))
      for (let i = 0; i < kids.length; i += stride) {
        if (budgetRef.n <= 0) break
        const cb = computeLayerWorldBounds(kids[i], worldMat, budgetRef)
        if (!cb) continue
        if (cb[0] < minX) minX = cb[0]
        if (cb[1] < minY) minY = cb[1]
        if (cb[2] > maxX) maxX = cb[2]
        if (cb[3] > maxY) maxY = cb[3]
      }
      if (stride > 1 && budgetRef.n > 0) {
        const lastCb = computeLayerWorldBounds(kids[kids.length - 1], worldMat, budgetRef)
        if (lastCb) {
          if (lastCb[0] < minX) minX = lastCb[0]
          if (lastCb[1] < minY) minY = lastCb[1]
          if (lastCb[2] > maxX) maxX = lastCb[2]
          if (lastCb[3] > maxY) maxY = lastCb[3]
        }
      }
    }
    if (Number.isFinite(minX) && Number.isFinite(minY) && Number.isFinite(maxX) && Number.isFinite(maxY)) {
      return [minX, minY, maxX, maxY]
    }
    const [hw, hh] = estimateLayerHalfExtents(node)
    const c0 = worldMat.transformPoint({ x: -hw, y: -hh })
    const c1 = worldMat.transformPoint({ x: hw, y: -hh })
    const c2 = worldMat.transformPoint({ x: hw, y: hh })
    const c3 = worldMat.transformPoint({ x: -hw, y: hh })
    const xs = [c0.x, c1.x, c2.x, c3.x]
    const ys = [c0.y, c1.y, c2.y, c3.y]
    if (!xs.every(Number.isFinite) || !ys.every(Number.isFinite)) return null
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]
  }
  const nw = (node as { native_word?: number }).native_word
  const half = nw === 0x8000 ? 108 : 60
  const c0 = worldMat.transformPoint({ x: -half, y: -half })
  const c1 = worldMat.transformPoint({ x: half, y: -half })
  const c2 = worldMat.transformPoint({ x: half, y: half })
  const c3 = worldMat.transformPoint({ x: -half, y: half })
  const xs = [c0.x, c1.x, c2.x, c3.x]
  const ys = [c0.y, c1.y, c2.y, c3.y]
  if (!xs.every(Number.isFinite) || !ys.every(Number.isFinite)) return null
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]
}

function layerWorldBounds(layers: Layer[], path: Path): [number, number, number, number] | null {
  const node = lookup(layers, path)
  if (!node || node.hidden) return null
  return computeLayerWorldBounds(node, parentMatrix(layers, path))
}

function findDirectChildAtPoint(
  nodes: Layer[],
  parentMat: DOMMatrix,
  prefix: Path,
  edX: number,
  edY: number,
  penetrateLeaf: boolean,
  budgetRef: { n: number } = { n: 32000 },
): Path | null {
  const hitLeafInSubtree = (list: Layer[], pMat: DOMMatrix, pre: Path): Path | null => {
    for (let i = list.length - 1; i >= 0; i -= 1) {
      if (budgetRef.n <= 0) return null
      budgetRef.n -= 1
      const n = list[i]
      if (!n || n.hidden || n.locked) continue
      const p = [...pre, i]
      const wMat = pMat.multiply(localMatrix(n))
      if (n.type === 'group' && n.children?.length) {
        const sub = hitLeafInSubtree(n.children, wMat, p)
        if (sub) return sub
        continue
      }
      if (!n.is_mask && (n.alpha ?? 255) <= 0) continue
      const inv = wMat.inverse()
      if (!Number.isFinite(inv.a)) continue
      const localPt = inv.transformPoint({ x: edX, y: edY })
      const nw = (n as { native_word?: number }).native_word
      if (inLocalShapeBounds(n.type, localPt.x, localPt.y, nw)) {
        return p
      }
    }
    return null
  }

  for (let i = nodes.length - 1; i >= 0; i -= 1) {
    if (budgetRef.n <= 0) return null
    budgetRef.n -= 1
    const node = nodes[i]
    if (!node || node.hidden || node.locked) continue
    const path = [...prefix, i]
    const worldMat = parentMat.multiply(localMatrix(node))
    if (node.type === 'group' && node.children?.length) {
      const leafHit = hitLeafInSubtree(node.children, worldMat, path)
      if (leafHit) return penetrateLeaf ? leafHit : path
      continue
    }
    if (!node.is_mask && (node.alpha ?? 255) <= 0) continue
    const inv = worldMat.inverse()
    if (!Number.isFinite(inv.a)) continue
    const localPt = inv.transformPoint({ x: edX, y: edY })
    const nw = (node as { native_word?: number }).native_word
    if (inLocalShapeBounds(node.type, localPt.x, localPt.y, nw)) {
      return path
    }
  }
  return null
}

/**
 * Scope-aware hit-test at editor coords (edX, edY).
 * - When `scopeGroupPath` is null: picks top-level nodes (or deepest leaf when `penetrateLeaf` is true).
 * - When `scopeGroupPath` is active: picks direct children inside that group first; if click falls outside
 *   the active group onto another top-level layer, falls back to top-level with `exitedGroup: true`.
 */
function findLayerAtPointInScope(
  layers: Layer[],
  edX: number,
  edY: number,
  scopeGroupPath: Path | null,
  penetrateLeaf: boolean,
): { path: Path; exitedGroup: boolean } | null {
  const budgetRef = { n: 32000 }
  if (scopeGroupPath && scopeGroupPath.length > 0) {
    const scopeNode = lookup(layers, scopeGroupPath)
    if (
      scopeNode &&
      scopeNode.type === 'group' &&
      !scopeNode.hidden &&
      !lockedPath(layers, scopeGroupPath) &&
      Array.isArray(scopeNode.children) &&
      scopeNode.children.length > 0
    ) {
      const scopeWorldMat = parentMatrix(layers, scopeGroupPath).multiply(localMatrix(scopeNode))
      const inScope = findDirectChildAtPoint(
        scopeNode.children,
        scopeWorldMat,
        scopeGroupPath,
        edX,
        edY,
        penetrateLeaf,
        budgetRef,
      )
      if (inScope) {
        return { path: inScope, exitedGroup: false }
      }
      const outer = findDirectChildAtPoint(layers, new DOMMatrix(), [], edX, edY, penetrateLeaf, budgetRef)
      if (outer) {
        return { path: outer, exitedGroup: true }
      }
      return null
    }
  }
  const hit = findDirectChildAtPoint(layers, new DOMMatrix(), [], edX, edY, penetrateLeaf, budgetRef)
  return hit ? { path: hit, exitedGroup: false } : null
}

/** Hit-test top-most visible unlocked layer/group at editor coords (edX, edY). deepLeafOnly penetrates groups. */
function findLayerAtPoint(layers: Layer[], edX: number, edY: number, deepLeafOnly: boolean): Path | null {
  return findLayerAtPointInScope(layers, edX, edY, null, deepLeafOnly)?.path ?? null
}

function toggleSelectionPaths(
  current: Path[],
  target: Path,
): { next: Path[]; primary: Path | null; added: boolean } {
  const exists = current.some((p) => pathsEqual(p, target))
  if (exists) {
    const next = current.filter((p) => !pathsEqual(p, target))
    return { next, primary: next.length ? next[next.length - 1] : null, added: false }
  }
  const cleaned = current.filter((p) => !isAncestorPath(p, target) && !isAncestorPath(target, p))
  const next = pruneTopPaths([...cleaned, target])
  return { next, primary: target, added: true }
}

const PAINT_ZONE_CAMERA: Partial<Record<PaintEditorTab, ShowroomCameraPreset>> = {
  body: 'paint_body',
  hood: 'paint_hood',
  wing: 'paint_wing',
  mirror: 'paint_mirror',
  rims: 'paint_wheel',
  brakes: 'paint_wheel',
  window_tint: 'paint_window',
}

const USED_NATIVE_DECALS_CACHE_KEY = 'formloom.usedNativeDecals.v1'

const NativeDecalTile = memo(function NativeDecalTile({
  item,
  disabled,
  canReplace,
  onPick,
  onReplace,
}: {
  item: UsedNativeDecalItem
  disabled: boolean
  canReplace: boolean
  onPick: (word: number) => void
  onReplace: (word: number) => void
}) {
  const [src, setSrc] = useState<string | null>(() => getCachedNativeDecalSrc(item.word))
  useEffect(() => {
    if (src) return
    let alive = true
    void ensureNativeDecalSrc(item.word).then((url) => {
      if (alive && url) setSrc(url)
    })
    return () => {
      alive = false
    }
  }, [item.word, src])

  const srcSummary =
    item.sources?.length > 1
      ? `${item.sources[0]} 等 ${item.livery_count} 个涂装`
      : item.sample_livery || '自有涂装'
  const tip = `游戏图标 #${item.word} · 用过 ${item.count} 次（${srcSummary}）· 点击添加${canReplace ? ' · Shift+点击或右键替换选中层' : ''}`

  return (
    <button
      type="button"
      className="fl-ed3d-icon-tile"
      disabled={disabled}
      aria-label={`游戏图标 ${item.word}`}
      data-tooltip={tip}
      onClick={(e) => {
        if (e.shiftKey && canReplace) {
          onReplace(item.word)
        } else {
          onPick(item.word)
        }
      }}
      onContextMenu={(e) => {
        if (!canReplace) return
        e.preventDefault()
        onReplace(item.word)
      }}
    >
      {src ? <img src={src} alt={`#${item.word}`} draggable={false} /> : <span className="fl-ed3d-icon-ph" />}
      <span className="fl-ed3d-icon-id">#{item.word}</span>
    </button>
  )
})

const ACTIVE_GROUP_TRACK_SYM = Symbol('activeGroupTrack')

function findTrackedNodePath(nodes: Layer[], token: object, prefix: Path = []): Path | null {
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i]
    const p = [...prefix, i]
    if ((node as unknown as Record<symbol, unknown>)[ACTIVE_GROUP_TRACK_SYM] === token) {
      return p
    }
    if (node.type === 'group' && Array.isArray(node.children)) {
      const found = findTrackedNodePath(node.children, token, p)
      if (found) return found
    }
  }
  return null
}

const EMPTY_LAYERS: Layer[] = []

function comparePathsAsc(a: Path, b: Path): number {
  const len = Math.min(a.length, b.length)
  for (let i = 0; i < len; i++) {
    if (a[i] !== b[i]) return a[i] - b[i]
  }
  return a.length - b.length
}

function decomposeWorldPose(
  pose: DOMMatrix,
  node: Layer,
): { x: number; y: number; sx: number; sy: number; rot: number } {
  const scaleX = Math.hypot(pose.a, pose.b)
  const safeScaleX = scaleX > 1e-6 ? scaleX : 1e-6
  const sx = (node.sx ?? 1) < 0 ? -safeScaleX : safeScaleX
  const det = pose.a * pose.d - pose.b * pose.c
  const rawSy = det / sx
  const sy =
    Number.isFinite(rawSy) && Math.abs(rawSy) > 1e-6
      ? rawSy
      : (node.sy ?? 1) < 0
        ? -1e-6
        : 1e-6
  const rot = (Math.atan2(pose.b / sx, pose.a / sx) * 180) / Math.PI
  return { x: pose.e, y: pose.f, sx, sy, rot }
}

function clampNum(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v))
}

function estimateLayerHalfExtents(node: Layer): [number, number] {
  if (node.type === 'group' && Array.isArray(node.children) && node.children.length) {
    let maxAbsX = 48
    let maxAbsY = 48
    const kids = node.children
    const stride = Math.max(1, Math.floor(kids.length / 120))
    for (let i = 0; i < kids.length; i += stride) {
      const c = kids[i]
      const ax = Math.abs(Number(c.x) || 0) + Math.abs(Number(c.sx) || 1) * 48
      const ay = Math.abs(Number(c.y) || 0) + Math.abs(Number(c.sy) || 1) * 48
      if (ax > maxAbsX) maxAbsX = ax
      if (ay > maxAbsY) maxAbsY = ay
    }
    return [Math.min(520, Math.max(48, maxAbsX)), Math.min(520, Math.max(48, maxAbsY))]
  }
  return [52, 52]
}

function hitTestSectionLayers(
  layers: Layer[],
  hx: number,
  hy: number,
): { items: SurfacePickItem[]; directHitCount: number } {
  const hits: SurfacePickItem[] = []
  const fallback: SurfacePickItem[] = []

  const testContains = (
    px: number,
    py: number,
    cx: number,
    cy: number,
    sx: number,
    sy: number,
    rotDeg: number,
    halfW: number,
    halfH: number,
  ): boolean => {
    const dx = px - cx
    const dy = py - cy
    const rad = (-rotDeg * Math.PI) / 180
    const cos = Math.cos(rad)
    const sin = Math.sin(rad)
    const lx = dx * cos - dy * sin
    const ly = dx * sin + dy * cos
    const rx = Math.max(22, Math.abs(sx) * halfW)
    const ry = Math.max(22, Math.abs(sy) * halfH)
    return Math.abs(lx) <= rx && Math.abs(ly) <= ry
  }

  const walk = (list: Layer[], parentPath: Path, depth: number, px: number, py: number) => {
    for (let i = list.length - 1; i >= 0; i--) {
      const node = list[i]
      if (!node || node.hidden) continue
      const path = [...parentPath, i]
      const isGroup = node.type === 'group'
      const x = Number(node.x) || 0
      const y = Number(node.y) || 0
      const sx = Number(node.sx ?? 1) || 1
      const sy = Number(node.sy ?? 1) || 1
      const rot = Number(node.rot) || 0
      const label =
        (node.name && node.name.trim()) ||
        (isGroup ? '图层组' : typeof node.type === 'number' ? getShapeZhName(node.type) : '图层')
      const item: SurfacePickItem = {
        path,
        label,
        colorHex: node.is_mask ? null : colorArrayToHex(node.color),
        isMask: Boolean(node.is_mask),
        isGroup,
        depth,
        childCount: isGroup && Array.isArray(node.children) ? countLayers([node]) : 0,
      }
      if (fallback.length < 6 && depth === 0) fallback.push(item)

      if (isGroup && Array.isArray(node.children) && node.children.length) {
        const [hw, hh] = estimateLayerHalfExtents(node)
        const groupHit = testContains(px, py, x, y, sx, sy, rot, hw, hh)
        if (groupHit) hits.push(item)
        // Transform hit point into group local space to test direct children
        const dx = px - x
        const dy = py - y
        const rad = (-rot * Math.PI) / 180
        const cos = Math.cos(rad)
        const sin = Math.sin(rad)
        const lx = (dx * cos - dy * sin) / (Math.abs(sx) > 1e-3 ? sx : 1)
        const ly = (dx * sin + dy * cos) / (Math.abs(sy) > 1e-3 ? sy : 1)
        if (depth < 2 && node.children.length <= 240) {
          walk(node.children, path, depth + 1, lx, ly)
        }
      } else {
        const [hw, hh] = estimateLayerHalfExtents(node)
        if (testContains(px, py, x, y, sx, sy, rot, hw, hh)) {
          hits.push(item)
        }
      }
      if (hits.length >= 24) return
    }
  }

  walk(layers, [], 0, hx, hy)
  if (hits.length > 0) return { items: hits.slice(0, 16), directHitCount: hits.length }
  return { items: fallback, directHitCount: 0 }
}

const PALETTE_ROLE_LABELS: Record<string, string> = {
  paint: '底漆',
  primary: '主色',
  secondary: '辅色',
  accent: '强调色',
  text: '文字色',
}

function tintGroupUniform(node: Layer, rgb: [number, number, number]): Layer {
  if (node.type === 'group') {
    return {
      ...node,
      color: [...rgb],
      children: Array.isArray(node.children) ? node.children.map((c) => tintGroupUniform(c, rgb)) : [],
    }
  }
  const nw = (node as { native_word?: number }).native_word
  if (node.is_mask || (typeof nw === 'number' && nw !== 0)) return node
  return { ...node, color: [...rgb] }
}

function setNodeAlphaUniform(node: Layer, alpha: number): Layer {
  const clamped = Math.max(0, Math.min(255, Math.round(alpha)))
  if (node.type === 'group') {
    return {
      ...node,
      alpha: 255,
      children: Array.isArray(node.children) ? node.children.map((c) => setNodeAlphaUniform(c, clamped)) : [],
    }
  }
  return { ...node, alpha: clamped }
}

function readNodeDisplayAlpha(node: Layer): number {
  if (node.type === 'group' && Array.isArray(node.children)) {
    for (const child of node.children) {
      const a = readNodeDisplayAlpha(child)
      if (Number.isFinite(a)) return a
    }
    return node.alpha ?? 255
  }
  return node.alpha ?? 255
}

function pruneTopPaths(rawPaths: Path[]): Path[] {
  const unique = new Map<string, Path>()
  for (const p of rawPaths) if (p.length) unique.set(pathKey(p), p)
  const vals = [...unique.values()]
  return vals.filter((p) => !vals.some((other) => !pathsEqual(other, p) && isAncestorPath(other, p)))
}

function insertNodeAboveSelection(
  layers: Layer[],
  selectedPath: Path | null,
  node: Layer,
): { next: Layer[]; insertedPath: Path } {
  if (selectedPath && selectedPath.length > 0) {
    const parentPath = selectedPath.slice(0, -1)
    const lastIdx = selectedPath[selectedPath.length - 1]
    if (parentPath.length === 0) {
      const insertIdx = Math.max(0, Math.min(layers.length, lastIdx + 1))
      const next = [...layers.slice(0, insertIdx), node, ...layers.slice(insertIdx)].map((item, z) => ({
        ...item,
        z,
      }))
      return { next, insertedPath: [insertIdx] }
    }
    const parentNode = lookup(layers, parentPath)
    if (parentNode && parentNode.type === 'group' && Array.isArray(parentNode.children)) {
      const insertIdx = Math.max(0, Math.min(parentNode.children.length, lastIdx + 1))
      const next = updateLayerAtPath(layers, parentPath, (parent) => {
        const kids = Array.isArray(parent.children) ? parent.children : []
        const updatedKids = [...kids.slice(0, insertIdx), node, ...kids.slice(insertIdx)].map((item, z) => ({
          ...item,
          z,
        }))
        return { ...parent, children: updatedKids }
      })
      return { next, insertedPath: [...parentPath, insertIdx] }
    }
  }
  const next = [...layers, { ...node, z: layers.length }]
  return { next, insertedPath: [layers.length] }
}

const NATIVE_FONT_OPTIONS: Array<{ family: string; label: string }> = [
  { family: 'Arial', label: 'Arial · 无衬线黑体' },
  { family: 'Impact', label: 'Impact · 粗体赛道' },
  { family: 'CenturyGothic', label: 'CenturyGothic · 现代几何' },
  { family: 'TimesNewRoman', label: 'TimesNewRoman · 经典衬线' },
  { family: 'Magneto', label: 'Magneto · 复古金属' },
  { family: 'BrushMT', label: 'BrushMT · 手写毛笔' },
  { family: 'Freestyle', label: 'Freestyle · 自由手写' },
  { family: 'Pristina', label: 'Pristina · 优雅细笔' },
  { family: 'EnglishMT', label: 'EnglishMT · 哥特花体' },
  { family: 'Playbill', label: 'Playbill · 复古海报' },
  { family: 'Elephant', label: 'Elephant · 粗衬线标' },
]

const CLASSIC_OEM_SWATCHES: Array<{ name: string; hex: string }> = [
  { name: '法拉利红', hex: '#C8102E' },
  { name: '法拉利黄', hex: '#F5C400' },
  { name: '迈阿密蓝', hex: '#00A3E0' },
  { name: '英国赛车绿', hex: '#004225' },
  { name: '珍珠白', hex: '#F2F4F7' },
  { name: '水泥灰', hex: '#7B828A' },
  { name: 'GT 银', hex: '#B8C0C8' },
  { name: '赛道橙', hex: '#F25C05' },
  { name: '午夜蓝', hex: '#102542' },
  { name: '香槟金', hex: '#C6A972' },
  { name: '哑光黑', hex: '#181A1F' },
  { name: '紫罗兰', hex: '#5E3A8C' },
]

function bytesToBase64(raw: Uint8Array): string {
  let bin = ''
  const chunk = 0x8000
  for (let i = 0; i < raw.length; i += chunk) {
    bin += String.fromCharCode(...raw.subarray(i, i + chunk))
  }
  return btoa(bin)
}

function hexToRgbArray(hex: string): [number, number, number] {
  const clean = hex.replace('#', '').trim()
  const v = clean.length === 6 ? parseInt(clean, 16) : 0xffffff
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255]
}

const ORDERED_SECTIONS: SectionId[] = [
  'Left',
  'Right',
  'Top',
  'Front',
  'Back',
  'Wing',
  'Glass_Left',
  'Glass_Right',
  'Glass_Front',
  'Glass_Back',
  'Glass_Top',
]

const SECTION_LABELS: Record<SectionId, string> = {
  Left: '左车身',
  Right: '右车身',
  Top: '车顶',
  Front: '车头',
  Back: '车尾',
  Wing: '尾翼',
  Glass_Left: '左车窗',
  Glass_Right: '右车窗',
  Glass_Front: '前风挡',
  Glass_Back: '后风挡',
  Glass_Top: '玻璃车顶',
}

const MIRROR_PAIRS: Partial<Record<SectionId, SectionId>> = {
  Left: 'Right',
  Right: 'Left',
  Glass_Left: 'Glass_Right',
  Glass_Right: 'Glass_Left',
}

const SECTION_SHORT_LABELS: Record<SectionId, string> = {
  Left: '左车身',
  Right: '右车身',
  Top: '车顶',
  Front: '车头',
  Back: '车尾',
  Wing: '尾翼',
  Glass_Left: '左窗',
  Glass_Right: '右窗',
  Glass_Front: '前挡',
  Glass_Back: '后挡',
  Glass_Top: '顶窗',
}

const ZONE_SHORT_LABELS: Record<CorePaintZone, string> = {
  body: '车身',
  hood: '引擎盖',
  wing: '尾翼',
  mirror: '后视镜',
  rims: '轮毂',
  brakes: '卡钳',
}

const QUICK_SHAPES: Array<{ id: number; name: string; svg: string }> = [
  { id: 101, name: '矩形', svg: 'M4 4h16v16H4z' },
  { id: 102, name: '椭圆', svg: 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16z' },
  { id: 103, name: '三角', svg: 'M12 4 20 19H4z' },
  { id: 105, name: '六边', svg: 'M12 3.5 19.5 7.8v8.4L12 20.5 4.5 16.2V7.8z' },
  { id: 112, name: '圆环', svg: 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16zm0 4.2a3.8 3.8 0 1 1 0 7.6 3.8 3.8 0 0 1 0-7.6z' },
  { id: 136, name: '月牙', svg: 'M16.5 15.8A7.2 7.2 0 0 1 8.2 7.5a7.2 7.2 0 0 1 1.6-4.5A8 8 0 1 0 21 14.2a7.2 7.2 0 0 1-4.5 1.6z' },
  { id: 228, name: '柔边', svg: 'M12 6a6 6 0 1 0 0 12 6 6 0 0 0 0-12z' },
]

function finishOrbBackground(preset: PaintFinishPreset): string {
  const base = preset.defaultHex
  const sec = preset.defaultSecondaryHex
  if (preset.pattern === 'carbon') {
    return `radial-gradient(circle at 32% 28%, rgba(255,255,255,0.42), transparent 46%), repeating-linear-gradient(45deg, #2d323b 0 3px, #12151a 3px 6px)`
  }
  if (preset.pattern === 'kevlar') {
    return `radial-gradient(circle at 32% 28%, rgba(255,244,200,0.42), transparent 46%), repeating-linear-gradient(45deg, #6e5926 0 3px, #211d14 3px 6px)`
  }
  if (preset.pattern === 'prisma') {
    return `radial-gradient(circle at 32% 26%, rgba(255,255,255,0.58), transparent 40%), conic-gradient(from 40deg, ${base}, #6f5bff, #3fe4d8, #ff7eb6, ${base})`
  }
  if (preset.pattern === 'camo') {
    return `radial-gradient(circle at 30% 26%, rgba(255,255,255,0.22), transparent 44%), linear-gradient(135deg, ${base} 0 42%, ${sec || '#2e3828'} 42% 68%, #1d2219 68%)`
  }
  if (preset.pattern === 'wood') {
    return `radial-gradient(circle at 30% 26%, rgba(255,240,220,0.28), transparent 46%), repeating-linear-gradient(125deg, ${base} 0 4px, #3b2212 4px 7px)`
  }
  if (preset.twoTone && sec) {
    return `radial-gradient(circle at 30% 26%, rgba(255,255,255,0.52), transparent 42%), linear-gradient(135deg, ${base} 18%, ${sec} 92%)`
  }
  if (preset.pattern === 'chrome' || preset.category === 'metal') {
    return `radial-gradient(circle at 30% 24%, #ffffff 0%, ${base} 46%, #2b303a 100%)`
  }
  const spec = preset.clearcoat > 0.6 ? 0.56 : preset.clearcoat > 0.2 ? 0.28 : 0.08
  return `radial-gradient(circle at 32% 26%, rgba(255,255,255,${spec}), transparent 48%), radial-gradient(circle at 68% 76%, rgba(0,0,0,0.42), transparent 58%), ${base}`
}

function colorArrayToHex(raw: unknown): string {
  if (typeof raw === 'string' && raw.startsWith('#')) return raw
  if (Array.isArray(raw) && raw.length >= 3) {
    const c = (v: number) => Math.max(0, Math.min(255, Math.round(Number(v) || 0))).toString(16).padStart(2, '0')
    return `#${c(raw[0])}${c(raw[1])}${c(raw[2])}`.toUpperCase()
  }
  return '#FFFFFF'
}

interface ColorWheelPopoverProps {
  open: boolean
  anchor: { left: number; top: number } | null
  title: string
  ariaLabel?: string
  hex: string
  onClose: () => void
  onPreview?: (rgb: [number, number, number] | null) => void
  onApply: (rgb: [number, number, number]) => void
}

function ColorWheelPopover({
  open,
  anchor,
  title,
  ariaLabel,
  hex,
  onClose,
  onPreview,
  onApply,
}: ColorWheelPopoverProps) {
  const popRef = useRef<HTMLDivElement>(null)
  const visible = open && Boolean(anchor)
  useModalFocus(popRef, visible, onClose)
  if (!visible || !anchor) return null
  return createPortal(
    <>
      <div className="fl-ed3d-wheel-scrim" onClick={onClose} />
      <div
        ref={popRef}
        className="fl-ed3d-wheel-pop ed-hsv-popup"
        style={{ left: anchor.left, top: anchor.top }}
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel || `${title}圆环拾色器`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="ed-hsv-head">
          <span className="ctrl-label">{title}</span>
          <button
            type="button"
            className="ed-icon-action"
            aria-label="关闭拾色器"
            onClick={onClose}
          >
            <ToolGlyph path="m6 6 12 12M18 6 6 18" />
          </button>
        </div>
        <HsvControls
          value={hexToRgbArray(hex) as [number, number, number]}
          disabled={false}
          onPreview={onPreview}
          apply={onApply}
        />
      </div>
    </>,
    document.body,
  )
}

function openAnchoredWheelPos(btn: HTMLButtonElement): { left: number; top: number } {
  const r = btn.getBoundingClientRect()
  const popW = 248
  const popH = 340
  const left = Math.max(12, Math.min(window.innerWidth - popW - 12, r.left - popW - 10))
  const top = Math.max(12, Math.min(window.innerHeight - popH - 12, r.top - 40))
  return { left, top }
}

const HsbPickerBlock = memo(function HsbPickerBlock({
  title,
  hex,
  active,
  onChange,
  onCommit,
}: {
  title: string
  hex: string
  active: boolean
  onChange: (nextHex: string, interactive?: boolean) => void
  onCommit?: () => void
}) {
  const [localHsb, setLocalHsb] = useState(() => hexToHsb(hex))
  const [hexDraft, setHexDraft] = useState(hex)
  const [copied, setCopied] = useState(false)
  const [wheelAnchor, setWheelAnchor] = useState<{ left: number; top: number } | null>(null)
  const scrubbingRef = useRef(false)
  const copyTimerRef = useRef<number | null>(null)
  const localHsbRef = useRef(localHsb)
  localHsbRef.current = localHsb

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
    }
  }, [])

  const handleCopyHex = () => {
    const val = hex.toUpperCase()
    void navigator.clipboard?.writeText(val).catch(() => {})
    setCopied(true)
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
    copyTimerRef.current = window.setTimeout(() => setCopied(false), 1400)
  }

  const openColorWheel = (btn: HTMLButtonElement) => {
    if (wheelAnchor) {
      setWheelAnchor(null)
      return
    }
    setWheelAnchor(openAnchoredWheelPos(btn))
  }

  useEffect(() => {
    if (!active && wheelAnchor) setWheelAnchor(null)
  }, [active, wheelAnchor])

  useEffect(() => {
    setHexDraft(hex)
    if (!scrubbingRef.current) {
      const next = hexToHsb(hex)
      localHsbRef.current = next
      setLocalHsb(next)
    }
  }, [hex])

  const hsb = localHsb
  const update = (patch: Partial<{ h: number; s: number; b: number }>, interactive = false) => {
    const next = { ...localHsbRef.current, ...patch }
    localHsbRef.current = next
    setLocalHsb(next)
    const nextHex = hsbToHex(next)
    setHexDraft(nextHex)
    onChange(nextHex, interactive)
  }
  const pureHueHex = useMemo(() => hsbToHex({ h: hsb.h, s: 1, b: 1 }), [hsb.h])
  const satStartHex = useMemo(() => hsbToHex({ h: hsb.h, s: 0, b: Math.max(0.25, hsb.b) }), [hsb.h, hsb.b])
  const satEndHex = useMemo(() => hsbToHex({ h: hsb.h, s: 1, b: Math.max(0.25, hsb.b) }), [hsb.h, hsb.b])
  const briEndHex = useMemo(() => hsbToHex({ h: hsb.h, s: hsb.s, b: 1 }), [hsb.h, hsb.s])

  return (
    <div className="fl-ed3d-hsb-block">
      <div className="fl-ed3d-hsb-head">
        <span className="fl-ed3d-section-label">{title}</span>
        <div className="fl-ed3d-hex-chip">
          <button
            type="button"
            className="fl-ed3d-swatch-pick"
            style={{ background: hex }}
            aria-label={`打开${title}圆环拾色器`}
            aria-expanded={Boolean(wheelAnchor)}
            data-tooltip="点击打开 HSV 圆环拾色器"
            onClick={(e) => openColorWheel(e.currentTarget)}
          />
          <input
            className="fl-ed3d-hex-input"
            value={hexDraft}
            aria-label={`${title} 十六进制色值`}
            onChange={(e) => {
              const v = e.target.value.trim().toUpperCase()
              setHexDraft(v)
              if (/^#[0-9A-F]{6}$/.test(v)) onChange(v, false)
            }}
            onBlur={() => setHexDraft(hex)}
          />
          <button
            type="button"
            className={`fl-ed3d-hex-copy${copied ? ' is-copied' : ''}`}
            aria-label="复制 HEX 色值"
            data-tooltip={copied ? '已复制 HEX' : '复制 HEX 色值'}
            onClick={handleCopyHex}
          >
            {copied ? (
              <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M3.2 8.4 6.5 11.6 13 4.6" />
              </svg>
            ) : (
              <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="5.5" y="5.5" width="7.5" height="7.5" rx="1.4" />
                <path d="M10.5 5.5V4a1.4 1.4 0 0 0-1.4-1.4H4A1.4 1.4 0 0 0 2.6 4v5.1A1.4 1.4 0 0 0 4 10.5h1.5" />
              </svg>
            )}
          </button>
        </div>
      </div>
      <ColorWheelPopover
        open={active}
        anchor={wheelAnchor}
        title={title}
        ariaLabel={`${title}圆环拾色器`}
        hex={hex}
        onClose={() => setWheelAnchor(null)}
        onPreview={(rgb) => {
          if (!rgb) return
          const nextHex = colorArrayToHex(rgb)
          setHexDraft(nextHex)
          const nextHsb = hexToHsb(nextHex)
          localHsbRef.current = nextHsb
          setLocalHsb(nextHsb)
          onChange(nextHex, true)
        }}
        onApply={(rgb) => {
          const nextHex = colorArrayToHex(rgb)
          setHexDraft(nextHex)
          const nextHsb = hexToHsb(nextHex)
          localHsbRef.current = nextHsb
          setLocalHsb(nextHsb)
          onChange(nextHex, false)
          onCommit?.()
        }}
      />

      <div className="fl-ed3d-slider-row">
        <div className="fl-ed3d-field-row">
          <span>色相 H</span>
          <span className="fl-ed3d-mono">{Math.round(hsb.h * 360)}°</span>
        </div>
        <div
          className="fl-ed3d-chroma-bar"
          style={{
            background: 'linear-gradient(90deg, #ff3b30, #ffcc00, #34c759, #32ade6, #5856d6, #ff2d55, #ff3b30)',
          }}
        />
        <Range
          min={0}
          max={1}
          step={0.005}
          value={hsb.h}
          aria-label="色相 H"
          onScrubStart={() => {
            scrubbingRef.current = true
          }}
          onInput={(e) => update({ h: Number(e.currentTarget.value) }, true)}
          onChange={(e) => {
            if (!scrubbingRef.current) update({ h: Number(e.currentTarget.value) }, false)
          }}
          onScrubEnd={() => {
            scrubbingRef.current = false
            onCommit?.()
          }}
        />
      </div>

      <div className="fl-ed3d-slider-row">
        <div className="fl-ed3d-field-row">
          <span>饱和度 S</span>
          <span className="fl-ed3d-mono">{Math.round(hsb.s * 100)}%</span>
        </div>
        <div
          className="fl-ed3d-chroma-bar"
          style={{
            background: `linear-gradient(90deg, ${satStartHex}, ${satEndHex || pureHueHex})`,
          }}
        />
        <Range
          min={0}
          max={1}
          step={0.01}
          value={hsb.s}
          aria-label="饱和度 S"
          onScrubStart={() => {
            scrubbingRef.current = true
          }}
          onInput={(e) => update({ s: Number(e.currentTarget.value) }, true)}
          onChange={(e) => {
            if (!scrubbingRef.current) update({ s: Number(e.currentTarget.value) }, false)
          }}
          onScrubEnd={() => {
            scrubbingRef.current = false
            onCommit?.()
          }}
        />
      </div>

      <div className="fl-ed3d-slider-row">
        <div className="fl-ed3d-field-row">
          <span>亮度 B</span>
          <span className="fl-ed3d-mono">{Math.round(hsb.b * 100)}%</span>
        </div>
        <div
          className="fl-ed3d-chroma-bar"
          style={{
            background: `linear-gradient(90deg, #0b0c0f, ${briEndHex})`,
          }}
        />
        <Range
          min={0}
          max={1}
          step={0.01}
          value={hsb.b}
          aria-label="亮度 B"
          onScrubStart={() => {
            scrubbingRef.current = true
          }}
          onInput={(e) => update({ b: Number(e.currentTarget.value) }, true)}
          onChange={(e) => {
            if (!scrubbingRef.current) update({ b: Number(e.currentTarget.value) }, false)
          }}
          onScrubEnd={() => {
            scrubbingRef.current = false
            onCommit?.()
          }}
        />
      </div>
    </div>
  )
})

export function LiveryEditor3D() {
  const { page, go, notify, settings, caps, project, openEditor, mutateProject, createProject } = useApp()
  const active = page === 'livery3d'
  const ultraMode = Boolean(settings.ultraLayers && (caps?.ultra_layers?.supported ?? true))
  const ultraCap = Math.min(30000, Math.max(3000, Number(caps?.ultra_layers?.max_capacity) || 30000))

  const [theme, setTheme] = useState<StudioTheme>(() =>
    document.documentElement.dataset.theme === 'light' ? 'light' : 'dark',
  )
  useEffect(() => {
    if (!active) return
    const sync = () => setTheme(document.documentElement.dataset.theme === 'light' ? 'light' : 'dark')
    sync()
    const obs = new MutationObserver(sync)
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    return () => obs.disconnect()
  }, [active])

  const [docList, setDocList] = useState<LiveryDocument[]>([])
  const [doc, setDoc] = useState<LiveryDocument | null>(null)
  const [loadedDocId, setLoadedDocId] = useState('')
  const loadedDocIdRef = useRef('')
  loadedDocIdRef.current = loadedDocId
  const [docName, setDocName] = useState('')
  const [layout, setLayout] = useState<LiveryLayoutSpec | null>(null)
  const layoutRef = useRef<LiveryLayoutSpec | null>(null)
  layoutRef.current = layout
  const [paint, setPaint] = useState<LiveryPaintState>(() => defaultPaintState())
  const [paintDirty, setPaintDirty] = useState(false)

  const [activeSection, setActiveSection] = useState<SectionId>('Left')
  const activeSectionRef = useRef<SectionId>(activeSection)
  activeSectionRef.current = activeSection
  const [layersBySection, setLayersBySection] = useState<Partial<Record<SectionId, Layer[]>>>({})
  const [sectionStatus, setSectionStatus] = useState<Partial<Record<SectionId, SectionLoadState>>>({})
  const sectionStatusRef = useRef<Partial<Record<SectionId, SectionLoadState>>>({})
  sectionStatusRef.current = sectionStatus
  const sectionFetchSeqRef = useRef<Partial<Record<SectionId, number>>>({})
  const [dirtySections, setDirtySections] = useState<Set<SectionId>>(new Set())
  const dirtySectionsRef = useRef<Set<SectionId>>(dirtySections)
  dirtySectionsRef.current = dirtySections
  const docNameRef = useRef(docName)
  docNameRef.current = docName
  const paintRef = useRef(paint)
  paintRef.current = paint
  const paintDirtyRef = useRef(paintDirty)
  paintDirtyRef.current = paintDirty
  const sectionEditSeqRef = useRef<Partial<Record<SectionId, number>>>({})
  const paintEditSeqRef = useRef(0)
  const nameEditSeqRef = useRef(0)
  const [autoSaveTick, setAutoSaveTick] = useState(0)
  const lastAutoSaveFailedStampRef = useRef<string | null>(null)
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(false)
  const inFlightSavePromiseRef = useRef<Promise<LiveryDocument | null> | null>(null)
  const externalEditPendingRef = useRef<{ docId: string; baseRevision: number } | null>(null)
  const [reloadConflict, setReloadConflict] = useState<{
    documentId: string
    localRevision: number
    remoteRevision: number
    remoteName: string
  } | null>(null)
  const reloadConflictModalRef = useRef<HTMLDivElement>(null)
  useModalFocus(reloadConflictModalRef, active && Boolean(reloadConflict), () => setReloadConflict(null))
  const [ephemeralTick, setEphemeralTick] = useState(0)
  const [selectedPath, setSelectedPath] = useState<Path | null>(null)
  const [selectedPaths, setSelectedPaths] = useState<Path[]>([])
  const selectedPathRef = useRef<Path | null>(selectedPath)
  selectedPathRef.current = selectedPath
  const selectedPathsRef = useRef<Path[]>(selectedPaths)
  selectedPathsRef.current = selectedPaths
  const [activeGroupPath, setActiveGroupPath] = useState<Path | null>(null)
  const activeGroupPathRef = useRef<Path | null>(activeGroupPath)
  activeGroupPathRef.current = activeGroupPath
  const setActiveGroupPathSync = useCallback((next: Path | null) => {
    activeGroupPathRef.current = next
    setActiveGroupPath(next)
  }, [])
  const gizmoMultiDragOriginsRef = useRef<Map<
    string,
    { x: number; y: number; parentInv?: [number, number, number, number] }
  > | null>(null)

  // Undo / Redo stacks per section
  const undoRef = useRef<Partial<Record<SectionId, Layer[][]>>>({})
  const redoRef = useRef<Partial<Record<SectionId, Layer[][]>>>({})
  const [historyCounts, setHistoryCounts] = useState({ undo: 0, redo: 0 })
  const syncHistoryCounts = useCallback(
    (sec: SectionId = activeSection) => {
      setHistoryCounts({
        undo: undoRef.current[sec]?.length ?? 0,
        redo: redoRef.current[sec]?.length ?? 0,
      })
    },
    [activeSection],
  )
  useEffect(() => {
    syncHistoryCounts(activeSection)
  }, [activeSection, syncHistoryCounts])
  const gestureBaseRef = useRef<{ docId: string; section: SectionId; layers: Layer[] } | null>(null)
  const gestureMirrorBaseRef = useRef<{ docId: string; section: SectionId; layers: Layer[] } | null>(null)
  const pairedUndoRef = useRef<WeakMap<Layer[], PairedSectionDelta[]>>(new WeakMap())
  const undoSelectionRef = useRef<WeakMap<Layer[], { selectedPath: Path | null; selectedPaths: Path[] }>>(
    new WeakMap(),
  )
  const recordSnapSelection = useCallback((snap: Layer[]) => {
    const sp = selectedPathRef.current
    const sps = selectedPathsRef.current
    undoSelectionRef.current.set(snap, {
      selectedPath: sp ? [...sp] : null,
      selectedPaths: sps.map((p) => [...p]),
    })
  }, [])
  const restoreSnapSelection = useCallback((restoredLayers: Layer[]) => {
    const saved = undoSelectionRef.current.get(restoredLayers)
    if (saved) {
      const validPaths = saved.selectedPaths.filter((p) => Boolean(lookup(restoredLayers, p)))
      const validPrimary =
        saved.selectedPath && lookup(restoredLayers, saved.selectedPath)
          ? saved.selectedPath
          : validPaths[0] ?? null
      setSelectedPath(validPrimary)
      setSelectedPaths(validPaths.length ? validPaths : validPrimary ? [validPrimary] : [])
      return
    }
    const curPaths = selectedPathsRef.current.filter((p) => Boolean(lookup(restoredLayers, p)))
    const curPrimary =
      selectedPathRef.current && lookup(restoredLayers, selectedPathRef.current)
        ? selectedPathRef.current
        : curPaths[0] ?? null
    setSelectedPath(curPrimary)
    setSelectedPaths(curPaths.length ? curPaths : curPrimary ? [curPrimary] : [])
  }, [])
  const lastUndoSnapRef = useRef<Layer[] | null>(null)
  const symCapWarnedGestureRef = useRef(false)
  const layersBySectionRef = useRef<Partial<Record<SectionId, Layer[]>>>({})
  layersBySectionRef.current = layersBySection
  const rangeScrubbingRef = useRef(false)

  // Twin-paradigm studio state (mirrors Editor.tsx floating Dock + Hotbar + Focus mode + Paint Studio mode)
  const [studioMode, setStudioMode] = useState<StudioMode>('decal')
  const [decalRightTab, setDecalRightTab] = useState<'props' | 'shapes' | 'icons' | 'text'>('shapes')
  const [usedNativeDecals, setUsedNativeDecals] = useState<UsedNativeDecalsResponse | null>(() => {
    try {
      const raw = localStorage.getItem(USED_NATIVE_DECALS_CACHE_KEY)
      if (!raw) return null
      const parsed = JSON.parse(raw) as UsedNativeDecalsResponse
      return Array.isArray(parsed?.items) ? parsed : null
    } catch {
      return null
    }
  })
  const [usedIconsLoading, setUsedIconsLoading] = useState(false)
  const [usedIconsError, setUsedIconsError] = useState('')
  const [usedIconsQuery, setUsedIconsQuery] = useState('')
  const usedIconsSeqRef = useRef(0)
  const [scaleAspectLocked, setScaleAspectLocked] = useState(false)
  const scaleLockRef = useRef<{ pathKey: string; baseSx: number; baseSy: number } | null>(null)
  const [renameRequest, setRenameRequest] = useState<{ path: Path; seq: number } | null>(null)
  const renameSeqRef = useRef(0)
  const clipboardRef = useRef<Layer[]>([])
  const [showMoreTransform, setShowMoreTransform] = useState(false)
  const [showFullPalette, setShowFullPalette] = useState(false)
  const [batchColorHex, setBatchColorHex] = useState('#FFFFFF')
  const [batchWheelAnchor, setBatchWheelAnchor] = useState<{ left: number; top: number } | null>(null)
  const [batchAlpha, setBatchAlpha] = useState(255)
  // FH6 Native Font 1-click text group generator state
  const [textInput, setTextInput] = useState('FORMLOOM')
  const [textFontFamily, setTextFontFamily] = useState('Arial')
  const [textTracking, setTextTracking] = useState(0.12)
  const [textScale, setTextScale] = useState(0.55)
  const [textColor, setTextColor] = useState('#FFFFFF')
  const [textSkewDeg, setTextSkewDeg] = useState(0)
  const [textStrokeEnabled, setTextStrokeEnabled] = useState(false)
  const [textStrokeColor, setTextStrokeColor] = useState(DEFAULT_NATIVE_TEXT_STYLE_OPTIONS.strokeColor)
  const [textStrokeWidth, setTextStrokeWidth] = useState<number>(DEFAULT_NATIVE_TEXT_STYLE_OPTIONS.strokeWidth)
  const [textStrokeDirections, setTextStrokeDirections] = useState<4 | 8>(8)
  const [textStrokeDirsPinned, setTextStrokeDirsPinned] = useState(false)
  const [textShadowEnabled, setTextShadowEnabled] = useState(false)
  const [textShadowColor, setTextShadowColor] = useState(DEFAULT_NATIVE_TEXT_STYLE_OPTIONS.shadowColor)
  const [textShadowOffsetX, setTextShadowOffsetX] = useState<number>(DEFAULT_NATIVE_TEXT_STYLE_OPTIONS.shadowOffsetX)
  const [textShadowOffsetY, setTextShadowOffsetY] = useState<number>(DEFAULT_NATIVE_TEXT_STYLE_OPTIONS.shadowOffsetY)
  const [textShadowOpacity, setTextShadowOpacity] = useState<number>(DEFAULT_NATIVE_TEXT_STYLE_OPTIONS.shadowOpacity)
  const [textWheelAnchor, setTextWheelAnchor] = useState<{ left: number; top: number } | null>(null)
  const [textStrokeWheelAnchor, setTextStrokeWheelAnchor] = useState<{ left: number; top: number } | null>(null)
  const [textShadowWheelAnchor, setTextShadowWheelAnchor] = useState<{ left: number; top: number } | null>(null)
  const textColorManualRef = useRef(false)
  const [shapePins, setShapePins] = useState<number[]>(() => {
    try {
      const raw = JSON.parse(localStorage.getItem('editor.shapePins') || 'null')
      if (Array.isArray(raw) && raw.length) return raw.filter((n) => typeof n === 'number')
    } catch {}
    return [101, 102, 103, 104, 105, 106, 107, 108, 109]
  })
  const [recentShapes, setRecentShapes] = useState<number[]>(() => {
    try {
      const raw = JSON.parse(localStorage.getItem('editor.shapeRecent') || 'null')
      if (Array.isArray(raw)) return raw.filter((n) => typeof n === 'number').slice(0, 24)
    } catch {}
    return []
  })
  const [tool, setTool] = useState<LiveryTool>('select')
  const [activeShapeId, setActiveShapeId] = useState<number>(101)
  const [brushColor, setBrushColor] = useState<string>('#E63946')
  const [brushWheelAnchor, setBrushWheelAnchor] = useState<{ left: number; top: number } | null>(null)
  const brushColorManualRef = useRef(false)
  const [hotbarPos, setHotbarPos] = useState<{ x: number; y: number; orient: 'v' | 'h' }>(() => {
    try {
      const savedOrient = localStorage.getItem('livery3d.hotbarOrient')
      const raw = localStorage.getItem('livery3d.hotbarPos')
      if (raw) {
        const parsed = JSON.parse(raw) as { x?: unknown; y?: unknown; orient?: unknown }
        if (typeof parsed?.x === 'number' && typeof parsed?.y === 'number') {
          const orient: 'v' | 'h' =
            savedOrient === 'h' || savedOrient === 'v'
              ? savedOrient
              : parsed.orient === 'h'
                ? 'h'
                : 'v'
          return { x: clampNum(parsed.x, 0, 1), y: clampNum(parsed.y, 0, 1), orient }
        }
      }
      const legacy = localStorage.getItem('livery3d.hotbarEdge')
      if (legacy === 'right') return { x: 1, y: 0.5, orient: 'v' }
      if (legacy === 'top') return { x: 0.5, y: 0, orient: 'h' }
      if (legacy === 'bottom') return { x: 0.5, y: 1, orient: 'h' }
    } catch {}
    return { x: 0, y: 0.5, orient: 'v' }
  })
  const hotbarElRef = useRef<HTMLDivElement>(null)
  const hotbarFlipFromRef = useRef<{ rect: DOMRect; orient: 'v' | 'h' } | null>(null)
  const [hotbarFloat, setHotbarFloat] = useState<{ x: number; y: number; orient: 'v' | 'h' } | null>(null)
  const [hotbarLanding, setHotbarLanding] = useState<HotbarLanding | null>(null)
  const hotbarDragRef = useRef<{
    sx: number
    sy: number
    ox: number
    oy: number
    shortSide: number
    longSide: number
    wrapLeft: number
    wrapTop: number
    wrapW: number
    wrapH: number
    orient: 'v' | 'h'
    fx: number
    fy: number
    moved: boolean
    landing: HotbarLanding | null
  } | null>(null)
  const centerStageRef = useRef<HTMLElement>(null)
  const [layerCtxMenu, setLayerCtxMenu] = useState<{
    x: number
    y: number
    path: Path
    isGroup: boolean
  } | null>(null)
  const [surfaceCtxMenu, setSurfaceCtxMenu] = useState<{
    x: number
    y: number
    section: SectionId
    items: SurfacePickItem[]
    directHitCount: number
  } | null>(null)
  const [viewMode, setViewMode] = useState<ViewMode>('3d')
  const [quality, setQuality] = useState<QualityTier>('balanced')
  const [highlightSection, setHighlightSection] = useState(false)
  const [showUvHeatmap, setShowUvHeatmap] = useState(false)
  const [showGuide, setShowGuide] = useState(true)
  const [focusMode, setFocusMode] = useState(false)
  const [keyEcho, setKeyEcho] = useState<string | null>(null)
  const keyEchoTimerRef = useRef<number | null>(null)
  const triggerKeyEcho = useCallback((name: string) => {
    if (keyEchoTimerRef.current !== null) window.clearTimeout(keyEchoTimerRef.current)
    setKeyEcho(null)
    requestAnimationFrame(() => setKeyEcho(name))
    keyEchoTimerRef.current = window.setTimeout(() => {
      keyEchoTimerRef.current = null
      setKeyEcho(null)
    }, 280)
  }, [])
  useEffect(() => () => {
    if (keyEchoTimerRef.current !== null) window.clearTimeout(keyEchoTimerRef.current)
  }, [])
  const [quickTrayOpen, setQuickTrayOpen] = useState(false)
  const [transplantOpen, setTransplantOpen] = useState(false)
  const [preflightReport, setPreflightReport] = useState<PreflightReport | null>(null)
  const preflightModalRef = useRef<HTMLDivElement>(null)
  const closePreflightModal = useCallback(() => {
    if (!busyRef.current && !savingRef.current) setPreflightReport(null)
  }, [])
  useModalFocus(preflightModalRef, active && Boolean(preflightReport), closePreflightModal)
  const [paintCatalogRev, setPaintCatalogRev] = useState(0)
  const [paintCatalogMeta, setPaintCatalogMeta] = useState<PaintFinishDictionaryMeta | null>(null)
  const paintCatalogFetchSeqRef = useRef(0)
  const refreshPaintCatalog = useCallback(() => {
    const reqSeq = ++paintCatalogFetchSeqRef.current
    void fetchPaintCatalog()
      .then((res) => {
        if (paintCatalogFetchSeqRef.current !== reqSeq) return
        if (res?.dictionary_meta) setPaintCatalogMeta(res.dictionary_meta)
        setPaintCatalogRev((v) => v + 1)
      })
      .catch(() => {})
  }, [])
  useEffect(() => {
    refreshPaintCatalog()
    return () => {
      paintCatalogFetchSeqRef.current += 1
    }
  }, [refreshPaintCatalog])
  const paintGestureSnappedRef = useRef(false)
  const [showroomPreset, setShowroomPreset] = useState<StudioPreset>(() => {
    try {
      const saved = localStorage.getItem('formloom.livery3d.showroomPreset')
      if (STUDIO_PRESETS.some((p) => p.id === saved)) return saved as StudioPreset
    } catch {}
    return 'area'
  })
  const selectShowroomPreset = useCallback((next: StudioPreset) => {
    setShowroomPreset(next)
    try {
      localStorage.setItem('formloom.livery3d.showroomPreset', next)
    } catch {}
  }, [])
  const activePresetMeta = useMemo(
    () => STUDIO_PRESETS.find((p) => p.id === showroomPreset) || STUDIO_PRESETS[0],
    [showroomPreset],
  )
  const [envMenuOpen, setEnvMenuOpen] = useState(false)
  const [helpOpen, setHelpOpen] = useState(false)
  const envPopRef = useRef<HTMLDivElement>(null)
  const helpPopRef = useRef<HTMLDivElement>(null)
  const closeEnvPop = useCallback(() => setEnvMenuOpen(false), [])
  const closeHelpPop = useCallback(() => setHelpOpen(false), [])
  useModalFocus(envPopRef, active && envMenuOpen && (studioMode !== 'decal' || viewMode !== '2d'), closeEnvPop)
  useModalFocus(helpPopRef, active && helpOpen, closeHelpPop)

  // Paint Studio state
  const [paintTab, setPaintTab] = useState<PaintEditorTab>('body')
  const [finishCat, setFinishCat] = useState<PaintCategory>('normal')
  const [paintColorTarget, setPaintColorTarget] = useState<'base' | 'highlight'>('base')
  const [showAdvancedGroups, setShowAdvancedGroups] = useState(false)
  const [activeAdvHash, setActiveAdvHash] = useState<string | null>(null)
  const [activeRecipeId, setActiveRecipeId] = useState<SmartPaintRecipe['id'] | null>(null)

  useEffect(() => {
    if (activeAdvHash && !paint.advanced_groups?.[activeAdvHash]) {
      setActiveAdvHash(null)
    }
  }, [activeAdvHash, paint.advanced_groups])

  // Intelligent Palette linkage: 8-10 color OKLab semantic extraction from reference art, 02 project palette, or live car decals
  const [imagePalette, setImagePalette] = useState<SemanticPalette | null>(null)
  const [paletteSourcePref, setPaletteSourcePref] = useState<'auto' | 'image' | 'project' | 'car'>('auto')
  const paletteFileRef = useRef<HTMLInputElement>(null)

  const [keepMirrorOrientation, setKeepMirrorOrientation] = useState(false)
  const keepMirrorOrientationRef = useRef(false)
  keepMirrorOrientationRef.current = keepMirrorOrientation
  const [liveSymmetry, setLiveSymmetry] = useState(false)
  const liveSymmetryRef = useRef(false)
  liveSymmetryRef.current = liveSymmetry
  const crossSeamEnabled = Boolean(settings.expCrossSeamProject)
  const [crossSeamMode, setCrossSeamMode] = useState(true)
  useEffect(() => {
    if (crossSeamEnabled) setCrossSeamMode(true)
  }, [crossSeamEnabled])
  const [snap45, setSnap45] = useState(false)
  const [flashPathKey, setFlashPathKey] = useState<string | null>(null)
  const [busy, setBusyState] = useState(false)
  const busyRef = useRef(false)
  const setBusy = useCallback((next: boolean | ((prev: boolean) => boolean)) => {
    setBusyState((prev) => {
      const resolved = typeof next === 'function' ? next(prev) : next
      busyRef.current = resolved
      return resolved
    })
    if (typeof next === 'boolean') {
      busyRef.current = next
    }
  }, [])

  useEffect(() => {
    if (!active) {
      setTextWheelAnchor(null)
      setTextStrokeWheelAnchor(null)
      setTextShadowWheelAnchor(null)
      setBatchWheelAnchor(null)
      setBrushWheelAnchor(null)
      setEnvMenuOpen(false)
      setHelpOpen(false)
      setQuickTrayOpen(false)
    }
  }, [active])

  useEffect(() => {
    if (busy || saving) setVehMenuOpen(false)
  }, [busy, saving])

  // Write-to-game modal state
  const [writeDocId, setWriteDocId] = useState('')
  const writeOpen = active && !!writeDocId && doc?.id === writeDocId
  const [writeAccounts, setWriteAccounts] = useState<LiveryAccountInfo[]>([])
  const [writeAccount, setWriteAccount] = useState('')
  const [writeAccountLost, setWriteAccountLost] = useState(false)
  const [writeMode, setWriteMode] = useState<WriteToGameMode>('create_new')
  const [writeName, setWriteName] = useState('')
  const [writeThumbPreview, setWriteThumbPreview] = useState('')
  const [writeCornerBadge, setWriteCornerBadge] = useState<boolean>(() => {
    try {
      return localStorage.getItem('livery3d.writeCornerBadge') === '1'
    } catch {
      return false
    }
  })
  const [writeBadgedPreview, setWriteBadgedPreview] = useState('')
  const [writeTargetCandidates, setWriteTargetCandidates] = useState<LiveryLibraryItem[]>([])
  const [writeTarget, setWriteTarget] = useState<LiveryLibraryItem | null>(null)
  const [writeTargetsLoading, setWriteTargetsLoading] = useState(false)
  const [writeTargetsError, setWriteTargetsError] = useState<{ detail: string; blocking: boolean } | null>(null)
  const [writeSourceIsShared, setWriteSourceIsShared] = useState(false)
  const [writeSourceVerified, setWriteSourceVerified] = useState(false)
  const [writeStatusLoading, setWriteStatusLoading] = useState(false)
  const [writeTargetReloadNonce, setWriteTargetReloadNonce] = useState(0)
  const writeModeUserTouchedRef = useRef(false)
  const writeTargetSeqRef = useRef(0)
  const [writeProbe, setWriteGameStatus] = useState<LiveryGameWriteStatus>({
    access: 'unknown',
    running: null,
    canWrite: null,
    detail: '正在核实游戏与存档可写状态…',
  })
  const writeStatusSeqRef = useRef(0)
  const [ultraWriteConfirmed, setUltraWriteConfirmed] = useState(false)
  const writeModalRef = useRef<HTMLDivElement>(null)
  const closeWriteModal = useCallback(() => {
    if (busyRef.current || savingRef.current) return
    writeStatusSeqRef.current += 1
    writeTargetSeqRef.current += 1
    setWriteStatusLoading(false)
    setWriteDocId('')
  }, [])
  useEffect(() => {
    if (writeDocId && !writeOpen) {
      writeStatusSeqRef.current += 1
      setWriteStatusLoading(false)
      setWriteDocId('')
    }
  }, [writeDocId, writeOpen])
  useModalFocus(writeModalRef, writeOpen, closeWriteModal)

  useEffect(() => {
    try {
      localStorage.setItem('livery3d.writeCornerBadge', writeCornerBadge ? '1' : '0')
    } catch {
      // ignore storage errors
    }
  }, [writeCornerBadge])

  useEffect(() => {
    if (!writeOpen || !writeCornerBadge || !writeThumbPreview) {
      setWriteBadgedPreview('')
      return
    }
    let alive = true
    void renderCornerBadgedCover(writeThumbPreview).then((out) => {
      if (alive) setWriteBadgedPreview(out)
    })
    return () => {
      alive = false
    }
  }, [writeOpen, writeCornerBadge, writeThumbPreview])

  useEffect(() => {
    const carOrdinal = doc?.vehicle?.ordinal
    setWriteTargetCandidates([])
    setWriteTargetsError(null)
    setWriteSourceIsShared(false)
    setWriteSourceVerified(false)
    if (!writeOpen || !writeAccount || !carOrdinal) {
      setWriteTarget(null)
      setWriteTargetsLoading(false)
      return () => {
        writeTargetSeqRef.current += 1
      }
    }
    const seq = ++writeTargetSeqRef.current
    // Snapshot the selection at the start of this scan. Selecting a row must not trigger a scan.
    const previous = writeMode === 'replace_slot' ? writeTarget : null
    setWriteTargetsLoading(true)
    browseLiveries(writeAccount, { view: 'own_original', car_ordinal: carOrdinal })
      .then((res) => {
        if (seq !== writeTargetSeqRef.current) return
        const allItems = res.items || []
        const sourceMatch =
          doc?.source_livery_slot && doc.source_account === writeAccount
            ? allItems.find((it) => it.in_game && !it.archived && it.slot === doc.source_livery_slot)
            : undefined
        const verified = !!sourceMatch?.own_original && !!doc?.source_revision &&
          sourceMatch.stamp === doc.source_revision && sourceMatch.guid === doc.source_livery_guid &&
          doc.source_car_id === carOrdinal
        setWriteSourceVerified(verified)
        setWriteSourceIsShared(verified && !!sourceMatch?.is_shared)
        const filtered = allItems.filter(
          (it) =>
            it.in_game &&
            !it.archived &&
            it.own_original &&
            !it.slot.startsWith('BaseLivery_') &&
            !it.slot.startsWith('SoulBoundLivery_') &&
            !(doc?.source_livery_slot && doc.source_account === writeAccount && it.slot === doc.source_livery_slot),
        )
        filtered.sort((a, b) => {
          const apA = a.applied_on_car === true ? 1 : 0
          const apB = b.applied_on_car === true ? 1 : 0
          if (apA !== apB) return apB - apA
          return Number(b.updated_at || 0) - Number(a.updated_at || 0)
        })
        setWriteTargetCandidates(filtered)
        const stamp = previous?.stamp || previous?.revision
        const next = previous
          ? filtered.find((it) => it.slot === previous.slot && !!stamp && (it.stamp || it.revision) === stamp)
          : filtered[0]
        setWriteTarget(next ?? null)
        if (!writeModeUserTouchedRef.current) {
          setWriteMode(verified && !sourceMatch?.is_shared ? 'overwrite_source' : 'create_new')
        } else if ((writeMode === 'replace_slot' && !next) || (writeMode === 'overwrite_source' && !verified)) {
          setWriteMode('create_new')
          setUltraWriteConfirmed(false)
          if (previous) notify('目标涂装已变化，请重新选择或另存为新涂装')
        }
      })
      .catch((err) => {
        if (seq !== writeTargetSeqRef.current) return
        setWriteTargetCandidates([])
        setWriteTarget(null)
        // A later retry must not silently promote this fallback to overwrite.
        writeModeUserTouchedRef.current = true
        setWriteMode('create_new')
        setUltraWriteConfirmed(false)
        // A failed listing alone does not prevent allocating a new slot. The write
        // endpoint still checks the account, game state, sync and slot occupancy.
        const blocking = [401, 403, 404, 409].includes(err?.status)
        setWriteTargetsError({
          blocking,
          detail: blocking ? err?.message || '无法核实目标存档，请重新检测。' : '同车涂装列表暂不可用，仍可另存为新涂装。',
        })
      })
      .finally(() => {
        if (seq === writeTargetSeqRef.current) setWriteTargetsLoading(false)
      })
    return () => {
      writeTargetSeqRef.current += 1
    }
  }, [writeOpen, writeAccount, writeTargetReloadNonce, doc?.vehicle?.ordinal, doc?.source_livery_slot, doc?.source_account,
      doc?.source_revision, doc?.source_livery_guid, doc?.source_car_id])

  const selectedReplaceTarget = writeTarget && writeTargetCandidates.includes(writeTarget) ? writeTarget : null

  const writeGameStatus: LiveryGameWriteStatus =
    writeProbe.access === 'writable' && writeTargetsError?.blocking
      ? { access: 'unknown', running: writeProbe.running, canWrite: null, detail: writeTargetsError.detail }
      : writeProbe
  const writeAccountValid = !!writeAccount && writeAccounts.some((a) => a.key === writeAccount)
  const writeAccountHint = writeAccountValid
    ? (writeGameStatus.access === 'writable' ? writeTargetsError?.detail : '')
    : writeAccountLost
      ? '上次选择已失效，请重新选择存档账号。'
      : doc?.source_account
        ? '来源账号当前不可用，请核对后重新选择目标存档。'
        : '检测到多个游戏存档，请先选择目标账号后再写入。'
  const canOverwriteSource = writeAccountValid && doc?.source_account === writeAccount && writeSourceVerified
  const writeModeOptions = useMemo(() => {
    const opts: Array<{ value: WriteToGameMode; label: string }> = []
    if (canOverwriteSource) {
      opts.push({ value: 'overwrite_source', label: '覆盖原槽位' })
    }
    if (writeTargetCandidates.length > 0 || writeMode === 'replace_slot') {
      opts.push({ value: 'replace_slot', label: '顶替实车槽位' })
    }
    opts.push({ value: 'create_new', label: '另存为新涂装' })
    return opts
  }, [canOverwriteSource, writeTargetCandidates.length, writeMode])

  const activeWritePreview = writeCornerBadge && writeBadgedPreview ? writeBadgedPreview : writeThumbPreview

  const canOpenLiveries = pageAvailable('liveries', settings)
  const canOpen2DEditor = pageAvailable('06', settings)

  // Cross-module bridge state: in-place InsertAssetModal, vehicle/draft switcher, pending external insert, & 选车排雷 sync
  const [insertOpen, setInsertOpen] = useState(false)
  const [pendingInsert, setPendingInsert] = useState<Pending3DTransfer | null>(null)
  const pendingInsertRef = useRef<Pending3DTransfer | null>(null)
  pendingInsertRef.current = pendingInsert
  const [newCarModalOpen, setNewCarModalOpen] = useState(false)
  const [newCarName, setNewCarName] = useState('新整车涂装')
  const [newCarOrdinal, setNewCarOrdinal] = useState<number>(0)
  const [newCarImportProject, setNewCarImportProject] = useState(true)
  const [catalogVehicles, setCatalogVehicles] = useState<Array<{ ordinal: number; name: string }>>([])
  const [catalogNameMap, setCatalogNameMap] = useState<Record<number, string>>({})
  const [catalogSearch, setCatalogSearch] = useState('')
  const [udpVehicle, setUdpVehicle] = useState<{ ordinal: number; name: string } | null>(null)
  const [vehMenuOpen, setVehMenuOpen] = useState(false)
  const vehBtnRef = useRef<HTMLButtonElement>(null)
  const vehMenuRef = useRef<HTMLDivElement>(null)
  const [vehMenuPos, setVehMenuPos] = useState<{ left: number; top: number }>({ left: 16, top: 52 })
  useLayoutEffect(() => {
    if (!vehMenuOpen || !vehBtnRef.current) return
    const updatePos = () => {
      const btn = vehBtnRef.current
      if (!btn) return
      const r = btn.getBoundingClientRect()
      const menuW = 300
      const left = Math.max(8, Math.min(window.innerWidth - menuW - 8, r.left))
      const top = Math.max(8, Math.min(window.innerHeight - 160, r.bottom + 6))
      setVehMenuPos({ left, top })
    }
    updatePos()
    window.addEventListener('resize', updatePos)
    return () => window.removeEventListener('resize', updatePos)
  }, [vehMenuOpen])
  useModalFocus(vehMenuRef, active && vehMenuOpen && !busy && !saving, () => setVehMenuOpen(false))
  const [kitCatalog, setKitCatalog] = useState<KitCatalog | null>(null)
  const [kitCatalogLoading, setKitCatalogLoading] = useState(false)
  const [kitCatalogError, setKitCatalogError] = useState('')
  const [kitCatalogRetry, setKitCatalogRetry] = useState(0)
  const [kitApplying, setKitApplying] = useState(false)
  const [kitSaveError, setKitSaveError] = useState('')
  const [activeKitSlot, setActiveKitSlot] = useState<string>('')
  const kitApplyingRef = useRef(false)
  const [dismissedProjectOrdinal, setDismissedProjectOrdinal] = useState<number | null>(null)
  const newCarModalRef = useRef<HTMLDivElement>(null)
  const closeNewCarModal = useCallback(() => {
    if (!busyRef.current && !savingRef.current) setNewCarModalOpen(false)
  }, [])
  useModalFocus(newCarModalRef, active && newCarModalOpen, closeNewCarModal)

  // 2D flat guide image, canvas, zoom & pan
  const [guideImg, setGuideImg] = useState<HTMLImageElement | null>(null)
  const flatCanvasRef = useRef<HTMLCanvasElement>(null)
  const [flatView, setFlatView] = useState<{ zoom: number; panX: number; panY: number }>({
    zoom: 1,
    panX: 0,
    panY: 0,
  })
  const flatViewRef = useRef(flatView)
  flatViewRef.current = flatView
  const [flatSpaceHeld, setFlatSpaceHeld] = useState(false)
  const flatSpaceHeldRef = useRef(false)
  const [flatPanning, setFlatPanning] = useState(false)
  const flatDragRef = useRef<{
    path: Path
    startX: number
    startY: number
    origX: number
    origY: number
    zoom: number
    wantAltClone: boolean
    altCloned: boolean
    canvasRect: DOMRect | null
    multiOrigins?: Map<string, { x: number; y: number; parentInv?: [number, number, number, number] }>
  } | null>(null)
  const flatGuidesRef = useRef<{
    x?: number
    y?: number
    kindX?: 'center' | 'layer'
    kindY?: 'center' | 'layer'
    hud?: string
  } | null>(null)
  const flatHudElRef = useRef<HTMLDivElement>(null)
  const flatFrameRef = useRef<HTMLDivElement>(null)
  const flatMarqueeElRef = useRef<HTMLDivElement>(null)
  const flatMarqueeRef = useRef<{
    startClientX: number
    startClientY: number
    curClientX: number
    curClientY: number
    shiftKey: boolean
    active: boolean
    frameRect: DOMRect | null
  } | null>(null)
  const drawFlatCanvasRef = useRef<() => void>(() => {})
  const [liveInspectorLayer, setLiveInspectorLayer] = useState<Layer | null>(null)
  const flatPanRef = useRef<{
    startX: number
    startY: number
    origPanX: number
    origPanY: number
    canvasRect: DOMRect | null
  } | null>(null)
  const flatPanRafRef = useRef<number>(0)
  const pendingFlatPanRef = useRef<{ clientX: number; clientY: number } | null>(null)
  const keyboardNudgeActiveRef = useRef(false)

  useShapeCatalogVersion()
  const showroomRef = useRef<ShowroomCanvasHandle>(null)
  const [baker, setBaker] = useState<LiveryAtlasBaker | null>(null)
  const bakerRef = useRef<LiveryAtlasBaker | null>(null)
  const bakerLayoutRef = useRef<LiveryLayoutSpec | null>(null)
  const bakedBakerRef = useRef<LiveryAtlasBaker | null>(null)
  const [bakeVersion, setBakeVersion] = useState(0)
  const [selectionFlashSeq, setSelectionFlashSeq] = useState(0)
  const flashTimerRef = useRef<number | null>(null)
  const triggerSelectionFlash = useCallback((key: string | null | undefined) => {
    if (!key) return
    if (flashTimerRef.current !== null) {
      window.clearTimeout(flashTimerRef.current)
      flashTimerRef.current = null
    }
    setFlashPathKey(key)
    setSelectionFlashSeq((n) => n + 1)
    flashTimerRef.current = window.setTimeout(() => {
      flashTimerRef.current = null
      setFlashPathKey(null)
    }, 520)
  }, [])
  useEffect(() => {
    return () => {
      if (flashTimerRef.current !== null) {
        window.clearTimeout(flashTimerRef.current)
        flashTimerRef.current = null
      }
    }
  }, [])
  const skipNextCameraFocusRef = useRef(false)
  const [paletteEpoch, setPaletteEpoch] = useState(0)
  const interactiveRafRef = useRef<number>(0)
  const pendingInteractiveRef = useRef<{
    docId: string
    section: SectionId
    layers: Layer[]
    movingPaths: Path[]
    deferReactSync?: boolean | 'inspector'
  } | null>(null)
  const computeGizmoLayerBox = useCallback(
    (layers: Layer[], selPath: Path | null, selPaths?: Path[]): GizmoLayerBox | null => {
      if (studioMode !== 'decal' || tool !== 'select') return null
      const topMulti = selPaths && selPaths.length >= 2 ? pruneTopPaths(selPaths) : []
      if (topMulti.length >= 2) {
        let minX = Infinity
        let minY = Infinity
        let maxX = -Infinity
        let maxY = -Infinity
        let anyUnlocked = false
        for (const p of topMulti) {
          const n = lookup(layers, p)
          if (!n || n.hidden) continue
          if (!lockedPath(layers, p)) anyUnlocked = true
          const b = layerWorldBounds(layers, p)
          if (!b) continue
          if (b[0] < minX) minX = b[0]
          if (b[1] < minY) minY = b[1]
          if (b[2] > maxX) maxX = b[2]
          if (b[3] > maxY) maxY = b[3]
        }
        if (!anyUnlocked || !Number.isFinite(minX) || !Number.isFinite(minY)) return null
        return {
          x: (minX + maxX) * 0.5,
          y: (minY + maxY) * 0.5,
          sx: 1,
          sy: 1,
          rot: 0,
          halfW: Math.min(680, Math.max(20, (maxX - minX) * 0.5 + 4)),
          halfH: Math.min(680, Math.max(20, (maxY - minY) * 0.5 + 4)),
          multiMoveOnly: true,
          multiCount: topMulti.length,
        }
      }
      if (!selPath) return null
      const node = lookup(layers, selPath)
      if (!node || node.hidden || lockedPath(layers, selPath)) return null
      let halfW = 64
      let halfH = 64
      if (node.type === 'group' && Array.isArray(node.children) && node.children.length) {
        let maxAbsX = 48
        let maxAbsY = 48
        const kids = node.children
        const stride = Math.max(1, Math.floor(kids.length / 200))
        for (let i = 0; i < kids.length; i += stride) {
          const c = kids[i]
          const ax = Math.abs(Number(c.x) || 0) + Math.abs(Number(c.sx) || 1) * 48
          const ay = Math.abs(Number(c.y) || 0) + Math.abs(Number(c.sy) || 1) * 48
          if (ax > maxAbsX) maxAbsX = ax
          if (ay > maxAbsY) maxAbsY = ay
        }
        halfW = Math.min(520, Math.max(48, maxAbsX))
        halfH = Math.min(520, Math.max(48, maxAbsY))
      }
      if (selPath.length > 1) {
        const worldPose = parentMatrix(layers, selPath).multiply(localMatrix(node))
        const decomposed = decomposeWorldPose(worldPose, node)
        return {
          x: decomposed.x,
          y: decomposed.y,
          sx: decomposed.sx,
          sy: decomposed.sy,
          rot: decomposed.rot,
          halfW,
          halfH,
        }
      }
      return {
        x: Number(node.x) || 0,
        y: Number(node.y) || 0,
        sx: Number(node.sx ?? 1) || 1,
        sy: Number(node.sy ?? 1) || 1,
        rot: Number(node.rot) || 0,
        halfW,
        halfH,
      }
    },
    [studioMode, tool],
  )

  const nativeLimitOf = (sec: SectionId) => (sec === 'Left' || sec === 'Right' || sec === 'Top' ? 3000 : 1000)
  const effectiveLimitOf = useCallback(
    (sec: SectionId) => (ultraMode ? ultraCap : nativeLimitOf(sec)),
    [ultraMode, ultraCap],
  )

  const clearTransientGestureRefs = useCallback(() => {
    if (interactiveRafRef.current) {
      cancelAnimationFrame(interactiveRafRef.current)
      interactiveRafRef.current = 0
    }
    pendingInteractiveRef.current = null
    gestureBaseRef.current = null
    gestureMirrorBaseRef.current = null
    lastUndoSnapRef.current = null
    symCapWarnedGestureRef.current = false
    gizmoMultiDragOriginsRef.current = null
    flatDragRef.current = null
    flatMarqueeRef.current = null
    if (flatMarqueeElRef.current) flatMarqueeElRef.current.style.display = 'none'
    flatGuidesRef.current = null
    if (flatHudElRef.current) flatHudElRef.current.style.display = 'none'
    setLiveInspectorLayer(null)
  }, [])

  const clearAllLoadedSymIds = useCallback((onlySections?: SectionId[]) => {
    const targets = onlySections ?? (Object.keys(layersBySectionRef.current) as SectionId[])
    let anyChanged = false
    const patch: Partial<Record<SectionId, Layer[]>> = {}
    for (const sec of targets) {
      const list = layersBySectionRef.current[sec]
      if (!list) continue
      const res = clearSymIdsOnNodes(list)
      if (res.changed) {
        patch[sec] = res.next
        anyChanged = true
      }
    }
    if (anyChanged) {
      layersBySectionRef.current = { ...layersBySectionRef.current, ...patch }
      setLayersBySection((prev) => ({ ...prev, ...patch }))
    }
  }, [])

  const getMirrorOffsetXy = useCallback((sec: SectionId): [number, number] => {
    const spec = layoutRef.current?.sections?.find((s) => s.id === sec)
    const off = spec?.mirror_alignment?.offset_xy
    if (Array.isArray(off) && off.length >= 2 && Number.isFinite(off[0]) && Number.isFinite(off[1])) {
      return [off[0], off[1]]
    }
    return [0, 0]
  }, [])

  const updateSelectedLayerRef = useRef<(patch: Partial<Layer>, interactive?: boolean, deferReactSync?: boolean | 'inspector') => void>(() => {})
  const applyBatchToSelectedPathsRef = useRef<
    (updater: (node: Layer, path: Path) => Layer, interactive?: boolean, allowLocked?: boolean) => boolean
  >(() => false)
  const finishInteractiveGestureRef = useRef<() => void>(() => {})
  const computeDirtyFromRefs = useCallback((): boolean => {
    const cur = docRef.current
    if (!cur) return false
    const normName = docNameRef.current.trim() || cur.name
    return Boolean(paintDirtyRef.current || dirtySectionsRef.current.size > 0 || normName !== cur.name)
  }, [])

  const markSectionDirty = useCallback((sec: SectionId) => {
    sectionEditSeqRef.current[sec] = (sectionEditSeqRef.current[sec] ?? 0) + 1
    if (!dirtySectionsRef.current.has(sec)) {
      const next = new Set(dirtySectionsRef.current)
      next.add(sec)
      dirtySectionsRef.current = next
      setDirtySections(next)
    }
    isDirtyRef.current = true
    ;(window as Data).__FORMLOOM_LIVERY3D_DIRTY__ = true
    setAutoSaveTick((t) => t + 1)
  }, [])

  const markPaintDirty = useCallback(() => {
    paintEditSeqRef.current += 1
    paintDirtyRef.current = true
    setPaintDirty(true)
    isDirtyRef.current = true
    ;(window as Data).__FORMLOOM_LIVERY3D_DIRTY__ = true
    setAutoSaveTick((t) => t + 1)
  }, [])

  const applyPaintFromHistory = useCallback(
    (nextPaint: LiveryPaintState) => {
      paintGestureSnappedRef.current = false
      paintRef.current = nextPaint
      setPaint(nextPaint)
      markPaintDirty()
    },
    [markPaintDirty],
  )

  const {
    recordPaintSnapshot,
    undoPaint,
    redoPaint,
    canUndoPaint,
    canRedoPaint,
    undoCount: paintUndoCount,
    redoCount: paintRedoCount,
    resetHistory: resetPaintHistory,
    snapshots: paintSnapshots,
    activeSlot: activePaintSlotId,
    saveSlot: savePaintSlot,
    applySlot: applyPaintSlot,
    clearSlot: clearPaintSlot,
  } = usePaintHistory(doc?.id, paint, applyPaintFromHistory)

  const endPaintGesture = useCallback(() => {
    paintGestureSnappedRef.current = false
  }, [])

  const applyPaintUpdate = useCallback(
    (
      updater: (prev: LiveryPaintState) => LiveryPaintState,
      shouldMarkDirty = true,
      opts?: { interactive?: boolean },
    ) => {
      const prev = paintRef.current
      const next = updater(prev)
      if (next === prev || paintStatesEqual(prev, next)) return
      if (opts?.interactive) {
        if (!paintGestureSnappedRef.current) {
          recordPaintSnapshot(prev)
          paintGestureSnappedRef.current = true
        }
      } else {
        paintGestureSnappedRef.current = false
        recordPaintSnapshot(prev)
      }
      paintRef.current = next
      setPaint(next)
      if (shouldMarkDirty) markPaintDirty()
    },
    [markPaintDirty, recordPaintSnapshot],
  )

  const updateDocName = useCallback((nextName: string) => {
    nameEditSeqRef.current += 1
    docNameRef.current = nextName
    setDocName(nextName)
    const dirtyNow = computeDirtyFromRefs()
    isDirtyRef.current = dirtyNow
    ;(window as Data).__FORMLOOM_LIVERY3D_DIRTY__ = dirtyNow || savingRef.current
    if (dirtyNow) setAutoSaveTick((t) => t + 1)
  }, [computeDirtyFromRefs])

  const isSectionLoadedRef = useCallback((sec: SectionId) => {
    return sectionStatusRef.current[sec]?.status === 'loaded' && layersBySectionRef.current[sec] !== undefined
  }, [])

  const guardSectionWritable = useCallback(
    (sec: SectionId, silent = false): boolean => {
      if (!docRef.current) return false
      if (kitApplyingRef.current) {
        if (!silent) notify('正在切换外观改件，请稍候片刻再修改')
        return false
      }
      if (savingRef.current) {
        if (!silent) notify('正在保存草稿，请稍候片刻再修改')
        return false
      }
      const st = sectionStatusRef.current[sec]
      if (!st || st.status !== 'loaded' || layersBySectionRef.current[sec] === undefined) {
        if (!silent) {
          if (st?.status === 'error') {
            notify(`${SECTION_LABELS[sec]}读取失败，已暂停编辑，请先点击「重试读取该面」`)
          } else {
            notify(`${SECTION_LABELS[sec]}图层尚未加载完成，请稍候`)
          }
        }
        return false
      }
      return true
    },
    [notify],
  )

  const flushInteractiveFrame = useCallback(() => {
    if (interactiveRafRef.current) {
      cancelAnimationFrame(interactiveRafRef.current)
      interactiveRafRef.current = 0
    }
    const pending = pendingInteractiveRef.current
    if (!pending) return
    pendingInteractiveRef.current = null
    const curDocId = docRef.current?.id
    if (!curDocId || pending.docId !== curDocId) return
    if (!isSectionLoadedRef(pending.section)) return
    let nextActiveLayers = pending.layers
    const mirrorSec = liveSymmetryRef.current ? MIRROR_PAIRS[pending.section] : undefined
    let mirrorBake: { sec: SectionId; layers: Layer[]; movingPaths: Path[] } | null = null
    if (mirrorSec && isSectionLoadedRef(mirrorSec)) {
      const prevMirror = layersBySectionRef.current[mirrorSec] || []
      if (
        !gestureMirrorBaseRef.current ||
        gestureMirrorBaseRef.current.docId !== curDocId ||
        gestureMirrorBaseRef.current.section !== mirrorSec
      ) {
        gestureMirrorBaseRef.current = {
          docId: curDocId,
          section: mirrorSec,
          layers: [...prevMirror],
        }
      }
      const nextMirror = [...prevMirror]
      const mirrorMoving: Path[] = []
      const mirrorCap = effectiveLimitOf(mirrorSec)
      let mirrorLeafCount = countLayers(nextMirror)
      const offsetXy = getMirrorOffsetXy(pending.section)
      const touchedTop = new Set<number>(
        pending.movingPaths.map((p) => p[0]).filter((i) => typeof i === 'number' && i >= 0),
      )
      let patchedActive = false
      let mirrorMutated = false
      for (const topIdx of touchedTop) {
        const srcNode = nextActiveLayers[topIdx]
        if (!srcNode) continue
        const existingSid = getSymId(srcNode)
        const existIdx = existingSid ? nextMirror.findIndex((n) => getSymId(n) === existingSid) : -1

        // Never overwrite a locked twin on the opposite side; sever pairing cleanly
        if (existIdx >= 0 && nextMirror[existIdx]?.locked) {
          const { __symId: _dm, ...cleanMirror } = nextMirror[existIdx] as Layer & { __symId?: unknown }
          nextMirror[existIdx] = cleanMirror
          if (!patchedActive) {
            nextActiveLayers = [...nextActiveLayers]
            patchedActive = true
          }
          const { __symId: _ds, ...cleanSrc } = srcNode as Layer & { __symId?: unknown }
          nextActiveLayers[topIdx] = cleanSrc
          mirrorMutated = true
          continue
        }

        const newTwinLeaves = countLayers([srcNode])
        const oldTwinLeaves = existIdx >= 0 ? countLayers([nextMirror[existIdx]]) : 0
        if (mirrorLeafCount - oldTwinLeaves + newTwinLeaves > mirrorCap) {
          if (!symCapWarnedGestureRef.current) {
            symCapWarnedGestureRef.current = true
            notify(`${SECTION_LABELS[mirrorSec]}已达 ${mirrorCap} 层上限，已暂停对侧实时同步`)
          }
          continue
        }

        let sid = existingSid
        if (!sid) {
          sid = genSymId()
          if (!patchedActive) {
            nextActiveLayers = [...nextActiveLayers]
            patchedActive = true
          }
          nextActiveLayers[topIdx] = { ...srcNode, __symId: sid }
        }
        const mirrored: Layer = {
          ...mirrorLayerNode(nextActiveLayers[topIdx], keepMirrorOrientationRef.current, offsetXy),
          __symId: sid,
        }
        if (existIdx >= 0) {
          mirrored.z = nextMirror[existIdx].z
          nextMirror[existIdx] = mirrored
          mirrorMoving.push([existIdx])
        } else {
          mirrored.z = nextMirror.length
          nextMirror.push(mirrored)
          mirrorMoving.push([nextMirror.length - 1])
        }
        mirrorLeafCount = mirrorLeafCount - oldTwinLeaves + newTwinLeaves
        mirrorMutated = true
      }
      if (mirrorMoving.length > 0 || mirrorMutated) {
        mirrorBake = { sec: mirrorSec, layers: nextMirror, movingPaths: mirrorMoving }
      }
    }
    layersBySectionRef.current = mirrorBake
      ? { ...layersBySectionRef.current, [pending.section]: nextActiveLayers, [mirrorBake.sec]: mirrorBake.layers }
      : { ...layersBySectionRef.current, [pending.section]: nextActiveLayers }
    if (!pending.deferReactSync) {
      setLayersBySection((prev) =>
        mirrorBake
          ? { ...prev, [pending.section]: nextActiveLayers, [mirrorBake.sec]: mirrorBake.layers }
          : { ...prev, [pending.section]: nextActiveLayers },
      )
    } else if (pending.section === activeSectionRef.current) {
      // Zero-tree-reconcile 60fps drag/slider path: BranchedLayerTree keeps exact layers reference (0 DOM work)!
      if (pending.deferReactSync === 'inspector') {
        setLiveInspectorLayer(lookup(nextActiveLayers, selectedPathRef.current) ?? null)
      }
      showroomRef.current?.setLiveGizmoBox(
        computeGizmoLayerBox(nextActiveLayers, selectedPathRef.current, selectedPathsRef.current),
      )
    }
    markSectionDirty(pending.section)
    if (mirrorBake) markSectionDirty(mirrorBake.sec)
    if (bakerRef.current) {
      bakerRef.current.bakeSectionInteractive(pending.section, nextActiveLayers, pending.movingPaths)
      if (mirrorBake) {
        bakerRef.current.bakeSectionInteractive(mirrorBake.sec, mirrorBake.layers, mirrorBake.movingPaths)
      }
      showroomRef.current?.refresh()
      drawFlatCanvasRef.current()
    }
  }, [computeGizmoLayerBox, effectiveLimitOf, getMirrorOffsetXy, isSectionLoadedRef, markSectionDirty, notify])

  useEffect(() => {
    return () => {
      if (interactiveRafRef.current) {
        cancelAnimationFrame(interactiveRafRef.current)
        interactiveRafRef.current = 0
      }
      pendingInteractiveRef.current = null
      if (flatPanRafRef.current) {
        cancelAnimationFrame(flatPanRafRef.current)
        flatPanRafRef.current = 0
      }
      pendingFlatPanRef.current = null
    }
  }, [])

  const activeSectionState: SectionLoadState = useMemo(() => {
    const st = sectionStatus[activeSection]
    if (st) return st
    if (layersBySection[activeSection] !== undefined) return { status: 'loaded' }
    return { status: 'unloaded' }
  }, [sectionStatus, layersBySection, activeSection])
  const activeSectionFailed = activeSectionState.status === 'error'
  const activeSectionLoading = activeSectionState.status === 'loading'
  const activeSectionReady = Boolean(doc) && activeSectionState.status === 'loaded' && layersBySection[activeSection] !== undefined

  const currentLayers = activeSectionReady ? layersBySection[activeSection] || EMPTY_LAYERS : EMPTY_LAYERS
  const selectedLayer = useMemo(
    () => liveInspectorLayer ?? lookup(currentLayers, selectedPath) ?? null,
    [liveInspectorLayer, currentLayers, selectedPath],
  )
  const selectedKey = pathKey(selectedPath)
  const selectedPathsKey = useMemo(() => selectedPaths.map(pathKey).join('|'), [selectedPaths])
  const selectedLayerName = selectedLayer?.name || ''
  const [layerNameDraft, setLayerNameDraft] = useState('')
  const layerNameCancelRef = useRef(false)

  useEffect(() => {
    setLayerNameDraft(selectedLayerName)
    layerNameCancelRef.current = false
  }, [activeSection, selectedKey, selectedLayerName])

  const runWithActiveGroupRemap = useCallback(
    <T,>(
      liveLayers: Layer[],
      mutate: () => { next: Layer[]; result: T } | null,
    ): { next: Layer[]; result: T } | null => {
      const curGroup = activeGroupPathRef.current
      const scopedNode = curGroup ? lookup(liveLayers, curGroup) : null
      const token = scopedNode && scopedNode.type === 'group' ? {} : null
      if (scopedNode && token) {
        ;(scopedNode as unknown as Record<symbol, unknown>)[ACTIVE_GROUP_TRACK_SYM] = token
      }
      let out: { next: Layer[]; result: T } | null = null
      let remapped: Path | null = null
      try {
        out = mutate()
        remapped = out && token ? findTrackedNodePath(out.next, token) : null
      } finally {
        if (scopedNode && token) {
          delete (scopedNode as unknown as Record<symbol, unknown>)[ACTIVE_GROUP_TRACK_SYM]
        }
        if (out && remapped && token) {
          const remappedNode = lookup(out.next, remapped)
          if (remappedNode && remappedNode !== scopedNode) {
            delete (remappedNode as unknown as Record<symbol, unknown>)[ACTIVE_GROUP_TRACK_SYM]
          }
        }
      }
      if (out && token) {
        if (remapped) {
          const remappedNode = lookup(out.next, remapped)
          if (
            remappedNode &&
            remappedNode.type === 'group' &&
            Array.isArray(remappedNode.children) &&
            remappedNode.children.length > 0
          ) {
            if (!pathsEqual(remapped, curGroup)) {
              setActiveGroupPathSync(remapped)
            }
          } else {
            setActiveGroupPathSync(null)
          }
        } else {
          setActiveGroupPathSync(null)
        }
      }
      return out
    },
    [setActiveGroupPathSync],
  )

  useEffect(() => {
    setActiveGroupPathSync(null)
  }, [activeSection, doc?.id, studioMode, setActiveGroupPathSync])

  useEffect(() => {
    if (!activeGroupPath) return
    const node = lookup(currentLayers, activeGroupPath)
    if (
      !node ||
      node.type !== 'group' ||
      node.hidden ||
      lockedPath(currentLayers, activeGroupPath) ||
      !Array.isArray(node.children) ||
      node.children.length === 0
    ) {
      setActiveGroupPathSync(null)
    }
  }, [activeGroupPath, currentLayers, setActiveGroupPathSync])

  const activeGroupLabel = useMemo(() => {
    if (!activeGroupPath || !activeGroupPath.length || studioMode !== 'decal') return null
    const node = lookup(currentLayers, activeGroupPath)
    if (!node || node.type !== 'group' || node.hidden || !node.children?.length) return null
    const parts: string[] = []
    for (let d = 1; d <= activeGroupPath.length; d++) {
      const seg = lookup(currentLayers, activeGroupPath.slice(0, d))
      if (seg) {
        parts.push((seg.name && seg.name.trim()) || '图层组')
      }
    }
    return parts.join(' / ') || '图层组'
  }, [activeGroupPath, currentLayers, studioMode])

  const multiSelectCount = useMemo(
    () => (studioMode === 'decal' && selectedPaths.length >= 2 ? pruneTopPaths(selectedPaths).length : 0),
    [studioMode, selectedPaths],
  )

  useEffect(() => {
    setLiveInspectorLayer(null)
  }, [selectedKey, activeSection, doc?.id])

  useEffect(() => {
    scaleLockRef.current = null
  }, [selectedKey, scaleAspectLocked])

  // Mirror Editor.tsx smart right-panel focus & auto-flash selected shape on 3D car & 2D canvas
  useEffect(() => {
    setDecalRightTab((prev) => {
      if (selectedKey || selectedPaths.length > 1) return 'props'
      return prev === 'text' || prev === 'icons' ? prev : 'shapes'
    })
  }, [selectedKey, selectedPaths.length])

  useEffect(() => {
    if (selectedKey && studioMode === 'decal') {
      triggerSelectionFlash(selectedKey)
    }
  }, [selectedKey, activeSection, studioMode, triggerSelectionFlash])

  const loadUsedNativeDecals = useCallback(async (refresh = false) => {
    const seq = ++usedIconsSeqRef.current
    setUsedIconsLoading(true)
    setUsedIconsError('')
    try {
      const res = await fetchUsedNativeDecals({ refresh })
      if (seq !== usedIconsSeqRef.current) return
      setUsedNativeDecals(res)
      try {
        localStorage.setItem(USED_NATIVE_DECALS_CACHE_KEY, JSON.stringify(res))
      } catch {
        // ignore storage quota errors
      }
      if (res.items.length > 0) {
        void ensureNativeDecalsLoaded(res.items.slice(0, 32).map((x) => x.word))
      }
    } catch (err) {
      if (seq !== usedIconsSeqRef.current) return
      setUsedIconsError(err instanceof Error && err.message ? err.message : '扫描涂装库游戏图标失败')
    } finally {
      if (seq === usedIconsSeqRef.current) setUsedIconsLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!active || studioMode !== 'decal' || decalRightTab !== 'icons') return
    void loadUsedNativeDecals(false)
  }, [active, studioMode, decalRightTab, loadUsedNativeDecals])

  const filteredUsedNativeDecals = useMemo(() => {
    const items = usedNativeDecals?.items || []
    const q = usedIconsQuery.trim().toLowerCase()
    if (!q) return items
    return items.filter(
      (it) =>
        String(it.word).includes(q) ||
        `#${it.word}`.includes(q) ||
        (it.sample_livery || '').toLowerCase().includes(q) ||
        (it.sources || []).some((s) => s.toLowerCase().includes(q)),
    )
  }, [usedNativeDecals, usedIconsQuery])

  // Auto-expand "更多变形与遮罩" only when newly selected layer has non-default skew / opacity / mask
  useEffect(() => {
    if (!selectedLayer || selectedLayer.type === 'group') {
      setShowMoreTransform(false)
      return
    }
    const hasExtra =
      Math.abs(selectedLayer.skew ?? 0) > 0.005 ||
      (selectedLayer.alpha ?? 255) < 255 ||
      Boolean(selectedLayer.is_mask)
    setShowMoreTransform(hasExtra)
  }, [selectedKey])

  // Sync batch inspector color & opacity display when multi-selection changes
  useEffect(() => {
    if (selectedPaths.length <= 1) return
    const firstNode = lookup(currentLayers, selectedPaths[0])
    if (firstNode) {
      if (!firstNode.is_mask && firstNode.color) setBatchColorHex(colorArrayToHex(firstNode.color))
      setBatchAlpha(readNodeDisplayAlpha(firstNode))
    }
  }, [selectedPaths])

  // Sync native text generator color with brushColor until user picks a custom text color
  useEffect(() => {
    if (!textColorManualRef.current) setTextColor(brushColor)
  }, [brushColor])

  // Keep 3D camera synced to the active section whenever entering Split view or switching section explicitly
  useEffect(() => {
    if (skipNextCameraFocusRef.current) {
      skipNextCameraFocusRef.current = false
      return
    }
    if (viewMode === 'split' && studioMode === 'decal' && activeSection) {
      showroomRef.current?.focusCamera(activeSection)
    }
  }, [viewMode, studioMode, activeSection])

  useEffect(() => {
    if (tool === 'draw' || tool === 'mask') setDecalRightTab('shapes')
  }, [tool])

  const recordRecentShape = useCallback((id: number) => {
    setRecentShapes((prev) => {
      const next = [id, ...prev.filter((n) => n !== id)].slice(0, 24)
      try {
        localStorage.setItem('editor.shapeRecent', JSON.stringify(next))
      } catch {}
      return next
    })
  }, [])

  const toggleShapePin = useCallback((id: number) => {
    setShapePins((prev) => {
      const next = prev.includes(id) ? prev.filter((n) => n !== id) : [...prev, id].slice(0, 18)
      try {
        localStorage.setItem('editor.shapePins', JSON.stringify(next))
      } catch {}
      return next
    })
  }, [])

  const activeSectionSpec = useMemo(
    () => layout?.sections?.find((s) => s.id === activeSection) ?? null,
    [layout, activeSection],
  )

  const sectionCountOf = useCallback(
    (sec: SectionId) =>
      sectionStatus[sec]?.status === 'loaded' && layersBySection[sec] !== undefined
        ? countLayers(layersBySection[sec] || [])
        : doc?.sections?.[sec]?.layer_count ?? 0,
    [layersBySection, sectionStatus, doc],
  )

  const overNativeSections = useMemo(
    () =>
      ORDERED_SECTIONS.map((sec) => ({
        sec,
        label: SECTION_LABELS[sec],
        count: sectionCountOf(sec),
        nativeLimit: nativeLimitOf(sec),
      })).filter((row) => row.count > row.nativeLimit),
    [sectionCountOf],
  )

  // Rebuild atlas baker whenever layout changes
  useEffect(() => {
    if (!layout) {
      bakerRef.current?.dispose()
      bakerRef.current = null
      bakerLayoutRef.current = null
      bakedBakerRef.current = null
      setBaker(null)
      return
    }
    const next = new LiveryAtlasBaker(layout, quality)
    bakerRef.current?.dispose()
    bakerRef.current = next
    bakerLayoutRef.current = layout
    setBaker(next)
    return () => {
      next.dispose()
      if (bakerRef.current === next) {
        bakerRef.current = null
        bakerLayoutRef.current = null
      }
      if (bakedBakerRef.current === next) bakedBakerRef.current = null
    }
  }, [layout])

  // Keep baker's active-section 4K detail channel synced across 3D, Split, and pure 2D views
  useEffect(() => {
    if (!baker) return
    let cancelled = false
    void baker.setActiveDetailSection(activeSection).then((changed) => {
      if (cancelled || !changed) return
      showroomRef.current?.refresh()
      setBakeVersion((v) => v + 1)
      drawFlatCanvasRef.current()
    })
    return () => {
      cancelled = true
    }
  }, [baker, activeSection, quality, doc?.id])

  // Switch quality tier smoothly without recreating WebGL scene
  const handleQualityChange = async (tier: QualityTier) => {
    setQuality(tier)
    if (bakerRef.current) {
      await bakerRef.current.setQuality(tier)
      showroomRef.current?.refresh()
      setBakeVersion((v) => v + 1)
      drawFlatCanvasRef.current()
    }
  }

  // Load full-atlas UV guide PNG for the active section (cropped to section bounds on flatCanvasRef)
  useEffect(() => {
    const url = activeSectionSpec?.uv_guide_url
    if (!url || viewMode === '3d') {
      setGuideImg(null)
      return
    }
    let alive = true
    let objUrl = ''
    void bytes(url)
      .then((raw) => {
        if (!alive) return
        objUrl = URL.createObjectURL(new Blob([raw], { type: 'image/png' }))
        const img = new Image()
        img.onload = () => {
          URL.revokeObjectURL(objUrl)
          objUrl = ''
          if (alive) setGuideImg(img)
        }
        img.onerror = () => {
          URL.revokeObjectURL(objUrl)
          objUrl = ''
          if (alive) setGuideImg(null)
        }
        img.src = objUrl
      })
      .catch(() => {
        if (alive) setGuideImg(null)
      })
    return () => {
      alive = false
      if (objUrl) URL.revokeObjectURL(objUrl)
    }
  }, [activeSectionSpec?.uv_guide_url, viewMode])

  const docRef = useRef<LiveryDocument | null>(null)
  docRef.current = doc
  const loadSeqRef = useRef(0)
  const saveAllRef = useRef<((opts?: { silent?: boolean }) => Promise<LiveryDocument | null>) | null>(null)
  const normalizedDocName = doc ? docName.trim() || doc.name : ''
  const isDirtyNow = Boolean(doc && (paintDirty || dirtySections.size > 0 || normalizedDocName !== doc.name))
  const isDirtyRef = useRef(false)
  isDirtyRef.current = isDirtyNow

  // Open a livery document by ID (preserves active same-ID editing context; guards failed section loads)
  const loadDocumentById = useCallback(
    async (
      id: string,
      opts?: {
        forceReload?: boolean
        expectedRevision?: number
        source?: string
        discardLocal?: boolean
      },
    ): Promise<boolean> => {
      const cur = docRef.current
      let prefetchedMeta: LiveryDocument | null = null
      if (cur && cur.id === id && !opts?.discardLocal) {
        if (kitApplyingRef.current) {
          notify('正在切换外观改件，请稍候再刷新')
          return false
        }
        const isExplicitRefresh = Boolean(
          opts?.forceReload ||
            typeof opts?.expectedRevision === 'number' ||
            opts?.source === 'external_writeback' ||
            opts?.source === 'manual_refresh' ||
            externalEditPendingRef.current?.docId === id,
        )
        // P0-01: 普通同草稿重开且本地有未保存改动（或正在保存）时，直接保留现有内存编辑上下文，绝不覆写或发重读请求
        if (!isExplicitRefresh && (isDirtyRef.current || savingRef.current)) {
          return true
        }
        // 检查远端是否确有外部更新（如 2D 精修回传），仅在远端版本变化或显式强制刷新时决策
        try {
          const remoteMeta = await getLiveryDocument(id, false)
          if (docRef.current?.id !== id) return false
          const remoteChanged =
            remoteMeta.revision !== cur.revision ||
            (typeof opts?.expectedRevision === 'number' && opts.expectedRevision !== cur.revision)
          if (externalEditPendingRef.current?.docId === id) {
            externalEditPendingRef.current = null
          }
          if (!remoteChanged && !opts?.forceReload) {
            // 远端未更新：完整保留现有已加载面、选区与撤销栈
            return true
          }
          if (isDirtyRef.current || savingRef.current) {
            // 本地存在未保存改动且远端已有新版本/要求强刷：弹出冲突选择框，绝不静默丢改动
            setReloadConflict({
              documentId: id,
              localRevision: cur.revision,
              remoteRevision: remoteMeta.revision,
              remoteName: remoteMeta.name || cur.name,
            })
            return false
          }
          // 本地干净且远端确有新版本（或显式强制刷新）：复用已取回的 meta 继续载入最新内容
          prefetchedMeta = remoteMeta
        } catch {
          // 轻查远端失败时保留现有编辑上下文
          if (!opts?.forceReload) return true
          notify('检查草稿最新版本失败，已保留当前编辑内容')
          return false
        }
      }

      if (cur && cur.id !== id) {
        // Wait for any in-flight save/autosave to finish BEFORE checking dirty/ephemeral state (P0-04).
        if (savingRef.current && inFlightSavePromiseRef.current) {
          await inFlightSavePromiseRef.current.catch(() => null)
        }
        const curAfterWait = docRef.current
        if (curAfterWait && curAfterWait.id !== id) {
          if (computeDirtyFromRefs() && saveAllRef.current) {
            const saved = await saveAllRef.current()
            if (!saved) return false
          } else if (isEphemeralLiveryDraft(curAfterWait.id)) {
            const createdRev = getEphemeralLiveryDraftRevision(curAfterWait.id)
            await deleteLiveryDocument(curAfterWait.id, createdRev).catch(() => {})
            dispatchLiveryLibraryRefresh()
          }
        }
      }

      const seq = ++loadSeqRef.current
      loadedDocIdRef.current = ''
      setLoadedDocId('')
      setBusy(true)
      setReloadConflict(null)
      try {
        const meta = prefetchedMeta ?? (await getLiveryDocument(id, false))
        if (seq !== loadSeqRef.current) return false
        const nextPaint = normalizePaintState(meta.paint)
        docRef.current = meta
        docNameRef.current = meta.name
        paintRef.current = nextPaint
        paintDirtyRef.current = false
        dirtySectionsRef.current = new Set()
        isDirtyRef.current = false
        ;(window as Data).__FORMLOOM_LIVERY3D_DIRTY__ = false
        sectionEditSeqRef.current = {}
        paintEditSeqRef.current = 0
        nameEditSeqRef.current = 0
        sectionFetchSeqRef.current = {}
        if (externalEditPendingRef.current?.docId === id) {
          externalEditPendingRef.current = null
        }

        setDoc(meta)
        setDocName(meta.name)
        paintGestureSnappedRef.current = false
        setPaint(nextPaint)
        setPaintDirty(false)
        resetPaintHistory()
        setPaintCatalogRev((r) => r + 1)
        refreshPaintCatalog()
        setDirtySections(new Set())
        layersBySectionRef.current = {}
        setLayersBySection({})
        sectionStatusRef.current = {}
        setSectionStatus({})
        setSelectedPath(null)
        setSelectedPaths([])
        setActiveAdvHash(null)
        setActiveRecipeId(null)
        undoRef.current = {}
        redoRef.current = {}
        setHistoryCounts({ undo: 0, redo: 0 })
        clearTransientGestureRefs()
        setLiveSymmetry(false)

        // When meta.sections already reveals non-empty sections, fetch layout and section layers in parallel
        const knownNonEmpty = ORDERED_SECTIONS.filter(
          (sec) => (meta.sections?.[sec]?.layer_count ?? 0) > 0,
        )
        const preFetched: Partial<Record<SectionId, Layer[]>> = {}
        const preFetchedStatus: Partial<Record<SectionId, SectionLoadState>> = {}
        let lay: LiveryLayoutSpec

        if (knownNonEmpty.length > 0) {
          const initialLoadingStatus: Partial<Record<SectionId, SectionLoadState>> = { ...sectionStatusRef.current }
          for (const sec of knownNonEmpty) {
            if (initialLoadingStatus[sec]?.status !== 'loaded') {
              initialLoadingStatus[sec] = { status: 'loading' }
            }
          }
          sectionStatusRef.current = initialLoadingStatus
          setSectionStatus((prev) => {
            const next = { ...prev }
            for (const sec of knownNonEmpty) {
              if (next[sec]?.status !== 'loaded') next[sec] = { status: 'loading' }
            }
            return next
          })
          const [resolvedLayout] = await Promise.all([
            fetchVehicleLiveryLayout(meta.vehicle.ordinal, meta.vehicle.appearance ?? null),
            Promise.all(
              knownNonEmpty.map(async (sec) => {
                try {
                  const secRes = await getLiverySection(id, sec)
                  preFetched[sec] = secRes.layers || []
                  preFetchedStatus[sec] = { status: 'loaded' }
                } catch (secErr) {
                  // P0-02: 读取失败绝不写入 []，保持该面为 error 状态并禁止编辑与整面覆写
                  preFetchedStatus[sec] = {
                    status: 'error',
                    error: secErr instanceof Error ? secErr.message : '读取该面图层失败',
                  }
                }
              }),
            ),
          ])
          lay = resolvedLayout
        } else {
          lay = await fetchVehicleLiveryLayout(
            meta.vehicle.ordinal,
            meta.vehicle.appearance ?? null,
          )
        }
        if (seq !== loadSeqRef.current) return false
        setLayout(lay)

        // Pick first available section with layers, or Left
        const avail = lay.sections.filter((s) => s.available).map((s) => s.id)
        const withLayers = ORDERED_SECTIONS.find(
          (sec) => avail.includes(sec) && (meta.sections?.[sec]?.layer_count ?? 0) > 0,
        )
        const initialSec = withLayers || (avail.includes('Left') ? 'Left' : avail[0] || 'Left')
        setActiveSection(initialSec)

        // Load every non-empty section asynchronously so the 3D car renders complete immediately
        const nonEmpty = ORDERED_SECTIONS.filter(
          (sec) => avail.includes(sec) && (meta.sections?.[sec]?.layer_count ?? 0) > 0,
        )
        const toFetch = nonEmpty.length ? nonEmpty : [initialSec]
        const toFetchSet = new Set(toFetch)
        const stalePreFetched = knownNonEmpty.filter((sec) => !toFetchSet.has(sec))
        const remainingToFetch = toFetch.filter((sec) => !preFetchedStatus[sec])

        const fetched: Partial<Record<SectionId, Layer[]>> = {}
        const fetchedStatus: Partial<Record<SectionId, SectionLoadState>> = {}
        for (const sec of toFetch) {
          if (preFetchedStatus[sec]) {
            fetchedStatus[sec] = preFetchedStatus[sec]
            if (preFetched[sec] !== undefined) fetched[sec] = preFetched[sec]
          }
        }

        if (remainingToFetch.length > 0) {
          const loadingStatus: Partial<Record<SectionId, SectionLoadState>> = { ...sectionStatusRef.current }
          for (const sec of remainingToFetch) {
            if (loadingStatus[sec]?.status !== 'loaded') {
              loadingStatus[sec] = { status: 'loading' }
            }
          }
          sectionStatusRef.current = loadingStatus
          setSectionStatus((prev) => {
            const next = { ...prev }
            for (const sec of remainingToFetch) {
              if (next[sec]?.status !== 'loaded') next[sec] = { status: 'loading' }
            }
            return next
          })
          await Promise.all(
            remainingToFetch.map(async (sec) => {
              try {
                const secRes = await getLiverySection(id, sec)
                fetched[sec] = secRes.layers || []
                fetchedStatus[sec] = { status: 'loaded' }
              } catch (secErr) {
                // P0-02: 读取失败绝不写入 []，保持该面为 error 状态并禁止编辑与整面覆写
                fetchedStatus[sec] = {
                  status: 'error',
                  error: secErr instanceof Error ? secErr.message : '读取该面图层失败',
                }
              }
            }),
          )
        }
        if (seq !== loadSeqRef.current || docRef.current?.id !== id) return false
        const mergedLayers: Partial<Record<SectionId, Layer[]>> = {
          ...fetched,
          ...layersBySectionRef.current,
        }
        layersBySectionRef.current = mergedLayers
        setLayersBySection((prev) => ({ ...fetched, ...prev }))
        const mergedStatus: Partial<Record<SectionId, SectionLoadState>> = { ...sectionStatusRef.current }
        for (const sec of stalePreFetched) {
          if (mergedStatus[sec]?.status === 'loading') delete mergedStatus[sec]
        }
        for (const [secKey, st] of Object.entries(fetchedStatus) as Array<[SectionId, SectionLoadState]>) {
          if (mergedStatus[secKey]?.status === 'loaded' && mergedLayers[secKey] !== undefined) continue
          mergedStatus[secKey] = st
        }
        sectionStatusRef.current = mergedStatus
        setSectionStatus((prev) => {
          const next = { ...prev }
          for (const sec of stalePreFetched) {
            if (next[sec]?.status === 'loading') delete next[sec]
          }
          for (const [secKey, st] of Object.entries(fetchedStatus) as Array<[SectionId, SectionLoadState]>) {
            if (prev[secKey]?.status === 'loaded') continue
            next[secKey] = st
          }
          return next
        })
        setPaletteEpoch((v) => v + 1)
        const failedLabels = toFetch
          .filter((sec) => mergedStatus[sec]?.status === 'error')
          .map((sec) => SECTION_LABELS[sec])
        if (failedLabels.length > 0) {
          notify(`部分车身面读取失败（${failedLabels.join('、')}），已锁定编辑，请点击「重试读取该面」`)
        }
        // Bake immediately if the baker for this exact layout is already mounted; isolate bake errors from fetched data
        if (bakerRef.current && bakerLayoutRef.current === lay) {
          bakedBakerRef.current = bakerRef.current
          try {
            for (const [sec, layers] of Object.entries(mergedLayers)) {
              if (layers) bakerRef.current.setSectionLayers(sec as SectionId, layers)
            }
            await bakerRef.current.bakeAll()
            if (seq !== loadSeqRef.current || docRef.current?.id !== id) return false
            showroomRef.current?.refresh()
            setBakeVersion((v) => v + 1)
          } catch {
            // 3D 烘焙异常不应清空已成功取回的图层数组
          }
        }
        if (seq !== loadSeqRef.current || docRef.current?.id !== id) return false
        loadedDocIdRef.current = meta.id
        setLoadedDocId(meta.id)
        return true
      } catch (err) {
        if (seq !== loadSeqRef.current) return false
        const cleanedStatus: Partial<Record<SectionId, SectionLoadState>> = { ...sectionStatusRef.current }
        let clearedLoading = false
        for (const [secKey, st] of Object.entries(cleanedStatus) as Array<[SectionId, SectionLoadState | undefined]>) {
          if (st?.status === 'loading') {
            delete cleanedStatus[secKey]
            clearedLoading = true
          }
        }
        if (clearedLoading) {
          sectionStatusRef.current = cleanedStatus
          setSectionStatus((prev) => {
            const next = { ...prev }
            for (const [secKey, st] of Object.entries(next) as Array<[SectionId, SectionLoadState | undefined]>) {
              if (st?.status === 'loading') delete next[secKey]
            }
            return next
          })
        }
        notify(err instanceof Error ? err.message : '加载涂装文档失败')
        return false
      } finally {
        if (seq === loadSeqRef.current) setBusy(false)
      }
    },
    [notify, refreshPaintCatalog, ultraMode],
  )

  // Bake fetched layers once when a new atlas baker instance mounts (never re-trigger full-car bakeAll on layer edits)
  useEffect(() => {
    if (!baker || bakedBakerRef.current === baker) return
    const entries = Object.entries(layersBySectionRef.current)
    if (!entries.length) return
    bakedBakerRef.current = baker
    let alive = true
    ;(async () => {
      try {
        for (const [sec, layers] of entries) {
          if (layers) baker.setSectionLayers(sec as SectionId, layers)
        }
        await baker.bakeAll()
        if (alive) {
          showroomRef.current?.refresh()
          setBakeVersion((v) => v + 1)
        }
      } catch {
        // 3D 烘焙失败时保留已成功取回的图层数组
      }
    })()
    return () => {
      alive = false
    }
  }, [baker])

  // Fetch a single section's layers with strict 3-state tracking (unloaded / loaded / error) & bake-error isolation
  const fetchSectionLayers = useCallback(
    async (sec: SectionId, force = false): Promise<boolean> => {
      const targetDocId = docRef.current?.id
      if (!targetDocId) return false
      const curState = sectionStatusRef.current[sec]
      if (!force) {
        if (curState?.status === 'loaded' && layersBySectionRef.current[sec] !== undefined) return true
        if (curState?.status === 'loading') return false
      }
      const nextSeq = (sectionFetchSeqRef.current[sec] ?? 0) + 1
      sectionFetchSeqRef.current[sec] = nextSeq
      const loadingPatch: SectionLoadState = { status: 'loading' }
      sectionStatusRef.current = { ...sectionStatusRef.current, [sec]: loadingPatch }
      setSectionStatus((prev) => ({ ...prev, [sec]: loadingPatch }))

      let loaded: Layer[]
      try {
        const res = await getLiverySection(targetDocId, sec)
        if (docRef.current?.id !== targetDocId || sectionFetchSeqRef.current[sec] !== nextSeq) return false
        loaded = res.layers || []
      } catch (err) {
        if (docRef.current?.id !== targetDocId || sectionFetchSeqRef.current[sec] !== nextSeq) return false
        // P0-02: 严禁把 [] 写进 layersBySection；标记该面加载失败并提示重试
        const errMsg = err instanceof Error ? err.message : '读取该面图层失败'
        const errState: SectionLoadState = { status: 'error', error: errMsg }
        sectionStatusRef.current = { ...sectionStatusRef.current, [sec]: errState }
        setSectionStatus((prev) => ({ ...prev, [sec]: errState }))
        notify(`读取「${SECTION_LABELS[sec]}」失败：${errMsg}`)
        return false
      }

      // 优先落定已成功读取的图层数组与 loaded 状态，与下方 3D 烘焙异常彻底分离
      layersBySectionRef.current = { ...layersBySectionRef.current, [sec]: loaded }
      setLayersBySection((prev) => ({ ...prev, [sec]: loaded }))
      const loadedState: SectionLoadState = { status: 'loaded' }
      sectionStatusRef.current = { ...sectionStatusRef.current, [sec]: loadedState }
      setSectionStatus((prev) => ({ ...prev, [sec]: loadedState }))
      setPaletteEpoch((v) => v + 1)

      if (bakerRef.current) {
        try {
          await bakerRef.current.bakeSection(sec, loaded)
          if (docRef.current?.id !== targetDocId) return true
          showroomRef.current?.refresh()
          setBakeVersion((v) => v + 1)
        } catch {
          // 烘焙异常不影响已成功读到的图层数组
        }
      }
      return true
    },
    [notify],
  )

  const currentAppearance = useMemo<Appearance | undefined>(() => {
    const raw = doc?.vehicle?.appearance as Appearance | null | undefined
    if (!raw || typeof raw !== 'object') return undefined
    return {
      car_body_id: raw.car_body_id ?? null,
      upgrades: raw.upgrades && typeof raw.upgrades === 'object' ? raw.upgrades : {},
    }
  }, [doc?.vehicle?.appearance])
  const hasCustomAppearance = Boolean(appearanceKey(currentAppearance))
  const kitOrdinal = doc?.vehicle?.ordinal ?? null

  useEffect(() => {
    setKitCatalog(null)
    setKitCatalogError('')
    setKitSaveError('')
    setActiveKitSlot('')
  }, [kitOrdinal])

  useEffect(() => {
    if (!kitOrdinal || studioMode !== 'kit') return
    if (kitCatalog && kitCatalog.ordinal === kitOrdinal) return
    let alive = true
    setKitCatalogLoading(true)
    setKitCatalogError('')
    void api<KitCatalog>(`/vehicles/${kitOrdinal}/appearance`)
      .then((res) => {
        if (!alive) return
        if (res.ordinal !== kitOrdinal) return
        setKitCatalog(res)
      })
      .catch((err) => {
        if (!alive) return
        setKitCatalogError(err instanceof Error ? err.message : String(err))
      })
      .finally(() => {
        if (alive) setKitCatalogLoading(false)
      })
    return () => {
      alive = false
    }
  }, [kitOrdinal, studioMode, kitCatalog, kitCatalogRetry])

  const handleUpdateAppearance = useCallback(
    async (next: Appearance) => {
      const curDoc = docRef.current
      if (!curDoc?.vehicle?.ordinal || kitApplyingRef.current || savingRef.current || busyRef.current) return
      if (appearanceKey(next) === appearanceKey(currentAppearance)) return
      const capturedLoadSeq = loadSeqRef.current
      kitApplyingRef.current = true
      busyRef.current = true
      setKitApplying(true)
      setKitSaveError('')
      try {
        finishInteractiveGestureRef.current()
        const normalized = appearanceKey(next)
          ? { car_body_id: next.car_body_id ?? null, upgrades: next.upgrades ?? {} }
          : null
        const updated = await patchLiveryDocumentMeta(curDoc.id, {
          revision: curDoc.revision,
          vehicle: {
            ordinal: curDoc.vehicle.ordinal,
            kit: 'stock',
            appearance: normalized,
          },
        })
        if (docRef.current?.id !== curDoc.id || loadSeqRef.current !== capturedLoadSeq) return
        const mergedDoc: LiveryDocument = {
          ...docRef.current,
          revision: updated.revision,
          vehicle: updated.vehicle,
          updated_at: updated.updated_at,
        }
        docRef.current = mergedDoc
        setDoc(mergedDoc)
        setDocList((prev) =>
          prev.map((item) =>
            item.id === curDoc.id
              ? { ...item, revision: updated.revision, vehicle: updated.vehicle, updated_at: updated.updated_at }
              : item,
          ),
        )
        const nextLayout = await fetchVehicleLiveryLayout(
          curDoc.vehicle.ordinal,
          (updated.vehicle?.appearance as Record<string, unknown> | null | undefined) ?? normalized,
        )
        if (docRef.current?.id !== curDoc.id || loadSeqRef.current !== capturedLoadSeq) return
        setLayout(nextLayout)
        const avail = nextLayout.sections.filter((s) => s.available).map((s) => s.id)
        for (const sec of avail) {
          const st = sectionStatusRef.current[sec]
          const secMeta = docRef.current?.sections?.[sec]
          if ((!st || st.status === 'unloaded') && ((secMeta?.layer_count ?? 0) > 0 || sec === activeSectionRef.current)) {
            void fetchSectionLayers(sec, false)
          }
        }
        if (avail.length && !avail.includes(activeSectionRef.current)) {
          const fallbackSec = avail.includes('Left') ? 'Left' : avail[0]
          setActiveSection(fallbackSec)
          setSelectedPath(null)
          setSelectedPaths([])
          const st = sectionStatusRef.current[fallbackSec]
          if (!st || st.status === 'unloaded') {
            void fetchSectionLayers(fallbackSec, false)
          }
        }
        notify(normalized ? '已即时切换 3D 展厅外观改件' : '已恢复原厂外观车壳')
      } catch (err) {
        if (docRef.current?.id === curDoc.id && loadSeqRef.current === capturedLoadSeq) {
          const msg = err instanceof Error ? err.message : String(err)
          setKitSaveError(msg)
          notify(msg)
        }
      } finally {
        busyRef.current = false
        kitApplyingRef.current = false
        setKitApplying(false)
      }
    },
    [currentAppearance, fetchSectionLayers, notify],
  )

  const kitSlots = useMemo(() => {
    if (!kitCatalog || !kitOrdinal || kitCatalog.ordinal !== kitOrdinal) return []
    const bodyId = currentAppearance?.car_body_id ?? null
    const upgrades = currentAppearance?.upgrades ?? {}
    const activeBody = kitCatalog.bodies.find((row) => (bodyId === null ? row.stock : row.id === bodyId))
    const choices: Record<string, number> = {
      ...kitCatalog.default_selection,
      ...upgrades,
      ...(activeBody?.choice_id != null ? { [activeBody.part_type]: activeBody.choice_id } : {}),
    }
    const fits = (opt: KitPartOption) => Object.entries(opt.requires).every(([k, id]) => choices[k] === id)

    type KitSlotItem = {
      id: string
      kind: 'body' | 'slot'
      partType: number
      label: string
      selectedKey: string
      selectedLabel: string
      modified: boolean
      anchor: [number, number, number]
      sideAware?: boolean
      camera: ShowroomCameraPreset
      options: Array<{
        key: string
        valueId: number | null
        label: string
        title: string
        disabled: boolean
      }>
    }
    const out: KitSlotItem[] = []
    const bodyChoices = kitCatalog.bodies.filter((o) => !o.stock)
    if (bodyChoices.length > 0) {
      const bodyPartType = bodyChoices[0].part_type ?? 2
      const bodyLabel = kitCatalog.bodies.find((o) => o.slot_label)?.slot_label || '车身套件'
      const stockBodyName =
        kitCatalog.bodies.find((o) => o.stock && o.name_source === 'game_exact')?.label || '原厂车身'
      const formatted = formatKitOptionLabels(bodyChoices)
      const options = [
        { key: 'stock', valueId: null as number | null, label: stockBodyName, title: stockBodyName, disabled: false },
        ...formatted.map(({ option, name, title }) => ({
          key: option.id === null ? `missing-${option.choice_id}` : String(option.id),
          valueId: option.id,
          label: name,
          title,
          disabled: option.id === null || option.available === false,
        })),
      ]
      const selKey = bodyId === null ? 'stock' : String(bodyId)
      const selOpt = options.find((o) => o.key === selKey) || options[0]
      const meta = kitAnchorMeta(bodyPartType, bodyLabel)
      out.push({
        id: 'body',
        kind: 'body',
        partType: bodyPartType,
        label: bodyLabel,
        selectedKey: selOpt.key,
        selectedLabel: selOpt.label,
        modified: bodyId !== null,
        anchor: meta.anchor,
        sideAware: meta.sideAware,
        camera: meta.camera,
        options,
      })
    }
    const slotPriority = (pt: number) => {
      const idx = [34, 36, 37, 9, 35].indexOf(pt)
      return idx >= 0 ? idx : 50 + pt
    }
    const sortedSlots = [...kitCatalog.slots].sort((a, b) => slotPriority(a.part_type) - slotPriority(b.part_type))
    for (const slot of sortedSlots) {
      const altOptions = slot.options.filter((o) => !o.default && fits(o))
      if (!altOptions.length) continue
      const defOpt = slot.options.find(
        (o) =>
          o.default &&
          fits(o) &&
          (o.name_source === 'game_exact' || (o.name_source === 'game_category' && o.text_key?.startsWith('Upgrades.'))),
      )
      const defName = defOpt?.label || (bodyId === null ? '原厂' : '套件默认')
      const formatted = formatKitOptionLabels(altOptions)
      const options = [
        { key: 'default', valueId: null as number | null, label: defName, title: defName, disabled: false },
        ...formatted.map(({ option, name, title }) => ({
          key: String(option.id),
          valueId: option.id,
          label: name,
          title,
          disabled: option.available === false,
        })),
      ]
      const curVal = upgrades[slot.part_type]
      const selKey = curVal === undefined ? 'default' : String(curVal)
      const selOpt = options.find((o) => o.key === selKey) || options[0]
      const meta = kitAnchorMeta(slot.part_type, slot.label)
      out.push({
        id: String(slot.part_type),
        kind: 'slot',
        partType: slot.part_type,
        label: slot.label,
        selectedKey: selOpt.key,
        selectedLabel: selOpt.label,
        modified: curVal !== undefined,
        anchor: meta.anchor,
        sideAware: meta.sideAware,
        camera: meta.camera,
        options,
      })
    }
    return out
  }, [kitCatalog, kitOrdinal, currentAppearance])

  const effectiveActiveKitSlot = useMemo(() => {
    if (!kitSlots.length) return ''
    if (kitSlots.some((s) => s.id === activeKitSlot)) return activeKitSlot
    return kitSlots[0].id
  }, [kitSlots, activeKitSlot])

  const configureAppearance = useCallback(
    (nextBody: number | null, explicit: Record<string, number>) => {
      if (!kitCatalog) return
      const compatible: Record<string, number> = { ...explicit }
      for (const kit of kitCatalog.bodies) delete compatible[kit.part_type]
      let removed = false
      do {
        removed = false
        const bodyRow = kitCatalog.bodies.find((row) => (nextBody === null ? row.stock : row.id === nextBody))
        const eff: Record<string, number> = {
          ...kitCatalog.default_selection,
          ...compatible,
          ...(bodyRow?.choice_id != null ? { [bodyRow.part_type]: bodyRow.choice_id } : {}),
        }
        for (const slot of kitCatalog.slots) {
          const id = compatible[slot.part_type]
          if (
            id !== undefined &&
            !slot.options.some(
              (o) =>
                o.id === id &&
                o.available !== false &&
                Object.entries(o.requires).every(([k, reqId]) => eff[k] === reqId),
            )
          ) {
            delete compatible[slot.part_type]
            removed = true
          }
        }
      } while (removed)
      void handleUpdateAppearance({ car_body_id: nextBody, upgrades: compatible })
    },
    [kitCatalog, handleUpdateAppearance],
  )

  const handleSelectKitOption = useCallback(
    (slotId: string, optionKey: string) => {
      const slot = kitSlots.find((s) => s.id === slotId)
      if (!slot) return
      const opt = slot.options.find((o) => o.key === optionKey)
      if (!opt || opt.disabled) return
      setActiveKitSlot(slotId)
      const curBody = currentAppearance?.car_body_id ?? null
      const curUpgrades = { ...(currentAppearance?.upgrades ?? {}) }
      if (slot.kind === 'body') {
        configureAppearance(opt.valueId, curUpgrades)
      } else {
        if (opt.valueId === null) delete curUpgrades[slot.partType]
        else curUpgrades[slot.partType] = opt.valueId
        configureAppearance(curBody, curUpgrades)
      }
    },
    [kitSlots, currentAppearance, configureAppearance],
  )

  const handleKitHotspotClick = useCallback(
    (slotId: string) => {
      const slot = kitSlots.find((s) => s.id === slotId)
      if (!slot) return
      setActiveKitSlot(slotId)
      showroomRef.current?.focusCamera(slot.camera)
    },
    [kitSlots],
  )

  const handleKitHotspotCycle = useCallback(
    (slotId: string, dir: 1 | -1) => {
      const slot = kitSlots.find((s) => s.id === slotId)
      if (!slot) return
      const enabled = slot.options.filter((o) => !o.disabled)
      if (enabled.length <= 1) return
      const idx = Math.max(0, enabled.findIndex((o) => o.key === slot.selectedKey))
      const nextOpt = enabled[(idx + dir + enabled.length) % enabled.length]
      if (nextOpt) handleSelectKitOption(slotId, nextOpt.key)
    },
    [kitSlots, handleSelectKitOption],
  )

  const kitHotspots = useMemo<KitHotspotItem[]>(() => {
    if (studioMode !== 'kit' || !kitSlots.length) return []
    return kitSlots.map((slot) => ({
      id: slot.id,
      label: slot.label,
      valueLabel: slot.selectedLabel,
      modified: slot.modified,
      active: slot.id === effectiveActiveKitSlot,
      anchor: slot.anchor,
      sideAware: slot.sideAware,
      count: slot.options.filter((o) => !o.disabled).length,
      disabled: kitApplying || busy || saving,
    }))
  }, [studioMode, kitSlots, effectiveActiveKitSlot, kitApplying, busy, saving])

  // Lazily fetch a section's layers when user clicks a tab not yet loaded.
  // opts.keepCamera preserves the user's manually orbited 3D camera (used when clicking a decal on another face);
  // opts.pickPoint selects the clicked decal right after switching/loading that section.
  const selectSection = useCallback(
    async (
      sec: SectionId,
      opts?: { keepCamera?: boolean; pickPoint?: { x: number; y: number; ctrlKey?: boolean } },
    ) => {
      finishInteractiveGestureRef.current()
      setActiveGroupPathSync(null)
      const prevSec = activeSectionRef.current
      const prevKey = pathKey(selectedPathRef.current)
      skipNextCameraFocusRef.current = Boolean(opts?.keepCamera)
      setActiveSection(sec)
      setSelectedPath(null)
      setSelectedPaths([])
      if (!opts?.keepCamera) {
        showroomRef.current?.focusCamera(sec)
      }
      const st = sectionStatusRef.current[sec]
      if (!st || st.status === 'unloaded') {
        await fetchSectionLayers(sec, false)
      }
      if (liveSymmetryRef.current) {
        const mirrorSec = MIRROR_PAIRS[sec]
        if (mirrorSec && !isSectionLoadedRef(mirrorSec)) {
          const targetDocId = docRef.current?.id
          const capturedLoadSeq = loadSeqRef.current
          const mirrorOk = await fetchSectionLayers(mirrorSec, false)
          if (
            docRef.current?.id === targetDocId &&
            loadSeqRef.current === capturedLoadSeq &&
            liveSymmetryRef.current &&
            !mirrorOk &&
            sectionStatusRef.current[mirrorSec]?.status !== 'loading' &&
            !isSectionLoadedRef(mirrorSec)
          ) {
            clearAllLoadedSymIds()
            setLiveSymmetry(false)
            notify(`读取${SECTION_LABELS[mirrorSec]}失败，已自动关闭实时对称`)
          }
        }
      }
      if (opts?.pickPoint && activeSectionRef.current === sec) {
        const targetLayers = layersBySectionRef.current[sec] || EMPTY_LAYERS
        const picked = findLayerAtPoint(
          targetLayers,
          opts.pickPoint.x,
          opts.pickPoint.y,
          Boolean(opts.pickPoint.ctrlKey),
        )
        if (picked) {
          setSelectedPath(picked)
          setSelectedPaths([picked])
          const k = pathKey(picked)
          if (k && sec === prevSec && k === prevKey) {
            triggerSelectionFlash(k)
          }
        }
      }
    },
    [clearAllLoadedSymIds, fetchSectionLayers, isSectionLoadedRef, notify, setActiveGroupPathSync, triggerSelectionFlash],
  )

  // Perform actual insertion of any supported source (vinyl_library / editor_document / portrait_job / module_c / project_face / c_group)
  const executeInsertOnDoc = useCallback(
    async (targetDoc: LiveryDocument, req: InsertAssetRequest): Promise<boolean> => {
      if (kitApplyingRef.current) {
        notify('正在切换外观改件，请稍候再插入素材')
        return false
      }
      const targetDocId = targetDoc.id
      const capturedLoadSeq = loadSeqRef.current
      setBusy(true)
      try {
        const safeImportName = req.name ? req.name.trim().slice(0, 80) : undefined
        const res = await importSourceIntoSection(
          targetDocId,
          req.section,
          targetDoc.revision,
          req.source,
          safeImportName,
          ultraMode,
        )
        if (docRef.current?.id !== targetDocId || loadSeqRef.current !== capturedLoadSeq) return false
        const updated = mergeSectionWriteIntoDoc(targetDoc, res)
        docRef.current = updated
        setDoc(updated)
        let layers: Layer[] | null = null
        if (Array.isArray(res.layers)) {
          layers = res.layers
        } else {
          try {
            const secRes = await getLiverySection(updated.id, req.section)
            if (docRef.current?.id !== targetDocId || loadSeqRef.current !== capturedLoadSeq) return false
            layers = secRes.layers || []
          } catch (secErr) {
            if (docRef.current?.id !== targetDocId || loadSeqRef.current !== capturedLoadSeq) return false
            const errState: SectionLoadState = {
              status: 'error',
              error: secErr instanceof Error ? secErr.message : '读取插入后的图层失败',
            }
            sectionStatusRef.current = { ...sectionStatusRef.current, [req.section]: errState }
            setSectionStatus((prev) => ({ ...prev, [req.section]: errState }))
            notify(`已插入到 ${SECTION_LABELS[req.section]}，但回读图层失败，请点击「重试读取该面」`)
            return true
          }
        }
        if (layers !== null) {
          if (docRef.current?.id !== targetDocId || loadSeqRef.current !== capturedLoadSeq) return false
          const prevStack = undoRef.current[req.section] || []
          if (layersBySectionRef.current[req.section] !== undefined) {
            const prevSnap = [...(layersBySectionRef.current[req.section] || [])]
            recordSnapSelection(prevSnap)
            prevStack.push(prevSnap)
            if (prevStack.length > 40) prevStack.shift()
            undoRef.current[req.section] = prevStack
            redoRef.current[req.section] = []
            syncHistoryCounts(req.section)
          }
          layersBySectionRef.current = { ...layersBySectionRef.current, [req.section]: layers }
          setLayersBySection((prev) => ({ ...prev, [req.section]: layers! }))
          const oppAfterInsert = MIRROR_PAIRS[req.section]
          if (oppAfterInsert) clearAllLoadedSymIds([oppAfterInsert])
          sectionStatusRef.current = { ...sectionStatusRef.current, [req.section]: { status: 'loaded' } }
          setSectionStatus((prev) => ({ ...prev, [req.section]: { status: 'loaded' } }))
          setActiveSection(req.section)
          setStudioMode('decal')
          setActiveGroupPathSync(null)
          if (layers.length > 0) {
            const topPath: Path = [layers.length - 1]
            setSelectedPath(topPath)
            setSelectedPaths([topPath])
          }
          if (bakerRef.current) {
            try {
              await bakerRef.current.bakeSection(req.section, layers)
              if (docRef.current?.id !== targetDocId || loadSeqRef.current !== capturedLoadSeq) return true
              showroomRef.current?.refresh()
              setBakeVersion((v) => v + 1)
            } catch {}
          }
        }
        if (docRef.current?.id !== targetDocId || loadSeqRef.current !== capturedLoadSeq) return true
        showroomRef.current?.focusCamera(req.section)
        notify(`已将「${req.name || '贴图组'}」以子组形式贴到 ${SECTION_LABELS[req.section]}`)
        return true
      } catch (err) {
        if (docRef.current?.id === targetDocId && loadSeqRef.current === capturedLoadSeq) {
          notify(err instanceof Error ? err.message : '插入贴图到车身失败')
        }
        return false
      } finally {
        if (loadSeqRef.current === capturedLoadSeq) setBusy(false)
      }
    },
    [notify, setActiveGroupPathSync, syncHistoryCounts, ultraMode],
  )

  const handleInsertAsset = useCallback(
    async (req: InsertAssetRequest): Promise<boolean> => {
      if (!doc) return false
      if (kitApplyingRef.current) {
        notify('正在切换外观改件，请稍候再插入素材')
        return false
      }
      if (sectionStatusRef.current[req.section]?.status === 'error') {
        notify(`${SECTION_LABELS[req.section]}当前读取失败，请先点击「重试读取该面」再插入素材`)
        return false
      }
      const targetDocId = doc.id
      const capturedLoadSeq = loadSeqRef.current
      const saved = isDirtyRef.current && saveAllRef.current ? await saveAllRef.current() : doc
      if (!saved || docRef.current?.id !== targetDocId || loadSeqRef.current !== capturedLoadSeq) return false
      return executeInsertOnDoc(saved, req)
    },
    [doc, executeInsertOnDoc, notify],
  )

  const handleStampFavoriteSticker = useCallback(
    (item: FavoriteStickerItem) => {
      if (!doc || busy || saving) return
      void handleInsertAsset({
        source: favoriteStickerToImportSource(item),
        name: item.name || '常用贴图',
        section: activeSection,
      })
    },
    [doc, busy, saving, handleInsertAsset, activeSection],
  )

  const handleStampProjectAsset = useCallback(
    (asset: QuickProjectAsset) => {
      if (!doc || busy || saving) return
      void handleInsertAsset({
        source: asset.source,
        name: asset.title || '本车素材',
        section: activeSection,
      })
    },
    [doc, busy, saving, handleInsertAsset, activeSection],
  )

  const handleOpenTransplantModal = useCallback(async () => {
    if (!doc || busy || saving) return
    if (kitApplyingRef.current) {
      notify('正在切换外观改件，请稍候再移植涂装')
      return
    }
    finishInteractiveGestureRef.current()
    if (isDirtyRef.current && saveAllRef.current) {
      const saved = await saveAllRef.current()
      if (!saved) return
    }
    setVehMenuOpen(false)
    setTransplantOpen(true)
  }, [doc, busy, saving, notify])

  // Handle cross-page transfer events (from LiveryLibrary / MarkLibrary / Export / Editor)
  const handleTransfer = useCallback(
    async (payload: Pending3DTransfer) => {
      if (payload.kind === 'open_document' && payload.documentId) {
        await loadDocumentById(payload.documentId, {
          forceReload: payload.forceReload,
          expectedRevision: payload.expectedRevision,
          source: payload.source,
        })
      } else if (payload.kind === 'insert_vinyl' && payload.vinylSource) {
        if (!doc || loadedDocIdRef.current !== doc.id) {
          // Instead of failing dead-end or racing an in-flight doc load, queue the insert until doc/layout/baker are ready
          pendingInsertRef.current = payload
          setPendingInsert(payload)
          if (!doc) {
            notify(`已暂存「${payload.vinylName || '贴图组'}」，请先选择或新建一台要贴的整车涂装`)
          }
          return
        }
        const targetDocId = doc.id
        const capturedLoadSeq = loadSeqRef.current
        const saved = isDirtyRef.current && saveAllRef.current ? await saveAllRef.current() : doc
        if (!saved || docRef.current?.id !== targetDocId || loadSeqRef.current !== capturedLoadSeq) return
        const target = payload.targetSection || activeSection
        await executeInsertOnDoc(saved, {
          source: payload.vinylSource,
          name: payload.vinylName || '贴图组',
          section: target,
        })
      }
    },
    [doc, activeSection, executeInsertOnDoc, loadDocumentById, notify],
  )

  // Flush any pending external insert automatically once the document, layout, baker, and mutation locks are ready
  const pendingInsertFlushingRef = useRef(false)
  useEffect(() => {
    const src = pendingInsert?.vinylSource
    if (
      !doc?.id ||
      loadedDocId !== doc.id ||
      !src ||
      !baker ||
      !bakerRef.current ||
      !layout ||
      bakerLayoutRef.current !== layout ||
      busy ||
      saving ||
      kitApplying ||
      busyRef.current ||
      savingRef.current ||
      kitApplyingRef.current ||
      pendingInsertFlushingRef.current
    ) {
      return
    }
    const queued = pendingInsert
    pendingInsertFlushingRef.current = true
    pendingInsertRef.current = null
    setPendingInsert(null)
    const target = queued.targetSection || activeSection
    void handleInsertAsset({
      source: src,
      name: queued.vinylName || '贴图组',
      section: target,
    }).finally(() => {
      pendingInsertFlushingRef.current = false
    })
  }, [doc, loadedDocId, pendingInsert, baker, layout, activeSection, busy, saving, kitApplying, handleInsertAsset])

  useEffect(() => {
    const onEvt = (e: Event) => {
      // Consume the shared queue atomically so switching to active=true won't replay the same event twice
      const detail = consumeQueuedLivery3DTransfer() || (e as CustomEvent<Pending3DTransfer>).detail
      if (detail) void handleTransfer(detail)
    }
    window.addEventListener(LIVERY_TRANSFER_EVENT, onEvt)
    return () => window.removeEventListener(LIVERY_TRANSFER_EVENT, onEvt)
  }, [handleTransfer])

  const reconcileVerifySeqRef = useRef(0)

  const reconcileDraftList = useCallback(
    (list: LiveryDocument[], allowAutoLoad: boolean) => {
      setDocList(list)
      const cur = docRef.current
      if (cur && !list.some((d) => d.id === cur.id)) {
        // /livery-documents is paginated (default 60). Absence from page 1 does NOT prove deletion (P0-07).
        const verifySeq = ++reconcileVerifySeqRef.current
        const targetId = cur.id
        void getLiveryDocument(targetId, false)
          .then(() => {
            // Document still exists beyond page 1; preserve active editing state untouched.
          })
          .catch((err) => {
            if (reconcileVerifySeqRef.current !== verifySeq) return
            if (docRef.current?.id !== targetId) return
            const msg = err instanceof Error ? err.message : String(err ?? '')
            const definitelyMissing = /\b404\b|不存在|not found/i.test(msg)
            if (!definitelyMissing) return
            if (computeDirtyFromRefs() || savingRef.current) {
              notify('当前涂装草稿已在列表外被移除，因仍有未保存修改已为你保留当前画布，请及时另存或写入游戏')
              return
            }
            docRef.current = null
            loadedDocIdRef.current = ''
            docNameRef.current = ''
            paintDirtyRef.current = false
            dirtySectionsRef.current = new Set()
            isDirtyRef.current = false
            ;(window as Data).__FORMLOOM_LIVERY3D_DIRTY__ = false
            layersBySectionRef.current = {}
            sectionStatusRef.current = {}
            sectionEditSeqRef.current = {}
            paintEditSeqRef.current = 0
            nameEditSeqRef.current = 0
            setDoc(null)
            setLoadedDocId('')
            setDocName('')
            setPaintDirty(false)
            setDirtySections(new Set())
            setLayersBySection({})
            setSectionStatus({})
            setLayout(null)
            setSelectedPath(null)
            setSelectedPaths([])
            setActiveAdvHash(null)
            clearTransientGestureRefs()
            setLiveSymmetry(false)
            if (allowAutoLoad && list.length) {
              void loadDocumentById(list[0].id)
            }
          })
        return
      }
      if (allowAutoLoad && !cur && list.length) {
        void loadDocumentById(list[0].id)
      }
    },
    [computeDirtyFromRefs, loadDocumentById, notify],
  )

  // Reconcile draft list whenever Livery Library creates/deletes a draft externally
  useEffect(() => {
    const onRefresh = () => {
      void listLiveryDocuments()
        .then((res) => {
          reconcileDraftList(res.documents || [], false)
        })
        .catch(() => {})
    }
    window.addEventListener(LIVERY_LIBRARY_REFRESH_EVENT, onRefresh)
    return () => window.removeEventListener(LIVERY_LIBRARY_REFRESH_EVENT, onRefresh)
  }, [active, reconcileDraftList])

  // On entering page: consume any queued transfer, or keep clean welcome state (never silently load an unsaved previous car)
  useEffect(() => {
    if (!active) return
    const queued = consumeQueuedLivery3DTransfer()
    if (queued) {
      void handleTransfer(queued)
    }
    void listLiveryDocuments()
      .then((res) => {
        const list = res.documents || []
        reconcileDraftList(list, false)
      })
      .catch(() => {})
    void api<Data>('/vehicles/telemetry')
      .then((t) => {
        const ord = Number(t?.ordinal || 0)
        if (ord > 0) {
          const vname =
            t?.vehicle?.display_name ||
            t?.vehicle?.name ||
            t?.vehicle?.model ||
            `实驾车型 #${ord}`
          setUdpVehicle({ ordinal: ord, name: String(vname) })
        } else {
          setUdpVehicle(null)
        }
      })
      .catch(() => {})
  }, [active])

  // Load vehicle catalog once on enter or modal open so topbar always shows real car names instead of "#247"
  useEffect(() => {
    if ((!active && !newCarModalOpen) || catalogVehicles.length > 0) return
    void fetchVehiclesCatalog()
      .then((res) => {
        const list = Array.isArray(res) ? res : res.vehicles || res.items || []
        const nameMap: Record<number, string> = {}
        const mapped = list
          .map((v: Data) => {
            const ordinal = Number(v.ordinal || v.car_id || 0)
            const name = String(
              v.short_zh || v.full_name || v.short_en || v.display_name || v.name || v.media_name || `#${ordinal}`,
            )
            if (ordinal > 0) nameMap[ordinal] = name
            return { ordinal, name }
          })
          .filter((v) => v.ordinal > 0)
        setCatalogVehicles(mapped)
        setCatalogNameMap(nameMap)
        if (!newCarOrdinal && mapped.length) {
          const pref = project?.vehicle?.ordinal
          setNewCarOrdinal(pref && mapped.some((v) => v.ordinal === pref) ? pref : mapped[0].ordinal)
        }
      })
      .catch(() => {})
  }, [active, newCarModalOpen, catalogVehicles.length, newCarOrdinal, project?.vehicle?.ordinal])

  const resolveCarLabel = useCallback(
    (veh?: { ordinal?: number; display_name?: string | null } | null) => {
      if (!veh) return ''
      const dn = (veh.display_name || '').trim()
      if (dn && !/^#?\d+$/.test(dn) && !/^车型\s*#?\d+$/.test(dn)) return dn
      const ord = Number(veh.ordinal || 0)
      return (ord > 0 && catalogNameMap[ord]) || dn || `车型 #${ord}`
    },
    [catalogNameMap],
  )

  // Create a brand new 3D livery document on a specific vehicle (optionally importing current project 3D splits & deliveries!)
  const handleCreateDraftForCar = async (opts: {
    ordinal: number
    name?: string
    useProject?: boolean
  }) => {
    if (busyRef.current || savingRef.current || kitApplyingRef.current) return
    finishInteractiveGestureRef.current()
    if (docRef.current && isDirtyRef.current && saveAllRef.current) {
      const saved = await saveAllRef.current()
      if (!saved) return
    }
    if (busyRef.current || savingRef.current || kitApplyingRef.current) return
    setBusy(true)
    try {
      const projAppearance =
        opts.useProject && project?.vehicle?.appearance && typeof project.vehicle.appearance === 'object'
          ? (project.vehicle.appearance as Record<string, unknown>)
          : undefined
      const created = await createLiveryDocument({
        name: opts.name?.trim() || '新整车涂装',
        ...(opts.useProject && project?.id
          ? { project_id: project.id, import_project_deliveries: newCarImportProject }
          : {}),
        vehicle: {
          ordinal: opts.ordinal,
          kit: 'stock',
          ...(projAppearance ? { appearance: projAppearance } : {}),
        },
        allow_ultra_layers: ultraMode,
      })
      const switched = await loadDocumentById(created.id)
      const listRes = await listLiveryDocuments().catch(() => ({ documents: [] }))
      setDocList(listRes.documents || [])
      dispatchLiveryLibraryRefresh()
      if (switched) {
        setNewCarModalOpen(false)
        setVehMenuOpen(false)
        notify(`已为所选车型新建整车涂装「${created.name}」`)
      } else {
        notify(`已创建草稿「${created.name}」，但未能自动切换，请从草稿列表手动打开`)
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : '新建整车涂装失败')
    } finally {
      setBusy(false)
    }
  }

  // Sync the active 3D car (including appearance options) back to 「选车排雷」 so player can immediately run portrait generation / hazard check for it!
  const handleSyncCarToGarage = async () => {
    if (!doc?.vehicle?.ordinal) return
    if (!pageAvailable('01', settings)) {
      notify('请先在设置中启用「选车排雷」模块')
      return
    }
    setVehMenuOpen(false)
    try {
      const choice: Data = {
        ordinal: doc.vehicle.ordinal,
        source: 'manual',
        kit: doc.vehicle.kit || 'stock',
        ...(doc.vehicle.appearance ? { appearance: doc.vehicle.appearance } : {}),
      }
      if (project?.id) {
        await mutateProject('/projects/' + project.id + '/vehicle', choice)
      } else {
        await createProject({ ...choice, name: doc.vehicle.display_name || doc.name })
      }
      setDismissedProjectOrdinal(doc.vehicle.ordinal)
      notify(`已将「${resolveCarLabel(doc.vehicle)}」同步到选车，可直接去跑立绘`)
      go('01')
    } catch (err) {
      notify(err instanceof Error ? err.message : '同步车型到选车失败')
    }
  }

  // Mutate active section layers with undo stack & live bake (guarded against unloaded/failed sections)
  const commitSectionLayers = useCallback(
    (next: Layer[], recordUndo = true, skipActiveRebake = false) => {
      const curDocId = docRef.current?.id
      if (!curDocId || !isSectionLoadedRef(activeSection)) return
      if (interactiveRafRef.current) {
        cancelAnimationFrame(interactiveRafRef.current)
        interactiveRafRef.current = 0
      }
      pendingInteractiveRef.current = null
      symCapWarnedGestureRef.current = false
      setLiveInspectorLayer(null)
      const prevLiveLayers = layersBySectionRef.current[activeSection] || []
      const hasMatchingGestureBase =
        gestureBaseRef.current?.docId === curDocId && gestureBaseRef.current.section === activeSection
      const baseBeforeGesture = hasMatchingGestureBase ? gestureBaseRef.current!.layers : prevLiveLayers
      let finalActive = next
      let pushedUndoSnap: Layer[] | null = null
      if (recordUndo) {
        const stack = undoRef.current[activeSection] || []
        if (hasMatchingGestureBase) {
          pushedUndoSnap = gestureBaseRef.current!.layers
          recordSnapSelection(pushedUndoSnap)
          stack.push(pushedUndoSnap)
          gestureBaseRef.current = null
          bakerRef.current?.endInteractiveDrag(activeSection)
        } else {
          pushedUndoSnap = [...prevLiveLayers]
          recordSnapSelection(pushedUndoSnap)
          stack.push(pushedUndoSnap)
        }
        if (stack.length > 40) stack.shift()
        undoRef.current[activeSection] = stack
        redoRef.current[activeSection] = []
        syncHistoryCounts(activeSection)
        lastUndoSnapRef.current = pushedUndoSnap
      } else {
        gestureBaseRef.current = null
        gestureMirrorBaseRef.current = null
        bakerRef.current?.endInteractiveDrag(activeSection)
      }

      // Live Symmetry real-time mirror delta sync: ONLY mirrors nodes added/modified/deleted in THIS commit,
      // never clobbers untouched or locked opposite-side layers, enforces opposite-side layer cap, and syncs paired Z-order.
      let mirrorCommit: { sec: SectionId; layers: Layer[] } | null = null
      const mirrorSec = recordUndo && liveSymmetryRef.current ? MIRROR_PAIRS[activeSection] : undefined
      if (mirrorSec && isSectionLoadedRef(mirrorSec)) {
        const hasMatchingMirrorBase =
          gestureMirrorBaseRef.current?.docId === curDocId && gestureMirrorBaseRef.current.section === mirrorSec
        const baseMirrorLayers = hasMatchingMirrorBase
          ? gestureMirrorBaseRef.current!.layers
          : layersBySectionRef.current[mirrorSec] || []
        if (hasMatchingMirrorBase) {
          bakerRef.current?.endInteractiveDrag(mirrorSec)
        }

        const baseBySym = new Map<string, { node: Layer; fp: string }>()
        const baseRefSet = new Set<Layer>(baseBeforeGesture)
        const nextRefSet = new Set<Layer>(next)
        for (const n of baseBeforeGesture) {
          const sid = getSymId(n)
          if (sid) baseBySym.set(sid, { node: n, fp: layerContentFingerprint(n) })
        }

        let baseUnpairedPool: Map<string, number> | null = null
        const getBaseUnpairedPool = () => {
          if (baseUnpairedPool) return baseUnpairedPool
          baseUnpairedPool = new Map<string, number>()
          for (const prevNode of baseBeforeGesture) {
            if (getSymId(prevNode) || nextRefSet.has(prevNode)) continue
            const fp = layerContentFingerprint(prevNode)
            baseUnpairedPool.set(fp, (baseUnpairedPool.get(fp) ?? 0) + 1)
          }
          return baseUnpairedPool
        }

        const seenSym = new Set<string>()
        const touchedSyms = new Set<string>()
        const newlyCreatedSyms = new Set<string>()
        const taggedActive = next.map((node) => {
          const existing = getSymId(node)
          if (existing) {
            if (seenSym.has(existing)) {
              const fresh = genSymId()
              seenSym.add(fresh)
              touchedSyms.add(fresh)
              newlyCreatedSyms.add(fresh)
              return { ...node, __symId: fresh }
            }
            seenSym.add(existing)
            const prevEntry = baseBySym.get(existing)
            if (!prevEntry) {
              // Created during interactive drag (tagged by flushInteractiveFrame)
              touchedSyms.add(existing)
              newlyCreatedSyms.add(existing)
            } else if (layerContentFingerprint(node) !== prevEntry.fp) {
              touchedSyms.add(existing)
            }
            return node
          }
          if (baseRefSet.has(node)) {
            return node
          }
          const pool = getBaseUnpairedPool()
          const fp = layerContentFingerprint(node)
          const avail = pool.get(fp) ?? 0
          if (avail > 0) {
            pool.set(fp, avail - 1)
            return node
          }
          const fresh = genSymId()
          seenSym.add(fresh)
          touchedSyms.add(fresh)
          newlyCreatedSyms.add(fresh)
          return { ...node, __symId: fresh }
        })
        finalActive = [...taggedActive]

        const activeSymIndex = new Map<string, number>()
        for (let i = 0; i < finalActive.length; i += 1) {
          const sid = getSymId(finalActive[i])
          if (sid) activeSymIndex.set(sid, i)
        }
        const removedSyms = new Set<string>()
        for (const sid of baseBySym.keys()) {
          if (!activeSymIndex.has(sid)) removedSyms.add(sid)
        }

        const nextMirror: Layer[] = []
        const deltaOps: PairedLayerOp[] = []
        const handledSyms = new Set<string>()
        const offsetXy = getMirrorOffsetXy(activeSection)
        const mirrorCap = effectiveLimitOf(mirrorSec)
        let mirrorLeafCount = countLayers(baseMirrorLayers)
        let mirrorChanged = false
        let capExceeded = false

        for (let i = 0; i < baseMirrorLayers.length; i += 1) {
          const mNode = baseMirrorLayers[i]
          const sid = getSymId(mNode)

          if (sid && removedSyms.has(sid)) {
            if (mNode.locked) {
              const { __symId: _drop, ...unlockedCopy } = mNode as Layer & { __symId?: unknown }
              nextMirror.push(unlockedCopy)
              mirrorChanged = true
            } else {
              mirrorLeafCount -= countLayers([mNode])
              deltaOps.push({
                uid: sid,
                prevNode: mNode,
                nextNode: null,
                prevIndex: i,
              })
              mirrorChanged = true
            }
            continue
          }

          if (sid && touchedSyms.has(sid) && activeSymIndex.has(sid)) {
            const srcIdx = activeSymIndex.get(sid)!
            const srcNode = finalActive[srcIdx]
            handledSyms.add(sid)
            if (mNode.locked) {
              // Skip overwriting locked opposite-side twin and sever pairing on both sides
              const { __symId: _dm, ...cleanMirror } = mNode as Layer & { __symId?: unknown }
              const { __symId: _ds, ...cleanSrc } = srcNode as Layer & { __symId?: unknown }
              nextMirror.push(cleanMirror)
              finalActive[srcIdx] = cleanSrc
              activeSymIndex.delete(sid)
              mirrorChanged = true
              continue
            }
            const oldLeaves = countLayers([mNode])
            const newLeaves = countLayers([srcNode])
            if (mirrorLeafCount - oldLeaves + newLeaves > mirrorCap) {
              capExceeded = true
              nextMirror.push(mNode)
              continue
            }
            const mirrored: Layer = {
              ...mirrorLayerNode(srcNode, keepMirrorOrientationRef.current, offsetXy),
              __symId: sid,
              __txId: sid,
            }
            nextMirror.push(mirrored)
            mirrorLeafCount = mirrorLeafCount - oldLeaves + newLeaves
            deltaOps.push({
              uid: sid,
              prevNode: mNode,
              nextNode: mirrored,
              prevIndex: i,
              nextIndex: nextMirror.length - 1,
            })
            mirrorChanged = true
            continue
          }

          nextMirror.push(mNode)
        }

        // Create twins for newly added/modified layers that do not yet exist on mirrorSec
        for (const sid of touchedSyms) {
          if (handledSyms.has(sid)) continue
          const srcIdx = activeSymIndex.get(sid)
          if (srcIdx === undefined) continue
          const srcNode = finalActive[srcIdx]
          const addLeaves = countLayers([srcNode])
          if (mirrorLeafCount + addLeaves > mirrorCap) {
            capExceeded = true
            if (newlyCreatedSyms.has(sid)) {
              const { __symId: _ds, ...cleanSrc } = srcNode as Layer & { __symId?: unknown }
              finalActive[srcIdx] = cleanSrc
              activeSymIndex.delete(sid)
            }
            continue
          }
          const mirrored: Layer = {
            ...mirrorLayerNode(srcNode, keepMirrorOrientationRef.current, offsetXy),
            __symId: sid,
            __txId: sid,
          }
          const nextIdx = nextMirror.length
          nextMirror.push(mirrored)
          mirrorLeafCount += addLeaves
          deltaOps.push({
            uid: sid,
            prevNode: null,
            nextNode: mirrored,
            nextIndex: nextIdx,
          })
          mirrorChanged = true
        }

        // Sync relative Z-order among paired layers while keeping all independent unpaired layers at their own relative slots
        let deltaPrevOrder: string[] | undefined
        let deltaNextOrder: string[] | undefined
        const srcPairedOrder = finalActive.map((n) => getSymId(n)).filter((id): id is string => Boolean(id))
        if (srcPairedOrder.length > 1) {
          const srcPairedSet = new Set(srcPairedOrder)
          const mirrorPairedSlots: number[] = []
          const mirrorCurOrder: string[] = []
          const mirrorNodeBySid = new Map<string, Layer>()
          for (let i = 0; i < nextMirror.length; i += 1) {
            const sid = getSymId(nextMirror[i])
            if (sid && srcPairedSet.has(sid)) {
              mirrorPairedSlots.push(i)
              mirrorCurOrder.push(sid)
              mirrorNodeBySid.set(sid, nextMirror[i])
            }
          }
          const desiredOrder = srcPairedOrder.filter((sid) => mirrorNodeBySid.has(sid))
          if (
            desiredOrder.length > 1 &&
            desiredOrder.length === mirrorPairedSlots.length &&
            desiredOrder.some((sid, idx) => sid !== mirrorCurOrder[idx])
          ) {
            for (let i = 0; i < mirrorPairedSlots.length; i += 1) {
              nextMirror[mirrorPairedSlots[i]] = mirrorNodeBySid.get(desiredOrder[i])!
            }
            deltaPrevOrder = mirrorCurOrder
            deltaNextOrder = desiredOrder
            mirrorChanged = true
          }
        }

        if (capExceeded) {
          notify(`${SECTION_LABELS[mirrorSec]}已达 ${mirrorCap} 层上限，部分对称图层未同步`)
        }

        if (mirrorChanged) {
          for (let idx = 0; idx < nextMirror.length; idx += 1) {
            if (nextMirror[idx].z !== idx) nextMirror[idx] = { ...nextMirror[idx], z: idx }
          }
          mirrorCommit = { sec: mirrorSec, layers: nextMirror }
          if (pushedUndoSnap && (deltaOps.length > 0 || deltaPrevOrder)) {
            const existingPaired = pairedUndoRef.current.get(pushedUndoSnap) || []
            existingPaired.push({
              docId: curDocId,
              section: mirrorSec,
              ops: deltaOps,
              prevOrder: deltaPrevOrder,
              nextOrder: deltaNextOrder,
            })
            pairedUndoRef.current.set(pushedUndoSnap, existingPaired)
          }
        }
      }
      gestureMirrorBaseRef.current = null

      layersBySectionRef.current = mirrorCommit
        ? { ...layersBySectionRef.current, [activeSection]: finalActive, [mirrorCommit.sec]: mirrorCommit.layers }
        : { ...layersBySectionRef.current, [activeSection]: finalActive }
      setLayersBySection((prev) =>
        mirrorCommit
          ? { ...prev, [activeSection]: finalActive, [mirrorCommit.sec]: mirrorCommit.layers }
          : { ...prev, [activeSection]: finalActive },
      )
      setPaletteEpoch((v) => v + 1)
      markSectionDirty(activeSection)
      if (mirrorCommit) markSectionDirty(mirrorCommit.sec)
      if (bakerRef.current) {
        const tasks: Array<Promise<unknown>> = []
        if (!skipActiveRebake) {
          tasks.push(bakerRef.current.bakeSection(activeSection, finalActive))
        }
        if (mirrorCommit) tasks.push(bakerRef.current.bakeSection(mirrorCommit.sec, mirrorCommit.layers))
        if (tasks.length) {
          void Promise.all(tasks)
            .then(() => {
              showroomRef.current?.refresh()
              setBakeVersion((v) => v + 1)
            })
            .catch(() => {})
        } else {
          showroomRef.current?.refresh()
          setBakeVersion((v) => v + 1)
        }
      }
    },
    [activeSection, effectiveLimitOf, getMirrorOffsetXy, isSectionLoadedRef, markSectionDirty, notify, syncHistoryCounts],
  )

  const finishInteractiveGesture = useCallback(() => {
    const pending = pendingInteractiveRef.current
    if (interactiveRafRef.current) {
      cancelAnimationFrame(interactiveRafRef.current)
      interactiveRafRef.current = 0
    }
    pendingInteractiveRef.current = null
    symCapWarnedGestureRef.current = false
    gizmoMultiDragOriginsRef.current = null
    const curDocId = docRef.current?.id
    if (!curDocId || !isSectionLoadedRef(activeSection)) {
      gestureBaseRef.current = null
      gestureMirrorBaseRef.current = null
      return
    }
    const hasPendingForActive = Boolean(pending?.docId === curDocId && pending.section === activeSection)
    const finalLayers = hasPendingForActive
      ? pending!.layers
      : layersBySectionRef.current[activeSection] || []
    if (gestureBaseRef.current?.docId === curDocId && gestureBaseRef.current.section === activeSection) {
      if (hasPendingForActive && bakerRef.current) {
        bakerRef.current.bakeSectionInteractive(activeSection, pending!.layers, pending!.movingPaths)
      }
      // Active section is already baked to pixel-perfect 4K via dirty-rect interactive pass;
      // endInteractiveDrag flushes paintCanvas & restores trilinear mipmaps without redundant full re-bake!
      commitSectionLayers(finalLayers, true, true)
    } else {
      gestureBaseRef.current = null
      gestureMirrorBaseRef.current = null
      bakerRef.current?.endInteractiveDrag(activeSection)
      showroomRef.current?.refresh()
    }
  }, [activeSection, commitSectionLayers, isSectionLoadedRef])
  finishInteractiveGestureRef.current = finishInteractiveGesture

  const restorePairedUndoEntries = useCallback(
    (sourceSnap: Layer[], reverseSnap: Layer[]) => {
      const curDocId = docRef.current?.id
      if (!curDocId) return
      const paired = pairedUndoRef.current.get(sourceSnap)
      if (!paired?.length) return
      const reverseDeltas: PairedSectionDelta[] = []
      const nextMap: Partial<Record<SectionId, Layer[]>> = {}
      const bakeJobs: Array<Promise<unknown>> = []
      for (const delta of paired) {
        if (delta.docId !== curDocId) continue
        if (!isSectionLoadedRef(delta.section)) continue
        const curTarget = nextMap[delta.section] ?? layersBySectionRef.current[delta.section] ?? []
        const applied = applyPairedSectionDeltaUndo(curTarget, delta)
        if (!applied.changed) continue
        reverseDeltas.push(applied.inverse)
        nextMap[delta.section] = applied.next
        layersBySectionRef.current = { ...layersBySectionRef.current, [delta.section]: applied.next }
        markSectionDirty(delta.section)
        if (bakerRef.current) {
          bakeJobs.push(bakerRef.current.bakeSection(delta.section, applied.next))
        }
      }
      if (reverseDeltas.length > 0) {
        pairedUndoRef.current.set(reverseSnap, reverseDeltas)
        setLayersBySection((prev) => ({ ...prev, ...nextMap }))
        if (bakeJobs.length > 0) {
          void Promise.all(bakeJobs)
            .then(() => {
              showroomRef.current?.refresh()
              setBakeVersion((v) => v + 1)
            })
            .catch(() => {})
        }
      }
    },
    [isSectionLoadedRef, markSectionDirty],
  )

  const handleUndo = useCallback(() => {
    if (!guardSectionWritable(activeSection)) return
    finishInteractiveGestureRef.current()
    const stack = undoRef.current[activeSection]
    if (!stack?.length) return
    const prevLayers = stack.pop()!
    const redoSnap = [...(layersBySectionRef.current[activeSection] || [])]
    recordSnapSelection(redoSnap)
    const redo = redoRef.current[activeSection] || []
    redo.push(redoSnap)
    redoRef.current[activeSection] = redo
    syncHistoryCounts(activeSection)
    restorePairedUndoEntries(prevLayers, redoSnap)
    setActiveGroupPathSync(null)
    commitSectionLayers(prevLayers, false)
    restoreSnapSelection(prevLayers)
  }, [
    activeSection,
    commitSectionLayers,
    guardSectionWritable,
    recordSnapSelection,
    restorePairedUndoEntries,
    restoreSnapSelection,
    setActiveGroupPathSync,
    syncHistoryCounts,
  ])

  const handleRedo = useCallback(() => {
    if (!guardSectionWritable(activeSection)) return
    finishInteractiveGestureRef.current()
    const stack = redoRef.current[activeSection]
    if (!stack?.length) return
    const nextLayers = stack.pop()!
    const undoSnap = [...(layersBySectionRef.current[activeSection] || [])]
    recordSnapSelection(undoSnap)
    const undo = undoRef.current[activeSection] || []
    undo.push(undoSnap)
    undoRef.current[activeSection] = undo
    syncHistoryCounts(activeSection)
    restorePairedUndoEntries(nextLayers, undoSnap)
    setActiveGroupPathSync(null)
    commitSectionLayers(nextLayers, false)
    restoreSnapSelection(nextLayers)
  }, [
    activeSection,
    commitSectionLayers,
    guardSectionWritable,
    recordSnapSelection,
    restorePairedUndoEntries,
    restoreSnapSelection,
    setActiveGroupPathSync,
    syncHistoryCounts,
  ])

  // Project 5-color extracted palette from 抠图配色 (paint / primary / secondary / accent / text)
  const projectRoleMap = useMemo<
    Partial<Record<'paint' | 'primary' | 'secondary' | 'accent' | 'text', string>>
  >(() => {
    const colors = (project?.palette as { colors?: Record<string, { hex?: string }> } | undefined)?.colors
    if (!colors) return {}
    const out: Partial<Record<'paint' | 'primary' | 'secondary' | 'accent' | 'text', string>> = {}
    for (const role of Object.keys(PALETTE_ROLE_LABELS) as Array<
      'paint' | 'primary' | 'secondary' | 'accent' | 'text'
    >) {
      const hex = colors[role]?.hex
      if (typeof hex === 'string' && /^#[0-9a-fA-F]{6}$/.test(hex)) {
        out[role] = hex.toUpperCase()
      }
    }
    return out
  }, [project?.palette])

  const hasProjectPalette = Object.keys(projectRoleMap).length > 0

  // Weighted live decal color distribution across the car (recomputed only on commits/loads, frozen during 60Hz scrubs)
  const carColorWeights = useMemo(
    () => collectCarDecalColorWeights(layersBySectionRef.current),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [paletteEpoch, doc?.id],
  )

  const projectSemanticPalette = useMemo<SemanticPalette | null>(() => {
    if (!hasProjectPalette) return null
    return buildSemanticPaletteFromSwatches({
      source: 'project',
      sourceLabel: '工程语义色卡',
      projectRoles: projectRoleMap,
      extraSwatches: carColorWeights.slice(0, 6),
    })
  }, [hasProjectPalette, projectRoleMap, carColorWeights])

  const carSemanticPalette = useMemo<SemanticPalette | null>(() => {
    if (!carColorWeights.length) return null
    return buildSemanticPaletteFromSwatches({
      source: 'car',
      sourceLabel: '本车智能提色',
      extraSwatches: carColorWeights.slice(0, 14),
    })
  }, [carColorWeights])

  const semanticPalette = useMemo<SemanticPalette | null>(() => {
    if (paletteSourcePref === 'image' && imagePalette) return imagePalette
    if (paletteSourcePref === 'project' && projectSemanticPalette) return projectSemanticPalette
    if (paletteSourcePref === 'car' && carSemanticPalette) return carSemanticPalette
    return imagePalette || projectSemanticPalette || carSemanticPalette
  }, [paletteSourcePref, imagePalette, projectSemanticPalette, carSemanticPalette])

  // Auto-seed brushColor from active semantic palette until the user picks a custom color
  useEffect(() => {
    if (brushColorManualRef.current || !semanticPalette) return
    const nextHex = semanticPalette.roles.popAccent.hex || semanticPalette.roles.heroPrimary.hex
    if (nextHex) setBrushColor(nextHex.toUpperCase())
  }, [semanticPalette])

  // Free-positioning & soft edge-snap hotbar helpers (1:1 parity with Editor.tsx)
  const computeHotbarLanding = (
    fx: number,
    fy: number,
    orient: 'v' | 'h',
    shortSide: number,
    longSide: number,
    wrapW: number,
    wrapH: number,
  ): HotbarLanding => {
    const w = orient === 'h' ? longSide : shortSide
    const h = orient === 'h' ? shortSide : longSide
    const minX = 12
    const minY = 52
    const maxX = Math.max(minX, wrapW - w - 12)
    const maxY = Math.max(minY, wrapH - h - 62)
    const cx = clampNum(fx, minX, maxX)
    const cy = clampNum(fy, minY, maxY)
    const snapDist = 38
    let landX = cx
    let landY = cy
    let snapped = false
    if (orient === 'v') {
      if (cx - minX <= snapDist) {
        landX = minX
        snapped = true
      } else if (maxX - cx <= snapDist) {
        landX = maxX
        snapped = true
      }
    } else {
      if (cy - minY <= snapDist) {
        landY = minY
        snapped = true
      } else if (maxY - cy <= snapDist) {
        landY = maxY
        snapped = true
      }
    }
    const availW = Math.max(1, maxX - minX)
    const availH = Math.max(1, maxY - minY)
    const nx = clampNum((landX - minX) / availW, 0, 1)
    const ny = clampNum((landY - minY) / availH, 0, 1)
    return { x: landX, y: landY, w, h, nx, ny, orient, snapped }
  }

  const commitHotbarPos = (next: { x: number; y: number; orient: 'v' | 'h' }) => {
    const clean = { x: clampNum(next.x, 0, 1), y: clampNum(next.y, 0, 1), orient: next.orient }
    setHotbarPos(clean)
    try {
      localStorage.setItem('livery3d.hotbarPos', JSON.stringify(clean))
      localStorage.setItem('livery3d.hotbarOrient', clean.orient)
    } catch {}
  }

  const activeHotbarOrient: 'v' | 'h' = hotbarFloat?.orient ?? hotbarPos.orient
  const hotbarFloating = Boolean(hotbarFloat)

  useLayoutEffect(() => {
    if (!hotbarFlipFromRef.current || !hotbarElRef.current) return
    const from = hotbarFlipFromRef.current
    hotbarFlipFromRef.current = null
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const el = hotbarElRef.current
    const to = el.getBoundingClientRect()
    const dx = from.rect.left + from.rect.width / 2 - (to.left + to.width / 2)
    const dy = from.rect.top + from.rect.height / 2 - (to.top + to.height / 2)
    const turned = from.orient !== activeHotbarOrient
    if (!turned && Math.hypot(dx, dy) < 1) return
    el.getAnimations().forEach((a) => a.cancel())
    if (turned) {
      const startDeg = activeHotbarOrient === 'h' ? 90 : -90
      el.animate(
        [
          { translate: `${dx}px ${dy}px`, rotate: `${startDeg}deg` },
          { translate: '0px 0px', rotate: '0deg' },
        ],
        { duration: 280, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
      )
      el.querySelectorAll<HTMLElement>('.fl-ed3d-hotbar-btn').forEach((btn) => {
        btn.getAnimations().forEach((a) => a.cancel())
        btn.animate(
          [{ rotate: `${-startDeg}deg` }, { rotate: '0deg' }],
          { duration: 280, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
        )
      })
    } else {
      el.animate(
        [{ translate: `${dx}px ${dy}px` }, { translate: '0px 0px' }],
        { duration: 240, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
      )
    }
  }, [activeHotbarOrient, hotbarPos, hotbarFloating])

  const pinnedHotbarIds = useMemo(() => {
    const list = shapePins.filter((n) => typeof n === 'number' && n > 0).slice(0, 9)
    return list.length ? list : QUICK_SHAPES.map((s) => s.id)
  }, [shapePins])

  const smartRecipes = useMemo<SmartPaintRecipe[]>(
    () => (semanticPalette ? generateSmartPaintRecipes(semanticPalette) : []),
    [semanticPalette],
  )

  const meltDiagnosis = useMemo(
    () => diagnoseMeltRisk(paint.body.hex, carColorWeights),
    [paint.body.hex, carColorWeights],
  )

  // Client-side 10-color OKLab semantic extraction from character art (downweights skin/lineart & captures small vivid eyes/accents)
  const handleExtractImagePalette = (file: File | undefined) => {
    if (!file) return
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => {
      URL.revokeObjectURL(url)
      const extracted = extractSemanticPaletteFromImage(img, 10)
      setImagePalette(extracted)
      setPaletteSourcePref('image')
      notify(`已提取 ${extracted.extended.length} 色痛车语义色谱（主色 ${extracted.roles.heroPrimary.hex} · 点睛 ${extracted.roles.popAccent.hex}）`)
    }
    img.onerror = () => {
      URL.revokeObjectURL(url)
      notify('图片读取失败')
    }
    img.src = url
  }

  // Layer tree organization actions (multi-select Group / Ungroup / Rename / Nudge / Delete / Smart Recolor)
  const handleSelectTree = useCallback(
    (primary: Path | null, multi: Path[]) => {
      finishInteractiveGestureRef.current()
      const curGroup = activeGroupPathRef.current
      if (curGroup) {
        const insideGroup =
          primary !== null && (pathsEqual(primary, curGroup) || isAncestorPath(curGroup, primary))
        if (!insideGroup) {
          setActiveGroupPathSync(null)
        }
      }
      const prevKey = pathKey(selectedPathRef.current)
      setSelectedPath(primary)
      setSelectedPaths(multi)
      if (primary) {
        const k = pathKey(primary)
        if (k && k === prevKey) {
          triggerSelectionFlash(k)
        }
      }
    },
    [setActiveGroupPathSync, triggerSelectionFlash],
  )

  const handleGroupPaths = useCallback(
    (paths: Path[]) => {
      if (!guardSectionWritable(activeSection)) return
      finishInteractiveGestureRef.current()
      const liveLayers = layersBySectionRef.current[activeSection] || EMPTY_LAYERS
      if (paths.some((p) => lockedPath(liveLayers, p))) {
        notify('所选图层或所在图层组已锁定，请先解锁后再编组')
        return
      }
      const wrapped = runWithActiveGroupRemap(liveLayers, () => {
        const res = groupSiblingPaths(liveLayers, paths)
        return res ? { next: res.next, result: res } : null
      })
      if (!wrapped) {
        notify('请选中同一层级下的图层再编组')
        return
      }
      const res = wrapped.result
      commitSectionLayers(res.next, true)
      setSelectedPath(res.groupPath)
      setSelectedPaths([res.groupPath])
      notify(`已编为图层组（含 ${paths.length} 项），可双击组名重命名`)
    },
    [activeSection, commitSectionLayers, guardSectionWritable, notify, runWithActiveGroupRemap],
  )

  const handleUngroupPath = useCallback(
    (path: Path) => {
      if (!guardSectionWritable(activeSection)) return
      finishInteractiveGestureRef.current()
      const liveLayers = layersBySectionRef.current[activeSection] || EMPTY_LAYERS
      if (lockedPath(liveLayers, path)) {
        notify('该图层组已锁定，请先解锁后再解散')
        return
      }
      const curGroup = activeGroupPathRef.current
      const ungroupingSelf = Boolean(curGroup && pathsEqual(curGroup, path))
      const wrapped = runWithActiveGroupRemap(liveLayers, () => {
        const res = ungroupAtPath(liveLayers, path)
        return res ? { next: res.next, result: res } : null
      })
      if (!wrapped) return
      const res = wrapped.result
      if (ungroupingSelf) {
        setActiveGroupPathSync(path.length > 1 ? path.slice(0, -1) : null)
      }
      commitSectionLayers(res.next, true)
      setSelectedPath(res.childPaths[res.childPaths.length - 1] || null)
      setSelectedPaths(res.childPaths)
      notify(`已解散图层组并无损保留 ${res.childPaths.length} 项坐标`)
    },
    [activeSection, commitSectionLayers, guardSectionWritable, notify, runWithActiveGroupRemap, setActiveGroupPathSync],
  )

  const handleRenamePath = useCallback(
    (path: Path, name: string) => {
      if (!guardSectionWritable(activeSection)) return
      const safeName = name.trim().slice(0, 80)
      if (!safeName) return
      finishInteractiveGestureRef.current()
      const liveLayers = layersBySectionRef.current[activeSection] || EMPTY_LAYERS
      const next = updateLayerAtPath(liveLayers, path, (l) => ({ ...l, name: safeName }))
      commitSectionLayers(next, true)
    },
    [activeSection, commitSectionLayers, guardSectionWritable],
  )

  const handleToggleHiddenPath = useCallback(
    (path: Path) => {
      if (!guardSectionWritable(activeSection)) return
      finishInteractiveGestureRef.current()
      const liveLayers = layersBySectionRef.current[activeSection] || EMPTY_LAYERS
      const next = updateLayerAtPath(liveLayers, path, (l) => ({ ...l, hidden: !l.hidden }))
      commitSectionLayers(next, true)
    },
    [activeSection, commitSectionLayers, guardSectionWritable],
  )

  const handleDeletePaths = useCallback(
    (paths: Path[]) => {
      if (!paths.length || !guardSectionWritable(activeSection)) return
      finishInteractiveGestureRef.current()
      const liveLayers = layersBySectionRef.current[activeSection] || EMPTY_LAYERS
      const unlocked = paths.filter((p) => !lockedPath(liveLayers, p))
      if (!unlocked.length) {
        notify('该图层已锁定，请先解锁后再编辑')
        return
      }
      const deletedNodes = pruneTopPaths(unlocked)
        .map((p) => lookup(liveLayers, p))
        .filter((n): n is Layer => Boolean(n))
      const deletedLeaves = countLayers(deletedNodes)
      const wrapped = runWithActiveGroupRemap(liveLayers, () => ({
        next: removeLayerPaths(liveLayers, unlocked),
        result: true,
      }))
      if (!wrapped) return
      commitSectionLayers(wrapped.next, true)
      setSelectedPath(null)
      setSelectedPaths([])
      if (deletedLeaves >= 50) {
        notify(`已删除 ${deletedLeaves} 层（可 Ctrl+Z 撤销）`)
      }
    },
    [activeSection, commitSectionLayers, guardSectionWritable, notify, runWithActiveGroupRemap],
  )

  const cloneNodeBakedAtRoot = useCallback((layers: Layer[], p: Path): Layer | null => {
    const node = lookup(layers, p)
    if (!node) return null
    const cloned = cloneTreePreservingSprites([node], [], new Set())[0]
    if (p.length > 1) {
      const worldPose = parentMatrix(layers, p).multiply(localMatrix(cloned))
      applyProjectedMatrix(cloned, worldPose)
    }
    return cloned
  }, [])

  const handleCopyPaths = useCallback(
    (paths: Path[]) => {
      const targets = pruneTopPaths(paths).sort(comparePathsAsc)
      if (!targets.length) return
      finishInteractiveGestureRef.current()
      const liveLayers = layersBySectionRef.current[activeSection] || EMPTY_LAYERS
      const copied = stripTransientLayerFields(
        targets
          .map((p) => cloneNodeBakedAtRoot(liveLayers, p))
          .filter((n): n is Layer => Boolean(n)),
      )
      if (copied.length) {
        clipboardRef.current = copied
        notify(`已复制 ${copied.length} 项图层到剪贴板（切面后可 Ctrl+V 粘贴）`)
      }
    },
    [activeSection, cloneNodeBakedAtRoot, notify],
  )

  const handleCutPaths = useCallback(
    (paths: Path[]) => {
      if (!paths.length || !guardSectionWritable(activeSection)) return
      finishInteractiveGestureRef.current()
      const liveLayers = layersBySectionRef.current[activeSection] || EMPTY_LAYERS
      const targets = pruneTopPaths(paths).sort(comparePathsAsc)
      const unlocked = targets.filter((p) => !lockedPath(liveLayers, p))
      if (!unlocked.length) {
        notify('该图层已锁定，请先解锁后再剪切')
        return
      }
      const copied = stripTransientLayerFields(
        unlocked
          .map((p) => cloneNodeBakedAtRoot(liveLayers, p))
          .filter((n): n is Layer => Boolean(n)),
      )
      if (!copied.length) return
      clipboardRef.current = copied
      const wrapped = runWithActiveGroupRemap(liveLayers, () => ({
        next: removeLayerPaths(liveLayers, unlocked),
        result: true,
      }))
      if (!wrapped) return
      commitSectionLayers(wrapped.next, true)
      setSelectedPath(null)
      setSelectedPaths([])
      notify(`已剪切 ${copied.length} 项图层（切到目标车面按 Ctrl+V 粘贴，可 Ctrl+Z 撤销）`)
    },
    [activeSection, cloneNodeBakedAtRoot, commitSectionLayers, guardSectionWritable, notify, runWithActiveGroupRemap],
  )

  const handlePasteClipboard = useCallback(() => {
    if (!clipboardRef.current.length) return
    if (!guardSectionWritable(activeSection)) return
    finishInteractiveGestureRef.current()
    const liveLayers = layersBySectionRef.current[activeSection] || EMPTY_LAYERS
    const addCount = clipboardRef.current.reduce((sum, n) => sum + countLayers([n]), 0)
    const cap = effectiveLimitOf(activeSection)
    if (countLayers(liveLayers) + addCount > cap) {
      notify(`粘贴后将超出当前面 ${cap} 层上限`)
      return
    }
    let next = liveLayers
    let cursor = selectedPath && selectedPath.length > 1 ? [selectedPath[0]] : selectedPath
    const pastedPaths: Path[] = []
    for (const raw of clipboardRef.current) {
      const copy = stripTransientLayerFields(cloneTreePreservingSprites([raw], [], new Set()))[0]
      const res = insertNodeAboveSelection(next, cursor, copy)
      next = res.next
      cursor = res.insertedPath
      pastedPaths.push(res.insertedPath)
    }
    commitSectionLayers(next, true)
    const last = pastedPaths[pastedPaths.length - 1] || null
    if (!last || last.length <= 1) {
      setActiveGroupPathSync(null)
    }
    setSelectedPath(last)
    setSelectedPaths(pastedPaths)
    notify(`已粘贴 ${pastedPaths.length} 项到「${SECTION_LABELS[activeSection]}」`)
  }, [
    activeSection,
    commitSectionLayers,
    effectiveLimitOf,
    guardSectionWritable,
    notify,
    selectedPath,
    setActiveGroupPathSync,
  ])

  const handleNudgePath = useCallback(
    (path: Path, dir: 'up' | 'down') => {
      if (!guardSectionWritable(activeSection)) return
      finishInteractiveGestureRef.current()
      const liveLayers = layersBySectionRef.current[activeSection] || EMPTY_LAYERS
      if (lockedPath(liveLayers, path)) {
        notify('该图层已锁定，请先解锁后再编辑')
        return
      }
      const wrapped = runWithActiveGroupRemap(liveLayers, () => {
        const res = nudgeLayerPath(liveLayers, path, dir)
        return res ? { next: res.next, result: res } : null
      })
      if (!wrapped) return
      const res = wrapped.result
      commitSectionLayers(res.next, true)
      setSelectedPath(res.nextPath)
      setSelectedPaths([res.nextPath])
    },
    [activeSection, commitSectionLayers, guardSectionWritable, notify, runWithActiveGroupRemap],
  )

  const handleRelocatePaths = useCallback(
    (sources: Path[], target: Path | null, mode: DropMode) => {
      if (!sources.length || !guardSectionWritable(activeSection)) return
      finishInteractiveGestureRef.current()
      const liveLayers = layersBySectionRef.current[activeSection] || EMPTY_LAYERS
      if (sources.some((p) => lockedPath(liveLayers, p))) {
        notify('包含已锁定的图层，请先解锁后再调整层级')
        return
      }
      const targetParent = target
        ? mode === 'inside' && lookup(liveLayers, target)?.type === 'group'
          ? target
          : target.slice(0, -1)
        : []
      if (targetParent.length > 0 && lockedPath(liveLayers, targetParent)) {
        notify('目标图层组已锁定，请先解锁后再移入')
        return
      }
      const mutatedParents = [targetParent, ...sources.map((s) => s.slice(0, -1))]
      const next = clonePathAncestorsForMutation(liveLayers, mutatedParents)
      const moved = relocateLayers(next, sources, target, mode)
      if (!moved.length) return
      setActiveGroupPathSync(null)
      commitSectionLayers(next, true)
      setSelectedPath(moved[0])
      setSelectedPaths(moved)
    },
    [activeSection, commitSectionLayers, guardSectionWritable, notify, setActiveGroupPathSync],
  )

  const handleMoveLayerEdge = useCallback(
    (path: Path, edge: 'top' | 'bottom') => {
      if (!guardSectionWritable(activeSection)) return
      finishInteractiveGestureRef.current()
      const liveLayers = layersBySectionRef.current[activeSection] || EMPTY_LAYERS
      if (lockedPath(liveLayers, path)) {
        notify('该图层已锁定，请先解锁后再编辑')
        return
      }
      const wrapped = runWithActiveGroupRemap(liveLayers, () => {
        const res = moveLayerToEdge(liveLayers, path, edge)
        return res ? { next: res.next, result: res } : null
      })
      if (!wrapped) return
      const res = wrapped.result
      commitSectionLayers(res.next, true)
      setSelectedPath(res.nextPath)
      setSelectedPaths([res.nextPath])
      notify(edge === 'top' ? '已移至同级最顶层' : '已移至同级最底层')
    },
    [activeSection, commitSectionLayers, guardSectionWritable, notify, runWithActiveGroupRemap],
  )

  const handleDuplicatePaths = useCallback(
    (paths: Path[]) => {
      if (!paths.length || !guardSectionWritable(activeSection)) return
      finishInteractiveGestureRef.current()
      const liveLayers = layersBySectionRef.current[activeSection] || EMPTY_LAYERS
      const addCount = paths.reduce((sum, p) => {
        const node = lookup(liveLayers, p)
        return sum + (node ? countLayers([node]) : 0)
      }, 0)
      const cap = effectiveLimitOf(activeSection)
      if (countLayers(liveLayers) + addCount > cap) {
        notify(`复制后将超出当前面 ${cap} 层上限`)
        return
      }
      const res = duplicateLayerPaths(liveLayers, paths)
      if (!res) return
      let cleanedNext = res.next
      for (const dupPath of res.duplicatedPaths) {
        cleanedNext = updateLayerAtPath(cleanedNext, dupPath, (n) => stripTransientLayerFields([n])[0])
        const origSiblingPath = [...dupPath.slice(0, -1), dupPath[dupPath.length - 1] - 1]
        const origNode = lookup(cleanedNext, origSiblingPath)
        const dupNode = lookup(cleanedNext, dupPath)
        if (origNode?.type === 'group' && dupNode?.type === 'group') {
          cloneGroupSpriteCache(origNode.children, dupNode.children)
        }
      }
      commitSectionLayers(cleanedNext, true)
      const last = res.duplicatedPaths[res.duplicatedPaths.length - 1] || null
      setSelectedPath(last)
      setSelectedPaths(res.duplicatedPaths)
      notify(`已复制 ${res.duplicatedPaths.length} 项副本（原位叠加，可直接平移或换色）`)
    },
    [activeSection, commitSectionLayers, effectiveLimitOf, guardSectionWritable, notify],
  )

  const handleSmartRecolorSelection = useCallback(() => {
    if (!guardSectionWritable(activeSection)) return
    if (!semanticPalette) {
      notify('请先通过「识图提色」或「抠图配色」准备色卡')
      return
    }
    const rawTargets = selectedPaths.length ? selectedPaths : selectedPath ? [selectedPath] : []
    if (!rawTargets.length) {
      notify('请先在左侧选中要重绘的图层或图层组')
      return
    }
    finishInteractiveGestureRef.current()
    const liveLayers = layersBySectionRef.current[activeSection] || EMPTY_LAYERS
    const targets = rawTargets.filter((p) => !lockedPath(liveLayers, p))
    if (!targets.length) {
      notify('该图层已锁定，请先解锁后再编辑')
      return
    }
    let next = liveLayers
    let totalChanged = 0
    for (const p of targets) {
      next = updateLayerAtPath(next, p, (node) => {
        const res = recolorLayerNodeByPalette(node, semanticPalette)
        totalChanged += res.changed
        return res.node
      })
    }
    if (totalChanged === 0) {
      notify('所选图层均为遮罩或原厂贴纸，未改动颜色')
      return
    }
    commitSectionLayers(next, true)
    notify(`已按当前语义色卡智能重绘 ${totalChanged} 个图层（已自动跳过遮罩与原厂标）`)
  }, [activeSection, commitSectionLayers, guardSectionWritable, notify, selectedPath, selectedPaths, semanticPalette])

  // Keyboard shortcuts: Ctrl+Z/Y, Ctrl+C/V/D/A, Ctrl+G/Shift+G, Ctrl+Shift+H, Ctrl+[/], [/] z-order, Shift+H/V flip, Tab cycle, Delete, Enter/Esc, H hide, F focus face, V/S/M, 1-9, 0 hero, Ctrl+\, G flash, smooth 60fps Arrow/Q/E/-/= nudges, Space 2D pan
  useEffect(() => {
    if (!active) return
    const isScaleMinusEvent = (e: KeyboardEvent) =>
      e.code === 'Minus' || e.key === '-' || e.key === '_'
    const isScalePlusEvent = (e: KeyboardEvent) =>
      e.code === 'Equal' || e.key === '=' || e.key === '+'
    const isNudgeEvent = (e: KeyboardEvent) => {
      const k = e.key
      return (
        k === 'ArrowLeft' ||
        k === 'ArrowRight' ||
        k === 'ArrowUp' ||
        k === 'ArrowDown' ||
        k === 'q' ||
        k === 'Q' ||
        k === 'e' ||
        k === 'E' ||
        isScaleMinusEvent(e) ||
        isScalePlusEvent(e)
      )
    }

    const toggleHiddenTargets = (targets: Path[]) => {
      if (targets.length === 1) {
        handleToggleHiddenPath(targets[0])
      } else if (targets.length > 1) {
        if (!guardSectionWritable(activeSection)) return
        finishInteractiveGestureRef.current()
        const liveLayers = layersBySectionRef.current[activeSection] || EMPTY_LAYERS
        const anyVisible = targets.some((p) => !lookup(liveLayers, p)?.hidden)
        let next = liveLayers
        for (const p of targets) {
          next = updateLayerAtPath(next, p, (l) => ({ ...l, hidden: anyVisible }))
        }
        commitSectionLayers(next, true)
      }
    }

    const onKey = (e: KeyboardEvent) => {
      const targetEl = e.target as HTMLElement | null
      const tag = targetEl?.tagName
      const noModal =
        !writeOpen &&
        !insertOpen &&
        !newCarModalOpen &&
        !transplantOpen &&
        !preflightReport &&
        !reloadConflict &&
        !document.querySelector('[aria-modal="true"]')
      const noOverlay =
        noModal &&
        !envMenuOpen &&
        !helpOpen &&
        !vehMenuOpen &&
        !layerCtxMenu &&
        !surfaceCtxMenu &&
        !brushWheelAnchor &&
        !batchWheelAnchor &&
        !textWheelAnchor &&
        !textStrokeWheelAnchor &&
        !textShadowWheelAnchor

      if (e.key === 'Escape') {
        if (
          e.defaultPrevented ||
          tag === 'INPUT' ||
          tag === 'TEXTAREA' ||
          tag === 'SELECT' ||
          targetEl?.isContentEditable
        ) {
          return
        }
        if (brushWheelAnchor) {
          setBrushWheelAnchor(null)
          return
        }
        if (batchWheelAnchor) {
          setBatchWheelAnchor(null)
          return
        }
        if (textWheelAnchor) {
          setTextWheelAnchor(null)
          return
        }
        if (textStrokeWheelAnchor) {
          setTextStrokeWheelAnchor(null)
          return
        }
        if (textShadowWheelAnchor) {
          setTextShadowWheelAnchor(null)
          return
        }
        if (vehMenuOpen) {
          setVehMenuOpen(false)
          return
        }
        if (surfaceCtxMenu) {
          setSurfaceCtxMenu(null)
          return
        }
        if (layerCtxMenu) {
          setLayerCtxMenu(null)
          return
        }
        if (envMenuOpen) {
          setEnvMenuOpen(false)
          return
        }
        if (helpOpen) {
          setHelpOpen(false)
          return
        }
        if (quickTrayOpen) {
          setQuickTrayOpen(false)
          return
        }
        if (
          tag !== 'INPUT' &&
          tag !== 'TEXTAREA' &&
          tag !== 'SELECT' &&
          !targetEl?.isContentEditable &&
          !targetEl?.closest('[role="combobox"],[role="listbox"],[role="menu"]') &&
          noOverlay &&
          (activeGroupPathRef.current || selectedPath || selectedPaths.length > 0)
        ) {
          e.preventDefault()
          keyboardNudgeActiveRef.current = false
          finishInteractiveGesture()
          if (activeGroupPathRef.current) {
            setActiveGroupPathSync(null)
          }
          setSelectedPath(null)
          setSelectedPaths([])
          return
        }
      }
      if (
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        targetEl?.isContentEditable ||
        targetEl?.closest('[role="combobox"],[role="listbox"],[role="menu"]')
      ) {
        return
      }

      const onInteractiveControl = Boolean(
        targetEl?.closest('button,a,summary,[role="tab"],[role="switch"],[role="checkbox"]'),
      )

      // Spacebar hold enables 2D viewport hand-panning
      if (e.code === 'Space' && viewMode !== '3d' && studioMode === 'decal' && noOverlay && !onInteractiveControl) {
        if (!flatSpaceHeldRef.current) {
          flatSpaceHeldRef.current = true
          setFlatSpaceHeld(true)
        }
        e.preventDefault()
        return
      }

      const key = e.key.toLowerCase()
      if ((e.ctrlKey || e.metaKey) && key === 'z' && !e.shiftKey && noOverlay) {
        if (studioMode === 'decal') {
          e.preventDefault()
          triggerKeyEcho('undo')
          handleUndo()
        } else if (studioMode === 'paint') {
          e.preventDefault()
          if (!savingRef.current && !busy && !kitApplyingRef.current && Boolean(doc) && undoPaint()) {
            notify('已撤销上一步车漆修改')
          }
        }
      } else if ((e.ctrlKey || e.metaKey) && (key === 'y' || (e.shiftKey && key === 'z')) && noOverlay) {
        if (studioMode === 'decal') {
          e.preventDefault()
          triggerKeyEcho('redo')
          handleRedo()
        } else if (studioMode === 'paint') {
          e.preventDefault()
          if (!savingRef.current && !busy && !kitApplyingRef.current && Boolean(doc) && redoPaint()) {
            notify('已重做车漆修改')
          }
        }
      } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && key === 'c' && studioMode === 'decal' && noOverlay) {
        const targets = selectedPaths.length ? selectedPaths : selectedPath ? [selectedPath] : []
        if (targets.length) {
          e.preventDefault()
          handleCopyPaths(targets)
        }
      } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && key === 'x' && studioMode === 'decal' && noOverlay) {
        const targets = selectedPaths.length ? selectedPaths : selectedPath ? [selectedPath] : []
        if (targets.length) {
          e.preventDefault()
          handleCutPaths(targets)
        }
      } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && key === 'v' && studioMode === 'decal' && noOverlay) {
        if (clipboardRef.current.length) {
          e.preventDefault()
          handlePasteClipboard()
        }
      } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && key === 'a' && studioMode === 'decal' && noOverlay) {
        finishInteractiveGestureRef.current()
        const liveLayers = layersBySectionRef.current[activeSection] || EMPTY_LAYERS
        const curGroup = activeGroupPathRef.current
        const groupNode = curGroup ? lookup(liveLayers, curGroup) : null
        const scopeNodes =
          curGroup && groupNode?.type === 'group' && Array.isArray(groupNode.children)
            ? groupNode.children
            : liveLayers
        const scopePrefix = curGroup && groupNode?.type === 'group' ? curGroup : []
        if (scopeNodes.length > 0) {
          e.preventDefault()
          const allPaths: Path[] = scopeNodes.map((_, i) => [...scopePrefix, i])
          setSelectedPath(allPaths[allPaths.length - 1])
          setSelectedPaths(allPaths)
        }
      } else if ((e.ctrlKey || e.metaKey) && key === 'd' && studioMode === 'decal' && noOverlay) {
        const targets = selectedPaths.length ? selectedPaths : selectedPath ? [selectedPath] : []
        if (targets.length) {
          e.preventDefault()
          handleDuplicatePaths(targets)
        }
      } else if ((e.ctrlKey || e.metaKey) && key === 'g' && studioMode === 'decal' && noOverlay) {
        e.preventDefault()
        if (e.shiftKey) {
          const liveLayers = layersBySectionRef.current[activeSection] || EMPTY_LAYERS
          if (selectedPath && lookup(liveLayers, selectedPath)?.type === 'group') {
            handleUngroupPath(selectedPath)
          }
        } else {
          const targets = selectedPaths.length ? selectedPaths : selectedPath ? [selectedPath] : []
          if (targets.length) handleGroupPaths(targets)
        }
      } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && key === 'h' && studioMode === 'decal' && noOverlay) {
        const targets = selectedPaths.length ? selectedPaths : selectedPath ? [selectedPath] : []
        if (targets.length) {
          e.preventDefault()
          toggleHiddenTargets(targets)
        }
      } else if (
        (e.ctrlKey || e.metaKey) &&
        !e.shiftKey &&
        (e.key === '[' || e.code === 'BracketLeft' || e.key === ']' || e.code === 'BracketRight') &&
        studioMode === 'decal' &&
        noOverlay &&
        selectedPath
      ) {
        e.preventDefault()
        handleMoveLayerEdge(selectedPath, e.key === ']' || e.code === 'BracketRight' ? 'top' : 'bottom')
      } else if ((e.ctrlKey || e.metaKey) && (e.code === 'Backslash' || e.key === '\\') && noOverlay) {
        e.preventDefault()
        triggerKeyEcho('focus')
        setFocusMode((v) => !v)
      } else if (!e.ctrlKey && !e.metaKey) {
        const isArrow =
          e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowDown'

        // Enter confirms current transform and clears selection so gizmo hides cleanly
        if (
          e.key === 'Enter' &&
          !e.altKey &&
          !onInteractiveControl &&
          studioMode === 'decal' &&
          (selectedLayer || selectedPaths.length > 0) &&
          noOverlay
        ) {
          e.preventDefault()
          keyboardNudgeActiveRef.current = false
          finishInteractiveGesture()
          setSelectedPath(null)
          setSelectedPaths([])
          return
        }

        // Tab / Shift+Tab cycles next/prev sibling layer
        if (
          e.key === 'Tab' &&
          !e.altKey &&
          studioMode === 'decal' &&
          noOverlay &&
          !targetEl?.closest('button,a,summary,[role=dialog],[role=menu]')
        ) {
          if (currentLayers.length > 0) {
            e.preventDefault()
            finishInteractiveGestureRef.current()
            if (selectedPath && selectedPath.length > 0) {
              const parent = selectedPath.slice(0, -1)
              const siblings = parent.length === 0 ? currentLayers : lookup(currentLayers, parent)?.children
              if (Array.isArray(siblings) && siblings.length > 0) {
                const curIdx = selectedPath[selectedPath.length - 1]
                const nextIdx = e.shiftKey
                  ? (curIdx + 1) % siblings.length
                  : (curIdx - 1 + siblings.length) % siblings.length
                const nextPath = [...parent, nextIdx]
                setSelectedPath(nextPath)
                setSelectedPaths([nextPath])
              }
            } else {
              const nextPath = [e.shiftKey ? 0 : currentLayers.length - 1]
              setSelectedPath(nextPath)
              setSelectedPaths([nextPath])
            }
          }
          return
        }

        // Smooth 60fps keyboard nudges (commits once on keyup for 1 undo step; supports multi-select arrows, Q/E, -/=!)
        if (
          studioMode === 'decal' &&
          (selectedPath || selectedPaths.length > 1) &&
          noOverlay &&
          (isArrow || (!e.altKey && (key === 'q' || key === 'e' || isScaleMinusEvent(e) || isScalePlusEvent(e))))
        ) {
          if (!guardSectionWritable(activeSection, true)) return
          const curDocId = docRef.current?.id
          const liveLayers =
            pendingInteractiveRef.current?.docId === curDocId &&
            pendingInteractiveRef.current?.section === activeSection
              ? pendingInteractiveRef.current.layers
              : layersBySectionRef.current[activeSection] || []
          if (selectedPaths.length > 1) {
            const topSel = pruneTopPaths(selectedPaths)
            if (topSel.every((p) => lockedPath(liveLayers, p))) {
              e.preventDefault()
              if (!e.repeat) notify('该图层已锁定，请先解锁后再编辑')
              return
            }
            if (isArrow) {
              e.preventDefault()
              const step = e.shiftKey ? 10 : e.altKey ? 0.2 : 1
              const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0
              const dy = e.key === 'ArrowUp' ? step : e.key === 'ArrowDown' ? -step : 0
              keyboardNudgeActiveRef.current = true
              applyBatchToSelectedPathsRef.current(
                (node) => ({
                  ...node,
                  x: Number(((node.x ?? 0) + dx).toFixed(1)),
                  y: Number(((node.y ?? 0) + dy).toFixed(1)),
                }),
                true,
              )
              return
            }
            if (key === 'q' || key === 'e') {
              e.preventDefault()
              const delta = (e.shiftKey ? 15 : 1) * (key === 'q' ? -1 : 1)
              keyboardNudgeActiveRef.current = true
              applyBatchToSelectedPathsRef.current((node) => {
                const nextRot = ((((node.rot ?? 0) + delta + 180) % 360) + 360) % 360 - 180
                return { ...node, rot: Number(nextRot.toFixed(1)) }
              }, true)
              return
            }
            if (isScaleMinusEvent(e) || isScalePlusEvent(e)) {
              e.preventDefault()
              const pct = e.shiftKey ? 0.1 : 0.02
              const factor = isScalePlusEvent(e) ? 1 + pct : 1 / (1 + pct)
              const scaleOne = (v: number) => {
                const sgn = v < 0 ? -1 : 1
                return Number((sgn * Math.max(0.04, Math.min(25, Math.abs(v) * factor))).toFixed(3))
              }
              keyboardNudgeActiveRef.current = true
              applyBatchToSelectedPathsRef.current(
                (node) => ({
                  ...node,
                  sx: scaleOne(node.sx ?? 1),
                  sy: scaleOne(node.sy ?? 1),
                }),
                true,
              )
              return
            }
          }
          const liveNode = selectedPath ? lookup(liveLayers, selectedPath) : null
          if (liveNode && selectedPath) {
            if (lockedPath(liveLayers, selectedPath)) {
              e.preventDefault()
              if (!e.repeat) notify('该图层已锁定，请先解锁后再编辑')
              return
            }
            if (isArrow) {
              e.preventDefault()
              const step = e.shiftKey ? 10 : e.altKey ? 0.2 : 1
              keyboardNudgeActiveRef.current = true
              if (e.key === 'ArrowLeft') {
                updateSelectedLayerRef.current({ x: Number(((liveNode.x ?? 0) - step).toFixed(1)) }, true, 'inspector')
              } else if (e.key === 'ArrowRight') {
                updateSelectedLayerRef.current({ x: Number(((liveNode.x ?? 0) + step).toFixed(1)) }, true, 'inspector')
              } else if (e.key === 'ArrowUp') {
                updateSelectedLayerRef.current({ y: Number(((liveNode.y ?? 0) + step).toFixed(1)) }, true, 'inspector')
              } else {
                updateSelectedLayerRef.current({ y: Number(((liveNode.y ?? 0) - step).toFixed(1)) }, true, 'inspector')
              }
              return
            }
            if (key === 'q' || key === 'e') {
              e.preventDefault()
              const delta = (e.shiftKey ? 15 : 1) * (key === 'q' ? -1 : 1)
              const nextRot = ((((liveNode.rot ?? 0) + delta + 180) % 360) + 360) % 360 - 180
              keyboardNudgeActiveRef.current = true
              updateSelectedLayerRef.current({ rot: Number(nextRot.toFixed(1)) }, true, 'inspector')
              return
            }
            if (isScaleMinusEvent(e) || isScalePlusEvent(e)) {
              e.preventDefault()
              const pct = e.shiftKey ? 0.1 : 0.02
              const factor = isScalePlusEvent(e) ? 1 + pct : 1 / (1 + pct)
              const scaleOne = (v: number) => {
                const sgn = v < 0 ? -1 : 1
                return Number((sgn * Math.max(0.04, Math.min(25, Math.abs(v) * factor))).toFixed(3))
              }
              keyboardNudgeActiveRef.current = true
              updateSelectedLayerRef.current(
                { sx: scaleOne(liveNode.sx ?? 1), sy: scaleOne(liveNode.sy ?? 1) },
                true,
                'inspector',
              )
              return
            }
          }
        }

        if (e.altKey) return

        if (
          (e.key === '[' || e.code === 'BracketLeft' || e.key === ']' || e.code === 'BracketRight') &&
          !e.shiftKey &&
          studioMode === 'decal' &&
          noOverlay &&
          selectedPath
        ) {
          e.preventDefault()
          handleNudgePath(selectedPath, e.key === ']' || e.code === 'BracketRight' ? 'up' : 'down')
        } else if (e.shiftKey && (key === 'h' || key === 'v') && studioMode === 'decal' && noOverlay) {
          const targets = selectedPaths.length ? selectedPaths : selectedPath ? [selectedPath] : []
          if (targets.length) {
            e.preventDefault()
            if (!guardSectionWritable(activeSection)) return
            finishInteractiveGestureRef.current()
            const liveLayers = layersBySectionRef.current[activeSection] || EMPTY_LAYERS
            const unlocked = targets.filter((p) => !lockedPath(liveLayers, p))
            if (!unlocked.length) {
              notify('该图层已锁定，请先解锁后再编辑')
              return
            }
            let next = liveLayers
            for (const p of unlocked) {
              next = updateLayerAtPath(next, p, (l) =>
                key === 'h' ? { ...l, sx: -(l.sx ?? 1) } : { ...l, sy: -(l.sy ?? 1) },
              )
            }
            commitSectionLayers(next, true)
          }
        } else if ((key === 'delete' || key === 'backspace') && studioMode === 'decal' && noOverlay) {
          const targets = selectedPaths.length ? selectedPaths : selectedPath ? [selectedPath] : []
          if (targets.length) {
            e.preventDefault()
            handleDeletePaths(targets)
          }
        } else if (!e.shiftKey && key === 'h' && studioMode === 'decal' && noOverlay) {
          const targets = selectedPaths.length ? selectedPaths : selectedPath ? [selectedPath] : []
          if (targets.length) {
            e.preventDefault()
            if (!guardSectionWritable(activeSection)) return
            toggleHiddenTargets(targets)
          }
        } else if (key === 'f' && noOverlay) {
          e.preventDefault()
          if (e.shiftKey || !selectedLayer || !showroomRef.current?.focusSelection()) {
            showroomRef.current?.focusCamera(activeSection)
          }
        } else if (noOverlay && !e.shiftKey && key === 'v' && studioMode === 'decal') setTool('select')
        else if (noOverlay && !e.shiftKey && key === 's' && studioMode === 'decal') setTool('draw')
        else if (noOverlay && !e.shiftKey && key === 'm' && studioMode === 'decal') setTool('mask')
        else if (noOverlay && key === '0') showroomRef.current?.focusCamera('hero')
        else if (noOverlay && key === 'g' && selectedKey) {
          triggerSelectionFlash(selectedKey)
        } else if (
          noModal &&
          !vehMenuOpen &&
          !layerCtxMenu &&
          !surfaceCtxMenu &&
          !brushWheelAnchor &&
          !batchWheelAnchor &&
          !textWheelAnchor &&
          !textStrokeWheelAnchor &&
          !textShadowWheelAnchor &&
          (key === '?' || (e.shiftKey && key === '/'))
        ) {
          setHelpOpen((prev) => {
            if (!prev) setEnvMenuOpen(false)
            return !prev
          })
        } else if (noOverlay && !e.shiftKey && studioMode === 'decal' && /^[1-9]$/.test(key)) {
          const shapeId = pinnedHotbarIds[Number(key) - 1]
          if (typeof shapeId === 'number') setActiveShapeId(shapeId)
        }
      }
    }

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space' && flatSpaceHeldRef.current) {
        flatSpaceHeldRef.current = false
        setFlatSpaceHeld(false)
      }
      if (keyboardNudgeActiveRef.current && isNudgeEvent(e)) {
        keyboardNudgeActiveRef.current = false
        finishInteractiveGesture()
      }
    }

    const onBlur = () => {
      if (flatSpaceHeldRef.current) {
        flatSpaceHeldRef.current = false
        setFlatSpaceHeld(false)
      }
      if (flatPanRafRef.current) {
        cancelAnimationFrame(flatPanRafRef.current)
        flatPanRafRef.current = 0
      }
      pendingFlatPanRef.current = null
      if (flatPanRef.current) {
        flatPanRef.current = null
        setFlatPanning(false)
      }
      flatMarqueeRef.current = null
      if (flatMarqueeElRef.current) flatMarqueeElRef.current.style.display = 'none'
      if (flatDragRef.current) {
        flatDragRef.current = null
        flatGuidesRef.current = null
        if (flatHudElRef.current) flatHudElRef.current.style.display = 'none'
        finishInteractiveGesture()
        drawFlatCanvasRef.current()
      }
      if (keyboardNudgeActiveRef.current) {
        keyboardNudgeActiveRef.current = false
        finishInteractiveGesture()
      }
    }

    window.addEventListener('keydown', onKey)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
    }
  }, [
    active,
    activeSection,
    batchWheelAnchor,
    brushWheelAnchor,
    busy,
    commitSectionLayers,
    currentLayers,
    doc,
    effectiveLimitOf,
    finishInteractiveGesture,
    guardSectionWritable,
    handleCopyPaths,
    handleCutPaths,
    handleDeletePaths,
    handleDuplicatePaths,
    handleGroupPaths,
    handleMoveLayerEdge,
    handleNudgePath,
    handlePasteClipboard,
    handleRedo,
    handleToggleHiddenPath,
    handleUndo,
    handleUngroupPath,
    envMenuOpen,
    helpOpen,
    insertOpen,
    layerCtxMenu,
    newCarModalOpen,
    notify,
    pinnedHotbarIds,
    preflightReport,
    quickTrayOpen,
    redoPaint,
    reloadConflict,
    selectedKey,
    selectedLayer,
    selectedPath,
    selectedPaths,
    setActiveGroupPathSync,
    studioMode,
    surfaceCtxMenu,
    textShadowWheelAnchor,
    textStrokeWheelAnchor,
    textWheelAnchor,
    transplantOpen,
    triggerSelectionFlash,
    undoPaint,
    vehMenuOpen,
    viewMode,
    writeOpen,
  ])

  // Save dirty sections + paint metadata + live 3D showroom snapshot to backend
  // P0-02/P0-04/P1-01: validates loaded sections, advances revision immediately per step, clears only unchanged edit sequences
  const handleSaveAll = useCallback(async (opts?: { silent?: boolean }): Promise<LiveryDocument | null> => {
    const silent = Boolean(opts?.silent)
    const startDoc = docRef.current
    if (!startDoc) return null
    if (kitApplyingRef.current) {
      if (!silent) notify('正在切换外观改件，请稍候再保存')
      return null
    }
    if (savingRef.current && inFlightSavePromiseRef.current) {
      return inFlightSavePromiseRef.current
    }
    finishInteractiveGestureRef.current()

    const run = (async (): Promise<LiveryDocument | null> => {
      savingRef.current = true
      setSaving(true)
      if (!silent) setBusy(true)
      ;(window as Data).__FORMLOOM_LIVERY3D_DIRTY__ = true
      try {
        let current: LiveryDocument = docRef.current || startDoc
        const targetDocId = current.id
        const sectionsToSave = Array.from(dirtySectionsRef.current)

        // P0-02 铁闸：严禁对读取失败或未加载的车面发起 PUT 整面覆写
        for (const sec of sectionsToSave) {
          if (sectionStatusRef.current[sec]?.status !== 'loaded' || layersBySectionRef.current[sec] === undefined) {
            throw new Error(`${SECTION_LABELS[sec]}尚未成功加载，已中止保存以防止覆盖原有图层`)
          }
        }

        let hadConcurrentEdit = false

        // Promote out of ephemeral auto-discard BEFORE the first user content write commits (P0-04).
        const hasRealUserEdits =
          sectionsToSave.length > 0 ||
          paintDirtyRef.current ||
          (docNameRef.current.trim() || current.name) !== current.name
        if (hasRealUserEdits && isEphemeralLiveryDraft(current.id)) {
          clearEphemeralLiveryDraft(current.id)
          setEphemeralTick((t) => t + 1)
        }

        for (const sec of sectionsToSave) {
          if (docRef.current?.id !== targetDocId) return null
          const snapSeq = sectionEditSeqRef.current[sec] ?? 0
          const layersSnapshot = layersBySectionRef.current[sec]
          if (layersSnapshot === undefined) {
            throw new Error(`${SECTION_LABELS[sec]}图层数据缺失，已中止保存`)
          }
          const snapshotCount = countLayers(layersSnapshot)
          const sectionNeedsUltra = Boolean(
            caps?.ultra_layers?.supported &&
              (snapshotCount > nativeLimitOf(sec) ||
                (current.sections?.[sec]?.layer_count ?? 0) > nativeLimitOf(sec) ||
                (Object.entries(current.sections || {}) as Array<[SectionId, { layer_count?: number } | undefined]>).some(
                  ([sId, sInfo]) => (sInfo?.layer_count ?? 0) > nativeLimitOf(sId),
                )),
          )
          const secWrite = await saveLiverySection(
            current.id,
            sec,
            current.revision,
            stripTransientLayerFields(layersSnapshot),
            ultraMode || sectionNeedsUltra,
          )
          if (docRef.current?.id !== targetDocId) return null
          // P1-01 / P0-04: 每一步成功后立刻把最新 revision 写回 docRef 并确保解除临时标记
          clearEphemeralLiveryDraft(current.id)
          current = mergeSectionWriteIntoDoc(current, secWrite)
          docRef.current = current
          setDoc(current)

          // P0-04: 仅当保存期间该面没有再被修改（序号仍等于快照序号）时，才移出脏面集合
          if ((sectionEditSeqRef.current[sec] ?? 0) === snapSeq) {
            const nextDirty = new Set(dirtySectionsRef.current)
            nextDirty.delete(sec)
            dirtySectionsRef.current = nextDirty
            setDirtySections(nextDirty)
          } else {
            hadConcurrentEdit = true
          }
        }

        let snap: string | undefined
        try {
          const captured = showroomRef.current?.captureThumb()
          if (captured) snap = captured
        } catch {}

        const paintDirtySnap = paintDirtyRef.current
        const paintSeqSnap = paintEditSeqRef.current
        const paintSnap = paintRef.current
        const nameSeqSnap = nameEditSeqRef.current
        const trimmedNameSnap = docNameRef.current.trim() || current.name
        const nameChanged = trimmedNameSnap !== current.name

        if (paintDirtySnap || nameChanged) {
          const patched = await patchLiveryDocumentMeta(current.id, {
            revision: current.revision,
            ...(nameChanged ? { name: trimmedNameSnap } : {}),
            ...(paintDirtySnap ? { paint: paintSnap } : {}),
          })
          if (docRef.current?.id !== targetDocId) return null
          clearEphemeralLiveryDraft(current.id)
          current = patched
          docRef.current = current
          setDoc(current)

          if (paintDirtySnap) {
            if (paintEditSeqRef.current === paintSeqSnap) {
              paintDirtyRef.current = false
              setPaintDirty(false)
            } else {
              hadConcurrentEdit = true
            }
          }
          if (nameChanged && nameEditSeqRef.current !== nameSeqSnap) {
            hadConcurrentEdit = true
          }
        }

        // Decouple cover thumbnail PATCH from core content persistence so thumbnail failure/timeout never breaks draft survival (P0-04 / R09).
        let coverConflict = false
        if (snap && docRef.current?.id === targetDocId) {
          try {
            const patchedThumb = await patchLiveryDocumentMeta(current.id, {
              revision: current.revision,
              thumbnail_base64: snap,
            })
            if (docRef.current?.id === targetDocId) {
              current = patchedThumb
              docRef.current = current
              setDoc(current)
            }
          } catch {
            // Cover PATCH receipt may have been lost after server committed; inspect latest metadata before assuming revision.
            try {
              const latest = await getLiveryDocument(current.id)
              if (docRef.current?.id !== targetDocId) return null
              const sectionsMatch = (Object.keys(current.sections || {}) as SectionId[]).every(
                (sec) => (latest.sections?.[sec]?.layer_count ?? 0) === (current.sections?.[sec]?.layer_count ?? 0),
              )
              const paintMatch = JSON.stringify(latest.paint ?? null) === JSON.stringify(current.paint ?? null)
              const onlyCoverAdvanced =
                latest.revision === current.revision + 1 &&
                latest.name === current.name &&
                sectionsMatch &&
                paintMatch
              if (onlyCoverAdvanced) {
                current = {
                  ...current,
                  revision: latest.revision,
                  updated_at: latest.updated_at,
                  thumb_url: latest.thumb_url,
                }
                docRef.current = current
                setDoc(current)
              } else if (latest.revision > current.revision) {
                coverConflict = true
              }
            } catch {
              // Core layers/paint/name already persisted; leave revision as-is and let next save verify with server.
            }
          }
        }

        const stillDirty = computeDirtyFromRefs()
        isDirtyRef.current = stillDirty
        ;(window as Data).__FORMLOOM_LIVERY3D_DIRTY__ = stillDirty

        if (!stillDirty && !coverConflict) {
          lastAutoSaveFailedStampRef.current = null
          clearEphemeralLiveryDraft(current.id)
          setEphemeralTick((t) => t + 1)
        }
        dispatchLiveryLibraryRefresh()

        if (coverConflict) {
          if (!silent) notify('核心改动已保存，但检测到涂装在其他窗口更新，请刷新核对后再继续保存')
          return null
        }

        if (stillDirty || hadConcurrentEdit) {
          if (!silent) notify('已提交先前内容，保存期间的新改动仍待保存')
          return null
        }
        if (!silent) notify('整车涂装草稿已保存')
        return current
      } catch (err) {
        const stillDirty = computeDirtyFromRefs()
        isDirtyRef.current = stillDirty
        ;(window as Data).__FORMLOOM_LIVERY3D_DIRTY__ = stillDirty
        if (!silent) notify(err instanceof Error ? err.message : '保存失败')
        return null
      } finally {
        savingRef.current = false
        inFlightSavePromiseRef.current = null
        setSaving(false)
        if (!silent) setBusy(false)
      }
    })()

    inFlightSavePromiseRef.current = run
    return run
  }, [caps?.ultra_layers?.supported, computeDirtyFromRefs, notify, ultraMode])

  saveAllRef.current = handleSaveAll

  // 3D 涂装编辑器脏态空闲 8 秒静默自动保存（仅实际修改过才触发，未改动的临时查看草稿不落盘）
  useEffect(() => {
    lastAutoSaveFailedStampRef.current = null
  }, [doc?.id])

  useEffect(() => {
    if (!doc?.id || !isDirtyNow) return
    let timer = 0
    let disposed = false
    const currentStamp = () => {
      const secs = Array.from(dirtySectionsRef.current)
        .sort()
        .map((s) => `${s}:${sectionEditSeqRef.current[s] ?? 0}`)
        .join(',')
      return `${docRef.current?.id ?? ''}|p:${paintEditSeqRef.current}|n:${nameEditSeqRef.current}|s:${secs}`
    }
    const schedule = (delayMs: number) => {
      window.clearTimeout(timer)
      timer = window.setTimeout(async () => {
        if (disposed || !docRef.current || !computeDirtyFromRefs()) return
        const stamp = currentStamp()
        if (lastAutoSaveFailedStampRef.current === stamp) return
        const focusedEl = document.activeElement as HTMLElement | null
        const editingText = Boolean(
          focusedEl &&
            focusedEl.matches('input, textarea, select, [contenteditable="true"]'),
        )
        const anyModalOpen = Boolean(document.querySelector('[aria-modal="true"]'))
        const interactionBusy = Boolean(
          savingRef.current ||
            busyRef.current ||
            kitApplyingRef.current ||
            writeOpen ||
            reloadConflict ||
            newCarModalOpen ||
            insertOpen ||
            transplantOpen ||
            preflightReport ||
            anyModalOpen ||
            flatDragRef.current ||
            interactiveRafRef.current ||
            paintGestureSnappedRef.current ||
            editingText,
        )
        if (interactionBusy) {
          schedule(3000)
          return
        }
        for (const sec of dirtySectionsRef.current) {
          if (sectionStatusRef.current[sec]?.status !== 'loaded' || layersBySectionRef.current[sec] === undefined) {
            return
          }
        }
        const saved = await saveAllRef.current?.({ silent: true })
        if (!disposed && !saved && computeDirtyFromRefs() && currentStamp() === stamp) {
          lastAutoSaveFailedStampRef.current = stamp
        }
      }, delayMs)
    }
    schedule(8000)
    return () => {
      disposed = true
      window.clearTimeout(timer)
    }
  }, [
    doc?.id,
    isDirtyNow,
    autoSaveTick,
    writeOpen,
    reloadConflict,
    newCarModalOpen,
    insertOpen,
    transplantOpen,
    preflightReport,
    computeDirtyFromRefs,
  ])

  // P0-03: 全局退出/模块隐藏保护生命周期与快捷键监听彻底解耦；仅在真正卸载时注销句柄
  useEffect(() => {
    const w = window as Data
    w.__FORMLOOM_LIVERY3D_ACTIVE_ID__ = docRef.current?.id ?? null
    w.__FORMLOOM_LIVERY3D_DIRTY__ = computeDirtyFromRefs() || savingRef.current
    w.__FORMLOOM_LIVERY3D_SAVE__ = async (): Promise<boolean> => {
      if (savingRef.current && inFlightSavePromiseRef.current) {
        await inFlightSavePromiseRef.current
        if (!computeDirtyFromRefs() && !savingRef.current) return true
      }
      if (!docRef.current) return !computeDirtyFromRefs()
      if (!computeDirtyFromRefs()) return true
      const saved = await saveAllRef.current?.()
      return Boolean(saved && !computeDirtyFromRefs() && !savingRef.current)
    }
    return () => {
      w.__FORMLOOM_LIVERY3D_ACTIVE_ID__ = null
      w.__FORMLOOM_LIVERY3D_DIRTY__ = false
      w.__FORMLOOM_LIVERY3D_SAVE__ = undefined
    }
  }, [computeDirtyFromRefs])

  useEffect(() => {
    ;(window as Data).__FORMLOOM_LIVERY3D_ACTIVE_ID__ = doc?.id ?? null
  }, [doc?.id])

  useEffect(() => {
    ;(window as Data).__FORMLOOM_LIVERY3D_DIRTY__ = isDirtyNow || saving
  }, [isDirtyNow, saving])

  useEffect(() => {
    const onShortcutSave = () => {
      if (docRef.current && !busyRef.current && !savingRef.current) {
        void saveAllRef.current?.()
      }
    }
    window.addEventListener(LIVERY_SAVE_SHORTCUT_EVENT, onShortcutSave)
    return () => {
      window.removeEventListener(LIVERY_SAVE_SHORTCUT_EVENT, onShortcutSave)
    }
  }, [])

  // Add native shape onto current section (supports optional 3D click coordinates & mask stamp)
  const handleAddShape = useCallback(
    (
      shapeId: number,
      shapeName: string,
      opts?: { x?: number; y?: number; isMask?: boolean; hex?: string },
    ) => {
      if (!guardSectionWritable(activeSection)) return
      finishInteractiveGestureRef.current()
      const liveLayers = layersBySectionRef.current[activeSection] || EMPTY_LAYERS
      recordRecentShape(shapeId)
      const cap = effectiveLimitOf(activeSection)
      if (countLayers(liveLayers) >= cap) {
        notify(
          ultraMode
            ? `当前面已达 ${cap} 层上限`
            : `当前面已达 FH6 原生 ${cap} 层上限（可在「设置 → 实验室与诊断」开启超限模式）`,
        )
        return
      }
      const defaultHex =
        opts?.hex ||
        brushColor ||
        semanticPalette?.roles.popAccent.hex ||
        semanticPalette?.roles.heroPrimary.hex ||
        '#E63946'
      const newNode: Layer = {
        type: shapeId,
        name: (opts?.isMask ? `${shapeName} 遮罩` : shapeName).slice(0, 80),
        x: Number((opts?.x ?? 0).toFixed(1)),
        y: Number((opts?.y ?? 0).toFixed(1)),
        sx: 1,
        sy: 1,
        rot: 0,
        skew: 0,
        color: hexToRgbArray(defaultHex),
        alpha: 255,
        is_mask: Boolean(opts?.isMask),
        z: liveLayers.length,
      }
      const anchor = selectedPath && selectedPath.length > 1 ? [selectedPath[0]] : selectedPath
      const { next, insertedPath } = insertNodeAboveSelection(liveLayers, anchor, newNode)
      commitSectionLayers(next, true)
      setActiveGroupPathSync(null)
      setSelectedPath(insertedPath)
      setSelectedPaths([insertedPath])
      setStudioMode('decal')
      return newNode
    },
    [
      activeSection,
      brushColor,
      commitSectionLayers,
      effectiveLimitOf,
      guardSectionWritable,
      notify,
      recordRecentShape,
      selectedPath,
      semanticPalette,
      setActiveGroupPathSync,
      ultraMode,
    ],
  )

  // Add a native FH6 manufacturer/badge decal (0x8000) extracted from user's own liveries
  const handleAddNativeDecal = useCallback(
    (word: number, opts?: { replaceSelected?: boolean }) => {
      if (!guardSectionWritable(activeSection)) return
      if (!Number.isInteger(word) || word <= 0 || word >= 4096) return
      finishInteractiveGestureRef.current()
      const liveLayers = layersBySectionRef.current[activeSection] || EMPTY_LAYERS
      void ensureNativeDecalsLoaded([word])

      const liveSelected = selectedPath ? lookup(liveLayers, selectedPath) : null
      if (opts?.replaceSelected && selectedPath && liveSelected && liveSelected.type !== 'group') {
        if (lockedPath(liveLayers, selectedPath)) {
          notify('该图层已锁定，请先解锁后再编辑')
          return
        }
        const next = updateLayerAtPath(liveLayers, selectedPath, (node) => ({
          ...node,
          type: word,
          native_word: 0x8000,
          name: `游戏图标 #${word}`,
          is_mask: false,
        }))
        commitSectionLayers(next, true)
        notify(`已替换为游戏图标 #${word}`)
        return
      }

      const cap = effectiveLimitOf(activeSection)
      if (countLayers(liveLayers) >= cap) {
        notify(
          ultraMode
            ? `当前面已达 ${cap} 层上限`
            : `当前面已达 FH6 原生 ${cap} 层上限（可在「设置 → 实验室与诊断」开启超限模式）`,
        )
        return
      }
      const newNode: Layer = {
        type: word,
        native_word: 0x8000,
        name: `游戏图标 #${word}`,
        x: 0,
        y: 0,
        sx: 0.35,
        sy: 0.35,
        rot: 0,
        skew: 0,
        color: [0, 0, 0],
        alpha: 255,
        is_mask: false,
        z: liveLayers.length,
      }
      const anchor = selectedPath && selectedPath.length > 1 ? [selectedPath[0]] : selectedPath
      const { next, insertedPath } = insertNodeAboveSelection(liveLayers, anchor, newNode)
      commitSectionLayers(next, true)
      setActiveGroupPathSync(null)
      setSelectedPath(insertedPath)
      setSelectedPaths([insertedPath])
      setStudioMode('decal')
    },
    [
      activeSection,
      commitSectionLayers,
      effectiveLimitOf,
      guardSectionWritable,
      notify,
      selectedPath,
      setActiveGroupPathSync,
      ultraMode,
    ],
  )

  const applyBatchToSelectedPaths = useCallback(
    (updater: (node: Layer, path: Path) => Layer, interactive = false, allowLocked = false): boolean => {
      if (!guardSectionWritable(activeSection, interactive)) return false
      const curDocId = docRef.current?.id
      if (!curDocId) return false
      const rawTargets = pruneTopPaths(
        selectedPathsRef.current.length ? selectedPathsRef.current : selectedPathRef.current ? [selectedPathRef.current] : [],
      )
      if (!rawTargets.length) return false
      if (!interactive) finishInteractiveGestureRef.current()
      const baseLayers =
        interactive &&
        pendingInteractiveRef.current?.docId === curDocId &&
        pendingInteractiveRef.current?.section === activeSection
          ? pendingInteractiveRef.current.layers
          : layersBySectionRef.current[activeSection] || []
      const targets = allowLocked ? rawTargets : rawTargets.filter((p) => !lockedPath(baseLayers, p))
      if (!targets.length) {
        if (!interactive) notify('该图层已锁定，请先解锁后再编辑')
        return false
      }
      let next = baseLayers
      for (const p of targets) {
        next = updateLayerAtPath(next, p, (node) => updater(node, p))
      }
      if (interactive && bakerRef.current) {
        if (
          !gestureBaseRef.current ||
          gestureBaseRef.current.docId !== curDocId ||
          gestureBaseRef.current.section !== activeSection
        ) {
          gestureBaseRef.current = {
            docId: curDocId,
            section: activeSection,
            layers: [...(layersBySectionRef.current[activeSection] || [])],
          }
        }
        pendingInteractiveRef.current = {
          docId: curDocId,
          section: activeSection,
          layers: next,
          movingPaths: targets,
          deferReactSync: 'inspector',
        }
        if (!interactiveRafRef.current) {
          interactiveRafRef.current = requestAnimationFrame(flushInteractiveFrame)
        }
      } else {
        commitSectionLayers(next, true)
      }
      return true
    },
    [activeSection, commitSectionLayers, flushInteractiveFrame, guardSectionWritable, notify],
  )
  applyBatchToSelectedPathsRef.current = applyBatchToSelectedPaths

  // FH6 Native Font 1-Click Styled Text Group Generator (outline / drop shadow / italic skew / tracking)
  const nativeTextStyleOptions = useMemo<NativeTextStyleOptions>(
    () => ({
      text: textInput,
      fontFamily: textFontFamily,
      color: textColor,
      scale: textScale,
      tracking: textTracking,
      skew: textSkewDeg,
      skewUnit: 'deg',
      strokeEnabled: textStrokeEnabled,
      strokeColor: textStrokeColor,
      strokeWidth: textStrokeWidth,
      strokeDirections: textStrokeDirections,
      autoReduceStroke: !textStrokeDirsPinned,
      shadowEnabled: textShadowEnabled,
      shadowColor: textShadowColor,
      shadowOffsetX: textShadowOffsetX,
      shadowOffsetY: textShadowOffsetY,
      shadowOpacity: textShadowOpacity,
    }),
    [
      textInput,
      textFontFamily,
      textColor,
      textScale,
      textTracking,
      textSkewDeg,
      textStrokeEnabled,
      textStrokeColor,
      textStrokeWidth,
      textStrokeDirections,
      textStrokeDirsPinned,
      textShadowEnabled,
      textShadowColor,
      textShadowOffsetX,
      textShadowOffsetY,
      textShadowOpacity,
    ],
  )

  const textAnalysis = useMemo(
    () => analyzeNativeTextStyle(nativeTextStyleOptions),
    [nativeTextStyleOptions],
  )

  const handleGenerateNativeText = () => {
    if (!guardSectionWritable(activeSection)) return
    const trimmed = textInput.trim()
    if (!trimmed) {
      notify('请先输入要生成的文字（字母或数字）')
      return
    }
    finishInteractiveGestureRef.current()
    const liveLayers = layersBySectionRef.current[activeSection] || EMPTY_LAYERS
    const built = buildStyledNativeTextGroup({
      ...nativeTextStyleOptions,
      z: liveLayers.length,
    })
    if (!built.ok) {
      notify(built.error)
      return
    }
    const cap = effectiveLimitOf(activeSection)
    if (countLayers(liveLayers) + built.layerCount > cap) {
      notify(`生成该文字组需要 ${built.layerCount} 层，将超出当前面 ${cap} 层上限`)
      return
    }

    const anchor = selectedPath && selectedPath.length > 1 ? [selectedPath[0]] : selectedPath
    const { next, insertedPath } = insertNodeAboveSelection(liveLayers, anchor, built.group)
    commitSectionLayers(next, true)
    setActiveGroupPathSync(null)
    setSelectedPath(insertedPath)
    setSelectedPaths([insertedPath])
    setStudioMode('decal')
    setDecalRightTab('props')
    const fxTags: string[] = []
    if (textStrokeEnabled) fxTags.push(`${textAnalysis.effectiveStrokeDirections}向描边`)
    if (textShadowEnabled) fxTags.push('投影')
    if (Math.abs(textSkewDeg) >= 0.5) fxTags.push(`斜度${textSkewDeg > 0 ? '+' : ''}${textSkewDeg}°`)
    const fxDesc = fxTags.length ? ` · ${fxTags.join('/')}` : ''
    notify(`已生成原生文字组「${trimmed}」（共 ${built.layerCount} 层 · ${textFontFamily}${fxDesc}）`)
  }

  const updateSelectedLayer = useCallback(
    (patch: Partial<Layer>, interactive = false, deferReactSync: boolean | 'inspector' = false) => {
      if (!guardSectionWritable(activeSection, interactive)) return
      const curDocId = docRef.current?.id
      const targetPath = selectedPathRef.current
      if (!curDocId || !targetPath) return
      const patchKeys = Object.keys(patch)
      const isLockToggleOnly = patchKeys.length === 1 && patchKeys[0] === 'locked'
      if (!interactive) finishInteractiveGestureRef.current()
      const baseLayers =
        interactive &&
        pendingInteractiveRef.current?.docId === curDocId &&
        pendingInteractiveRef.current?.section === activeSection
          ? pendingInteractiveRef.current.layers
          : layersBySectionRef.current[activeSection] || []
      if (!isLockToggleOnly && lockedPath(baseLayers, targetPath)) {
        if (!interactive) notify('该图层已锁定，请先解锁后再编辑')
        return
      }
      const next = updateLayerAtPath(baseLayers, targetPath, (l) => ({ ...l, ...patch }))
      if (interactive && bakerRef.current) {
        if (
          !gestureBaseRef.current ||
          gestureBaseRef.current.docId !== curDocId ||
          gestureBaseRef.current.section !== activeSection
        ) {
          gestureBaseRef.current = {
            docId: curDocId,
            section: activeSection,
            layers: [...(layersBySectionRef.current[activeSection] || [])],
          }
        }
        pendingInteractiveRef.current = {
          docId: curDocId,
          section: activeSection,
          layers: next,
          movingPaths: [targetPath],
          deferReactSync,
        }
        if (!interactiveRafRef.current) {
          interactiveRafRef.current = requestAnimationFrame(flushInteractiveFrame)
        }
      } else {
        commitSectionLayers(next, true)
      }
    },
    [activeSection, commitSectionLayers, flushInteractiveFrame, guardSectionWritable, notify],
  )
  updateSelectedLayerRef.current = updateSelectedLayer

  // Toggle Live Left <-> Right Real-Time Symmetry (auto-loads opposite side safely before enabling)
  const handleToggleLiveSymmetry = useCallback(
    async (on: boolean) => {
      if (!on) {
        clearAllLoadedSymIds()
        setLiveSymmetry(false)
        notify('已关闭实时左右对称')
        return
      }
      const target = MIRROR_PAIRS[activeSection]
      const targetDocId = docRef.current?.id
      const capturedLoadSeq = loadSeqRef.current
      if (!targetDocId || !target) return
      if (!isSectionLoadedRef(target)) {
        const ok = await fetchSectionLayers(target, false)
        if (docRef.current?.id !== targetDocId || loadSeqRef.current !== capturedLoadSeq) return
        if (!ok || !isSectionLoadedRef(target)) {
          notify(`读取${SECTION_LABELS[target]}失败，暂无法开启实时对称`)
          return
        }
      }
      if (docRef.current?.id !== targetDocId || loadSeqRef.current !== capturedLoadSeq) return
      setLiveSymmetry(true)
      notify(
        keepMirrorOrientationRef.current
          ? `已开启实时对称（${SECTION_SHORT_LABELS[activeSection]} ↔ ${SECTION_SHORT_LABELS[target]} · 正向不倒字）`
          : `已开启实时对称（${SECTION_SHORT_LABELS[activeSection]} ↔ ${SECTION_SHORT_LABELS[target]} · 镜面联动）`,
      )
    },
    [activeSection, clearAllLoadedSymIds, fetchSectionLayers, isSectionLoadedRef, notify],
  )

  // Experimental Direct 3D Cross-Seam Projection: clone & affine-align onto touched adjacent sections
  const applyCrossSeamFits = useCallback(
    async (
      sourceNode: Layer,
      sourceSection: SectionId,
      fits: CrossSeamSectionFit[],
      undoAnchor: Layer[] | null,
      explicitNotifyWhenNone: boolean,
    ) => {
      const targetDocId = docRef.current?.id
      const capturedLoadSeq = loadSeqRef.current
      if (!targetDocId) return
      const otherFits = fits.filter((f) => f.section !== sourceSection)
      if (!otherFits.length) {
        if (explicitNotifyWhenNone) {
          notify('当前贴纸未触及相邻分区接缝（可将其移近车顶/车窗边线或调整 3D 视角后重试）')
        }
        return
      }

      const unloadedSections = Array.from(
        new Set(otherFits.map((f) => f.section).filter((sec) => !isSectionLoadedRef(sec))),
      )
      if (unloadedSections.length > 0) {
        await Promise.all(unloadedSections.map((sec) => fetchSectionLayers(sec, false)))
      }
      // Abort cleanly if doc switched, reloaded, save started, or undo anchor was popped while awaiting
      if (
        docRef.current?.id !== targetDocId ||
        loadSeqRef.current !== capturedLoadSeq ||
        savingRef.current ||
        (undoAnchor && !(undoRef.current[sourceSection] || []).includes(undoAnchor))
      ) {
        return
      }

      const cleanSource = stripTransientLayerFields([sourceNode])[0]
      const addCount = countLayers([cleanSource])
      const nextBySection: Partial<Record<SectionId, Layer[]>> = {}
      const deltaBySection = new Map<SectionId, PairedLayerOp[]>()
      const appliedSections: SectionId[] = []

      for (const fit of otherFits) {
        if (!isSectionLoadedRef(fit.section)) continue
        const targetLayers = nextBySection[fit.section] ?? layersBySectionRef.current[fit.section] ?? []
        const cap = effectiveLimitOf(fit.section)
        if (countLayers(targetLayers) + addCount > cap) continue
        const clone = cloneTreePreservingSprites([cleanSource], [], new Set())[0]
        const ok = applyProjectedMatrix(clone, new DOMMatrix(fit.matrix))
        if (!ok) continue
        const txId = genTxId()
        ;(clone as Layer & { __txId?: string }).__txId = txId
        clone.z = targetLayers.length
        if (clone.name && !clone.name.includes('跨缝')) {
          clone.name = `${clone.name} · 跨缝`.slice(0, 80)
        }
        const nextTarget = [...targetLayers, clone]
        nextBySection[fit.section] = nextTarget
        const ops = deltaBySection.get(fit.section) || []
        ops.push({
          uid: txId,
          prevNode: null,
          nextNode: clone,
          nextIndex: targetLayers.length,
        })
        deltaBySection.set(fit.section, ops)
        if (!appliedSections.includes(fit.section)) appliedSections.push(fit.section)
      }

      if (appliedSections.length > 0) {
        layersBySectionRef.current = { ...layersBySectionRef.current, ...nextBySection }
        setLayersBySection((prev) => ({ ...prev, ...nextBySection }))
        const bakeJobs: Array<Promise<unknown>> = []
        for (const sec of appliedSections) {
          markSectionDirty(sec)
          if (bakerRef.current && nextBySection[sec]) {
            bakeJobs.push(bakerRef.current.bakeSection(sec, nextBySection[sec]!))
          }
        }
        if (bakeJobs.length > 0) {
          void Promise.all(bakeJobs)
            .then(() => {
              if (docRef.current?.id === targetDocId) {
                showroomRef.current?.refresh()
                setBakeVersion((v) => v + 1)
              }
            })
            .catch(() => {})
        }

        let anchor = undoAnchor
        if (!anchor) {
          // Create a lightweight undo anchor on sourceSection so Ctrl+Z atomically removes all projected twins
          const snap = [...(layersBySectionRef.current[sourceSection] || [])]
          const stack = undoRef.current[sourceSection] || []
          stack.push(snap)
          if (stack.length > 40) stack.shift()
          undoRef.current[sourceSection] = stack
          redoRef.current[sourceSection] = []
          if (sourceSection === activeSectionRef.current) {
            syncHistoryCounts(sourceSection)
          }
          anchor = snap
        }
        const newDeltas: PairedSectionDelta[] = Array.from(deltaBySection.entries()).map(([section, ops]) => ({
          docId: targetDocId,
          section,
          ops,
        }))
        const existing = pairedUndoRef.current.get(anchor) || []
        pairedUndoRef.current.set(anchor, [...existing, ...newDeltas])
        setPaletteEpoch((v) => v + 1)
        const labels = [sourceSection, ...appliedSections].map((s) => SECTION_SHORT_LABELS[s]).join(' · ')
        notify(`跨接缝同步投影至 ${labels}（${appliedSections.length + 1} 面已对齐，Ctrl+Z 可一键撤回）`)
      } else if (explicitNotifyWhenNone) {
        notify('相邻分区已达层数上限或读取未就绪，未生成跨缝副本')
      }
    },
    [effectiveLimitOf, fetchSectionLayers, isSectionLoadedRef, markSectionDirty, notify, syncHistoryCounts],
  )

  // Mirror Left <-> Right or Glass_Left <-> Glass_Right
  const handleMirror = async (modeOverride?: 'append' | 'replace') => {
    const target = MIRROR_PAIRS[activeSection]
    if (!doc || !target) return
    if (kitApplyingRef.current) {
      notify('正在切换外观改件，请稍候再执行镜像')
      return
    }
    if (!guardSectionWritable(activeSection)) return
    const topSel = pruneTopPaths(selectedPaths.length ? selectedPaths : selectedPath ? [selectedPath] : [])
    const effectiveMode: 'append' | 'replace' = modeOverride ?? (topSel.length ? 'append' : 'replace')
    if (effectiveMode === 'replace') {
      const targetCount = sectionCountOf(target)
      if (targetCount > 0) {
        const confirmed = window.confirm(
          `${SECTION_LABELS[target]}当前已有 ${targetCount} 个图层，整面镜像将覆盖替换对侧所有图层，确认继续吗？`,
        )
        if (!confirmed) return
      }
    }
    const targetDocId = doc.id
    const sourceSection = activeSection
    const capturedLoadSeq = loadSeqRef.current
    const saved = await handleSaveAll()
    if (!saved || docRef.current?.id !== targetDocId || loadSeqRef.current !== capturedLoadSeq) return
    const prevTargetSnap = isSectionLoadedRef(target)
      ? [...(layersBySectionRef.current[target] || [])]
      : null
    setBusy(true)
    try {
      const res = await mirrorLiverySection(saved.id, {
        revision: saved.revision,
        from_section: sourceSection,
        to_section: target,
        mode: effectiveMode,
        layer_paths: topSel.length ? topSel : undefined,
        preserve_group_orientation: keepMirrorOrientation,
        allow_ultra_layers: ultraMode,
      })
      if (docRef.current?.id !== targetDocId || loadSeqRef.current !== capturedLoadSeq) return
      const updated = mergeSectionWriteIntoDoc(saved, res)
      docRef.current = updated
      setDoc(updated)
      const mirroredLayers = Array.isArray(res.layers)
        ? res.layers
        : (await getLiverySection(saved.id, target)).layers || []
      if (docRef.current?.id !== targetDocId || loadSeqRef.current !== capturedLoadSeq) return
      if (prevTargetSnap !== null) {
        const targetUndo = undoRef.current[target] || []
        targetUndo.push(prevTargetSnap)
        if (targetUndo.length > 40) targetUndo.shift()
        undoRef.current[target] = targetUndo
        redoRef.current[target] = []
        if (activeSectionRef.current === target) syncHistoryCounts(target)
      }
      clearAllLoadedSymIds([sourceSection])
      layersBySectionRef.current = { ...layersBySectionRef.current, [target]: mirroredLayers }
      setLayersBySection((prev) => ({ ...prev, [target]: mirroredLayers }))
      sectionStatusRef.current = { ...sectionStatusRef.current, [target]: { status: 'loaded' } }
      setSectionStatus((prev) => ({ ...prev, [target]: { status: 'loaded' } }))
      setPaletteEpoch((v) => v + 1)
      if (bakerRef.current) {
        try {
          await bakerRef.current.bakeSection(target, mirroredLayers)
          if (docRef.current?.id !== targetDocId || loadSeqRef.current !== capturedLoadSeq) return
          showroomRef.current?.refresh()
        } catch {}
      }
      if (docRef.current?.id !== targetDocId || loadSeqRef.current !== capturedLoadSeq) return
      const actionDesc = effectiveMode === 'append' ? '镜像追加到' : '整面镜像到'
      notify(
        keepMirrorOrientation
          ? `已${actionDesc} ${SECTION_LABELS[target]}（保持文字/子组正向）`
          : `已${actionDesc} ${SECTION_LABELS[target]}`,
      )
    } catch (err) {
      if (docRef.current?.id === targetDocId && loadSeqRef.current === capturedLoadSeq) {
        notify(err instanceof Error ? err.message : '镜像失败')
      }
    } finally {
      if (loadSeqRef.current === capturedLoadSeq) setBusy(false)
    }
  }

  // Export active section (or selected layer) to Vinyl Library / ZIP (handles both <=3K single pack & 30K auto-split groups!)
  const handleExportSection = async (onlySelected: boolean) => {
    if (!doc || busyRef.current || savingRef.current || kitApplyingRef.current) return
    const targetDocId = doc.id
    const capturedLoadSeq = loadSeqRef.current
    const saved = await handleSaveAll()
    if (!saved || docRef.current?.id !== targetDocId || loadSeqRef.current !== capturedLoadSeq) return
    if (busyRef.current || savingRef.current || kitApplyingRef.current) return
    setBusy(true)
    try {
      const topSel = onlySelected
        ? pruneTopPaths(selectedPaths.length ? selectedPaths : selectedPath ? [selectedPath] : [])
        : []
      const res = await exportLiverySection(saved.id, {
        revision: saved.revision,
        section: activeSection,
        layer_paths: topSel.length ? topSel : undefined,
      })
      if (docRef.current?.id !== targetDocId || loadSeqRef.current !== capturedLoadSeq) return
      let raw: Uint8Array | null = null
      if (typeof res?.zip_base64 === 'string' && res.zip_base64.length > 0) {
        raw = decodeBase64ToBytes(res.zip_base64)
      } else if (typeof res?.download_url === 'string' && res.download_url.length > 0) {
        raw = await bytes(res.download_url)
      }
      if (docRef.current?.id !== targetDocId || loadSeqRef.current !== capturedLoadSeq) return
      if (!raw) throw new Error('未能生成可下载的贴图包数据')
      const filename = res?.filename || `${saved.name}-${SECTION_LABELS[activeSection]}.zip`
      const rawBytes = new Uint8Array(raw)
      if (inHost) {
        const savedPath = await saveFile(filename, rawBytes)
        if (!savedPath) return
      } else {
        const blob = new Blob([rawBytes], { type: 'application/zip' })
        const a = document.createElement('a')
        a.href = URL.createObjectURL(blob)
        a.download = filename
        a.click()
        setTimeout(() => URL.revokeObjectURL(a.href), 4000)
      }
      if (typeof res?.count === 'number' && res.count > 1) {
        notify(`已将 ${res.layers ?? ''} 层自动切分为 ${res.count} 组带对齐锚点的贴图包（ZIP），可直接导入游戏`)
      } else {
        notify(onlySelected ? '已将所选图层存为贴图组 ZIP，可直接拖入贴图库或导入游戏' : `已将「${SECTION_LABELS[activeSection]}」存为独立贴图组 ZIP`)
      }
    } catch (err) {
      if (docRef.current?.id === targetDocId && loadSeqRef.current === capturedLoadSeq) {
        notify(err instanceof Error ? err.message : '存为贴图组失败')
      }
    } finally {
      if (loadSeqRef.current === capturedLoadSeq) setBusy(false)
    }
  }

  // Send active section (or selected group/layers) straight into 贴图编辑器 for deep 2D precision work!
  const handleSendTo2DEditor = async () => {
    if (!doc || busyRef.current || savingRef.current || kitApplyingRef.current) return
    if (!pageAvailable('06', settings)) {
      notify('请先在设置中启用「贴图编辑器」模块')
      return
    }
    if (!guardSectionWritable(activeSection)) return
    const targetDocId = doc.id
    const capturedLoadSeq = loadSeqRef.current
    const saved = await handleSaveAll()
    if (!saved || docRef.current?.id !== targetDocId || loadSeqRef.current !== capturedLoadSeq) return
    const topSel = pruneTopPaths(selectedPaths.length ? selectedPaths : selectedPath ? [selectedPath] : [])
    const onlySel = topSel.length > 0
    externalEditPendingRef.current = { docId: saved.id, baseRevision: saved.revision }
    openEditor({
      kind: 'livery_layers',
      document_id: saved.id,
      section: activeSection,
      livery_revision: saved.revision,
      ...(onlySel ? { layer_paths: topSel } : {}),
    })
    notify(
      onlySel
        ? '已将所选图层无损送入「贴图编辑器」，精修后可一键贴回 3D 车身'
        : `已将「${SECTION_LABELS[activeSection]}」整面无损送入「贴图编辑器」精修`,
    )
  }

  // Collect currently loaded sections for pre-writeback factory preflight inspection
  const collectPreflightSections = useCallback((): Record<string, Layer[]> => {
    const out: Record<string, Layer[]> = {}
    for (const [sec, layers] of Object.entries(layersBySectionRef.current)) {
      if (isSectionLoadedRef(sec as SectionId) && Array.isArray(layers)) out[sec] = layers
    }
    return out
  }, [isSectionLoadedRef])

  // Collect any non-empty or error-state sections that are still not loaded so preflight never skips them silently
  const collectUnloadedPreflightSections = useCallback((): UnloadedSectionInfo[] => {
    const curDoc = docRef.current
    if (!curDoc?.sections) return []
    const allSecs = Array.from(
      new Set<SectionId>([
        ...ORDERED_SECTIONS,
        ...(Object.keys(curDoc.sections) as SectionId[]),
      ]),
    )
    const unloaded: UnloadedSectionInfo[] = []
    for (const sec of allSecs) {
      if (isSectionLoadedRef(sec)) continue
      const metaCount = Math.max(0, Math.round(Number(curDoc.sections?.[sec]?.layer_count ?? 0)))
      const st = sectionStatusRef.current[sec]
      if (metaCount > 0 || st?.status === 'error') {
        unloaded.push({
          section: sec,
          layerCount: metaCount,
          reason:
            st?.status === 'error'
              ? st.error || '读取该面图层失败'
              : st?.status === 'loading'
                ? '仍在加载中'
                : '未能加载该面图层',
        })
      }
    }
    return unloaded
  }, [isSectionLoadedRef])

  const runCurrentPreflightReport = useCallback((): PreflightReport => {
    return analyzeLiveryPreflight(collectPreflightSections(), {
      maxMode: ultraMode,
      unloadedSections: collectUnloadedPreflightSections(),
    })
  }, [collectPreflightSections, collectUnloadedPreflightSections, ultraMode])

  // Commit multi-section preflight auto-fixes cleanly into editor state, per-section undo stacks, and await 3D baker
  const applyPreflightSectionUpdates = useCallback(
    async (nextSections: Record<string, Layer[]>, touchedKeys: string[]) => {
      finishInteractiveGestureRef.current()
      const targetDocId = docRef.current?.id
      const capturedLoadSeq = loadSeqRef.current
      const patch: Partial<Record<SectionId, Layer[]>> = {}
      const bakeJobs: Array<Promise<unknown>> = []
      let touchedActive = false

      for (const rawKey of touchedKeys) {
        const sec = rawKey as SectionId
        if (!isSectionLoadedRef(sec)) continue
        const nextLayers = nextSections[rawKey]
        if (!Array.isArray(nextLayers)) continue
        const prevLayers = layersBySectionRef.current[sec] || []
        const snap = [...prevLayers]
        if (sec === activeSectionRef.current) recordSnapSelection(snap)
        const stack = undoRef.current[sec] || []
        stack.push(snap)
        if (stack.length > 40) stack.shift()
        undoRef.current[sec] = stack
        redoRef.current[sec] = []
        patch[sec] = nextLayers
        markSectionDirty(sec)
        if (sec === activeSectionRef.current) touchedActive = true
        if (bakerRef.current) {
          bakeJobs.push(bakerRef.current.bakeSection(sec, nextLayers))
        }
      }

      if (Object.keys(patch).length > 0) {
        layersBySectionRef.current = { ...layersBySectionRef.current, ...patch }
        setLayersBySection((prev) => ({ ...prev, ...patch }))
        setPaletteEpoch((v) => v + 1)
        if (touchedActive) {
          setSelectedPath(null)
          setSelectedPaths([])
          setActiveGroupPathSync(null)
          syncHistoryCounts(activeSectionRef.current)
        }
        if (bakeJobs.length > 0) {
          setBusy(true)
          try {
            await Promise.all(bakeJobs)
            if (docRef.current?.id === targetDocId && loadSeqRef.current === capturedLoadSeq) {
              showroomRef.current?.refresh()
              setBakeVersion((v) => v + 1)
            }
          } catch {
            // Keep committed layers even if transient bake fails
          } finally {
            if (loadSeqRef.current === capturedLoadSeq) setBusy(false)
          }
        }
      }
      if (docRef.current?.id === targetDocId && loadSeqRef.current === capturedLoadSeq) {
        setPreflightReport(runCurrentPreflightReport())
      }
    },
    [
      isSectionLoadedRef,
      markSectionDirty,
      recordSnapSelection,
      runCurrentPreflightReport,
      setActiveGroupPathSync,
      syncHistoryCounts,
    ],
  )

  const handleCleanPreflightWaste = useCallback(async () => {
    if (busyRef.current || savingRef.current || kitApplyingRef.current) return
    const res = cleanPreflightWasteLayers(collectPreflightSections())
    if (res.removedCount <= 0) {
      setPreflightReport(runCurrentPreflightReport())
      notify('未发现需要清理的隐藏/全透明/零尺寸废层')
      return
    }
    await applyPreflightSectionUpdates(res.sections, Object.keys(res.removedBySection))
    notify(`已一键清理 ${res.removedCount.toLocaleString()} 个无效废层（支持 Ctrl+Z 撤销）`)
  }, [applyPreflightSectionUpdates, collectPreflightSections, notify, runCurrentPreflightReport])

  const handleFixPreflightMirroredText = useCallback(async () => {
    if (busyRef.current || savingRef.current || kitApplyingRef.current) return
    const res = fixMirroredTextLayers(collectPreflightSections())
    if (res.fixedCount <= 0) {
      setPreflightReport(runCurrentPreflightReport())
      notify('未发现需要翻正的镜像倒字原生文字')
      return
    }
    await applyPreflightSectionUpdates(res.sections, Object.keys(res.fixedBySection))
    notify(`已一键就地翻正 ${res.fixedCount} 组共 ${res.fixedGlyphCount} 个镜像倒字原生文字（支持 Ctrl+Z 撤销）`)
  }, [applyPreflightSectionUpdates, collectPreflightSections, notify, runCurrentPreflightReport])

  const handleRetryPreflightUnloadedSections = useCallback(async () => {
    const curDoc = docRef.current
    if (!curDoc || busyRef.current || savingRef.current || kitApplyingRef.current) return
    const targets = collectUnloadedPreflightSections().map((s) => s.section)
    if (!targets.length) {
      setPreflightReport(runCurrentPreflightReport())
      return
    }
    const targetDocId = curDoc.id
    const capturedLoadSeq = loadSeqRef.current
    setBusy(true)
    try {
      await Promise.all(targets.map((sec) => fetchSectionLayers(sec, true)))
    } finally {
      if (loadSeqRef.current === capturedLoadSeq) setBusy(false)
    }
    if (docRef.current?.id !== targetDocId || loadSeqRef.current !== capturedLoadSeq) return
    const nextReport = runCurrentPreflightReport()
    setPreflightReport(nextReport)
    if (nextReport.unloadedSections.length === 0) {
      notify('已重新读取全部未加载分区')
    } else {
      notify(`仍有 ${nextReport.unloadedSections.length} 个分区未能读取，请检查后端服务状态后重试`)
    }
  }, [collectUnloadedPreflightSections, fetchSectionLayers, notify, runCurrentPreflightReport])

  const refreshWriteModalStatus = async (
    targetDoc: { id: string; source_account?: string | null },
    preserveSelection = false,
  ) => {
    const previousAccount = preserveSelection ? writeAccount : ''
    const loseAccount = () => {
      if (previousAccount) setWriteAccountLost(true)
      setWriteAccount('')
      setWriteTarget(null)
      setWriteMode('create_new')
      setUltraWriteConfirmed(false)
    }
    writeTargetSeqRef.current += 1
    setWriteTargetsError(null)
    setWriteSourceVerified(false)
    setWriteSourceIsShared(false)
    setWriteTargetCandidates([])
    setWriteTargetsLoading(false)
    setWriteStatusLoading(true)
    setWriteGameStatus({
      access: 'unknown',
      running: null,
      canWrite: null,
      detail: '正在核实游戏运行与存档可写状态…',
    })
    const statusSeq = ++writeStatusSeqRef.current
    try {
      const [accRes, statusRes] = await Promise.all([fetchLiveryAccounts(), fetchLiveryGameStatus()])
      if (statusSeq !== writeStatusSeqRef.current || docRef.current?.id !== targetDoc.id) return
      const { accounts } = accRes
      setWriteAccounts(accounts)
      if (!accounts.length) {
        loseAccount()
        setWriteGameStatus({
          access: 'unknown', running: null, canWrite: null,
          detail: accRes.message || '未检测到可用的游戏存档账号，请检查存档目录后再试。',
        })
        return
      }
      // Rechecking a lost target must never guess a replacement, even across an empty scan.
      if (preserveSelection && (writeAccountLost || (previousAccount && !accounts.some((a) => a.key === previousAccount)))) {
        loseAccount()
        setWriteGameStatus(resolveLiveryGameWriteStatus(statusRes))
        return
      }
      const selected = previousAccount || (targetDoc.source_account
        ? accounts.find((a) => a.key === targetDoc.source_account)?.key
        : accRes.active || (accounts.length === 1 ? accounts[0].key : ''))
      setWriteTargetsLoading(!!selected)
      setWriteAccount(selected || '')
      if (preserveSelection && selected) {
        setWriteTargetReloadNonce((n) => n + 1)
      }
      setWriteGameStatus(resolveLiveryGameWriteStatus(statusRes))
    } catch {
      if (statusSeq !== writeStatusSeqRef.current || docRef.current?.id !== targetDoc.id) return
      loseAccount()
      setWriteAccounts([])
      setWriteGameStatus({
        access: 'unknown',
        running: null,
        canWrite: null,
        detail: '无法核实游戏运行与存档可写状态，已暂停写入游戏存档。',
      })
    } finally {
      if (statusSeq === writeStatusSeqRef.current && docRef.current?.id === targetDoc.id) {
        setWriteStatusLoading(false)
      }
    }
  }

  // Open write-to-game modal and auto-capture 670x376 45° showroom cover + check FH6 running status!
  const proceedOpenWriteModal = async () => {
    if (!doc) return
    if (kitApplyingRef.current) {
      notify('正在切换外观改件，请稍候再写入游戏')
      return
    }
    const thumb = showroomRef.current?.captureThumb() || ''
    setWriteThumbPreview(thumb)
    setWriteBadgedPreview('')
    setWriteAccounts([])
    setWriteAccount('')
    setWriteAccountLost(false)
    setWriteTarget(null)
    writeModeUserTouchedRef.current = false
    setWriteName((docName.trim() || doc.name).slice(0, 32))
    setWriteMode('create_new')
    setUltraWriteConfirmed(false)
    setWriteDocId(doc.id)
    await refreshWriteModalStatus(doc, false)
  }

  // Run 1-second Factory Preflight before writeback; pass silently when clean, or show actionable report modal
  const handleOpenWriteModal = async () => {
    if (!doc) return
    if (kitApplyingRef.current) {
      notify('正在切换外观改件，请稍候再写入游戏')
      return
    }
    if (busyRef.current || savingRef.current) return
    finishInteractiveGestureRef.current()

    const targetDocId = doc.id
    const capturedLoadSeq = loadSeqRef.current
    const allSecs = Array.from(
      new Set<SectionId>([
        ...ORDERED_SECTIONS,
        ...(Object.keys(doc.sections || {}) as SectionId[]),
      ]),
    )
    const missingSections = allSecs.filter((sec) => {
      if (isSectionLoadedRef(sec)) return false
      const metaCount = doc.sections?.[sec]?.layer_count ?? 0
      const st = sectionStatusRef.current[sec]?.status
      return metaCount > 0 || st === 'error'
    })

    if (missingSections.length > 0) {
      setBusy(true)
      try {
        await Promise.all(missingSections.map((sec) => fetchSectionLayers(sec, true)))
      } finally {
        if (loadSeqRef.current === capturedLoadSeq) setBusy(false)
      }
      if (docRef.current?.id !== targetDocId || loadSeqRef.current !== capturedLoadSeq) return
    }

    const report = runCurrentPreflightReport()
    if (report.issues.length === 0) {
      await proceedOpenWriteModal()
      return
    }
    setPreflightReport(report)
  }

  const handleConfirmWriteToGame = async () => {
    if (!doc || busyRef.current || savingRef.current) return
    if (kitApplyingRef.current) {
      notify('正在切换外观改件，请稍候再写入游戏')
      return
    }
    if (!writeOpen || writeTargetsLoading || !writeAccountValid || (writeMode === 'overwrite_source' && !canOverwriteSource)) {
      notify('请先核对目标存档账号和涂装槽位')
      return
    }
    if (writeGameStatus.access !== 'writable') {
      notify(writeGameStatus.detail || '当前无法确认游戏存档安全可写，已暂停写入')
      return
    }
    if (writeMode === 'replace_slot' && !selectedReplaceTarget) {
      notify('请先选择要顶替的同款实车涂装槽位')
      return
    }
    if (overNativeSections.length > 0 && !ultraMode) {
      notify('检测到超限分区，请先在「设置 → 实验室与诊断」开启 MAX | 30K，或改用导出单面贴图包')
      return
    }
    const targetDocId = doc.id
    const capturedLoadSeq = loadSeqRef.current
    const saved = await handleSaveAll()
    if (!saved || docRef.current?.id !== targetDocId || loadSeqRef.current !== capturedLoadSeq) return
    if (busyRef.current || savingRef.current || kitApplyingRef.current) return
    const paintSeqBeforeWrite = paintEditSeqRef.current
    setBusy(true)
    try {
      let coverToSubmit = activeWritePreview
      if (writeCornerBadge && writeThumbPreview && !writeBadgedPreview) {
        coverToSubmit = await renderCornerBadgedCover(writeThumbPreview)
      }
      if (docRef.current?.id !== targetDocId || loadSeqRef.current !== capturedLoadSeq) return
      const res = await writeDocumentToGame(writeAccount, {
        document_id: saved.id,
        revision: saved.revision,
        mode: writeMode,
        name: (writeName.trim() || saved.name).slice(0, 32),
        screenshot_base64: coverToSubmit || undefined,
        allow_ultra_layers: ultraMode,
        refresh_timestamp: true,
        ...(writeMode === 'replace_slot' && selectedReplaceTarget
          ? {
              target_slot: selectedReplaceTarget.slot,
              target_stamp: selectedReplaceTarget.stamp || selectedReplaceTarget.revision || undefined,
            }
          : {}),
      })
      if (docRef.current?.id !== targetDocId || loadSeqRef.current !== capturedLoadSeq) return
      const syncedPaint =
        res?.paint && docRef.current?.id === saved.id && paintEditSeqRef.current === paintSeqBeforeWrite
          ? normalizePaintState(res.paint)
          : null
      if (syncedPaint) {
        paintRef.current = syncedPaint
        setPaint(syncedPaint)
      }
      setDoc((prev) => {
        const next =
          prev && prev.id === saved.id
            ? {
                ...prev,
                revision: Number(res?.revision ?? saved.revision + 1),
                ...(syncedPaint ? { paint: syncedPaint } : {}),
                source_account: writeAccount,
                source_livery_slot: res?.slot ?? res?.source_livery_slot ?? prev.source_livery_slot,
                source_livery_guid: res?.guid ?? res?.source_livery_guid ?? prev.source_livery_guid,
                source_car_id: saved.vehicle.ordinal,
                source_revision: res?.stamp ?? res?.source_revision ?? prev.source_revision,
              }
            : prev
        if (next) docRef.current = next
        return next
      })
      setWriteDocId('')
      dispatchLiveryLibraryRefresh()
      notify(
        writeMode === 'replace_slot'
          ? res?.cleared_shared
            ? '已顶替指定同款实车槽位（旧版已备份且已自动解绑本地旧分享状态，云端作品不受影响），进游戏即可直接上车！'
            : '已顶替指定同款实车槽位（原车涂装已自动备份至织形保险箱），进游戏即可直接上车！'
          : writeMode === 'overwrite_source'
            ? res?.cleared_shared
              ? '已写回覆盖原槽位（旧版已备份并已自动解绑本地旧分享状态，云端作品不受影响）！'
              : '已安全写回覆盖原游戏涂装槽位（旧版已自动备份并刷新排序时间）！'
            : '已作为全新整车涂装写入 FH6 游戏存档！',
      )
    } catch (err) {
      if (docRef.current?.id === targetDocId && loadSeqRef.current === capturedLoadSeq) {
        notify(err instanceof Error ? err.message : '写入游戏存档失败')
      }
    } finally {
      if (loadSeqRef.current === capturedLoadSeq) setBusy(false)
    }
  }

  // Update a core paint zone slot (and keep matching decoded C_livery advanced_groups in sync)
  const updateZoneSlot = (zone: CorePaintZone, patch: Partial<PaintSlot>, interactive = false) => {
    applyPaintUpdate(
      (prev) => {
        const cur = prev[zone] || prev.body
        const nextSlot: PaintSlot = { ...cur, ...patch }
        return {
          ...prev,
          [zone]: nextSlot,
          advanced_groups: syncZoneAdvancedGroups(prev.advanced_groups, zone, nextSlot),
        }
      },
      true,
      { interactive },
    )
  }

  // Update a single decoded C_livery advanced_group hash directly (e.g., rim lip vs spokes)
  const updateAdvancedGroupHash = (hash: string, patch: Partial<PaintSlot>, interactive = false) => {
    applyPaintUpdate(
      (prev) => {
        const cur = prev.advanced_groups?.[hash] || { ...prev.body, mode: 'custom' as const }
        return {
          ...prev,
          advanced_groups: {
            ...(prev.advanced_groups || {}),
            [hash]: { ...cur, ...patch, mode: patch.mode ?? 'custom' },
          },
        }
      },
      true,
      { interactive },
    )
  }

  // Apply a swatch color to whichever Paint Studio zone/channel is currently active
  const applyPaletteColorToPaint = (hex: string) => {
    if (paintTab === 'window_tint') {
      applyPaintUpdate((p) => ({ ...p, window_tint: { ...p.window_tint, hex } }))
      return
    }
    if (paintTab === 'vinyl_finish') {
      setPaintTab('body')
      updateZoneSlot('body', { mode: 'custom', hex })
      return
    }
    if (activeAdvHash) {
      updateAdvancedGroupHash(activeAdvHash, { hex })
      return
    }
    if (activeFinishPreset.twoTone && paintColorTarget === 'highlight') {
      updateZoneSlot(paintTab, { mode: 'custom', secondary_hex: hex })
    } else {
      updateZoneSlot(paintTab, { mode: 'custom', hex })
    }
  }

  // 1-click reset active paint zone / advanced group / tint / vinyl gloss back to stock defaults
  const handleResetActivePaintToStock = () => {
    const def = defaultPaintState()
    if (activeAdvHash) {
      updateAdvancedGroupHash(activeAdvHash, {
        mode: 'stock',
        secondary_hex: null,
        finish_code: 0,
        manufacturer_color_index: -1,
      })
      notify(`已将子组「${describePaintHash(activeAdvHash)}」还原原厂默认`)
      return
    }
    if (paintTab === 'window_tint') {
      applyPaintUpdate((p) => ({ ...p, window_tint: { ...def.window_tint } }))
      notify('已将车窗贴膜还原为原厂默认')
      return
    }
    if (paintTab === 'vinyl_finish') {
      applyPaintUpdate((p) => ({ ...p, vinyl_finish: { ...def.vinyl_finish } }))
      notify('已将贴纸光泽还原为默认半光')
      return
    }
    const defSlot = def[paintTab] || def.body
    updateZoneSlot(paintTab, { ...defSlot })
    setActiveRecipeId(null)
    notify(`已将「${ZONE_SHORT_LABELS[paintTab]}」还原原厂默认`)
  }

  // Apply one of the 5 intelligent full-car paint recipes (Body + Two-Tone Flop + Hood/Wing/Mirror + Rims + Calipers + Vinyl Gloss)
  const handleApplySmartRecipe = (recipe: SmartPaintRecipe) => {
    applyPaintUpdate((prev) => applySmartPaintRecipe(prev, recipe))
    setActiveRecipeId(recipe.id)
    const bodyPreset = resolveFinishPreset(recipe.body.finish, recipe.body.finish_code)
    setFinishCat(bodyPreset.category)
    notify(`已应用「${recipe.name}」全车方案（${recipe.tag} · 贴纸光泽 ${recipe.vinylGloss > 0 ? '+' : ''}${recipe.vinylGloss.toFixed(2)}）`)
  }

  const handleQuickAdvancedStyle = (kind: 'aero_carbon' | 'trim_accent') => {
    const accentHex = semanticPalette?.roles.popAccent.hex || '#F43F5E'
    let touchedCount = 0
    applyPaintUpdate((prev) => {
      const res = applyAdvancedGroupsQuickStyle(prev, kind, accentHex)
      touchedCount = res.touched
      return res.next
    }, false)
    if (touchedCount > 0) {
      markPaintDirty()
      notify(
        kind === 'aero_carbon'
          ? `已将 ${touchedCount} 个空力/外饰子组一键切换为抛光碳纤`
          : `已为 ${touchedCount} 个外饰点缀子组一键套用点睛色 ${accentHex}`,
      )
    } else {
      notify(
        kind === 'aero_carbon'
          ? '当前车型暂无可一键切换为碳纤的空力/外饰漆面子组'
          : '当前车型暂无可一键套用点睛色的外饰漆面子组',
      )
    }
  }

  const handlePickShapeFromBank = (id: number) => {
    setActiveShapeId(id)
    recordRecentShape(id)
    const zh = getShapeZhName(id)
    if (tool === 'draw' || tool === 'mask') {
      notify(`已切换盖印形状「${zh}」，点击 3D 车身曲面即可落笔`)
    } else {
      handleAddShape(id, zh)
    }
  }

  const handleReplaceShapeFromBank = (id: number) => {
    if (!guardSectionWritable(activeSection)) return
    finishInteractiveGestureRef.current()
    const liveLayers = layersBySectionRef.current[activeSection] || EMPTY_LAYERS
    const liveSel = selectedPath ? lookup(liveLayers, selectedPath) : null
    if (!selectedPath || !liveSel || liveSel.type === 'group') {
      notify('请先选中一个普通图层，再 Shift+点击 或右键替换形状')
      return
    }
    if (lockedPath(liveLayers, selectedPath)) {
      notify('该图层已锁定，请先解锁后再编辑')
      return
    }
    recordRecentShape(id)
    setActiveShapeId(id)
    const zh = getShapeZhName(id)
    updateSelectedLayer({ type: id, name: zh, native_word: 0 }, false)
    notify(`已替换为形状「${zh}」`)
  }

  const handleShowroomError = useCallback(
    (msg: string) => {
      notify(`3D 展厅模型加载失败：${msg}`)
    },
    [notify],
  )

  // Handle clicking on 3D car surface (select/position vs draw/mask stamp on 3D car curves!)
  const activeGizmoBox = useMemo<GizmoLayerBox | null>(
    () => computeGizmoLayerBox(currentLayers, selectedPath, selectedPaths),
    [computeGizmoLayerBox, currentLayers, selectedPath, selectedPaths],
  )

  const handleGizmoMultiMoveStart = useCallback((): boolean => {
    if (!guardSectionWritable(activeSection)) return false
    const curDocId = docRef.current?.id
    const liveLayers =
      pendingInteractiveRef.current?.docId === curDocId &&
      pendingInteractiveRef.current?.section === activeSection
        ? pendingInteractiveRef.current.layers
        : layersBySectionRef.current[activeSection] || EMPTY_LAYERS
    const topTargets = pruneTopPaths(selectedPathsRef.current)
    const unlockedTargets = topTargets.filter((p) => !lockedPath(liveLayers, p))
    if (!unlockedTargets.length) {
      notify('所选图层已锁定，请先解锁后再编辑')
      return false
    }
    const origins = new Map<
      string,
      { x: number; y: number; parentInv?: [number, number, number, number] }
    >()
    for (const p of unlockedTargets) {
      const n = lookup(liveLayers, p)
      if (!n) continue
      let parentInv: [number, number, number, number] | undefined
      if (p.length > 1) {
        const inv = parentMatrix(liveLayers, p).inverse()
        if (Number.isFinite(inv.a)) {
          parentInv = [inv.a, inv.b, inv.c, inv.d]
        }
      }
      origins.set(pathKey(p), { x: n.x ?? 0, y: n.y ?? 0, parentInv })
    }
    if (!origins.size) return false
    gizmoMultiDragOriginsRef.current = origins
    return true
  }, [activeSection, guardSectionWritable, notify])

  const handleGizmoMultiMove = useCallback(
    (dxEd: number, dyEd: number) => {
      const origins = gizmoMultiDragOriginsRef.current
      if (!origins || !origins.size) return
      applyBatchToSelectedPaths((node, path) => {
        const orig = origins.get(pathKey(path))
        if (!orig) return node
        let lx = dxEd
        let ly = dyEd
        if (orig.parentInv) {
          const [ia, ib, ic, id] = orig.parentInv
          lx = ia * dxEd + ic * dyEd
          ly = ib * dxEd + id * dyEd
        }
        return {
          ...node,
          x: Number((orig.x + lx).toFixed(1)),
          y: Number((orig.y + ly).toFixed(1)),
        }
      }, true)
    },
    [applyBatchToSelectedPaths],
  )

  const handleProjectSelectedAcrossSeams = useCallback(() => {
    if (!crossSeamEnabled || !selectedLayer || !selectedPath || viewMode === '2d') return
    if (!guardSectionWritable(activeSection)) return
    const worldMat = parentMatrix(currentLayers, selectedPath).multiply(localMatrix(selectedLayer))
    const decomposed = decomposeWorldPose(worldMat, selectedLayer)
    const [halfW, halfH] = estimateLayerHalfExtents(selectedLayer)
    const fits =
      showroomRef.current?.projectDecalAcrossSeams({
        section: activeSection,
        x: decomposed.x,
        y: decomposed.y,
        sx: decomposed.sx,
        sy: decomposed.sy,
        rot: decomposed.rot,
        skew: selectedLayer.type === 'group' ? 0 : selectedLayer.skew ?? 0,
        halfW,
        halfH,
        worldMatrix: [worldMat.a, worldMat.b, worldMat.c, worldMat.d, worldMat.e, worldMat.f],
      }) || []
    void applyCrossSeamFits(selectedLayer, activeSection, fits, null, true)
  }, [activeSection, applyCrossSeamFits, crossSeamEnabled, currentLayers, guardSectionWritable, selectedLayer, selectedPath, viewMode])

  const handleGizmoPatch = useCallback(
    (patch: GizmoPatch) => {
      const curDocId = docRef.current?.id
      const targetPath = selectedPathRef.current
      if (targetPath && targetPath.length > 1) {
        const liveLayers =
          pendingInteractiveRef.current?.docId === curDocId &&
          pendingInteractiveRef.current?.section === activeSection
            ? pendingInteractiveRef.current.layers
            : layersBySectionRef.current[activeSection] || EMPTY_LAYERS
        const liveNode = lookup(liveLayers, targetPath)
        if (liveNode) {
          const pm = parentMatrix(liveLayers, targetPath)
          const inv = pm.inverse()
          if (Number.isFinite(inv.a)) {
            const curWorld = decomposeWorldPose(pm.multiply(localMatrix(liveNode)), liveNode)
            const localPatch: Partial<Layer> = {}
            if (patch.x !== undefined || patch.y !== undefined) {
              const pt = inv.transformPoint({
                x: patch.x ?? curWorld.x,
                y: patch.y ?? curWorld.y,
              })
              localPatch.x = Number(pt.x.toFixed(1))
              localPatch.y = Number(pt.y.toFixed(1))
            }
            if (patch.sx !== undefined || patch.sy !== undefined || patch.rot !== undefined) {
              const targetWorld = localMatrix({
                x: curWorld.x,
                y: curWorld.y,
                sx: patch.sx ?? curWorld.sx,
                sy: patch.sy ?? curWorld.sy,
                rot: patch.rot ?? curWorld.rot,
                skew: 0,
              })
              const nextLocal = decomposeWorldPose(inv.multiply(targetWorld), liveNode)
              if (patch.sx !== undefined) localPatch.sx = Number(nextLocal.sx.toFixed(3))
              if (patch.sy !== undefined) localPatch.sy = Number(nextLocal.sy.toFixed(3))
              if (patch.rot !== undefined) localPatch.rot = Number(nextLocal.rot.toFixed(1))
            }
            updateSelectedLayer(localPatch, true, true)
            return
          }
        }
      }
      updateSelectedLayer(patch, true, true)
    },
    [activeSection, updateSelectedLayer],
  )

  const handleGizmoAltClone = useCallback((): boolean => {
    if (!guardSectionWritable(activeSection)) return false
    const curDocId = docRef.current?.id
    const activePath = selectedPathRef.current
    if (!curDocId || !activePath) return false
    const curLayers =
      pendingInteractiveRef.current?.docId === curDocId &&
      pendingInteractiveRef.current?.section === activeSection
        ? pendingInteractiveRef.current.layers
        : layersBySectionRef.current[activeSection] || EMPTY_LAYERS
    if (lockedPath(curLayers, activePath)) {
      notify('该图层已锁定，请先解锁后再编辑')
      return false
    }
    const node = lookup(curLayers, activePath)
    if (!node) return false
    const cap = effectiveLimitOf(activeSection)
    if (countLayers(curLayers) + countLayers([node]) > cap) {
      notify(`复制后将超出当前面 ${cap} 层上限`)
      return false
    }
    const res = duplicateLayerPaths(curLayers, [activePath])
    if (!res || !res.duplicatedPaths.length) return false
    const clonePath = res.duplicatedPaths[res.duplicatedPaths.length - 1]
    const cleanedNext = updateLayerAtPath(res.next, clonePath, (n) => stripTransientLayerFields([n])[0])
    const clonedNode = lookup(cleanedNext, clonePath)
    if (node.type === 'group' && clonedNode?.type === 'group') {
      cloneGroupSpriteCache(node.children, clonedNode.children)
    }
    // Capture pre-clone snapshot in gestureBaseRef without pushing a separate undo commit (1 atomic undo for clone+move)
    if (
      !gestureBaseRef.current ||
      gestureBaseRef.current.docId !== curDocId ||
      gestureBaseRef.current.section !== activeSection
    ) {
      gestureBaseRef.current = {
        docId: curDocId,
        section: activeSection,
        layers: [...curLayers],
      }
    }
    // Update refs synchronously so the very next pointermove frame drags the newly cloned layer
    layersBySectionRef.current = { ...layersBySectionRef.current, [activeSection]: cleanedNext }
    pendingInteractiveRef.current = {
      docId: curDocId,
      section: activeSection,
      layers: cleanedNext,
      movingPaths: [clonePath],
    }
    selectedPathRef.current = clonePath
    selectedPathsRef.current = [clonePath]
    setLayersBySection((prev) => ({ ...prev, [activeSection]: cleanedNext }))
    markSectionDirty(activeSection)
    setSelectedPath(clonePath)
    setSelectedPaths([clonePath])
    return true
  }, [activeSection, effectiveLimitOf, guardSectionWritable, markSectionDirty, notify])

  const handleSurfaceContextMenu = useCallback(
    (hit: SurfacePickHit, clientX: number, clientY: number) => {
      if (studioMode !== 'decal') return
      const secLayers = layersBySectionRef.current[hit.section] || []
      const { items, directHitCount } = hitTestSectionLayers(secLayers, hit.x, hit.y)
      if (!items.length) return
      setLayerCtxMenu(null)
      setSurfaceCtxMenu({
        x: clientX,
        y: clientY,
        section: hit.section,
        items,
        directHitCount,
      })
    },
    [studioMode],
  )

  const handleSplitCameraSectionHint = useCallback(
    (hinted: SectionId) => {
      if (viewMode !== 'split' || studioMode !== 'decal') return
      if (hinted === activeSection) return
      if (!layout?.sections?.some((s) => s.id === hinted && s.available)) return
      finishInteractiveGestureRef.current()
      setActiveGroupPathSync(null)
      skipNextCameraFocusRef.current = true
      setActiveSection(hinted)
      setSelectedPath(null)
      setSelectedPaths([])
      const st = sectionStatusRef.current[hinted]
      if (!st || st.status === 'unloaded') {
        void fetchSectionLayers(hinted, false)
      }
    },
    [viewMode, studioMode, activeSection, layout, fetchSectionLayers, setActiveGroupPathSync],
  )

  const tryDrillIntoGroupAt = useCallback(
    (edX: number, edY: number): 'drilled' | 'hit-leaf' | 'blank' => {
      const liveLayers = layersBySectionRef.current[activeSection] || EMPTY_LAYERS
      const pickRes = findLayerAtPointInScope(
        liveLayers,
        edX,
        edY,
        activeGroupPathRef.current,
        false,
      )
      if (!pickRes) return 'blank'
      const targetNode = lookup(liveLayers, pickRes.path)
      if (
        targetNode &&
        targetNode.type === 'group' &&
        !targetNode.hidden &&
        !lockedPath(liveLayers, pickRes.path) &&
        Array.isArray(targetNode.children) &&
        targetNode.children.length > 0
      ) {
        const groupWorldMat = parentMatrix(liveLayers, pickRes.path).multiply(localMatrix(targetNode))
        const childHit = findDirectChildAtPoint(
          targetNode.children,
          groupWorldMat,
          pickRes.path,
          edX,
          edY,
          false,
        )
        if (childHit) {
          finishInteractiveGestureRef.current()
          setActiveGroupPathSync(pickRes.path)
          selectedPathRef.current = childHit
          selectedPathsRef.current = [childHit]
          setSelectedPath(childHit)
          setSelectedPaths([childHit])
          triggerSelectionFlash(pathKey(childHit))
          return 'drilled'
        }
      }
      if (pickRes.exitedGroup) {
        finishInteractiveGestureRef.current()
        setActiveGroupPathSync(null)
        selectedPathRef.current = pickRes.path
        selectedPathsRef.current = [pickRes.path]
        setSelectedPath(pickRes.path)
        setSelectedPaths([pickRes.path])
        triggerSelectionFlash(pathKey(pickRes.path))
      }
      return 'hit-leaf'
    },
    [activeSection, setActiveGroupPathSync, triggerSelectionFlash],
  )

  const handle3DSurfaceClick = useCallback(
    (hit: SurfacePickHit) => {
      if (studioMode !== 'decal') return
      // Clicking another face after orbiting:
      // - If user clicked directly on a decal on that other face (or that face has unloaded decals),
      //   switch the top section capsule WITHOUT resetting camera (`keepCamera: true`) and select that decal!
      // - If user clicked blank paint on an adjacent face near a panel edge, just clear selection (no accidental face jump).
      if (hit.section !== activeSection) {
        if (tool === 'draw' || tool === 'mask') {
          notify(`当前正在编辑「${SECTION_LABELS[activeSection]}」，双击「${SECTION_LABELS[hit.section]}」或从顶部切换后再添加图形`)
          return
        }
        if (hit.shiftKey) return
        const otherSt = sectionStatusRef.current[hit.section]
        const otherLoaded = otherSt && otherSt.status !== 'unloaded'
        const otherLayers = layersBySectionRef.current[hit.section] || EMPTY_LAYERS
        const otherHasLayers = otherLoaded
          ? Boolean(findLayerAtPoint(otherLayers, hit.x, hit.y, Boolean(hit.ctrlKey)))
          : Number(docRef.current?.sections?.[hit.section]?.layer_count ?? 0) > 0
        if (otherHasLayers) {
          void selectSection(hit.section, {
            keepCamera: true,
            pickPoint: { x: hit.x, y: hit.y, ctrlKey: Boolean(hit.ctrlKey) },
          })
          return
        }
        if (activeGroupPathRef.current || selectedPathRef.current || selectedPathsRef.current.length) {
          finishInteractiveGestureRef.current()
          setActiveGroupPathSync(null)
          selectedPathRef.current = null
          selectedPathsRef.current = []
          setSelectedPath(null)
          setSelectedPaths([])
        }
        return
      }
      if (tool === 'draw' || tool === 'mask') {
        const quick = QUICK_SHAPES.find((s) => s.id === activeShapeId)
        const stamped = handleAddShape(activeShapeId, quick?.name || getShapeZhName(activeShapeId), {
          x: hit.x,
          y: hit.y,
          isMask: tool === 'mask',
        })
        if (stamped && crossSeamEnabled && crossSeamMode && tool === 'draw') {
          const m = localMatrix(stamped)
          const fits =
            showroomRef.current?.projectDecalAcrossSeams({
              section: hit.section,
              x: hit.x,
              y: hit.y,
              sx: stamped.sx ?? 1,
              sy: stamped.sy ?? 1,
              rot: stamped.rot ?? 0,
              skew: stamped.skew ?? 0,
              halfW: 60,
              halfH: 60,
              worldMatrix: [m.a, m.b, m.c, m.d, m.e, m.f],
            }) || []
          void applyCrossSeamFits(stamped, hit.section, fits, lastUndoSnapRef.current, false)
        }
        // Auto-return to select mode after stamping once unless Shift is held (prevents accidental repeat stamping)
        if (!hit.shiftKey) setTool('select')
        return
      }
      // Select mode: click a decal to select it (Shift+click toggles multi-select; Ctrl+click penetrates groups);
      // click blank paint to deselect & exit active group scope. Never teleport the previously selected layer!
      const liveLayers = layersBySectionRef.current[activeSection] || EMPTY_LAYERS
      const pickRes = findLayerAtPointInScope(
        liveLayers,
        hit.x,
        hit.y,
        activeGroupPathRef.current,
        Boolean(hit.ctrlKey),
      )
      if (hit.shiftKey) {
        if (!pickRes) return
        finishInteractiveGestureRef.current()
        if (pickRes.exitedGroup) {
          setActiveGroupPathSync(null)
        }
        const curList = selectedPathsRef.current.length
          ? selectedPathsRef.current
          : selectedPathRef.current
            ? [selectedPathRef.current]
            : []
        const { next, primary, added } = toggleSelectionPaths(curList, pickRes.path)
        selectedPathRef.current = primary
        selectedPathsRef.current = next
        setSelectedPath(primary)
        setSelectedPaths(next)
        if (added) {
          triggerSelectionFlash(pathKey(pickRes.path))
        }
        return
      }
      if (pickRes) {
        finishInteractiveGestureRef.current()
        if (pickRes.exitedGroup) {
          setActiveGroupPathSync(null)
        }
        const prevKey = pathKey(selectedPathRef.current)
        const k = pathKey(pickRes.path)
        selectedPathRef.current = pickRes.path
        selectedPathsRef.current = [pickRes.path]
        setSelectedPath(pickRes.path)
        setSelectedPaths([pickRes.path])
        if (k && k === prevKey) {
          triggerSelectionFlash(k)
        }
        return
      }
      if (
        !hit.ctrlKey &&
        (activeGroupPathRef.current || selectedPathRef.current || selectedPathsRef.current.length)
      ) {
        finishInteractiveGestureRef.current()
        setActiveGroupPathSync(null)
        selectedPathRef.current = null
        selectedPathsRef.current = []
        setSelectedPath(null)
        setSelectedPaths([])
      }
    },
    [
      studioMode,
      activeSection,
      tool,
      activeShapeId,
      handleAddShape,
      crossSeamEnabled,
      crossSeamMode,
      applyCrossSeamFits,
      notify,
      selectSection,
      setActiveGroupPathSync,
      triggerSelectionFlash,
    ],
  )

  const handle3DSurfaceDoubleClick = useCallback(
    (hit: SurfacePickHit) => {
      if (studioMode !== 'decal') return
      if (hit.section !== activeSection) {
        void selectSection(hit.section, {
          keepCamera: true,
          pickPoint: { x: hit.x, y: hit.y, ctrlKey: Boolean(hit.ctrlKey) },
        })
        return
      }
      if (tool !== 'select') return
      tryDrillIntoGroupAt(hit.x, hit.y)
    },
    [studioMode, activeSection, tool, selectSection, tryDrillIntoGroupAt],
  )

  const handle3DSurfaceBlankClick = useCallback(
    (opts?: { shiftKey?: boolean }) => {
      if (studioMode !== 'decal' || tool !== 'select') return
      if (opts?.shiftKey) return
      if (activeGroupPathRef.current || selectedPathRef.current || selectedPathsRef.current.length) {
        finishInteractiveGestureRef.current()
        setActiveGroupPathSync(null)
        selectedPathRef.current = null
        selectedPathsRef.current = []
        setSelectedPath(null)
        setSelectedPaths([])
      }
    },
    [studioMode, tool, setActiveGroupPathSync],
  )

  const handleLocateSelection = useCallback(() => {
    const k = pathKey(selectedPathRef.current)
    if (!k) return
    triggerSelectionFlash(k)
  }, [triggerSelectionFlash])

  const handleRowContextMenu = useCallback(
    (row: { path: Path; node: Layer; isGroup: boolean }, e: ReactMouseEvent) => {
      setLayerCtxMenu({
        x: e.clientX,
        y: e.clientY,
        path: row.path,
        isGroup: row.isGroup,
      })
    },
    [],
  )

  const handleRenameRequestHandled = useCallback(() => {
    setRenameRequest(null)
  }, [])

  // Reset 2D UV zoom/pan whenever switching section or document
  useEffect(() => {
    setFlatView({ zoom: 1, panX: 0, panY: 0 })
  }, [activeSection, doc?.id])

  // Clear transient 2D drag/marquee/guides/HUD state on section, document, or viewMode switch
  useEffect(() => {
    if (flatDragRef.current) {
      flatDragRef.current = null
      finishInteractiveGestureRef.current()
    }
    flatMarqueeRef.current = null
    if (flatMarqueeElRef.current) flatMarqueeElRef.current.style.display = 'none'
    flatGuidesRef.current = null
    if (flatHudElRef.current) flatHudElRef.current.style.display = 'none'
  }, [activeSection, doc?.id, viewMode])

  const clientToFlatEditor = useCallback(
    (clientX: number, clientY: number): { edX: number; edY: number } | null => {
      const spec = activeSectionSpec
      const canvas = flatCanvasRef.current
      if (!spec || !canvas) return null
      const rect = canvas.getBoundingClientRect()
      if (rect.width < 1 || rect.height < 1 || canvas.width < 1 || canvas.height < 1) return null
      const displayScale = Math.max(
        1e-4,
        Math.min(rect.width / Math.max(1, canvas.width), rect.height / Math.max(1, canvas.height)),
      )
      const offsetX = (rect.width - canvas.width * displayScale) / 2
      const offsetY = (rect.height - canvas.height * displayScale) / 2
      const cx = (clientX - rect.left - offsetX) / displayScale
      const cy = (clientY - rect.top - offsetY) / displayScale
      const fv = flatViewRef.current
      const atlasLocalX = (cx - canvas.width / 2 - fv.panX) / Math.max(0.5, fv.zoom) + canvas.width / 2
      const atlasLocalY = (cy - canvas.height / 2 - fv.panY) / Math.max(0.5, fv.zoom) + canvas.height / 2
      const [l, t] = spec.atlas_bounds_inclusive_xyxy
      const ax = atlasLocalX + l
      const ay = atlasLocalY + t
      const [m0, m1, m2, m3, m4, m5] = spec.atlas_to_editor
      return {
        edX: m0 * ax + m1 * ay + m2,
        edY: m3 * ax + m4 * ay + m5,
      }
    },
    [activeSectionSpec],
  )

  // Non-passive wheel zoom (0.5x–6x) around cursor on 2D flat UV canvas
  useEffect(() => {
    if (viewMode === '3d' || studioMode !== 'decal') return
    const canvas = flatCanvasRef.current
    if (!canvas) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const rect = canvas.getBoundingClientRect()
      if (rect.width < 1 || rect.height < 1 || canvas.width < 1 || canvas.height < 1) return
      const displayScale = Math.min(rect.width / canvas.width, rect.height / canvas.height)
      const contentW = canvas.width * displayScale
      const contentH = canvas.height * displayScale
      const offsetX = (rect.width - contentW) / 2
      const offsetY = (rect.height - contentH) / 2
      // Cursor position in canvas coordinates relative to canvas center
      const cx = (e.clientX - rect.left - offsetX) / displayScale - canvas.width / 2
      const cy = (e.clientY - rect.top - offsetY) / displayScale - canvas.height / 2
      const zoomFactor = Math.exp(-e.deltaY * 0.0014)
      setFlatView((prev) => {
        const nextZoom = clampNum(Number((prev.zoom * zoomFactor).toFixed(3)), 0.5, 6)
        const ratio = nextZoom / prev.zoom
        const nextPanX = cx - (cx - prev.panX) * ratio
        const nextPanY = cy - (cy - prev.panY) * ratio
        return { zoom: nextZoom, panX: nextPanX, panY: nextPanY }
      })
    }
    canvas.addEventListener('wheel', onWheel, { passive: false })
    return () => canvas.removeEventListener('wheel', onWheel)
  }, [viewMode, studioMode, activeSectionSpec?.id])

  // Imperative 2D UV canvas renderer (reads live 4K detail section canvas directly; reused at 60fps with 0 React re-renders!)
  const drawFlatCanvasNow = useCallback(() => {
    if (viewMode === '3d') return
    const canvas = flatCanvasRef.current
    const spec = activeSectionSpec
    if (!canvas || !spec || !layout) return
    const [l, t, r, b] = spec.atlas_bounds_inclusive_xyxy
    const w = Math.max(1, r - l + 1)
    const h = Math.max(1, b - t + 1)
    if (canvas.width !== w) canvas.width = w
    if (canvas.height !== h) canvas.height = h
    const ctx = canvas.getContext('2d')!
    ctx.clearRect(0, 0, w, h)
    ctx.fillStyle = '#181c24'
    ctx.fillRect(0, 0, w, h)

    ctx.save()
    ctx.translate(w / 2 + flatView.panX, h / 2 + flatView.panY)
    ctx.scale(flatView.zoom, flatView.zoom)
    ctx.translate(-w / 2, -h / 2)

    // Prefer live per-section canvas (always up-to-date during 60fps interactive drags & full 4K-wide detail!)
    const [aw, ah] = layout.atlas_size_px
    const secCanvas = bakerRef.current?.getSectionPreviewCanvas(spec.id)
    if (secCanvas && secCanvas.width > 0 && secCanvas.height > 0) {
      ctx.imageSmoothingEnabled = true
      ctx.imageSmoothingQuality = 'high'
      ctx.drawImage(secCanvas, 0, 0, secCanvas.width, secCanvas.height, 0, 0, w, h)
    } else {
      const texCanvas = (spec.plane === 0 ? bakerRef.current?.paintTexture : bakerRef.current?.glassTexture)?.image as
        | HTMLCanvasElement
        | undefined
      if (texCanvas) {
        const sx = texCanvas.width / Math.max(1, aw)
        const sy = texCanvas.height / Math.max(1, ah)
        ctx.drawImage(texCanvas, l * sx, t * sy, w * sx, h * sy, 0, 0, w, h)
      }
    }

    // Draw exact cropped slice of full-atlas UV wireframe guide directly aligned with baked decals
    if (showGuide && guideImg && guideImg.naturalWidth > 0 && guideImg.naturalHeight > 0) {
      const gx = guideImg.naturalWidth / Math.max(1, aw)
      const gy = guideImg.naturalHeight / Math.max(1, ah)
      ctx.save()
      ctx.globalAlpha = 0.55
      ctx.drawImage(guideImg, l * gx, t * gy, w * gx, h * gy, 0, 0, w, h)
      ctx.restore()
    }

    // Draw selected layer center reticle & G-key flash highlight (or multi-selection union dashed box) from live refs
    const liveLayers = layersBySectionRef.current[spec.id] || currentLayers
    const liveMulti = pruneTopPaths(selectedPathsRef.current)
    const [a, bm, tx, c, d, ty] = spec.editor_to_atlas
    const invZ = 1 / Math.max(0.5, flatView.zoom)
    const toFlatCanvasPt = (ex: number, ey: number): [number, number] => [
      a * ex + bm * ey + tx - l,
      c * ex + d * ey + ty - t,
    ]
    if (liveMulti.length >= 2) {
      let minX = Infinity
      let minY = Infinity
      let maxX = -Infinity
      let maxY = -Infinity
      ctx.save()
      ctx.strokeStyle = 'rgba(125, 211, 252, 0.92)'
      ctx.fillStyle = 'rgba(56, 189, 248, 0.08)'
      ctx.lineWidth = 1.6 * invZ
      for (const p of liveMulti) {
        const n = lookup(liveLayers, p)
        if (!n || n.hidden) continue
        const b = layerWorldBounds(liveLayers, p)
        if (b) {
          if (b[0] < minX) minX = b[0]
          if (b[1] < minY) minY = b[1]
          if (b[2] > maxX) maxX = b[2]
          if (b[3] > maxY) maxY = b[3]
        }
        let rx = n.x ?? 0
        let ry = n.y ?? 0
        if (p.length > 1) {
          const pt = parentMatrix(liveLayers, p).transformPoint({ x: rx, y: ry })
          rx = pt.x
          ry = pt.y
        }
        const [px, py] = toFlatCanvasPt(rx, ry)
        ctx.beginPath()
        ctx.arc(px, py, 5.5 * invZ, 0, Math.PI * 2)
        ctx.stroke()
      }
      if (Number.isFinite(minX) && Number.isFinite(minY)) {
        const p0 = toFlatCanvasPt(minX, minY)
        const p1 = toFlatCanvasPt(maxX, minY)
        const p2 = toFlatCanvasPt(maxX, maxY)
        const p3 = toFlatCanvasPt(minX, maxY)
        ctx.setLineDash([7 * invZ, 4 * invZ])
        ctx.lineWidth = 2 * invZ
        ctx.beginPath()
        ctx.moveTo(p0[0], p0[1])
        ctx.lineTo(p1[0], p1[1])
        ctx.lineTo(p2[0], p2[1])
        ctx.lineTo(p3[0], p3[1])
        ctx.closePath()
        ctx.fill()
        ctx.stroke()
      }
      ctx.restore()
    } else {
      const livePath = selectedPathRef.current
      const liveNode = livePath ? lookup(liveLayers, livePath) : null
      if (liveNode) {
        let rx = liveNode.x ?? 0
        let ry = liveNode.y ?? 0
        if (livePath && livePath.length > 1) {
          const pt = parentMatrix(liveLayers, livePath).transformPoint({ x: rx, y: ry })
          rx = pt.x
          ry = pt.y
        }
        const [px, py] = toFlatCanvasPt(rx, ry)
        const isFlashing = !!flashPathKey && flashPathKey === selectedKey
        ctx.save()
        ctx.strokeStyle = isFlashing ? '#ff3b30' : '#4cc9f0'
        ctx.lineWidth = (isFlashing ? 4 : 2) * invZ
        ctx.beginPath()
        ctx.arc(px, py, (isFlashing ? 22 : 10) * invZ, 0, Math.PI * 2)
        ctx.moveTo(px - 16 * invZ, py)
        ctx.lineTo(px + 16 * invZ, py)
        ctx.moveTo(px, py - 16 * invZ)
        ctx.lineTo(px, py + 16 * invZ)
        ctx.stroke()
        ctx.restore()
      }
    }

    // Draw Smart Guides (centerline crimson / sibling layer cyan) during 2D drag via full 6-term affine editor_to_atlas
    const guides = flatGuidesRef.current
    if (guides && (guides.x !== undefined || guides.y !== undefined)) {
      const [a, bm, tx, c, d, ty] = spec.editor_to_atlas
      const invZ = 1 / Math.max(0.5, flatView.zoom)
      const toCanvas = (ex: number, ey: number): [number, number] => [
        a * ex + bm * ey + tx - l,
        c * ex + d * ey + ty - t,
      ]
      ctx.save()
      ctx.lineWidth = 1.25 * invZ
      ctx.setLineDash([5 * invZ, 4 * invZ])
      if (guides.x !== undefined) {
        const [x0, y0] = toCanvas(guides.x, -1e4)
        const [x1, y1] = toCanvas(guides.x, 1e4)
        ctx.strokeStyle = guides.kindX === 'center' ? 'rgba(255, 68, 58, 0.9)' : 'rgba(56, 189, 248, 0.9)'
        ctx.beginPath()
        ctx.moveTo(x0, y0)
        ctx.lineTo(x1, y1)
        ctx.stroke()
      }
      if (guides.y !== undefined) {
        const [x0, y0] = toCanvas(-1e4, guides.y)
        const [x1, y1] = toCanvas(1e4, guides.y)
        ctx.strokeStyle = guides.kindY === 'center' ? 'rgba(255, 68, 58, 0.9)' : 'rgba(56, 189, 248, 0.9)'
        ctx.beginPath()
        ctx.moveTo(x0, y0)
        ctx.lineTo(x1, y1)
        ctx.stroke()
      }
      ctx.restore()
    }
    ctx.restore()
  }, [viewMode, activeSectionSpec, layout, currentLayers, selectedKey, selectedPathsKey, flashPathKey, guideImg, showGuide, flatView])

  drawFlatCanvasRef.current = drawFlatCanvasNow

  useEffect(() => {
    drawFlatCanvasNow()
  }, [drawFlatCanvasNow, selectedLayer, quality, bakeVersion])

  const activeCoreZone: CorePaintZone =
    paintTab === 'window_tint' || paintTab === 'vinyl_finish' ? 'body' : paintTab

  const activePaintSlot: PaintSlot = useMemo(() => {
    if (activeAdvHash && paint.advanced_groups?.[activeAdvHash]) {
      return paint.advanced_groups[activeAdvHash]
    }
    if (paintTab === 'window_tint' || paintTab === 'vinyl_finish') return paint.body
    return paint[paintTab] || paint.body
  }, [paint, paintTab, activeAdvHash])

  const allFinishPresets = useMemo(
    () => getAllFinishPresets(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [paintCatalogRev, doc?.id],
  )

  const activeFinishPreset = useMemo(
    () => resolveFinishPreset(activePaintSlot.finish, activePaintSlot.finish_code),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activePaintSlot.finish, activePaintSlot.finish_code, paintCatalogRev],
  )

  const advancedGroupEntries = useMemo(
    () => Object.entries(paint.advanced_groups || {}),
    [paint.advanced_groups],
  )

  const availableSources = useMemo(() => {
    const out: Array<{ key: 'image' | 'project' | 'car'; label: string }> = []
    if (imagePalette) out.push({ key: 'image', label: '立绘识图' })
    if (projectSemanticPalette) out.push({ key: 'project', label: '工程色卡' })
    if (carSemanticPalette) out.push({ key: 'car', label: '本车贴纸' })
    return out
  }, [imagePalette, projectSemanticPalette, carSemanticPalette])

  const renderPaletteCard = (opts: {
    onPickHex: (hex: string) => void
    showPaintHelpers?: boolean
    showRecolorAction?: boolean
  }) => (
    <div className="fl-ed3d-palette-box">
      <div className="fl-ed3d-inline-row">
        <span className="fl-ed3d-section-label">
          {semanticPalette ? semanticPalette.sourceLabel : '智能痛车色卡'}
        </span>
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          {opts.showRecolorAction && semanticPalette && selectedPath && (
            <button
              type="button"
              className="fl-ed3d-chip-action is-accent"
              data-tooltip="保留原有明暗层次与遮罩，按当前色卡一键重绘所选组/图层"
              onClick={handleSmartRecolorSelection}
            >
              套色重绘
            </button>
          )}
          <button
            type="button"
            className="fl-ed3d-chip-action"
            data-tooltip="选一张角色立绘或参考图，OKLab 提取 8–10 色痛车语义色卡（自动降权肤色并捕获瞳色点睛）"
            onClick={() => paletteFileRef.current?.click()}
          >
            立绘提色
          </button>
        </div>
      </div>

      {/* Multi-source switch pills when user has >1 palette source */}
      {availableSources.length > 1 && semanticPalette && (
        <div className="fl-ed3d-source-pills">
          {availableSources.map((src) => (
            <button
              key={src.key}
              type="button"
              className={`fl-ed3d-src-pill${semanticPalette.source === src.key ? ' active' : ''}`}
              onClick={() => setPaletteSourcePref(src.key)}
            >
              {src.label}
            </button>
          ))}
        </div>
      )}

      {opts.showPaintHelpers &&
        activeFinishPreset.twoTone &&
        paintTab !== 'window_tint' &&
        paintTab !== 'vinyl_finish' &&
        !activeAdvHash && (
          <div className="fl-ed3d-inline-row" style={{ marginTop: 2 }}>
            <span style={{ fontSize: 11, color: 'var(--text-3)' }}>点色填入目标</span>
            <Seg<'base' | 'highlight'>
              label="色卡填入目标"
              className="fl-ed3d-seg fl-ed3d-seg-xs"
              value={paintColorTarget}
              onChange={setPaintColorTarget}
              options={[
                { value: 'base', label: '基础主色' },
                { value: 'highlight', label: '高光翻色' },
              ]}
            />
          </div>
        )}

      {semanticPalette ? (
        <>
          {/* 6 Semantic Itasha Roles */}
          <div className="fl-ed3d-role-bar is-six">
            {semanticPalette.orderedRoles.map((r) => (
              <button
                key={r.role}
                type="button"
                className="fl-ed3d-role-swatch"
                data-tooltip={`${r.label} ${r.hex} · ${r.hint}`}
                onClick={() => opts.onPickHex(r.hex)}
              >
                <i style={{ background: r.hex }} />
                <span>{r.label}</span>
              </button>
            ))}
          </div>

          {/* 5-step smooth OKLab stripe gradient ramp (super useful in Decal mode for multi-stripe graphics) */}
          {!opts.showPaintHelpers && (
            <div className="fl-ed3d-palette-group">
              <span className="fl-ed3d-palette-sub">OKLab 顺滑渐变拉花带（点色铺条纹不发灰）</span>
              <div className="fl-ed3d-ramp-strip">
                {semanticPalette.gradientRamp.map((hex, i) => (
                  <button
                    key={`${hex}-${i}`}
                    type="button"
                    className="fl-ed3d-ramp-cell"
                    style={{ background: hex }}
                    aria-label={`填入渐变色 ${hex}`}
                    data-tooltip={`过渡色 #${i + 1} · ${hex}`}
                    onClick={() => opts.onPickHex(hex)}
                  />
                ))}
              </div>
            </div>
          )}

          {/* Extended 8-10 swatch candidates */}
          {semanticPalette.extended.length > 6 && (
            <div className="fl-ed3d-palette-group">
              <span className="fl-ed3d-palette-sub">扩展色谱（含更多立绘取色）</span>
              <div className="fl-ed3d-swatch-strip">
                {semanticPalette.extended.map((hex) => (
                  <button
                    key={hex}
                    type="button"
                    className="fl-ed3d-mini-swatch"
                    style={{ background: hex }}
                    aria-label={`填入 ${hex}`}
                    data-tooltip={`${hex} · 点击填入`}
                    onClick={() => opts.onPickHex(hex)}
                  />
                ))}
              </div>
            </div>
          )}

          {/* 5 Full-Car Smart Automotive Paint Recipes (Paint Studio mode) */}
          {opts.showPaintHelpers && smartRecipes.length > 0 && (
            <div className="fl-ed3d-palette-group" style={{ marginTop: 2 }}>
              <div className="fl-ed3d-inline-row">
                <span className="fl-ed3d-palette-sub">智能整车推荐方案（含双色漆 / 轮毂 / 卡钳 / 贴纸光泽）</span>
              </div>
              <div className="fl-ed3d-recipe-grid">
                {smartRecipes.map((rec) => (
                  <button
                    key={rec.id}
                    type="button"
                    className={`fl-ed3d-recipe-card${activeRecipeId === rec.id ? ' active' : ''}`}
                    data-tooltip={rec.summary}
                    onClick={() => handleApplySmartRecipe(rec)}
                  >
                    <div className="fl-ed3d-recipe-top">
                      <strong>{rec.name}</strong>
                      <span>{rec.tag}</span>
                    </div>
                    <div className="fl-ed3d-recipe-dots" aria-hidden="true">
                      {rec.previewDots.map((dot, di) => (
                        <i key={di} style={{ background: dot }} />
                      ))}
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Anti-Melt Shield: alerts gently if body paint is perceptually too close to dominant car decals */}
          {opts.showPaintHelpers && meltDiagnosis?.atRisk && (
            <div className="fl-ed3d-melt-banner" role="status">
              <div className="fl-ed3d-melt-text">
                <i style={{ background: meltDiagnosis.closestDecalHex }} />
                <span>当前底漆与车上立绘主色偏近，容易“融色”</span>
              </div>
              <div className="fl-ed3d-melt-acts">
                <button
                  type="button"
                  className="fl-ed3d-chip-action"
                  onClick={() => {
                    updateZoneSlot('body', { mode: 'custom', hex: meltDiagnosis.darkerFixHex })
                    setActiveRecipeId(null)
                    notify('已将车身底漆压深拉开层次')
                  }}
                >
                  压深底漆
                </button>
                <button
                  type="button"
                  className="fl-ed3d-chip-action"
                  onClick={() => {
                    updateZoneSlot('body', { mode: 'custom', hex: meltDiagnosis.lighterFixHex })
                    setActiveRecipeId(null)
                    notify('已将车身底漆提亮拉开层次')
                  }}
                >
                  提亮底漆
                </button>
              </div>
            </div>
          )}
        </>
      ) : (
        <div className="fl-ed3d-palette-empty">
          暂无识别色卡：点击「立绘提色」丢一张角色图，织形会自动降权肤色、捕获瞳色点睛并生成 5 套整车配漆方案。
        </div>
      )}
    </div>
  )

  const workspaceClass =
    'fl-ed3d-workspace' +
    (focusMode ? ' is-focus' : studioMode === 'decal' ? ' is-decal-mode' : ' is-paint-mode')
  const show3DViewport = studioMode !== 'decal' || viewMode === '3d' || viewMode === 'split'

  return (
    <div className="fl-ed3d-root">
      {/* Hidden local image input for inline 10ms palette extraction */}
      <input
        ref={paletteFileRef}
        type="file"
        accept="image/*"
        style={{ display: 'none' }}
        onChange={(e) => {
          handleExtractImagePalette(e.target.files?.[0])
          e.target.value = ''
        }}
      />

      {/* Single Slim Top Command Bar (matches Editor.tsx clean chrome) */}
      <header className="fl-ed3d-topbar">
        <div className="fl-ed3d-topbar-left">
          {canOpenLiveries && (
            <>
              <button
                type="button"
                className="fl-ed3d-ghost-btn"
                onClick={() => {
                  if (!pageAvailable('liveries', settings)) {
                    notify('请先在设置中启用「涂装库」模块')
                    return
                  }
                  go('liveries')
                }}
              >
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M10 3.5 5.5 8 10 12.5" />
                </svg>
                <span>涂装库</span>
              </button>
              <span className="fl-ed3d-vsep" aria-hidden="true" />
            </>
          )}
          {doc ? (
            <div className="fl-ed3d-title-sizer">
              <span className="fl-ed3d-title-mirror" aria-hidden="true">
                {docName || '未命名涂装'}
              </span>
              <input
                className="fl-ed3d-doc-name"
                size={1}
                value={docName}
                disabled={saving}
                placeholder="未命名涂装"
                data-tooltip={docName || '未命名涂装'}
                aria-label="涂装名称"
                onChange={(e) => updateDocName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    e.currentTarget.blur()
                  }
                }}
                onBlur={(e) => {
                  e.currentTarget.scrollLeft = 0
                }}
              />
            </div>
          ) : (
            <SelectMenu
              className="fl-select-compact"
              aria-label="选择涂装草稿"
              value=""
              disabled={busy || saving}
              onValueChange={(v) => {
                if (v && !busy && !saving) void loadDocumentById(v)
              }}
            >
              {docList.map((d) => (
                <Choice key={d.id} value={d.id}>
                  {d.name}（{resolveCarLabel(d.vehicle)}）
                </Choice>
              ))}
            </SelectMenu>
          )}
          {doc && (
            <div className="fl-ed3d-veh-wrap">
              <button
                ref={vehBtnRef}
                type="button"
                className="fl-ed3d-veh-btn"
                disabled={busy || saving}
                aria-expanded={vehMenuOpen}
                data-tooltip="切换涂装草稿、新建车型或同步给选车"
                onClick={() => {
                  if (!busy && !saving) setVehMenuOpen((v) => !v)
                }}
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M3.5 14.5 5.4 9.2A2 2 0 0 1 7.3 8h9.4a2 2 0 0 1 1.9 1.2l1.9 5.3M3.5 14.5h17v2.8a1 1 0 0 1-1 1h-1a1.6 1.6 0 0 1-3.2 0H8.7a1.6 1.6 0 0 1-3.2 0h-1a1 1 0 0 1-1-1v-2.8Z" />
                </svg>
                <span className="fl-ed3d-veh-label">{resolveCarLabel(doc.vehicle)}</span>
                <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M4.5 6.5 8 10l3.5-3.5" />
                </svg>
              </button>
              {active && vehMenuOpen && !busy && !saving &&
                createPortal(
                  <>
                    <div className="fl-ed3d-veh-scrim" onClick={() => setVehMenuOpen(false)} />
                    <div
                      ref={vehMenuRef}
                      className="fl-ed3d-veh-menu"
                      style={{ left: vehMenuPos.left, top: vehMenuPos.top }}
                      role="menu"
                      aria-label="切换车辆与涂装草稿"
                    >
                      <span className="fl-ed3d-veh-menu-title">车辆操作</span>
                      <button
                        type="button"
                        className="fl-ed3d-veh-menu-item"
                        disabled={busy || saving}
                        onClick={() => {
                          if (busy || saving) return
                          setVehMenuOpen(false)
                          if (pageAvailable('01', settings)) {
                            startLiveryVehiclePick({ returnPage: 'livery3d', defaultName: '新整车涂装' })
                            go('01')
                          } else {
                            setNewCarName('新整车涂装')
                            setNewCarModalOpen(true)
                          }
                        }}
                      >
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 2, textAlign: 'left' }}>
                          <span>换一台车新建涂装…</span>
                          <small style={{ color: 'var(--text-3)', fontWeight: 400 }}>前往「选车」车库挑选新车型开始制作</small>
                        </div>
                      </button>
                      {udpVehicle && udpVehicle.ordinal !== doc.vehicle.ordinal && (
                        <button
                          type="button"
                          className="fl-ed3d-veh-menu-item"
                          disabled={busy || saving}
                          onClick={() => {
                            if (busy || saving) return
                            void handleCreateDraftForCar({
                              ordinal: udpVehicle.ordinal,
                              name: `${udpVehicle.name} 涂装`,
                            })
                          }}
                        >
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 2, textAlign: 'left' }}>
                            <span>用游戏实驾车新建：{udpVehicle.name}</span>
                            <small style={{ color: 'var(--text-3)', fontWeight: 400 }}>FH6 当前遥测座驾</small>
                          </div>
                        </button>
                      )}
                      <button
                        type="button"
                        className="fl-ed3d-veh-menu-item"
                        disabled={busy || saving}
                        onClick={() => void handleOpenTransplantModal()}
                      >
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 2, textAlign: 'left' }}>
                          <span>移植当前涂装到其他车型…</span>
                          <small style={{ color: 'var(--text-3)', fontWeight: 400 }}>跨车迁入拉花与车漆，默认自动跳过超大立绘组</small>
                        </div>
                      </button>
                      {pageAvailable('01', settings) && (
                        <button
                          type="button"
                          className="fl-ed3d-veh-menu-item"
                          onClick={() => void handleSyncCarToGarage()}
                        >
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 2, textAlign: 'left' }}>
                            <span>用此车去生成痛车立绘 →</span>
                            <small style={{ color: 'var(--text-3)', fontWeight: 400 }}>把这台车同步到「选车」页，继续抠图与立绘生成</small>
                          </div>
                        </button>
                      )}
                      {docList.length > 1 && (
                        <>
                          <div className="fl-ed3d-divider" style={{ margin: '4px 0' }} />
                          <span className="fl-ed3d-veh-menu-title">切换涂装草稿（切换前自动保存）</span>
                          <div className="fl-ed3d-veh-menu-list">
                            {docList.map((d) => (
                              <button
                                key={d.id}
                                type="button"
                                disabled={busy || saving}
                                className={`fl-ed3d-veh-menu-item${d.id === doc.id ? ' active' : ''}`}
                                onClick={() => {
                                  if (busy || saving) return
                                  setVehMenuOpen(false)
                                  if (d.id !== doc.id) void loadDocumentById(d.id)
                                }}
                              >
                                <span>{d.name}</span>
                                <small>{resolveCarLabel(d.vehicle)}</small>
                              </button>
                            ))}
                          </div>
                        </>
                      )}
                    </div>
                  </>,
                  document.body,
                )}
            </div>
          )}
        </div>

        {/* Center Primary Tri-Mode Switch: 贴纸编辑 <-> 整车换漆 <-> 外观改件 (same live 3D car) */}
        <div className="fl-ed3d-topbar-center">
          <Seg<StudioMode>
            label="涂装工作模式"
            className="fl-ed3d-seg"
            value={studioMode}
            onChange={(mode) => {
              finishInteractiveGestureRef.current()
              setStudioMode(mode)
              if (mode === 'paint') {
                setViewMode('3d')
                setHighlightSection(false)
                showroomRef.current?.focusCamera(PAINT_ZONE_CAMERA[paintTab] ?? 'hero')
              } else if (mode === 'kit') {
                setViewMode('3d')
                setHighlightSection(false)
                showroomRef.current?.focusCamera('hero')
              }
            }}
            options={[
              { value: 'decal', label: '贴纸编辑' },
              { value: 'paint', label: '整车换漆' },
              { value: 'kit', label: hasCustomAppearance ? '外观改件 · 已改' : '外观改件' },
            ]}
          />
        </div>

        <div className="fl-ed3d-topbar-right">
          <SelectMenu
            className="fl-select-compact"
            aria-label="3D 贴图画质"
            value={quality}
            onValueChange={(v) => void handleQualityChange(v as QualityTier)}
          >
            <Choice value="fast">1K 流畅</Choice>
            <Choice value="balanced">2K 均衡</Choice>
            <Choice value="sharp">4K 锐利</Choice>
          </SelectMenu>

          {studioMode === 'decal' && (
            <div className="fl-ed3d-icon-group">
              <button
                type="button"
                className={`fl-ed3d-icon-btn${keyEcho === 'undo' ? ' is-key-echo-accent' : ''}`}
                aria-label="撤销"
                data-tooltip="撤销 (Ctrl+Z)"
                disabled={historyCounts.undo === 0 || saving || !activeSectionReady}
                onClick={handleUndo}
              >
                <Icon name="undo" size={14} />
              </button>
              <button
                type="button"
                className={`fl-ed3d-icon-btn${keyEcho === 'redo' ? ' is-key-echo-accent' : ''}`}
                aria-label="重做"
                data-tooltip="重做 (Ctrl+Y)"
                disabled={historyCounts.redo === 0 || saving || !activeSectionReady}
                onClick={handleRedo}
              >
                <Icon name="redo" size={14} />
              </button>
            </div>
          )}

          <span className="fl-ed3d-vsep" aria-hidden="true" />

          <button
            type="button"
            className="btn-secondary fl-ed3d-cta-btn"
            disabled={!doc || busy || saving}
            onClick={() => void handleOpenTransplantModal()}
          >
            移植到其他车
          </button>
          <button
            type="button"
            className="btn-secondary fl-ed3d-cta-btn"
            disabled={!doc || busy || saving}
            data-tooltip="Ctrl+S"
            onClick={() => void handleSaveAll()}
          >
            {saving ? '正在保存…' : isDirtyNow ? '保存草稿 *' : doc && (ephemeralTick >= 0 && isEphemeralLiveryDraft(doc.id)) ? '保存草稿' : '已保存'}
          </button>
          <button
            type="button"
            className="btn-primary fl-ed3d-cta-btn"
            disabled={!doc || busy || saving}
            onClick={() => void handleOpenWriteModal()}
          >
            发布到游戏涂装
          </button>
        </div>
      </header>

      {/* Main Workbench: Pure Layer Tree (Decal mode) + Full-Height Stage with Floating Chrome + Specialized Right Inspector */}
      <div className={workspaceClass}>
        {/* Left: Pure Figma-Style Layer Tree (shown in Decal Edit mode when not in Focus mode) */}
        {!focusMode && studioMode === 'decal' && (
          <aside className="fl-ed3d-pane">
            <div className="fl-ed3d-pane-head">
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 6 }}>
                <span>{SECTION_LABELS[activeSection]}</span>
                <span className="fl-ed3d-mono" style={{ color: 'var(--text-3)' }}>
                  {sectionCountOf(activeSection)} / {effectiveLimitOf(activeSection)}
                </span>
              </div>
              <button
                type="button"
                className="fl-ed3d-ghost-btn is-sm"
                disabled={!doc || busy || saving || activeSectionFailed}
                data-tooltip={
                  activeSectionFailed
                    ? '当前面读取失败，请先重试读取该面'
                    : undefined
                }
                onClick={() => setInsertOpen(true)}
              >
                <Icon name="plus" size={12} />
                <span>插入素材</span>
              </button>
            </div>

            {MIRROR_PAIRS[activeSection] && (
              <div className="fl-ed3d-mirror-bar">
                <div className="fl-ed3d-mirror-row">
                  <button
                    type="button"
                    className="fl-ed3d-ghost-btn is-sm"
                    disabled={!doc || busy || saving || !activeSectionReady}
                    onClick={() => void handleMirror()}
                  >
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M12 3v18M7 7 3 12l4 5M17 7l4 5-4 5" />
                    </svg>
                    <span>
                      {selectedPaths.length > 0 || selectedPath ? '镜像所选至' : '镜像至'}
                      {SECTION_SHORT_LABELS[MIRROR_PAIRS[activeSection]!]}
                    </span>
                  </button>
                  <label className="fl-ed3d-inline-toggle" data-tooltip="保持文字与子组正向，不左右倒置">
                    <span>正向</span>
                    <Switch
                      label="保持文字和子组正向"
                      checked={keepMirrorOrientation}
                      onChange={setKeepMirrorOrientation}
                    />
                  </label>
                </div>
                <div className={`fl-ed3d-mirror-row fl-ed3d-sym-row${liveSymmetry ? ' is-live' : ''}`}>
                  <span
                    className="fl-ed3d-sym-label"
                    data-tooltip={`开启后，新建、拖拽、缩放、换色或删除图层时将实时同步到${SECTION_LABELS[MIRROR_PAIRS[activeSection]!]}，不会改动对侧原有其他图层`}
                  >
                    <i className="fl-ed3d-sym-dot" aria-hidden="true" />
                    <span>实时左右对称</span>
                  </span>
                  <Switch
                    label="实时左右对称"
                    checked={liveSymmetry}
                    disabled={!doc || busy || saving || !activeSectionReady}
                    onChange={(on) => void handleToggleLiveSymmetry(on)}
                  />
                </div>
              </div>
            )}

            {doc && activeSectionFailed ? (
              <div className="fl-ed3d-sec-guard is-error" role="alert">
                <strong>读取「{SECTION_LABELS[activeSection]}」图层失败</strong>
                <p>
                  {activeSectionState.status === 'error' ? activeSectionState.error : '无法从服务获取该面图层'}
                  。为防止以空数据覆写原有的 {doc.sections?.[activeSection]?.layer_count ?? 0} 层内容，已锁定此面编辑与保存。
                </p>
                <button
                  type="button"
                  className="btn-primary"
                  style={{ height: 30, minHeight: 30, padding: '0 12px', lineHeight: 1, fontSize: 12 }}
                  disabled={busy || saving || kitApplying}
                  onClick={() => void fetchSectionLayers(activeSection, true)}
                >
                  重试读取该面
                </button>
              </div>
            ) : doc && activeSectionLoading ? (
              <div className="fl-ed3d-sec-guard" role="status">
                <LoadingIndicator label={`正在读取「${SECTION_LABELS[activeSection]}」图层…`} size={16} />
                <p>图层载入完成后即可编辑此面。</p>
              </div>
            ) : (
              <BranchedLayerTree
                sectionKey={activeSection}
                layers={currentLayers}
                selectedPath={selectedPath}
                selectedPaths={selectedPaths}
                onSelect={handleSelectTree}
                onToggleHidden={handleToggleHiddenPath}
                onDeletePaths={handleDeletePaths}
                onRenamePath={handleRenamePath}
                onGroupPaths={handleGroupPaths}
                onUngroupPath={handleUngroupPath}
                onNudgePath={handleNudgePath}
                onRelocatePaths={handleRelocatePaths}
                renameRequest={renameRequest}
                onRenameRequestHandled={handleRenameRequestHandled}
                onLocateSelection={handleLocateSelection}
                onRowContextMenu={handleRowContextMenu}
              />
            )}

            <div className="fl-ed3d-pane-foot">
              <button
                type="button"
                className="fl-ed3d-ghost-btn is-sm"
                style={{ flex: 1, justifyContent: 'center' }}
                disabled={!doc || !activeSectionReady || currentLayers.length === 0 || busy || saving}
                data-tooltip="把当前面或所选图层另存为可复用的独立贴图组压缩包（可拖入贴图库或直接导入游戏）"
                onClick={() => void handleExportSection(Boolean(selectedPath || selectedPaths.length))}
              >
                <Icon name="download" size={12.5} />
                <span>{selectedPath || selectedPaths.length ? '所选存贴图组' : '存为贴图组'}</span>
              </button>
              {canOpen2DEditor && (
                <>
                  <span className="fl-ed3d-vsep" aria-hidden="true" />
                  <button
                    type="button"
                    className="fl-ed3d-ghost-btn is-sm"
                    style={{ flex: 1, justifyContent: 'center' }}
                    disabled={!doc || !activeSectionReady || currentLayers.length === 0 || busy || saving}
                    data-tooltip="将当前面或选中组一键送入「贴图编辑器」做 2D 精修"
                    onClick={() => void handleSendTo2DEditor()}
                  >
                    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M11.5 2.5 13.5 4.5 6 12H4v-2l7.5-7.5Z" />
                    </svg>
                    <span>贴图精修</span>
                  </button>
                </>
              )}
            </div>
          </aside>
        )}

        {/* Center: Full-Height 3D Studio Stage + Floating 11-Face Capsule + Draggable Pinned Hotbar + EditorDock */}
        <section ref={centerStageRef} className="fl-ed3d-center">
          {/* Non-blocking sync banner when user picked a different car in 「选车排雷」 */}
          {doc &&
            project?.vehicle?.ordinal &&
            project.vehicle.ordinal !== doc.vehicle.ordinal &&
            dismissedProjectOrdinal !== project.vehicle.ordinal && (
              <div className="fl-ed3d-sync-bar" role="status">
                <span>
                  选车已切换至「{project.vehicle.name || project.vehicle.display_name || resolveCarLabel(project.vehicle)}」
                </span>
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <button
                    type="button"
                    className="fl-ed3d-chip-action is-accent"
                    disabled={busy}
                    onClick={() =>
                      void handleCreateDraftForCar({
                        ordinal: project.vehicle.ordinal,
                        name: project.name || project.vehicle.name || '新整车涂装',
                        useProject: true,
                      })
                    }
                  >
                    为它新建涂装
                  </button>
                  <button
                    type="button"
                    className="fl-ed3d-chip-action"
                    onClick={() => setDismissedProjectOrdinal(project.vehicle.ordinal)}
                  >
                    保持当前车
                  </button>
                </div>
              </div>
            )}

          {/* Friendly Studio Launch Card when no 3D livery draft is open yet (also handles queued external insert!) */}
          {!doc && !busy && (
            <div className="fl-ed3d-launch-overlay">
              <div className="fl-ed3d-launch-card">
                {pendingInsert ? (
                  <div className="fl-ed3d-launch-pending">
                    待贴入素材：<strong>{pendingInsert.vinylName || '贴图组'}</strong>（选好或新建车辆后自动上车）
                  </div>
                ) : null}
                <h3>开始整车 3D 涂装</h3>
                <p>
                  在这里可以实时旋转 3D 实车，直接往车身曲面贴拉花、换双色金属/碳纤车漆、并一键写回 FH6 游戏「我的设计」。
                </p>
                <div className="fl-ed3d-launch-actions">
                  {project?.vehicle?.ordinal ? (
                    <button
                      type="button"
                      className="btn-primary"
                      onClick={() =>
                        void handleCreateDraftForCar({
                          ordinal: project.vehicle.ordinal,
                          name: project.name || project.vehicle.name || '新整车涂装',
                          useProject: true,
                        })
                      }
                    >
                      用当前工程车《{project.vehicle.name || resolveCarLabel(project.vehicle)}》新建涂装
                    </button>
                  ) : null}
                  {udpVehicle && udpVehicle.ordinal !== project?.vehicle?.ordinal ? (
                    <button
                      type="button"
                      className={project?.vehicle?.ordinal ? 'btn-secondary' : 'btn-primary'}
                      onClick={() =>
                        void handleCreateDraftForCar({
                          ordinal: udpVehicle.ordinal,
                          name: `${udpVehicle.name} 涂装`,
                        })
                      }
                    >
                      用 FH6 实驾座驾《{udpVehicle.name}》新建涂装
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className={project?.vehicle?.ordinal ? 'btn-secondary' : 'btn-primary'}
                    onClick={() => {
                      if (pageAvailable('01', settings)) {
                        startLiveryVehiclePick({ returnPage: 'livery3d', defaultName: '新整车涂装' })
                        go('01')
                      } else {
                        setNewCarName('新整车涂装')
                        setNewCarModalOpen(true)
                      }
                    }}
                  >
                    选择实车新建整车涂装
                  </button>
                  {canOpenLiveries && (
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={() => {
                        if (!pageAvailable('liveries', settings)) {
                          notify('请先在设置中启用「涂装库」模块')
                          return
                        }
                        go('liveries')
                      }}
                    >
                      前往涂装库打开现有涂装
                    </button>
                  )}
                </div>
                {project?.vehicle?.ordinal ? (
                  <label className="fl-ed3d-launch-check">
                    <Check
                      checked={newCarImportProject}
                      onChange={setNewCarImportProject}
                      aria-label="同时自动导入当前工程已完成的立绘面"
                    />
                    <span>新建时自动把当前工程已完成的立绘面贴到对应车身面</span>
                  </label>
                ) : null}
                {docList.length > 0 && (
                  <div className="fl-ed3d-launch-recent">
                    <span>继续编辑已有草稿</span>
                    <div className="fl-ed3d-launch-list">
                      {docList.slice(0, 5).map((d) => {
                        const coverPath = d.thumb_url
                          ? d.thumb_url
                          : d.vehicle?.ordinal
                            ? `/vehicles/${d.vehicle.ordinal}/thumbnail`
                            : undefined
                        return (
                          <button
                            key={d.id}
                            type="button"
                            className="fl-ed3d-launch-doc"
                            onClick={() => void loadDocumentById(d.id)}
                          >
                            <span className={`fl-ed3d-launch-doc-thumb${d.thumb_url ? ' is-snapshot' : ''}`}>
                              {coverPath ? (
                                <ResourceImage
                                  path={coverPath}
                                  version={d.thumb_url ? `r${d.revision}` : undefined}
                                  alt={d.name}
                                />
                              ) : null}
                            </span>
                            <span className="fl-ed3d-launch-doc-info">
                              <strong>{d.name}</strong>
                              <small>{resolveCarLabel(d.vehicle)}</small>
                            </span>
                            <small className="fl-ed3d-launch-doc-layers dot-num">{d.total_layers ?? 0} 层</small>
                          </button>
                        )
                      })}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Top-Center Floating Frosted Capsule (11 faces in Decal mode / 6 camera presets in Paint mode) */}
          <nav
            className="fl-ed3d-face-bar"
            aria-label={studioMode === 'decal' ? '车身与车窗分区切换' : '漆面观察角度'}
          >
            <button
              type="button"
              className="fl-ed3d-face-btn is-hero"
              data-tooltip="45° 摄影棚英雄视角 (0)"
              onClick={() => showroomRef.current?.focusCamera('hero')}
            >
              45°
            </button>
            <span className="fl-ed3d-vsep" aria-hidden="true" />
            {studioMode === 'decal'
              ? ORDERED_SECTIONS.map((sec, idx) => {
                  const spec = layout?.sections?.find((s) => s.id === sec)
                  const avail = spec ? spec.available : true
                  const nativeLimit = nativeLimitOf(sec)
                  const limit = effectiveLimitOf(sec)
                  const count = sectionCountOf(sec)
                  const overNative = count > nativeLimit
                  const secErr = sectionStatus[sec]?.status === 'error'
                  return (
                    <div key={sec} style={{ display: 'inline-flex', alignItems: 'center' }}>
                      {idx === 6 && <span className="fl-ed3d-vsep" aria-hidden="true" />}
                      <button
                        type="button"
                        className={`fl-ed3d-face-btn${activeSection === sec ? ' active' : ''}${overNative ? ' is-ultra-over' : ''}${secErr ? ' is-load-error' : ''}`}
                        disabled={!avail}
                        data-tooltip={
                          secErr
                            ? `${SECTION_LABELS[sec]}读取失败（约 ${count} 层），点击进入后可重试读取`
                            : `${SECTION_LABELS[sec]}：${count} / ${limit} 层`
                        }
                        onClick={() => void selectSection(sec)}
                      >
                        <span>{SECTION_SHORT_LABELS[sec]}</span>
                        {secErr ? (
                          <span className="fl-ed3d-face-cnt">!</span>
                        ) : (
                          count > 0 && <span className="fl-ed3d-face-cnt">{count}</span>
                        )}
                      </button>
                    </div>
                  )
                })
              : (['Left', 'Right', 'Top', 'Front', 'Back', 'Wing'] as SectionId[]).map((cam) => (
                  <button
                    key={cam}
                    type="button"
                    className="fl-ed3d-face-btn"
                    onClick={() => showroomRef.current?.focusCamera(cam)}
                  >
                    {SECTION_SHORT_LABELS[cam]}
                  </button>
                ))}
          </nav>

          {/* Subtle Top-Center Context Pills: Active Group Drill-in & Multi-Select Move Hint */}
          {studioMode === 'decal' && (activeGroupLabel || multiSelectCount >= 2) && !busy && (
            <div className="fl-ed3d-stage-hints">
              {activeGroupLabel && (
                <div className="fl-ed3d-stage-pill is-group" role="status">
                  <span className="fl-ed3d-stage-pill-dot" aria-hidden="true" />
                  <span className="fl-ed3d-stage-pill-text">组内编辑：{activeGroupLabel}</span>
                  <span className="fl-ed3d-stage-pill-sub">· Esc 或点空白退出</span>
                  <button
                    type="button"
                    className="fl-ed3d-stage-pill-exit"
                    aria-label="退出组内编辑"
                    data-tooltip="退出组内编辑，返回顶层（Esc）"
                    onClick={() => {
                      finishInteractiveGestureRef.current()
                      const leaving = activeGroupPathRef.current
                      setActiveGroupPathSync(null)
                      const liveLayers = layersBySectionRef.current[activeSection] || EMPTY_LAYERS
                      if (leaving && lookup(liveLayers, leaving)) {
                        selectedPathRef.current = leaving
                        selectedPathsRef.current = [leaving]
                        setSelectedPath(leaving)
                        setSelectedPaths([leaving])
                      }
                    }}
                  >
                    退出
                  </button>
                </div>
              )}
              {multiSelectCount >= 2 && (
                <div className="fl-ed3d-stage-pill is-multi" role="status">
                  <span className="fl-ed3d-stage-pill-dot" aria-hidden="true" />
                  <span className="fl-ed3d-stage-pill-text">
                    拖框平移 · Ctrl+G 成组解锁缩放旋转
                  </span>
                </div>
              )}
            </div>
          )}

          {/* Free-Drag Landing Preview Box while repositioning hotbar */}
          {studioMode === 'decal' && hotbarLanding && (
            <div
              className={'fl-ed3d-hotbar-landing' + (hotbarLanding.snapped ? ' is-snapped' : '')}
              style={{
                left: hotbarLanding.x,
                top: hotbarLanding.y,
                width: hotbarLanding.w,
                height: hotbarLanding.h,
              }}
              aria-hidden="true"
            />
          )}

          {/* Free-Positioning Floating Quick-Shape Hotbar (unified with Editor.tsx 1-9 + full ShapeBank trigger) */}
          {studioMode === 'decal' && (
            <div
              ref={hotbarElRef}
              className={'fl-ed3d-hotbar' + (hotbarFloat ? ' is-floating' : '')}
              data-orient={activeHotbarOrient}
              style={
                hotbarFloat
                  ? { left: hotbarFloat.x, top: hotbarFloat.y, right: 'auto', bottom: 'auto', transform: 'none' }
                  : ({ '--hx': hotbarPos.x, '--hy': hotbarPos.y } as React.CSSProperties)
              }
              role="toolbar"
              aria-label="常用钉选图形 (1-9)"
            >
              <button
                type="button"
                className="fl-ed3d-hotbar-grip"
                aria-label="拖动自由摆放热栏"
                data-tooltip={hotbarFloat ? undefined : '拖动自由摆放（近边自动旋转并预览落位）· 单击切换横竖排 · 双击复位'}
                onPointerDown={(e) => {
                  if (e.button !== 0) return
                  const bar = hotbarElRef.current?.getBoundingClientRect()
                  const wrap = centerStageRef.current?.getBoundingClientRect()
                  if (!bar || !wrap) return
                  e.currentTarget.setPointerCapture(e.pointerId)
                  e.currentTarget.blur()
                  hotbarDragRef.current = {
                    sx: e.clientX,
                    sy: e.clientY,
                    ox: e.clientX - bar.left,
                    oy: e.clientY - bar.top,
                    shortSide: Math.min(bar.width, bar.height),
                    longSide: Math.max(bar.width, bar.height),
                    wrapLeft: wrap.left,
                    wrapTop: wrap.top,
                    wrapW: wrap.width,
                    wrapH: wrap.height,
                    orient: hotbarPos.orient,
                    fx: bar.left - wrap.left,
                    fy: bar.top - wrap.top,
                    moved: false,
                    landing: null,
                  }
                }}
                onPointerMove={(e) => {
                  const d = hotbarDragRef.current
                  if (!d) return
                  if (!d.moved && Math.hypot(e.clientX - d.sx, e.clientY - d.sy) > 5) {
                    d.moved = true
                    window.dispatchEvent(new Event('scroll'))
                  }
                  if (!d.moved) return
                  const px = e.clientX - d.wrapLeft
                  const py = e.clientY - d.wrapTop
                  const dHoriz = Math.min(px - 12, d.wrapW - 12 - px)
                  const dVert = Math.min(py - 52, d.wrapH - 62 - py)
                  const zone = 76
                  const hyst = 16
                  let nextOrient: 'v' | 'h' = d.orient
                  if (d.orient === 'v' && dVert <= zone && dVert + hyst < dHoriz) {
                    nextOrient = 'h'
                  } else if (d.orient === 'h' && dHoriz <= zone && dHoriz + hyst < dVert) {
                    nextOrient = 'v'
                  }
                  if (nextOrient !== d.orient) {
                    const prevRect = hotbarElRef.current?.getBoundingClientRect()
                    if (prevRect) {
                      hotbarFlipFromRef.current = { rect: prevRect, orient: d.orient }
                    }
                    d.orient = nextOrient
                    d.ox = nextOrient === 'h' ? 12 : d.shortSide / 2
                    d.oy = nextOrient === 'h' ? d.shortSide / 2 : 12
                  }
                  const curW = d.orient === 'h' ? d.longSide : d.shortSide
                  const curH = d.orient === 'h' ? d.shortSide : d.longSide
                  const maxX = Math.max(12, d.wrapW - curW - 12)
                  const maxY = Math.max(52, d.wrapH - curH - 62)
                  d.fx = clampNum(px - d.ox, 12, maxX)
                  d.fy = clampNum(py - d.oy, 52, maxY)
                  d.landing = computeHotbarLanding(
                    d.fx,
                    d.fy,
                    d.orient,
                    d.shortSide,
                    d.longSide,
                    d.wrapW,
                    d.wrapH,
                  )
                  setHotbarFloat({ x: d.fx, y: d.fy, orient: d.orient })
                  setHotbarLanding(d.landing)
                }}
                onPointerUp={(e) => {
                  const d = hotbarDragRef.current
                  hotbarDragRef.current = null
                  if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                    e.currentTarget.releasePointerCapture(e.pointerId)
                  }
                  const prevRect = hotbarElRef.current?.getBoundingClientRect()
                  if (prevRect) {
                    hotbarFlipFromRef.current = { rect: prevRect, orient: d ? d.orient : hotbarPos.orient }
                  }
                  setHotbarFloat(null)
                  setHotbarLanding(null)
                  if (!d) return
                  if (d.moved && d.landing) {
                    commitHotbarPos({ x: d.landing.nx, y: d.landing.ny, orient: d.landing.orient })
                  } else {
                    commitHotbarPos({
                      x: hotbarPos.x,
                      y: hotbarPos.y,
                      orient: hotbarPos.orient === 'v' ? 'h' : 'v',
                    })
                  }
                }}
                onPointerCancel={() => {
                  hotbarDragRef.current = null
                  setHotbarFloat(null)
                  setHotbarLanding(null)
                }}
                onDoubleClick={() => {
                  const prevRect = hotbarElRef.current?.getBoundingClientRect()
                  if (prevRect) {
                    hotbarFlipFromRef.current = { rect: prevRect, orient: hotbarPos.orient }
                  }
                  commitHotbarPos({ x: 0, y: 0.5, orient: 'v' })
                }}
              >
                <svg width="14" height="8" viewBox="0 0 14 8" fill="currentColor" aria-hidden="true">
                  <circle cx="2" cy="2" r="1.15" />
                  <circle cx="7" cy="2" r="1.15" />
                  <circle cx="12" cy="2" r="1.15" />
                  <circle cx="2" cy="6" r="1.15" />
                  <circle cx="7" cy="6" r="1.15" />
                  <circle cx="12" cy="6" r="1.15" />
                </svg>
              </button>
              {pinnedHotbarIds.map((shapeId, idx) => {
                const quick = QUICK_SHAPES.find((s) => s.id === shapeId)
                const zhName = quick?.name || getShapeZhName(shapeId)
                const isAct = (tool === 'draw' || tool === 'mask') && activeShapeId === shapeId
                return (
                  <button
                    key={shapeId}
                    type="button"
                    className={`fl-ed3d-hotbar-btn${isAct ? ' active' : ''}`}
                    disabled={!doc || saving || !activeSectionReady}
                    aria-label={`${zhName} (${idx + 1})`}
                    data-tooltip={
                      saving
                        ? '正在保存草稿，请稍候…'
                        : !activeSectionReady
                          ? activeSectionFailed
                            ? '当前面读取失败，请先重试读取该面'
                            : '当前面正在加载…'
                          : tool === 'draw' || tool === 'mask'
                            ? `${zhName} (${idx + 1}) · 选中后单击车身曲面落笔`
                            : `添加${zhName} (${idx + 1})`
                    }
                    onClick={() => {
                      setActiveShapeId(shapeId)
                      if (tool === 'select') handleAddShape(shapeId, zhName)
                    }}
                  >
                    {quick ? (
                      <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
                        {quick.id === 228 ? (
                          <circle cx="12" cy="12" r="7.5" fill="currentColor" opacity="0.48" />
                        ) : (
                          <path d={quick.svg} fill="currentColor" fillRule="evenodd" />
                        )}
                      </svg>
                    ) : (
                      <span className="fl-ed3d-hotbar-thumb">
                        <ShapePreview id={shapeId} visible={active} raster={shapeId === 228 || shapeId === 229} />
                      </span>
                    )}
                    <span className="fl-ed3d-hotbar-key">{idx + 1}</span>
                  </button>
                )
              })}
              <span className="fl-ed3d-hotbar-sep" aria-hidden="true" />
              <button
                type="button"
                className={`fl-ed3d-hotbar-btn${!focusMode && decalRightTab === 'shapes' ? ' active' : ''}`}
                disabled={!doc}
                aria-label="打开完整游戏形状库"
                data-tooltip="打开右侧 1,400+ 游戏形状库"
                onClick={() => {
                  setFocusMode(false)
                  setDecalRightTab('shapes')
                }}
              >
                <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <rect x="2.5" y="2.5" width="5.5" height="5.5" rx="1.2" />
                  <rect x="11" y="2.5" width="5.5" height="5.5" rx="1.2" />
                  <rect x="2.5" y="11" width="5.5" height="5.5" rx="1.2" />
                  <path d="M13.75 11v5.5M11 13.75h5.5" />
                </svg>
              </button>
            </div>
          )}

          {/* 3D Showroom + Optional 2D UV Viewport */}
          <div
            className={viewMode === 'split' && studioMode === 'decal' ? 'fl-ed3d-split' : ''}
            style={{
              flex: 1,
              minHeight: 0,
              position: 'relative',
              display: viewMode === 'split' && studioMode === 'decal' ? 'grid' : 'flex',
            }}
          >
            <div
              aria-hidden={!show3DViewport || undefined}
              style={
                show3DViewport
                  ? {
                      flex: 1,
                      position: 'relative',
                      minWidth: 0,
                      minHeight: 0,
                      cursor: studioMode === 'decal' && (tool === 'draw' || tool === 'mask') ? 'crosshair' : 'default',
                    }
                  : {
                      position: 'absolute',
                      inset: 0,
                      visibility: 'hidden',
                      pointerEvents: 'none',
                      zIndex: -1,
                    }
              }
            >
              <ShowroomCanvas
                ref={showroomRef}
                layout={layout}
                paint={paint}
                baker={baker}
                activeSection={activeSection}
                active={active && show3DViewport}
                theme={theme}
                preset={showroomPreset}
                highlightSection={studioMode === 'decal' && highlightSection}
                showUvHeatmap={showUvHeatmap}
                cursorCrosshair={studioMode === 'decal' && (tool === 'draw' || tool === 'mask')}
                gizmoBox={studioMode === 'decal' ? activeGizmoBox : null}
                flashSeq={selectionFlashSeq}
                kitHotspots={kitHotspots}
                kitLoading={kitApplying}
                onKitHotspotClick={handleKitHotspotClick}
                onKitHotspotCycle={handleKitHotspotCycle}
                onGizmoPatch={handleGizmoPatch}
                onGizmoMultiMoveStart={handleGizmoMultiMoveStart}
                onGizmoMultiMove={handleGizmoMultiMove}
                onGizmoCommit={finishInteractiveGesture}
                onGizmoAltClone={handleGizmoAltClone}
                onCameraSectionHint={viewMode === 'split' ? handleSplitCameraSectionHint : undefined}
                onSurfaceClick={handle3DSurfaceClick}
                onSurfaceBlankClick={handle3DSurfaceBlankClick}
                onSurfaceDoubleClick={handle3DSurfaceDoubleClick}
                onSurfaceContextMenu={handleSurfaceContextMenu}
                onError={handleShowroomError}
              />
            </div>

            {studioMode === 'decal' && (viewMode === '2d' || viewMode === 'split') && (
              <div className="fl-ed3d-2d-stage">
                <div ref={flatFrameRef} className="fl-ed3d-2d-frame">
                  <canvas
                    ref={flatCanvasRef}
                    className={
                      'fl-ed3d-2d-canvas' +
                      (flatPanning
                        ? ' is-panning'
                        : flatSpaceHeld
                          ? ' is-space-pan'
                          : tool === 'draw' || tool === 'mask'
                            ? ' is-stamp-cursor'
                            : '')
                    }
                    onDoubleClick={(e) => {
                      if (studioMode === 'decal' && tool === 'select') {
                        const pt = clientToFlatEditor(e.clientX, e.clientY)
                        if (pt) {
                          const outcome = tryDrillIntoGroupAt(pt.edX, pt.edY)
                          if (outcome !== 'blank') return
                        }
                      }
                      setFlatView({ zoom: 1, panX: 0, panY: 0 })
                    }}
                    onPointerDown={(e) => {
                      // Middle-button or Space + Left-drag pans the 2D UV viewport
                      if (e.button === 1 || (e.button === 0 && flatSpaceHeldRef.current)) {
                        e.preventDefault()
                        flatPanRef.current = {
                          startX: e.clientX,
                          startY: e.clientY,
                          origPanX: flatViewRef.current.panX,
                          origPanY: flatViewRef.current.panY,
                          canvasRect: flatCanvasRef.current?.getBoundingClientRect() ?? null,
                        }
                        setFlatPanning(true)
                        e.currentTarget.setPointerCapture(e.pointerId)
                        return
                      }
                      if (e.button !== 0 || !activeSectionSpec) return
                      const pt = clientToFlatEditor(e.clientX, e.clientY)
                      if (!pt) return
                      const { edX, edY } = pt

                      // Stamp mode on 2D canvas: place new shape at click and auto-return to select unless Shift held
                      if (tool === 'draw' || tool === 'mask') {
                        const quick = QUICK_SHAPES.find((s) => s.id === activeShapeId)
                        handleAddShape(activeShapeId, quick?.name || getShapeZhName(activeShapeId), {
                          x: Number(edX.toFixed(1)),
                          y: Number(edY.toFixed(1)),
                          isMask: tool === 'mask',
                        })
                        if (!e.shiftKey) setTool('select')
                        return
                      }

                      // Select mode on 2D canvas: scope-aware hit-test; blank left-drag starts marquee box select
                      const liveLayers = layersBySectionRef.current[activeSection] || EMPTY_LAYERS
                      const deepPick = Boolean(e.ctrlKey || e.metaKey)
                      const pickRes = findLayerAtPointInScope(
                        liveLayers,
                        edX,
                        edY,
                        activeGroupPathRef.current,
                        deepPick,
                      )
                      let activePath = selectedPath
                      let activeNode = selectedLayer
                      let activeMulti = selectedPathsRef.current

                      const pathInsideMulti = (candidate: Path, list: Path[]) =>
                        list.some(
                          (sel) =>
                            sel.length <= candidate.length && sel.every((seg, idx) => candidate[idx] === seg),
                        )

                      if (pickRes) {
                        const picked = pickRes.path
                        const pickedNode = lookup(liveLayers, picked)
                        if (!pickedNode) return
                        if (pickRes.exitedGroup) {
                          setActiveGroupPathSync(null)
                        }
                        if (e.shiftKey) {
                          finishInteractiveGestureRef.current()
                          const curList = selectedPathsRef.current.length
                            ? selectedPathsRef.current
                            : selectedPathRef.current
                              ? [selectedPathRef.current]
                              : []
                          const { next, primary, added } = toggleSelectionPaths(curList, picked)
                          selectedPathRef.current = primary
                          selectedPathsRef.current = next
                          setSelectedPath(primary)
                          setSelectedPaths(next)
                          if (added) triggerSelectionFlash(pathKey(picked))
                          return
                        }
                        const keepMulti = !deepPick && activeMulti.length > 1 && pathInsideMulti(picked, activeMulti)
                        if (!keepMulti) {
                          const sameAsCurrent =
                            activeMulti.length <= 1 &&
                            Boolean(activePath) &&
                            pathKey(activePath) === pathKey(picked)
                          if (!sameAsCurrent) {
                            finishInteractiveGestureRef.current()
                            selectedPathRef.current = picked
                            selectedPathsRef.current = [picked]
                            setSelectedPath(picked)
                            setSelectedPaths([picked])
                          }
                          activePath = picked
                          activeNode = pickedNode
                          activeMulti = [picked]
                          if (deepPick && sameAsCurrent) {
                            triggerSelectionFlash(pathKey(picked))
                          }
                        }
                      } else {
                        // Clicked empty paint on 2D canvas -> arm marquee box select (>4px selects, <4px clears)
                        flatMarqueeRef.current = {
                          startClientX: e.clientX,
                          startClientY: e.clientY,
                          curClientX: e.clientX,
                          curClientY: e.clientY,
                          shiftKey: e.shiftKey,
                          active: false,
                          frameRect: flatFrameRef.current?.getBoundingClientRect() ?? null,
                        }
                        e.currentTarget.setPointerCapture(e.pointerId)
                        return
                      }
                      const liveLayersCheck = layersBySectionRef.current[activeSection] || EMPTY_LAYERS
                      if (activeMulti.length > 1) {
                        if (!guardSectionWritable(activeSection)) return
                        const topTargets = pruneTopPaths(activeMulti)
                        const unlockedTargets = topTargets.filter((p) => !lockedPath(liveLayersCheck, p))
                        if (!unlockedTargets.length) {
                          notify('该图层已锁定，请先解锁后再编辑')
                          return
                        }
                        const multiOrigins = new Map<
                          string,
                          { x: number; y: number; parentInv?: [number, number, number, number] }
                        >()
                        for (const p of unlockedTargets) {
                          const n = lookup(liveLayersCheck, p)
                          if (!n) continue
                          let parentInv: [number, number, number, number] | undefined
                          if (p.length > 1) {
                            const inv = parentMatrix(liveLayersCheck, p).inverse()
                            if (Number.isFinite(inv.a)) {
                              parentInv = [inv.a, inv.b, inv.c, inv.d]
                            }
                          }
                          multiOrigins.set(pathKey(p), { x: n.x ?? 0, y: n.y ?? 0, parentInv })
                        }
                        if (!multiOrigins.size) return
                        const refPath = unlockedTargets[0]
                        const refNode = lookup(liveLayersCheck, refPath)
                        flatDragRef.current = {
                          path: refPath,
                          startX: e.clientX,
                          startY: e.clientY,
                          origX: refNode?.x ?? 0,
                          origY: refNode?.y ?? 0,
                          zoom: flatViewRef.current.zoom,
                          wantAltClone: false,
                          altCloned: false,
                          canvasRect: flatCanvasRef.current?.getBoundingClientRect() ?? null,
                          multiOrigins,
                        }
                        e.currentTarget.setPointerCapture(e.pointerId)
                        return
                      }
                      if (!activePath || !activeNode) return
                      if (!guardSectionWritable(activeSection)) return
                      if (lockedPath(liveLayersCheck, activePath)) {
                        notify('该图层已锁定，请先解锁后再编辑')
                        return
                      }
                      flatDragRef.current = {
                        path: activePath,
                        startX: e.clientX,
                        startY: e.clientY,
                        origX: activeNode.x ?? 0,
                        origY: activeNode.y ?? 0,
                        zoom: flatViewRef.current.zoom,
                        wantAltClone: e.altKey,
                        altCloned: false,
                        canvasRect: flatCanvasRef.current?.getBoundingClientRect() ?? null,
                      }
                      e.currentTarget.setPointerCapture(e.pointerId)
                    }}
                    onPointerMove={(e) => {
                      if (!flatPanRef.current && !flatDragRef.current && !flatMarqueeRef.current) return
                      if (flatMarqueeRef.current) {
                        const m = flatMarqueeRef.current
                        m.curClientX = e.clientX
                        m.curClientY = e.clientY
                        if (!m.active && Math.hypot(m.curClientX - m.startClientX, m.curClientY - m.startClientY) >= 4) {
                          m.active = true
                        }
                        if (m.active && flatMarqueeElRef.current && flatFrameRef.current) {
                          const fr = m.frameRect ?? (m.frameRect = flatFrameRef.current.getBoundingClientRect())
                          const x0 = clampNum(Math.min(m.startClientX, m.curClientX) - fr.left, 0, fr.width)
                          const y0 = clampNum(Math.min(m.startClientY, m.curClientY) - fr.top, 0, fr.height)
                          const x1 = clampNum(Math.max(m.startClientX, m.curClientX) - fr.left, 0, fr.width)
                          const y1 = clampNum(Math.max(m.startClientY, m.curClientY) - fr.top, 0, fr.height)
                          const el = flatMarqueeElRef.current
                          el.style.display = 'block'
                          el.style.left = `${x0.toFixed(1)}px`
                          el.style.top = `${y0.toFixed(1)}px`
                          el.style.width = `${Math.max(1, x1 - x0).toFixed(1)}px`
                          el.style.height = `${Math.max(1, y1 - y0).toFixed(1)}px`
                        }
                        return
                      }
                      if (flatPanRef.current) {
                        pendingFlatPanRef.current = { clientX: e.clientX, clientY: e.clientY }
                        if (!flatPanRafRef.current) {
                          flatPanRafRef.current = requestAnimationFrame(() => {
                            flatPanRafRef.current = 0
                            const latest = pendingFlatPanRef.current
                            const activePan = flatPanRef.current
                            const c = flatCanvasRef.current
                            pendingFlatPanRef.current = null
                            if (!latest || !activePan || !c) return
                            const r = activePan.canvasRect ?? (activePan.canvasRect = c.getBoundingClientRect())
                            const scale = Math.max(
                              1e-4,
                              Math.min(r.width / Math.max(1, c.width), r.height / Math.max(1, c.height)),
                            )
                            const dxCanvas = (latest.clientX - activePan.startX) / scale
                            const dyCanvas = (latest.clientY - activePan.startY) / scale
                            setFlatView((prev) => ({
                              ...prev,
                              panX: activePan.origPanX + dxCanvas,
                              panY: activePan.origPanY + dyCanvas,
                            }))
                          })
                        }
                        return
                      }
                      const canvas = flatCanvasRef.current
                      if (!canvas) return
                      const drag = flatDragRef.current
                      const spec = activeSectionSpec
                      if (!drag || !spec) return
                      if (drag.wantAltClone && !drag.altCloned) {
                        if (Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) <= 3) return
                        drag.altCloned = true
                        if (!handleGizmoAltClone()) {
                          flatDragRef.current = null
                          flatGuidesRef.current = null
                          if (flatHudElRef.current) flatHudElRef.current.style.display = 'none'
                          return
                        }
                        if (selectedPathRef.current) drag.path = selectedPathRef.current
                      }
                      const rect = drag.canvasRect ?? (drag.canvasRect = canvas.getBoundingClientRect())
                      const displayScale = Math.max(
                        1e-4,
                        Math.min(rect.width / Math.max(1, canvas.width), rect.height / Math.max(1, canvas.height)),
                      )
                      const dxAtlas = (e.clientX - drag.startX) / (displayScale * Math.max(0.5, drag.zoom))
                      const dyAtlas = (e.clientY - drag.startY) / (displayScale * Math.max(0.5, drag.zoom))
                      const [m0, m1, , m3, m4] = spec.atlas_to_editor
                      const dxEd = m0 * dxAtlas + m1 * dyAtlas
                      const dyEd = m3 * dxAtlas + m4 * dyAtlas
                      if (drag.multiOrigins && drag.multiOrigins.size > 0) {
                        let axisLock: '' | 'X' | 'Y' = ''
                        let moveDx = dxEd
                        let moveDy = dyEd
                        if (e.shiftKey) {
                          if (Math.abs(moveDx) >= Math.abs(moveDy)) {
                            moveDy = 0
                            axisLock = 'X'
                          } else {
                            moveDx = 0
                            axisLock = 'Y'
                          }
                        }
                        const rdx = Number(moveDx.toFixed(1))
                        const rdy = Number(moveDy.toFixed(1))
                        const hudText = `ΔX ${rdx >= 0 ? '+' : ''}${rdx.toFixed(1)} · ΔY ${rdy >= 0 ? '+' : ''}${rdy.toFixed(1)}${axisLock ? ` · 锁${axisLock}` : ''}（${drag.multiOrigins.size} 项）`
                        flatGuidesRef.current = { hud: hudText }
                        if (flatHudElRef.current) {
                          flatHudElRef.current.textContent = hudText
                          flatHudElRef.current.style.display = 'block'
                        }
                        applyBatchToSelectedPaths((node, path) => {
                          const orig = drag.multiOrigins!.get(pathKey(path))
                          if (!orig) return node
                          let lx = moveDx
                          let ly = moveDy
                          if (orig.parentInv) {
                            const [ia, ib, ic, id] = orig.parentInv
                            lx = ia * moveDx + ic * moveDy
                            ly = ib * moveDx + id * moveDy
                          }
                          return {
                            ...node,
                            x: Number((orig.x + lx).toFixed(1)),
                            y: Number((orig.y + ly).toFixed(1)),
                          }
                        }, true)
                        return
                      }
                      let dxLocal = dxEd
                      let dyLocal = dyEd
                      if (drag.path.length > 1) {
                        const liveLayers =
                          pendingInteractiveRef.current?.docId === docRef.current?.id &&
                          pendingInteractiveRef.current?.section === activeSection
                            ? pendingInteractiveRef.current.layers
                            : layersBySectionRef.current[activeSection] || EMPTY_LAYERS
                        if (lookup(liveLayers, drag.path)) {
                          const inv = parentMatrix(liveLayers, drag.path).inverse()
                          if (Number.isFinite(inv.a)) {
                            dxLocal = inv.a * dxEd + inv.c * dyEd
                            dyLocal = inv.b * dxEd + inv.d * dyEd
                          }
                        }
                      }
                      let axisLock: '' | 'X' | 'Y' = ''
                      if (e.shiftKey) {
                        if (Math.abs(dxLocal) >= Math.abs(dyLocal)) {
                          dyLocal = 0
                          axisLock = 'X'
                        } else {
                          dxLocal = 0
                          axisLock = 'Y'
                        }
                      }
                      let nx = drag.origX + dxLocal
                      let ny = drag.origY + dyLocal
                      let guideX: number | undefined
                      let guideY: number | undefined
                      let kindX: 'center' | 'layer' | undefined
                      let kindY: 'center' | 'layer' | undefined
                      // Smart magnetic alignment guides (section center + strictly nearest sibling layer center; hold Ctrl to bypass)
                      if (!e.ctrlKey && !e.metaKey && drag.path.length === 1) {
                        const snapTol = Math.max(3, 6 / Math.max(0.5, drag.zoom))
                        const centerSnappedX = axisLock !== 'Y' && Math.abs(nx) <= snapTol
                        if (centerSnappedX) {
                          nx = 0
                          guideX = 0
                          kindX = 'center'
                        }
                        const centerSnappedY = axisLock !== 'X' && Math.abs(ny) <= snapTol
                        if (centerSnappedY) {
                          ny = 0
                          guideY = 0
                          kindY = 'center'
                        }
                        if (!centerSnappedX || !centerSnappedY) {
                          const liveLayers = layersBySectionRef.current[activeSection] || EMPTY_LAYERS
                          let bestDx = Infinity
                          let bestDy = Infinity
                          const selfIdx = drag.path[0]
                          for (let i = 0; i < liveLayers.length && i < 600; i += 1) {
                            if (i === selfIdx) continue
                            const sib = liveLayers[i]
                            if (!sib || sib.hidden) continue
                            if (!centerSnappedX && axisLock !== 'Y') {
                              const d = Math.abs(nx - (sib.x ?? 0))
                              if (d <= snapTol && d < bestDx) {
                                bestDx = d
                                guideX = sib.x ?? 0
                                kindX = 'layer'
                              }
                            }
                            if (!centerSnappedY && axisLock !== 'X') {
                              const d = Math.abs(ny - (sib.y ?? 0))
                              if (d <= snapTol && d < bestDy) {
                                bestDy = d
                                guideY = sib.y ?? 0
                                kindY = 'layer'
                              }
                            }
                          }
                          if (guideX !== undefined && kindX === 'layer') nx = guideX
                          if (guideY !== undefined && kindY === 'layer') ny = guideY
                        }
                      }
                      const rx = Number(nx.toFixed(1))
                      const ry = Number(ny.toFixed(1))
                      const snapNote = axisLock
                        ? `锁${axisLock}`
                        : kindX === 'center' || kindY === 'center'
                          ? '对齐中线'
                          : kindX === 'layer' || kindY === 'layer'
                            ? '对齐图层'
                            : ''
                      const hudText = `X ${rx.toFixed(1)} · Y ${ry.toFixed(1)}${snapNote ? ` · ${snapNote}` : ''}`
                      flatGuidesRef.current = { x: guideX, y: guideY, kindX, kindY, hud: hudText }
                      if (flatHudElRef.current) {
                        flatHudElRef.current.textContent = hudText
                        flatHudElRef.current.style.display = 'block'
                      }
                      updateSelectedLayer({ x: rx, y: ry }, true, true)
                    }}
                    onPointerUp={(e) => {
                      if (flatPanRafRef.current) {
                        cancelAnimationFrame(flatPanRafRef.current)
                        flatPanRafRef.current = 0
                      }
                      pendingFlatPanRef.current = null
                      if (flatPanRef.current) {
                        flatPanRef.current = null
                        setFlatPanning(false)
                      }
                      if (flatMarqueeRef.current) {
                        const m = flatMarqueeRef.current
                        flatMarqueeRef.current = null
                        if (flatMarqueeElRef.current) flatMarqueeElRef.current.style.display = 'none'
                        if (!m.active) {
                          if (
                            !m.shiftKey &&
                            !e.ctrlKey &&
                            !e.metaKey &&
                            (activeGroupPathRef.current || selectedPathRef.current || selectedPathsRef.current.length)
                          ) {
                            finishInteractiveGestureRef.current()
                            setActiveGroupPathSync(null)
                            selectedPathRef.current = null
                            selectedPathsRef.current = []
                            setSelectedPath(null)
                            setSelectedPaths([])
                          }
                        } else {
                          const p0 = clientToFlatEditor(m.startClientX, m.startClientY)
                          const p1 = clientToFlatEditor(m.curClientX, m.startClientY)
                          const p2 = clientToFlatEditor(m.curClientX, m.curClientY)
                          const p3 = clientToFlatEditor(m.startClientX, m.curClientY)
                          if (p0 && p1 && p2 && p3) {
                            const selMinX = Math.min(p0.edX, p1.edX, p2.edX, p3.edX)
                            const selMaxX = Math.max(p0.edX, p1.edX, p2.edX, p3.edX)
                            const selMinY = Math.min(p0.edY, p1.edY, p2.edY, p3.edY)
                            const selMaxY = Math.max(p0.edY, p1.edY, p2.edY, p3.edY)
                            const liveLayers = layersBySectionRef.current[activeSection] || EMPTY_LAYERS
                            const curGroup = activeGroupPathRef.current
                            const scopeGroup = curGroup ? lookup(liveLayers, curGroup) : null
                            const validScope =
                              curGroup &&
                              scopeGroup &&
                              scopeGroup.type === 'group' &&
                              !scopeGroup.hidden &&
                              !lockedPath(liveLayers, curGroup) &&
                              Array.isArray(scopeGroup.children)
                            const scopeNodes = validScope ? scopeGroup.children : liveLayers
                            const scopePrefix: Path = validScope ? curGroup : []
                            const scopeParentMat = validScope
                              ? parentMatrix(liveLayers, curGroup).multiply(localMatrix(scopeGroup))
                              : new DOMMatrix()
                            const hitPaths: Path[] = []
                            for (let i = 0; i < scopeNodes.length; i++) {
                              const node = scopeNodes[i]
                              if (!node || node.hidden || node.locked) continue
                              if (node.type !== 'group' && !node.is_mask && (node.alpha ?? 255) <= 0) continue
                              const b = computeLayerWorldBounds(node, scopeParentMat)
                              if (!b) continue
                              if (b[2] >= selMinX && b[0] <= selMaxX && b[3] >= selMinY && b[1] <= selMaxY) {
                                hitPaths.push([...scopePrefix, i])
                              }
                            }
                            finishInteractiveGestureRef.current()
                            const existing = selectedPathsRef.current.length
                              ? selectedPathsRef.current
                              : selectedPathRef.current
                                ? [selectedPathRef.current]
                                : []
                            const nextPaths = m.shiftKey
                              ? pruneTopPaths([...existing, ...hitPaths])
                              : pruneTopPaths(hitPaths)
                            const nextPrimary = nextPaths.length ? nextPaths[nextPaths.length - 1] : null
                            selectedPathRef.current = nextPrimary
                            selectedPathsRef.current = nextPaths
                            setSelectedPath(nextPrimary)
                            setSelectedPaths(nextPaths)
                            drawFlatCanvasRef.current()
                          }
                        }
                        return
                      }
                      if (flatDragRef.current) {
                        flatDragRef.current = null
                        flatGuidesRef.current = null
                        if (flatHudElRef.current) flatHudElRef.current.style.display = 'none'
                        finishInteractiveGesture()
                        drawFlatCanvasRef.current()
                      }
                    }}
                    onPointerCancel={() => {
                      if (flatPanRafRef.current) {
                        cancelAnimationFrame(flatPanRafRef.current)
                        flatPanRafRef.current = 0
                      }
                      pendingFlatPanRef.current = null
                      if (flatPanRef.current) {
                        flatPanRef.current = null
                        setFlatPanning(false)
                      }
                      if (flatMarqueeRef.current) {
                        flatMarqueeRef.current = null
                        if (flatMarqueeElRef.current) flatMarqueeElRef.current.style.display = 'none'
                      }
                      if (flatDragRef.current) {
                        flatDragRef.current = null
                        flatGuidesRef.current = null
                        if (flatHudElRef.current) flatHudElRef.current.style.display = 'none'
                        finishInteractiveGesture()
                        drawFlatCanvasRef.current()
                      }
                    }}
                  />
                  <div
                    ref={flatMarqueeElRef}
                    className="fl-flat-marquee"
                    style={{ display: 'none' }}
                    aria-hidden="true"
                  />
                  <div
                    ref={flatHudElRef}
                    className="fl-ed3d-2d-hud"
                    style={{ display: 'none' }}
                    aria-hidden="true"
                  />
                </div>
                {(Math.abs(flatView.zoom - 1) > 0.01 ||
                  Math.abs(flatView.panX) > 1 ||
                  Math.abs(flatView.panY) > 1) && (
                  <button
                    type="button"
                    className="fl-ed3d-2d-zoom-pill"
                    data-tooltip="单击或双击画布复位 2D 视图（滚轮缩放 · 中键/空格拖拽平移）"
                    onClick={() => setFlatView({ zoom: 1, panX: 0, panY: 0 })}
                  >
                    {Math.round(flatView.zoom * 100)}% · 复位
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Contextual Quick-Action Floating Mini-Bar when a layer is selected */}
          {studioMode === 'decal' && selectedPath && selectedLayer && !busy && (() => {
            const selBarTargets = selectedPaths.length ? selectedPaths : [selectedPath]
            const anyUnlocked = selBarTargets.some((p) => !lookup(currentLayers, p)?.locked)
            const anyVisible = selBarTargets.some((p) => !lookup(currentLayers, p)?.hidden)
            const aboveHotbar = hotbarPos.orient === 'h' && hotbarPos.y > 0.78
            return (
              <div
                className={`fl-ed3d-sel-bar${aboveHotbar ? ' is-above-hotbar' : ''}`}
                role="toolbar"
                aria-label="选中图层快捷操作"
              >
                {viewMode !== '2d' && (
                  <button
                    type="button"
                    className="fl-ed3d-sel-btn"
                    data-tooltip="聚焦并锁定 3D 镜头旋转中心到此图层（F）"
                    onClick={() => {
                      if (!showroomRef.current?.focusSelection()) {
                        showroomRef.current?.focusCamera(activeSection)
                      }
                    }}
                  >
                    聚焦
                  </button>
                )}
                <button
                  type="button"
                  className="fl-ed3d-sel-btn"
                  data-tooltip="原位复制所选图层（Ctrl+D 或 Alt+拖拽）"
                  onClick={() => handleDuplicatePaths(selBarTargets)}
                >
                  复制
                </button>
                {MIRROR_PAIRS[activeSection] && (
                  <button
                    type="button"
                    className="fl-ed3d-sel-btn"
                    data-tooltip={`镜像所选并追加到${SECTION_LABELS[MIRROR_PAIRS[activeSection]!]}`}
                    onClick={() => void handleMirror('append')}
                  >
                    镜像
                  </button>
                )}
                {crossSeamEnabled && viewMode !== '2d' && (
                  <button
                    type="button"
                    className="fl-ed3d-sel-btn is-lab"
                    data-tooltip="实验功能：沿当前 3D 视角把此贴纸续投到相邻被截断的车顶/车窗分区（Ctrl+Z 可一键撤回）"
                    onClick={handleProjectSelectedAcrossSeams}
                  >
                    跨缝补投
                  </button>
                )}
                <span className="fl-ed3d-sel-sep" aria-hidden="true" />
                <button
                  type="button"
                  className="fl-ed3d-sel-btn"
                  onClick={() => handleMoveLayerEdge(selectedPath, 'top')}
                >
                  置顶
                </button>
                <button
                  type="button"
                  className="fl-ed3d-sel-btn"
                  onClick={() => handleMoveLayerEdge(selectedPath, 'bottom')}
                >
                  置底
                </button>
                <span className="fl-ed3d-sel-sep" aria-hidden="true" />
                <button
                  type="button"
                  className={`fl-ed3d-sel-btn${!anyUnlocked ? ' is-on' : ''}`}
                  onClick={() => {
                    if (selBarTargets.length > 1) {
                      applyBatchToSelectedPaths((l) => ({ ...l, locked: anyUnlocked }), false, true)
                    } else {
                      updateSelectedLayer({ locked: !selectedLayer.locked }, false)
                    }
                  }}
                >
                  {!anyUnlocked ? '解锁' : '锁定'}
                </button>
                <button
                  type="button"
                  className={`fl-ed3d-sel-btn${!anyVisible ? ' is-on' : ''}`}
                  data-tooltip={!anyVisible ? '恢复显示（H）' : '隐藏所选图层（H）'}
                  onClick={() => {
                    if (selBarTargets.length > 1) {
                      applyBatchToSelectedPaths((l) => ({ ...l, hidden: anyVisible }), false, true)
                    } else {
                      handleToggleHiddenPath(selectedPath)
                    }
                  }}
                >
                  {!anyVisible ? '显示' : '隐藏'}
                </button>
                <button
                  type="button"
                  className="fl-ed3d-sel-btn is-danger"
                  data-tooltip="删除所选图层（Del）"
                  onClick={() => handleDeletePaths(selBarTargets)}
                >
                  删除
                </button>
              </div>
            )
          })()}

          {/* Bottom-Center Floating Frosted Dock (directly reuses Formloom Editor.tsx .ed-dock!) */}
          <div className="ed-dock fl-ed3d-dock" aria-label="涂装快捷底栏">
            {studioMode === 'decal' && (
              <Seg<LiveryTool>
                label="曲面工具"
                value={tool}
                onChange={setTool}
                options={[
                  {
                    value: 'select',
                    title: '环视与选择 · V（左键环视，单击选层 / 点空白取消 / 双击他面切面）',
                    label: <ToolGlyph path="M4 3l14 11-7 1-3 6z" />,
                  },
                  {
                    value: 'draw',
                    title: '曲面落笔 · S（单击盖印后自动回选择，按住 Shift 连续添加）',
                    label: <ToolGlyph path="M4 20l4-1L21 6l-3-3L5 16zM15 6l3 3" />,
                  },
                  {
                    value: 'mask',
                    title: '曲面蒙版 · M（单击挖穿后自动回选择，按住 Shift 连续挖穿）',
                    label: <ToolGlyph path="M4 4h16v16H4zM9 12a3 3 0 1 0 6 0 3 3 0 1 0-6 0" />,
                  },
                ]}
              />
            )}

            <div className={studioMode === 'decal' ? 'ed-dock-views' : 'fl-ed3d-dock-bare'}>
              {studioMode === 'decal' && (
                <>
                  <button
                    type="button"
                    aria-label="3D 展厅视图"
                    aria-pressed={viewMode === '3d'}
                    data-tooltip="纯 3D 摄影棚视图"
                    onClick={() => setViewMode('3d')}
                  >
                    <ToolGlyph path="M12 3 20 7.5v9L12 21 4 16.5v-9L12 3ZM12 12 20 7.5M12 12 4 7.5M12 12v9" />
                  </button>
                  <button
                    type="button"
                    aria-label="双屏联动视图"
                    aria-pressed={viewMode === 'split'}
                    data-tooltip="3D 车身 + 2D 平面双屏联动"
                    onClick={() => setViewMode('split')}
                  >
                    <ToolGlyph path="M3 5h18v14H3zM12 5v14" />
                  </button>
                  <button
                    type="button"
                    aria-label="2D 平面视图"
                    aria-pressed={viewMode === '2d'}
                    data-tooltip="纯 2D 分区平面精修"
                    onClick={() => setViewMode('2d')}
                  >
                    <ToolGlyph path="M4 5h16v14H4zM8 9h8M8 13h5" />
                  </button>
                  <button
                    type="button"
                    aria-label="高亮当前喷涂分区边界"
                    aria-pressed={highlightSection}
                    data-tooltip="显示当前车面边界线（查看贴图裁切范围）"
                    onClick={() => setHighlightSection((v) => !v)}
                  >
                    <ToolGlyph path="M4 9V5a1 1 0 0 1 1-1h4m6 0h4a1 1 0 0 1 1 1v4m0 6v4a1 1 0 0 1-1 1h-4M9 20H5a1 1 0 0 1-1-1v-4" />
                  </button>
                  {viewMode !== '3d' && (
                    <button
                      type="button"
                      aria-label="显示 2D 车壳线框导轨"
                      aria-pressed={showGuide}
                      data-tooltip={showGuide ? '隐藏 2D 车壳线框导轨' : '显示 2D 车壳线框导轨'}
                      onClick={() => setShowGuide((v) => !v)}
                    >
                      <ToolGlyph path="M4 4h16v16H4zM4 12h16M12 4v16" />
                    </button>
                  )}
                </>
              )}

              {crossSeamEnabled && studioMode === 'decal' && viewMode !== '2d' && (
                <button
                  type="button"
                  className={`fl-ed3d-dock-lab-btn${crossSeamMode ? ' is-on' : ''}`}
                  aria-label="跨接缝投影落笔"
                  aria-pressed={crossSeamMode}
                  data-tooltip={
                    crossSeamMode
                      ? '实验功能 · 跨接缝投影已启用：在 3D 曲面落笔（S）时自动对齐相邻车顶/车窗分区（点击暂停）'
                      : '实验功能 · 跨接缝投影已暂停（点击开启）'
                  }
                  onClick={() => setCrossSeamMode((v) => !v)}
                >
                  跨缝
                </button>
              )}

              {(studioMode !== 'decal' || viewMode !== '2d') && (
                <>
                  <button
                    type="button"
                    aria-label="UV 畸变热区与接缝参考线"
                    aria-pressed={showUvHeatmap}
                    data-tooltip="UV 畸变热区与接缝参考线（绿=安全 · 琥珀=中拉伸 · 红=高畸变 · 亮线=UV接缝）"
                    onClick={() => setShowUvHeatmap((v) => !v)}
                  >
                    <ToolGlyph path="M3 7.5C6 4.5 9 10.5 12 7.5s6 3 9 0M3 12.5c3-3 6 3 9 0s6 3 9 0M3 17.5c3-3 6 3 9 0s6 3 9 0" />
                  </button>
                  <button
                    type="button"
                    aria-label="切换影棚布光"
                    aria-pressed={envMenuOpen || isOutdoorPreset(showroomPreset)}
                    data-tooltip={`光影环境：${activePresetMeta.label}（点击展开 6 种影棚与实景预设）`}
                    onClick={() => {
                      setHelpOpen(false)
                      setEnvMenuOpen((v) => !v)
                    }}
                  >
                    <ToolGlyph
                      path={
                        showroomPreset === 'daylight'
                          ? 'M12 4v2M12 18v2M4 12h2M18 12h2M6.3 6.3l1.4 1.4M16.3 16.3l1.4 1.4M6.3 17.7l1.4-1.4M16.3 7.7l1.4-1.4M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7Z'
                          : showroomPreset === 'sunset'
                            ? 'M3 16h18M7 16a5 5 0 0 1 10 0M12 6v3M6.2 9.2l2 2M17.8 9.2l-2 2M5 19h14'
                            : showroomPreset === 'neon'
                              ? 'M12 3a6 6 0 0 0 9 7.5A8 8 0 1 1 12 3ZM17 4v3M15.5 5.5h3'
                              : showroomPreset === 'area'
                                ? 'M4 5h16v4H4zM6 12l-1.5 5M18 12l1.5 5M12 12v6'
                                : showroomPreset === 'frame'
                                  ? 'M3 9l9-4 9 4-9 4-9-4ZM7 18h10'
                                  : 'M4 17c3.2-4 12.8-4 16 0M6 8h12'
                      }
                    />
                  </button>
                </>
              )}

              <button
                type="button"
                className={keyEcho === 'focus' ? 'is-key-echo-accent' : undefined}
                aria-label="专注看车模式"
                aria-pressed={focusMode}
                data-tooltip={focusMode ? '退出专注模式 · Ctrl+\\' : '专注看车（隐藏两侧栏）· Ctrl+\\'}
                onClick={() => setFocusMode((v) => !v)}
              >
                <ToolGlyph
                  path={
                    focusMode
                      ? 'M9 3H4v5M15 3h5v5M9 21H4v-5M15 21h5v-5'
                      : 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5'
                  }
                />
              </button>
            </div>

            <div className="ed-dock-views">
              <button
                type="button"
                aria-label="操作与快捷键速查"
                aria-pressed={helpOpen}
                data-tooltip="操作与快捷键速查 · ?"
                onClick={() => {
                  setEnvMenuOpen(false)
                  setHelpOpen((v) => !v)
                }}
              >
                <ToolGlyph path="M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Zm-3-13a3 3 0 1 1 4.6 2.6c-1.1.7-1.6 1.1-1.6 2.4m0 3.5h.01" />
              </button>
            </div>
          </div>

          {/* Collapsible Quick Asset Stamp Tray (anchored cleanly on right edge of viewport) */}
          {studioMode === 'decal' && quickTrayOpen && doc && (
            <div className="fl-ed3d-quick-tray-dock">
              <QuickAssetTray
                open={quickTrayOpen}
                onClose={() => setQuickTrayOpen(false)}
                projectId={project?.id ?? null}
                carOrdinal={doc.vehicle.ordinal}
                account={doc.source_account ?? null}
                activeSectionLabel={SECTION_LABELS[activeSection]}
                busy={busy || saving}
                onStampFavoriteSticker={handleStampFavoriteSticker}
                onStampProjectAsset={handleStampProjectAsset}
                onOpenInsertModal={() => {
                  setQuickTrayOpen(false)
                  setInsertOpen(true)
                }}
              />
            </div>
          )}

          {/* Compact UV Heatmap Legend Pill when enabled */}
          {showUvHeatmap && show3DViewport && doc && (
            <div className="fl-ed3d-uv-legend" role="status" aria-label="UV 畸变热区图例">
              <span className="fl-ed3d-uv-legend-item">
                <i className="fl-ed3d-uv-dot is-safe" aria-hidden="true" />
                <span>绿=安全</span>
              </span>
              <span className="fl-ed3d-uv-legend-sep" aria-hidden="true">·</span>
              <span className="fl-ed3d-uv-legend-item">
                <i className="fl-ed3d-uv-dot is-mid" aria-hidden="true" />
                <span>琥珀=中拉伸</span>
              </span>
              <span className="fl-ed3d-uv-legend-sep" aria-hidden="true">·</span>
              <span className="fl-ed3d-uv-legend-item">
                <i className="fl-ed3d-uv-dot is-high" aria-hidden="true" />
                <span>红=高畸变</span>
              </span>
              <span className="fl-ed3d-uv-legend-sep" aria-hidden="true">·</span>
              <span className="fl-ed3d-uv-legend-item">
                <i className="fl-ed3d-uv-line" aria-hidden="true" />
                <span>亮线=UV接缝</span>
              </span>
              <button
                type="button"
                className="fl-ed3d-uv-legend-close"
                aria-label="关闭 UV 畸变热区"
                onClick={() => setShowUvHeatmap(false)}
              >
                <Icon name="close" size={11} />
              </button>
            </div>
          )}

          {/* 3D Showroom Lighting & Outdoor Environment Picker Popover */}
          {envMenuOpen && (studioMode !== 'decal' || viewMode !== '2d') && (
            <>
              <div className="fl-ed3d-pop-scrim" onClick={() => setEnvMenuOpen(false)} />
              <div
                ref={envPopRef}
                className="fl-ed3d-env-pop"
                role="dialog"
                aria-modal="true"
                aria-label="展厅光影环境"
              >
                <div className="fl-ed3d-inline-row" style={{ marginBottom: 6 }}>
                  <strong style={{ fontSize: 12 }}>展厅光影棚</strong>
                  <button type="button" className="fl-ed3d-row-act" aria-label="关闭" onClick={() => setEnvMenuOpen(false)}>
                    <Icon name="close" size={12} />
                  </button>
                </div>
                {(['studio', 'outdoor'] as const).map((grp) => (
                  <div key={grp} className="fl-ed3d-env-group">
                    <span className="fl-ed3d-env-group-title">{grp === 'studio' ? '专业摄影棚' : '实景验漆'}</span>
                    <div className="fl-ed3d-env-grid">
                      {STUDIO_PRESETS.filter((p) => p.group === grp).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          className={`fl-ed3d-env-opt${showroomPreset === opt.id ? ' is-active' : ''}`}
                          aria-pressed={showroomPreset === opt.id}
                          onClick={() => selectShowroomPreset(opt.id)}
                        >
                          <i className="fl-ed3d-env-orb" style={{ background: opt.swatch }} aria-hidden="true" />
                          <span className="fl-ed3d-env-copy">
                            <strong>{opt.label}</strong>
                            <small>{opt.hint}</small>
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}

          {/* Crisp Floating Shortcut Popover (replaces old bottom-left hint bar) */}
          {helpOpen && (
            <>
              <div className="fl-ed3d-pop-scrim" onClick={() => setHelpOpen(false)} />
              <div
                ref={helpPopRef}
                className="fl-ed3d-help-pop"
                role="dialog"
                aria-modal="true"
                aria-label="涂装编辑器快捷键"
              >
                <div className="fl-ed3d-inline-row" style={{ marginBottom: 6 }}>
                  <strong style={{ fontSize: 12 }}>涂装工作台速查</strong>
                  <button type="button" className="fl-ed3d-row-act" aria-label="关闭" onClick={() => setHelpOpen(false)}>
                    <Icon name="close" size={12} />
                  </button>
                </div>
                <div className="fl-ed3d-help-rows">
                  <span>环视 / 平移 / 缩放</span><kbd>左键 / 右键 / 滚轮</kbd>
                  <span>环视选位 · 曲面落笔 · 蒙版</span><kbd>V / S / M</kbd>
                  <span>微调位置 · 旋转 · 缩放</span><kbd>方向键 · Q/E · -/=</kbd>
                  <span>调整层级（置底 / 置顶）</span><kbd>[ / ] · Ctrl+[/]</kbd>
                  <span>水平翻转 / 垂直翻转</span><kbd>Shift+H / Shift+V</kbd>
                  <span>确认落位 / 取消选中</span><kbd>Enter / Esc</kbd>
                  <span>隐藏选中层 · 聚焦图层 / 整面</span><kbd>H · F / Shift+F</kbd>
                  <span>穿透编组点选 · Alt 拖克隆 · 锁轴</span><kbd>Ctrl+点 / Alt·Shift+拖</kbd>
                  <span>快选钉选形状（与贴图编辑器同步）</span><kbd>1 – 9</kbd>
                  <span>复制 / 粘贴 / 原位副本</span><kbd>Ctrl+C / V / D</kbd>
                  <span>全选本面 / 切换同级层</span><kbd>Ctrl+A · Tab</kbd>
                  <span>多选图层编组 / 无损解组</span><kbd>Ctrl+G / Shift+G</kbd>
                  <span>删除所选图层</span><kbd>Delete / Backspace</kbd>
                  <span>复位 45° 摄影棚视角</span><kbd>0</kbd>
                  <span>2D 画布快闪定位选中层</span><kbd>G</kbd>
                  <span>专注看车（收放左右栏）</span><kbd>Ctrl + \</kbd>
                  <span>保存草稿 / 撤销 / 重做</span><kbd>Ctrl+S / Z / Y</kbd>
                </div>
              </div>
            </>
          )}
        </section>

        {/* Right Panel: Specialized per Mode (Decal: Properties <-> Full 1,400+ ShapeBank / Paint: Dedicated Paint Studio) */}
        {!focusMode && (
          <aside className="fl-ed3d-pane">
            <div className="fl-ed3d-pane-head">
              {studioMode === 'paint' ? (
                <>
                  <span>整车漆面工坊</span>
                  <span className="fl-ed3d-mono" style={{ color: 'var(--text-3)' }}>
                    {activeAdvHash ? '子组细调' : ZONE_SHORT_LABELS[activeCoreZone]}
                  </span>
                </>
              ) : studioMode === 'kit' ? (
                <>
                  <span>外观改件工坊</span>
                  <span className="fl-ed3d-mono" style={{ color: 'var(--text-3)' }}>
                    {kitSlots.filter((s) => s.modified).length > 0
                      ? `已改 ${kitSlots.filter((s) => s.modified).length} 项`
                      : '原厂外观'}
                  </span>
                </>
              ) : (
                <div className="fl-ed3d-pane-head-row">
                  <Seg<'props' | 'shapes' | 'icons' | 'text'>
                    label="右栏面板切换"
                    className="fl-ed3d-seg fl-ed3d-seg-full"
                    value={decalRightTab}
                    onChange={setDecalRightTab}
                    options={[
                      { value: 'props', label: '属性' },
                      { value: 'shapes', label: '形状' },
                      { value: 'icons', label: '图标' },
                      { value: 'text', label: '文字' },
                    ]}
                  />
                  <button
                    type="button"
                    className={`fl-ed3d-tray-toggle${quickTrayOpen ? ' is-open' : ''}`}
                    disabled={!doc || busy || saving}
                    aria-pressed={quickTrayOpen}
                    aria-label="展开或收起常用收藏与本车素材托盘"
                    data-tooltip={quickTrayOpen ? '收起常用素材盖章托盘' : '展开「★ 常用收藏 / 本车素材」快捷盖章托盘'}
                    onClick={() => setQuickTrayOpen((v) => !v)}
                  >
                    <span className="fl-ed3d-tray-star" aria-hidden="true">★</span>
                    <span>托盘</span>
                  </button>
                </div>
              )}
            </div>

            <div
              key={`${studioMode}-${studioMode === 'decal' ? decalRightTab : 'pane'}`}
              className={`fl-ed3d-pane-body fl-tab-swap${studioMode === 'decal' && decalRightTab === 'shapes' ? ' is-shapes-mode' : ''}`}
            >
              {studioMode === 'kit' ? (
                <>
                  <div className="fl-ed3d-card">
                    <div className="fl-ed3d-card-head">
                      <span className="fl-ed3d-section-label">3D 车身部位即时换装</span>
                      <button
                        type="button"
                        className="fl-ed3d-chip-action"
                        disabled={!hasCustomAppearance || kitApplying || busy || saving}
                        onClick={() => void handleUpdateAppearance({ upgrades: {} })}
                      >
                        恢复原厂
                      </button>
                    </div>
                    <p className="fl-ed3d-kit-sub">
                      直接点击 3D 车身上的部位标签可飞近聚焦，再次点击或按 ‹ › 即时轮换；改件仅作展厅预览车壳，实时保留未保存贴纸，不影响游戏原车改装。
                    </p>
                    {kitSaveError && (
                      <div className="fl-ed3d-kit-err" role="alert">
                        {kitSaveError}
                      </div>
                    )}
                  </div>

                  {kitCatalogError ? (
                    <div className="fl-ed3d-card">
                      <div className="fl-ed3d-kit-err" role="alert">
                        {kitCatalogError}
                      </div>
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={() => setKitCatalogRetry((n) => n + 1)}
                      >
                        重试读取改件
                      </button>
                    </div>
                  ) : kitCatalogLoading || (kitOrdinal && !kitCatalog) ? (
                    <div className="fl-ed3d-card">
                      <div className="fl-ed3d-kit-sub" role="status">
                        <LoadingIndicator label="正在扫描当前车型可选的外观改件…" size={16} />
                      </div>
                    </div>
                  ) : kitSlots.length === 0 ? (
                    <div className="fl-ed3d-card">
                      <span className="fl-ed3d-kit-sub">
                        当前车型暂无原厂可选的外观改件（宽体、前后杠、尾翼等）。
                      </span>
                    </div>
                  ) : (
                    kitSlots.map((slot) => {
                      const isActive = slot.id === effectiveActiveKitSlot
                      const enabledCount = slot.options.filter((o) => !o.disabled).length
                      const showOptions = kitSlots.length <= 3 || isActive
                      return (
                        <div
                          key={slot.id}
                          className={
                            'fl-ed3d-card fl-ed3d-kit-card' +
                            (isActive ? ' is-active' : '') +
                            (slot.modified ? ' is-modified' : '')
                          }
                        >
                          <div
                            className="fl-ed3d-kit-head"
                            onClick={() => handleKitHotspotClick(slot.id)}
                          >
                            <div className="fl-ed3d-kit-title-wrap">
                              <span className="fl-ed3d-kit-dot" aria-hidden="true" />
                              <span className="fl-ed3d-section-label">{slot.label}</span>
                              <span className="fl-ed3d-kit-cur">{slot.selectedLabel}</span>
                            </div>
                            {enabledCount > 1 && (
                              <div className="fl-ed3d-kit-arrows" onClick={(e) => e.stopPropagation()}>
                                <button
                                  type="button"
                                  className="fl-ed3d-kit-arrow"
                                  disabled={kitApplying || busy || saving}
                                  aria-label={`上一个${slot.label}`}
                                  onClick={() => handleKitHotspotCycle(slot.id, -1)}
                                >
                                  <svg
                                    width="10"
                                    height="10"
                                    viewBox="0 0 12 12"
                                    fill="none"
                                    stroke="currentColor"
                                    strokeWidth="1.8"
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                    aria-hidden="true"
                                  >
                                    <path d="M7.5 2.5L4 6l3.5 3.5" />
                                  </svg>
                                </button>
                                <button
                                  type="button"
                                  className="fl-ed3d-kit-arrow"
                                  disabled={kitApplying || busy || saving}
                                  aria-label={`下一个${slot.label}`}
                                  onClick={() => handleKitHotspotCycle(slot.id, 1)}
                                >
                                  <svg
                                    width="10"
                                    height="10"
                                    viewBox="0 0 12 12"
                                    fill="none"
                                    stroke="currentColor"
                                    strokeWidth="1.8"
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                    aria-hidden="true"
                                  >
                                    <path d="M4.5 2.5L8 6l-3.5 3.5" />
                                  </svg>
                                </button>
                              </div>
                            )}
                          </div>
                          {showOptions && (
                            <div className="fl-ed3d-kit-opts" role="radiogroup" aria-label={slot.label}>
                              {slot.options.map((opt) => {
                                const selected = opt.key === slot.selectedKey
                                return (
                                  <button
                                    key={opt.key}
                                    type="button"
                                    role="radio"
                                    aria-checked={selected}
                                    disabled={opt.disabled || kitApplying || busy || saving}
                                    data-tooltip={opt.title !== opt.label ? opt.title : undefined}
                                    className={'fl-ed3d-kit-opt' + (selected ? ' is-selected' : '')}
                                    onClick={() => handleSelectKitOption(slot.id, opt.key)}
                                  >
                                    <span className="fl-ed3d-kit-opt-dot" aria-hidden="true" />
                                    <span className="fl-ed3d-kit-opt-name">{opt.label}</span>
                                  </button>
                                )
                              })}
                            </div>
                          )}
                        </div>
                      )
                    })
                  )}
                </>
              ) : studioMode === 'paint' ? (
                <>
                  {/* Paint Independent Undo/Redo + A/B/C Quick-Compare Snapshots + Learned/Remote Finish Dictionary */}
                  <PaintExtrasBar
                    canUndo={canUndoPaint}
                    canRedo={canRedoPaint}
                    undoCount={paintUndoCount}
                    redoCount={paintRedoCount}
                    onUndo={undoPaint}
                    onRedo={redoPaint}
                    snapshots={paintSnapshots}
                    activeSlot={activePaintSlotId}
                    onSaveSlot={(slot) => {
                      savePaintSlot(slot)
                      notify(`已将当前整车漆面存入方案 ${slot}`)
                    }}
                    onApplySlot={(slot) => {
                      if (applyPaintSlot(slot)) notify(`已切换至车漆方案 ${slot}`)
                    }}
                    onClearSlot={(slot) => {
                      clearPaintSlot(slot)
                      notify(`已清空车漆方案 ${slot}`)
                    }}
                    onCatalogUpdated={() => setPaintCatalogRev((r) => r + 1)}
                    onNotify={notify}
                    initialDictionaryMeta={paintCatalogMeta}
                    catalogRevision={paintCatalogRev}
                    disabled={!doc || busy || saving}
                  />

                  {/* Card 1: Classic OEM Paint Swatches + 1-Click Reset to Stock */}
                  <div className="fl-ed3d-card">
                    <div className="fl-ed3d-card-head">
                      <span className="fl-ed3d-section-label">经典原厂速选</span>
                      <button
                        type="button"
                        className="fl-ed3d-chip-action"
                        onClick={handleResetActivePaintToStock}
                      >
                        还原原厂默认
                      </button>
                    </div>
                    <div className="fl-ed3d-oem-grid">
                      {CLASSIC_OEM_SWATCHES.map((sw) => {
                        const isMatch =
                          paintTab !== 'vinyl_finish' &&
                          (paintTab === 'window_tint'
                            ? paint.window_tint.hex.toUpperCase() === sw.hex
                            : activePaintSlot.hex?.toUpperCase() === sw.hex)
                        return (
                          <button
                            key={sw.hex}
                            type="button"
                            className={`fl-ed3d-oem-chip${isMatch ? ' active' : ''}`}
                            style={{ background: sw.hex }}
                            aria-label={`${sw.name} ${sw.hex}`}
                            data-tooltip={`${sw.name} · ${sw.hex}`}
                            onClick={() => applyPaletteColorToPaint(sw.hex)}
                          />
                        )
                      })}
                    </div>
                  </div>

                  {/* Card 2: 8 FH6 Paint Zones + Collapsible Advanced Paint Groups */}
                  <div className="fl-ed3d-card">
                    <div className="fl-ed3d-card-head">
                      <span className="fl-ed3d-section-label">喷涂部位</span>
                      <span className="fl-ed3d-mono" style={{ color: 'var(--text-3)' }}>
                        {activeAdvHash
                          ? describePaintHash(activeAdvHash)
                          : paintTab === 'window_tint'
                            ? '车窗贴膜'
                            : paintTab === 'vinyl_finish'
                              ? '贴纸光泽'
                              : ZONE_SHORT_LABELS[paintTab]}
                      </span>
                    </div>
                    <div className="fl-ed3d-zone-tray" role="tablist" aria-label="喷涂部位">
                      {(Object.keys(ZONE_SHORT_LABELS) as CorePaintZone[]).map((z) => {
                        const slot = paint[z] || paint.body
                        const dotHex = slot.mode === 'inherit_body' ? paint.body.hex : slot.hex
                        return (
                          <button
                            key={z}
                            type="button"
                            role="tab"
                            aria-selected={!activeAdvHash && paintTab === z}
                            className={`fl-ed3d-zone-tab${!activeAdvHash && paintTab === z ? ' active' : ''}`}
                            onClick={() => {
                              setActiveAdvHash(null)
                              setPaintTab(z)
                              const cam = PAINT_ZONE_CAMERA[z]
                              if (cam) showroomRef.current?.focusCamera(cam)
                            }}
                          >
                            <span className="fl-ed3d-zone-dot" style={{ background: dotHex }} />
                            <span>{ZONE_SHORT_LABELS[z]}</span>
                          </button>
                        )
                      })}
                      <button
                        type="button"
                        role="tab"
                        aria-selected={!activeAdvHash && paintTab === 'window_tint'}
                        className={`fl-ed3d-zone-tab${!activeAdvHash && paintTab === 'window_tint' ? ' active' : ''}`}
                        onClick={() => {
                          setActiveAdvHash(null)
                          setPaintTab('window_tint')
                          const cam = PAINT_ZONE_CAMERA.window_tint
                          if (cam) showroomRef.current?.focusCamera(cam)
                        }}
                      >
                        <span className="fl-ed3d-zone-dot" style={{ background: paint.window_tint.hex }} />
                        <span>车窗</span>
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={!activeAdvHash && paintTab === 'vinyl_finish'}
                        className={`fl-ed3d-zone-tab${!activeAdvHash && paintTab === 'vinyl_finish' ? ' active' : ''}`}
                        onClick={() => {
                          setActiveAdvHash(null)
                          setPaintTab('vinyl_finish')
                        }}
                      >
                        <span className="fl-ed3d-zone-dot is-sheen" />
                        <span>贴纸</span>
                      </button>
                    </div>

                    {advancedGroupEntries.length > 0 && (
                      <div className="fl-ed3d-adv-wrap">
                        <button
                          type="button"
                          className="fl-ed3d-adv-toggle"
                          aria-expanded={showAdvancedGroups}
                          onClick={() => setShowAdvancedGroups((v) => !v)}
                        >
                          <span>
                            高级涂装组（{advancedGroupEntries.length}）
                            {activeAdvHash ? ` · 当前：${describePaintHash(activeAdvHash)}` : ''}
                          </span>
                          <span style={{ fontSize: 10 }}>{showAdvancedGroups ? '收起 ▲' : '按子组细调 ▾'}</span>
                        </button>
                        <SmoothCollapse open={showAdvancedGroups}>
                          {showAdvancedGroups && (
                            <>
                              <div className="fl-ed3d-adv-quick">
                                <button
                                  type="button"
                                  className="fl-ed3d-chip-action"
                                  onClick={() => handleQuickAdvancedStyle('aero_carbon')}
                                >
                                  空力件一键碳纤
                                </button>
                                <button
                                  type="button"
                                  className="fl-ed3d-chip-action is-accent"
                                  onClick={() => handleQuickAdvancedStyle('trim_accent')}
                                >
                                  饰条一键点睛
                                </button>
                              </div>
                              <div className="fl-ed3d-adv-list">
                                {advancedGroupEntries.map(([hash, slot]) => (
                                  <button
                                    key={hash}
                                    type="button"
                                    className={`fl-ed3d-adv-item${activeAdvHash === hash ? ' active' : ''}`}
                                    onClick={() => setActiveAdvHash(activeAdvHash === hash ? null : hash)}
                                  >
                                    <i style={{ background: slot.hex || '#888' }} />
                                    <span>{describePaintHash(hash)}</span>
                                    <small>{slot.mode === 'custom' ? slot.hex : slot.mode === 'manufacturer' ? '原厂色' : '默认'}</small>
                                  </button>
                                ))}
                              </div>
                            </>
                          )}
                        </SmoothCollapse>
                      </div>
                    )}
                  </div>

                  {/* Card 3: Active Zone Finish & Color Controls */}
                  {!activeAdvHash && paintTab === 'window_tint' ? (
                    <div className="fl-ed3d-card">
                      <HsbPickerBlock
                        title="车窗贴膜色调"
                        hex={paint.window_tint.hex}
                        active={active}
                        onChange={(hex, interactive) => {
                          applyPaintUpdate(
                            (p) => ({ ...p, window_tint: { ...p.window_tint, hex } }),
                            true,
                            { interactive },
                          )
                        }}
                        onCommit={endPaintGesture}
                      />
                      <div className="fl-ed3d-slider-row">
                        <div className="fl-ed3d-field-row">
                          <span>贴膜遮光度</span>
                          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                            <SliderReset
                              dirty={Math.abs(paint.window_tint.opacity - 0.5) > 0.005}
                              label="恢复默认遮光度 50%"
                              onReset={() => applyPaintUpdate((p) => ({ ...p, window_tint: { ...p.window_tint, opacity: 0.5 } }))}
                            />
                            <span className="fl-ed3d-mono">{Math.round(paint.window_tint.opacity * 100)}%</span>
                          </div>
                        </div>
                        <Range
                          min={0.15}
                          max={0.95}
                          step={0.01}
                          value={paint.window_tint.opacity}
                          aria-label="车窗贴膜遮光度"
                          onInput={(e) => {
                            const v = Number(e.currentTarget.value)
                            applyPaintUpdate(
                              (p) => ({ ...p, window_tint: { ...p.window_tint, opacity: v } }),
                              true,
                              { interactive: true },
                            )
                          }}
                          onChange={(e) => {
                            const v = Number(e.currentTarget.value)
                            applyPaintUpdate((p) => ({ ...p, window_tint: { ...p.window_tint, opacity: v } }))
                          }}
                          onScrubEnd={endPaintGesture}
                        />
                      </div>
                    </div>
                  ) : !activeAdvHash && paintTab === 'vinyl_finish' ? (
                    <div className="fl-ed3d-card">
                      <div className="fl-ed3d-slider-row">
                        <div className="fl-ed3d-field-row">
                          <span>贴纸表面光泽</span>
                          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                            <SliderReset
                              dirty={Math.abs(paint.vinyl_finish.gloss) > 0.01}
                              label="恢复半光 0.00"
                              onReset={() =>
                                applyPaintUpdate((p) => ({
                                  ...p,
                                  vinyl_finish: { ...p.vinyl_finish, gloss: 0, roughness: vinylGlossToRoughness(0) },
                                }))
                              }
                            />
                            <span className="fl-ed3d-mono">{paint.vinyl_finish.gloss.toFixed(2)}</span>
                          </div>
                        </div>
                        <Range
                          min={-1}
                          max={1}
                          step={0.02}
                          value={paint.vinyl_finish.gloss}
                          aria-label="贴纸表面光泽"
                          onInput={(e) => {
                            const g = Number(e.currentTarget.value)
                            applyPaintUpdate(
                              (p) => ({
                                ...p,
                                vinyl_finish: { ...p.vinyl_finish, gloss: g, roughness: vinylGlossToRoughness(g) },
                              }),
                              true,
                              { interactive: true },
                            )
                          }}
                          onChange={(e) => {
                            const g = Number(e.currentTarget.value)
                            applyPaintUpdate((p) => ({
                              ...p,
                              vinyl_finish: { ...p.vinyl_finish, gloss: g, roughness: vinylGlossToRoughness(g) },
                            }))
                          }}
                          onScrubEnd={endPaintGesture}
                        />
                        <div className="fl-ed3d-field-row" style={{ fontSize: 10.5, color: 'var(--text-3)' }}>
                          <span>-1.0 哑光</span>
                          <span>0.0 半光</span>
                          <span>+1.0 亮光</span>
                        </div>
                      </div>
                      <p className="fl-ed3d-note">
                        对应游戏内贴纸材质滑块，可将哑光贴纸叠在亮光双色车漆上，或用曲面蒙版挖空透出底层碳纤/镀铬。
                      </p>
                    </div>
                  ) : (
                    <div className="fl-ed3d-card">
                      {!activeAdvHash && paintTab !== 'body' && (
                        <div className="fl-ed3d-inline-row">
                          <span className="fl-ed3d-section-label">材质来源</span>
                          <SelectMenu
                            className="fl-select-compact"
                            aria-label="部位漆面来源"
                            value={activePaintSlot.mode}
                            onValueChange={(v) => updateZoneSlot(activeCoreZone, { mode: v as PaintSlot['mode'] })}
                          >
                            <Choice value="inherit_body">跟随车身主漆</Choice>
                            <Choice value="stock">保持原厂默认</Choice>
                            {activePaintSlot.mode === 'manufacturer' && (
                              <Choice value="manufacturer">原厂厂商色</Choice>
                            )}
                            <Choice value="custom">独立自定义漆面</Choice>
                          </SelectMenu>
                        </div>
                      )}

                      {(activeAdvHash || paintTab === 'body' || activePaintSlot.mode === 'custom') && (
                        <>
                          <div className="fl-ed3d-inline-row">
                            <span className="fl-ed3d-section-label">漆面质感</span>
                            <SelectMenu
                              className="fl-select-compact"
                              aria-label="漆面材质分类"
                              value={finishCat}
                              onValueChange={(v) => setFinishCat(v as PaintCategory)}
                            >
                              {(Object.keys(PAINT_CATEGORY_LABELS) as PaintCategory[]).map((cat) => (
                                <Choice key={cat} value={cat}>
                                  {PAINT_CATEGORY_LABELS[cat]}
                                </Choice>
                              ))}
                            </SelectMenu>
                          </div>

                          <div className="fl-ed3d-orb-grid">
                            {allFinishPresets.filter((p) => p.category === finishCat).map((preset) => (
                              <button
                                key={preset.id}
                                type="button"
                                className={`fl-ed3d-orb-item${activeFinishPreset.id === preset.id ? ' active' : ''}`}
                                data-tooltip={
                                  preset.source === 'learned'
                                    ? `${preset.label}（本地收录 #${preset.finishCode ?? '?'}）`
                                    : preset.source === 'remote'
                                      ? `${preset.label}（云端字典 #${preset.finishCode ?? '?'}）`
                                      : preset.finishCode == null
                                        ? `${preset.label}（3D 预览效果）`
                                        : preset.label
                                }
                                onClick={() => {
                                  const curSat = hexToHsb(activePaintSlot.hex || '#E5E5E5').s
                                  const usePresetDefaultHex =
                                    !preset.tintable ||
                                    preset.pattern === 'carbon' ||
                                    preset.pattern === 'kevlar' ||
                                    preset.pattern === 'prisma' ||
                                    preset.pattern === 'camo' ||
                                    preset.pattern === 'wood' ||
                                    (preset.twoTone && curSat < 0.08)
                                  const nextPatch: Partial<PaintSlot> = {
                                    mode: 'custom',
                                    finish: preset.id,
                                    finish_code: preset.finishCode ?? null,
                                    metallic: preset.metallic,
                                    roughness: preset.roughness,
                                    clearcoat: preset.clearcoat,
                                    flake_intensity: preset.flakeIntensity,
                                    hex: usePresetDefaultHex
                                      ? preset.defaultHex
                                      : activePaintSlot.hex || preset.defaultHex,
                                    secondary_hex: preset.twoTone
                                      ? preset.defaultSecondaryHex || activePaintSlot.secondary_hex || '#6EE7F9'
                                      : null,
                                  }
                                  if (activeAdvHash) updateAdvancedGroupHash(activeAdvHash, nextPatch)
                                  else updateZoneSlot(activeCoreZone, nextPatch)
                                }}
                              >
                                <span
                                  className="fl-ed3d-paint-orb"
                                  style={{ background: finishOrbBackground(preset) }}
                                />
                                <span className="fl-ed3d-orb-label">{preset.label}</span>
                              </button>
                            ))}
                          </div>

                          {activeFinishPreset.tintable && (
                            <div className="fl-ed3d-sub-sep">
                              <HsbPickerBlock
                                title={activeFinishPreset.twoTone ? '基础主色' : '漆面调色'}
                                hex={activePaintSlot.hex}
                                active={active}
                                onChange={(hex, interactive) =>
                                  activeAdvHash
                                    ? updateAdvancedGroupHash(activeAdvHash, { hex }, Boolean(interactive))
                                    : updateZoneSlot(activeCoreZone, { mode: 'custom', hex }, Boolean(interactive))
                                }
                                onCommit={endPaintGesture}
                              />
                            </div>
                          )}

                          {activeFinishPreset.twoTone && (
                            <div className="fl-ed3d-sub-sep">
                              <HsbPickerBlock
                                title="高光翻色"
                                hex={activePaintSlot.secondary_hex || activeFinishPreset.defaultSecondaryHex || '#6EE7F9'}
                                active={active}
                                onChange={(secondary_hex, interactive) =>
                                  activeAdvHash
                                    ? updateAdvancedGroupHash(activeAdvHash, { secondary_hex }, Boolean(interactive))
                                    : updateZoneSlot(activeCoreZone, { mode: 'custom', secondary_hex }, Boolean(interactive))
                                }
                                onCommit={endPaintGesture}
                              />
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  )}

                  {/* Card 4: Intelligent Itasha Color Palette & Smart Full-Car Paint Recipes */}
                  <div className="fl-ed3d-card">
                    {renderPaletteCard({ onPickHex: applyPaletteColorToPaint, showPaintHelpers: true })}
                  </div>
                </>
              ) : decalRightTab === 'shapes' ? (
                <section className="ed-right-shapes fl-ed3d-shapes-wrap" aria-label="FH6 游戏形状库">
                  <div className="fl-ed3d-shapes-tip">
                    <span>点击添加形状</span>
                    <span>Shift+点击 / 右键替换选中层</span>
                  </div>
                  <ShapeBank
                    disabled={!doc || busy || saving || !activeSectionReady}
                    enabled={active && studioMode === 'decal' && decalRightTab === 'shapes'}
                    add={handlePickShapeFromBank}
                    replace={selectedLayer && selectedLayer.type !== 'group' ? handleReplaceShapeFromBank : undefined}
                    pins={shapePins}
                    pinnedPaths={{}}
                    recent={recentShapes}
                    active={activeShapeId}
                    togglePin={toggleShapePin}
                  />
                </section>
              ) : decalRightTab === 'icons' ? (
                <section className="fl-ed3d-icons-wrap" aria-label="涂装库已用游戏图标">
                  <div className="fl-ed3d-shapes-tip">
                    <span>点击添加游戏图标</span>
                    <span>
                      {usedNativeDecals ? `${usedNativeDecals.items.length} 个可用` : '自动提取'}
                    </span>
                  </div>
                  <div className="fl-ed3d-icons-toolbar">
                    <input
                      type="text"
                      className="fl-ed3d-icons-search"
                      value={usedIconsQuery}
                      onChange={(e) => setUsedIconsQuery(e.target.value)}
                      placeholder="搜编号或涂装名"
                      aria-label="筛选游戏图标"
                    />
                    <button
                      type="button"
                      className={`fl-liv-refresh-btn fl-ed3d-icons-refresh${usedIconsLoading ? ' is-spinning' : ''}`}
                      aria-label="刷新已用游戏图标"
                      data-tooltip={usedIconsLoading ? '正在扫描自有涂装图标…' : '重新扫描自有涂装中用过的游戏图标'}
                      disabled={usedIconsLoading}
                      onClick={() => void loadUsedNativeDecals(true)}
                    >
                      <Icon name="refresh" size={13} />
                    </button>
                  </div>
                  {usedIconsError && (
                    <div className="fl-persistent-receipt is-warn">
                      <span className="fl-receipt-dot">!</span>
                      <div className="fl-receipt-body">
                        <strong>扫描失败</strong>
                        <span>{usedIconsError}</span>
                      </div>
                    </div>
                  )}
                  {filteredUsedNativeDecals.length > 0 ? (
                    <div className="fl-ed3d-icons-grid">
                      {filteredUsedNativeDecals.map((item) => (
                        <NativeDecalTile
                          key={item.word}
                          item={item}
                          disabled={!doc || busy || saving || !activeSectionReady}
                          canReplace={Boolean(selectedLayer && selectedLayer.type !== 'group')}
                          onPick={(w) => handleAddNativeDecal(w)}
                          onReplace={(w) => handleAddNativeDecal(w, { replaceSelected: true })}
                        />
                      ))}
                    </div>
                  ) : usedIconsLoading ? (
                    <div className="fl-ed3d-icons-empty">
                      <LoadingIndicator label="正在从你的自有涂装库提取用过的游戏图标…" size={16} />
                    </div>
                  ) : usedIconsQuery.trim() ? (
                    <div className="fl-ed3d-icons-empty">
                      <span>没有匹配「{usedIconsQuery.trim()}」的游戏图标</span>
                    </div>
                  ) : (
                    <div className="fl-ed3d-icons-empty">
                      <strong>尚未发现已用游戏图标</strong>
                      <span>
                        这里只收录你自己涂装里实际用过的 FH6 原生厂商/成就图标（自动避开无效旧资源）。想收集全库图标，只需在游戏里新建一个只铺满图标的涂装保存，再点右上角「刷新」即可全部收入。
                      </span>
                    </div>
                  )}
                  {(filteredUsedNativeDecals.length > 0 || usedIconsLoading || Boolean(usedIconsQuery.trim())) && (
                    <div className="fl-ed3d-icons-note">
                      {usedNativeDecals
                        ? `已从 ${usedNativeDecals.scanned_liveries} 套自有涂装${usedNativeDecals.scanned_drafts ? `与 ${usedNativeDecals.scanned_drafts} 份草稿` : ''}提取。想扩充图标库，在游戏里建一个专门铺图标的涂装保存后点「刷新」即可。`
                        : '只提取自有原创涂装中实际用过的原生游戏图标，可直接贴上车身并原样写回游戏。'}
                    </div>
                  )}
                </section>
              ) : decalRightTab === 'text' ? (
                <>
                  {/* FH6 Native Font 1-Click Styled Text Group Generator */}
                  <div className="fl-ed3d-card">
                    <div className="fl-ed3d-card-head">
                      <span className="fl-ed3d-section-label">FH6 原生文字组</span>
                      <span className="fl-ed3d-mono" style={{ color: 'var(--text-3)' }}>
                        {textAnalysis.glyphCount} 字
                      </span>
                    </div>
                    <div className="fl-ed3d-field">
                      <input
                        className="fl-ed3d-num-input"
                        style={{ fontFamily: 'inherit' }}
                        value={textInput}
                        placeholder="输入字母或数字，例如 FORMLOOM / GT3 / 86"
                        aria-label="原生文字内容"
                        onChange={(e) => setTextInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && doc && !busy && textAnalysis.glyphCount > 0) {
                            e.preventDefault()
                            handleGenerateNativeText()
                          }
                        }}
                      />
                    </div>
                    <div className="fl-ed3d-field">
                      <span className="fl-ed3d-palette-sub">字体</span>
                      <SelectMenu
                        className="fl-select-compact"
                        aria-label="选择 FH6 原生字体"
                        value={textFontFamily}
                        onValueChange={setTextFontFamily}
                      >
                        {NATIVE_FONT_OPTIONS.filter((opt) => Boolean(NATIVE_FONTS.families[opt.family])).map((opt) => (
                          <Choice key={opt.family} value={opt.family}>
                            {opt.label}
                          </Choice>
                        ))}
                      </SelectMenu>
                    </div>
                    {textAnalysis.missingChars.length > 0 && (
                      <div className="fl-ed3d-text-warn" role="status">
                        当前字体不含字符：{textAnalysis.missingChars.join(' ')}（生成时将自动跳过）
                      </div>
                    )}
                  </div>

                  <div className="fl-ed3d-card">
                    <div className="fl-ed3d-card-head">
                      <span className="fl-ed3d-section-label">字距 · 斜度 · 缩放 · 配色</span>
                      <div className="fl-ed3d-hex-chip">
                        <button
                          type="button"
                          className="fl-ed3d-swatch-pick"
                          style={{ background: textColor }}
                          aria-label="打开文字颜色拾色器"
                          aria-expanded={Boolean(textWheelAnchor)}
                          data-tooltip="点击打开 HSV 圆环拾色器"
                          onClick={(e) => {
                            if (textWheelAnchor) {
                              setTextWheelAnchor(null)
                              return
                            }
                            setTextWheelAnchor(openAnchoredWheelPos(e.currentTarget))
                          }}
                        />
                        <input
                          className="fl-ed3d-hex-input"
                          value={textColor}
                          aria-label="文字十六进制色值"
                          onChange={(e) => {
                            const v = e.target.value.trim().toUpperCase()
                            textColorManualRef.current = true
                            setTextColor(v)
                            if (/^#[0-9A-F]{6}$/.test(v)) {
                              brushColorManualRef.current = true
                              setBrushColor(v)
                            }
                          }}
                          onBlur={() => {
                            if (!/^#[0-9A-F]{6}$/.test(textColor)) setTextColor(brushColor)
                          }}
                        />
                      </div>
                    </div>
                    <ColorWheelPopover
                      open={active}
                      anchor={textWheelAnchor}
                      title="文字颜色"
                      ariaLabel="文字颜色圆环拾色器"
                      hex={textColor}
                      onClose={() => setTextWheelAnchor(null)}
                      onPreview={(rgb) => {
                        if (!rgb) return
                        const hx = colorArrayToHex(rgb)
                        textColorManualRef.current = true
                        brushColorManualRef.current = true
                        setTextColor(hx)
                        setBrushColor(hx)
                      }}
                      onApply={(rgb) => {
                        const hx = colorArrayToHex(rgb)
                        textColorManualRef.current = true
                        brushColorManualRef.current = true
                        setTextColor(hx)
                        setBrushColor(hx)
                      }}
                    />

                    {semanticPalette && (
                      <div className="fl-ed3d-role-bar is-six">
                        {semanticPalette.orderedRoles.map((r) => (
                          <button
                            key={r.role}
                            type="button"
                            className="fl-ed3d-role-swatch"
                            data-tooltip={`${r.label} ${r.hex}`}
                            onClick={() => {
                              textColorManualRef.current = true
                              brushColorManualRef.current = true
                              setTextColor(r.hex)
                              setBrushColor(r.hex)
                            }}
                          >
                            <i style={{ background: r.hex }} />
                            <span>{r.label}</span>
                          </button>
                        ))}
                      </div>
                    )}

                    <div className="fl-ed3d-slider-row">
                      <div className="fl-ed3d-field-row">
                        <span>字距 Tracking</span>
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                          <SliderReset
                            dirty={Math.abs(textTracking - 0.12) > 0.005}
                            label="恢复默认字距 +0.12"
                            onReset={() => setTextTracking(0.12)}
                          />
                          <span className="fl-ed3d-mono">{textTracking >= 0 ? '+' : ''}{textTracking.toFixed(2)}</span>
                        </div>
                      </div>
                      <Range
                        min={NATIVE_TEXT_LIMITS.tracking.min}
                        max={NATIVE_TEXT_LIMITS.tracking.max}
                        step={0.02}
                        value={textTracking}
                        aria-label="文字字距"
                        onInput={(e) => setTextTracking(Number(e.currentTarget.value))}
                        onChange={(e) => setTextTracking(Number(e.currentTarget.value))}
                      />
                    </div>

                    <div className="fl-ed3d-slider-row">
                      <div className="fl-ed3d-field-row">
                        <span>斜度 Italic</span>
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                          <SliderReset
                            dirty={textSkewDeg !== 0}
                            label="斜度归零"
                            onReset={() => setTextSkewDeg(0)}
                          />
                          <span className="fl-ed3d-mono">
                            {textSkewDeg > 0 ? `+${textSkewDeg}°` : `${textSkewDeg}°`}
                          </span>
                        </div>
                      </div>
                      <Range
                        min={NATIVE_TEXT_LIMITS.skewDeg.min}
                        max={NATIVE_TEXT_LIMITS.skewDeg.max}
                        step={1}
                        value={textSkewDeg}
                        aria-label="文字斜度"
                        onInput={(e) => setTextSkewDeg(Number(e.currentTarget.value))}
                        onChange={(e) => setTextSkewDeg(Number(e.currentTarget.value))}
                      />
                    </div>

                    <div className="fl-ed3d-slider-row">
                      <div className="fl-ed3d-field-row">
                        <span>初始缩放</span>
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                          <SliderReset
                            dirty={Math.abs(textScale - 0.55) > 0.01}
                            label="恢复默认缩放 0.55×"
                            onReset={() => setTextScale(0.55)}
                          />
                          <span className="fl-ed3d-mono">{textScale.toFixed(2)}×</span>
                        </div>
                      </div>
                      <Range
                        min={0.2}
                        max={2.0}
                        step={0.05}
                        value={textScale}
                        aria-label="文字初始缩放"
                        onInput={(e) => setTextScale(Number(e.currentTarget.value))}
                        onChange={(e) => setTextScale(Number(e.currentTarget.value))}
                      />
                    </div>
                  </div>

                  {/* Pure-Native Multi-Direction Outline & Drop Shadow Effects */}
                  <div className="fl-ed3d-card">
                    <div className="fl-ed3d-card-head">
                      <span className="fl-ed3d-section-label">描边与投影</span>
                    </div>

                    {/* Outline Controls */}
                    <div className="fl-ed3d-fx-block">
                      <div className="fl-ed3d-inline-row">
                        <span className="fl-ed3d-fx-title">描边</span>
                        <Switch
                          label="开启原生文字描边"
                          checked={textStrokeEnabled}
                          onChange={setTextStrokeEnabled}
                        />
                      </div>
                      {textStrokeEnabled && (
                        <div className="fl-ed3d-fx-body">
                          <div className="fl-ed3d-inline-row">
                            <span style={{ fontSize: 11.5, color: 'var(--text-2)' }}>描边色</span>
                            <div className="fl-ed3d-hex-chip">
                              <button
                                type="button"
                                className="fl-ed3d-swatch-pick"
                                style={{
                                  background: /^#[0-9A-Fa-f]{6}$/.test(textStrokeColor) ? textStrokeColor : '#111317',
                                }}
                                aria-label="打开描边颜色圆环拾色器"
                                aria-expanded={Boolean(textStrokeWheelAnchor)}
                                data-tooltip="点击打开 HSV 圆环拾色器"
                                onClick={(e) => {
                                  if (textStrokeWheelAnchor) {
                                    setTextStrokeWheelAnchor(null)
                                    return
                                  }
                                  setTextStrokeWheelAnchor(openAnchoredWheelPos(e.currentTarget))
                                }}
                              />
                              <input
                                className="fl-ed3d-hex-input"
                                value={textStrokeColor}
                                aria-label="描边十六进制色值"
                                onChange={(e) => setTextStrokeColor(e.target.value.trim().toUpperCase())}
                                onBlur={() => {
                                  if (!/^#[0-9A-F]{6}$/.test(textStrokeColor)) {
                                    setTextStrokeColor(DEFAULT_NATIVE_TEXT_STYLE_OPTIONS.strokeColor)
                                  }
                                }}
                              />
                            </div>
                          </div>
                          <ColorWheelPopover
                            open={active}
                            anchor={textStrokeWheelAnchor}
                            title="文字描边色"
                            ariaLabel="文字描边颜色圆环拾色器"
                            hex={/^#[0-9A-Fa-f]{6}$/.test(textStrokeColor) ? textStrokeColor : '#111317'}
                            onClose={() => setTextStrokeWheelAnchor(null)}
                            onPreview={(rgb) => {
                              if (!rgb) return
                              setTextStrokeColor(colorArrayToHex(rgb))
                            }}
                            onApply={(rgb) => {
                              setTextStrokeColor(colorArrayToHex(rgb))
                            }}
                          />
                          <div className="fl-ed3d-slider-row">
                            <div className="fl-ed3d-field-row">
                              <span>描边粗细</span>
                              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                                <SliderReset
                                  dirty={textStrokeWidth !== DEFAULT_NATIVE_TEXT_STYLE_OPTIONS.strokeWidth}
                                  label={`恢复默认描边粗细 ${DEFAULT_NATIVE_TEXT_STYLE_OPTIONS.strokeWidth}%`}
                                  onReset={() => setTextStrokeWidth(DEFAULT_NATIVE_TEXT_STYLE_OPTIONS.strokeWidth)}
                                />
                                <span className="fl-ed3d-mono">{textStrokeWidth}%</span>
                              </div>
                            </div>
                            <Range
                              min={NATIVE_TEXT_LIMITS.strokeWidth.min}
                              max={NATIVE_TEXT_LIMITS.strokeWidth.max}
                              step={1}
                              value={textStrokeWidth}
                              aria-label="描边粗细"
                              onInput={(e) => setTextStrokeWidth(Number(e.currentTarget.value))}
                              onChange={(e) => setTextStrokeWidth(Number(e.currentTarget.value))}
                            />
                          </div>
                          <div className="fl-ed3d-inline-row">
                            <span style={{ fontSize: 11.5, color: 'var(--text-2)' }}>描边精度</span>
                            <Seg<'4' | '8'>
                              label="描边偏移方向数"
                              className="fl-ed3d-seg fl-ed3d-seg-xs"
                              value={String(textAnalysis.effectiveStrokeDirections || textStrokeDirections) as '4' | '8'}
                              onChange={(v) => {
                                setTextStrokeDirsPinned(true)
                                setTextStrokeDirections(v === '4' ? 4 : 8)
                              }}
                              options={[
                                { value: '4', label: '4 向省层' },
                                { value: '8', label: '8 向圆润' },
                              ]}
                            />
                          </div>
                          {textAnalysis.autoReducedStroke ? (
                            <div className="fl-ed3d-text-hint" role="status">
                              字符较多（≥ {NATIVE_TEXT_LIMITS.autoReduceStrokeThreshold} 字），已自动切换 4 向省层（省下 {textAnalysis.glyphCount * 4} 层）；如需极平滑圆角可手动点「8 向圆润」。
                            </div>
                          ) : (
                            textAnalysis.glyphCount >= NATIVE_TEXT_LIMITS.autoReduceStrokeThreshold &&
                            textAnalysis.effectiveStrokeDirections === 8 && (
                              <div className="fl-ed3d-text-hint" role="status">
                                字数较多，当前 8 向描边需 {textAnalysis.strokeLayers} 层；可点上方「4 向省层」减半消耗。
                              </div>
                            )
                          )}
                        </div>
                      )}
                    </div>

                    {/* Drop Shadow Controls */}
                    <div className="fl-ed3d-fx-block fl-ed3d-sub-sep">
                      <div className="fl-ed3d-inline-row">
                        <span className="fl-ed3d-fx-title">投影</span>
                        <Switch
                          label="开启原生文字投影"
                          checked={textShadowEnabled}
                          onChange={setTextShadowEnabled}
                        />
                      </div>
                      {textShadowEnabled && (
                        <div className="fl-ed3d-fx-body">
                          <div className="fl-ed3d-inline-row">
                            <span style={{ fontSize: 11.5, color: 'var(--text-2)' }}>投影色</span>
                            <div className="fl-ed3d-hex-chip">
                              <button
                                type="button"
                                className="fl-ed3d-swatch-pick"
                                style={{
                                  background: /^#[0-9A-Fa-f]{6}$/.test(textShadowColor) ? textShadowColor : '#000000',
                                }}
                                aria-label="打开投影颜色圆环拾色器"
                                aria-expanded={Boolean(textShadowWheelAnchor)}
                                data-tooltip="点击打开 HSV 圆环拾色器"
                                onClick={(e) => {
                                  if (textShadowWheelAnchor) {
                                    setTextShadowWheelAnchor(null)
                                    return
                                  }
                                  setTextShadowWheelAnchor(openAnchoredWheelPos(e.currentTarget))
                                }}
                              />
                              <input
                                className="fl-ed3d-hex-input"
                                value={textShadowColor}
                                aria-label="投影十六进制色值"
                                onChange={(e) => setTextShadowColor(e.target.value.trim().toUpperCase())}
                                onBlur={() => {
                                  if (!/^#[0-9A-F]{6}$/.test(textShadowColor)) {
                                    setTextShadowColor(DEFAULT_NATIVE_TEXT_STYLE_OPTIONS.shadowColor)
                                  }
                                }}
                              />
                            </div>
                          </div>
                          <ColorWheelPopover
                            open={active}
                            anchor={textShadowWheelAnchor}
                            title="文字投影色"
                            ariaLabel="文字投影颜色圆环拾色器"
                            hex={/^#[0-9A-Fa-f]{6}$/.test(textShadowColor) ? textShadowColor : '#000000'}
                            onClose={() => setTextShadowWheelAnchor(null)}
                            onPreview={(rgb) => {
                              if (!rgb) return
                              setTextShadowColor(colorArrayToHex(rgb))
                            }}
                            onApply={(rgb) => {
                              setTextShadowColor(colorArrayToHex(rgb))
                            }}
                          />
                          <div className="fl-ed3d-slider-row">
                            <div className="fl-ed3d-field-row">
                              <span>水平偏移 X</span>
                              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                                <SliderReset
                                  dirty={textShadowOffsetX !== DEFAULT_NATIVE_TEXT_STYLE_OPTIONS.shadowOffsetX}
                                  label={`恢复默认水平偏移 ${DEFAULT_NATIVE_TEXT_STYLE_OPTIONS.shadowOffsetX}%`}
                                  onReset={() => setTextShadowOffsetX(DEFAULT_NATIVE_TEXT_STYLE_OPTIONS.shadowOffsetX)}
                                />
                                <span className="fl-ed3d-mono">
                                  {textShadowOffsetX > 0 ? `+${textShadowOffsetX}%` : `${textShadowOffsetX}%`}
                                </span>
                              </div>
                            </div>
                            <Range
                              min={NATIVE_TEXT_LIMITS.shadowOffset.min}
                              max={NATIVE_TEXT_LIMITS.shadowOffset.max}
                              step={1}
                              value={textShadowOffsetX}
                              aria-label="投影水平偏移"
                              onInput={(e) => setTextShadowOffsetX(Number(e.currentTarget.value))}
                              onChange={(e) => setTextShadowOffsetX(Number(e.currentTarget.value))}
                            />
                          </div>
                          <div className="fl-ed3d-slider-row">
                            <div className="fl-ed3d-field-row">
                              <span>垂直偏移 Y</span>
                              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                                <SliderReset
                                  dirty={textShadowOffsetY !== DEFAULT_NATIVE_TEXT_STYLE_OPTIONS.shadowOffsetY}
                                  label={`恢复默认垂直偏移 ${DEFAULT_NATIVE_TEXT_STYLE_OPTIONS.shadowOffsetY}%`}
                                  onReset={() => setTextShadowOffsetY(DEFAULT_NATIVE_TEXT_STYLE_OPTIONS.shadowOffsetY)}
                                />
                                <span className="fl-ed3d-mono">
                                  {textShadowOffsetY > 0 ? `+${textShadowOffsetY}%` : `${textShadowOffsetY}%`}
                                </span>
                              </div>
                            </div>
                            <Range
                              min={NATIVE_TEXT_LIMITS.shadowOffset.min}
                              max={NATIVE_TEXT_LIMITS.shadowOffset.max}
                              step={1}
                              value={textShadowOffsetY}
                              aria-label="投影垂直偏移"
                              onInput={(e) => setTextShadowOffsetY(Number(e.currentTarget.value))}
                              onChange={(e) => setTextShadowOffsetY(Number(e.currentTarget.value))}
                            />
                          </div>
                          <div className="fl-ed3d-slider-row">
                            <div className="fl-ed3d-field-row">
                              <span>投影不透明度</span>
                              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                                <SliderReset
                                  dirty={Math.abs(textShadowOpacity - DEFAULT_NATIVE_TEXT_STYLE_OPTIONS.shadowOpacity) > 0.01}
                                  label={`恢复默认投影不透明度 ${Math.round(DEFAULT_NATIVE_TEXT_STYLE_OPTIONS.shadowOpacity * 100)}%`}
                                  onReset={() => setTextShadowOpacity(DEFAULT_NATIVE_TEXT_STYLE_OPTIONS.shadowOpacity)}
                                />
                                <span className="fl-ed3d-mono">{Math.round(textShadowOpacity * 100)}%</span>
                              </div>
                            </div>
                            <Range
                              min={NATIVE_TEXT_LIMITS.shadowOpacity.min}
                              max={NATIVE_TEXT_LIMITS.shadowOpacity.max}
                              step={0.05}
                              value={textShadowOpacity}
                              aria-label="投影不透明度"
                              onInput={(e) => setTextShadowOpacity(Number(e.currentTarget.value))}
                              onChange={(e) => setTextShadowOpacity(Number(e.currentTarget.value))}
                            />
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Real-time Layer Budget Summary & Generate CTA */}
                    {(() => {
                      const remaining = Math.max(0, effectiveLimitOf(activeSection) - sectionCountOf(activeSection))
                      const overBudget = textAnalysis.totalLayers > remaining
                      return (
                        <div className="fl-ed3d-sub-sep" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                          <div className={`fl-ed3d-text-budget${overBudget ? ' is-over' : ''}`}>
                            <span>
                              预计消耗 <strong>{textAnalysis.totalLayers}</strong> 层
                              {(textAnalysis.strokeLayers > 0 || textAnalysis.shadowLayers > 0) && (
                                <small>
                                  （主体 {textAnalysis.baseLayers}
                                  {textAnalysis.strokeLayers > 0 ? ` + 描边 ${textAnalysis.strokeLayers}` : ''}
                                  {textAnalysis.shadowLayers > 0 ? ` + 投影 ${textAnalysis.shadowLayers}` : ''}）
                                </small>
                              )}
                            </span>
                            <span className="fl-ed3d-mono">
                              余量 {remaining}
                            </span>
                          </div>
                          <button
                            type="button"
                            className="btn-primary fl-ed3d-full-cta"
                            disabled={
                              !doc ||
                              busy ||
                              saving ||
                              !activeSectionReady ||
                              textAnalysis.glyphCount === 0 ||
                              overBudget
                            }
                            onClick={handleGenerateNativeText}
                          >
                            {overBudget
                              ? '超出当前面余量'
                              : '生成文字组'}
                          </button>
                          <p className="fl-ed3d-note">
                            全部由 FH6 原生矢量字形构成，按「投影 → 描边 → 主体」分组插入选中层上方；写回游戏后可继续编辑。
                          </p>
                        </div>
                      )
                    })()}
                  </div>
                </>
              ) : selectedPaths.length > 1 ? (
                <>
                  {/* Multi-Select Batch Inspector (No Need to Group First!) */}
                  <div className="fl-ed3d-card">
                    <div className="fl-ed3d-card-head">
                      <span className="fl-ed3d-section-label">多选对齐与微调</span>
                    </div>
                    <div className="fl-ed3d-nudge-group">
                      <div className="fl-ed3d-nudge-row">
                        <span className="fl-ed3d-nudge-axis">dX</span>
                        {[-10, -1, 1, 10].map((d) => (
                          <button
                            key={d}
                            type="button"
                            className="fl-ed3d-nudge-btn"
                            onClick={() =>
                              applyBatchToSelectedPaths(
                                (n) => ({ ...n, x: Number(((n.x ?? 0) + d).toFixed(1)) }),
                                false,
                              )
                            }
                          >
                            {d > 0 ? `+${d}` : d}
                          </button>
                        ))}
                      </div>
                      <div className="fl-ed3d-nudge-row">
                        <span className="fl-ed3d-nudge-axis">dY</span>
                        {[-10, -1, 1, 10].map((d) => (
                          <button
                            key={d}
                            type="button"
                            className="fl-ed3d-nudge-btn"
                            onClick={() =>
                              applyBatchToSelectedPaths(
                                (n) => ({ ...n, y: Number(((n.y ?? 0) + d).toFixed(1)) }),
                                false,
                              )
                            }
                          >
                            {d > 0 ? `+${d}` : d}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="fl-ed3d-align-grid">
                      <button
                        type="button"
                        className="fl-ed3d-ghost-btn is-sm"
                        data-tooltip="将所选项水平居中对齐到共同中心 X"
                        onClick={() => {
                          const top = pruneTopPaths(selectedPaths)
                          const nodes = top.map((p) => lookup(currentLayers, p)).filter(Boolean) as Layer[]
                          if (!nodes.length) return
                          const avgX = Number(
                            (nodes.reduce((s, n) => s + (n.x ?? 0), 0) / nodes.length).toFixed(1),
                          )
                          applyBatchToSelectedPaths((n) => ({ ...n, x: avgX }), false)
                        }}
                      >
                        水平居中对齐
                      </button>
                      <button
                        type="button"
                        className="fl-ed3d-ghost-btn is-sm"
                        data-tooltip="将所选项垂直居中对齐到共同中心 Y"
                        onClick={() => {
                          const top = pruneTopPaths(selectedPaths)
                          const nodes = top.map((p) => lookup(currentLayers, p)).filter(Boolean) as Layer[]
                          if (!nodes.length) return
                          const avgY = Number(
                            (nodes.reduce((s, n) => s + (n.y ?? 0), 0) / nodes.length).toFixed(1),
                          )
                          applyBatchToSelectedPaths((n) => ({ ...n, y: avgY }), false)
                        }}
                      >
                        垂直居中对齐
                      </button>
                      <button
                        type="button"
                        className="fl-ed3d-ghost-btn is-sm"
                        onClick={() => applyBatchToSelectedPaths((n) => ({ ...n, x: 0 }), false)}
                      >
                        归零 X=0
                      </button>
                      <button
                        type="button"
                        className="fl-ed3d-ghost-btn is-sm"
                        onClick={() => applyBatchToSelectedPaths((n) => ({ ...n, y: 0 }), false)}
                      >
                        归零 Y=0
                      </button>
                    </div>
                    <p className="fl-ed3d-note" style={{ fontSize: 10.5 }}>
                      提示：多选时直接按住键盘方向键可整体 60fps 平移（Shift ×10 · Alt ×0.2）。
                    </p>
                  </div>

                  <div className="fl-ed3d-card">
                    <div className="fl-ed3d-card-head">
                      <span className="fl-ed3d-section-label">统一着色与透明度</span>
                      <div className="fl-ed3d-hex-chip">
                        <button
                          type="button"
                          className="fl-ed3d-swatch-pick"
                          style={{ background: batchColorHex }}
                          aria-label="打开批量着色圆环拾色器"
                          aria-expanded={Boolean(batchWheelAnchor)}
                          data-tooltip="点击打开 HSV 圆环拾色器，统一着色所选图层与组"
                          onClick={(e) => {
                            if (batchWheelAnchor) {
                              setBatchWheelAnchor(null)
                              return
                            }
                            setBatchWheelAnchor(openAnchoredWheelPos(e.currentTarget))
                          }}
                        />
                        <span className="fl-ed3d-mono" style={{ fontSize: 10.5 }}>{batchColorHex}</span>
                      </div>
                    </div>
                    <ColorWheelPopover
                      open={active}
                      anchor={batchWheelAnchor}
                      title="批量统一着色"
                      ariaLabel="批量着色圆环拾色器"
                      hex={batchColorHex}
                      onClose={() => setBatchWheelAnchor(null)}
                      onPreview={(rgb) => {
                        if (!rgb) return
                        setBatchColorHex(colorArrayToHex(rgb))
                        applyBatchToSelectedPaths((n) => tintGroupUniform(n, rgb), true)
                      }}
                      onApply={(rgb) => {
                        setBatchColorHex(colorArrayToHex(rgb))
                        applyBatchToSelectedPaths((n) => tintGroupUniform(n, rgb), false)
                        finishInteractiveGesture()
                      }}
                    />

                    {semanticPalette && (
                      <div className="fl-ed3d-role-bar is-six">
                        {semanticPalette.orderedRoles.map((r) => (
                          <button
                            key={r.role}
                            type="button"
                            className="fl-ed3d-role-swatch"
                            data-tooltip={`${r.label} ${r.hex} · 统一着色所选`}
                            onClick={() => {
                              const rgb = hexToRgbArray(r.hex)
                              setBatchColorHex(r.hex)
                              applyBatchToSelectedPaths((n) => tintGroupUniform(n, rgb), false)
                            }}
                          >
                            <i style={{ background: r.hex }} />
                            <span>{r.label}</span>
                          </button>
                        ))}
                      </div>
                    )}

                    <div className="fl-ed3d-slider-row">
                      <div className="fl-ed3d-field-row">
                        <span>统一透明度</span>
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                          <SliderReset
                            dirty={batchAlpha < 255}
                            label="恢复不透明 100%"
                            onReset={() => {
                              setBatchAlpha(255)
                              applyBatchToSelectedPaths((n) => setNodeAlphaUniform(n, 255), false)
                            }}
                          />
                          <span className="fl-ed3d-mono">{Math.round((batchAlpha / 255) * 100)}%</span>
                        </div>
                      </div>
                      <Range
                        min={0}
                        max={255}
                        step={1}
                        value={batchAlpha}
                        aria-label="批量透明度"
                        onScrubStart={() => {
                          rangeScrubbingRef.current = true
                        }}
                        onInput={(e) => {
                          const a = Number(e.currentTarget.value)
                          setBatchAlpha(a)
                          applyBatchToSelectedPaths((n) => setNodeAlphaUniform(n, a), true)
                        }}
                        onChange={(e) => {
                          const a = Number(e.currentTarget.value)
                          setBatchAlpha(a)
                          if (!rangeScrubbingRef.current) {
                            applyBatchToSelectedPaths((n) => setNodeAlphaUniform(n, a), false)
                          }
                        }}
                        onScrubEnd={() => {
                          rangeScrubbingRef.current = false
                          finishInteractiveGesture()
                        }}
                      />
                    </div>
                  </div>

                  <div className="fl-ed3d-card">
                    <span className="fl-ed3d-section-label">快捷整理</span>
                    <div className="fl-ed3d-batch-acts">
                      <button
                        type="button"
                        className="fl-ed3d-ghost-btn is-sm"
                        onClick={() => handleGroupPaths(selectedPaths)}
                      >
                        编组 (Ctrl+G)
                      </button>
                      <button
                        type="button"
                        className="fl-ed3d-ghost-btn is-sm"
                        onClick={() => {
                          const anyVisible = selectedPaths.some((p) => !lookup(currentLayers, p)?.hidden)
                          applyBatchToSelectedPaths((l) => ({ ...l, hidden: anyVisible }), false, true)
                        }}
                      >
                        显隐 (H)
                      </button>
                      <button
                        type="button"
                        className="fl-ed3d-ghost-btn is-sm is-danger"
                        onClick={() => handleDeletePaths(selectedPaths)}
                      >
                        删除 (Del)
                      </button>
                    </div>
                  </div>
                </>
              ) : !selectedLayer ? (
                <>
                  <div className="fl-ed3d-card">
                    <div className="fl-ed3d-brush-bar">
                      <div className="fl-ed3d-brush-meta">
                        <button
                          type="button"
                          className="fl-ed3d-swatch-pick"
                          style={{ background: brushColor }}
                          aria-label="打开画笔圆环拾色器"
                          aria-expanded={Boolean(brushWheelAnchor)}
                          data-tooltip="点击打开 HSV 圆环拾色器"
                          onClick={(e) => {
                            if (brushWheelAnchor) {
                              setBrushWheelAnchor(null)
                              return
                            }
                            setBrushWheelAnchor(openAnchoredWheelPos(e.currentTarget))
                          }}
                        />
                        <ColorWheelPopover
                          open={active}
                          anchor={brushWheelAnchor}
                          title="当前画笔色"
                          ariaLabel="当前画笔色圆环拾色器"
                          hex={brushColor}
                          onClose={() => setBrushWheelAnchor(null)}
                          onPreview={(rgb) => {
                            if (!rgb) return
                            brushColorManualRef.current = true
                            setBrushColor(colorArrayToHex(rgb))
                          }}
                          onApply={(rgb) => {
                            brushColorManualRef.current = true
                            setBrushColor(colorArrayToHex(rgb))
                          }}
                        />
                        <div className="fl-ed3d-brush-text">
                          <strong>当前画笔色</strong>
                          <span className="fl-ed3d-mono">{brushColor}</span>
                        </div>
                      </div>
                      <button
                        type="button"
                        className="fl-ed3d-chip-action is-accent"
                        disabled={!doc || saving || !activeSectionReady}
                        onClick={() => {
                          const quick = QUICK_SHAPES.find((s) => s.id === activeShapeId)
                          handleAddShape(activeShapeId, quick?.name || getShapeZhName(activeShapeId), {
                            hex: brushColor,
                          })
                        }}
                      >
                        按此色贴图
                      </button>
                    </div>
                    {renderPaletteCard({
                      onPickHex: (hex) => {
                        brushColorManualRef.current = true
                        setBrushColor(hex.toUpperCase())
                      },
                    })}
                  </div>
                  <div className="fl-ed3d-empty-hint" style={{ padding: '12px 10px' }}>
                    点击上方色卡切换默认画笔色，再点悬浮形状条或车身曲面落笔；在左侧选中图层可精调属性，多选可免编组直接批调。
                  </div>
                </>
              ) : (
                <>
                  {/* Card 1: 变换与对齐 */}
                  <div className="fl-ed3d-card">
                    <div className="fl-ed3d-card-head">
                      <span className="fl-ed3d-section-label">变换与对齐</span>
                      <div className="fl-ed3d-inline-icons">
                        <button
                          type="button"
                          className="fl-ed3d-row-act"
                          aria-label="水平翻转"
                          data-tooltip="水平翻转"
                          onClick={() => updateSelectedLayer({ sx: -(selectedLayer.sx ?? 1) }, false)}
                        >
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <path d="M12 3v18M8 7 3 12l5 5V7ZM16 7l5 5-5 5V7Z" />
                          </svg>
                        </button>
                        <button
                          type="button"
                          className="fl-ed3d-row-act"
                          aria-label="垂直翻转"
                          data-tooltip="垂直翻转"
                          onClick={() => updateSelectedLayer({ sy: -(selectedLayer.sy ?? 1) }, false)}
                        >
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <path d="M3 12h18M7 8l5-5 5 5H7ZM7 16l5 5 5-5H7Z" />
                          </svg>
                        </button>
                      </div>
                    </div>

                    <input
                      className="fl-ed3d-num-input"
                      style={{ fontFamily: 'inherit' }}
                      maxLength={80}
                      value={layerNameDraft}
                      placeholder="图层名称"
                      aria-label="图层名称"
                      onChange={(e) => setLayerNameDraft(e.target.value.slice(0, 80))}
                      onBlur={() => {
                        if (layerNameCancelRef.current) {
                          layerNameCancelRef.current = false
                          return
                        }
                        const trimmed = layerNameDraft.trim().slice(0, 80)
                        if (trimmed !== selectedLayerName) {
                          updateSelectedLayer({ name: trimmed }, false)
                        }
                        if (trimmed !== layerNameDraft) {
                          setLayerNameDraft(trimmed)
                        }
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault()
                          e.currentTarget.blur()
                        } else if (e.key === 'Escape') {
                          e.preventDefault()
                          e.stopPropagation()
                          layerNameCancelRef.current = true
                          setLayerNameDraft(selectedLayerName)
                          e.currentTarget.blur()
                        }
                      }}
                    />

                    <div className="fl-ed3d-num-grid">
                      <ScrubField
                        label="X"
                        value={Number((selectedLayer.x ?? 0).toFixed(1))}
                        step={1}
                        precision={1}
                        sensitivity={2}
                        onChange={(next, commit) => {
                          updateSelectedLayer({ x: next }, !commit, !commit ? 'inspector' : false)
                        }}
                      />
                      <ScrubField
                        label="Y"
                        value={Number((selectedLayer.y ?? 0).toFixed(1))}
                        step={1}
                        precision={1}
                        sensitivity={2}
                        onChange={(next, commit) => {
                          updateSelectedLayer({ y: next }, !commit, !commit ? 'inspector' : false)
                        }}
                      />
                      <div className="fl-ed3d-scale-row">
                        <ScrubField
                          label="缩放 X"
                          value={Number((selectedLayer.sx ?? 1).toFixed(3))}
                          min={-25}
                          max={25}
                          step={0.02}
                          precision={3}
                          sensitivity={3}
                          onChange={(next, commit) => {
                            if (scaleAspectLocked) {
                              if (!scaleLockRef.current || scaleLockRef.current.pathKey !== selectedKey) {
                                scaleLockRef.current = {
                                  pathKey: selectedKey,
                                  baseSx: selectedLayer.sx ?? 1,
                                  baseSy: selectedLayer.sy ?? 1,
                                }
                              }
                              const { baseSx, baseSy } = scaleLockRef.current
                              const baseAbsX = Math.max(0.001, Math.abs(baseSx))
                              const baseAbsY = Math.max(0.001, Math.abs(baseSy))
                              const signX = next < 0 ? -1 : next > 0 ? 1 : baseSx < 0 ? -1 : 1
                              const nextAbsX = Math.max(0.001, Math.min(25, Math.abs(next)))
                              const safeNextX = Number((signX * nextAbsX).toFixed(3))
                              const signY = baseSy < 0 ? -1 : 1
                              const nextAbsY = Math.max(0.001, Math.min(25, (baseAbsY / baseAbsX) * nextAbsX))
                              const nextSy = Number((signY * nextAbsY).toFixed(3))
                              if (commit) scaleLockRef.current = null
                              updateSelectedLayer({ sx: safeNextX, sy: nextSy }, !commit, !commit ? 'inspector' : false)
                            } else {
                              if (commit) scaleLockRef.current = null
                              updateSelectedLayer({ sx: next }, !commit, !commit ? 'inspector' : false)
                            }
                          }}
                          onScrubEnd={() => {
                            scaleLockRef.current = null
                          }}
                        />
                        <button
                          type="button"
                          className={`fl-ed3d-aspect-lock${scaleAspectLocked ? ' is-locked' : ''}`}
                          aria-pressed={scaleAspectLocked}
                          aria-label={scaleAspectLocked ? '解锁宽高比' : '锁定宽高比'}
                          data-tooltip={scaleAspectLocked ? '已锁定宽高比（点击解锁）' : '锁定等比缩放'}
                          onClick={() => setScaleAspectLocked((v) => !v)}
                        >
                          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            {scaleAspectLocked ? (
                              <>
                                <rect x="3.5" y="7.2" width="9" height="6.8" rx="1.5" />
                                <path d="M5.5 7.2V5.2a2.5 2.5 0 0 1 5 0v2" />
                              </>
                            ) : (
                              <>
                                <rect x="3.5" y="7.2" width="9" height="6.8" rx="1.5" />
                                <path d="M5.5 7.2V5.2a2.5 2.5 0 0 1 4.8-.9" />
                              </>
                            )}
                          </svg>
                        </button>
                        <ScrubField
                          label="缩放 Y"
                          value={Number((selectedLayer.sy ?? 1).toFixed(3))}
                          min={-25}
                          max={25}
                          step={0.02}
                          precision={3}
                          sensitivity={3}
                          onChange={(next, commit) => {
                            if (scaleAspectLocked) {
                              if (!scaleLockRef.current || scaleLockRef.current.pathKey !== selectedKey) {
                                scaleLockRef.current = {
                                  pathKey: selectedKey,
                                  baseSx: selectedLayer.sx ?? 1,
                                  baseSy: selectedLayer.sy ?? 1,
                                }
                              }
                              const { baseSx, baseSy } = scaleLockRef.current
                              const baseAbsX = Math.max(0.001, Math.abs(baseSx))
                              const baseAbsY = Math.max(0.001, Math.abs(baseSy))
                              const signY = next < 0 ? -1 : next > 0 ? 1 : baseSy < 0 ? -1 : 1
                              const nextAbsY = Math.max(0.001, Math.min(25, Math.abs(next)))
                              const safeNextY = Number((signY * nextAbsY).toFixed(3))
                              const signX = baseSx < 0 ? -1 : 1
                              const nextAbsX = Math.max(0.001, Math.min(25, (baseAbsX / baseAbsY) * nextAbsY))
                              const nextSx = Number((signX * nextAbsX).toFixed(3))
                              if (commit) scaleLockRef.current = null
                              updateSelectedLayer({ sx: nextSx, sy: safeNextY }, !commit, !commit ? 'inspector' : false)
                            } else {
                              if (commit) scaleLockRef.current = null
                              updateSelectedLayer({ sy: next }, !commit, !commit ? 'inspector' : false)
                            }
                          }}
                          onScrubEnd={() => {
                            scaleLockRef.current = null
                          }}
                        />
                      </div>
                    </div>

                    <div className="fl-ed3d-slider-row">
                      <div className="fl-ed3d-field-row">
                        <span>旋转</span>
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                          <label className="fl-ed3d-inline-toggle">
                            <span>45°</span>
                            <Switch label="旋转 45 度吸附" checked={snap45} onChange={setSnap45} />
                          </label>
                          <SliderReset
                            dirty={Math.abs(selectedLayer.rot ?? 0) > 0.5}
                            label="旋转归零"
                            onReset={() => updateSelectedLayer({ rot: 0 }, false)}
                          />
                          <span className="fl-ed3d-mono">{Math.round(selectedLayer.rot ?? 0)}°</span>
                        </div>
                      </div>
                      <Range
                        min={-180}
                        max={180}
                        step={snap45 ? 45 : 1}
                        value={selectedLayer.rot ?? 0}
                        aria-label="图层旋转角度"
                        onScrubStart={() => {
                          rangeScrubbingRef.current = true
                        }}
                        onInput={(e) => updateSelectedLayer({ rot: Number(e.currentTarget.value) }, true, 'inspector')}
                        onChange={(e) => {
                          if (!rangeScrubbingRef.current) updateSelectedLayer({ rot: Number(e.currentTarget.value) }, false)
                        }}
                        onScrubEnd={() => {
                          rangeScrubbingRef.current = false
                          finishInteractiveGesture()
                        }}
                      />
                    </div>

                    {selectedLayer.type !== 'group' && (
                      <div className="fl-ed3d-disclosure">
                        <button
                          type="button"
                          className="fl-ed3d-disclosure-btn"
                          aria-expanded={showMoreTransform}
                          onClick={() => setShowMoreTransform((v) => !v)}
                        >
                          <span>更多变形与遮罩</span>
                          <span className="fl-ed3d-disclosure-meta">
                            {selectedLayer.is_mask ? '遮罩' : `${Math.round(((selectedLayer.alpha ?? 255) / 255) * 100)}%`}
                            {' '}
                            {showMoreTransform ? '▲' : '▾'}
                          </span>
                        </button>
                        <SmoothCollapse open={showMoreTransform}>
                          {showMoreTransform && (
                            <div className="fl-ed3d-disclosure-body">
                              <div className="fl-ed3d-slider-row">
                                <div className="fl-ed3d-field-row">
                                  <span>斜切</span>
                                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                                    <SliderReset
                                      dirty={Math.abs(selectedLayer.skew ?? 0) > 0.005}
                                      label="斜切归零"
                                      onReset={() => updateSelectedLayer({ skew: 0 }, false)}
                                    />
                                    <span className="fl-ed3d-mono">{Number(selectedLayer.skew ?? 0).toFixed(2)}</span>
                                  </div>
                                </div>
                                <Range
                                  min={-1.5}
                                  max={1.5}
                                  step={0.02}
                                  value={selectedLayer.skew ?? 0}
                                  aria-label="图层斜切"
                                  onScrubStart={() => {
                                    rangeScrubbingRef.current = true
                                  }}
                                  onInput={(e) => updateSelectedLayer({ skew: Number(e.currentTarget.value) }, true, 'inspector')}
                                  onChange={(e) => {
                                    if (!rangeScrubbingRef.current) updateSelectedLayer({ skew: Number(e.currentTarget.value) }, false)
                                  }}
                                  onScrubEnd={() => {
                                    rangeScrubbingRef.current = false
                                    finishInteractiveGesture()
                                  }}
                                />
                              </div>

                              <div className="fl-ed3d-slider-row">
                                <div className="fl-ed3d-field-row">
                                  <span>透明度</span>
                                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                                    <SliderReset
                                      dirty={(selectedLayer.alpha ?? 255) < 255}
                                      label="恢复不透明 100%"
                                      onReset={() => updateSelectedLayer({ alpha: 255 }, false)}
                                    />
                                    <span className="fl-ed3d-mono">{Math.round(((selectedLayer.alpha ?? 255) / 255) * 100)}%</span>
                                  </div>
                                </div>
                                <Range
                                  min={0}
                                  max={255}
                                  step={1}
                                  value={selectedLayer.alpha ?? 255}
                                  aria-label="图层透明度"
                                  onScrubStart={() => {
                                    rangeScrubbingRef.current = true
                                  }}
                                  onInput={(e) => updateSelectedLayer({ alpha: Number(e.currentTarget.value) }, true, 'inspector')}
                                  onChange={(e) => {
                                    if (!rangeScrubbingRef.current) updateSelectedLayer({ alpha: Number(e.currentTarget.value) }, false)
                                  }}
                                  onScrubEnd={() => {
                                    rangeScrubbingRef.current = false
                                    finishInteractiveGesture()
                                  }}
                                />
                              </div>

                              <div className="fl-ed3d-inline-row">
                                <span style={{ fontSize: 11.5, color: 'var(--text-1)' }}>蒙版（挖空透出底漆）</span>
                                <Switch
                                  label="作为蒙版层挖穿贴纸透出底层车漆"
                                  checked={!!selectedLayer.is_mask}
                                  onChange={(checked) => updateSelectedLayer({ is_mask: checked }, false)}
                                />
                              </div>
                            </div>
                          )}
                        </SmoothCollapse>
                      </div>
                    )}
                  </div>

                  {/* Card 2: 颜色与色卡 */}
                  <div className="fl-ed3d-card">
                    <div className="fl-ed3d-card-head">
                      <span className="fl-ed3d-section-label">颜色与色卡</span>
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        {semanticPalette && (
                          <button
                            type="button"
                            className="fl-ed3d-chip-action is-accent"
                            data-tooltip="保留原有明暗层次与遮罩，按当前色卡一键重绘所选组/图层"
                            onClick={handleSmartRecolorSelection}
                          >
                            套色重绘
                          </button>
                        )}
                        <button
                          type="button"
                          className="fl-ed3d-chip-action"
                          aria-expanded={showFullPalette}
                          onClick={() => setShowFullPalette((v) => !v)}
                        >
                          {showFullPalette ? '收起方案' : '展开配色方案'}
                        </button>
                      </div>
                    </div>

                    {selectedLayer.type !== 'group' && selectedLayer.is_mask ? (
                      <p className="fl-ed3d-note">
                        当前图层已开启「蒙版」，将自动挖穿贴纸透出底层车漆，无需单独调色。
                      </p>
                    ) : (
                      <>
                        {semanticPalette && !showFullPalette && (
                          <div className="fl-ed3d-role-bar is-six">
                            {semanticPalette.orderedRoles.map((r) => (
                              <button
                                key={r.role}
                                type="button"
                                className="fl-ed3d-role-swatch"
                                data-tooltip={`${r.label} ${r.hex} · ${r.hint}`}
                                onClick={() => {
                                  const rgb = hexToRgbArray(r.hex)
                                  if (selectedLayer.type === 'group') {
                                    if (applyBatchToSelectedPaths((n) => tintGroupUniform(n, rgb), false)) {
                                      notify(`已将本组统一着色为 ${r.hex}`)
                                    }
                                  } else {
                                    updateSelectedLayer({ color: rgb }, false)
                                  }
                                }}
                              >
                                <i style={{ background: r.hex }} />
                                <span>{r.label}</span>
                              </button>
                            ))}
                          </div>
                        )}

                        <SmoothCollapse open={showFullPalette}>
                          {showFullPalette &&
                            renderPaletteCard({
                              onPickHex: (hex) => {
                                const rgb = hexToRgbArray(hex)
                                if (selectedLayer.type === 'group') {
                                  if (applyBatchToSelectedPaths((n) => tintGroupUniform(n, rgb), false)) {
                                    notify(`已将本组统一着色为 ${hex}`)
                                  }
                                } else {
                                  updateSelectedLayer({ color: rgb }, false)
                                }
                              },
                              showRecolorAction: false,
                            })}
                        </SmoothCollapse>

                        {selectedLayer.type !== 'group' ? (
                          <HsbPickerBlock
                            title="图层颜色"
                            hex={colorArrayToHex(selectedLayer.color)}
                            active={active}
                            onChange={(hex, interactive) =>
                              updateSelectedLayer({ color: hexToRgbArray(hex) }, Boolean(interactive))
                            }
                            onCommit={finishInteractiveGesture}
                          />
                        ) : (
                          <>
                            <HsbPickerBlock
                              title={`整组统一着色（${countLayers([selectedLayer])} 层）`}
                              hex={colorArrayToHex(selectedLayer.color)}
                              active={active}
                              onChange={(hex, interactive) => {
                                const rgb = hexToRgbArray(hex)
                                if (interactive) {
                                  applyBatchToSelectedPaths((n) => tintGroupUniform(n, rgb), true)
                                } else {
                                  applyBatchToSelectedPaths((n) => tintGroupUniform(n, rgb), false)
                                }
                              }}
                              onCommit={finishInteractiveGesture}
                            />
                            <p className="fl-ed3d-note" style={{ fontSize: 10.5 }}>
                              整组着色与套色重绘会自动跳过遮罩层与原厂贴纸。
                            </p>
                          </>
                        )}
                      </>
                    )}
                  </div>

                  {/* Card 3: 贴纸材质光泽 */}
                  <div className="fl-ed3d-card">
                    <div className="fl-ed3d-card-head">
                      <span className="fl-ed3d-section-label">贴纸材质光泽</span>
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        <SliderReset
                          dirty={Math.abs(paint.vinyl_finish.gloss) > 0.01}
                          label="恢复半光 0.00"
                          onReset={() =>
                            applyPaintUpdate((p) => ({
                              ...p,
                              vinyl_finish: { ...p.vinyl_finish, gloss: 0, roughness: vinylGlossToRoughness(0) },
                            }))
                          }
                        />
                        <span className="fl-ed3d-mono">
                          {paint.vinyl_finish.gloss <= -0.35
                            ? '哑光'
                            : paint.vinyl_finish.gloss >= 0.35
                              ? '亮面'
                              : '半光'}{' '}
                          {paint.vinyl_finish.gloss > 0 ? '+' : ''}
                          {paint.vinyl_finish.gloss.toFixed(2)}
                        </span>
                      </div>
                    </div>
                    <div className="fl-ed3d-gloss-pills">
                      {[
                        { label: '纯哑光', val: -1 },
                        { label: '半光', val: 0 },
                        { label: '高光亮面', val: 1 },
                      ].map((opt) => (
                        <button
                          key={opt.label}
                          type="button"
                          className={`fl-ed3d-ghost-btn is-sm${Math.abs(paint.vinyl_finish.gloss - opt.val) < 0.08 ? ' active' : ''}`}
                          style={{ flex: 1, justifyContent: 'center' }}
                          onClick={() => {
                            applyPaintUpdate((p) => ({
                              ...p,
                              vinyl_finish: { ...p.vinyl_finish, gloss: opt.val, roughness: vinylGlossToRoughness(opt.val) },
                            }))
                          }}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                    <Range
                      min={-1}
                      max={1}
                      step={0.05}
                      value={paint.vinyl_finish.gloss}
                      aria-label="贴纸材质光泽"
                      onInput={(e) => {
                        const g = Number(e.currentTarget.value)
                        applyPaintUpdate(
                          (p) => ({
                            ...p,
                            vinyl_finish: { ...p.vinyl_finish, gloss: g, roughness: vinylGlossToRoughness(g) },
                          }),
                          true,
                          { interactive: true },
                        )
                      }}
                      onChange={(e) => {
                        const g = Number(e.currentTarget.value)
                        applyPaintUpdate((p) => ({
                          ...p,
                          vinyl_finish: { ...p.vinyl_finish, gloss: g, roughness: vinylGlossToRoughness(g) },
                        }))
                      }}
                      onScrubEnd={endPaintGesture}
                    />
                  </div>
                </>
              )}
            </div>
          </aside>
        )}
      </div>

      {/* 3D Surface Right-Click Penetrating Layer Picker */}
      {active && surfaceCtxMenu &&
        createPortal(
          (() => {
            const left = Math.max(8, Math.min(surfaceCtxMenu.x, window.innerWidth - 268))
            const top = Math.max(8, Math.min(surfaceCtxMenu.y, window.innerHeight - 296))
            const close = () => setSurfaceCtxMenu(null)
            return (
              <>
                <div
                  className="fl-ed3d-ctx-scrim"
                  onClick={close}
                  onContextMenu={(e) => {
                    e.preventDefault()
                    close()
                  }}
                />
                <div
                  className="fl-ed3d-ctx-menu fl-ed3d-surface-pick"
                  role="menu"
                  aria-label="选择重叠图层"
                  style={{ left, top }}
                >
                  <div className="fl-ed3d-surface-pick-head">
                    <span>
                      {surfaceCtxMenu.directHitCount > 0 ? '穿透选层' : '当前面顶层'} ·{' '}
                      {SECTION_SHORT_LABELS[surfaceCtxMenu.section]}
                    </span>
                    <small>{surfaceCtxMenu.items.length} 项</small>
                  </div>
                  <div className="fl-ed3d-surface-pick-list">
                    {surfaceCtxMenu.items.map((item) => {
                      const k = pathKey(item.path)
                      const isSel = surfaceCtxMenu.section === activeSection && k === selectedKey
                      return (
                        <button
                          key={k}
                          type="button"
                          role="menuitem"
                          className={`fl-ed3d-surface-pick-item${isSel ? ' is-selected' : ''}`}
                          style={item.depth > 0 ? { paddingLeft: 9 + item.depth * 12 } : undefined}
                          onClick={() => {
                            close()
                            if (surfaceCtxMenu.section !== activeSection) {
                              finishInteractiveGesture()
                              setActiveGroupPathSync(null)
                              if (viewMode === 'split') skipNextCameraFocusRef.current = true
                              setActiveSection(surfaceCtxMenu.section)
                            }
                            selectedPathRef.current = item.path
                            selectedPathsRef.current = [item.path]
                            setSelectedPath(item.path)
                            setSelectedPaths([item.path])
                          }}
                        >
                          <span
                            className={`fl-ed3d-surface-pick-swatch${item.isMask ? ' is-mask' : ''}`}
                            style={!item.isMask && item.colorHex ? { background: item.colorHex } : undefined}
                          />
                          <span className="fl-ed3d-surface-pick-name">{item.label}</span>
                          {item.isGroup && (
                            <span className="fl-ed3d-surface-pick-meta">组 · {item.childCount}</span>
                          )}
                        </button>
                      )
                    })}
                  </div>
                </div>
              </>
            )
          })(),
          document.body,
        )}

      {/* Layer Tree Right-Click Context Menu */}
      {active && layerCtxMenu &&
        createPortal(
          (() => {
            const ctxNode = lookup(currentLayers, layerCtxMenu.path)
            const ctxTargets = selectedPaths.length ? selectedPaths : [layerCtxMenu.path]
            const sameParentKey = pathKey(ctxTargets[0].slice(0, -1))
            const canCtxGroup =
              ctxTargets.every((p) => pathKey(p.slice(0, -1)) === sameParentKey) &&
              (ctxTargets.length >= 2 || (!layerCtxMenu.isGroup && ctxTargets.length === 1))
            const left = Math.max(8, Math.min(layerCtxMenu.x, window.innerWidth - 204))
            const top = Math.max(8, Math.min(layerCtxMenu.y, window.innerHeight - 360))
            const close = () => setLayerCtxMenu(null)
            return (
              <>
                <div
                  className="fl-ed3d-ctx-scrim"
                  onClick={close}
                  onContextMenu={(e) => {
                    e.preventDefault()
                    close()
                  }}
                />
                <div
                  className="fl-ed3d-ctx-menu"
                  role="menu"
                  aria-label="图层快捷操作"
                  style={{ left, top }}
                >
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      const targetPath = layerCtxMenu.path
                      close()
                      setRenameRequest({ path: targetPath, seq: Math.max(Date.now(), ++renameSeqRef.current) })
                    }}
                  >
                    <span>重命名</span>
                    <kbd>双击</kbd>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      close()
                      handleCutPaths(ctxTargets)
                    }}
                  >
                    <span>剪切（可跨面粘贴）</span>
                    <kbd>Ctrl+X</kbd>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      close()
                      handleCopyPaths(ctxTargets)
                    }}
                  >
                    <span>复制</span>
                    <kbd>Ctrl+C</kbd>
                  </button>
                  {clipboardRef.current.length > 0 && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        close()
                        handlePasteClipboard()
                      }}
                    >
                      <span>粘贴到当前面</span>
                      <kbd>Ctrl+V</kbd>
                    </button>
                  )}
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      close()
                      handleDuplicatePaths(ctxTargets)
                    }}
                  >
                    <span>复制副本</span>
                    <kbd>Ctrl+D</kbd>
                  </button>
                  {canCtxGroup && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        close()
                        handleGroupPaths(ctxTargets)
                      }}
                    >
                      <span>编为图层组</span>
                      <kbd>Ctrl+G</kbd>
                    </button>
                  )}
                  {layerCtxMenu.isGroup && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        close()
                        handleUngroupPath(layerCtxMenu.path)
                      }}
                    >
                      <span>无损解散组</span>
                      <kbd>Ctrl+Shift+G</kbd>
                    </button>
                  )}
                  <div className="fl-ed3d-ctx-sep" />
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      close()
                      handleNudgePath(layerCtxMenu.path, 'up')
                    }}
                  >
                    <span>上移一层</span>
                    <kbd>]</kbd>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      close()
                      handleNudgePath(layerCtxMenu.path, 'down')
                    }}
                  >
                    <span>下移一层</span>
                    <kbd>[</kbd>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      close()
                      handleMoveLayerEdge(layerCtxMenu.path, 'top')
                    }}
                  >
                    <span>移至同级顶层</span>
                    <kbd>Ctrl+]</kbd>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      close()
                      handleMoveLayerEdge(layerCtxMenu.path, 'bottom')
                    }}
                  >
                    <span>移至同级底层</span>
                    <kbd>Ctrl+[</kbd>
                  </button>
                  <div className="fl-ed3d-ctx-sep" />
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      close()
                      if (!guardSectionWritable(activeSection)) return
                      finishInteractiveGestureRef.current()
                      const liveLayers = layersBySectionRef.current[activeSection] || EMPTY_LAYERS
                      if (lockedPath(liveLayers, layerCtxMenu.path)) {
                        notify('该图层已锁定，请先解锁后再编辑')
                        return
                      }
                      const next = updateLayerAtPath(liveLayers, layerCtxMenu.path, (n) => ({
                        ...n,
                        sx: -(n.sx ?? 1),
                      }))
                      commitSectionLayers(next, true)
                    }}
                  >
                    <span>水平翻转</span>
                    <kbd>Shift+H</kbd>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      close()
                      if (!guardSectionWritable(activeSection)) return
                      finishInteractiveGestureRef.current()
                      const liveLayers = layersBySectionRef.current[activeSection] || EMPTY_LAYERS
                      if (lockedPath(liveLayers, layerCtxMenu.path)) {
                        notify('该图层已锁定，请先解锁后再编辑')
                        return
                      }
                      const next = updateLayerAtPath(liveLayers, layerCtxMenu.path, (n) => ({
                        ...n,
                        sy: -(n.sy ?? 1),
                      }))
                      commitSectionLayers(next, true)
                    }}
                  >
                    <span>垂直翻转</span>
                    <kbd>Shift+V</kbd>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      close()
                      handleToggleHiddenPath(layerCtxMenu.path)
                    }}
                  >
                    <span>{ctxNode?.hidden ? '显示图层' : '隐藏图层'}</span>
                    <kbd>H</kbd>
                  </button>
                  {semanticPalette && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        close()
                        handleSmartRecolorSelection()
                      }}
                    >
                      <span>按色卡智能套色</span>
                    </button>
                  )}
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      close()
                      void handleExportSection(true)
                    }}
                  >
                    <span>存为独立贴图组</span>
                  </button>
                  <div className="fl-ed3d-ctx-sep" />
                  <button
                    type="button"
                    role="menuitem"
                    className="is-danger"
                    onClick={() => {
                      close()
                      handleDeletePaths(ctxTargets)
                    }}
                  >
                    <span>删除</span>
                    <kbd>Del</kbd>
                  </button>
                </div>
              </>
            )
          })(),
          document.body,
        )}

      {/* Write Full-Car C_livery to Game Modal */}
      {active && writeOpen &&
        createPortal(
          <div className="fl-hard-alert-backdrop" onClick={closeWriteModal}>
            <div
              ref={writeModalRef}
              className="fl-hard-alert-card fl-ed3d-modal-shell"
              style={{ width: 'min(540px, 92vw)' }}
              role="dialog"
              aria-modal="true"
              aria-label="写入整车涂装到 FH6 存档"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="fl-ed3d-modal-head">
                <strong style={{ fontSize: 15 }}>写入整车涂装到游戏「我的设计」</strong>
                <button
                  type="button"
                  className="fl-ed3d-row-act"
                  aria-label="关闭写入窗口"
                  disabled={busy || saving}
                  onClick={closeWriteModal}
                >
                  <Icon name="close" size={14} />
                </button>
              </div>
              <div className="fl-ed3d-modal-body">
                {activeWritePreview && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div style={{ borderRadius: 9, overflow: 'hidden', border: '1px solid var(--border)', aspectRatio: '670 / 376' }}>
                      <img
                        src={`data:image/png;base64,${activeWritePreview}`}
                        alt="自动抓取的 670×376 展厅封面"
                        style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                      />
                    </div>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, cursor: 'pointer', color: 'var(--text-2)' }}>
                      <Check
                        checked={writeCornerBadge}
                        onChange={setWriteCornerBadge}
                        aria-label="封面左上角添加醒目 FL 识别角标"
                      />
                      <span>封面左上角加醒目 FL 识别角标（方便在游戏「我的设计」里一眼认出，实车套用保存后自动恢复原厂缩略图）</span>
                    </label>
                  </div>
                )}
                <div className="fl-ed3d-field">
                  <label htmlFor="fl-ed3d-write-name" className="fl-ed3d-field-row">游戏内涂装名称</label>
                  <input
                    id="fl-ed3d-write-name"
                    className="fl-liv-search"
                    style={{ width: '100%', flex: 'none' }}
                    value={writeName}
                    onChange={(e) => setWriteName(e.target.value)}
                    onKeyDown={(e) => {
                      if (
                        e.key === 'Enter' &&
                        !busy && !saving &&
                        !writeTargetsLoading &&
                        writeAccountValid &&
                        (writeMode !== 'overwrite_source' || canOverwriteSource) &&
                        writeGameStatus.access === 'writable' &&
                        !(writeMode === 'replace_slot' && !selectedReplaceTarget) &&
                        !(overNativeSections.length > 0 && (!ultraMode || !ultraWriteConfirmed))
                      ) {
                        e.preventDefault()
                        void handleConfirmWriteToGame()
                      }
                    }}
                  />
                </div>
                {writeAccounts.length > 0 && (
                  <div className="fl-ed3d-field">
                    <span className="fl-ed3d-field-row">目标存档账号</span>
                    <SelectMenu
                      aria-label="目标存档账号"
                      className="fl-ed3d-write-select"
                      value={writeAccount}
                      disabled={busy || saving || writeStatusLoading}
                      onValueChange={(v) => {
                        if (v === writeAccount) return
                        writeTargetSeqRef.current += 1
                        writeModeUserTouchedRef.current = true
                        setWriteSourceVerified(false)
                        setWriteSourceIsShared(false)
                        setWriteTargetCandidates([])
                        setWriteTarget(null)
                        setWriteAccountLost(false)
                        setWriteTargetsError(null)
                        setWriteTargetsLoading(true)
                        setWriteMode('create_new')
                        setUltraWriteConfirmed(false)
                        setWriteAccount(v)
                      }}
                    >
                      {!writeAccountValid && <Choice value="" disabled>
                        {doc?.source_account && !writeAccountLost ? '来源账号不可用，请选择目标存档' : '请选择目标存档账号'}
                      </Choice>}
                      {writeAccounts.map((a) => (
                        <Choice key={a.key} value={a.key}>
                          {a.gamertag || a.label}
                        </Choice>
                      ))}
                    </SelectMenu>
                    {writeAccountHint && (
                      <div className="fl-ed3d-field-row" role="status">
                        <span className="section-meta fl-ed3d-field-warn">{writeAccountHint}</span>
                        {(writeAccountLost || writeTargetsError) && writeGameStatus.access === 'writable' && (
                          <button type="button" className="btn-secondary btn-compact" disabled={busy || saving}
                            onClick={() => void refreshWriteModalStatus(doc, true)}>重新检测</button>
                        )}
                      </div>
                    )}
                  </div>
                )}
                {writeModeOptions.length > 1 && (
                  <Seg<WriteToGameMode>
                    label="写入方式"
                    className="fl-ed3d-seg fl-ed3d-seg-full"
                    value={writeMode}
                    onChange={(mode) => {
                      writeModeUserTouchedRef.current = true
                      setWriteMode(mode)
                    }}
                    options={writeModeOptions}
                  />
                )}
                {writeMode === 'create_new' && writeAccountValid && !writeTargetsLoading && !writeTargetsError &&
                  doc?.source_livery_slot && !canOverwriteSource && (
                    <span className="section-meta">未核实此账号下的原槽位，将另存为新涂装。</span>
                  )}
                {writeMode === 'create_new' && writeSourceIsShared && (
                  <div style={{ fontSize: 11.5, color: 'var(--text-2)', lineHeight: 1.55 }}>
                    原涂装已上传社区，已默认另存以保留原槽位；如需原地替换可切至「覆盖原槽位」。
                  </div>
                )}
                {writeMode === 'overwrite_source' && writeSourceIsShared && (
                  <div className="fl-persistent-receipt is-warn">
                    <span className="fl-receipt-dot">!</span>
                    <div className="fl-receipt-body">
                      <strong>原槽位已上传至社区，覆盖将自动解绑本地旧分享状态</strong>
                      <span>
                        写入前会自动将旧版完整备份至织形保险箱；写回时保留槽位与车上装备状态（GUID），避免与云端版本冲突（云端已发布作品与分享码不受影响，进游戏可将新版重新分享）。
                      </span>
                    </div>
                  </div>
                )}
                {writeMode === 'replace_slot' && (
                  <div className="fl-ed3d-field" style={{ gap: 6 }}>
                    <span className="fl-ed3d-field-row">
                      <span>选择要顶替的同款实车涂装（进游戏直接上车）</span>
                      <span className="fl-ed3d-mono">{writeTargetCandidates.length} 个可用</span>
                    </span>
                    {writeTargetsLoading && writeTargetCandidates.length === 0 ? (
                      <div style={{ padding: '10px 2px' }}>
                        <LoadingIndicator label="正在扫描同款车在游戏中的涂装槽位…" size={15} inline />
                      </div>
                    ) : (
                      <div className="fl-ed3d-replace-list" role="listbox" aria-label="选择要顶替的同款实车涂装">
                        {writeTargetCandidates.map((item) => {
                          const selected = item === selectedReplaceTarget
                          return (
                            <button
                              key={item.slot}
                              type="button"
                              role="option"
                              aria-selected={selected}
                              className={`fl-ed3d-replace-row${selected ? ' selected' : ''}`}
                              onClick={() => setWriteTarget(item)}
                            >
                              <div className="fl-ed3d-replace-thumb">
                                <ReplaceSlotThumb url={item.thumb_url} alt={item.name} />
                              </div>
                              <div className="fl-ed3d-replace-meta">
                                <span className="fl-ed3d-replace-name">{item.name}</span>
                                <span className="fl-ed3d-replace-sub">
                                  {item.total_layers.toLocaleString()} 层 · {item.slot}
                                </span>
                              </div>
                              <div className="fl-ed3d-replace-tags">
                                {item.applied_on_car === true && <span className="fl-liv-badge is-applied">已上车</span>}
                                {item.is_shared && <span className="fl-liv-badge is-shared">已上传</span>}
                              </div>
                            </button>
                          )
                        })}
                      </div>
                    )}
                    {!writeThumbPreview && (
                      <div style={{ fontSize: 11.5, color: 'var(--text-3)', lineHeight: 1.5 }}>
                        当前未抓取到 3D 展厅封面图，顶替写入时将保留原槽位的既有封面缩略图。
                      </div>
                    )}
                    <div style={{ fontSize: 11.5, color: 'var(--text-2)', lineHeight: 1.5 }}>
                      {selectedReplaceTarget?.is_shared
                        ? '所选槽位已上传过社区：写入前会自动将旧版完整备份到织形保险箱并核验完整性；写回时会保留车上装备状态（GUID）并自动清除本地旧分享绑定，避免与云端版本冲突（云端已发布作品与分享码不受影响），进游戏该车直接换上新涂装，也可重新分享。'
                        : '写入前会自动将所选旧涂装完整备份到织形保险箱并核验完整性，保留原槽位与 GUID，重启 FH6 后该车即可直接呈现新涂装，无需在「我的设计」里翻找。'}
                    </div>
                  </div>
                )}
                {writeGameStatus.access !== 'writable' && (
                  <div className="fl-persistent-receipt is-warn" role="alert">
                    <span className="fl-receipt-dot">!</span>
                    <div className="fl-receipt-body">
                      <strong>
                        {writeGameStatus.access === 'readonly'
                          ? writeGameStatus.running
                            ? '检测到地平线 6 正在运行'
                            : '游戏存档当前为只读保护状态'
                          : writeStatusLoading
                            ? '正在核实存档可写状态'
                            : '存档状态异常，暂不可写入'}
                      </strong>
                      <span>
                        {writeGameStatus.detail ||
                          '为防止游戏与存档写入冲突，须确认游戏未运行且存档可写后才能写入。'}
                      </span>
                    </div>
                    {!writeStatusLoading && doc && (
                      <button
                        type="button"
                        className="btn-secondary btn-compact"
                        style={{ flex: 'none' }}
                        disabled={busy || saving}
                        onClick={() => void refreshWriteModalStatus(doc, true)}
                      >
                        重新检测
                      </button>
                    )}
                  </div>
                )}
                {overNativeSections.length > 0 && (
                  <div className="fl-persistent-receipt is-warn" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 8 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span className="fl-receipt-dot">!</span>
                      <div className="fl-receipt-body">
                        <strong>检测到超限分区（超出 FH6 原生图层上限）</strong>
                        <span>
                          {overNativeSections.map((r) => `${r.label} ${r.count}/${r.nativeLimit}`).join('、')}
                        </span>
                      </div>
                    </div>
                    {ultraMode ? (
                      <>
                        <div style={{ fontSize: 11.5, color: 'var(--text-2)', lineHeight: 1.5 }}>
                          建议优先将超限面拆分成 ≤3,000 层的带透明锚点贴图包导入；若你已配置好超限运行环境，也可勾选下方确认后直写超限整车文件（写前自动备份）。
                        </div>
                        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, cursor: 'pointer', color: 'var(--text-1)' }}>
                          <Check
                            checked={ultraWriteConfirmed}
                            onChange={setUltraWriteConfirmed}
                            aria-label="确认直写超限涂装"
                          />
                          <span>已知晓风险，继续直写游戏存档</span>
                        </label>
                      </>
                    ) : (
                      <div style={{ fontSize: 11.5, color: 'var(--text-2)', lineHeight: 1.5 }}>
                        当前未开启「MAX | 30K」模式，已禁用直接写入游戏。可在「设置 → 实验室与诊断」开启，或导出当前面贴图包自动拆分为 ≤3,000 层标准贴图组。
                      </div>
                    )}
                  </div>
                )}
              </div>
              <div className="fl-ed3d-modal-foot">
                <button type="button" className="btn-secondary" disabled={busy || saving} onClick={closeWriteModal}>
                  取消
                </button>
                {overNativeSections.length > 0 && (
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={busy || saving}
                    onClick={() => {
                      closeWriteModal()
                      void handleExportSection(false)
                    }}
                  >
                    导出当前面贴图包
                  </button>
                )}
                <button
                  type="button"
                  className="btn-primary"
                  disabled={
                    busy ||
                    saving ||
                    writeTargetsLoading ||
                    !writeAccountValid ||
                    (writeMode === 'overwrite_source' && !canOverwriteSource) ||
                    writeGameStatus.access !== 'writable' ||
                    (writeMode === 'replace_slot' && !selectedReplaceTarget) ||
                    (overNativeSections.length > 0 && (!ultraMode || !ultraWriteConfirmed))
                  }
                  onClick={() => void handleConfirmWriteToGame()}
                >
                  {busy
                    ? '正在写入游戏…'
                    : writeGameStatus.access === 'readonly'
                      ? writeGameStatus.running
                        ? '请先退出游戏'
                        : '存档只读不可写'
                      : writeGameStatus.access === 'unknown'
                        ? writeStatusLoading
                          ? '正在核实状态…'
                          : '存档暂不可写'
                        : !writeAccountValid
                          ? '请先选择账号'
                          : overNativeSections.length > 0
                            ? ultraMode
                              ? '确认直写'
                              : '需先开启 MAX | 30K'
                            : writeMode === 'replace_slot'
                              ? '确认备份并顶替'
                              : '确认写入游戏'}
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}

      {/* In-Place 4-Tab Asset Insertion Drawer (贴图库 / 立绘车标 / 贴图草稿 / 本地包) */}
      <InsertAssetModal
        open={active && insertOpen && Boolean(doc)}
        activeSection={activeSection}
        availableSections={ORDERED_SECTIONS.filter(
          (sec) => !layout?.sections || layout.sections.some((s) => s.id === sec && s.available),
        ).map((sec) => ({ id: sec, label: SECTION_LABELS[sec] }))}
        busy={busy}
        onClose={() => setInsertOpen(false)}
        onInsert={handleInsertAsset}
      />

      {/* Cross-Vehicle Livery Transplant Modal */}
      <TransplantLiveryModal
        open={active && transplantOpen && Boolean(doc)}
        source={
          doc
            ? {
                kind: 'document',
                documentId: doc.id,
                name: docName.trim() || doc.name,
                carId: doc.vehicle.ordinal,
                carName: resolveCarLabel(doc.vehicle),
              }
            : null
        }
        onClose={() => setTransplantOpen(false)}
        onSuccess={(res: LiveryTransplantResult) => {
          setTransplantOpen(false)
          dispatchLiveryLibraryRefresh()
          void (async () => {
            try {
              const listRes = await listLiveryDocuments()
              setDocList(listRes.documents || [])
            } catch {}
            await loadDocumentById(res.document_id, { forceReload: true, discardLocal: true })
          })()
        }}
      />

      {/* 1-Second Pre-Writeback Factory Preflight Report Modal */}
      {active && preflightReport &&
        createPortal(
          (() => {
            const hasOverUltra = preflightReport.overNativeSections.some((s) => s.overUltra)
            const hasUnloaded = preflightReport.unloadedSections.length > 0
            const hasPreflightBlocker = hasOverUltra || hasUnloaded
            return (
              <div className="fl-hard-alert-backdrop" onClick={closePreflightModal}>
                <div
                  ref={preflightModalRef}
                  className="fl-hard-alert-card fl-ed3d-modal-shell fl-ed3d-preflight-card"
                  style={{ width: 'min(520px, 92vw)' }}
                  role="dialog"
                  aria-modal="true"
                  aria-label="写回前出厂体检"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="fl-ed3d-modal-head fl-ed3d-preflight-head">
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                      <strong style={{ fontSize: 15 }}>写回前出厂体检</strong>
                      <span style={{ fontSize: 11.5, color: 'var(--text-3)' }}>
                        {hasUnloaded
                          ? `已统计全车 ${preflightReport.totalLayers.toLocaleString()} 层（已检可见 ${preflightReport.visibleLayers.toLocaleString()} 层 · ${preflightReport.unloadedSections.length} 面未读取）`
                          : `已扫描全车 ${preflightReport.totalLayers.toLocaleString()} 层（可见 ${preflightReport.visibleLayers.toLocaleString()} 层）`}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="fl-ed3d-row-act"
                      aria-label="关闭体检弹窗"
                      disabled={busy || saving}
                      onClick={closePreflightModal}
                    >
                      <Icon name="close" size={14} />
                    </button>
                  </div>

                  <div className="fl-ed3d-modal-body">
                    {preflightReport.issues.length === 0 ? (
                      <div className="fl-ed3d-preflight-clean" role="status">
                        <Icon name="check" size={16} />
                        <div>
                          <strong>全部项目体检通过</strong>
                          <span>无隐藏/全透明/零尺寸废层，无镜像倒字原生文字，可以安心写回游戏。</span>
                        </div>
                      </div>
                    ) : (
                      <div className="fl-ed3d-preflight-list">
                        {preflightReport.issues.map((issue) => (
                          <div
                            key={issue.kind}
                            className={`fl-ed3d-preflight-item is-${issue.severity}`}
                          >
                            <span className="fl-ed3d-preflight-dot" aria-hidden="true" />
                            <div className="fl-ed3d-preflight-copy">
                              <strong>{issue.title}</strong>
                              <span>{issue.detail}</span>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}

                    {(preflightReport.wasteLayers > 0 || preflightReport.mirroredTextCount > 0 || hasUnloaded) && (
                      <div className="fl-ed3d-preflight-fixes">
                        {hasUnloaded && (
                          <button
                            type="button"
                            className="btn-secondary fl-ed3d-preflight-fix-btn"
                            disabled={busy || saving}
                            onClick={() => void handleRetryPreflightUnloadedSections()}
                          >
                            {busy ? '正在重试读取…' : `一键重试读取失败分区（${preflightReport.unloadedSections.length} 面）`}
                          </button>
                        )}
                        {preflightReport.wasteLayers > 0 && (
                          <button
                            type="button"
                            className="btn-secondary fl-ed3d-preflight-fix-btn"
                            disabled={busy || saving}
                            onClick={() => void handleCleanPreflightWaste()}
                          >
                            一键清理废层（-{preflightReport.wasteLayers.toLocaleString()} 层）
                          </button>
                        )}
                        {preflightReport.mirroredTextCount > 0 && (
                          <button
                            type="button"
                            className="btn-secondary fl-ed3d-preflight-fix-btn"
                            disabled={busy || saving}
                            onClick={() => void handleFixPreflightMirroredText()}
                          >
                            一键翻正倒字（{preflightReport.mirroredTextCount} 字）
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  <div className="fl-ed3d-modal-foot fl-ed3d-preflight-foot">
                    <button
                      type="button"
                      className="btn-secondary"
                      disabled={busy || saving}
                      onClick={closePreflightModal}
                    >
                      返回微调
                    </button>
                    <button
                      type="button"
                      className="btn-primary"
                      disabled={busy || saving || hasPreflightBlocker}
                      onClick={() => {
                        if (hasPreflightBlocker || busyRef.current || savingRef.current) return
                        setPreflightReport(null)
                        void proceedOpenWriteModal()
                      }}
                    >
                      {busy
                        ? '正在刷新展厅…'
                        : hasUnloaded
                          ? '请先读取全部未加载面'
                          : hasOverUltra
                            ? '存在超 30K 硬上限分区'
                            : '继续写回游戏'}
                    </button>
                  </div>
                </div>
              </div>
            )
          })(),
          document.body,
        )}

      {/* In-Place New Vehicle Livery Draft Modal */}
      {active && newCarModalOpen &&
        createPortal(
          <div className="fl-hard-alert-backdrop" onClick={closeNewCarModal}>
            <div
              ref={newCarModalRef}
              className="fl-hard-alert-card fl-ed3d-modal-shell"
              style={{ width: 'min(480px, 92vw)' }}
              role="dialog"
              aria-modal="true"
              aria-label="选择实车新建整车涂装"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="fl-ed3d-modal-head">
                <strong style={{ fontSize: 15 }}>选择实车新建整车涂装</strong>
                <button
                  type="button"
                  className="fl-ed3d-row-act"
                  aria-label="关闭新建弹窗"
                  disabled={busy || saving}
                  onClick={closeNewCarModal}
                >
                  <Icon name="close" size={14} />
                </button>
              </div>
              <div className="fl-ed3d-modal-body">
                <div className="fl-ed3d-field">
                  <label htmlFor="fl-ed3d-newcar-name" className="fl-ed3d-field-row">涂装名称</label>
                  <input
                    id="fl-ed3d-newcar-name"
                    className="fl-liv-search"
                    style={{ width: '100%', flex: 'none' }}
                    value={newCarName}
                    onChange={(e) => setNewCarName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !busy && !saving && newCarOrdinal) {
                        e.preventDefault()
                        void handleCreateDraftForCar({
                          ordinal: newCarOrdinal,
                          name: newCarName,
                          useProject: Boolean(project?.vehicle?.ordinal && project.vehicle.ordinal === newCarOrdinal),
                        })
                      }
                    }}
                  />
                </div>
                <div className="fl-ed3d-field">
                  <label htmlFor="fl-ed3d-newcar-search" className="fl-ed3d-field-row">搜索车型名称或编号</label>
                  <input
                    id="fl-ed3d-newcar-search"
                    className="fl-liv-search"
                    style={{ width: '100%', flex: 'none', marginBottom: 6 }}
                    placeholder="例如 Civic / 599XX / GT3 RS / Supra…"
                    value={catalogSearch}
                    onChange={(e) => setCatalogSearch(e.target.value)}
                  />
                  <div className="fl-liv-veh-list" role="listbox" aria-label="车型列表">
                    {catalogVehicles
                      .filter(
                        (v) =>
                          !catalogSearch.trim() ||
                          v.name.toLowerCase().includes(catalogSearch.toLowerCase()) ||
                          String(v.ordinal).includes(catalogSearch),
                      )
                      .slice(0, 150)
                      .map((v) => (
                        <button
                          key={v.ordinal}
                          type="button"
                          role="option"
                          aria-selected={newCarOrdinal === v.ordinal}
                          className={`fl-liv-veh-opt${newCarOrdinal === v.ordinal ? ' active' : ''}`}
                          onClick={() => setNewCarOrdinal(v.ordinal)}
                        >
                          <span>{v.name}</span>
                        </button>
                      ))}
                  </div>
                </div>
              </div>
              <div className="fl-ed3d-modal-foot">
                <button type="button" className="btn-secondary" disabled={busy || saving} onClick={closeNewCarModal}>
                  取消
                </button>
                <button
                  type="button"
                  className="btn-primary"
                  disabled={busy || saving || !newCarOrdinal}
                  onClick={() =>
                    void handleCreateDraftForCar({
                      ordinal: newCarOrdinal,
                      name: newCarName,
                      useProject: Boolean(project?.vehicle?.ordinal && project.vehicle.ordinal === newCarOrdinal),
                    })
                  }
                >
                  {busy ? '正在新建草稿…' : '新建并进入展厅'}
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}

      {/* P0-01: External Version Update Conflict Prompt (never silently discard local dirty edits) */}
      {active && reloadConflict &&
        createPortal(
          <div className="fl-hard-alert-backdrop" onClick={() => setReloadConflict(null)}>
            <div
              ref={reloadConflictModalRef}
              className="fl-hard-alert-card"
              style={{ width: 'min(460px, 90vw)' }}
              role="alertdialog"
              aria-modal="true"
              aria-label="草稿版本冲突确认"
              onClick={(e) => e.stopPropagation()}
            >
              <strong style={{ fontSize: 15 }}>检测到草稿外部更新，是否载入服务端版本？</strong>
              <p style={{ margin: 0, fontSize: 12.5, color: 'var(--text-2)', lineHeight: 1.55 }}>
                「{reloadConflict.remoteName}」在服务端已更新（本地基线 v{reloadConflict.localRevision} → 服务端 v
                {reloadConflict.remoteRevision}），但当前编辑器里还有尚未保存的修改。
              </p>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button type="button" className="btn-primary" onClick={() => setReloadConflict(null)}>
                  保留本地修改
                </button>
                <button
                  type="button"
                  className="btn-secondary fl-liv-danger-btn"
                  disabled={busy || saving}
                  onClick={() => {
                    const targetId = reloadConflict.documentId
                    setReloadConflict(null)
                    void loadDocumentById(targetId, { forceReload: true, discardLocal: true })
                  }}
                >
                  放弃本地改动并载入新版
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </div>
  )
}
