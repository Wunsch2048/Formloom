/**
 * Formloom Commercial Automotive Black-Box Photo Studio Engine (v4):
 *
 * Three zero-dependency procedural lighting presets (<12 MB VRAM, 0% idle GPU, zero external HDRI/GLB):
 * 1. 'area'  (面性天幕 · Default):
 *    - Infinite dark black-box studio void (zero harsh wall horizon, zero feeling of narrowness)
 *    - Velvety honed micro-cement floor illuminated by a smooth centered light pool melting seamlessly into dark void
 *    - Overhead dark-anodized industrial box-truss gantry rig (2 instanced draw calls, catches subtle silver rim glints)
 *    - Suspended monolithic photographic silk-diffuser area softbox + matched broad creamy PMREM reflections
 * 2. 'frame' (条形灯框):
 *    - Same infinite black-box studio & overhead box-truss rig
 *    - Suspended razor-clean hollow rectangular luminous LED light-frame + soft photographic halo (zero Bloom pass!)
 *    - Subtle reflected rectangular floor sheen on the satin micro-cement + crisp sculptural linear PMREM highlights
 * 3. 'cove'  (纯净影棚):
 *    - Distraction-free seamless infinity-cove cyclorama sweep for pure decal/color inspection
 *
 * Shared across all presets:
 * - Single-frame static real-car PCFSoftShadowMap ground shadow (`autoUpdate = false` -> 0.00 ms orbit cost!)
 *   layered with a soft wide ambient-occlusion underbody pool
 * - Smooth camera-elevation auto-fade on overhead truss & light rigs so Top / Glass_Top views are 100% unobstructed
 * - Light area/frame share a skylit concrete atrium, with a reflective pool and a raised stone turntable
 */
import * as T from 'three'

export type StudioTheme = 'dark' | 'light'
export type StudioPreset = 'area' | 'frame' | 'cove' | 'daylight' | 'sunset' | 'neon'

export interface StudioPresetOption {
  id: StudioPreset
  label: string
  hint: string
  group: 'studio' | 'outdoor'
  swatch: string
}

export const STUDIO_PRESETS: StudioPresetOption[] = [
  { id: 'area', label: '面性天幕', hint: '柔光大顶棚 · 默认精修', group: 'studio', swatch: 'linear-gradient(135deg,#2a3140,#e6eef9)' },
  { id: 'frame', label: '条形灯框', hint: '锐利线光 · 检曲面折线', group: 'studio', swatch: 'linear-gradient(135deg,#171b24,#9ab4d8)' },
  { id: 'cove', label: '纯净影棚', hint: '无干扰纯底 · 校色对缝', group: 'studio', swatch: 'linear-gradient(135deg,#353a44,#c4ccd8)' },
  { id: 'daylight', label: '晴空正午', hint: '强直射日光 · 验浅色过曝', group: 'outdoor', swatch: 'linear-gradient(135deg,#3b82f6,#dbeafe)' },
  { id: 'sunset', label: '黄昏落日', hint: '暖金低斜光 · 验珠光变色', group: 'outdoor', swatch: 'linear-gradient(135deg,#4c1d95,#f97316)' },
  { id: 'neon', label: '首都高霓虹', hint: '青粉双霓虹 · 验夜拍质感', group: 'outdoor', swatch: 'linear-gradient(135deg,#06b6d4,#ec4899)' },
]

export function isOutdoorPreset(preset: StudioPreset): boolean {
  return preset === 'daylight' || preset === 'sunset' || preset === 'neon'
}

// Distances in bounding-sphere radii. Keep the full orbit and pan inside the walls.
export const ATRIUM_MAX_ORBIT = 6.1
export const STUDIO_MAX_PAN = 1.15

export interface StudioRig {
  readonly envTarget: T.WebGLRenderTarget
  lights: T.Group
  shadowPlane: T.Mesh
  backdropColor: T.Color
  setTheme: (theme: StudioTheme) => void
  setPreset: (preset: StudioPreset) => void
  fitToVehicle: (bounds: T.Box3) => void
  updateCamera: (camera: T.Camera) => void
  bakeShadow: () => void
  onContextRestored: () => void
  dispose: () => void
}

interface StudioPalette {
  // Infinite Black-Box / Daylight Stage ('area' & 'frame')
  voidTop: number
  voidMid: number
  voidHorizon: number
  stageFloorColor: number
  stageFloorRoughness: number
  stageFloorMetalness: number
  stageFloorEnvIntensity: number
  stagePoolCenterGain: number
  stagePoolOuterGain: number
  stageFrameReflectStrength: number
  stageFrameReflectColor: number
  trussColor: number
  trussMetalness: number
  trussRoughness: number
  trussEnvIntensity: number
  rigHousingColor: number
  rigLightColor: number
  rigHaloColor: number
  rigHaloOpacity: number

  // Infinity Cove ('cove')
  coveCenter: number
  coveMid: number
  coveEdge: number
  coveFloor: number
  coveFloorColor: number
  coveFloorRoughness: number
  coveFloorMetalness: number
  coveFloorEnvIntensity: number
  softboxColor: number
  softboxOpacity: number

  // Shared Neutral Lighting & Grounding Shadows
  exposure: number
  hemiSky: number
  hemiGround: number
  hemiIntensity: number
  keyIntensity: number
  fillIntensity: number
  rimIntensity: number
  topShadowLightIntensity: number
  aoShadowOpacity: number
  castShadowColor: number
  castShadowOpacity: number
}

const PALETTES: Record<StudioTheme, StudioPalette> = {
  // Commercial Black-Box Automotive Photo Studio (deep obsidian surround, silky satin concrete pool, neutral white lights)
  dark: {
    voidTop: 0x040507,
    voidMid: 0x06070a,
    voidHorizon: 0x080a0e,
    stageFloorColor: 0x14171d,
    stageFloorRoughness: 0.52,
    stageFloorMetalness: 0.09,
    stageFloorEnvIntensity: 0.32,
    stagePoolCenterGain: 1.04,
    stagePoolOuterGain: 0.04,
    stageFrameReflectStrength: 0.14,
    stageFrameReflectColor: 0xdbe3f0,
    trussColor: 0x2c3240,
    trussMetalness: 0.86,
    trussRoughness: 0.3,
    trussEnvIntensity: 1.75,
    rigHousingColor: 0x12151b,
    rigLightColor: 0xf7f9fd,
    rigHaloColor: 0xe6eef9,
    rigHaloOpacity: 0.36,

    coveCenter: 0x262930,
    coveMid: 0x1a1d22,
    coveEdge: 0x101216,
    coveFloor: 0x181b20,
    coveFloorColor: 0x191c22,
    coveFloorRoughness: 0.64,
    coveFloorMetalness: 0.04,
    coveFloorEnvIntensity: 0.24,
    softboxColor: 0xf4f7fb,
    softboxOpacity: 0.88,

    exposure: 1.05,
    hemiSky: 0xf4f7fc,
    hemiGround: 0x1c2027,
    hemiIntensity: 0.52,
    keyIntensity: 0.0,
    fillIntensity: 0.0,
    rimIntensity: 0.0,
    topShadowLightIntensity: 0.0,
    aoShadowOpacity: 1.0,
    castShadowColor: 0x030406,
    castShadowOpacity: 0.0,
  },
  // Architectural Daylight Concrete Studio (calm honed cool-gray concrete + negative-fill carpaint contrast, zero plastic glare)
  light: {
    voidTop: 0x767e8c,
    voidMid: 0x8b93a1,
    voidHorizon: 0x9ca4b2,
    stageFloorColor: 0x6c7482,
    stageFloorRoughness: 0.42,
    stageFloorMetalness: 0.05,
    stageFloorEnvIntensity: 0.48,
    stagePoolCenterGain: 1.18,
    stagePoolOuterGain: 0.48,
    stageFrameReflectStrength: 0.09,
    stageFrameReflectColor: 0xf4f7fc,
    trussColor: 0x454d5b,
    trussMetalness: 0.68,
    trussRoughness: 0.34,
    trussEnvIntensity: 1.05,
    rigHousingColor: 0x4e5665,
    rigLightColor: 0xf8fafd,
    rigHaloColor: 0xffffff,
    rigHaloOpacity: 0.26,

    coveCenter: 0xd6dce6,
    coveMid: 0xc0c7d4,
    coveEdge: 0xa4acb9,
    coveFloor: 0xb6becb,
    coveFloorColor: 0x9aa2b0,
    coveFloorRoughness: 0.64,
    coveFloorMetalness: 0.03,
    coveFloorEnvIntensity: 0.34,
    softboxColor: 0xffffff,
    softboxOpacity: 0.94,

    exposure: 1.03,
    hemiSky: 0xf4f7fc,
    hemiGround: 0x242830,
    hemiIntensity: 0.64,
    keyIntensity: 0.0,
    fillIntensity: 0.0,
    rimIntensity: 0.0,
    topShadowLightIntensity: 0.0,
    aoShadowOpacity: 0.96,
    castShadowColor: 0x0d1118,
    castShadowOpacity: 0.0,
  },
}

/**
 * Analytic HDR automotive studio reflection & diffuse-irradiance radiance field (baked once per theme/preset into PMREM):
 * - Broad, continuous overhead silk softbox canopy (zero fragmented thin bars or fender ring artifacts)
 * - Asymmetric front-key luminance bias so white carpaint, bumpers & vents sculpt naturally in 3D with zero pinhole dots
 * - Clean dark negative-fill beltline so side windows stay smoky/clear and colored lacquer keeps deep liquid contrast
 * - Smooth wrap-around cyclorama horizon bounce to light forged wheel spokes, machined rim lips & lower rocker creases
 */
const STUDIO_REFLECTIONS = /* glsl */ `
varying vec3 vRay;
uniform float uNight;
uniform float uFrame;
uniform float uCove;
uniform float uSceneMode;

float strip(float x, float halfWidth, float feather) {
  return 1.0 - smoothstep(halfWidth, halfWidth + feather, abs(x));
}

void main() {
  vec3 d = normalize(vRay);

  if (uSceneMode > 0.5) {
    vec3 col = vec3(0.0);
    if (uSceneMode < 1.5) {
      // 1: Crisp Midday Daylight Sky ('daylight') — high sun key + azure zenith + asphalt bounce
      float up = clamp(d.y, 0.0, 1.0);
      vec3 zenith = vec3(0.24, 0.50, 0.94);
      vec3 horizon = vec3(0.86, 0.93, 1.0);
      vec3 sky = mix(horizon, zenith, pow(up, 0.58));
      float haze = exp(-pow(abs(d.y) / 0.14, 2.0));
      sky += vec3(0.24, 0.26, 0.28) * haze;
      vec3 sunDir = normalize(vec3(-0.36, 0.84, 0.40));
      float sunDot = max(dot(d, sunDir), 0.0);
      sky += vec3(1.0, 0.97, 0.91) * (12.0 * pow(sunDot, 180.0) + 1.55 * pow(sunDot, 12.0));
      // Subtle high-altitude soft cloud bands
      float cloudBand = smoothstep(0.16, 0.42, d.y) * (1.0 - smoothstep(0.48, 0.72, d.y));
      sky += vec3(0.32, 0.35, 0.40) * cloudBand * (0.5 + 0.5 * sin(d.x * 5.0 + d.z * 3.2));
      vec3 ground = mix(vec3(0.38, 0.40, 0.43), vec3(0.18, 0.20, 0.23), clamp(-d.y, 0.0, 1.0));
      col = mix(ground, sky, smoothstep(-0.04, 0.04, d.y));
    } else if (uSceneMode < 2.5) {
      // 2: Golden Hour Sunset ('sunset') — indigo twilight zenith + coral/amber horizon + low golden sun
      float up = clamp(d.y, 0.0, 1.0);
      vec3 zenith = vec3(0.11, 0.12, 0.28);
      vec3 midSky = vec3(0.76, 0.34, 0.34);
      vec3 glowHoriz = vec3(1.55, 0.76, 0.30);
      vec3 sky = mix(glowHoriz, midSky, smoothstep(0.0, 0.24, up));
      sky = mix(sky, zenith, smoothstep(0.18, 0.78, up));
      vec3 sunDir = normalize(vec3(-0.76, 0.22, 0.61));
      float sunDot = max(dot(d, sunDir), 0.0);
      sky += vec3(1.0, 0.68, 0.32) * (15.0 * pow(sunDot, 140.0) + 2.4 * pow(sunDot, 9.0));
      vec3 oppDir = normalize(vec3(0.76, 0.18, -0.61));
      float oppDot = max(dot(d, oppDir), 0.0);
      sky += vec3(0.26, 0.30, 0.56) * pow(oppDot, 3.0) * 0.55;
      vec3 ground = mix(vec3(0.24, 0.16, 0.15), vec3(0.06, 0.05, 0.07), clamp(-d.y, 0.0, 1.0));
      col = mix(ground, sky, smoothstep(-0.05, 0.05, d.y));
    } else {
      // 3: Shuto Expressway Neon Night ('neon') — cyan & magenta highway strips + sodium tunnel lamps
      vec3 nightBase = mix(vec3(0.035, 0.045, 0.075), vec3(0.012, 0.015, 0.028), clamp(abs(d.y), 0.0, 1.0));
      col = nightBase;
      // Left-flank electric cyan neon ribbon + upper reflection bar
      float cyanRibbon = strip(d.y - 0.14, 0.065, 0.055) * smoothstep(-0.1, 0.75, -d.x);
      float cyanTop = strip(d.y - 0.52, 0.045, 0.04) * smoothstep(-0.2, 0.65, -d.x + 0.3 * d.z);
      col += vec3(0.14, 2.05, 2.75) * (cyanRibbon * 1.15 + cyanTop * 0.75);
      // Right-flank Tokyo magenta-crimson neon billboard strips
      float magRibbon = strip(d.y - 0.16, 0.075, 0.06) * smoothstep(-0.1, 0.75, d.x);
      float magHigh = strip(d.y - 0.44, 0.04, 0.04) * smoothstep(0.0, 0.8, d.x - 0.25 * d.z);
      col += vec3(2.55, 0.24, 1.05) * (magRibbon * 1.05 + magHigh * 0.72);
      // Overhead amber sodium highway lamps (crisp specular sweeps along roof & hood)
      if (d.y > 0.02) {
        vec2 sp = d.xz / d.y;
        float lane = strip(abs(sp.x) - 0.42, 0.06, 0.035);
        float dash = smoothstep(0.25, 0.75, cos(sp.y * 2.8));
        col += vec3(2.35, 1.35, 0.46) * lane * (0.35 + 0.65 * dash) * smoothstep(0.02, 0.25, d.y);
      }
      // Wet asphalt colored bounce underneath
      float wet = 1.0 - smoothstep(-0.35, 0.0, d.y);
      col += wet * mix(vec3(0.05, 0.28, 0.38), vec3(0.34, 0.05, 0.18), smoothstep(-0.5, 0.5, d.x));
    }
    gl_FragColor = vec4(col, 1.0);
    return;
  }

  vec2 h = abs(d.xz);
  float night = uNight;
  float side = smoothstep(0.28, 0.78, h.x);

  // Directional 3D key-side studio sky dome (drives smooth X/Y/Z normal shading via PMREM irradiance)
  vec3 keyDir = normalize(vec3(-0.42, 0.76, 0.48));
  float keyBias = clamp(dot(d, keyDir), 0.0, 1.0);

  // Quiet dark negative-fill surround + subtle upper architectural dome
  float radiance = mix(0.032, 0.014, night);
  radiance += mix(0.26, 0.16, night) * smoothstep(0.04, 0.96, d.y) * (0.62 + 0.72 * keyBias);

  // Overhead primary luminaire projected onto ceiling plane (continuous & clean, zero broken neon strips)
  if (d.y > 0.001) {
    vec2 sp = d.xz / d.y;
    vec2 p = abs(sp);
    float keyTilt = 0.86 + 0.28 * clamp(-sp.x * 0.42 + sp.y * 0.34 + 0.45, 0.0, 1.0);
    float overhead = 0.0;

    if (uCove > 0.5) {
      // Twin wide parallel photography softboxes
      overhead = mix(3.25, 2.85, night) * strip(p.x - 0.36, 0.18, 0.085) * strip(p.y, 1.04, 0.12);
    } else if (uFrame > 0.5) {
      // Crisp hollow rectangular LED light-frame + soft silk halo
      float box = max(p.x - 0.46, p.y - 0.96);
      overhead = mix(7.4, 8.2, night) * strip(box, 0.048, 0.016);
      overhead += mix(0.56, 0.42, night) * strip(box, 0.09, 0.24);
    } else {
      // Monolithic silk-diffuser canopy ('area') with natural edge tension and broad hood/windshield coverage
      float canopy = strip(p.x, mix(0.74, 0.68, night), 0.085) * strip(p.y, mix(1.34, 1.26, night), 0.11);
      float silkTension = 0.80 + 0.25 * smoothstep(0.16, 0.68, max(p.x, p.y * 0.54));
      overhead = mix(2.95, 2.55, night) * canopy * silkTension * keyTilt;
      overhead += mix(0.42, 0.26, night) * strip(p.x, 1.08, 0.48) * strip(p.y, 1.65, 0.52) * keyTilt;
    }
    radiance += overhead;
  }

  // Gentle upper-shoulder architectural cove fill (leaves the mid-window beltline dark & zebra-free)
  float upperFlank = smoothstep(0.30, 0.54, d.y) * (1.0 - smoothstep(0.60, 0.78, d.y));
  radiance += upperFlank * mix(0.52, 0.34, night) * (0.65 + 0.55 * side) * (1.0 - 0.45 * uFrame);

  // Single continuous low horizon cyclorama / rocker & wheel-spoke reflector band
  float horizonBand = smoothstep(-0.34, -0.09, d.y) * (1.0 - smoothstep(-0.01, 0.10, d.y));
  float wrap = 0.74 + 0.36 * side;
  float frontKey = 0.84 + 0.32 * clamp(-d.x * 0.45 + d.z * 0.45 + 0.5, 0.0, 1.0);
  radiance += horizonBand * mix(1.42, 1.16, night) * wrap * frontKey * mix(1.0, 0.78, uCove);

  // Subtle satin floor bounce
  radiance += mix(0.12, 0.055, night) * smoothstep(-0.06, -0.88, d.y);

  gl_FragColor = vec4(vec3(0.985, 0.993, 1.0) * radiance, 1.0);
}
`

function buildStudioEnv(
  renderer: T.WebGLRenderer,
  theme: StudioTheme,
  preset: StudioPreset,
): T.WebGLRenderTarget {
  const pmrem = new T.PMREMGenerator(renderer)
  const scene = new T.Scene()
  const capture = new T.Mesh(
    new T.BoxGeometry(8, 8, 8),
    new T.ShaderMaterial({
      side: T.BackSide,
      uniforms: {
        uNight: { value: theme === 'dark' ? 1 : 0 },
        uFrame: { value: preset === 'frame' ? 1 : 0 },
        uCove: { value: preset === 'cove' ? 1 : 0 },
        uSceneMode: {
          value: preset === 'daylight' ? 1 : preset === 'sunset' ? 2 : preset === 'neon' ? 3 : 0,
        },
      },
      vertexShader: `
        varying vec3 vRay;
        void main() {
          vRay = position;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: STUDIO_REFLECTIONS,
    }),
  )
  scene.add(capture)
  try {
    return pmrem.fromScene(scene, 0.0)
  } finally {
    capture.geometry.dispose()
    capture.material.dispose()
    pmrem.dispose()
  }
}

/**
 * Broad velvety ambient-occlusion underbody pool (layered subtly beneath the real-car static shadow).
 */
function createContactShadowTexture(): T.CanvasTexture {
  const size = 512
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')!
  ctx.clearRect(0, 0, size, size)

  const cx = size * 0.5
  const cy = size * 0.5

  const outer = ctx.createRadialGradient(cx, cy, size * 0.06, cx, cy, size * 0.49)
  outer.addColorStop(0.0, 'rgba(0, 0, 0, 0.72)')
  outer.addColorStop(0.44, 'rgba(0, 0, 0, 0.38)')
  outer.addColorStop(0.76, 'rgba(0, 0, 0, 0.08)')
  outer.addColorStop(1.0, 'rgba(0, 0, 0, 0.0)')
  ctx.fillStyle = outer
  ctx.fillRect(0, 0, size, size)

  ctx.save()
  ctx.translate(cx, cy)
  ctx.scale(0.64, 0.9)
  const core = ctx.createRadialGradient(0, 0, size * 0.04, 0, 0, size * 0.36)
  core.addColorStop(0.0, 'rgba(0, 0, 0, 0.56)')
  core.addColorStop(0.64, 'rgba(0, 0, 0, 0.22)')
  core.addColorStop(1.0, 'rgba(0, 0, 0, 0.0)')
  ctx.fillStyle = core
  ctx.beginPath()
  ctx.arc(0, 0, size * 0.36, 0, Math.PI * 2)
  ctx.fill()
  ctx.restore()

  const tex = new T.CanvasTexture(canvas)
  tex.colorSpace = T.SRGBColorSpace
  tex.needsUpdate = true
  return tex
}

/**
 * Seamless tileable 512x512 honed studio concrete roughness map (organic trowel clouding + fine mineral grain).
 */
function createMicroCementRoughnessTexture(): T.CanvasTexture {
  const size = 512
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')!
  const img = ctx.createImageData(size, size)
  const data = img.data

  const makeGrid = (n: number, initSeed: number) => {
    let s = initSeed
    const g = new Float32Array(n * n)
    for (let i = 0; i < g.length; i++) {
      s = (s * 16807) % 2147483647
      g[i] = (s - 1) / 2147483646
    }
    return { n, g }
  }
  const samplePeriodic = (grid: { n: number; g: Float32Array }, u: number, v: number) => {
    const { n, g } = grid
    const fx = u * n
    const fy = v * n
    const x0 = Math.floor(fx) % n
    const y0 = Math.floor(fy) % n
    const x1 = (x0 + 1) % n
    const y1 = (y0 + 1) % n
    const tx = fx - Math.floor(fx)
    const ty = fy - Math.floor(fy)
    const sx = tx * tx * (3 - 2 * tx)
    const sy = ty * ty * (3 - 2 * ty)
    const a = g[y0 * n + x0]
    const b = g[y0 * n + x1]
    const c = g[y1 * n + x0]
    const d = g[y1 * n + x1]
    return (a + (b - a) * sx) * (1 - sy) + (c + (d - c) * sx) * sy
  }

  const oct1 = makeGrid(7, 1337)
  const oct2 = makeGrid(18, 7919)
  const oct3 = makeGrid(44, 31337)

  let grainSeed = 9973
  const nextRand = () => {
    grainSeed = (grainSeed * 16807) % 2147483647
    return (grainSeed - 1) / 2147483646
  }

  for (let y = 0; y < size; y++) {
    const v = y / size
    for (let x = 0; x < size; x++) {
      const u = x / size
      const cloud =
        samplePeriodic(oct1, u, v) * 0.56 +
        samplePeriodic(oct2, u, v) * 0.28 +
        samplePeriodic(oct3, u, v) * 0.16
      const fine = (nextRand() - 0.5) * 0.075
      const val = Math.max(0.58, Math.min(1.0, 0.65 + cloud * 0.35 + fine))
      const byte = Math.round(val * 255)
      const idx = (y * size + x) * 4
      data[idx] = byte
      data[idx + 1] = byte
      data[idx + 2] = byte
      data[idx + 3] = 255
    }
  }
  ctx.putImageData(img, 0, 0)

  const tex = new T.CanvasTexture(canvas)
  tex.wrapS = T.RepeatWrapping
  tex.wrapT = T.RepeatWrapping
  tex.repeat.set(11, 11)
  tex.anisotropy = 4
  tex.needsUpdate = true
  return tex
}

/**
 * Matte-satin seamless vinyl sweep roughness map for Infinity Cove ('cove').
 */
function createStudioFloorRoughnessTexture(): T.CanvasTexture {
  const size = 256
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')!
  const img = ctx.createImageData(size, size)
  const data = img.data

  let seed = 4201
  const rand = () => {
    seed = (seed * 16807) % 2147483647
    return (seed - 1) / 2147483646
  }
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4
      const soft = Math.sin((x / size) * Math.PI * 2) * 3 + Math.cos((y / size) * Math.PI * 2) * 3
      const grain = (rand() - 0.5) * 10
      const v = Math.max(198, Math.min(242, Math.round(220 + soft + grain)))
      data[idx] = v
      data[idx + 1] = v
      data[idx + 2] = v
      data[idx + 3] = 255
    }
  }
  ctx.putImageData(img, 0, 0)

  const tex = new T.CanvasTexture(canvas)
  tex.wrapS = T.RepeatWrapping
  tex.wrapT = T.RepeatWrapping
  tex.repeat.set(14, 14)
  tex.needsUpdate = true
  return tex
}

/**
 * Monolithic silk-diffuser overhead area softbox texture (creamy butterfly-scrim luminance rolloff like Image 1 & 3).
 */
function createMonolithSoftboxTexture(): T.CanvasTexture {
  const w = 512
  const h = 256
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')!

  // Softly shaded silk base (slightly warmer-bright center, delicate natural scrim falloff toward edges)
  ctx.fillStyle = '#dde2ea'
  ctx.fillRect(0, 0, w, h)

  const grad = ctx.createRadialGradient(w * 0.5, h * 0.5, 16, w * 0.5, h * 0.5, w * 0.56)
  grad.addColorStop(0.0, 'rgba(255, 255, 255, 1.0)')
  grad.addColorStop(0.48, 'rgba(252, 253, 255, 0.96)')
  grad.addColorStop(0.82, 'rgba(232, 237, 244, 0.78)')
  grad.addColorStop(1.0, 'rgba(196, 204, 216, 0.45)')
  ctx.fillStyle = grad
  ctx.fillRect(0, 0, w, h)

  // Very subtle architectural inner seam vignette right inside the aluminum frame
  ctx.strokeStyle = 'rgba(20, 24, 32, 0.28)'
  ctx.lineWidth = 6
  ctx.strokeRect(3, 3, w - 6, h - 6)

  const tex = new T.CanvasTexture(canvas)
  tex.colorSpace = T.SRGBColorSpace
  tex.needsUpdate = true
  return tex
}

/**
 * Zero-cost soft photographic bloom halo texture for the suspended light rig (no heavy Bloom post-process pass!).
 */
function createSoftHaloTexture(hollowFrame: boolean): T.CanvasTexture {
  const w = 256
  const h = 256
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')!
  ctx.clearRect(0, 0, w, h)

  if (hollowFrame) {
    // Soft glowing rectangle ring halo hugging the 4 luminous frame bars
    ctx.save()
    ctx.filter = 'blur(14px)'
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)'
    ctx.lineWidth = 14
    ctx.strokeRect(36, 36, w - 72, h - 72)
    ctx.restore()
  } else {
    // Broad soft atmospheric halo hugging the monolithic area panel
    const grad = ctx.createRadialGradient(w / 2, h / 2, w * 0.14, w / 2, h / 2, w * 0.5)
    grad.addColorStop(0.0, 'rgba(255, 255, 255, 0.88)')
    grad.addColorStop(0.58, 'rgba(255, 255, 255, 0.44)')
    grad.addColorStop(0.85, 'rgba(255, 255, 255, 0.10)')
    grad.addColorStop(1.0, 'rgba(255, 255, 255, 0.0)')
    ctx.fillStyle = grad
    ctx.fillRect(0, 0, w, h)
  }

  const tex = new T.CanvasTexture(canvas)
  tex.colorSpace = T.SRGBColorSpace
  tex.needsUpdate = true
  return tex
}

/**
 * Seamless tileable 512x512 board-formed architectural concrete texture (Tadao Ando style):
 * - Crisp horizontal formwork plank courses with subtle plank-to-plank mineral tonal variation
 * - Fine cast-concrete surface pitting & faint vertical timber grain
 * - Minimalist architectural tie-rod cone dimples aligned cleanly along courses
 */
function createConcreteFormworkTexture(): T.CanvasTexture {
  const size = 512
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')!

  // Base calm concrete value
  ctx.fillStyle = '#c4c9d1'
  ctx.fillRect(0, 0, size, size)

  let seed = 6151
  const rand = () => {
    seed = (seed * 16807) % 2147483647
    return (seed - 1) / 2147483646
  }

  // 8 horizontal formwork courses (64px each) with subtle mineral variation
  const courses = 8
  const courseH = size / courses
  for (let r = 0; r < courses; r++) {
    const y = r * courseH
    const shade = 190 + Math.round((rand() - 0.5) * 7)
    ctx.fillStyle = `rgb(${shade}, ${shade + 2}, ${shade + 5})`
    ctx.fillRect(0, y, size, courseH)

    // Subtle horizontal board-grain mottling inside each course
    for (let s = 0; s < 5; s++) {
      const sy = y + rand() * courseH
      const sh = 3 + rand() * 8
      const alpha = 0.022 + rand() * 0.024
      ctx.fillStyle = rand() > 0.5 ? `rgba(255,255,255,${alpha})` : `rgba(30,36,46,${alpha})`
      ctx.fillRect(0, sy, size, sh)
    }

    // Crisp horizontal formwork seam joint
    ctx.fillStyle = 'rgba(26, 31, 40, 0.24)'
    ctx.fillRect(0, y, size, 1.6)
    ctx.fillStyle = 'rgba(255, 255, 255, 0.10)'
    ctx.fillRect(0, y + 1.6, size, 1.0)

    // Subtle staggered vertical panel joint
    const vx = ((r % 2) * 0.5 + 0.25) * size
    ctx.fillStyle = 'rgba(26, 31, 40, 0.16)'
    ctx.fillRect(vx, y, 1.4, courseH)

    // Classic architectural formwork tie-rod cone dimples (4 per panel)
    for (let k = 0; k < 4; k++) {
      const tx = (k + 0.5) * (size / 4)
      const ty = y + courseH * 0.5
      ctx.fillStyle = 'rgba(20, 25, 34, 0.35)'
      ctx.beginPath()
      ctx.arc(tx, ty, 3.2, 0, Math.PI * 2)
      ctx.fill()
      ctx.fillStyle = 'rgba(255, 255, 255, 0.14)'
      ctx.beginPath()
      ctx.arc(tx, ty + 1.0, 1.2, 0, Math.PI * 2)
      ctx.fill()
    }
  }

  // Fine mineral concrete grain overlay
  const img = ctx.getImageData(0, 0, size, size)
  const d = img.data
  for (let i = 0; i < d.length; i += 4) {
    const n = (rand() - 0.5) * 24
    d[i] = Math.max(0, Math.min(255, d[i] + n))
    d[i + 1] = Math.max(0, Math.min(255, d[i + 1] + n))
    d[i + 2] = Math.max(0, Math.min(255, d[i + 2] + n))
  }
  ctx.putImageData(img, 0, 0)

  const tex = new T.CanvasTexture(canvas)
  tex.wrapS = T.RepeatWrapping
  tex.wrapT = T.RepeatWrapping
  tex.colorSpace = T.SRGBColorSpace
  tex.anisotropy = 4
  tex.needsUpdate = true
  return tex
}

/**
 * Classic diffused softbox panel texture for Infinity Cove ('cove').
 */
function createCoveSoftboxTexture(): T.CanvasTexture {
  const w = 256
  const h = 128
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')!
  ctx.clearRect(0, 0, w, h)

  const grad = ctx.createRadialGradient(w / 2, h / 2, 10, w / 2, h / 2, w * 0.52)
  grad.addColorStop(0.0, 'rgba(255, 255, 255, 0.96)')
  grad.addColorStop(0.55, 'rgba(255, 255, 255, 0.74)')
  grad.addColorStop(0.84, 'rgba(255, 255, 255, 0.16)')
  grad.addColorStop(1.0, 'rgba(255, 255, 255, 0.0)')
  ctx.fillStyle = grad
  ctx.fillRect(0, 0, w, h)

  ctx.fillStyle = 'rgba(255, 255, 255, 0.90)'
  ctx.beginPath()
  ctx.roundRect(20, 16, w - 40, h - 32, 8)
  ctx.fill()

  const tex = new T.CanvasTexture(canvas)
  tex.colorSpace = T.SRGBColorSpace
  tex.needsUpdate = true
  return tex
}

/* ============================================================================
   Procedural Overhead Industrial Box-Truss Builder (1 single InstancedMesh!)
   ============================================================================ */

interface TrussBarSpec {
  p1: [number, number, number]
  p2: [number, number, number]
  radius: number
}

function buildBoxTrussSpecs(
  spanX: number,
  spanZ: number,
  baseY: number,
  trussSize: number,
  chordR: number,
  braceR: number,
): TrussBarSpec[] {
  const bars: TrussBarSpec[] = []
  const halfT = trussSize * 0.5
  const segLen = trussSize * 1.18

  // Helper: add a 4-chord aluminum box truss along X or Z
  const addTrussRun = (axis: 'x' | 'z', fixedCoord: number, len: number) => {
    const start = -len * 0.5
    const end = len * 0.5
    const segs = Math.max(4, Math.round(len / segLen))
    const step = len / segs

    const pt = (along: number, dy: number, dPerp: number): [number, number, number] =>
      axis === 'z' ? [fixedCoord + dPerp, baseY + dy, along] : [along, baseY + dy, fixedCoord + dPerp]

    // 4 main parallel longitudinal chord rails
    const corners: [number, number][] = [
      [-halfT, -halfT],
      [halfT, -halfT],
      [-halfT, halfT],
      [halfT, halfT],
    ]
    for (const [dy, dp] of corners) {
      bars.push({ p1: pt(start, dy, dp), p2: pt(end, dy, dp), radius: chordR })
    }

    // Alternating diagonal zig-zag lacing braces on both vertical faces + bottom face
    for (let i = 0; i < segs; i++) {
      const a0 = start + i * step
      const a1 = a0 + step
      const flip = i % 2 === 0
      // Side face -halfT
      bars.push({
        p1: pt(a0, flip ? -halfT : halfT, -halfT),
        p2: pt(a1, flip ? halfT : -halfT, -halfT),
        radius: braceR,
      })
      // Side face +halfT
      bars.push({
        p1: pt(a0, flip ? halfT : -halfT, halfT),
        p2: pt(a1, flip ? -halfT : halfT, halfT),
        radius: braceR,
      })
      // Bottom horizontal diagonal brace (super crisp when glimpsed from low hero angles!)
      bars.push({
        p1: pt(a0, -halfT, flip ? -halfT : halfT),
        p2: pt(a1, -halfT, flip ? halfT : -halfT),
        radius: braceR * 0.9,
      })
    }
  }

  // Grand overhead commercial studio gantry grid (2 long runs flanking car + 2 wide cross runs)
  const longLen = spanZ * 2.45
  const crossLen = spanX * 2.55
  addTrussRun('z', -spanX, longLen)
  addTrussRun('z', spanX, longLen)
  addTrussRun('x', -spanZ, crossLen)
  addTrussRun('x', spanZ, crossLen)

  return bars
}

function populateBarInstancedMesh(mesh: T.InstancedMesh, specs: TrussBarSpec[], offset: T.Vector3): void {
  const up = new T.Vector3(0, 1, 0)
  const v1 = new T.Vector3()
  const v2 = new T.Vector3()
  const mid = new T.Vector3()
  const dir = new T.Vector3()
  const quat = new T.Quaternion()
  const scale = new T.Vector3()
  const mat = new T.Matrix4()

  const count = Math.min(specs.length, mesh.instanceMatrix.count)
  mesh.count = count
  for (let i = 0; i < count; i++) {
    const s = specs[i]
    v1.set(s.p1[0] + offset.x, s.p1[1] + offset.y, s.p1[2] + offset.z)
    v2.set(s.p2[0] + offset.x, s.p2[1] + offset.y, s.p2[2] + offset.z)
    dir.subVectors(v2, v1)
    const len = dir.length()
    if (len < 1e-4) continue
    mid.addVectors(v1, v2).multiplyScalar(0.5)
    dir.multiplyScalar(1 / len)
    quat.setFromUnitVectors(up, dir)
    scale.set(s.radius, len, s.radius)
    mat.compose(mid, quat, scale)
    mesh.setMatrixAt(i, mat)
  }
  mesh.instanceMatrix.needsUpdate = true
}

/* ============================================================================
   Shaders: Infinite Black-Box Void & Pooled Micro-Cement Stage Floor
   ============================================================================ */

const VOID_DOME_VERT = /* glsl */ `
varying vec3 vLocalDir;
void main() {
  vLocalDir = normalize(position);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`

const VOID_DOME_FRAG = /* glsl */ `
varying vec3 vLocalDir;
uniform vec3 uVoidTop;
uniform vec3 uVoidMid;
uniform vec3 uVoidHorizon;

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

void main() {
  vec3 d = normalize(vLocalDir);
  float y = d.y;
  // Smooth, seamless pitch-dark (or daylight alabaster) infinity void with zero horizon line
  float hBand = exp(-pow((y - 0.04) / 0.24, 2.0));
  vec3 col = mix(uVoidMid, uVoidTop, smoothstep(0.05, 0.78, y));
  col = mix(col, uVoidHorizon, hBand * 0.82);

  gl_FragColor = vec4(max(col, vec3(0.0)), 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  float dither = (hash12(gl_FragCoord.xy) - 0.5) / 255.0;
  gl_FragColor.rgb = clamp(gl_FragColor.rgb + dither, 0.0, 1.0);
}
`

const STAGE_FLOOR_VERT_PARS = /* glsl */ `
varying vec2 vFlStagePos;
varying vec3 vFlStageWorldPos;
`
const STAGE_FLOOR_VERT_BODY = /* glsl */ `
vFlStagePos = position.xy;
vFlStageWorldPos = (modelMatrix * vec4(position, 1.0)).xyz;
`
const STAGE_FLOOR_FRAG_PARS = /* glsl */ `
varying vec2 vFlStagePos;
varying vec3 vFlStageWorldPos;
uniform float uStageFloorRadius;
uniform float uStageReflection;
uniform vec2 uStagePoolHalfSize;
uniform vec2 uStageFrameHalfSize;
uniform float uStagePoolCenterGain;
uniform float uStagePoolOuterGain;
uniform float uStageIsFrameMode;
uniform float uStageFrameReflectStrength;
uniform vec3 uStageFrameReflectColor;
uniform vec3 uStageVoidColor;
`
const STAGE_FLOOR_COLOR_INJECT = /* glsl */ `
{
  // pMeters.x = world X, pMeters.y = -world Z (CircleGeometry rotated -PI/2 around X)
  vec2 pMeters = vFlStagePos * uStageFloorRadius;
  // Elliptical photographic overhead light pool aligned to car width & length
  vec2 q = pMeters / max(uStagePoolHalfSize, vec2(1.0));
  float dEllip = length(q);
  // Creamy smooth studio falloff: bright velvety concrete right around the car, melting gently into black void
  float pool = exp(-pow(dEllip / 1.38, 1.85));
  float broadGlow = exp(-pow(dEllip / 2.55, 2.0));
  float gain = mix(uStagePoolOuterGain, uStagePoolCenterGain, clamp(pool * 0.78 + broadGlow * 0.22, 0.0, 1.0));
  diffuseColor.rgb *= gain;
}
`
const STAGE_FLOOR_EMISSIVE_INJECT = /* glsl */ `
{
  vec2 pMeters = vFlStagePos * uStageFloorRadius;
  // Physically-grounded grazing-angle Fresnel floor reflection of the floating LED light-frame:
  // Silky specular echo at low/hero viewing angles, naturally vanishing on top-down Top view!
  if (uStageIsFrameMode > 0.5) {
    vec2 h = max(uStageFrameHalfSize, vec2(1.0));
    vec2 d = abs(pMeters) - h;
    float outside = length(max(d, vec2(0.0)));
    float inside = min(max(d.x, d.y), 0.0);
    float edgeDist = abs(outside + inside);
    vec3 viewDirW = normalize(cameraPosition - vFlStageWorldPos);
    float grazing = pow(1.0 - clamp(viewDirW.y, 0.0, 1.0), 1.9);
    float frameSheen = exp(-pow(edgeDist / 0.52, 2.0)) * uStageFrameReflectStrength * grazing;
    totalEmissiveRadiance += uStageFrameReflectColor * frameSheen;
  }
}
`
const STAGE_FLOOR_TONEMAP_PRE = /* glsl */ `
{
  vec2 pMeters = vFlStagePos * uStageFloorRadius;
  float r = length(pMeters);
  float rn = r / max(uStageFloorRadius, 1.0);
  // Seamless radial dissolve into infinite studio void (zero visible floor disc edge from any angle or zoom!)
  float dissolve = smoothstep(0.24, 0.88, rn);
  gl_FragColor.rgb = mix(gl_FragColor.rgb, uStageVoidColor, dissolve);
  gl_FragColor.a *= (1.0 - smoothstep(0.68, 0.98, rn));
}
`

/* ============================================================================
   Shaders: Brutalist Concrete Skylight Atrium (light theme)
   ============================================================================ */

const ATRIUM_WALL_VERT = /* glsl */ `
varying vec2 vUv;
varying vec3 vWorldPos;
void main() {
  vUv = uv;
  vWorldPos = (modelMatrix * vec4(position, 1.0)).xyz;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`

// The formwork canvas is sRGB. Three samples it in linear space already.
// Use one exposure for all architectural surfaces, independent of the paint lights.
const ATRIUM_SURFACE = /* glsl */ `
varying vec2 vUv;
varying vec3 vWorldPos;
uniform sampler2D uGrain;
uniform vec3 uDaylight;

float sq(float x) { return x * x; }

float mineral(vec2 p) {
  return texture2D(uGrain, p).r - 0.825;
}

void finishStone(float luminance, float cool, float opacity) {
  gl_FragColor = vec4(max(luminance, 0.0) * mix(vec3(1.0), uDaylight, cool), opacity);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  float dither = fract(52.982 * fract(dot(gl_FragCoord.xy, vec2(0.06711, 0.00584))));
  gl_FragColor.rgb += (dither - 0.5) / 255.0;
}
`

const ATRIUM_CONCRETE = /* glsl */ `
${ATRIUM_SURFACE}
uniform sampler2D uConcreteTex;
float concrete(vec2 uv, float relief) {
  float imprint = texture2D(uConcreteTex, uv).r / 0.515;
  // Overlapping pours break the repetition of the board texture.
  float cloud = mineral(uv * vec2(0.53, 0.31)) + mineral(uv.yx * 2.37) * 0.6;
  return mix(1.0, imprint, relief) + cloud * 0.54;
}
`

// Two courses of walls. The lower one sits behind a narrow, continuous
// overhang. Its only light source is a concealed slot on the +X/-Z corner.
const ATRIUM_WALL_FRAG = /* glsl */ `
${ATRIUM_CONCRETE}
uniform vec2 uTexRepeat;
uniform float uLower;
uniform float uCornerEnd;

void main() {
  vec2 uv = vUv * uTexRepeat;
  float h = vUv.y;
  float edge = min(vUv.x, 1.0 - vUv.x);
  float occlusion = mix(0.82, 1.0, smoothstep(0.0, 0.14, edge));
  float d = uCornerEnd > 0.0 ? 1.0 - vUv.x : vUv.x;
  float nearSlot = abs(uCornerEnd);
  float light;
  float relief;
  if (uLower > 0.5) {
    // The penumbra widens towards the floor, without a vertical door jamb.
    float fall = 1.0 - h;
    float penumbra = 0.018 + 0.064 * fall;
    float cone = nearSlot * (1.0 - smoothstep(0.086 - penumbra * 0.24, 0.108 + penumbra, d));
    float bounce = nearSlot * exp(-d * 10.0);
    light = 0.031 + 0.009 * fall + bounce * 0.017;
    light += cone * (0.093 + 0.15 * h * h + 0.32 * exp(-fall * 6.5));
    light *= mix(0.85, 1.0, smoothstep(0.0, 0.045, h));
    relief = 0.28 + 0.52 * cone;
  } else {
    light = 0.043 + 0.016 * smoothstep(0.0, 0.96, h);
    light *= 1.0 - 0.17 * smoothstep(0.92, 1.0, h);
    light += 0.017 * nearSlot * exp(-d * 17.0 - h * 27.0);
    relief = 0.39;
  }
  finishStone(light * occlusion * concrete(uv, relief), 0.8, 1.0);
}
`

const ATRIUM_SHAFT_FRAG = /* glsl */ `
${ATRIUM_CONCRETE}
uniform vec2 uTexRepeat;
uniform float uFade;

void main() {
  // Keep the board impressions visible even at the brightest end of the well.
  float h = vUv.y;
  float edge = min(vUv.x, 1.0 - vUv.x);
  float ao = mix(0.91, 1.0, smoothstep(0.0, 0.08, edge));
  float sun = 0.19 + 0.39 * h + 0.53 * h * h;
  float face = concrete(vUv * uTexRepeat, 1.14);
  finishStone(face * sun * ao, 1.0, uFade);
}
`

const ATRIUM_SOFFIT_FRAG = /* glsl */ `
${ATRIUM_CONCRETE}
uniform vec3 uAtriumCenter;
uniform float uHoleHalf;
uniform float uAtriumHalf;
uniform float uFade;

void main() {
  vec2 p = vWorldPos.xz - uAtriumCenter.xz;
  float dist = max(abs(p.x), abs(p.y));
  float bevel = smoothstep(0.0, 0.012, dist / uHoleHalf - 1.105);
  float shade = mix(0.029, 0.045, bevel) * (1.0 - 0.05 * smoothstep(0.62, 1.0, dist / uAtriumHalf));
  finishStone(shade * concrete(p * vec2(0.14, 0.32), 0.95), 0.86, uFade);
}
`

const ATRIUM_WATER_TERRACE_FRAG = /* glsl */ `
${ATRIUM_SURFACE}
uniform vec3 uAtriumCenter;
uniform float uAtriumSize;
uniform float uPoolHalf;
uniform float uPadRadius;
uniform float uHoleHalf;
uniform float uCeilingHeight;
uniform float uSlotHeight;
uniform float uFrameHeight;
uniform float uIsFrameMode;
uniform vec2 uFrameHalf;

void main() {
  vec2 p = vWorldPos.xz - uAtriumCenter.xz;
  float room = uAtriumSize * 0.5;
  float dist = max(abs(p.x), abs(p.y));
  float dBox = dist - uPoolHalf;
  float aa = max(fwidth(dBox) * 0.52, 0.002);
  float water = 1.0 - smoothstep(-aa, aa, dBox);
  vec2 corner = vec2(room, -room);
  float coarse = mineral(p * 0.075);
  float fine = mineral(p * 0.84);
  float stone = 1.0 + 0.79 * coarse + 0.55 * fine;
  float edge = max(dBox, 0.0);
  float terrace = 0.043 + 0.025 * exp(-edge / (uPoolHalf * 0.46)) + 0.013 * exp(-edge / 0.16);
  terrace += 0.049 * exp(-length(corner - p) / (room * 0.55));
  vec2 toward = p / room;
  float shaft = smoothstep(0.03, 0.96, toward.x - toward.y);
  terrace += 0.037 * shaft * exp(-sq((toward.x + toward.y) / 0.22));
  terrace *= stone;

  // Mirror the world-space view ray in the horizontal water plane. A low
  // roughness stretches the narrow slot reflection in the grazing direction.
  vec3 ray = reflect(normalize(vWorldPos - cameraPosition), vec3(0.0, 1.0, 0.0));
  vec2 slope = ray.xz / max(ray.y, 0.015);
  vec2 hit = p + slope * uCeilingHeight;
  float aperture = max(abs(hit.x), abs(hit.y)) / uHoleHalf;
  float fresnel = sq(1.0 - clamp(ray.y, 0.0, 1.0));
  float ripple = fine + 0.6 * mineral(p.yx * vec2(1.82, 0.45));
  float mirror = 0.014 + fresnel * 0.006;
  mirror += (0.032 + fresnel * 0.042) * (1.0 - smoothstep(0.8, 1.33, aperture + ripple * 0.62));

  vec3 slot = normalize(vec3(corner.x - p.x, uSlotHeight, corner.y - p.y));
  float lateral = ray.x * slot.z - ray.z * slot.x;
  float vertical = ray.y - slot.y;
  float strip = 1.0 - smoothstep(0.035, 0.106, abs(lateral + 0.044 * ripple));
  float blur = exp(-sq(lateral / 0.30) - sq(vertical / 0.33));
  mirror += (0.15 * strip * exp(-sq((vertical - 0.103 + ripple * 0.09) / 0.031)) + 0.025 * blur)
          * smoothstep(0.53, 0.94, dot(ray, slot));
  // Broader penumbra of the recessed light on the far lip of the basin.
  float ledge = smoothstep(0.55, 1.0, dist / uPoolHalf);
  mirror += 0.017 * blur * ledge + 0.011 * ledge * fresnel;
  // Light scattered from the shaft on shallow ripples, visible at steeper angles.
  float sheen = exp(-sq((lateral + ripple * 0.20) / 0.22) - sq((vertical - 0.33 + ripple * 0.19) / 0.13));
  mirror += 0.056 * sheen * (1.0 - 0.75 * ledge) * smoothstep(0.68, 0.96, dot(ray, slot));
  mirror *= 1.0 + ripple * 0.34;

  // Contact darkening stays local to the stone edge and the causeway.
  float gap = min(length(p) - uPadRadius, max(abs(p.x) - uPadRadius * 0.24, p.y));
  mirror *= mix(0.50, 1.0, smoothstep(0.0, 0.17, gap));
  mirror *= mix(0.78, 1.0, smoothstep(0.0, 0.09, -dBox));
  if (uIsFrameMode > 0.5) {
    vec2 fd = abs(p + slope * uFrameHeight) - uFrameHalf;
    float ring = length(max(fd, vec2(0.0))) + min(max(fd.x, fd.y), 0.0);
    mirror += (0.066 + 0.18 * fresnel) * exp(-sq(ring / 0.26));
  }
  finishStone(mix(terrace, mirror, water), mix(0.9, 0.56, water), 1.0);
}
`

const ATRIUM_PLINTH_FRAG = /* glsl */ `
${ATRIUM_SURFACE}
uniform vec3 uAtriumCenter;
uniform float uPadRadius;

void main() {
  vec2 p = vWorldPos.xz - uAtriumCenter.xz;
  float r = length(p) / uPadRadius;
  float grain = 1.0 + mineral(p * 0.17) * 0.54 + mineral(p * 1.07) * 0.54;
  float light = 0.085 + 0.028 * exp(-sq(r * 0.93));
  light += 0.005 * exp(-sq((r - 0.994) / 0.004));
  finishStone(light * grain, 0.84, 1.0);
}
`

/* ============================================================================
   Shaders: Classic Infinity Cove ('cove')
   ============================================================================ */

const COVE_DOME_FRAG = /* glsl */ `
varying vec3 vLocalDir;

uniform vec3 uCoveCenter;
uniform vec3 uCoveMid;
uniform vec3 uCoveEdge;
uniform vec3 uCoveFloor;

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

void main() {
  vec3 d = normalize(vLocalDir);
  float y = d.y;

  float coveRise = smoothstep(-0.18, 0.12, y);
  float upperFall = smoothstep(0.08, 0.72, y);
  float covePool = exp(-pow((y - 0.07) / 0.24, 2.0));

  vec3 col = mix(uCoveFloor, uCoveMid, coveRise);
  col = mix(col, uCoveEdge, upperFall);
  col = mix(col, uCoveCenter, covePool * 0.68);

  float az = atan(d.z, d.x);
  float keyWash = 0.5 + 0.5 * cos(az - 2.35);
  float softDepth = exp(-pow((y - 0.14) / 0.30, 2.0));
  col = mix(col * 0.94, mix(col, uCoveCenter, 0.28), keyWash * softDepth);

  float ceilingBounce = smoothstep(0.68, 0.99, y);
  col = mix(col, uCoveMid, ceilingBounce * 0.38);

  gl_FragColor = vec4(max(col, vec3(0.0)), 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  float dither = (hash12(gl_FragCoord.xy) - 0.5) / 255.0;
  gl_FragColor.rgb = clamp(gl_FragColor.rgb + dither, 0.0, 1.0);
}
`

const COVE_FLOOR_VERT_PARS = /* glsl */ `
varying vec3 vFlFloorLocal;
`
const COVE_FLOOR_VERT_BODY = /* glsl */ `
vFlFloorLocal = position;
`
const COVE_FLOOR_FRAG_PARS = /* glsl */ `
varying vec3 vFlFloorLocal;
uniform float uFlPoolRadius;
uniform float uFlFadeEnd;
uniform vec3 uFlCoveFloor;
`
const COVE_FLOOR_FRAG_END = /* glsl */ `
{
  float r = length(vFlFloorLocal.xy);
  float rn = r / max(uFlPoolRadius, 0.01);
  float lightPool = exp(-pow(rn / 1.55, 2.0));
  gl_FragColor.rgb *= mix(0.84, 1.10, lightPool);

  float edgeFade = 1.0 - smoothstep(uFlFadeEnd * 0.24, uFlFadeEnd, r);
  gl_FragColor.rgb = mix(uFlCoveFloor, gl_FragColor.rgb, clamp(edgeFade * 1.15, 0.0, 1.0));
  gl_FragColor.a *= edgeFade;
}
`

export function createStudioRig(
  renderer: T.WebGLRenderer,
  stage: T.Scene,
  initialTheme: StudioTheme = 'dark',
  initialPreset: StudioPreset = 'area',
): StudioRig {
  let currentTheme: StudioTheme = initialTheme
  let currentPreset: StudioPreset = initialPreset
  const pal = PALETTES[currentTheme]

  renderer.toneMapping = T.ACESFilmicToneMapping
  renderer.toneMappingExposure = pal.exposure
  renderer.outputColorSpace = T.SRGBColorSpace
  // Static single-frame real-car shadow map: autoUpdate = false => 0.00 ms shadow cost while orbiting!
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = T.PCFSoftShadowMap
  renderer.shadowMap.autoUpdate = false

  let envTarget = buildStudioEnv(renderer, currentTheme, currentPreset)
  stage.environment = envTarget.texture

  // Shared neutral automotive studio light rig
  const lights = new T.Group()
  lights.name = 'formloom-studio-lights'

  const hemi = new T.HemisphereLight(pal.hemiSky, pal.hemiGround, pal.hemiIntensity)
  const key = new T.DirectionalLight(0xffffff, pal.keyIntensity)
  key.position.set(-4.6, 6.8, 5.4)

  const fill = new T.DirectionalLight(0xe4ecfa, pal.fillIntensity)
  fill.position.set(5.4, 3.6, -4.6)

  const rim = new T.DirectionalLight(0xfffaf2, pal.rimIntensity)
  rim.position.set(0.6, 4.4, -7.0)

  const topShadowLight = new T.DirectionalLight(0xffffff, pal.topShadowLightIntensity)
  topShadowLight.position.set(-1.1, 9.2, 1.3)
  topShadowLight.castShadow = true
  topShadowLight.shadow.mapSize.set(1024, 1024)
  topShadowLight.shadow.radius = 4.4
  topShadowLight.shadow.bias = -0.0004
  topShadowLight.shadow.normalBias = 0.02
  topShadowLight.shadow.camera.near = 0.5
  topShadowLight.shadow.camera.far = 28
  lights.add(hemi, key, fill, rim, topShadowLight, topShadowLight.target)
  stage.add(lights)

  // Shared Grounding Shadows (broad velvety AO pool + real-car single-frame PCF shadow catcher)
  const shadowTex = createContactShadowTexture()
  const shadowMat = new T.MeshBasicMaterial({
    map: shadowTex,
    transparent: true,
    depthWrite: false,
    opacity: pal.aoShadowOpacity,
  })
  const shadowPlane = new T.Mesh(new T.PlaneGeometry(1, 1), shadowMat)
  shadowPlane.name = 'formloom-contact-shadow'
  shadowPlane.rotation.x = -Math.PI / 2
  shadowPlane.renderOrder = -3
  stage.add(shadowPlane)

  const castShadowMat = new T.ShadowMaterial({
    color: pal.castShadowColor,
    opacity: pal.castShadowOpacity,
    transparent: true,
    depthWrite: false,
  })
  const castShadowPlane = new T.Mesh(new T.PlaneGeometry(1, 1), castShadowMat)
  castShadowPlane.name = 'formloom-real-car-shadow'
  castShadowPlane.rotation.x = -Math.PI / 2
  castShadowPlane.receiveShadow = true
  castShadowPlane.renderOrder = -2
  stage.add(castShadowPlane)

  /* ==========================================================================
     Commercial Black-Box Photo Stage ('area' & 'frame')
     ========================================================================== */
  const blackboxGroup = new T.Group()
  blackboxGroup.name = 'formloom-blackbox-stage'
  stage.add(blackboxGroup)

  // 1a. Infinite pitch-dark (or daylight concrete) void dome
  const voidUniforms = {
    uVoidTop: { value: new T.Color(pal.voidTop) },
    uVoidMid: { value: new T.Color(pal.voidMid) },
    uVoidHorizon: { value: new T.Color(pal.voidHorizon) },
  }
  const voidDomeMat = new T.ShaderMaterial({
    uniforms: voidUniforms,
    vertexShader: VOID_DOME_VERT,
    fragmentShader: VOID_DOME_FRAG,
    side: T.BackSide,
    depthWrite: false,
  })
  const voidDome = new T.Mesh(new T.SphereGeometry(76, 48, 32), voidDomeMat)
  voidDome.name = 'formloom-blackbox-void'
  voidDome.renderOrder = -10
  voidDome.frustumCulled = false
  blackboxGroup.add(voidDome)

  // 1b. Velvety honed micro-cement studio floor pooling seamlessly into the void
  const microCementTex = createMicroCementRoughnessTexture()
  const stageFloorUniforms = {
    uStageReflection: { value: pal.stageFloorEnvIntensity },
    uStageFloorRadius: { value: 26.0 },
    uStagePoolHalfSize: { value: new T.Vector2(3.6, 5.2) },
    uStageFrameHalfSize: { value: new T.Vector2(2.2, 3.4) },
    uStagePoolCenterGain: { value: pal.stagePoolCenterGain },
    uStagePoolOuterGain: { value: pal.stagePoolOuterGain },
    uStageIsFrameMode: { value: currentPreset === 'frame' ? 1.0 : 0.0 },
    uStageFrameReflectStrength: { value: pal.stageFrameReflectStrength },
    uStageFrameReflectColor: { value: new T.Color(pal.stageFrameReflectColor) },
    uStageVoidColor: { value: new T.Color(pal.voidHorizon) },
  }
  const stageFloorMat = new T.MeshStandardMaterial({
    color: pal.stageFloorColor,
    roughness: pal.stageFloorRoughness,
    metalness: pal.stageFloorMetalness,
    roughnessMap: microCementTex,
    envMapIntensity: pal.stageFloorEnvIntensity,
    transparent: true,
    depthWrite: false,
  })
  stageFloorMat.customProgramCacheKey = () => 'formloom-blackbox-floor-v1'
  stageFloorMat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, stageFloorUniforms)
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\n' + STAGE_FLOOR_VERT_PARS)
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n' + STAGE_FLOOR_VERT_BODY)
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\n' + STAGE_FLOOR_FRAG_PARS)
      .replace('#include <color_fragment>', '#include <color_fragment>\n' + STAGE_FLOOR_COLOR_INJECT)
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n' + STAGE_FLOOR_EMISSIVE_INJECT)
      .replace('#include <aomap_fragment>', '#include <aomap_fragment>\n reflectedLight.indirectSpecular *= uStageReflection;')
      .replace('#include <tonemapping_fragment>', STAGE_FLOOR_TONEMAP_PRE + '\n#include <tonemapping_fragment>')
  }
  const stageFloorMesh = new T.Mesh(new T.CircleGeometry(1, 96), stageFloorMat)
  stageFloorMesh.name = 'formloom-blackbox-floor'
  stageFloorMesh.rotation.x = -Math.PI / 2
  stageFloorMesh.renderOrder = -6
  blackboxGroup.add(stageFloorMesh)

  // 1c. Overhead Industrial Aluminum Box-Truss Gantry Grid + Steel Suspension Cables (2 draw calls!)
  const overheadRigGroup = new T.Group()
  overheadRigGroup.name = 'formloom-overhead-rig'
  blackboxGroup.add(overheadRigGroup)

  const trussTubeGeo = new T.CylinderGeometry(1, 1, 1, 6, 1, false)
  const trussMat = new T.MeshStandardMaterial({
    color: pal.trussColor,
    metalness: pal.trussMetalness,
    roughness: pal.trussRoughness,
    envMapIntensity: pal.trussEnvIntensity,
    transparent: true,
    depthWrite: false,
    opacity: 0.96,
  })
  const MAX_TRUSS_BARS = 420
  const trussInstanced = new T.InstancedMesh(trussTubeGeo, trussMat, MAX_TRUSS_BARS)
  trussInstanced.name = 'formloom-overhead-box-truss'
  trussInstanced.frustumCulled = false
  trussInstanced.renderOrder = -6
  overheadRigGroup.add(trussInstanced)

  const cableMat = new T.MeshStandardMaterial({
    color: pal.rigHousingColor,
    metalness: 0.65,
    roughness: 0.4,
    transparent: true,
    depthWrite: false,
    opacity: 0.85,
  })
  const cableInstanced = new T.InstancedMesh(trussTubeGeo, cableMat, 8)
  cableInstanced.name = 'formloom-suspension-cables'
  cableInstanced.frustumCulled = false
  cableInstanced.renderOrder = -6
  overheadRigGroup.add(cableInstanced)

  // Shared housing & luminous materials for both suspended light rigs
  const rigHousingMat = new T.MeshStandardMaterial({
    color: pal.rigHousingColor,
    metalness: 0.58,
    roughness: 0.42,
    envMapIntensity: 0.65,
    transparent: true,
    depthWrite: false,
    opacity: 0.98,
  })
  const monolithTex = createMonolithSoftboxTexture()
  const areaFaceMat = new T.MeshBasicMaterial({
    map: monolithTex,
    color: pal.rigLightColor,
    transparent: true,
    depthWrite: false,
    opacity: 0.98,
    side: T.FrontSide,
  })
  const areaHaloTex = createSoftHaloTexture(false)
  const areaHaloMat = new T.MeshBasicMaterial({
    map: areaHaloTex,
    color: pal.rigHaloColor,
    transparent: true,
    opacity: pal.rigHaloOpacity,
    depthWrite: false,
    blending: T.NormalBlending,
    side: T.FrontSide,
  })

  // 1d. Light Rig #1: 'area' — Monolithic Silk-Diffuser Area Softbox (Image 1 + Image 3 Right)
  const areaRigGroup = new T.Group()
  areaRigGroup.name = 'formloom-area-softbox-rig'
  overheadRigGroup.add(areaRigGroup)

  const unitBoxGeo = new T.BoxGeometry(1, 1, 1)
  const unitPlaneGeo = new T.PlaneGeometry(1, 1)

  const areaBezel = new T.Mesh(unitBoxGeo, rigHousingMat)
  areaBezel.renderOrder = -5
  const areaDiffuser = new T.Mesh(unitPlaneGeo, areaFaceMat)
  areaDiffuser.rotation.x = Math.PI / 2
  areaDiffuser.renderOrder = -4
  const areaHalo = new T.Mesh(unitPlaneGeo, areaHaloMat)
  areaHalo.rotation.x = Math.PI / 2
  areaHalo.renderOrder = -4
  areaRigGroup.add(areaBezel, areaDiffuser, areaHalo)

  // 1e. Light Rig #2: 'frame' — Floating Hollow Rectangular LED Light-Frame (Image 4 Right)
  const frameRigGroup = new T.Group()
  frameRigGroup.name = 'formloom-frame-light-rig'
  overheadRigGroup.add(frameRigGroup)

  const frameTubeMat = new T.MeshBasicMaterial({
    color: pal.rigLightColor,
    transparent: true,
    depthWrite: false,
    opacity: 0.99,
  })
  const frameHaloTex = createSoftHaloTexture(true)
  const frameHaloMat = new T.MeshBasicMaterial({
    map: frameHaloTex,
    color: pal.rigHaloColor,
    transparent: true,
    opacity: pal.rigHaloOpacity * 1.15,
    depthWrite: false,
    side: T.FrontSide,
  })

  // 4 upper structural backing bars + 4 luminous LED diffuser rails + 1 soft halo quad
  const frameBackingBars: T.Mesh[] = []
  const frameLedBars: T.Mesh[] = []
  for (let i = 0; i < 4; i++) {
    const back = new T.Mesh(unitBoxGeo, rigHousingMat)
    back.renderOrder = -5
    const led = new T.Mesh(unitBoxGeo, frameTubeMat)
    led.renderOrder = -4
    frameBackingBars.push(back)
    frameLedBars.push(led)
    frameRigGroup.add(back, led)
  }
  const frameHalo = new T.Mesh(unitPlaneGeo, frameHaloMat)
  frameHalo.rotation.x = Math.PI / 2
  frameHalo.renderOrder = -4
  frameRigGroup.add(frameHalo)

  /* ==========================================================================
     Light Mode: Tadao Ando Brutalist Concrete Skylight Atrium
     ========================================================================== */
  const atriumGroup = new T.Group()
  atriumGroup.name = 'formloom-concrete-atrium'
  stage.add(atriumGroup)

  const concreteTex = createConcreteFormworkTexture()
  const daylight = new T.Color(0x5c6472)
  daylight.multiplyScalar(1 / daylight.r).lerp(new T.Color(PALETTES.light.rigHaloColor), 0.56)
  daylight.g = 1 + (daylight.g - 1) * 0.32
  const stoneUniforms = { uGrain: { value: microCementTex }, uDaylight: { value: daylight } }

  // The reflecting pool and the terrace share a plane below the plinth.
  const atriumFloorUniforms = {
    ...stoneUniforms,
    uCeilingHeight: { value: 0 },
    uSlotHeight: { value: 0 },
    uFrameHeight: { value: 0 },
    uAtriumCenter: { value: new T.Vector3() },
    uAtriumSize: { value: 32.0 },
    uPoolHalf: { value: 5.5 },
    uPadRadius: { value: 2.9 },
    uHoleHalf: { value: 4.0 },
    uIsFrameMode: { value: currentPreset === 'frame' ? 1.0 : 0.0 },
    uFrameHalf: { value: new T.Vector2(2.2, 3.4) },
  }
  const atriumFloorMat = new T.ShaderMaterial({
    uniforms: atriumFloorUniforms,
    vertexShader: ATRIUM_WALL_VERT,
    fragmentShader: ATRIUM_WATER_TERRACE_FRAG,
    side: T.FrontSide,
  })
  const atriumFloorMesh = new T.Mesh(new T.PlaneGeometry(1, 1), atriumFloorMat)
  atriumFloorMesh.name = 'formloom-atrium-water-terrace'
  atriumFloorMesh.rotation.x = -Math.PI / 2
  atriumFloorMesh.renderOrder = -6
  atriumGroup.add(atriumFloorMesh)

  // 2a-ii. Real 3D Floating Monolithic Honed-Stone Circular Plinth & Orthogonal Walkway Bridge (top flush at floorY!)
  const atriumPlinthUniforms = {
    ...stoneUniforms,
    uAtriumCenter: { value: new T.Vector3() },
    uPadRadius: { value: 2.9 },
  }
  const atriumPlinthTopMat = new T.ShaderMaterial({
    uniforms: atriumPlinthUniforms,
    vertexShader: ATRIUM_WALL_VERT,
    fragmentShader: ATRIUM_PLINTH_FRAG,
    side: T.FrontSide,
  })
  const atriumPlinthSideMat = new T.MeshBasicMaterial({ color: 0x3b414c })
  const atriumPlinthDisk = new T.Mesh(
    new T.CylinderGeometry(1, 0.994, 1, 96, 1, false),
    [atriumPlinthSideMat, atriumPlinthTopMat, atriumPlinthSideMat],
  )
  atriumPlinthDisk.name = 'formloom-atrium-floating-plinth'
  atriumPlinthDisk.renderOrder = -5
  atriumGroup.add(atriumPlinthDisk)

  const atriumBridgeMesh = new T.Mesh(unitBoxGeo, [
    atriumPlinthSideMat,
    atriumPlinthSideMat,
    atriumPlinthTopMat,
    atriumPlinthSideMat,
    atriumPlinthSideMat,
    atriumPlinthSideMat,
  ])
  atriumBridgeMesh.name = 'formloom-atrium-walkway-bridge'
  atriumBridgeMesh.renderOrder = -5
  atriumGroup.add(atriumBridgeMesh)

  // A continuous return below the upper wall. A single square ring closes
  // the reveal, so even a grazing view never looks through the room.
  const inset = 0.043
  const square = (path: T.Path, r: number) => {
    path.moveTo(-r, -r)
    path.lineTo(-r, r)
    path.lineTo(r, r)
    path.lineTo(r, -r)
    path.closePath()
  }
  const ledge = new T.Shape()
  square(ledge, 1 + inset)
  const opening = new T.Path()
  square(opening, 1)
  ledge.holes.push(opening)
  const ledgeMesh = new T.Mesh(
    new T.ShapeGeometry(ledge),
    new T.MeshBasicMaterial({ color: new T.Color(PALETTES.light.trussColor).multiplyScalar(0.38) }),
  )
  ledgeMesh.rotation.x = Math.PI / 2
  atriumGroup.add(ledgeMesh)

  // Inward normals in order: +Z, -Z, -X, +X. The two illuminated ends meet
  // along the same vertical line regardless of car dimensions.
  const walls = [
    { dx: 0, dz: -1, yaw: 0, litEnd: 1 },
    { dx: 0, dz: 1, yaw: Math.PI, litEnd: 0 },
    { dx: 1, dz: 0, yaw: -Math.PI / 2, litEnd: -1 },
    { dx: -1, dz: 0, yaw: Math.PI / 2, litEnd: 0 },
  ]
  const wallRows = [0, 1].map((lower) => walls.map(({ litEnd }) => {
    const mesh = new T.Mesh(unitPlaneGeo, new T.ShaderMaterial({
      uniforms: {
        ...stoneUniforms,
        uConcreteTex: { value: concreteTex },
        uTexRepeat: { value: new T.Vector2() },
        uLower: { value: lower },
        uCornerEnd: { value: litEnd },
      },
      vertexShader: ATRIUM_WALL_VERT,
      fragmentShader: ATRIUM_WALL_FRAG,
    }))
    mesh.renderOrder = -8
    atriumGroup.add(mesh)
    return mesh
  }))

  // 2c. Ceiling Soffit + Deep 3D Recessed Concrete Skylight Shaft + Open Sky Cap (fades smoothly for Top view!)
  const atriumCeilingGroup = new T.Group()
  atriumCeilingGroup.name = 'formloom-atrium-skylight-ceiling'
  atriumGroup.add(atriumCeilingGroup)

  const atriumSoffitUniforms = {
    ...stoneUniforms,
    uConcreteTex: { value: concreteTex },
    uAtriumCenter: { value: new T.Vector3() },
    uHoleHalf: { value: 4.8 },
    uAtriumHalf: { value: 18.0 },
    uFade: { value: 1.0 },
  }
  const atriumSoffitMat = new T.ShaderMaterial({
    uniforms: atriumSoffitUniforms,
    vertexShader: ATRIUM_WALL_VERT,
    fragmentShader: ATRIUM_SOFFIT_FRAG,
    side: T.FrontSide,
    transparent: true,
    depthWrite: false,
  })
  const atriumSoffitSlabs: T.Mesh[] = []
  for (let i = 0; i < 4; i++) {
    const slab = new T.Mesh(unitPlaneGeo, atriumSoffitMat)
    slab.rotation.x = Math.PI / 2
    slab.renderOrder = -7
    atriumSoffitSlabs.push(slab)
    atriumCeilingGroup.add(slab)
  }

  const atriumShaftUniforms = {
    ...stoneUniforms,
    uConcreteTex: { value: concreteTex },
    uTexRepeat: { value: new T.Vector2(2.6, 1.8) },
    uFade: { value: 1.0 },
  }
  const atriumShaftMat = new T.ShaderMaterial({
    uniforms: atriumShaftUniforms,
    vertexShader: ATRIUM_WALL_VERT,
    fragmentShader: ATRIUM_SHAFT_FRAG,
    side: T.FrontSide,
    transparent: true,
    depthWrite: false,
  })
  const atriumShaftWalls: T.Mesh[] = []
  for (let i = 0; i < 4; i++) {
    const sw = new T.Mesh(unitPlaneGeo, atriumShaftMat)
    sw.renderOrder = -7
    atriumShaftWalls.push(sw)
    atriumCeilingGroup.add(sw)
  }

  const atriumSkyCapMat = new T.MeshBasicMaterial({
    color: 0xf4f8fe,
    side: T.FrontSide,
    transparent: true,
    opacity: 0.98,
    depthWrite: false,
  })
  const atriumSkyCap = new T.Mesh(unitPlaneGeo, atriumSkyCapMat)
  atriumSkyCap.rotation.x = Math.PI / 2
  atriumSkyCap.renderOrder = -7
  atriumCeilingGroup.add(atriumSkyCap)

  // Architectural suspended rectangular LED frame inside the concrete atrium when Light + 'frame' preset is selected
  const atriumFrameGroup = new T.Group()
  atriumFrameGroup.name = 'formloom-atrium-frame-rig'
  atriumCeilingGroup.add(atriumFrameGroup)
  const atriumFrameHousingMat = new T.MeshStandardMaterial({
    color: 0x383f4c,
    metalness: 0.62,
    roughness: 0.36,
    transparent: true,
    depthWrite: false,
    opacity: 0.96,
  })
  const atriumFrameLedMat = new T.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    depthWrite: false,
    opacity: 0.98,
  })
  const atriumFrameBacks: T.Mesh[] = []
  const atriumFrameLeds: T.Mesh[] = []
  for (let i = 0; i < 4; i++) {
    const b = new T.Mesh(unitBoxGeo, atriumFrameHousingMat)
    b.renderOrder = -5
    const l = new T.Mesh(unitBoxGeo, atriumFrameLedMat)
    l.renderOrder = -4
    atriumFrameBacks.push(b)
    atriumFrameLeds.push(l)
    atriumFrameGroup.add(b, l)
  }

  /* ==========================================================================
     Preset 3: 'cove' — Seamless Infinity-Cove Photography Studio
     ========================================================================== */
  const coveGroup = new T.Group()
  coveGroup.name = 'formloom-infinity-cove'
  stage.add(coveGroup)

  const domeUniforms = {
    uCoveCenter: { value: new T.Color(pal.coveCenter) },
    uCoveMid: { value: new T.Color(pal.coveMid) },
    uCoveEdge: { value: new T.Color(pal.coveEdge) },
    uCoveFloor: { value: new T.Color(pal.coveFloor) },
  }
  const domeMat = new T.ShaderMaterial({
    uniforms: domeUniforms,
    vertexShader: VOID_DOME_VERT,
    fragmentShader: COVE_DOME_FRAG,
    side: T.BackSide,
    depthWrite: false,
  })
  const studioDome = new T.Mesh(new T.SphereGeometry(68, 48, 32), domeMat)
  studioDome.name = 'formloom-studio-cyclorama'
  studioDome.renderOrder = -10
  studioDome.frustumCulled = false
  coveGroup.add(studioDome)

  const coveFloorRoughTex = createStudioFloorRoughnessTexture()
  const coveFloorUniforms = {
    uFlPoolRadius: { value: 3.1 },
    uFlFadeEnd: { value: 16.0 },
    uFlCoveFloor: { value: new T.Color(pal.coveFloor) },
  }
  const coveFloorMat = new T.MeshStandardMaterial({
    color: pal.coveFloorColor,
    roughness: pal.coveFloorRoughness,
    metalness: pal.coveFloorMetalness,
    roughnessMap: coveFloorRoughTex,
    envMapIntensity: pal.coveFloorEnvIntensity,
    transparent: true,
    depthWrite: false,
  })
  coveFloorMat.customProgramCacheKey = () => 'formloom-photo-studio-floor-v2'
  coveFloorMat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, coveFloorUniforms)
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\n' + COVE_FLOOR_VERT_PARS)
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n' + COVE_FLOOR_VERT_BODY)
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\n' + COVE_FLOOR_FRAG_PARS)
      .replace('#include <tonemapping_fragment>', COVE_FLOOR_FRAG_END + '\n#include <tonemapping_fragment>')
  }
  const coveFloorMesh = new T.Mesh(new T.CircleGeometry(28, 96), coveFloorMat)
  coveFloorMesh.name = 'formloom-photo-studio-floor'
  coveFloorMesh.rotation.x = -Math.PI / 2
  coveFloorMesh.renderOrder = -5
  coveGroup.add(coveFloorMesh)

  const coveSoftboxTex = createCoveSoftboxTexture()
  const softboxMat = new T.MeshBasicMaterial({
    map: coveSoftboxTex,
    color: pal.softboxColor,
    transparent: true,
    opacity: pal.softboxOpacity,
    depthWrite: false,
    side: T.FrontSide,
  })
  const softboxRig = new T.Group()
  softboxRig.name = 'formloom-studio-softboxes'
  const leftBank = new T.Mesh(unitPlaneGeo, softboxMat)
  leftBank.rotation.x = Math.PI / 2
  leftBank.renderOrder = -4
  const rightBank = new T.Mesh(unitPlaneGeo, softboxMat)
  rightBank.rotation.x = Math.PI / 2
  rightBank.renderOrder = -4
  softboxRig.add(leftBank, rightBank)
  coveGroup.add(softboxRig)

  const backdropColor = new T.Color(currentPreset === 'cove' ? pal.coveMid : pal.voidHorizon)

  const fittedCenter = new T.Vector3(0, 0.7, 0)
  let fittedRigY = 4.2
  let fittedAtriumCeilY = 5.8
  let fittedRadius = 2.5
  let overheadFade = 1.0
  let rigFade = 1.0

  const applyOverheadFade = () => {
    const p = PALETTES[currentTheme]
    const f = overheadFade
    const rf = rigFade
    const useCoveStage = currentPreset === 'cove' || isOutdoorPreset(currentPreset)
    const isDarkStage = currentTheme === 'dark' && !useCoveStage
    const isLightAtrium = currentTheme === 'light' && !useCoveStage

    overheadRigGroup.visible = isDarkStage && rf > 0.015
    trussMat.opacity = 0.96 * rf
    cableMat.opacity = 0.85 * rf
    rigHousingMat.opacity = 0.98 * rf
    areaFaceMat.opacity = 0.98 * rf
    areaHaloMat.opacity = p.rigHaloOpacity * rf
    frameTubeMat.opacity = 0.99 * rf
    frameHaloMat.opacity = p.rigHaloOpacity * 1.15 * rf

    atriumCeilingGroup.visible = isLightAtrium && f > 0.015
    atriumSoffitUniforms.uFade.value = f
    atriumShaftUniforms.uFade.value = f
    atriumSkyCapMat.opacity = f
    atriumFrameGroup.visible = isLightAtrium && currentPreset === 'frame' && rf > 0.015
    atriumFrameHousingMat.opacity = 0.96 * rf
    atriumFrameLedMat.opacity = 0.98 * rf
  }

  const syncVisibility = () => {
    const useCoveStage = currentPreset === 'cove' || isOutdoorPreset(currentPreset)
    const isDarkStage = !useCoveStage && currentTheme === 'dark'
    const isLightAtrium = !useCoveStage && currentTheme === 'light'
    blackboxGroup.visible = isDarkStage
    atriumGroup.visible = isLightAtrium
    coveGroup.visible = useCoveStage
    softboxRig.visible = currentPreset === 'cove'

    areaRigGroup.visible = currentPreset === 'area'
    frameRigGroup.visible = currentPreset === 'frame'
    atriumFrameGroup.visible = currentPreset === 'frame'

    stageFloorUniforms.uStageIsFrameMode.value = currentPreset === 'frame' ? 1.0 : 0.0
    atriumFloorUniforms.uIsFrameMode.value = currentPreset === 'frame' ? 1.0 : 0.0
    applyOverheadFade()
  }
  syncVisibility()

  const bakeShadow = () => {
    renderer.shadowMap.needsUpdate = true
  }

  const fitToVehicle = (bounds: T.Box3) => {
    const center = bounds.getCenter(new T.Vector3())
    const size = bounds.getSize(new T.Vector3())
    const radius = Math.max(size.length() * 0.5, 1.0)
    const footprintRadius = Math.max(1.8, Math.hypot(size.x, size.z) * 0.58)
    const floorY = bounds.min.y
    fittedCenter.copy(center)
    fittedRadius = radius

    // 1. Overhead single-frame static shadow light fitted tightly to vehicle bounds
    const shadowHalf = footprintRadius * 1.48
    topShadowLight.position.set(center.x - radius * 0.44, floorY + radius * 3.8, center.z + radius * 0.56)
    topShadowLight.target.position.set(center.x, floorY, center.z)
    topShadowLight.target.updateMatrixWorld()
    const sCam = topShadowLight.shadow.camera
    sCam.left = -shadowHalf
    sCam.right = shadowHalf
    sCam.top = shadowHalf
    sCam.bottom = -shadowHalf
    sCam.near = Math.max(0.4, radius * 0.6)
    sCam.far = radius * 6.5
    sCam.updateProjectionMatrix()

    shadowPlane.position.set(center.x, floorY + 0.001, center.z)
    shadowPlane.scale.set(Math.max(1.2, size.x * 1.56), Math.max(2.0, size.z * 1.38), 1)
    castShadowPlane.position.set(center.x, floorY + 0.0028, center.z)
    castShadowPlane.scale.set(shadowHalf * 2.1, shadowHalf * 2.1, 1)

    // 2. Fit Infinite Black-Box Photo Studio ('area' & 'frame')
    voidDome.position.set(center.x, floorY + size.y * 0.35, center.z)

    const floorR = Math.max(24.0, radius * 10.5)
    stageFloorMesh.position.set(center.x, floorY - 0.002, center.z)
    stageFloorMesh.scale.set(floorR, floorR, 1)
    stageFloorUniforms.uStageFloorRadius.value = floorR
    stageFloorUniforms.uStagePoolHalfSize.value.set(
      Math.max(2.6, size.x * 1.65),
      Math.max(4.0, size.z * 1.15),
    )
    microCementTex.repeat.set(Math.max(8, Math.round(floorR * 0.52)), Math.max(8, Math.round(floorR * 0.52)))

    // Suspended light rig height: spacious clearance above elevated 3/4 angles, still frames low & hero angles cleanly
    const rigW = Math.max(3.6, size.x * 2.1)
    const rigL = Math.max(5.8, size.z * 1.38)
    const rigY = bounds.max.y + Math.max(2.45, radius * 1.18)
    fittedRigY = rigY
    stageFloorUniforms.uStageFrameHalfSize.value.set(rigW * 0.5, rigL * 0.5)

    // Light Rig #1: Monolithic Silk-Diffuser Area Softbox ('area')
    const bezelH = Math.max(0.065, radius * 0.028)
    const bezelPad = Math.max(0.08, radius * 0.032)
    areaRigGroup.position.set(center.x, rigY, center.z)
    areaBezel.position.set(0, bezelH * 0.52, 0)
    areaBezel.scale.set(rigW + bezelPad, bezelH, rigL + bezelPad)
    areaDiffuser.position.set(0, -0.002, 0)
    areaDiffuser.scale.set(rigW, rigL, 1)
    areaHalo.position.set(0, -0.012, 0)
    areaHalo.scale.set(rigW * 1.24, rigL * 1.18, 1)

    // Light Rig #2: Hollow Rectangular Luminous LED Light-Frame ('frame')
    const barW = Math.max(0.095, radius * 0.042)
    const barH = Math.max(0.055, radius * 0.024)
    const backH = barH * 0.65
    frameRigGroup.position.set(center.x, rigY, center.z)
    // Left (-X), Right (+X), Front (+Z), Rear (-Z)
    const barDefs: Array<{ pos: [number, number, number]; sx: number; sz: number }> = [
      { pos: [-rigW * 0.5, 0, 0], sx: barW, sz: rigL + barW },
      { pos: [rigW * 0.5, 0, 0], sx: barW, sz: rigL + barW },
      { pos: [0, 0, rigL * 0.5], sx: rigW - barW, sz: barW },
      { pos: [0, 0, -rigL * 0.5], sx: rigW - barW, sz: barW },
    ]
    for (let i = 0; i < 4; i++) {
      const bd = barDefs[i]
      frameBackingBars[i].position.set(bd.pos[0], barH * 0.55 + backH * 0.5, bd.pos[2])
      frameBackingBars[i].scale.set(bd.sx * 1.04, backH, bd.sz * 1.04)
      frameLedBars[i].position.set(bd.pos[0], 0, bd.pos[2])
      frameLedBars[i].scale.set(bd.sx, barH, bd.sz)
    }
    frameHalo.position.set(0, -barH * 0.55, 0)
    frameHalo.scale.set(rigW * 1.38, rigL * 1.32, 1)

    // Industrial Box-Truss Gantry Grid seated right above the suspended light rig (glimpsed cleanly on low hero shots!)
    const trussSize = Math.max(0.34, radius * 0.15)
    const trussBaseY = rigY + Math.max(0.72, radius * 0.34)
    const trussSpanX = rigW * 0.66
    const trussSpanZ = rigL * 0.52
    const trussSpecs = buildBoxTrussSpecs(
      trussSpanX,
      trussSpanZ,
      trussBaseY,
      trussSize,
      Math.max(0.024, radius * 0.0105),
      Math.max(0.014, radius * 0.006),
    )
    populateBarInstancedMesh(trussInstanced, trussSpecs, new T.Vector3(center.x, 0, center.z))

    // 4 slim vertical steel suspension cables connecting truss down to the 4 corners of the suspended light rig
    const cableTopY = trussBaseY - trussSize * 0.5
    const cableBotY = rigY + bezelH * 0.8
    const cableX = rigW * 0.48
    const cableZ = rigL * 0.48
    const cableR = Math.max(0.008, radius * 0.0036)
    const cableSpecs: TrussBarSpec[] = [
      { p1: [-cableX, cableBotY, -cableZ], p2: [-cableX, cableTopY, -cableZ], radius: cableR },
      { p1: [cableX, cableBotY, -cableZ], p2: [cableX, cableTopY, -cableZ], radius: cableR },
      { p1: [-cableX, cableBotY, cableZ], p2: [-cableX, cableTopY, cableZ], radius: cableR },
      { p1: [cableX, cableBotY, cableZ], p2: [cableX, cableTopY, cableZ], radius: cableR },
    ]
    populateBarInstancedMesh(cableInstanced, cableSpecs, new T.Vector3(center.x, 0, center.z))

    // Leave room for the camera's near plane even at maximum pan.
    // The stone disc follows the car's footprint, not its overall height.
    const atriumHalf = Math.max(13, radius * (ATRIUM_MAX_ORBIT + STUDIO_MAX_PAN + 0.18))
    const outerHalf = atriumHalf * (1 + inset)
    const atriumCeilY = floorY + radius * 3.93
    const holeHalf = radius * 1.86
    const shaftH = radius * 4.7
    const padR = footprintRadius * 0.96
    const poolHalf = padR * 2.10
    const slabH = 0.048
    const poolY = floorY - slabH
    const wallH = atriumCeilY - poolY
    const revealH = wallH * 0.33
    const atriumSize = atriumHalf * 2
    fittedAtriumCeilY = atriumCeilY

    atriumFloorMesh.position.set(center.x, poolY, center.z)
    atriumFloorMesh.scale.set(outerHalf * 2, outerHalf * 2, 1)
    atriumFloorUniforms.uAtriumCenter.value.copy(center)
    atriumFloorUniforms.uAtriumSize.value = outerHalf * 2
    atriumFloorUniforms.uPoolHalf.value = poolHalf
    atriumFloorUniforms.uPadRadius.value = padR
    atriumFloorUniforms.uHoleHalf.value = holeHalf
    atriumFloorUniforms.uCeilingHeight.value = wallH
    atriumFloorUniforms.uSlotHeight.value = revealH
    atriumFloorUniforms.uFrameHeight.value = rigY + 0.35 - poolY
    atriumFloorUniforms.uFrameHalf.value.set(rigW * 0.5, rigL * 0.5)

    atriumPlinthUniforms.uAtriumCenter.value.copy(center)
    atriumPlinthUniforms.uPadRadius.value = padR
    atriumPlinthDisk.position.set(center.x, floorY - slabH * 0.5 - 0.002, center.z)
    atriumPlinthDisk.scale.set(padR, slabH, padR)
    const bridgeStart = padR * 0.86
    atriumBridgeMesh.position.set(center.x, floorY - slabH * 0.5 - 0.003, center.z - (bridgeStart + poolHalf) * 0.5)
    atriumBridgeMesh.scale.set(padR * 0.48, slabH, poolHalf - bridgeStart)

    ledgeMesh.position.set(center.x, poolY + revealH, center.z)
    ledgeMesh.scale.set(atriumHalf, atriumHalf, 1)
    wallRows.forEach((meshes, lower) => {
      const span = lower ? outerHalf : atriumHalf
      const height = lower ? revealH : wallH - revealH
      const mid = poolY + (lower ? 0 : revealH) + height * 0.5
      meshes.forEach((mesh, i) => {
        const { dx, dz, yaw } = walls[i]
        mesh.position.set(center.x + dx * span, mid, center.z + dz * span)
        mesh.rotation.y = yaw
        mesh.scale.set(2 * span + 0.02, height + 0.015, 1)
        mesh.material.uniforms.uTexRepeat.value.set(2 * span / 5.4, height / 2.35)
      })
    })

    // The soffit and well overlap by a centimetre to seal subpixel cracks.
    atriumSoffitUniforms.uAtriumCenter.value.copy(center)
    atriumSoffitUniforms.uHoleHalf.value = holeHalf
    atriumSoffitUniforms.uAtriumHalf.value = atriumHalf
    const margin = Math.max(0.5, atriumHalf - holeHalf)
    const holeSpan = holeHalf * 2.0
    const soffitSpecs: Array<{ pos: [number, number, number]; sx: number; sy: number }> = [
      { pos: [center.x, atriumCeilY, center.z - (holeHalf + margin * 0.5)], sx: atriumSize, sy: margin },
      { pos: [center.x, atriumCeilY, center.z + (holeHalf + margin * 0.5)], sx: atriumSize, sy: margin },
      { pos: [center.x - (holeHalf + margin * 0.5), atriumCeilY, center.z], sx: margin, sy: holeSpan },
      { pos: [center.x + (holeHalf + margin * 0.5), atriumCeilY, center.z], sx: margin, sy: holeSpan },
    ]
    for (let i = 0; i < 4; i++) {
      const ss = soffitSpecs[i]
      atriumSoffitSlabs[i].position.set(ss.pos[0], ss.pos[1], ss.pos[2])
      atriumSoffitSlabs[i].scale.set(ss.sx + 0.02, ss.sy + 0.02, 1)
    }

    // 4 Deep Recessed Concrete Skylight Shaft Inner Walls + Open Sky Cap
    const shaftMidY = atriumCeilY + shaftH * 0.5
    const shaftSpecs: Array<{ pos: [number, number, number]; rotY: number }> = [
      { pos: [center.x, shaftMidY, center.z - holeHalf], rotY: 0 },
      { pos: [center.x, shaftMidY, center.z + holeHalf], rotY: Math.PI },
      { pos: [center.x + holeHalf, shaftMidY, center.z], rotY: -Math.PI * 0.5 },
      { pos: [center.x - holeHalf, shaftMidY, center.z], rotY: Math.PI * 0.5 },
    ]
    for (let i = 0; i < 4; i++) {
      const sh = shaftSpecs[i]
      atriumShaftWalls[i].position.set(sh.pos[0], sh.pos[1], sh.pos[2])
      atriumShaftWalls[i].rotation.set(0, sh.rotY, 0)
      atriumShaftWalls[i].scale.set(holeSpan + 0.02, shaftH + 0.02, 1)
    }
    atriumShaftUniforms.uTexRepeat.value.set(holeSpan / 5.6, shaftH / 3.35)
    atriumSkyCap.position.set(center.x, atriumCeilY + shaftH - 0.02, center.z)
    atriumSkyCap.scale.set(holeSpan * 1.02, holeSpan * 1.02, 1)

    // Optional Floating Rectangular LED Frame inside concrete atrium when Light + 'frame' is active
    atriumFrameGroup.position.set(center.x, rigY + 0.35, center.z)
    for (let i = 0; i < 4; i++) {
      const bd = barDefs[i]
      atriumFrameBacks[i].position.set(bd.pos[0], barH * 0.55 + backH * 0.5, bd.pos[2])
      atriumFrameBacks[i].scale.set(bd.sx * 1.04, backH, bd.sz * 1.04)
      atriumFrameLeds[i].position.set(bd.pos[0], 0, bd.pos[2])
      atriumFrameLeds[i].scale.set(bd.sx, barH, bd.sz)
    }

    // 3. Fit Classic Infinity Cove ('cove')
    studioDome.position.set(center.x, floorY + size.y * 0.32, center.z)
    coveFloorMesh.position.set(center.x, floorY - 0.002, center.z)
    coveFloorUniforms.uFlPoolRadius.value = footprintRadius * 1.35
    coveFloorUniforms.uFlFadeEnd.value = Math.min(25.0, Math.max(12.0, footprintRadius * 6.0))

    const bankY = bounds.max.y + Math.max(2.65, size.y * 2.35)
    const bankLen = Math.max(4.4, size.z * 1.18)
    const bankW = Math.max(1.0, size.x * 0.52)
    const bankOffset = Math.max(0.9, size.x * 0.56)
    leftBank.position.set(center.x - bankOffset, bankY, center.z)
    leftBank.scale.set(bankW, bankLen, 1)
    rightBank.position.set(center.x + bankOffset, bankY, center.z)
    rightBank.scale.set(bankW, bankLen, 1)

    bakeShadow()
  }

  /**
   * Smoothly fades the overhead truss & floating light rig as camera rises toward Top / Glass_Top
   * or approaches the suspended rig height, so the camera never collides with the rig and window
   * decals are never occluded.
   */
  const updateCamera = (camera: T.Camera) => {
    if (currentPreset === 'cove' || isOutdoorPreset(currentPreset)) return
    const dy = camera.position.y - fittedCenter.y
    const dist = Math.max(0.001, camera.position.distanceTo(fittedCenter))
    const elevDeg = T.MathUtils.radToDeg(Math.asin(T.MathUtils.clamp(dy / dist, -1, 1)))
    const tElev = T.MathUtils.clamp((elevDeg - 28) / (46 - 28), 0, 1)

    // Fade suspended light rig smoothly before camera.y reaches fittedRigY (even at zoomed-out shallow angles)
    const rigBand = Math.max(0.85, fittedRadius * 0.36)
    const targetRigY = currentTheme === 'light' ? fittedRigY + 0.35 : fittedRigY
    const tRigHeight = T.MathUtils.clamp(
      (camera.position.y - (targetRigY - rigBand * 1.45)) / rigBand,
      0,
      1,
    )
    const tRig = Math.max(tElev, tRigHeight)

    let tCeil = tElev
    // In Light Atrium mode, also fade the concrete ceiling smoothly if camera height approaches ceilingY
    if (currentTheme === 'light') {
      const ceilMargin = Math.max(0.9, fittedRadius * 0.42)
      const tHeight = T.MathUtils.clamp(
        (camera.position.y - (fittedAtriumCeilY - ceilMargin * 1.6)) / ceilMargin,
        0,
        1,
      )
      tCeil = Math.max(tCeil, tHeight)
    }
    const nextOverheadFade = 1 - tCeil * tCeil * (3 - 2 * tCeil)
    const nextRigFade = 1 - tRig * tRig * (3 - 2 * tRig)
    if (
      Math.abs(nextOverheadFade - overheadFade) > 0.002 ||
      Math.abs(nextRigFade - rigFade) > 0.002
    ) {
      overheadFade = nextOverheadFade
      rigFade = nextRigFade
      applyOverheadFade()
    }
  }

  const applyLightingAndMaterials = () => {
    const p = PALETTES[currentTheme]

    renderer.toneMappingExposure = p.exposure
    hemi.color.setHex(p.hemiSky)
    hemi.groundColor.setHex(p.hemiGround)
    hemi.intensity = p.hemiIntensity
    key.intensity = p.keyIntensity
    fill.intensity = p.fillIntensity
    rim.intensity = p.rimIntensity
    topShadowLight.intensity = p.topShadowLightIntensity

    shadowMat.opacity = p.aoShadowOpacity
    castShadowMat.color.setHex(p.castShadowColor)
    castShadowMat.opacity = p.castShadowOpacity

    // Black-box / daylight stage uniforms & materials
    voidUniforms.uVoidTop.value.setHex(p.voidTop)
    voidUniforms.uVoidMid.value.setHex(p.voidMid)
    voidUniforms.uVoidHorizon.value.setHex(p.voidHorizon)

    stageFloorMat.color.setHex(p.stageFloorColor)
    stageFloorMat.roughness = p.stageFloorRoughness
    stageFloorMat.metalness = p.stageFloorMetalness
    stageFloorUniforms.uStageReflection.value = p.stageFloorEnvIntensity
    stageFloorUniforms.uStagePoolCenterGain.value = p.stagePoolCenterGain
    stageFloorUniforms.uStagePoolOuterGain.value = p.stagePoolOuterGain
    stageFloorUniforms.uStageFrameReflectStrength.value = p.stageFrameReflectStrength
    stageFloorUniforms.uStageFrameReflectColor.value.setHex(p.stageFrameReflectColor)
    stageFloorUniforms.uStageVoidColor.value.setHex(p.voidHorizon)

    trussMat.color.setHex(p.trussColor)
    trussMat.metalness = p.trussMetalness
    trussMat.roughness = p.trussRoughness
    trussMat.envMapIntensity = p.trussEnvIntensity
    cableMat.color.setHex(p.rigHousingColor)
    rigHousingMat.color.setHex(p.rigHousingColor)
    areaFaceMat.color.setHex(p.rigLightColor)
    areaHaloMat.color.setHex(p.rigHaloColor)
    frameTubeMat.color.setHex(p.rigLightColor)
    frameHaloMat.color.setHex(p.rigHaloColor)

    // Classic Infinity Cove materials
    domeUniforms.uCoveCenter.value.setHex(p.coveCenter)
    domeUniforms.uCoveMid.value.setHex(p.coveMid)
    domeUniforms.uCoveEdge.value.setHex(p.coveEdge)
    domeUniforms.uCoveFloor.value.setHex(p.coveFloor)

    coveFloorMat.color.setHex(p.coveFloorColor)
    coveFloorMat.roughness = p.coveFloorRoughness
    coveFloorMat.metalness = p.coveFloorMetalness
    coveFloorMat.envMapIntensity = p.coveFloorEnvIntensity
    coveFloorUniforms.uFlCoveFloor.value.setHex(p.coveFloor)

    softboxMat.color.setHex(p.softboxColor)
    softboxMat.opacity = p.softboxOpacity

    // Reset studio light positions & tints before applying outdoor overrides
    key.color.setHex(0xffffff)
    key.position.set(-4.6, 6.8, 5.4)
    fill.color.setHex(0xe4ecfa)
    fill.position.set(5.4, 3.6, -4.6)
    rim.color.setHex(0xfffaf2)
    rim.position.set(0.6, 4.4, -7.0)

    if (currentPreset === 'daylight') {
      renderer.toneMappingExposure = 1.02
      hemi.color.setHex(0xdbeafe)
      hemi.groundColor.setHex(0x525760)
      hemi.intensity = 0.72
      key.color.setHex(0xfffaf0)
      key.position.set(-4.8, 9.2, 5.2)
      key.intensity = 1.25
      fill.color.setHex(0x9ec5fe)
      fill.intensity = 0.25
      rim.intensity = 0.0
      domeUniforms.uCoveCenter.value.setHex(0xbcd8f6)
      domeUniforms.uCoveMid.value.setHex(0x8bb7e8)
      domeUniforms.uCoveEdge.value.setHex(0x4c80c6)
      domeUniforms.uCoveFloor.value.setHex(0x6d747f)
      coveFloorMat.color.setHex(0x656c77)
      coveFloorMat.roughness = 0.76
      coveFloorMat.metalness = 0.03
      coveFloorMat.envMapIntensity = 0.28
      coveFloorUniforms.uFlCoveFloor.value.setHex(0x6d747f)
      castShadowMat.color.setHex(0x0c1320)
      castShadowMat.opacity = 0.22
      backdropColor.setHex(0x8bb7e8)
    } else if (currentPreset === 'sunset') {
      renderer.toneMappingExposure = 1.06
      hemi.color.setHex(0xffbe8a)
      hemi.groundColor.setHex(0x281e2b)
      hemi.intensity = 0.56
      key.color.setHex(0xff9b4a)
      key.position.set(-7.2, 2.3, 5.4)
      key.intensity = 1.48
      fill.color.setHex(0x7c93d8)
      fill.position.set(6.0, 4.2, -4.5)
      fill.intensity = 0.48
      rim.color.setHex(0xffd088)
      rim.intensity = 0.42
      domeUniforms.uCoveCenter.value.setHex(0xc96b45)
      domeUniforms.uCoveMid.value.setHex(0x44304c)
      domeUniforms.uCoveEdge.value.setHex(0x161428)
      domeUniforms.uCoveFloor.value.setHex(0x231d24)
      coveFloorMat.color.setHex(0x29222a)
      coveFloorMat.roughness = 0.56
      coveFloorMat.metalness = 0.08
      coveFloorMat.envMapIntensity = 0.46
      coveFloorUniforms.uFlCoveFloor.value.setHex(0x231d24)
      castShadowMat.color.setHex(0x120a14)
      castShadowMat.opacity = 0.20
      backdropColor.setHex(0x44304c)
    } else if (currentPreset === 'neon') {
      renderer.toneMappingExposure = 1.08
      hemi.color.setHex(0x304868)
      hemi.groundColor.setHex(0x120b18)
      hemi.intensity = 0.36
      key.color.setHex(0x32d6ff)
      key.position.set(-5.6, 3.6, 4.8)
      key.intensity = 0.92
      fill.color.setHex(0xff3898)
      fill.position.set(5.8, 3.2, -3.5)
      fill.intensity = 0.85
      rim.color.setHex(0xffcf88)
      rim.position.set(0.4, 5.4, -6.5)
      rim.intensity = 0.52
      domeUniforms.uCoveCenter.value.setHex(0x17243b)
      domeUniforms.uCoveMid.value.setHex(0x0b0e18)
      domeUniforms.uCoveEdge.value.setHex(0x05060b)
      domeUniforms.uCoveFloor.value.setHex(0x0a0d14)
      coveFloorMat.color.setHex(0x121620)
      coveFloorMat.roughness = 0.28
      coveFloorMat.metalness = 0.18
      coveFloorMat.envMapIntensity = 0.78
      coveFloorUniforms.uFlCoveFloor.value.setHex(0x0a0d14)
      castShadowMat.color.setHex(0x020307)
      castShadowMat.opacity = 0.18
      backdropColor.setHex(0x0b0e18)
    } else {
      backdropColor.setHex(currentPreset === 'cove' ? p.coveMid : p.voidHorizon)
    }
    syncVisibility()
    bakeShadow()
  }

  if (isOutdoorPreset(currentPreset)) {
    applyLightingAndMaterials()
  }

  const refreshEnvAndPalette = () => {
    const nextEnv = buildStudioEnv(renderer, currentTheme, currentPreset)
    const oldEnv = envTarget
    envTarget = nextEnv
    stage.environment = envTarget.texture
    oldEnv.dispose()
    applyLightingAndMaterials()
  }

  const setTheme = (theme: StudioTheme) => {
    if (theme === currentTheme) return
    currentTheme = theme
    refreshEnvAndPalette()
  }

  const setPreset = (preset: StudioPreset) => {
    if (preset === currentPreset) return
    currentPreset = preset
    refreshEnvAndPalette()
  }

  const studioTextures: T.CanvasTexture[] = [
    shadowTex,
    microCementTex,
    monolithTex,
    areaHaloTex,
    frameHaloTex,
    concreteTex,
    coveFloorRoughTex,
    coveSoftboxTex,
  ]

  const onContextRestored = () => {
    refreshEnvAndPalette()
    for (const tex of studioTextures) {
      tex.needsUpdate = true
    }
    if (topShadowLight.shadow.map) {
      topShadowLight.shadow.map.dispose()
      topShadowLight.shadow.map = null
    }
    bakeShadow()
  }

  const dispose = () => {
    stage.environment = null
    stage.remove(lights)
    stage.remove(shadowPlane)
    stage.remove(castShadowPlane)
    stage.remove(blackboxGroup)
    stage.remove(atriumGroup)
    stage.remove(coveGroup)

    shadowPlane.geometry.dispose()
    shadowMat.dispose()
    shadowTex.dispose()
    castShadowPlane.geometry.dispose()
    castShadowMat.dispose()

    voidDome.geometry.dispose()
    voidDomeMat.dispose()
    stageFloorMesh.geometry.dispose()
    stageFloorMat.dispose()
    microCementTex.dispose()
    trussInstanced.dispose()
    cableInstanced.dispose()
    trussTubeGeo.dispose()
    trussMat.dispose()
    cableMat.dispose()
    rigHousingMat.dispose()
    unitBoxGeo.dispose()
    unitPlaneGeo.dispose()
    monolithTex.dispose()
    areaFaceMat.dispose()
    areaHaloTex.dispose()
    areaHaloMat.dispose()
    frameTubeMat.dispose()
    frameHaloTex.dispose()
    frameHaloMat.dispose()

    atriumFloorMesh.geometry.dispose()
    atriumFloorMat.dispose()
    atriumPlinthDisk.geometry.dispose()
    atriumPlinthTopMat.dispose()
    atriumPlinthSideMat.dispose()
    concreteTex.dispose()
    for (const row of wallRows) {
      for (const mesh of row) mesh.material.dispose()
    }
    ledgeMesh.geometry.dispose()
    ledgeMesh.material.dispose()
    atriumSoffitMat.dispose()
    atriumShaftMat.dispose()
    atriumSkyCapMat.dispose()
    atriumFrameHousingMat.dispose()
    atriumFrameLedMat.dispose()

    studioDome.geometry.dispose()
    domeMat.dispose()
    coveFloorMesh.geometry.dispose()
    coveFloorMat.dispose()
    coveFloorRoughTex.dispose()
    coveSoftboxTex.dispose()
    softboxMat.dispose()

    topShadowLight.shadow.map?.dispose()
    envTarget.dispose()
  }

  return {
    get envTarget() {
      return envTarget
    },
    lights,
    shadowPlane,
    backdropColor,
    setTheme,
    setPreset,
    fitToVehicle,
    updateCamera,
    bakeShadow,
    onContextRestored,
    dispose,
  }
}

/**
 * Capture a clean 670x376 FH6 showroom thumbnail (16:9 hero 3/4 view) as base64 PNG
 * preserving the active automotive studio lighting rig.
 */
export function captureShowroomThumb(
  renderer: T.WebGLRenderer,
  stage: T.Scene,
  bounds: T.Box3,
  _backdropHex = '#090B0F',
  rig?: StudioRig,
  liveCamera?: T.Camera,
): string {
  const width = 670
  const height = 376
  const center = bounds.getCenter(new T.Vector3())
  const size = bounds.getSize(new T.Vector3())
  const radius = Math.max(size.length() * 0.5, 1.0)

  const cam = new T.PerspectiveCamera(31, width / height, 0.05, 180)
  const dir = new T.Vector3(-0.88, 0.34, 0.92).normalize()
  const dist = (radius / Math.sin(T.MathUtils.degToRad(cam.fov * 0.5))) * 0.96
  cam.position.copy(center).addScaledVector(dir, dist)
  cam.lookAt(center.x, center.y - size.y * 0.04, center.z)
  cam.updateMatrixWorld()

  const prevSize = new T.Vector2()
  renderer.getSize(prevSize)
  const prevRatio = renderer.getPixelRatio()

  try {
    rig?.updateCamera(cam)
    renderer.setPixelRatio(1)
    renderer.setSize(width, height, false)
    renderer.render(stage, cam)
    const dataUrl = renderer.domElement.toDataURL('image/png')
    return dataUrl.split(',')[1] || ''
  } finally {
    if (liveCamera) rig?.updateCamera(liveCamera)
    renderer.setPixelRatio(prevRatio)
    renderer.setSize(prevSize.x, prevSize.y, false)
  }
}
