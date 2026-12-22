/**
 * Showroom-grade 3D car viewport for the 3D Livery Editor (涂装编辑器).
 *
 * Features:
 * - Procedural PMREM multi-softbox studio environment + ACESFilmic tone mapping + soft contact shadow
 * - Custom dual-tone Fresnel carpaint / flake / carbon / vinyl-finish-separation shader
 * - Dual-plane live decal projection (body paint + window glass never cross-bleed)
 * - Smooth damped OrbitControls + instant 11-section + hero 3/4 camera presets
 * - 3D surface raycast picking mapped directly back to native FH6 section (x, y) coordinates
 * - Clean 670x376 FH6 bigThumb hero capture
 */
import { forwardRef, memo, useEffect, useImperativeHandle, useRef, useState } from 'react'
import * as T from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { bytes } from '../api'
import { LatticeLoader } from '../motion/MicroPrimitives'
import { type LiveryAtlasBaker, type LiveryLayoutSpec, type SectionId } from './liveryAtlasBaker'
import { type LiveryPaintState } from './paintCatalog'
import {
  applyShowroomPaint,
  bakeAmbientAsync,
  createSharedDecalUniforms,
  createShowroomMaterial,
  type SharedDecalUniforms,
  type ShowroomMaterialEntry,
} from './paintShader'
import {
  ATRIUM_MAX_ORBIT,
  STUDIO_MAX_PAN,
  captureShowroomThumb,
  createStudioRig,
  type StudioPreset,
  type StudioRig,
  type StudioTheme,
} from './studioEnv'

export type ShowroomCameraPreset =
  | 'hero'
  | SectionId
  | 'paint_body'
  | 'paint_hood'
  | 'paint_wing'
  | 'paint_mirror'
  | 'paint_wheel'
  | 'paint_window'

export interface SurfacePickHit {
  section: SectionId
  x: number
  y: number
}

export interface GizmoLayerBox {
  x: number
  y: number
  sx: number
  sy: number
  rot: number
  halfW: number
  halfH: number
}

export interface GizmoPatch {
  x?: number
  y?: number
  sx?: number
  sy?: number
  rot?: number
}

export interface ShowroomCanvasHandle {
  focusCamera: (preset: ShowroomCameraPreset, instant?: boolean) => void
  captureThumb: () => string | null
  refresh: () => void
}

interface ShowroomCanvasProps {
  layout: LiveryLayoutSpec | null
  paint: LiveryPaintState
  baker: LiveryAtlasBaker | null
  activeSection: SectionId
  active?: boolean
  theme?: StudioTheme
  preset?: StudioPreset
  highlightSection?: boolean
  gizmoBox?: GizmoLayerBox | null
  flashSeq?: number
  onGizmoPatch?: (patch: GizmoPatch) => void
  onGizmoCommit?: () => void
  onGizmoAltClone?: () => void
  onCameraSectionHint?: (section: SectionId) => void
  onSurfaceClick?: (hit: SurfacePickHit) => void
  onSurfaceContextMenu?: (hit: SurfacePickHit, clientX: number, clientY: number) => void
  onModelLoaded?: (stats: { meshes: number; zones: string[]; hasWheels: boolean }) => void
  onError?: (msg: string) => void
}

const EDIT_MAX_ORBIT = 4.2
const glbCache = new Map<string, ArrayBuffer>()

async function fetchGlbCached(url: string, sha?: string | null): Promise<ArrayBuffer> {
  const key = sha || url
  const hit = glbCache.get(key)
  if (hit) {
    glbCache.delete(key)
    glbCache.set(key, hit)
    return hit
  }
  const raw = await bytes(url)
  if (sha) {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', raw))
    const actual = Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('')
    if (actual !== sha) throw new Error('车壳资源摘要校验不一致，请重新加载')
  }
  const buf = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength)
  glbCache.set(key, buf)
  while (glbCache.size > 3) {
    const first = glbCache.keys().next().value
    if (first) glbCache.delete(first)
  }
  return buf
}

// Camera presets in physical right-handed space (after Forza LH -> RH X-flip: -X = Right, +X = Left, +Z = Front)
const CAMERA_DIRS: Record<ShowroomCameraPreset, [number, number, number]> = {
  hero: [-0.88, 0.34, 0.94],
  Left: [1.0, 0.14, 0.0],
  Right: [-1.0, 0.14, 0.0],
  Top: [0.0, 1.0, -0.02],
  Front: [0.0, 0.16, 1.0],
  Back: [0.0, 0.18, -1.0],
  Wing: [-0.42, 0.62, -0.88],
  Glass_Left: [1.0, 0.22, 0.04],
  Glass_Right: [-1.0, 0.22, 0.04],
  Glass_Front: [0.0, 0.42, 0.92],
  Glass_Back: [0.0, 0.44, -0.92],
  Glass_Top: [0.0, 1.0, -0.02],
  paint_body: [-0.88, 0.34, 0.94],
  paint_hood: [-0.36, 0.72, 0.88],
  paint_wing: [-0.52, 0.56, -0.92],
  paint_mirror: [0.84, 0.32, 0.54],
  paint_wheel: [0.96, 0.12, 0.28],
  paint_window: [0.92, 0.34, 0.16],
}

export const ShowroomCanvas = memo(
  forwardRef<ShowroomCanvasHandle, ShowroomCanvasProps>(
    function ShowroomCanvas(
    {
      layout,
      paint,
      baker,
      activeSection,
      active = true,
      theme = 'dark',
      preset = 'area',
      highlightSection = false,
      gizmoBox = null,
      flashSeq = 0,
      onGizmoPatch,
      onGizmoCommit,
      onGizmoAltClone,
      onCameraSectionHint,
      onSurfaceClick,
      onSurfaceContextMenu,
      onModelLoaded,
      onError,
    },
    ref,
  ) {
    const hostRef = useRef<HTMLDivElement>(null)
    const gizmoSvgRef = useRef<SVGSVGElement>(null)
    const hudRef = useRef<HTMLDivElement>(null)
    const gizmoElsRef = useRef<{
      group: SVGGElement | null
      poly: SVGPolygonElement | null
      rotStem: SVGLineElement | null
      rotHandle: SVGCircleElement | null
      corners: Array<SVGCircleElement | null>
      edges: Array<SVGRectElement | null>
    }>({
      group: null,
      poly: null,
      rotStem: null,
      rotHandle: null,
      corners: [null, null, null, null],
      edges: [null, null, null, null],
    })
    const gizmoStateRef = useRef<{
      centerScreen: [number, number]
      uxScreen: [number, number]
      uyScreen: [number, number]
      visible: boolean
    }>({
      centerScreen: [0, 0],
      uxScreen: [1, 0],
      uyScreen: [0, 1],
      visible: false,
    })
    const spaceHeldRef = useRef(false)
    const activeGizmoCleanupRef = useRef<(() => void) | null>(null)
    const [loading, setLoading] = useState(false)
    const [errText, setErrText] = useState('')
    const [engineReadySeq, setEngineReadySeq] = useState(0)

    const stateRef = useRef({
      paint,
      baker,
      activeSection,
      active,
      theme,
      preset,
      highlightSection,
      gizmoBox,
      onGizmoPatch,
      onGizmoCommit,
      onGizmoAltClone,
      onCameraSectionHint,
      onSurfaceClick,
      onSurfaceContextMenu,
      onModelLoaded,
      onError,
      layout,
    })
    stateRef.current = {
      paint,
      baker,
      activeSection,
      active,
      theme,
      preset,
      highlightSection,
      gizmoBox,
      onGizmoPatch,
      onGizmoCommit,
      onGizmoAltClone,
      onCameraSectionHint,
      onSurfaceClick,
      onSurfaceContextMenu,
      onModelLoaded,
      onError,
      layout,
    }

    const engineRef = useRef<{
      renderer: T.WebGLRenderer
      stage: T.Scene
      camera: T.PerspectiveCamera
      controls: OrbitControls
      rig: StudioRig
      shared: SharedDecalUniforms
      entries: ShowroomMaterialEntry[]
      bounds: T.Box3
      decalMeshes: T.Mesh[]
      targetCamPos: T.Vector3 | null
      targetLookAt: T.Vector3 | null
      dirty: boolean
      gizmoDirty: boolean
      pickSurfaceAt: (clientX: number, clientY: number) => SurfacePickHit | null
      focus: (preset: ShowroomCameraPreset, instant?: boolean) => void
    } | null>(null)

    useImperativeHandle(
      ref,
      () => ({
        focusCamera: (preset, instant = false) => {
          engineRef.current?.focus(preset, instant)
        },
        captureThumb: () => {
          const eng = engineRef.current
          if (!eng) return null
          const bg = stateRef.current.theme === 'dark' ? '#090B0F' : '#E6EAF1'
          // The thumbnail uses a separate lens and resizes the canvas. Restore the live view next frame.
          eng.dirty = true
          return captureShowroomThumb(eng.renderer, eng.stage, eng.bounds, bg, eng.rig, eng.camera)
        },
        refresh: () => {
          if (engineRef.current) engineRef.current.dirty = true
        },
      }),
      [],
    )

    // Hot-update paint materials whenever paint state changes (<0.1ms)
    useEffect(() => {
      const eng = engineRef.current
      if (!eng) return
      applyShowroomPaint(eng.entries, eng.shared, paint)
      eng.dirty = true
    }, [paint])

    // Sync studio lighting theme without rebuilding GLB or shaders
    useEffect(() => {
      const eng = engineRef.current
      if (!eng) return
      eng.rig.setTheme(theme)
      eng.rig.updateCamera(eng.camera)
      eng.dirty = true
    }, [theme])

    // Hot-switch architectural gallery <-> infinity cove without reloading car or decals
    useEffect(() => {
      const eng = engineRef.current
      if (!eng) return
      eng.rig.setPreset(preset)
      eng.rig.updateCamera(eng.camera)
      eng.dirty = true
    }, [preset])

    // Sync live baker decal textures
    useEffect(() => {
      const eng = engineRef.current
      if (!eng) return
      eng.shared.uPaintDecalMap.value = baker ? baker.paintTexture : null
      eng.shared.uGlassDecalMap.value = baker ? baker.glassTexture : null
      eng.shared.uHasPaintDecal.value = baker ? 1 : 0
      eng.shared.uHasGlassDecal.value = baker ? 1 : 0
      eng.dirty = true
    }, [baker])

    // Refresh 3D gizmo overlay whenever selected layer box or active section changes
    useEffect(() => {
      if (engineRef.current) engineRef.current.gizmoDirty = true
    }, [gizmoBox, activeSection])

    // Selection flash pulse on 3D on-car gizmo (mirrors 2D Editor selection locate flash)
    useEffect(() => {
      if (!flashSeq) return
      const poly = gizmoElsRef.current.poly
      if (!poly) return
      poly.classList.remove('is-flash')
      void poly.getBoundingClientRect()
      poly.classList.add('is-flash')
      const timer = window.setTimeout(() => {
        poly.classList.remove('is-flash')
      }, 620)
      return () => window.clearTimeout(timer)
    }, [flashSeq])

    // Track Spacebar hold so Space + left-drag always orbits even over a selected decal
    useEffect(() => {
      const onDown = (e: KeyboardEvent) => {
        if (e.code === 'Space' && !spaceHeldRef.current) {
          const t = e.target as HTMLElement | null
          if (t?.closest('input,textarea,select,[contenteditable="true"]')) return
          spaceHeldRef.current = true
          if (gizmoSvgRef.current) gizmoSvgRef.current.classList.add('is-orbit-pass')
        }
      }
      const onUp = (e: KeyboardEvent) => {
        if (e.code === 'Space') {
          spaceHeldRef.current = false
          if (gizmoSvgRef.current) gizmoSvgRef.current.classList.remove('is-orbit-pass')
        }
      }
      const onBlur = () => {
        spaceHeldRef.current = false
        if (gizmoSvgRef.current) gizmoSvgRef.current.classList.remove('is-orbit-pass')
      }
      window.addEventListener('keydown', onDown)
      window.addEventListener('keyup', onUp)
      window.addEventListener('blur', onBlur)
      return () => {
        window.removeEventListener('keydown', onDown)
        window.removeEventListener('keyup', onUp)
        window.removeEventListener('blur', onBlur)
        activeGizmoCleanupRef.current?.()
      }
    }, [])

    // Sync active-section boundary highlight mask on 3D car curves
    useEffect(() => {
      const eng = engineRef.current
      if (!eng) return
      if (!highlightSection || !layout) {
        eng.shared.uSectionHighlightAlpha.value = 0
        eng.dirty = true
        return
      }
      const spec = layout.sections.find((s) => s.id === activeSection)
      if (!spec?.mask_url) {
        eng.shared.uSectionHighlightAlpha.value = 0
        eng.dirty = true
        return
      }
      let alive = true
      let tex: T.Texture | null = null
      let objUrl = ''
      void bytes(spec.mask_url)
        .then((raw) => {
          if (!alive) return
          objUrl = URL.createObjectURL(new Blob([raw], { type: 'image/png' }))
          const img = new Image()
          img.onload = () => {
            URL.revokeObjectURL(objUrl)
            objUrl = ''
            if (!alive || !engineRef.current) return
            tex = new T.Texture(img)
            tex.flipY = false
            tex.minFilter = T.LinearFilter
            tex.magFilter = T.LinearFilter
            tex.needsUpdate = true
            const prev = engineRef.current.shared.uSectionMaskMap.value
            engineRef.current.shared.uSectionMaskMap.value = tex
            engineRef.current.shared.uSectionHighlightPlane.value = spec.plane === 0 ? 1 : 2
            engineRef.current.shared.uSectionHighlightAlpha.value = 1
            engineRef.current.dirty = true
            if (prev && prev !== tex) prev.dispose()
          }
          img.onerror = () => {
            URL.revokeObjectURL(objUrl)
            objUrl = ''
          }
          img.src = objUrl
        })
        .catch(() => {})
      return () => {
        alive = false
        if (objUrl) URL.revokeObjectURL(objUrl)
      }
    }, [highlightSection, activeSection, layout, engineReadySeq])

    // Load GLB & initialize WebGL showroom whenever model URL / version changes
    useEffect(() => {
      const host = hostRef.current
      const modelUrl = layout?.model_url
      if (!host || !modelUrl) return

      let alive = true
      let rafId = 0
      setLoading(true)
      setErrText('')

      let renderer: T.WebGLRenderer | null = null
      let rig: StudioRig | null = null
      let controls: OrbitControls | null = null
      let modelRoot: T.Object3D | null = null
      let observer: ResizeObserver | null = null
      let canvasListenersCleanup: (() => void) | null = null

      const disposeAll = () => {
        activeGizmoCleanupRef.current?.()
        canvasListenersCleanup?.()
        canvasListenersCleanup = null
        if (rafId) cancelAnimationFrame(rafId)
        observer?.disconnect()
        controls?.dispose()
        rig?.dispose()
        if (modelRoot) {
          modelRoot.traverse((o) => {
            if (o instanceof T.Mesh) {
              o.geometry.dispose()
              const mats = Array.isArray(o.material) ? o.material : [o.material]
              for (const m of mats) m?.dispose()
            }
          })
        }
        if (renderer) {
          renderer.dispose()
          if (renderer.domElement.parentNode === host) {
            host.removeChild(renderer.domElement)
          }
        }
        engineRef.current?.shared.uSectionMaskMap.value?.dispose()
        if (engineRef.current) engineRef.current.shared.uSectionMaskMap.value = null
        engineRef.current = null
      }

      ;(async () => {
        try {
          const buf = await fetchGlbCached(modelUrl, layout.model_sha256)
          if (!alive) return
          const gltf = await new GLTFLoader().parseAsync(buf, '')
          if (!alive) return

          modelRoot = gltf.scene
          // Convert Forza's DirectX left-handed car coordinates (+X right, +Z front) to physical right-handed Three.js space
          // so every body panel, wheel, interior, and decal text reads forward left-to-right identically to in-game FH6.
          modelRoot.scale.set(-1, 1, 1)
          modelRoot.updateMatrixWorld(true)
          const bounds = new T.Box3().setFromObject(modelRoot)
          if (bounds.isEmpty()) throw new Error('车辆模型不包含有效几何网格')

          renderer = new T.WebGLRenderer({
            antialias: true,
            alpha: true,
            preserveDrawingBuffer: false,
            powerPreference: 'high-performance',
          })
          const baseDpr = Math.min(window.devicePixelRatio || 1, 1.5)
          let activeDpr = baseDpr
          renderer.setPixelRatio(baseDpr)
          renderer.setClearColor(0x000000, 0)
          const canvas = renderer.domElement
          canvas.className = 'fl-livery3d-canvas'
          canvas.setAttribute('aria-label', '3D 整车涂装展厅，左键环视，右键平移，滚轮缩放')
          host.appendChild(canvas)

          const stage = new T.Scene()
          const camera = new T.PerspectiveCamera(32, Math.max(1, host.clientWidth) / Math.max(1, host.clientHeight), 0.04, 180)
          const overview = new T.PerspectiveCamera()
          let viewCamera = camera
          rig = createStudioRig(renderer, stage, stateRef.current.theme, stateRef.current.preset)
          rig.fitToVehicle(bounds)

          const shared = createSharedDecalUniforms()
          const curBaker = stateRef.current.baker
          if (curBaker) {
            shared.uPaintDecalMap.value = curBaker.paintTexture
            shared.uGlassDecalMap.value = curBaker.glassTexture
            shared.uHasPaintDecal.value = 1
            shared.uHasGlassDecal.value = 1
          }

          const entries: ShowroomMaterialEntry[] = []
          const decalMeshes: T.Mesh[] = []
          const zoneSet = new Set<string>()
          let hasWheels = false

          const glbAtlas = gltf.parser.json.extras?.livery_atlas as { width?: number; height?: number } | undefined
          const atlasW = glbAtlas?.width || layout.atlas_size_px[0] || 1
          const atlasH = glbAtlas?.height || layout.atlas_units_per_uv3 || layout.atlas_size_px[1] || 1
          const uvXScale = atlasH / Math.max(1, atlasW)

          modelRoot.traverse((obj) => {
            if (!(obj instanceof T.Mesh)) return
            const assoc = gltf.parser.associations.get(obj) as { meshes?: number; primitives?: number } | undefined
            const primExtras =
              assoc?.meshes !== undefined
                ? (gltf.parser.json.meshes?.[assoc.meshes]?.primitives?.[assoc.primitives ?? 0]?.extras as
                    | Record<string, unknown>
                    | undefined)
                : (obj.geometry.userData as Record<string, unknown> | undefined)
            const entry = createShowroomMaterial(obj, primExtras, shared, uvXScale)
            entries.push(entry)
            // Cast grounded single-frame static shadow onto floor without self-shadowing glossy carpaint
            obj.castShadow = entry.role !== 'glass' && entry.role !== 'light_lens'
            obj.receiveShadow = false
            if (entry.zone !== 'none') zoneSet.add(entry.zone)
            if (entry.role === 'wheel_rim' || entry.role === 'tire_rubber') hasWheels = true
            if (entry.decalPlane !== null) decalMeshes.push(obj)
          })

          applyShowroomPaint(entries, shared, stateRef.current.paint)
          stage.add(modelRoot)
          rig.bakeShadow()

          const center = bounds.getCenter(new T.Vector3())
          const size = bounds.getSize(new T.Vector3())
          const radius = Math.max(size.length() * 0.5, 1.0)

          controls = new OrbitControls(camera, canvas)
          controls.enableDamping = true
          controls.dampingFactor = 0.09
          controls.minDistance = radius * 0.62
          controls.maxDistance = radius * EDIT_MAX_ORBIT
          controls.maxPolarAngle = Math.PI * 0.482
          controls.target.copy(center)

          const focus = (preset: ShowroomCameraPreset, instant = false) => {
            const d = CAMERA_DIRS[preset] || CAMERA_DIRS.hero
            const dir = new T.Vector3(d[0], d[1], d[2]).normalize()
            const distScale =
              preset === 'Top' || preset === 'Glass_Top'
                ? 1.18
                : preset === 'paint_wheel'
                  ? 0.56
                  : preset === 'paint_mirror'
                    ? 0.58
                    : preset === 'paint_hood' || preset === 'paint_wing'
                      ? 0.72
                      : preset === 'paint_window'
                        ? 0.84
                        : preset === 'hero' || preset === 'paint_body'
                          ? 1.04
                          : 1.08
            const dist = radius * Math.min(EDIT_MAX_ORBIT, distScale / Math.sin(T.MathUtils.degToRad(camera.fov * 0.5)))
            const goalTarget = center.clone()
            if (preset === 'Left' || preset === 'Right' || preset === 'hero' || preset === 'paint_body') {
              goalTarget.y -= size.y * 0.04
            } else if (preset === 'paint_hood') {
              goalTarget.z += size.z * 0.24
              goalTarget.y += size.y * 0.08
            } else if (preset === 'paint_wing') {
              goalTarget.z -= size.z * 0.36
              goalTarget.y += size.y * 0.18
            } else if (preset === 'paint_mirror') {
              goalTarget.x += size.x * 0.36
              goalTarget.z += size.z * 0.08
              goalTarget.y += size.y * 0.14
            } else if (preset === 'paint_wheel') {
              goalTarget.x += size.x * 0.34
              goalTarget.z += size.z * 0.29
              goalTarget.y = bounds.min.y + size.y * 0.24
            } else if (preset === 'paint_window') {
              goalTarget.y += size.y * 0.16
            }
            const goalPos = goalTarget.clone().addScaledVector(dir, dist)
            if (instant) {
              camera.position.copy(goalPos)
              controls!.target.copy(goalTarget)
              controls!.update()
              if (engineRef.current) {
                engineRef.current.targetCamPos = null
                engineRef.current.targetLookAt = null
                engineRef.current.dirty = true
              }
            } else if (engineRef.current) {
              engineRef.current.targetCamPos = goalPos
              engineRef.current.targetLookAt = goalTarget
              engineRef.current.dirty = true
            }
          }

          // Build 64x64 UV spatial hash grid per plane for O(1) gizmo projection (<0.02ms/frame vs 15ms full scan)
          type UvTri = {
            u0: number; v0: number
            u1: number; v1: number
            u2: number; v2: number
            minU: number; maxU: number
            minV: number; maxV: number
            p0: T.Vector3; p1: T.Vector3; p2: T.Vector3
            normal: T.Vector3
            dpdu: T.Vector3; dpdv: T.Vector3
          }
          const GRID_N = 64
          const uvGridByPlane: [Array<UvTri[] | null>, Array<UvTri[] | null>] = [
            new Array(GRID_N * GRID_N).fill(null),
            new Array(GRID_N * GRID_N).fill(null),
          ]
          const carCenter = bounds.getCenter(new T.Vector3())
          for (const mesh of decalMeshes) {
            const posAttr = mesh.geometry.getAttribute('position')
            const flAttr = mesh.geometry.getAttribute('flDecalUv')
            if (!posAttr || !flAttr) continue
            const idxAttr = mesh.geometry.index
            const triCount = idxAttr ? Math.floor(idxAttr.count / 3) : Math.floor(posAttr.count / 3)
            for (let t = 0; t < triCount; t++) {
              const i0 = idxAttr ? idxAttr.getX(t * 3) : t * 3
              const i1 = idxAttr ? idxAttr.getX(t * 3 + 1) : t * 3 + 1
              const i2 = idxAttr ? idxAttr.getX(t * 3 + 2) : t * 3 + 2
              const z0 = flAttr.getZ(i0)
              const z1 = flAttr.getZ(i1)
              const z2 = flAttr.getZ(i2)
              if (z0 < 0.5 || z1 < 0.5 || z2 < 0.5) continue
              const plane: 0 | 1 = z0 > 1.5 ? 1 : 0
              const u0 = flAttr.getX(i0), v0 = flAttr.getY(i0)
              const u1 = flAttr.getX(i1), v1 = flAttr.getY(i1)
              const u2 = flAttr.getX(i2), v2 = flAttr.getY(i2)
              const du1 = u1 - u0, dv1 = v1 - v0
              const du2 = u2 - u0, dv2 = v2 - v0
              const det = du1 * dv2 - du2 * dv1
              if (Math.abs(det) < 1e-10) continue
              const p0 = new T.Vector3().fromBufferAttribute(posAttr, i0).applyMatrix4(mesh.matrixWorld)
              const p1 = new T.Vector3().fromBufferAttribute(posAttr, i1).applyMatrix4(mesh.matrixWorld)
              const p2 = new T.Vector3().fromBufferAttribute(posAttr, i2).applyMatrix4(mesh.matrixWorld)
              const e1 = p1.clone().sub(p0)
              const e2 = p2.clone().sub(p0)
              const normal = e1.clone().cross(e2).normalize()
              const triCenter = p0.clone().add(p1).add(p2).multiplyScalar(1 / 3)
              if (normal.dot(triCenter.sub(carCenter)) < 0) normal.negate()
              const invDet = 1 / det
              const dpdu = e1.clone().multiplyScalar(dv2).addScaledVector(e2, -dv1).multiplyScalar(invDet)
              const dpdv = e2.clone().multiplyScalar(du1).addScaledVector(e1, -du2).multiplyScalar(invDet)
              const minU = Math.min(u0, u1, u2), maxU = Math.max(u0, u1, u2)
              const minV = Math.min(v0, v1, v2), maxV = Math.max(v0, v1, v2)
              const tri: UvTri = { u0, v0, u1, v1, u2, v2, minU, maxU, minV, maxV, p0, p1, p2, normal, dpdu, dpdv }
              const gx0 = Math.max(0, Math.min(GRID_N - 1, Math.floor(minU * GRID_N)))
              const gx1 = Math.max(0, Math.min(GRID_N - 1, Math.floor(maxU * GRID_N)))
              const gy0 = Math.max(0, Math.min(GRID_N - 1, Math.floor(minV * GRID_N)))
              const gy1 = Math.max(0, Math.min(GRID_N - 1, Math.floor(maxV * GRID_N)))
              const grid = uvGridByPlane[plane]
              for (let gy = gy0; gy <= gy1; gy++) {
                const rowOff = gy * GRID_N
                for (let gx = gx0; gx <= gx1; gx++) {
                  let cell = grid[rowOff + gx]
                  if (!cell) {
                    cell = []
                    grid[rowOff + gx] = cell
                  }
                  cell.push(tri)
                }
              }
            }
          }

          const findSurfaceFrame = (plane: 0 | 1, u: number, v: number) => {
            const grid = uvGridByPlane[plane]
            const cx = Math.max(0, Math.min(GRID_N - 1, Math.floor(u * GRID_N)))
            const cy = Math.max(0, Math.min(GRID_N - 1, Math.floor(v * GRID_N)))
            let bestNearest: UvTri | null = null
            let bestDistSq = Infinity

            // Fast O(1) lookup in target cell + 3x3 ring
            for (let dy = -1; dy <= 1; dy++) {
              const ny = cy + dy
              if (ny < 0 || ny >= GRID_N) continue
              const rowOff = ny * GRID_N
              for (let dx = -1; dx <= 1; dx++) {
                const nx = cx + dx
                if (nx < 0 || nx >= GRID_N) continue
                const cell = grid[rowOff + nx]
                if (!cell) continue
                for (let i = 0; i < cell.length; i++) {
                  const tr = cell[i]
                  if (u >= tr.minU - 1e-4 && u <= tr.maxU + 1e-4 && v >= tr.minV - 1e-4 && v <= tr.maxV + 1e-4) {
                    const v0u = tr.u2 - tr.u0, v0v = tr.v2 - tr.v0
                    const v1u = tr.u1 - tr.u0, v1v = tr.v1 - tr.v0
                    const v2u = u - tr.u0, v2v = v - tr.v0
                    const dot00 = v0u * v0u + v0v * v0v
                    const dot01 = v0u * v1u + v0v * v1v
                    const dot02 = v0u * v2u + v0v * v2v
                    const dot11 = v1u * v1u + v1v * v1v
                    const dot12 = v1u * v2u + v1v * v2v
                    const denom = dot00 * dot11 - dot01 * dot01
                    if (Math.abs(denom) > 1e-12) {
                      const inv = 1 / denom
                      const bw = (dot11 * dot02 - dot01 * dot12) * inv
                      const bv = (dot00 * dot12 - dot01 * dot02) * inv
                      const bu = 1 - bv - bw
                      if (bu >= -0.02 && bv >= -0.02 && bw >= -0.02) {
                        const pos = tr.p0.clone().multiplyScalar(bu).addScaledVector(tr.p1, bv).addScaledVector(tr.p2, bw)
                        return { pos, normal: tr.normal, dpdu: tr.dpdu, dpdv: tr.dpdv }
                      }
                    }
                  }
                  const cu = (tr.u0 + tr.u1 + tr.u2) / 3
                  const cv = (tr.v0 + tr.v1 + tr.v2) / 3
                  const dSq = (cu - u) * (cu - u) + (cv - v) * (cv - v)
                  if (dSq < bestDistSq) {
                    bestDistSq = dSq
                    bestNearest = tr
                  }
                }
              }
            }
            if (bestNearest && bestDistSq < 0.008) {
              const du = u - bestNearest.u0
              const dv = v - bestNearest.v0
              const pos = bestNearest.p0.clone().addScaledVector(bestNearest.dpdu, du).addScaledVector(bestNearest.dpdv, dv)
              return { pos, normal: bestNearest.normal, dpdu: bestNearest.dpdu, dpdv: bestNearest.dpdv }
            }
            return null
          }

          const updateGizmoOverlay = () => {
            const els = gizmoElsRef.current
            if (!els.group || !els.poly || !els.rotStem || !els.rotHandle) return
            const box = stateRef.current.gizmoBox
            const curLayout = stateRef.current.layout
            if (!box || !curLayout) {
              els.group.style.display = 'none'
              gizmoStateRef.current.visible = false
              return
            }
            const spec = curLayout.sections.find((s) => s.id === stateRef.current.activeSection)
            if (!spec || !spec.available) {
              els.group.style.display = 'none'
              gizmoStateRef.current.visible = false
              return
            }
            const [aw, ah] = curLayout.atlas_size_px
            const [m0, m1, m2, m3, m4, m5] = spec.editor_to_atlas
            const ax = m0 * box.x + m1 * box.y + m2
            const ay = m3 * box.x + m4 * box.y + m5
            const u = ax / Math.max(1, aw)
            const v = ay / Math.max(1, ah)
            const frame = findSurfaceFrame(spec.plane, u, v)
            if (!frame) {
              els.group.style.display = 'none'
              gizmoStateRef.current.visible = false
              return
            }
            const camToPt = viewCamera.position.clone().sub(frame.pos).normalize()
            if (frame.normal.dot(camToPt) < -0.08) {
              els.group.style.display = 'none'
              gizmoStateRef.current.visible = false
              return
            }

            // World derivatives per 1 editor unit along X and Y
            const dPdEx = frame.dpdu.clone().multiplyScalar(m0 / Math.max(1, aw)).addScaledVector(frame.dpdv, m3 / Math.max(1, ah))
            const dPdEy = frame.dpdu.clone().multiplyScalar(m1 / Math.max(1, aw)).addScaledVector(frame.dpdv, m4 / Math.max(1, ah))
            const rad = (box.rot * Math.PI) / 180
            const cosR = Math.cos(rad)
            const sinR = Math.sin(rad)
            // Editor local X/Y axes rotated by box.rot
            const axisX = dPdEx.clone().multiplyScalar(cosR).addScaledVector(dPdEy, sinR)
            const axisY = dPdEx.clone().multiplyScalar(-sinR).addScaledVector(dPdEy, cosR)

            const hw = Math.max(8, box.halfW * Math.max(0.06, Math.abs(box.sx)))
            const hh = Math.max(8, box.halfH * Math.max(0.06, Math.abs(box.sy)))
            const lift = frame.normal.clone().multiplyScalar(0.012)
            const origin = frame.pos.clone().add(lift)

            const w = host.clientWidth
            const h = host.clientHeight
            const project = (pt: T.Vector3): [number, number] | null => {
              const p = pt.clone().project(viewCamera)
              if (p.z > 1 || p.z < -1) return null
              return [(p.x * 0.5 + 0.5) * w, (-p.y * 0.5 + 0.5) * h]
            }

            const cScreen = project(origin)
            const c0 = project(origin.clone().addScaledVector(axisX, -hw).addScaledVector(axisY, -hh))
            const c1 = project(origin.clone().addScaledVector(axisX, hw).addScaledVector(axisY, -hh))
            const c2 = project(origin.clone().addScaledVector(axisX, hw).addScaledVector(axisY, hh))
            const c3 = project(origin.clone().addScaledVector(axisX, -hw).addScaledVector(axisY, hh))
            if (!cScreen || !c0 || !c1 || !c2 || !c3) {
              els.group.style.display = 'none'
              gizmoStateRef.current.visible = false
              return
            }

            els.group.style.display = ''
            els.poly.setAttribute(
              'points',
              `${c0[0].toFixed(1)},${c0[1].toFixed(1)} ${c1[0].toFixed(1)},${c1[1].toFixed(1)} ${c2[0].toFixed(1)},${c2[1].toFixed(1)} ${c3[0].toFixed(1)},${c3[1].toFixed(1)}`,
            )
            const corners = [c0, c1, c2, c3]
            for (let i = 0; i < 4; i++) {
              const el = els.corners[i]
              if (el) {
                el.setAttribute('cx', corners[i][0].toFixed(1))
                el.setAttribute('cy', corners[i][1].toFixed(1))
              }
            }
            const edges: Array<[number, number]> = [
              [(c0[0] + c1[0]) * 0.5, (c0[1] + c1[1]) * 0.5],
              [(c1[0] + c2[0]) * 0.5, (c1[1] + c2[1]) * 0.5],
              [(c2[0] + c3[0]) * 0.5, (c2[1] + c3[1]) * 0.5],
              [(c3[0] + c0[0]) * 0.5, (c3[1] + c0[1]) * 0.5],
            ]
            for (let i = 0; i < 4; i++) {
              const el = els.edges[i]
              if (el) {
                el.setAttribute('x', (edges[i][0] - 4.5).toFixed(1))
                el.setAttribute('y', (edges[i][1] - 4.5).toFixed(1))
              }
            }
            const topMid = edges[2]
            let upX = topMid[0] - cScreen[0]
            let upY = topMid[1] - cScreen[1]
            const upLen = Math.hypot(upX, upY) || 1
            upX /= upLen
            upY /= upLen
            const rotX = topMid[0] + upX * 26
            const rotY = topMid[1] + upY * 26
            els.rotStem.setAttribute('x1', topMid[0].toFixed(1))
            els.rotStem.setAttribute('y1', topMid[1].toFixed(1))
            els.rotStem.setAttribute('x2', rotX.toFixed(1))
            els.rotStem.setAttribute('y2', rotY.toFixed(1))
            els.rotHandle.setAttribute('cx', rotX.toFixed(1))
            els.rotHandle.setAttribute('cy', rotY.toFixed(1))

            // Save unit screen vectors for smooth fallback drag & axis projection
            const exP = project(origin.clone().addScaledVector(dPdEx, 10))
            const eyP = project(origin.clone().addScaledVector(dPdEy, 10))
            gizmoStateRef.current = {
              centerScreen: cScreen,
              uxScreen: exP ? [(exP[0] - cScreen[0]) / 10, (exP[1] - cScreen[1]) / 10] : [1, 0],
              uyScreen: eyP ? [(eyP[0] - cScreen[0]) / 10, (eyP[1] - cScreen[1]) / 10] : [0, 1],
              visible: true,
            }
          }

          // Pointer click -> 3D surface raycast -> native FH6 section (x, y)
          const raycaster = new T.Raycaster()
          const pickSurfaceAt = (clientX: number, clientY: number): SurfacePickHit | null => {
            const curLayout = stateRef.current.layout
            if (!curLayout) return null
            const rect = canvas.getBoundingClientRect()
            if (rect.width <= 0 || rect.height <= 0) return null
            const ndc = new T.Vector2(
              ((clientX - rect.left) / rect.width) * 2 - 1,
              -((clientY - rect.top) / rect.height) * 2 + 1,
            )
            raycaster.setFromCamera(ndc, viewCamera)
            const checkOcclusion = stateRef.current.theme === 'light' && stateRef.current.preset === 'area'
            const hits = checkOcclusion && modelRoot
              ? raycaster.intersectObject(modelRoot, true)
              : raycaster.intersectObjects(decalMeshes, false)
            const first = hits[0]
            if (!first || !first.face) return null
            const mesh = first.object as T.Mesh
            if (checkOcclusion && !decalMeshes.includes(mesh)) return null
            const flAttr = mesh.geometry.getAttribute('flDecalUv')
            if (!flAttr) return null
            const { a, b, c } = first.face
            const bary = new T.Vector3()
            const posAttr = mesh.geometry.getAttribute('position')
            const va = new T.Vector3().fromBufferAttribute(posAttr, a).applyMatrix4(mesh.matrixWorld)
            const vb = new T.Vector3().fromBufferAttribute(posAttr, b).applyMatrix4(mesh.matrixWorld)
            const vc = new T.Vector3().fromBufferAttribute(posAttr, c).applyMatrix4(mesh.matrixWorld)
            T.Triangle.getBarycoord(first.point, va, vb, vc, bary)

            const za = flAttr.getZ(a)
            const zb = flAttr.getZ(b)
            const zc = flAttr.getZ(c)
            if (za < 0.5 || zb < 0.5 || zc < 0.5) return null
            const u = flAttr.getX(a) * bary.x + flAttr.getX(b) * bary.y + flAttr.getX(c) * bary.z
            const v = flAttr.getY(a) * bary.x + flAttr.getY(b) * bary.y + flAttr.getY(c) * bary.z
            const plane = za > 1.5 ? 1 : 0
            const [aw, ah] = curLayout.atlas_size_px
            const ax = u * aw
            const ay = v * ah

            const matched = curLayout.sections.find((sec) => {
              if (!sec.available || sec.plane !== plane) return false
              const [l, t, r, bot] = sec.atlas_bounds_inclusive_xyxy
              return ax >= l && ax <= r && ay >= t && ay <= bot
            })
            if (!matched) return null
            const [m0, m1, m2, m3, m4, m5] = matched.atlas_to_editor
            const ex = m0 * ax + m1 * ay + m2
            const ey = m3 * ax + m4 * ay + m5
            if (!Number.isFinite(ex) || !Number.isFinite(ey)) return null
            return { section: matched.id, x: ex, y: ey }
          }

          engineRef.current = {
            renderer,
            stage,
            camera,
            controls,
            rig,
            shared,
            entries,
            bounds,
            decalMeshes,
            targetCamPos: null,
            targetLookAt: null,
            dirty: true,
            gizmoDirty: true,
            pickSurfaceAt,
            focus,
          }
          setEngineReadySeq((n) => n + 1)

          focus('hero', true)
          rig.updateCamera(camera)
          void bakeAmbientAsync(
            entries,
            bounds,
            rig.shadowPlane,
            () => alive,
            () => {
              if (alive && engineRef.current) engineRef.current.dirty = true
            },
          )

          let downPos = { x: 0, y: 0 }
          let rightDownPos = { x: 0, y: 0 }
          const onPointerDown = (e: PointerEvent) => {
            if (e.button === 2) rightDownPos = { x: e.clientX, y: e.clientY }
            else downPos = { x: e.clientX, y: e.clientY }
            if (engineRef.current) {
              engineRef.current.targetCamPos = null
              engineRef.current.targetLookAt = null
            }
          }
          const onPointerUp = (e: PointerEvent) => {
            if (e.button !== 0 || !stateRef.current.onSurfaceClick) return
            if (Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y) > 5) return
            const hit = pickSurfaceAt(e.clientX, e.clientY)
            if (hit) stateRef.current.onSurfaceClick(hit)
          }
          const onContextMenu = (e: MouseEvent) => {
            if (!stateRef.current.onSurfaceContextMenu) return
            if (Math.hypot(e.clientX - rightDownPos.x, e.clientY - rightDownPos.y) > 6) return
            const hit = pickSurfaceAt(e.clientX, e.clientY)
            if (hit) {
              e.preventDefault()
              stateRef.current.onSurfaceContextMenu(hit, e.clientX, e.clientY)
            }
          }

          canvas.addEventListener('pointerdown', onPointerDown)
          canvas.addEventListener('pointerup', onPointerUp)
          canvas.addEventListener('contextmenu', onContextMenu)
          canvasListenersCleanup = () => {
            canvas.removeEventListener('pointerdown', onPointerDown)
            canvas.removeEventListener('pointerup', onPointerUp)
            canvas.removeEventListener('contextmenu', onContextMenu)
          }

          const resize = () => {
            if (!renderer || !host) return
            const w = Math.max(1, host.clientWidth)
            const h = Math.max(1, host.clientHeight)
            camera.aspect = w / h
            camera.updateProjectionMatrix()
            renderer.setSize(w, h, false)
            if (engineRef.current) engineRef.current.dirty = true
          }
          resize()
          observer = new ResizeObserver(resize)
          observer.observe(host)

          controls.addEventListener('change', () => {
            if (engineRef.current) engineRef.current.dirty = true
          })

          // Notify dominant facing body section when user finishes orbiting (powers 3D <-> 2D split camera sync)
          controls.addEventListener('end', () => {
            const cb = stateRef.current.onCameraSectionHint
            if (!cb) return
            const dir = camera.position.clone().sub(controls!.target).normalize()
            const ax = Math.abs(dir.x)
            const ay = Math.abs(dir.y)
            const az = Math.abs(dir.z)
            let nextSec: SectionId
            if (ay > 0.68) nextSec = 'Top'
            else if (ax >= az) nextSec = dir.x >= 0 ? 'Left' : 'Right'
            else nextSec = dir.z >= 0 ? 'Front' : 'Back'
            cb(nextSec)
          })

          let lastTickAt = performance.now()
          const tick = () => {
            if (!alive) return
            rafId = requestAnimationFrame(tick)
            const now = performance.now()
            const dt = Math.min(0.08, Math.max(0.004, (now - lastTickAt) / 1000))
            lastTickAt = now
            if (!stateRef.current.active) return
            const eng = engineRef.current
            if (!eng) return

            if (eng.targetCamPos && eng.targetLookAt) {
              // Frame-rate-independent spherical orbit around controls.target so Front <-> Back /
              // Left <-> Right sweeps smoothly outside the car body at both 15fps and 144fps!
              const alpha = 1 - Math.exp(-9.5 * dt)
              const curOff = camera.position.clone().sub(controls!.target)
              const goalOff = eng.targetCamPos.clone().sub(eng.targetLookAt)
              controls!.target.lerp(eng.targetLookAt, alpha)

              if (curOff.lengthSq() > 1e-4 && goalOff.lengthSq() > 1e-4) {
                const curSph = new T.Spherical().setFromVector3(curOff)
                const goalSph = new T.Spherical().setFromVector3(goalOff)
                let dTheta = ((goalSph.theta - curSph.theta + Math.PI * 3) % (Math.PI * 2)) - Math.PI
                if (Math.abs(Math.abs(dTheta) - Math.PI) < 0.04) {
                  dTheta = dTheta >= 0 ? Math.PI - 0.015 : -Math.PI + 0.015
                }
                curSph.theta += dTheta * alpha
                curSph.phi += (goalSph.phi - curSph.phi) * alpha
                curSph.radius += (goalSph.radius - curSph.radius) * alpha
                // Top is ~0.02 rad from vertical. A larger lower bound keeps
                // the transition alive forever after returning from the wide view.
                curSph.makeSafe()
                camera.position.copy(controls!.target).add(new T.Vector3().setFromSpherical(curSph))
              } else {
                camera.position.lerp(eng.targetCamPos, alpha)
              }

              if (
                camera.position.distanceToSquared(eng.targetCamPos) < 9e-4 &&
                controls!.target.distanceToSquared(eng.targetLookAt) < 9e-4
              ) {
                camera.position.copy(eng.targetCamPos)
                controls!.target.copy(eng.targetLookAt)
                eng.targetCamPos = null
                eng.targetLookAt = null
              }
              eng.dirty = true
            }

            const atriumView = stateRef.current.theme === 'light' && stateRef.current.preset === 'area'
            controls!.maxDistance = radius * (atriumView ? ATRIUM_MAX_ORBIT : EDIT_MAX_ORBIT)
            const moved = controls!.update()

            // Soft anti-clipping clamp: keep right-click pan & camera safely inside the grand gallery envelope
            const maxPanXZ = radius * STUDIO_MAX_PAN
            const minTargetY = bounds.min.y + 0.08
            const maxTargetY = bounds.max.y + radius * 0.48
            const prevTx = controls!.target.x
            const prevTy = controls!.target.y
            const prevTz = controls!.target.z
            const panDx = prevTx - center.x
            const panDz = prevTz - center.z
            const panDistXZ = Math.hypot(panDx, panDz)
            if (panDistXZ > maxPanXZ) {
              const k = maxPanXZ / panDistXZ
              controls!.target.x = center.x + panDx * k
              controls!.target.z = center.z + panDz * k
            }
            if (controls!.target.y < minTargetY) controls!.target.y = minTargetY
            if (controls!.target.y > maxTargetY) controls!.target.y = maxTargetY
            const shiftX = controls!.target.x - prevTx
            const shiftY = controls!.target.y - prevTy
            const shiftZ = controls!.target.z - prevTz
            if (shiftX !== 0 || shiftY !== 0 || shiftZ !== 0) {
              camera.position.x += shiftX
              camera.position.y += shiftY
              camera.position.z += shiftZ
            }
            const minCamY = bounds.min.y + 0.08
            if (camera.position.y < minCamY) camera.position.y = minCamY

            const needSharpRestore = !moved && Math.abs(activeDpr - baseDpr) > 0.01
            if (moved || eng.dirty || needSharpRestore) {
              eng.dirty = false
              // Only the extra zoom-out range frames the skylight. Keep OrbitControls
              // and all editing presets on their original lens, including Top.
              viewCamera = camera
              const distance = camera.position.distanceTo(controls!.target)
              if (atriumView && distance > radius * EDIT_MAX_ORBIT) {
                const elevation = (camera.position.y - controls!.target.y) / distance
                const pullback = T.MathUtils.smoothstep(distance / radius, EDIT_MAX_ORBIT, ATRIUM_MAX_ORBIT)
                const wide = pullback * (1 - T.MathUtils.smoothstep(elevation, 0.26, 0.46))
                if (wide > 0) {
                  overview.copy(camera, false)
                  overview.fov = T.MathUtils.lerp(camera.fov, 74, wide)
                  overview.updateProjectionMatrix()
                  overview.position.y -= distance * 0.12 * wide * T.MathUtils.smoothstep(elevation, 0.055, 0.25)
                  overview.lookAt(controls!.target)
                  overview.rotateX(T.MathUtils.degToRad(17.6) * wide)
                  viewCamera = overview
                }
              }
              rig!.updateCamera(viewCamera)
              // Fast WebGL2 texSubImage2D partial dirty-section upload during interactive drags (16MB -> ~1.5MB/frame)
              const curBaker = stateRef.current.baker
              if (curBaker) {
                const gl = renderer!.getContext()
                for (const plane of [0, 1] as const) {
                  const patches = curBaker.consumeDirtySubUploads(plane)
                  if (!patches.length) continue
                  const tex = plane === 0 ? curBaker.paintTexture : curBaker.glassTexture
                  const texProps = renderer!.properties.get(tex) as
                    | { __webglTexture?: WebGLTexture; __version?: number }
                    | undefined
                  const glTex = texProps?.__webglTexture
                  if (glTex && texProps.__version === tex.version) {
                    const prevTex = gl.getParameter(gl.TEXTURE_BINDING_2D)
                    const prevFlipY = gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL)
                    const prevPremul = gl.getParameter(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL)
                    const prevColorspace = gl.getParameter(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL)
                    gl.bindTexture(gl.TEXTURE_2D, glTex)
                    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0)
                    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0)
                    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE)
                    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
                    for (const p of patches) {
                      gl.texSubImage2D(gl.TEXTURE_2D, 0, p.dx, p.dy, gl.RGBA, gl.UNSIGNED_BYTE, p.canvas)
                    }
                    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, prevFlipY)
                    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, prevPremul)
                    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, prevColorspace)
                    gl.bindTexture(gl.TEXTURE_2D, prevTex)
                  } else {
                    tex.needsUpdate = true
                  }
                }
                const mipRestores = curBaker.consumeMipmapRestores()
                for (const plane of mipRestores) {
                  const tex = plane === 0 ? curBaker.paintTexture : curBaker.glassTexture
                  const texProps = renderer!.properties.get(tex) as
                    | { __webglTexture?: WebGLTexture; __version?: number }
                    | undefined
                  const glTex = texProps?.__webglTexture
                  if (glTex && texProps.__version === tex.version) {
                    const prevTex = gl.getParameter(gl.TEXTURE_BINDING_2D)
                    gl.bindTexture(gl.TEXTURE_2D, glTex)
                    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
                    gl.generateMipmap(gl.TEXTURE_2D)
                    gl.bindTexture(gl.TEXTURE_2D, prevTex)
                  }
                }
              }
              const wantDpr = moved ? Math.min(baseDpr, 1.15) : baseDpr
              if (Math.abs(wantDpr - activeDpr) > 0.01) {
                activeDpr = wantDpr
                renderer!.setPixelRatio(activeDpr)
              }
              renderer!.render(stage, viewCamera)
              eng.gizmoDirty = true
            }
            if (eng.gizmoDirty) {
              eng.gizmoDirty = false
              updateGizmoOverlay()
            }
          }
          rafId = requestAnimationFrame(tick)

          setLoading(false)
          stateRef.current.onModelLoaded?.({
            meshes: entries.length,
            zones: [...zoneSet],
            hasWheels,
          })
        } catch (err) {
          if (!alive) return
          const msg = err instanceof Error ? err.message : String(err)
          setErrText(msg)
          setLoading(false)
          stateRef.current.onError?.(msg)
        }
      })()

      return () => {
        alive = false
        disposeAll()
      }
    }, [layout?.model_url, layout?.model_sha256])

    const startGizmoDrag = (mode: 'move' | 'scale' | 'scaleX' | 'scaleY' | 'rotate', e: React.PointerEvent) => {
      if (e.button !== 0 || spaceHeldRef.current) return
      const box = stateRef.current.gizmoBox
      const eng = engineRef.current
      if (!box || !eng || !hostRef.current) return
      e.preventDefault()
      e.stopPropagation()

      activeGizmoCleanupRef.current?.()
      const prevControlsEnabled = eng.controls.enabled
      eng.controls.enabled = false
      const wantAltClone = mode === 'move' && e.altKey && Boolean(stateRef.current.onGizmoAltClone)
      let altCloned = false
      if (gizmoElsRef.current.poly) gizmoElsRef.current.poly.classList.add('is-dragging')

      const rect = hostRef.current.getBoundingClientRect()
      const startClientX = e.clientX
      const startClientY = e.clientY
      const origX = box.x
      const origY = box.y
      const origSx = box.sx
      const origSy = box.sy
      const origRot = box.rot
      const [cx, cy] = gizmoStateRef.current.centerScreen
      const [uxX, uxY] = gizmoStateRef.current.uxScreen
      const [uyX, uyY] = gizmoStateRef.current.uyScreen
      const det2 = uxX * uyY - uxY * uyX
      // Screen-to-editor handedness sign: fixes inverted rotation drag so clockwise drag always rotates clockwise on screen
      const rotHandedness = det2 >= 0 ? 1 : -1
      const startDist = Math.max(12, Math.hypot(e.clientX - rect.left - cx, e.clientY - rect.top - cy))
      const startAngle = Math.atan2(e.clientY - rect.top - cy, e.clientX - rect.left - cx)
      let movedAny = false

      const showHud = (clientX: number, clientY: number, text: string, snapped = false) => {
        const hud = hudRef.current
        if (!hud) return
        hud.style.display = 'block'
        hud.style.left = `${Math.max(10, Math.min(rect.width - 130, clientX - rect.left + 16))}px`
        hud.style.top = `${Math.max(10, Math.min(rect.height - 32, clientY - rect.top - 30))}px`
        hud.textContent = text
        hud.classList.toggle('is-snapped', snapped)
      }
      const hideHud = () => {
        if (hudRef.current) hudRef.current.style.display = 'none'
      }

      const onMove = (ev: PointerEvent) => {
        const dxPx = ev.clientX - startClientX
        const dyPx = ev.clientY - startClientY
        if (wantAltClone && !altCloned) {
          if (Math.hypot(dxPx, dyPx) <= 3) return
          altCloned = true
          stateRef.current.onGizmoAltClone?.()
        }
        movedAny = true
        if (mode === 'move') {
          // O(1) zero-raycast tangent projection (0.001ms vs 50ms full-mesh CPU raycast)
          if (Math.abs(det2) > 1e-4) {
            const dEx = (dxPx * uyY - dyPx * uyX) / det2
            const dEy = (uxX * dyPx - uxY * dxPx) / det2
            let nx = origX + dEx
            let ny = origY + dEy
            let snapped = false
            // Soft centerline magnetic snap at X=0 / Y=0 (hold Alt to bypass)
            if (!ev.altKey) {
              if (Math.abs(nx) < 6) { nx = 0; snapped = true }
              if (Math.abs(ny) < 6) { ny = 0; snapped = true }
            }
            const rx = Number(nx.toFixed(1))
            const ry = Number(ny.toFixed(1))
            stateRef.current.onGizmoPatch?.({ x: rx, y: ry })
            showHud(
              ev.clientX,
              ev.clientY,
              `X ${rx.toFixed(1)} · Y ${ry.toFixed(1)}${snapped ? ' · 中线' : ''}`,
              snapped,
            )
          }
        } else if (mode === 'scale' || mode === 'scaleX' || mode === 'scaleY') {
          const curDist = Math.max(4, Math.hypot(ev.clientX - rect.left - cx, ev.clientY - rect.top - cy))
          const ratio = Math.max(0.05, Math.min(20, curDist / startDist))
          const clampScale = (v: number) => {
            const sgn = v < 0 ? -1 : 1
            return Number((sgn * Math.max(0.04, Math.min(25, Math.abs(v) * ratio))).toFixed(3))
          }
          if (mode === 'scale') {
            const sx = clampScale(origSx)
            const sy = clampScale(origSy)
            stateRef.current.onGizmoPatch?.({ sx, sy })
            showHud(ev.clientX, ev.clientY, `${Math.abs(sx).toFixed(2)}× · ${Math.abs(sy).toFixed(2)}×`)
          } else if (mode === 'scaleX') {
            const sx = clampScale(origSx)
            stateRef.current.onGizmoPatch?.({ sx })
            showHud(ev.clientX, ev.clientY, `宽 ${Math.abs(sx).toFixed(2)}×`)
          } else {
            const sy = clampScale(origSy)
            stateRef.current.onGizmoPatch?.({ sy })
            showHud(ev.clientX, ev.clientY, `高 ${Math.abs(sy).toFixed(2)}×`)
          }
        } else if (mode === 'rotate') {
          const curAngle = Math.atan2(ev.clientY - rect.top - cy, ev.clientX - rect.left - cx)
          let deltaDeg = (((curAngle - startAngle) * 180) / Math.PI) * rotHandedness
          let nextRot = origRot + deltaDeg
          const snapped = ev.shiftKey
          if (snapped) nextRot = Math.round(nextRot / 15) * 15
          nextRot = ((((nextRot + 180) % 360) + 360) % 360) - 180
          const rRot = Number(nextRot.toFixed(1))
          stateRef.current.onGizmoPatch?.({ rot: rRot })
          showHud(ev.clientX, ev.clientY, `${rRot.toFixed(1)}°${snapped ? ' · 15°' : ''}`, snapped)
        }
      }

      let cleaned = false
      const cleanup = (commit: boolean) => {
        if (cleaned) return
        cleaned = true
        if (activeGizmoCleanupRef.current === forceCleanup) {
          activeGizmoCleanupRef.current = null
        }
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', onUp)
        window.removeEventListener('pointercancel', onUp)
        eng.controls.enabled = prevControlsEnabled
        if (gizmoElsRef.current.poly) gizmoElsRef.current.poly.classList.remove('is-dragging')
        hideHud()
        if (commit && movedAny) stateRef.current.onGizmoCommit?.()
      }
      const onUp = () => cleanup(true)
      const forceCleanup = () => cleanup(false)
      activeGizmoCleanupRef.current = forceCleanup

      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onUp)
      window.addEventListener('pointercancel', onUp)
    }

    return (
      <div
        ref={hostRef}
        className={`fl-livery3d-stage is-${theme}`}
        data-active-section={activeSection}
      >
        <svg ref={gizmoSvgRef} className="fl-livery3d-gizmo" aria-hidden="true">
          <g ref={(el) => { gizmoElsRef.current.group = el }} style={{ display: 'none' }}>
            <polygon
              ref={(el) => { gizmoElsRef.current.poly = el }}
              className="fl-livery3d-gizmo-box"
              onPointerDown={(e) => startGizmoDrag('move', e)}
            />
            <line ref={(el) => { gizmoElsRef.current.rotStem = el }} className="fl-livery3d-gizmo-stem" />
            <circle
              ref={(el) => { gizmoElsRef.current.rotHandle = el }}
              r="6"
              className="fl-livery3d-gizmo-rot"
              onPointerDown={(e) => startGizmoDrag('rotate', e)}
            />
            {[0, 1, 2, 3].map((i) => (
              <rect
                key={`e${i}`}
                ref={(el) => { gizmoElsRef.current.edges[i] = el }}
                width="9"
                height="9"
                rx="2"
                className="fl-livery3d-gizmo-edge"
                onPointerDown={(e) => startGizmoDrag(i === 0 || i === 2 ? 'scaleY' : 'scaleX', e)}
              />
            ))}
            {[0, 1, 2, 3].map((i) => (
              <circle
                key={`c${i}`}
                ref={(el) => { gizmoElsRef.current.corners[i] = el }}
                r="5.5"
                className="fl-livery3d-gizmo-corner"
                onPointerDown={(e) => startGizmoDrag('scale', e)}
              />
            ))}
          </g>
        </svg>
        <div ref={hudRef} className="fl-livery3d-drag-hud" style={{ display: 'none' }} aria-hidden="true" />
        {loading && (
          <div className="fl-livery3d-stage-overlay" role="status">
            <LatticeLoader label="正在装配展厅 3D 实车…" size={20} showTimer />
          </div>
        )}
        {!loading && errText && (
          <div className="fl-livery3d-stage-overlay is-error" role="alert">
            <span>{errText}</span>
          </div>
        )}
        {!loading && !errText && !layout?.model_url && (
          <div className="fl-livery3d-stage-overlay">
            <span>请先从涂装库打开涂装，或选择一台实车新建整车涂装</span>
          </div>
        )}
      </div>
    )
  },
  ),
)
