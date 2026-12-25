import { useEffect, useRef, useState } from 'react'
import * as T from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { api, bytes } from './api'
import { sideNames, type Data, type Side } from './types'
import { useArtImage } from './artTools'

const recentBodies = new Map<string, ArrayBuffer>()
const pendingBodies = new Map<string, Promise<ArrayBuffer>>()
async function loadBody(path: string, signature?: string) {
  if (!signature) return (await bytes(path)).buffer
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
      recentBodies.set(signature,data.buffer)
      let size = [...recentBodies.values()].reduce((sum,body) => sum+body.byteLength, 0)
      while (recentBodies.size>3 || size>96*1024*1024) {
        const first = recentBodies.keys().next().value!
        size -= recentBodies.get(first)!.byteLength
        recentBodies.delete(first)
      }
      return data.buffer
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
export function useScene(project?: string, face: Side = 'right', vehicleOrdinal?: number, appearance = ''): SceneInfo {
  const [indexRevision, refresh] = useState(0)
  useEffect(() => {
    const update = () => refresh(n => n + 1)
    window.addEventListener('formloom:vehicle-index', update)
    return () => window.removeEventListener('formloom:vehicle-index', update)
  }, [])
  const key = (project || '') + '/' + face + '/' + (vehicleOrdinal ?? '') + '/' + indexRevision + '/' + appearance,
    [result, setResult] = useState<{ key: string; data: SceneInfo }>()
  useEffect(() => {
    if (!project) return
    let live = true
    let settled = false
    const scenePath = '/projects/' + project + '/vehicle-scene'
    const polling = window.setInterval(() => {
      if (settled) return
      void api(scenePath + '/progress').then(status => {
        if (live && !settled) setResult({key, data: {scene: null, catalog: null, error: '', phase: status.phase}})
      }).catch(() => {})
    }, 350)
    ;(async () => {
      const scene = await api(scenePath + '?face=' + face)
      if (!scene?.model_url) {
        settled = true
        if (live) setResult({ key, data:{ scene, catalog:null, error:
          scene?.appearance_warnings?.[0] || '当前车辆暂无可用车壳，可继续用二维摆位' } })
        return
      }
      const catalog = scene.hazards?.catalog_url
        ? await api(scene.hazards.catalog_url)
        : null
      settled = true
      if (live) setResult({ key, data: { scene, catalog, error: '' } })
    })().catch((e) => {
      settled = true
      if (live)
        setResult({
          key,
          data: { scene: null, catalog: null, error: String(e) },
        })
    }).finally(() => {
      settled = true
      window.clearInterval(polling)
    })
    return () => {
      live = false
      window.clearInterval(polling)
    }
  }, [project, face, key])
  return result?.key === key
    ? result.data
    : { scene: null, catalog: null, error: project ? '' : '请先选择车辆' }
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
  artworkPath?: string
  artworkDraft?: HTMLCanvasElement
  artworkHit?: HTMLCanvasElement
  artworkDraftVersion?: object
  onArtworkDrag?: (dx: number, dy: number) => void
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
}
const views: Record<Look, [number, number, number]> = {
  left: [-1, 0.16, 0],
  right: [1, 0.16, 0],
  front45: [0.85, 0.39, 0.9],
  rear: [0, 0.18, -1],
  front: [0, 0.18, 1],
  top_rear: [0, 1, -0.001],
}
const fragment = [
  'uniform float showHazard,showStretch,showChecks,showGlass,hasArt;',
  'uniform sampler2D faceArtwork;',
  'uniform float showRegions;',
  'uniform float nativeCrop,showAdjacentTop;',
  'uniform float nativeRiskUv;',
  'uniform float focusRisk,focusWholeFaces;',
  'uniform sampler2D focusMask;',
  'uniform vec4 focusU,focusV;',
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
  'if(focusRisk>.5 && focusFace>.5){',
  '  vec4 point=vec4(focusPoint,1.);vec2 at=vec2(dot(focusU,point),dot(focusV,point));',
  '  if(focusWholeFaces>.5 || (all(greaterThanEqual(at,vec2(0.))) && all(lessThan(at,vec2(1.))) && texture2D(focusMask,at).r>.5)){diffuseColor.rgb=mix(diffuseColor.rgb,focusColor,.87);diffuseColor.a=.95;}}',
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
  artworkPath,
  artworkDraft,
  artworkHit,
  artworkDraftVersion,
  onArtworkDrag,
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
    [contextNonce, setContextNonce] = useState(0)
  const room = useRef<{
    refresh: () => void
    camera: () => void
    setZoom: () => void
    texture: (t: T.Texture | null) => void
  } | null>(null)
  const current = useRef({ look, hazards, stretch, checker, liveryRegions, glass, adjacentTop, nativeCrop, riskFocus, smoothLook, zoom, onZoomChange, onPick, squareSize, onSquare, onArtworkDrag, artworkHit })
  current.current = { look, hazards, stretch, checker, liveryRegions, glass, adjacentTop, nativeCrop, riskFocus, smoothLook, zoom, onZoomChange, onPick, squareSize, onSquare, onArtworkDrag, artworkHit }
  const renderSeq = useRef(0)
  renderSeq.current += 1
  const cameraSetAtRender = useRef(0)
  const image = useArtImage(artworkPath, artworkPath, undefined, true),
    tex = useRef<T.Texture | null>(null),
    draftTexture = useRef<T.CanvasTexture | null>(null)
  useEffect(() => {
    let live = true
    if (!image) {
      tex.current?.dispose()
      tex.current = null
      if (!draftTexture.current) room.current?.texture(null)
    }
    if (image)
      new T.TextureLoader().load(image, (t) => {
        if (!live) {
          t.dispose()
          return
        }
        const old = tex.current
        t.colorSpace = T.SRGBColorSpace
        tex.current = t
        if (!draftTexture.current) room.current?.texture(t)
        old?.dispose()
      })
    return () => {
      live = false

    }
  }, [image])
  useEffect(() => () => { tex.current?.dispose(); tex.current = null }, [])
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
    if (!host || !url) return
    current.current.onSquare?.(null)
    let live = true,
      dispose = () => {},
      renderer: T.WebGLRenderer | undefined
    ;(async () => {
      const loadGlb = async (path: string, signature?: string) =>
        new GLTFLoader().parseAsync(
          await loadBody(path,signature),
          '',
        )
      const [gltf, overlay] = await Promise.all([
        loadGlb(url,info.scene?.model_sha256),
        overlayPath ? loadGlb(overlayPath) : null,
      ])
      const model = gltf.scene
      const atlas = gltf.parser.json.extras?.livery_atlas
      const atlasTexture = atlas?.uri
        ? await new T.TextureLoader().loadAsync(atlas.uri).catch(() => null)
        : null
      if (atlasTexture) {
        atlasTexture.flipY = false
        atlasTexture.colorSpace = T.SRGBColorSpace
        atlasTexture.minFilter = T.NearestFilter
        atlasTexture.magFilter = T.NearestFilter
        atlasTexture.generateMipmaps = false
      }
      if (new T.Box3().setFromObject(model).isEmpty()) throw new Error('GLB 没有可显示的网格')
      const release = (object: T.Object3D) =>
        object.traverse((o) => {
          if (o instanceof T.Mesh) {
            o.geometry.dispose()
            for (const m of Array.isArray(o.material)
              ? o.material
              : [o.material]) {
              if (m.map) {
                m.map.source.data?.close?.()
                m.map.dispose()
              }
              m.dispose()
            }
          }
        })
      if (!live) {
        atlasTexture?.dispose()
        release(model)
        if (overlay) release(overlay.scene)
        return
      }
      renderer = new T.WebGLRenderer({
        antialias: true,
        alpha: true,
        powerPreference: 'low-power',
      })
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75))
      renderer.setClearColor(0, 0)
      const canvas = renderer.domElement
      canvas.setAttribute('aria-label', '真实车辆外壳，可拖动旋转和滚轮缩放')
      canvas.style.display = 'block'
      canvas.style.width = '100%'
      canvas.style.height = '100%'
      const onContextLost = (e: Event) => {
        e.preventDefault()
      }
      const onContextRestored = () => {
        if (live) setContextNonce((n) => n + 1)
      }
      canvas.addEventListener('webglcontextlost', onContextLost)
      canvas.addEventListener('webglcontextrestored', onContextRestored)
      host.appendChild(canvas)
      const stage = new T.Scene(),
        camera = new T.PerspectiveCamera(33, 1, 0.01, 100)
      const bounds = new T.Box3().setFromObject(model),
        center = bounds.getCenter(new T.Vector3()),
        size = bounds.getSize(new T.Vector3())
      const controls = new OrbitControls(camera, canvas)
      controls.mouseButtons.RIGHT = T.MOUSE.ROTATE
      controls.target.copy(center)
      controls.enableDamping = false
      controls.minDistance = size.length() * 0.27
      controls.maxDistance = size.length() * 4
      const render = () => {
        if (live) renderer?.render(stage, camera)
      }
      controls.addEventListener('change', render)
      stage.add(new T.HemisphereLight(0xf4f8ff, 0x838692, 2.0))
      const keyLight = new T.DirectionalLight(0xffffff, 2.8)
      keyLight.position.set(-3, 5, 4)
      stage.add(keyLight)
      const rim = new T.DirectionalLight(0xd0dbff, 1.4)
      rim.position.set(3, 2, -3)
      stage.add(rim, model)
      const selectedRegions = info.scene?.projection_candidates?.[side]
      const regionColor = (name?: string) => name && atlas?.regions?.[name]
        ? new T.Color(atlas.regions[name]) : new T.Color(-2, -2, -2)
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
        focusWholeFaces: { value: 0 },
        focusMask: { value: null as T.DataTexture | null },
        focusU: { value: new T.Vector4() },
        focusV: { value: new T.Vector4() },
        focusColor: { value: new T.Color() },
        activeBodyRegion: { value: regionColor(selectedRegions?.body) },
        activeTopRegion: { value: regionColor('Top') },
        activeGlassRegions: { value: Array.from({ length: 3 }, (_, i) =>
          regionColor(selectedRegions?.native_glass_sections?.[i])) },
        liveryAtlas: { value: atlasTexture },
        squareUsesAtlas: { value: 0 },
        squareRegion: { value: new T.Color() },
      }
      const materialRanges = new Map<number, Data>((catalog?.ranges || []).map((row: Data) => [row.face_start, row]))
      const uBounds = catalog?.sample_uv_bounds?.native_z_for_u,
        vBounds = catalog?.sample_uv_bounds?.native_y_for_v
      // The manual placement preview is a 640:350 transparent chart. Keep that aspect in 3D.
      const horizontal = side === 'left' || side === 'right' ? 'z' : 'x'
      const vertical = side === 'top_rear' ? 'z' : 'y'
      const outward = side === 'left' || side === 'right' ? 'x' : side === 'top_rear' ? 'y' : 'z'
      const direction = side === 'left' || side === 'rear' ? -1 : 1
      const flipU = side === 'right' || side === 'rear' || side === 'top_rear' ? -1 : 1
      const chartWidth = Math.max(size[horizontal], size[vertical] * 640 / 350)
      const chartHeight = chartWidth * 350 / 640
      const squareMaterials = new Map<T.Object3D, { value: T.Vector4 }>()
      const bodyMeshes: T.Mesh[] = []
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
      const focusMeshes: {start: number; flag: T.BufferAttribute; confirmedBlocked: boolean}[] = []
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
          uniforms.focusRisk.value = +!!lastFocus
          uniforms.focusWholeFaces.value = +(lastFocus?.kind === 'blocked')
          canvas.dataset.riskKind = lastFocus?.kind || ''
          if (lastFocus) {
            const [w, h] = lastFocus.size
            const pixels = new Uint8Array(w * h)
            for (const [start, length] of lastFocus.pixels) pixels.fill(255, start, start + length)
            const mask = new T.DataTexture(pixels, w, h, T.RedFormat)
            mask.needsUpdate = true
            uniforms.focusMask.value = mask
            uniforms.focusU.value.fromArray(lastFocus.chart_axes[0])
            uniforms.focusV.value.fromArray(lastFocus.chart_axes[1])
            uniforms.focusColor.value.set({blocked:'#ff584f',stretch:'#ffae51',seam:'#d494ff',side_top:'#38bdf8'}[lastFocus.kind])
          }
          for (const {start, flag, confirmedBlocked} of focusMeshes) {
            const values = flag.array as Float32Array
            values.fill(0)
            for (const [at, length] of lastFocus?.faces || []) {
              const left = Math.max(0, (at-start)*3), right = Math.min(values.length, (at+length-start)*3)
              if (left < right) {
                if (lastFocus?.kind === 'blocked' && confirmedBlocked) {
                  values.fill(1)
                  break
                }
                values.fill(1, left, right)
              }
            }
            flag.needsUpdate = true
          }
        }
        paintSquare()
        render()
      }
      model.traverse((obj) => {
        if (!(obj instanceof T.Mesh)) return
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
        focusMeshes.push({start, flag:focusFlag, confirmedBlocked:md?.preview_blocked === true})
        const sourceUv = geo.getAttribute('uv')
        const decalUv = atlasTexture ? geo.getAttribute('uv1') : undefined
        const a = new T.Vector3(), b = new T.Vector3(), dx = new T.Vector3(), dy = new T.Vector3()
        const coordinate = {x: 0, y: 1, z: 2} as const
        const material = md?.appearance_material
        const surface = material?.role ?? md?.stock_surface
        const glassSurface = surface === 'glass' || (!material && obj.material?.name === 'glass')
        const carPaint = surface === 'paint' ||
          (!material && String(md?.material?.name || '').toLowerCase().startsWith('carpaint'))
        const sourceMaterial = obj.material as T.MeshStandardMaterial
        const mat = sourceMaterial.clone()
        obj.material = mat
        mat.side = T.DoubleSide
        for (let i = 0; i < pos.count; i += 3) {
          const row = faceRows[start + i / 3],
            counts = row?.pixel_counts || {}
          const projectedSide = approximateArtwork && (carPaint || glassSurface) && chartWidth > 0 &&
            direction * (pos.getComponent(i, coordinate[outward]) + pos.getComponent(i+1, coordinate[outward])
              + pos.getComponent(i+2, coordinate[outward]) - 3 * center[outward]) >= 0 &&
            direction * (normals.getComponent(i, coordinate[outward]) + normals.getComponent(i+1, coordinate[outward])
              + normals.getComponent(i+2, coordinate[outward])) > .15
          const flagged = md?.preview_blocked ?? (stockUv ? surface === 'glass' || surface === 'non_paint_material' : Object.keys(counts).some(
            (k) => Number(k) >= 3 && Number(counts[k]) > 0,
          ))
          let ratio = Number(row?.uv3_stretch?.anisotropy) || 0
          const decalValid = decalUv && Math.abs(
            (decalUv.getX(i+1) - decalUv.getX(i)) * (decalUv.getY(i+2) - decalUv.getY(i))
            - (decalUv.getX(i+2) - decalUv.getX(i)) * (decalUv.getY(i+1) - decalUv.getY(i)),
          ) > 1e-12
          const acceptsDecal = !material || (material.uv3_valid && decalValid && (carPaint || glassSurface))
          if (nativeRisk && (decalValid || (stockUv && sourceUv))) {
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
          for (let j = i; j < i + 3; j++) {
            const y = pos.getY(j),
              z = pos.getZ(j)
            let u = 0,
              v = 0,
              zoneOn = false
            if (side === 'right' && uBounds && vBounds) {
              u = (z - uBounds[0]) / (uBounds[1] - uBounds[0])
              v = (y - vBounds[0]) / (vBounds[1] - vBounds[0])
              zoneOn = !!row && (Number(counts[1]) > 0 || Number(counts[2]) > 0)
            }
            if (stockUv && sourceUv) {
              u = sourceUv.getX(j)
              v = sourceUv.getY(j)
            }
            uv[j * 2] = u
            uv[j * 2 + 1] = v
            zone[j] = +(!approximateArtwork && zoneOn)
            checkerZone[j] = +(nativeRisk ? !!decalValid && (carPaint || md?.preview_glass === true)
              : zoneOn && u >= 0 && u <= 1 && v >= 0 && v <= 1)
            risk[j * 3] = +(flagged || !acceptsDecal)
            risk[j * 3 + 1] = ratio && (!nativeRisk || (carPaint && decalValid))
              ? Math.min(1, 0.04 + Math.log2(Math.max(1, ratio)) / 4)
              : 0
            risk[j * 3 + 2] = +glassSurface
            paint[j] = +(stockUv
              ? surface === 'paint' && ratio > 0 && acceptsDecal
              : zoneOn && !glassSurface && Number(counts[1]) > 0)
            if (decalValid && acceptsDecal) {
              decal[j * 3] = decalUv.getX(j) * atlas.height / atlas.width
              decal[j * 3 + 1] = decalUv.getY(j)
              decal[j * 3 + 2] = 1 + Number(md.decal_plane)
            }
            if (projectedSide && acceptsDecal) {
              preview[j * 3] = .5 + flipU * (pos.getComponent(j, coordinate[horizontal]) - center[horizontal]) / chartWidth
              preview[j * 3 + 1] = .5 + (pos.getComponent(j, coordinate[vertical]) - center[vertical]) / chartHeight
              preview[j * 3 + 2] = glassSurface ? 2 : 1
            }
          }
        }
        geo.setAttribute('badgeUvAttr', new T.BufferAttribute(uv, 2))
        geo.setAttribute('badgeZoneAttr', new T.BufferAttribute(zone, 1))
        geo.setAttribute('badgeCheckerAttr', new T.BufferAttribute(checkerZone, 1))
        geo.setAttribute('badgeRiskAttr', new T.BufferAttribute(risk, 3))
        geo.setAttribute('squarePaintAttr', new T.BufferAttribute(paint, 1))
        geo.setAttribute('liveryUvAttr', new T.BufferAttribute(decal, 3))
        geo.setAttribute('previewUvAttr', new T.BufferAttribute(preview, 3))
        mat.onBeforeCompile = (shader) => {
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
        mat.needsUpdate = true
      })
      if (overlay) {
        overlay.scene.traverse((o) => {
          if (o instanceof T.Mesh) {
            o.renderOrder = 5
            for (const m of Array.isArray(o.material)
              ? o.material
              : [o.material]) {
              m.polygonOffset = true
              m.polygonOffsetFactor = -2
              m.polygonOffsetUnits = -2
            }
          }
        })
        model.add(overlay.scene)
      }
      let cameraFrame = 0
      let settingCamera = false
      let sized = false
      const cancelCamera = () => cancelAnimationFrame(cameraFrame)
      controls.addEventListener('start', cancelCamera)
      const baseDistance = (angle: Look) => {
        let d = (Math.max(size.x, size.z) / Math.min(1.85, camera.aspect)) * 1.98
        if (angle === 'top_rear')
          d = Math.max(d, size.z / (2 * Math.tan(T.MathUtils.degToRad(camera.fov / 2))) * 1.12 + size.y / 2)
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
        const end = new T.Vector3(...views[angle]).normalize()
        const offset = camera.position.clone().sub(controls.target)
        const startTarget = controls.target.clone()
        const startDistance = offset.length()
        const start = offset.normalize()
        const arc = new T.Quaternion().setFromUnitVectors(start, end)
        const q = new T.Quaternion()
        const move = (t: number) => {
          settingCamera = true
          controls.target.lerpVectors(startTarget, center, t)
          camera.position.copy(t === 1 ? end : start).applyQuaternion(t === 1 ? q.identity() : q.identity().slerp(arc,t))
            .multiplyScalar(startDistance + (d-startDistance)*t).add(controls.target)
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
      const observer = new ResizeObserver(resize)
      observer.observe(host)
      const ray = new T.Raycaster()
      const dragPlane = new T.Plane()
      const dragNormal = new T.Vector3()
      dragNormal[outward] = 1
      let artworkPointer: { id: number; at: T.Vector2 } | null = null

      function pointRay(event: PointerEvent) {
        const rect = canvas.getBoundingClientRect()
        ray.setFromCamera(new T.Vector2(
          (event.clientX - rect.left) / rect.width * 2 - 1,
          1 - (event.clientY - rect.top) / rect.height * 2,
        ), camera)
      }
      function dragUv() {
        if (Math.abs(ray.ray.direction[outward]) < .12) return null
        const point = ray.ray.intersectPlane(dragPlane, new T.Vector3())
        if (!point) return null
        if (!approximateArtwork && uBounds && vBounds)
          return new T.Vector2((point.z - uBounds[0]) / (uBounds[1] - uBounds[0]),
            (vBounds[1] - point.y) / (vBounds[1] - vBounds[0]))
        return new T.Vector2(.5 + flipU * (point[horizontal] - center[horizontal]) / chartWidth,
          .5 - (point[vertical] - center[vertical]) / chartHeight)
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
        pointRay(e)
        const hit = ray.intersectObjects(bodyMeshes, false)[0]
        dragPlane.setFromNormalAndCoplanarPoint(dragNormal, hit?.point || center)
        const at = dragUv()
        const draft = current.current.artworkHit
        if (!hit || !at || !draft || at.x < 0 || at.x >= 1 || at.y < 0 || at.y >= 1) return
        const pixel = draft.getContext('2d')?.getImageData(
          Math.floor(at.x * draft.width), Math.floor(at.y * draft.height), 1, 1,
        )
        if (!pixel || pixel.data[3] < 24) return
        controls.enabled = false
        e.stopImmediatePropagation()
        artworkPointer = { id: e.pointerId, at }
        canvas.setPointerCapture(e.pointerId)
      }
      const move = (e: PointerEvent) => {
        if (artworkPointer?.id !== e.pointerId || !current.current.onArtworkDrag) return
        pointRay(e)
        const at = dragUv()
        if (!at) return
        const previous = artworkPointer.at
        artworkPointer.at = at
        current.current.onArtworkDrag(at.x - previous.x, at.y - previous.y)
      }
      const stopDrag = (e: PointerEvent) => {
        if (artworkPointer?.id !== e.pointerId) return
        artworkPointer = null
        controls.enabled = true
        if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId)
      }
      const up = (e: PointerEvent) => {
        stopDrag(e)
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
      canvas.addEventListener('pointerdown', down, true)
      canvas.addEventListener('pointerup', up)
      canvas.addEventListener('pointermove', move)
      canvas.addEventListener('pointercancel', stopDrag)
      canvas.addEventListener('lostpointercapture', stopDrag)
      room.current = {
        refresh: update,
        camera: setCamera,
        setZoom: setZoomDistance,
        texture: (t) => {
          uniforms.faceArtwork.value = t
          uniforms.hasArt.value = t ? 1 : 0
          render()
          canvas.dataset.artwork = t ? 'ready' : 'empty'
        },
      }
      resize()
      room.current.texture(draftTexture.current || tex.current)
      update()
      dispose = () => {
        room.current = null
        dprMedia?.removeEventListener('change', onDprChange)
        dprMedia = null
        observer.disconnect()
        cancelCamera()
        uniforms.focusMask.value?.dispose()
        controls.dispose()
        canvas.removeEventListener('webglcontextlost', onContextLost)
        canvas.removeEventListener('webglcontextrestored', onContextRestored)
        canvas.removeEventListener('pointerdown', down, true)
        canvas.removeEventListener('pointerup', up)
        canvas.removeEventListener('pointermove', move)
        canvas.removeEventListener('pointercancel', stopDrag)
        canvas.removeEventListener('lostpointercapture', stopDrag)
        release(model)
        atlasTexture?.dispose()
        renderer?.dispose()
        renderer?.forceContextLoss()
        canvas.remove()
      }
    })().catch((e) => {
      if (live) {
        setError(String(e))
        onError?.(String(e))
      }
    })
    return () => {
      live = false
      dispose()
    }
  }, [info.scene?.model_url, info.scene?.model_sha256, info.catalog, side, overlayPath, approximateArtwork, contextNonce])
  return (
    <div className="fl-real-scene" ref={mount}>
      {(error || !info.scene?.model_url) && (
        <div className="studio-empty">
          {error
            ? '3D 车壳读取失败 · ' + error
            : info.error
              ? info.error
              : info.phase === 'reading_modelbin' ? '正在解码本机车型网格'
              : info.phase === 'encoding_glb' ? '正在转换 3D 车壳' : '正在载入车壳'}
        </div>
      )}
    </div>
  )
}
