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
import { Check, Choice, Range, SelectMenu, SliderReset } from '../controls'
import { ScrubField } from '../motion/MicroPrimitives'
import { countLayers, localMatrix, lookup, parentMatrix, type Layer, type Path } from '../editorModel'
import { HsvControls, ToolGlyph, relocateLayers, type DropMode } from '../editorTools'
import { ResourceImage } from '../sceneAssets'
import { ShapeBank, ShapePreview } from '../ShapeBank'
import { getShapeZhName } from '../shapeNamesZh'
import { pageAvailable, resolveWorkspaceMode, useApp } from '../store'
import type { Data } from '../types'
import { Icon, Seg, Switch } from '../ui'
import { useModalFocus } from '../useModalFocus'
import {
  BranchedLayerTree,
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
  clearEphemeralLiveryDraft,
  consumeQueuedLivery3DTransfer,
  createLiveryDocument,
  decodeBase64ToBytes,
  deleteLiveryDocument,
  dispatchLiveryLibraryRefresh,
  exportLiverySection,
  fetchLiveryAccounts,
  fetchLiveryGameStatus,
  fetchVehicleLiveryLayout,
  fetchVehiclesCatalog,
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
  type Pending3DTransfer,
} from './liveryApi'
import { InsertAssetModal, type InsertAssetRequest } from './InsertAssetModal'
import { cloneGroupSpriteCache, LiveryAtlasBaker, type LiveryLayoutSpec, type SectionId } from './liveryAtlasBaker'
import {
  BUILTIN_FINISH_PRESETS,
  type CorePaintZone,
  defaultPaintState,
  describePaintHash,
  hexToHsb,
  hsbToHex,
  type LiveryPaintState,
  normalizePaintState,
  PAINT_CATEGORY_LABELS,
  type PaintCategory,
  type PaintSlot,
  type QualityTier,
  resolveFinishPreset,
  syncZoneAdvancedGroups,
  vinylGlossToRoughness,
} from './paintCatalog'
import {
  ShowroomCanvas,
  type GizmoLayerBox,
  type GizmoPatch,
  type ShowroomCameraPreset,
  type ShowroomCanvasHandle,
  type SurfacePickHit,
} from './ShowroomCanvas'
import type { StudioPreset, StudioTheme } from './studioEnv'
import './livery3d.css'

type ViewMode = '3d' | 'split' | '2d'
type StudioMode = 'decal' | 'paint'
type LiveryTool = 'select' | 'draw' | 'mask'
type PaintEditorTab = CorePaintZone | 'window_tint' | 'vinyl_finish'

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

const PAINT_ZONE_CAMERA: Partial<Record<PaintEditorTab, ShowroomCameraPreset>> = {
  body: 'paint_body',
  hood: 'paint_hood',
  wing: 'paint_wing',
  mirror: 'paint_mirror',
  rims: 'paint_wheel',
  brakes: 'paint_wheel',
  window_tint: 'paint_window',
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
      alpha: clamped,
      children: Array.isArray(node.children) ? node.children.map((c) => setNodeAlphaUniform(c, clamped)) : [],
    }
  }
  return { ...node, alpha: clamped }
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

function finishOrbBackground(preset: (typeof BUILTIN_FINISH_PRESETS)[number]): string {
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
    const r = btn.getBoundingClientRect()
    const popW = 248
    const popH = 340
    const left = Math.max(12, Math.min(window.innerWidth - popW - 12, r.left - popW - 10))
    const top = Math.max(12, Math.min(window.innerHeight - popH - 12, r.top - 40))
    setWheelAnchor({ left, top })
  }

  useEffect(() => {
    if (!active && wheelAnchor) setWheelAnchor(null)
  }, [active, wheelAnchor])

  useEffect(() => {
    if (!active || !wheelAnchor) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        setWheelAnchor(null)
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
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
              <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M3.2 8.4 6.5 11.6 13 4.6" />
              </svg>
            ) : (
              <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="5.5" y="5.5" width="7.5" height="7.5" rx="1.4" />
                <path d="M10.5 5.5V4a1.4 1.4 0 0 0-1.4-1.4H4A1.4 1.4 0 0 0 2.6 4v5.1A1.4 1.4 0 0 0 4 10.5h1.5" />
              </svg>
            )}
          </button>
        </div>
      </div>
      {active && wheelAnchor &&
        createPortal(
          <>
            <div className="fl-ed3d-pop-scrim" onClick={() => setWheelAnchor(null)} />
            <div
              className="fl-ed3d-wheel-pop ed-hsv-popup"
              style={{ left: wheelAnchor.left, top: wheelAnchor.top }}
              role="dialog"
              aria-label={`${title}圆环拾色器`}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="ed-hsv-head">
                <span className="ctrl-label">{title}</span>
                <button
                  type="button"
                  className="ed-icon-action"
                  aria-label="关闭拾色器"
                  onClick={() => setWheelAnchor(null)}
                >
                  <ToolGlyph path="m6 6 12 12M18 6 6 18" />
                </button>
              </div>
              <HsvControls
                value={hexToRgbArray(hex) as [number, number, number]}
                disabled={false}
                onPreview={(rgb) => {
                  if (!rgb) return
                  const nextHex = colorArrayToHex(rgb)
                  setHexDraft(nextHex)
                  const nextHsb = hexToHsb(nextHex)
                  localHsbRef.current = nextHsb
                  setLocalHsb(nextHsb)
                  onChange(nextHex, true)
                }}
                apply={(rgb) => {
                  const nextHex = colorArrayToHex(rgb)
                  setHexDraft(nextHex)
                  const nextHsb = hexToHsb(nextHex)
                  localHsbRef.current = nextHsb
                  setLocalHsb(nextHsb)
                  onChange(nextHex, false)
                  onCommit?.()
                }}
              />
            </div>
          </>,
          document.body,
        )}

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
    const sync = () => setTheme(document.documentElement.dataset.theme === 'light' ? 'light' : 'dark')
    const obs = new MutationObserver(sync)
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    return () => obs.disconnect()
  }, [])

  const [docList, setDocList] = useState<LiveryDocument[]>([])
  const [doc, setDoc] = useState<LiveryDocument | null>(null)
  const [loadedDocId, setLoadedDocId] = useState('')
  const loadedDocIdRef = useRef('')
  loadedDocIdRef.current = loadedDocId
  const [docName, setDocName] = useState('')
  const [layout, setLayout] = useState<LiveryLayoutSpec | null>(null)
  const [paint, setPaint] = useState<LiveryPaintState>(() => defaultPaintState())
  const [paintDirty, setPaintDirty] = useState(false)

  const [activeSection, setActiveSection] = useState<SectionId>('Left')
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
  const gestureBaseRef = useRef<{ section: SectionId; layers: Layer[] } | null>(null)
  const layersBySectionRef = useRef<Partial<Record<SectionId, Layer[]>>>({})
  layersBySectionRef.current = layersBySection
  const rangeScrubbingRef = useRef(false)

  // Twin-paradigm studio state (mirrors Editor.tsx floating Dock + Hotbar + Focus mode + Paint Studio mode)
  const [studioMode, setStudioMode] = useState<StudioMode>('decal')
  const [decalRightTab, setDecalRightTab] = useState<'props' | 'shapes' | 'text'>('shapes')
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
  const [textWheelAnchor, setTextWheelAnchor] = useState<{ left: number; top: number } | null>(null)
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
  const [showGuide, setShowGuide] = useState(true)
  const [focusMode, setFocusMode] = useState(false)
  const [showroomPreset, setShowroomPreset] = useState<StudioPreset>(() => {
    try {
      const saved = localStorage.getItem('formloom.livery3d.showroomPreset')
      if (saved === 'area' || saved === 'frame' || saved === 'cove') return saved
    } catch {}
    return 'area'
  })
  const cycleShowroomPreset = () => {
    setShowroomPreset((prev) => {
      const next: StudioPreset = prev === 'area' ? 'frame' : prev === 'frame' ? 'cove' : 'area'
      try {
        localStorage.setItem('formloom.livery3d.showroomPreset', next)
      } catch {}
      return next
    })
  }
  const [helpOpen, setHelpOpen] = useState(false)

  // Paint Studio state
  const [paintTab, setPaintTab] = useState<PaintEditorTab>('body')
  const [finishCat, setFinishCat] = useState<PaintCategory>('normal')
  const [paintColorTarget, setPaintColorTarget] = useState<'base' | 'highlight'>('base')
  const [showAdvancedGroups, setShowAdvancedGroups] = useState(false)
  const [activeAdvHash, setActiveAdvHash] = useState<string | null>(null)
  const [activeRecipeId, setActiveRecipeId] = useState<SmartPaintRecipe['id'] | null>(null)

  // Intelligent Palette linkage: 8-10 color OKLab semantic extraction from reference art, 02 project palette, or live car decals
  const [imagePalette, setImagePalette] = useState<SemanticPalette | null>(null)
  const [paletteSourcePref, setPaletteSourcePref] = useState<'auto' | 'image' | 'project' | 'car'>('auto')
  const paletteFileRef = useRef<HTMLInputElement>(null)

  const [keepMirrorOrientation, setKeepMirrorOrientation] = useState(false)
  const [snap45, setSnap45] = useState(false)
  const [flashPathKey, setFlashPathKey] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  busyRef.current = busy

  useEffect(() => {
    if (!active) {
      setTextWheelAnchor(null)
      setBatchWheelAnchor(null)
      setBrushWheelAnchor(null)
    }
  }, [active])

  useEffect(() => {
    if (busy || saving) setVehMenuOpen(false)
  }, [busy, saving])

  // Write-to-game modal state
  const [writeOpen, setWriteOpen] = useState(false)
  const [writeAccounts, setWriteAccounts] = useState<LiveryAccountInfo[]>([])
  const [writeAccount, setWriteAccount] = useState('')
  const [writeMode, setWriteMode] = useState<'overwrite_source' | 'create_new'>('create_new')
  const [writeName, setWriteName] = useState('')
  const [writeThumbPreview, setWriteThumbPreview] = useState('')
  const [writeGameStatus, setWriteGameStatus] = useState<LiveryGameWriteStatus>({
    access: 'unknown',
    running: null,
    canWrite: null,
    detail: '正在核实游戏与存档可写状态…',
  })
  const writeStatusSeqRef = useRef(0)
  const [ultraWriteConfirmed, setUltraWriteConfirmed] = useState(false)
  const writeModalRef = useRef<HTMLDivElement>(null)
  useModalFocus(writeModalRef, active && writeOpen, () => setWriteOpen(false))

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
  const [dismissedProjectOrdinal, setDismissedProjectOrdinal] = useState<number | null>(null)
  const newCarModalRef = useRef<HTMLDivElement>(null)
  useModalFocus(newCarModalRef, active && newCarModalOpen, () => setNewCarModalOpen(false))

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
  } | null>(null)
  const flatPanRef = useRef<{
    startX: number
    startY: number
    origPanX: number
    origPanY: number
  } | null>(null)
  const flatPanRafRef = useRef<number>(0)
  const pendingFlatPanRef = useRef<{ clientX: number; clientY: number } | null>(null)
  const keyboardNudgeActiveRef = useRef(false)

  const showroomRef = useRef<ShowroomCanvasHandle>(null)
  const [baker, setBaker] = useState<LiveryAtlasBaker | null>(null)
  const bakerRef = useRef<LiveryAtlasBaker | null>(null)
  const bakerLayoutRef = useRef<LiveryLayoutSpec | null>(null)
  const bakedBakerRef = useRef<LiveryAtlasBaker | null>(null)
  const [bakeVersion, setBakeVersion] = useState(0)
  const [selectionFlashSeq, setSelectionFlashSeq] = useState(0)
  const skipNextCameraFocusRef = useRef(false)
  const [paletteEpoch, setPaletteEpoch] = useState(0)
  const interactiveRafRef = useRef<number>(0)
  const pendingInteractiveRef = useRef<{
    section: SectionId
    layers: Layer[]
    movingPaths: Path[]
  } | null>(null)

  const updateSelectedLayerRef = useRef<(patch: Partial<Layer>, interactive?: boolean) => void>(() => {})
  const applyBatchToSelectedPathsRef = useRef<(updater: (node: Layer) => Layer, interactive?: boolean) => void>(() => {})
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
  }, [])

  const markPaintDirty = useCallback(() => {
    paintEditSeqRef.current += 1
    paintDirtyRef.current = true
    setPaintDirty(true)
    isDirtyRef.current = true
    ;(window as Data).__FORMLOOM_LIVERY3D_DIRTY__ = true
  }, [])

  const applyPaintUpdate = useCallback(
    (updater: (prev: LiveryPaintState) => LiveryPaintState, shouldMarkDirty = true) => {
      setPaint((prev) => {
        const next = updater(prev)
        paintRef.current = next
        return next
      })
      if (shouldMarkDirty) markPaintDirty()
    },
    [markPaintDirty],
  )

  const updateDocName = useCallback((nextName: string) => {
    nameEditSeqRef.current += 1
    docNameRef.current = nextName
    setDocName(nextName)
    const dirtyNow = computeDirtyFromRefs()
    isDirtyRef.current = dirtyNow
    ;(window as Data).__FORMLOOM_LIVERY3D_DIRTY__ = dirtyNow || savingRef.current
  }, [computeDirtyFromRefs])

  const isSectionLoadedRef = useCallback((sec: SectionId) => {
    return sectionStatusRef.current[sec]?.status === 'loaded' && layersBySectionRef.current[sec] !== undefined
  }, [])

  const guardSectionWritable = useCallback(
    (sec: SectionId, silent = false): boolean => {
      if (!docRef.current) return false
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
    if (!isSectionLoadedRef(pending.section)) return
    layersBySectionRef.current = { ...layersBySectionRef.current, [pending.section]: pending.layers }
    setLayersBySection((prev) => ({ ...prev, [pending.section]: pending.layers }))
    markSectionDirty(pending.section)
    if (bakerRef.current) {
      bakerRef.current.bakeSectionInteractive(pending.section, pending.layers, pending.movingPaths)
      showroomRef.current?.refresh()
    }
  }, [isSectionLoadedRef, markSectionDirty])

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
  const selectedLayer = useMemo(() => lookup(currentLayers, selectedPath) ?? null, [currentLayers, selectedPath])
  const selectedKey = pathKey(selectedPath)

  useEffect(() => {
    scaleLockRef.current = null
  }, [selectedKey, scaleAspectLocked])

  // Mirror Editor.tsx smart right-panel focus & auto-flash selected shape on 3D car
  useEffect(() => {
    setDecalRightTab((prev) => {
      if (selectedKey || selectedPaths.length > 1) return 'props'
      return prev === 'text' ? 'text' : 'shapes'
    })
    if (selectedKey && studioMode === 'decal') {
      setSelectionFlashSeq((n) => n + 1)
    }
  }, [selectedKey, selectedPaths.length, studioMode])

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
      setBatchAlpha(firstNode.alpha ?? 255)
    }
  }, [selectedPaths])

  // Sync native text generator color with brushColor until user picks a custom text color
  useEffect(() => {
    if (!textColorManualRef.current) setTextColor(brushColor)
  }, [brushColor])

  // Keep 3D camera synced to the active section whenever entering Split view or switching section explicitly
  useEffect(() => {
    if (viewMode === 'split' && studioMode === 'decal' && activeSection) {
      if (skipNextCameraFocusRef.current) {
        skipNextCameraFocusRef.current = false
        return
      }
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

  const nativeLimitOf = (sec: SectionId) => (sec === 'Left' || sec === 'Right' || sec === 'Top' ? 3000 : 1000)
  const effectiveLimitOf = useCallback(
    (sec: SectionId) => (ultraMode && (sec === 'Left' || sec === 'Right' || sec === 'Top') ? ultraCap : nativeLimitOf(sec)),
    [ultraMode, ultraCap],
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

  // Switch quality tier smoothly without recreating WebGL scene
  const handleQualityChange = async (tier: QualityTier) => {
    setQuality(tier)
    if (bakerRef.current) {
      await bakerRef.current.setQuality(tier)
      showroomRef.current?.refresh()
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
  const saveAllRef = useRef<(() => Promise<LiveryDocument | null>) | null>(null)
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
    ) => {
      const cur = docRef.current
      let prefetchedMeta: LiveryDocument | null = null
      if (cur && cur.id === id && !opts?.discardLocal) {
        const isExplicitRefresh = Boolean(
          opts?.forceReload ||
            typeof opts?.expectedRevision === 'number' ||
            opts?.source === 'external_writeback' ||
            opts?.source === 'manual_refresh' ||
            externalEditPendingRef.current?.docId === id,
        )
        // P0-01: 普通同草稿重开且本地有未保存改动（或正在保存）时，直接保留现有内存编辑上下文，绝不覆写或发重读请求
        if (!isExplicitRefresh && (isDirtyRef.current || savingRef.current)) {
          return
        }
        // 检查远端是否确有外部更新（如 2D 精修回传），仅在远端版本变化或显式强制刷新时决策
        try {
          const remoteMeta = await getLiveryDocument(id, false)
          if (docRef.current?.id !== id) return
          const remoteChanged =
            remoteMeta.revision !== cur.revision ||
            (typeof opts?.expectedRevision === 'number' && opts.expectedRevision !== cur.revision)
          if (externalEditPendingRef.current?.docId === id) {
            externalEditPendingRef.current = null
          }
          if (!remoteChanged && !opts?.forceReload) {
            // 远端未更新：完整保留现有已加载面、选区与撤销栈
            return
          }
          if (isDirtyRef.current || savingRef.current) {
            // 本地存在未保存改动且远端已有新版本/要求强刷：弹出冲突选择框，绝不静默丢改动
            setReloadConflict({
              documentId: id,
              localRevision: cur.revision,
              remoteRevision: remoteMeta.revision,
              remoteName: remoteMeta.name || cur.name,
            })
            return
          }
          // 本地干净且远端确有新版本（或显式强制刷新）：复用已取回的 meta 继续载入最新内容
          prefetchedMeta = remoteMeta
        } catch {
          // 轻查远端失败时保留现有编辑上下文
          if (!opts?.forceReload) return
          notify('检查草稿最新版本失败，已保留当前编辑内容')
          return
        }
      }

      if (cur && cur.id !== id) {
        if (isDirtyRef.current && saveAllRef.current) {
          const saved = await saveAllRef.current()
          if (!saved) return
        } else if (isEphemeralLiveryDraft(cur.id)) {
          await deleteLiveryDocument(cur.id).catch(() => {})
          dispatchLiveryLibraryRefresh()
        }
      }

      const seq = ++loadSeqRef.current
      loadedDocIdRef.current = ''
      setLoadedDocId('')
      setBusy(true)
      setReloadConflict(null)
      try {
        const meta = prefetchedMeta ?? (await getLiveryDocument(id, false))
        if (seq !== loadSeqRef.current) return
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
        setPaint(nextPaint)
        setPaintDirty(false)
        setDirtySections(new Set())
        layersBySectionRef.current = {}
        setLayersBySection({})
        sectionStatusRef.current = {}
        setSectionStatus({})
        setSelectedPath(null)
        setSelectedPaths([])
        setActiveRecipeId(null)
        undoRef.current = {}
        redoRef.current = {}
        setHistoryCounts({ undo: 0, redo: 0 })
        gestureBaseRef.current = null

        const lay = await fetchVehicleLiveryLayout(
          meta.vehicle.ordinal,
          meta.vehicle.appearance ?? null,
        )
        if (seq !== loadSeqRef.current) return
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
        const loadingStatus: Partial<Record<SectionId, SectionLoadState>> = { ...sectionStatusRef.current }
        for (const sec of toFetch) {
          if (loadingStatus[sec]?.status !== 'loaded') {
            loadingStatus[sec] = { status: 'loading' }
          }
        }
        sectionStatusRef.current = loadingStatus
        setSectionStatus((prev) => {
          const next = { ...prev }
          for (const sec of toFetch) {
            if (next[sec]?.status !== 'loaded') next[sec] = { status: 'loading' }
          }
          return next
        })

        const fetched: Partial<Record<SectionId, Layer[]>> = {}
        const fetchedStatus: Partial<Record<SectionId, SectionLoadState>> = {}
        await Promise.all(
          toFetch.map(async (sec) => {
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
        if (seq !== loadSeqRef.current || docRef.current?.id !== id) return
        const mergedLayers: Partial<Record<SectionId, Layer[]>> = {
          ...fetched,
          ...layersBySectionRef.current,
        }
        layersBySectionRef.current = mergedLayers
        setLayersBySection((prev) => ({ ...fetched, ...prev }))
        const mergedStatus: Partial<Record<SectionId, SectionLoadState>> = { ...sectionStatusRef.current }
        for (const [secKey, st] of Object.entries(fetchedStatus) as Array<[SectionId, SectionLoadState]>) {
          if (mergedStatus[secKey]?.status === 'loaded' && mergedLayers[secKey] !== undefined) continue
          mergedStatus[secKey] = st
        }
        sectionStatusRef.current = mergedStatus
        setSectionStatus((prev) => {
          const next = { ...prev }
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
            if (seq !== loadSeqRef.current || docRef.current?.id !== id) return
            showroomRef.current?.refresh()
            setBakeVersion((v) => v + 1)
          } catch {
            // 3D 烘焙异常不应清空已成功取回的图层数组
          }
        }
        if (seq !== loadSeqRef.current || docRef.current?.id !== id) return
        loadedDocIdRef.current = meta.id
        setLoadedDocId(meta.id)
      } catch (err) {
        if (seq !== loadSeqRef.current) return
        notify(err instanceof Error ? err.message : '加载涂装文档失败')
      } finally {
        if (seq === loadSeqRef.current) setBusy(false)
      }
    },
    [notify, ultraMode],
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

  // Lazily fetch a section's layers when user clicks a tab not yet loaded
  const selectSection = useCallback(
    async (sec: SectionId) => {
      finishInteractiveGestureRef.current()
      setActiveSection(sec)
      setSelectedPath(null)
      setSelectedPaths([])
      showroomRef.current?.focusCamera(sec)
      const st = sectionStatusRef.current[sec]
      if (!st || st.status === 'unloaded') {
        await fetchSectionLayers(sec, false)
      }
    },
    [fetchSectionLayers],
  )

  // Perform actual insertion of any supported source (vinyl_library / editor_document / portrait_job / module_c / project_face / c_group)
  const executeInsertOnDoc = useCallback(
    async (targetDoc: LiveryDocument, req: InsertAssetRequest): Promise<boolean> => {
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
            prevStack.push(structuredClone(layersBySectionRef.current[req.section] || []))
            if (prevStack.length > 40) prevStack.shift()
            undoRef.current[req.section] = prevStack
            redoRef.current[req.section] = []
            syncHistoryCounts(req.section)
          }
          layersBySectionRef.current = { ...layersBySectionRef.current, [req.section]: layers }
          setLayersBySection((prev) => ({ ...prev, [req.section]: layers! }))
          sectionStatusRef.current = { ...sectionStatusRef.current, [req.section]: { status: 'loaded' } }
          setSectionStatus((prev) => ({ ...prev, [req.section]: { status: 'loaded' } }))
          setActiveSection(req.section)
          setStudioMode('decal')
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
    [notify, syncHistoryCounts, ultraMode],
  )

  const handleInsertAsset = useCallback(
    async (req: InsertAssetRequest): Promise<boolean> => {
      if (!doc) return false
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

  // Flush any pending external insert automatically once the document, layout, initial sections, and baker are ready
  useEffect(() => {
    const src = pendingInsert?.vinylSource
    if (
      !doc?.id ||
      loadedDocId !== doc.id ||
      !src ||
      !baker ||
      !bakerRef.current ||
      !layout ||
      bakerLayoutRef.current !== layout
    ) {
      return
    }
    const queued = pendingInsert
    pendingInsertRef.current = null
    setPendingInsert(null)
    const target = queued.targetSection || activeSection
    void executeInsertOnDoc(doc, {
      source: src,
      name: queued.vinylName || '贴图组',
      section: target,
    })
  }, [doc, loadedDocId, pendingInsert, baker, layout, activeSection, executeInsertOnDoc])

  useEffect(() => {
    const onEvt = (e: Event) => {
      // Consume the shared queue atomically so switching to active=true won't replay the same event twice
      const detail = consumeQueuedLivery3DTransfer() || (e as CustomEvent<Pending3DTransfer>).detail
      if (detail) void handleTransfer(detail)
    }
    window.addEventListener(LIVERY_TRANSFER_EVENT, onEvt)
    return () => window.removeEventListener(LIVERY_TRANSFER_EVENT, onEvt)
  }, [handleTransfer])

  const reconcileDraftList = useCallback(
    (list: LiveryDocument[], allowAutoLoad: boolean) => {
      setDocList(list)
      const cur = docRef.current
      if (cur && !list.some((d) => d.id === cur.id)) {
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
        gestureBaseRef.current = null
        if (allowAutoLoad && list.length) {
          void loadDocumentById(list[0].id)
        }
        return
      }
      if (allowAutoLoad && !cur && list.length) {
        void loadDocumentById(list[0].id)
      }
    },
    [loadDocumentById],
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
      setNewCarModalOpen(false)
      setVehMenuOpen(false)
      await loadDocumentById(created.id)
      const listRes = await listLiveryDocuments().catch(() => ({ documents: [] }))
      setDocList(listRes.documents || [])
      dispatchLiveryLibraryRefresh()
      notify(`已为所选车型新建整车涂装「${created.name}」`)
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
    (next: Layer[], recordUndo = true) => {
      if (!isSectionLoadedRef(activeSection)) return
      if (interactiveRafRef.current) {
        cancelAnimationFrame(interactiveRafRef.current)
        interactiveRafRef.current = 0
      }
      pendingInteractiveRef.current = null
      if (recordUndo) {
        const stack = undoRef.current[activeSection] || []
        if (gestureBaseRef.current?.section === activeSection) {
          stack.push(gestureBaseRef.current.layers)
          gestureBaseRef.current = null
          bakerRef.current?.endInteractiveDrag(activeSection)
        } else {
          stack.push(structuredClone(layersBySectionRef.current[activeSection] || []))
        }
        if (stack.length > 40) stack.shift()
        undoRef.current[activeSection] = stack
        redoRef.current[activeSection] = []
        syncHistoryCounts(activeSection)
      }
      layersBySectionRef.current = { ...layersBySectionRef.current, [activeSection]: next }
      setLayersBySection((prev) => ({ ...prev, [activeSection]: next }))
      setPaletteEpoch((v) => v + 1)
      markSectionDirty(activeSection)
      if (bakerRef.current) {
        void bakerRef.current
          .bakeSection(activeSection, next)
          .then(() => {
            showroomRef.current?.refresh()
            setBakeVersion((v) => v + 1)
          })
          .catch(() => {})
      }
    },
    [activeSection, isSectionLoadedRef, markSectionDirty, syncHistoryCounts],
  )

  const finishInteractiveGesture = useCallback(() => {
    const pending = pendingInteractiveRef.current
    if (interactiveRafRef.current) {
      cancelAnimationFrame(interactiveRafRef.current)
      interactiveRafRef.current = 0
    }
    pendingInteractiveRef.current = null
    if (!isSectionLoadedRef(activeSection)) {
      gestureBaseRef.current = null
      return
    }
    const finalLayers =
      pending?.section === activeSection ? pending.layers : layersBySectionRef.current[activeSection] || []
    if (gestureBaseRef.current?.section === activeSection) {
      commitSectionLayers(finalLayers, true)
    } else {
      bakerRef.current?.endInteractiveDrag(activeSection)
      showroomRef.current?.refresh()
    }
  }, [activeSection, commitSectionLayers, isSectionLoadedRef])
  finishInteractiveGestureRef.current = finishInteractiveGesture

  const handleUndo = useCallback(() => {
    if (!guardSectionWritable(activeSection)) return
    const stack = undoRef.current[activeSection]
    if (!stack?.length) return
    const prevLayers = stack.pop()!
    const redo = redoRef.current[activeSection] || []
    redo.push(structuredClone(currentLayers))
    redoRef.current[activeSection] = redo
    syncHistoryCounts(activeSection)
    commitSectionLayers(prevLayers, false)
  }, [activeSection, currentLayers, commitSectionLayers, guardSectionWritable, syncHistoryCounts])

  const handleRedo = useCallback(() => {
    if (!guardSectionWritable(activeSection)) return
    const stack = redoRef.current[activeSection]
    if (!stack?.length) return
    const nextLayers = stack.pop()!
    const undo = undoRef.current[activeSection] || []
    undo.push(structuredClone(currentLayers))
    undoRef.current[activeSection] = undo
    syncHistoryCounts(activeSection)
    commitSectionLayers(nextLayers, false)
  }, [activeSection, currentLayers, commitSectionLayers, guardSectionWritable, syncHistoryCounts])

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
  const handleSelectTree = useCallback((primary: Path | null, multi: Path[]) => {
    setSelectedPath(primary)
    setSelectedPaths(multi)
  }, [])

  const handleGroupPaths = useCallback(
    (paths: Path[]) => {
      if (!guardSectionWritable(activeSection)) return
      const res = groupSiblingPaths(currentLayers, paths)
      if (!res) {
        notify('请选中同一层级下的图层再编组')
        return
      }
      commitSectionLayers(res.next, true)
      setSelectedPath(res.groupPath)
      setSelectedPaths([res.groupPath])
      notify(`已编为图层组（含 ${paths.length} 项），可双击组名重命名`)
    },
    [activeSection, commitSectionLayers, currentLayers, guardSectionWritable, notify],
  )

  const handleUngroupPath = useCallback(
    (path: Path) => {
      if (!guardSectionWritable(activeSection)) return
      const res = ungroupAtPath(currentLayers, path)
      if (!res) return
      commitSectionLayers(res.next, true)
      setSelectedPath(res.childPaths[res.childPaths.length - 1] || null)
      setSelectedPaths(res.childPaths)
      notify(`已解散图层组并无损保留 ${res.childPaths.length} 项坐标`)
    },
    [activeSection, commitSectionLayers, currentLayers, guardSectionWritable, notify],
  )

  const handleRenamePath = useCallback(
    (path: Path, name: string) => {
      if (!guardSectionWritable(activeSection)) return
      const safeName = name.trim().slice(0, 80)
      if (!safeName) return
      const next = updateLayerAtPath(currentLayers, path, (l) => ({ ...l, name: safeName }))
      commitSectionLayers(next, true)
    },
    [activeSection, commitSectionLayers, currentLayers, guardSectionWritable],
  )

  const handleToggleHiddenPath = useCallback(
    (path: Path) => {
      if (!guardSectionWritable(activeSection)) return
      const next = updateLayerAtPath(currentLayers, path, (l) => ({ ...l, hidden: !l.hidden }))
      commitSectionLayers(next, true)
    },
    [activeSection, commitSectionLayers, currentLayers, guardSectionWritable],
  )

  const handleDeletePaths = useCallback(
    (paths: Path[]) => {
      if (!paths.length || !guardSectionWritable(activeSection)) return
      const next = removeLayerPaths(currentLayers, paths)
      commitSectionLayers(next, true)
      setSelectedPath(null)
      setSelectedPaths([])
    },
    [activeSection, commitSectionLayers, currentLayers, guardSectionWritable],
  )

  const handleNudgePath = useCallback(
    (path: Path, dir: 'up' | 'down') => {
      if (!guardSectionWritable(activeSection)) return
      const res = nudgeLayerPath(currentLayers, path, dir)
      if (!res) return
      commitSectionLayers(res.next, true)
      setSelectedPath(res.nextPath)
      setSelectedPaths([res.nextPath])
    },
    [activeSection, commitSectionLayers, currentLayers, guardSectionWritable],
  )

  const handleRelocatePaths = useCallback(
    (sources: Path[], target: Path | null, mode: DropMode) => {
      if (!sources.length || !guardSectionWritable(activeSection)) return
      const next = structuredClone(currentLayers)
      const moved = relocateLayers(next, sources, target, mode)
      if (!moved.length) return
      commitSectionLayers(next, true)
      setSelectedPath(moved[0])
      setSelectedPaths(moved)
    },
    [activeSection, commitSectionLayers, currentLayers, guardSectionWritable],
  )

  const handleMoveLayerEdge = useCallback(
    (path: Path, edge: 'top' | 'bottom') => {
      if (!guardSectionWritable(activeSection)) return
      const res = moveLayerToEdge(currentLayers, path, edge)
      if (!res) return
      commitSectionLayers(res.next, true)
      setSelectedPath(res.nextPath)
      setSelectedPaths([res.nextPath])
      notify(edge === 'top' ? '已移至同级最顶层' : '已移至同级最底层')
    },
    [activeSection, commitSectionLayers, currentLayers, guardSectionWritable, notify],
  )

  const handleDuplicatePaths = useCallback(
    (paths: Path[]) => {
      if (!paths.length || !guardSectionWritable(activeSection)) return
      const addCount = paths.reduce((sum, p) => {
        const node = lookup(currentLayers, p)
        return sum + (node ? countLayers([node]) : 0)
      }, 0)
      const cap = effectiveLimitOf(activeSection)
      if (countLayers(currentLayers) + addCount > cap) {
        notify(`复制后将超出当前面 ${cap} 层上限`)
        return
      }
      const res = duplicateLayerPaths(currentLayers, paths)
      if (!res) return
      for (const dupPath of res.duplicatedPaths) {
        const origSiblingPath = [...dupPath.slice(0, -1), dupPath[dupPath.length - 1] - 1]
        const origNode = lookup(res.next, origSiblingPath)
        const dupNode = lookup(res.next, dupPath)
        if (origNode?.type === 'group' && dupNode?.type === 'group') {
          cloneGroupSpriteCache(origNode.children, dupNode.children)
        }
      }
      commitSectionLayers(res.next, true)
      const last = res.duplicatedPaths[res.duplicatedPaths.length - 1] || null
      setSelectedPath(last)
      setSelectedPaths(res.duplicatedPaths)
      notify(`已复制 ${res.duplicatedPaths.length} 项副本（原位叠加，可直接平移或换色）`)
    },
    [activeSection, commitSectionLayers, currentLayers, effectiveLimitOf, guardSectionWritable, notify],
  )

  const handleSmartRecolorSelection = useCallback(() => {
    if (!guardSectionWritable(activeSection)) return
    if (!semanticPalette) {
      notify('请先通过「识图提色」或「抠图配色」准备色卡')
      return
    }
    const targets = selectedPaths.length ? selectedPaths : selectedPath ? [selectedPath] : []
    if (!targets.length) {
      notify('请先在左侧选中要重绘的图层或图层组')
      return
    }
    let next = currentLayers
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
  }, [activeSection, commitSectionLayers, currentLayers, guardSectionWritable, notify, selectedPath, selectedPaths, semanticPalette])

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
        const anyVisible = targets.some((p) => !lookup(currentLayers, p)?.hidden)
        let next = currentLayers
        for (const p of targets) {
          next = updateLayerAtPath(next, p, (l) => ({ ...l, hidden: anyVisible }))
        }
        commitSectionLayers(next, true)
      }
    }

    const onKey = (e: KeyboardEvent) => {
      const targetEl = e.target as HTMLElement | null
      const tag = targetEl?.tagName
      const noModal = !writeOpen && !insertOpen && !newCarModalOpen && !reloadConflict

      if (e.key === 'Escape') {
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
        if (helpOpen) {
          setHelpOpen(false)
          return
        }
        if (
          tag !== 'INPUT' &&
          tag !== 'TEXTAREA' &&
          tag !== 'SELECT' &&
          !targetEl?.isContentEditable &&
          !targetEl?.closest('[role="combobox"],[role="listbox"],[role="menu"]') &&
          noModal &&
          (selectedPath || selectedPaths.length > 0)
        ) {
          e.preventDefault()
          keyboardNudgeActiveRef.current = false
          finishInteractiveGesture()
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
      if (e.code === 'Space' && viewMode !== '3d' && studioMode === 'decal' && noModal && !onInteractiveControl) {
        if (!flatSpaceHeldRef.current) {
          flatSpaceHeldRef.current = true
          setFlatSpaceHeld(true)
        }
        e.preventDefault()
        return
      }

      const key = e.key.toLowerCase()
      if ((e.ctrlKey || e.metaKey) && key === 'z' && !e.shiftKey && noModal) {
        e.preventDefault()
        handleUndo()
      } else if ((e.ctrlKey || e.metaKey) && (key === 'y' || (e.shiftKey && key === 'z')) && noModal) {
        e.preventDefault()
        handleRedo()
      } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && key === 'c' && studioMode === 'decal' && noModal) {
        const targets = pruneTopPaths(selectedPaths.length ? selectedPaths : selectedPath ? [selectedPath] : []).sort(
          comparePathsAsc,
        )
        if (targets.length) {
          e.preventDefault()
          const copied = targets
            .map((p) => lookup(currentLayers, p))
            .filter((n): n is Layer => Boolean(n))
            .map((n) => structuredClone(n))
          if (copied.length) {
            clipboardRef.current = copied
            notify(`已复制 ${copied.length} 项图层到剪贴板`)
          }
        }
      } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && key === 'v' && studioMode === 'decal' && noModal) {
        if (clipboardRef.current.length) {
          e.preventDefault()
          if (!guardSectionWritable(activeSection)) return
          const addCount = clipboardRef.current.reduce((sum, n) => sum + countLayers([n]), 0)
          const cap = effectiveLimitOf(activeSection)
          if (countLayers(currentLayers) + addCount > cap) {
            notify(`粘贴后将超出当前面 ${cap} 层上限`)
            return
          }
          let next = currentLayers
          let cursor = selectedPath && selectedPath.length > 1 ? [selectedPath[0]] : selectedPath
          const pastedPaths: Path[] = []
          for (const raw of clipboardRef.current) {
            const copy = structuredClone(raw)
            const res = insertNodeAboveSelection(next, cursor, copy)
            next = res.next
            cursor = res.insertedPath
            pastedPaths.push(res.insertedPath)
          }
          commitSectionLayers(next, true)
          const last = pastedPaths[pastedPaths.length - 1] || null
          setSelectedPath(last)
          setSelectedPaths(pastedPaths)
          notify(`已粘贴 ${pastedPaths.length} 项到当前面`)
        }
      } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && key === 'a' && studioMode === 'decal' && noModal) {
        if (currentLayers.length > 0) {
          e.preventDefault()
          const allPaths: Path[] = currentLayers.map((_, i) => [i])
          setSelectedPath(allPaths[allPaths.length - 1])
          setSelectedPaths(allPaths)
        }
      } else if ((e.ctrlKey || e.metaKey) && key === 'd' && studioMode === 'decal' && noModal) {
        const targets = selectedPaths.length ? selectedPaths : selectedPath ? [selectedPath] : []
        if (targets.length) {
          e.preventDefault()
          handleDuplicatePaths(targets)
        }
      } else if ((e.ctrlKey || e.metaKey) && key === 'g' && studioMode === 'decal' && noModal) {
        e.preventDefault()
        if (e.shiftKey) {
          if (selectedPath && lookup(currentLayers, selectedPath)?.type === 'group') {
            handleUngroupPath(selectedPath)
          }
        } else {
          const targets = selectedPaths.length ? selectedPaths : selectedPath ? [selectedPath] : []
          if (targets.length) handleGroupPaths(targets)
        }
      } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && key === 'h' && studioMode === 'decal' && noModal) {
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
        noModal &&
        selectedPath
      ) {
        e.preventDefault()
        handleMoveLayerEdge(selectedPath, e.key === ']' || e.code === 'BracketRight' ? 'top' : 'bottom')
      } else if ((e.ctrlKey || e.metaKey) && (e.code === 'Backslash' || e.key === '\\') && noModal) {
        e.preventDefault()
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
          noModal &&
          !helpOpen &&
          !layerCtxMenu &&
          !surfaceCtxMenu &&
          !vehMenuOpen &&
          !brushWheelAnchor &&
          !batchWheelAnchor &&
          !textWheelAnchor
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
          noModal &&
          !targetEl?.closest('button,a,summary,[role=dialog],[role=menu]')
        ) {
          if (currentLayers.length > 0) {
            e.preventDefault()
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
          noModal &&
          (isArrow || (!e.altKey && (key === 'q' || key === 'e' || isScaleMinusEvent(e) || isScalePlusEvent(e))))
        ) {
          if (!guardSectionWritable(activeSection, true)) return
          if (selectedPaths.length > 1) {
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
          const liveLayers =
            pendingInteractiveRef.current?.section === activeSection
              ? pendingInteractiveRef.current.layers
              : layersBySectionRef.current[activeSection] || []
          const liveNode = selectedPath ? lookup(liveLayers, selectedPath) : null
          if (liveNode) {
            if (isArrow) {
              e.preventDefault()
              const step = e.shiftKey ? 10 : e.altKey ? 0.2 : 1
              keyboardNudgeActiveRef.current = true
              if (e.key === 'ArrowLeft') {
                updateSelectedLayerRef.current({ x: Number(((liveNode.x ?? 0) - step).toFixed(1)) }, true)
              } else if (e.key === 'ArrowRight') {
                updateSelectedLayerRef.current({ x: Number(((liveNode.x ?? 0) + step).toFixed(1)) }, true)
              } else if (e.key === 'ArrowUp') {
                updateSelectedLayerRef.current({ y: Number(((liveNode.y ?? 0) + step).toFixed(1)) }, true)
              } else {
                updateSelectedLayerRef.current({ y: Number(((liveNode.y ?? 0) - step).toFixed(1)) }, true)
              }
              return
            }
            if (key === 'q' || key === 'e') {
              e.preventDefault()
              const delta = (e.shiftKey ? 15 : 1) * (key === 'q' ? -1 : 1)
              const nextRot = ((((liveNode.rot ?? 0) + delta + 180) % 360) + 360) % 360 - 180
              keyboardNudgeActiveRef.current = true
              updateSelectedLayerRef.current({ rot: Number(nextRot.toFixed(1)) }, true)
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
          noModal &&
          selectedPath
        ) {
          e.preventDefault()
          handleNudgePath(selectedPath, e.key === ']' || e.code === 'BracketRight' ? 'up' : 'down')
        } else if (e.shiftKey && (key === 'h' || key === 'v') && studioMode === 'decal' && noModal) {
          const targets = selectedPaths.length ? selectedPaths : selectedPath ? [selectedPath] : []
          if (targets.length) {
            e.preventDefault()
            if (!guardSectionWritable(activeSection)) return
            let next = currentLayers
            for (const p of targets) {
              next = updateLayerAtPath(next, p, (l) =>
                key === 'h' ? { ...l, sx: -(l.sx ?? 1) } : { ...l, sy: -(l.sy ?? 1) },
              )
            }
            commitSectionLayers(next, true)
          }
        } else if ((key === 'delete' || key === 'backspace') && studioMode === 'decal' && noModal) {
          const targets = selectedPaths.length ? selectedPaths : selectedPath ? [selectedPath] : []
          if (targets.length) {
            e.preventDefault()
            handleDeletePaths(targets)
          }
        } else if (!e.shiftKey && key === 'h' && studioMode === 'decal' && noModal) {
          const targets = selectedPaths.length ? selectedPaths : selectedPath ? [selectedPath] : []
          if (targets.length) {
            e.preventDefault()
            if (!guardSectionWritable(activeSection)) return
            toggleHiddenTargets(targets)
          }
        } else if (key === 'f' && noModal) {
          e.preventDefault()
          showroomRef.current?.focusCamera(activeSection)
        } else if (noModal && !e.shiftKey && key === 'v' && studioMode === 'decal') setTool('select')
        else if (noModal && !e.shiftKey && key === 's' && studioMode === 'decal') setTool('draw')
        else if (noModal && !e.shiftKey && key === 'm' && studioMode === 'decal') setTool('mask')
        else if (noModal && key === '0') showroomRef.current?.focusCamera('hero')
        else if (noModal && key === 'g' && selectedKey) {
          setFlashPathKey(selectedKey)
          setSelectionFlashSeq((n) => n + 1)
          window.setTimeout(() => setFlashPathKey(null), 550)
        } else if (noModal && (key === '?' || (e.shiftKey && key === '/'))) {
          setHelpOpen((v) => !v)
        } else if (noModal && !e.shiftKey && studioMode === 'decal' && /^[1-9]$/.test(key)) {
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
    commitSectionLayers,
    currentLayers,
    effectiveLimitOf,
    finishInteractiveGesture,
    guardSectionWritable,
    handleDeletePaths,
    handleDuplicatePaths,
    handleGroupPaths,
    handleMoveLayerEdge,
    handleNudgePath,
    handleRedo,
    handleToggleHiddenPath,
    handleUndo,
    handleUngroupPath,
    helpOpen,
    insertOpen,
    layerCtxMenu,
    newCarModalOpen,
    notify,
    pinnedHotbarIds,
    reloadConflict,
    selectedKey,
    selectedLayer,
    selectedPath,
    selectedPaths,
    studioMode,
    surfaceCtxMenu,
    textWheelAnchor,
    vehMenuOpen,
    viewMode,
    writeOpen,
  ])

  // Save dirty sections + paint metadata + live 3D showroom snapshot to backend
  // P0-02/P0-04/P1-01: validates loaded sections, advances revision immediately per step, clears only unchanged edit sequences
  const handleSaveAll = useCallback(async (): Promise<LiveryDocument | null> => {
    const startDoc = docRef.current
    if (!startDoc) return null
    if (savingRef.current && inFlightSavePromiseRef.current) {
      return inFlightSavePromiseRef.current
    }
    finishInteractiveGestureRef.current()

    const run = (async (): Promise<LiveryDocument | null> => {
      savingRef.current = true
      setSaving(true)
      setBusy(true)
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

        for (const sec of sectionsToSave) {
          if (docRef.current?.id !== targetDocId) return null
          const snapSeq = sectionEditSeqRef.current[sec] ?? 0
          const layersSnapshot = layersBySectionRef.current[sec]
          if (layersSnapshot === undefined) {
            throw new Error(`${SECTION_LABELS[sec]}图层数据缺失，已中止保存`)
          }
          const sectionAlreadyOver3000 = Boolean(
            caps?.ultra_layers?.supported &&
              ((current.sections?.[sec]?.layer_count ?? 0) > 3000 ||
                Object.values(current.sections || {}).some((s) => (s?.layer_count ?? 0) > 3000)),
          )
          const secWrite = await saveLiverySection(
            current.id,
            sec,
            current.revision,
            layersSnapshot,
            ultraMode || sectionAlreadyOver3000,
          )
          if (docRef.current?.id !== targetDocId) return null
          // P1-01: 每一步成功后立刻把最新 revision 写回 docRef 与 state，避免后续失败重试携带旧版本 409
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

        if (paintDirtySnap || nameChanged || snap) {
          const patched = await patchLiveryDocumentMeta(current.id, {
            revision: current.revision,
            ...(nameChanged ? { name: trimmedNameSnap } : {}),
            ...(paintDirtySnap ? { paint: paintSnap } : {}),
            ...(snap ? { thumbnail_base64: snap } : {}),
          })
          if (docRef.current?.id !== targetDocId) return null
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

        const stillDirty = computeDirtyFromRefs()
        isDirtyRef.current = stillDirty
        ;(window as Data).__FORMLOOM_LIVERY3D_DIRTY__ = stillDirty

        if (!stillDirty) {
          clearEphemeralLiveryDraft(current.id)
          setEphemeralTick((t) => t + 1)
        }
        dispatchLiveryLibraryRefresh()

        if (stillDirty || hadConcurrentEdit) {
          notify('已提交先前内容，保存期间的新改动仍待保存')
          return null
        }
        notify('整车涂装草稿已保存')
        return current
      } catch (err) {
        const stillDirty = computeDirtyFromRefs()
        isDirtyRef.current = stillDirty
        ;(window as Data).__FORMLOOM_LIVERY3D_DIRTY__ = stillDirty
        notify(err instanceof Error ? err.message : '保存失败')
        return null
      } finally {
        savingRef.current = false
        inFlightSavePromiseRef.current = null
        setSaving(false)
        setBusy(false)
      }
    })()

    inFlightSavePromiseRef.current = run
    return run
  }, [caps?.ultra_layers?.supported, computeDirtyFromRefs, notify, ultraMode])

  saveAllRef.current = handleSaveAll

  // P0-03: 全局退出/模块隐藏保护生命周期与快捷键监听彻底解耦；仅在真正卸载时注销句柄
  useEffect(() => {
    const w = window as Data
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
      w.__FORMLOOM_LIVERY3D_DIRTY__ = false
      w.__FORMLOOM_LIVERY3D_SAVE__ = undefined
    }
  }, [computeDirtyFromRefs])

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
      recordRecentShape(shapeId)
      const cap = effectiveLimitOf(activeSection)
      if (countLayers(currentLayers) >= cap) {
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
        z: currentLayers.length,
      }
      const anchor = selectedPath && selectedPath.length > 1 ? [selectedPath[0]] : selectedPath
      const { next, insertedPath } = insertNodeAboveSelection(currentLayers, anchor, newNode)
      commitSectionLayers(next, true)
      setSelectedPath(insertedPath)
      setSelectedPaths([insertedPath])
      setStudioMode('decal')
    },
    [
      activeSection,
      brushColor,
      commitSectionLayers,
      currentLayers,
      effectiveLimitOf,
      guardSectionWritable,
      notify,
      recordRecentShape,
      selectedPath,
      semanticPalette,
      ultraMode,
    ],
  )

  const applyBatchToSelectedPaths = useCallback(
    (updater: (node: Layer) => Layer, interactive = false) => {
      if (!guardSectionWritable(activeSection, interactive)) return
      const targets = pruneTopPaths(
        selectedPathsRef.current.length ? selectedPathsRef.current : selectedPathRef.current ? [selectedPathRef.current] : [],
      )
      if (!targets.length) return
      const baseLayers =
        pendingInteractiveRef.current?.section === activeSection
          ? pendingInteractiveRef.current.layers
          : layersBySectionRef.current[activeSection] || []
      let next = baseLayers
      for (const p of targets) {
        next = updateLayerAtPath(next, p, updater)
      }
      if (interactive && bakerRef.current) {
        if (!gestureBaseRef.current || gestureBaseRef.current.section !== activeSection) {
          gestureBaseRef.current = {
            section: activeSection,
            layers: structuredClone(layersBySectionRef.current[activeSection] || []),
          }
        }
        pendingInteractiveRef.current = {
          section: activeSection,
          layers: next,
          movingPaths: targets,
        }
        if (!interactiveRafRef.current) {
          interactiveRafRef.current = requestAnimationFrame(flushInteractiveFrame)
        }
      } else {
        commitSectionLayers(next, true)
      }
    },
    [activeSection, commitSectionLayers, flushInteractiveFrame, guardSectionWritable],
  )
  applyBatchToSelectedPathsRef.current = applyBatchToSelectedPaths

  // FH6 Native Font 1-Click Text Group Generator (baseline-aligned to NATIVE_FONTS.metrics)
  const textAnalysis = useMemo(() => {
    const codes = NATIVE_FONTS.families[textFontFamily] || NATIVE_FONTS.families.Arial || {}
    const missing: string[] = []
    let validCount = 0
    for (const ch of textInput) {
      if (/\s/.test(ch)) continue
      const word = codes[ch] ?? codes[ch.toUpperCase()] ?? codes[ch.toLowerCase()]
      if (typeof word === 'number') {
        validCount++
      } else if (!missing.includes(ch)) {
        missing.push(ch)
      }
    }
    return { validCount, missing }
  }, [textInput, textFontFamily])

  const handleGenerateNativeText = () => {
    if (!guardSectionWritable(activeSection)) return
    const trimmed = textInput.trim()
    if (!trimmed) {
      notify('请先输入要生成的文字（字母或数字）')
      return
    }
    const codes = NATIVE_FONTS.families[textFontFamily] || NATIVE_FONTS.families.Arial || {}
    const hWord = codes['H'] ?? codes['A'] ?? Object.values(codes)[0]
    const capHeight = (hWord != null ? NATIVE_FONTS.metrics[String(hWord)]?.[1] : undefined) ?? 130
    const gap = capHeight * textTracking
    let cursor = 0
    let minX = Infinity
    let maxX = -Infinity
    let top = -Infinity
    let bottom = Infinity
    const rgb = hexToRgbArray(textColor)
    const rawGlyphs: Array<{ word: number; ch: string; rawX: number }> = []

    for (const ch of trimmed) {
      if (/\s/.test(ch)) {
        cursor += capHeight * 0.48
        continue
      }
      const word = codes[ch] ?? codes[ch.toUpperCase()] ?? codes[ch.toLowerCase()]
      if (typeof word !== 'number') continue
      const metrics = NATIVE_FONTS.metrics[String(word)]
      const w = metrics ? metrics[0] : 100
      const h = metrics ? metrics[1] : 130
      const ox = metrics ? metrics[2] : -w / 2
      const oy = metrics ? metrics[3] : -h / 2
      const rawX = cursor - ox
      rawGlyphs.push({ word, ch, rawX })
      minX = Math.min(minX, rawX + ox)
      maxX = Math.max(maxX, rawX + ox + w)
      top = Math.max(top, -oy)
      bottom = Math.min(bottom, -oy - h)
      cursor += w + gap
    }

    if (!rawGlyphs.length) {
      notify('当前字体不支持所输入的字符，请使用英文字母或数字')
      return
    }
    const cap = effectiveLimitOf(activeSection)
    if (countLayers(currentLayers) + rawGlyphs.length > cap) {
      notify(`生成 ${rawGlyphs.length} 个字符后将超出当前面 ${cap} 层上限`)
      return
    }

    const centerX = (minX + maxX) / 2
    const centerY = -(top + bottom) / 2
    const children: Layer[] = rawGlyphs.map((g, z) => ({
      type: g.word,
      name: g.ch,
      x: Number((g.rawX - centerX).toFixed(2)),
      y: Number(centerY.toFixed(2)),
      sx: 1,
      sy: 1,
      rot: 0,
      skew: 0,
      color: [...rgb],
      alpha: 255,
      is_mask: false,
      z,
    }))
    const textGroup: Layer = {
      type: 'group',
      name: `文字 · ${trimmed}`.slice(0, 80),
      x: 0,
      y: 0,
      sx: Number(textScale.toFixed(3)),
      sy: Number(textScale.toFixed(3)),
      rot: 0,
      skew: 0,
      color: [...rgb],
      alpha: 255,
      is_mask: false,
      z: currentLayers.length,
      children,
    }
    const anchor = selectedPath && selectedPath.length > 1 ? [selectedPath[0]] : selectedPath
    const { next, insertedPath } = insertNodeAboveSelection(currentLayers, anchor, textGroup)
    commitSectionLayers(next, true)
    setSelectedPath(insertedPath)
    setSelectedPaths([insertedPath])
    setStudioMode('decal')
    setDecalRightTab('props')
    notify(`已生成原生文字组「${trimmed}」（${rawGlyphs.length} 字 · ${textFontFamily}）`)
  }

  const updateSelectedLayer = useCallback(
    (patch: Partial<Layer>, interactive = false) => {
      if (!guardSectionWritable(activeSection, interactive)) return
      const targetPath = selectedPathRef.current
      if (!targetPath) return
      const baseLayers =
        pendingInteractiveRef.current?.section === activeSection
          ? pendingInteractiveRef.current.layers
          : layersBySectionRef.current[activeSection] || []
      const next = updateLayerAtPath(baseLayers, targetPath, (l) => ({ ...l, ...patch }))
      if (interactive && bakerRef.current) {
        if (!gestureBaseRef.current || gestureBaseRef.current.section !== activeSection) {
          gestureBaseRef.current = {
            section: activeSection,
            layers: structuredClone(layersBySectionRef.current[activeSection] || []),
          }
        }
        pendingInteractiveRef.current = {
          section: activeSection,
          layers: next,
          movingPaths: [targetPath],
        }
        if (!interactiveRafRef.current) {
          interactiveRafRef.current = requestAnimationFrame(flushInteractiveFrame)
        }
      } else {
        commitSectionLayers(next, true)
      }
    },
    [activeSection, commitSectionLayers, flushInteractiveFrame, guardSectionWritable],
  )
  updateSelectedLayerRef.current = updateSelectedLayer

  // Mirror Left <-> Right or Glass_Left <-> Glass_Right
  const handleMirror = async () => {
    const target = MIRROR_PAIRS[activeSection]
    if (!doc || !target) return
    if (!guardSectionWritable(activeSection)) return
    const targetDocId = doc.id
    const sourceSection = activeSection
    const capturedLoadSeq = loadSeqRef.current
    const saved = await handleSaveAll()
    if (!saved || docRef.current?.id !== targetDocId || loadSeqRef.current !== capturedLoadSeq) return
    setBusy(true)
    try {
      const topSel = pruneTopPaths(selectedPaths.length ? selectedPaths : selectedPath ? [selectedPath] : [])
      const res = await mirrorLiverySection(saved.id, {
        revision: saved.revision,
        from_section: sourceSection,
        to_section: target,
        mode: 'replace',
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
      notify(
        keepMirrorOrientation
          ? `已镜像到 ${SECTION_LABELS[target]}（保持文字/子组正向）`
          : `已镜像到 ${SECTION_LABELS[target]}`,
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
    const saved = await handleSaveAll()
    if (!saved) return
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
      let raw: Uint8Array | null = null
      if (typeof res?.zip_base64 === 'string' && res.zip_base64.length > 0) {
        raw = decodeBase64ToBytes(res.zip_base64)
      } else if (typeof res?.download_url === 'string' && res.download_url.length > 0) {
        raw = await bytes(res.download_url)
      }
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
      notify(err instanceof Error ? err.message : '存为贴图组失败')
    } finally {
      setBusy(false)
    }
  }

  // Send active section (or selected group/layers) straight into 贴图编辑器 (06) for deep 2D precision work!
  const handleSendTo2DEditor = async () => {
    if (!pageAvailable('06', settings)) {
      notify('请先在设置中启用「贴图编辑器」模块')
      return
    }
    if (!guardSectionWritable(activeSection)) return
    const saved = await handleSaveAll()
    if (!saved) return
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

  // Open write-to-game modal and auto-capture 670x376 45° showroom cover + check FH6 running status!
  const handleOpenWriteModal = async () => {
    if (!doc) return
    const thumb = showroomRef.current?.captureThumb() || ''
    setWriteThumbPreview(thumb)
    setWriteName((docName.trim() || doc.name).slice(0, 32))
    setWriteMode(doc.source_livery_slot ? 'overwrite_source' : 'create_new')
    setUltraWriteConfirmed(false)
    setWriteGameStatus({
      access: 'unknown',
      running: null,
      canWrite: null,
      detail: '正在核实游戏运行与存档可写状态…',
    })
    const statusSeq = ++writeStatusSeqRef.current
    setWriteOpen(true)
    try {
      const [accRes, statusRes] = await Promise.all([
        fetchLiveryAccounts().catch(() => ({ accounts: [], active: '' })),
        fetchLiveryGameStatus().catch(() => null),
      ])
      if (statusSeq !== writeStatusSeqRef.current) return
      setWriteAccounts(accRes.accounts || [])
      setWriteAccount(doc.source_account || accRes.active || accRes.accounts?.[0]?.key || '')
      setWriteGameStatus(resolveLiveryGameWriteStatus(statusRes))
    } catch {
      if (statusSeq !== writeStatusSeqRef.current) return
      setWriteAccounts([])
      setWriteGameStatus({
        access: 'unknown',
        running: null,
        canWrite: null,
        detail: '无法核实游戏运行与存档可写状态，已暂停写入游戏存档。',
      })
    }
  }

  const handleConfirmWriteToGame = async () => {
    if (!writeAccount) {
      notify('未检测到可用的游戏存档账号')
      return
    }
    if (writeGameStatus.access !== 'writable') {
      notify(writeGameStatus.detail || '当前无法确认游戏存档安全可写，已暂停写入')
      return
    }
    if (overNativeSections.length > 0 && !ultraMode) {
      notify('检测到超限分区，请先在「设置 → 实验室与诊断」开启 MAX | 30K，或改用导出单面贴图包')
      return
    }
    const saved = await handleSaveAll()
    if (!saved) return
    setBusy(true)
    try {
      const res = await writeDocumentToGame(writeAccount, {
        document_id: saved.id,
        revision: saved.revision,
        mode: writeMode,
        name: (writeName.trim() || saved.name).slice(0, 32),
        screenshot_base64: writeThumbPreview || undefined,
        allow_ultra_layers: ultraMode,
      })
      setDoc((prev) => {
        const next =
          prev && prev.id === saved.id
            ? {
                ...prev,
                revision: Number(res?.revision ?? saved.revision + 1),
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
      setWriteOpen(false)
      dispatchLiveryLibraryRefresh()
      notify(writeMode === 'overwrite_source' ? '已安全写回覆盖原游戏涂装槽位！' : '已作为全新整车涂装写入 FH6 游戏存档！')
    } catch (err) {
      notify(err instanceof Error ? err.message : '写入游戏存档失败')
    } finally {
      setBusy(false)
    }
  }

  // Update a core paint zone slot (and keep matching decoded C_livery advanced_groups in sync)
  const updateZoneSlot = (zone: CorePaintZone, patch: Partial<PaintSlot>) => {
    applyPaintUpdate((prev) => {
      const cur = prev[zone] || prev.body
      const nextSlot: PaintSlot = { ...cur, ...patch }
      return {
        ...prev,
        [zone]: nextSlot,
        advanced_groups: syncZoneAdvancedGroups(prev.advanced_groups, zone, nextSlot),
      }
    })
  }

  // Update a single decoded C_livery advanced_group hash directly (e.g., rim lip vs spokes)
  const updateAdvancedGroupHash = (hash: string, patch: Partial<PaintSlot>) => {
    applyPaintUpdate((prev) => {
      const cur = prev.advanced_groups?.[hash] || { ...prev.body, mode: 'custom' as const }
      return {
        ...prev,
        advanced_groups: {
          ...(prev.advanced_groups || {}),
          [hash]: { ...cur, ...patch, mode: 'custom' },
        },
      }
    })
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
      updateAdvancedGroupHash(activeAdvHash, { ...def.body, mode: 'stock' })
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
    if (!selectedPath || !selectedLayer || selectedLayer.type === 'group') {
      notify('请先选中一个普通图层，再 Shift+点击 或右键替换形状')
      return
    }
    recordRecentShape(id)
    setActiveShapeId(id)
    const zh = getShapeZhName(id)
    updateSelectedLayer({ type: id, name: zh }, false)
    notify(`已替换为形状「${zh}」`)
  }

  // Handle clicking on 3D car surface (select/position vs draw/mask stamp on 3D car curves!)
  const activeGizmoBox = useMemo<GizmoLayerBox | null>(() => {
    if (studioMode !== 'decal' || tool !== 'select' || !selectedLayer || selectedLayer.hidden) return null
    let halfW = 64
    let halfH = 64
    if (selectedLayer.type === 'group' && Array.isArray(selectedLayer.children) && selectedLayer.children.length) {
      let maxAbsX = 48
      let maxAbsY = 48
      const kids = selectedLayer.children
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
    if (selectedPath && selectedPath.length > 1) {
      const worldPose = parentMatrix(currentLayers, selectedPath).multiply(localMatrix(selectedLayer))
      const decomposed = decomposeWorldPose(worldPose, selectedLayer)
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
      x: Number(selectedLayer.x) || 0,
      y: Number(selectedLayer.y) || 0,
      sx: Number(selectedLayer.sx ?? 1) || 1,
      sy: Number(selectedLayer.sy ?? 1) || 1,
      rot: Number(selectedLayer.rot) || 0,
      halfW,
      halfH,
    }
  }, [studioMode, tool, selectedLayer, selectedPath, currentLayers])

  const handleGizmoPatch = useCallback(
    (patch: GizmoPatch) => {
      const targetPath = selectedPathRef.current
      if (targetPath && targetPath.length > 1) {
        const liveLayers =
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
            updateSelectedLayer(localPatch, true)
            return
          }
        }
      }
      updateSelectedLayer(patch, true)
    },
    [activeSection, updateSelectedLayer],
  )

  const handleGizmoAltClone = useCallback(() => {
    if (!guardSectionWritable(activeSection)) return
    const activePath = selectedPathRef.current
    if (!activePath) return
    const curLayers =
      pendingInteractiveRef.current?.section === activeSection
        ? pendingInteractiveRef.current.layers
        : layersBySectionRef.current[activeSection] || EMPTY_LAYERS
    const node = lookup(curLayers, activePath)
    if (!node) return
    const cap = effectiveLimitOf(activeSection)
    if (countLayers(curLayers) + countLayers([node]) > cap) {
      notify(`复制后将超出当前面 ${cap} 层上限`)
      return
    }
    const res = duplicateLayerPaths(curLayers, [activePath])
    if (!res || !res.duplicatedPaths.length) return
    const clonePath = res.duplicatedPaths[res.duplicatedPaths.length - 1]
    const clonedNode = lookup(res.next, clonePath)
    if (node.type === 'group' && clonedNode?.type === 'group') {
      cloneGroupSpriteCache(node.children, clonedNode.children)
    }
    // Capture pre-clone snapshot in gestureBaseRef without pushing a separate undo commit (1 atomic undo for clone+move)
    if (!gestureBaseRef.current || gestureBaseRef.current.section !== activeSection) {
      gestureBaseRef.current = {
        section: activeSection,
        layers: structuredClone(curLayers),
      }
    }
    // Update refs synchronously so the very next pointermove frame drags the newly cloned layer
    layersBySectionRef.current = { ...layersBySectionRef.current, [activeSection]: res.next }
    pendingInteractiveRef.current = {
      section: activeSection,
      layers: res.next,
      movingPaths: [clonePath],
    }
    selectedPathRef.current = clonePath
    selectedPathsRef.current = [clonePath]
    setLayersBySection((prev) => ({ ...prev, [activeSection]: res.next }))
    markSectionDirty(activeSection)
    setSelectedPath(clonePath)
    setSelectedPaths([clonePath])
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
      skipNextCameraFocusRef.current = true
      setActiveSection(hinted)
      setSelectedPath(null)
      setSelectedPaths([])
      const st = sectionStatusRef.current[hinted]
      if (!st || st.status === 'unloaded') {
        void fetchSectionLayers(hinted, false)
      }
    },
    [viewMode, studioMode, activeSection, layout, fetchSectionLayers],
  )

  const handle3DSurfaceClick = useCallback(
    (hit: SurfacePickHit) => {
      if (studioMode !== 'decal') return
      if (hit.section !== activeSection) {
        void selectSection(hit.section)
        return
      }
      if (tool === 'draw' || tool === 'mask') {
        const quick = QUICK_SHAPES.find((s) => s.id === activeShapeId)
        handleAddShape(activeShapeId, quick?.name || getShapeZhName(activeShapeId), {
          x: hit.x,
          y: hit.y,
          isMask: tool === 'mask',
        })
        return
      }
      const targetPath = selectedPathRef.current
      if (targetPath) {
        let nx = hit.x
        let ny = hit.y
        if (targetPath.length > 1) {
          const liveLayers = layersBySectionRef.current[activeSection] || EMPTY_LAYERS
          if (lookup(liveLayers, targetPath)) {
            const inv = parentMatrix(liveLayers, targetPath).inverse()
            if (Number.isFinite(inv.a)) {
              const pt = inv.transformPoint({ x: hit.x, y: hit.y })
              nx = pt.x
              ny = pt.y
            }
          }
        }
        updateSelectedLayer({ x: Number(nx.toFixed(1)), y: Number(ny.toFixed(1)) }, false)
      }
    },
    [studioMode, activeSection, selectSection, tool, activeShapeId, handleAddShape, updateSelectedLayer],
  )

  const handleLocateSelection = useCallback(() => {
    const k = pathKey(selectedPathRef.current)
    if (!k) return
    setFlashPathKey(k)
    setSelectionFlashSeq((n) => n + 1)
    window.setTimeout(() => setFlashPathKey(null), 550)
  }, [])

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

  // Render crisp 2D preview canvas with UV guide, zoom/pan transform & selection crosshair
  useEffect(() => {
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

    // Draw baked atlas slice from live baker
    const [aw, ah] = layout.atlas_size_px
    const texCanvas = (spec.plane === 0 ? bakerRef.current?.paintTexture : bakerRef.current?.glassTexture)?.image as
      | HTMLCanvasElement
      | undefined
    if (texCanvas) {
      const sx = texCanvas.width / Math.max(1, aw)
      const sy = texCanvas.height / Math.max(1, ah)
      ctx.drawImage(texCanvas, l * sx, t * sy, w * sx, h * sy, 0, 0, w, h)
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

    // Draw selected layer center reticle & G-key flash highlight
    if (selectedLayer) {
      let rx = selectedLayer.x ?? 0
      let ry = selectedLayer.y ?? 0
      if (selectedPath && selectedPath.length > 1) {
        const pt = parentMatrix(currentLayers, selectedPath).transformPoint({ x: rx, y: ry })
        rx = pt.x
        ry = pt.y
      }
      const [a, bm, tx, c, d, ty] = spec.editor_to_atlas
      const px = a * rx + bm * ry + tx - l
      const py = c * rx + d * ry + ty - t
      const isFlashing = !!flashPathKey && flashPathKey === selectedKey
      const invZ = 1 / Math.max(0.5, flatView.zoom)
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
    ctx.restore()
  }, [viewMode, activeSectionSpec, layout, currentLayers, selectedLayer, selectedKey, flashPathKey, quality, bakeVersion, guideImg, showGuide, flatView])

  const activeCoreZone: CorePaintZone =
    paintTab === 'window_tint' || paintTab === 'vinyl_finish' ? 'body' : paintTab

  const activePaintSlot: PaintSlot = useMemo(() => {
    if (activeAdvHash && paint.advanced_groups?.[activeAdvHash]) {
      return paint.advanced_groups[activeAdvHash]
    }
    if (paintTab === 'window_tint' || paintTab === 'vinyl_finish') return paint.body
    return paint[paintTab] || paint.body
  }, [paint, paintTab, activeAdvHash])

  const activeFinishPreset = useMemo(
    () => resolveFinishPreset(activePaintSlot.finish, activePaintSlot.finish_code),
    [activePaintSlot.finish, activePaintSlot.finish_code],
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
    (focusMode ? ' is-focus' : studioMode === 'paint' ? ' is-paint-mode' : ' is-decal-mode')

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
                <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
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
                aria-label="涂装名称"
                onChange={(e) => updateDocName(e.target.value)}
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
              {vehMenuOpen && !busy && !saving && (
                <>
                  <div className="fl-ed3d-pop-scrim" onClick={() => setVehMenuOpen(false)} />
                  <div className="fl-ed3d-veh-menu" role="menu">
                    <span className="fl-ed3d-veh-menu-title">当前车辆：{resolveCarLabel(doc.vehicle)}</span>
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
                          <small style={{ color: 'var(--text-3)', fontWeight: 400 }}>直接按 FH6 当前驾驶车辆新建整车涂装</small>
                        </div>
                      </button>
                    )}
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
                </>
              )}
            </div>
          )}
        </div>

        {/* Center Primary Dual-Mode Switch: 贴纸编辑 <-> 整车换漆 (same live 3D car, zero reload) */}
        <div className="fl-ed3d-topbar-center">
          <Seg<StudioMode>
            label="涂装工作模式"
            className="fl-ed3d-seg"
            value={studioMode}
            onChange={(mode) => {
              setStudioMode(mode)
              if (mode === 'paint') {
                setViewMode('3d')
                setHighlightSection(false)
                showroomRef.current?.focusCamera(PAINT_ZONE_CAMERA[paintTab] ?? 'hero')
              }
            }}
            options={[
              { value: 'decal', label: '贴纸编辑' },
              { value: 'paint', label: '整车换漆' },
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
                className="fl-ed3d-icon-btn"
                aria-label="撤销"
                data-tooltip="撤销 (Ctrl+Z)"
                disabled={historyCounts.undo === 0 || saving || !activeSectionReady}
                onClick={handleUndo}
              >
                <Icon name="undo" size={14} />
              </button>
              <button
                type="button"
                className="fl-ed3d-icon-btn"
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
            data-tooltip="保存整车草稿 (Ctrl+S)"
            onClick={() => void handleSaveAll()}
          >
            {saving ? '正在保存…' : isDirtyNow ? '保存草稿 *' : doc && (ephemeralTick >= 0 && isEphemeralLiveryDraft(doc.id)) ? '保存草稿' : '已保存'}
          </button>
          <button
            type="button"
            className="btn-primary fl-ed3d-cta-btn"
            disabled={!doc || busy || saving}
            data-tooltip="把当前整车涂装发布写回 FH6 游戏「我的设计」"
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
                    : '原地打开贴图库、立绘车标成品、贴图草稿或本地压缩包，直接贴到此车身面'
                }
                onClick={() => setInsertOpen(true)}
              >
                <Icon name="plus" size={12} />
                <span>插入素材</span>
              </button>
            </div>

            {MIRROR_PAIRS[activeSection] && (
              <div className="fl-ed3d-mirror-bar">
                <button
                  type="button"
                  className="fl-ed3d-ghost-btn is-sm"
                  disabled={!doc || busy || saving || !activeSectionReady}
                  onClick={() => void handleMirror()}
                >
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M12 3v18M7 7 3 12l4 5M17 7l4 5-4 5" />
                  </svg>
                  <span>镜像至{SECTION_SHORT_LABELS[MIRROR_PAIRS[activeSection]!]}</span>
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
                  disabled={busy || saving}
                  onClick={() => void fetchSectionLayers(activeSection, true)}
                >
                  重试读取该面
                </button>
              </div>
            ) : doc && activeSectionLoading ? (
              <div className="fl-ed3d-sec-guard" role="status">
                <strong>正在读取「{SECTION_LABELS[activeSection]}」图层…</strong>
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
                    <svg width="12.5" height="12.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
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
                <svg viewBox="0 0 20 20" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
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
            style={{ flex: 1, minHeight: 0, display: viewMode === 'split' && studioMode === 'decal' ? 'grid' : 'flex' }}
          >
            {(studioMode === 'paint' || viewMode === '3d' || viewMode === 'split') && (
              <div
                style={{
                  flex: 1,
                  position: 'relative',
                  minWidth: 0,
                  minHeight: 0,
                  cursor: studioMode === 'decal' && (tool === 'draw' || tool === 'mask') ? 'crosshair' : 'default',
                }}
              >
                <ShowroomCanvas
                  ref={showroomRef}
                  layout={layout}
                  paint={paint}
                  baker={baker}
                  activeSection={activeSection}
                  active={active}
                  theme={theme}
                  preset={showroomPreset}
                  highlightSection={studioMode === 'decal' && highlightSection}
                  gizmoBox={activeGizmoBox}
                  flashSeq={selectionFlashSeq}
                  onGizmoPatch={handleGizmoPatch}
                  onGizmoCommit={finishInteractiveGesture}
                  onGizmoAltClone={handleGizmoAltClone}
                  onCameraSectionHint={viewMode === 'split' ? handleSplitCameraSectionHint : undefined}
                  onSurfaceClick={handle3DSurfaceClick}
                  onSurfaceContextMenu={handleSurfaceContextMenu}
                />
              </div>
            )}

            {studioMode === 'decal' && (viewMode === '2d' || viewMode === 'split') && (
              <div className="fl-ed3d-2d-stage">
                <div className="fl-ed3d-2d-frame">
                  <canvas
                    ref={flatCanvasRef}
                    className={
                      'fl-ed3d-2d-canvas' +
                      (flatPanning ? ' is-panning' : flatSpaceHeld ? ' is-space-pan' : '')
                    }
                    onDoubleClick={() => setFlatView({ zoom: 1, panX: 0, panY: 0 })}
                    onPointerDown={(e) => {
                      // Middle-button or Space + Left-drag pans the 2D UV viewport
                      if (e.button === 1 || (e.button === 0 && flatSpaceHeldRef.current)) {
                        e.preventDefault()
                        flatPanRef.current = {
                          startX: e.clientX,
                          startY: e.clientY,
                          origPanX: flatViewRef.current.panX,
                          origPanY: flatViewRef.current.panY,
                        }
                        setFlatPanning(true)
                        e.currentTarget.setPointerCapture(e.pointerId)
                        return
                      }
                      if (e.button !== 0 || !selectedPath || !selectedLayer || !activeSectionSpec) return
                      if (!guardSectionWritable(activeSection)) return
                      flatDragRef.current = {
                        path: selectedPath,
                        startX: e.clientX,
                        startY: e.clientY,
                        origX: selectedLayer.x ?? 0,
                        origY: selectedLayer.y ?? 0,
                        zoom: flatViewRef.current.zoom,
                      }
                      e.currentTarget.setPointerCapture(e.pointerId)
                    }}
                    onPointerMove={(e) => {
                      if (!flatPanRef.current && !flatDragRef.current) return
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
                            const r = c.getBoundingClientRect()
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
                      const rect = canvas.getBoundingClientRect()
                      const displayScale = Math.max(
                        1e-4,
                        Math.min(rect.width / Math.max(1, canvas.width), rect.height / Math.max(1, canvas.height)),
                      )
                      const dxAtlas = (e.clientX - drag.startX) / (displayScale * Math.max(0.5, drag.zoom))
                      const dyAtlas = (e.clientY - drag.startY) / (displayScale * Math.max(0.5, drag.zoom))
                      const [m0, m1, , m3, m4] = spec.atlas_to_editor
                      const dxEd = m0 * dxAtlas + m1 * dyAtlas
                      const dyEd = m3 * dxAtlas + m4 * dyAtlas
                      let dxLocal = dxEd
                      let dyLocal = dyEd
                      if (drag.path.length > 1) {
                        const liveLayers =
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
                      updateSelectedLayer(
                        {
                          x: Number((drag.origX + dxLocal).toFixed(1)),
                          y: Number((drag.origY + dyLocal).toFixed(1)),
                        },
                        true,
                      )
                    }}
                    onPointerUp={() => {
                      if (flatPanRafRef.current) {
                        cancelAnimationFrame(flatPanRafRef.current)
                        flatPanRafRef.current = 0
                      }
                      pendingFlatPanRef.current = null
                      if (flatPanRef.current) {
                        flatPanRef.current = null
                        setFlatPanning(false)
                      }
                      if (flatDragRef.current) {
                        flatDragRef.current = null
                        finishInteractiveGesture()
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
                      if (flatDragRef.current) {
                        flatDragRef.current = null
                        finishInteractiveGesture()
                      }
                    }}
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
                    title: '环视与选位 · V（左键环视，单击车身定位选中层）',
                    label: <ToolGlyph path="M4 3l14 11-7 1-3 6z" />,
                  },
                  {
                    value: 'draw',
                    title: '曲面落笔 · S（单击 3D 车身曲面盖印当前图形）',
                    label: <ToolGlyph path="M4 20l4-1L21 6l-3-3L5 16zM15 6l3 3" />,
                  },
                  {
                    value: 'mask',
                    title: '曲面蒙版 · M（单击车身挖穿贴纸透出底层车漆）',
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

              {(studioMode === 'paint' || viewMode !== '2d') && (
                <button
                  type="button"
                  aria-label="切换影棚布光"
                  aria-pressed={showroomPreset !== 'cove'}
                  data-tooltip={
                    showroomPreset === 'area'
                      ? '影棚布光：面性天幕（点击切至条形灯框）'
                      : showroomPreset === 'frame'
                        ? '影棚布光：条形灯框（点击切至纯净影棚）'
                        : '影棚布光：纯净影棚（点击切至面性天幕）'
                  }
                  onClick={cycleShowroomPreset}
                >
                  <ToolGlyph
                    path={
                      showroomPreset === 'area'
                        ? 'M4 5h16v4H4zM6 12l-1.5 5M18 12l1.5 5M12 12v6'
                        : showroomPreset === 'frame'
                          ? 'M3 9l9-4 9 4-9 4-9-4ZM7 18h10'
                          : 'M4 17c3.2-4 12.8-4 16 0M6 8h12'
                    }
                  />
                </button>
              )}

              <button
                type="button"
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
                onClick={() => setHelpOpen((v) => !v)}
              >
                <ToolGlyph path="M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Zm-3-13a3 3 0 1 1 4.6 2.6c-1.1.7-1.6 1.1-1.6 2.4m0 3.5h.01" />
              </button>
            </div>
          </div>

          {/* Crisp Floating Shortcut Popover (replaces old bottom-left hint bar) */}
          {helpOpen && (
            <>
              <div className="fl-ed3d-pop-scrim" onClick={() => setHelpOpen(false)} />
              <div className="fl-ed3d-help-pop" role="dialog" aria-label="涂装编辑器快捷键">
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
                  <span>隐藏选中层 · 聚焦当前面</span><kbd>H / Ctrl+Shift+H · F</kbd>
                  <span>曲面右键穿透选层 · Alt 拖克隆</span><kbd>右键 / Alt+拖</kbd>
                  <span>快选钉选形状（与贴图编辑器同步）</span><kbd>1 – 9</kbd>
                  <span>复制 / 粘贴 / 原位副本</span><kbd>Ctrl+C / V / D</kbd>
                  <span>全选本面 / 切换同级层</span><kbd>Ctrl+A · Tab</kbd>
                  <span>多选图层编组 / 无损解组</span><kbd>Ctrl+G / Shift+G</kbd>
                  <span>删除所选图层</span><kbd>Delete</kbd>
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
              ) : (
                <Seg<'props' | 'shapes' | 'text'>
                  label="右栏面板切换"
                  className="fl-ed3d-seg fl-ed3d-seg-full"
                  value={decalRightTab}
                  onChange={setDecalRightTab}
                  options={[
                    { value: 'props', label: '属性' },
                    { value: 'shapes', label: '形状库' },
                    { value: 'text', label: '文字' },
                  ]}
                />
              )}
            </div>

            <div className={`fl-ed3d-pane-body${studioMode === 'decal' && decalRightTab === 'shapes' ? ' is-shapes-mode' : ''}`}>
              {studioMode === 'paint' ? (
                <>
                  {/* Card 1: Classic OEM Paint Swatches + 1-Click Reset to Stock */}
                  <div className="fl-ed3d-card">
                    <div className="fl-ed3d-card-head">
                      <span className="fl-ed3d-section-label">经典原厂速选</span>
                      <button
                        type="button"
                        className="fl-ed3d-chip-action"
                        data-tooltip="将当前选中的喷涂部位还原为原厂默认漆面"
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
                        onChange={(hex) => {
                          applyPaintUpdate((p) => ({ ...p, window_tint: { ...p.window_tint, hex } }))
                        }}
                      />
                      <div className="fl-ed3d-slider-row">
                        <div className="fl-ed3d-field-row">
                          <span>贴膜遮光度</span>
                          <span className="fl-ed3d-mono">{Math.round(paint.window_tint.opacity * 100)}%</span>
                        </div>
                        <Range
                          min={0.15}
                          max={0.95}
                          step={0.01}
                          value={paint.window_tint.opacity}
                          aria-label="车窗贴膜遮光度"
                          onInput={(e) => {
                            const v = Number(e.currentTarget.value)
                            applyPaintUpdate((p) => ({ ...p, window_tint: { ...p.window_tint, opacity: v } }))
                          }}
                          onChange={(e) => {
                            const v = Number(e.currentTarget.value)
                            applyPaintUpdate((p) => ({ ...p, window_tint: { ...p.window_tint, opacity: v } }))
                          }}
                        />
                      </div>
                    </div>
                  ) : !activeAdvHash && paintTab === 'vinyl_finish' ? (
                    <div className="fl-ed3d-card">
                      <div className="fl-ed3d-slider-row">
                        <div className="fl-ed3d-field-row">
                          <span>贴纸表面光泽（哑光 ↔ 亮光）</span>
                          <span className="fl-ed3d-mono">{paint.vinyl_finish.gloss.toFixed(2)}</span>
                        </div>
                        <Range
                          min={-1}
                          max={1}
                          step={0.02}
                          value={paint.vinyl_finish.gloss}
                          aria-label="贴纸表面光泽"
                          onInput={(e) => {
                            const g = Number(e.currentTarget.value)
                            applyPaintUpdate((p) => ({
                              ...p,
                              vinyl_finish: { ...p.vinyl_finish, gloss: g, roughness: vinylGlossToRoughness(g) },
                            }))
                          }}
                          onChange={(e) => {
                            const g = Number(e.currentTarget.value)
                            applyPaintUpdate((p) => ({
                              ...p,
                              vinyl_finish: { ...p.vinyl_finish, gloss: g, roughness: vinylGlossToRoughness(g) },
                            }))
                          }}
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
                            <Choice value="custom">独立自定义漆面</Choice>
                          </SelectMenu>
                        </div>
                      )}

                      {(activeAdvHash || paintTab === 'body' || activePaintSlot.mode === 'custom') && (
                        <>
                          <div className="fl-ed3d-inline-row">
                            <span className="fl-ed3d-section-label">
                              {activeAdvHash ? `子组材质 · ${describePaintHash(activeAdvHash)}` : '漆面质感'}
                            </span>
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
                            {BUILTIN_FINISH_PRESETS.filter((p) => p.category === finishCat).map((preset) => (
                              <button
                                key={preset.id}
                                type="button"
                                className={`fl-ed3d-orb-item${activeFinishPreset.id === preset.id ? ' active' : ''}`}
                                data-tooltip={
                                  preset.finishCode == null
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
                                    finish_code: preset.finishCode ?? activePaintSlot.finish_code ?? null,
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
                                onChange={(hex) =>
                                  activeAdvHash
                                    ? updateAdvancedGroupHash(activeAdvHash, { hex })
                                    : updateZoneSlot(activeCoreZone, { mode: 'custom', hex })
                                }
                              />
                            </div>
                          )}

                          {activeFinishPreset.twoTone && (
                            <div className="fl-ed3d-sub-sep">
                              <HsbPickerBlock
                                title="高光翻色"
                                hex={activePaintSlot.secondary_hex || activeFinishPreset.defaultSecondaryHex || '#6EE7F9'}
                                active={active}
                                onChange={(secondary_hex) =>
                                  activeAdvHash
                                    ? updateAdvancedGroupHash(activeAdvHash, { secondary_hex })
                                    : updateZoneSlot(activeCoreZone, { mode: 'custom', secondary_hex })
                                }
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
              ) : decalRightTab === 'text' ? (
                <>
                  {/* FH6 Native Font 1-Click Text Group Generator */}
                  <div className="fl-ed3d-card">
                    <div className="fl-ed3d-card-head">
                      <span className="fl-ed3d-section-label">FH6 原生文字组</span>
                      <span className="fl-ed3d-mono" style={{ color: 'var(--text-3)' }}>
                        {textAnalysis.validCount} 字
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
                          if (e.key === 'Enter' && doc && !busy && textAnalysis.validCount > 0) {
                            e.preventDefault()
                            handleGenerateNativeText()
                          }
                        }}
                      />
                    </div>
                    <div className="fl-ed3d-field">
                      <span className="fl-ed3d-palette-sub">FH6 原生字体（11 套游戏内可编辑字形）</span>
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
                    {textAnalysis.missing.length > 0 && (
                      <div className="fl-ed3d-text-warn" role="status">
                        当前字体不含字符：{textAnalysis.missing.join(' ')}（生成时将自动跳过）
                      </div>
                    )}
                  </div>

                  <div className="fl-ed3d-card">
                    <div className="fl-ed3d-card-head">
                      <span className="fl-ed3d-section-label">字距 · 缩放 · 配色</span>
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
                            const r = e.currentTarget.getBoundingClientRect()
                            const popW = 248
                            const popH = 340
                            const left = Math.max(12, Math.min(window.innerWidth - popW - 12, r.left - popW - 10))
                            const top = Math.max(12, Math.min(window.innerHeight - popH - 12, r.top - 40))
                            setTextWheelAnchor({ left, top })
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
                    {active && textWheelAnchor &&
                      createPortal(
                        <>
                          <div className="fl-ed3d-pop-scrim" onClick={() => setTextWheelAnchor(null)} />
                          <div
                            className="fl-ed3d-wheel-pop ed-hsv-popup"
                            style={{ left: textWheelAnchor.left, top: textWheelAnchor.top }}
                            role="dialog"
                            aria-label="文字颜色圆环拾色器"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <div className="ed-hsv-head">
                              <span className="ctrl-label">文字颜色</span>
                              <button
                                type="button"
                                className="ed-icon-action"
                                aria-label="关闭拾色器"
                                onClick={() => setTextWheelAnchor(null)}
                              >
                                <ToolGlyph path="m6 6 12 12M18 6 6 18" />
                              </button>
                            </div>
                            <HsvControls
                              value={hexToRgbArray(textColor) as [number, number, number]}
                              disabled={false}
                              onPreview={(rgb) => {
                                if (!rgb) return
                                const hx = colorArrayToHex(rgb)
                                textColorManualRef.current = true
                                brushColorManualRef.current = true
                                setTextColor(hx)
                                setBrushColor(hx)
                              }}
                              apply={(rgb) => {
                                const hx = colorArrayToHex(rgb)
                                textColorManualRef.current = true
                                brushColorManualRef.current = true
                                setTextColor(hx)
                                setBrushColor(hx)
                              }}
                            />
                          </div>
                        </>,
                        document.body,
                      )}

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
                        <span className="fl-ed3d-mono">{textTracking >= 0 ? '+' : ''}{textTracking.toFixed(2)}</span>
                      </div>
                      <Range
                        min={-0.2}
                        max={0.8}
                        step={0.02}
                        value={textTracking}
                        aria-label="文字字距"
                        onInput={(e) => setTextTracking(Number(e.currentTarget.value))}
                        onChange={(e) => setTextTracking(Number(e.currentTarget.value))}
                      />
                    </div>

                    <div className="fl-ed3d-slider-row">
                      <div className="fl-ed3d-field-row">
                        <span>初始缩放</span>
                        <span className="fl-ed3d-mono">{textScale.toFixed(2)}×</span>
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

                    <button
                      type="button"
                      className="btn-primary fl-ed3d-full-cta"
                      disabled={!doc || busy || saving || !activeSectionReady || textAnalysis.validCount === 0}
                      onClick={handleGenerateNativeText}
                    >
                      生成原生文字图层组
                    </button>
                    <p className="fl-ed3d-note">
                      自动按原生字形基线居中排布并打成图层组，直接插入到当前选中层上方；写回游戏后可在游戏内继续编辑。
                    </p>
                  </div>
                </>
              ) : selectedPaths.length > 1 ? (
                <>
                  {/* Multi-Select Batch Inspector (No Need to Group First!) */}
                  <div className="fl-ed3d-card">
                    <div className="fl-ed3d-card-head">
                      <span className="fl-ed3d-section-label">多选批调（已选 {selectedPaths.length} 项）</span>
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
                            const r = e.currentTarget.getBoundingClientRect()
                            const popW = 248
                            const popH = 340
                            const left = Math.max(12, Math.min(window.innerWidth - popW - 12, r.left - popW - 10))
                            const top = Math.max(12, Math.min(window.innerHeight - popH - 12, r.top - 40))
                            setBatchWheelAnchor({ left, top })
                          }}
                        />
                        <span className="fl-ed3d-mono" style={{ fontSize: 10.5 }}>{batchColorHex}</span>
                      </div>
                    </div>
                    {active && batchWheelAnchor &&
                      createPortal(
                        <>
                          <div className="fl-ed3d-pop-scrim" onClick={() => setBatchWheelAnchor(null)} />
                          <div
                            className="fl-ed3d-wheel-pop ed-hsv-popup"
                            style={{ left: batchWheelAnchor.left, top: batchWheelAnchor.top }}
                            role="dialog"
                            aria-label="批量着色圆环拾色器"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <div className="ed-hsv-head">
                              <span className="ctrl-label">批量统一着色</span>
                              <button
                                type="button"
                                className="ed-icon-action"
                                aria-label="关闭拾色器"
                                onClick={() => setBatchWheelAnchor(null)}
                              >
                                <ToolGlyph path="m6 6 12 12M18 6 6 18" />
                              </button>
                            </div>
                            <HsvControls
                              value={hexToRgbArray(batchColorHex) as [number, number, number]}
                              disabled={false}
                              onPreview={(rgb) => {
                                if (!rgb) return
                                setBatchColorHex(colorArrayToHex(rgb))
                                applyBatchToSelectedPaths((n) => tintGroupUniform(n, rgb), true)
                              }}
                              apply={(rgb) => {
                                setBatchColorHex(colorArrayToHex(rgb))
                                applyBatchToSelectedPaths((n) => tintGroupUniform(n, rgb), false)
                                finishInteractiveGesture()
                              }}
                            />
                          </div>
                        </>,
                        document.body,
                      )}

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
                        <span className="fl-ed3d-mono">{Math.round((batchAlpha / 255) * 100)}%</span>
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
                    <span className="fl-ed3d-section-label">快捷批量操作</span>
                    <div className="fl-ed3d-batch-acts">
                      <button
                        type="button"
                        className="fl-ed3d-ghost-btn is-sm"
                        onClick={() => handleGroupPaths(selectedPaths)}
                      >
                        一键编组 (Ctrl+G)
                      </button>
                      <button
                        type="button"
                        className="fl-ed3d-ghost-btn is-sm"
                        onClick={() => {
                          const anyVisible = selectedPaths.some((p) => !lookup(currentLayers, p)?.hidden)
                          applyBatchToSelectedPaths((l) => ({ ...l, hidden: anyVisible }), false)
                        }}
                      >
                        批量显隐 (H)
                      </button>
                      <button
                        type="button"
                        className="fl-ed3d-ghost-btn is-sm is-danger"
                        onClick={() => handleDeletePaths(selectedPaths)}
                      >
                        批量删除 (Del)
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
                            const r = e.currentTarget.getBoundingClientRect()
                            const popW = 248
                            const popH = 340
                            const left = Math.max(12, Math.min(window.innerWidth - popW - 12, r.left - popW - 10))
                            const top = Math.max(12, Math.min(window.innerHeight - popH - 12, r.top - 40))
                            setBrushWheelAnchor({ left, top })
                          }}
                        />
                        {active && brushWheelAnchor &&
                          createPortal(
                            <>
                              <div className="fl-ed3d-pop-scrim" onClick={() => setBrushWheelAnchor(null)} />
                              <div
                                className="fl-ed3d-wheel-pop ed-hsv-popup"
                                style={{ left: brushWheelAnchor.left, top: brushWheelAnchor.top }}
                                role="dialog"
                                aria-label="当前画笔色圆环拾色器"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <div className="ed-hsv-head">
                                  <span className="ctrl-label">当前画笔色</span>
                                  <button
                                    type="button"
                                    className="ed-icon-action"
                                    aria-label="关闭拾色器"
                                    onClick={() => setBrushWheelAnchor(null)}
                                  >
                                    <ToolGlyph path="m6 6 12 12M18 6 6 18" />
                                  </button>
                                </div>
                                <HsvControls
                                  value={hexToRgbArray(brushColor) as [number, number, number]}
                                  disabled={false}
                                  onPreview={(rgb) => {
                                    if (!rgb) return
                                    brushColorManualRef.current = true
                                    setBrushColor(colorArrayToHex(rgb))
                                  }}
                                  apply={(rgb) => {
                                    brushColorManualRef.current = true
                                    setBrushColor(colorArrayToHex(rgb))
                                  }}
                                />
                              </div>
                            </>,
                            document.body,
                          )}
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
                          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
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
                          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <path d="M3 12h18M7 8l5-5 5 5H7ZM7 16l5 5 5-5H7Z" />
                          </svg>
                        </button>
                      </div>
                    </div>

                    <input
                      className="fl-ed3d-num-input"
                      style={{ fontFamily: 'inherit' }}
                      maxLength={80}
                      value={selectedLayer.name || ''}
                      placeholder="图层名称"
                      aria-label="图层名称"
                      onChange={(e) => updateSelectedLayer({ name: e.target.value.slice(0, 80) }, false)}
                    />

                    <div className="fl-ed3d-num-grid">
                      <ScrubField
                        label="X"
                        value={Number((selectedLayer.x ?? 0).toFixed(1))}
                        step={1}
                        precision={1}
                        sensitivity={2}
                        onChange={(next, commit) => {
                          updateSelectedLayer({ x: next }, !commit)
                        }}
                      />
                      <ScrubField
                        label="Y"
                        value={Number((selectedLayer.y ?? 0).toFixed(1))}
                        step={1}
                        precision={1}
                        sensitivity={2}
                        onChange={(next, commit) => {
                          updateSelectedLayer({ y: next }, !commit)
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
                              updateSelectedLayer({ sx: safeNextX, sy: nextSy }, !commit)
                            } else {
                              if (commit) scaleLockRef.current = null
                              updateSelectedLayer({ sx: next }, !commit)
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
                          <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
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
                              updateSelectedLayer({ sx: nextSx, sy: safeNextY }, !commit)
                            } else {
                              if (commit) scaleLockRef.current = null
                              updateSelectedLayer({ sy: next }, !commit)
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
                        onInput={(e) => updateSelectedLayer({ rot: Number(e.currentTarget.value) }, true)}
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
                                onInput={(e) => updateSelectedLayer({ skew: Number(e.currentTarget.value) }, true)}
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
                                <span className="fl-ed3d-mono">{Math.round(((selectedLayer.alpha ?? 255) / 255) * 100)}%</span>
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
                                onInput={(e) => updateSelectedLayer({ alpha: Number(e.currentTarget.value) }, true)}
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
                                  if (selectedLayer.type === 'group') {
                                    if (!selectedPath) return
                                    const rgb = hexToRgbArray(r.hex)
                                    const next = updateLayerAtPath(currentLayers, selectedPath, (n) =>
                                      tintGroupUniform(n, rgb),
                                    )
                                    commitSectionLayers(next, true)
                                    notify(`已将本组统一着色为 ${r.hex}`)
                                  } else {
                                    updateSelectedLayer({ color: hexToRgbArray(r.hex) }, false)
                                  }
                                }}
                              >
                                <i style={{ background: r.hex }} />
                                <span>{r.label}</span>
                              </button>
                            ))}
                          </div>
                        )}

                        {showFullPalette &&
                          renderPaletteCard({
                            onPickHex: (hex) => {
                              if (selectedLayer.type === 'group') {
                                if (!selectedPath) return
                                const rgb = hexToRgbArray(hex)
                                const next = updateLayerAtPath(currentLayers, selectedPath, (n) =>
                                  tintGroupUniform(n, rgb),
                                )
                                commitSectionLayers(next, true)
                                notify(`已将本组统一着色为 ${hex}`)
                              } else {
                                updateSelectedLayer({ color: hexToRgbArray(hex) }, false)
                              }
                            },
                            showRecolorAction: false,
                          })}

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
                        applyPaintUpdate((p) => ({
                          ...p,
                          vinyl_finish: { ...p.vinyl_finish, gloss: g, roughness: vinylGlossToRoughness(g) },
                        }))
                      }}
                      onChange={(e) => {
                        const g = Number(e.currentTarget.value)
                        applyPaintUpdate((p) => ({
                          ...p,
                          vinyl_finish: { ...p.vinyl_finish, gloss: g, roughness: vinylGlossToRoughness(g) },
                        }))
                      }}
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
                      const next = updateLayerAtPath(currentLayers, layerCtxMenu.path, (n) => ({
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
                      const next = updateLayerAtPath(currentLayers, layerCtxMenu.path, (n) => ({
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
          <div className="fl-hard-alert-backdrop" onClick={() => setWriteOpen(false)}>
            <div
              ref={writeModalRef}
              className="fl-hard-alert-card"
              style={{ width: 'min(520px, 92vw)' }}
              role="dialog"
              aria-modal="true"
              aria-label="写入整车涂装到 FH6 存档"
              onClick={(e) => e.stopPropagation()}
            >
              <strong style={{ fontSize: 15 }}>写入整车涂装到游戏「我的设计」</strong>
              {writeThumbPreview && (
                <div style={{ borderRadius: 9, overflow: 'hidden', border: '1px solid var(--border)', aspectRatio: '670 / 376' }}>
                  <img
                    src={`data:image/png;base64,${writeThumbPreview}`}
                    alt="自动抓取的 670×376 展厅封面"
                    style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                  />
                </div>
              )}
              <div className="fl-ed3d-field">
                <label className="fl-ed3d-field-row">游戏内涂装名称</label>
                <input
                  className="fl-liv-search"
                  style={{ width: '100%', flex: 'none' }}
                  value={writeName}
                  onChange={(e) => setWriteName(e.target.value)}
                  onKeyDown={(e) => {
                    if (
                      e.key === 'Enter' &&
                      !busy &&
                      writeAccount &&
                      writeGameStatus.access === 'writable' &&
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
                    value={writeAccount}
                    onValueChange={(v) => setWriteAccount(v)}
                  >
                    {writeAccounts.map((a) => (
                      <Choice key={a.key} value={a.key}>
                        {a.gamertag || a.label}
                      </Choice>
                    ))}
                  </SelectMenu>
                </div>
              )}
              {doc?.source_livery_slot && (
                <Seg<'overwrite_source' | 'create_new'>
                  label="写入方式"
                  className="fl-ed3d-seg fl-ed3d-seg-full"
                  value={writeMode}
                  onChange={setWriteMode}
                  options={[
                    { value: 'overwrite_source', label: '覆盖原槽位（自动备份）' },
                    { value: 'create_new', label: '另存为新涂装' },
                  ]}
                />
              )}
              {writeGameStatus.access !== 'writable' && (
                <div className="fl-persistent-receipt is-warn">
                  <span className="fl-receipt-dot">!</span>
                  <div className="fl-receipt-body">
                    <strong>
                      {writeGameStatus.access === 'readonly'
                        ? writeGameStatus.running
                          ? '检测到地平线 6 正在运行'
                          : '游戏存档当前为只读保护状态'
                        : '正在核实或未能确认存档可写状态'}
                    </strong>
                    <span>
                      {writeGameStatus.detail ||
                        '为防止游戏与存档写入冲突，须确认游戏未运行且存档可写后才能写入。'}
                    </span>
                  </div>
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
                        <span>我已了解超限直写风险，仍要直写超限整车涂装文件</span>
                      </label>
                    </>
                  ) : (
                    <div style={{ fontSize: 11.5, color: 'var(--text-2)', lineHeight: 1.5 }}>
                      当前未开启「MAX | 30K」超限模式，已禁用直接写入游戏。请前往「设置 → 实验室与诊断」开启 MAX | 30K，或点击下方「改为导出当前面贴图包」自动拆分为 ≤3,000 层标准贴图组。
                    </div>
                  )}
                </div>
              )}
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button type="button" className="btn-secondary" onClick={() => setWriteOpen(false)}>
                  取消
                </button>
                {overNativeSections.length > 0 && (
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={busy}
                    onClick={() => {
                      setWriteOpen(false)
                      void handleExportSection(false)
                    }}
                  >
                    改为导出当前面贴图包
                  </button>
                )}
                <button
                  type="button"
                  className="btn-primary"
                  disabled={
                    busy ||
                    !writeAccount ||
                    writeGameStatus.access !== 'writable' ||
                    (overNativeSections.length > 0 && (!ultraMode || !ultraWriteConfirmed))
                  }
                  onClick={() => void handleConfirmWriteToGame()}
                >
                  {writeGameStatus.access === 'readonly'
                    ? writeGameStatus.running
                      ? '请先退出游戏'
                      : '存档只读不可写'
                    : writeGameStatus.access === 'unknown'
                      ? '待核实存档状态'
                      : overNativeSections.length > 0
                        ? ultraMode
                          ? '确认直写超限涂装'
                          : '需先开启 MAX | 30K'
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

      {/* In-Place New Vehicle Livery Draft Modal */}
      {active && newCarModalOpen &&
        createPortal(
          <div className="fl-hard-alert-backdrop" onClick={() => setNewCarModalOpen(false)}>
            <div
              ref={newCarModalRef}
              className="fl-hard-alert-card"
              style={{ width: 'min(480px, 92vw)' }}
              role="dialog"
              aria-modal="true"
              aria-label="选择实车新建整车涂装"
              onClick={(e) => e.stopPropagation()}
            >
              <strong style={{ fontSize: 15 }}>选择实车新建整车涂装</strong>
              <div className="fl-ed3d-field">
                <label className="fl-ed3d-field-row">涂装名称</label>
                <input
                  className="fl-liv-search"
                  style={{ width: '100%', flex: 'none' }}
                  value={newCarName}
                  onChange={(e) => setNewCarName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !busy && newCarOrdinal) {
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
                <label className="fl-ed3d-field-row">搜索车型名称或编号</label>
                <input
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
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button type="button" className="btn-secondary" onClick={() => setNewCarModalOpen(false)}>
                  取消
                </button>
                <button
                  type="button"
                  className="btn-primary"
                  disabled={busy || !newCarOrdinal}
                  onClick={() =>
                    void handleCreateDraftForCar({
                      ordinal: newCarOrdinal,
                      name: newCarName,
                      useProject: Boolean(project?.vehicle?.ordinal && project.vehicle.ordinal === newCarOrdinal),
                    })
                  }
                >
                  新建并进入展厅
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
