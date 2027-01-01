import { useEffect, useMemo, useRef, useState } from 'react'
import * as T from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { api, bytes } from './api'
import { sideNames, type Data, type Side } from './types'
import { useArtImage } from './artTools'
import { LatticeLoader } from './motion/MicroPrimitives'

const recentBodies = new Map<string, ArrayBuffer>()
const pendingBodies = new Map<string, Promise<ArrayBuffer>>()
function toArrayBuffer(u: Uint8Array): ArrayBuffer {
  return u.byteOffset === 0 && u.byteLength === u.buffer.byteLength
    ? (u.buffer as ArrayBuffer)
    : (u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer)
}

async function loadBody(path: string, signature?: string) {
  if (!signature) return toArrayBuffer(await bytes(path))
  const saved = recentBodies.get(signature)
  if (saved) {
    recentBodies.delete(signature)
    recentBodies.set(signature,saved)
    return saved
  }
  let pending = pendingBodies.get(signature)
  if (!pending) {
    pending = bytes(path).then(async data => {
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data))
      const actual = Array.from(digest, b=>b.toString(16).padStart(2,'0')).join('')
      if (actual !== signature) throw Error('车壳内容与当前车库索引不符')
      const buffer = toArrayBuffer(data)
      recentBodies.set(signature,buffer)
      let size = [...recentBodies.values()].reduce((sum,body) => sum+body.byteLength, 0)
      while (recentBodies.size>3 || size>96*1024*1024) {
        const first = recentBodies.keys().next().value!
        size -= recentBodies.get(first)!.byteLength
        recentBodies.delete(first)
      }
      return buffer
    }).finally(() => pendingBodies.delete(signature))
    pendingBodies.set(signature,pending)
  }
  return pending
}

export { sideNames }
export type Look = 'left' | 'right' | 'front' | 'rear' | 'top_rear' | 'front45'
export type SceneInfo = {
  scene: Data | null
  catalog: Data | null
  error: string
  phase?: string
}
export function useScene(project?: string, face: Side = 'right', vehicleOrdinal?: number, appearance = '', enabled = true): SceneInfo {
  const [indexRevision, refresh] = useState(0)
  useEffect(() => {
    const update = () => refresh(n => n + 1)
    window.addEventListener('formloom:vehicle-index', update)
    return () => window.removeEventListener('formloom:vehicle-index', update)
  }, [])
  const bodyKey = (project || '') + '/' + (vehicleOrdinal ?? '') + '/' + indexRevision + '/' + appearance
  const key = bodyKey + '/' + face
  const [result, setResult] = useState<{ key: string; bodyKey: string; data: SceneInfo }>()
  const latestResultRef = useRef(result)
  latestResultRef.current = result
  const catalogCacheRef = useRef<{ bodyKey: string; modelSha?: string; url: string; catalog: Data | null } | null>(null)
  useEffect(() => {
    if (!project || !enabled) return
    let live = true
    let settled = false
    let progressInFlight = false
    const scenePath = '/projects/' + project + '/vehicle-scene'
    const keepBody =
      latestResultRef.current?.bodyKey === bodyKey &&
      Boolean(latestResultRef.current.data.scene?.model_url)
    const polling = keepBody
      ? 0
      : window.setInterval(() => {
          if (settled || progressInFlight) return
          progressInFlight = true
          void api(scenePath + '/progress')
            .then(status => {
              if (live && !settled) {
                const nextPhase = status?.phase
                setResult(prev =>
                  prev &&
                  prev.key === key &&
                  prev.bodyKey === bodyKey &&
                  !prev.data.scene &&
                  !prev.data.error &&
                  prev.data.phase === nextPhase
                    ? prev
                    : { key, bodyKey, data: { scene: null, catalog: null, error: '', phase: nextPhase } },
                )
              }
            })
            .catch(() => {})
            .finally(() => { progressInFlight = false })
        }, 350)
    ;(async () => {
      const scene = await api(scenePath + '?face=' + face)
      if (!scene?.model_url) {
        settled = true
        if (live) {
          setResult({
            key,
            bodyKey,
            data: {
              scene,
              catalog: null,
              error: scene?.appearance_warnings?.[0] || '当前车辆暂无可用车壳，可继续用二维摆位',
            },
          })
        }
        return
      }
      const catalogUrl: string = scene.hazards?.catalog_url || ''
      const cached = catalogCacheRef.current
      let catalog: Data | null = null
      if (catalogUrl) {
        if (
          cached &&
          cached.bodyKey === bodyKey &&
          cached.modelSha === scene.model_sha256 &&
          cached.url === catalogUrl
        ) {
          catalog = cached.catalog
        } else {
          catalog = await api(catalogUrl)
          if (live) {
            catalogCacheRef.current = {
              bodyKey,
              modelSha: scene.model_sha256,
              url: catalogUrl,
              catalog,
            }
          }
        }
      } else {
        catalogCacheRef.current = null
      }
      settled = true
      if (live) setResult({ key, bodyKey, data: { scene, catalog, error: '' } })
    })().catch((e) => {
      settled = true
      if (live) {
        setResult({
          key,
          bodyKey,
          data: { scene: null, catalog: null, error: String(e) },
        })
      }
    }).finally(() => {
      settled = true
      if (polling) window.clearInterval(polling)
    })
    return () => {
      live = false
      if (polling) window.clearInterval(polling)
    }
  }, [project, face, bodyKey, key, enabled])
  const sameBodyResult =
    project && result?.bodyKey === bodyKey && result.data.scene?.model_url
      ? result.data
      : null
  const transitionedData = useMemo<SceneInfo | null>(() => {
    if (!sameBodyResult?.scene) return null
    const baseScene = sameBodyResult.scene
    const candidates = (baseScene.projection_candidates || {}) as Record<string, Data | undefined>
    const selected = candidates[face]
    const hasSelected = Boolean(selected && Object.keys(selected).length > 0)
    const hasWindowView = Boolean(baseScene.window_preview)
    const exact = hasWindowView && face === 'right'
    const nextSplitScope = hasWindowView
      ? (exact ? 'stock_right_fixed_chart' : hasSelected ? 'automatic_estimate' : null)
      : baseScene.split_scope
    const nextAutoCrop = exact || hasSelected
    const nextGlassSplit = exact || Boolean(selected?.native_glass_sections?.length)
    const nextSplitUrl = nextAutoCrop ? '/projects/' + project + '/vehicle-split' : null
    if (
      baseScene.auto_crop_available === nextAutoCrop &&
      baseScene.glass_split_available === nextGlassSplit &&
      baseScene.split_scope === nextSplitScope &&
      baseScene.split_url === nextSplitUrl
    ) {
      return sameBodyResult
    }
    return {
      ...sameBodyResult,
      scene: {
        ...baseScene,
        auto_crop_available: nextAutoCrop,
        glass_split_available: nextGlassSplit,
        split_scope: nextSplitScope,
        split_url: nextSplitUrl,
      },
    }
  }, [sameBodyResult, face, project])
  if (!project) return { scene: null, catalog: null, error: '请先选择车辆' }
  if (result?.key === key) return result.data
  if (transitionedData) return transitionedData
  return { scene: null, catalog: null, error: '' }
}

type Props = {
  info: SceneInfo
  look: Look
  reset?: number
  hazards?: boolean
  stretch?: boolean
  checker?: boolean
  liveryRegions?: boolean
  glass?: boolean
  adjacentTop?: boolean
  nativeCrop?: boolean
  riskFocus?: RiskFocus | null
  smoothLook?: boolean
  inspectShell?: boolean
  artworkPath?: string
  artworkDraft?: HTMLCanvasElement
  artworkHit?: HTMLCanvasElement
  artworkDraftVersion?: object
  onArtworkDrag?: (dx: number, dy: number) => void
  onArtworkDragEnd?: () => void
  approximateArtwork?: boolean
  overlayPath?: string
  side?: Side
  zoom?: number
  onZoomChange?: (zoom: number) => void
  onPick?: (face: Data | null) => void
  onError?: (message: string) => void
  squareSize?: number
  onSquare?: (result: 'atlas' | 'surface' | 'unavailable' | null) => void
}

export type RiskFocus = {
  kind: 'blocked' | 'stretch' | 'seam' | 'side_top'
  view: Look
  share: number
  chart_axes: [number[], number[]]
  size: [number, number]
  pixels: [number, number][]
  faces: [number, number][]
  depth_axis: number[]
  sections: string[]
  samples: string
}

// Orthographic pixels are spatial samples, not paint to project through the car.
// Keep native section and depth together so filtering never mixes two surfaces.
function riskTexture(card: RiskFocus, regionColor: (name: string) => T.Color) {
  const [w, h] = card.size
  const cells = new Float32Array(w * h * 4)
  const palette = card.sections.map(regionColor)
  const raw = atob(card.samples)
  let offset = 0
  for (const [start, count] of card.pixels) {
    for (let i = start; i < start + count; i++, offset += 3) {
      const z = raw.charCodeAt(offset) + 256 * raw.charCodeAt(offset + 1)
      const group = raw.charCodeAt(offset + 2)
      if (group === 0 || group === 255) {
        // Multiply claimed texels are clear in the GLB. Keep paint and glass separate.
        cells[4 * i] = group === 0 ? -1 : -2
      } else {
        palette[group].toArray(cells, 4 * i)
      }
      cells[4 * i + 3] = z / 16
    }
  }
  const mask = new T.DataTexture(cells, w, h, T.RGBAFormat, T.FloatType)
  mask.minFilter = T.NearestFilter
  mask.magFilter = T.NearestFilter
  mask.needsUpdate = true
  return mask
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

const views: Record<Look, [number, number, number]> = {
  left: [-1, 0.16, 0],
  right: [1, 0.16, 0],
  front45: [0.85, 0.39, 0.9],
  rear: [0, 0.18, -1],
  front: [0, 0.18, 1],
  top_rear: [0, 1, -0.001],
}
type AxisKey = 'x' | 'y' | 'z'
type ProjectionFrame = {
  horizontal: AxisKey
  vertical: AxisKey
  outward: AxisKey
  direction: 1 | -1
  flipU: 1 | -1
  chartWidth: number
  chartHeight: number
}
const COORDINATE_INDEX: Record<AxisKey, 0 | 1 | 2> = { x: 0, y: 1, z: 2 }
function getProjectionFrame(side: Side, size: T.Vector3): ProjectionFrame {
  // The manual placement preview is a 640:350 transparent chart. Keep that aspect in 3D.
  const horizontal: AxisKey = side === 'left' || side === 'right' ? 'z' : 'x'
  const vertical: AxisKey = side === 'top_rear' ? 'z' : 'y'
  const outward: AxisKey = side === 'left' || side === 'right' ? 'x' : side === 'top_rear' ? 'y' : 'z'
  const direction: 1 | -1 = side === 'left' || side === 'rear' ? -1 : 1
  const flipU: 1 | -1 = side === 'right' || side === 'rear' || side === 'top_rear' ? -1 : 1
  const chartWidth = Math.max(size[horizontal], size[vertical] * 640 / 350)
  const chartHeight = chartWidth * 350 / 640
  return { horizontal, vertical, outward, direction, flipU, chartWidth, chartHeight }
}
const fragment = [
  'uniform float showHazard,showStretch,showChecks,showGlass,hasArt;',
  'uniform sampler2D faceArtwork;',
  'uniform float showRegions;',
  'uniform float nativeCrop,showAdjacentTop;',
  'uniform float nativeRiskUv;',
  'uniform float focusRisk,focusStretch;',
  'uniform sampler2D focusMask;',
  'uniform vec4 focusU,focusV,focusDepth;',
  'uniform vec3 focusColor;',
  'varying vec3 focusPoint;',
  'varying float focusFace;',
  'uniform vec3 activeBodyRegion,activeTopRegion,activeGlassRegions[3];',
  'uniform sampler2D liveryAtlas;',
  'uniform vec4 squareBounds;',
  'uniform float squareUsesAtlas;',
  'uniform vec3 squareRegion;',
  'varying vec3 previewUv;',
  'varying vec3 badgeRisk;',
  'varying vec2 badgeUv;',
  'varying float badgeZone;',
  'varying float badgeChecker;',
  'varying float squarePaint;',
  'varying vec3 liveryUv;',
].join('\n')
const mixInk = [
  'vec4 region=vec4(0.);',
  'if((showRegions>.5 || squareUsesAtlas>.5 || nativeCrop>.5 || (nativeRiskUv>.5 && (showChecks>.5 || showStretch>.5))) && liveryUv.z>.5 && all(greaterThanEqual(liveryUv.xy,vec2(0.))) && all(lessThan(liveryUv.xy,vec2(1.))))',
  '  region=texture2D(liveryAtlas,vec2(liveryUv.x,(liveryUv.y+liveryUv.z-1.)*.5));',
  'if(showChecks>0.5 && badgeChecker>0.5 && (nativeRiskUv<.5 || region.a>.5)){',
  '  vec2 checkUV=nativeRiskUv>.5?liveryUv.xy:badgeUv;float tile=mod(floor(checkUV.x*24.)+floor(checkUV.y*13.),2.);diffuseColor.rgb=mix(diffuseColor.rgb,vec3(0.2+tile*0.62),0.68);}',
  'if(showStretch>0.5 && badgeRisk.y>0. && (nativeRiskUv<.5 || (region.a>.5 && liveryUv.z<1.5))) diffuseColor.rgb=mix(diffuseColor.rgb,mix(vec3(.1,.58,.38),vec3(.97,.25,.025),badgeRisk.y),.72);',
  'if(showGlass>0.5 && badgeRisk.z>0.5 && badgeZone>.5 && all(greaterThanEqual(badgeUv,vec2(0.))) && all(lessThanEqual(badgeUv,vec2(1.)))){diffuseColor.rgb=vec3(.17,.66,.98);diffuseColor.a=.84;}',
  'if(showHazard>0.5 && badgeRisk.x>.5){float stripe=step(.50,fract((gl_FragCoord.x+gl_FragCoord.y)*.10));diffuseColor.rgb=mix(diffuseColor.rgb,mix(vec3(.41,.015,.025),vec3(1.,.09,.12),stripe),.78);}',
  'if(hasArt>.5 && badgeZone>.5 && (badgeRisk.z<.5 || showGlass>.5) && all(greaterThanEqual(badgeUv,vec2(0.))) && all(lessThanEqual(badgeUv,vec2(1.)))){vec4 ink=texture2D(faceArtwork,badgeUv);diffuseColor.rgb=mix(diffuseColor.rgb,ink.rgb,ink.a);}',
  'bool autoPaint=previewUv.z>.5 && previewUv.z<1.5 && (nativeCrop<.5 || (region.a>.5 && (distance(region.rgb,activeBodyRegion)<.015 || (showAdjacentTop>.5 && distance(region.rgb,activeTopRegion)<.015))));',
  'bool autoGlass=previewUv.z>1.5 && nativeCrop>.5 && showGlass>.5 && region.a>.5 &&',
  '  (distance(region.rgb,activeGlassRegions[0])<.015 || distance(region.rgb,activeGlassRegions[1])<.015 || distance(region.rgb,activeGlassRegions[2])<.015);',
  'if(hasArt>.5 && (autoPaint || autoGlass) && all(greaterThanEqual(previewUv.xy,vec2(0.))) && all(lessThanEqual(previewUv.xy,vec2(1.)))){vec4 ink=texture2D(faceArtwork,previewUv.xy);diffuseColor.rgb=mix(diffuseColor.rgb,ink.rgb,ink.a);diffuseColor.a=mix(diffuseColor.a,1.,ink.a);}',
  'if(showRegions>.5){diffuseColor.rgb=mix(diffuseColor.rgb,region.rgb,.82*region.a);diffuseColor.a=mix(diffuseColor.a,1.,.56*region.a);}',
  'if(focusRisk>.5 && focusFace>.5 && liveryUv.z>.5){',
  '  vec4 point=vec4(focusPoint,1.);',
  '  ivec2 dims=textureSize(focusMask,0);',
  '  vec2 chart=vec2(dot(focusU,point),dot(focusV,point))*vec2(dims);',
  '  float depth=dot(focusDepth,point)+2048.;',
  // Both UV axes use the native atlas height. Match the CPU's nearest texel centre.
  '  ivec2 plane=textureSize(liveryAtlas,0)/ivec2(1,2);',
  '  ivec2 uv=ivec2(floor(liveryUv.xy*vec2(plane)+.5));',
  '  if(all(greaterThanEqual(uv,ivec2(0))) && all(lessThan(uv,plane))){',
  '    uv.y+=int(liveryUv.z-.5)*plane.y;',
  '    vec4 section=texelFetch(liveryAtlas,uv,0);',
  '    float dist2=3.;',
  // Stretch is a property of the UV Jacobian of the whole triangle. Clipping it
  // to the sparse screen samples creates dotted lines along sloping panels.
  '    if(focusStretch>.5){',
  '      if(section.a>.5 && liveryUv.z<1.5) dist2=0.;',
  '    }else for(int y=-1;y<=1;y++) for(int x=-1;x<=1;x++){',
  '      ivec2 p=ivec2(floor(chart))+ivec2(x,y);',
  '      if(any(lessThan(p,ivec2(0))) || any(greaterThanEqual(p,dims))) continue;',
  '      vec4 hit=texelFetch(focusMask,p,0);',
  '      if(hit.a==0.) continue;',
  '      bool same=hit.r<0. ? (section.a<.5 && abs(hit.r+liveryUv.z)<.1)',
  '                         : (section.a>.5 && distance(section.rgb,hit.rgb)<.015);',
  '      if(!same) continue;',
  '      vec3 delta=vec3(chart-vec2(p)-.5,depth-hit.a);',
  '      dist2=min(dist2,dot(delta,delta));',
  '    }',
  '    float amount=1.-smoothstep(.85,1.5,sqrt(dist2));',
  '    diffuseColor.rgb=mix(diffuseColor.rgb,focusColor,.87*amount);',
  '    diffuseColor.a=mix(diffuseColor.a,.95,amount);',
  '  }',
  '}',
  'bool squareEligible=squareUsesAtlas>.5',
  '  ? liveryUv.z>.5 && liveryUv.z<1.5 && region.a>.5 && distance(region.rgb,squareRegion)<.015',
  '  : squarePaint>.5;',
  'if(squareEligible && squareBounds.z>0. && squareBounds.w>0.){',
  '  vec2 at=((squareUsesAtlas>.5?liveryUv.xy:badgeUv)-squareBounds.xy)/squareBounds.zw;',
  '  float edge=max(abs(at.x),abs(at.y));',
  '  float aa=clamp(fwidth(edge),.001,.10);',
  '  float coverage=1.-smoothstep(1.-aa,1.+aa,edge);',
  '  diffuseColor.rgb=mix(diffuseColor.rgb,mix(vec3(.05,.92,.95),vec3(.005,.05,.07),smoothstep(.86,.96,edge)),coverage*.93);',
  '}',
].join('\n')

export function Scene({
  info,
  look,
  reset = 0,
  hazards = false,
  stretch = false,
  checker = false,
  liveryRegions = false,
  glass = false,
  adjacentTop = false,
  nativeCrop = false,
  riskFocus = null,
  smoothLook = false,
  inspectShell = false,
  artworkPath,
  artworkDraft,
  artworkHit,
  artworkDraftVersion,
  onArtworkDrag,
  onArtworkDragEnd,
  approximateArtwork = false,
  overlayPath,
  side = 'right',
  zoom = 1,
  onZoomChange,
  onPick,
  onError,
  squareSize = 0,
  onSquare,
}: Props) {
  const mount = useRef<HTMLDivElement>(null),
    [error, setError] = useState(''),
    [contextLost, setContextLost] = useState(false),
    [contextNonce, setContextNonce] = useState(0)
  const room = useRef<{
    refresh: () => void
    camera: () => void
    setZoom: () => void
    setSide: () => void
    setOverlay: (path?: string) => void
    texture: (t: T.Texture | null) => void
  } | null>(null)
  const current = useRef({
    look,
    hazards,
    stretch,
    checker,
    liveryRegions,
    glass,
    adjacentTop,
    nativeCrop,
    riskFocus,
    smoothLook,
    zoom,
    side,
    approximateArtwork,
    overlayPath,
    projectionCandidates: info.scene?.projection_candidates,
    onZoomChange,
    onPick,
    onError,
    squareSize,
    onSquare,
    onArtworkDrag,
    onArtworkDragEnd,
    artworkHit,
  })
  current.current = {
    look,
    hazards,
    stretch,
    checker,
    liveryRegions,
    glass,
    adjacentTop,
    nativeCrop,
    riskFocus,
    smoothLook,
    zoom,
    side,
    approximateArtwork,
    overlayPath,
    projectionCandidates: info.scene?.projection_candidates,
    onZoomChange,
    onPick,
    onError,
    squareSize,
    onSquare,
    onArtworkDrag,
    onArtworkDragEnd,
    artworkHit,
  }
  const renderSeq = useRef(0)
  renderSeq.current += 1
  const cameraSetAtRender = useRef(0)
  const image = useArtImage(artworkPath, artworkPath, undefined, true),
    tex = useRef<T.Texture | null>(null),
    draftTexture = useRef<T.CanvasTexture | null>(null)
  useEffect(() => {
    let live = true
    if (!image) {
      if (!draftTexture.current) room.current?.texture(null)
    } else {
      if (!draftTexture.current) room.current?.texture(null)
      new T.TextureLoader().load(
        image,
        (t) => {
          if (!live) {
            t.dispose()
            return
          }
          const old = tex.current
          t.colorSpace = T.SRGBColorSpace
          tex.current = t
          if (!draftTexture.current) room.current?.texture(t)
          old?.dispose()
        },
        undefined,
        () => {
          if (!live) return
          if (!draftTexture.current) room.current?.texture(null)
        },
      )
    }
    return () => {
      live = false
      if (tex.current) {
        const old = tex.current
        tex.current = null
        if (!draftTexture.current) room.current?.texture(null)
        old.dispose()
      }
    }
  }, [image])
  useEffect(() => {
    if (!artworkDraft) return
    const texture = new T.CanvasTexture(artworkDraft)
    texture.colorSpace = T.SRGBColorSpace
    draftTexture.current = texture
    room.current?.texture(texture)
    return () => {
      draftTexture.current = null
      room.current?.texture(tex.current)
      texture.dispose()
    }
  }, [artworkDraft])
  useEffect(() => {
    if (draftTexture.current) {
      draftTexture.current.needsUpdate = true
      room.current?.refresh()
    }
  }, [artworkDraftVersion])
  useEffect(() => {
    room.current?.setSide()
  }, [side, approximateArtwork, info.scene?.projection_candidates])
  useEffect(() => {
    room.current?.setOverlay(overlayPath)
  }, [overlayPath])
  useEffect(() => {
    room.current?.refresh()
  }, [hazards, stretch, checker, liveryRegions, glass, adjacentTop, nativeCrop, riskFocus, squareSize, !!onArtworkDrag])
  useEffect(() => {
    cameraSetAtRender.current = renderSeq.current
    room.current?.camera()
  }, [look, reset])
  useEffect(() => {
    if (cameraSetAtRender.current === renderSeq.current) return
    room.current?.setZoom()
  }, [zoom])
  useEffect(() => {
    const host = mount.current,
      url = info.scene?.model_url
    setError('')
    setContextLost(false)
    if (!host || !url) return
    current.current.onSquare?.(null)
    let live = true
    let cleaned = false
    const cleanups: Array<() => void> = []
    const runCleanup = () => {
      cleaned = true
      while (cleanups.length > 0) {
        const fn = cleanups.pop()
        try {
          fn?.()
        } catch {
          /* Best-effort teardown so partial initialization never leaks WebGL/DOM resources. */
        }
      }
    }
    ;(async () => {
      const loadGlb = async (path: string, signature?: string) =>
        new GLTFLoader().parseAsync(
          await loadBody(path, signature),
          '',
        )
      const release = (object: T.Object3D) => {
        const disposedTex = new Set<T.Texture>()
        object.traverse((o) => {
          if (o instanceof T.Mesh) {
            o.geometry?.dispose()
            for (const m of Array.isArray(o.material)
              ? o.material
              : [o.material]) {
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
      const initialOverlayPath = current.current.overlayPath
      const [gltf, initialOverlay] = await Promise.all([
        loadGlb(url, info.scene?.model_sha256),
        initialOverlayPath ? loadGlb(initialOverlayPath).catch(() => null) : null,
      ])
      const model = gltf.scene
      cleanups.push(() => release(model))
      let unattachedInitialOverlay: T.Object3D | null = initialOverlay?.scene ?? null
      cleanups.push(() => {
        if (unattachedInitialOverlay) {
          release(unattachedInitialOverlay)
          unattachedInitialOverlay = null
        }
      })
      if (!live) {
        runCleanup()
        return
      }
      const atlas = gltf.parser.json.extras?.livery_atlas
      const atlasTexture = atlas?.uri
        ? await new T.TextureLoader().loadAsync(atlas.uri).catch(() => null)
        : null
      if (atlasTexture) {
        cleanups.push(() => atlasTexture.dispose())
        atlasTexture.flipY = false
        atlasTexture.colorSpace = T.SRGBColorSpace
        atlasTexture.minFilter = T.NearestFilter
        atlasTexture.magFilter = T.NearestFilter
        atlasTexture.generateMipmaps = false
      }
      if (!live) {
        runCleanup()
        return
      }
      if (new T.Box3().setFromObject(model).isEmpty()) throw new Error('GLB 没有可显示的网格')
      const renderer = new T.WebGLRenderer({
        antialias: true,
        alpha: true,
        powerPreference: 'low-power',
      })
      cleanups.push(() => {
        renderer.dispose()
        renderer.forceContextLoss()
      })
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75))
      renderer.toneMapping = T.ACESFilmicToneMapping
      renderer.toneMappingExposure = 1.0
      renderer.setClearColor(0, 0)
      const canvas = renderer.domElement
      canvas.setAttribute('aria-label', '真实车辆外壳，可拖动旋转和滚轮缩放')
      canvas.style.display = 'block'
      canvas.style.width = '100%'
      canvas.style.height = '100%'
      let abortMotion = () => {}
      const onContextLost = (e: Event) => {
        e.preventDefault()
        abortMotion()
        if (live) {
          setContextLost(true)
          const msg = '3D 渲染上下文已中断'
          setError(msg)
          current.current.onError?.(msg)
        }
      }
      const onContextRestored = () => {
        if (live) {
          setContextLost(false)
          setError('')
          setContextNonce((n) => n + 1)
        }
      }
      canvas.addEventListener('webglcontextlost', onContextLost)
      canvas.addEventListener('webglcontextrestored', onContextRestored)
      host.appendChild(canvas)
      cleanups.push(() => {
        canvas.removeEventListener('webglcontextlost', onContextLost)
        canvas.removeEventListener('webglcontextrestored', onContextRestored)
        canvas.remove()
      })
      const stage = new T.Scene(),
        camera = new T.PerspectiveCamera(33, 1, 0.01, 100)
      const bounds = new T.Box3().setFromObject(model),
        center = bounds.getCenter(new T.Vector3()),
        size = bounds.getSize(new T.Vector3())
      const controls = new OrbitControls(camera, canvas)
      cleanups.push(() => controls.dispose())
      controls.mouseButtons.RIGHT = T.MOUSE.ROTATE
      controls.target.copy(center)
      controls.enableDamping = false
      controls.minDistance = size.length() * 0.27
      controls.maxDistance = size.length() * 4
      let pendingRender = false
      const render = () => {
        if (!live || cleaned) return
        if (typeof document !== 'undefined' && document.hidden) {
          pendingRender = true
          return
        }
        pendingRender = false
        renderer.render(stage, camera)
      }
      controls.addEventListener('change', render)
      stage.add(new T.HemisphereLight(0xf4f8ff, 0x838692, 1.65))
      const keyLight = new T.DirectionalLight(0xffffff, 2.15)
      keyLight.position.set(-3, 5, 4)
      stage.add(keyLight)
      const rim = new T.DirectionalLight(0xd0dbff, 1.25)
      rim.position.set(3, 2, -3)
      stage.add(rim, model)
      const regionColor = (name?: string) => name && atlas?.regions?.[name]
        ? new T.Color(atlas.regions[name]) : new T.Color(-2, -2, -2)
      const initialRegions = current.current.projectionCandidates?.[current.current.side]
      const catalog = info.catalog,
        faceRows = catalog?.faces || {}
      const stockUv = catalog?.scope === 'installed_stock_material_uv'
      const nativeRisk = stockUv || !!atlasTexture
      const uniforms = {
        showHazard: { value: 0 },
        showStretch: { value: 0 },
        showChecks: { value: 0 },
        showGlass: { value: 0 },
        hasArt: { value: 0 },
        faceArtwork: { value: null as T.Texture | null },
        showRegions: { value: 0 },
        nativeCrop: { value: 0 },
        showAdjacentTop: { value: 0 },
        nativeRiskUv: { value: +nativeRisk },
        focusRisk: { value: 0 },
        focusStretch: { value: 0 },
        focusMask: { value: null as T.DataTexture | null },
        focusU: { value: new T.Vector4() },
        focusV: { value: new T.Vector4() },
        focusDepth: { value: new T.Vector4() },
        focusColor: { value: new T.Color() },
        activeBodyRegion: { value: regionColor(initialRegions?.body) },
        activeTopRegion: { value: regionColor('Top') },
        activeGlassRegions: { value: Array.from({ length: 3 }, (_, i) =>
          regionColor(initialRegions?.native_glass_sections?.[i])) },
        liveryAtlas: { value: atlasTexture },
        squareUsesAtlas: { value: 0 },
        squareRegion: { value: new T.Color() },
      }
      cleanups.push(() => {
        uniforms.focusMask.value?.dispose()
        uniforms.focusMask.value = null
      })
      const materialRanges = new Map<number, Data>((catalog?.ranges || []).map((row: Data) => [row.face_start, row]))
      const uBounds = catalog?.sample_uv_bounds?.native_z_for_u,
        vBounds = catalog?.sample_uv_bounds?.native_y_for_v
      const hasFixedBounds = Boolean(uBounds && vBounds)
      const squareMaterials = new Map<T.Object3D, { value: T.Vector4 }>()
      const bodyMeshes: T.Mesh[] = []
      type BodyMeshMeta = {
        pos: T.BufferAttribute | T.InterleavedBufferAttribute
        normals: T.BufferAttribute | T.InterleavedBufferAttribute
        start: number
        carPaint: boolean
        glassSurface: boolean
        hasStockSourceUv: boolean
        acceptsDecalTri: Uint8Array
        previewAttr: T.BufferAttribute
        badgeUvAttr: T.BufferAttribute
        badgeZoneAttr: T.BufferAttribute
        badgeCheckerAttr: T.BufferAttribute
        squarePaintAttr: T.BufferAttribute
      }
      const meshMetas: BodyMeshMeta[] = []
      let square: { mesh: T.Object3D; center: T.Vector2; units: T.Vector2; region?: T.Color } | null = null
      const pixel = atlasTexture ? document.createElement('canvas') : null
      if (pixel) pixel.width = pixel.height = 1
      const sampler = pixel?.getContext('2d', {willReadFrequently: true})
      const paintSquare = () => {
        const requested = current.current.squareSize
        if (!requested) square = null
        const half = Math.max(size.x, size.z) * requested / 200
        for (const [mesh, bounds] of squareMaterials) {
          if (square && (square.region || !stockUv || square.mesh === mesh))
            bounds.value.set(square.center.x, square.center.y, square.units.x * half, square.units.y * half)
          else bounds.value.set(0, 0, 0, 0)
        }
        uniforms.squareUsesAtlas.value = square?.region ? 1 : 0
        if (square?.region) uniforms.squareRegion.value.copy(square.region)
        canvas.dataset.square = square ? 'placed' : 'empty'
      }
      const focusMeshes: {start: number; flag: T.BufferAttribute}[] = []
      let lastFocus: RiskFocus | null = null
      const update = () => {
        const s = current.current
        uniforms.showHazard.value = +(s.hazards && !s.riskFocus)
        uniforms.showStretch.value = +(s.stretch && !s.riskFocus)
        uniforms.showChecks.value = +(s.checker && !s.riskFocus)
        uniforms.showGlass.value = +s.glass
        uniforms.showAdjacentTop.value = +s.adjacentTop
        uniforms.nativeCrop.value = +(s.nativeCrop && !!atlasTexture)
        uniforms.showRegions.value = +(s.liveryRegions && !!atlasTexture && !s.riskFocus)
        canvas.dataset.liveryRegions = uniforms.showRegions.value ? 'ready' : 'empty'
        if (s.riskFocus !== lastFocus) {
          lastFocus = s.riskFocus
          uniforms.focusMask.value?.dispose()
          uniforms.focusMask.value = null
          uniforms.focusRisk.value = +(!!lastFocus && !!atlasTexture)
          canvas.dataset.riskKind = lastFocus?.kind || ''
          uniforms.focusStretch.value = +(lastFocus?.kind === 'stretch')
          if (lastFocus) {
            if (lastFocus.kind !== 'stretch') uniforms.focusMask.value = riskTexture(lastFocus, regionColor)
            uniforms.focusU.value.fromArray(lastFocus.chart_axes[0])
            uniforms.focusV.value.fromArray(lastFocus.chart_axes[1])
            uniforms.focusDepth.value.fromArray(lastFocus.depth_axis)
            uniforms.focusColor.value.set({blocked:'#ff584f',stretch:'#ffae51',seam:'#d494ff',side_top:'#38bdf8'}[lastFocus.kind])
          }
          for (const {start, flag} of focusMeshes) {
            const values = flag.array as Float32Array
            values.fill(0)
            for (const [at, length] of lastFocus?.faces || []) {
              const left = Math.max(0, (at-start)*3), right = Math.min(values.length, (at+length-start)*3)
              if (left < right) values.fill(1, left, right)
            }
            flag.needsUpdate = true
          }
        }
        paintSquare()
        render()
      }
      const replacedSourceMaterials = new Set<T.Material>()
      cleanups.push(() => {
        for (const srcMat of replacedSourceMaterials) {
          srcMat.dispose()
        }
        replacedSourceMaterials.clear()
      })
      model.traverse((obj) => {
        if (!(obj instanceof T.Mesh) || !obj.geometry?.getAttribute('position')) return
        bodyMeshes.push(obj)
        const squareBounds = { value: new T.Vector4(0, 0, 0, 0) }
        squareMaterials.set(obj, squareBounds)
        const mapping = gltf.parser.associations.get(obj)
        const md =
          mapping?.meshes !== undefined
            ? gltf.parser.json.meshes[mapping.meshes].primitives[0].extras
            : obj.geometry.userData
        const start = Number(md?.face_start ?? -10000000)
        obj.userData.faceStart = start
        const original = obj.geometry
        const geo = original.index ? original.toNonIndexed() : original
        if (original !== geo) {
          obj.geometry = geo
          original.dispose()
        }
        if (!geo.attributes.normal) geo.computeVertexNormals()
        const pos = geo.getAttribute('position'),
          normals = geo.getAttribute('normal'),
          uv = new Float32Array(pos.count * 2),
          zone = new Float32Array(pos.count),
          checkerZone = new Float32Array(pos.count),
          paint = new Float32Array(pos.count),
          risk = new Float32Array(pos.count * 3),
          decal = new Float32Array(pos.count * 3),
          preview = new Float32Array(pos.count * 3)
        const focusFlag = new T.BufferAttribute(new Float32Array(pos.count), 1)
        geo.setAttribute('focusFaceAttr', focusFlag)
        focusMeshes.push({start, flag:focusFlag})
        const sourceUv = geo.getAttribute('uv')
        const decalUv = atlasTexture ? geo.getAttribute('uv1') : undefined
        const a = new T.Vector3(), b = new T.Vector3(), dx = new T.Vector3(), dy = new T.Vector3()
        const material = md?.appearance_material
        // Inspection uses the GLB's verified decal binding. Artwork projection
        // retains the stricter material role used by vehicle_split.
        const surface = (inspectShell ? md?.livery_surface : undefined) ?? material?.role ?? md?.stock_surface
        const sourceMatList = Array.isArray(obj.material) ? obj.material : obj.material ? [obj.material] : []
        const glassSurface = surface === 'glass' || (!material && sourceMatList.some(m => m?.name === 'glass'))
        const carPaint = surface === 'paint' ||
          (!material && String(md?.material?.name || '').toLowerCase().startsWith('carpaint'))
        const hasStockSourceUv = Boolean(stockUv && sourceUv)
        const acceptsDecalTri = new Uint8Array(Math.ceil(pos.count / 3))
        const cloneMat = (sourceMaterial: T.Material) => {
          const cloned = sourceMaterial.clone()
          if (sourceMaterial !== cloned && typeof sourceMaterial.dispose === 'function') {
            replacedSourceMaterials.add(sourceMaterial)
          }
          cloned.side = T.DoubleSide
          cloned.onBeforeCompile = (shader) => {
            Object.assign(shader.uniforms, uniforms, { squareBounds })
            shader.vertexShader =
              'attribute vec3 badgeRiskAttr,liveryUvAttr,previewUvAttr;attribute vec2 badgeUvAttr;attribute float badgeZoneAttr,badgeCheckerAttr,squarePaintAttr,focusFaceAttr;varying vec3 badgeRisk,liveryUv,previewUv,focusPoint;varying vec2 badgeUv;varying float badgeZone,badgeChecker,squarePaint,focusFace;\n' +
              shader.vertexShader.replace(
                '#include <begin_vertex>',
                '#include <begin_vertex>\nbadgeRisk=badgeRiskAttr;badgeUv=badgeUvAttr;badgeZone=badgeZoneAttr;badgeChecker=badgeCheckerAttr;squarePaint=squarePaintAttr;liveryUv=liveryUvAttr;previewUv=previewUvAttr;focusPoint=position;focusFace=focusFaceAttr;',
              )
            shader.fragmentShader =
              fragment +
              '\n' +
              shader.fragmentShader.replace(
                '#include <color_fragment>',
                '#include <color_fragment>\n' + mixInk,
              )
          }
          cloned.needsUpdate = true
          return cloned
        }
        if (Array.isArray(obj.material)) {
          obj.material = obj.material.map(m => (m ? cloneMat(m) : m))
        } else if (obj.material) {
          obj.material = cloneMat(obj.material)
        }
        for (let i = 0, tri = 0; i < pos.count; i += 3, tri++) {
          const row = faceRows[start + tri],
            counts = row?.pixel_counts || {}
          const flagged = md?.preview_blocked ?? (stockUv ? surface === 'glass' || surface === 'non_paint_material' : Object.keys(counts).some(
            (k) => Number(k) >= 3 && Number(counts[k]) > 0,
          ))
          let ratio = Number(row?.uv3_stretch?.anisotropy) || 0
          const decalValid = decalUv && Math.abs(
            (decalUv.getX(i+1) - decalUv.getX(i)) * (decalUv.getY(i+2) - decalUv.getY(i))
            - (decalUv.getX(i+2) - decalUv.getX(i)) * (decalUv.getY(i+1) - decalUv.getY(i)),
          ) > 1e-12
          const acceptsDecal = !material || (material.uv3_valid && decalValid && (carPaint || glassSurface))
          acceptsDecalTri[tri] = acceptsDecal ? 1 : 0
          if (nativeRisk && (decalValid || hasStockSourceUv)) {
            const metricUv = decalValid ? decalUv! : sourceUv
            const cu = metricUv.getX(i+1) - metricUv.getX(i), cv = metricUv.getY(i+1) - metricUv.getY(i)
            const du = metricUv.getX(i+2) - metricUv.getX(i), dv = metricUv.getY(i+2) - metricUv.getY(i)
            const det = Math.abs(cu * dv - cv * du)
            a.set(pos.getX(i+1)-pos.getX(i), pos.getY(i+1)-pos.getY(i), pos.getZ(i+1)-pos.getZ(i))
            b.set(pos.getX(i+2)-pos.getX(i), pos.getY(i+2)-pos.getY(i), pos.getZ(i+2)-pos.getZ(i))
            const area = dx.crossVectors(a, b).length()
            if (det > 1e-12 && area > 1e-12) {
              dx.copy(a).multiplyScalar(dv).addScaledVector(b, -cv)
              dy.copy(b).multiplyScalar(cu).addScaledVector(a, -du)
              const x = dx.lengthSq(), y = dy.lengthSq()
              ratio = (x + y + Math.hypot(x - y, 2 * dx.dot(dy))) / (2 * det * area)
            }
          }
          const riskFlag = +(flagged || !acceptsDecal)
          const riskStretch = ratio && (!nativeRisk || (carPaint && decalValid))
            ? Math.min(1, 0.04 + Math.log2(Math.max(1, ratio)) / 4)
            : 0
          const riskGlass = +glassSurface
          const staticChecker = nativeRisk ? +(!!decalValid && (carPaint || md?.preview_glass === true)) : 0
          const staticPaint = stockUv ? +(surface === 'paint' && ratio > 0 && acceptsDecal) : 0
          for (let j = i; j < i + 3; j++) {
            if (hasStockSourceUv) {
              uv[j * 2] = sourceUv.getX(j)
              uv[j * 2 + 1] = sourceUv.getY(j)
            }
            if (nativeRisk) checkerZone[j] = staticChecker
            risk[j * 3] = riskFlag
            risk[j * 3 + 1] = riskStretch
            risk[j * 3 + 2] = riskGlass
            if (stockUv) paint[j] = staticPaint
            if (decalValid && acceptsDecal) {
              decal[j * 3] = decalUv.getX(j) * atlas.height / atlas.width
              decal[j * 3 + 1] = decalUv.getY(j)
              decal[j * 3 + 2] = 1 + Number(md.decal_plane)
            }
          }
        }
        const badgeUvAttr = new T.BufferAttribute(uv, 2)
        const badgeZoneAttr = new T.BufferAttribute(zone, 1)
        const badgeCheckerAttr = new T.BufferAttribute(checkerZone, 1)
        const squarePaintAttr = new T.BufferAttribute(paint, 1)
        const previewAttr = new T.BufferAttribute(preview, 3)
        geo.setAttribute('badgeUvAttr', badgeUvAttr)
        geo.setAttribute('badgeZoneAttr', badgeZoneAttr)
        geo.setAttribute('badgeCheckerAttr', badgeCheckerAttr)
        geo.setAttribute('badgeRiskAttr', new T.BufferAttribute(risk, 3))
        geo.setAttribute('squarePaintAttr', squarePaintAttr)
        geo.setAttribute('liveryUvAttr', new T.BufferAttribute(decal, 3))
        geo.setAttribute('previewUvAttr', previewAttr)
        meshMetas.push({
          pos,
          normals,
          start,
          carPaint,
          glassSurface,
          hasStockSourceUv,
          acceptsDecalTri,
          previewAttr,
          badgeUvAttr,
          badgeZoneAttr,
          badgeCheckerAttr,
          squarePaintAttr,
        })
      })
      for (const srcMat of replacedSourceMaterials) {
        srcMat.dispose()
      }
      replacedSourceMaterials.clear()
      let activeOverlay: T.Object3D | null = null
      let loadedOverlayPath: string | undefined = undefined
      let overlaySeq = 0
      const prepareOverlay = (sceneObj: T.Object3D) => {
        sceneObj.traverse((o) => {
          if (o instanceof T.Mesh) {
            o.renderOrder = 5
            for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
              if (!m) continue
              m.polygonOffset = true
              m.polygonOffsetFactor = -2
              m.polygonOffsetUnits = -2
            }
          }
        })
      }
      const clearOverlay = () => {
        if (activeOverlay) {
          model.remove(activeOverlay)
          release(activeOverlay)
          activeOverlay = null
        }
        loadedOverlayPath = undefined
      }
      cleanups.push(() => {
        overlaySeq += 1
        clearOverlay()
      })
      const setOverlay = (path?: string) => {
        const token = ++overlaySeq
        if (!path) {
          setError('')
          if (activeOverlay || loadedOverlayPath !== undefined) {
            clearOverlay()
            render()
          }
          return
        }
        if (path === loadedOverlayPath && activeOverlay) return
        void loadGlb(path)
          .then((loaded) => {
            if (!live || cleaned || token !== overlaySeq) {
              release(loaded.scene)
              return
            }
            prepareOverlay(loaded.scene)
            clearOverlay()
            activeOverlay = loaded.scene
            loadedOverlayPath = path
            model.add(activeOverlay)
            setError('')
            render()
          })
          .catch((e) => {
            if (live && token === overlaySeq) {
              setError(String(e))
              current.current.onError?.(String(e))
            }
          })
      }
      if (unattachedInitialOverlay) {
        const overlayScene = unattachedInitialOverlay
        unattachedInitialOverlay = null
        if (current.current.overlayPath === initialOverlayPath) {
          prepareOverlay(overlayScene)
          activeOverlay = overlayScene
          loadedOverlayPath = initialOverlayPath
          model.add(activeOverlay)
        } else {
          release(overlayScene)
          setOverlay(current.current.overlayPath)
        }
      } else if (current.current.overlayPath) {
        setOverlay(current.current.overlayPath)
      }
      let cameraFrame = 0
      let settingCamera = false
      let sized = false
      const cancelCamera = () => {
        if (cameraFrame) {
          cancelAnimationFrame(cameraFrame)
          cameraFrame = 0
        }
      }
      cleanups.push(cancelCamera)
      controls.addEventListener('start', cancelCamera)
      const baseDistance = (angle: Look) => {
        let d = (Math.max(size.x, size.z) / Math.min(1.85, camera.aspect)) * 1.98
        if (angle === 'top_rear')
          d = Math.max(d, size.z / (2 * Math.tan(T.MathUtils.degToRad(camera.fov / 2))) * 1.12 + size.y / 2)
        if (inspectShell) {
          // A length-only distance can put the highlighted roof or bumper out of
          // frame. Fit all eight corners in the selected perspective, including pitch.
          const eye = new T.Vector3(...views[angle]).normalize()
          const right = new T.Vector3().crossVectors(camera.up, eye).normalize()
          const up = new T.Vector3().crossVectors(eye, right)
          const margin = 1.06 / Math.tan(T.MathUtils.degToRad(camera.fov / 2))
          const p = new T.Vector3()
          for (let i = 0; i < 8; i++) {
            p.set(i & 1 ? .5 : -.5, i & 2 ? .5 : -.5, i & 4 ? .5 : -.5).multiply(size)
            const halfHeight = Math.max(Math.abs(p.dot(up)), Math.abs(p.dot(right)) / camera.aspect)
            d = Math.max(d, p.dot(eye) + margin * halfHeight)
          }
        }
        return d
      }
      controls.addEventListener('change', () => {
        if (settingCamera || !sized || !current.current.onZoomChange) return
        const dist = camera.position.distanceTo(controls.target)
        if (!(dist > 1e-4)) return
        const nextZoom = Math.min(3, Math.max(0.35, Math.round((baseDistance(current.current.look) / dist) * 100) / 100))
        if (Math.abs(nextZoom - current.current.zoom) >= 0.01) {
          current.current.onZoomChange(nextZoom)
        }
      })
      const setCamera = (animate = true) => {
        if (!sized) return
        const { look: angle, zoom: z } = current.current
        const d = baseDistance(angle) / Math.max(0.35, z)
        cancelCamera()
        const endDir = new T.Vector3(...views[angle]).normalize()
        const offset = camera.position.clone().sub(controls.target)
        const startTarget = controls.target.clone()
        const startDistance = offset.length()
        const startDir = startDistance > 1e-4 ? offset.clone().normalize() : endDir.clone()
        const startSph = new T.Spherical().setFromVector3(startDir)
        const endSph = new T.Spherical().setFromVector3(endDir)
        const clampPhi = (p: number) => T.MathUtils.clamp(p, 0.04, Math.PI - 0.04)
        const phi0 = clampPhi(startSph.phi)
        const phi1 = clampPhi(endSph.phi)
        const theta0 = startSph.phi < 0.08 ? endSph.theta : startSph.theta
        const theta1 = endSph.phi < 0.08 ? theta0 : endSph.theta
        let deltaTheta = ((theta1 - theta0 + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI
        if (Math.abs(Math.abs(deltaTheta) - Math.PI) < 1e-3) {
          deltaTheta = Math.PI
        }
        const tmpSph = new T.Spherical()
        const tmpVec = new T.Vector3()
        const move = (t: number) => {
          settingCamera = true
          controls.target.lerpVectors(startTarget, center, t)
          if (t === 1) {
            camera.position.copy(endDir).multiplyScalar(d).add(controls.target)
          } else {
            const radius = startDistance + (d - startDistance) * t
            tmpSph.set(radius, phi0 + (phi1 - phi0) * t, theta0 + deltaTheta * t)
            tmpVec.setFromSpherical(tmpSph)
            camera.position.copy(controls.target).add(tmpVec)
          }
          camera.lookAt(controls.target)
          controls.update()
          settingCamera = false
          render()
          if (t === 1) canvas.dataset.cameraLook = angle
        }
        if (!animate || !current.current.smoothLook || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
          move(1)
          return
        }
        const begin = performance.now()
        canvas.dataset.cameraLook = 'moving'
        const tick = (now: number) => {
          const t = Math.min(1, (now-begin)/360)
          move(1-(1-t)**3)
          if (t < 1) cameraFrame = requestAnimationFrame(tick)
          else cameraFrame = 0
        }
        cameraFrame = requestAnimationFrame(tick)
      }
      const setZoomDistance = () => {
        if (!sized) return
        const offset = camera.position.clone().sub(controls.target)
        const dist = offset.length()
        if (!(dist > 1e-4)) return
        const base = baseDistance(current.current.look)
        const targetZoom = Math.min(3, Math.max(0.35, current.current.zoom))
        const actualZoom = Math.min(3, Math.max(0.35, base / dist))
        if (Math.abs(actualZoom - targetZoom) < 0.015) return
        const nextDist = Math.min(
          controls.maxDistance,
          Math.max(controls.minDistance, base / targetZoom),
        )
        cancelCamera()
        settingCamera = true
        camera.position.copy(controls.target).add(offset.normalize().multiplyScalar(nextDist))
        camera.lookAt(controls.target)
        controls.update()
        settingCamera = false
        render()
      }
      const resize = () => {
        const w = host.clientWidth,
          h = host.clientHeight
        if (!w || !h) return
        renderer?.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75))
        renderer?.setSize(w, h, false)
        if (!sized) {
          sized = true
          camera.aspect = w / h
          camera.updateProjectionMatrix()
          setCamera(false)
          return
        }
        const oldBase = baseDistance(current.current.look)
        camera.aspect = w / h
        camera.updateProjectionMatrix()
        const newBase = baseDistance(current.current.look)
        if (oldBase > 1e-4 && newBase > 1e-4 && Math.abs(newBase / oldBase - 1) > 1e-4) {
          const offset = camera.position.clone().sub(controls.target)
          const dist = offset.length()
          if (dist > 1e-4) {
            const nextDist = Math.min(
              controls.maxDistance,
              Math.max(controls.minDistance, dist * (newBase / oldBase)),
            )
            settingCamera = true
            camera.position.copy(controls.target).add(offset.normalize().multiplyScalar(nextDist))
            camera.lookAt(controls.target)
            controls.update()
            settingCamera = false
          }
        }
        render()
      }
      let dprMedia: MediaQueryList | null = null
      const onDprChange = () => {
        watchDpr()
        resize()
      }
      const watchDpr = () => {
        if (!live) return
        dprMedia?.removeEventListener('change', onDprChange)
        dprMedia = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`)
        dprMedia.addEventListener('change', onDprChange, { once: true })
      }
      watchDpr()
      cleanups.push(() => {
        dprMedia?.removeEventListener('change', onDprChange)
        dprMedia = null
      })
      const observer = new ResizeObserver(resize)
      observer.observe(host)
      cleanups.push(() => observer.disconnect())
      const ray = new T.Raycaster()
      const dragPlane = new T.Plane()
      const dragNormal = new T.Vector3()
      let artworkPointer: { id: number; at: T.Vector2; rect: DOMRect } | null = null
      let artworkDragRaf = 0
      let pendingDragDx = 0
      let pendingDragDy = 0
      const cancelArtworkDragRaf = () => {
        if (artworkDragRaf) {
          cancelAnimationFrame(artworkDragRaf)
          artworkDragRaf = 0
        }
        pendingDragDx = 0
        pendingDragDy = 0
      }
      cleanups.push(cancelArtworkDragRaf)
      abortMotion = () => {
        cancelCamera()
        cancelArtworkDragRaf()
      }
      const flushArtworkDragRaf = () => {
        if (artworkDragRaf) {
          cancelAnimationFrame(artworkDragRaf)
          artworkDragRaf = 0
        }
        if (pendingDragDx !== 0 || pendingDragDy !== 0) {
          const dx = pendingDragDx
          const dy = pendingDragDy
          pendingDragDx = 0
          pendingDragDy = 0
          current.current.onArtworkDrag?.(dx, dy)
        }
      }
      let appliedSide: Side | null = null
      let appliedApprox: boolean | null = null
      let appliedCandidates: Data | undefined = undefined
      const syncSide = (force = false) => {
        const s = current.current
        const nextSide = s.side
        const nextApprox = s.approximateArtwork
        const nextCandidates = s.projectionCandidates
        const sideOrApproxChanged = force || nextSide !== appliedSide || nextApprox !== appliedApprox
        const candidatesChanged = force || nextSide !== appliedSide || nextCandidates !== appliedCandidates
        if (!sideOrApproxChanged && !candidatesChanged) return
        if (!force && sideOrApproxChanged && artworkPointer) {
          cancelArtworkDragRaf()
          if (canvas.hasPointerCapture(artworkPointer.id)) {
            canvas.releasePointerCapture(artworkPointer.id)
          }
          artworkPointer = null
          controls.enabled = true
        }
        if (candidatesChanged) {
          const selectedRegions = nextCandidates?.[nextSide]
          uniforms.activeBodyRegion.value.copy(regionColor(selectedRegions?.body))
          for (let i = 0; i < 3; i++) {
            uniforms.activeGlassRegions.value[i].copy(regionColor(selectedRegions?.native_glass_sections?.[i]))
          }
          appliedCandidates = nextCandidates
        }
        if (sideOrApproxChanged) {
          const proj = getProjectionFrame(nextSide, size)
          const outIdx = COORDINATE_INDEX[proj.outward]
          const hIdx = COORDINATE_INDEX[proj.horizontal]
          const vIdx = COORDINATE_INDEX[proj.vertical]
          const outCenter3 = 3 * center[proj.outward]
          const hCenter = center[proj.horizontal]
          const vCenter = center[proj.vertical]
          const invW = proj.chartWidth > 0 ? proj.flipU / proj.chartWidth : 0
          const invH = proj.chartHeight > 0 ? 1 / proj.chartHeight : 0
          const invU = hasFixedBounds ? 1 / (uBounds[1] - uBounds[0]) : 0
          const invV = hasFixedBounds ? 1 / (vBounds[1] - vBounds[0]) : 0
          const rightMode = nextSide === 'right'
          for (const meta of meshMetas) {
            const { pos, normals, start, carPaint, glassSurface, hasStockSourceUv, acceptsDecalTri } = meta
            const count = pos.count
            const previewArr = meta.previewAttr.array as Float32Array
            if (nextApprox && (carPaint || glassSurface) && proj.chartWidth > 0) {
              previewArr.fill(0)
              const layerKind = glassSurface ? 2 : 1
              for (let i = 0, tri = 0; i < count; i += 3, tri++) {
                if (!acceptsDecalTri[tri]) continue
                const outPos =
                  pos.getComponent(i, outIdx) +
                  pos.getComponent(i + 1, outIdx) +
                  pos.getComponent(i + 2, outIdx) -
                  outCenter3
                if (proj.direction * outPos < 0) continue
                const outNorm =
                  normals.getComponent(i, outIdx) +
                  normals.getComponent(i + 1, outIdx) +
                  normals.getComponent(i + 2, outIdx)
                if (proj.direction * outNorm <= 0.15) continue
                for (let j = i; j < i + 3; j++) {
                  previewArr[j * 3] = 0.5 + (pos.getComponent(j, hIdx) - hCenter) * invW
                  previewArr[j * 3 + 1] = 0.5 + (pos.getComponent(j, vIdx) - vCenter) * invH
                  previewArr[j * 3 + 2] = layerKind
                }
              }
              meta.previewAttr.needsUpdate = true
            } else if (appliedApprox === true) {
              previewArr.fill(0)
              meta.previewAttr.needsUpdate = true
            }
            if (hasFixedBounds) {
              const uvArr = meta.badgeUvAttr.array as Float32Array
              const zoneArr = meta.badgeZoneAttr.array as Float32Array
              const checkerArr = meta.badgeCheckerAttr.array as Float32Array
              const paintArr = meta.squarePaintAttr.array as Float32Array
              const updateUv = !hasStockSourceUv
              const updateChecker = !nativeRisk
              const updatePaint = !stockUv
              for (let i = 0, tri = 0; i < count; i += 3, tri++) {
                const row = rightMode ? faceRows[start + tri] : undefined
                const counts = row?.pixel_counts || {}
                const zoneOn = rightMode && !!row && (Number(counts[1]) > 0 || Number(counts[2]) > 0)
                const zoneVal = +(!nextApprox && zoneOn)
                const paintVal = +(zoneOn && !glassSurface && Number(counts[1]) > 0)
                for (let j = i; j < i + 3; j++) {
                  let u = 0, v = 0
                  if (rightMode) {
                    u = (pos.getZ(j) - uBounds[0]) * invU
                    v = (pos.getY(j) - vBounds[0]) * invV
                  }
                  if (updateUv) {
                    uvArr[j * 2] = u
                    uvArr[j * 2 + 1] = v
                  }
                  zoneArr[j] = zoneVal
                  if (updateChecker) {
                    checkerArr[j] = +(zoneOn && u >= 0 && u <= 1 && v >= 0 && v <= 1)
                  }
                  if (updatePaint) {
                    paintArr[j] = paintVal
                  }
                }
              }
              if (updateUv) meta.badgeUvAttr.needsUpdate = true
              meta.badgeZoneAttr.needsUpdate = true
              if (updateChecker) meta.badgeCheckerAttr.needsUpdate = true
              if (updatePaint) meta.squarePaintAttr.needsUpdate = true
            }
          }
          if (hasFixedBounds && !stockUv && appliedSide !== null && appliedSide !== nextSide && square) {
            square = null
            paintSquare()
          }
          if (draftTexture.current) {
            draftTexture.current.needsUpdate = true
          }
          appliedSide = nextSide
          appliedApprox = nextApprox
        }
        if (!force) render()
      }

      function pointRay(event: PointerEvent, cachedRect?: DOMRect) {
        const rect = cachedRect ?? canvas.getBoundingClientRect()
        if (rect.width <= 0 || rect.height <= 0) return
        ray.setFromCamera(new T.Vector2(
          (event.clientX - rect.left) / rect.width * 2 - 1,
          1 - (event.clientY - rect.top) / rect.height * 2,
        ), camera)
      }
      function dragUv() {
        const s = current.current
        const proj = getProjectionFrame(s.side, size)
        if (Math.abs(ray.ray.direction[proj.outward]) < .12) return null
        const point = ray.ray.intersectPlane(dragPlane, new T.Vector3())
        if (!point) return null
        if (!s.approximateArtwork && uBounds && vBounds)
          return new T.Vector2((point.z - uBounds[0]) / (uBounds[1] - uBounds[0]),
            (vBounds[1] - point.y) / (vBounds[1] - vBounds[0]))
        return new T.Vector2(.5 + proj.flipU * (point[proj.horizontal] - center[proj.horizontal]) / proj.chartWidth,
          .5 - (point[proj.vertical] - center[proj.vertical]) / proj.chartHeight)
      }
      function placeSquare(hit?: T.Intersection) {
        if (!hit || hit.faceIndex == null || !(hit.object instanceof T.Mesh)) return 'unavailable'
        const mesh = hit.object
        const first = hit.faceIndex * 3
        const paint = mesh.geometry.getAttribute('squarePaintAttr')
        const decal = mesh.geometry.getAttribute('liveryUvAttr')
        const useAtlas = !!sampler && decal.getZ(first) === 1
        if (!useAtlas && paint.getX(first) !== 1) return 'unavailable'
        const pos = mesh.geometry.getAttribute('position')
        const uv = useAtlas ? decal : mesh.geometry.getAttribute('badgeUvAttr')
        const a = new T.Vector3().fromBufferAttribute(pos, first)
        const b = new T.Vector3().fromBufferAttribute(pos, first + 1)
        const c = new T.Vector3().fromBufferAttribute(pos, first + 2)
        const weights = T.Triangle.getBarycoord(mesh.worldToLocal(hit.point.clone()), a, b, c, new T.Vector3())
        if (!weights) return 'unavailable'
        const p = new T.Vector2().fromBufferAttribute(uv, first)
        const q = new T.Vector2().fromBufferAttribute(uv, first + 1).sub(p)
        const r = new T.Vector2().fromBufferAttribute(uv, first + 2).sub(p)
        const at = p.addScaledVector(q, weights.y).addScaledVector(r, weights.z)
        let units: T.Vector2
        let region: T.Color | undefined
        if (useAtlas) {
          if (at.x < 0 || at.y < 0 || at.x >= 1 || at.y >= 1) return 'unavailable'
          sampler.clearRect(0, 0, 1, 1)
          sampler.drawImage(atlasTexture!.image, Math.floor(at.x * atlas.width), Math.floor(at.y * atlas.height), 1, 1, 0, 0, 1, 1)
          const [red, green, blue, alpha] = sampler.getImageData(0, 0, 1, 1).data
          if (!alpha) return 'unavailable'
          region = new T.Color().setRGB(red / 255, green / 255, blue / 255, T.SRGBColorSpace)
        }
        if (useAtlas || stockUv) {
          // Equal sides in texture coordinates, scaled by the local surface/UV area.
          const area = mesh.localToWorld(b).sub(mesh.localToWorld(a.clone()))
            .cross(mesh.localToWorld(c).sub(mesh.localToWorld(a))).length()
          const aspect = useAtlas ? atlas.width / atlas.height : 1
          const scale = Math.sqrt(Math.abs(q.cross(r)) * aspect / area)
          if (!Number.isFinite(scale) || scale <= 0) return 'unavailable'
          units = new T.Vector2(scale / aspect, scale)
        } else {
          units = new T.Vector2(1 / (uBounds[1] - uBounds[0]), 1 / (vBounds[1] - vBounds[0]))
        }
        square = {mesh, center:at, units, region}
        paintSquare()
        render()
        return region ? 'atlas' : 'surface'
      }
      let press = [0, 0]
      const down = (e: PointerEvent) => {
        press = [e.clientX, e.clientY]
        if (!current.current.onArtworkDrag || e.button !== 0 || artworkPointer) return
        const rect = canvas.getBoundingClientRect()
        pointRay(e, rect)
        const hit = ray.intersectObjects(bodyMeshes, false)[0]
        if (!hit || !hit.face) return
        const proj = getProjectionFrame(current.current.side, size)
        if (proj.direction * (hit.point[proj.outward] - center[proj.outward]) < 0) return
        const normalMat = new T.Matrix3().getNormalMatrix(hit.object.matrixWorld)
        const worldNormal = hit.face.normal.clone().applyNormalMatrix(normalMat).normalize()
        if (worldNormal[proj.outward] * proj.direction <= 0.15) return
        dragNormal.set(0, 0, 0)
        dragNormal[proj.outward] = 1
        dragPlane.setFromNormalAndCoplanarPoint(dragNormal, hit.point)
        const at = dragUv()
        const draft = current.current.artworkHit
        if (!at || !draft || at.x < 0 || at.x >= 1 || at.y < 0 || at.y >= 1) return
        const pixel = draft.getContext('2d')?.getImageData(
          Math.floor(at.x * draft.width), Math.floor(at.y * draft.height), 1, 1,
        )
        if (!pixel || pixel.data[3] < 24) return
        controls.enabled = false
        e.stopImmediatePropagation()
        cancelArtworkDragRaf()
        artworkPointer = { id: e.pointerId, at, rect }
        canvas.setPointerCapture(e.pointerId)
      }
      const move = (e: PointerEvent) => {
        if (artworkPointer?.id !== e.pointerId || !current.current.onArtworkDrag) return
        pointRay(e, artworkPointer.rect)
        const at = dragUv()
        if (!at) return
        const previous = artworkPointer.at
        artworkPointer.at = at
        pendingDragDx += at.x - previous.x
        pendingDragDy += at.y - previous.y
        if (!artworkDragRaf) {
          artworkDragRaf = requestAnimationFrame(() => {
            artworkDragRaf = 0
            if (pendingDragDx === 0 && pendingDragDy === 0) return
            const dx = pendingDragDx
            const dy = pendingDragDy
            pendingDragDx = 0
            pendingDragDy = 0
            current.current.onArtworkDrag?.(dx, dy)
          })
        }
      }
      const stopDrag = (e: PointerEvent, flush = false) => {
        if (artworkPointer?.id !== e.pointerId) return
        if (flush) {
          flushArtworkDragRaf()
          current.current.onArtworkDragEnd?.()
        } else {
          cancelArtworkDragRaf()
        }
        artworkPointer = null
        controls.enabled = true
        if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId)
      }
      const onDragCancel = (e: PointerEvent) => stopDrag(e, false)
      const up = (e: PointerEvent) => {
        stopDrag(e, true)
        if (
          Math.hypot(e.clientX - press[0], e.clientY - press[1]) > 4 ||
          e.button !== 0 || current.current.onArtworkDrag || (!current.current.onPick && !current.current.squareSize)
        )
          return
        pointRay(e)
        const hit = current.current.squareSize
          ? ray.intersectObjects(bodyMeshes, false)[0]
          : ray.intersectObject(model, true)[0]
        if (current.current.squareSize)
          current.current.onSquare?.(placeSquare(hit))
        if (hit?.faceIndex != null) {
          const start = hit.object.userData.faceStart
          const faceId = start + hit.faceIndex
          const region = materialRanges.get(start)
          current.current.onPick?.(faceRows[faceId] || (region ? { ...region, face_id: faceId } : null))
        }
      }
      const onVisibilityChange = () => {
        if (!live) return
        if (document.hidden) {
          if (cameraFrame) {
            cancelCamera()
            setCamera(false)
          }
          cancelArtworkDragRaf()
          if (artworkPointer) {
            if (canvas.hasPointerCapture(artworkPointer.id)) {
              canvas.releasePointerCapture(artworkPointer.id)
            }
            artworkPointer = null
            controls.enabled = true
          }
          return
        }
        if (pendingRender) render()
      }
      document.addEventListener('visibilitychange', onVisibilityChange)
      canvas.addEventListener('pointerdown', down, true)
      canvas.addEventListener('pointerup', up)
      canvas.addEventListener('pointermove', move)
      canvas.addEventListener('pointercancel', onDragCancel)
      canvas.addEventListener('lostpointercapture', onDragCancel)
      cleanups.push(() => {
        document.removeEventListener('visibilitychange', onVisibilityChange)
        canvas.removeEventListener('pointerdown', down, true)
        canvas.removeEventListener('pointerup', up)
        canvas.removeEventListener('pointermove', move)
        canvas.removeEventListener('pointercancel', onDragCancel)
        canvas.removeEventListener('lostpointercapture', onDragCancel)
      })
      room.current = {
        refresh: update,
        camera: setCamera,
        setZoom: setZoomDistance,
        setSide: () => syncSide(false),
        setOverlay,
        texture: (t) => {
          uniforms.faceArtwork.value = t
          uniforms.hasArt.value = t ? 1 : 0
          render()
          canvas.dataset.artwork = t ? 'ready' : 'empty'
        },
      }
      cleanups.push(() => { room.current = null })
      syncSide(true)
      resize()
      room.current.texture(draftTexture.current || tex.current)
      update()
    })().catch((e) => {
      runCleanup()
      if (live) {
        setError(String(e))
        current.current.onError?.(String(e))
      }
    })
    return () => {
      live = false
      runCleanup()
    }
  }, [info.scene?.model_url, info.scene?.model_sha256, info.catalog, contextNonce, inspectShell])
  const loadingLabel =
    info.phase === 'reading_modelbin'
      ? '正在解码本机车型网格'
      : info.phase === 'encoding_glb'
        ? '正在转换 3D 车壳'
        : '正在载入车壳'
  return (
    <div className="fl-real-scene" ref={mount}>
      {(error || !info.scene?.model_url) && (
        <div className="studio-empty">
          {error ? (
            <div className="fl-scene-error-card" role="alert">
              <span>{contextLost ? error : '3D 车壳读取失败 · ' + error}</span>
              <button
                type="button"
                className="btn-secondary btn-compact fl-scene-rebuild-btn"
                onClick={() => {
                  setContextLost(false)
                  setError('')
                  setContextNonce((n) => n + 1)
                }}
              >
                重建 3D 视口
              </button>
            </div>
          ) : info.error ? (
            <div className="fl-scene-error-card" role="status">
              <span>{info.error}</span>
            </div>
          ) : (
            <LatticeLoader size={20} showTimer label={loadingLabel} />
          )}
        </div>
      )}
    </div>
  )
}
