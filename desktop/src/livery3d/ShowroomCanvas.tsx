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
  resetContactShadow,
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
  ctrlKey?: boolean
  shiftKey?: boolean
  clientX?: number
  clientY?: number
}

export interface CrossSeamSectionFit {
  section: SectionId
  /** DOMMatrix 6-tuple [a, b, c, d, e, f] mapping canonical decal local (u, v) -> section native (ex, ey) */
  matrix: [number, number, number, number, number, number]
  samples: number
}

export interface CrossSeamProjectRequest {
  section: SectionId
  x: number
  y: number
  sx: number
  sy: number
  rot: number
  skew?: number
  halfW: number
  halfH: number
  worldMatrix?: [number, number, number, number, number, number]
}

export interface GizmoLayerBox {
  x: number
  y: number
  sx: number
  sy: number
  rot: number
  halfW: number
  halfH: number
  multiMoveOnly?: boolean
  multiCount?: number
}

export interface GizmoPatch {
  x?: number
  y?: number
  sx?: number
  sy?: number
  rot?: number
}

export interface KitHotspotItem {
  id: string
  label: string
  valueLabel: string
  modified: boolean
  active: boolean
  /** Normalized offset inside the car's 3D bounding box: [-1..1] along (X=side, Y=height, Z=front/back) */
  anchor: [number, number, number]
  /** Mirror X sign automatically to stay on the camera-facing side of the car */
  sideAware?: boolean
  count: number
  disabled?: boolean
}

export interface ShowroomCanvasHandle {
  focusCamera: (preset: ShowroomCameraPreset, instant?: boolean) => void
  focusSelection: (instant?: boolean) => boolean
  projectDecalAcrossSeams: (req: CrossSeamProjectRequest) => CrossSeamSectionFit[]
  captureThumb: () => string | null
  setLiveGizmoBox: (box: GizmoLayerBox | null) => void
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
  cursorCrosshair?: boolean
  gizmoBox?: GizmoLayerBox | null
  flashSeq?: number
  showUvHeatmap?: boolean
  kitHotspots?: KitHotspotItem[]
  kitLoading?: boolean
  onKitHotspotClick?: (id: string) => void
  onKitHotspotCycle?: (id: string, dir: 1 | -1) => void
  onGizmoPatch?: (patch: GizmoPatch) => void
  onGizmoMultiMoveStart?: () => boolean
  onGizmoMultiMove?: (dx: number, dy: number) => void
  onGizmoCommit?: () => void
  onGizmoAltClone?: () => boolean
  onCameraSectionHint?: (section: SectionId) => void
  onSurfaceClick?: (hit: SurfacePickHit) => void
  onSurfaceBlankClick?: (opts?: { shiftKey?: boolean }) => void
  onSurfaceDoubleClick?: (hit: SurfacePickHit) => void
  onSurfaceContextMenu?: (hit: SurfacePickHit, clientX: number, clientY: number) => void
  onModelLoaded?: (stats: { meshes: number; zones: string[]; hasWheels: boolean }) => void
  onError?: (msg: string) => void
}

const EDIT_MAX_ORBIT = 4.2
const UV_GRID_N = 64
const glbCache = new Map<string, ArrayBuffer>()

type UvTri = {
  u0: number
  v0: number
  u1: number
  v1: number
  u2: number
  v2: number
  minU: number
  maxU: number
  minV: number
  maxV: number
  p0: T.Vector3
  p1: T.Vector3
  p2: T.Vector3
  normal: T.Vector3
  dpdu: T.Vector3
  dpdv: T.Vector3
}

type UvGridPair = [Array<UvTri[] | null>, Array<UvTri[] | null>]

function createEmptyUvGrid(): UvGridPair {
  return [
    new Array(UV_GRID_N * UV_GRID_N).fill(null),
    new Array(UV_GRID_N * UV_GRID_N).fill(null),
  ]
}

function buildUvGrid(decalMeshes: T.Mesh[], carCenter: T.Vector3): UvGridPair {
  const uvGridByPlane = createEmptyUvGrid()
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
      const gx0 = Math.max(0, Math.min(UV_GRID_N - 1, Math.floor(minU * UV_GRID_N)))
      const gx1 = Math.max(0, Math.min(UV_GRID_N - 1, Math.floor(maxU * UV_GRID_N)))
      const gy0 = Math.max(0, Math.min(UV_GRID_N - 1, Math.floor(minV * UV_GRID_N)))
      const gy1 = Math.max(0, Math.min(UV_GRID_N - 1, Math.floor(maxV * UV_GRID_N)))
      const grid = uvGridByPlane[plane]
      for (let gy = gy0; gy <= gy1; gy++) {
        const rowOff = gy * UV_GRID_N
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
  return uvGridByPlane
}

const PBR_TEXTURE_KEYS = [
  'map',
  'normalMap',
  'roughnessMap',
  'metalnessMap',
  'aoMap',
  'emissiveMap',
  'alphaMap',
  'bumpMap',
  'clearcoatMap',
  'clearcoatNormalMap',
  'clearcoatRoughnessMap',
] as const

function disposeModelObject(root: T.Object3D) {
  const disposedTex = new Set<T.Texture>()
  root.traverse((o) => {
    if (o instanceof T.Mesh || o instanceof T.LineSegments || o instanceof T.Line) {
      o.geometry.dispose()
      const mats = Array.isArray(o.material) ? o.material : [o.material]
      for (const m of mats) {
        if (!m) continue
        const rec = m as unknown as Record<string, unknown>
        for (const key of PBR_TEXTURE_KEYS) {
          const tex = rec[key]
          if (tex instanceof T.Texture && !disposedTex.has(tex)) {
            disposedTex.add(tex)
            const data = (tex.source as { data?: { close?: unknown } } | undefined)?.data
            if (data && typeof data.close === 'function') {
              ;(data.close as () => void)()
            }
            tex.dispose()
          }
        }
        m.dispose()
      }
    }
  })
}

function heatRatioToLinearRgba(ratio: number): [number, number, number, number] {
  // Smooth 3-tier mapping: <1.28 translucent teal-green safe -> 1.28..1.85 warm amber -> >1.85 crimson red
  if (ratio <= 1.28) {
    const t = Math.max(0, Math.min(1, (ratio - 1.0) / 0.28))
    return [0.02 + t * 0.04, 0.62 - t * 0.06, 0.34 - t * 0.14, 0.11 + t * 0.14]
  }
  if (ratio <= 1.85) {
    const t = (ratio - 1.28) / (1.85 - 1.28)
    // Teal-green -> Warm Amber (#F59E0B in linear)
    return [
      0.06 + t * (0.92 - 0.06),
      0.56 + t * (0.36 - 0.56),
      0.20 + t * (0.01 - 0.20),
      0.26 + t * 0.30,
    ]
  }
  const t = Math.max(0, Math.min(1, (ratio - 1.85) / 1.15))
  // Warm Amber -> Crimson (#EF233C in linear)
  return [
    0.92 + t * (0.86 - 0.92),
    0.36 + t * (0.025 - 0.36),
    0.01 + t * (0.045 - 0.01),
    0.58 + t * 0.24,
  ]
}

interface UvOverlayBuildResult {
  group: T.Group
  seamMaterial: T.LineBasicMaterial | null
}

function buildUvHeatmapOverlay(
  entries: ShowroomMaterialEntry[],
  carCenter: T.Vector3,
  theme: StudioTheme,
): UvOverlayBuildResult | null {
  type TriSample = {
    meshIdx: number
    plane: 0 | 1
    i0: number
    i1: number
    i2: number
    p0: [number, number, number]
    p1: [number, number, number]
    p2: [number, number, number]
    nx: number
    ny: number
    nz: number
    area3D: number
    stretch: number
  }

  type EdgeRec = {
    uA: number
    vA: number
    uB: number
    vB: number
    plane: 0 | 1
    pA: [number, number, number]
    pB: [number, number, number]
    nx: number
    ny: number
    nz: number
    count: number
    isSeam: boolean
  }

  const targetMeshes: T.Mesh[] = []
  const seenMesh = new Set<T.Mesh>()
  for (const entry of entries) {
    const mesh = entry.mesh
    if (seenMesh.has(mesh)) continue
    if (entry.decalPlane !== null || entry.role === 'carpaint' || Boolean(mesh.userData?.isCarPaint)) {
      const posAttr = mesh.geometry.getAttribute('position')
      const uvAttr = mesh.geometry.getAttribute('flDecalUv') || mesh.geometry.getAttribute('uv')
      if (posAttr && uvAttr) {
        seenMesh.add(mesh)
        targetMeshes.push(mesh)
      }
    }
  }
  if (!targetMeshes.length) return null

  const tris: TriSample[] = []
  const stretchesByPlane: [number[], number[]] = [[], []]
  const vertCounts: number[] = []
  const edgeMap = new Map<string, EdgeRec>()

  const v0 = new T.Vector3()
  const v1 = new T.Vector3()
  const v2 = new T.Vector3()
  const e1 = new T.Vector3()
  const e2 = new T.Vector3()
  const nVec = new T.Vector3()
  const cVec = new T.Vector3()

  const quantKey = (p: [number, number, number]) =>
    `${Math.round(p[0] * 2000)},${Math.round(p[1] * 2000)},${Math.round(p[2] * 2000)}`

  const addEdge = (
    k1: string,
    k2: string,
    p1: [number, number, number],
    p2: [number, number, number],
    u1: number,
    v1c: number,
    u2: number,
    v2c: number,
    nx: number,
    ny: number,
    nz: number,
    plane: 0 | 1,
  ) => {
    if (k1 === k2) return
    const forward = k1 < k2
    const edgeKey = forward ? `${k1}|${k2}` : `${k2}|${k1}`
    const uA = forward ? u1 : u2
    const vA = forward ? v1c : v2c
    const uB = forward ? u2 : u1
    const vB = forward ? v2c : v1c
    const existing = edgeMap.get(edgeKey)
    if (!existing) {
      edgeMap.set(edgeKey, {
        uA,
        vA,
        uB,
        vB,
        plane,
        pA: forward ? p1 : p2,
        pB: forward ? p2 : p1,
        nx,
        ny,
        nz,
        count: 1,
        isSeam: false,
      })
    } else {
      existing.count += 1
      existing.nx += nx
      existing.ny += ny
      existing.nz += nz
      if (!existing.isSeam) {
        const uvDiffA = Math.abs(existing.uA - uA) + Math.abs(existing.vA - vA)
        const uvDiffB = Math.abs(existing.uB - uB) + Math.abs(existing.vB - vB)
        if (existing.plane !== plane || uvDiffA > 0.015 || uvDiffB > 0.015) {
          existing.isSeam = true
        }
      }
    }
  }

  for (let mIdx = 0; mIdx < targetMeshes.length; mIdx++) {
    const mesh = targetMeshes[mIdx]
    const posAttr = mesh.geometry.getAttribute('position')
    const flAttr = mesh.geometry.getAttribute('flDecalUv')
    const uvAttr = flAttr || mesh.geometry.getAttribute('uv')
    const isFlDecal = Boolean(flAttr)
    vertCounts.push(posAttr.count)
    const idxAttr = mesh.geometry.index
    const triCount = idxAttr ? Math.floor(idxAttr.count / 3) : Math.floor(posAttr.count / 3)

    for (let t = 0; t < triCount; t++) {
      const i0 = idxAttr ? idxAttr.getX(t * 3) : t * 3
      const i1 = idxAttr ? idxAttr.getX(t * 3 + 1) : t * 3 + 1
      const i2 = idxAttr ? idxAttr.getX(t * 3 + 2) : t * 3 + 2
      let plane: 0 | 1 = 0
      if (isFlDecal) {
        const z0 = flAttr!.getZ(i0)
        const z1 = flAttr!.getZ(i1)
        const z2 = flAttr!.getZ(i2)
        if (z0 < 0.5 || z1 < 0.5 || z2 < 0.5) continue
        plane = z0 > 1.5 ? 1 : 0
      }

      v0.fromBufferAttribute(posAttr, i0).applyMatrix4(mesh.matrixWorld)
      v1.fromBufferAttribute(posAttr, i1).applyMatrix4(mesh.matrixWorld)
      v2.fromBufferAttribute(posAttr, i2).applyMatrix4(mesh.matrixWorld)
      e1.subVectors(v1, v0)
      e2.subVectors(v2, v0)
      nVec.crossVectors(e1, e2)
      const crossLen = nVec.length()
      const area3D = crossLen * 0.5
      if (!Number.isFinite(area3D) || area3D < 1e-10) continue

      nVec.divideScalar(crossLen)
      cVec.copy(v0).add(v1).add(v2).multiplyScalar(1 / 3).sub(carCenter)
      if (nVec.dot(cVec) < 0) nVec.negate()

      const u0 = uvAttr.getX(i0)
      const v0Uv = uvAttr.getY(i0)
      const u1 = uvAttr.getX(i1)
      const v1Uv = uvAttr.getY(i1)
      const u2 = uvAttr.getX(i2)
      const v2Uv = uvAttr.getY(i2)
      const areaUV = 0.5 * Math.abs((u1 - u0) * (v2Uv - v0Uv) - (u2 - u0) * (v1Uv - v0Uv))
      const stretch = Math.sqrt(area3D / Math.max(areaUV, 1e-8))
      if (!Number.isFinite(stretch)) continue

      const p0: [number, number, number] = [v0.x, v0.y, v0.z]
      const p1: [number, number, number] = [v1.x, v1.y, v1.z]
      const p2: [number, number, number] = [v2.x, v2.y, v2.z]
      tris.push({
        meshIdx: mIdx,
        plane,
        i0,
        i1,
        i2,
        p0,
        p1,
        p2,
        nx: nVec.x,
        ny: nVec.y,
        nz: nVec.z,
        area3D,
        stretch,
      })
      stretchesByPlane[plane].push(stretch)

      const k0 = quantKey(p0)
      const k1 = quantKey(p1)
      const k2 = quantKey(p2)
      addEdge(k0, k1, p0, p1, u0, v0Uv, u1, v1Uv, nVec.x, nVec.y, nVec.z, plane)
      addEdge(k1, k2, p1, p2, u1, v1Uv, u2, v2Uv, nVec.x, nVec.y, nVec.z, plane)
      addEdge(k2, k0, p2, p0, u2, v2Uv, u0, v0Uv, nVec.x, nVec.y, nVec.z, plane)
    }
  }

  if (!tris.length) return null

  const medians: [number, number] = [1, 1]
  for (const plane of [0, 1] as const) {
    const arr = stretchesByPlane[plane]
    if (!arr.length) continue
    arr.sort((a, b) => a - b)
    const mid = arr[Math.floor(arr.length * 0.5)]
    medians[plane] = Number.isFinite(mid) && mid > 1e-6 ? mid : 1
  }

  // Smooth vertex ratios & outward normals per mesh so heatmap blends cleanly across curved panels
  const ratioSums = vertCounts.map((n) => new Float32Array(n))
  const weightSums = vertCounts.map((n) => new Float32Array(n))
  const normSums = vertCounts.map((n) => new Float32Array(n * 3))

  for (let i = 0; i < tris.length; i++) {
    const tr = tris[i]
    const med = medians[tr.plane]
    const ratio = Math.max(tr.stretch / med, med / Math.max(tr.stretch, 1e-8))
    const w = tr.area3D
    const rArr = ratioSums[tr.meshIdx]
    const wArr = weightSums[tr.meshIdx]
    const nArr = normSums[tr.meshIdx]
    const verts = [tr.i0, tr.i1, tr.i2]
    for (let k = 0; k < 3; k++) {
      const vi = verts[k]
      rArr[vi] += ratio * w
      wArr[vi] += w
      nArr[vi * 3] += tr.nx * w
      nArr[vi * 3 + 1] += tr.ny * w
      nArr[vi * 3 + 2] += tr.nz * w
    }
  }

  // 1. UV Distortion Heatmap Mesh (smooth RGBA per-vertex color overlay)
  const heatPos = new Float32Array(tris.length * 9)
  const heatCol = new Float32Array(tris.length * 12)
  const heatLift = 0.0007
  let pOff = 0
  let cOff = 0

  for (let i = 0; i < tris.length; i++) {
    const tr = tris[i]
    const med = medians[tr.plane]
    const fallbackRatio = Math.max(tr.stretch / med, med / Math.max(tr.stretch, 1e-8))
    const rArr = ratioSums[tr.meshIdx]
    const wArr = weightSums[tr.meshIdx]
    const nArr = normSums[tr.meshIdx]
    const vIdx = [tr.i0, tr.i1, tr.i2]
    const pts = [tr.p0, tr.p1, tr.p2]

    for (let k = 0; k < 3; k++) {
      const vi = vIdx[k]
      const pt = pts[k]
      const wSum = wArr[vi]
      const vRatio = wSum > 1e-12 ? rArr[vi] / wSum : fallbackRatio
      let nx = nArr[vi * 3]
      let ny = nArr[vi * 3 + 1]
      let nz = nArr[vi * 3 + 2]
      const nLen = Math.hypot(nx, ny, nz)
      if (nLen > 1e-8) {
        nx /= nLen
        ny /= nLen
        nz /= nLen
      } else {
        nx = tr.nx
        ny = tr.ny
        nz = tr.nz
      }
      heatPos[pOff++] = pt[0] + nx * heatLift
      heatPos[pOff++] = pt[1] + ny * heatLift
      heatPos[pOff++] = pt[2] + nz * heatLift

      const [r, g, b, a] = heatRatioToLinearRgba(vRatio)
      heatCol[cOff++] = r
      heatCol[cOff++] = g
      heatCol[cOff++] = b
      heatCol[cOff++] = a
    }
  }

  const heatGeo = new T.BufferGeometry()
  heatGeo.setAttribute('position', new T.BufferAttribute(heatPos, 3))
  heatGeo.setAttribute('color', new T.BufferAttribute(heatCol, 4))
  const heatMat = new T.MeshBasicMaterial({
    vertexColors: true,
    transparent: true,
    opacity: 0.94,
    depthWrite: false,
    side: T.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -1.5,
    polygonOffsetUnits: -1.5,
  })
  const heatMesh = new T.Mesh(heatGeo, heatMat)
  heatMesh.name = 'fl_uv_heatmap_mesh'
  heatMesh.renderOrder = 10
  heatMesh.frustumCulled = false

  // 2. UV Seam & Boundary Guide Lines (LineSegments)
  let seamEdgeCount = 0
  for (const edge of edgeMap.values()) {
    if (edge.isSeam || edge.count === 1) seamEdgeCount += 1
  }
  const group = new T.Group()
  group.name = 'fl_uv_heatmap_overlay'
  group.add(heatMesh)

  let seamMat: T.LineBasicMaterial | null = null
  if (seamEdgeCount > 0) {
    const seamPos = new Float32Array(seamEdgeCount * 6)
    const seamLift = 0.0022
    let sOff = 0
    for (const edge of edgeMap.values()) {
      if (!edge.isSeam && edge.count !== 1) continue
      const nLen = Math.hypot(edge.nx, edge.ny, edge.nz) || 1
      const ox = (edge.nx / nLen) * seamLift
      const oy = (edge.ny / nLen) * seamLift
      const oz = (edge.nz / nLen) * seamLift
      seamPos[sOff++] = edge.pA[0] + ox
      seamPos[sOff++] = edge.pA[1] + oy
      seamPos[sOff++] = edge.pA[2] + oz
      seamPos[sOff++] = edge.pB[0] + ox
      seamPos[sOff++] = edge.pB[1] + oy
      seamPos[sOff++] = edge.pB[2] + oz
    }

    const seamGeo = new T.BufferGeometry()
    seamGeo.setAttribute('position', new T.BufferAttribute(seamPos, 3))
    seamMat = new T.LineBasicMaterial({
      color: new T.Color(theme === 'light' ? '#0284C7' : '#7CF4FF'),
      transparent: true,
      opacity: theme === 'light' ? 0.85 : 0.78,
      depthWrite: false,
    })
    const seamLines = new T.LineSegments(seamGeo, seamMat)
    seamLines.name = 'fl_uv_seam_lines'
    seamLines.renderOrder = 11
    seamLines.frustumCulled = false
    group.add(seamLines)
  }

  return { group, seamMaterial: seamMat }
}

function solve3x3(m: number[][], rhs: [number, number, number]): [number, number, number] | null {
  const a00 = m[0][0], a01 = m[0][1], a02 = m[0][2]
  const a10 = m[1][0], a11 = m[1][1], a12 = m[1][2]
  const a20 = m[2][0], a21 = m[2][1], a22 = m[2][2]
  const det =
    a00 * (a11 * a22 - a12 * a21) -
    a01 * (a10 * a22 - a12 * a20) +
    a02 * (a10 * a21 - a11 * a20)
  if (!Number.isFinite(det) || Math.abs(det) < 1e-6) return null
  const invDet = 1 / det
  const [b0, b1, b2] = rhs
  const x0 =
    (b0 * (a11 * a22 - a12 * a21) -
      a01 * (b1 * a22 - a12 * b2) +
      a02 * (b1 * a21 - a11 * b2)) *
    invDet
  const x1 =
    (a00 * (b1 * a22 - a12 * b2) -
      b0 * (a10 * a22 - a12 * a20) +
      a02 * (a10 * b2 - b1 * a20)) *
    invDet
  const x2 =
    (a00 * (a11 * b2 - b1 * a21) -
      a01 * (a10 * b2 - b1 * a20) +
      b0 * (a10 * a21 - a11 * a20)) *
    invDet
  if (!Number.isFinite(x0) || !Number.isFinite(x1) || !Number.isFinite(x2)) return null
  return [x0, x1, x2]
}

function fitAffineFromSamples(
  samples: Array<{ u: number; v: number; ex: number; ey: number }>,
): [number, number, number, number, number, number] | null {
  if (samples.length < 3) return null
  let suu = 0, suv = 0, su = 0, svv = 0, sv = 0
  let sux = 0, svx = 0, sx = 0
  let suy = 0, svy = 0, sy = 0
  const n = samples.length
  for (const s of samples) {
    suu += s.u * s.u
    suv += s.u * s.v
    su += s.u
    svv += s.v * s.v
    sv += s.v
    sux += s.u * s.ex
    svx += s.v * s.ex
    sx += s.ex
    suy += s.u * s.ey
    svy += s.v * s.ey
    sy += s.ey
  }
  const ata = [
    [suu, suv, su],
    [suv, svv, sv],
    [su, sv, n],
  ]
  const px = solve3x3(ata, [sux, svx, sx])
  const py = solve3x3(ata, [suy, svy, sy])
  if (!px || !py) return null
  // DOMMatrix [a, b, c, d, e, f]: ex = a*u + c*v + e, ey = b*u + d*v + f
  const [a, c, e] = px
  const [b, d, f] = py
  const s1 = Math.hypot(a, b)
  const s2 = Math.hypot(c, d)
  if (s1 < 0.02 || s1 > 28 || s2 < 0.02 || s2 > 28) return null
  const det2 = Math.abs(a * d - b * c)
  if (!Number.isFinite(det2) || det2 < Math.max(1e-4, 0.08 * s1 * s2)) return null
  return [a, b, c, d, e, f]
}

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
      cursorCrosshair = false,
      gizmoBox = null,
      flashSeq = 0,
      showUvHeatmap = false,
      kitHotspots = [],
      kitLoading: _kitLoading = false,
      onKitHotspotClick,
      onKitHotspotCycle,
      onGizmoPatch,
      onGizmoMultiMoveStart,
      onGizmoMultiMove,
      onGizmoCommit,
      onGizmoAltClone,
      onCameraSectionHint,
      onSurfaceClick,
      onSurfaceBlankClick,
      onSurfaceDoubleClick,
      onSurfaceContextMenu,
      onModelLoaded,
      onError,
    },
    ref,
  ) {
    const hostRef = useRef<HTMLDivElement>(null)
    const gizmoSvgRef = useRef<SVGSVGElement>(null)
    const hudRef = useRef<HTMLDivElement>(null)
    const hotspotElsRef = useRef<Map<string, HTMLDivElement>>(new Map())
    const hotspotWidthCacheRef = useRef<Map<string, number>>(new Map())
    const preservedCamRef = useRef<{
      ordinal: number
      pos: [number, number, number]
      target: [number, number, number]
    } | null>(null)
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
    const lastSurfaceTapRef = useRef<{ time: number; x: number; y: number } | null>(null)
    const lastDblClickAtRef = useRef(0)
    const loadSeqRef = useRef(0)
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
      showUvHeatmap,
      gizmoBox,
      kitHotspots,
      onGizmoPatch,
      onGizmoMultiMoveStart,
      onGizmoMultiMove,
      onGizmoCommit,
      onGizmoAltClone,
      onCameraSectionHint,
      onSurfaceClick,
      onSurfaceBlankClick,
      onSurfaceDoubleClick,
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
      showUvHeatmap,
      gizmoBox,
      kitHotspots,
      onGizmoPatch,
      onGizmoMultiMoveStart,
      onGizmoMultiMove,
      onGizmoCommit,
      onGizmoAltClone,
      onCameraSectionHint,
      onSurfaceClick,
      onSurfaceBlankClick,
      onSurfaceDoubleClick,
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
      modelRoot: T.Object3D | null
      uvOverlayGroup: T.Group | null
      uvSeamMaterial: T.LineBasicMaterial | null
      uvOverlayBuiltForRoot: T.Object3D | null
      entries: ShowroomMaterialEntry[]
      bounds: T.Box3
      center: T.Vector3
      size: T.Vector3
      radius: number
      decalMeshes: T.Mesh[]
      decalMeshSet: Set<T.Mesh>
      uvGridByPlane: UvGridPair
      ambientCancelToken: { cancelled: boolean }
      loadedOrdinal: number | null
      loadedModelUrl: string | null
      loadedModelSha: string | null
      targetCamPos: T.Vector3 | null
      targetLookAt: T.Vector3 | null
      targetAnimStartAt: number
      lastTargetDistSq: number
      targetStallFrames: number
      dirty: boolean
      gizmoDirty: boolean
      contextLost: boolean
      wakeLoop: () => void
      setLoopActive: (on: boolean) => void
      pickSurfaceAt: (clientX: number, clientY: number) => SurfacePickHit | null
      focus: (preset: ShowroomCameraPreset, instant?: boolean) => void
      focusSelection: (instant?: boolean) => boolean
      projectDecalAcrossSeams: (req: CrossSeamProjectRequest) => CrossSeamSectionFit[]
    } | null>(null)

    useImperativeHandle(
      ref,
      () => ({
        focusCamera: (preset, instant = false) => {
          engineRef.current?.focus(preset, instant)
        },
        focusSelection: (instant = false) => {
          return engineRef.current?.focusSelection(instant) ?? false
        },
        projectDecalAcrossSeams: (req) => {
          return engineRef.current?.projectDecalAcrossSeams(req) ?? []
        },
        captureThumb: () => {
          const eng = engineRef.current
          if (!eng || !eng.modelRoot || eng.contextLost || eng.renderer.getContext().isContextLost()) {
            return null
          }
          const curBaker = stateRef.current.baker
          if (curBaker) {
            curBaker.flushDirtyPlaneCanvas(0)
            curBaker.flushDirtyPlaneCanvas(1)
            const dState = curBaker.getDetailUniformState()
            eng.shared.uDetailDecalMap.value = curBaker.detailTexture
            eng.shared.uDetailMaskMap.value = curBaker.detailMaskTexture
            eng.shared.uDetailPlane.value = dState.plane
            eng.shared.uDetailUvBounds.value.set(...dState.uvBounds)
            if (curBaker.consumeDirtySubUploads(0).length > 0) curBaker.paintTexture.needsUpdate = true
            if (curBaker.consumeDirtySubUploads(1).length > 0) curBaker.glassTexture.needsUpdate = true
            if (curBaker.consumeDirtyDetailUploads().length > 0) curBaker.detailTexture.needsUpdate = true
            for (const plane of curBaker.consumeMipmapRestores()) {
              if (plane === 0) curBaker.paintTexture.needsUpdate = true
              else curBaker.glassTexture.needsUpdate = true
            }
            if (curBaker.consumeDetailMipmapRestore()) {
              curBaker.detailTexture.needsUpdate = true
            }
          }
          applyShowroomPaint(eng.entries, eng.shared, stateRef.current.paint)
          const bg = stateRef.current.theme === 'dark' ? '#090B0F' : '#E6EAF1'
          const prevOverlayVis = eng.uvOverlayGroup ? eng.uvOverlayGroup.visible : false
          if (eng.uvOverlayGroup) eng.uvOverlayGroup.visible = false
          // The thumbnail uses a separate lens and resizes the canvas. Restore the live view next frame.
          eng.dirty = true
          eng.wakeLoop()
          const captured = captureShowroomThumb(eng.renderer, eng.stage, eng.bounds, bg, eng.rig, eng.camera)
          if (eng.uvOverlayGroup) eng.uvOverlayGroup.visible = prevOverlayVis
          return captured
        },
        setLiveGizmoBox: (box) => {
          stateRef.current.gizmoBox = box
          if (engineRef.current) {
            engineRef.current.gizmoDirty = true
            engineRef.current.wakeLoop()
          }
        },
        refresh: () => {
          if (engineRef.current) {
            engineRef.current.dirty = true
            engineRef.current.wakeLoop()
          }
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
      eng.wakeLoop()
    }, [paint])

    // Sync studio lighting theme without rebuilding GLB or shaders
    useEffect(() => {
      const eng = engineRef.current
      if (!eng) return
      eng.rig.setTheme(theme)
      eng.rig.updateCamera(eng.camera)
      if (eng.uvSeamMaterial) {
        eng.uvSeamMaterial.color.set(theme === 'light' ? '#0284C7' : '#7CF4FF')
        eng.uvSeamMaterial.opacity = theme === 'light' ? 0.85 : 0.78
      }
      eng.dirty = true
      eng.wakeLoop()
    }, [theme])

    // Lazily build and toggle UV distortion heatmap + UV seam lines (cached per loaded model, zero rebuild on toggle)
    useEffect(() => {
      const eng = engineRef.current
      if (!eng) return
      if (!showUvHeatmap) {
        if (eng.uvOverlayGroup) {
          eng.uvOverlayGroup.visible = false
          eng.dirty = true
          eng.wakeLoop()
        }
        return
      }
      if (!eng.modelRoot) return
      if (eng.uvOverlayGroup && eng.uvOverlayBuiltForRoot === eng.modelRoot) {
        eng.uvOverlayGroup.visible = true
        eng.dirty = true
        eng.wakeLoop()
        return
      }
      if (eng.uvOverlayGroup) {
        eng.stage.remove(eng.uvOverlayGroup)
        disposeModelObject(eng.uvOverlayGroup)
        eng.uvOverlayGroup = null
        eng.uvSeamMaterial = null
        eng.uvOverlayBuiltForRoot = null
      }
      const built = buildUvHeatmapOverlay(eng.entries, eng.center, stateRef.current.theme)
      if (built) {
        eng.uvOverlayGroup = built.group
        eng.uvSeamMaterial = built.seamMaterial
        eng.uvOverlayBuiltForRoot = eng.modelRoot
        eng.stage.add(built.group)
        eng.dirty = true
        eng.wakeLoop()
      }
    }, [showUvHeatmap, engineReadySeq, layout?.model_url, layout?.model_sha256, loading])

    // Hot-switch architectural gallery <-> infinity cove without reloading car or decals
    useEffect(() => {
      const eng = engineRef.current
      if (!eng) return
      eng.rig.setPreset(preset)
      eng.rig.updateCamera(eng.camera)
      eng.dirty = true
      eng.wakeLoop()
    }, [preset])

    // Sync live baker decal textures + active-section super-sharp detail channel
    useEffect(() => {
      const eng = engineRef.current
      if (!eng) return
      if (baker) {
        baker.setMaxAnisotropy(eng.renderer.capabilities.getMaxAnisotropy())
      }
      eng.shared.uPaintDecalMap.value = baker ? baker.paintTexture : null
      eng.shared.uGlassDecalMap.value = baker ? baker.glassTexture : null
      eng.shared.uHasPaintDecal.value = baker ? 1 : 0
      eng.shared.uHasGlassDecal.value = baker ? 1 : 0
      eng.shared.uDetailDecalMap.value = baker ? baker.detailTexture : null
      eng.shared.uDetailMaskMap.value = baker ? baker.detailMaskTexture : null
      if (baker) {
        const dState = baker.getDetailUniformState()
        eng.shared.uDetailPlane.value = dState.plane
        eng.shared.uDetailUvBounds.value.set(...dState.uvBounds)
      } else {
        eng.shared.uDetailPlane.value = 0
      }
      eng.dirty = true
      eng.wakeLoop()
    }, [baker])

    // Pause/resume rAF loop when active toggles (e.g. 2D-only view or switching pages)
    useEffect(() => {
      const eng = engineRef.current
      if (!eng) return
      eng.setLoopActive(active)
      if (active) {
        eng.dirty = true
        eng.gizmoDirty = true
        eng.wakeLoop()
      }
    }, [active, engineReadySeq])

    // Batch-measure kit hotspot widths when hotspot items or visibility change (eliminates per-frame layout thrashing)
    useEffect(() => {
      const cache = hotspotWidthCacheRef.current
      cache.clear()
      if (!kitHotspots.length || loading || errText) return
      for (const item of kitHotspots) {
        const el = hotspotElsRef.current.get(item.id)
        if (el) {
          const w = el.offsetWidth
          if (w > 0) cache.set(item.id, w)
        }
      }
    }, [kitHotspots, loading, errText])

    // Refresh 3D gizmo & kit hotspot overlays whenever selected box, active section, kit hotspots, or load state change
    useEffect(() => {
      if (engineRef.current) {
        engineRef.current.gizmoDirty = true
        engineRef.current.wakeLoop()
      }
    }, [gizmoBox, activeSection, kitHotspots, loading, errText])

    // Selection flash pulse on 3D on-car gizmo (mirrors 2D Editor selection locate flash).
    // Wait two rAFs so updateGizmoOverlay() unhides <g> and projects the new layer vertices first;
    // otherwise Chromium skips CSS animations started while the parent <g> is still display:none.
    useEffect(() => {
      if (!flashSeq) return
      let raf1 = 0
      let raf2 = 0
      let timer = 0
      if (engineRef.current) {
        engineRef.current.gizmoDirty = true
        engineRef.current.wakeLoop()
      }
      raf1 = requestAnimationFrame(() => {
        raf2 = requestAnimationFrame(() => {
          const poly = gizmoElsRef.current.poly
          if (!poly) return
          poly.classList.remove('is-flash')
          void poly.getBoundingClientRect()
          poly.classList.add('is-flash')
          timer = window.setTimeout(() => {
            poly.classList.remove('is-flash')
          }, 680)
        })
      })
      return () => {
        cancelAnimationFrame(raf1)
        cancelAnimationFrame(raf2)
        window.clearTimeout(timer)
      }
    }, [flashSeq])

    // Track Spacebar hold so Space + left-drag always orbits even over a selected decal
    useEffect(() => {
      if (!active) {
        spaceHeldRef.current = false
        if (gizmoSvgRef.current) gizmoSvgRef.current.classList.remove('is-orbit-pass')
        return
      }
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
        spaceHeldRef.current = false
        if (gizmoSvgRef.current) gizmoSvgRef.current.classList.remove('is-orbit-pass')
        window.removeEventListener('keydown', onDown)
        window.removeEventListener('keyup', onUp)
        window.removeEventListener('blur', onBlur)
        activeGizmoCleanupRef.current?.()
      }
    }, [active])

    // Sync active-section boundary highlight mask on 3D car curves
    useEffect(() => {
      const eng = engineRef.current
      if (!eng) return
      if (!highlightSection || !layout) {
        eng.shared.uSectionHighlightAlpha.value = 0
        eng.dirty = true
        eng.wakeLoop()
        return
      }
      const spec = layout.sections.find((s) => s.id === activeSection)
      if (!spec?.mask_url) {
        eng.shared.uSectionHighlightAlpha.value = 0
        eng.dirty = true
        eng.wakeLoop()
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
            engineRef.current.wakeLoop()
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

    // Initialize persistent WebGL showroom host ONCE on mount (survives kit swaps & vehicle changes with zero rebuild)
    useEffect(() => {
      const host = hostRef.current
      if (!host) return

      let alive = true
      let rafId = 0

      const renderer = new T.WebGLRenderer({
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
      const camera = new T.PerspectiveCamera(
        32,
        Math.max(1, host.clientWidth) / Math.max(1, host.clientHeight),
        0.04,
        180,
      )
      const overview = new T.PerspectiveCamera()
      let viewCamera = camera
      const rig = createStudioRig(renderer, stage, stateRef.current.theme, stateRef.current.preset)

      const shared = createSharedDecalUniforms()
      const curBaker = stateRef.current.baker
      if (curBaker) {
        curBaker.setMaxAnisotropy(renderer.capabilities.getMaxAnisotropy())
        shared.uPaintDecalMap.value = curBaker.paintTexture
        shared.uGlassDecalMap.value = curBaker.glassTexture
        shared.uHasPaintDecal.value = 1
        shared.uHasGlassDecal.value = 1
        shared.uDetailDecalMap.value = curBaker.detailTexture
        shared.uDetailMaskMap.value = curBaker.detailMaskTexture
        const dState = curBaker.getDetailUniformState()
        shared.uDetailPlane.value = dState.plane
        shared.uDetailUvBounds.value.set(...dState.uvBounds)
      }

      const defaultBounds = new T.Box3(new T.Vector3(-1, 0, -2.2), new T.Vector3(1, 1.35, 2.2))
      const defaultCenter = defaultBounds.getCenter(new T.Vector3())
      const defaultSize = defaultBounds.getSize(new T.Vector3())
      const defaultRadius = Math.max(defaultSize.length() * 0.5, 1.0)
      rig.fitToVehicle(defaultBounds)

      const controls = new OrbitControls(camera, canvas)
      controls.enableDamping = true
      controls.dampingFactor = 0.09
      controls.minDistance = defaultRadius * 0.62
      controls.maxDistance = defaultRadius * EDIT_MAX_ORBIT
      controls.maxPolarAngle = Math.PI * 0.482
      controls.target.copy(defaultCenter)

      const eng: NonNullable<typeof engineRef.current> = {
        renderer,
        stage,
        camera,
        controls,
        rig,
        shared,
        modelRoot: null,
        uvOverlayGroup: null,
        uvSeamMaterial: null,
        uvOverlayBuiltForRoot: null,
        entries: [],
        bounds: defaultBounds,
        center: defaultCenter,
        size: defaultSize,
        radius: defaultRadius,
        decalMeshes: [],
        decalMeshSet: new Set<T.Mesh>(),
        uvGridByPlane: createEmptyUvGrid(),
        ambientCancelToken: { cancelled: false },
        loadedOrdinal: null,
        loadedModelUrl: null,
        loadedModelSha: null,
        targetCamPos: null,
        targetLookAt: null,
        targetAnimStartAt: 0,
        lastTargetDistSq: Infinity,
        targetStallFrames: 0,
        dirty: true,
        gizmoDirty: true,
        contextLost: false,
        wakeLoop: () => {},
        setLoopActive: () => {},
        pickSurfaceAt: () => null,
        focus: () => {},
        focusSelection: () => false,
        projectDecalAcrossSeams: () => [],
      }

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
        const dist =
          eng.radius * Math.min(EDIT_MAX_ORBIT, distScale / Math.sin(T.MathUtils.degToRad(camera.fov * 0.5)))
        const goalTarget = eng.center.clone()
        if (preset === 'Left' || preset === 'Right' || preset === 'hero' || preset === 'paint_body') {
          goalTarget.y -= eng.size.y * 0.04
        } else if (preset === 'paint_hood') {
          goalTarget.z += eng.size.z * 0.24
          goalTarget.y += eng.size.y * 0.08
        } else if (preset === 'paint_wing') {
          goalTarget.z -= eng.size.z * 0.36
          goalTarget.y += eng.size.y * 0.18
        } else if (preset === 'paint_mirror') {
          goalTarget.x += eng.size.x * 0.36
          goalTarget.z += eng.size.z * 0.08
          goalTarget.y += eng.size.y * 0.14
        } else if (preset === 'paint_wheel') {
          goalTarget.x += eng.size.x * 0.34
          goalTarget.z += eng.size.z * 0.29
          goalTarget.y = eng.bounds.min.y + eng.size.y * 0.24
        } else if (preset === 'paint_window') {
          goalTarget.y += eng.size.y * 0.16
        }
        const goalPos = goalTarget.clone().addScaledVector(dir, dist)
        if (instant) {
          camera.position.copy(goalPos)
          controls.target.copy(goalTarget)
          controls.update()
          eng.targetCamPos = null
          eng.targetLookAt = null
          eng.targetAnimStartAt = 0
          eng.lastTargetDistSq = Infinity
          eng.targetStallFrames = 0
          eng.dirty = true
          eng.wakeLoop()
        } else {
          eng.targetCamPos = goalPos
          eng.targetLookAt = goalTarget
          eng.targetAnimStartAt = performance.now()
          eng.lastTargetDistSq = Infinity
          eng.targetStallFrames = 0
          eng.dirty = true
          eng.wakeLoop()
        }
      }

      const findSurfaceFrame = (
        plane: 0 | 1,
        u: number,
        v: number,
        allowWideFallback = false,
        exactOnly = false,
      ) => {
        const grid = eng.uvGridByPlane[plane]
        const cx = Math.max(0, Math.min(UV_GRID_N - 1, Math.floor(u * UV_GRID_N)))
        const cy = Math.max(0, Math.min(UV_GRID_N - 1, Math.floor(v * UV_GRID_N)))
        let bestNearest: UvTri | null = null
        let bestDistSq = Infinity

        // Fast O(1) lookup in target cell + 3x3 ring
        for (let dy = -1; dy <= 1; dy++) {
          const ny = cy + dy
          if (ny < 0 || ny >= UV_GRID_N) continue
          const rowOff = ny * UV_GRID_N
          for (let dx = -1; dx <= 1; dx++) {
            const nx = cx + dx
            if (nx < 0 || nx >= UV_GRID_N) continue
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
        if (exactOnly) return null
        if (bestNearest && bestDistSq < 0.008) {
          const du = u - bestNearest.u0
          const dv = v - bestNearest.v0
          const pos = bestNearest.p0.clone().addScaledVector(bestNearest.dpdu, du).addScaledVector(bestNearest.dpdv, dv)
          return { pos, normal: bestNearest.normal, dpdu: bestNearest.dpdu, dpdv: bestNearest.dpdv }
        }
        // Wide ring fallback for multi-selection union centers that straddle wheel arches or window cutouts
        if (allowWideFallback) {
          for (let ring = 2; ring <= 8; ring++) {
            for (let dy = -ring; dy <= ring; dy++) {
              const ny = cy + dy
              if (ny < 0 || ny >= UV_GRID_N) continue
              const rowOff = ny * UV_GRID_N
              for (let dx = -ring; dx <= ring; dx++) {
                if (Math.abs(dx) !== ring && Math.abs(dy) !== ring) continue
                const nx = cx + dx
                if (nx < 0 || nx >= UV_GRID_N) continue
                const cell = grid[rowOff + nx]
                if (!cell) continue
                for (let i = 0; i < cell.length; i++) {
                  const tr = cell[i]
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
            if (bestNearest && bestDistSq < 0.04) {
              const du = u - bestNearest.u0
              const dv = v - bestNearest.v0
              const pos = bestNearest.p0.clone().addScaledVector(bestNearest.dpdu, du).addScaledVector(bestNearest.dpdv, dv)
              return { pos, normal: bestNearest.normal, dpdu: bestNearest.dpdu, dpdv: bestNearest.dpdv }
            }
          }
        }
        return null
      }

      const updateGizmoOverlay = () => {
        const els = gizmoElsRef.current
        if (!els.group || !els.poly || !els.rotStem || !els.rotHandle) return
        const box = stateRef.current.gizmoBox
        const curLayout = stateRef.current.layout
        if (!eng.modelRoot || !box || !curLayout) {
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
        const invAw = 1 / Math.max(1, aw)
        const invAh = 1 / Math.max(1, ah)
        const [m0, m1, m2, m3, m4, m5] = spec.editor_to_atlas
        const rad = (box.rot * Math.PI) / 180
        const cosR = Math.cos(rad)
        const sinR = Math.sin(rad)
        const hw = Math.max(8, box.halfW * Math.max(0.06, Math.abs(box.sx)))
        const hh = Math.max(8, box.halfH * Math.max(0.06, Math.abs(box.sy)))

        const editorToUv = (ex: number, ey: number): [number, number] => [
          (m0 * ex + m1 * ey + m2) * invAw,
          (m3 * ex + m4 * ey + m5) * invAh,
        ]
        const frameDerivs = (f: { dpdu: T.Vector3; dpdv: T.Vector3 }) => ({
          dPdEx: f.dpdu.clone().multiplyScalar(m0 * invAw).addScaledVector(f.dpdv, m3 * invAh),
          dPdEy: f.dpdu.clone().multiplyScalar(m1 * invAw).addScaledVector(f.dpdv, m4 * invAh),
        })

        // Sample a 3x3 grid inside the layer bounds (exact hits only) to reject
        // stretched seam/arch triangles that would otherwise fling the gizmo off-car.
        type SurfaceSample = {
          dx: number
          dy: number
          pos: T.Vector3
          normal: T.Vector3
          dPdEx: T.Vector3
          dPdEy: T.Vector3
          lenX: number
          lenY: number
        }
        const samples: SurfaceSample[] = []
        const offsets = [0, -0.42, 0.42]
        for (let oy = 0; oy < offsets.length; oy++) {
          for (let ox = 0; ox < offsets.length; ox++) {
            const lx = offsets[ox] * hw
            const ly = offsets[oy] * hh
            const dx = lx * cosR - ly * sinR
            const dy = lx * sinR + ly * cosR
            const [su, sv] = editorToUv(box.x + dx, box.y + dy)
            if (su < 0 || su > 1 || sv < 0 || sv > 1) continue
            const hit = findSurfaceFrame(spec.plane, su, sv, false, true)
            if (!hit) continue
            const { dPdEx, dPdEy } = frameDerivs(hit)
            const lenX = dPdEx.length()
            const lenY = dPdEy.length()
            if (lenX > 1e-6 && lenY > 1e-6 && Number.isFinite(lenX) && Number.isFinite(lenY)) {
              samples.push({ dx, dy, pos: hit.pos, normal: hit.normal, dPdEx, dPdEy, lenX, lenY })
            }
          }
        }

        const [u, v] = editorToUv(box.x, box.y)
        let originPos: T.Vector3
        let avgNormal: T.Vector3
        let dPdEx: T.Vector3
        let dPdEy: T.Vector3

        if (samples.length > 0) {
          const sortedX = samples.map((s) => s.lenX).sort((a, b) => a - b)
          const sortedY = samples.map((s) => s.lenY).sort((a, b) => a - b)
          const medX = sortedX[Math.floor(sortedX.length / 2)]
          const medY = sortedY[Math.floor(sortedY.length / 2)]
          const kept = samples.filter(
            (s) => s.lenX <= medX * 1.85 && s.lenX >= medX * 0.35 && s.lenY <= medY * 1.85 && s.lenY >= medY * 0.35,
          )
          const pool = kept.length > 0 ? kept : samples
          avgNormal = new T.Vector3()
          dPdEx = new T.Vector3()
          dPdEy = new T.Vector3()
          for (const s of pool) {
            avgNormal.add(s.normal)
            dPdEx.add(s.dPdEx)
            dPdEy.add(s.dPdEy)
          }
          const invN = 1 / pool.length
          dPdEx.multiplyScalar(invN)
          dPdEy.multiplyScalar(invN)
          if (avgNormal.lengthSq() > 1e-8) avgNormal.normalize()
          else avgNormal.copy(pool[0].normal)

          // Prefer an exact center hit if it passed the outlier filter; otherwise reconstruct
          // the center from the clean neighborhood samples so seam/arch gaps never yank the box.
          const centerHit = pool.find((s) => s.dx === 0 && s.dy === 0)
          if (centerHit) {
            originPos = centerHit.pos.clone()
          } else {
            originPos = new T.Vector3()
            for (const s of pool) {
              originPos.add(
                s.pos.clone().addScaledVector(dPdEx, -s.dx).addScaledVector(dPdEy, -s.dy),
              )
            }
            originPos.multiplyScalar(invN)
          }
        } else {
          const frame = findSurfaceFrame(spec.plane, u, v, Boolean(box.multiMoveOnly))
          if (!frame) {
            els.group.style.display = 'none'
            gizmoStateRef.current.visible = false
            return
          }
          const derivs = frameDerivs(frame)
          // Clamp fallback derivatives to a sane physical upper bound (car extent / 240 editor units)
          const maxUnitLen = Math.max(0.015, eng.size.length() / 240)
          if (derivs.dPdEx.length() > maxUnitLen) derivs.dPdEx.setLength(maxUnitLen)
          if (derivs.dPdEy.length() > maxUnitLen) derivs.dPdEy.setLength(maxUnitLen)
          originPos = frame.pos.clone()
          avgNormal = frame.normal.clone()
          dPdEx = derivs.dPdEx
          dPdEy = derivs.dPdEy
        }

        const camToPt = viewCamera.position.clone().sub(originPos).normalize()
        if (avgNormal.dot(camToPt) < -0.08) {
          els.group.style.display = 'none'
          gizmoStateRef.current.visible = false
          return
        }

        // Editor local X/Y axes rotated by box.rot
        const axisX = dPdEx.clone().multiplyScalar(cosR).addScaledVector(dPdEy, sinR)
        const axisY = dPdEx.clone().multiplyScalar(-sinR).addScaledVector(dPdEy, cosR)

        const lift = avgNormal.clone().multiplyScalar(0.012)
        const origin = originPos.add(lift)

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

        const isMulti = Boolean(box.multiMoveOnly)
        els.group.style.display = ''
        els.poly.classList.toggle('is-multi', isMulti)
        els.poly.setAttribute(
          'points',
          `${c0[0].toFixed(1)},${c0[1].toFixed(1)} ${c1[0].toFixed(1)},${c1[1].toFixed(1)} ${c2[0].toFixed(1)},${c2[1].toFixed(1)} ${c3[0].toFixed(1)},${c3[1].toFixed(1)}`,
        )
        const handleDisplay = isMulti ? 'none' : ''
        els.rotStem.style.display = handleDisplay
        els.rotHandle.style.display = handleDisplay
        const corners = [c0, c1, c2, c3]
        for (let i = 0; i < 4; i++) {
          const el = els.corners[i]
          if (el) {
            el.style.display = handleDisplay
            if (!isMulti) {
              el.setAttribute('cx', corners[i][0].toFixed(1))
              el.setAttribute('cy', corners[i][1].toFixed(1))
            }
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
            el.style.display = handleDisplay
            if (!isMulti) {
              el.setAttribute('x', (edges[i][0] - 4.5).toFixed(1))
              el.setAttribute('y', (edges[i][1] - 4.5).toFixed(1))
            }
          }
        }
        if (!isMulti) {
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
        }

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

      // Pointer click -> 3D surface raycast -> native FH6 section (x, y) + local tangent frame
      const raycaster = new T.Raycaster()
      type SurfacePickDetail = {
        section: SectionId
        x: number
        y: number
        point: T.Vector3
        normal: T.Vector3
        dPdEx: T.Vector3
        dPdEy: T.Vector3
      }
      const pickSurfaceDetailAt = (clientX: number, clientY: number): SurfacePickDetail | null => {
        const curLayout = stateRef.current.layout
        if (!curLayout || !eng.modelRoot) return null
        const rect = canvas.getBoundingClientRect()
        if (rect.width <= 0 || rect.height <= 0) return null
        const ndc = new T.Vector2(
          ((clientX - rect.left) / rect.width) * 2 - 1,
          -((clientY - rect.top) / rect.height) * 2 + 1,
        )
        raycaster.setFromCamera(ndc, viewCamera)
        // Always check occlusion against the entire car model (independent of theme/lighting preset)
        // so opaque trim/body never gets pierced onto hidden panels while transparent overlays
        // (rear defrost heater grids, clear light lenses) pass through to the paint/glass beneath.
        const hits = raycaster.intersectObject(eng.modelRoot, true)
        const first = hits.find((h) => !(h.object as T.Object3D).userData?.pickPassThrough)
        if (!first || !first.face) return null
        const mesh = first.object as T.Mesh
        if (!eng.decalMeshSet.has(mesh)) return null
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
        const ua = flAttr.getX(a), vaUv = flAttr.getY(a)
        const ub = flAttr.getX(b), vbUv = flAttr.getY(b)
        const uc = flAttr.getX(c), vcUv = flAttr.getY(c)
        const u = ua * bary.x + ub * bary.y + uc * bary.z
        const v = vaUv * bary.x + vbUv * bary.y + vcUv * bary.z
        const plane = za > 1.5 ? 1 : 0
        const [aw, ah] = curLayout.atlas_size_px
        const ax = u * aw
        const ay = v * ah

        const candidates = curLayout.sections.filter((sec) => {
          if (!sec.available || sec.plane !== plane) return false
          const [l, t, r, bot] = sec.atlas_bounds_inclusive_xyxy
          return ax >= l && ax <= r && ay >= t && ay <= bot
        })
        if (!candidates.length) return null
        const curBaker = stateRef.current.baker
        let matched: (typeof candidates)[number] | null = null
        if (curBaker) {
          let allHadMask = true
          for (const sec of candidates) {
            const inMask = curBaker.isPointInSectionMask(sec.id, ax, ay)
            if (inMask === true) {
              matched = sec
              break
            }
            if (inMask === null) {
              allHadMask = false
            }
          }
          if (!matched) {
            if (allHadMask) return null
            matched = candidates.find((sec) => curBaker.isPointInSectionMask(sec.id, ax, ay) !== false) ?? null
          }
        } else {
          matched = candidates[0]
        }
        if (!matched) return null
        const [m0, m1, m2, m3, m4, m5] = matched.atlas_to_editor
        const ex = m0 * ax + m1 * ay + m2
        const ey = m3 * ax + m4 * ay + m5
        if (!Number.isFinite(ex) || !Number.isFinite(ey)) return null

        const e1 = vb.clone().sub(va)
        const e2 = vc.clone().sub(va)
        const normal = e1.clone().cross(e2).normalize()
        const triCenter = va.clone().add(vb).add(vc).multiplyScalar(1 / 3)
        if (normal.dot(triCenter.sub(eng.center)) < 0) normal.negate()
        const du1 = ub - ua, dv1 = vbUv - vaUv
        const du2 = uc - ua, dv2 = vcUv - vaUv
        const det = du1 * dv2 - du2 * dv1
        const dPdEx = new T.Vector3()
        const dPdEy = new T.Vector3()
        if (Math.abs(det) > 1e-10) {
          const invDet = 1 / det
          const dpdu = e1.clone().multiplyScalar(dv2).addScaledVector(e2, -dv1).multiplyScalar(invDet)
          const dpdv = e2.clone().multiplyScalar(du1).addScaledVector(e1, -du2).multiplyScalar(invDet)
          const [e2a0, e2a1, , e2a3, e2a4] = matched.editor_to_atlas
          dPdEx.copy(dpdu).multiplyScalar(e2a0 / Math.max(1, aw)).addScaledVector(dpdv, e2a3 / Math.max(1, ah))
          dPdEy.copy(dpdu).multiplyScalar(e2a1 / Math.max(1, aw)).addScaledVector(dpdv, e2a4 / Math.max(1, ah))
        }
        return { section: matched.id, x: ex, y: ey, point: first.point.clone(), normal, dPdEx, dPdEy }
      }

      const pickSurfaceAt = (clientX: number, clientY: number): SurfacePickHit | null => {
        const detail = pickSurfaceDetailAt(clientX, clientY)
        return detail ? { section: detail.section, x: detail.x, y: detail.y } : null
      }

      // Experimental Direct 3D Multi-Section Cross-Seam Affine Projection
      const projectDecalAcrossSeams = (req: CrossSeamProjectRequest): CrossSeamSectionFit[] => {
        const curLayout = stateRef.current.layout
        if (!curLayout || !eng.modelRoot) return []
        const spec = curLayout.sections.find((s) => s.id === req.section)
        if (!spec || !spec.available) return []
        let a0: number, b0: number, c0: number, d0: number, reqX: number, reqY: number
        if (req.worldMatrix && req.worldMatrix.length === 6 && req.worldMatrix.every(Number.isFinite)) {
          ;[a0, b0, c0, d0, reqX, reqY] = req.worldMatrix
        } else {
          const rad = (req.rot * Math.PI) / 180
          const cosR = Math.cos(rad)
          const sinR = Math.sin(rad)
          const k = req.skew ?? 0
          a0 = req.sx * cosR
          b0 = req.sx * sinR
          c0 = req.sy * (cosR * k - sinR)
          d0 = req.sy * (sinR * k + cosR)
          reqX = req.x
          reqY = req.y
        }

        const [aw, ah] = curLayout.atlas_size_px
        const [m0, m1, m2, m3, m4, m5] = spec.editor_to_atlas
        const u0 = (m0 * reqX + m1 * reqY + m2) / Math.max(1, aw)
        const v0 = (m3 * reqX + m4 * reqY + m5) / Math.max(1, ah)
        const frame = findSurfaceFrame(spec.plane, u0, v0)
        if (!frame) return []

        const dPdEx = frame.dpdu.clone().multiplyScalar(m0 / Math.max(1, aw)).addScaledVector(frame.dpdv, m3 / Math.max(1, ah))
        const dPdEy = frame.dpdu.clone().multiplyScalar(m1 / Math.max(1, aw)).addScaledVector(frame.dpdv, m4 / Math.max(1, ah))
        // World displacement per +1 canonical decal local (u, v)
        const basisX = dPdEx.clone().multiplyScalar(a0).addScaledVector(dPdEy, b0)
        const basisY = dPdEx.clone().multiplyScalar(c0).addScaledVector(dPdEy, d0)

        const hw = Math.max(16, req.halfW)
        const hh = Math.max(16, req.halfH)
        const maxSpan = Math.max(basisX.length() * hw, basisY.length() * hh)
        const maxReach = Math.max(0.35, maxSpan * 2.8)
        const rect = canvas.getBoundingClientRect()
        if (rect.width <= 0 || rect.height <= 0) return []

        const bySection = new Map<
          SectionId,
          Array<{ u: number; v: number; ex: number; ey: number; detail: SurfacePickDetail }>
        >()
        const steps = [-1.0, -0.6, -0.25, 0, 0.25, 0.6, 1.0]
        for (const su of steps) {
          for (const sv of steps) {
            const u = su * hw
            const v = sv * hh
            const target3d = frame.pos.clone().addScaledVector(basisX, u).addScaledVector(basisY, v)
            const proj = target3d.clone().project(viewCamera)
            if (proj.z < -1 || proj.z > 1) continue
            const clientX = rect.left + (proj.x * 0.5 + 0.5) * rect.width
            const clientY = rect.top + (-proj.y * 0.5 + 0.5) * rect.height
            const hit = pickSurfaceDetailAt(clientX, clientY)
            if (!hit) continue
            if (hit.point.distanceTo(target3d) > maxReach) continue
            const camDir = viewCamera.position.clone().sub(hit.point).normalize()
            if (hit.normal.dot(camDir) < 0.04) continue
            const bucket = bySection.get(hit.section) || []
            bucket.push({ u, v, ex: hit.x, ey: hit.y, detail: hit })
            bySection.set(hit.section, bucket)
          }
        }

        const intersectRayWithPlane = (
          camPos: T.Vector3,
          throughPt: T.Vector3,
          planePt: T.Vector3,
          planeN: T.Vector3,
        ): T.Vector3 | null => {
          const rayDir = throughPt.clone().sub(camPos)
          const len = rayDir.length()
          if (len < 1e-6) return null
          rayDir.divideScalar(len)
          const denom = rayDir.dot(planeN)
          if (Math.abs(denom) < 0.08) return null
          const t = planePt.clone().sub(camPos).dot(planeN) / denom
          if (!Number.isFinite(t) || t <= 0) return null
          return camPos.clone().addScaledVector(rayDir, t)
        }

        const results: CrossSeamSectionFit[] = []
        for (const [sec, list] of bySection.entries()) {
          // Primary section keeps exact source pose
          if (sec === req.section) {
            results.push({ section: sec, matrix: [a0, b0, c0, d0, reqX, reqY], samples: list.length })
            continue
          }
          let mat = fitAffineFromSamples(list)
          if (!mat) {
            // Perspective ray -> target tangent plane intersection fallback for slim seam strips (1-2 hits or collinear border)
            const best = [...list].sort((p, q) => p.u * p.u + p.v * p.v - (q.u * q.u + q.v * q.v))[0]
            const P0 = best.detail.point
            const N = best.detail.normal
            const e1 = best.detail.dPdEx
            const e2 = best.detail.dPdEy
            const du = hw * 0.25
            const dv = hh * 0.25
            const pU = frame.pos.clone().addScaledVector(basisX, best.u + du).addScaledVector(basisY, best.v)
            const pV = frame.pos.clone().addScaledVector(basisX, best.u).addScaledVector(basisY, best.v + dv)
            const hitU = intersectRayWithPlane(viewCamera.position, pU, P0, N)
            const hitV = intersectRayWithPlane(viewCamera.position, pV, P0, N)
            const g00 = e1.dot(e1)
            const g01 = e1.dot(e2)
            const g11 = e2.dot(e2)
            const gDet = g00 * g11 - g01 * g01
            if (hitU && hitV && Math.abs(gDet) > 1e-12 && du > 1e-6 && dv > 1e-6) {
              const invG = 1 / gDet
              const dPu = hitU.sub(P0)
              const dPv = hitV.sub(P0)
              const pu1 = dPu.dot(e1), pu2 = dPu.dot(e2)
              const pv1 = dPv.dot(e1), pv2 = dPv.dot(e2)
              const a = ((g11 * pu1 - g01 * pu2) * invG) / du
              const b = ((-g01 * pu1 + g00 * pu2) * invG) / du
              const c = ((g11 * pv1 - g01 * pv2) * invG) / dv
              const d = ((-g01 * pv1 + g00 * pv2) * invG) / dv
              const e = best.ex - (a * best.u + c * best.v)
              const f = best.ey - (b * best.u + d * best.v)
              const s1 = Math.hypot(a, b)
              const s2 = Math.hypot(c, d)
              const det2 = Math.abs(a * d - b * c)
              if (
                Number.isFinite(e) &&
                Number.isFinite(f) &&
                s1 >= 0.02 &&
                s1 <= 28 &&
                s2 >= 0.02 &&
                s2 <= 28 &&
                Number.isFinite(det2) &&
                det2 >= Math.max(1e-4, 0.08 * s1 * s2)
              ) {
                mat = [a, b, c, d, e, f]
              }
            }
          }
          if (mat) {
            results.push({ section: sec, matrix: mat, samples: list.length })
          }
        }
        return results
      }

      const focusSelection = (instant = false): boolean => {
        const box = stateRef.current.gizmoBox
        const curLayout = stateRef.current.layout
        if (!eng.modelRoot || !box || !curLayout) return false
        const spec = curLayout.sections.find((s) => s.id === stateRef.current.activeSection)
        if (!spec || !spec.available) return false
        const [aw, ah] = curLayout.atlas_size_px
        const [m0, m1, m2, m3, m4, m5] = spec.editor_to_atlas
        const u = (m0 * box.x + m1 * box.y + m2) / Math.max(1, aw)
        const v = (m3 * box.x + m4 * box.y + m5) / Math.max(1, ah)
        const frame = findSurfaceFrame(spec.plane, u, v, Boolean(box.multiMoveOnly))
        if (!frame) return false

        // Clamp goalTarget into the exact tick pan envelope so controls clamping never opposes camera lerp
        const maxPanXZ = eng.radius * STUDIO_MAX_PAN
        const minTargetY = eng.bounds.min.y + 0.08
        const maxTargetY = eng.bounds.max.y + eng.radius * 0.48
        const goalTarget = frame.pos.clone()
        const panDx = goalTarget.x - eng.center.x
        const panDz = goalTarget.z - eng.center.z
        const panDistXZ = Math.hypot(panDx, panDz)
        if (panDistXZ > maxPanXZ) {
          const k = maxPanXZ / panDistXZ
          goalTarget.x = eng.center.x + panDx * k
          goalTarget.z = eng.center.z + panDz * k
        }
        goalTarget.y = Math.max(minTargetY, Math.min(maxTargetY, goalTarget.y))

        const closeDist = Math.max(
          controls.minDistance * 1.08,
          Math.min(eng.radius * 1.18, Math.max(eng.radius * 0.68, 1.35)),
        )
        const outNorm = frame.normal.clone().normalize()
        const minOutY = Math.cos(controls.maxPolarAngle - 0.05)
        if (outNorm.y < minOutY) {
          outNorm.y = minOutY
          outNorm.normalize()
        }
        const goalPos = goalTarget.clone().addScaledVector(outNorm, closeDist)
        if (goalPos.y < eng.bounds.min.y + 0.28) {
          goalPos.y = eng.bounds.min.y + 0.28
          const liftedOff = goalPos.clone().sub(goalTarget)
          if (liftedOff.length() < controls.minDistance * 1.08) {
            liftedOff.normalize().multiplyScalar(closeDist)
            goalPos.copy(goalTarget).add(liftedOff)
            if (goalPos.y < eng.bounds.min.y + 0.28) goalPos.y = eng.bounds.min.y + 0.28
          }
        }
        if (instant) {
          camera.position.copy(goalPos)
          controls.target.copy(goalTarget)
          controls.update()
          eng.targetCamPos = null
          eng.targetLookAt = null
          eng.targetAnimStartAt = 0
          eng.lastTargetDistSq = Infinity
          eng.targetStallFrames = 0
          eng.dirty = true
          eng.wakeLoop()
        } else {
          eng.targetCamPos = goalPos
          eng.targetLookAt = goalTarget
          eng.targetAnimStartAt = performance.now()
          eng.lastTargetDistSq = Infinity
          eng.targetStallFrames = 0
          eng.dirty = true
          eng.wakeLoop()
        }
        return true
      }

      eng.pickSurfaceAt = pickSurfaceAt
      eng.focus = focus
      eng.focusSelection = focusSelection
      eng.projectDecalAcrossSeams = projectDecalAcrossSeams
      engineRef.current = eng
      setEngineReadySeq((n) => n + 1)

      let downPos = { x: 0, y: 0 }
      let rightDownPos = { x: 0, y: 0 }
      const onPointerDown = (e: PointerEvent) => {
        if (e.button === 2) rightDownPos = { x: e.clientX, y: e.clientY }
        else downPos = { x: e.clientX, y: e.clientY }
        eng.targetCamPos = null
        eng.targetLookAt = null
        eng.targetAnimStartAt = 0
        eng.lastTargetDistSq = Infinity
        eng.targetStallFrames = 0
      }
      const onPointerUp = (e: PointerEvent) => {
        if (e.button !== 0) return
        if (Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y) > 5) return
        const hit = pickSurfaceAt(e.clientX, e.clientY)
        if (hit) {
          if (!e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
            lastSurfaceTapRef.current = { time: performance.now(), x: e.clientX, y: e.clientY }
          } else {
            lastSurfaceTapRef.current = null
          }
          stateRef.current.onSurfaceClick?.({
            ...hit,
            ctrlKey: e.ctrlKey || e.metaKey,
            shiftKey: e.shiftKey,
            clientX: e.clientX,
            clientY: e.clientY,
          })
        } else {
          lastSurfaceTapRef.current = null
          stateRef.current.onSurfaceBlankClick?.({ shiftKey: e.shiftKey })
        }
      }
      const onHostDoubleClick = (e: MouseEvent) => {
        if (e.button !== 0 || !stateRef.current.onSurfaceDoubleClick) return
        const target = e.target as Element | null
        if (target?.closest('button,.fl-livery3d-kit-hotspots,.fl-livery3d-stage-overlay')) return
        const now = performance.now()
        if (now - lastDblClickAtRef.current < 140) return
        const hit = pickSurfaceAt(e.clientX, e.clientY)
        if (hit) {
          lastDblClickAtRef.current = now
          lastSurfaceTapRef.current = null
          stateRef.current.onSurfaceDoubleClick({
            ...hit,
            ctrlKey: e.ctrlKey || e.metaKey,
            shiftKey: e.shiftKey,
            clientX: e.clientX,
            clientY: e.clientY,
          })
        }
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

      const onContextLost = (e: Event) => {
        e.preventDefault()
        eng.contextLost = true
        eng.setLoopActive(false)
      }
      const onContextRestored = () => {
        eng.contextLost = false
        eng.rig.onContextRestored()
        for (const entry of eng.entries) {
          if (entry.role === 'badge_textured' && entry.material.map) {
            entry.material.map.needsUpdate = true
          }
        }
        const curBakerNow = stateRef.current.baker
        if (curBakerNow) {
          curBakerNow.flushDirtyPlaneCanvas(0)
          curBakerNow.flushDirtyPlaneCanvas(1)
          curBakerNow.paintTexture.needsUpdate = true
          curBakerNow.glassTexture.needsUpdate = true
          curBakerNow.detailTexture.needsUpdate = true
          curBakerNow.detailMaskTexture.needsUpdate = true
        }
        if (eng.shared.uSectionMaskMap.value) {
          eng.shared.uSectionMaskMap.value.needsUpdate = true
        }
        eng.dirty = true
        eng.wakeLoop()
      }

      canvas.addEventListener('pointerdown', onPointerDown)
      canvas.addEventListener('pointerup', onPointerUp)
      host.addEventListener('dblclick', onHostDoubleClick)
      canvas.addEventListener('contextmenu', onContextMenu)
      canvas.addEventListener('webglcontextlost', onContextLost, false)
      canvas.addEventListener('webglcontextrestored', onContextRestored, false)

      const resize = () => {
        if (host.clientWidth < 2 || host.clientHeight < 2) return
        const w = host.clientWidth
        const h = host.clientHeight
        camera.aspect = w / h
        camera.updateProjectionMatrix()
        renderer.setSize(w, h, false)
        eng.dirty = true
        eng.wakeLoop()
      }
      resize()
      const observer = new ResizeObserver(resize)
      observer.observe(host)

      let isControlsInteracting = false
      const onControlsPointerEnd = () => {
        isControlsInteracting = false
      }
      canvas.addEventListener('pointercancel', onControlsPointerEnd)
      window.addEventListener('blur', onControlsPointerEnd)

      controls.addEventListener('start', () => {
        isControlsInteracting = true
        eng.wakeLoop()
      })

      controls.addEventListener('change', () => {
        eng.dirty = true
        eng.wakeLoop()
      })

      // Notify dominant facing body section when user finishes orbiting (powers 3D <-> 2D split camera sync)
      controls.addEventListener('end', () => {
        isControlsInteracting = false
        eng.wakeLoop()
        const cb = stateRef.current.onCameraSectionHint
        if (!cb) return
        const dir = camera.position.clone().sub(controls.target).normalize()
        const ax = Math.abs(dir.x)
        const ay = Math.abs(dir.y)
        const az = Math.abs(dir.z)
        let nextSec: SectionId
        if (ay > 0.68) nextSec = 'Top'
        else if (ax >= az) nextSec = dir.x >= 0 ? 'Left' : 'Right'
        else nextSec = dir.z >= 0 ? 'Front' : 'Back'
        cb(nextSec)
      })

      const tmpHotspotWorld = new T.Vector3()
      const tmpHotspotHalf = new T.Vector3()
      const updateKitHotspots = () => {
        const list = stateRef.current.kitHotspots
        if (!list || !list.length || !host) return
        if (!eng.modelRoot) {
          for (const item of list) {
            const el = hotspotElsRef.current.get(item.id)
            if (el) {
              el.style.opacity = '0'
              el.style.pointerEvents = 'none'
            }
          }
          return
        }
        const w = host.clientWidth
        const h = host.clientHeight
        if (w <= 0 || h <= 0) return
        // Read any uncached widths in a single read-only pass before mutating styles (0 layout thrashing)
        const widthCache = hotspotWidthCacheRef.current
        for (const item of list) {
          if (!widthCache.has(item.id)) {
            const el = hotspotElsRef.current.get(item.id)
            if (el) {
              const ew = el.offsetWidth
              if (ew > 0) widthCache.set(item.id, ew)
            }
          }
        }
        const c = eng.center
        tmpHotspotHalf.copy(eng.size).multiplyScalar(0.5)
        const camSide = viewCamera.position.x >= c.x ? 1 : -1
        for (const item of list) {
          const el = hotspotElsRef.current.get(item.id)
          if (!el) continue
          const ax = item.sideAware ? Math.abs(item.anchor[0]) * camSide : item.anchor[0]
          tmpHotspotWorld.set(
            c.x + tmpHotspotHalf.x * ax,
            c.y + tmpHotspotHalf.y * item.anchor[1],
            c.z + tmpHotspotHalf.z * item.anchor[2],
          )
          tmpHotspotWorld.project(viewCamera)
          if (tmpHotspotWorld.z < -1 || tmpHotspotWorld.z > 1) {
            el.style.opacity = '0'
            el.style.pointerEvents = 'none'
            continue
          }
          const sx = (tmpHotspotWorld.x * 0.5 + 0.5) * w
          const sy = (-tmpHotspotWorld.y * 0.5 + 0.5) * h
          const cachedW = widthCache.get(item.id) ?? 132
          const halfW = Math.max(66, Math.ceil(cachedW * 0.5) + 8)
          const clampedX = w <= halfW * 2 ? w * 0.5 : Math.max(halfW, Math.min(w - halfW, sx))
          const clampedY = Math.max(58, Math.min(h - 68, sy))
          el.style.opacity = '1'
          el.style.pointerEvents = 'auto'
          el.style.transform = `translate3d(${clampedX.toFixed(1)}px, ${clampedY.toFixed(1)}px, 0) translate(-50%, -50%)`
        }
      }

      let lastTickAt = performance.now()
      const tick = () => {
        rafId = 0
        if (!alive || !stateRef.current.active || document.hidden || eng.contextLost) return
        const now = performance.now()
        const dt = Math.min(0.08, Math.max(0.004, (now - lastTickAt) / 1000))
        lastTickAt = now

        if (eng.targetCamPos && eng.targetLookAt) {
          // Frame-rate-independent spherical orbit around controls.target so Front <-> Back /
          // Left <-> Right sweeps smoothly outside the car body at both 15fps and 144fps!
          const alpha = 1 - Math.exp(-9.5 * dt)
          const curOff = camera.position.clone().sub(controls.target)
          const goalOff = eng.targetCamPos.clone().sub(eng.targetLookAt)
          controls.target.lerp(eng.targetLookAt, alpha)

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
            camera.position.copy(controls.target).add(new T.Vector3().setFromSpherical(curSph))
          } else {
            camera.position.lerp(eng.targetCamPos, alpha)
          }

          if (
            camera.position.distanceToSquared(eng.targetCamPos) < 9e-4 &&
            controls.target.distanceToSquared(eng.targetLookAt) < 9e-4
          ) {
            camera.position.copy(eng.targetCamPos)
            controls.target.copy(eng.targetLookAt)
            eng.targetCamPos = null
            eng.targetLookAt = null
            eng.targetAnimStartAt = 0
            eng.lastTargetDistSq = Infinity
            eng.targetStallFrames = 0
          }
          eng.dirty = true
        }

        const atriumView = stateRef.current.theme === 'light' && stateRef.current.preset === 'area'
        controls.maxDistance = eng.radius * (atriumView ? ATRIUM_MAX_ORBIT : EDIT_MAX_ORBIT)
        const moved = controls.update()

        // Soft anti-clipping clamp: keep right-click pan & camera safely inside the grand gallery envelope
        const maxPanXZ = eng.radius * STUDIO_MAX_PAN
        const minTargetY = eng.bounds.min.y + 0.08
        const maxTargetY = eng.bounds.max.y + eng.radius * 0.48
        const prevTx = controls.target.x
        const prevTy = controls.target.y
        const prevTz = controls.target.z
        const panDx = prevTx - eng.center.x
        const panDz = prevTz - eng.center.z
        const panDistXZ = Math.hypot(panDx, panDz)
        if (panDistXZ > maxPanXZ) {
          const k = maxPanXZ / panDistXZ
          controls.target.x = eng.center.x + panDx * k
          controls.target.z = eng.center.z + panDz * k
        }
        if (controls.target.y < minTargetY) controls.target.y = minTargetY
        if (controls.target.y > maxTargetY) controls.target.y = maxTargetY
        const shiftX = controls.target.x - prevTx
        const shiftY = controls.target.y - prevTy
        const shiftZ = controls.target.z - prevTz
        if (shiftX !== 0 || shiftY !== 0 || shiftZ !== 0) {
          camera.position.x += shiftX
          camera.position.y += shiftY
          camera.position.z += shiftZ
        }
        const minCamY = eng.bounds.min.y + 0.08
        if (camera.position.y < minCamY) camera.position.y = minCamY

        // Anti-livelock completion guard: auto-finish camera lerp after 900ms or if post-clamp distance stops shrinking
        if (eng.targetCamPos && eng.targetLookAt) {
          const postDistSq =
            camera.position.distanceToSquared(eng.targetCamPos) +
            controls.target.distanceToSquared(eng.targetLookAt)
          if (postDistSq < 1.8e-3 || (eng.targetAnimStartAt > 0 && now - eng.targetAnimStartAt >= 900)) {
            eng.targetCamPos = null
            eng.targetLookAt = null
            eng.targetAnimStartAt = 0
            eng.lastTargetDistSq = Infinity
            eng.targetStallFrames = 0
          } else if (postDistSq >= eng.lastTargetDistSq - 1e-6) {
            eng.targetStallFrames += 1
            if (eng.targetStallFrames >= 6) {
              eng.targetCamPos = null
              eng.targetLookAt = null
              eng.targetAnimStartAt = 0
              eng.lastTargetDistSq = Infinity
              eng.targetStallFrames = 0
            }
          } else {
            eng.lastTargetDistSq = postDistSq
            eng.targetStallFrames = 0
          }
        }

        const needSharpRestore = !moved && Math.abs(activeDpr - baseDpr) > 0.01
        if (moved || eng.dirty || needSharpRestore) {
          eng.dirty = false
          // Only the extra zoom-out range frames the skylight. Keep OrbitControls
          // and all editing presets on their original lens, including Top.
          viewCamera = camera
          const distance = camera.position.distanceTo(controls.target)
          if (atriumView && distance > eng.radius * EDIT_MAX_ORBIT) {
            const elevation = (camera.position.y - controls.target.y) / distance
            const pullback = T.MathUtils.smoothstep(distance / eng.radius, EDIT_MAX_ORBIT, ATRIUM_MAX_ORBIT)
            const wide = pullback * (1 - T.MathUtils.smoothstep(elevation, 0.26, 0.46))
            if (wide > 0) {
              overview.copy(camera, false)
              overview.fov = T.MathUtils.lerp(camera.fov, 74, wide)
              overview.updateProjectionMatrix()
              overview.position.y -= distance * 0.12 * wide * T.MathUtils.smoothstep(elevation, 0.055, 0.25)
              overview.lookAt(controls.target)
              overview.rotateX(T.MathUtils.degToRad(17.6) * wide)
              viewCamera = overview
            }
          }
          rig.updateCamera(viewCamera)
          // Fast WebGL2 texSubImage2D partial dirty-section upload during interactive drags (16MB -> ~1.5MB/frame)
          const curBakerTick = stateRef.current.baker
          let hadSubUpload = false
          if (curBakerTick) {
            // Keep active-section detail uniforms in sync whenever quality or active section updates
            const dState = curBakerTick.getDetailUniformState()
            eng.shared.uDetailDecalMap.value = curBakerTick.detailTexture
            eng.shared.uDetailMaskMap.value = curBakerTick.detailMaskTexture
            eng.shared.uDetailPlane.value = dState.plane
            eng.shared.uDetailUvBounds.value.set(...dState.uvBounds)

            const gl = renderer.getContext()
            const uploadPatchList = (
              tex: T.CanvasTexture,
              patches: Array<{ dx: number; dy: number; canvas: HTMLCanvasElement }>,
              plane?: 0 | 1,
            ) => {
              if (!patches.length) return
              hadSubUpload = true
              const texProps = renderer.properties.get(tex) as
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
                if (plane !== undefined) {
                  curBakerTick.flushDirtyPlaneCanvas(plane)
                }
                tex.needsUpdate = true
              }
            }
            for (const plane of [0, 1] as const) {
              const patches = curBakerTick.consumeDirtySubUploads(plane)
              if (patches.length) {
                uploadPatchList(plane === 0 ? curBakerTick.paintTexture : curBakerTick.glassTexture, patches, plane)
              }
            }
            const detailPatches = curBakerTick.consumeDirtyDetailUploads()
            if (detailPatches.length) {
              uploadPatchList(curBakerTick.detailTexture, detailPatches)
            }

            const restoreMip = (tex: T.CanvasTexture) => {
              const texProps = renderer.properties.get(tex) as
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
            const mipRestores = curBakerTick.consumeMipmapRestores()
            for (const plane of mipRestores) {
              restoreMip(plane === 0 ? curBakerTick.paintTexture : curBakerTick.glassTexture)
            }
            if (curBakerTick.consumeDetailMipmapRestore()) {
              restoreMip(curBakerTick.detailTexture)
            }
          }
          const wantDpr = moved || hadSubUpload ? Math.min(baseDpr, 1.2) : baseDpr
          if (Math.abs(wantDpr - activeDpr) > 0.01) {
            activeDpr = wantDpr
            renderer.setPixelRatio(activeDpr)
          }
          renderer.render(stage, viewCamera)
          eng.gizmoDirty = true
        }
        if (eng.gizmoDirty) {
          eng.gizmoDirty = false
          updateGizmoOverlay()
          updateKitHotspots()
        }
        // Demand-driven rAF: only schedule next frame while animating, damping, dragging, dirty, or awaiting sharp DPR restore
        const wantNextFrame = Boolean(
          eng.targetCamPos ||
            moved ||
            eng.dirty ||
            eng.gizmoDirty ||
            isControlsInteracting ||
            Math.abs(activeDpr - baseDpr) > 0.01,
        )
        if (wantNextFrame && alive && stateRef.current.active && !document.hidden && !eng.contextLost && !rafId) {
          rafId = requestAnimationFrame(tick)
        }
      }
      const wakeLoop = () => {
        if (!alive || !stateRef.current.active || document.hidden || eng.contextLost || rafId) return
        lastTickAt = performance.now()
        rafId = requestAnimationFrame(tick)
      }
      const setLoopActive = (on: boolean) => {
        if (!alive) return
        if (on) {
          wakeLoop()
        } else {
          isControlsInteracting = false
          if (rafId) {
            cancelAnimationFrame(rafId)
            rafId = 0
          }
        }
      }
      const onVisibilityChange = () => {
        if (document.hidden) {
          isControlsInteracting = false
          if (rafId) {
            cancelAnimationFrame(rafId)
            rafId = 0
          }
        } else if (alive && stateRef.current.active) {
          eng.dirty = true
          eng.gizmoDirty = true
          wakeLoop()
        }
      }
      document.addEventListener('visibilitychange', onVisibilityChange)
      eng.wakeLoop = wakeLoop
      eng.setLoopActive = setLoopActive
      if (stateRef.current.active) {
        wakeLoop()
      }

      return () => {
        alive = false
        loadSeqRef.current += 1
        eng.ambientCancelToken.cancelled = true
        if (eng.loadedOrdinal !== null) {
          preservedCamRef.current = {
            ordinal: eng.loadedOrdinal,
            pos: [camera.position.x, camera.position.y, camera.position.z],
            target: [controls.target.x, controls.target.y, controls.target.z],
          }
        }
        activeGizmoCleanupRef.current?.()
        document.removeEventListener('visibilitychange', onVisibilityChange)
        canvas.removeEventListener('pointercancel', onControlsPointerEnd)
        window.removeEventListener('blur', onControlsPointerEnd)
        canvas.removeEventListener('pointerdown', onPointerDown)
        canvas.removeEventListener('pointerup', onPointerUp)
        host.removeEventListener('dblclick', onHostDoubleClick)
        canvas.removeEventListener('contextmenu', onContextMenu)
        canvas.removeEventListener('webglcontextlost', onContextLost, false)
        canvas.removeEventListener('webglcontextrestored', onContextRestored, false)
        if (rafId) cancelAnimationFrame(rafId)
        observer.disconnect()
        controls.dispose()
        rig.dispose()
        if (eng.uvOverlayGroup) {
          stage.remove(eng.uvOverlayGroup)
          disposeModelObject(eng.uvOverlayGroup)
          eng.uvOverlayGroup = null
          eng.uvSeamMaterial = null
          eng.uvOverlayBuiltForRoot = null
        }
        if (eng.modelRoot) {
          stage.remove(eng.modelRoot)
          disposeModelObject(eng.modelRoot)
          eng.modelRoot = null
        }
        eng.shared.uSectionMaskMap.value?.dispose()
        eng.shared.uSectionMaskMap.value = null
        renderer.dispose()
        if (renderer.domElement.parentNode === host) {
          host.removeChild(renderer.domElement)
        }
        if (engineRef.current === eng) engineRef.current = null
      }
    }, [])

    // Load or hot-swap vehicle GLB without ever tearing down WebGLRenderer / Scene / StudioRig / OrbitControls
    useEffect(() => {
      const eng = engineRef.current
      if (!eng) return
      const modelUrl = layout?.model_url ?? null
      const modelSha = layout?.model_sha256 ?? null
      const nextOrdinal = layout?.vehicle?.ordinal ?? null
      const seq = ++loadSeqRef.current

      if (!modelUrl) {
        eng.ambientCancelToken.cancelled = true
        if (eng.uvOverlayGroup) {
          eng.stage.remove(eng.uvOverlayGroup)
          disposeModelObject(eng.uvOverlayGroup)
          eng.uvOverlayGroup = null
          eng.uvSeamMaterial = null
          eng.uvOverlayBuiltForRoot = null
        }
        if (eng.modelRoot) {
          eng.stage.remove(eng.modelRoot)
          disposeModelObject(eng.modelRoot)
          eng.modelRoot = null
          eng.entries = []
          eng.decalMeshes = []
          eng.decalMeshSet = new Set()
          eng.uvGridByPlane = createEmptyUvGrid()
          eng.loadedOrdinal = null
          eng.loadedModelUrl = null
          eng.loadedModelSha = null
          resetContactShadow(eng.rig.shadowPlane)
          eng.dirty = true
          eng.gizmoDirty = true
          eng.wakeLoop()
        }
        setLoading(false)
        setErrText('')
        return
      }

      if (
        eng.modelRoot &&
        eng.loadedModelUrl === modelUrl &&
        eng.loadedModelSha === modelSha &&
        eng.loadedOrdinal === nextOrdinal
      ) {
        setLoading(false)
        setErrText('')
        return
      }

      // Same vehicle already mounted -> seamless background exterior kit hot-swap (zero blank screen, zero camera jump)
      const isHotSwap = Boolean(eng.modelRoot) && nextOrdinal !== null && eng.loadedOrdinal === nextOrdinal
      if (!isHotSwap) {
        setLoading(true)
        setErrText('')
      }

      ;(async () => {
        try {
          const buf = await fetchGlbCached(modelUrl, modelSha)
          if (seq !== loadSeqRef.current || engineRef.current !== eng) return
          const gltf = await new GLTFLoader().parseAsync(buf, '')
          if (seq !== loadSeqRef.current || engineRef.current !== eng) {
            disposeModelObject(gltf.scene)
            return
          }

          const nextRoot = gltf.scene
          // Convert Forza's DirectX left-handed car coordinates (+X right, +Z front) to physical right-handed Three.js space
          // so every body panel, wheel, interior, and decal text reads forward left-to-right identically to in-game FH6.
          nextRoot.scale.set(-1, 1, 1)
          nextRoot.updateMatrixWorld(true)
          const nextBounds = new T.Box3().setFromObject(nextRoot)
          if (nextBounds.isEmpty()) {
            disposeModelObject(nextRoot)
            throw new Error('车辆模型不包含有效几何网格')
          }

          const curLayout = stateRef.current.layout ?? layout
          const glbAtlas = gltf.parser.json.extras?.livery_atlas as { width?: number; height?: number } | undefined
          const atlasW = glbAtlas?.width || curLayout?.atlas_size_px[0] || 1
          const atlasH = glbAtlas?.height || curLayout?.atlas_units_per_uv3 || curLayout?.atlas_size_px[1] || 1
          const uvXScale = atlasH / Math.max(1, atlasW)

          const nextEntries: ShowroomMaterialEntry[] = []
          const nextDecalMeshes: T.Mesh[] = []
          const zoneSet = new Set<string>()
          let hasWheels = false

          nextRoot.traverse((obj) => {
            if (!(obj instanceof T.Mesh)) return
            const assoc = gltf.parser.associations.get(obj) as { meshes?: number; primitives?: number } | undefined
            const primExtras =
              assoc?.meshes !== undefined
                ? (gltf.parser.json.meshes?.[assoc.meshes]?.primitives?.[assoc.primitives ?? 0]?.extras as
                    | Record<string, unknown>
                    | undefined)
                : (obj.geometry.userData as Record<string, unknown> | undefined)
            const entry = createShowroomMaterial(obj, primExtras, eng.shared, uvXScale)
            nextEntries.push(entry)
            // Cast grounded single-frame static shadow onto floor without self-shadowing glossy carpaint
            obj.castShadow = entry.role !== 'glass' && entry.role !== 'light_lens' && entry.role !== 'badge_textured'
            obj.receiveShadow = false
            if (entry.role === 'badge_textured' && primExtras?.badge_has_alpha !== false) {
              obj.renderOrder = 2
            }
            if (entry.zone !== 'none') zoneSet.add(entry.zone)
            if (entry.role === 'wheel_rim' || entry.role === 'tire_rubber') hasWheels = true
            if (entry.decalPlane !== null) nextDecalMeshes.push(obj)
          })

          // Ensure current baker decal textures + live paint are attached before swapping into scene
          const curBakerNow = stateRef.current.baker
          if (curBakerNow) {
            curBakerNow.setMaxAnisotropy(eng.renderer.capabilities.getMaxAnisotropy())
            eng.shared.uPaintDecalMap.value = curBakerNow.paintTexture
            eng.shared.uGlassDecalMap.value = curBakerNow.glassTexture
            eng.shared.uHasPaintDecal.value = 1
            eng.shared.uHasGlassDecal.value = 1
            eng.shared.uDetailDecalMap.value = curBakerNow.detailTexture
            eng.shared.uDetailMaskMap.value = curBakerNow.detailMaskTexture
            const dState = curBakerNow.getDetailUniformState()
            eng.shared.uDetailPlane.value = dState.plane
            eng.shared.uDetailUvBounds.value.set(...dState.uvBounds)
          }
          applyShowroomPaint(nextEntries, eng.shared, stateRef.current.paint)

          const nextCenter = nextBounds.getCenter(new T.Vector3())
          const nextSize = nextBounds.getSize(new T.Vector3())
          const nextRadius = Math.max(nextSize.length() * 0.5, 1.0)
          const nextUvGrid = buildUvGrid(nextDecalMeshes, nextCenter)

          // Atomic synchronous swap: zero empty frames, zero WebGL context tear-down
          eng.ambientCancelToken.cancelled = true
          if (eng.uvOverlayGroup) {
            eng.stage.remove(eng.uvOverlayGroup)
            disposeModelObject(eng.uvOverlayGroup)
            eng.uvOverlayGroup = null
            eng.uvSeamMaterial = null
            eng.uvOverlayBuiltForRoot = null
          }
          if (eng.modelRoot) {
            eng.stage.remove(eng.modelRoot)
            disposeModelObject(eng.modelRoot)
          }

          eng.stage.add(nextRoot)
          eng.modelRoot = nextRoot
          eng.bounds = nextBounds
          eng.center.copy(nextCenter)
          eng.size.copy(nextSize)
          eng.radius = nextRadius
          eng.entries = nextEntries
          eng.decalMeshes = nextDecalMeshes
          eng.decalMeshSet = new Set(nextDecalMeshes)
          eng.uvGridByPlane = nextUvGrid
          eng.loadedOrdinal = nextOrdinal
          eng.loadedModelUrl = modelUrl
          eng.loadedModelSha = modelSha
          eng.controls.minDistance = nextRadius * 0.62

          if (stateRef.current.showUvHeatmap) {
            const builtUv = buildUvHeatmapOverlay(nextEntries, nextCenter, stateRef.current.theme)
            if (builtUv) {
              eng.uvOverlayGroup = builtUv.group
              eng.uvSeamMaterial = builtUv.seamMaterial
              eng.uvOverlayBuiltForRoot = nextRoot
              eng.stage.add(builtUv.group)
            }
          }

          if (!isHotSwap) {
            resetContactShadow(eng.rig.shadowPlane)
          }
          eng.rig.fitToVehicle(nextBounds)
          eng.rig.bakeShadow()

          if (isHotSwap) {
            // Preserve exact camera position & controls.target (zero camera jump!)
            eng.rig.updateCamera(eng.camera)
          } else {
            const savedCam = preservedCamRef.current
            if (savedCam && nextOrdinal !== null && savedCam.ordinal === nextOrdinal) {
              eng.camera.position.set(savedCam.pos[0], savedCam.pos[1], savedCam.pos[2])
              eng.controls.target.set(savedCam.target[0], savedCam.target[1], savedCam.target[2])
              eng.controls.update()
            } else {
              preservedCamRef.current = null
              eng.focus('hero', true)
            }
            eng.rig.updateCamera(eng.camera)
          }

          const ambientToken = { cancelled: false }
          eng.ambientCancelToken = ambientToken
          void bakeAmbientAsync(
            nextEntries,
            nextBounds,
            eng.rig.shadowPlane,
            () => !ambientToken.cancelled && engineRef.current === eng,
            () => {
              if (!ambientToken.cancelled && engineRef.current === eng) {
                eng.dirty = true
                eng.wakeLoop()
              }
            },
          )

          eng.dirty = true
          eng.gizmoDirty = true
          eng.wakeLoop()
          setErrText('')
          setLoading(false)
          stateRef.current.onModelLoaded?.({
            meshes: nextEntries.length,
            zones: [...zoneSet],
            hasWheels,
          })
        } catch (err) {
          if (seq !== loadSeqRef.current || engineRef.current !== eng) return
          const msg = err instanceof Error ? err.message : String(err)
          if (!isHotSwap) {
            setErrText(msg)
            setLoading(false)
          }
          stateRef.current.onError?.(msg)
        }
      })()
    }, [layout?.model_url, layout?.model_sha256, layout?.vehicle?.ordinal, engineReadySeq])

    const startGizmoDrag = (mode: 'move' | 'scale' | 'scaleX' | 'scaleY' | 'rotate', e: React.PointerEvent) => {
      if (e.button !== 0 || spaceHeldRef.current) return
      const box = stateRef.current.gizmoBox
      const eng = engineRef.current
      if (!box || !eng || !hostRef.current) return
      if (box.multiMoveOnly && mode !== 'move') return
      e.preventDefault()
      e.stopPropagation()

      activeGizmoCleanupRef.current?.()
      const prevControlsEnabled = eng.controls.enabled
      eng.controls.enabled = false
      const isMulti = Boolean(box.multiMoveOnly)
      const wantAltClone = !isMulti && mode === 'move' && e.altKey && Boolean(stateRef.current.onGizmoAltClone)
      let altCloned = false
      let multiStarted = false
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
      const startRelX = e.clientX - rect.left - cx
      const startRelY = e.clientY - rect.top - cy
      const startDist = Math.max(12, Math.hypot(startRelX, startRelY))
      const startAngle = Math.atan2(startRelY, startRelX)
      const rad0 = (origRot * Math.PI) / 180
      const cosR0 = Math.cos(rad0)
      const sinR0 = Math.sin(rad0)
      const rawAxisXx = uxX * cosR0 + uyX * sinR0
      const rawAxisXy = uxY * cosR0 + uyY * sinR0
      const rawAxisYx = -uxX * sinR0 + uyX * cosR0
      const rawAxisYy = -uxY * sinR0 + uyY * cosR0
      const lenAxisX = Math.hypot(rawAxisXx, rawAxisXy)
      const lenAxisY = Math.hypot(rawAxisYx, rawAxisYy)
      const unitAxisXx = lenAxisX > 1e-4 ? rawAxisXx / lenAxisX : 1
      const unitAxisXy = lenAxisX > 1e-4 ? rawAxisXy / lenAxisX : 0
      const unitAxisYx = lenAxisY > 1e-4 ? rawAxisYx / lenAxisY : 0
      const unitAxisYy = lenAxisY > 1e-4 ? rawAxisYy / lenAxisY : 1
      const startProjXRaw = startRelX * unitAxisXx + startRelY * unitAxisXy
      const startProjYRaw = startRelX * unitAxisYx + startRelY * unitAxisYy
      const startProjXSign = startProjXRaw >= 0 ? 1 : -1
      const startProjYSign = startProjYRaw >= 0 ? 1 : -1
      const startProjX = Math.max(8, Math.abs(startProjXRaw))
      const startProjY = Math.max(8, Math.abs(startProjYRaw))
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
        if (!movedAny && mode === 'move' && Math.hypot(dxPx, dyPx) <= 3) return
        if (wantAltClone && !altCloned) {
          altCloned = true
          if (stateRef.current.onGizmoAltClone?.() === false) {
            cleanup(false)
            return
          }
        }
        if (isMulti && !multiStarted) {
          multiStarted = true
          if (stateRef.current.onGizmoMultiMoveStart?.() === false) {
            cleanup(false)
            return
          }
        }
        movedAny = true
        if (mode === 'move') {
          // O(1) zero-raycast tangent projection (0.001ms vs 50ms full-mesh CPU raycast)
          if (Math.abs(det2) > 1e-4) {
            let dEx = (dxPx * uyY - dyPx * uyX) / det2
            let dEy = (uxX * dyPx - uxY * dxPx) / det2
            let axisLock: '' | 'X' | 'Y' = ''
            if (ev.shiftKey) {
              if (Math.abs(dEx) >= Math.abs(dEy)) {
                dEy = 0
                axisLock = 'X'
              } else {
                dEx = 0
                axisLock = 'Y'
              }
            }
            if (isMulti) {
              const rdx = Number(dEx.toFixed(1))
              const rdy = Number(dEy.toFixed(1))
              stateRef.current.onGizmoMultiMove?.(rdx, rdy)
              const countTag = box.multiCount ? `（${box.multiCount} 项）` : ''
              const snapTag = axisLock ? ` · 锁${axisLock}` : ''
              showHud(
                ev.clientX,
                ev.clientY,
                `ΔX ${rdx >= 0 ? '+' : ''}${rdx.toFixed(1)} · ΔY ${rdy >= 0 ? '+' : ''}${rdy.toFixed(1)}${snapTag}${countTag}`,
                Boolean(axisLock),
              )
              return
            }
            let nx = origX + dEx
            let ny = origY + dEy
            let snapped = Boolean(axisLock)
            // Soft centerline magnetic snap at X=0 / Y=0 (hold Alt to bypass)
            if (!ev.altKey) {
              if (axisLock !== 'Y' && Math.abs(nx) < 6) { nx = 0; snapped = true }
              if (axisLock !== 'X' && Math.abs(ny) < 6) { ny = 0; snapped = true }
            }
            const rx = Number(nx.toFixed(1))
            const ry = Number(ny.toFixed(1))
            stateRef.current.onGizmoPatch?.({ x: rx, y: ry })
            const snapTag = axisLock ? ` · 锁${axisLock}` : snapped ? ' · 中线' : ''
            showHud(
              ev.clientX,
              ev.clientY,
              `X ${rx.toFixed(1)} · Y ${ry.toFixed(1)}${snapTag}`,
              snapped,
            )
          }
        } else if (mode === 'scale' || mode === 'scaleX' || mode === 'scaleY') {
          const curRelX = ev.clientX - rect.left - cx
          const curRelY = ev.clientY - rect.top - cy
          const clampScaleWith = (v: number, r: number) => {
            const sgn = v < 0 ? -1 : 1
            return Number((sgn * Math.max(0.04, Math.min(25, Math.abs(v) * r))).toFixed(3))
          }
          if (mode === 'scale') {
            const curDist = Math.max(4, Math.hypot(curRelX, curRelY))
            const ratio = Math.max(0.05, Math.min(20, curDist / startDist))
            const sx = clampScaleWith(origSx, ratio)
            const sy = clampScaleWith(origSy, ratio)
            stateRef.current.onGizmoPatch?.({ sx, sy })
            showHud(ev.clientX, ev.clientY, `${Math.abs(sx).toFixed(2)}× · ${Math.abs(sy).toFixed(2)}×`)
          } else if (mode === 'scaleX') {
            const curProj = Math.max(4, (curRelX * unitAxisXx + curRelY * unitAxisXy) * startProjXSign)
            const ratio = Math.max(0.05, Math.min(20, curProj / startProjX))
            const sx = clampScaleWith(origSx, ratio)
            stateRef.current.onGizmoPatch?.({ sx })
            showHud(ev.clientX, ev.clientY, `宽 ${Math.abs(sx).toFixed(2)}×`)
          } else {
            const curProj = Math.max(4, (curRelX * unitAxisYx + curRelY * unitAxisYy) * startProjYSign)
            const ratio = Math.max(0.05, Math.min(20, curProj / startProjY))
            const sy = clampScaleWith(origSy, ratio)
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
        window.removeEventListener('pointercancel', onCancel)
        window.removeEventListener('blur', onBlur)
        eng.controls.enabled = prevControlsEnabled
        if (gizmoElsRef.current.poly) gizmoElsRef.current.poly.classList.remove('is-dragging')
        hideHud()
        if (commit && movedAny) stateRef.current.onGizmoCommit?.()
      }
      const onUp = (upEv: PointerEvent) => {
        const wasTap = !movedAny && mode === 'move'
        cleanup(true)
        if (!wasTap) {
          lastSurfaceTapRef.current = null
          return
        }
        const now = performance.now()
        const noMod = !upEv.shiftKey && !upEv.ctrlKey && !upEv.metaKey && !upEv.altKey
        const prevTap = lastSurfaceTapRef.current
        if (
          noMod &&
          prevTap &&
          now - prevTap.time < 380 &&
          Math.hypot(upEv.clientX - prevTap.x, upEv.clientY - prevTap.y) <= 8
        ) {
          lastSurfaceTapRef.current = null
          if (now - lastDblClickAtRef.current >= 140 && stateRef.current.onSurfaceDoubleClick) {
            const hit = eng.pickSurfaceAt(upEv.clientX, upEv.clientY)
            if (hit) {
              lastDblClickAtRef.current = now
              stateRef.current.onSurfaceDoubleClick({
                ...hit,
                ctrlKey: false,
                shiftKey: false,
                clientX: upEv.clientX,
                clientY: upEv.clientY,
              })
              return
            }
          }
        }
        if (noMod) {
          lastSurfaceTapRef.current = { time: now, x: upEv.clientX, y: upEv.clientY }
        } else {
          lastSurfaceTapRef.current = null
        }
        // Forward stationary clicks inside multi-select box or Shift/Ctrl-clicks to surface selection handler
        if (isMulti || upEv.shiftKey || upEv.ctrlKey || upEv.metaKey) {
          const hit = eng.pickSurfaceAt(upEv.clientX, upEv.clientY)
          if (hit) {
            stateRef.current.onSurfaceClick?.({
              ...hit,
              ctrlKey: upEv.ctrlKey || upEv.metaKey,
              shiftKey: upEv.shiftKey,
              clientX: upEv.clientX,
              clientY: upEv.clientY,
            })
          } else {
            stateRef.current.onSurfaceBlankClick?.({ shiftKey: upEv.shiftKey })
          }
        }
      }
      const onCancel = () => cleanup(movedAny)
      const onBlur = () => cleanup(movedAny)
      const forceCleanup = () => cleanup(movedAny)
      activeGizmoCleanupRef.current = forceCleanup

      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onUp)
      window.addEventListener('pointercancel', onCancel)
      window.addEventListener('blur', onBlur)
    }

    return (
      <div
        ref={hostRef}
        className={`fl-livery3d-stage is-${theme}${cursorCrosshair ? ' is-stamp-cursor' : ''}`}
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
        {kitHotspots.length > 0 && !loading && !errText && (
          <div className="fl-livery3d-kit-hotspots" role="group" aria-label="可更换的外观改件部位">
            {kitHotspots.map((spot) => (
              <div
                key={spot.id}
                ref={(el) => {
                  if (el) hotspotElsRef.current.set(spot.id, el)
                  else hotspotElsRef.current.delete(spot.id)
                }}
                className={
                  'fl-kit-pin' +
                  (spot.active ? ' is-active' : '') +
                  (spot.modified ? ' is-modified' : '') +
                  (spot.disabled ? ' is-busy' : '')
                }
                style={{ opacity: 0, pointerEvents: 'none' }}
              >
                <button
                  type="button"
                  className="fl-kit-pin-main"
                  disabled={spot.disabled}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation()
                    if (spot.active) onKitHotspotCycle?.(spot.id, 1)
                    else onKitHotspotClick?.(spot.id)
                  }}
                >
                  <span className="fl-kit-pin-dot" aria-hidden="true" />
                  <span className="fl-kit-pin-label">{spot.label}</span>
                  {spot.modified && <span className="fl-kit-pin-val">{spot.valueLabel}</span>}
                </button>
                {spot.active && spot.count > 1 && (
                  <div className="fl-kit-pin-step" onPointerDown={(e) => e.stopPropagation()}>
                    <button
                      type="button"
                      className="fl-kit-pin-nav"
                      disabled={spot.disabled}
                      aria-label={`上一个${spot.label}`}
                      onClick={(e) => {
                        e.stopPropagation()
                        onKitHotspotCycle?.(spot.id, -1)
                      }}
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
                      className="fl-kit-pin-nav"
                      disabled={spot.disabled}
                      aria-label={`下一个${spot.label}`}
                      onClick={(e) => {
                        e.stopPropagation()
                        onKitHotspotCycle?.(spot.id, 1)
                      }}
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
            ))}
          </div>
        )}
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
