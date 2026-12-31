import { Choice, Info, Range, SelectMenu, SliderReset } from './controls'
import { EXPORT_FORMAT_LABELS, saveFormattedBundle, useExportFormat } from './exportFormat'
import { droppedImage, useImageDrop } from './imageDrop'
import { useModalFocus } from './useModalFocus'
import { useLibraryTarget } from './libraryTargets'
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { api, bytes, blobUrl, inHost, pickGroupSource } from './api'
import { invoke } from '@tauri-apps/api/core'
import { pageAvailable, persist, recall, useApp, type EditorSaveOptions } from './store'
import { Icon, Seg, Switch } from './ui'
import { LoadingIndicator, RollingNumber, SmoothCollapse, WarmPeekCard } from './motion/MicroPrimitives'
import { useShredderReorder, type ShredderDropMode } from './motion/useShredderReorder'
import { clamp, colorHex, ColorPanel, ContextMenu, DEFAULT_HANDLE_PREFS, EditorColorPicker, EditorDock, editorChord, HandleStylePopover, keys, normalizeHandlePrefs, ShortcutHelp, imagePixels, KEY_SHAPES, paletteOf,
  referenceColors, relocateLayers, copyTransformTargets, rgbHex, samplePixel, snapGuides, ToolGlyph, tools, visibleSelection, visitLayers, MAX_CANVAS_ZOOM, MIN_CANVAS_ZOOM,
  useShapeVectors, VectorDefs, VectorLayers, VectorHover, FeatherDefs, wheelPixels, wheelSteps } from './editorTools'
import type { DropMode, EditorKeyBindings, EditorPicker, HandlePrefs, MenuAction, RGB, Tool } from './editorTools'
import { ShapeBank, ShapePreview, shapeDragType } from './ShapeBank'
import { getShapeZhName } from './shapeNamesZh'
import { getCachedNodePreview, renderLayerNodePreview } from './livery3d/liveryAtlasBaker'
import {
  clearDocSnapshots,
  deleteDocSnapshot,
  fingerprintLayers,
  listDocSnapshots,
  saveDocSnapshot,
  type EditorSnapshot,
} from './editorSnapshots'
import { SnapshotTimelineModal } from './SnapshotTimelineModal'
import { ColorClusterPanel, shiftRgbHsl } from './ColorClusterPanel'
import type { Data } from './types'
import {
  countLayers,
  emptySource,
  editorDraftKey as draftKey,
  editorProjectsRemovedEvent,
  flatten,
  label,
  localMatrix,
  lockedPath,
  lookup,
  newDocument,
  nextZ,
  openDocument,
  publishDocument,
  parentMatrix,
  previewFrame,
  viewportPreview,
  reindex,
  selectAt,
  selectStackAt,
  setLocalMatrix,
  selectionBox,
  shiftWorld,
  siblings,
  validName,
} from './editorModel'
import type { Box, CanvasView, HitMap, Layer, Path, Point } from './editorModel'
import { dispatchLivery3DTransfer, sideToSectionId } from './livery3d/liveryApi'
import './editorDelivery.css'

type Frame = {
  layers: Layer[]
  selected: Path | null
  extra?: Path[]
  groupScope?: Path | null
  isolation?: Path[] | null
}
type Readback = { url: string; view: CanvasView }
type SampleReadback = {element:HTMLImageElement;view:CanvasView;url:string;image?:ImageData}
type Draft = {
  doc: string
  revision: number
  session?: string
  standalone?: boolean
  layers: Layer[]
  selected: Path | null
  dirty: boolean
  requestKey?: number
  reference?: { mode: string; asset?: string; x: number; y: number; scale: number; opacity: number; visible: boolean }
}
let handledRequest: object | null = null
function recoveryDraft(request: { source: Data; recoveryRevision?: number }, cache: Draft | null) {
  return cache && request.recoveryRevision != null && cache.doc === request.source.document &&
    cache.revision === request.recoveryRevision ? cache : null
}
const message = (e: unknown) => (e instanceof Error ? e.message : String(e))
const same = (a: Path | null, b: Path | null) => a?.join('.') === b?.join('.')
const silhouettes = new WeakMap<HitMap, Map<number, string>>()
function silhouette(catalog: HitMap, type: number) {
  let paths = silhouettes.get(catalog)
  if (!paths) { paths = new Map(); silhouettes.set(catalog, paths) }
  const old = paths.get(type)
  if (old !== undefined) return old
  const entry = catalog[type]
  if (!entry) return ''
  const [l, b, r, t, encoded] = entry
  const bits = atob(encoded), dx = (r - l) / 32, dy = (t - b) / 32
  const parts: string[] = []
  for (let y = 0; y < 32; y++) {
    const filled = (x:number) => !!(bits.charCodeAt(y * 4 + (x >> 3)) & (128 >> (x % 8)))
    for (let x = 0; x < 32; x++) {
      if (!filled(x)) continue
      const start = x
      while (x < 31 && filled(x + 1)) x++
      const w = (x - start + 1) * dx
      parts.push('M' + (l + start * dx) + ' ' + (b + y * dy) + 'h' + w + 'v' + dy + 'h' + (-w) + 'Z')
    }
  }
  const path = parts.join('')
  paths.set(type,path)
  return path
}
const filters={all:'全部',group:'编组',mask:'蒙版',hidden:'隐藏',locked:'锁定'} as const
type LayerFilter=keyof typeof filters
type LayerFlag='hidden'|'locked'
const alignments = [
  ['左','左对齐','a','M4 4v16m3-12h11m-11 8h7'],
  ['中','水平居中','h','M12 3v18M6 8h12m-9 8h6'],
  ['右','右对齐','d','M20 4v16m-3-12H6m11 8h-7'],
  ['上','顶对齐','w','M4 4h16M8 7v11m8-11v7'],
  ['居中','垂直居中','v','M3 12h18M8 6v12m8-9v6'],
  ['下','底对齐','s','M4 20h16M8 17V6m8 11v-7'],
] as const
type LayerHit = {path: Path; ordinal: number}
type EditorMenu = {anchor:Point; kind:'canvas'|'layer'|'picking'|'pick_only'; hits?:LayerHit[]; error?:string}
const TREE_ROW_HEIGHT = 38
const TREE_OVERSCAN = 8
const numericProps = ['x','y','sx','sy','rot','skew'] as const
type NumericProp = typeof numericProps[number]
const scrubStep: Record<NumericProp,number> = {x:1,y:1,sx:.01,sy:.01,rot:.5,skew:.005}
const transformLabel: Record<NumericProp,string> = {x:'水平位置',y:'垂直位置',sx:'水平缩放',sy:'垂直缩放',rot:'旋转角度',skew:'斜切'}

function sampleGroupTopColors(node: Layer, max = 5): string[] {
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
    if (n.is_mask || (n.alpha ?? 255) < 20) return
    budget.left -= 1
    const c = Array.isArray(n.color) ? n.color : [255, 255, 255]
    const hex = '#' + [c[0], c[1], c[2]].map((v) => Math.max(0, Math.min(255, Math.round(v ?? 255))).toString(16).padStart(2, '0')).join('')
    counts.set(hex, (counts.get(hex) || 0) + 1)
  }
  walk(node, { left: 160 })
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, max).map(([hex]) => hex)
}

function GroupPreviewThumb({
  node,
  onPeekStart,
  onPeekEnd,
}: {
  node: Layer
  onPeekStart: (node: Layer, rect: DOMRect, paneRight: number) => void
  onPeekEnd: () => void
}) {
  const [src, setSrc] = useState<string | null>(() => getCachedNodePreview(node, false))
  useEffect(() => {
    const hit = getCachedNodePreview(node, false)
    if (hit) {
      setSrc(hit)
      return
    }
    let alive = true
    const raf = requestAnimationFrame(() => {
      void renderLayerNodePreview(node, 48).then((url) => {
        if (alive && url) setSrc(url)
      })
    })
    return () => {
      alive = false
      cancelAnimationFrame(raf)
    }
  }, [node])

  return (
    <span
      className="ed-group-thumb"
      aria-hidden="true"
      onMouseEnter={(e) => {
        const el = e.currentTarget
        const r = el.getBoundingClientRect()
        const pane = el.closest('aside, .layer-list')?.getBoundingClientRect()
        onPeekStart(node, r, pane ? pane.right : r.right)
      }}
      onMouseLeave={onPeekEnd}
    >
      {src ? (
        <img src={src} alt="" draggable={false} />
      ) : (
        <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <path d="M2 4.5A1.5 1.5 0 0 1 3.5 3h3l1.3 1.5h4.7A1.5 1.5 0 0 1 14 6v5.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5v-7Z" />
        </svg>
      )}
      <span className="ed-group-stack-pip" />
    </span>
  )
}

function LayerSilhouette({node,catalog,vector,definition,soft}: {
  node:Layer;catalog:HitMap;vector?:string;definition?:string;soft?:string
}) {
  const word = Number(node.type)
  const entry = catalog[word]
  if (!entry) return <span className="ed-layer-thumb" aria-hidden="true" />
  const [left, bottom, right, top] = entry
  const padding = Math.max(right-left, top-bottom) * .12
  const opacity = node.is_mask ? 1 : (node.alpha ?? 255) / 255
  return <svg className={'ed-layer-thumb' + (node.is_mask ? ' mask' : '')}
    viewBox={[left-padding, -top-padding, right-left+2*padding, top-bottom+2*padding].join(' ')}
    aria-hidden="true">
    <g transform="scale(1 -1)" mask={soft&&`url(#${soft})`} opacity={opacity}>
      {definition
        ? <use href={definition} shapeRendering="geometricPrecision" fill={node.is_mask ? 'currentColor' : colorHex(node.color)}/>
        : <path d={vector??silhouette(catalog,word)} shapeRendering="geometricPrecision" fill={node.is_mask ? 'currentColor' : colorHex(node.color)}/>}
    </g>
  </svg>
}
const selections = (frame: Frame) => frame.selected ? [frame.selected, ...(frame.extra || [])] : []
const covers = (a: Path, b: Path) => a.length <= b.length && a.every((n, i) => b[i] === n)
function independent(paths: Path[]) {
  return paths.filter(path => !paths.some(other => other.length < path.length && covers(other, path)))
}
const readCache = (): Draft | null => {
  try {
    return JSON.parse(localStorage.getItem(draftKey) ?? 'null')
  } catch {
    return null
  }
}
function Button({
  children,
  onClick,
  disabled,
  title,
  'data-tooltip': tooltip,
  active,
  className,
}: {
  children: React.ReactNode
  onClick: () => void
  disabled?: boolean
  title?: string
  'data-tooltip'?: string
  active?: boolean
  className?: string
}) {
  return (
    <button
      type="button"
      className={'btn-secondary' + (active ? ' active' : '') + (className ? ' ' + className : '')}
      onClick={onClick}
      disabled={disabled}
      aria-pressed={active}
      data-tooltip={tooltip??title}
    >
      {children}
    </button>
  )
}
let meshPromise: Promise<HitMap> | undefined
function meshCatalog() {
  return (meshPromise ??= fetch('/editor-hit.json').then((r) => {
    if (!r.ok) throw Error('无法加载图层选择几何')
    return r.json()
  }))
}
export function Editor() {
  const {
    notify,
    go,
    editorRequest,
    recoverySession,
    pickLibraryGroups,
    openLibrarySaves,
    openProject,
    caps,
    settings,
    project,
    trackJob,
    addItem,
    items,
    jobs,
    page,
    setEditorWorkspace,
    saveWorkspace,
    saveEditor,
  } = useApp()
  const canLivery3D = pageAvailable('livery3d', settings)
  const canLibrary = pageAvailable('library', settings)
  const pageRef = useRef(page)
  pageRef.current = page
  const projectIdRef = useRef(project?.id)
  projectIdRef.current = project?.id
  const [doc, setDoc] = useState<Data | null>(null),
    [model, setModel] = useState<Frame>({ layers: [], selected: null }),
    [catalog, setCatalog] = useState<HitMap>({})
  const [draftCached, setDraftCached] = useState(true)
  const [colorPicker,setColorPicker]=useState<EditorPicker|null>(null)
  useLayoutEffect(()=>{setColorPicker(null)},[page,doc?.id])
  const [previewError, setPreviewError] = useState('')
  const [dirty, setDirty] = useState(false),
    [busy, setBusy] = useState(false),
    [conflict, setConflict] = useState(false),
    [sourceConflict, setSourceConflict] = useState<Data | null>(null),
    [revisionError, setRevisionError] = useState('')
  const [pending, setPending] = useState<Data | null>(null),
    [publish, setPublish] = useState(false),
    [name, setName] = useState('FLedit'),
    [nameError, setNameError] = useState('')
  const [pendingName, setPendingName] = useState('')
  const [sessionDraft, setSessionDraft] = useState<{ cache: Draft; document: Data; next: Data } | null>(null)
  const [switchingDocument, setSwitchingDocument] = useState(false)
  const pendingSplitReference = pending?.kind === 'split_reference'
  const [exportFormat, setExportFormat] = useExportFormat()
  const saveDialog = useRef<HTMLDivElement>(null)
  useModalFocus(saveDialog, page === '06' && (publish || !!pending || !!sessionDraft), () => {
    if (busy || switchingDocument) return
    if (sessionDraft) return
    if (pending) setPending(null)
    else setPublish(false)
  })
  const [grid, setGrid] = useState(true),
    [sym, setSym] = useState(false),
    [fold, setFold] = useState<Set<string>>(new Set()),
    [preview, setPreview] = useState<Readback|null>(null),
    [rendering, setRendering] = useState(false)
  const [peek, setPeek] = useState(false)
  const [stickyPeek,setStickyPeek]=useState(false)
  const [hideHandles, setHideHandles] = useState(false)
  const [handlePrefs, setHandlePrefs] = useState<HandlePrefs>(() =>
    normalizeHandlePrefs(recall('editor.handlePrefs', DEFAULT_HANDLE_PREFS)),
  )
  const [draggingHandle, setDraggingHandle] = useState(false)
  const updateHandlePrefs = (next: HandlePrefs) => {
    const clean = normalizeHandlePrefs(next)
    setHandlePrefs(clean)
    persist('editor.handlePrefs', clean)
  }
  const [selectionLocked, setSelectionLocked] = useState(false)
  const [hotbarPos, setHotbarPos] = useState<{ x: number; y: number; orient: 'v' | 'h' }>(() => {
    try {
      const raw = localStorage.getItem('editor.hotbarPos')
      if (raw) {
        const p = JSON.parse(raw)
        if (typeof p?.x === 'number' && typeof p?.y === 'number' && (p.orient === 'v' || p.orient === 'h')) {
          return { x: clamp(p.x, 0, 1), y: clamp(p.y, 0, 1), orient: p.orient }
        }
      }
      const legacyRaw = localStorage.getItem('editor.hotbarEdge')
      const legacy = legacyRaw ? JSON.parse(legacyRaw) : 'left'
      if (legacy === 'right') return { x: 1, y: 0.5, orient: 'v' }
      if (legacy === 'top') return { x: 0.5, y: 0, orient: 'h' }
      if (legacy === 'bottom') return { x: 0.5, y: 1, orient: 'h' }
      return { x: 0, y: 0.5, orient: 'v' }
    } catch {
      return { x: 0, y: 0.5, orient: 'v' }
    }
  })
  const hotbarEl = useRef<HTMLDivElement>(null)
  const hotbarFlipFrom = useRef<{ rect: DOMRect; orient: 'v' | 'h' } | null>(null)
  const [hotbarFloat, setHotbarFloat] = useState<{ x: number; y: number; orient: 'v' | 'h' } | null>(null)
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
  const [hotbarLanding, setHotbarLanding] = useState<HotbarLanding | null>(null)
  const hotbarDrag = useRef<{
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
    const minX = 10
    const minY = 46
    const maxX = Math.max(minX, wrapW - w - 10)
    const maxY = Math.max(minY, wrapH - h - 58)
    const cx = clamp(fx, minX, maxX)
    const cy = clamp(fy, minY, maxY)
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
    const nx = clamp((landX - minX) / availW, 0, 1)
    const ny = clamp((landY - minY) / availH, 0, 1)
    return { x: landX, y: landY, w, h, nx, ny, orient, snapped }
  }
  const commitHotbarPos = (next: { x: number; y: number; orient: 'v' | 'h' }) => {
    const clean = { x: clamp(next.x, 0, 1), y: clamp(next.y, 0, 1), orient: next.orient }
    setHotbarPos(clean)
    persist('editor.hotbarPos', clean)
  }
  const activeHotbarOrient: 'v' | 'h' = hotbarFloat?.orient ?? hotbarPos.orient
  const hotbarFloating = Boolean(hotbarFloat)
  useLayoutEffect(() => {
    if (!hotbarFlipFrom.current || !hotbarEl.current) return
    const from = hotbarFlipFrom.current
    hotbarFlipFrom.current = null
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const el = hotbarEl.current
    const to = el.getBoundingClientRect()
    const dx = (from.rect.left + from.rect.width / 2) - (to.left + to.width / 2)
    const dy = (from.rect.top + from.rect.height / 2) - (to.top + to.height / 2)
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
      el.querySelectorAll<HTMLElement>('.ed-hotbar-btn').forEach((btn) => {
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
  const [refFloatOpen, setRefFloatOpen] = useState(false)
  const [refFloatAlpha, setRefFloatAlpha] = useState(100)
  const [refFloatRect, setRefFloatRect] = useState({ x: 0, y: 0, w: 300, h: 240, placed: false })
  const refFloatDrag = useRef<{ mode: 'move' | 'resize'; sx: number; sy: number; ox: number; oy: number; ow: number; oh: number } | null>(null)
  const clampRefFloatRect = (rect: { x: number; y: number; w: number; h: number; placed: boolean }) => {
    const availW = Math.max(120, window.innerWidth - 16)
    const availH = Math.max(100, window.innerHeight - 48)
    const w = clamp(rect.w, Math.min(180, availW), Math.min(720, availW))
    const h = clamp(rect.h, Math.min(140, availH), Math.min(640, availH))
    const x = clamp(rect.x, 8, Math.max(8, window.innerWidth - w - 8))
    const y = clamp(rect.y, 40, Math.max(40, window.innerHeight - h - 8))
    if (x === rect.x && y === rect.y && w === rect.w && h === rect.h) return rect
    return { ...rect, x, y, w, h }
  }
  const toggleRefFloat = () => {
    if (!refFloatOpen) {
      setRefFloatRect(prev => {
        if (!prev.placed) {
          const w = 300, h = 240
          return clampRefFloatRect({
            x: Math.max(16, window.innerWidth - w - 340),
            y: Math.max(56, window.innerHeight - h - 72),
            w,
            h,
            placed: true,
          })
        }
        return clampRefFloatRect(prev)
      })
    }
    setRefFloatOpen(v => !v)
  }
  useEffect(() => {
    if (!refFloatOpen) return
    const onResize = () => setRefFloatRect(prev => clampRefFloatRect(prev))
    onResize()
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [refFloatOpen])
  const [liveGeometry, setLiveGeometry] = useState(false)
  const [previewHold, setPreviewHold] = useState(false)
  const [opacityMode, setOpacityMode] = useState<'scale' | 'uniform'>('scale')
  const [uniformGroupPreview, setUniformGroupPreview] = useState(false)
  const opacityScrub = useRef<{ start: Frame; max: number; changed: boolean } | null>(null)
  const [colorPreview, setColorPreview] = useState<{ frame: Frame; hex: string } | null>(null)
  const [context,setContext]=useState<EditorMenu|null>(null)
  const [expandedHitList,setExpandedHitList]=useState(false)
  const [flyout,setFlyout]=useState<'help'|'zoom'|'doc'|'handles'|null>(null)
  const zoomButton=useRef<HTMLButtonElement>(null)
  const helpButton=useRef<HTMLButtonElement>(null)
  const docMenuButton=useRef<HTMLButtonElement>(null)
  const handlesButton=useRef<HTMLButtonElement>(null)
  const pickerSequence=useRef(0)
  const screenSession=useRef(false)
  const layerTree = useRef<HTMLDivElement>(null)
  const pendingScroll = useRef<{ path: Path; focus: boolean } | null>(null)
  const paintFrame = useRef(0)
  const hoverFrame = useRef(0)
  const [refPic, setRefPic] = useState(''),
    [refAlpha, setRefAlpha] = useState(30)
  const [referenceVisible, setReferenceVisible] = useState(true)
  const [referenceReload, setReferenceReload] = useState(0)
  const [aspect, setAspect] = useState(false)
  const [tool,setTool]=useState<Tool>('select')
  const toolRef = useRef<Tool>(tool)
  toolRef.current = tool
  const [rightTab, setRightTab] = useState<'props' | 'shapes'>('shapes')
  const selectedPathKey = model.selected?.join('.') || ''
  useEffect(() => {
    if (toolRef.current === 'draw' || toolRef.current === 'mask') return
    setRightTab(selectedPathKey ? 'props' : 'shapes')
  }, [selectedPathKey])
  useEffect(() => {
    if (tool === 'draw' || tool === 'mask') setRightTab('shapes')
    else if (tool === 'reference') setRightTab('props')
  }, [tool])
  const [blankDismissed, setBlankDismissed] = useState(false)
  const [librarySync, setLibrarySync] = useState({overwrite: false, save_as: false})
  const [echoKey, setEchoKey] = useState('')
  const echoTimer = useRef(0)
  const pulseEcho = (key: string) => {
    window.clearTimeout(echoTimer.current)
    setEchoKey('')
    requestAnimationFrame(() => {
      setEchoKey(key)
      echoTimer.current = window.setTimeout(() => setEchoKey(''), 210)
    })
  }
  const boundAccount = doc?.source_kind === 'vinyl_library' ? doc.binding?.account || '' : ''
  const library = useLibraryTarget(publish, doc?.id || '', boundAccount)
  const saveAccount = library.target?.account
  const [folderList, setFolderList] = useState<{
    account: string; folders: { id: string; name: string; parent_id?: string | null }[]; error?: string
  }>()
  const folderState = folderList?.account === saveAccount ? folderList : undefined
  const libraryFolders = folderState?.folders || []
  const [saveFolderId, setSaveFolderId] = useState('')
  const folderKey = 'editor.lastFolderId.' + saveAccount
  const libraryReady = !!saveAccount && !!folderState && !folderState.error
  useEffect(() => {
    setFolderList(undefined)
    setSaveFolderId('')
    if (!publish || !saveAccount) return
    let live = true
    void (async () => {
      try {
        const res = await api<{ folders: { id: string; name: string }[] }>(
          '/vinyl-library/' + encodeURIComponent(saveAccount) + '/folders',
        )
        if (!live) return
        const list = res.folders || []
        const last = recall<string>(folderKey, recall<string>('editor.lastFolderId', ''))
        setSaveFolderId(list.some(f => f.id === last) ? last : '')
        setFolderList({ account: saveAccount, folders: list })
      } catch (error) {
        if (live) setFolderList({ account: saveAccount, folders: [], error: message(error) })
      }
    })()
    return () => { live = false }
  }, [publish, saveAccount, folderKey])
  const [splitPieces, setSplitPieces] = useState<{
    project: string
    side: string
    split: string
    items: { section: string; label: string; asset_id: string }[]
  } | null>(null)
  const [splitLoading, setSplitLoading] = useState(false)
  useEffect(() => {
    setBlankDismissed(false)
  }, [doc?.id])
  useEffect(() => { setSplitPieces(null) }, [project?.id, project?.revision])
  const [refTop,setRefTop]=useState(false)
  const [difference,setDifference]=useState(false)
  const [referencePose,setReferencePose]=useState({x:0,y:0,scale:1})
  const [refBox,setRefBox]=useState<[number,number,number,number] | null>(null)
  const [refPixels,setRefPixels]=useState<ImageData | null>(null)
  const previewPixels=useRef<SampleReadback|null>(null)
  const detailPixels=useRef<SampleReadback|null>(null)
  const [spectrum,setSpectrum]=useState<string[]>([])
  const [pen,setPen]=useState<RGB>([255,255,255])
  const [recentColors,setRecentColors]=useState<string[]>(()=>recall('editor.colors',[]))
  const [docColors,setDocColors]=useState<string[]>([])
  const [snapshotState, setSnapshotState] = useState<{ docId: string | null; items: EditorSnapshot[]; loading: boolean }>({
    docId: null,
    items: [],
    loading: false,
  })
  const snapshots = doc?.id && snapshotState.docId === doc.id ? snapshotState.items : []
  const snapshotsLoading = Boolean(doc?.id && (snapshotState.docId !== doc.id || snapshotState.loading))
  const [snapshotsOpen,setSnapshotsOpen]=useState(false)
  const [currentSnapThumb, setCurrentSnapThumb] = useState<string | undefined>(undefined)
  const ultraQuotaWarnedDocRef = useRef<string | null>(null)
  const [replaceColor,setReplaceColor]=useState<string|null>(null)
  const [colorTolerance,setColorTolerance]=useState(0)
  const [pins,setPins]=useState<number[]>(()=>{
    const saved=recall<number[]>('editor.shapePins',KEY_SHAPES)
    if(!saved.includes(16))return saved
    return [...new Set([...saved.map(id=>id===16?102:id),...KEY_SHAPES])].slice(0,saved.length)
  })
  const [recentShapes,setRecentShapes]=useState<number[]>(()=>recall('editor.shapeRecent',[]))
  const [word,setWord]=useState(101)
  const [brushAngle,setBrushAngle]=useState(0), [brushShear,setBrushShear]=useState(0)
  const [bindings,setBindings]=useState<EditorKeyBindings>(()=>recall('editor.keyBindings',{}))
  const [compactTransform,setCompactTransform]=useState(()=>recall('editor.compactTransform',false))
  const referenceAsset=useRef<{mode:'local'|'source'|'none';asset?:string}>({mode:'none'})
  const referenceTicket=useRef(0)
  const loadingReference=useRef(false)
  const stroke=useRef<{id:number;type:number;from:Point;screen:Point}|null>(null)
  const brushGhost=useRef<SVGGElement>(null)
  const [groupScope,setGroupScope]=useState<Path|null>(null)
  const [isolation,setIsolation]=useState<Path[]|null>(null)
  const [scopePreview,setScopePreview]=useState<Readback|null>(null)
  const activeScopePreviewRef = useRef('')
  const [clusterOpen, setClusterOpen] = useState(false)
  const [hovered,setHovered]=useState<Path|null>(null)
  const [groupPeek, setGroupPeek] = useState<{ node: Layer; x: number; y: number; src: string | null; colors: string[] } | null>(null)
  const groupPeekTimer = useRef<number | null>(null)
  const groupPeekLeave = useRef<number | null>(null)
  const groupPeekOpen = useRef(false)
  const startGroupPeek = useCallback((node: Layer, rect: DOMRect, paneRight: number) => {
    if (groupPeekTimer.current !== null) window.clearTimeout(groupPeekTimer.current)
    if (groupPeekLeave.current !== null) {
      window.clearTimeout(groupPeekLeave.current)
      groupPeekLeave.current = null
    }
    const openNow = () => {
      const cached = getCachedNodePreview(node, true) || getCachedNodePreview(node, false)
      const x = Math.min(window.innerWidth - 240, Math.max(rect.right + 16, paneRight + 10))
      const y = Math.max(14, Math.min(window.innerHeight - 256, rect.top - 48))
      groupPeekOpen.current = true
      setGroupPeek({ node, x, y, src: cached, colors: sampleGroupTopColors(node, 5) })
      void renderLayerNodePreview(node, 416).then((hd) => {
        if (!hd) return
        setGroupPeek((cur) => (cur && cur.node === node ? { ...cur, src: hd } : cur))
      })
    }
    if (groupPeekOpen.current) openNow()
    else groupPeekTimer.current = window.setTimeout(openNow, 130)
  }, [])
  const endGroupPeek = useCallback(() => {
    if (groupPeekTimer.current !== null) {
      window.clearTimeout(groupPeekTimer.current)
      groupPeekTimer.current = null
    }
    if (groupPeekLeave.current !== null) window.clearTimeout(groupPeekLeave.current)
    groupPeekLeave.current = window.setTimeout(() => {
      groupPeekLeave.current = null
      groupPeekOpen.current = false
      setGroupPeek(null)
    }, 85)
  }, [])
  const clearGroupPeekNow = useCallback(() => {
    if (groupPeekTimer.current !== null) {
      window.clearTimeout(groupPeekTimer.current)
      groupPeekTimer.current = null
    }
    if (groupPeekLeave.current !== null) {
      window.clearTimeout(groupPeekLeave.current)
      groupPeekLeave.current = null
    }
    groupPeekOpen.current = false
    setGroupPeek(null)
  }, [])
  useEffect(() => () => {
    clearGroupPeekNow()
  }, [clearGroupPeekNow])
  useEffect(() => {
    setGroupPeek((cur) => {
      if (!cur) return cur
      const contains = (list: Layer[] | undefined): boolean => {
        if (!list) return false
        for (const item of list) {
          if (item === cur.node) return true
          if (item.type === 'group' && contains(item.children)) return true
        }
        return false
      }
      if (contains(model.layers) || contains(doc?.layers)) return cur
      groupPeekOpen.current = false
      return null
    })
  }, [doc?.layers, model.layers])
  type CanvasHoverInfo = {
    path: Path | null
    key: string
    name: string
    color: string | null
    order: number | null
    stackCount: number
    lockedOnly: boolean
    isGroup: boolean
  }
  const [canvasHover, setCanvasHover] = useState<CanvasHoverInfo | null>(null)
  const clearCanvasHover = () => {
    cancelAnimationFrame(hoverFrame.current)
    setCanvasHover(null)
  }
  const [rename,setRename]=useState<{path:Path;name:string;layers:Layer[]}|null>(null)
  const [treeFilter,setTreeFilter]=useState<string|null>(null)
  const [filterMode,setFilterMode]=useState<LayerFilter>('all')
  const [filterColor,setFilterColor]=useState<string|null>(null)
  const [draggingTree,setDraggingTree]=useState(false)
  const [filterClosed,setFilterClosed]=useState<Set<string>>(new Set())
  const [focusMode,setFocusMode]=useState(false)
  const clickAnchor=useRef<Path|null>(null)
  const [treeViewport,setTreeViewport] = useState({top:0,height:650})
  const lastTreeDragEnd=useRef(0)
  const [dropMark,setDropMark]=useState<{key:string;mode:DropMode}|null>(null)
  const flagSweep=useRef<{before:Frame;draft:Frame;field:LayerFlag;value:boolean;pointer:number;seen:Set<string>;lastY:number;rows:{path:Path;left:number;right:number;top:number;bottom:number}[]}|null>(null)
  const [sweeping,setSweeping]=useState(false)
  const [insertMenu,setInsertMenu]=useState(false)
  const [confirmModal, setConfirmModal] = useState<{
    title: string
    message: string
    confirmLabel: string
    onConfirm: () => void
  } | null>(null)
  const insertDialog=useRef<HTMLDivElement>(null)
  const confirmDialog=useRef<HTMLDivElement>(null)
  useModalFocus(insertDialog, page === '06' && insertMenu, () => setInsertMenu(false))
  useModalFocus(confirmDialog, page === '06' && !!confirmModal, () => setConfirmModal(null))
  const [guides,setGuides]=useState<{x?:number;y?:number}>({})
  const [hint,setHint]=useState<{at:Point;text:string}|null>(null)
  const [loupe,setLoupe]=useState<{at:Point;rgb:RGB;pixels:string[]}|null>(null)
  const refDrag=useRef<{from:Point;pose:typeof referencePose}|null>(null)
  const altPress=useRef<{screen:Point;point:Point;path:Path|null}|null>(null)
  const [view, setView] = useState({ zoom: 1, x: 0, y: 0 })
  const [viewport, setViewport] = useState({width:0,height:0,ratio:1})
  const [detail, setDetail] = useState<(Readback & {id:string; revision:number; layers:Layer[]}) | null>(null)
  const detailUrl = useRef('')
  const detailCacheRef = useRef(new Map<string, { url: string; image: HTMLImageElement; view: CanvasView; layers: Layer[] }>())
  const detailInFlightRef = useRef(false)
  const detailPendingRef = useRef<{
    cacheKey: string
    docId: string
    revision: number
    layers: Layer[]
    useDocLayers: boolean
    requested: CanvasView
  } | null>(null)
  const detailLatestKeyRef = useRef('')
  const detailEpochRef = useRef(0)
  const deferredDetailRevokeRef = useRef(new Set<string>())
  const flushDeferredDetailRevokes = (keepUrl = detailUrl.current) => {
    for (const staleUrl of Array.from(deferredDetailRevokeRef.current)) {
      if (staleUrl === keepUrl) continue
      deferredDetailRevokeRef.current.delete(staleUrl)
      URL.revokeObjectURL(staleUrl)
    }
  }
  const clearDetailCache = () => {
    detailEpochRef.current += 1
    const cache = detailCacheRef.current
    const revoked = new Set<string>()
    for (const entry of cache.values()) {
      if (!revoked.has(entry.url)) {
        revoked.add(entry.url)
        URL.revokeObjectURL(entry.url)
      }
    }
    cache.clear()
    for (const staleUrl of deferredDetailRevokeRef.current) {
      if (!revoked.has(staleUrl)) {
        revoked.add(staleUrl)
        URL.revokeObjectURL(staleUrl)
      }
    }
    deferredDetailRevokeRef.current.clear()
    if (detailUrl.current && !revoked.has(detailUrl.current)) {
      URL.revokeObjectURL(detailUrl.current)
    }
    detailUrl.current = ''
    detailPendingRef.current = null
  }
  type MarqueeState = {from: Point; to: Point; startScreen?: Point; preserveMulti?: boolean; additive?: boolean; exitScopeOnClick?: boolean}
  const [marquee, setMarquee] = useState<MarqueeState | null>(null)
  const marqueeRef = useRef<MarqueeState | null>(null)
  const setMarqueeSync = (next: MarqueeState | null | ((prev: MarqueeState | null) => MarqueeState | null)) => {
    const resolved = typeof next === 'function' ? next(marqueeRef.current) : next
    marqueeRef.current = resolved
    setMarquee(resolved)
  }
  const space = useRef(false)
  const clipboard = useRef<{ layer: Layer; world: DOMMatrix }[]>([])
  const past = useRef<Frame[]>([]),
    future = useRef<Frame[]>([]),
    [version, setVersion] = useState(0)
  const frame = useRef(model),
    docRef = useRef(doc),
    dirtyRef = useRef(dirty),
    opening = useRef(0),
    actionLock = useRef(false),
    intent = useRef<number | undefined>(undefined),
    activePreview = useRef(''),
    activeRef = useRef(''),
    persistFailed = useRef(false)
  const [restored, setRestored] = useState(false),
    svg = useRef<SVGSVGElement>(null),
    refInput = useRef<HTMLInputElement>(null)
  const readbackQueue = useRef<Promise<void>>(Promise.resolve())
  const drag = useRef<{
    from: Point
    screenFrom?: Point
    start: Frame
    path: Path
    moved: boolean
    pendingSwitch?: Path | null
    handle?: { x: number; y: number; spin?: boolean; shear?:boolean; rotDeg?: number; obb?: Box; pivot?: Point }
    undo?: Frame
    bounds?: Box
    guides?: {x:number[];y:number[]}
  } | null>(null)
  const scrub=useRef<{start:Frame; value:number; field:NumericProp; node:HTMLElement; pointer:number;
    prevX:number; delta:number; raf:number; changed:boolean}|null>(null)
  const [scrubValue,setScrubValue]=useState<number|null>(null)
  const pan = useRef<{x: number; y: number; from: typeof view; middle?:boolean; scaleX?: number; scaleY?: number} | null>(null)
  const cachedCtmRef = useRef<{ ctm: DOMMatrix; inv: DOMMatrix } | null>(null)
  const panRafRef = useRef(0)
  const panPendingRef = useRef<{ clientX: number; clientY: number } | null>(null)
  const marqueeRafRef = useRef(0)
  const marqueePendingRef = useRef<Point | null>(null)
  const refDragRafRef = useRef(0)
  const refDragPendingRef = useRef<Point | null>(null)
  const loupeRafRef = useRef(0)
  const loupePendingRef = useRef<{ at: Point; clientX: number; clientY: number; altKey: boolean } | null>(null)
  const draftTimerRef = useRef<number | null>(null)
  const draftMaxWaitStartRef = useRef<number>(0)
  const pendingDraftFlushRef = useRef<(() => void) | null>(null)
  const cancelPendingDraft = () => {
    if (draftTimerRef.current !== null) {
      window.clearTimeout(draftTimerRef.current)
      draftTimerRef.current = null
    }
    draftMaxWaitStartRef.current = 0
    pendingDraftFlushRef.current = null
  }
  const flushPendingDraft = () => {
    if (draftTimerRef.current !== null) {
      window.clearTimeout(draftTimerRef.current)
      draftTimerRef.current = null
    }
    draftMaxWaitStartRef.current = 0
    const fn = pendingDraftFlushRef.current
    pendingDraftFlushRef.current = null
    fn?.()
  }
  const writeCleanDraftCache = (next: Data) => {
    cancelPendingDraft()
    const previous = readCache()
    if (previous?.dirty && previous.session !== recoverySession && previous.doc !== next.id) return
    const clean: Draft = {
      doc: next.id,
      revision: next.revision,
      session: recoverySession,
      standalone: !next.binding?.project,
      layers: [],
      selected: frame.current.selected,
      dirty: false,
      requestKey: intent.current,
    }
    try {
      localStorage.setItem(draftKey, JSON.stringify(clean))
      setDraftCached(true)
      persistFailed.current = false
    } catch {
      setDraftCached(false)
    }
  }
  const middleClick=useRef<{x:number;y:number;when:number}|null>(null)
  const retainedMotion=useRef<Frame|null>(null)
  const rotateBurst=useRef<{base:Frame;last:Frame;total:number;center:Point;paths:Path[];timer:number;when:number}|null>(null)
  const wheelFn=useRef<(e:WheelEvent)=>void>(()=>{})
  const chooseShapeRef=useRef(chooseShape), replaceShapeRef=useRef(replaceShape)
  chooseShapeRef.current=chooseShape
  replaceShapeRef.current=replaceShape
  const vectorPrefix='ed-geometry-'+useId()
  const stableLayers=drag.current?.start.layers??scrub.current?.start.layers??rotateBurst.current?.base.layers??flagSweep.current?.before.layers??model.layers
  const featherColors=useMemo(()=>{
    const colors=new Set<string>()
    visitLayers(stableLayers,node=>{if(node.type===228&&!node.is_mask)colors.add(colorHex(node.color).slice(1))})
    return [...colors]
  },[stableLayers])
  const featherDefs=useMemo(()=> <FeatherDefs prefix={vectorPrefix} colors={featherColors}/>,[vectorPrefix,featherColors])
  const docShapeKey=useMemo(()=>{
    const ids=new Set<number>()
    visitLayers(model.layers,layer=>{if(layer.type!=='group')ids.add(Number(layer.type))})
    return [...ids].sort((a,b)=>a-b).join(',')
  },[liveGeometry ? (drag.current?.start.layers??scrub.current?.start.layers??rotateBurst.current?.base.layers??model.layers) : model.layers])
  const [bankReady, setBankReady] = useState(false)
  const vectorIds=useMemo(()=>[...new Set([...(docShapeKey?docShapeKey.split(',').map(Number):[]),word])],[docShapeKey,word])
  const vectors=useShapeVectors(vectorIds.join(','),page==='06')
  const bankAllowed = page === '06' && (bankReady || tool === 'draw' || tool === 'mask')
  const pinnedVectors=useShapeVectors(pins.slice(0,9).join(','), bankAllowed)
  useEffect(() => {
    if (page !== '06' || !doc) {
      setBankReady(false)
      return
    }
    if (bankReady) return
    let cancelled = false
    let idleId = 0
    const arm = () => { if (!cancelled) setBankReady(true) }
    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number
      cancelIdleCallback?: (id: number) => void
    }
    const timer = window.setTimeout(() => {
      if (win.requestIdleCallback) {
        idleId = win.requestIdleCallback(arm, { timeout: 600 })
      } else {
        arm()
      }
    }, preview ? 120 : 420)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
      if (idleId && win.cancelIdleCallback) win.cancelIdleCallback(idleId)
    }
  }, [page, doc?.id, Boolean(preview), bankReady])
  useEffect(()=>{
    stroke.current=null
    brushGhost.current?.setAttribute('visibility','hidden')
  },[tool,word,page,doc?.id])
  frame.current = model
  docRef.current = doc
  useEffect(() => {
    const handleRemoval = (event: Event) => {
      const removed = (event as CustomEvent<Set<string>>).detail
      setDoc(previous => previous?.binding?.kind === 'project_face' && removed.has(previous.binding.project)
        ? { ...previous, binding: null, source_kind: 'c_group', orphaned_project: true }
        : previous)
    }
    window.addEventListener(editorProjectsRemovedEvent, handleRemoval)
    return () => window.removeEventListener(editorProjectsRemovedEvent, handleRemoval)
  }, [])
  dirtyRef.current = dirty
  const rows = useMemo(
      () => flatten(model.layers, catalog),
      [model.layers, catalog],
    ),
    bound = useMemo(() => {
      const boxes = selections(model).flatMap(path => {
        const box = selectionBox(rows, path)
        return box ? [box] : []
      })
      return boxes.length ? [Math.min(...boxes.map(b=>b[0])), Math.min(...boxes.map(b=>b[1])),
        Math.max(...boxes.map(b=>b[2])), Math.max(...boxes.map(b=>b[3]))] : null
    }, [rows, model.selected, model.extra])
  const n = lookup(model.layers, model.selected),
    canvas = doc?.canvas
  const renderCanvas=useMemo(()=>canvas?previewFrame(canvas as CanvasView,rows):null,[canvas,rows])
  const detailView = useMemo(() => canvas ? viewportPreview(canvas as CanvasView,view,viewport,canvas.renderer==='portrait') : null,
    [canvas,view,viewport])
  const detailKey = detailView ? JSON.stringify(detailView) : ''
  const fittedReference = refBox ?? (canvas && refPixels ? (() => {
    const scale = Math.min(canvas.world_width/refPixels.width, canvas.world_height/refPixels.height)
    const width=refPixels.width*scale, height=refPixels.height*scale
    return [canvas.center_x-width/2,canvas.center_y-height/2,width,height] as const
  })() : null)
  const referenceBox = fittedReference ? (() => {
    const [x,y,w,h]=fittedReference, k=referencePose.scale
    return [x+referencePose.x+w*(1-k)/2,y+referencePose.y+h*(1-k)/2,w*k,h*k] as const
  })() : null
  const count = useMemo(() => countLayers(model.layers), [model.layers])
  const maxEditLayers = caps?.offline_editor?.max_edit_layers ?? 30000
  const maxExportLayers = caps?.offline_editor?.max_layers ?? 3000
  const deliveryCount = useMemo(() => publish ? countLayers(model.layers, true) : 0, [publish, model.layers])
  const layerError = deliveryCount < 1 ? '成品至少需要 1 层' : deliveryCount > maxExportLayers ? `单个图组最多 ${maxExportLayers} 层` : ''
  const deliveryDisabled = busy || conflict || !!layerError || !validName(name)
  const leaf = !!n && n.type !== 'group'
  const scopedRows=useMemo(()=>rows.filter(row=>(!groupScope||covers(groupScope,row.path))&&
    (!isolation||isolation.some(path=>covers(path,row.path)))),[rows,groupScope,isolation])
  const scopedLayers=useMemo(()=>groupScope||isolation ? visibleSelection(model.layers,
    isolation ?? [groupScope!]) : model.layers,[model.layers,groupScope,isolation])
  const activeDetail = detailView && detail?.id === doc?.id && detail?.revision === doc?.revision &&
    detail?.layers === scopedLayers ? detail : null
  const chosenPaths=useMemo(()=>selections(model),[model.selected, model.extra])
  const pickerOpen=!!colorPicker
  const previewTargets=useMemo(()=>{
    const targets=new Set<Layer>()
    if(pickerOpen&&chosenPaths.length)visitLayers(model.layers,(node,path)=>{
      if(node.type==='group'||node.is_mask||lockedPath(model.layers,path)||!chosenPaths.some(p=>covers(p,path)))return
      if(!replaceColor||colorHex(node.color)===replaceColor)targets.add(node)
    })
    return targets
  },[pickerOpen,model.layers,chosenPaths,replaceColor])
  const canvasTint=page==='06'&&colorPreview?.frame===model&&previewTargets.size
    ?{hex:colorPreview.hex,layers:previewTargets}:undefined
  const selectedKeys=useMemo(()=>new Set(chosenPaths.map(path=>path.join('.'))),[chosenPaths])
  const treeLayers = liveGeometry&&!sweeping ? stableLayers : model.layers
  const matchingLayers = flagSweep.current?.before.layers ?? treeLayers
  const needle=treeFilter?.trim().toLocaleLowerCase()??''
  const hasFilter=!!needle||filterMode!=='all'||!!filterColor
  const treeRows=useMemo(()=>{
    const matches = new Set<string>()
    if(hasFilter)visitLayers(matchingLayers,(layer,path)=>{
      const match=filterMode==='all'||filterMode==='group'&&layer.type==='group'||
        filterMode==='mask'&&!!layer.is_mask||filterMode==='hidden'&&!!layer.hidden||filterMode==='locked'&&!!layer.locked
      const colorOk=!filterColor||(layer.type!=='group'&&colorHex(layer.color).toLowerCase()===filterColor)
      if(!match || !colorOk || (needle && !label(layer).toLocaleLowerCase().includes(needle)))return
      for(let i=1;i<=path.length;i++)matches.add(path.slice(0,i).join('.'))
    })
    const rows:{node:Layer;path:Path;key:string;closed:boolean;rootKey:string;hasMoreAtDepth:boolean[]}[]=[]
    function append(nodes:Layer[],parent:Path,rootKey:string,ancMore:boolean[]){
      const visibleIndices:number[]=[]
      for(let i=nodes.length-1;i>=0;i--){
        const k=[...parent,i].join('.')
        if(!hasFilter||matches.has(k))visibleIndices.push(i)
      }
      visibleIndices.forEach((i,pos)=>{
        const path=[...parent,i],key=path.join('.'),node=nodes[i]
        const closed=hasFilter?filterClosed.has(key):!fold.has(key)
        const depth=path.length-1
        const hasMore=pos<visibleIndices.length-1
        const nextMore=depth>0?[...ancMore,hasMore]:[]
        const effRoot=depth===0?key:rootKey
        rows.push({node,path,key,closed,rootKey:effRoot,hasMoreAtDepth:nextMore})
        if(node.type==='group'&&!closed)append(node.children,path,effRoot,nextMore)
      })
    }
    append(treeLayers,[],'',[])
    return rows
  },[treeLayers,matchingLayers,hasFilter,filterMode,filterColor,needle,fold,filterClosed])
  const activeTreeTrace=useMemo(()=>{
    const selKey=model.selected?.join('.')||''
    if(!selKey)return null
    const idx=treeRows.findIndex(r=>r.key===selKey)
    if(idx<0)return null
    const row=treeRows[idx]
    const rootIdx=treeRows.findIndex(r=>r.key===row.rootKey)
    const anc=new Set<string>()
    for(let d=1;d<row.path.length;d++)anc.add(row.path.slice(0,d).join('.'))
    return {visualIdx:idx,rootIdx,key:row.key,path:row.path,rootKey:row.rootKey,anc}
  },[treeRows,model.selected])
  const hoveredTreeTrace=useMemo(()=>{
    const hKey=hovered?.join('.')||''
    if(!hKey)return null
    const idx=treeRows.findIndex(r=>r.key===hKey)
    if(idx<0)return null
    const depth=Math.min(treeRows[idx].path.length-1,6)
    return {visualIdx:idx,key:hKey,depth}
  },[treeRows,hovered])
  const treeStart=Math.min(Math.max(0,treeRows.length-1),Math.max(0,Math.floor(treeViewport.top/TREE_ROW_HEIGHT)-TREE_OVERSCAN))
  const treeEnd=Math.min(treeRows.length,Math.ceil((treeViewport.top+treeViewport.height)/TREE_ROW_HEIGHT)+TREE_OVERSCAN)
  const selectionPalette=useMemo(()=>!chosenPaths.length || leaf && chosenPaths.length===1 ? [] :
    paletteOf(stableLayers,chosenPaths),[stableLayers,chosenPaths,leaf])
  const documentPalette=useMemo(()=>paletteOf(model.layers).slice(0,24),[liveGeometry ? null : model.layers])
  const { activeAlpha, opacityLeafCount, hasAnyGroup } = useMemo(() => {
    let groups = false
    visitLayers(stableLayers, layer => {
      if (layer.type === 'group') groups = true
    })
    if (!n) return { activeAlpha: 255, opacityLeafCount: 0, hasAnyGroup: groups }
    if (leaf && chosenPaths.length === 1) {
      return { activeAlpha: n.alpha ?? 255, opacityLeafCount: n.is_mask ? 0 : 1, hasAnyGroup: groups }
    }
    let highest = 0
    let count = 0
    visitLayers(stableLayers, (layer, path) => {
      if (layer.type !== 'group' && !layer.is_mask && chosenPaths.some(s => covers(s, path))) {
        highest = Math.max(highest, layer.alpha ?? 255)
        count++
      }
    })
    return { activeAlpha: highest, opacityLeafCount: count, hasAnyGroup: groups }
  }, [stableLayers, chosenPaths, n, leaf])
  useEffect(() => {
    if (!model.selected) setSelectionLocked(false)
  }, [model.selected])
  useEffect(() => {
    setSelectionLocked(false)
    clearCanvasHover()
  }, [doc?.id])
  useEffect(() => {
    if (tool !== 'select' || liveGeometry || peek || stickyPeek || !!context || selectionLocked) {
      clearCanvasHover()
    }
  }, [tool, liveGeometry, peek, stickyPeek, Boolean(context), selectionLocked])
  useEffect(()=>{setReplaceColor(null)},[model.selected,model.extra])
  useEffect(()=>{persist('editor.colors',recentColors)},[recentColors])
  useEffect(() => {
    const id = doc?.id
    setSnapshotsOpen(false)
    if (!id) {
      setDocColors([])
      setSnapshotState({ docId: null, items: [], loading: false })
      return
    }
    setDocColors(recall<string[]>('editor.docColors.' + id, []))
    setSnapshotState({ docId: id, items: [], loading: true })
    let alive = true
    void listDocSnapshots(id).then((rows) => {
      if (alive) setSnapshotState({ docId: id, items: rows.filter((r) => r.docId === id), loading: false })
    })
    return () => { alive = false }
  }, [doc?.id])
  const makeSnapshotThumb = async (size = 256, srcOverride?: string): Promise<string | undefined> => {
    const src = srcOverride ?? preview?.url
    if (!src) return undefined
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image()
        el.onload = () => resolve(el)
        el.onerror = reject
        el.src = src
      })
      const c = document.createElement('canvas')
      c.width = size
      c.height = size
      const ctx = c.getContext('2d')
      if (!ctx) return undefined
      const scale = Math.min(size / Math.max(1, img.naturalWidth), size / Math.max(1, img.naturalHeight))
      const dw = img.naturalWidth * scale
      const dh = img.naturalHeight * scale
      ctx.drawImage(img, (size - dw) / 2, (size - dh) / 2, dw, dh)
      return c.toDataURL('image/webp', 0.82)
    } catch {
      return undefined
    }
  }
  useEffect(() => {
    if (!snapshotsOpen || page !== '06' || !doc?.id) {
      setCurrentSnapThumb(undefined)
      return
    }
    let alive = true
    const src = preview?.url
    if (!src || !frame.current.layers.length) {
      setCurrentSnapThumb(undefined)
      return
    }
    void makeSnapshotThumb(256, src).then((url) => {
      if (alive) setCurrentSnapThumb(url)
    })
    return () => { alive = false }
  }, [snapshotsOpen, page, doc?.id, preview?.url, model.layers])
  const currentRefSnapshot = useMemo(
    () => ({ ...referenceAsset.current, ...referencePose, opacity: refAlpha, visible: referenceVisible }),
    [referencePose, refAlpha, referenceVisible, referenceReload, doc?.id],
  )
  const currentSnapshotFp = useMemo(
    () => (snapshotsOpen && doc && page === '06' ? fingerprintLayers(model.layers, currentRefSnapshot) : ''),
    [snapshotsOpen, doc, page, model.layers, currentRefSnapshot],
  )
  const captureSnapshot = async (
    kind: 'auto' | 'manual',
    labelText?: string,
  ): Promise<{
    saved: boolean
    duplicate?: boolean
    promotedAuto?: boolean
    evictedManual?: { label?: string; savedAt: number } | null
    error?: boolean
    quotaExceeded?: boolean
    skippedManualFull?: boolean
  }> => {
    const currentDoc = docRef.current
    if (!currentDoc?.id) return { saved: false }
    const frozenDocId = currentDoc.id
    const frozenLayers = structuredClone(frame.current.layers)
    if (kind === 'auto' && !frozenLayers.length) return { saved: false }
    // Freeze reference state and preview URL BEFORE any async await so cross-doc switching never mixes assets (P1-14).
    const frozenRef = { ...referenceAsset.current, ...referencePose, opacity: refAlpha, visible: referenceVisible }
    const frozenFp = fingerprintLayers(frozenLayers, frozenRef)
    const frozenCount = countLayers(frozenLayers)
    const frozenSrc = preview?.url
    const thumb = frozenLayers.length ? await makeSnapshotThumb(256, frozenSrc) : undefined
    const cleanLabel = (labelText ?? '').trim().slice(0, 32) || undefined
    const res = await saveDocSnapshot({
      docId: frozenDocId,
      kind,
      label: cleanLabel,
      thumb,
      layerCount: frozenCount,
      fingerprint: frozenFp,
      layers: frozenLayers,
      reference: frozenRef,
    })
    if (res.error) {
      if (kind === 'manual') {
        notify(
          res.quotaExceeded
            ? '浏览器本地存储空间已满，无法保存快照，请先清理部分旧快照后再试'
            : '保存快照失败，请检查本地存储空间或权限',
        )
      }
      return { saved: false, error: true, quotaExceeded: res.quotaExceeded }
    }
    if (docRef.current?.id === frozenDocId) {
      setSnapshotState({ docId: frozenDocId, items: res.items, loading: false })
    }
    if (kind === 'manual') {
      if (res.promotedAuto) {
        notify('已将最近一份自动快照升级为手动里程碑')
      } else if (res.saved && res.evictedManual) {
        const victimName =
          res.evictedManual.label ||
          new Date(res.evictedManual.savedAt).toLocaleString('zh-CN', {
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            hour12: false,
          })
        notify(`已保存历史快照（已达上限，自动淘汰最早的手动快照「${victimName}」）`)
      } else {
        notify(res.saved ? '已保存历史快照' : '当前画面与最近一份手动快照完全一致，无需重复保存')
      }
    }
    return {
      saved: res.saved,
      duplicate: res.duplicate,
      promotedAuto: res.promotedAuto,
      evictedManual: res.evictedManual,
      skippedManualFull: res.skippedManualFull,
    }
  }
  const applyRestoredSnapshot = (snap: EditorSnapshot, guardSaved: boolean) => {
    change({ layers: structuredClone(snap.layers), selected: null, extra: [] })
    setGroupScope(null)
    setIsolation(null)
    setRename(null)
    if (snap.reference) {
      const nextMode = (snap.reference.mode === 'local' || snap.reference.mode === 'source'
        ? snap.reference.mode
        : 'none') as 'local' | 'source' | 'none'
      const nextAsset = nextMode === 'local' ? snap.reference.asset : undefined
      const prevRef = referenceAsset.current
      const refChanged = prevRef.mode !== nextMode || prevRef.asset !== nextAsset
      setReferencePose({ x: snap.reference.x, y: snap.reference.y, scale: snap.reference.scale })
      setRefAlpha(snap.reference.opacity)
      setReferenceVisible(snap.reference.visible)
      if (refChanged) {
        referenceTicket.current++
        loadingReference.current = false
        referenceAsset.current = { mode: nextMode, asset: nextAsset }
        if (activeRef.current) URL.revokeObjectURL(activeRef.current)
        activeRef.current = ''
        setRefPic('')
        setRefBox(null)
        setRefPixels(null)
        setSpectrum([])
        if (nextMode === 'none') {
          setRefTop(false)
          setDifference(false)
          setStickyPeek(false)
          setRefFloatOpen(false)
        } else {
          setReferenceReload((v) => v + 1)
        }
      }
      touchReference()
    }
    setSnapshotsOpen(false)
    const labelText = snap.label || new Date(snap.savedAt).toLocaleString('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    })
    notify(
      guardSaved
        ? `已回滚至「${labelText}」（已自动保留回滚前进度，也可 Ctrl+Z 撤回）`
        : `已回滚至「${labelText}」（图层变更可随时 Ctrl+Z 撤回）`,
    )
  }
  const restoreSnapshot = async (snap: EditorSnapshot) => {
    const currentDoc = docRef.current
    if (!currentDoc?.id || snap.docId !== currentDoc.id || snapshotsLoading) return
    const frozenDocId = currentDoc.id
    const frozenLayers = structuredClone(frame.current.layers)
    const frozenRef = { ...referenceAsset.current, ...referencePose, opacity: refAlpha, visible: referenceVisible }
    const frozenFp = fingerprintLayers(frozenLayers, frozenRef)
    const frozenCount = countLayers(frozenLayers)
    const frozenSrc = preview?.url
    let guardSaved = false
    let guardFailed = false
    let guardQuota = false
    let guardManualFull = false
    const alreadyBackedUp =
      snapshots[0]?.fingerprint === frozenFp ||
      snapshots.some((item) => item.docId === frozenDocId && item.fingerprint === frozenFp)
    if (frozenLayers.length > 0 && !alreadyBackedUp) {
      try {
        const guardThumb = await makeSnapshotThumb(256, frozenSrc)
        const guardRes = await saveDocSnapshot({
          docId: frozenDocId,
          kind: 'auto',
          label: '回滚前自动备份',
          thumb: guardThumb,
          layerCount: frozenCount,
          fingerprint: frozenFp,
          layers: frozenLayers,
          reference: frozenRef,
        })
        if (guardRes.error) {
          guardFailed = true
          guardQuota = Boolean(guardRes.quotaExceeded)
        } else if (guardRes.skippedManualFull) {
          guardFailed = true
          guardManualFull = true
          if (docRef.current?.id === frozenDocId && guardRes.items.length) {
            setSnapshotState({ docId: frozenDocId, items: guardRes.items, loading: false })
          }
        } else {
          if (docRef.current?.id === frozenDocId && guardRes.items.length) {
            setSnapshotState({ docId: frozenDocId, items: guardRes.items, loading: false })
          }
          const verifiedCopy =
            guardRes.saved ||
            guardRes.duplicate ||
            guardRes.items.some((item) => item.docId === frozenDocId && item.fingerprint === frozenFp)
          if (verifiedCopy) {
            guardSaved = guardRes.saved
          } else {
            guardFailed = true
          }
        }
      } catch {
        guardFailed = true
      }
    }
    if (docRef.current?.id !== frozenDocId) return
    if (guardFailed) {
      setSnapshotsOpen(false)
      setConfirmModal({
        title: guardManualFull
          ? '手动快照已达上限，无法自动备份当前画布'
          : guardQuota
            ? '本地快照空间已满，无法自动备份当前画布'
            : '无法在回滚前自动备份当前画布',
        message: guardManualFull
          ? '当前文档已存满 20 份手动里程碑，为保护您的里程碑未自动覆盖；建议先取消并手动保存草稿或清理旧快照，或确认直接继续回滚（当前会话内仍可用 Ctrl+Z 撤回）。'
          : '回滚会立即替换当前画布内容；建议先取消并手动保存草稿或清理旧快照，或确认直接继续回滚（当前会话内仍可用 Ctrl+Z 撤回）。',
        confirmLabel: '仍然回滚',
        onConfirm: () => {
          setConfirmModal(null)
          if (docRef.current?.id === frozenDocId && snap.docId === frozenDocId) {
            applyRestoredSnapshot(snap, false)
          }
        },
      })
      return
    }
    applyRestoredSnapshot(snap, guardSaved)
  }
  const removeSnapshot = async (snap: EditorSnapshot) => {
    const targetId = docRef.current?.id
    if (!targetId || snap.docId !== targetId || snapshotsLoading) return
    const res = await deleteDocSnapshot(targetId, snap.id)
    if (res.error) {
      notify('删除快照失败')
      return
    }
    if (docRef.current?.id === targetId) {
      setSnapshotState({ docId: targetId, items: res.items, loading: false })
    }
  }
  const wipeSnapshots = async () => {
    const targetId = docRef.current?.id
    if (!targetId || snapshotsLoading) return
    const res = await clearDocSnapshots(targetId)
    if (res.error) {
      notify('清空快照失败')
      return
    }
    if (docRef.current?.id === targetId) {
      setSnapshotState({ docId: targetId, items: res.items, loading: false })
    }
    notify('已清空全部历史快照')
  }
  const saveShortcutRef = useRef<() => void>(() => {})
  const exportShortcutRef = useRef<() => void>(() => {})
  const captureSnapshotRef = useRef<
    (kind: 'auto' | 'manual', labelText?: string) => Promise<{ saved: boolean; duplicate?: boolean; error?: boolean; quotaExceeded?: boolean; skippedManualFull?: boolean }>
  >(async () => ({ saved: false }))
  saveShortcutRef.current = () => {
    const runSave = () => {
      const current = docRef.current
      if (
        !current ||
        busy ||
        actionLock.current ||
        liveGeometry ||
        scrub.current ||
        drag.current ||
        opacityScrub.current ||
        stroke.current
      ) return
      void perform(async () => {
        const saved = await saveCurrent()
        let snapStatus: 'saved' | 'duplicate' | 'evicted' | 'failed' = 'failed'
        let snapQuota = false
        let evictedName = ''
        try {
          const frozenLayers = structuredClone(frame.current.layers)
          const frozenRef = { ...referenceAsset.current, ...referencePose, opacity: refAlpha, visible: referenceVisible }
          const frozenSrc = preview?.url
          const thumb = frozenLayers.length ? await makeSnapshotThumb(256, frozenSrc) : undefined
          const snapRes = await saveDocSnapshot({
            docId: saved.id,
            kind: 'manual',
            thumb,
            layerCount: countLayers(frozenLayers),
            fingerprint: fingerprintLayers(frozenLayers, frozenRef),
            layers: frozenLayers,
            reference: frozenRef,
          })
          if (!snapRes.error) {
            if (docRef.current?.id === saved.id && snapRes.items.length) {
              setSnapshotState({ docId: saved.id, items: snapRes.items, loading: false })
            }
            if (snapRes.evictedManual) {
              snapStatus = 'evicted'
              evictedName =
                snapRes.evictedManual.label ||
                new Date(snapRes.evictedManual.savedAt).toLocaleString('zh-CN', {
                  month: '2-digit',
                  day: '2-digit',
                  hour: '2-digit',
                  minute: '2-digit',
                  hour12: false,
                })
            } else if (snapRes.saved) {
              snapStatus = 'saved'
            } else if (snapRes.duplicate) {
              snapStatus = 'duplicate'
            }
          } else {
            snapQuota = Boolean(snapRes.quotaExceeded)
          }
        } catch {
          snapStatus = 'failed'
        }
        if (snapStatus === 'saved') {
          notify('已保存草稿与快照 · r' + saved.revision)
        } else if (snapStatus === 'evicted') {
          notify(`已保存草稿与快照 · r${saved.revision}（已自动淘汰最早的手动快照「${evictedName}」）`)
        } else if (snapStatus === 'duplicate') {
          notify('已保存草稿 · r' + saved.revision + '（本地快照已是最新）')
        } else {
          notify(
            snapQuota
              ? `草稿已保存 · r${saved.revision}（本地快照未写入：浏览器存储空间已满）`
              : `草稿已保存 · r${saved.revision}（本地快照未能写入）`,
          )
        }
      })
    }
    const activeEl = document.activeElement as HTMLElement | null
    if (activeEl?.closest('#page-m06') && activeEl.matches('input.num-input, input.ed-row-name, input.ed-hex-input')) {
      activeEl.blur()
      window.setTimeout(runSave, 0)
      return
    }
    runSave()
  }
  exportShortcutRef.current = () => {
    if (
      docRef.current &&
      !busy &&
      !actionLock.current &&
      !drag.current &&
      !scrub.current &&
      !opacityScrub.current &&
      !stroke.current
    ) openDelivery()
  }
  captureSnapshotRef.current = captureSnapshot
  useEffect(() => {
    const onSaveShortcut = () => saveShortcutRef.current()
    const onExportShortcut = () => exportShortcutRef.current()
    window.addEventListener('formloom:editor-save', onSaveShortcut)
    window.addEventListener('formloom:editor-export', onExportShortcut)
    return () => {
      window.removeEventListener('formloom:editor-save', onSaveShortcut)
      window.removeEventListener('formloom:editor-export', onExportShortcut)
    }
  }, [])
  const ultraSnapLastAtRef = useRef(0)
  useEffect(() => {
    if (page !== '06' || !doc?.id) return
    const timer = window.setInterval(() => {
      if (
        !busy &&
        !actionLock.current &&
        !drag.current &&
        !scrub.current &&
        !opacityScrub.current &&
        !stroke.current &&
        frame.current.layers.length > 0
      ) {
        void captureSnapshotRef.current('auto')
      }
    }, 5 * 60 * 1000)
    return () => window.clearInterval(timer)
  }, [page, doc?.id, busy])
  // 超限贴图（> 4000 层，超过 localStorage 容量上限）空闲 15 秒自动写入 IndexedDB 快照防意外丢稿
  useEffect(() => {
    if (page !== '06' || !doc?.id || !dirty || liveGeometry) return
    if (model.layers.length <= 4000 && count <= 4000) return
    let timer = 0
    let disposed = false
    const schedule = (delayMs: number) => {
      window.clearTimeout(timer)
      timer = window.setTimeout(async () => {
        if (disposed || !docRef.current?.id || !dirtyRef.current) return
        if (
          busy ||
          actionLock.current ||
          drag.current ||
          scrub.current ||
          opacityScrub.current ||
          stroke.current ||
          frame.current.layers.length === 0
        ) {
          schedule(5000)
          return
        }
        const elapsed = Date.now() - ultraSnapLastAtRef.current
        if (elapsed < 20_000) {
          schedule(20_000 - elapsed)
          return
        }
        const activeDocId = docRef.current.id
        const outcome = await captureSnapshotRef.current('auto', '超限自动备份')
        if (outcome.saved || outcome.duplicate) {
          ultraSnapLastAtRef.current = Date.now()
          if (ultraQuotaWarnedDocRef.current === activeDocId) ultraQuotaWarnedDocRef.current = null
        } else if (outcome.skippedManualFull && ultraQuotaWarnedDocRef.current !== activeDocId) {
          ultraQuotaWarnedDocRef.current = activeDocId
          notify('当前已存满 20 份手动快照，超限自动备份已暂停，请手动保存草稿或清理旧快照')
        } else if (outcome.error && ultraQuotaWarnedDocRef.current !== activeDocId) {
          ultraQuotaWarnedDocRef.current = activeDocId
          notify(
            outcome.quotaExceeded
              ? '超限自动快照保存失败（本地浏览器存储空间已满），请及时点击「保存草稿」或清理旧快照'
              : '超限自动快照写入失败，请及时点击「保存草稿」以防丢稿',
          )
        }
      }, delayMs)
    }
    schedule(15_000)
    return () => {
      disposed = true
      window.clearTimeout(timer)
    }
  }, [page, doc?.id, dirty, liveGeometry, model.layers, count, busy])
  useEffect(()=>{persist('editor.shapePins',pins)},[pins])
  useEffect(()=>{persist('editor.shapeRecent',recentShapes)},[recentShapes])
  const historyChanged = () => setVersion((v) => v + 1)
  function snapshotScope(): Pick<Frame, 'groupScope' | 'isolation'> {
    return {
      groupScope: groupScope ? [...groupScope] : null,
      isolation: isolation ? isolation.map((p) => [...p]) : null,
    }
  }
  function rememberEdit(previous: Frame) {
    const entry: Frame = {
      layers: previous.layers,
      selected: previous.selected,
      extra: previous.extra,
      ...snapshotScope(),
    }
    past.current = [...past.current.slice(-99), entry]
    future.current = []
    historyChanged()
  }
  function change(value: Frame, prev = frame.current) {
    if (actionLock.current) return
    endWheelRotation()
    retainedMotion.current=null
    rememberEdit(prev)
    frame.current = value
    setModel(value)
    setDirty(true)
  }
  function mutate(
    fn: (nodes: Layer[], p: Path | null) => Path | null | undefined,
  ) {
    const base = frame.current,
      nodes = structuredClone(base.layers),
      sel = fn(nodes, base.selected)
    if (sel !== undefined) change({ layers: nodes, selected: sel }, base)
  }
  function hiddenPath(nodes: Layer[], path: Path) {
    let list = nodes
    for (const index of path) {
      const node = list[index]
      if (!node || node.hidden) return true
      list = node.type === 'group' ? node.children : []
    }
    return false
  }
  function captureScopeRefs(nodes: Layer[]) {
    return {
      scope: groupScope ? lookup(nodes, groupScope) ?? null : null,
      isolated: isolation ? isolation.map((p) => lookup(nodes, p) ?? null) : null,
    }
  }
  function restoreScopeRefs(
    nodes: Layer[],
    refs: { scope: Layer | null; isolated: (Layer | null)[] | null },
  ) {
    if (!groupScope && !isolation) return
    const wanted = new Set<Layer>()
    if (refs.scope) wanted.add(refs.scope)
    if (refs.isolated) for (const item of refs.isolated) if (item) wanted.add(item)
    const found = new Map<Layer, Path>()
    if (wanted.size) {
      visitLayers(nodes, (node, p) => {
        if (wanted.has(node)) found.set(node, p)
      })
    }
    if (groupScope) {
      const nextScope = refs.scope ? found.get(refs.scope) ?? null : null
      if (nextScope && lookup(nodes, nextScope)?.type === 'group' && !lockedPath(nodes, nextScope)) {
        setGroupScope(nextScope)
      } else {
        setGroupScope(null)
      }
    }
    if (isolation) {
      const nextIso = (refs.isolated ?? []).flatMap((node) =>
        node && found.has(node) ? [found.get(node)!] : [],
      )
      setIsolation(nextIso.length ? nextIso : null)
    }
  }
  function travel(undo: boolean) {
    if (actionLock.current) return
    pulseEcho(undo ? 'undo' : 'redo')
    const from = undo ? past : future,
      to = undo ? future : past,
      previous = from.current.pop()
    if (!previous) return
    retainedMotion.current=null
    to.current.push({
      layers: frame.current.layers,
      selected: frame.current.selected,
      extra: frame.current.extra,
      ...snapshotScope(),
    })
    const restored: Frame = {
      layers: previous.layers,
      selected: previous.selected,
      extra: previous.extra,
    }
    frame.current = restored
    setModel(restored)
    setRename(null)
    const nextScope = previous.groupScope !== undefined ? previous.groupScope : groupScope
    if (nextScope && lookup(previous.layers, nextScope)?.type === 'group' && !lockedPath(previous.layers, nextScope)) {
      setGroupScope([...nextScope])
    } else {
      setGroupScope(null)
    }
    const nextIsolation = previous.isolation !== undefined ? previous.isolation : isolation
    if (nextIsolation) {
      const validIso = nextIsolation
        .filter((path) => lookup(previous.layers, path) && !lockedPath(previous.layers, path))
        .map((path) => [...path])
      setIsolation(validIso.length ? validIso : null)
    } else {
      setIsolation(null)
    }
    setDirty(true)
    historyChanged()
  }
  function accept(d: Data, cached?: Draft | null) {
    abortActiveInteractions()
    if (activePreview.current) URL.revokeObjectURL(activePreview.current)
    activePreview.current = ''
    setPreview(null)
    if (activeScopePreviewRef.current) URL.revokeObjectURL(activeScopePreviewRef.current)
    activeScopePreviewRef.current = ''
    setScopePreview(null)
    setDetail(null)
    clearDetailCache()
    previewPixels.current=null
    detailPixels.current=null
    retainedMotion.current=null
    setPreviewHold(false)
    closeContext()
    setFlyout(null)
    setStickyPeek(false)
    setClusterOpen(false)
    const nextDirty = !!cached?.dirty
    const nextModel: Frame = {
      layers: nextDirty ? cached!.layers : d.layers,
      selected: cached?.selected ?? null,
    }
    docRef.current = d
    dirtyRef.current = nextDirty
    frame.current = nextModel
    setDoc(d)
    setName(d.binding?.name || (validName(d.name || '') ? d.name : 'FLedit'))
    setPreviewError('')
    setDirty(nextDirty)
    setConflict(nextDirty && cached!.revision !== d.revision)
    setModel(nextModel)
    setFold(new Set())
    if(layerTree.current)layerTree.current.scrollTop=0
    setTreeViewport(old=>({...old,top:0}))
    setView({zoom: 1, x: 0, y: 0})
    if (activeRef.current) URL.revokeObjectURL(activeRef.current)
    activeRef.current=''
    referenceTicket.current++
    setReferenceReload(value=>value+1)
    loadingReference.current=false
    const savedReference=cached?.dirty ? cached.reference ?? d.views?.editor_reference : d.views?.editor_reference
    referenceAsset.current=savedReference?.mode
      ? {mode:savedReference.mode,asset:savedReference.asset}
      : {mode:d.views?.reference?'source':'none'}
    setRefPic('')
    setRefAlpha(savedReference?.opacity ?? 30)
    setReferenceVisible(savedReference?.visible ?? true)
    setRefTop(false)
    setDifference(false)
    setRefBox(null)
    setRefPixels(null)
    setSpectrum([])
    setReferencePose(savedReference?{x:savedReference.x,y:savedReference.y,scale:savedReference.scale}:{x:0,y:0,scale:1})
    setGroupScope(null)
    setIsolation(null)
    setHovered(null)
    setRename(null)
    setTreeFilter(null)
    setFilterMode('all');setFilterColor(null);setFilterClosed(new Set())
    clickAnchor.current=null;setDropMark(null)
    setTool('select')
    setRevisionError('')
    setPending(null)
    setPublish(false)
    setSourceConflict(null)
    past.current = []
    future.current = []
    historyChanged()
  }
  async function checkedReference(path: string) {
    const data = await bytes(path)
    const bitmap = await createImageBitmap(new Blob([data], { type: 'image/png' }))
    bitmap.close()
    return data
  }
  function loadSplitReference(source: Data) {
    const query = new URLSearchParams({ face: source.side, section: source.section, asset_id: source.asset_id })
    return checkedReference('/projects/' + source.project + '/vehicle-split/' +
      source.split + '/reference.png?' + query)
  }
  const splitEligibleFaces = useMemo(() => {
    if (!project?.vehicle?.ordinal || !project.faces) return [] as string[]
    return Object.entries(project.faces)
      .filter(([, f]) => Boolean((f as Data)?.asset_id))
      .map(([k]) => k)
  }, [project?.id, project?.revision, project?.vehicle?.ordinal, project?.faces])
  const splitSectionLabel = (section: string, side?: string) =>
    section === 'Top' && (side === 'left' || side === 'right') ? '共享顶部' : /glass/i.test(section) ? '车窗' : '车漆主面'
  async function loadProjectSplitPieces(targetSide?: string) {
    if (!project?.id || !project.vehicle?.ordinal || splitLoading) return
    const originProjectId = project.id
    const originPage = pageRef.current
    const stillInContext = () =>
      originPage === '06' && pageRef.current === '06' && projectIdRef.current === originProjectId
    const chosenSide = targetSide || splitEligibleFaces[0]
    if (!chosenSide) {
      notify('请先在抠图配色或立绘生图为当前工程车面导入立绘')
      return
    }
    setSplitLoading(true)
    try {
      const fresh = await api<Data>('/projects/' + originProjectId)
      if (!stillInContext()) return
      const faceData = fresh.faces?.[chosenSide]
      if (!faceData?.asset_id) throw Error('当前车面尚未载入立绘')
      if (faceData.backing) throw Error('当前车面启用了底影，请先在立绘生图关闭底影后再导入裁切底图')
      if (faceData.accepted?.compact_from) throw Error('当前车面正在复用压缩图组，暂不支持导入裁切底图')
      const includeTop = chosenSide === 'left' || chosenSide === 'right'
      const cap = await api<Data>(
        '/projects/' + fresh.id + '/vehicle-split?face=' + chosenSide + '&include_top=' + includeTop,
      )
      if (!stillInContext()) return
      if (!cap?.available) throw Error(String(cap?.detail || '当前车型或车面没有可用的车壳裁切分区'))
      const bodySection = String(
        cap.body_section ||
          (chosenSide === 'left' ? 'Left'
            : chosenSide === 'right' ? 'Right'
              : chosenSide === 'front' ? 'Front'
                : chosenSide === 'rear' ? 'Back' : 'Top'),
      )
      const sideLimit = chosenSide === 'left' || chosenSide === 'right' || chosenSide === 'top_rear' ? 3000 : 1000
      const marksLayers = (faceData.marks || []).reduce((sum: number, m: Data) => sum + Number(m.layers || 0), 0)
      const bodyAvailable = Math.max(
        0,
        Math.min(Number(faceData.budget) || sideLimit, sideLimit - Number(faceData.occupied_layers || 0) - marksLayers),
      )
      if (bodyAvailable < 3) throw Error('当前车面剩余可用层数不足（至少需要 3 层），请先调整车面预算')
      const bodyBudget = Math.max(3, Math.min(bodyAvailable, Number(faceData.budget) || bodyAvailable))
      const glassSection = cap.glass_available && cap.glass_section ? String(cap.glass_section) : ''
      const glassBudget = glassSection ? Math.max(3, Math.min(400, Number(cap.glass_limit ?? 1000))) : 0
      const topLimit = Math.min(Number(cap.top_limit ?? 0), 3000)
      const topAvailable = includeTop && Boolean(cap.top_available) && topLimit >= 3
      const topBudget = topAvailable ? Math.max(3, Math.min(1000, topLimit)) : 0
      const crossWindow = Boolean(glassSection || topAvailable)
      const fullBudgets: Data = { [bodySection]: { capacity: bodyBudget, mode: 'quality' } }
      if (glassSection) fullBudgets[glassSection] = { capacity: glassBudget, mode: 'quality' }
      if (topAvailable) fullBudgets.Top = { capacity: topBudget, mode: 'quality' }
      let plan: Data
      try {
        plan = await api<Data>('/projects/' + fresh.id + '/vehicle-split', {
          revision: fresh.revision,
          face: chosenSide,
          cross_window: crossWindow,
          budgets: fullBudgets,
        })
      } catch (err) {
        if (!stillInContext()) return
        if (!crossWindow || (err as { status?: number })?.status !== 409) throw err
        plan = await api<Data>('/projects/' + fresh.id + '/vehicle-split', {
          revision: fresh.revision,
          face: chosenSide,
          cross_window: false,
          budgets: { [bodySection]: { capacity: bodyBudget, mode: 'quality' } },
        })
      }
      if (!stillInContext()) return
      const items = Object.entries((plan.sections || {}) as Record<string, Data>)
        .filter(([, spec]) => Boolean(spec?.asset_id) && spec?.state !== 'empty')
        .map(([section, spec]) => ({
          section,
          label: splitSectionLabel(section, chosenSide),
          asset_id: String(spec.asset_id),
        }))
      if (!items.length) throw Error('当前摆位没有可用的车壳裁切分片，请先在立绘生图调整摆位')
      setSplitPieces({ project: fresh.id, side: chosenSide, split: String(plan.id), items })
      if (items.length === 1) {
        selectSource({
          kind: 'split_reference',
          project: fresh.id,
          side: chosenSide,
          split: String(plan.id),
          section: items[0].section,
          asset_id: items[0].asset_id,
        })
      } else {
        notify(`已生成 ${items.length} 个车壳裁切分片，点击下方分区即可导入作参考底图`)
      }
    } catch (e) {
      if (stillInContext()) notify(message(e))
    } finally {
      setSplitLoading(false)
    }
  }
  async function splitDestination(source: Data) {
    const image = await loadSplitReference(source)
    const document = await newDocument(source, true)
    return { document, image }
  }
  function acceptSplit({ document, image }: Awaited<ReturnType<typeof splitDestination>>) {
    accept(document)
    const saved = document.views?.editor_reference
    installReference(blobUrl(image), saved?.mode === 'local' ? undefined : document.views?.reference?.rect, false)
  }
  async function loadInner(source: Data, cached?: Draft | null) {
    const seq = ++opening.current
    try {
      if (source.kind === 'split_reference') {
        const target = await splitDestination(source)
        if (seq === opening.current) acceptSplit(target)
        return seq
      }
      let d: Data
      if (source.document) d = await openDocument(source.document)
      else d = await newDocument(source, true)
      if (seq === opening.current) accept(d, cached)
      return seq
    } catch (e) {
      if (seq === opening.current) {
        if (cached && !cached.dirty && (e as Data)?.status === 404) {
          try {
            const fallback = await newDocument(emptySource, true)
            if (seq === opening.current) accept(fallback)
          } catch (failure) {
            if (seq === opening.current) setRevisionError(message(failure))
          }
        } else {
          setRevisionError(message(e))
          if (source.kind === 'split_reference') notify(message(e))
        }
      }
      return seq
    }
  }
  async function load(source: Data, cached?: Draft | null) {
    setBusy(true)
    let seq = -1
    try {
      seq = await loadInner(source, cached)
    } finally {
      if (seq === opening.current) {
        setBusy(false)
        setRestored(true)
      }
    }
  }
  async function chooseSessionDraft(restore: boolean) {
    if (!sessionDraft || switchingDocument) return
    const { cache, document, next } = sessionDraft
    if (restore) {
      accept(document, cache)
      setSessionDraft(null)
      setRestored(true)
      return
    }
    setSwitchingDocument(true)
    try {
      await api('/editor/documents/' + cache.doc + '/discard-work', { revision: cache.revision })
      cancelPendingDraft()
      if (readCache()?.doc === cache.doc) {
        try {
          localStorage.removeItem(draftKey)
        } catch {}
      }
      setSessionDraft(null)
      await load(next)
    } catch (error) {
      setRevisionError(message(error))
    } finally {
      setSwitchingDocument(false)
    }
  }

  useEffect(() => {
    meshCatalog()
      .then(setCatalog)
      .catch((e) => setRevisionError(message(e)))
    const cache = readCache()
    const req = editorRequest
    const explicit = req && handledRequest !== req && !req.insert ? req : null
    if (explicit) handledRequest = explicit
    intent.current = explicit?.key ?? (req && handledRequest === req ? req.key : undefined)
    const next = explicit?.source ?? emptySource
    if (explicit?.recoveryRevision != null) {
      void load(next, recoveryDraft(explicit, cache))
    } else if (cache?.doc && cache.session === recoverySession && !explicit) {
      void load({ document: cache.doc }, cache)
    } else if (cache?.doc && cache.dirty && cache.standalone !== false) {
      const seq = ++opening.current
      void openDocument(cache.doc).then(document => {
        if (seq !== opening.current) return
        if (document.binding?.project) void load(next)
        else setSessionDraft({ cache, document, next })
      }).catch(error => {
        if (seq !== opening.current) return
        if ((error as Data)?.status === 404) void load(next)
        else {
          setRevisionError(message(error))
          setRestored(true)
        }
      })
    } else {
      void load(next)
    }
    return () => {
      opening.current++
      if (activePreview.current) URL.revokeObjectURL(activePreview.current)
      if (activeScopePreviewRef.current) URL.revokeObjectURL(activeScopePreviewRef.current)
      if (activeRef.current) URL.revokeObjectURL(activeRef.current)
      clearDetailCache()
    }
  }, [])
  useEffect(() => {
    if (!restored || !editorRequest || intent.current === editorRequest.key)
      return
    intent.current = editorRequest.key
    handledRequest = editorRequest
    if (editorRequest.insert) void insertGroup(editorRequest.source)
    else if (editorRequest.recoveryRevision != null) {
      flushPendingDraft()
      void load(editorRequest.source, recoveryDraft(editorRequest, readCache()))
    }
    else if (editorRequest.source.kind === 'split_reference') {
      const source = editorRequest.source
      const current = docRef.current
      const prior = current?.views?.split_reference
      const ref = referenceAsset.current
      if (prior && prior.project === source.project && prior.side === source.side &&
          prior.section === source.section && prior.asset_id === source.asset_id &&
          (ref.mode === 'source' || (ref.mode === 'local' && ref.asset === source.asset_id))) return
      if (current && (dirtyRef.current || current.source_kind !== 'blank' ||
          frame.current.layers.length || ref.mode !== 'none')) confirmDocumentSwitch(source)
      else void load(source)
    }
    else if (dirtyRef.current || (docRef.current?.temporary && docRef.current.source_kind !== 'blank'))
      confirmDocumentSwitch(editorRequest.source)
    else void load(editorRequest.source)
  }, [restored, editorRequest?.key])
  useEffect(() => {
    if (!sessionDraft) return
    ;(window as Data).__FORMLOOM_EDITOR_RECOVERY_PENDING__ = true
    return () => { (window as Data).__FORMLOOM_EDITOR_RECOVERY_PENDING__ = false }
  }, [sessionDraft])
  useEffect(() => {
    if (!doc || liveGeometry) return
    if (dirty && (model.layers.length > 4000 || count > 4000)) {
      cancelPendingDraft()
      if (readCache()?.doc === doc.id) {
        try {
          localStorage.removeItem(draftKey)
        } catch {}
      }
      setDraftCached(false)
      return
    }
    const persistDraft = () => {
      const previous = readCache()
      if (!dirty && previous?.dirty && previous.session !== recoverySession) return
      const cache: Draft = {
        doc: doc.id,
        revision: doc.revision,
        session: recoverySession,
        standalone: !doc.binding?.project,
        layers: dirty ? model.layers : [],
        selected: frame.current.selected,
        dirty,
        requestKey: intent.current,
        reference: dirty ? { ...referenceAsset.current, ...referencePose, opacity: refAlpha, visible: referenceVisible } : undefined,
      }
      try {
        localStorage.setItem(draftKey, JSON.stringify(cache))
        setDraftCached(true)
        persistFailed.current = false
      } catch {
        setDraftCached(false)
        if (!persistFailed.current) {
          persistFailed.current = true
          notify('草稿超出本机缓存，请保存文档后离开编辑器')
        }
      }
    }
    const now = performance.now()
    if (!draftMaxWaitStartRef.current) draftMaxWaitStartRef.current = now
    if (draftTimerRef.current !== null) {
      window.clearTimeout(draftTimerRef.current)
      draftTimerRef.current = null
    }
    pendingDraftFlushRef.current = persistDraft
    if (now - draftMaxWaitStartRef.current >= 2500) {
      draftMaxWaitStartRef.current = 0
      pendingDraftFlushRef.current = null
      persistDraft()
    } else {
      draftTimerRef.current = window.setTimeout(() => {
        draftTimerRef.current = null
        draftMaxWaitStartRef.current = 0
        pendingDraftFlushRef.current = null
        persistDraft()
      }, 600)
    }
    return () => {
      if (draftTimerRef.current !== null) {
        window.clearTimeout(draftTimerRef.current)
        draftTimerRef.current = null
      }
    }
  }, [doc, model.layers, dirty, liveGeometry, referencePose, refAlpha, referenceVisible, recoverySession])
  useEffect(() => {
    const onUnload = () => flushPendingDraft()
    const onVisibility = () => {
      if (document.hidden) flushPendingDraft()
    }
    ;(window as Data).__FORMLOOM_FLUSH_EDITOR_DRAFT__ = onUnload
    window.addEventListener('beforeunload', onUnload)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      if ((window as Data).__FORMLOOM_FLUSH_EDITOR_DRAFT__ === onUnload) {
        delete (window as Data).__FORMLOOM_FLUSH_EDITOR_DRAFT__
      }
      window.removeEventListener('beforeunload', onUnload)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [])
  useEffect(() => {
    return () => {
      flushPendingDraft()
    }
  }, [doc?.id])
  useEffect(() => {
    const hasUnsavedWork = !!doc && (dirty || (doc.temporary && doc.source_kind !== 'blank'))
    ;(window as Data).__FORMLOOM_EDITOR_DIRTY__ = hasUnsavedWork
    ;(window as Data).__FORMLOOM_EDITOR_WORK__ = hasUnsavedWork && doc.binding?.project
      ? { id: doc.id, revision: doc.revision, project: doc.binding.project } : null
    setEditorWorkspace(doc ? { id: doc.id, revision: doc.revision,
      project: doc.binding?.kind === 'project_face' ? doc.binding.project : undefined,
      name: doc.name, dirty: hasUnsavedWork, recoverable: draftCached } : null)
    return () => {
      ;(window as Data).__FORMLOOM_EDITOR_DIRTY__ = false
      ;(window as Data).__FORMLOOM_EDITOR_WORK__ = null
      setEditorWorkspace(null)
    }
  }, [dirty, doc, draftCached, setEditorWorkspace])
  useEffect(() => {
    if (!dirty) return
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])
  useEffect(() => {
    const requestedView = renderCanvas
    if (!doc || !requestedView || liveGeometry || page !== '06') return
    let active = true
    const timer = window.setTimeout(() => {
      readbackQueue.current = readbackQueue.current.then(async () => {
        if (!active) return
        setRendering(true)
        try {
          const png = await bytes('/editor/documents/' + doc.id + '/preview', {
            revision: doc.revision,
            ...(model.layers === doc.layers ? {} : {layers:model.layers}),
            canvas: requestedView,
          })
          if (!active) return
          const u = blobUrl(png, 'image/png')
          const decoded = new Image()
          decoded.src = u
          try { await decoded.decode() }
          catch (error) { URL.revokeObjectURL(u); throw error }
          if (!active) { URL.revokeObjectURL(u); return }
          const old = activePreview.current
          activePreview.current = u
          setPreview({url:u,view:requestedView})
          previewPixels.current = {element:decoded,view:requestedView,url:u}
          retainedMotion.current=null
          setPreviewHold(false)
          if (old) URL.revokeObjectURL(old)
          setPreviewError('')
        } catch (e) {
          if (
            active &&
            !actionLock.current &&
            docRef.current?.id === doc.id &&
            docRef.current?.revision === doc.revision
          ) {
            setPreviewError(message(e))
            if (isConflict(e)) void refreshConflict(doc.id, doc.revision)
          }
        } finally {
          if (active) setRendering(false)
        }
      })
    }, 95)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [doc?.id, doc?.revision, model.layers, liveGeometry, renderCanvas,page])
  useLayoutEffect(() => {
    const stage = svg.current
    if (!stage || page !== '06') return
    const update = () => setViewport({width:stage.clientWidth,height:stage.clientHeight,ratio:window.devicePixelRatio || 1})
    const observer = new ResizeObserver(update)
    observer.observe(stage)
    window.addEventListener('resize',update)
    let dprMedia: MediaQueryList | null = null
    const onDprChange = () => {
      watchDpr()
      update()
    }
    const watchDpr = () => {
      dprMedia?.removeEventListener('change', onDprChange)
      dprMedia = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`)
      dprMedia.addEventListener('change', onDprChange, { once: true })
    }
    watchDpr()
    update()
    return () => {
      dprMedia?.removeEventListener('change', onDprChange)
      dprMedia = null
      observer.disconnect()
      window.removeEventListener('resize',update)
    }
  }, [doc?.id,page])
  const detailVisibilityKey = useMemo(() => {
    const hidden: string[] = []
    visitLayers(scopedLayers, (layer, path) => {
      if (layer.hidden) hidden.push(path.join('.'))
    })
    return [
      groupScope ? 'g:' + groupScope.join('.') : '',
      isolation ? 'i:' + isolation.map(p => p.join('.')).join(';') : '',
      hidden.length ? 'h:' + hidden.join(',') : '',
    ].join('|')
  }, [scopedLayers, groupScope, isolation])
  const detailLayersIdsRef = useRef(new WeakMap<Layer[], number>())
  const detailLayersSeqRef = useRef(0)
  let detailLayersToken = detailLayersIdsRef.current.get(scopedLayers)
  if (detailLayersToken === undefined) {
    detailLayersToken = ++detailLayersSeqRef.current
    detailLayersIdsRef.current.set(scopedLayers, detailLayersToken)
  }
  const detailCacheKey = doc && detailView
    ? `${doc.id}@r${doc.revision}#L${detailLayersToken}|${detailVisibilityKey}|${detailKey}`
    : ''
  useEffect(() => {
    return () => {
      clearDetailCache()
    }
  }, [doc?.id])
  useEffect(() => {
    if (!doc || !detailView || liveGeometry || page !== '06') {
      detailPendingRef.current = null
      return
    }
    if (activeDetail && JSON.stringify(activeDetail.view) === detailKey) return
    detailLatestKeyRef.current = detailCacheKey
    const cached = detailCacheRef.current.get(detailCacheKey)
    if (cached && cached.layers === scopedLayers) {
      // Move hit to MRU position and apply immediately with 0ms latency
      detailCacheRef.current.delete(detailCacheKey)
      detailCacheRef.current.set(detailCacheKey, cached)
      detailUrl.current = cached.url
      flushDeferredDetailRevokes(cached.url)
      detailPixels.current = { element: cached.image, view: cached.view, url: cached.url }
      setDetail({ url: cached.url, view: cached.view, id: doc.id, revision: doc.revision, layers: scopedLayers })
      return
    }
    const job = {
      cacheKey: detailCacheKey,
      docId: doc.id,
      revision: doc.revision,
      layers: scopedLayers,
      useDocLayers: scopedLayers === doc.layers,
      requested: detailView,
    }
    const pumpDetail = async () => {
      if (detailInFlightRef.current) return
      const next = detailPendingRef.current
      if (!next) return
      detailPendingRef.current = null
      detailInFlightRef.current = true
      const epoch = detailEpochRef.current
      let url = ''
      try {
        const png = await bytes('/editor/documents/' + next.docId + '/preview', {
          revision: next.revision,
          ...(next.useDocLayers ? {} : { layers: next.layers }),
          canvas: next.requested,
          detail: true,
        })
        if (epoch !== detailEpochRef.current) return
        url = blobUrl(png)
        const image = new Image()
        image.src = url
        await image.decode()
        if (epoch !== detailEpochRef.current) return
        // Store in bounded LRU cache (keyed by doc/revision/visibility/isolation/viewport)
        const cache = detailCacheRef.current
        const existing = cache.get(next.cacheKey)
        if (existing && existing.url !== url) {
          if (existing.url === detailUrl.current) deferredDetailRevokeRef.current.add(existing.url)
          else URL.revokeObjectURL(existing.url)
        }
        cache.delete(next.cacheKey)
        cache.set(next.cacheKey, { url, image, view: next.requested, layers: next.layers })
        while (cache.size > 12) {
          const oldestKey = cache.keys().next().value
          if (oldestKey === undefined) break
          const evicted = cache.get(oldestKey)
          cache.delete(oldestKey)
          if (evicted) {
            if (evicted.url === detailUrl.current) deferredDetailRevokeRef.current.add(evicted.url)
            else URL.revokeObjectURL(evicted.url)
          }
        }
        const settledUrl = url
        url = ''
        if (detailLatestKeyRef.current === next.cacheKey) {
          detailUrl.current = settledUrl
          flushDeferredDetailRevokes(settledUrl)
          detailPixels.current = { element: image, view: next.requested, url: settledUrl }
          setDetail({ url: settledUrl, view: next.requested, id: next.docId, revision: next.revision, layers: next.layers })
        }
      } catch {
        // The registered base remains visible while the viewport settles.
      } finally {
        if (url) URL.revokeObjectURL(url)
        detailInFlightRef.current = false
        if (detailPendingRef.current) void pumpDetail()
      }
    }
    const timer = window.setTimeout(() => {
      if (detailLatestKeyRef.current !== job.cacheKey) return
      detailPendingRef.current = job
      void pumpDetail()
    }, 150)
    return () => {
      clearTimeout(timer)
      if (detailPendingRef.current?.cacheKey === job.cacheKey) {
        detailPendingRef.current = null
      }
    }
  }, [doc?.id, doc?.revision, scopedLayers, detailKey, detailCacheKey, liveGeometry, page])
  useEffect(()=>{
    const source=doc?.views?.reference
    const saved=doc?.views?.editor_reference
    const currentRef=referenceAsset.current
    if(!doc?.id || activeRef.current || currentRef.mode==='none') return
    let active=true
    const id=doc.id
    const ticket=referenceTicket.current
    const query = currentRef.mode==='local' && currentRef.asset
      ? '?asset=' + encodeURIComponent(currentRef.asset)
      : ''
    void bytes('/editor/documents/'+id+'/reference.png'+query).then(png=>{
      if(!active || activeRef.current || ticket!==referenceTicket.current) return
      const isLocal = currentRef.mode==='local' || saved?.mode==='local'
      installReference(blobUrl(png,'image/png'),isLocal?undefined:source?.rect,false)
    }).catch(error=>{if(active) notify(message(error))})
    return ()=>{active=false}
  },[doc?.id,referenceReload])
  useEffect(()=>{
    if(!refPic){setRefPixels(null);setSpectrum([]);return}
    let active=true
    void imagePixels(refPic).then(pixels=>{
      if(!active) return
      setRefPixels(pixels)
      setSpectrum(referenceColors(pixels))
    }).catch(error=>{if(active)notify(message(error))})
    return ()=>{active=false}
  },[refPic])
  useEffect(()=>{
    if(!doc || !renderCanvas || page!=='06' || (!groupScope && !isolation)) {
      if (activeScopePreviewRef.current) {
        URL.revokeObjectURL(activeScopePreviewRef.current)
        activeScopePreviewRef.current = ''
      }
      setScopePreview(null)
      return
    }
    if(liveGeometry) return
    let active=true
    const timer=window.setTimeout(()=>{
      readbackQueue.current=readbackQueue.current.then(async()=>{
        if(!active)return
        let u=''
        try{
          const png=await bytes('/editor/documents/'+doc.id+'/preview',
            {revision:doc.revision,layers:scopedLayers,canvas:renderCanvas})
          if(!active)return
          u=blobUrl(png,'image/png')
          const decoded=new Image()
          decoded.src=u
          await decoded.decode()
          if(!active){URL.revokeObjectURL(u);return}
          const old=activeScopePreviewRef.current
          activeScopePreviewRef.current=u
          setScopePreview({url:u,view:renderCanvas})
          if(old && old!==u)URL.revokeObjectURL(old)
        }catch(error){
          if(u)URL.revokeObjectURL(u)
          if(active)notify(message(error))
        }
      })
    },90)
    return ()=>{active=false;clearTimeout(timer)}
  },[doc?.id,doc?.revision,scopedLayers,!!groupScope,!!isolation,liveGeometry,renderCanvas,page])

  function isConflict(e: unknown) {
    return (
      (e as Data)?.status === 409 ||
      /409|revision_conflict|版本冲突|已更新/.test(message(e))
    )
  }
  async function refreshConflict(
    id: string,
    expected = docRef.current?.revision,
  ) {
    try {
      const d = await openDocument(id)
      if (
        docRef.current?.id !== id ||
        docRef.current?.revision !== expected ||
        d.revision === expected
      )
        return
      setDoc(d)
      setConflict(true)
      setDirty(true)
    } catch (e) {
      notify(message(e))
    }
  }
  function confirmDocumentSwitch(source: Data) {
    const current = docRef.current
    const owner = current?.binding?.kind === 'project_face' ? current.binding.project : undefined
    setPendingName(owner ? project?.name || '' : current?.name || '未命名贴图')
    setPending(source)
  }
  function selectSource(s: Data) {
    if (dirty || (doc?.temporary && doc.source_kind !== 'blank')) confirmDocumentSwitch(s)
    else void load(s)
  }
  async function finishDocumentSwitch(save: boolean) {
    const current = docRef.current
    if (!pending || !current || switchingDocument) return
    setSwitchingDocument(true)
    try {
      const splitImage = pending.kind === 'split_reference' ? await loadSplitReference(pending) : null
      if (pending.document) {
        if (pending.document === current.id) {
          setPending(null)
          return
        }
        await openDocument(pending.document)
      }
      const owner = current.binding?.kind === 'project_face' ? current.binding.project : undefined
      if (save) {
        if (owner) {
          if (!project || project.id !== owner) throw Error('请先打开这份编辑稿所属的工程')
          await saveWorkspace({ id: project.id, revision: project.revision, name: pendingName }, true)
        } else if (!await saveEditor({ name: pendingName.trim() })) throw Error('编辑文档尚未打开')
      } else {
        await api('/editor/documents/' + current.id + '/discard-work', { revision: current.revision, project: owner })
        cancelPendingDraft()
        try { localStorage.removeItem(draftKey) } catch {}
      }
      if (splitImage) {
        const document = await newDocument(pending, true)
        acceptSplit({ document, image: splitImage })
      } else {
        await load(pending)
      }
    } catch (error) { notify(message(error)) }
    finally { setSwitchingDocument(false) }
  }
  async function attachSplitReference() {
    const current = docRef.current
    const source = pending
    if (!current || source?.kind !== 'split_reference' || switchingDocument) return
    const ticket = ++referenceTicket.current
    loadingReference.current = true
    setSwitchingDocument(true)
    try {
      const image = await loadSplitReference(source)
      if (docRef.current?.id !== current.id || referenceTicket.current !== ticket) return
      referenceAsset.current = { mode: 'local', asset: source.asset_id }
      installReference(blobUrl(image))
      touchReference()
      setPending(null)
    } catch (error) { notify(message(error)) }
    finally {
      if (referenceTicket.current === ticket) loadingReference.current = false
      setSwitchingDocument(false)
    }
  }
  const [lastSave, setLastSave] = useState<{ id: string; time: string }>()
  const origin = doc?.source_kind === 'project_face'
    ? '工程 · ' + (({ left: '左车身', right: '右车身', front: '前部', rear: '后部', top_rear: '车顶' } as Data)[doc.binding?.side] || '车面')
    : ({ blank: '空白图组', vinyl_library: '图库副本', portrait_job: '立绘成品',
        module_c: '车标成品', split_reference: '裁切底图', c_group: '本地图组' } as Data)[doc?.source_kind] || '图组'
  function recordSave(id: string) {
    setLastSave({ id, time: new Date().toLocaleString('zh-CN', { hour12: false }) })
  }
  async function saveCurrent(allowConflict = false) {
    const d = docRef.current
    if (!d) throw Error('编辑文档尚未打开')
    if (loadingReference.current) throw Error('参考底图正在导入')
    if (conflict && !allowConflict)
      throw Error('请先核对较新的版本，再选择保存草稿')
    if (!dirtyRef.current) {
      const next = await api('/editor/documents/' + d.id + '/save-draft', { revision: d.revision })
      recordSave(next.id)
      docRef.current = next
      setDoc(next)
      writeCleanDraftCache(next)
      return next
    }
    const next = await api('/editor/documents/' + d.id + '/layers', {
      revision: d.revision,
      layers: frame.current.layers,
      canvas: d.canvas,
      reference: {...referenceAsset.current,...referencePose,opacity:refAlpha,visible:referenceVisible},
    })
    recordSave(next.id)
    setDoc(next)
    docRef.current = next
    setModel((v) => ({ ...v, layers: next.layers }))
    setDirty(false)
    dirtyRef.current = false
    setConflict(false)
    writeCleanDraftCache(next)
    return next
  }
  async function sendToLivery3D() {
    if (!pageAvailable('livery3d', settings)) {
      notify('当前工作区模式未开启「涂装编辑器」，请在「设置」中开启后再使用')
      return
    }
    const current = docRef.current
    if (!current) return
    if (!count) {
      notify('当前画布还没有图层，无法贴到涂装编辑器')
      return
    }
    await perform(async () => {
      try {
        const saved = await saveCurrent()
        if (saved.source_kind === 'livery_layers' && saved.livery_source?.document_id) {
          await api('/editor/documents/' + saved.id + '/writeback-livery', {
            revision: saved.revision,
            allow_ultra_layers: Boolean(settings.ultraLayers && caps?.ultra_layers?.supported),
          })
          await refreshAfterWrite(saved.id)
          if (pageAvailable('livery3d', settings)) {
            notify('已原位回写到 3D 涂装编辑器')
            dispatchLivery3DTransfer({
              kind: 'open_document',
              documentId: String(saved.livery_source.document_id),
            })
            go('livery3d')
          } else {
            notify('已原位回写到 3D 涂装草稿')
          }
          return
        }
        if (!pageAvailable('livery3d', settings)) return
        const sideHint = saved.binding?.side || current.binding?.side
        dispatchLivery3DTransfer({
          kind: 'insert_vinyl',
          vinylSource: {
            kind: 'editor_document',
            id: saved.id,
            revision: saved.revision,
          },
          vinylName: saved.name || current.name || '贴图编辑器草稿',
          targetSection: sideHint ? sideToSectionId(sideHint) : undefined,
        })
        go('livery3d')
      } catch (error) {
        if (!isConflict(error)) notify(message(error))
        throw error
      }
    })
  }
  const { registerEditorSave, registerEditorReload } = useApp()
  const latestSave = useRef<(options: EditorSaveOptions) => Promise<Data | null>>(async () => null)
  latestSave.current = async (options) => {
    const current = docRef.current
    if (!current) return null
    if (busy || actionLock.current || liveGeometry || scrub.current) throw Error('请等当前编辑操作结束')
    setBusy(true)
    actionLock.current=true
    try {
      if (loadingReference.current || conflict) throw Error('请先核对编辑文档和参考图')
      const result = await api('/editor/documents/' + current.id + '/save-work', {
        ...options, revision: current.revision,
        edit: dirtyRef.current ? { revision: current.revision, layers: frame.current.layers, canvas: current.canvas,
          reference: { ...referenceAsset.current, ...referencePose, opacity: refAlpha, visible: referenceVisible } } : undefined,
      })
      const next = result.document
      recordSave(next.id)
      docRef.current = next
      setDoc(next)
      setModel(previous => ({ ...previous, layers: next.layers }))
      dirtyRef.current = false
      setDirty(false)
      writeCleanDraftCache(next)
      return result
    }
    finally { actionLock.current=false;setBusy(false) }
  }
  useEffect(()=>{
    registerEditorSave((options)=>latestSave.current(options))
    return ()=>registerEditorSave(null)
  },[registerEditorSave])
  const discardEditor = useRef<(removed: boolean) => Promise<void>>(async () => {})
  discardEditor.current = async (removed) => {
    cancelPendingDraft()
    const currentId = docRef.current?.id
    if (currentId && readCache()?.doc === currentId) {
      try { localStorage.removeItem(draftKey) } catch {}
    }
    const seq = ++opening.current
    if (removed) {
      const fresh = await newDocument(emptySource, true)
      if (seq === opening.current) accept(fresh)
    } else if (docRef.current) {
      const reopened = await openDocument(docRef.current.id)
      if (seq === opening.current) accept(reopened)
    }
  }
  useEffect(() => {
    registerEditorReload((removed) => discardEditor.current(removed))
    return () => registerEditorReload(null)
  }, [registerEditorReload])
  async function perform(fn: () => Promise<void>) {
    if (actionLock.current || busy) return
    setRevisionError('')
    setBusy(true)
    actionLock.current = true
    try {
      await fn()
    } catch (e) {
      setRevisionError(message(e))
      const current = docRef.current,
        detail = (e as Data)?.detail
      if (current && isConflict(e)) {
        if (detail?.code === 'editor_revision_conflict')
          await refreshConflict(current.id)
        else if (
          /源产物或工程版本已经变化/.test(message(e)) &&
          current.binding
        ) {
          const b = current.binding,
            s =
              b.kind === 'project_face'
                ? {
                    kind: b.kind,
                    project: b.project,
                    side: b.side,
                    ...(b.instance ? { instance: b.instance } : {}),
                  }
                : { kind: 'module_c', job: b.job }
          try {
            const latest = await newDocument(s, true)
            setSourceConflict(latest)
            setPublish(false)
          } catch (err) {
            notify(message(err))
          }
        }
      }
    } finally {
      actionLock.current = false
      setBusy(false)
    }
  }
  async function insertGroup(source:Data) {
    if(!docRef.current || actionLock.current || busy) return
    setInsertMenu(false)
    await perform(async () => {
      const targetDoc = docRef.current
      if(!targetDoc) return
      try {
        const imported=await api('/editor/documents/imports',{source})
        if(docRef.current?.id!==targetDoc.id)return
        if(!imported.layers.length)return
        const base=frame.current
        if(countLayers(base.layers)+countLayers(imported.layers)>maxEditLayers){
          notify('插入会超过可编辑层数上限');return
        }
        const nodes=structuredClone(base.layers)
        const from=imported.canvas,to=targetDoc.canvas
        const scale=Math.min(1,to.world_width*.65/from.world_width,to.world_height*.65/from.world_height)
        const children=imported.layers as Layer[]
        for(const node of children){delete node.wire_compression_level;delete node.root}
        const group={type:'group',name:'插入图组',x:to.center_x-from.center_x*scale,
          y:to.center_y-from.center_y*scale,sx:scale,sy:scale,rot:0,z:nextZ(nodes),children}
        nodes.push(group)
        const nextFrame: Frame = {layers:nodes,selected:[nodes.length-1]}
        endWheelRotation()
        retainedMotion.current=null
        rememberEdit(base)
        frame.current=nextFrame
        setModel(nextFrame)
        setDirty(true)
      }catch(error){notify(message(error))}
    })
  }
  function chooseShape(type:number) {
    setWord(type)
    pulseEcho('shape:' + type)
    if(tool==='select') add(type)
  }
  function replaceShape(type:number) {
    const base=frame.current, path=base.selected
    if (busy || actionLock.current || !(type in catalog) || !path || base.extra?.length ||
        lockedPath(base.layers,path)) return
    const node=lookup(base.layers,path)
    if(!node || node.type==='group' || node.type===type)return
    const layers=copyTransformTargets(base.layers,[path],false)
    lookup(layers,path)!.type=type
    change({...base,layers})
    rememberShape(type)
  }
  function rememberShape(type:number) {
    setRecentShapes(old=>[type,...old.filter(id=>id!==type)].slice(0,18))
  }
  function brushPose(type:number, at:Point, from?:Point, proportional=false, centered=false) {
    if(!canvas || !catalog[type])return null
    const extent=Math.min(canvas.world_width,canvas.world_height)
    const pose=(center:Point,sx:number,sy:number)=>localMatrix({
      x:center.x,y:center.y,sx,sy,rot:tool==='draw'||tool==='mask'?brushAngle:0,
      skew:tool==='draw'||tool==='mask'?brushShear:0,
    } as Layer)
    if(!from){
      const baseScale = (extent / 512) / Math.max(1, view.zoom)
      return pose(at, baseScale, baseScale)
    }
    const [left,bottom,right,top]=catalog[type]
    let dx=at.x-from.x, dy=at.y-from.y
    if(proportional){
      const scale=Math.max(Math.abs(dx)/(right-left),Math.abs(dy)/(top-bottom))
      dx=(dx<0?-1:1)*scale*(right-left)
      dy=(dy<0?-1:1)*scale*(top-bottom)
    }
    const factor=centered?2:1
    const sx=Math.max(extent/10000,Math.abs(dx)*factor)/(right-left)
    const sy=Math.max(extent/10000,Math.abs(dy)*factor)/(top-bottom)
    const center=centered?from:{x:from.x+dx/2,y:from.y+dy/2}
    return pose(center,sx,sy)
      .translate(-(left+right)/2,-(bottom+top)/2)
  }
  function mirrorBrush(pose:DOMMatrix) {
    return new DOMMatrix().translate(2*canvas.center_x,0).scale(-1,1).multiply(pose)
  }
  function strokePose(at:Point,event:{clientX:number;clientY:number;shiftKey:boolean;altKey:boolean}) {
    const active=stroke.current
    if(!active)return brushPose(word,at)
    const moved=Math.hypot(event.clientX-active.screen.x,event.clientY-active.screen.y)>=4
    return moved?brushPose(active.type,at,active.from,event.shiftKey,event.altKey):brushPose(active.type,active.from)
  }
  function showBrush(pose:DOMMatrix|null) {
    const ghost=brushGhost.current
    if(!ghost)return
    ghost.setAttribute('visibility',pose?'visible':'hidden')
    if(!pose)return
    ghost.children[0].setAttribute('transform',pose.toString())
    if(sym)ghost.children[1].setAttribute('transform',mirrorBrush(pose).toString())
  }
  function add(type: number, at?: Point, pose?:DOMMatrix) {
    if (!(type in catalog)) return
    if (
      !canvas ||
      count + (sym ? 2 : 1) > maxEditLayers
    ) {
      notify('已到可编辑层数上限')
      return
    }
    mutate((nodes, p) => {
      let parent: Path = []
      if (groupScope) {
        const scoped = lookup(nodes, groupScope)
        if (scoped?.type === 'group' && Array.isArray(scoped.children) && !lockedPath(nodes, groupScope)) {
          parent = groupScope
        } else {
          setGroupScope(null)
        }
      } else if (p) {
        const picked = lookup(nodes, p)
        if (picked) parent = picked.type === 'group' ? p : p.slice(0, -1)
      }
      if (lockedPath(nodes, parent)) return
      const parentNode = parent.length ? lookup(nodes, parent) : null
      if (parent.length && (parentNode?.type !== 'group' || !Array.isArray(parentNode.children))) return
      const kids = parentNode ? parentNode.children : nodes
      const visibleCenter = (() => {
        const host = svg.current?.parentElement ?? svg.current
        if (host) {
          const rect = host.getBoundingClientRect()
          const hit = pointer({ clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 })
          if (hit && Number.isFinite(hit.x) && Number.isFinite(hit.y)) {
            return {
              x: hit.x + (sym ? (0.15 * canvas.world_width) / Math.max(1, view.zoom) : 0),
              y: hit.y,
            }
          }
        }
        return { x: canvas.center_x + (sym ? 0.15 * canvas.world_width : 0), y: canvas.center_y }
      })()
      const center = at ?? visibleCenter
      const world=pose??brushPose(type,center)
      if(!world)return
      const inverse=parentMatrix(nodes,[...parent,0]).inverse()
      const z=nextZ(kids)
      const item = {
        type, x:0, y:0, sx:1, sy:1, rot:0, skew:0,
        color: [...pen],
        alpha: 255,
        is_mask: tool==='mask',
        z,
      }
      if(!setLocalMatrix(item,inverse.multiply(world)))return
      const reflected={...item,sx:-item.sx,z:z+1}
      if(sym && !setLocalMatrix(reflected,inverse.multiply(mirrorBrush(world))))return
      kids.push(item)
      if(sym)kids.push(reflected)
      rememberShape(type)
      return [...parent, kids.length - 1]
    })
  }
  function applyPenColor(color:RGB) {
    setPen(color)
    const hex=colorHex(color)
    setRecentColors(old=>[hex,...old.filter(value=>value!==hex)].slice(0,16))
    const activeDocId = docRef.current?.id
    if (activeDocId) {
      setDocColors(old => {
        const next = [hex, ...old.filter(value => value !== hex)].slice(0, 24)
        persist('editor.docColors.' + activeDocId, next)
        return next
      })
    }
  }
  function paintLayersColor(base: Frame, color: RGB, matchReplace: string | null) {
    const hex = colorHex(color)
    const paths = selections(base)
    if (!paths.length) return null
    const nodes = structuredClone(base.layers)
    let edited = false
    visitLayers(nodes, (node, path) => {
      if (node.type === 'group' || node.is_mask || lockedPath(nodes, path) || !paths.some(p => covers(p, path))) return
      if (matchReplace && colorHex(node.color) !== matchReplace) return
      if (colorHex(node.color) === hex) return
      node.color = [...color]
      edited = true
    })
    return edited ? { ...base, layers: nodes } : null
  }
  function previewColor(color: RGB | null) {
    if (!color) {
      setColorPreview(null)
      return
    }
    if (busy || actionLock.current || liveGeometry || frame.current!==model) return
    const hex=colorHex(color)
    setColorPreview(previous=>{
      if(previous?.frame===model&&previous.hex===hex)return previous
      for(const node of previewTargets){
        if(colorHex(node.color)!==hex)return {frame:model,hex}
      }
      return null
    })
  }
  function applyColor(color:RGB) {
    applyPenColor(color)
    const hex=colorHex(color)
    const base=frame.current
    setColorPreview(null)
    if(actionLock.current)return
    const next=paintLayersColor(base, color, replaceColor)
    if(next) {
      if(canvasTint)setPreviewHold(true)
      change(next, base)
      if(replaceColor)setReplaceColor(hex)
    }
  }
  const applyColorRef = useRef(applyColor)
  applyColorRef.current = applyColor
  const applyPenColorRef = useRef(applyPenColor)
  applyPenColorRef.current = applyPenColor
  function screenPicker(apply?:(color:RGB)=>void) {
    if(screenSession.current)return
    const customApply = typeof apply === 'function' ? apply : undefined
    const dispatchColor = (color: RGB) => (customApply ? customApply(color) : applyColorRef.current(color))
    const target=docRef.current?.id
    if(inHost){
      screenSession.current=true
      notify('单击屏幕采色，Esc 取消')
      void invoke<RGB|null>('pick_screen_color').then(color=>{
        if(color&&docRef.current?.id===target)dispatchColor(color)
      }).catch(error=>notify(message(error))).finally(()=>{screenSession.current=false})
      return
    }
    const Picker=(window as any).EyeDropper
    if(!Picker)return notify('当前 WebView 不支持屏幕吸管')
    void new Picker().open().then((picked:{sRGBHex:string})=>{
      if(docRef.current?.id===target)dispatchColor(rgbHex(picked.sRGBHex))
    }).catch((error:Error)=>{if(error.name!=='AbortError')notify(error.message)})
  }
  useEffect(()=>{
    if(!inHost)return
    const cancel=()=>{
      if(screenSession.current)void invoke('cancel_screen_color').catch(()=>{})
    }
    const onEscape=(event:KeyboardEvent)=>{
      if(event.key!=='Escape'||!screenSession.current)return
      event.preventDefault()
      event.stopImmediatePropagation()
      cancel()
    }
    window.addEventListener('keydown',onEscape,true)
    return ()=>{
      window.removeEventListener('keydown',onEscape,true)
      cancel()
    }
  },[page,doc?.id])
  function applyOpacityToFrame(base: Frame, alpha: number, mode: 'scale' | 'uniform', sourceMax?: number) {
    const nodes = structuredClone(base.layers), paths = selections(base)
    if (!paths.length) return null
    const items: Layer[] = []
    visitLayers(nodes, (node, path) => {
      if (node.type !== 'group' && !node.is_mask && !lockedPath(nodes, path) && paths.some(p => covers(p, path))) items.push(node)
    })
    if (!items.length) return null
    const clamped = Math.max(0, Math.min(255, Math.round(alpha)))
    if (mode === 'uniform') {
      for (const item of items) item.alpha = clamped
    } else {
      const max = sourceMax ?? Math.max(...items.map(n => n.alpha ?? 255))
      for (const item of items) item.alpha = max ? Math.round((item.alpha ?? 255) * clamped / max) : clamped
    }
    return { ...base, layers: nodes }
  }
  function startOpacityScrub() {
    if (busy || actionLock.current) return
    endWheelRotation()
    const base = frame.current, paths = selections(base)
    if (!paths.length) return
    let max = 0
    visitLayers(base.layers, (node, path) => {
      if (node.type !== 'group' && !node.is_mask && !lockedPath(base.layers, path) && paths.some(p => covers(p, path))) {
        max = Math.max(max, node.alpha ?? 255)
      }
    })
    opacityScrub.current = { start: base, max, changed: false }
  }
  function changeOpacity(alpha: number, mode: 'scale' | 'uniform' = opacityMode) {
    const entry = opacityScrub.current
    if (entry) {
      const next = applyOpacityToFrame(entry.start, alpha, mode, entry.max)
      if (!next) return
      entry.changed = true
      setPreviewHold(true)
      frame.current = next
      setModel(next)
      return
    }
    const next = applyOpacityToFrame(frame.current, alpha, mode)
    if (next) change(next)
  }
  function finishOpacityScrub(cancelled = false) {
    const entry = opacityScrub.current
    opacityScrub.current = null
    if (!entry || !entry.changed) return
    if (cancelled) {
      frame.current = entry.start
      setModel(entry.start)
      return
    }
    change(frame.current, entry.start)
  }
  function selectColor() {
    const base=frame.current
    const source=lookup(base.layers,base.selected)
    const hex=replaceColor || (source?.color && colorHex(source.color))
    if(!hex)return notify('先选一个图层或选区颜色')
    const rgb=rgbHex(hex), paths:Path[]=[]
    for(const row of scopedRows) {
      if(row.locked||row.node.is_mask||row.node.alpha===0)continue
      const color=row.node.color as RGB
      const distance=Math.hypot(...color.map((value,i)=>value-rgb[i]))
      if(distance<=colorTolerance)paths.push(row.path)
    }
    if(paths.length)setModel({layers:base.layers,selected:paths.at(-1)!,extra:paths.slice(0,-1)})
  }
  function selectClusterPaths(paths:Path[]) {
    if(!paths.length)return
    setModel({layers:frame.current.layers,selected:paths.at(-1)!,extra:paths.slice(0,-1)})
    notify(`已选中同色组 · ${paths.length} 层`)
  }
  function applyClusterShift(paths:Path[], dH:number, dS:number, dL:number) {
    if(!paths.length)return
    const base=frame.current, nodes=structuredClone(base.layers)
    const set=new Set(paths.map(p=>p.join('.')))
    let count=0
    visitLayers(nodes,(node,path)=>{
      if(node.type==='group'||node.is_mask||lockedPath(nodes,path)||hiddenPath(nodes,path)||!set.has(path.join('.')))return
      const c=node.color as RGB|undefined
      if(!c||c.length<3)return
      node.color=shiftRgbHsl(c,dH,dS,dL)
      count++
    })
    if(count){
      change({...base,layers:nodes})
      notify(`已批量相对调色 · ${count} 层（可 ${shortcutLabel(keys.undo)} 撤销）`)
    }
  }
  function deleteSpecificLayer(path:Path) {
    const base=frame.current, nodes=structuredClone(base.layers)
    if(lockedPath(nodes,path))return notify('该图层已锁定')
    const refs=captureScopeRefs(nodes)
    const list=siblings(nodes,path), i=path[path.length-1]
    if(i<0||i>=list.length)return
    list.splice(i,1);reindex(list)
    restoreScopeRefs(nodes,refs)
    setRename(null);setHovered(null);closeContext()
    change({layers:nodes,selected:null})
    notify(`已删除命中图层（可 ${shortcutLabel(keys.undo)} 撤销）`)
  }
  function isolateSelected() {
    if(isolation){setIsolation(null);return}
    const paths=independent(selections(frame.current))
    if(paths.length)setIsolation(paths)
  }
  function editRow(path:Path,fields:Data){
    const base=frame.current,previous=lookup(base.layers,path)
    if(!previous)return
    if(path.length>1 && lockedPath(base.layers,path.slice(0,-1)))return
    if(!('hidden' in fields) && !('locked' in fields) && lockedPath(base.layers,path))return
    if(Object.entries(fields).every(([key,value])=>previous[key]===value))return
    const nodes=copyTransformTargets(base.layers,[path],false)
    Object.assign(lookup(nodes,path)!,fields)
    change({...base,layers:nodes})
  }
  function editProperties(base:Frame,fields:Data):Frame|null {
    const paths=independent(selections(base)).filter(p=>{
      const item=lookup(base.layers,p)
      if(!item)return false
      if('locked' in fields||'hidden' in fields)return p.length===1 || !lockedPath(base.layers,p.slice(0,-1))
      return !lockedPath(base.layers,p)
    })
    if(!paths.length)return null
    const nodes=copyTransformTargets(base.layers,paths,'skew' in fields)
    let edited=false
    for(const p of paths){
      const target=lookup(nodes,p)!
      if(target.type==='group'&&('color' in fields||'alpha' in fields||'is_mask' in fields))continue
      if(target.type==='group'&&'skew' in fields){
        const shear=new DOMMatrix([1,0,fields.skew,1,0,0])
        if(!target.children.every((child:Layer)=>setLocalMatrix(child,shear.multiply(localMatrix(child)))))return null
      }else{
        const clampScale=(v:number,fallback:number)=>
          Math.abs(v)<1e-4?(v<0||(v===0&&fallback<0)?-1e-4:1e-4):v
        const next={...fields}
        if('sx' in fields&&typeof next.sx==='number')next.sx=clampScale(next.sx,target.sx)
        if('sy' in fields&&typeof next.sy==='number')next.sy=clampScale(next.sy,target.sy)
        if(aspect&&'sx' in fields&&!('sy' in fields)&&target.sx)next.sy=clampScale(target.sy*next.sx/target.sx,target.sy)
        if(aspect&&'sy' in fields&&!('sx' in fields)&&target.sy)next.sx=clampScale(target.sx*next.sy/target.sy,target.sx)
        if(!Object.entries(next).some(([key,value])=>target[key]!==value))continue
        Object.assign(target,next)
      }
      edited=true
    }
    return edited?{...base,layers:nodes}:null
  }
  function modify(fields: Data) {
    const edited=editProperties(frame.current,fields)
    if(edited)change(edited)
  }
  function toggleSelected(field:'hidden'|'locked') {
    const node=lookup(frame.current.layers,frame.current.selected)
    if(node)modify({[field]:!node[field]})
  }
  function scrubDown(event:React.PointerEvent<HTMLSpanElement>,field:NumericProp) {
    if(event.button!==0||busy||scrub.current||drag.current||!n||!model.selected||lockedPath(model.layers,model.selected))return
    event.preventDefault()
    endWheelRotation()
    const node=event.currentTarget
    node.setPointerCapture(event.pointerId)
    scrub.current={start:frame.current,value:Number(n[field]??0),field,node,pointer:event.pointerId,
      prevX:event.clientX,delta:0,raf:0,changed:false}
  }
  function updateScrub(entry:NonNullable<typeof scrub.current>) {
    const {field,start}=entry
    let value=Math.round(clamp(entry.value+entry.delta,-1e7,1e7)*1e5)/1e5
    if((field==='sx'||field==='sy')&&Math.abs(value)<.0001)value=value<0||!value&&entry.value<0?-.0001:.0001
    const changed=value!==entry.value
    const next=changed?editProperties(start,{[field]:value}):start
    if(!next||!changed&&!entry.changed)return
    entry.changed=changed
    setLiveGeometry(true);setPreviewHold(true);setScrubValue(value)
    frame.current=next;setModel(next)
  }
  function scrubMove(event:React.PointerEvent<HTMLSpanElement>) {
    const entry=scrub.current
    if(!entry||event.pointerId!==entry.pointer)return
    const modifier=(event.shiftKey?10:1)*(event.altKey ? .1 : 1)
    entry.delta+=(event.clientX-entry.prevX)*scrubStep[entry.field]*modifier
    entry.prevX=event.clientX
    cancelAnimationFrame(entry.raf)
    entry.raf=requestAnimationFrame(()=>updateScrub(entry))
  }
  function scrubFinish(event:React.PointerEvent<HTMLSpanElement>) {
    const entry=scrub.current
    if(!entry||entry.pointer!==event.pointerId)return
    if(event.type==='pointerup')scrubMove(event)
    cancelAnimationFrame(entry.raf)
    if(event.type==='pointerup')updateScrub(entry)
    scrub.current=null
    if(entry.node.hasPointerCapture(entry.pointer))entry.node.releasePointerCapture(entry.pointer)
    if(event.type==='pointerup'&&entry.changed){change(frame.current,entry.start);retainedMotion.current=entry.start}
    else if(entry.changed){frame.current=entry.start;setModel(entry.start)}
    setScrubValue(null);setLiveGeometry(false)
  }
  function choose(path: Path | null, extend = false) {
    endWheelRotation()
    setRename(null)
    const previous = frame.current
    if (!path || !extend) {
      const result = { layers: previous.layers, selected: path }
      frame.current = result
      setModel(result)
      return result
    }
    const paths = selections(previous)
    const next = paths.some(other => same(path, other))
      ? paths.filter(other => !same(path, other)) : [path, ...paths]
    const result = { layers: previous.layers, selected: next[0] || null, extra: next.slice(1) }
    frame.current = result
    setModel(result)
    return result
  }

  function groupSelection(ungroup: boolean) {
    const current = frame.current
    const paths = independent(selections(current))
    if(!paths.length && !ungroup) {
      const nodes=structuredClone(current.layers)
      let scopePath: Path = []
      if (groupScope) {
        const scoped = lookup(nodes, groupScope)
        if (scoped?.type === 'group' && Array.isArray(scoped.children) && !lockedPath(nodes, groupScope)) {
          scopePath = groupScope
        } else {
          setGroupScope(null)
        }
      }
      const list=scopePath.length?lookup(nodes,scopePath)?.children as Layer[]|undefined:nodes
      if(!list)return
      list.push({type:'group',name:'新编组',x:0,y:0,sx:1,sy:1,rot:0,z:nextZ(list),children:[]})
      change({layers:nodes,selected:[...scopePath,list.length-1]})
      return
    }
    if (!paths.length || paths.some(path => lockedPath(current.layers, path))) return
    const common = paths[0].slice(0,-1)
    if (paths.some(path => !same(path.slice(0,-1), common))) return notify('请选择同一层级的图层进行编组')
    const nodes = structuredClone(current.layers)
    const refs = captureScopeRefs(nodes)
    const siblingsList = siblings(nodes, paths[0])
    const slots = paths.map(p => p.at(-1)!).sort((a,b) => a-b)
    const first = slots[0], at = siblingsList[first]
    if (ungroup) {
      if (slots.length !== 1 || at.type !== 'group') return
      const matrix = localMatrix(at)
      if (!at.children.every((child: Layer) => setLocalMatrix(child, matrix.multiply(localMatrix(child))))) return
      if (at.hidden) at.children.forEach((child: Layer) => { child.hidden = true })
      const kids = at.children as Layer[]
      if (at.wire_compression_level !== undefined && kids.length) kids[0].wire_compression_level = at.wire_compression_level
      siblingsList.splice(first, 1, ...kids)
      reindex(siblingsList)
      restoreScopeRefs(nodes, refs)
      change({layers: nodes, selected: kids.length ? [...common, first] : null,
        extra: kids.slice(1).map((_, i) => [...common, first+i+1])})
    } else {
      if(slots.length===1 && at.type==='group')return
      const children=slots.map(i=>siblingsList[i])
      for(const i of [...slots].reverse())siblingsList.splice(i,1)
      const atIndex=slots.at(-1)!-slots.length+1
      reindex(children)
      siblingsList.splice(atIndex, 0, {type:'group',name:'新编组',x:0,y:0,sx:1,sy:1,rot:0,flags:32,state:0,z:atIndex,children})
      reindex(siblingsList)
      restoreScopeRefs(nodes, refs)
      change({layers:nodes,selected:[...common,atIndex]})
    }
  }

  function unlockLayerTree(node: Layer) {
    delete node.locked
    if (node.type === 'group' && Array.isArray(node.children)) {
      for (const child of node.children) unlockLayerTree(child)
    }
  }

  function insertClonedEntries(
    entries: { layer: Layer; world: DOMMatrix }[],
    overrideParent?: Path,
    overflowVerb = '粘贴',
  ) {
    if (!entries.length) return
    const copies = entries.map(entry => {
      const layer = structuredClone(entry.layer)
      unlockLayerTree(layer)
      return {
        layer,
        world: DOMMatrix.fromMatrix(entry.world),
      }
    })
    if (count + countLayers(copies.map(c => c.layer)) > maxEditLayers) {
      notify(`超出最大层数上限（${maxEditLayers} 层），无法${overflowVerb}`)
      return
    }
    const base = frame.current, nodes = structuredClone(base.layers)
    let parent: Path = overrideParent ?? (base.selected ? base.selected.slice(0, -1) : (groupScope ?? []))
    if (parent.length) {
      const parentNode = lookup(nodes, parent)
      if (parentNode?.type !== 'group' || !Array.isArray(parentNode.children)) {
        if (!overrideParent && !base.selected && groupScope) setGroupScope(null)
        parent = []
      }
    }
    if (parent.length && lockedPath(nodes, parent)) return
    const into = parent.length ? lookup(nodes, parent)!.children : nodes
    const targetInv = parentMatrix(nodes, [...parent, 0]).inverse()
    if (!Number.isFinite(targetInv.a)) return
    const created: Path[] = []
    for (const { layer: item, world } of copies) {
      delete item.root
      delete item.wire_compression_level
      const shiftedWorld = new DOMMatrix().translate(4, -4).multiply(world)
      const local = targetInv.multiply(shiftedWorld)
      if (!setLocalMatrix(item, local)) continue
      item.z = nextZ(into)
      into.push(item)
      created.push([...parent, into.length - 1])
    }
    if (!created.length) return
    change({ layers: nodes, selected: created[0], extra: created.slice(1) }, base)
  }

  function pasteLayers(overrideParent?: Path) {
    insertClonedEntries(clipboard.current, overrideParent, '粘贴')
  }
  function copyLayers(unlockedOnly = false): number {
    const current = frame.current
    const paths = [...independent(selections(current))]
      .filter(path => !unlockedOnly || !lockedPath(current.layers, path))
      .sort((a, b) => a.join('.').localeCompare(b.join('.'), undefined, { numeric: true }))
    const items = paths.flatMap(path => {
      const node = lookup(current.layers, path)
      if (!node) return []
      const world = parentMatrix(current.layers, path).multiply(localMatrix(node))
      return [{ layer: structuredClone(node), world }]
    })
    if (items.length > 0) clipboard.current = items
    return items.length
  }
  function cutLayers() {
    const nCut = copyLayers(true)
    if (!nCut) {
      if (selections(frame.current).length) notify('所选图层已锁定，请先解锁后再剪切')
      return
    }
    remove()
    notify(`已剪切 ${nCut} 项图层（可 ${shortcutLabel(keys.paste)} 粘贴，或 ${shortcutLabel(keys.undo)} 撤销）`)
  }
  function remove() {
    const base = frame.current
    const nodes = structuredClone(base.layers)
    const paths = independent(selections(base)).filter(path => !lockedPath(nodes, path))
    if (!paths.length) return
    const refs = captureScopeRefs(nodes)
    setRename(null)
    const countLeavesOf = (node: Layer | undefined): number => {
      if (!node) return 0
      if (node.type !== 'group') return 1
      return Array.isArray(node.children) ? node.children.reduce((s, c) => s + countLeavesOf(c), 0) : 0
    }
    const deletedLeaves = paths.reduce((sum, p) => sum + countLeavesOf(lookup(nodes, p)), 0)
    if (paths.length > 1) {
      paths.sort((a, b) => b.join('.').localeCompare(a.join('.'), undefined, { numeric: true }))
      for (const p of paths) {
        const list = siblings(nodes, p)
        list.splice(p.at(-1)!, 1)
        reindex(list)
      }
      restoreScopeRefs(nodes, refs)
      change({ layers: nodes, selected: null }, base)
      if (deletedLeaves >= 50) notify(`已删除 ${deletedLeaves} 层（可 ${shortcutLabel(keys.undo)} 撤销）`)
      return
    }
    const p = paths[0]
    const list = siblings(nodes, p), i = p[p.length - 1]
    list.splice(i, 1)
    reindex(list)
    restoreScopeRefs(nodes, refs)
    const nextSel = list.length
      ? [...p.slice(0, -1), Math.min(i, list.length - 1)]
      : p.slice(0, -1).length
        ? p.slice(0, -1)
        : null
    change({ layers: nodes, selected: nextSel }, base)
    if (deletedLeaves >= 50) notify(`已删除 ${deletedLeaves} 层（可 ${shortcutLabel(keys.undo)} 撤销）`)
  }
  function duplicate(mirror = false, axis: 'x' | 'y' = 'x') {
    if (!mirror) {
      const base = frame.current
      const paths = [...independent(selections(base))]
        .filter((p) => !lockedPath(base.layers, p))
        .sort((a, b) => a.join('.').localeCompare(b.join('.'), undefined, { numeric: true }))
      if (!paths.length) return
      const unlockedParent = base.selected && !lockedPath(base.layers, base.selected)
        ? base.selected.slice(0, -1)
        : paths[0].slice(0, -1)
      const entries = paths.flatMap((path) => {
        const node = lookup(base.layers, path)
        if (!node) return []
        const world = parentMatrix(base.layers, path).multiply(localMatrix(node))
        return [{ layer: structuredClone(node), world }]
      })
      insertClonedEntries(entries, unlockedParent, '复写')
      return
    }
    const base = frame.current
    const nodes = structuredClone(base.layers)
    const paths = independent(selections(base)).filter((p) => !lockedPath(nodes, p))
    if (!paths.length) return
    const adding = paths.reduce((sum, p) => {
      const node = lookup(nodes, p)
      return sum + (node ? countLayers([node]) : 0)
    }, 0)
    if (count + adding > maxEditLayers) {
      notify('超出最大层数上限，无法镜像复制')
      return
    }
    const cx = canvas?.center_x ?? 0
    const cy = canvas?.center_y ?? 0
    const delta = new DOMMatrix()
      .translate(cx, cy)
      .scale(axis === 'x' ? -1 : 1, axis === 'y' ? -1 : 1)
      .translate(-cx, -cy)
    const created: Path[] = []
    for (const p of paths) {
      const list = siblings(nodes, p)
      const original = lookup(nodes, p)
      if (!original) continue
      const copy = structuredClone(original)
      delete copy.root
      delete copy.wire_compression_level
      const parent = parentMatrix(nodes, p)
      const mirrored = parent.inverse().multiply(delta).multiply(parent).multiply(localMatrix(copy))
      if (!setLocalMatrix(copy, mirrored)) continue
      copy.z = nextZ(list)
      list.push(copy)
      created.push([...p.slice(0, -1), list.length - 1])
    }
    if (!created.length) return
    pulseEcho(axis === 'x' ? 'mirrorH' : 'mirrorV')
    change({ ...base, layers: nodes, selected: created[0], extra: created.slice(1) })
  }
  function raise(step:'top'|'bottom'|'up'|'down'='top') {
    const base=frame.current
    const paths=independent(selections(base)).filter(p=>!lockedPath(base.layers,p))
    if(!paths.length)return
    const nodes=structuredClone(base.layers)
    const selected=new Set(paths.map(p=>lookup(nodes,p)!))
    const parents=new Set(paths.map(p=>siblings(nodes,p)))
    const scope=groupScope&&lookup(nodes,groupScope)
    const isolated=isolation?.map(p=>lookup(nodes,p))
    let changed=false
    for(const list of parents){
      const reordered=[...list]
      if(step==='top'||step==='bottom'){
        const moving=list.filter(node=>selected.has(node)), rest=list.filter(node=>!selected.has(node))
        reordered.splice(0,list.length,...(step==='top'?[...rest,...moving]:[...moving,...rest]))
      }else{
        const dir=step==='up'?1:-1
        for(let i=dir===1?reordered.length-2:1;i>=0&&i<reordered.length;i-=dir)
          if(selected.has(reordered[i])&&!selected.has(reordered[i+dir]))
            [reordered[i],reordered[i+dir]]=[reordered[i+dir],reordered[i]]
      }
      if(reordered.every((node,i)=>list[i]===node))continue
      list.splice(0,list.length,...reordered);reindex(list);changed=true
    }
    if(!changed)return
    const found=new Map<Layer,Path>()
    visitLayers(nodes,(node,p)=>{if(selected.has(node)||node===scope||isolated?.includes(node))found.set(node,p)})
    const ordered=[...selected].map(node=>found.get(node)!).filter(Boolean)
    if(scope)setGroupScope(found.get(scope)??null)
    if(isolated)setIsolation(isolated.flatMap(node=>node&&found.has(node)?[found.get(node)!]:[]))
    if(ordered[0])revealRow(ordered[0])
    change({...base,layers:nodes,selected:ordered[0]??null,extra:ordered.slice(1)})
  }
  function clampView(next: { zoom: number; x: number; y: number }) {
    const zoom = clamp(Number.isFinite(next.zoom) ? next.zoom : 1, MIN_CANVAS_ZOOM, MAX_CANVAS_ZOOM)
    if (!canvas) return { zoom, x: 0, y: 0 }
    const limitX = Math.min(canvas.width * 8, (5e6 * canvas.width) / Math.max(1, canvas.world_width))
    const limitY = Math.min(canvas.height * 8, (5e6 * canvas.height) / Math.max(1, canvas.world_height))
    const x = Number.isFinite(next.x) ? clamp(next.x, -limitX, limitX) : 0
    const y = Number.isFinite(next.y) ? clamp(next.y, -limitY, limitY) : 0
    return { zoom, x, y }
  }
  function zoomTo(zoom:number) {
    if(!canvas)return
    zoom=clamp(zoom,MIN_CANVAS_ZOOM,MAX_CANVAS_ZOOM)
    setView(previous=>clampView({zoom,x:previous.x+canvas.width/2*(1/previous.zoom-1/zoom),
      y:previous.y+canvas.height/2*(1/previous.zoom-1/zoom)}))
  }
  function fitCanvas() {setView({zoom:1,x:0,y:0})}
  function focusSelection() {
    if(!canvas||!bound)return
    const [l,b,r,t]=bound
    const zoom=clamp(.82/Math.max((r-l)/canvas.world_width,(t-b)/canvas.world_height),MIN_CANVAS_ZOOM,MAX_CANVAS_ZOOM)
    const x=canvas.width*((l+r)/2-canvas.center_x)/canvas.world_width+canvas.width/2
    const y=canvas.height*(canvas.center_y-(b+t)/2)/canvas.world_height+canvas.height/2
    setView(clampView({zoom,x:x-canvas.width/(2*zoom),y:y-canvas.height/(2*zoom)}))
  }
  function chooseGroup(path:Path) {
    if(lookup(frame.current.layers,path)?.type!=='group'||lockedPath(frame.current.layers,path))return
    setGroupScope(path);setIsolation(null);choose(null)
    setFold(old=>new Set([...old,path.join('.')]))
  }
  function selectParent() {
    const selected=frame.current.selected
    const parent=selected&&selected.length>1?selected.slice(0,-1):groupScope
    if(!parent)return
    const above=parent.slice(0,-1)
    setGroupScope(above.length?above:null)
    setIsolation(null);revealRow(parent);choose(parent)
  }
  function levelPaths(parent:Path,visibleOnly=false) {
    const nodes=frame.current.layers
    const level=parent.length?lookup(nodes,parent)?.children as Layer[]|undefined:nodes
    return (level??[]).flatMap((node,i)=>{
      const path=[...parent,i]
      return lockedPath(nodes,path)||visibleOnly&&node.hidden||isolation&&!isolation.some(item=>covers(item,path)||covers(path,item))?[]:[path]
    }).reverse()
  }
  function selectLevel() {
    const paths=levelPaths(groupScope??[])
    if(!paths.length)return
    revealRow(paths[0])
    const value={layers:frame.current.layers,selected:paths[0],extra:paths.slice(1)}
    frame.current=value;setModel(value)
  }
  function cycleLayer(reverse:boolean) {
    const selected=frame.current.selected
    const paths=levelPaths(selected?.slice(0,-1)??groupScope??[],true)
    if(!paths.length)return false
    const i=paths.findIndex(path=>same(path,selected))
    const path=paths[i<0?(reverse?paths.length-1:0):(i+(reverse?-1:1)+paths.length)%paths.length]
    revealRow(path);choose(path)
    return true
  }
  function shift(dx: number, dy: number) {
    const base = frame.current, nodes = structuredClone(base.layers)
    const paths = independent(selections(base)).filter(p=>!lockedPath(nodes,p))
    if (!paths.length) return
    for (const p of paths) shiftWorld(lookup(nodes,p)!, parentMatrix(nodes,p), dx,dy)
    change({...base,layers:nodes})
  }
  function reflect(axis: 'x' | 'y') {
    if (!bound) return
    pulseEcho(axis === 'x' ? 'flipH' : 'flipV')
    const base=frame.current, nodes=structuredClone(base.layers)
    const paths=independent(selections(base)).filter(path=>!lockedPath(nodes,path))
    if (!paths.length) return
    const x=(bound[0]+bound[2])/2, y=(bound[1]+bound[3])/2
    const delta=new DOMMatrix().translate(x,y).scale(axis==='x'?-1:1,axis==='y'?-1:1).translate(-x,-y)
    for (const path of paths) {
      const part=lookup(nodes,path)!, parent=parentMatrix(nodes,path)
      if (!setLocalMatrix(part,parent.inverse().multiply(delta).multiply(parent).multiply(localMatrix(part)))) return
    }
    change({...base,layers:nodes})
  }
  const keyFn = useRef<(e: KeyboardEvent) => void>(() => {})
  keyFn.current = (e) => {
    const target=e.target as HTMLElement
    const k=e.key.toLowerCase(),ctrl=e.ctrlKey||e.metaKey
    const pickerUndo=ctrl&&(k==='z'||k==='y')&&!!target.closest('.ed-hsv-popup')
    if(!pickerUndo&&target.closest('input,textarea,select,[role=combobox],[contenteditable=true]')||busy||pending||publish||
      scrub.current||flagSweep.current||drag.current||opacityScrub.current||stroke.current||document.querySelector('[aria-modal=true]'))return
    if((k==='?'||e.code==='Slash'&&e.shiftKey)&&!ctrl&&!e.altKey){e.preventDefault();setFlyout(old=>old==='help'?null:'help');return}
    if(!pickerUndo&&target.closest('.ed-popup'))return
    const chord=editorChord(e)
    const remapped=Object.keys(bindings).find(key=>bindings[key]===chord)
    if(remapped || bindings[chord]){
      e.preventDefault()
      if(!remapped)return
      endWheelRotation()
      const mode=(Object.keys(tools) as Tool[]).find(tool=>tools[tool][1]===remapped)
      if(mode){setTool(mode);return}
      const commands:Record<string,()=>void>={
        [keys.undo]:()=>travel(true),[keys.redo]:()=>travel(false),
        [keys.copy]:copyLayers,[keys.paste]:pasteLayers,[keys.duplicate]:()=>duplicate(),
        [keys.group]:()=>groupSelection(false),[keys.ungroup]:()=>groupSelection(true),
        [keys.flipH]:()=>reflect('x'),[keys.flipV]:()=>reflect('y'),
        [keys.focusMode]:()=>setFocusMode(value=>!value),
      }
      commands[remapped]?.()
      return
    }
    let action:(()=>void)|undefined
    if(e.code==='Backslash'&&!ctrl&&!e.altKey)action=()=>setPeek(true)
    else if(ctrl && !e.altKey){
      if(e.code==='Backslash'||k===keys.peek)action=()=>setFocusMode(value=>!value)
      else if(k==='r')action=renameSelected
      else if(k==='z'||k==='y')action=()=>travel(k==='z'&&!e.shiftKey)
      else if(k==='c')action=()=>{ const nCopy = copyLayers(); if (nCopy) notify(`已复制 ${nCopy} 项图层到剪贴板`) }
      else if(k==='x')action=cutLayers
      else if(k==='v')action=pasteLayers
      else if(k==='d')action=()=>duplicate()
      else if(k==='g')action=()=>groupSelection(e.shiftKey)
      else if(k==='a')action=selectLevel
      else if(k===']'||k==='[')action=()=>raise(k===']'?'top':'bottom')
      else if(k==='h'&&e.shiftKey)action=()=>toggleSelected('hidden')
      else if(k==='l'&&e.shiftKey)action=()=>toggleSelected('locked')
      else if(k==='='||k==='+'||k==='-')action=()=>zoomTo(view.zoom*(k==='-' ? .8 : 1.25))
    }else if(e.altKey && !ctrl){
      const alignment=alignments.find(([, ,key])=>key===k)
      if(k==='l'&&!e.shiftKey)action=collapseAll
      else if(k==='d'&&e.shiftKey)action=()=>duplicate(true)
      else if(alignment&&!e.shiftKey&&bound)action=()=>align(alignment[0])
      else if(n&&!e.shiftKey&&k.startsWith('arrow'))action=()=>{
        const v=0.2
        shift(k==='arrowright'?v:k==='arrowleft'?-v:0,k==='arrowup'?v:k==='arrowdown'?-v:0)
      }
    }else{
      if(k==='f2')action=renameSelected
      else if(k==='escape'&&(selectionLocked||groupScope||isolation||model.selected))action=()=>{
        if(selectionLocked)setSelectionLocked(false)
        else if(isolation)setIsolation(null)
        else if(groupScope){setGroupScope(null);choose(null)}
        else choose(null)
      }
      else if(k==='enter'&&e.shiftKey)action=selectParent
      else if(k==='enter'&&model.selected&&n?.type==='group'&&!target.closest('button'))
        action=()=>chooseGroup(model.selected!)
      else if(k==='tab'&&!target.closest('button,a,summary,[role=dialog]')){
        if(cycleLayer(e.shiftKey))e.preventDefault()
        return
      }
      else if(e.shiftKey&&(e.code==='Digit1'||k==='!'))action=fitCanvas
      else if(e.shiftKey&&(e.code==='Digit2'||['@','"'].includes(k)))action=focusSelection
      else if(!e.shiftKey&&/^[1-9]$/.test(k)&&pins[Number(k)-1])action=()=>chooseShape(pins[Number(k)-1])
      else if(e.shiftKey&&(k==='h'||k==='v'))action=()=>reflect(k==='h'?'x':'y')
      else if((k==='q'||k==='e')&&bound)action=()=>{
        const x=(bound[0]+bound[2])/2,y=(bound[1]+bound[3])/2
        transformSelection(new DOMMatrix().translate(x,y).rotate((e.shiftKey?15:1)*(k==='q'?-1:1)).translate(-x,-y))
      }
      else if(!e.shiftKey&&(Object.keys(tools) as Tool[]).some(mode=>tools[mode][1].toLowerCase()===k))
        action=()=>setTool((Object.keys(tools) as Tool[]).find(mode=>tools[mode][1].toLowerCase()===k)!)
      else if(k==='['||k===']')action=()=>raise(k===']'?'up':'down')
      else if(k==='0')action=fitCanvas
      else if(k===' '&&!target.closest('button,[role=treeitem]'))action=()=>{space.current=true}
      else if(n&&k==='delete')action=remove
      else if(n&&k.startsWith('arrow'))action=()=>{
        const v=e.shiftKey?10:1
        shift(k==='arrowright'?v:k==='arrowleft'?-v:0,k==='arrowup'?v:k==='arrowdown'?-v:0)
      }
    }
    if(action){e.preventDefault();endWheelRotation();action()}
  }
  function abortActiveInteractions() {
    cancelAnimationFrame(paintFrame.current)
    cancelAnimationFrame(hoverFrame.current)
    cancelInteractionRafs()
    cachedCtmRef.current = null
    clearCanvasHover()
    endWheelRotation()
    middleClick.current = null
    if (drag.current) {
      const pendingDrag = drag.current
      drag.current = null
      if (pendingDrag.moved) {
        frame.current = pendingDrag.undo ?? pendingDrag.start
        setModel(frame.current)
      }
    }
    setDraggingHandle(false)
    if (stroke.current) {
      stroke.current = null
      showBrush(null)
    }
    pan.current = null
    refDrag.current = null
    altPress.current = null
    if (marqueeRef.current) setMarqueeSync(null)
    if (opacityScrub.current) finishOpacityScrub(true)
    if (flagSweep.current) finishFlagSweep(false)
    clearDrop()
    const pendingScrub = scrub.current
    if (pendingScrub) {
      scrub.current = null
      cancelAnimationFrame(pendingScrub.raf)
      if (pendingScrub.node.hasPointerCapture(pendingScrub.pointer)) {
        pendingScrub.node.releasePointerCapture(pendingScrub.pointer)
      }
      if (pendingScrub.changed) {
        frame.current = pendingScrub.start
        setModel(pendingScrub.start)
      }
      setScrubValue(null)
    }
    if (hotbarDrag.current) {
      hotbarDrag.current = null
      setHotbarFloat(null)
      setHotbarLanding(null)
    }
    refFloatDrag.current = null
    setLiveGeometry(false)
    setGuides({})
    setHint(null)
    setLoupe(null)
    clearGroupPeekNow()
    setColorPreview(null)
  }
  // The editor handles shortcuts only while its page owns the canvas.
  useEffect(() => {
    if (page !== '06') return
    const f = (e: KeyboardEvent) => keyFn.current(e)
    const resetSpace = () => { space.current = false; setPeek(false) }
    const release = (e: KeyboardEvent) => {
      if (e.key === ' ') space.current = false
      if (e.code === 'Backslash') setPeek(false)
    }
    window.addEventListener('keydown', f)
    window.addEventListener('keyup',release)
    window.addEventListener('blur',resetSpace)
    return () => {
      window.removeEventListener('keydown', f)
      window.removeEventListener('keyup',release)
      window.removeEventListener('blur',resetSpace)
      abortActiveInteractions()
      resetSpace()
    }
  }, [page])
  useLayoutEffect(() => {
    cachedCtmRef.current = null
  }, [view.x, view.y, view.zoom, viewport.width, viewport.height, canvas, page])
  function readStageCtm(refresh = false): { ctm: DOMMatrix; inv: DOMMatrix } | null {
    if (!refresh && cachedCtmRef.current) return cachedCtmRef.current
    const ctm = svg.current?.getScreenCTM()
    if (!ctm) return null
    try {
      const entry = { ctm, inv: ctm.inverse() }
      cachedCtmRef.current = entry
      return entry
    } catch {
      return null
    }
  }
  function cancelLoupeRaf() {
    cancelAnimationFrame(loupeRafRef.current)
    loupeRafRef.current = 0
    loupePendingRef.current = null
  }
  function scheduleLoupe(at: Point, event: { clientX: number; clientY: number; altKey?: boolean }) {
    loupePendingRef.current = { at, clientX: event.clientX, clientY: event.clientY, altKey: Boolean(event.altKey) }
    if (!loupeRafRef.current) {
      loupeRafRef.current = requestAnimationFrame(() => {
        loupeRafRef.current = 0
        const pending = loupePendingRef.current
        loupePendingRef.current = null
        if (pending) showLoupe(pending.at, pending)
      })
    }
  }
  function cancelInteractionRafs() {
    cancelAnimationFrame(panRafRef.current)
    panRafRef.current = 0
    panPendingRef.current = null
    cancelAnimationFrame(marqueeRafRef.current)
    marqueeRafRef.current = 0
    marqueePendingRef.current = null
    cancelAnimationFrame(refDragRafRef.current)
    refDragRafRef.current = 0
    refDragPendingRef.current = null
    cancelLoupeRaf()
  }
  function pointer(e: { clientX: number; clientY: number }, refreshCtm = false): Point | null {
    const entry = readStageCtm(refreshCtm)
    if (!entry || !canvas) return null
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(entry.inv)
    return {
      x: (p.x / canvas.width - 0.5) * canvas.world_width + canvas.center_x,
      y: (0.5 - p.y / canvas.height) * canvas.world_height + canvas.center_y,
    }
  }
  function transformSelection(delta:DOMMatrix) {
    const base=frame.current,nodes=structuredClone(base.layers)
    const paths=independent(selections(base)).filter(path=>!lockedPath(nodes,path))
    if(!paths.length)return
    for(const path of paths) {
      const parent=parentMatrix(nodes,path), node=lookup(nodes,path)!
      if(!setLocalMatrix(node,parent.inverse().multiply(delta).multiply(parent).multiply(localMatrix(node))))return
    }
    change({...base,layers:nodes})
  }
  function makeDrag(from:Point,path:Path,start:Frame,undo?:Frame) {
    const chosen=selections(start)
    const boxes=chosen.map(path=>selectionBox(scopedRows,path)).filter((box):box is Box=>!!box)
    const box=boxes.length ? [Math.min(...boxes.map(b=>b[0])),Math.min(...boxes.map(b=>b[1])),
      Math.max(...boxes.map(b=>b[2])),Math.max(...boxes.map(b=>b[3]))] as Box : undefined
    const snap={x:[canvas!.center_x],y:[canvas!.center_y]}
    for(const row of scopedRows) {
      if(chosen.some(p=>covers(p,row.path)))continue
      const [l,b,r,t]=row.box
      snap.x.push(l,(l+r)/2,r);snap.y.push(b,(b+t)/2,t)
    }
    snap.x.sort((a,b)=>a-b);snap.y.sort((a,b)=>a-b)
    return {from,path,start,moved:false,undo,bounds:box,guides:snap}
  }
  function duplicateAtDrag(from:Point,path:Path) {
    const before=frame.current
    const paths=independent(selections(before).some(p=>covers(p,path))?selections(before):[path])
      .filter(p=>!lockedPath(before.layers,p))
    const objects=paths.map(p=>lookup(before.layers,p)!).filter(n=>n&&!n.root)
    if(!objects.length||count+countLayers(objects)>maxEditLayers)return false
    const nodes=structuredClone(before.layers),copies:Path[]=[]
    for(const p of paths) {
      const original=lookup(nodes,p)!
      if(original.root)continue
      const list=siblings(nodes,p),copy=structuredClone(original)
      delete copy.wire_compression_level
      copy.z=nextZ(list);list.push(copy)
      copies.push([...p.slice(0,-1),list.length-1])
    }
    drag.current=makeDrag(from,copies[0],{layers:nodes,selected:copies[0],extra:copies.slice(1)},before)
    drag.current.bounds=selectionBox(scopedRows,path)??undefined
    return true
  }
  function scopedTargetsAt(pt: Point) {
    const { hits, lockedTop } = selectStackAt(scopedRows, catalog, pt)
    const targets: Path[] = []
    const seen = new Set<string>()
    for (const row of hits) {
      const target = !isolation ? row.path.slice(0, (groupScope?.length ?? 0) + 1) : row.path
      const key = target.join('.')
      if (!seen.has(key)) {
        seen.add(key)
        targets.push(target)
      }
    }
    return { targets, lockedTop }
  }
  function pointInSmallSelection(pt: Point) {
    if (!singleObb) return false
    const minScreen = Math.min(singleObb.stageRect.width * view.zoom, singleObb.stageRect.height * view.zoom)
    if (minScreen >= 40) return false
    const rad = (-singleObb.rotDeg * Math.PI) / 180
    const dx = pt.x - singleObb.pivot.x
    const dy = pt.y - singleObb.pivot.y
    const lx = singleObb.pivot.x + dx * Math.cos(rad) - dy * Math.sin(rad)
    const ly = singleObb.pivot.y + dx * Math.sin(rad) + dy * Math.cos(rad)
    const padX = canvas ? (3 * canvas.world_width) / Math.max(1, canvas.width * view.zoom) : 0
    const padY = canvas ? (3 * canvas.world_height) / Math.max(1, canvas.height * view.zoom) : 0
    const [l, b, r, t] = singleObb.box
    return lx >= l - padX && lx <= r + padX && ly >= b - padY && ly <= t + padY
  }
  function enterGroup(e:React.MouseEvent<SVGSVGElement>){
    if(tool!=='select'||e.altKey||selectionLocked)return
    const p=pointer(e)
    if(!p)return
    const { targets } = scopedTargetsAt(p)
    const target = targets[0] ?? null
    if(!target)return
    const node = lookup(frame.current.layers, target)
    if(!node)return
    if(node.type==='group'){
      chooseGroup(target)
      return
    }
    if(!lockedPath(frame.current.layers, target)){
      choose(target)
      revealRow(target, false)
      setSelectionLocked(true)
    }
  }
  function pointerDown(e: React.PointerEvent<SVGSVGElement>) {
    endWheelRotation()
    clearCanvasHover()
    if(e.button===0)e.currentTarget.focus({preventScroll:true})
    if(e.button===1){
      e.preventDefault()
      const prior=middleClick.current
      const current={x:e.clientX,y:e.clientY,when:e.timeStamp}
      if(prior&&current.when>=prior.when&&current.when-prior.when<=320&&
          Math.hypot(current.x-prior.x,current.y-prior.y)<=6){
        middleClick.current=null
        pan.current=null
        fitCanvas()
        return
      }
      middleClick.current=current
    }else middleClick.current=null
    if (e.button === 1 || e.button === 0 && (tool==='hand'||tool==='select'&&space.current)) {
      e.preventDefault()
      const ctm = readStageCtm(true)?.ctm
      pan.current={x:e.clientX,y:e.clientY,from:view,middle:e.button===1,scaleX:ctm?.a,scaleY:ctm?.d}
      e.currentTarget.setPointerCapture(e.pointerId)
      return
    }
    if (e.button !== 0 || busy || actionLock.current) return
    const pt = pointer(e, true)
    if (!pt) return
    if(tool==='reference'){
      if(refPic)refDrag.current={from:pt,pose:referencePose}
      e.currentTarget.setPointerCapture(e.pointerId)
      return
    }
    if(tool==='draw'||tool==='mask'){
      if(stroke.current)return
      stroke.current={id:e.pointerId,type:word,from:pt,screen:{x:e.clientX,y:e.clientY}}
      e.currentTarget.setPointerCapture(e.pointerId)
      showBrush(brushPose(word,pt))
      return
    }
    const { targets } = scopedTargetsAt(pt)
    const path = targets[0] ?? null
    if(tool==='sample'||tool==='select'&&e.altKey){
      altPress.current={screen:{x:e.clientX,y:e.clientY},point:pt,path:tool==='select'?path:null}
      e.currentTarget.setPointerCapture(e.pointerId)
      showLoupe(pt,e)
      return
    }
    const curSel = selections(frame.current)
    const canDragCurrent = curSel.length > 0 && curSel.some(p => !lockedPath(frame.current.layers, p))
    if (selectionLocked && curSel.length > 0) {
      if (canDragCurrent) {
        drag.current = {
          ...makeDrag(pt, curSel[0], frame.current),
          screenFrom: { x: e.clientX, y: e.clientY },
        }
        e.currentTarget.setPointerCapture(e.pointerId)
      }
      return
    }
    if (e.shiftKey || e.ctrlKey || e.metaKey) {
      if (path) {
        choose(path,true)
        revealRow(path, false)
      } else {
        setMarqueeSync({from:pt,to:pt,startScreen:{x:e.clientX,y:e.clientY},additive:true})
        e.currentTarget.setPointerCapture(e.pointerId)
      }
      return
    }
    const topIsSelected = !!path && curSel.some(p => covers(p, path))
    const currentUnderCursor = !topIsSelected && canDragCurrent && (
      targets.some(t => curSel.some(p => covers(p, t))) || pointInSmallSelection(pt)
    )
    if (topIsSelected && path) {
      drag.current = {
        ...makeDrag(pt, path, frame.current),
        screenFrom: { x: e.clientX, y: e.clientY },
      }
      e.currentTarget.setPointerCapture(e.pointerId)
    } else if (currentUnderCursor) {
      drag.current = {
        ...makeDrag(pt, curSel[0], frame.current),
        screenFrom: { x: e.clientX, y: e.clientY },
        pendingSwitch: path,
      }
      e.currentTarget.setPointerCapture(e.pointerId)
    } else if (path) {
      const selected = choose(path)
      revealRow(path, false)
      drag.current = {
        ...makeDrag(pt, path, selected),
        screenFrom: { x: e.clientX, y: e.clientY },
      }
      e.currentTarget.setPointerCapture(e.pointerId)
    } else {
      const exitScopeOnClick = Boolean(groupScope)
      const preserveMulti = !exitScopeOnClick && curSel.length > 1
      if (!preserveMulti && !exitScopeOnClick) choose(null)
      setMarqueeSync({from:pt,to:pt,startScreen:{x:e.clientX,y:e.clientY},preserveMulti,exitScopeOnClick})
      e.currentTarget.setPointerCapture(e.pointerId)
    }
  }
  function resizeCursor(hx: number, hy: number, rotDeg: number, shear = false): string {
    if (shear) return hx ? 'ns-resize' : 'ew-resize'
    const base = Math.atan2(-hy, hx) * 180 / Math.PI
    const deg = (((base - rotDeg) % 180) + 180) % 180
    if (deg < 22.5 || deg >= 157.5) return 'ew-resize'
    if (deg < 67.5) return 'nwse-resize'
    if (deg < 112.5) return 'ns-resize'
    return 'nesw-resize'
  }
  function handleDown(e: React.PointerEvent<SVGElement>, x:number,y:number, spin=false) {
    if (e.button!==0 || busy || !model.selected || tool!=='select') return
    endWheelRotation()
    const from=pointer(e, true)
    if (!from) return
    e.stopPropagation()
    svg.current?.setPointerCapture(e.pointerId)
    setDraggingHandle(true)
    drag.current={
      ...makeDrag(from,model.selected,frame.current),
      handle:{
        x, y, spin,
        shear:!!e.ctrlKey&&!spin&&(!x||!y),
        rotDeg: singleObb?.rotDeg ?? 0,
        obb: singleObb?.box,
        pivot: singleObb?.pivot,
      },
    }
  }

  function endWheelRotation() {
    const burst=rotateBurst.current
    if(!burst)return
    window.clearTimeout(burst.timer)
    retainedMotion.current=burst.base
    rotateBurst.current=null
    setHint(null)
    setLiveGeometry(false)
  }
  function rotateFromWheel(event:WheelEvent,angle:number) {
    if(!angle||drag.current||scrub.current||busy||actionLock.current)return false
    let burst=rotateBurst.current
    const now=performance.now(), current=frame.current
    if(burst&&(now-burst.when>400||burst.last!==current)){endWheelRotation();burst=null}
    if(!burst){
      const paths=independent(selections(current)).filter(p=>!lockedPath(current.layers,p))
      const boxes=paths.map(path=>selectionBox(rows,path)).filter((box):box is Box=>!!box)
      if(!boxes.length)return false
      const x=(Math.min(...boxes.map(b=>b[0]))+Math.max(...boxes.map(b=>b[2])))/2
      const y=(Math.min(...boxes.map(b=>b[1]))+Math.max(...boxes.map(b=>b[3])))/2
      burst={base:current,last:current,paths,center:{x,y},total:0,timer:0,when:now}
    }
    const {x,y}=burst.center,total=burst.total+angle
    const delta=new DOMMatrix().translate(x,y).rotate(total).translate(-x,-y)
    const nodes=copyTransformTargets(burst.base.layers,burst.paths,false)
    for(const path of burst.paths){
      const parent=parentMatrix(nodes,path), node=lookup(nodes,path)!
      if(!setLocalMatrix(node,parent.inverse().multiply(delta).multiply(parent).multiply(localMatrix(node))))return false
    }
    const next={...burst.base,layers:nodes}
    if(!rotateBurst.current)change(next,burst.base)
    else {frame.current=next;setModel(next)}
    window.clearTimeout(burst.timer)
    burst.last=next;burst.total=total;burst.when=now
    burst.timer=window.setTimeout(endWheelRotation,400)
    rotateBurst.current=burst
    setLiveGeometry(true);setPreviewHold(true)
    setHint({at:{x:event.clientX,y:event.clientY},text:'旋转 '+(total>0?'+':'')+total+'°'})
    return true
  }
  wheelFn.current=event=>{
    const stage=svg.current, matrix=stage?.getScreenCTM()
    if(!stage||!matrix||!canvas)return
    event.preventDefault()
    const ctrl=event.ctrlKey||event.metaKey
    const delta=wheelPixels(event,stage.clientHeight)
    if(!delta.x&&!delta.y)return
    if(tool!=='reference'&&event.altKey&&rotateFromWheel(event,-wheelSteps(event)*(event.shiftKey?15:1)))return
    endWheelRotation()
    if((event.shiftKey&&!(tool==='reference'&&ctrl))||(!ctrl&&!event.shiftKey&&!event.altKey&&Math.abs(event.deltaX)>0)){
      const movement=new DOMPoint(event.shiftKey?(delta.y||delta.x):delta.x,event.shiftKey?0:delta.y,0,0)
        .matrixTransform(matrix.inverse())
      setView(previous=>clampView({...previous,x:previous.x+movement.x,y:previous.y+movement.y}))
      return
    }
    if(tool==='reference'&&refPic&&!ctrl){
      const point=pointer(event)
      if(!point)return
      setReferencePose(prev=>{
        const scale=clamp(prev.scale*Math.exp(-delta.y*.002),.1,15)
        if(!fittedReference)return {...prev,scale}
        const [x,y,w,h]=fittedReference
        return {x:prev.x+(point.x-x-w/2-prev.x)*(1-scale/prev.scale),
          y:prev.y+(point.y-y-h/2-prev.y)*(1-scale/prev.scale),scale}
      })
      touchReference()
      return
    }
    const at=new DOMPoint(event.clientX,event.clientY).matrixTransform(matrix.inverse())
    setView(previous=>{
      const zoom=clamp(previous.zoom*Math.exp(-delta.y*.002),MIN_CANVAS_ZOOM,MAX_CANVAS_ZOOM)
      const factor=previous.zoom/zoom
      return clampView({zoom,x:at.x+(previous.x-at.x)*factor,y:at.y+(previous.y-at.y)*factor})
    })
  }
  useEffect(()=>{
    if(page!=='06'||!canvas||!svg.current)return
    const stage=svg.current, wheel=(event:WheelEvent)=>wheelFn.current(event)
    stage.addEventListener('wheel',wheel,{passive:false})
    return ()=>stage.removeEventListener('wheel',wheel)
  },[canvas,page])
  function pointerMove(e: React.PointerEvent<SVGSVGElement>) {
    const moving = pan.current
    if (moving) {
      if(moving.middle&&Math.hypot(e.clientX-moving.x,e.clientY-moving.y)>6)middleClick.current=null
      panPendingRef.current = { clientX: e.clientX, clientY: e.clientY }
      if (!panRafRef.current) {
        panRafRef.current = requestAnimationFrame(() => {
          panRafRef.current = 0
          const cur = pan.current
          const next = panPendingRef.current
          panPendingRef.current = null
          if (!cur || !next) return
          const sx = cur.scaleX || svg.current?.getScreenCTM()?.a
          const sy = cur.scaleY || svg.current?.getScreenCTM()?.d
          if (sx && sy) {
            setView(clampView({ ...cur.from, x: cur.from.x - (next.clientX - cur.x) / sx, y: cur.from.y - (next.clientY - cur.y) / sy }))
          }
        })
      }
      return
    }
    const p=pointer(e)
    if(tool==='draw'||tool==='mask'){
      if(!stroke.current||stroke.current.id===e.pointerId)showBrush(p&&!busy?strokePose(p,e):null)
      return
    }
    if(refDrag.current&&p){
      refDragPendingRef.current = p
      if (!refDragRafRef.current) {
        refDragRafRef.current = requestAnimationFrame(() => {
          refDragRafRef.current = 0
          const ref = refDrag.current
          const pt = refDragPendingRef.current
          refDragPendingRef.current = null
          if (!ref || !pt) return
          setReferencePose({ ...ref.pose, x: ref.pose.x + pt.x - ref.from.x, y: ref.pose.y + pt.y - ref.from.y })
          touchReference()
        })
      }
      return
    }
    const press=altPress.current
    if(press&&p){
      if(press.path && Math.hypot(e.clientX-press.screen.x,e.clientY-press.screen.y)>=4){
        altPress.current=null;cancelLoupeRaf();setLoupe(null)
        duplicateAtDrag(press.point,press.path)
      }else{scheduleLoupe(p,e);return}
    }else if(p&&(tool==='sample'||tool==='select'&&e.altKey)&&!drag.current){scheduleLoupe(p,e);return}
    else if(loupe||loupeRafRef.current){cancelLoupeRaf();if(loupe)setLoupe(null)}
    const d = drag.current
    if (marqueeRef.current && p) {
      marqueePendingRef.current = p
      if (!marqueeRafRef.current) {
        marqueeRafRef.current = requestAnimationFrame(() => {
          marqueeRafRef.current = 0
          const pt = marqueePendingRef.current
          marqueePendingRef.current = null
          if (!pt) return
          setMarqueeSync(prev => (prev ? { ...prev, to: pt } : null))
        })
      }
      return
    }
    if (!d) {
      if (p && tool === 'select' && !busy && !context && !liveGeometry && !seeReferenceOnly && !selectionLocked && !space.current) {
        cancelAnimationFrame(hoverFrame.current)
        const hoverPt = p
        hoverFrame.current = requestAnimationFrame(() => {
          if (drag.current || pan.current || space.current) return
          const { targets, lockedTop } = scopedTargetsAt(hoverPt)
          const top = targets[0] ?? null
          if (top) {
            const node = lookup(frame.current.layers, top)
            if (!node) { setCanvasHover(null); return }
            const key = top.join('.')
            const isGroup = node.type === 'group'
            const nextInfo: CanvasHoverInfo = {
              path: top,
              key,
              name: label(node),
              color: !isGroup && !node.is_mask ? colorHex(node.color) : null,
              order: isGroup ? null : (node.z ?? 0) + 1,
              stackCount: targets.length,
              lockedOnly: false,
              isGroup,
            }
            setCanvasHover(prev => (
              prev && prev.key === nextInfo.key && prev.stackCount === nextInfo.stackCount && !prev.lockedOnly
                ? prev
                : nextInfo
            ))
          } else if (lockedTop) {
            const key = lockedTop.path.join('.')
            const nextInfo: CanvasHoverInfo = {
              path: null,
              key: 'locked:' + key,
              name: label(lockedTop.node),
              color: !lockedTop.node.is_mask ? colorHex(lockedTop.node.color) : null,
              order: (lockedTop.node.z ?? 0) + 1,
              stackCount: 0,
              lockedOnly: true,
              isGroup: false,
            }
            setCanvasHover(prev => (prev && prev.key === nextInfo.key && prev.lockedOnly ? prev : nextInfo))
          } else {
            setCanvasHover(prev => (prev ? null : prev))
          }
        })
      } else if (canvasHover) {
        clearCanvasHover()
      }
      return
    }
    if (!p) return
    const event={shiftKey:e.shiftKey,altKey:e.altKey,clientX:e.clientX,clientY:e.clientY}
    cancelAnimationFrame(paintFrame.current)
    paintFrame.current = requestAnimationFrame(() => moveLayers(d,p,event))
  }
  function moveLayers(d: NonNullable<typeof drag.current>, p: Point,
    event:{shiftKey:boolean;altKey:boolean;clientX:number;clientY:number}) {
    let dx = p.x - d.from.x,
      dy = p.y - d.from.y
    if (!d.handle && !d.moved && d.screenFrom && Math.hypot(event.clientX - d.screenFrom.x, event.clientY - d.screenFrom.y) < 4) return
    if (grid && event.shiftKey && !d.handle) {
      dx = Math.round(dx / 4) * 4
      dy = Math.round(dy / 4) * 4
    }
    if (!d.moved && Math.abs(dx) + Math.abs(dy) < 0.001) return
    if(!d.handle&&d.bounds&&d.guides&&!event.altKey) {
      const units=readStageCtm()?.ctm
      const tolerance={x:6*canvas!.world_width/(canvas!.width*(Math.abs(units?.a??1)||1)),
        y:6*canvas!.world_height/(canvas!.height*(Math.abs(units?.d??1)||1))}
      const matched=snapGuides(d.bounds,d.guides,dx,dy,tolerance)
      dx=matched.dx;dy=matched.dy;setGuides(matched)
    } else setGuides({})
    const paths = independent(selections(d.start)).filter(path => !lockedPath(d.start.layers,path))
    if (!paths.length) return
    const nodes = copyTransformTargets(d.start.layers,paths,false)
    if (d.handle) {
      const box = d.handle.obb ?? d.bounds
      if(!box)return
      const [l,b,r,t]=box
      const {x,y,spin,shear}=d.handle
      const rotDeg = d.handle.rotDeg ?? 0
      const pivot = d.handle.pivot ?? { x: (l + r) / 2, y: (b + t) / 2 }
      let delta: DOMMatrix,label:string
      if (spin) {
        const cx = d.bounds ? (d.bounds[0]+d.bounds[2])/2 : (l+r)/2
        const cy = d.bounds ? (d.bounds[1]+d.bounds[3])/2 : (b+t)/2
        let angle=(Math.atan2(p.y-cy,p.x-cx)-Math.atan2(d.from.y-cy,d.from.x-cx))*180/Math.PI
        if (event.shiftKey) angle=Math.round(angle/15)*15
        label=Math.round(angle)+'°'
        delta=new DOMMatrix().translate(cx,cy).rotate(angle).translate(-cx,-cy)
      } else {
        const rad = (-rotDeg * Math.PI) / 180
        const cR = Math.cos(rad), sR = Math.sin(rad)
        const ldx = cR * dx - sR * dy
        const ldy = sR * dx + cR * dy
        const ax=event.altKey?(l+r)/2:x<0?r:x>0?l:(r+l)/2
        const ay=event.altKey?(b+t)/2:y<0?t:y>0?b:(t+b)/2
        const extent=event.altKey?2:1
        let localDelta: DOMMatrix
        if(shear){
          const k=clamp(extent*(x ? x*ldy/Math.max(r-l,.001) : y*ldx/Math.max(t-b,.001)),-4,4)
          localDelta=new DOMMatrix().translate(ax,ay).multiply(new DOMMatrix([1,x?k:0,y?k:0,1,0,0])).translate(-ax,-ay)
          label='斜切 '+(Math.atan(k)*180/Math.PI).toFixed(1)+'°'
        }else{
          let sx=x ? Math.max(.02,1+extent*x*ldx/Math.max(r-l,.001)) : 1
          let sy=y ? Math.max(.02,1+extent*y*ldy/Math.max(t-b,.001)) : 1
          if (event.shiftKey || aspect) sx=sy=!y || x && Math.abs(sx-1)>=Math.abs(sy-1) ? sx : sy
          localDelta=new DOMMatrix().translate(ax,ay).scale(sx,sy).translate(-ax,-ay)
          label=Math.round(sx*100)+'% × '+Math.round(sy*100)+'%'
        }
        if (rotDeg) {
          const toWorld = new DOMMatrix().translate(pivot.x, pivot.y).rotate(rotDeg).translate(-pivot.x, -pivot.y)
          const toLocal = new DOMMatrix().translate(pivot.x, pivot.y).rotate(-rotDeg).translate(-pivot.x, -pivot.y)
          delta = toWorld.multiply(localDelta).multiply(toLocal)
        } else {
          delta = localDelta
        }
      }
      setHint({at:{x:event.clientX,y:event.clientY},text:label})
      for (const path of paths) {
        const parent=parentMatrix(nodes,path), node=lookup(nodes,path)!
        if (!setLocalMatrix(node,parent.inverse().multiply(delta).multiply(parent).multiply(localMatrix(node)))) return
      }
    } else {
      for (const path of paths) shiftWorld(lookup(nodes,path)!,parentMatrix(nodes,path),dx,dy)
      setHint({at:{x:event.clientX,y:event.clientY},text:Math.round(dx)+' · '+Math.round(dy)})
    }
    d.moved = true
    setLiveGeometry(true)
    setPreviewHold(true)
    const next = { ...d.start, layers: nodes }
    frame.current = next
    setModel(next)
  }
  function finishDrag(e: React.PointerEvent<SVGSVGElement>) {
    if(stroke.current?.id===e.pointerId){
      const at=pointer(e), type=stroke.current.type
      const pose=at&&e.type==='pointerup'?strokePose(at,e):null
      stroke.current=null
      if(pose && at && !busy && !actionLock.current)add(type,at,pose)
      showBrush(at&&pose?brushPose(type,at):null)
      return
    }
    cancelAnimationFrame(paintFrame.current)
    const pendingPan = panPendingRef.current
    const pendingRef = refDragPendingRef.current
    const pendingMarquee = marqueePendingRef.current
    cancelInteractionRafs()
    const at = pointer(e)
    cachedCtmRef.current = null
    if (e.type === 'pointerup' && pan.current && pendingPan) {
      const cur = pan.current
      const sx = cur.scaleX || svg.current?.getScreenCTM()?.a
      const sy = cur.scaleY || svg.current?.getScreenCTM()?.d
      if (sx && sy) {
        setView(clampView({ ...cur.from, x: cur.from.x - (pendingPan.clientX - cur.x) / sx, y: cur.from.y - (pendingPan.clientY - cur.y) / sy }))
      }
    }
    if(altPress.current){
      if(e.type==='pointerup'&&at){const color=sampleCanvas(at,tool==='sample'&&Boolean(e.altKey));if(color)applyColor(color)}
      altPress.current=null;setLoupe(null);return
    }
    if (e.type === 'pointerup' && refDrag.current && (at || pendingRef)) {
      const ref = refDrag.current
      const pt = at ?? pendingRef!
      setReferencePose({ ...ref.pose, x: ref.pose.x + pt.x - ref.from.x, y: ref.pose.y + pt.y - ref.from.y })
      touchReference()
    }
    refDrag.current=null
    if (e.type === 'pointerup' && drag.current) {
      if (at) {
        if (drag.current.moved || drag.current.handle) {
          moveLayers(drag.current, at, e)
        } else if (drag.current.pendingSwitch) {
          const target = drag.current.pendingSwitch
          choose(target)
          revealRow(target, false)
        }
      }
    }
    else if(drag.current){if(drag.current.moved){frame.current=drag.current.undo??drag.current.start;setModel(frame.current)}drag.current=null}
    setDraggingHandle(false)
    setLiveGeometry(false);setGuides({});setHint(null)
    pan.current=null
    if(e.type==='pointercancel')middleClick.current=null
    const activeMarquee = marqueeRef.current
    if (activeMarquee) {
      const {from,startScreen,preserveMulti,additive,exitScopeOnClick}=activeMarquee
      const to = at ?? pendingMarquee ?? activeMarquee.to
      const movedMarquee = !startScreen || Math.hypot(e.clientX - startScreen.x, e.clientY - startScreen.y) >= 4
      if (e.type === 'pointerup' && movedMarquee) {
        const hitPaths: Path[] = []
        const seen = new Set<string>()
        for (const row of scopedRows) {
          const { box, locked } = row
          if (
            locked ||
            Math.min(from.x, to.x) > box[0] ||
            Math.max(from.x, to.x) < box[2] ||
            Math.min(from.y, to.y) > box[1] ||
            Math.max(from.y, to.y) < box[3]
          ) continue
          const target = isolation ? row.path : row.path.slice(0, (groupScope?.length ?? 0) + 1)
          const key = target.join('.')
          if (!seen.has(key)) {
            seen.add(key)
            hitPaths.push(target)
          }
        }
        if (hitPaths.length) {
          let merged = hitPaths
          if (additive) {
            const existing = selections(frame.current)
            const mergedSeen = new Set<string>()
            const combined: Path[] = []
            for (const p of [...existing, ...hitPaths]) {
              const k = p.join('.')
              if (!mergedSeen.has(k)) {
                mergedSeen.add(k)
                combined.push(p)
              }
            }
            merged = combined
          }
          const next = { ...frame.current, selected: merged.at(-1)!, extra: merged.slice(0, -1) }
          frame.current = next
          setModel(next)
        } else if (exitScopeOnClick && !additive && selections(frame.current).length <= 1) {
          choose(null)
        }
      } else if (e.type === 'pointerup' && exitScopeOnClick) {
        setGroupScope(null)
        choose(null)
      } else if (e.type === 'pointerup' && preserveMulti) {
        const total = selections(frame.current).length
        if (total > 1) notify(`多选保护：已保留 ${total} 个选中图层（按 Esc 取消多选）`)
      }
      setMarqueeSync(null)
    }
    const d = drag.current
    drag.current = null
    if (d?.moved) {
      retainedMotion.current=d.start
      rememberEdit(d.undo ?? d.start)
      setDirty(true)
    }
  }
  function closeContext() {++pickerSequence.current;setContext(null)}
  function pickLayer(path:Path) {
    if(!selections(frame.current).some(p=>covers(p,path)))choose(path)
  }
  function openLayerMenu(event: React.MouseEvent, hit: Path) {
    event.preventDefault()
    if(busy)return
    ++pickerSequence.current
    setFlyout(null);setExpandedHitList(false);pickLayer(hit)
    setContext({kind:'layer',anchor:{x:event.clientX,y:event.clientY}})
  }
  async function pickOnCanvas(event: React.MouseEvent<SVGSVGElement>) {
    event.preventDefault()
    const point=pointer(event)
    if(!doc||!point||busy||drag.current)return
    const pickOnly = event.altKey
    const seq=++pickerSequence.current,anchor={x:event.clientX,y:event.clientY}
    event.currentTarget.focus({preventScroll:true})
    setFlyout(null);setExpandedHitList(false)
    if(!pickOnly && (peek||stickyPeek)){setContext({kind:'canvas',anchor});return}
    setContext({kind:'picking',anchor})
    try {
      const result=await api<{layers:LayerHit[]}>('/editor/documents/'+doc.id+'/pick',{
        revision:doc.revision,x:point.x,y:point.y,
        ...(dirty||groupScope||isolation?{layers:scopedLayers}:{}),
      })
      if(pickerSequence.current!==seq)return
      const hits=result.layers
      if(pickOnly){
        setContext({kind:'pick_only',anchor,hits})
        setExpandedHitList(true)
        return
      }
      if(hits.length)pickLayer(hits[0].path)
      setContext({kind:hits.length?'layer':'canvas',anchor,hits})
      if(hits.length>1)setExpandedHitList(true)
    }catch(error){
      if(pickerSequence.current===seq)setContext({kind:pickOnly?'pick_only':'canvas',anchor,error:message(error)})
    }
  }
  function revealRow(path:Path, focusRow = true) {
    pendingScroll.current={ path, focus: focusRow }
    const ancestors=path.slice(1).map((_,i)=>path.slice(0,i+1).join('.'))
    setFold(previous=>new Set([...previous,...ancestors]))
    if(ancestors.length)setFilterClosed(previous=>new Set([...previous].filter(key=>!ancestors.includes(key))))
  }
  function selectCanvasHit(path:Path) {
    if(!lookup(frame.current.layers,path))return
    closeContext();revealRow(path);choose(path)
  }
  useLayoutEffect(()=>{
    const pending=pendingScroll.current
    if(!pending||focusMode)return
    const { path, focus: shouldFocus } = pending
    const root=layerTree.current,key=path.join('.')
    const row=root?.querySelector<HTMLElement>('[data-layer-path="'+key+'"]')
    if(row){
      pendingScroll.current=null
      if(shouldFocus){
        const destination=rename&&same(rename.path,path)?row.querySelector<HTMLInputElement>('input.ed-row-name'):row
        destination?.focus({preventScroll:true})
      }
      row.scrollIntoView({block:'nearest',inline:'nearest'})
    } else if(root){
      const i=treeRows.findIndex(row=>row.key===key)
      if(i<0){pendingScroll.current=null;return}
      root.scrollTop=Math.max(0,i*TREE_ROW_HEIGHT-(root.clientHeight-TREE_ROW_HEIGHT)/2)
      setTreeViewport({top:root.scrollTop,height:root.clientHeight})
    }
  },[model.selected,treeRows,treeStart,treeEnd,focusMode,rename?.path])
  useLayoutEffect(()=>{
    const root=layerTree.current
    if(!root || focusMode || page!=='06')return
    const track=()=>setTreeViewport({top:root.scrollTop,height:root.clientHeight})
    const observer=new ResizeObserver(track)
    observer.observe(root)
    root.addEventListener('scroll',track,{passive:true})
    track()
    return ()=>{observer.disconnect();root.removeEventListener('scroll',track)}
  },[focusMode,page])
  function visibleTreeRows(){
    return treeRows.map(row=>row.path)
  }
  function treeClick(event:React.MouseEvent,path:Path){
    if(performance.now() - lastTreeDragEnd.current < 200) return
    if(event.shiftKey){
      const rows=visibleTreeRows(),from=rows.findIndex(p=>same(p,clickAnchor.current))
      const to=rows.findIndex(p=>same(p,path))
      if(from>=0&&to>=0){
        endWheelRotation()
        const extra=rows.slice(Math.min(from,to),Math.max(from,to)+1).filter(p=>!same(p,path))
        const selected={layers:frame.current.layers,selected:path,extra}
        frame.current=selected;setModel(selected)
        return
      }
    }
    clickAnchor.current=path
    choose(path,event.ctrlKey||event.metaKey)
  }
  function collapseAll(){
    setFold(new Set())
    const groups:string[]=[]
    visitLayers(frame.current.layers,(node,path)=>{if(node.type==='group')groups.push(path.join('.'))})
    setFilterClosed(new Set(groups))
  }
  useEffect(() => {
    if (!rename) return
    if (rename.layers !== model.layers) {
      setRename(null)
      return
    }
    if (pendingScroll.current && same(pendingScroll.current.path, rename.path)) return
    const key = rename.path.join('.')
    const idx = treeRows.findIndex((row) => row.key === key)
    if (idx < 0 || idx < treeStart || idx >= treeEnd) {
      setRename(null)
    }
  }, [rename, model.layers, treeRows, treeStart, treeEnd])
  function renameRow(path:Path){
    const layers=frame.current.layers
    const node=lookup(layers,path)
    if(!node)return
    endWheelRotation()
    setFocusMode(false)
    revealRow(path)
    choose(path);setRename({path,name:label(node),layers})
  }
  function renameSelected(){const path=frame.current.selected;if(path)renameRow(path)}
  function finishRename(input:HTMLInputElement,path:Path,name:string,next?:Path){
    if(input.dataset.committed)return
    input.dataset.committed='1'
    const current=lookup(frame.current.layers,path)
    if(current&&name.trim()!==label(current))editRow(path,{name:name.trim()})
    setRename(null)
    if(next)renameRow(next)
    else revealRow(path)
  }
  function toggleFilterPanel(){
    setTreeFilter(treeFilter===null?'':null);setFilterMode('all');setFilterColor(null);setFilterClosed(new Set())
  }
  function validDrop(paths:Path[],target:Path|null) {
    const layers=frame.current.layers
    return paths.length>0&&paths.every(p=>{const layer=lookup(layers,p);return layer&&!layer.root&&!lockedPath(layers,p)})&&
      (!target||!lockedPath(layers,target)&&!paths.some(p=>covers(p,target)))
  }
  function applySweep(path:Path){
    const entry=flagSweep.current,key=path.join('.')
    if(!entry||entry.seen.has(key))return
    entry.seen.add(key)
    const node=lookup(entry.draft.layers,path)
    if(!node||!!node[entry.field]===entry.value)return
    const layers=copyTransformTargets(entry.draft.layers,[path],false)
    lookup(layers,path)![entry.field]=entry.value
    entry.draft={...entry.draft,layers}
    frame.current=entry.draft;setModel(entry.draft)
  }
  function startFlagSweep(event:React.PointerEvent<HTMLButtonElement>,path:Path,field:LayerFlag){
    if(event.button!==0||busy||flagSweep.current||!layerTree.current)return
    const before=frame.current,node=lookup(before.layers,path)
    if(!node)return
    event.preventDefault();event.stopPropagation()
    endWheelRotation()
    layerTree.current.setPointerCapture(event.pointerId)
    const root=layerTree.current, bounds=root.getBoundingClientRect()
    const rows=treeRows.map(({path},index)=>({
      path,left:bounds.left+Math.min(path.length-1,6)*8,right:bounds.right,
      top:index*TREE_ROW_HEIGHT,bottom:(index+1)*TREE_ROW_HEIGHT-4,
    }))
    flagSweep.current={before,draft:before,field,value:!node[field],pointer:event.pointerId,
      seen:new Set(),lastY:event.clientY-bounds.top+root.scrollTop,rows}
    setSweeping(true);setLiveGeometry(true);setPreviewHold(true)
    applySweep(path)
  }
  function moveFlagSweep(event:React.PointerEvent<HTMLDivElement>){
    const entry=flagSweep.current
    if(!entry||entry.pointer!==event.pointerId)return
    const root=event.currentTarget, bounds=root.getBoundingClientRect()
    const to=event.clientY-bounds.top+root.scrollTop,from=entry.lastY
    entry.lastY=to
    if(event.clientY<bounds.top||event.clientY>bounds.bottom)return
    // Fast strokes can cross several rows between pointer events.
    for(const row of entry.rows){
      if(event.clientX>=row.left&&event.clientX<=row.right&&Math.min(from,to)<row.bottom&&Math.max(from,to)>=row.top)
        applySweep(row.path)
    }
  }
  function finishFlagSweep(apply:boolean,event?:React.PointerEvent<HTMLDivElement>){
    const entry=flagSweep.current
    if(!entry||event&&entry.pointer!==event.pointerId)return
    flagSweep.current=null
    if(layerTree.current?.hasPointerCapture(entry.pointer))layerTree.current.releasePointerCapture(entry.pointer)
    setSweeping(false);setLiveGeometry(false)
    if(apply&&entry.draft!==entry.before)change(entry.draft,entry.before)
    else {frame.current=entry.before;setModel(entry.before)}
  }
  const treeRowByKey = useMemo(() => {
    const map = new Map<string, (typeof treeRows)[number]>()
    for (const r of treeRows) map.set(r.key, r)
    return map
  }, [treeRows])
  const treeSpaceRef = useRef<HTMLDivElement | null>(null)
  const treeRootDropRef = useRef<HTMLDivElement | null>(null)
  const treeCollapsedDuringDragRef = useRef<string[]>([])

  const treeShredderItems = useMemo(
    () =>
      treeRows.map((r) => {
        const anc: string[] = []
        for (let d = 1; d < r.path.length; d++) anc.push(r.path.slice(0, d).join('.'))
        const locked = lockedPath(treeLayers, r.path)
        return {
          key: r.key,
          isGroup: r.node.type === 'group',
          isExpanded: r.node.type === 'group' && !r.closed,
          canDrag: !locked && !busy && !sweeping && !rename && !r.node.root,
          canDropInside: r.node.type === 'group' && !locked,
          ancestorKeys: anc,
        }
      }),
    [busy, rename, sweeping, treeLayers, treeRows],
  )

  const resolveTreeDragKeys = useCallback(
    (sourceKey: string) => {
      const current = frame.current
      const list = selections(current)
      const srcPath = treeRowByKey.get(sourceKey)?.path
      if (!srcPath) return []
      const paths = independent(list.some((p) => same(p, srcPath)) ? list : [srcPath])
      if (!validDrop(paths, null) || flagSweep.current || rename) return []
      return paths.map((p) => p.join('.'))
    },
    [rename, treeRowByKey],
  )

  const canTreeShredderDrop = useCallback(
    (dragKeys: string[], targetKey: string | null) => {
      const paths = dragKeys
        .map((k) => treeRowByKey.get(k)?.path)
        .filter((p): p is Path => Boolean(p && p.length))
      const target = targetKey ? treeRowByKey.get(targetKey)?.path ?? null : null
      return validDrop(paths, target)
    },
    [treeRowByKey],
  )

  const handleTreeShredderActivate = useCallback(
    (sourceKey: string, dragKeys: string[]) => {
      endWheelRotation()
      setGroupPeek(null)
      const srcRow = treeRowByKey.get(sourceKey)
      if (srcRow && !selections(frame.current).some((p) => same(p, srcRow.path))) {
        choose(srcRow.path)
      }
      setDraggingTree(true)
      // Temporarily collapse all expanded dragged groups so siblings part cleanly
      const toCollapse: string[] = []
      for (const k of dragKeys) {
        const r = treeRowByKey.get(k)
        if (r && r.node.type === 'group' && !r.closed && !toCollapse.includes(k)) {
          toCollapse.push(k)
        }
      }
      if (srcRow && srcRow.node.type === 'group' && !srcRow.closed && !toCollapse.includes(sourceKey)) {
        toCollapse.push(sourceKey)
      }
      treeCollapsedDuringDragRef.current = toCollapse
      if (toCollapse.length > 0) {
        if (hasFilter) {
          setFilterClosed((old) => {
            const next = new Set(old)
            for (const k of toCollapse) next.add(k)
            return next
          })
        } else {
          setFold((old) => {
            const next = new Set(old)
            for (const k of toCollapse) next.delete(k)
            return next
          })
        }
      }
    },
    [hasFilter, treeRowByKey],
  )

  const handleTreeShredderCommit = useCallback(
    (dragKeys: string[], targetKey: string | null, mode: ShredderDropMode) => {
      const paths = dragKeys
        .map((k) => treeRowByKey.get(k)?.path)
        .filter((p): p is Path => Boolean(p && p.length))
      const target = targetKey ? treeRowByKey.get(targetKey)?.path ?? null : null
      if (!validDrop(paths, target)) return
      const base = frame.current
      const nodes = structuredClone(base.layers)
      const moved = relocateLayers(nodes, paths, target, mode)
      if (!moved.length) return
      setGroupScope(null)
      setIsolation(null)
      clickAnchor.current = moved[0]
      revealRow(moved[0])
      change({ layers: nodes, selected: moved[0], extra: moved.slice(1) }, base)
    },
    [treeRowByKey],
  )

  const handleTreeShredderFinish = useCallback(
    (committed: boolean) => {
      lastTreeDragEnd.current = performance.now()
      setDraggingTree(false)
      setDropMark(null)
      const restoreKeys = treeCollapsedDuringDragRef.current
      treeCollapsedDuringDragRef.current = []
      if (!committed && restoreKeys.length > 0) {
        if (hasFilter) {
          setFilterClosed((old) => {
            const next = new Set(old)
            for (const k of restoreKeys) next.delete(k)
            return next
          })
        } else {
          setFold((old) => {
            const next = new Set(old)
            for (const k of restoreKeys) next.add(k)
            return next
          })
        }
      }
    },
    [hasFilter],
  )

  const treeShredder = useShredderReorder({
    items: treeShredderItems,
    rowHeight: TREE_ROW_HEIGHT,
    scrollContainerRef: layerTree,
    listContentRef: treeSpaceRef,
    rootDropRef: treeRootDropRef,
    disabled: busy || sweeping || Boolean(rename),
    allowNestIntoGroup: true,
    resolveDragKeys: resolveTreeDragKeys,
    canDropOn: canTreeShredderDrop,
    onDragActivate: handleTreeShredderActivate,
    onCommitDrop: handleTreeShredderCommit,
    onDragFinish: handleTreeShredderFinish,
  })
  const treeDraggedKeySet = useMemo(
    () => new Set(treeShredder.dragPreview?.dragKeys || []),
    [treeShredder.dragPreview],
  )
  const treeIsReordering = Boolean(treeShredder.draggingKey)
  function clearDrop(){
    treeShredder.cancelDrag()
    setDropMark(null);setDraggingTree(false)
  }

  function tree(){
    return treeRows.slice(treeStart,treeEnd).map(({node:v,path:p,key,closed,rootKey,hasMoreAtDepth},offset)=>{
        const visualIdx = treeStart + offset
        const group = v.type==='group', selected=selectedKeys.has(key), locked=lockedPath(treeLayers,p)
        const depth = Math.min(p.length - 1, 6)
        const railW = depth === 0 ? 10 : 10 + depth * 12 + 3
        const midY = (TREE_ROW_HEIGHT - 4) / 2
        const radius = 5.5
        const isInActiveBranch =
          !!activeTreeTrace &&
          depth > 0 &&
          activeTreeTrace.rootKey === rootKey &&
          visualIdx <= activeTreeTrace.visualIdx
        const isDragGhost = treeIsReordering && treeDraggedKeySet.has(key)
        const isDropInside =
          treeIsReordering &&
          treeShredder.dropIntent?.mode === 'inside' &&
          !treeShredder.dropIntent.toRoot &&
          treeShredder.dropIntent.targetKey === key
        return (
          <div
            key={key}
            ref={(el) => treeShredder.registerRowEl(key, el)}
            className={
              'ed-tree-virtual-row ed-bm-row' +
              (depth > 0 ? ' is-nested' : '') +
              (isDragGhost ? ' fl-shredder-row-ghost' : '') +
              (isDropInside ? ' fl-shredder-drop-inside' : '')
            }
            style={{top:visualIdx*TREE_ROW_HEIGHT,height:TREE_ROW_HEIGHT,['--tree-depth' as string]:depth}}
          >
            <svg
              className="ed-bm-svg"
              width={railW}
              height={TREE_ROW_HEIGHT}
              viewBox={`0 0 ${railW} ${TREE_ROW_HEIGHT}`}
              aria-hidden="true"
            >
              <line x1="4" y1="0" x2="4" y2={TREE_ROW_HEIGHT} className="ed-bm-rail" />
              {depth > 0 &&
                Array.from({ length: depth }, (_, dIdx) => {
                  const d = dIdx + 1
                  const tx = 11.5 + (d - 1) * 12
                  const hasMore = !!hasMoreAtDepth[dIdx]
                  const isSelfDepth = d === depth
                  const sameParent =
                    !!activeTreeTrace &&
                    activeTreeTrace.path.length > d &&
                    p.length > d &&
                    p.slice(0, d).every((seg, sIdx) => activeTreeTrace.path[sIdx] === seg)
                  const activePasses = isInActiveBranch && sameParent && activeTreeTrace!.path[d] < p[d]
                  const isSelfActive = isSelfDepth && !!activeTreeTrace && (activeTreeTrace.key === key || activeTreeTrace.anc.has(key))
                  const isSelfHover = isSelfDepth && !isSelfActive && hoveredTreeTrace?.key === key
                  if (!isSelfDepth) {
                    return hasMore ? (
                      <g key={d}>
                        <line x1={tx} y1="0" x2={tx} y2={TREE_ROW_HEIGHT} className="ed-bm-branch" />
                        {activePasses && <line x1={tx} y1="0" x2={tx} y2={TREE_ROW_HEIGHT} className="ed-bm-branch-active" />}
                      </g>
                    ) : null
                  }
                  const elbow = `M ${tx} 0 V ${midY - radius} Q ${tx} ${midY} ${tx + radius} ${midY} H ${railW - 1}`
                  return (
                    <g key={d}>
                      {hasMore && <line x1={tx} y1={midY - radius} x2={tx} y2={TREE_ROW_HEIGHT} className="ed-bm-branch" />}
                      <path d={elbow} className="ed-bm-branch" />
                      {activePasses && hasMore && <line x1={tx} y1="0" x2={tx} y2={TREE_ROW_HEIGHT} className="ed-bm-branch-active" />}
                      {isSelfHover && <path d={elbow} className="ed-bm-branch-hover" />}
                      {isSelfActive && <path d={elbow} className="ed-bm-branch-active" />}
                    </g>
                  )
                })}
            </svg>
            <div
              role="treeitem"
              data-layer-path={key}
              aria-selected={selected}
              aria-level={p.length}
              data-drop={dropMark?.key===key?dropMark.mode:undefined}
              aria-expanded={group ? !closed : undefined}
              tabIndex={0}
              className={
                'layer-row' + (group?' is-group':'') + (selected?' active':'') + (v.hidden?' is-hidden':'') + (locked?' is-locked':'') + (!selected && canvasHover?.path && canvasHover.key === key ? ' is-canvas-hover' : '')
              }
              onClick={event=>{if(!treeShredder.recentlyDragged())treeClick(event,p)}}
              onContextMenu={event => openLayerMenu(event, p)}
              onPointerDown={event=>treeShredder.handleRowPointerDown(key,event)}
              onPointerEnter={()=>{if(!treeIsReordering)setHovered(p)}} onPointerLeave={()=>setHovered(null)}
              onDoubleClick={event=>{event.stopPropagation();renameRow(p)}}
              onKeyDown={(e) => {
                if(e.target!==e.currentTarget||!(e.key==='Enter'||e.key===' '))return
                e.preventDefault();e.stopPropagation()
                if(e.key==='Enter'&&e.shiftKey){selectParent();return}
                if(e.key==='Enter'&&group){chooseGroup(p);return}
                choose(p,e.shiftKey||e.ctrlKey||e.metaKey)
              }}
            >
              {group ? (
                <span className="ed-group-lead">
                  <button
                    type="button"
                    className={'ed-twisty' + (!closed ? ' is-open' : '')}
                    aria-label={closed ? '展开子组' : '收起子组'}
                    data-tooltip={closed ? '展开子组' : '收起子组'}
                    onClick={(e) => {
                      e.stopPropagation()
                      if(hasFilter)setFilterClosed(old=>{const next=new Set(old);if(closed)next.delete(key);else next.add(key);return next})
                      else setFold(old=>{const next=new Set(old);if(closed)next.add(key);else next.delete(key);return next})
                    }}
                  >
                    <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M6 4.5 10 8l-4 3.5" />
                    </svg>
                  </button>
                  <GroupPreviewThumb node={v} onPeekStart={startGroupPeek} onPeekEnd={endGroupPeek} />
                </span>
              ) : (
                <LayerSilhouette node={v} catalog={catalog} definition={'#'+vectorPrefix+'-path-'+v.type}
                  soft={vectors[v.type]?.coverage?vectorPrefix+'-soft-'+v.type:undefined}/>
              )}
              {rename&&same(rename.path,p) ? <input className="ed-row-name" aria-label="图层名称"
                autoFocus value={rename.name} maxLength={80} onFocus={e=>e.currentTarget.select()}
                onClick={e=>e.stopPropagation()} onDoubleClick={e=>e.stopPropagation()}
                onChange={e=>setRename({...rename,name:e.target.value})}
                onBlur={e=>finishRename(e.currentTarget,p,rename.name)}
                onKeyDown={e=>{
                  e.stopPropagation()
                  if(!['Escape','Enter','Tab'].includes(e.key))return
                  e.preventDefault()
                  if(e.key==='Escape'){e.currentTarget.dataset.committed='1';setRename(null);revealRow(p);return}
                  const paths=e.key==='Tab'?visibleTreeRows():[]
                  const i=paths.findIndex(path=>same(path,p))
                  const next=i<0?undefined:paths[i+(e.shiftKey?-1:1)]
                  finishRename(e.currentTarget,p,rename.name,next)
                }}/>
                : (() => {
                  const customName = typeof v.name === 'string' ? v.name.trim() : ''
                  const alphaPct = !group && !v.is_mask && (v.alpha ?? 255) < 255 ? Math.round(((v.alpha ?? 255) / 255) * 100) : null
                  if (customName) {
                    return <span className="ed-row-name" data-tooltip={label(v)}>
                      {customName}
                      {v.is_mask && <em className="ed-row-pill">蒙版</em>}
                      {alphaPct !== null && <em className="ed-row-pill dot-num">{alphaPct}%</em>}
                    </span>
                  }
                  if (group) {
                    return <span className="ed-row-name is-muted" data-tooltip="双击可重命名编组">
                      编组{isDropInside && <em className="fl-shredder-nest-tag" style={{ marginLeft: 6 }}>放入组内</em>}
                    </span>
                  }
                  const hex = colorHex(v.color).toUpperCase()
                  return <span className="ed-row-name ed-row-tags" data-tooltip={`${label(v)} · ${hex} · 双击可重命名`}>
                    <span className="ed-row-swatch" style={{ background: hex }} aria-hidden="true" />
                    <span className="ed-row-shape">{label(v)}</span>
                    {v.is_mask ? <em className="ed-row-pill">蒙版</em> : null}
                    {alphaPct !== null ? <em className="ed-row-pill dot-num">{alphaPct}%</em> : null}
                  </span>
                })()}
              <button type="button" className="ed-mini ed-layer-flag" aria-label={v.hidden?'显示图层':'隐藏图层'}
                data-tooltip={(v.hidden?'显示':'隐藏')+' · '+keys.hidden} aria-pressed={!!v.hidden}
                onPointerDown={e=>startFlagSweep(e,p,'hidden')} onDoubleClick={e=>e.stopPropagation()}
                onClick={e=>{e.stopPropagation();if(!e.detail)editRow(p,{hidden:!v.hidden})}}>
                <ToolGlyph path={v.hidden?'M3 3l18 18M2 12s4-6 10-6 10 6 10 6-4 6-10 6-10-6-10-6':'M2 12s4-6 10-6 10 6 10 6-4 6-10 6-10-6-10-6m7 0a3 3 0 1 0 6 0 3 3 0 1 0-6 0'}/>
              </button>
              <button type="button" className="ed-mini ed-layer-flag" aria-label={v.locked?'解锁图层':'锁定图层'}
                data-tooltip={(v.locked?'解锁':'锁定')+' · '+keys.lock} aria-pressed={!!v.locked}
                onPointerDown={e=>startFlagSweep(e,p,'locked')} onDoubleClick={e=>e.stopPropagation()}
                onClick={e=>{e.stopPropagation();if(!e.detail)editRow(p,{locked:!v.locked})}}>
                <ToolGlyph path={v.locked?'M6 10h12v11H6zM8 10V7a4 4 0 0 1 8 0v3':'M6 10h12v11H6zM8 10V7a4 4 0 0 1 7-3'}/>
              </button>
              <span className={'dot-num ed-layer-order' + (group ? ' is-group-count' : '')}>
                {group ? `${countLayers(v.children)}层` : v.z + 1}
              </span>
            </div>
          </div>
        )
      })
  }
  function align(dir: string) {
    if (!canvas || !bound) return
    pulseEcho('align:' + dir)
    const [l, b, r, t] = bound,
      cx = canvas.center_x,
      cy = canvas.center_y,
      w = canvas.world_width,
      h = canvas.world_height
    shift(
      dir === '左'
        ? cx - w / 2 - l
        : dir === '中'
          ? cx - (r + l) / 2
          : dir === '右'
            ? cx + w / 2 - r
            : 0,
      dir === '上'
        ? cy + h / 2 - t
        : dir === '居中'
          ? cy - (t + b) / 2
          : dir === '下'
            ? cy - h / 2 - b
            : 0,
    )
  }
  function openDelivery() {
    const binding = docRef.current?.binding
    if (docRef.current?.source_kind === 'vinyl_library' && binding?.name) setName(binding.name)
    setLibrarySync({overwrite: false, save_as: false})
    setRevisionError('')
    setNameError('')
    setPublish(true)
  }
  async function refreshAfterWrite(id: string) {
    const fresh = await openDocument(id)
    if (docRef.current?.id !== id || docRef.current.revision > fresh.revision) return
    docRef.current = fresh
    setDoc(fresh)
    setModel(previous => ({...previous, layers: fresh.layers}))
    if (fresh.binding?.name) setName(fresh.binding.name)
    setPublish(false)
  }
  async function deliver(write: boolean) {
    if (!validName(name)) {
      setNameError('须为 1–11 个字符')
      return
    }
    await perform(async () => {
      if (write) {
        const saved = await saveCurrent()
        if (saved.source_kind === 'livery_layers') {
          await api('/editor/documents/' + saved.id + '/writeback-livery', {
            revision: saved.revision,
            allow_ultra_layers: Boolean(settings.ultraLayers && caps?.ultra_layers?.supported),
          })
          await refreshAfterWrite(saved.id)
          if (saved.livery_source?.document_id && pageAvailable('livery3d', settings)) {
            dispatchLivery3DTransfer({
              kind: 'open_document',
              documentId: String(saved.livery_source.document_id),
            })
          }
          notify(pageAvailable('livery3d', settings) ? '已原位回写到 3D 涂装编辑器' : '已原位回写到 3D 涂装草稿')
          return
        }
        await api('/editor/documents/' + saved.id + '/writeback', {
          revision: saved.revision,
          name,
        })
        await refreshAfterWrite(saved.id)
        if (saved.source_kind === 'project_face' && project?.id && saved.binding?.project === project.id)
          await openProject(project.id)
        if (saved.source_kind === 'module_c' && saved.binding?.job) {
          const id = saved.binding.job,
            row = await api('/module-c/jobs/' + id)
          const original = items.find(
            (v) => v.source?.kind === 'module_c' && v.source?.job === id,
          )
          const ref = jobs.find((v) => v.kind === 'mark' && v.id === id)
          trackJob('mark', { ...ref?.row, ...row })
          addItem({
            ...original,
            id: original?.id ?? 'mark-' + id,
            kind: 'mark',
            label:
              original?.label ?? ref?.row.uiLabel ?? '车标 ' + id.slice(0, 6),
            layers: row.result.layers,
            project: original?.project ?? ref?.row.uiProject,
            source: { kind: 'module_c', job: id },
            download: row.export_url || '/module-c/jobs/' + id + '/bundle.zip',
            preview: '/module-c/jobs/' + id + '/readback-320.png',
            meta: { version: row.editor_revision ?? 0 },
          }, true)
        }
        notify('已保存并检查通过')
      } else {
        const current = docRef.current
        if (!current) throw Error('编辑文档尚未打开')
        const zip = !dirtyRef.current && !current.temporary
          ? (await publishDocument(current, name)).zip
          : await bytes('/editor/documents/' + current.id + '/draft-bundle', {
            revision: current.revision, name, layers: frame.current.layers,
          })
        const result = await saveFormattedBundle(name, zip, exportFormat)
        if (result.path) notify('已导出 ' + result.filename)
        setPublish(false)
      }
    })
  }
  async function saveToLibrary(mode: 'overwrite' | 'save_as') {
    if (!libraryReady || !saveAccount) return
    if (!validName(name)) {
      setNameError('须为 1–11 个字符')
      return
    }
    await perform(async () => {
      const saved = await saveCurrent()
      const res = await api<Data>('/editor/documents/' + saved.id + '/save-library', {
        revision: saved.revision,
        name: name.trim(),
        mode,
        account: saveAccount,
        write_to_game: doc?.source_kind === 'vinyl_library' ? librarySync[mode] : false,
        folder_id: saveFolderId || null,
      })
      await refreshAfterWrite(saved.id)
      const actionLabel = doc?.source_kind === 'vinyl_library' && mode === 'overwrite' ? '已覆盖原贴图' : '已存入贴图库'
      const gameLabel = res.in_game ? '（已同步写入游戏存档）' : '（' + library.target?.label + '，仅本地）'
      notify(`${actionLabel}「${res.name || name.trim()}」· ${res.layers ?? deliveryCount} 层${gameLabel}`)
    })
  }
  function installReference(url:string,rect?:[number,number,number,number],reset=true) {
    const old=activeRef.current
    activeRef.current=url
    setRefBox(rect??null)
    if(reset){
      setReferencePose({x:0,y:0,scale:1})
      setRefAlpha(30)
      setReferenceVisible(true)
    }
    setRefPixels(null)
    setSpectrum([])
    setRefPic(url)
    if(old) URL.revokeObjectURL(old)
  }
  function touchReference() {
    dirtyRef.current=true
    setDirty(true)
  }
  async function pickReference(file?:File) {
    const id=docRef.current?.id
    if(!file || !id)return
    const ticket=++referenceTicket.current
    loadingReference.current=true
    try {
      const {asset_id}=await droppedImage(file)
      if(docRef.current?.id!==id || ticket!==referenceTicket.current)return
      referenceAsset.current={mode:'local',asset:asset_id}
      installReference(URL.createObjectURL(file))
      touchReference()
    } catch (error) {
      if(ticket===referenceTicket.current)notify(message(error))
    } finally {
      if(ticket===referenceTicket.current)loadingReference.current=false
    }
  }
  function changeReferenceOpacity(value: number) {
    setRefAlpha(value)
    setReferenceVisible(value > 0)
    touchReference()
  }
  function sampleCanvas(at:Point, forceRef = false):RGB|null {
    if(!canvas)return null
    const ref=(forceRef || referenceVisible || peek || stickyPeek) && referenceBox ? samplePixel(refPixels,
      (at.x-referenceBox[0])/referenceBox[2],1-(at.y-referenceBox[1])/referenceBox[3]) : null
    if (forceRef) return ref?.slice(0,3) as RGB ?? null
    function from(readback: SampleReadback|null) {
      if(!readback)return null
      const x=.5+(at.x-readback.view.center_x)/readback.view.world_width
      const y=.5-(at.y-readback.view.center_y)/readback.view.world_height
      if(x<0||x>=1||y<0||y>=1)return null
      if(!readback.image){
        const buffer=document.createElement('canvas')
        buffer.width=readback.element.naturalWidth
        buffer.height=readback.element.naturalHeight
        const ctx=buffer.getContext('2d',{willReadFrequently:true})
        if(!ctx)return null
        ctx.drawImage(readback.element,0,0)
        readback.image=ctx.getImageData(0,0,buffer.width,buffer.height)
      }
      return samplePixel(readback.image,x,y)
    }
    const detailed=detailPixels.current
    const onDetail = activeDetail && detailed?.url===activeDetail.url &&
      Math.abs(at.x-detailed.view.center_x)<detailed.view.world_width/2 &&
      Math.abs(at.y-detailed.view.center_y)<detailed.view.world_height/2
    const ink=from(onDetail ? detailed : previewPixels.current)
    if(peek||stickyPeek||(tool==='reference'&&ref)||!ink)return ref?.slice(0,3) as RGB ?? null
    if(!ref)return ink.slice(0,3) as RGB
    if(difference)return ink.slice(0,3).map((v,i)=>Math.abs(v-ref[i])) as RGB
    const layer=refTop?ref:ink, lower=refTop?ink:ref
    const opacity=layer[3]/255*(refTop?refAlpha/100:1)
    return layer.slice(0,3).map((v,i)=>Math.round(v*opacity+lower[i]*(1-opacity))) as RGB
  }
  function showLoupe(at:Point,event:{clientX:number;clientY:number;altKey?:boolean}) {
    const forceRef = tool === 'sample' && Boolean(event.altKey)
    const rgb=sampleCanvas(at, forceRef)
    if(!rgb||!canvas){setLoupe(null);return}
    const pixels=Array.from({length:25},(_,i)=>{
      const swatch=sampleCanvas({x:at.x+(i%5-2)*canvas.world_width/canvas.width,
        y:at.y+(2-Math.floor(i/5))*canvas.world_height/canvas.height}, forceRef)
      return swatch?colorHex(swatch):'transparent'
    })
    setLoupe({at:{x:event.clientX,y:event.clientY},rgb,pixels})
  }
  const drop = useImageDrop(
    page === '06' && !!doc,
    pickReference,
    (name) => notify(`不支持的图片格式：${name}（支持 PNG / JPG / WEBP / BMP / SVG）`),
  )
  useEffect(()=>{closeContext();setFlyout(null);setDraggingHandle(false)},[doc?.id,doc?.revision,page])
  const limit = count > maxExportLayers ? maxEditLayers : maxExportLayers,
    sourceLabels: Record<string, string> = {
      blank: '空白画布',
      module_c: '车标成品',
      portrait_job: '立绘任务',
      project_face: '工程车面',
      c_group: '原生图组',
      vinyl_library: '游戏图组副本',
    }
  const stageRect = (box: number[] | null) =>
    box && canvas
      ? {
          x:
            ((box[0] - canvas.center_x) / canvas.world_width + 0.5) *
            canvas.width,
          y:
            (0.5 - (box[3] - canvas.center_y) / canvas.world_height) *
            canvas.height,
          width: ((box[2] - box[0]) / canvas.world_width) * canvas.width,
          height: ((box[3] - box[1]) / canvas.world_height) * canvas.height,
        }
      : null
  const singleObb = useMemo(() => {
    const sel = selections(model)
    if (sel.length !== 1 || !canvas) return null
    const pathKey = sel[0].join('.')
    const hit = rows.find((r) => r.path.join('.') === pathKey)
    if (!hit || hit.node.type === 'group') return null
    const entry = catalog[String(hit.node.type)]
    const [x0, y0, x1, y1] = entry?.[5] ?? entry ?? [-64, -64, 64, 64]
    const pose = hit.pose
    const rotDeg = (Math.atan2(pose.b, pose.a) * 180) / Math.PI
    const pivot = { x: pose.e, y: pose.f }
    const unrot = new DOMMatrix()
      .translate(pivot.x, pivot.y)
      .rotate(-rotDeg)
      .translate(-pivot.x, -pivot.y)
      .multiply(pose)
    const pts = [
      unrot.transformPoint(new DOMPoint(x0, y0)),
      unrot.transformPoint(new DOMPoint(x1, y0)),
      unrot.transformPoint(new DOMPoint(x1, y1)),
      unrot.transformPoint(new DOMPoint(x0, y1)),
    ]
    const box: Box = [
      Math.min(...pts.map((p) => p.x)),
      Math.min(...pts.map((p) => p.y)),
      Math.max(...pts.map((p) => p.x)),
      Math.max(...pts.map((p) => p.y)),
    ]
    const sRect = stageRect(box)
    if (!sRect) return null
    const stagePivot = {
      x: ((pivot.x - canvas.center_x) / canvas.world_width + 0.5) * canvas.width,
      y: (0.5 - (pivot.y - canvas.center_y) / canvas.world_height) * canvas.height,
    }
    return { box, rotDeg, pivot, stageRect: sRect, stagePivot }
  }, [model.selected, model.extra, rows, catalog, canvas])
  const rect = singleObb?.stageRect ?? stageRect(bound)
  const boxTransform = singleObb && Math.abs(singleObb.rotDeg) > 0.01
    ? `rotate(${-singleObb.rotDeg} ${singleObb.stagePivot.x} ${singleObb.stagePivot.y})`
    : undefined
  const activeRotDeg = singleObb?.rotDeg ?? 0
  const boxDrag = marquee && stageRect([Math.min(marquee.from.x,marquee.to.x),Math.min(marquee.from.y,marquee.to.y),
    Math.max(marquee.from.x,marquee.to.x),Math.max(marquee.from.y,marquee.to.y)])
  const referenceRect=referenceBox && stageRect([referenceBox[0],referenceBox[1],
    referenceBox[0]+referenceBox[2],referenceBox[1]+referenceBox[3]])
  const seeReferenceOnly=peek||stickyPeek
  const refShown=referenceVisible || seeReferenceOnly
  const referenceImage=refShown && refPic && referenceRect && <image data-editor-reference=""
    href={refPic} {...referenceRect} pointerEvents="none"
    opacity={difference&&!seeReferenceOnly?1:refAlpha/100} style={{mixBlendMode:difference&&!seeReferenceOnly?'difference':'normal'}} />
  const worldTransform=canvas ? 'translate('+canvas.width/2+' '+canvas.height/2+') scale('+
    canvas.width/canvas.world_width+' '+(-canvas.height/canvas.world_height)+') translate('+
    (-canvas.center_x)+' '+(-canvas.center_y)+')' : ''
  const worldRect=(view:CanvasView|null)=>view?{x:view.center_x-view.world_width/2,
    y:view.center_y-view.world_height/2,width:view.world_width,height:view.world_height}:{x:0,y:0,width:1,height:1}
  const worldArea=worldRect(renderCanvas)
  const previewRect=(view:CanvasView)=>stageRect([view.center_x-view.world_width/2,
    view.center_y-view.world_height/2,view.center_x+view.world_width/2,view.center_y+view.world_height/2])!
  const detailRect = activeDetail && previewRect(activeDetail.view)
  const detailBase = (groupScope||isolation) ? scopePreview : preview
  const baseRect = detailBase && previewRect(detailBase.view)
  const rectPath = ({x,y,width,height}: {x:number;y:number;width:number;height:number}) =>
    `M${x},${y}h${width}v${height}h${-width}Z`
  const registered=canvas?.renderer==='portrait'&&!!canvas.backing_mode&&model.layers[0]?.type==='group'&&model.layers[1]?.type==='group'
  const motionBase=drag.current?.start??scrub.current?.start??rotateBurst.current?.base??retainedMotion.current
  const movingKey=motionBase?selections(motionBase).map(path=>path.join('.')).join(','):''
  const movingPaths=useMemo(()=>movingKey?movingKey.split(',').map(path=>path.split('.').map(Number)):undefined,[movingKey])
  const baselineLayers=motionBase?.layers
  const stationaryBase=useMemo(()=>baselineLayers?flatten(baselineLayers,catalog):undefined,[baselineLayers,catalog])
  const stationaryCanvas=useMemo(()=>canvas&&stationaryBase?previewFrame(canvas as CanvasView,stationaryBase):null,[canvas,stationaryBase])
  const vectorDefs=useMemo(()=> <VectorDefs prefix={vectorPrefix} ids={vectorIds} shapes={vectors}
    fallback={id=>silhouette(catalog,id)}/>,[vectorPrefix,vectorIds,vectors,catalog])
  const insertJobs=jobs.filter(job=>job.kind==='mark' && !!(job.row.result?.layers) && job.row.status==='complete')
  const hoveredRows=hovered&&!liveGeometry ? rows.filter(row=>covers(hovered,row.path)) : []
  const canvasHoveredRows=useMemo(() => {
    const target = canvasHover?.path
    if (!target || liveGeometry || hovered) return []
    if (chosenPaths.some(p => covers(p, target))) return []
    return scopedRows.filter(row => covers(target, row.path))
  }, [canvasHover?.path, liveGeometry, hovered, chosenPaths, scopedRows])
  const flashRows=useMemo(()=>{
    if(page!=='06'||seeReferenceOnly||liveGeometry||!selectedKeys.size)return []
    return scopedRows.filter(row=>{
      // Later erase masks cut the selected ink even when the mask row itself isn't selected.
      if(row.node.is_mask)return true
      let key=''
      return row.path.some(index=>{
        key=key ? key+'.'+index : String(index)
        return selectedKeys.has(key)
      })
    }).map(row=>{
      // Keep faint ink locatable. Native coverage still preserves soft edges and holes.
      const alpha=row.node.alpha??255
      return !row.node.is_mask&&alpha>0&&alpha<128 ? {...row,node:{...row.node,alpha:128}} : row
    })
  },[page,seeReferenceOnly,liveGeometry,selectedKeys,scopedRows])
  const canvasHoverKey = canvasHover?.path ? canvasHover.key : ''
  const treeBody=useMemo(()=>tree(),[treeRows,treeStart,treeEnd,selectedKeys,catalog,rename,groupScope,busy,dropMark,sweeping,canvasHoverKey,treeIsReordering,treeDraggedKeySet,treeShredder.dropIntent,hoveredTreeTrace,activeTreeTrace,vectors])
  function shortcutLabel(key:string) {return bindings[key]||key}
  function viewToggle(label:string,path:string,on:boolean,action:()=>void,disabled=false,shortcut?:string) {
    return <button type="button" aria-label={label} aria-pressed={on} data-tooltip={shortcut?label+" · "+shortcutLabel(shortcut):label}
      disabled={disabled} onClick={action}><ToolGlyph path={path}/></button>
  }
  function importLocal(insert:boolean) {
    void pickGroupSource().then(source=>{
      if(!source)return
      if(insert){setInsertMenu(false);void insertGroup(source)}
      else selectSource(source)
    }).catch(error=>notify(message(error)))
  }
  const titleOf=(field:'hidden'|'locked')=>field==='hidden'?(n?.hidden?'显示':'隐藏'):(n?.locked?'解锁':'锁定')
  const transformLocked=!model.selected||lockedPath(model.layers,model.selected)
  const pickerVisible=page==='06'&&!focusMode&&colorPicker?.document===(doc?.id??null)
  const pickedPaths=n?selections(model):[]
  const layerColor=replaceColor?rgbHex(replaceColor):leaf?n.color:pen
  function toggleColorPicker(trigger:HTMLButtonElement, mode:'layer'|'pen' = 'layer') {
    const rect=trigger.getBoundingClientRect()
    setColorPicker(pickerVisible && colorPicker?.mode === mode ? null : {
      document:doc?.id??null,
      pinned:false,
      mode,
      boundary:trigger.closest<HTMLElement>('#page-m06'),
      anchor:{x:rect.left-8,y:rect.top,fromRight:true,trigger},
    })
  }
  const action=(label:string,run:()=>void,shortcut?:string,disabled=false):MenuAction=>
    ({label,run,shortcut:shortcut&&shortcutLabel(shortcut),disabled})
  const canvasMenu:MenuAction[][]=[
    [action('粘贴',pasteLayers,keys.paste,!clipboard.current.length),action('插入图组',()=>setInsertMenu(true),undefined,!doc)],
    [action('适应画布',fitCanvas,keys.fit),action('重置缩放',fitCanvas,keys.reset)],
    [{label:'网格吸附',run:()=>setGrid(!grid),checked:grid},
      {label:'对称中轴',run:()=>setSym(!sym),checked:sym},
      {label:'透视底图',run:()=>setStickyPeek(!stickyPeek),shortcut:keys.peek,checked:stickyPeek,disabled:!refPic}],
  ]
  const layerMenu:MenuAction[][]=[
    [action('剪切',cutLayers,'Ctrl+X',transformLocked),
      action('复制',()=>{ const nCopy = copyLayers(); if (nCopy) notify(`已复制 ${nCopy} 项图层到剪贴板`) },'Ctrl+C',!n),
      action('复制副本',()=>duplicate(),keys.duplicate,transformLocked),
      action('粘贴',pasteLayers,keys.paste,!clipboard.current.length)],
    [action('移至顶层',()=>raise('top'),keys.top,transformLocked),action('上移一层',()=>raise('up'),keys.up,transformLocked),
      action('下移一层',()=>raise('down'),keys.down,transformLocked),action('移至底层',()=>raise('bottom'),keys.bottom,transformLocked)],
    [action('编组',()=>groupSelection(false),keys.group,transformLocked),
      action('解组',()=>groupSelection(true),keys.ungroup,transformLocked||n?.type!=='group'),
      action('聚焦到选中图层',focusSelection,keys.focus,!bound),
      action(isolation?'退出隔离':'隔离编辑',isolateSelected,undefined,!n&&!isolation),
      action('选中同色层',selectColor,undefined,!n||!leaf&&!replaceColor)],
    [action('水平翻转',()=>reflect('x'),keys.flipH,transformLocked),action('垂直翻转',()=>reflect('y'),keys.flipV,transformLocked),
      action(n?.is_mask?'取消蒙版':'转蒙版',()=>modify({is_mask:!n?.is_mask}),undefined,transformLocked||!leaf)],
    [action(titleOf('hidden'),()=>toggleSelected('hidden'),keys.hidden,!n||!!model.selected&&model.selected.length>1&&lockedPath(model.layers,model.selected.slice(0,-1))),
      action(titleOf('locked'),()=>toggleSelected('locked'),keys.lock,!n||!!model.selected&&model.selected.length>1&&lockedPath(model.layers,model.selected.slice(0,-1))),
      {...action('删除',remove,keys.remove,transformLocked),danger:true}],
  ]
  const zoomPct = Math.round(view.zoom * 100)
  const zoomMenu=[[action('适应画布',fitCanvas,keys.fit),action('聚焦所选',focusSelection,keys.focus,!bound)],
    [50,100,200].map(value=>({ ...action(value+'%',()=>zoomTo(value/100)), checked: zoomPct === value }))]
  const docMenu = [
    [
      action('载入本地图组', () => importLocal(false), undefined, busy),
      ...(canLibrary ? [action('从贴图库载入', () => pickLibraryGroups(), undefined, busy)] : []),
      action('插入图组…', () => setInsertMenu(true), undefined, !doc || busy),
    ],
    ...(canLibrary ? [[
      action('前往贴图库管理', () => go('library'), undefined, busy),
    ]] : []),
    [
      {
        ...action('删除当前工程', () => {
          if (!doc) return
          const targetId = doc.id
          const targetRevision = typeof doc.revision === 'number' ? doc.revision : undefined
          if (targetRevision === undefined) {
            notify('当前工程缺少版本号，请先刷新后再删除')
            return
          }
          setConfirmModal({
            title: '删除当前编辑工程',
            message: '确定删除当前编辑工程并放弃所有未保存修改吗？',
            confirmLabel: '确认删除',
            onConfirm: () => {
              void perform(async () => {
                await api('/editor/documents/' + encodeURIComponent(targetId) + '/delete', {
                  revision: targetRevision,
                })
                cancelPendingDraft()
                try { localStorage.removeItem(draftKey) } catch {}
                await loadInner(emptySource)
                notify('已删除当前编辑工程')
              })
            },
          })
        }, undefined, !doc || busy),
        danger: true,
      },
    ],
  ]
  function toggleFlyout(kind:'help'|'zoom'|'doc'|'handles') {
    closeContext();setFlyout(value=>value===kind?null:kind)
  }
  const zoomRect=flyout==='zoom'?zoomButton.current?.getBoundingClientRect():null
  const helpRect=flyout==='help'?helpButton.current?.getBoundingClientRect():null
  const docRect=flyout==='doc'?docMenuButton.current?.getBoundingClientRect():null
  const handlesRect=flyout==='handles'?handlesButton.current?.getBoundingClientRect():null
  const bankEnabled=bankAllowed&&restored&&!!caps?.offline_editor?.available
  const bankDisabled=!doc||busy
  const canReplace=leaf&&!transformLocked&&!model.extra?.length&&!bankDisabled
  const pinnedPaths=useMemo(()=>Object.fromEntries(pins.slice(0,9).flatMap(id=>{
    const shape=pinnedVectors[id], bounds=catalog[id]
    if(!shape || !bounds)return []
    const [l,b,r,t]=bounds
    return [[id,{d:shape.d,box:[l,-t,r-l,t-b].join(' ')}]]
  })),[pins,pinnedVectors,catalog])
  const shapeBank=useMemo(()=> <ShapeBank enabled={bankEnabled} disabled={bankDisabled}
    add={id=>chooseShapeRef.current(id)} replace={canReplace?id=>replaceShapeRef.current(id):undefined}
    pins={pins} pinnedPaths={pinnedPaths} recent={recentShapes} active={word}
    togglePin={id=>setPins(old=>old.includes(id)?old.filter(value=>value!==id):
      old.length<9?[...old,id]:[id,...old])}/>,[bankEnabled,bankDisabled,canReplace,pins,pinnedPaths,recentShapes,word])
  const projectColors=useMemo(()=>{
    const colors=new Set<string>()
    for(const entry of Object.values(project?.palette?.colors??{})){
      const hex=typeof entry==='string'?entry:(entry as {hex?:unknown}|null)?.hex
      if(typeof hex!=='string'||!/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(hex))continue
      const normalized=hex.length===4?'#'+[...hex.slice(1)].map(digit=>digit+digit).join(''):hex
      colors.add(normalized.toLowerCase())
    }
    return [...colors]
  },[project?.palette?.colors])
  const paintPalettes=[{title:'参考色',colors:spectrum},{title:'工程色卡',colors:projectColors},
    {title:'本稿历史色',colors:docColors},{title:'文档用色',colors:documentPalette},{title:'最近用色',colors:recentColors}]
  void version
  return (
    <div className={'editor-grid'+(focusMode?' ed-focus-mode':'')}>
      <aside className="panel ed-left" hidden={focusMode}>
          <div className="section-head">
            <span className="ed-tree-title-wrap">
              <span className="section-title">图层</span>
              <span className="section-meta dot-num ed-tree-count">
                {chosenPaths.length > 0 ? `${chosenPaths.length}/` : ''}{countLayers(treeLayers)}
              </span>
            </span>
            <button
              type="button"
              className="ed-tree-filter-btn"
              aria-label="筛选与查找图层"
              aria-pressed={treeFilter !== null || !!filterColor}
              data-tooltip="按名称、状态或颜色筛选图层"
              onClick={toggleFilterPanel}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M3 6h18M6 12h12M10 18h4" />
              </svg>
              <span>筛选</span>
            </button>
          </div>
          <div className="ed-tree-actions" role="toolbar" aria-label="图层快捷操作">
            <button
              type="button"
              aria-label="定位选中层"
              data-tooltip="滚动并高亮当前选中图层"
              disabled={!chosenPaths.length}
              onClick={() => { if (chosenPaths[0]) revealRow(chosenPaths[0]) }}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="6" />
                <circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none" />
                <path d="M12 2v3M12 19v3M2 12h3M19 12h3" />
              </svg>
              <span>定位</span>
            </button>
            <button
              type="button"
              aria-label="新建编组"
              data-tooltip={'新建编组 · ' + shortcutLabel(keys.group)}
              disabled={busy || !doc}
              onClick={() => groupSelection(false)}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.7-.9L9.6 3.9A2 2 0 0 0 7.9 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" />
                <path d="M12 10.5v5M9.5 13h5" />
              </svg>
              <span>编组</span>
            </button>
            <button
              type="button"
              aria-label="解组"
              data-tooltip={'解散当前分组 · ' + shortcutLabel(keys.ungroup)}
              disabled={busy || n?.type !== 'group'}
              onClick={() => groupSelection(true)}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="3" y="3" width="8" height="8" rx="1.8" />
                <rect x="13" y="13" width="8" height="8" rx="1.8" />
                <path d="M15 5h4v4M9 19H5v-4" />
              </svg>
              <span>解组</span>
            </button>
            <button
              type="button"
              aria-label="全部折叠"
              data-tooltip={'折叠全部图层组 · ' + shortcutLabel(keys.collapse)}
              onClick={collapseAll}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="m7 20 5-5 5 5M7 4l5 5 5-5" />
              </svg>
              <span>折叠</span>
            </button>
            <button
              type="button"
              className="is-danger"
              aria-label="删除图层"
              data-tooltip={'删除选中图层 · ' + shortcutLabel(keys.remove)}
              disabled={busy || !n}
              onClick={remove}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6M10 11v6M14 11v6" />
              </svg>
              <span>删除</span>
            </button>
          </div>
          {treeFilter!==null&&<div className="ed-tree-filter">
            <input className="text-input ed-layer-filter" aria-label="按名称过滤图层" placeholder="查找图层" autoFocus
              value={treeFilter} onChange={e=>{setFilterClosed(new Set());setTreeFilter(e.target.value)}}/>
            <Seg label="图层状态" className="full ed-filter-tabs" value={filterMode}
              options={(Object.keys(filters) as LayerFilter[]).map(value=>({value,label:filters[value]}))}
              onChange={next=>{setFilterClosed(new Set());setFilterMode(next)}}/>
            {documentPalette.length > 0 && (
              <div className="ed-filter-colors" role="group" aria-label="按颜色快筛">
                {leaf && n && n.type !== 'group' && (
                  <button
                    type="button"
                    className={'ed-filter-same-btn' + (filterColor === colorHex(n.color).toLowerCase() ? ' is-active' : '')}
                    data-tooltip="只看与当前选中层同色的图层"
                    onClick={() => {
                      const hex = colorHex(n.color).toLowerCase()
                      setFilterClosed(new Set())
                      setFilterColor(old => old === hex ? null : hex)
                    }}
                  >
                    同色
                  </button>
                )}
                {documentPalette.slice(0, 14).map((hex) => {
                  const low = hex.toLowerCase()
                  const active = filterColor === low
                  return (
                    <button
                      key={low}
                      type="button"
                      className={'ed-filter-swatch' + (active ? ' is-active' : '')}
                      style={{ background: hex }}
                      aria-label={`按颜色 ${hex} 过滤`}
                      aria-pressed={active}
                      data-tooltip={active ? `取消颜色过滤 (${hex.toUpperCase()})` : `筛选 ${hex.toUpperCase()}`}
                      onClick={() => {
                        setFilterClosed(new Set())
                        setFilterColor(old => old === low ? null : low)
                      }}
                    />
                  )
                })}
              </div>
            )}
            {hasFilter && (
              <div className="ed-filter-meta">
                <span className="section-meta dot-num">命中 {treeRows.length} 项</span>
                <button
                  type="button"
                  className="ed-filter-clear"
                  onClick={() => { setTreeFilter(''); setFilterMode('all'); setFilterColor(null); setFilterClosed(new Set()) }}
                >
                  清除筛选
                </button>
              </div>
            )}
          </div>}
          <div role="tree" aria-label="图层" className={'layer-stack ed-bm-tree'+(sweeping?' is-sweeping':'')+(treeIsReordering?' is-reordering':'')} ref={layerTree}
            onScroll={clearGroupPeekNow}
            onPointerMove={moveFlagSweep} onPointerUp={event=>finishFlagSweep(true,event)}
            onPointerCancel={event=>finishFlagSweep(false,event)} onLostPointerCapture={event=>finishFlagSweep(false,event)}>
            {treeRows.length>0 && <div ref={treeSpaceRef} className="ed-tree-virtual-space" style={{height:treeRows.length*TREE_ROW_HEIGHT}}>
              {(() => {
                if (!treeIsReordering || !treeShredder.dropIntent || treeShredder.dropIntent.mode === 'inside' || treeShredder.dropIntent.toRoot) return null
                const srcIdx = treeShredder.dragPreview ? treeRows.findIndex((r) => r.key === treeShredder.dragPreview!.sourceKey) : -1
                if (srcIdx < 0 || treeShredder.dropIntent.slotIndex === srcIdx) return null
                const guideY =
                  treeShredder.dropIntent.slotIndex * TREE_ROW_HEIGHT +
                  (treeShredder.dropIntent.slotIndex > srcIdx ? TREE_ROW_HEIGHT - 4 : -1)
                return (
                  <div
                    className="fl-shredder-slot-guide"
                    aria-hidden="true"
                    style={{ transform: `translate3d(0, ${guideY}px, 0)` }}
                  />
                )
              })()}
              {activeTreeTrace && activeTreeTrace.rootIdx >= 0 && (
                <div
                  className="ed-bm-gliding-rail"
                  aria-hidden="true"
                  style={{
                    transform: `translate3d(0, ${activeTreeTrace.rootIdx * TREE_ROW_HEIGHT + 5}px, 0)`,
                    height: TREE_ROW_HEIGHT - 14,
                  }}
                />
              )}
              <div
                className={'ed-bm-hover-track' + (hoveredTreeTrace && hoveredTreeTrace.key !== activeTreeTrace?.key ? ' is-visible' : '')}
                aria-hidden="true"
                style={
                  hoveredTreeTrace
                    ? {
                        transform: `translate3d(0, ${hoveredTreeTrace.visualIdx * TREE_ROW_HEIGHT}px, 0)`,
                        left: hoveredTreeTrace.depth === 0 ? 10 : 10 + hoveredTreeTrace.depth * 12 + 3,
                        height: TREE_ROW_HEIGHT - 4,
                      }
                    : undefined
                }
              />
              {treeBody}
            </div>}
            {draggingTree && [...treeDraggedKeySet].some((k) => k.includes('.')) && (
              <div
                ref={treeRootDropRef}
                className="ed-tree-root-drop"
                aria-label="移到根层"
                data-drop={treeShredder.dropIntent?.toRoot || dropMark?.key === 'root' ? 'inside' : undefined}
              >
                松开以移到根层
              </div>
            )}
            {treeShredder.dragPreview && (() => {
              const srcRow = treeRowByKey.get(treeShredder.dragPreview.sourceKey)
              if (!srcRow) return null
              const isGrp = srcRow.node.type === 'group'
              const cachedThumb = isGrp ? getCachedNodePreview(srcRow.node, false) : null
              const customName = typeof srcRow.node.name === 'string' ? srcRow.node.name.trim() : ''
              const title = customName || (isGrp ? '编组' : label(srcRow.node))
              return createPortal(
                <div
                  ref={treeShredder.floatingElRef}
                  className="fl-shredder-float"
                  style={{
                    left: treeShredder.dragPreview.initialLeft + 8,
                    top: treeShredder.dragPreview.initialTop + 1,
                    width: Math.max(120, treeShredder.dragPreview.width - 12),
                    height: Math.max(28, treeShredder.dragPreview.height - 6),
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
                    {isGrp ? (
                      <span className="fl-shredder-thumb">
                        {cachedThumb ? (
                          <img src={cachedThumb} alt="" draggable={false} />
                        ) : (
                          <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6">
                            <path d="M2 4.5A1.5 1.5 0 0 1 3.5 3h3l1.3 1.5h4.7A1.5 1.5 0 0 1 14 6v5.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5v-7Z" />
                          </svg>
                        )}
                      </span>
                    ) : (
                      <span
                        className="fl-shredder-swatch"
                        style={{ background: colorHex(srcRow.node.color).toUpperCase() }}
                      />
                    )}
                    <span className="fl-shredder-name">{title}</span>
                    {treeShredder.dragPreview.count > 1 ? (
                      <span className="fl-shredder-count dot-num">+{treeShredder.dragPreview.count}</span>
                    ) : isGrp ? (
                      <span className="fl-shredder-sub dot-num">{countLayers(srcRow.node.children)} 层</span>
                    ) : null}
                  </div>
                </div>,
                document.body,
              )
            })()}
            {page === '06' && groupPeek && (
              <WarmPeekCard x={groupPeek.x} y={groupPeek.y} className="ed-bm-peek-pop">
                <div className="ed-bm-peek-stage">
                  {groupPeek.src ? (
                    <img src={groupPeek.src} alt="" draggable={false} />
                  ) : (
                    <LoadingIndicator label="合成中…" size={14} inline />
                  )}
                </div>
                <div className="ed-bm-peek-meta">
                  <strong>{typeof groupPeek.node.name === 'string' && groupPeek.node.name.trim() ? groupPeek.node.name.trim() : '编组'}</strong>
                  <span className="dot-num">{countLayers(groupPeek.node.type === 'group' ? groupPeek.node.children : [groupPeek.node])} 层</span>
                </div>
                {groupPeek.colors.length > 0 && (
                  <div className="ed-bm-peek-colors">
                    {groupPeek.colors.map((c, i) => (
                      <span key={`${c}-${i}`} className="ed-bm-peek-dot" style={{ background: c }} />
                    ))}
                  </div>
                )}
              </WarmPeekCard>
            )}
          </div>
      </aside>
      <section className="panel ed-center">
        <div className="stage-toolbar ed-doc-toolbar">
          <div className="fl-ed-actions ed-toolbar-left">
            <button type="button" className="btn-secondary ed-focus-button" aria-pressed={focusMode}
              aria-label="专注绘图" data-tooltip={'专注绘图 · '+shortcutLabel(keys.focusMode)} onClick={()=>setFocusMode(value=>!value)}>
              <ToolGlyph path={focusMode?'M3 4h18v16H3zM8 4v16m8-16v16':'M3 4h18v16H3zM7 8h10v8H7z'}/>
            </button>
            <Button disabled={busy} onClick={()=>selectSource(emptySource)}>新建</Button>
            <button
              type="button"
              ref={docMenuButton}
              className="btn-secondary ed-doc-menu-btn"
              aria-haspopup="menu"
              aria-expanded={flyout === 'doc'}
              disabled={busy}
              onClick={() => toggleFlyout('doc')}
            >
              <span>文档</span>
              <svg className="ed-menu-chevron" viewBox="0 0 12 12" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M3 4.5 6 7.5 9 4.5" />
              </svg>
            </button>
          </div>
          <div className="fl-ed-actions ed-toolbar-mid">
            <Button className={echoKey === 'undo' ? 'is-key-echo' : undefined} data-tooltip={"撤销 · "+shortcutLabel(keys.undo)} disabled={busy||!past.current.length} onClick={()=>travel(true)}>撤销</Button>
            <Button className={echoKey === 'redo' ? 'is-key-echo' : undefined} data-tooltip={"重做 · "+shortcutLabel(keys.redo)} disabled={busy||!future.current.length} onClick={()=>travel(false)}>重做</Button>
            <Button
              disabled={!doc || busy}
              data-tooltip="每 5 分钟自动保留最近 20 份历史快照，支持随时回溯（恢复后也可 Ctrl+Z 撤回）"
              onClick={() => setSnapshotsOpen(true)}
            >
              历史快照{snapshots.length > 0 ? ` (${snapshots.length})` : ''}
            </Button>
          </div>
          <div className="fl-ed-actions ed-toolbar-right">
            {doc && <span className="section-meta ed-source-tag"
              data-tooltip={origin + (lastSave?.id === doc.id ? ' · 本次保存于 ' + lastSave?.time : '')}>{origin}</span>}
            <span className="dot-num ed-layer-cap" aria-label="已用图层与上限">{count} / {limit}</span>
            {canLivery3D && (
              <Button
                disabled={!doc || busy || !count}
                onClick={() => void sendToLivery3D()}
              >
                贴到 3D 涂装
              </Button>
            )}
            <button type="button" className="btn-primary" disabled={!doc||busy} data-tooltip="Ctrl+Shift+S" onClick={openDelivery}>导出与采用</button>
          </div>
        </div>
        <div className={'ed-canvas-wrap fl-file-drop' + (grid ? ' show-grid' : '') + drop.className} {...drop.events}>
          {doc?.source_kind === 'blank' && !count && !refPic && !busy && !focusMode && !blankDismissed && (
            <div className="ed-empty-load" aria-label="空白画布载入方式">
              <strong>从这里开始</strong>
              <span className="section-meta">支持直接拖入图片作为参考底图临摹，或选择下方入口</span>
              <div className="fl-ed-actions">
                <Button onClick={() => importLocal(false)}>打开本地图组</Button>
                {canLibrary && <Button onClick={() => pickLibraryGroups()}>从贴图库载入</Button>}
                <Button onClick={() => refInput.current?.click()}>导入参考底图</Button>
                {splitEligibleFaces.length > 0 && (
                  <Button disabled={splitLoading} onClick={() => void loadProjectSplitPieces()}>
                    {splitLoading ? '裁切分片中…' : '导入车壳裁切底图'}
                  </Button>
                )}
                <Button onClick={() => { setBlankDismissed(true); setTool('draw'); svg.current?.focus() }}>空白绘制</Button>
              </div>
            </div>
          )}
          <div className="stage-corner tl ed-source-badge">
            <i className="stage-live-dot" />
            {doc ? (
              <span
                className="ed-source-badge-name"
                data-tooltip={doc.name || sourceLabels[doc.source_kind]}
              >
                {doc.name || sourceLabels[doc.source_kind]}
              </span>
            ) : (
              <LoadingIndicator label="载入中…" size={12} inline />
            )}
            {refPic && <button type="button" aria-label="显示参考底图" aria-pressed={refShown}
              data-tooltip={refShown ? '隐藏底图，查看实际图层' : '显示参考底图'}
              onClick={() => {
                setReferenceVisible(!refShown)
                touchReference()
                setPeek(false)
                setStickyPeek(false)
                if (!refShown && refAlpha === 0) setRefAlpha(30)
              }}>
              {seeReferenceOnly ? '仅看底图' : !refShown ? '底图已隐藏' : difference ? '底图差异' : '底图 ' + refAlpha + '%'}
            </button>}
          </div>
          {canvasHover && tool === 'select' && !liveGeometry && !context && !seeReferenceOnly && (
            canvasHover.lockedOnly || canvasHover.stackCount > 1 || !canvasHover.path || !chosenPaths.some(p => covers(p, canvasHover.path!))
          ) && (
            <div
              className={'ed-canvas-hover-pill' + (canvasHover.lockedOnly ? ' is-locked' : '')}
              aria-hidden="true"
            >
              {canvasHover.lockedOnly ? (
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="5" y="11" width="14" height="10" rx="2" />
                  <path d="M8 11V7a4 4 0 0 1 8 0v4" />
                </svg>
              ) : canvasHover.color ? (
                <i className="ed-canvas-hover-swatch" style={{ background: canvasHover.color }} />
              ) : null}
              <span className="ed-canvas-hover-name">{canvasHover.name}</span>
              {canvasHover.order !== null && <span className="dot-num ed-canvas-hover-meta">#{canvasHover.order}</span>}
              {canvasHover.lockedOnly ? (
                <span className="ed-canvas-hover-meta">已锁定 · 左侧栏解锁</span>
              ) : canvasHover.stackCount > 1 ? (
                <span className="ed-canvas-hover-meta">此处 {canvasHover.stackCount} 层 · 右键直选</span>
              ) : null}
            </div>
          )}
          {canvas&&<div className="stage-corner tr ed-stage-scale">
            <span>{canvas.width} × {canvas.height}</span>
            <button type="button" ref={zoomButton} aria-label={'画布缩放 '+Math.round(view.zoom*100)+'%'}
              aria-haspopup="menu" aria-expanded={flyout==='zoom'} data-tooltip="画布缩放"
              onClick={()=>toggleFlyout('zoom')}>
              <RollingNumber value={Math.round(view.zoom * 100)} suffix="%" />
              <svg viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M3 4.5 6 7.5 9 4.5" />
              </svg>
            </button>
            {rendering&&<span role="status" className="ed-stage-rendering"><LoadingIndicator label="渲染中" size={12} inline /></span>}
          </div>}
          {canvas && (
            <svg
              ref={svg}
              className="ed-svg-stage"
              viewBox={view.x+' '+view.y+' '+canvas.width/view.zoom+' '+canvas.height/view.zoom}
              aria-label="原生图层画布" tabIndex={0}
              onPointerDown={pointerDown}
              onPointerMove={pointerMove}
              onPointerUp={finishDrag}
              onPointerCancel={finishDrag}
              onLostPointerCapture={event=>{
                if (
                  stroke.current?.id === event.pointerId ||
                  drag.current ||
                  pan.current ||
                  refDrag.current ||
                  altPress.current ||
                  marqueeRef.current
                ) {
                  finishDrag(event)
                }
              }}
              onDoubleClick={enterGroup}
              onAuxClick={event=>{if(event.button===1)event.preventDefault()}}
              shapeRendering="geometricPrecision"
              onPointerLeave={()=>{clearCanvasHover();cancelLoupeRaf();cachedCtmRef.current=null;if(!altPress.current)setLoupe(null);if(!stroke.current)showBrush(null)}}
              data-tool={tool}
              style={{isolation:'isolate'}}
              onContextMenu={pickOnCanvas}
              onDragOver={e => { if (e.dataTransfer.types.includes(shapeDragType)) e.preventDefault() }}
              onDrop={e => {
                const id = Number(e.dataTransfer.getData(shapeDragType))
                const at = pointer(e)
                if (!busy && at && id in catalog) { e.preventDefault(); add(id, at) }
              }}
            >
              {(seeReferenceOnly || !refTop&&!difference) && referenceImage}
              {vectorDefs}
              {featherDefs}
              {canvasTint&&!featherColors.includes(canvasTint.hex.slice(1))&&
                <FeatherDefs prefix={vectorPrefix} colors={[canvasTint.hex.slice(1)]}/>}
              <defs>
                {baseRect&&detailRect&&<clipPath id={vectorPrefix+'-detail-hole'}>
                  <path d={rectPath(baseRect)+rectPath(detailRect)} clipRule="evenodd"/>
                </clipPath>}
              </defs>
              {!seeReferenceOnly&&(previewHold||uniformGroupPreview||canvasTint)&&<g data-editor-live="" pointerEvents="none" transform={worldTransform}>
                {!isolation&&<g opacity={groupScope?0.23:1}>
                  <VectorLayers rows={rows} shapes={vectors} prefix={vectorPrefix} scope="full" area={worldArea} registered={registered}
                    stationaryBase={uniformGroupPreview||canvasTint?undefined:stationaryBase} stationaryArea={worldRect(stationaryCanvas??renderCanvas)} changing={movingPaths}
                    uniformGroup={uniformGroupPreview} tint={canvasTint}/>
                </g>}
                {(groupScope||isolation)&&<VectorLayers rows={scopedRows} shapes={vectors} prefix={vectorPrefix}
                  scope="selection" area={worldArea} registered={registered} uniformGroup={uniformGroupPreview} tint={canvasTint}/>}
              </g>}
              {!seeReferenceOnly&&!previewHold&&!uniformGroupPreview&&!canvasTint&&!isolation&&preview&&<image href={preview.url} {...previewRect(preview.view)}
                preserveAspectRatio="none" pointerEvents="none" opacity={groupScope?0.23:1}
                clipPath={detailRect&&!groupScope?'url(#'+vectorPrefix+'-detail-hole)':undefined}/>}
              {!seeReferenceOnly&&!previewHold&&!uniformGroupPreview&&!canvasTint&&scopePreview&&(groupScope||isolation)&&<image href={scopePreview.url}
                {...previewRect(scopePreview.view)} preserveAspectRatio="none" pointerEvents="none"
                clipPath={detailRect?'url(#'+vectorPrefix+'-detail-hole)':undefined}/>}
              {!seeReferenceOnly&&!previewHold&&!uniformGroupPreview&&!canvasTint&&activeDetail&&detailRect&&
                <image data-editor-detail="" href={activeDetail.url} {...detailRect}
                  preserveAspectRatio="none" pointerEvents="none"/>}
              {!seeReferenceOnly&&(refTop||difference)&&referenceImage}
              {!seeReferenceOnly&&(tool==='draw'||tool==='mask')&&
                <g transform={worldTransform} pointerEvents="none">
                  <g ref={brushGhost} data-editor-brush="" visibility="hidden" opacity=".45"
                    fill={tool==='mask'?'var(--nothing-red-ink, var(--nothing-red))':colorHex(pen)}>
                    <use href={'#'+vectorPrefix+'-path-'+word}/>
                    {sym&&<use href={'#'+vectorPrefix+'-path-'+word}/>}
                  </g>
                </g>}
              {flashRows.length>0&&<g transform={worldTransform} pointerEvents="none" aria-hidden="true">
                <defs><mask id={vectorPrefix+'-flash'} maskUnits="userSpaceOnUse" {...worldArea} style={{maskType:'alpha'}}>
                  <VectorLayers rows={flashRows} shapes={vectors} prefix={vectorPrefix} scope="flash" area={worldArea} registered={registered}/>
                  {flashRows.filter(row=>row.node.is_mask&&selectedKeys.has(row.path.join('.'))).map(row=>
                    <use key={row.path.join('.')} href={'#'+vectorPrefix+'-path-'+row.node.type} transform={row.pose.toString()}
                      mask={vectors[row.node.type]?.coverage?'url(#'+vectorPrefix+'-soft-'+row.node.type+')':undefined}/>)}
                </mask></defs>
                <rect {...worldArea} className="ed-layer-flash" mask={'url(#'+vectorPrefix+'-flash)'}/>
              </g>}
              {!seeReferenceOnly&&canvasHoveredRows.length>0&&<g transform={worldTransform} pointerEvents="none">
                <VectorHover rows={canvasHoveredRows} prefix={vectorPrefix} area={worldArea}
                  className="ed-canvas-hover-outline" maskSuffix="-canvas-hover-mask"/>
              </g>}
              {!seeReferenceOnly&&hoveredRows.length>0&&<g transform={worldTransform} pointerEvents="none">
                <VectorHover rows={hoveredRows} prefix={vectorPrefix} area={worldArea}/>
              </g>}
              <g transform={worldTransform} pointerEvents="none" className="ed-guides">
                {guides.x!==undefined&&<line x1={guides.x} x2={guides.x}
                  y1={canvas.center_y-canvas.world_height*4} y2={canvas.center_y+canvas.world_height*4} vectorEffect="non-scaling-stroke"/>}
                {guides.y!==undefined&&<line y1={guides.y} y2={guides.y}
                  x1={canvas.center_x-canvas.world_width*4} x2={canvas.center_x+canvas.world_width*4} vectorEffect="non-scaling-stroke"/>}
              </g>
              {sym && (
                <path
                  d={'M' + canvas.width / 2 + ' 0v' + canvas.height}
                  stroke="var(--nothing-red-ink, var(--nothing-red))"
                  strokeDasharray="4 4"
                  vectorEffect="non-scaling-stroke"
                />
              )}
              {!seeReferenceOnly && !hideHandles && tool==="select" && rect && (() => {
                const fading = draggingHandle && handlePrefs.fadeOnDrag
                const handleOpacity = fading ? Math.min(handlePrefs.opacity, 0.14) : handlePrefs.opacity
                const boxOpacity = fading ? Math.min(0.42, Math.max(0.2, handlePrefs.opacity * 0.45)) : Math.max(0.45, handlePrefs.opacity)
                const sizeSpec = handlePrefs.size === 'compact'
                  ? { normal: 2.2, tiny: 1.8, rot: 2.8, stroke: 1.15 }
                  : handlePrefs.size === 'large'
                    ? { normal: 4.0, tiny: 3.2, rot: 4.8, stroke: 1.4 }
                    : { normal: 3.0, tiny: 2.4, rot: 3.6, stroke: 1.25 }
                return <g transform={boxTransform} className="ed-selection-gizmo">
                <rect
                  {...rect}
                  fill="none"
                  stroke="var(--nothing-red-ink, var(--nothing-red))"
                  strokeOpacity={boxOpacity}
                  vectorEffect="non-scaling-stroke"
                  strokeDasharray="4 3"
                  pointerEvents="none"
                />
                {selections(model).some(path=>!lockedPath(model.layers,path)) && (() => {
                  const minScreen = Math.min(rect.width * view.zoom, rect.height * view.zoom)
                  const showEdgeHit = minScreen >= 18
                  const showMidDots = minScreen >= 22
                  const edgeStroke = Math.max(3, Math.min(9, minScreen * 0.16)) / view.zoom
                  const handleR = (minScreen < 28 ? sizeSpec.tiny : sizeSpec.normal) / view.zoom
                  const hitBase = minScreen < 14 ? Math.max(2.8, minScreen * 0.24) : (minScreen < 28 ? 4.8 : 5.8)
                  const handleHitR = Math.max(handleR + 1.6 / view.zoom, hitBase / view.zoom)
                  const rotHandleR = sizeSpec.rot / view.zoom
                  const rotHitR = Math.max(rotHandleR + 2 / view.zoom, 6.2 / view.zoom)
                  const rotOffset = (minScreen < 28 ? 11 : 9) / view.zoom
                  const rotR = (minScreen < 28 ? 5.5 : 7) / view.zoom
                  return <>
                  {/* 4 adaptive draggable edges (shrink on tiny shapes so body drag stays accessible) */}
                  {showEdgeHit && [
                    { key:'top', x1:rect.x, y1:rect.y, x2:rect.x+rect.width, y2:rect.y, hx:0, hy:1 },
                    { key:'bottom', x1:rect.x, y1:rect.y+rect.height, x2:rect.x+rect.width, y2:rect.y+rect.height, hx:0, hy:-1 },
                    { key:'left', x1:rect.x, y1:rect.y, x2:rect.x, y2:rect.y+rect.height, hx:-1, hy:0 },
                    { key:'right', x1:rect.x+rect.width, y1:rect.y, x2:rect.x+rect.width, y2:rect.y+rect.height, hx:1, hy:0 },
                  ].map(edge => (
                    <line
                      key={edge.key}
                      x1={edge.x1} y1={edge.y1} x2={edge.x2} y2={edge.y2}
                      stroke="transparent"
                      strokeWidth={edgeStroke}
                      pointerEvents="stroke"
                      style={{ cursor: resizeCursor(edge.hx, edge.hy, activeRotDeg) }}
                      onPointerDown={event => handleDown(event, edge.hx, edge.hy)}
                    />
                  ))}
                  {/* 4 Figma-style corner outer rotation zones */}
                  {[[-1,1],[1,1],[-1,-1],[1,-1]].map(([cxSign, cySign]) => (
                    <circle
                      key={'rot:'+cxSign+':'+cySign}
                      cx={rect.x + (cxSign + 1) * rect.width / 2 + cxSign * rotOffset}
                      cy={rect.y + (1 - cySign) * rect.height / 2 - cySign * rotOffset}
                      r={rotR}
                      fill="transparent"
                      style={{ cursor: 'grab' }}
                      aria-label="外角旋转"
                      onPointerDown={event => handleDown(event, 0, 0, true)}
                    />
                  ))}
                  {[-1,0,1].flatMap(y=>[-1,0,1].filter(x=>(x||y) && (showMidDots || (x !== 0 && y !== 0))).map(x=> {
                    const cx = rect.x+(x+1)*rect.width/2
                    const cy = rect.y+(1-y)*rect.height/2
                    return (
                      <g key={x+':'+y}>
                        <circle
                          className="ed-handle"
                          cx={cx} cy={cy} r={handleR}
                          style={{ opacity: handleOpacity, strokeWidth: sizeSpec.stroke }}
                          pointerEvents="none"
                        />
                        <circle
                          aria-label={'缩放手柄 '+x+','+y}
                          cx={cx} cy={cy} r={handleHitR}
                          fill="transparent" stroke="none"
                          style={{ cursor: resizeCursor(x, y, activeRotDeg) }}
                          onPointerDown={event=>handleDown(event,x,y)}
                        />
                      </g>
                    )
                  }))}
                  <line x1={rect.x+rect.width/2} x2={rect.x+rect.width/2}
                    y1={rect.y} y2={rect.y-19/view.zoom} className="ed-handle-stem"
                    style={{ opacity: handleOpacity }}/>
                  <circle cx={rect.x+rect.width/2} cy={rect.y-19/view.zoom} r={rotHandleR}
                    className="ed-handle rotate"
                    style={{ opacity: handleOpacity, strokeWidth: sizeSpec.stroke }}
                    pointerEvents="none"/>
                  <circle cx={rect.x+rect.width/2} cy={rect.y-19/view.zoom} r={rotHitR}
                    aria-label="旋转手柄" fill="transparent" stroke="none"
                    style={{ cursor: 'grab' }}
                    onPointerDown={event=>handleDown(event,0,0,true)}/>
                </>})()}
              </g>})()}
              {boxDrag && <rect {...boxDrag} className="ed-marquee" pointerEvents="none"/>}
            </svg>
          )}
          {(selectionLocked||groupScope||isolation)&&<div className="ed-scope-actions">
            {selectionLocked&&<Button active onClick={()=>setSelectionLocked(false)} data-tooltip="按 Esc 或点击此处解除画布选区锁定">选区已锁定 · 解锁</Button>}
            {groupScope&&<Button onClick={()=>{setGroupScope(null);setIsolation(null);choose(null)}}>退出编组</Button>}
            {isolation&&<Button onClick={()=>setIsolation(null)}>退出隔离</Button>}
          </div>}
          {doc && pins.length > 0 && hotbarLanding && (
            <div
              className={'ed-hotbar-landing' + (hotbarLanding.snapped ? ' is-snapped' : '')}
              style={{
                left: hotbarLanding.x,
                top: hotbarLanding.y,
                width: hotbarLanding.w,
                height: hotbarLanding.h,
              }}
              aria-hidden="true"
            />
          )}
          {doc && pins.length > 0 && (
            <div
              ref={hotbarEl}
              className={'ed-hotbar' + (hotbarFloat ? ' is-floating' : '')}
              data-orient={activeHotbarOrient}
              style={
                hotbarFloat
                  ? { left: hotbarFloat.x, top: hotbarFloat.y, right: 'auto', bottom: 'auto', transform: 'none' }
                  : ({ '--hx': hotbarPos.x, '--hy': hotbarPos.y } as React.CSSProperties)
              }
              role="toolbar"
              aria-label="常用精修形状热栏 1-9"
            >
              <button
                type="button"
                className="ed-hotbar-grip"
                aria-label="拖动自由摆放热栏"
                data-tooltip={hotbarFloat ? undefined : '拖动自由摆放（近边自动旋转并预览落位）· 单击切换横竖排 · 双击复位'}
                onPointerDown={(e) => {
                  const bar = hotbarEl.current?.getBoundingClientRect()
                  const wrap = e.currentTarget.closest('.ed-canvas-wrap')?.getBoundingClientRect()
                  if (!bar || !wrap) return
                  e.currentTarget.setPointerCapture(e.pointerId)
                  e.currentTarget.blur()
                  hotbarDrag.current = {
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
                  const d = hotbarDrag.current
                  if (!d) return
                  if (!d.moved && Math.hypot(e.clientX - d.sx, e.clientY - d.sy) > 5) {
                    d.moved = true
                    window.dispatchEvent(new Event('scroll'))
                  }
                  if (!d.moved) return
                  const px = e.clientX - d.wrapLeft
                  const py = e.clientY - d.wrapTop
                  const dHoriz = Math.min(px - 10, (d.wrapW - 10) - px)
                  const dVert = Math.min(py - 46, (d.wrapH - 58) - py)
                  const zone = 76
                  const hyst = 16
                  let nextOrient: 'v' | 'h' = d.orient
                  if (d.orient === 'v' && dVert <= zone && dVert + hyst < dHoriz) {
                    nextOrient = 'h'
                  } else if (d.orient === 'h' && dHoriz <= zone && dHoriz + hyst < dVert) {
                    nextOrient = 'v'
                  }
                  if (nextOrient !== d.orient) {
                    const prevRect = hotbarEl.current?.getBoundingClientRect()
                    if (prevRect) {
                      hotbarFlipFrom.current = { rect: prevRect, orient: d.orient }
                    }
                    d.orient = nextOrient
                    d.ox = nextOrient === 'h' ? 10 : d.shortSide / 2
                    d.oy = nextOrient === 'h' ? d.shortSide / 2 : 10
                  }
                  const curW = d.orient === 'h' ? d.longSide : d.shortSide
                  const curH = d.orient === 'h' ? d.shortSide : d.longSide
                  const maxX = Math.max(10, d.wrapW - curW - 10)
                  const maxY = Math.max(46, d.wrapH - curH - 58)
                  d.fx = clamp(px - d.ox, 10, maxX)
                  d.fy = clamp(py - d.oy, 46, maxY)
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
                  const d = hotbarDrag.current
                  hotbarDrag.current = null
                  if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                    e.currentTarget.releasePointerCapture(e.pointerId)
                  }
                  const prevRect = hotbarEl.current?.getBoundingClientRect()
                  if (prevRect) {
                    hotbarFlipFrom.current = { rect: prevRect, orient: d ? d.orient : hotbarPos.orient }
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
                  hotbarDrag.current = null
                  setHotbarFloat(null)
                  setHotbarLanding(null)
                }}
                onLostPointerCapture={() => {
                  if (!hotbarDrag.current) return
                  hotbarDrag.current = null
                  setHotbarFloat(null)
                  setHotbarLanding(null)
                }}
                onDoubleClick={() => {
                  const prevRect = hotbarEl.current?.getBoundingClientRect()
                  if (prevRect) {
                    hotbarFlipFrom.current = { rect: prevRect, orient: hotbarPos.orient }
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
              {pins.slice(0, 9).map((id, idx) => {
                const vec = pinnedPaths[id]
                const isAct = (tool === 'draw' || tool === 'mask') && word === id
                return (
                  <button
                    key={id}
                    type="button"
                    className={'ed-hotbar-btn' + (isAct ? ' active' : '') + (echoKey === 'shape:' + id ? ' is-key-echo' : '')}
                    disabled={busy}
                    aria-pressed={isAct}
                    aria-label={`${getShapeZhName(id)} (${idx + 1})`}
                    data-tooltip={`${getShapeZhName(id)} (${idx + 1})`}
                    onClick={() => chooseShape(id)}
                  >
                    <ShapePreview id={id} vector={vec} visible={page==='06'}
                      raster={id===228||id===229||!!pinnedVectors[id]?.coverage}/>
                    <span className="ed-hotbar-key">{idx + 1}</span>
                  </button>
                )
              })}
              <span
                className="ed-hotbar-sep"
                aria-hidden="true"
                style={{
                  display: 'block',
                  flex: 'none',
                  width: activeHotbarOrient === 'h' ? 1 : 22,
                  height: activeHotbarOrient === 'h' ? 22 : 1,
                  margin: activeHotbarOrient === 'h' ? 'auto 2px' : '2px auto',
                  background: 'var(--border)',
                }}
              />
              <button
                type="button"
                className={'ed-hotbar-btn' + (!focusMode && rightTab === 'shapes' ? ' active' : '')}
                disabled={busy}
                aria-label="打开形状库"
                data-tooltip="打开形状库"
                onClick={() => {
                  setFocusMode(false)
                  setRightTab('shapes')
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
          <EditorDock tool={tool} setTool={setTool} bindings={bindings} help={
            <button type="button" ref={helpButton} aria-label="快捷键速查" aria-haspopup="dialog"
              aria-expanded={flyout==='help'} data-tooltip={'快捷键速查 · '+keys.help} onClick={()=>toggleFlyout('help')}>
              <ToolGlyph path="M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Zm-3-13a3 3 0 1 1 4.6 2.6c-1.1.7-1.6 1.1-1.6 2.4m0 3.5h.01"/>
            </button>} views={<>
            {viewToggle('网格吸附','M4 4h16v16H4zM4 12h16M12 4v16',grid,()=>setGrid(!grid),false,'开启后先拖图层，再按 Shift')}
            {viewToggle('对称中轴','M12 2v20M9 6l-6 6 6 6m6-12 6 6-6 6',sym,()=>setSym(!sym))}
            <button
              type="button"
              ref={handlesButton}
              aria-label="选框手柄设置"
              aria-haspopup="dialog"
              aria-expanded={flyout === 'handles'}
              aria-pressed={hideHandles || flyout === 'handles'}
              data-tooltip={
                hideHandles
                  ? '选框手柄已隐藏 · 点击展开设置或恢复显示'
                  : `选框手柄 · ${handlePrefs.size === 'compact' ? '精巧' : handlePrefs.size === 'large' ? '醒目' : '标准'} · ${Math.round(handlePrefs.opacity * 100)}%（点击调整大小、透明度或隐藏）`
              }
              onClick={() => toggleFlyout('handles')}
            >
              <ToolGlyph path={hideHandles ? 'M3 3l18 18M9 4H5a1 1 0 0 0-1 1v4m11-5h4a1 1 0 0 1 1 1v4m0 6v4a1 1 0 0 1-1 1h-4M9 20H5a1 1 0 0 1-1-1v-4' : 'M4 9V5a1 1 0 0 1 1-1h4m6 0h4a1 1 0 0 1 1 1v4m0 6v4a1 1 0 0 1-1 1h-4m-6 0H5a1 1 0 0 1-1-1v-4'} />
            </button>
            {viewToggle(selectionLocked?'解锁当前选区':'锁定当前选区',selectionLocked?'M6 10h12v11H6zM8 10V7a4 4 0 0 1 8 0v3':'M6 10h12v11H6zM8 10V7a4 4 0 0 1 7-3',selectionLocked,()=>setSelectionLocked(v=>!v),!chosenPaths.length&&!selectionLocked,'开启后画布点击不再切换其他图层，专注精修当前层（Esc 解锁）')}
            {viewToggle('底图置顶半透明','M4 9h16v11H4zM12 2v9m-4-5 4-4 4 4',refTop&&refShown,()=>{setRefTop(!(refTop&&refShown));setReferenceVisible(true)},!refPic)}
            {viewToggle('透视原图 (按住 \\ 瞬切)','M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6Zm10-3a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z',stickyPeek,()=>setStickyPeek(!stickyPeek),!refPic)}
            {viewToggle('差异查错 (Difference)','M13 5a8 8 0 1 0 0 14M11 5a8 8 0 1 1 0 14m1-14v14',difference&&refShown,()=>{setDifference(!(difference&&refShown));setReferenceVisible(true)},!refPic)}
          </>}/>
        </div>
        {(revisionError || previewError) && (
          <div role="alert" className="fl-ed-note">
            {revisionError || previewError}
          </div>
        )}
        {conflict && (
          <div className="fl-ed-note">
            <span className="fl-help-label">版本冲突 <Info text="本机草稿仍在，可将草稿另存至最新文档或采用服务版本。" /></span>
            <Button
              onClick={() =>
                void perform(async () => {
                  await saveCurrent(true)
                  notify('已将草稿保存至最新文档')
                })
              }
            >
              将草稿保存到新版本
            </Button>
            <Button onClick={() => void load({ document: doc?.id })}>
              采用服务版本
            </Button>
          </div>
        )}
        {sourceConflict && (
          <div className="fl-ed-note">
            <span className="fl-help-label">来源已更新 <Info text="当前修改仍保存在编辑文档中。" /></span>
            <Button
              onClick={() => selectSource({ document: sourceConflict.id })}
            >
              打开最新来源
            </Button>
            <Button onClick={openDelivery}>独立导出当前修改</Button>
          </div>
        )}
      </section>
      <aside className="panel ed-right" hidden={focusMode}>
        <Seg
          label="右侧面板切换"
          className="full ed-right-tabs"
          value={rightTab}
          options={[
            { value: 'props', label: n && tool !== 'reference' ? '图层属性' : '画布与参考' },
            { value: 'shapes', label: '形状库' },
          ]}
          onChange={(next) => setRightTab(next as 'props' | 'shapes')}
        />
        {rightTab === 'props' && (
        <div className="ed-right-properties">
        {(tool==='draw'||tool==='mask')&&<fieldset className="ctrl-card ed-compact-card">
          <span className="ctrl-label">落笔变换</span>
          <div className="prop-2col">
            <label className="prop-field">旋转
              <Num value={brushAngle} disabled={busy} wheelStep={1}
                onChange={value=>setBrushAngle(((value%360)+360)%360)}/>
            </label>
            <label className="prop-field">斜切
              <Num value={brushShear} disabled={busy} wheelStep={.05}
                onChange={value=>setBrushShear(clamp(value,-8,8))}/>
            </label>
          </div>
        </fieldset>}
        {!n||tool==='reference'?<>
          <section className="ctrl-card ed-compact-card">
            <span className="ctrl-label">参考底图</span>
            <div className="ed-reference-actions">
              <Button onClick={()=>refInput.current?.click()}>导入底图</Button>
              {splitEligibleFaces.length > 0 && (
                <Button disabled={busy || splitLoading} data-tooltip="拉取当前工程的车壳拼接裁切分片（车漆/车窗/车顶）作为手绘参考底图"
                  onClick={() => void loadProjectSplitPieces()}>
                  {splitLoading ? '裁切中…' : '车壳裁切分片'}
                </Button>
              )}
              <Button disabled={!refPic} onClick={()=>{setReferencePose({x:0,y:0,scale:1});touchReference()}}>重置对位</Button>
              <Button
                disabled={!refPic}
                className={refFloatOpen ? 'active' : undefined}
                onClick={toggleRefFloat}
              >
                {refFloatOpen ? '关闭悬浮窗' : '悬浮参考窗'}
              </Button>
              <Button disabled={!refPic} onClick={()=>{
                referenceTicket.current++
                loadingReference.current=false
                referenceAsset.current={mode:'none'}
                if(activeRef.current)URL.revokeObjectURL(activeRef.current)
                activeRef.current='';setRefPic('');setRefTop(false);setDifference(false);setStickyPeek(false);setRefFloatOpen(false)
                touchReference()
              }}>移除</Button>
            </div>
            {splitPieces && splitPieces.items.length > 0 && (
              <div className="ed-reference-actions" role="group" aria-label="车壳裁切分片参考底图">
                {splitPieces.items.map((item) => (
                  <Button
                    key={item.section}
                    disabled={busy}
                    data-tooltip={`载入「${item.label}」裁切分片作为参考底图`}
                    onClick={() =>
                      selectSource({
                        kind: 'split_reference',
                        project: splitPieces.project,
                        side: splitPieces.side,
                        split: splitPieces.split,
                        section: item.section,
                        asset_id: item.asset_id,
                      })
                    }
                  >
                    载入 · {item.label}
                  </Button>
                ))}
              </div>
            )}
            <div className="ed-reference-opacity">
              <label className="ed-range-label">透明度
                <Range aria-label="参考底图透明度" disabled={!refPic} min="0" max="100" value={refAlpha}
                  onChange={event=>changeReferenceOpacity(+event.target.value)}/>
              </label>
              <output className="dot-num">{refAlpha}%</output>
              <SliderReset dirty={refAlpha !== 30} disabled={!refPic} onReset={() => changeReferenceOpacity(30)} />
            </div>
          </section>
          <section className="ctrl-card ed-compact-card ed-default-pen">
            <span className="ctrl-label">落笔默认色</span>
            <ColorPanel value={pen} apply={applyPenColor} replace={null} pickerOpen={pickerVisible && colorPicker?.mode === 'pen'} togglePicker={t => toggleColorPicker(t, 'pen')}
              screen={()=>screenPicker(color => applyPenColorRef.current(color))} palettes={paintPalettes}/>
          </section>
        </>:<>
          <div className="section-head ed-properties-head">
            <span className="section-title">已选图层</span><span className="section-meta" data-tooltip={label(n)}>{label(n)}</span>
          </div>
          <fieldset disabled={transformLocked||busy} className="ctrl-card ed-compact-card">
            <div className="ed-property-title">
              <span className="ctrl-label">变换</span>
              <button type="button" className="ed-icon-action"
                aria-label={compactTransform?'展开精确变换':'收起高级变换'} aria-expanded={!compactTransform}
                data-tooltip={compactTransform?'展开精确变换':'收起高级变换'}
                onClick={()=>{
                  persist('editor.compactTransform',!compactTransform)
                  setCompactTransform(!compactTransform)
                }}>
                <ToolGlyph path={compactTransform?'M5 9l7 7 7-7':'M5 15l7-7 7 7'}/>
              </button>
              <button type="button" className="ed-icon-action" aria-label="锁定比例" aria-pressed={aspect}
                data-tooltip="锁定比例" onClick={()=>setAspect(!aspect)}>
                <ToolGlyph path={aspect?'M10 8l2-2a4 4 0 0 1 6 6l-2 2m-2 2-2 2a4 4 0 0 1-6-6l2-2m1 5 6-6':'M13 6l1-1a4 4 0 0 1 6 6l-1 1M5 13l-1 1a4 4 0 0 0 6 6l1-1M4 4l16 16'}/>
              </button>
            </div>
            <div className="prop-2col">
              {numericProps.filter(k=>k==='x'||k==='y'||k==='rot').map(k=><label key={(model.selected??[]).join('.')+k} className="prop-field"
                data-tooltip={transformLabel[k]+' · 拖动标签或输入数值'}>
                <span className="ed-scrub-label" data-prop={k} onClick={event=>event.preventDefault()}
                  onPointerDown={event=>scrubDown(event,k)} onPointerMove={scrubMove}
                  onPointerUp={scrubFinish} onPointerCancel={scrubFinish} onLostPointerCapture={scrubFinish}>{k.toUpperCase()}</span>
                <Num value={scrub.current?.field===k&&scrubValue!==null?scrubValue:Number(n[k]??0)}
                  disabled={transformLocked||busy} wheelStep={scrubStep[k]} onChange={value=>modify({[k]:value})}/>
              </label>)}
            </div>
            <SmoothCollapse open={!compactTransform} gapTop={6}>
              <div className="prop-2col">
                {numericProps.filter(k=>k!=='x'&&k!=='y'&&k!=='rot').map(k=><label key={(model.selected??[]).join('.')+k} className="prop-field"
                  data-tooltip={transformLabel[k]+' · 拖动标签或输入数值'}>
                  <span className="ed-scrub-label" data-prop={k} onClick={event=>event.preventDefault()}
                    onPointerDown={event=>scrubDown(event,k)} onPointerMove={scrubMove}
                    onPointerUp={scrubFinish} onPointerCancel={scrubFinish} onLostPointerCapture={scrubFinish}>{k.toUpperCase()}</span>
                  <Num value={scrub.current?.field===k&&scrubValue!==null?scrubValue:Number(n[k]??0)}
                    disabled={transformLocked||busy} wheelStep={scrubStep[k]} onChange={value=>modify({[k]:value})}/>
                </label>)}
              </div>
            </SmoothCollapse>
          </fieldset>
          <fieldset className="ctrl-card ed-compact-card" disabled={transformLocked||busy}>
            <span className="ctrl-label">外观与填充</span>
            <ColorPanel value={layerColor} pickerOpen={pickerVisible && colorPicker?.mode === 'layer'} togglePicker={t => toggleColorPicker(t, 'layer')}
              apply={applyColor} replace={replaceColor} setReplace={setReplaceColor} screen={screenPicker}
              palettes={[{title:'选区色板',colors:selectionPalette,selection:true},...paintPalettes]}/>
            <div className="ed-opacity-block">
              <div className="ed-appearance-foot">
                <label className="ed-range-label">透明度
                  <Range aria-label="透明度" min="0" max="255" value={activeAlpha}
                    onScrubStart={startOpacityScrub}
                    onScrubEnd={finishOpacityScrub}
                    onChange={event=>changeOpacity(+event.target.value)}/>
                  <output className="ed-opacity-val dot-num">{Math.round((activeAlpha / 255) * 100)}%</output>
                </label>
                <SliderReset dirty={activeAlpha !== 255} onReset={() => changeOpacity(255)} />
                <label className="ed-mask-control">蒙版
                  <button type="button" className={'switch'+(n.is_mask?' on':'')} disabled={!leaf} role="switch"
                    aria-label="蒙版挖孔" data-tooltip="蒙版挖孔" aria-checked={!!n.is_mask} onClick={()=>modify({is_mask:!n.is_mask})}/>
                </label>
              </div>
              {opacityLeafCount > 1 && (
                <div className="ed-opacity-meta">
                  <span className="ed-opacity-hint">多选/编组调透</span>
                  <div className="ed-opacity-mode" role="group" aria-label="编组透明度模式">
                    <button type="button" className={opacityMode === 'scale' ? 'is-active' : ''}
                      data-tooltip="保持组内原有深浅层次，按比例整体缩放透明度"
                      onClick={() => setOpacityMode('scale')}>比例</button>
                    <button type="button" className={opacityMode === 'uniform' ? 'is-active' : ''}
                      data-tooltip="将选区内所有子图层直接设为同一透明度"
                      onClick={() => setOpacityMode('uniform')}>统一</button>
                  </div>
                </div>
              )}
              {hasAnyGroup && (
                <div className="ed-group-preview-row">
                  <span className="ed-group-preview-label">
                    组均匀预览
                    <Info text="仅预览效果（类似 PS / VE 离屏组透明）：让编组内重叠的半透明形状看起来均匀不加深。注意：FH6 进游戏实际仍按逐层叠加渲染（重叠处会变深），导出前请关掉核对真实游戏效果。" />
                  </span>
                  <button type="button" className={'switch' + (uniformGroupPreview ? ' on' : '')} role="switch"
                    aria-label="组均匀预览" aria-checked={uniformGroupPreview}
                    onClick={() => setUniformGroupPreview(v => !v)} />
                </div>
              )}
              {uniformGroupPreview && (
                <div className="ed-group-preview-note">仅作 PS/VE 均匀预览，进游戏实际仍会逐层叠加变深</div>
              )}
            </div>
          </fieldset>
          <fieldset className="ctrl-card ed-compact-card" disabled={transformLocked||busy}>
            <span className="ctrl-label">对齐与镜像</span>
            <div className="ed-compact-align" aria-label="对齐与镜像">
              {alignments.map(([dir,name,key,path])=><button type="button" className={'ed-icon-action'+(echoKey==='align:'+dir?' is-key-echo':'')} key={dir}
                aria-label={name} data-tooltip={name+' · Alt+'+key.toUpperCase()} onClick={()=>align(dir)}><ToolGlyph path={path}/></button>)}
                <button type="button" className={'ed-icon-action'+(echoKey==='flipH'?' is-key-echo':'')} aria-label="水平翻转" data-tooltip={'水平翻转 · '+(bindings[keys.flipH]||keys.flipH)}
                onClick={()=>reflect('x')}><ToolGlyph path="M12 3v18M9 6l-6 12h6zm6 0 6 12h-6z"/></button>
              <button type="button" className={'ed-icon-action'+(echoKey==='flipV'?' is-key-echo':'')} aria-label="垂直翻转" data-tooltip={'垂直翻转 · '+(bindings[keys.flipV]||keys.flipV)}
                onClick={()=>reflect('y')}><ToolGlyph path="M3 12h18M6 9l12-6v6zm0 6 12 6v-6z"/></button>
              <button type="button" className={'ed-icon-action'+(echoKey==='mirrorH'?' is-key-echo':'')} aria-label="水平镜像复制" data-tooltip={'水平绕中轴镜像复制（支持编组/多选）· '+keys.mirror}
                onClick={()=>duplicate(true,'x')}><ToolGlyph path="M12 3v18M3 7h6v10H3zm12 0h6v10h-6z"/></button>
              <button type="button" className={'ed-icon-action'+(echoKey==='mirrorV'?' is-key-echo':'')} aria-label="垂直镜像复制" data-tooltip="垂直绕中轴镜像复制（支持编组/多选）"
                onClick={()=>duplicate(true,'y')}><ToolGlyph path="M3 12h18M7 3h10v6H7zm0 12h10v6H7z"/></button>
            </div>
          </fieldset>
          {refPic&&<label className="ed-reference-mini ctrl-card">底图透明度
            <Range aria-label="底图透明度" min="0" max="100" value={refAlpha}
              onChange={event=>changeReferenceOpacity(+event.target.value)}/>
            <SliderReset dirty={refAlpha !== 30} onReset={() => changeReferenceOpacity(30)} />
          </label>}
        </>}
        {doc && (
          <details
            className="ed-fold-section"
            key={doc.id}
            open={clusterOpen}
            onToggle={(e) => setClusterOpen(e.currentTarget.open)}
          >
            <summary className="ed-fold-summary">
              <span>色彩聚类调色</span>
              <span className="section-meta">{chosenPaths.length ? '当前选区' : '整图'}</span>
            </summary>
            <ColorClusterPanel
              key={doc.id}
              embedded
              active={clusterOpen}
              layers={stableLayers}
              selectedPaths={chosenPaths}
              disabled={busy}
              onSelectCluster={selectClusterPaths}
              onApplyShift={applyClusterShift}
            />
          </details>
        )}
        </div>
        )}
        {rightTab === 'shapes' && (
          <section className="ed-right-shapes" aria-label="游戏形状">
            <div className="ed-shapes-quickbar">
              <button
                type="button"
                className="ed-quick-chip"
                aria-haspopup="dialog"
                aria-expanded={pickerVisible && colorPicker?.mode === 'pen'}
                onClick={(e) => toggleColorPicker(e.currentTarget, 'pen')}
              >
                <span className="ed-hit-swatch" style={{ background: colorHex(pen) }} aria-hidden="true" />
                <span>落笔色</span>
              </button>
              {!refPic ? (
                <button
                  type="button"
                  className="ed-quick-chip"
                  onClick={() => refInput.current?.click()}
                >
                  <span>导入底图</span>
                </button>
              ) : (
                <button
                  type="button"
                  className={'ed-quick-chip' + (refFloatOpen ? ' is-active' : '')}
                  onClick={toggleRefFloat}
                >
                  <span>{refFloatOpen ? '关悬浮窗' : '悬浮参考'}</span>
                </button>
              )}
              <button
                type="button"
                className="ed-quick-chip"
                onClick={() => setRightTab('props')}
              >
                <span>更多设置</span>
              </button>
            </div>
            {(tool==='draw'||tool==='mask')&&<fieldset className="ctrl-card ed-compact-card ed-brush-strip">
              <div className="prop-2col">
                <label className="prop-field">落笔旋转
                  <Num value={brushAngle} disabled={busy} wheelStep={1}
                    onChange={value=>setBrushAngle(((value%360)+360)%360)}/>
                </label>
                <label className="prop-field">落笔斜切
                  <Num value={brushShear} disabled={busy} wheelStep={.05}
                    onChange={value=>setBrushShear(clamp(value,-8,8))}/>
                </label>
              </div>
            </fieldset>}
            {shapeBank}
          </section>
        )}
      </aside>
      <input type="file" accept="image/*" hidden ref={refInput}
        onChange={event=>{pickReference(event.target.files?.[0]);event.target.value=''}}/>
      {page==='06'&&hint&&createPortal(<div className="ed-pointer-badge dot-num"
        style={{left:Math.min(window.innerWidth-118,hint.at.x+13),top:Math.min(window.innerHeight-32,hint.at.y+15)}}>{hint.text}</div>,document.body)}
      {page==='06'&&loupe&&createPortal(<div className="ed-pointer-badge ed-loupe"
        style={{left:Math.min(window.innerWidth-95,loupe.at.x+18),top:Math.min(window.innerHeight-110,loupe.at.y+16)}}>
        <div>{loupe.pixels.map((px,i)=><i key={i} style={{background:px}}/>)}</div>
        <span className="dot-num">{colorHex(loupe.rgb).toUpperCase()}</span>
      </div>,document.body)}
      {insertMenu&&page==='06'&&createPortal(<div className="fl-ed-scrim" onClick={()=>setInsertMenu(false)}>
        <div ref={insertDialog} className="panel fl-ed-modal" role="dialog" aria-modal="true" aria-label="插入图组" onClick={e=>e.stopPropagation()}>
          <div className="section-head"><span className="section-title">插入图组</span><Button onClick={()=>setInsertMenu(false)}>关闭</Button></div>
          <div className="fl-ed-actions">
            <Button onClick={()=>importLocal(true)}>本地贴图组</Button>
            {canLibrary && <Button onClick={()=>{setInsertMenu(false);pickLibraryGroups(true)}}>贴图库</Button>}
          </div>
          {insertJobs.length>0&&<div className="ed-insert-jobs"><span className="ctrl-label">已生成车标</span>
            {insertJobs.map(job=><Button key={job.id} onClick={()=>{setInsertMenu(false);void insertGroup({kind:'module_c',job:job.id})}}>
              {job.row.uiLabel||job.id.slice(0,8)} · {job.row.result.layers} 层
            </Button>)}
          </div>}
        </div>
      </div>,document.body)}
      {pickerVisible&&colorPicker&&(() => {
        const penMode = colorPicker.mode === 'pen' || !n
        return <EditorColorPicker picker={colorPicker} setPicker={setColorPicker}
          target={penMode ? 'pen' : pickedPaths.length ? pickedPaths.map(path=>path.join('.')).join('/') : 'pen'}
          label={penMode ? '落笔默认色' : pickedPaths.length>1 ? `所选 ${pickedPaths.length} 层` : '所选图层'}
          value={penMode ? pen : layerColor}
          apply={penMode ? applyPenColor : applyColor}
          onPreview={penMode ? undefined : previewColor}
          disabled={penMode ? busy : (busy || transformLocked)}/>
      })()}
      {context&&page==='06'&&<ContextMenu anchor={context.anchor}
        label={context.kind==='pick_only'?'重叠图层直选':context.kind==='layer'?'图层操作':'画布操作'} close={closeContext}
        groups={context.kind==='picking'||context.kind==='pick_only'?[]:context.kind==='layer'?layerMenu:canvasMenu}
        footer={context.kind==='layer'&&<label className="ed-menu-tolerance">近色容差 <Range min="0" max="80"
          aria-label="近色容差" value={colorTolerance} onChange={e=>setColorTolerance(+e.target.value)}/><kbd>{colorTolerance}</kbd></label>}>
        {context.kind==='picking'&&<div className="ed-menu-status" role="status"><LoadingIndicator label="正在查找图层…" size={14} inline /></div>}
        {context.error&&<div className="ed-menu-status" role="alert">{context.error}</div>}
        {context.kind==='pick_only'&&!context.error&&(
          <div className="ed-menu-group">
            <div className="ed-pick-only-head">
              <span>{context.hits?.length ? `重叠图层 (${context.hits.length})` : '此处没有命中图层'}</span>
              {!!context.hits?.length && <span className="section-meta">悬停预览 · 点击直选</span>}
            </div>
            {!!context.hits?.length && (
              <div role="group" className="ed-hit-list is-pick-only" aria-label="重叠图层直选" onPointerLeave={()=>setHovered(null)}>
                {context.hits.slice(0, 30).map(({path,ordinal})=>{
                  const node=lookup(model.layers,path)
                  return node&&<div className="ed-hit-row" key={path.join('.')} onPointerEnter={()=>setHovered(path)}>
                    <button type="button" className="ed-hit-main" role="menuitem"
                      aria-label={'第 '+ordinal+' 层 '+label(node)} onClick={()=>{setHovered(null);selectCanvasHit(path)}}>
                      {node.type!=='group'&&!node.is_mask&&<span className="ed-hit-swatch" style={{background:colorHex(node.color)}} aria-hidden="true"/>}
                      <LayerSilhouette node={node} catalog={catalog} vector={vectors[node.type]?.d}
                        soft={vectors[node.type]?.coverage?vectorPrefix+'-soft-'+node.type:undefined}/><span data-tooltip={label(node)}>{label(node)}</span><kbd>#{ordinal}</kbd>
                    </button>
                    <button type="button" className="ed-hit-quick" aria-label={node.hidden?'显示图层':'隐藏图层'}
                      data-tooltip={node.hidden?'显示':'隐藏'} onClick={()=>{editRow(path,{hidden:!node.hidden})}}>
                      <ToolGlyph path={node.hidden?'M3 3l18 18M10.6 10.6a2 2 0 0 0 2.8 2.8M9.9 5.1A10 10 0 0 1 22 12s-1.5 2.7-4.1 4.4M6.6 6.6C4 8.3 2 12 2 12s3.5 6 10 6c1.5 0 2.9-.3 4.2-.8':'M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6Zm10-3a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z'}/>
                    </button>
                    <button type="button" className="ed-hit-quick danger" aria-label="删除该层"
                      data-tooltip="一键删除" onClick={()=>deleteSpecificLayer(path)}>
                      <ToolGlyph path="M6 6l12 12M18 6 6 18"/>
                    </button>
                  </div>
                })}
              </div>
            )}
          </div>
        )}
        {context.kind==='layer'&&(context.hits?.length??0)>1&&<div className="ed-menu-group">
          <button type="button" role="menuitem" aria-expanded={expandedHitList}
            onClick={()=>setExpandedHitList(open=>!open)} onKeyDown={e=>{
              if(e.key==='ArrowRight'||e.key==='ArrowLeft'){e.preventDefault();setExpandedHitList(e.key==='ArrowRight')}
            }}>
            <span>选择下方图层 ({context.hits!.length})</span>
            <ToolGlyph path={expandedHitList?'m7 10 5 5 5-5':'m10 7 5 5-5 5'}/>
          </button>
          {expandedHitList&&<div role="group" className="ed-hit-list" aria-label="鼠标下的图层" onPointerLeave={()=>setHovered(null)}>
            {context.hits?.slice(0, 20).map(({path,ordinal})=>{
              const node=lookup(model.layers,path)
              return node&&<div className="ed-hit-row" key={path.join('.')} onPointerEnter={()=>setHovered(path)}>
                <button type="button" className="ed-hit-main" role="menuitem"
                  aria-label={'第 '+ordinal+' 层 '+label(node)} onClick={()=>{setHovered(null);selectCanvasHit(path)}}>
                  {node.type!=='group'&&!node.is_mask&&<span className="ed-hit-swatch" style={{background:colorHex(node.color)}} aria-hidden="true"/>}
                  <LayerSilhouette node={node} catalog={catalog} vector={vectors[node.type]?.d}
                    soft={vectors[node.type]?.coverage?vectorPrefix+'-soft-'+node.type:undefined}/><span data-tooltip={label(node)}>{label(node)}</span><kbd>#{ordinal}</kbd>
                </button>
                <button type="button" className="ed-hit-quick" aria-label={node.hidden?'显示图层':'隐藏图层'}
                  data-tooltip={node.hidden?'显示':'隐藏'} onClick={()=>{editRow(path,{hidden:!node.hidden})}}>
                  <ToolGlyph path={node.hidden?'M3 3l18 18M10.6 10.6a2 2 0 0 0 2.8 2.8M9.9 5.1A10 10 0 0 1 22 12s-1.5 2.7-4.1 4.4M6.6 6.6C4 8.3 2 12 2 12s3.5 6 10 6c1.5 0 2.9-.3 4.2-.8':'M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6Zm10-3a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z'}/>
                </button>
                <button type="button" className="ed-hit-quick danger" aria-label="删除该层"
                  data-tooltip="一键删除" onClick={()=>deleteSpecificLayer(path)}>
                  <ToolGlyph path="M6 6l12 12M18 6 6 18"/>
                </button>
              </div>
            })}
          </div>}
        </div>}
      </ContextMenu>}
      {refFloatOpen && refPic && page === '06' && createPortal(
        <div
          className="fl-ed-ref-float"
          role="dialog"
          aria-label="悬浮参考窗"
          style={{
            left: refFloatRect.x,
            top: refFloatRect.y,
            width: refFloatRect.w,
            height: refFloatRect.h,
            opacity: refFloatAlpha / 100,
          }}
        >
          <div
            className="fl-ed-ref-float-head"
            onPointerDown={(e) => {
              if ((e.target as HTMLElement).closest('button, input')) return
              e.currentTarget.setPointerCapture(e.pointerId)
              refFloatDrag.current = {
                mode: 'move',
                sx: e.clientX,
                sy: e.clientY,
                ox: refFloatRect.x,
                oy: refFloatRect.y,
                ow: refFloatRect.w,
                oh: refFloatRect.h,
              }
            }}
            onPointerMove={(e) => {
              const d = refFloatDrag.current
              if (!d || d.mode !== 'move') return
              const nx = clamp(d.ox + (e.clientX - d.sx), 8, Math.max(8, window.innerWidth - d.ow - 8))
              const ny = clamp(d.oy + (e.clientY - d.sy), 40, Math.max(40, window.innerHeight - d.oh - 8))
              setRefFloatRect(prev => ({ ...prev, x: nx, y: ny }))
            }}
            onPointerUp={(e) => {
              if (refFloatDrag.current?.mode === 'move') {
                refFloatDrag.current = null
                if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                  e.currentTarget.releasePointerCapture(e.pointerId)
                }
              }
            }}
            onPointerCancel={(e) => {
              if (refFloatDrag.current?.mode === 'move') {
                refFloatDrag.current = null
                if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                  e.currentTarget.releasePointerCapture(e.pointerId)
                }
              }
            }}
            onLostPointerCapture={() => {
              if (refFloatDrag.current?.mode === 'move') refFloatDrag.current = null
            }}
          >
            <span className="fl-ed-ref-float-title">参考悬浮窗</span>
            <label className="fl-ed-ref-float-alpha" data-tooltip="调整悬浮窗不透明度">
              <Range
                min={35}
                max={100}
                value={refFloatAlpha}
                aria-label="悬浮参考窗不透明度"
                onChange={(e) => setRefFloatAlpha(+e.target.value)}
              />
            </label>
            <button
              type="button"
              className="fl-ed-ref-float-close"
              aria-label="关闭悬浮参考窗"
              onClick={() => setRefFloatOpen(false)}
            >
              ×
            </button>
          </div>
          <div className="fl-ed-ref-float-body">
            <img src={refPic} alt="悬浮参考图" draggable={false} />
          </div>
          <div
            className="fl-ed-ref-float-resize"
            aria-label="拖拽调整悬浮窗大小"
            onPointerDown={(e) => {
              e.stopPropagation()
              e.currentTarget.setPointerCapture(e.pointerId)
              refFloatDrag.current = {
                mode: 'resize',
                sx: e.clientX,
                sy: e.clientY,
                ox: refFloatRect.x,
                oy: refFloatRect.y,
                ow: refFloatRect.w,
                oh: refFloatRect.h,
              }
            }}
            onPointerMove={(e) => {
              const d = refFloatDrag.current
              if (!d || d.mode !== 'resize') return
              const nw = clamp(d.ow + (e.clientX - d.sx), 180, Math.min(720, window.innerWidth - d.ox - 8))
              const nh = clamp(d.oh + (e.clientY - d.sy), 140, Math.min(640, window.innerHeight - d.oy - 8))
              setRefFloatRect(prev => ({ ...prev, w: nw, h: nh }))
            }}
            onPointerUp={(e) => {
              if (refFloatDrag.current?.mode === 'resize') {
                refFloatDrag.current = null
                if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                  e.currentTarget.releasePointerCapture(e.pointerId)
                }
              }
            }}
            onPointerCancel={(e) => {
              if (refFloatDrag.current?.mode === 'resize') {
                refFloatDrag.current = null
                if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                  e.currentTarget.releasePointerCapture(e.pointerId)
                }
              }
            }}
            onLostPointerCapture={() => {
              if (refFloatDrag.current?.mode === 'resize') refFloatDrag.current = null
            }}
          />
        </div>,
        document.body,
      )}
      {zoomRect&&page==='06'&&<ContextMenu anchor={{x:zoomRect.right,y:zoomRect.bottom+5,fromRight:true,trigger:zoomButton.current}}
        label="画布缩放" close={()=>setFlyout(null)} groups={zoomMenu}/>}
      {docRect&&page==='06'&&<ContextMenu anchor={{x:docRect.left,y:docRect.bottom+5,trigger:docMenuButton.current}}
        label="文档操作" close={()=>setFlyout(null)} groups={docMenu}/>}
      {handlesRect&&page==='06'&&<HandleStylePopover
        anchor={{x:handlesRect.left+handlesRect.width/2,y:handlesRect.top-8,above:true,trigger:handlesButton.current}}
        close={()=>setFlyout(null)}
        hidden={hideHandles}
        onToggleHidden={setHideHandles}
        prefs={handlePrefs}
        onChange={updateHandlePrefs}
      />}
      {helpRect&&page==='06'&&<ShortcutHelp anchor={{x:helpRect.right,y:helpRect.top-8,fromRight:true,above:true,trigger:helpButton.current}}
        close={()=>setFlyout(null)} bindings={bindings} onChange={(key,chord)=>{
          const next={...bindings}
          if(chord)next[key]=chord
          else delete next[key]
          setBindings(next);persist('editor.keyBindings',next)
        }}/>}
      {page === '06' && (publish || pending || sessionDraft) && createPortal(
        <div
          className="fl-ed-scrim"
          onClick={() => {
            if (publish && !pending && !sessionDraft && !busy) setPublish(false)
          }}
        >
          <div
            ref={saveDialog}
            className="panel fl-ed-modal"
            role="dialog"
            aria-modal="true"
            aria-label={sessionDraft ? '恢复未保存的贴图' : pendingSplitReference ? '裁切参考底图' : pending ? '切换文档' : '导出与采用'}
            onClick={(e) => e.stopPropagation()}
          >
            {sessionDraft ? (
              <>
                <div className="section-title">恢复未保存的贴图？</div>
                {revisionError && <div className="fl-ed-note" role="alert">{revisionError}</div>}
                <div className="fl-ed-actions">
                  <Button disabled={switchingDocument} onClick={() => void chooseSessionDraft(true)}>恢复贴图</Button>
                  <Button disabled={switchingDocument} onClick={() => void chooseSessionDraft(false)}>舍弃草稿</Button>
                </div>
              </>
            ) : pending ? (
              <>
                <div className="section-title">{pendingSplitReference ? '裁切参考底图' :
                  doc?.binding?.kind === 'project_face' ? '保存工程和车面编辑稿？' : '保存当前贴图？'}</div>
                {pendingSplitReference && <p className="section-meta">
                  {referenceAsset.current.mode === 'none' ? '可加入当前文档，或打开独立参考草稿。' :
                    '替换底图会保留当前文档的图层和未保存编辑。'}
                </p>}
                {(!pendingSplitReference || dirty || doc?.temporary) &&
                  <label className="fl-ed-field">
                    {doc?.binding?.kind === 'project_face' ? '工程名称' : '贴图名称'}
                    <input className="text-input" value={pendingName} maxLength={100} disabled={switchingDocument}
                      onChange={event => setPendingName(event.target.value)} />
                  </label>}
                <div className="fl-ed-actions">
                  {pendingSplitReference && <Button disabled={busy || switchingDocument} onClick={() => void attachSplitReference()}>
                    {referenceAsset.current.mode === 'none' ? '用于当前文档' : '替换当前底图'}
                  </Button>}
                  {pendingSplitReference && !dirty && !doc?.temporary
                    ? <Button disabled={busy || switchingDocument} onClick={() => void load(pending)}>打开独立参考草稿</Button>
                    : <>
                      <Button disabled={busy || switchingDocument} onClick={() => void finishDocumentSwitch(true)}>
                        保存并切换
                      </Button>
                      <Button disabled={busy || switchingDocument} onClick={() => void finishDocumentSwitch(false)}>
                        放弃草稿并切换
                      </Button>
                    </>}
                  <Button disabled={busy || switchingDocument} onClick={() => setPending(null)}>取消</Button>
                </div>
              </>
            ) : (
              <>
                <div className="section-head fl-ed-modal-head">
                  <span className="section-title">导出与采用</span>
                  <Button onClick={() => setPublish(false)}>关闭</Button>
                </div>
                <div className="fl-ed-modal-body">
                  <span className="section-meta">采用会更新对应工程或成品，另存会新增图库副本，覆盖会替换原贴图。</span>
                  <label className="fl-ed-field">
                    容器名称
                    <input
                      data-modal-initial-focus
                      className="text-input"
                      value={name}
                      onChange={(e) => {
                        setName(e.target.value)
                        setNameError('')
                      }}
                    />
                  </label>
                  <label className="fl-ed-field">
                    导出格式
                    <SelectMenu aria-label="导出文件格式" value={exportFormat} disabled={busy} onValueChange={setExportFormat}>
                      <Choice value="json">{EXPORT_FORMAT_LABELS.json.menu}</Choice>
                      <Choice value="fp_json">{EXPORT_FORMAT_LABELS.fp_json.menu}</Choice>
                      <Choice value="svg">{EXPORT_FORMAT_LABELS.svg.menu}</Choice>
                      <Choice value="zip">{EXPORT_FORMAT_LABELS.zip.menu}</Choice>
                    </SelectMenu>
                  </label>
                  {exportFormat === 'fp_json' && (
                    <span className="section-meta">
                      可直接拖入 FH4 / FH5 原版 forza-painter.exe 导入；已自动居中并保留镜像、斜切与蒙版
                    </span>
                  )}
                  <span className="section-meta">导出 {deliveryCount} 层{deliveryCount !== count && `（文档共 ${count} 层）`} · {name.length}/11</span>
                  {(nameError || revisionError || layerError || !validName(name)) && (
                    <div className="fl-ed-note" role="alert">
                      {nameError || revisionError || layerError || '名称须为 1–11 个字符'}
                    </div>
                  )}
                  {doc && (
                    <div className="ctrl-card" style={{ display: 'grid', gap: 8, padding: '10px 12px' }}>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                        <strong className="ctrl-label">
                          {doc.source_kind === 'vinyl_library' && doc.binding?.slot ? '保存到贴图库 / 游戏' : '贴图库'}
                        </strong>
                        {doc.source_kind === 'vinyl_library' && doc.binding?.slot && (
                          <span className="section-meta">
                            原贴图：{doc.binding.name || doc.binding.slot}（{doc.binding.in_game ? '在游戏存档内' : '本地归档'}）
                          </span>
                        )}
                      </div>
                      {!boundAccount && library.accounts.length > 1 ? (
                        <label className="fl-ed-export-format">
                          <span className="section-meta">贴图库</span>
                          <SelectMenu aria-label="保存到贴图库账号" value={saveAccount || ''} disabled={busy} onValueChange={library.select}>
                            <Choice value="" disabled>请选择贴图库</Choice>
                            {library.accounts.map(item => <Choice key={item.account} value={item.account}>{item.label}</Choice>)}
                          </SelectMenu>
                        </label>
                      ) : library.target && (
                        <span className="section-meta">保存位置　{library.target.label}</span>
                      )}
                      {(library.error || folderState?.error) && (
                        <div className="fl-ed-library-action" role="alert">
                          <span className="section-meta">{library.error || folderState?.error}</span>
                          <button type="button" className="btn-secondary" disabled={busy} onClick={library.retry}>重试</button>
                        </div>
                      )}
                      {libraryFolders.length > 0 && (
                        <label className="fl-ed-export-format">
                          <span className="section-meta">存入文件夹</span>
                          <SelectMenu
                            aria-label="存入文件夹"
                            value={saveFolderId}
                            disabled={busy}
                            onValueChange={(next) => {
                              setSaveFolderId(next)
                              persist(folderKey, next)
                            }}
                          >
                            <Choice value="">不归入文件夹（根目录）</Choice>
                            {(() => {
                              const tops = libraryFolders.filter(f => !f.parent_id)
                              const ordered: Array<{ id: string; label: string }> = []
                              for (const p of tops) {
                                ordered.push({ id: p.id, label: p.name })
                                for (const c of libraryFolders) {
                                  if (c.parent_id === p.id) ordered.push({ id: c.id, label: `└ ${c.name}` })
                                }
                              }
                              const seen = new Set(ordered.map(x => x.id))
                              for (const f of libraryFolders) {
                                if (!seen.has(f.id)) ordered.push({ id: f.id, label: f.name })
                              }
                              return ordered.map(f => <Choice key={f.id} value={f.id}>{f.label}</Choice>)
                            })()}
                          </SelectMenu>
                        </label>
                      )}
                      {doc.source_kind === 'vinyl_library' && doc.binding?.slot ? (
                        (['overwrite', 'save_as'] as const).map(mode => {
                          const action = mode === 'overwrite' ? '覆盖原贴图' : '另存为新贴图'
                          return <div key={mode} className="fl-ed-library-action">
                            <button type="button" className={mode === 'overwrite' ? 'btn-primary' : 'btn-secondary'}
                              disabled={deliveryDisabled || !libraryReady} onClick={() => void saveToLibrary(mode)}>{action}</button>
                            <label className="section-meta" data-tooltip={library.target?.local_available ? '写入前需先退出游戏' : '未连接该账号的游戏存档'}>
                              同步到游戏
                              <Switch label={action + '时同步到游戏'} checked={librarySync[mode]} disabled={busy || !library.target?.local_available}
                                onChange={checked => setLibrarySync(prev => ({...prev, [mode]: checked}))} />
                            </label>
                          </div>
                        })
                      ) : (
                        <div className="fl-ed-library-action">
                          <button
                            type="button"
                            className="btn-primary"
                            disabled={deliveryDisabled || !libraryReady}
                            onClick={() => void saveToLibrary('save_as')}
                          >
                            存入贴图库
                          </button>
                          <span className="section-meta">存入后可统一管理或写入游戏</span>
                        </div>
                      )}
                    </div>
                  )}
                </div>
                <div className="fl-ed-actions fl-ed-modal-foot">
                  <Button
                    disabled={deliveryDisabled}
                    onClick={() => void deliver(false)}
                  >
                    导出
                  </Button>
                  {(doc?.source_kind === 'project_face' ||
                    doc?.source_kind === 'module_c' ||
                    doc?.source_kind === 'livery_layers') && (
                    <button
                      type="button"
                      disabled={deliveryDisabled}
                      className="btn-primary"
                      onClick={() => void deliver(true)}
                    >
                      {doc?.source_kind === 'project_face'
                        ? '采用到' + ({ left: '左车身', right: '右车身', front: '前部', rear: '后部', top_rear: '车顶' } as Data)[doc.binding.side]
                        : doc?.source_kind === 'livery_layers'
                          ? '回写到 3D 涂装'
                          : '采用到车标成品'}
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        </div>, document.body
      )}
      <SnapshotTimelineModal
        open={Boolean(snapshotsOpen && doc && page === '06')}
        onClose={() => setSnapshotsOpen(false)}
        docId={doc?.id || ''}
        docName={doc?.name || origin}
        snapshots={snapshots}
        loading={snapshotsLoading}
        currentLayerCount={count}
        currentFingerprint={currentSnapshotFp}
        currentThumb={currentSnapThumb}
        busy={busy}
        onCreateSnapshot={async (labelText) => (await captureSnapshot('manual', labelText)).saved}
        onRestoreSnapshot={restoreSnapshot}
        onDeleteSnapshot={removeSnapshot}
        onClearSnapshots={wipeSnapshots}
      />
      {confirmModal && page === '06' && createPortal(
        <div
          className="fl-hard-alert-backdrop"
          style={{ zIndex: 10020 }}
          onClick={() => setConfirmModal(null)}
        >
          <div
            ref={confirmDialog}
            className="fl-hard-alert-card"
            role="alertdialog"
            aria-modal="true"
            aria-label={confirmModal.title}
            onClick={(e) => e.stopPropagation()}
          >
            <strong style={{ fontSize: 15 }}>{confirmModal.title}</strong>
            <p style={{ margin: 0, fontSize: 12.5, color: 'var(--text-2)', lineHeight: 1.55 }}>
              {confirmModal.message}
            </p>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="btn-secondary" onClick={() => setConfirmModal(null)}>
                取消
              </button>
              <button
                type="button"
                className="btn-primary fl-btn-danger"
                onClick={() => {
                  const run = confirmModal.onConfirm
                  setConfirmModal(null)
                  run()
                }}
              >
                {confirmModal.confirmLabel}
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </div>
  )
}
function Num({
  value,
  onChange,
  disabled,
  wheelStep,
}: {
  value: number
  onChange: (n: number) => void
  disabled: boolean
  wheelStep: number
}) {
  const [draft, setDraft] = useState(String(value))
  const field=useRef<HTMLInputElement>(null)
  const latest=useRef({value,draft,onChange,disabled,wheelStep})
  latest.current={value,draft,onChange,disabled,wheelStep}
  useEffect(()=>{
    const control=field.current!
    function wheel(event:WheelEvent){
      if(document.activeElement!==control||latest.current.disabled||!event.deltaY)return
      event.preventDefault();event.stopPropagation()
      const state=latest.current,current=state.draft.trim()?Number(state.draft):state.value
      const amount=wheelSteps(event)*state.wheelStep*(event.shiftKey?10:1)*(event.altKey ? .1 : 1)
      const next=Math.round(clamp((Number.isFinite(current)?current:state.value)-amount,-1e7,1e7)*1e5)/1e5
      latest.current.draft=String(next)
      setDraft(String(next));state.onChange(next)
    }
    control.addEventListener('wheel',wheel,{passive:false})
    return ()=>control.removeEventListener('wheel',wheel)
  },[])
  useEffect(() => setDraft(String(Number(value.toFixed(5)))), [value])
  function commit() {
    const v = Number(draft)
    if (draft.trim() && Number.isFinite(v) && Math.abs(v) <= 1e7) {
      if (v !== value) onChange(v)
    }
    setDraft(String(Number(value.toFixed(5))))
  }
  return (
    <input
      ref={field}
      className="num-input"
      type="number"
      disabled={disabled}
      value={draft}
      step="any"
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur()
      }}
    />
  )
}
