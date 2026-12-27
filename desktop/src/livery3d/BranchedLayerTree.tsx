/**
 * React Bits Micro-inspired Branched Layer Tree for Formloom 3D Livery Editor.
 *
 * Visual & Interaction Grammar (Branched Menu):
 *  - Continuous far-left vertical rail that illuminates alongside the active section/group.
 *  - Smoothly rotating chevron + collapsible group sections with inline double-click rename.
 *  - Per-row precision SVG rounded-elbow branches (`Q` quarter-arc) with continuous active ink
 *    trace running down the vertical trunk from the group header directly into the selected leaf.
 *  - Full O(1) virtual scrolling so expanding a 3,000-30,000 layer portrait group stays locked 60fps.
 *  - Multi-selection (Ctrl/Meta toggle, Shift range), Group (Ctrl+G), Ungroup (Ctrl+Shift+G),
 *    z-order nudging, and zero-drift matrix-preserving grouping/ungrouping via `editorModel.ts`.
 */

import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from 'react'
import { createPortal } from 'react-dom'
import { LoadingIndicator, WarmPeekCard } from '../motion/MicroPrimitives'
import { useShredderReorder, type ShredderDropMode } from '../motion/useShredderReorder'
import {
  type Layer,
  type Path,
  countLayers,
  label as defaultLayerLabel,
  localMatrix,
  lookup,
  reindex,
  setLocalMatrix,
} from '../editorModel'
import { Icon } from '../ui'
import { useShapeCatalogVersion } from '../shapeNamesZh'
import { cloneGroupSpriteCache, getCachedNodePreview, renderLayerNodePreview } from './liveryAtlasBaker'

export const ROW_HEIGHT = 34
let lastConsumedRenameSeq = 0

export function pathKey(path: Path | null | undefined): string {
  return path && path.length ? path.join('.') : ''
}

export function pathsEqual(a: Path | null | undefined, b: Path | null | undefined): boolean {
  if (!a || !b || a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

export function isAncestorPath(ancestor: Path, descendant: Path): boolean {
  if (ancestor.length >= descendant.length) return false
  for (let i = 0; i < ancestor.length; i++) if (ancestor[i] !== descendant[i]) return false
  return true
}

/**
 * Structural-sharing path clone for tree mutations:
 * - Only clones arrays and ancestor group shells along `mutatedParentPaths`.
 * - For each mutated parent list itself, shallow-clones its direct items so `reindex(list)`
 *   (`item.z = idx`) never mutates prior Undo snapshots while keeping every untouched group's
 *   exact `children` array reference intact (100% preserving `groupSpriteCache` & `groupFlattenCache`!).
 */
export function clonePathAncestorsForMutation(layers: Layer[], mutatedParentPaths: Path[]): Layer[] {
  const mutatedKeys = new Set<string>()
  const ancestorKeys = new Set<string>()
  for (const parent of mutatedParentPaths) {
    mutatedKeys.add(pathKey(parent))
    for (let d = 0; d < parent.length; d++) {
      ancestorKeys.add(pathKey(parent.slice(0, d)))
    }
  }
  const walk = (nodes: Layer[], currentPath: Path): Layer[] => {
    const curKey = pathKey(currentPath)
    const isMutated = mutatedKeys.has(curKey)
    const isAncestor = ancestorKeys.has(curKey)
    if (!isMutated && !isAncestor) return nodes
    return nodes.map((n, idx) => {
      const childPath = [...currentPath, idx]
      const childKey = pathKey(childPath)
      const childNeedsWalk =
        n.type === 'group' &&
        Array.isArray(n.children) &&
        (mutatedKeys.has(childKey) || ancestorKeys.has(childKey))
      if (childNeedsWalk) {
        return {
          ...n,
          children: walk(n.children, childPath),
        }
      }
      if (isMutated) {
        return { ...n }
      }
      return n
    })
  }
  return walk(layers, [])
}

export function updateLayerAtPath(
  layers: Layer[],
  path: Path,
  updater: (node: Layer) => Layer,
): Layer[] {
  if (!path.length) return layers
  const [head, ...rest] = path
  if (head < 0 || head >= layers.length) return layers
  return layers.map((node, idx) => {
    if (idx !== head) return node
    if (rest.length === 0) return updater(node)
    if (node.type !== 'group' || !Array.isArray(node.children)) return node
    return {
      ...node,
      children: updateLayerAtPath(node.children, rest, updater),
    }
  })
}

/** Remove one or more paths safely (filters out descendants of already-removed ancestors). */
export function removeLayerPaths(layers: Layer[], rawPaths: Path[]): Layer[] {
  const unique = new Map<string, Path>()
  for (const p of rawPaths) if (p.length) unique.set(pathKey(p), p)
  const pruned = [...unique.values()].filter(
    (p) => ![...unique.values()].some((other) => !pathsEqual(other, p) && isAncestorPath(other, p)),
  )
  if (!pruned.length) return layers

  // Group removals by parent path, remove descending index order within each parent
  const byParent = new Map<string, { parent: Path; indices: number[] }>()
  for (const p of pruned) {
    const parent = p.slice(0, -1)
    const pk = pathKey(parent)
    const entry = byParent.get(pk) || { parent, indices: [] }
    entry.indices.push(p[p.length - 1])
    byParent.set(pk, entry)
  }
  // Remove deeper parents first so parent indices remain stable
  const groups = [...byParent.values()].sort((a, b) => b.parent.length - a.parent.length)
  const root = clonePathAncestorsForMutation(
    layers,
    groups.map((g) => g.parent),
  )
  for (const { parent, indices } of groups) {
    const list = parent.length === 0 ? root : lookup(root, parent)?.children
    if (!Array.isArray(list)) continue
    const desc = [...new Set(indices)].sort((a, b) => b - a)
    for (const idx of desc) {
      if (idx >= 0 && idx < list.length) list.splice(idx, 1)
    }
    reindex(list)
  }
  return root
}

/**
 * Group multiple sibling layers (sharing the same parent path) into a new named group
 * with zero visual coordinate drift. Group origin sits at the centroid of its members so
 * rotating/scaling the group pivots naturally around its visual center.
 */
export function groupSiblingPaths(
  layers: Layer[],
  paths: Path[],
  groupName?: string,
): { next: Layer[]; groupPath: Path } | null {
  const valid = paths.filter((p) => p.length > 0)
  if (valid.length === 0) return null
  const parent = valid[0].slice(0, -1)
  const pk = pathKey(parent)
  if (!valid.every((p) => pathKey(p.slice(0, -1)) === pk)) return null

  const root = clonePathAncestorsForMutation(layers, [parent])
  const list = parent.length === 0 ? root : lookup(root, parent)?.children
  if (!Array.isArray(list)) return null

  const indices = [...new Set(valid.map((p) => p[p.length - 1]))]
    .filter((i) => i >= 0 && i < list.length)
    .sort((a, b) => a - b)
  if (indices.length === 0) return null

  const picked = indices.map((i) => list[i])
  const cx = Number((picked.reduce((sum, n) => sum + (n.x ?? 0), 0) / picked.length).toFixed(2))
  const cy = Number((picked.reduce((sum, n) => sum + (n.y ?? 0), 0) / picked.length).toFixed(2))

  const children = picked.map((n, z) => ({
    ...n,
    x: Number(((n.x ?? 0) - cx).toFixed(2)),
    y: Number(((n.y ?? 0) - cy).toFixed(2)),
    z,
  }))

  const existingGroups = list.filter((n) => n.type === 'group').length
  const newGroup: Layer = {
    type: 'group',
    name: groupName || `图层组 ${existingGroups + 1}`,
    x: cx,
    y: cy,
    sx: 1,
    sy: 1,
    rot: 0,
    alpha: 255,
    color: picked[0]?.color ? [...picked[0].color] : [255, 255, 255],
    z: 0,
    children,
  }

  // Insert at the position of the topmost selected member (preserving visual stack order)
  const topSlot = indices[indices.length - 1]
  const insertAt = topSlot - (indices.length - 1)
  for (let i = indices.length - 1; i >= 0; i--) {
    list.splice(indices[i], 1)
  }
  list.splice(insertAt, 0, newGroup)
  reindex(list)

  return { next: root, groupPath: [...parent, insertAt] }
}

/**
 * Ungroup a group at `groupPath`, baking the group's transform matrix into every child
 * via `localMatrix` + `setLocalMatrix` so visual placement on the car shifts by 0.0px.
 */
export function ungroupAtPath(
  layers: Layer[],
  groupPath: Path,
): { next: Layer[]; childPaths: Path[] } | null {
  if (!groupPath.length) return null
  const parent = groupPath.slice(0, -1)
  const root = clonePathAncestorsForMutation(layers, [parent])
  const idx = groupPath[groupPath.length - 1]
  const list = parent.length === 0 ? root : lookup(root, parent)?.children
  if (!Array.isArray(list) || idx < 0 || idx >= list.length) return null
  const group = list[idx]
  if (group.type !== 'group' || !Array.isArray(group.children)) return null

  const groupPose = localMatrix(group)
  const unwrapped = group.children.map((child: Layer) => {
    const nextChild = { ...child }
    setLocalMatrix(nextChild, groupPose.multiply(localMatrix(child)))
    if (group.hidden) nextChild.hidden = true
    return nextChild
  })

  list.splice(idx, 1, ...unwrapped)
  reindex(list)

  const childPaths = unwrapped.map((_: Layer, offset: number) => [...parent, idx + offset])
  return { next: root, childPaths }
}

/** Move a node one step up (higher z / earlier in visual list) or down within its sibling array. */
export function nudgeLayerPath(
  layers: Layer[],
  path: Path,
  direction: 'up' | 'down',
): { next: Layer[]; nextPath: Path } | null {
  if (!path.length) return null
  const parent = path.slice(0, -1)
  const root = clonePathAncestorsForMutation(layers, [parent])
  const idx = path[path.length - 1]
  const list = parent.length === 0 ? root : lookup(root, parent)?.children
  if (!Array.isArray(list)) return null
  // Visual "up" = higher z index (+1 in underlying array)
  const target = direction === 'up' ? idx + 1 : idx - 1
  if (target < 0 || target >= list.length) return null
  const [item] = list.splice(idx, 1)
  list.splice(target, 0, item)
  reindex(list)
  return { next: root, nextPath: [...parent, target] }
}

/** Move a node straight to the very top (highest z) or very bottom (lowest z) of its sibling list. */
export function moveLayerToEdge(
  layers: Layer[],
  path: Path,
  edge: 'top' | 'bottom',
): { next: Layer[]; nextPath: Path } | null {
  if (!path.length) return null
  const parent = path.slice(0, -1)
  const root = clonePathAncestorsForMutation(layers, [parent])
  const idx = path[path.length - 1]
  const list = parent.length === 0 ? root : lookup(root, parent)?.children
  if (!Array.isArray(list) || idx < 0 || idx >= list.length) return null
  const target = edge === 'top' ? list.length - 1 : 0
  if (target === idx) return null
  const [item] = list.splice(idx, 1)
  list.splice(target, 0, item)
  reindex(list)
  return { next: root, nextPath: [...parent, target] }
}

export function cloneTreePreservingSprites(
  nodes: Layer[],
  parentPath: Path = [],
  mutatedParentKeys: Set<string> = new Set(),
): Layer[] {
  return nodes.map((n, idx) => {
    if (n.type === 'group') {
      const p = [...parentPath, idx]
      const children = Array.isArray(n.children)
        ? cloneTreePreservingSprites(n.children, p, mutatedParentKeys)
        : []
      if (Array.isArray(n.children) && !mutatedParentKeys.has(pathKey(p))) {
        cloneGroupSpriteCache(n.children, children)
      }
      return {
        ...n,
        color: Array.isArray(n.color) ? [...n.color] : n.color,
        children,
      }
    }
    return {
      ...n,
      color: Array.isArray(n.color) ? [...n.color] : n.color,
    }
  })
}

/** Duplicate one or more layers/groups directly above each original in its sibling array. */
export function duplicateLayerPaths(
  layers: Layer[],
  rawPaths: Path[],
): { next: Layer[]; duplicatedPaths: Path[] } | null {
  const unique = new Map<string, Path>()
  for (const p of rawPaths) if (p.length) unique.set(pathKey(p), p)
  const pruned = [...unique.values()].filter(
    (p) => ![...unique.values()].some((other) => !pathsEqual(other, p) && isAncestorPath(other, p)),
  )
  if (!pruned.length) return null

  const byParent = new Map<string, { parent: Path; indices: number[] }>()
  for (const p of pruned) {
    const parent = p.slice(0, -1)
    const pk = pathKey(parent)
    const entry = byParent.get(pk) || { parent, indices: [] }
    entry.indices.push(p[p.length - 1])
    byParent.set(pk, entry)
  }

  const groups = [...byParent.values()].sort((a, b) => b.parent.length - a.parent.length)
  const root = clonePathAncestorsForMutation(
    layers,
    groups.map((g) => g.parent),
  )

  const duplicatedPaths: Path[] = []
  for (const { parent, indices } of groups) {
    const list = parent.length === 0 ? root : lookup(root, parent)?.children
    if (!Array.isArray(list)) continue
    // Insert ascending with offset tracking so copies land immediately above each original
    const asc = [...new Set(indices)].filter((i) => i >= 0 && i < list.length).sort((a, b) => a - b)
    let shift = 0
    for (const origIdx of asc) {
      const realIdx = origIdx + shift
      const copy = cloneTreePreservingSprites([list[realIdx]], [], new Set())[0]
      if (copy.name) {
        const baseName = copy.name.trim()
        if (baseName) {
          copy.name = baseName.endsWith(' 副本')
            ? baseName.slice(0, 80)
            : `${baseName.slice(0, 77)} 副本`
        }
      }
      const insertAt = realIdx + 1
      list.splice(insertAt, 0, copy)
      duplicatedPaths.push([...parent, insertAt])
      shift += 1
    }
    reindex(list)
  }
  return duplicatedPaths.length ? { next: root, duplicatedPaths } : null
}

function colorArrayToHex(c?: number[]): string {
  if (!Array.isArray(c) || c.length < 3) return '#FFFFFF'
  const h = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0')
  return `#${h(c[0])}${h(c[1])}${h(c[2])}`.toUpperCase()
}

function isDarkColorHex(hex: string): boolean {
  const m = hex.match(/^#([0-9a-fA-F]{6})$/)
  if (!m) return false
  const n = parseInt(m[1], 16)
  const r = (n >> 16) & 255
  const g = (n >> 8) & 255
  const b = n & 255
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255 < 0.28
}

function isDarkNodeInk(node: Layer): boolean {
  if (node.is_mask || node.type === 'group') return false
  const nw = (node as { native_word?: number }).native_word
  if (typeof nw === 'number' && nw !== 0) return false
  return isDarkColorHex(colorArrayToHex(node.color))
}

function nodeLabel(node: Layer): string {
  if (node.name && node.name.trim()) return node.name.trim()
  if (node.type === 'group') return `图层组 (${countLayers([node])})`
  const nw = (node as { native_word?: number }).native_word
  if (typeof nw === 'number' && nw !== 0) {
    return `原厂贴纸 #${node.type}`
  }
  return defaultLayerLabel(node)
}

function sampleTopColors(node: Layer, max = 5): string[] {
  const counts = new Map<string, number>()
  const walk = (n: Layer, budget: { left: number }) => {
    if (budget.left <= 0 || !n || n.hidden) return
    if (n.type === 'group' && Array.isArray(n.children)) {
      const step = Math.max(1, Math.floor(n.children.length / 80))
      for (let i = 0; i < n.children.length && budget.left > 0; i += step) {
        walk(n.children[i], budget)
      }
      return
    }
    if (n.is_mask || (n as { native_word?: number }).native_word) return
    if ((n.alpha ?? 255) < 20) return
    budget.left -= 1
    const hex = colorArrayToHex(n.color)
    counts.set(hex, (counts.get(hex) || 0) + 1)
  }
  walk(node, { left: 160 })
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, max)
    .map(([hex]) => hex)
}

function NodeThumbBox({
  node,
  isGroup,
  isExpanded,
  onToggleExpand,
  onPeekStart,
  onPeekEnd,
}: {
  node: Layer
  isGroup: boolean
  isExpanded: boolean
  onToggleExpand?: () => void
  onPeekStart: (node: Layer, anchorRect: DOMRect) => void
  onPeekEnd: () => void
}) {
  const [src, setSrc] = useState<string | null>(() => getCachedNodePreview(node, false))
  useEffect(() => {
    const cached = getCachedNodePreview(node, false)
    if (cached) {
      setSrc(cached)
      return
    }
    let alive = true
    const raf = requestAnimationFrame(() => {
      void renderLayerNodePreview(node, 48).then((url) => {
        if (alive) setSrc(url ?? null)
      })
    })
    return () => {
      alive = false
      cancelAnimationFrame(raf)
    }
  }, [node])

  if (isGroup) {
    return (
      <button
        type="button"
        className="fl-bm-thumb-box is-group"
        aria-label={isExpanded ? '折叠图层组（悬停查看大图预览）' : '展开图层组（悬停查看大图预览）'}
        onClick={(e) => {
          e.stopPropagation()
          onToggleExpand?.()
        }}
        onMouseEnter={(e) => onPeekStart(node, e.currentTarget.getBoundingClientRect())}
        onMouseLeave={onPeekEnd}
      >
        {src ? (
          <img src={src} alt="" draggable={false} />
        ) : (
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M2 4.5A1.5 1.5 0 0 1 3.5 3h3l1.3 1.5h4.7A1.5 1.5 0 0 1 14 6v5.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5v-7Z" />
          </svg>
        )}
        <span className="fl-bm-group-stack-pip" aria-hidden="true" />
      </button>
    )
  }

  const nw = (node as { native_word?: number }).native_word
  if (typeof nw === 'number' && nw === 0x8000) {
    return (
      <span
        className="fl-bm-thumb-box is-decal"
        onMouseEnter={(e) => onPeekStart(node, e.currentTarget.getBoundingClientRect())}
        onMouseLeave={onPeekEnd}
      >
        {src ? <img src={src} alt="" draggable={false} /> : <span className="fl-ed3d-layer-swatch" />}
      </span>
    )
  }

  const darkInk = isDarkNodeInk(node)
  return (
    <span
      className={`fl-bm-thumb-box is-leaf${node.is_mask ? ' is-mask' : ''}${darkInk ? ' is-dark-ink' : ''}`}
      onMouseEnter={(e) => onPeekStart(node, e.currentTarget.getBoundingClientRect())}
      onMouseLeave={onPeekEnd}
    >
      {src ? (
        <img src={src} alt="" draggable={false} />
      ) : (
        <span
          className={`fl-ed3d-layer-swatch${node.is_mask ? ' is-mask' : ''}`}
          style={!node.is_mask ? { background: colorArrayToHex(node.color) } : undefined}
        />
      )}
      {node.is_mask && <span className="fl-bm-mask-pip" aria-hidden="true" />}
    </span>
  )
}

interface FlatTreeRow {
  visualIndex: number
  path: Path
  key: string
  node: Layer
  depth: number
  isGroup: boolean
  isExpanded: boolean
  leafCount: number
  parentKey: string
  rootKey: string
  ancestorKeys: string[]
  /** For each depth level d (0-based -> depth d+1), true if a sibling continues below this row */
  hasMoreAtDepth: boolean[]
}

export interface BranchedLayerTreeProps {
  sectionKey?: string
  layers: Layer[]
  selectedPath: Path | null
  selectedPaths: Path[]
  onSelect: (primary: Path | null, multi: Path[]) => void
  onToggleHidden: (path: Path) => void
  onDeletePaths: (paths: Path[]) => void
  onRenamePath: (path: Path, name: string) => void
  onGroupPaths: (paths: Path[]) => void
  onUngroupPath: (path: Path) => void
  onNudgePath: (path: Path, dir: 'up' | 'down') => void
  onRelocatePaths?: (sources: Path[], target: Path | null, mode: ShredderDropMode) => void
  onRowContextMenu?: (row: { path: Path; node: Layer; isGroup: boolean }, e: ReactMouseEvent) => void
  onRecolorSelection?: () => void
  onLocateSelection?: () => void
  renameRequest?: { path: Path; seq: number } | null
  onRenameRequestHandled?: () => void
  canRecolor?: boolean
  emptyHint?: string
}

export const BranchedLayerTree = memo(function BranchedLayerTree({
  sectionKey,
  layers,
  selectedPath,
  selectedPaths,
  onSelect,
  onToggleHidden,
  onDeletePaths,
  onRenamePath,
  onGroupPaths,
  onUngroupPath,
  onNudgePath,
  onRelocatePaths,
  onRowContextMenu,
  onRecolorSelection,
  onLocateSelection,
  renameRequest,
  onRenameRequestHandled,
  canRecolor = false,
  emptyHint = '本面暂无图层，点左侧悬浮图形条或从「贴图库」一键贴入',
}: BranchedLayerTreeProps) {
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(() => new Set())
  const [hoveredKey, setHoveredKey] = useState<string | null>(null)
  const [editingKey, setEditingKey] = useState<string | null>(null)
  const [editingDraft, setEditingDraft] = useState('')
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [recentExpandKey, setRecentExpandKey] = useState<string | null>(null)
  const shapeCatalogVer = useShapeCatalogVersion()
  const [scrollTop, setScrollTop] = useState(0)
  const [viewportHeight, setViewportHeight] = useState(420)
  const [peek, setPeek] = useState<{
    node: Layer
    x: number
    y: number
    src: string | null
    colors: string[]
  } | null>(null)
  const viewportRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const el = viewportRef.current
    if (!el) return
    const sync = () => {
      const h = el.clientHeight
      if (h > 0) setViewportHeight((prev) => (prev === h ? prev : h))
    }
    sync()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(sync)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const listContentRef = useRef<HTMLDivElement>(null)
  const collapsedDuringDragRef = useRef<string[]>([])
  const lastClickedKeyRef = useRef<string | null>(null)
  const expandAnimTimerRef = useRef<number | null>(null)
  const peekTimerRef = useRef<number | null>(null)
  const peekLeaveRef = useRef<number | null>(null)
  const peekOpenRef = useRef(false)
  const handledRenameSeqRef = useRef<number>(lastConsumedRenameSeq)
  const prevSectionKeyRef = useRef<string | undefined>(sectionKey)

  const handlePeekStart = useCallback((node: Layer, rect: DOMRect) => {
    if (peekTimerRef.current !== null) window.clearTimeout(peekTimerRef.current)
    if (peekLeaveRef.current !== null) {
      window.clearTimeout(peekLeaveRef.current)
      peekLeaveRef.current = null
    }
    const openNow = () => {
      const cachedLarge = getCachedNodePreview(node, true) || getCachedNodePreview(node, false)
      const paneRight = viewportRef.current?.getBoundingClientRect().right ?? rect.right
      const x = Math.min(window.innerWidth - 240, Math.max(rect.right + 14, paneRight + 10))
      const y = Math.max(14, Math.min(window.innerHeight - 256, rect.top - 48))
      peekOpenRef.current = true
      setPeek({ node, x, y, src: cachedLarge, colors: sampleTopColors(node, 5) })
      void renderLayerNodePreview(node, 416).then((hd) => {
        if (!hd) return
        setPeek((cur) => (cur && cur.node === node ? { ...cur, src: hd } : cur))
      })
    }
    if (peekOpenRef.current) {
      openNow()
    } else {
      peekTimerRef.current = window.setTimeout(openNow, 130)
    }
  }, [])

  const handlePeekEnd = useCallback(() => {
    if (peekTimerRef.current !== null) {
      window.clearTimeout(peekTimerRef.current)
      peekTimerRef.current = null
    }
    if (peekLeaveRef.current !== null) window.clearTimeout(peekLeaveRef.current)
    peekLeaveRef.current = window.setTimeout(() => {
      peekLeaveRef.current = null
      peekOpenRef.current = false
      setPeek(null)
    }, 85)
  }, [])

  const clearPeekNow = useCallback(() => {
    if (peekTimerRef.current !== null) {
      window.clearTimeout(peekTimerRef.current)
      peekTimerRef.current = null
    }
    if (peekLeaveRef.current !== null) {
      window.clearTimeout(peekLeaveRef.current)
      peekLeaveRef.current = null
    }
    peekOpenRef.current = false
    setPeek(null)
  }, [])

  useEffect(() => {
    return () => {
      if (peekTimerRef.current !== null) window.clearTimeout(peekTimerRef.current)
      if (peekLeaveRef.current !== null) window.clearTimeout(peekLeaveRef.current)
      peekOpenRef.current = false
    }
  }, [])

  useEffect(() => {
    if (!peek) return
    const containsNode = (nodes: Layer[], target: Layer): boolean => {
      for (const n of nodes) {
        if (n === target) return true
        if (n.type === 'group' && Array.isArray(n.children) && containsNode(n.children, target)) return true
      }
      return false
    }
    if (!containsNode(layers, peek.node)) {
      clearPeekNow()
    }
  }, [layers, peek, clearPeekNow])

  const selectedKey = pathKey(selectedPath)
  const selectedSet = useMemo(() => {
    const s = new Set<string>()
    for (const p of selectedPaths) s.add(pathKey(p))
    if (selectedKey) s.add(selectedKey)
    return s
  }, [selectedPaths, selectedKey])

  // Auto-expand ancestors whenever selectedPath jumps inside a collapsed group
  useEffect(() => {
    if (!selectedPath || selectedPath.length <= 1) return
    setExpandedKeys((prev) => {
      let changed = false
      const next = new Set(prev)
      for (let d = 1; d < selectedPath.length; d++) {
        const ak = pathKey(selectedPath.slice(0, d))
        if (!next.has(ak)) {
          next.add(ak)
          changed = true
        }
      }
      return changed ? next : prev
    })
  }, [selectedKey])

  // Reset transient inline rename, search filter & scroll when switching active section
  useEffect(() => {
    if (prevSectionKeyRef.current === sectionKey) return
    prevSectionKeyRef.current = sectionKey
    lastClickedKeyRef.current = null
    setExpandedKeys(new Set())
    setEditingKey(null)
    setEditingDraft('')
    setSearchOpen(false)
    setSearchQuery('')
    setScrollTop(0)
    if (viewportRef.current) viewportRef.current.scrollTop = 0
    clearPeekNow()
  }, [sectionKey, clearPeekNow])

  // Trigger inline rename when requested externally (e.g. context menu) — deduplicated so remounts never replay
  useEffect(() => {
    if (!renameRequest || !renameRequest.path.length) return
    if (
      renameRequest.seq === handledRenameSeqRef.current ||
      renameRequest.seq <= lastConsumedRenameSeq
    ) {
      return
    }
    handledRenameSeqRef.current = renameRequest.seq
    lastConsumedRenameSeq = renameRequest.seq
    onRenameRequestHandled?.()
    const targetNode = lookup(layers, renameRequest.path)
    if (!targetNode) return
    if (renameRequest.path.length > 1) {
      setExpandedKeys((prev) => {
        const next = new Set(prev)
        let changed = false
        for (let d = 1; d < renameRequest.path.length; d++) {
          const ak = pathKey(renameRequest.path.slice(0, d))
          if (!next.has(ak)) {
            next.add(ak)
            changed = true
          }
        }
        return changed ? next : prev
      })
    }
    setEditingKey(pathKey(renameRequest.path))
    setEditingDraft(nodeLabel(targetNode))
  }, [renameRequest, layers, onRenameRequestHandled])

  const normalizedQuery = searchQuery.trim().toLowerCase()
  const isFiltering = normalizedQuery.length > 0

  useEffect(() => {
    setScrollTop(0)
    if (viewportRef.current) viewportRef.current.scrollTop = 0
  }, [normalizedQuery])

  // Flatten visible tree in top-to-bottom visual order (highest z first) with O(N) single bottom-up pass
  const flatRows = useMemo<FlatTreeRow[]>(() => {
    const matchCache = new WeakMap<Layer, boolean>()
    const leafCountCache = new WeakMap<Layer, number>()

    const precompute = (nodes: Layer[]): { anyMatch: boolean; leaves: number } => {
      let anyMatch = false
      let leaves = 0
      for (let i = 0; i < nodes.length; i++) {
        const node = nodes[i]
        if (node.type === 'group' && Array.isArray(node.children)) {
          const sub = precompute(node.children)
          leafCountCache.set(node, sub.leaves)
          leaves += sub.leaves
          if (isFiltering) {
            const selfMatch = sub.anyMatch || nodeLabel(node).toLowerCase().includes(normalizedQuery)
            matchCache.set(node, selfMatch)
            if (selfMatch) anyMatch = true
          }
        } else {
          leaves += 1
          if (isFiltering) {
            const selfMatch = nodeLabel(node).toLowerCase().includes(normalizedQuery)
            matchCache.set(node, selfMatch)
            if (selfMatch) anyMatch = true
          }
        }
      }
      return { anyMatch, leaves }
    }

    if (isFiltering || layers.some((n) => n.type === 'group')) {
      precompute(layers)
    }

    const rows: FlatTreeRow[] = []

    const walk = (
      nodes: Layer[],
      parentPath: Path,
      depth: number,
      rootKey: string,
      ancestorKeys: string[],
      ancestorHasMore: boolean[],
    ) => {
      const visibleIndices: number[] = []
      for (let i = nodes.length - 1; i >= 0; i--) {
        if (!isFiltering || matchCache.get(nodes[i])) {
          visibleIndices.push(i)
        }
      }
      for (let pos = 0; pos < visibleIndices.length; pos++) {
        const i = visibleIndices[pos]
        const node = nodes[i]
        const path = [...parentPath, i]
        const key = pathKey(path)
        const isGroup = node.type === 'group' && Array.isArray(node.children)
        const isExpanded = isGroup && (isFiltering || expandedKeys.has(key))
        const hasMoreSibling = pos < visibleIndices.length - 1
        const nextHasMore = depth > 0 ? [...ancestorHasMore, hasMoreSibling] : []
        const effectiveRoot = depth === 0 ? key : rootKey

        rows.push({
          visualIndex: rows.length,
          path,
          key,
          node,
          depth,
          isGroup,
          isExpanded,
          leafCount: isGroup ? (leafCountCache.get(node) ?? countLayers([node])) : 1,
          parentKey: pathKey(parentPath),
          rootKey: effectiveRoot,
          ancestorKeys,
          hasMoreAtDepth: nextHasMore,
        })

        if (isExpanded && node.children.length > 0) {
          walk(
            node.children,
            path,
            depth + 1,
            effectiveRoot,
            [...ancestorKeys, key],
            nextHasMore,
          )
        }
      }
    }
    walk(layers, [], 0, '', [], [])
    return rows
  }, [layers, expandedKeys, isFiltering, normalizedQuery, shapeCatalogVer])

  const flatByKey = useMemo(() => {
    const map = new Map<string, FlatTreeRow>()
    for (const r of flatRows) map.set(r.key, r)
    return map
  }, [flatRows])

  // Precompute active visual index & exact path in O(1) via flatByKey for Branched Menu ink trace highlighting
  const activeTrace = useMemo(() => {
    if (!selectedKey) return null
    const row = flatByKey.get(selectedKey)
    if (!row) return null
    return {
      visualIndex: row.visualIndex,
      key: row.key,
      path: row.path,
      rootKey: row.rootKey,
      depth: row.depth,
      ancestorSet: new Set(row.ancestorKeys),
    }
  }, [flatByKey, selectedKey])

  const hoverTrace = useMemo(() => {
    if (!hoveredKey) return null
    const row = flatByKey.get(hoveredKey)
    if (!row) return null
    return {
      visualIndex: row.visualIndex,
      key: row.key,
      depth: row.depth,
      rootKey: row.rootKey,
      ancestorSet: new Set(row.ancestorKeys),
    }
  }, [flatByKey, hoveredKey])

  // Single gliding outer rail position (React Bits Micro Branched Menu signature fluid indicator)
  const activeRootVisualIndex = useMemo(() => {
    if (!activeTrace) return -1
    return flatByKey.get(activeTrace.rootKey)?.visualIndex ?? -1
  }, [activeTrace, flatByKey])

  const hasAnyGroup = useMemo(() => layers.some((n) => n.type === 'group'), [layers])
  const selectedNode = useMemo(() => lookup(layers, selectedPath), [layers, selectedPath])

  // Can we group the current selection? Yes if >= 2 sibling items (or 1 non-group item to wrap into a folder)
  const canGroup = useMemo(() => {
    const activeList = selectedPaths.length ? selectedPaths : selectedPath ? [selectedPath] : []
    if (activeList.length === 0) return false
    const pk = pathKey(activeList[0].slice(0, -1))
    if (!activeList.every((p) => pathKey(p.slice(0, -1)) === pk)) return false
    if (activeList.length >= 2) return true
    const only = lookup(layers, activeList[0])
    return !!only && only.type !== 'group'
  }, [layers, selectedPath, selectedPaths])

  const canUngroup = !!selectedPath && selectedNode?.type === 'group'

  useEffect(() => {
    return () => {
      if (expandAnimTimerRef.current !== null) window.clearTimeout(expandAnimTimerRef.current)
    }
  }, [])

  const toggleExpand = useCallback((key: string) => {
    setExpandedKeys((prev) => {
      const next = new Set(prev)
      if (next.has(key)) {
        next.delete(key)
      } else {
        next.add(key)
        setRecentExpandKey(key)
        if (expandAnimTimerRef.current !== null) window.clearTimeout(expandAnimTimerRef.current)
        expandAnimTimerRef.current = window.setTimeout(() => setRecentExpandKey(null), 280)
      }
      return next
    })
  }, [])

  const toggleAllGroups = useCallback(() => {
    if (expandedKeys.size > 0) {
      setExpandedKeys(new Set())
      return
    }
    const all = new Set<string>()
    layers.forEach((n, idx) => {
      if (n.type === 'group') all.add(String(idx))
    })
    setExpandedKeys(all)
  }, [expandedKeys.size, layers])

  const shredderItems = useMemo(
    () =>
      flatRows.map((r) => ({
        key: r.key,
        isGroup: r.isGroup,
        isExpanded: r.isExpanded,
        canDrag: Boolean(onRelocatePaths) && editingKey !== r.key,
        canDropInside: r.isGroup,
        ancestorKeys: r.ancestorKeys,
      })),
    [editingKey, flatRows, onRelocatePaths],
  )

  const resolveDragKeys = useCallback(
    (sourceKey: string) => {
      const candidates = selectedSet.has(sourceKey) ? [...selectedSet] : [sourceKey]
      const validPaths = candidates
        .map((k) => flatByKey.get(k)?.path)
        .filter((p): p is Path => Boolean(p && p.length))
      // Prune descendants of already-dragged ancestors so group + child aren't duplicated
      const independent = validPaths.filter(
        (p) => !validPaths.some((other) => !pathsEqual(other, p) && isAncestorPath(other, p)),
      )
      return independent.length ? independent.map((p) => pathKey(p)) : [sourceKey]
    },
    [flatByKey, selectedSet],
  )

  const handleDragActivate = useCallback(
    (sourceKey: string, dragKeys: string[]) => {
      clearPeekNow()
      if (!selectedSet.has(sourceKey)) {
        const srcRow = flatByKey.get(sourceKey)
        if (srcRow) onSelect(srcRow.path, [srcRow.path])
      }
      // Temporarily collapse all expanded groups in the drag selection so siblings part cleanly
      const toCollapse = dragKeys.filter((k) => {
        const row = flatByKey.get(k)
        return Boolean(row?.isGroup && row.isExpanded)
      })
      collapsedDuringDragRef.current = toCollapse
      if (toCollapse.length) {
        setExpandedKeys((prev) => {
          const next = new Set(prev)
          for (const k of toCollapse) next.delete(k)
          return next
        })
      }
    },
    [clearPeekNow, flatByKey, onSelect, selectedSet],
  )

  const handleCommitDrop = useCallback(
    (dragKeys: string[], targetKey: string | null, mode: ShredderDropMode) => {
      if (!onRelocatePaths) return
      const sources = dragKeys
        .map((k) => flatByKey.get(k)?.path)
        .filter((p): p is Path => Boolean(p && p.length))
      const target = targetKey ? flatByKey.get(targetKey)?.path ?? null : null
      if (!sources.length) return
      onRelocatePaths(sources, target, mode)
    },
    [flatByKey, onRelocatePaths],
  )

  const handleDragFinish = useCallback((committed: boolean) => {
    const restoreKeys = collapsedDuringDragRef.current
    collapsedDuringDragRef.current = []
    if (!committed && restoreKeys.length) {
      setExpandedKeys((prev) => {
        const next = new Set(prev)
        for (const k of restoreKeys) next.add(k)
        return next
      })
    }
  }, [])

  const shredder = useShredderReorder({
    items: shredderItems,
    rowHeight: ROW_HEIGHT,
    scrollContainerRef: viewportRef,
    listContentRef,
    disabled: !onRelocatePaths || editingKey !== null || isFiltering,
    allowNestIntoGroup: true,
    resolveDragKeys,
    onDragActivate: handleDragActivate,
    onCommitDrop: handleCommitDrop,
    onDragFinish: handleDragFinish,
  })

  const draggedKeySet = useMemo(
    () => new Set(shredder.dragPreview?.dragKeys || []),
    [shredder.dragPreview],
  )

  const handleRowClick = useCallback(
    (row: FlatTreeRow, e: ReactMouseEvent) => {
      if (editingKey === row.key || shredder.recentlyDragged()) return
      const isCtrl = e.ctrlKey || e.metaKey
      const isShift = e.shiftKey

      if (isShift && lastClickedKeyRef.current) {
        const aIdx = flatByKey.get(lastClickedKeyRef.current)?.visualIndex ?? -1
        const bIdx = row.visualIndex
        if (aIdx >= 0 && bIdx >= 0) {
          const lo = Math.min(aIdx, bIdx)
          const hi = Math.max(aIdx, bIdx)
          // Keep range cleanly inside the same parent level so grouping always works predictably
          const rangePaths = flatRows
            .slice(lo, hi + 1)
            .filter((r) => r.parentKey === row.parentKey)
            .map((r) => r.path)
          onSelect(row.path, rangePaths.length ? rangePaths : [row.path])
          return
        }
      }

      if (isCtrl) {
        const nextMap = new Map<string, Path>()
        for (const p of selectedPaths) nextMap.set(pathKey(p), p)
        if (selectedPath) nextMap.set(pathKey(selectedPath), selectedPath)
        if (nextMap.has(row.key)) {
          nextMap.delete(row.key)
        } else {
          nextMap.set(row.key, row.path)
        }
        const nextList = [...nextMap.values()]
        lastClickedKeyRef.current = row.key
        onSelect(nextList[nextList.length - 1] || null, nextList)
        return
      }

      lastClickedKeyRef.current = row.key
      onSelect(row.path, [row.path])
    },
    [editingKey, flatByKey, flatRows, onSelect, selectedPath, selectedPaths, shredder],
  )

  const commitRename = useCallback(() => {
    if (!editingKey) return
    const target = flatByKey.get(editingKey)
    const clean = editingDraft.trim().slice(0, 80)
    if (target && clean) {
      onRenamePath(target.path, clean)
    }
    setEditingKey(null)
    setEditingDraft('')
  }, [editingDraft, editingKey, flatByKey, onRenamePath])

  // Virtual window calculation
  const totalRows = flatRows.length
  const viewH = viewportHeight > 0 ? viewportHeight : 420
  const maxScrollTop = Math.max(0, totalRows * ROW_HEIGHT - viewH)
  const effectiveScrollTop = Math.min(scrollTop, maxScrollTop)
  const startRow = Math.max(0, Math.floor(effectiveScrollTop / ROW_HEIGHT) - 6)
  const endRow = Math.min(totalRows, Math.ceil((effectiveScrollTop + viewH) / ROW_HEIGHT) + 6)
  const topPad = startRow * ROW_HEIGHT
  const bottomPad = Math.max(0, (totalRows - endRow) * ROW_HEIGHT)
  const visibleSlice = flatRows.slice(startRow, endRow)

  const multiCount = selectedSet.size
  const isReordering = Boolean(shredder.draggingKey)
  const dragSourceRow = shredder.dragPreview ? flatByKey.get(shredder.dragPreview.sourceKey) ?? null : null
  const dragSourceSrc = dragSourceRow ? getCachedNodePreview(dragSourceRow.node, false) : null
  const dragSourceIndex = dragSourceRow ? dragSourceRow.visualIndex : -1
  const showSlotGuide =
    isReordering &&
    shredder.dropIntent &&
    shredder.dropIntent.mode !== 'inside' &&
    !shredder.dropIntent.toRoot &&
    shredder.dropIntent.slotIndex !== dragSourceIndex
  const slotGuideY = showSlotGuide
    ? shredder.dropIntent!.slotIndex * ROW_HEIGHT +
      (shredder.dropIntent!.slotIndex > dragSourceIndex ? ROW_HEIGHT - 1 : -1)
    : 0

  return (
    <div className={`fl-bm-root${isReordering ? ' is-reordering' : ''}`}>
      {/* Slim Organize Bar: Search / Group / Ungroup / Reorder / Locate / Delete / Recolor / Collapse */}
      <div className="fl-bm-toolbar">
        <span className="fl-bm-sel-meta">
          {multiCount > 1 ? `已选 ${multiCount} 项` : selectedNode?.type === 'group' ? `组 · ${countLayers([selectedNode])} 层` : '组合整理'}
        </span>
        <div className="fl-bm-tool-acts">
          <button
            type="button"
            className={`fl-ed3d-row-act${searchOpen || isFiltering ? ' is-accent' : ''}`}
            aria-label="搜索图层"
            aria-pressed={searchOpen}
            data-tooltip={searchOpen ? '收起图层搜索' : '按名称过滤图层'}
            onClick={() => {
              setSearchOpen((v) => {
                if (v) setSearchQuery('')
                return !v
              })
            }}
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <circle cx="7" cy="7" r="4.5" />
              <path d="m10.5 10.5 3.2 3.2" />
            </svg>
          </button>
          <button
            type="button"
            className="fl-ed3d-row-act"
            disabled={!canGroup}
            aria-label="编为图层组"
            data-tooltip="编组所选图层 (Ctrl+G)"
            onClick={() => {
              const target = selectedPaths.length ? selectedPaths : selectedPath ? [selectedPath] : []
              if (target.length) onGroupPaths(target)
            }}
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M2 4.5A1.5 1.5 0 0 1 3.5 3h3l1.3 1.5h4.7A1.5 1.5 0 0 1 14 6v5.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5v-7Z" />
              <path d="M8 7.2v3.6M6.2 9h3.6" />
            </svg>
          </button>
          <button
            type="button"
            className="fl-ed3d-row-act"
            disabled={!canUngroup}
            aria-label="解散图层组"
            data-tooltip="解组并保留坐标 (Ctrl+Shift+G)"
            onClick={() => {
              if (selectedPath) onUngroupPath(selectedPath)
            }}
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M2 4.5A1.5 1.5 0 0 1 3.5 3h3l1.3 1.5h4.7A1.5 1.5 0 0 1 14 6v5.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5v-7Z" />
              <path d="M6.2 9h3.6" />
            </svg>
          </button>
          <button
            type="button"
            className="fl-ed3d-row-act"
            disabled={!selectedPath}
            aria-label="上移一层"
            data-tooltip="上移层级 (])"
            onClick={() => selectedPath && onNudgePath(selectedPath, 'up')}
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M8 12.5V3.5M4.5 7 8 3.5 11.5 7" />
            </svg>
          </button>
          <button
            type="button"
            className="fl-ed3d-row-act"
            disabled={!selectedPath}
            aria-label="下移一层"
            data-tooltip="下移层级 ([)"
            onClick={() => selectedPath && onNudgePath(selectedPath, 'down')}
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M8 3.5v9M4.5 9 8 12.5 11.5 9" />
            </svg>
          </button>
          {onLocateSelection && (
            <button
              type="button"
              className="fl-ed3d-row-act"
              disabled={!selectedPath}
              aria-label="定位所选图层"
              data-tooltip="闪现定位所选图层 (G)"
              onClick={onLocateSelection}
            >
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="8" cy="8" r="4" />
                <path d="M8 1.5v2.2M8 12.3v2.2M1.5 8h2.2M12.3 8h2.2" />
              </svg>
            </button>
          )}
          <button
            type="button"
            className="fl-ed3d-row-act is-danger"
            disabled={!selectedPath && selectedPaths.length === 0}
            aria-label="删除所选图层"
            data-tooltip="删除所选图层 (Delete)"
            onClick={() => {
              const target = selectedPaths.length ? selectedPaths : selectedPath ? [selectedPath] : []
              if (target.length) onDeletePaths(target)
            }}
          >
            <Icon name="trash" size={12} />
          </button>
          {onRecolorSelection && (
            <button
              type="button"
              className="fl-ed3d-row-act is-accent"
              disabled={!canRecolor || !selectedPath}
              aria-label="按当前色卡重绘所选图层或分组"
              data-tooltip="仅对所选组/层按当前色卡智能重绘"
              onClick={onRecolorSelection}
            >
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M8 2a6 6 0 1 0 0 12 1.7 1.7 0 0 0 1.4-2.6 1.5 1.5 0 0 1 1.2-2.4H12a2 2 0 0 0 2-2A6 6 0 0 0 8 2Z" />
                <circle cx="5.5" cy="7.5" r=".7" fill="currentColor" />
                <circle cx="7.8" cy="5.3" r=".7" fill="currentColor" />
                <circle cx="10.4" cy="6.2" r=".7" fill="currentColor" />
              </svg>
            </button>
          )}
          {hasAnyGroup && (
            <button
              type="button"
              className="fl-ed3d-row-act"
              aria-label={expandedKeys.size > 0 ? '全部折叠分组' : '全部展开分组'}
              data-tooltip={expandedKeys.size > 0 ? '全部折叠' : '全部展开'}
              onClick={toggleAllGroups}
            >
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                {expandedKeys.size > 0 ? (
                  <path d="M4.5 6.5 8 3.5l3.5 3M4.5 12.5 8 9.5l3.5 3" />
                ) : (
                  <path d="M4.5 3.5 8 6.5l3.5-3M4.5 9.5 8 12.5l3.5-3" />
                )}
              </svg>
            </button>
          )}
        </div>
      </div>

      {searchOpen && (
        <div className="fl-bm-search-bar">
          <svg className="fl-bm-search-ico" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <circle cx="7" cy="7" r="4.5" />
            <path d="m10.5 10.5 3.2 3.2" />
          </svg>
          <input
            type="text"
            className="fl-bm-search-input"
            autoFocus
            value={searchQuery}
            placeholder="按名称搜索图层…"
            aria-label="按名称过滤图层"
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault()
                e.stopPropagation()
                e.nativeEvent.stopImmediatePropagation()
                if (searchQuery) setSearchQuery('')
                else setSearchOpen(false)
              }
            }}
          />
          {isFiltering && (
            <span className="fl-bm-search-count dot-num">{totalRows}</span>
          )}
          <button
            type="button"
            className="fl-ed3d-row-act"
            aria-label={searchQuery ? '清空搜索' : '关闭搜索'}
            onClick={() => {
              if (searchQuery) setSearchQuery('')
              else setSearchOpen(false)
            }}
          >
            <Icon name="close" size={11} />
          </button>
        </div>
      )}

      {/* Virtualized Branched Menu Tree Viewport */}
      <div
        ref={viewportRef}
        className="fl-ed3d-layer-viewport fl-bm-viewport"
        onScroll={(e) => {
          clearPeekNow()
          setScrollTop(e.currentTarget.scrollTop)
        }}
        onMouseLeave={() => setHoveredKey(null)}
      >
        {totalRows === 0 ? (
          <div className="fl-ed3d-empty-hint">
            {isFiltering ? `未找到包含「${searchQuery.trim()}」的图层` : emptyHint}
          </div>
        ) : (
          <div
            ref={listContentRef}
            className="fl-bm-list"
            style={{ paddingTop: topPad, paddingBottom: bottomPad, minHeight: totalRows * ROW_HEIGHT }}
          >
            {showSlotGuide && (
              <div
                className="fl-shredder-slot-guide"
                aria-hidden="true"
                style={{ transform: `translate3d(0, ${slotGuideY}px, 0)` }}
              />
            )}
            {/* Single gliding active indicator on far-left rail (React Bits Micro Branched Menu) */}
            {activeRootVisualIndex >= 0 && (
              <div
                className="fl-bm-gliding-rail"
                aria-hidden="true"
                style={{
                  transform: `translate3d(0, ${activeRootVisualIndex * ROW_HEIGHT + 5}px, 0)`,
                  height: ROW_HEIGHT - 10,
                }}
              />
            )}

            {/* Single gliding hover pill backdrop that slides smoothly across rows and nesting depths */}
            <div
              className={`fl-bm-hover-track${hoverTrace && hoverTrace.key !== selectedKey ? ' is-visible' : ''}`}
              aria-hidden="true"
              style={
                hoverTrace
                  ? {
                      transform: `translate3d(0, ${hoverTrace.visualIndex * ROW_HEIGHT + 2.5}px, 0)`,
                      left: hoverTrace.depth === 0 ? 12 : 12 + hoverTrace.depth * 12 + 3,
                    }
                  : undefined
              }
            />

            {visibleSlice.map((row, sliceIdx) => {
              const visualIdx = startRow + sliceIdx
              const isSelected = selectedSet.has(row.key)
              const isPrimary = row.key === selectedKey
              const isHovered = row.key === hoveredKey
              const isInActiveBranch =
                !!activeTrace &&
                row.depth > 0 &&
                activeTrace.rootKey === row.rootKey &&
                visualIdx <= activeTrace.visualIndex
              const isRevealing = !!recentExpandKey && row.parentKey === recentExpandKey

              // Compute compact SVG rail & curved elbow connector geometry (12px step maximizes name room)
              const railW = row.depth === 0 ? 12 : 12 + row.depth * 12 + 3
              const midY = ROW_HEIGHT / 2
              const radius = 5.5
              const displayName = nodeLabel(row.node)

              const isDragGhost = isReordering && draggedKeySet.has(row.key)
              const isDropInside =
                isReordering &&
                shredder.dropIntent?.mode === 'inside' &&
                shredder.dropIntent.targetKey === row.key

              return (
                <div
                  key={row.key}
                  ref={(el) => shredder.registerRowEl(row.key, el)}
                  className={
                    `fl-bm-row` +
                    (row.depth === 0 && row.isGroup ? ' is-section' : '') +
                    (row.depth > 0 ? ' is-leaf' : '') +
                    (isSelected ? ' is-selected' : '') +
                    (isPrimary ? ' is-primary' : '') +
                    (isHovered ? ' is-hovered' : '') +
                    (row.node.hidden ? ' is-hidden' : '') +
                    (isRevealing ? ' is-revealing' : '') +
                    (isDragGhost ? ' fl-shredder-row-ghost' : '') +
                    (isDropInside ? ' fl-shredder-drop-inside' : '')
                  }
                  style={{
                    height: ROW_HEIGHT,
                    animationDelay: isRevealing ? `${Math.min(sliceIdx * 16, 110)}ms` : undefined,
                  }}
                  onPointerDown={(e) => shredder.handleRowPointerDown(row.key, e)}
                  onMouseEnter={() => { if (!isReordering) setHoveredKey(row.key) }}
                  onClick={(e) => handleRowClick(row, e)}
                  onContextMenu={(e) => {
                    if (!onRowContextMenu) return
                    e.preventDefault()
                    e.stopPropagation()
                    if (!selectedSet.has(row.key)) {
                      lastClickedKeyRef.current = row.key
                      onSelect(row.path, [row.path])
                    }
                    onRowContextMenu({ path: row.path, node: row.node, isGroup: row.isGroup }, e)
                  }}
                >
                  {/* Precision Branched Menu SVG Rail & Curved Elbow Connector */}
                  <svg
                    className="fl-bm-svg"
                    width={railW}
                    height={ROW_HEIGHT}
                    viewBox={`0 0 ${railW} ${ROW_HEIGHT}`}
                    aria-hidden="true"
                  >
                    {/* Far-left continuous outer trunk rail */}
                    <line
                      x1="4.5"
                      y1="0"
                      x2="4.5"
                      y2={ROW_HEIGHT}
                      className="fl-bm-rail"
                    />

                    {/* Nested branch trunks and rounded L-elbows */}
                    {row.depth > 0 &&
                      Array.from({ length: row.depth }, (_, dIdx) => {
                        const d = dIdx + 1
                        const tx = 13 + (d - 1) * 12
                        const hasMore = row.hasMoreAtDepth[dIdx]
                        const isSelfDepth = d === row.depth

                        // Exact path-prefix check: does active ink continue vertically down `tx` to a lower sibling at depth `d`?
                        const sameParentPrefix =
                          !!activeTrace &&
                          activeTrace.path.length > d &&
                          row.path.length > d &&
                          row.path.slice(0, d).every((seg, sIdx) => activeTrace.path[sIdx] === seg)
                        const activePassesThrough =
                          isInActiveBranch &&
                          sameParentPrefix &&
                          activeTrace!.path[d] < row.path[d]

                        const isSelfActiveElbow =
                          isSelfDepth &&
                          !!activeTrace &&
                          (activeTrace.key === row.key || activeTrace.ancestorSet.has(row.key))

                        const isSelfHoverElbow =
                          isSelfDepth &&
                          !isSelfActiveElbow &&
                          !!hoverTrace &&
                          hoverTrace.key === row.key

                        if (!isSelfDepth) {
                          return hasMore ? (
                            <g key={d}>
                              <line x1={tx} y1="0" x2={tx} y2={ROW_HEIGHT} className="fl-bm-branch" />
                              {activePassesThrough && (
                                <line x1={tx} y1="0" x2={tx} y2={ROW_HEIGHT} className="fl-bm-branch-active" />
                              )}
                            </g>
                          ) : null
                        }

                        // Self depth: curved elbow into the item capsule
                        const elbowPath = `M ${tx} 0 V ${midY - radius} Q ${tx} ${midY} ${tx + radius} ${midY} H ${railW - 1.5}`
                        const tailLine = hasMore ? (
                          <line x1={tx} y1={midY - radius} x2={tx} y2={ROW_HEIGHT} className="fl-bm-branch" />
                        ) : null

                        return (
                          <g key={d}>
                            {tailLine}
                            <path d={elbowPath} className="fl-bm-branch" />
                            {activePassesThrough && hasMore && (
                              <line x1={tx} y1="0" x2={tx} y2={ROW_HEIGHT} className="fl-bm-branch-active" />
                            )}
                            {isSelfHoverElbow && (
                              <path d={elbowPath} className="fl-bm-branch-hover" />
                            )}
                            {isSelfActiveElbow && (
                              <path d={elbowPath} className="fl-bm-branch-active" />
                            )}
                          </g>
                        )
                      })}
                  </svg>

                  {/* Item Capsule Pill */}
                  <div className={`fl-bm-pill${row.isGroup ? ' is-group-pill' : ''}`}>
                    <NodeThumbBox
                      node={row.node}
                      isGroup={row.isGroup}
                      isExpanded={row.isExpanded}
                      onToggleExpand={() => toggleExpand(row.key)}
                      onPeekStart={handlePeekStart}
                      onPeekEnd={handlePeekEnd}
                    />

                    {editingKey === row.key ? (
                      <input
                        className="fl-bm-rename-input"
                        autoFocus
                        maxLength={80}
                        value={editingDraft}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => setEditingDraft(e.target.value)}
                        onBlur={commitRename}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault()
                            e.stopPropagation()
                            commitRename()
                          } else if (e.key === 'Escape') {
                            e.preventDefault()
                            e.stopPropagation()
                            e.nativeEvent.stopImmediatePropagation()
                            setEditingKey(null)
                            setEditingDraft('')
                          }
                        }}
                      />
                    ) : (
                      <span
                        className="fl-bm-label"
                        onDoubleClick={(e) => {
                          e.stopPropagation()
                          setEditingKey(row.key)
                          setEditingDraft(displayName)
                        }}
                        data-tooltip={`${displayName} · 双击重命名 · 右键更多操作`}
                      >
                        {displayName}
                      </span>
                    )}

                    {isDropInside ? (
                      <span className="fl-shredder-nest-tag">放入组内</span>
                    ) : row.isGroup ? (
                      <span className="fl-ed3d-layer-cnt dot-num">{row.leafCount}</span>
                    ) : null}

                    <div className="fl-ed3d-layer-acts">
                      <button
                        type="button"
                        className="fl-ed3d-row-act"
                        aria-label={row.node.hidden ? '显示图层' : '隐藏图层'}
                        data-tooltip={row.node.hidden ? '显示' : '隐藏'}
                        onClick={(e) => {
                          e.stopPropagation()
                          onToggleHidden(row.path)
                        }}
                      >
                        <Icon name="eye" size={12} />
                      </button>
                      <button
                        type="button"
                        className="fl-ed3d-row-act is-danger"
                        aria-label="删除图层"
                        data-tooltip="删除"
                        onClick={(e) => {
                          e.stopPropagation()
                          onDeletePaths([row.path])
                        }}
                      >
                        <Icon name="trash" size={11.5} />
                      </button>
                    </div>

                    {row.isGroup && (
                      <button
                        type="button"
                        className={`fl-bm-chev${row.isExpanded ? ' is-open' : ''}`}
                        aria-label={row.isExpanded ? '收起分组' : '展开分组'}
                        onClick={(e) => {
                          e.stopPropagation()
                          toggleExpand(row.key)
                        }}
                      >
                        <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <path d="M4.5 6.5 8 10l3.5-3.5" />
                        </svg>
                      </button>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* Shredder Floating Lifted Card (60fps rAF spring follow + velocity tilt) */}
      {shredder.dragPreview && dragSourceRow && createPortal(
        <div
          ref={shredder.floatingElRef}
          className="fl-shredder-float"
          style={{
            left: shredder.dragPreview.initialLeft + 10,
            top: shredder.dragPreview.initialTop + 2,
            width: Math.max(120, shredder.dragPreview.width - 14),
            height: Math.max(26, shredder.dragPreview.height - 4),
          }}
        >
          <div className="fl-shredder-card">
            <span className="fl-shredder-grip" aria-hidden="true">
              <svg width="10" height="14" viewBox="0 0 10 14" fill="currentColor">
                <circle cx="3" cy="3" r="1.1" /><circle cx="7" cy="3" r="1.1" />
                <circle cx="3" cy="7" r="1.1" /><circle cx="7" cy="7" r="1.1" />
                <circle cx="3" cy="11" r="1.1" /><circle cx="7" cy="11" r="1.1" />
              </svg>
            </span>
            {dragSourceRow.isGroup || dragSourceSrc ? (
              <span className="fl-shredder-thumb">
                {dragSourceSrc ? (
                  <img src={dragSourceSrc} alt="" draggable={false} />
                ) : (
                  <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6">
                    <path d="M2 4.5A1.5 1.5 0 0 1 3.5 3h3l1.3 1.5h4.7A1.5 1.5 0 0 1 14 6v5.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5v-7Z" />
                  </svg>
                )}
              </span>
            ) : (
              <span
                className="fl-shredder-swatch"
                style={{ background: colorArrayToHex(dragSourceRow.node.color) }}
              />
            )}
            <span className="fl-shredder-name">{nodeLabel(dragSourceRow.node)}</span>
            {shredder.dragPreview.count > 1 ? (
              <span className="fl-shredder-count dot-num">+{shredder.dragPreview.count}</span>
            ) : dragSourceRow.isGroup ? (
              <span className="fl-shredder-sub dot-num">{dragSourceRow.leafCount} 层</span>
            ) : null}
          </div>
        </div>,
        document.body,
      )}

      {/* Hover Adaptive Composite Group / Layer Quick-Peek Popover (Warm vertical glide + ±2.2° restrained lean) */}
      {peek && (
        <WarmPeekCard x={peek.x} y={peek.y} className="fl-bm-peek-pop">
          <div
            className={`fl-bm-peek-stage${
              isDarkNodeInk(peek.node) ||
              (peek.node.type === 'group' && peek.colors.length > 0 && peek.colors.every(isDarkColorHex))
                ? ' is-dark-ink'
                : ''
            }`}
          >
            {peek.src ? (
              <img src={peek.src} alt="" draggable={false} />
            ) : (
              <span className="fl-bm-peek-loading">
                <LoadingIndicator label="合成中…" size={14} inline />
              </span>
            )}
          </div>
          <div className="fl-bm-peek-meta">
            <strong>{nodeLabel(peek.node)}</strong>
            <span className="dot-num">
              {peek.node.is_mask ? '蒙版' : `${countLayers([peek.node])} 层`}
            </span>
          </div>
          {peek.colors.length > 0 && (
            <div className="fl-bm-peek-dots" aria-hidden="true">
              {peek.colors.map((c) => (
                <i key={c} style={{ background: c }} />
              ))}
            </div>
          )}
        </WarmPeekCard>
      )}
    </div>
  )
})
