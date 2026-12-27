/**
 * Custom FH6 physical car-paint & dual-plane decal shader built on Three.js 0.180 MeshPhysicalMaterial.
 *
 * Capabilities:
 * - True view-dependent Fresnel two-tone flop (Base <-> Highlight color across curved panels)
 * - 3D object-space metallic micro-flake sparkle (zero UV stretch across panels)
 * - Procedural carbon fiber twill, Kevlar weave, brushed metal, camo & wood patterns (distance-filtered)
 * - Per-pixel vinyl-vs-paint material separation: masked pixels (alpha=0) expose live 3D carpaint/carbon/chrome,
 *   while painted vinyl pixels independently adopt FH6 vinyl_finish [-1 matte .. +1 gloss] roughness & clearcoat
 * - Physical unattenuated glass & clear-polycarbonate headlight specular + Fresnel grazing transparency
 * - Anti-aliased rear-window defroster heater wires & procedural moulded tire sidewall ribs
 * - Non-blocking time-sliced 7-axis cavity AO + 4-lobe silhouette tire contact shadow baker
 * - Strict dual-plane isolation: paint decal atlas vs glass decal atlas never cross-bleed
 */
import * as T from 'three'
import {
  type LiveryPaintState,
  type PaintPatternKind,
  type PaintZone,
  resolveEffectivePaintSlot,
  resolveFinishPreset,
  vinylGlossToClearcoat,
  vinylGlossToRoughness,
} from './paintCatalog'

export type MaterialRole =
  | 'carpaint'
  | 'glass'
  | 'trim_rubber'
  | 'chrome_metal'
  | 'badge_textured'
  | 'carbon_fiber'
  | 'light_lens'
  | 'wheel_rim'
  | 'tire_rubber'
  | 'brake_rotor'
  | 'brake_caliper'
  | 'interior_dark'

const PATTERN_CODE: Record<PaintPatternKind, number> = {
  solid: 0,
  metallic: 1,
  two_tone: 2,
  flake: 3,
  prisma: 4,
  carbon: 5,
  kevlar: 6,
  brushed: 7,
  chrome: 0,
  camo: 8,
  wood: 9,
}

export interface SharedDecalUniforms {
  uPaintDecalMap: { value: T.Texture | null }
  uGlassDecalMap: { value: T.Texture | null }
  uHasPaintDecal: { value: number }
  uHasGlassDecal: { value: number }
  uDetailDecalMap: { value: T.Texture | null }
  uDetailMaskMap: { value: T.Texture | null }
  uDetailPlane: { value: number }
  uDetailUvBounds: { value: T.Vector4 }
  uVinylRoughness: { value: number }
  uVinylMetalness: { value: number }
  uVinylClearcoat: { value: number }
  uVinylClearcoatRoughness: { value: number }
  uSectionMaskMap: { value: T.Texture | null }
  uSectionHighlightColor: { value: T.Color }
  uSectionHighlightAlpha: { value: number }
  uSectionHighlightPlane: { value: number }
}

export interface ZoneUniforms {
  uFlBaseColor: { value: T.Color }
  uFlSecondaryColor: { value: T.Color }
  uFlFlopPower: { value: number }
  uFlFlakeIntensity: { value: number }
  uFlFlakeScale: { value: number }
  uFlPattern: { value: number }
  uFlIsGlass: { value: number }
  uFlGlassOpacity: { value: number }
}

export interface ShowroomMaterialEntry {
  mesh: T.Mesh
  role: MaterialRole
  zone: PaintZone
  paintHash: string | null
  decalPlane: 0 | 1 | null
  material: T.MeshPhysicalMaterial
  zoneUniforms: ZoneUniforms
  stockColor: T.Color
  stockMetalness: number
  stockRoughness: number
  stockClearcoat: number
  stockClearcoatRoughness: number
  stockEnvIntensity: number
  stockSpecularIntensity: number
}

export function createSharedDecalUniforms(): SharedDecalUniforms {
  return {
    uPaintDecalMap: { value: null },
    uGlassDecalMap: { value: null },
    uHasPaintDecal: { value: 0 },
    uHasGlassDecal: { value: 0 },
    uDetailDecalMap: { value: null },
    uDetailMaskMap: { value: null },
    uDetailPlane: { value: 0 },
    uDetailUvBounds: { value: new T.Vector4(0, 0, 1, 1) },
    uVinylRoughness: { value: vinylGlossToRoughness(0) },
    uVinylMetalness: { value: 0 },
    uVinylClearcoat: { value: vinylGlossToClearcoat(0) },
    uVinylClearcoatRoughness: { value: 0.14 },
    uSectionMaskMap: { value: null },
    uSectionHighlightColor: { value: new T.Color('#4CBF82') },
    uSectionHighlightAlpha: { value: 0 },
    uSectionHighlightPlane: { value: 1 },
  }
}

const VERT_PARS = /* glsl */ `
attribute vec3 flDecalUv;
attribute float flShadow;
varying vec3 vFlDecalUv;
varying vec3 vFlObjPos;
varying vec3 vFlObjNormal;
varying float vFlShadow;
`

const VERT_BODY = /* glsl */ `
vFlDecalUv = flDecalUv;
vFlShadow = flShadow;
vFlObjPos = position;
vFlObjNormal = normal;
#ifdef FL_HEATER_GRID
  vFlObjPos.z = uv.y;
#endif
`

const FRAG_PARS = /* glsl */ `
varying vec3 vFlDecalUv;
varying vec3 vFlObjPos;
varying vec3 vFlObjNormal;
varying float vFlShadow;

uniform vec3 uFlBaseColor;
uniform vec3 uFlSecondaryColor;
uniform float uFlFlopPower;
uniform float uFlFlakeIntensity;
uniform float uFlFlakeScale;
uniform float uFlPattern;
uniform float uFlIsGlass;
#if defined(FL_SIDEWALL) || defined(FL_ROTOR)
  uniform vec3 uFlWheel;
#endif
#ifdef FL_SIDEWALL
  float flRib(float r, float midpoint, float w) {
    float a = max(fwidth(r), 0.0001);
    return min(1.0, w / a) * (1.0 - smoothstep(max(0.0, w - a), w + a, abs(r - midpoint)));
  }
#endif
uniform float uFlGlassOpacity;

uniform sampler2D uPaintDecalMap;
uniform sampler2D uGlassDecalMap;
uniform float uHasPaintDecal;
uniform float uHasGlassDecal;
uniform sampler2D uDetailDecalMap;
uniform sampler2D uDetailMaskMap;
uniform float uDetailPlane;
uniform vec4 uDetailUvBounds;
uniform float uVinylRoughness;
uniform float uVinylMetalness;
uniform float uVinylClearcoat;
uniform float uVinylClearcoatRoughness;
uniform sampler2D uSectionMaskMap;
uniform vec3 uSectionHighlightColor;
uniform float uSectionHighlightAlpha;
uniform float uSectionHighlightPlane;

float flHash31(vec3 p) {
  p = fract(p * vec3(443.8975, 397.2973, 491.1871));
  p += dot(p, p.yzx + 19.19);
  return fract((p.x + p.y) * p.z);
}

vec3 flSpectrum(float t) {
  return 0.5 + 0.5 * cos(6.28318 * (t + vec3(0.0, 0.33, 0.67)));
}

vec2 flTriplanarCoord(vec3 p, vec3 n) {
  vec3 an = abs(n);
  if (an.y >= an.x && an.y >= an.z) return p.xz;
  if (an.x >= an.z) return p.zy;
  return p.xy;
}
`

const FRAG_AFTER_NORMAL = /* glsl */ `
float flVinylAlpha = 0.0;
{
  vec3 flN = normalize(normal);
  vec3 flV = normalize(vViewPosition);
  float flDotNV = clamp(dot(flN, flV), 0.0, 1.0);
  vec3 flObjN = normalize(vFlObjNormal);
  vec2 flTri = flTriplanarCoord(vFlObjPos, flObjN);

  vec3 paintRgb = uFlBaseColor;

  if (uFlIsGlass < 0.5) {
    // 1. View-dependent Fresnel two-tone flop
    if (uFlFlopPower > 0.01) {
      float flop = pow(1.0 - flDotNV, uFlFlopPower);
      paintRgb = mix(uFlBaseColor, uFlSecondaryColor, clamp(flop * 1.15, 0.0, 1.0));
    }

    // 2. Prisma / Chameleon iridescent shift
    if (abs(uFlPattern - 4.0) < 0.5) {
      float shift = pow(1.0 - flDotNV, 1.45);
      vec3 spec = flSpectrum(shift * 0.72 + 0.12);
      paintRgb = mix(paintRgb, mix(uFlSecondaryColor, spec, 0.45), clamp(shift * 0.85, 0.0, 0.85));
    }

    // 3. Carbon fiber / Kevlar 2x2 twill weave (distance-filtered to prevent moiré)
    if (abs(uFlPattern - 5.0) < 0.5 || abs(uFlPattern - 6.0) < 0.5) {
      vec2 wuv = flTri * uFlFlakeScale;
      vec2 cell = floor(wuv);
      vec2 f = fract(wuv);
      float diag = mod(cell.x + cell.y, 4.0);
      float warp = step(2.0, diag);
      float sheen = warp > 0.5
        ? smoothstep(0.08, 0.5, f.x) * (1.0 - smoothstep(0.5, 0.92, f.x))
        : smoothstep(0.08, 0.5, f.y) * (1.0 - smoothstep(0.5, 0.92, f.y));
      float orientBoost = mix(0.68, 1.38, warp * (0.45 + 0.55 * flDotNV) + (1.0 - warp) * (1.0 - 0.35 * flDotNV));
      vec3 fiberBase = abs(uFlPattern - 6.0) < 0.5
        ? mix(uFlBaseColor * 0.55, vec3(0.42, 0.34, 0.12) * max(length(uFlBaseColor), 0.35), warp)
        : uFlBaseColor;
      vec2 footprint = fwidth(wuv);
      float detail = 1.0 - smoothstep(0.24, 0.88, max(footprint.x, footprint.y));
      paintRgb = mix(uFlBaseColor * 0.88, fiberBase * (0.45 + 0.75 * sheen) * orientBoost, detail);
      roughnessFactor = clamp(roughnessFactor + mix(0.08, -0.05, sheen) * detail, 0.05, 0.95);
    }

    // 4. Brushed metal micro-grooves
    if (abs(uFlPattern - 7.0) < 0.5) {
      float streak = flHash31(vec3(floor(flTri.x * uFlFlakeScale * 0.15), floor(flTri.y * uFlFlakeScale * 2.2), 1.0));
      float modTone = mix(0.90, 1.10, streak);
      paintRgb *= modTone;
      roughnessFactor = clamp(roughnessFactor + (streak - 0.5) * 0.12, 0.08, 0.9);
    }

    // 5. Procedural camo patches
    if (abs(uFlPattern - 8.0) < 0.5) {
      vec2 cuv = flTri * max(uFlFlakeScale * 0.25, 2.0);
      float h1 = flHash31(vec3(floor(cuv), 2.0));
      float h2 = flHash31(vec3(floor(cuv * 0.5 + 3.1), 5.0));
      float patchVal = step(0.48, h1 * 0.65 + h2 * 0.35);
      paintRgb = mix(uFlBaseColor, uFlSecondaryColor, patchVal);
    }

    // 6. Procedural satin wood grain
    if (abs(uFlPattern - 9.0) < 0.5) {
      vec2 wuv = flTri * max(uFlFlakeScale * 0.35, 3.0);
      float grain = sin(wuv.x * 9.0 + sin(wuv.y * 2.4) * 2.8) * 0.5 + 0.5;
      paintRgb = mix(uFlBaseColor * 0.58, uFlBaseColor * 1.18, grain);
    }

    // 7. Metallic micro-flake sparkle (world/object-space, zero UV stretch)
    if (uFlFlakeIntensity > 0.001) {
      vec3 cell = floor(vFlObjPos * max(uFlFlakeScale, 16.0));
      float rnd = flHash31(cell);
      float glint = smoothstep(0.74, 0.995, rnd);
      float angleBoost = 0.35 + 0.65 * pow(flDotNV, 0.8);
      vec3 flakeCol = mix(uFlBaseColor * 1.35 + vec3(0.12), uFlSecondaryColor * 1.35, uFlFlopPower > 0.01 ? 0.78 : 0.25);
      paintRgb = mix(paintRgb, flakeCol, clamp(glint * uFlFlakeIntensity * angleBoost * 0.65, 0.0, 0.72));
    }

    diffuseColor.rgb = paintRgb;
    #ifdef FL_CLEAR_LENS
      float lensFres = pow(1.0 - flDotNV, 2.55);
      diffuseColor.a = clamp(mix(uFlGlassOpacity, max(uFlGlassOpacity, 0.44), lensFres), 0.05, 0.96);
    #endif
  } else {
    diffuseColor.rgb = uFlBaseColor;
    // Automotive glass is smoky-clear straight-on and mirror-dense at grazing windshield/roof angles
    float glassFres = pow(1.0 - flDotNV, 2.35);
    diffuseColor.a = clamp(mix(uFlGlassOpacity * 0.66, max(uFlGlassOpacity, 0.84), glassFres), 0.12, 0.96);
  }

  #ifdef FL_SIDEWALL
    // Fine moulded rubber around the bead and shoulder, filtered at a distance.
    vec2 radial = (vFlObjPos.yz - uFlWheel.xy) * uFlWheel.z;
    float r = length(radial);
    float wall = smoothstep(0.38, 0.91, abs(flObjN.x));
    float lip = flRib(r, 0.745, 0.006) + flRib(r, 0.771, 0.003) + flRib(r, 0.947, 0.005);
    float groove = flRib(r, 0.754, 0.004) + flRib(r, 0.956, 0.005);
    float rib = smoothstep(0.79, 0.81, r) * (1.0 - smoothstep(0.89, 0.91, r));
    float a = atan(radial.y, radial.x) * 162.0;
    float band = rib * (1.0 - smoothstep(0.8, 3.0, fwidth(a))) * sin(a);
    diffuseColor.rgb *= 1.0 + wall * (0.32 * lip - 0.48 * groove + 0.16 * band);
    roughnessFactor = clamp(roughnessFactor + wall * (0.10 * groove - 0.20 * lip + 0.05 * band), 0.18, 0.92);
    normal = normalize(normal + wall * (lip - groove) * 0.28 * (viewMatrix * vec4(0.0, radial, 0.0)).xyz);
  #endif
  #ifdef FL_ROTOR
    // Recessed dark rotor bell + concentric machined friction ring with anisotropic bow-tie metallic glint
    vec2 rotorRad = (vFlObjPos.yz - uFlWheel.xy) * uFlWheel.z;
    float rotorR = length(rotorRad);
    float rotorAng = atan(rotorRad.y, rotorRad.x);
    float bellMask = smoothstep(0.40, 0.47, rotorR);
    float outerFade = 1.0 - 0.34 * smoothstep(0.88, 1.0, rotorR);
    float aniso = pow(abs(sin(rotorAng * 2.0 + 0.62)), 1.55);
    float grooveFreq = rotorR * 138.0;
    float grooveFade = 1.0 - smoothstep(0.7, 2.6, fwidth(grooveFreq));
    float grooves = 0.92 + 0.12 * sin(grooveFreq) * grooveFade;
    float rotorTone = mix(0.32, (0.44 + 0.78 * aniso) * grooves * outerFade, bellMask);
    diffuseColor.rgb *= rotorTone;
    roughnessFactor = clamp(mix(0.52, 0.24 + 0.22 * (1.0 - aniso), bellMask), 0.14, 0.85);
  #endif
  #ifdef FL_HEATER_GRID
    float line = vFlObjPos.z * 16.0;
    float width = max(fwidth(line), 0.0001);
    float t = abs(fract(line + 0.5) - 0.5);
    float coverage = clamp((0.022 + 0.5 * width - t) / width, 0.0, 1.0);
    diffuseColor.a *= mix(min(0.044 / width, coverage), 0.044, smoothstep(0.4, 1.0, width));
  #endif

  // 8. Dual-plane decal sampling (plane 1 = body paint, plane 2 = window glass)
  //    + optional active-section 4K-wide super-sharp detail channel (equivalent to 8K-12K full atlas!)
  bool validUv = all(greaterThanEqual(vFlDecalUv.xy, vec2(0.0))) && all(lessThanEqual(vFlDecalUv.xy, vec2(1.0)));
  if (validUv) {
    vec4 vinyl = vec4(0.0);
    bool usedDetail = false;
    if (uDetailPlane > 0.5 && abs(vFlDecalUv.z - uDetailPlane) < 0.4) {
      vec2 duv = (vFlDecalUv.xy - uDetailUvBounds.xy) * uDetailUvBounds.zw;
      if (duv.x >= 0.0 && duv.x <= 1.0 && duv.y >= 0.0 && duv.y <= 1.0) {
        float dm = texture2D(uDetailMaskMap, vFlDecalUv.xy).r;
        if (dm > 0.5) {
          vinyl = texture2D(uDetailDecalMap, duv);
          usedDetail = true;
        }
      }
    }
    if (!usedDetail) {
      if (vFlDecalUv.z > 0.5 && vFlDecalUv.z < 1.5 && uHasPaintDecal > 0.5) {
        vinyl = texture2D(uPaintDecalMap, vFlDecalUv.xy);
      } else if (vFlDecalUv.z > 1.5 && uHasGlassDecal > 0.5) {
        vinyl = texture2D(uGlassDecalMap, vFlDecalUv.xy);
      }
    }

    flVinylAlpha = clamp(vinyl.a, 0.0, 1.0);
    if (flVinylAlpha > 0.002) {
      // Decal replaces paint color & independently controls vinyl roughness/metalness/clearcoat
      diffuseColor.rgb = mix(diffuseColor.rgb, vinyl.rgb, flVinylAlpha);
      if (uFlIsGlass > 0.5) {
        diffuseColor.a = mix(diffuseColor.a, 1.0, flVinylAlpha);
      }
      roughnessFactor = mix(roughnessFactor, uVinylRoughness, flVinylAlpha);
      metalnessFactor = mix(metalnessFactor, uVinylMetalness, flVinylAlpha);
    }

    // Optional soft active-section highlight guide on the 3D shell (respects paint vs glass plane)
    if (uSectionHighlightAlpha > 0.002 && abs(vFlDecalUv.z - uSectionHighlightPlane) < 0.4) {
      float m = texture2D(uSectionMaskMap, vFlDecalUv.xy).r;
      if (m > 0.5) {
        diffuseColor.rgb = mix(diffuseColor.rgb, uSectionHighlightColor, uSectionHighlightAlpha * 0.34);
      }
    }
  }
}
`

const FRAG_AFTER_LIGHTS_PHYSICAL = /* glsl */ `
#ifdef USE_CLEARCOAT
  if (flVinylAlpha > 0.002) {
    material.clearcoat = mix(material.clearcoat, uVinylClearcoat, flVinylAlpha);
    material.clearcoatRoughness = mix(material.clearcoatRoughness, uVinylClearcoatRoughness, flVinylAlpha);
  }
  // With a clear lacquer layer on top, do not count a second air-to-resin dielectric interface
  // at the buried base coat. Preserve conductor reflections on metallic paint and metallic vinyl.
  float buried = material.clearcoat * (1.0 - metalnessFactor);
  material.specularColor = max(vec3(0.0), material.specularColor - vec3(0.04 * buried * 0.96));
  material.specularF90 *= 1.0 - buried * 0.96;
#endif
`

const FRAG_BEFORE_OPAQUE = /* glsl */ `
outgoingLight *= mix(0.20, 1.0, pow(max(1.0 - vFlShadow, 0.0), 1.18));
#ifdef FL_GLASS_SPECULAR
  if (diffuseColor.a < 0.995) {
    vec3 flGlassSpec = (reflectedLight.indirectSpecular + reflectedLight.directSpecular) * (1.0 - flVinylAlpha);
    vec3 flGlassBody = max(vec3(0.0), outgoingLight - flGlassSpec);
    float flSpecAlpha = clamp(max3(flGlassSpec) * 0.92, 0.0, 1.0);
    float flOutAlpha = clamp(diffuseColor.a + flSpecAlpha * (1.0 - diffuseColor.a), 0.04, 1.0);
    outgoingLight = (flGlassBody * diffuseColor.a + flGlassSpec) / flOutAlpha;
    diffuseColor.a = flOutAlpha;
  }
#endif
#include <opaque_fragment>
`

const ROLE_DEFAULTS: Record<
  MaterialRole,
  { color: string; metalness: number; roughness: number; clearcoat: number; opacity?: number; envIntensity: number }
> = {
  carpaint: { color: '#E8EAEE', metalness: 0.08, roughness: 0.15, clearcoat: 1.0, envIntensity: 1.32 },
  glass: { color: '#0E131A', metalness: 0.04, roughness: 0.04, clearcoat: 1.0, opacity: 0.50, envIntensity: 1.85 },
  trim_rubber: { color: '#1A1D23', metalness: 0.02, roughness: 0.74, clearcoat: 0.0, envIntensity: 0.62 },
  chrome_metal: { color: '#DCE2EA', metalness: 0.96, roughness: 0.10, clearcoat: 0.28, envIntensity: 1.55 },
  badge_textured: { color: '#FFFFFF', metalness: 0.16, roughness: 0.24, clearcoat: 0.72, envIntensity: 1.12 },
  carbon_fiber: { color: '#1E2228', metalness: 0.28, roughness: 0.30, clearcoat: 0.82, envIntensity: 1.18 },
  light_lens: { color: '#C4CCD6', metalness: 0.86, roughness: 0.15, clearcoat: 0.40, opacity: 1.0, envIntensity: 1.72 },
  wheel_rim: { color: '#B4BAC2', metalness: 0.94, roughness: 0.18, clearcoat: 0.28, envIntensity: 1.58 },
  tire_rubber: { color: '#181A1F', metalness: 0.0, roughness: 0.58, clearcoat: 0.0, envIntensity: 0.68 },
  brake_rotor: { color: '#6E747E', metalness: 0.92, roughness: 0.32, clearcoat: 0.0, envIntensity: 1.38 },
  brake_caliper: { color: '#C62028', metalness: 0.36, roughness: 0.22, clearcoat: 0.88, envIntensity: 1.22 },
  interior_dark: { color: '#1B1E23', metalness: 0.0, roughness: 0.86, clearcoat: 0.0, envIntensity: 0.32 },
}

export function inferRoleFromMesh(mesh: T.Mesh, extras: Record<string, unknown> | undefined): MaterialRole {
  const matName = String((mesh.material as T.Material | undefined)?.name || '').toLowerCase()
  const extraRole = String(extras?.material_role || extras?.pbr_role || '').toLowerCase()
  const key = extraRole || matName
  if (key in ROLE_DEFAULTS) return key as MaterialRole
  if (key.includes('glass') || key.includes('window')) return 'glass'
  if (key.includes('caliper')) return 'brake_caliper'
  if (key.includes('rotor') || key.includes('disc')) return 'brake_rotor'
  if (key.includes('tire') || key.includes('tyre')) return 'tire_rubber'
  if (key.includes('wheel') || key.includes('rim')) return 'wheel_rim'
  if (key.includes('interior')) return 'interior_dark'
  if (key.includes('carbon')) return 'carbon_fiber'
  if (key.includes('chrome') || key.includes('metal')) return 'chrome_metal'
  if (key.includes('lens') || key.includes('light')) return 'light_lens'
  if (key.includes('trim') || key.includes('rubber') || key.includes('plastic')) return 'trim_rubber'
  return 'carpaint'
}

export function inferZoneFromMesh(role: MaterialRole, extras: Record<string, unknown> | undefined): PaintZone {
  const raw = String(extras?.paint_zone || '').toLowerCase()
  if (
    raw === 'body' ||
    raw === 'hood' ||
    raw === 'wing' ||
    raw === 'mirror' ||
    raw === 'rims' ||
    raw === 'brakes' ||
    raw === 'window_tint' ||
    raw === 'none'
  ) {
    return raw
  }
  if (role === 'carpaint') return 'body'
  if (role === 'glass') return 'window_tint'
  if (role === 'wheel_rim') return 'rims'
  if (role === 'brake_caliper') return 'brakes'
  return 'none'
}

/**
 * Attach custom flDecalUv (u, v, plane) buffer attribute onto a mesh geometry so
 * the custom shader never depends on Three.js internal USE_UV1 macro heuristics.
 *
 * NOTE: FH6 normalizes BOTH uv1.x and uv1.y by atlas HEIGHT (`atlas_units_per_uv3`),
 * so on 2:1 atlases (e.g. 2048x1024), uv1.x spans [0, 2] and must be multiplied by
 * `uvXScale = atlasHeight / atlasWidth` to sample [0, 1] canvas textures accurately.
 */
export function attachDecalUvAttribute(geo: T.BufferGeometry, decalPlane: 0 | 1 | null, uvXScale = 1): void {
  const pos = geo.getAttribute('position')
  if (!pos) return
  const uv1 = geo.getAttribute('uv1')
  const arr = new Float32Array(pos.count * 3)
  if (decalPlane !== null && uv1) {
    const planeFlag = decalPlane === 0 ? 1.0 : 2.0
    const sx = Number.isFinite(uvXScale) && uvXScale > 0 ? uvXScale : 1
    for (let i = 0; i < pos.count; i++) {
      const u = uv1.getX(i)
      const v = uv1.getY(i)
      if (Number.isFinite(u) && Number.isFinite(v)) {
        arr[i * 3] = u * sx
        arr[i * 3 + 1] = v
        arr[i * 3 + 2] = planeFlag
      }
    }
  }
  geo.setAttribute('flDecalUv', new T.BufferAttribute(arr, 3))
}

// The GLB contains neutral per-role swatches rather than raw game albedo textures.
// Refine non-paint stock finishes from each primitive's native Forza material name
// while keeping surface IDs and customizable paint zones untouched.
function stockSurface(role: MaterialRole, extras: Record<string, unknown> | undefined) {
  const name = String((extras?.material as { name?: string })?.name || '').toLowerCase()
  const shader = String(extras?.material_shader || '').toLowerCase()
  const finish = { ...ROLE_DEFAULTS[role] }

  if (role === 'trim_rubber') {
    if (/^mirror(left|right)$/.test(name)) {
      finish.color = '#d8dfe8'
      finish.metalness = 0.98
      finish.roughness = 0.03
      finish.clearcoat = 1.0
      finish.envIntensity = 1.75
    } else if (/grill|radiator|backfac|undercarriage|zeroblack|blackhole/.test(name) || shader.includes('blackhole') || shader.includes('undercarriage') || shader.includes('grille')) {
      finish.color = '#101215'
      finish.roughness = 0.82
    } else if (/blackglass|windshieldbanner|blkpaint|plastic_hgl/.test(name)) {
      finish.color = '#14161a'
      finish.roughness = 0.28
      finish.clearcoat = 0.32
      finish.envIntensity = 0.95
    } else if (name === 'color_paint') {
      finish.color = '#33353a'
      finish.roughness = 0.34
      finish.clearcoat = 0.42
    } else {
      finish.color = '#202328'
    }
  } else if (role === 'chrome_metal') {
    if (/painted_metal_red|_red\b/.test(name)) {
      finish.color = '#ba1620'
      finish.metalness = 0.52
      finish.roughness = 0.26
      finish.clearcoat = 0.55
      finish.envIntensity = 1.2
    } else if (/black|\bblk|blkmetal|exhausthole/.test(name)) {
      finish.color = '#24272c'
      finish.metalness = 0.58
      finish.roughness = 0.28
      finish.envIntensity = 1.02
    } else if (shader.includes('paint/paintedmetal') || shader.includes('paint/metalpowder')) {
      // Authoritative painted/powder-coated metal (chassis/jambs/trim), not mirror silver chrome
      finish.color = '#30343c'
      finish.metalness = 0.36
      finish.roughness = 0.38
      finish.clearcoat = 0.32
      finish.envIntensity = 0.95
    } else if (shader.includes('metal/gunmetal')) {
      finish.color = '#3b4048'
      finish.metalness = 0.78
      finish.roughness = 0.30
      finish.envIntensity = 1.18
    } else if (shader.includes('metal/anodized')) {
      finish.color = '#2d3139'
      finish.metalness = 0.72
      finish.roughness = 0.34
      finish.envIntensity = 1.08
    } else if (shader.includes('metal/gold')) {
      finish.color = '#c8a44d'
      finish.metalness = 0.90
      finish.roughness = 0.22
      finish.envIntensity = 1.38
    } else if (shader.includes('metal/copper')) {
      finish.color = '#b8734b'
      finish.metalness = 0.88
      finish.roughness = 0.26
      finish.envIntensity = 1.30
    } else if (shader.includes('metal/bronze')) {
      finish.color = '#8d7458'
      finish.metalness = 0.84
      finish.roughness = 0.28
      finish.envIntensity = 1.25
    } else if (shader.includes('metal/steel') || shader.includes('metal/titanium')) {
      finish.color = '#7d848e'
      finish.metalness = 0.86
      finish.roughness = 0.28
      finish.envIntensity = 1.28
    } else if (shader.includes('metal/aluminum')) {
      finish.color = '#9ea4ac'
      finish.metalness = 0.88
      finish.roughness = 0.24
      finish.envIntensity = 1.32
    } else if (shader.startsWith('detail/') || shader.startsWith('label/')) {
      finish.color = '#3a3e46'
      finish.metalness = 0.65
      finish.roughness = 0.36
      finish.envIntensity = 1.05
    } else if (shader.includes('metal/chrome')) {
      if (/satin|brushed/.test(name)) {
        finish.color = '#c4cbd4'
        finish.roughness = 0.22
      }
    } else if (/gunmetal|anodized|tarnish/.test(name)) {
      finish.color = '#3b4048'
      finish.metalness = 0.74
      finish.roughness = 0.32
      finish.envIntensity = 1.14
    } else if (/paint|rgh|rough|detail_metallic|screw_metallic/.test(name)) {
      finish.color = '#424750'
      finish.metalness = 0.48
      finish.roughness = 0.36
      finish.envIntensity = 1.02
    } else if (/alloy|steel|satin|aluminu?m|titanium|brushed/.test(name)) {
      finish.color = '#969ca4'
      finish.metalness = 0.86
      finish.roughness = 0.25
      finish.envIntensity = 1.28
    }
  } else if (role === 'light_lens') {
    if (/clear/.test(name)) {
      // Outer clear polycarbonate headlight / lamp cover
      finish.color = '#0e151d'
      finish.metalness = 0.0
      finish.roughness = 0.025
      finish.clearcoat = 1.0
      finish.opacity = 0.08
      finish.envIntensity = 2.15
    } else if (/limotint|opaque/.test(name)) {
      finish.color = '#10151c'
      finish.metalness = 0.04
      finish.roughness = 0.04
      finish.clearcoat = 1.0
      finish.opacity = name.includes('opaque') ? 0.94 : 0.66
      finish.envIntensity = 1.85
    } else if (/_red|\bred\b|_tailbr|_brake|_rain/.test(name)) {
      // Translucent ruby taillight / brake / FIA rain acrylic
      finish.color = '#9e0810'
      finish.metalness = 0.08
      finish.roughness = 0.05
      finish.clearcoat = 1.0
      finish.opacity = 0.90
      finish.envIntensity = 1.85
    } else if (/_turn|amber|orange/.test(name)) {
      finish.color = '#c96a12'
      finish.metalness = 0.18
      finish.roughness = 0.08
      finish.clearcoat = 1.0
      finish.opacity = 0.90
      finish.envIntensity = 1.7
    } else if (/surround/.test(name)) {
      finish.color = '#1c1f25'
      finish.metalness = 0.32
      finish.roughness = 0.28
      finish.clearcoat = 0.3
      finish.opacity = 1.0
      finish.envIntensity = 1.15
    } else {
      // Internal projector bowls, LED bulbs & metallic lamp backing (lbk_*, headlight, foglight, etc.)
      finish.color = '#c6ced8'
      finish.metalness = 0.88
      finish.roughness = 0.14
      finish.clearcoat = 0.45
      finish.opacity = 1.0
      finish.envIntensity = 1.75
    }
  } else if (role === 'wheel_rim') {
    if (/black|inner|hub|valve/.test(name)) {
      finish.color = '#3b3f45'
      finish.metalness = 0.88
      finish.roughness = 0.24
    } else {
      finish.color = '#aeb3ba'
      finish.metalness = 0.94
      finish.roughness = 0.20
    }
  } else if (role === 'brake_rotor') {
    finish.color = /solid|carbon|ceramic/.test(name) ? '#585d66' : '#6e747e'
    finish.roughness = 0.32
  } else if (role === 'brake_caliper' && !name.includes('caliper_paint')) {
    finish.color = '#44474d'
    finish.roughness = 0.36
  } else if (role === 'carbon_fiber') {
    finish.color = '#22262b'
    finish.clearcoat = 0.48
  } else if (role === 'interior_dark') {
    if (/^mirrorcenter$/.test(name)) {
      finish.color = '#cfd6e0'
      finish.metalness = 0.96
      finish.roughness = 0.05
      finish.clearcoat = 1.0
      finish.envIntensity = 1.6
    } else {
      finish.color = '#1b1e23'
    }
  } else if (role === 'tire_rubber') {
    finish.color = '#181a1f'
    finish.roughness = 0.58
  }

  return finish
}

/**
 * Upgrade a loaded GLB mesh into a showroom-grade FH6 MeshPhysicalMaterial with custom carpaint/decal shader.
 */
export function createShowroomMaterial(
  mesh: T.Mesh,
  extras: Record<string, unknown> | undefined,
  shared: SharedDecalUniforms,
  uvXScale = 1,
): ShowroomMaterialEntry {
  const role = inferRoleFromMesh(mesh, extras)
  const origMat = mesh.material as T.MeshStandardMaterial | undefined
  const badgeMap = role === 'badge_textured' ? (origMat?.map ?? null) : null
  if (badgeMap) {
    badgeMap.colorSpace = T.SRGBColorSpace
    badgeMap.anisotropy = 8
    badgeMap.wrapS = T.ClampToEdgeWrapping
    badgeMap.wrapT = T.ClampToEdgeWrapping
    badgeMap.needsUpdate = true
    if (!mesh.geometry.getAttribute('normal')) {
      mesh.geometry.computeVertexNormals()
    }
    const hasAlpha = extras?.badge_has_alpha !== false
    const mat = new T.MeshPhysicalMaterial({
      map: badgeMap,
      color: 0xffffff,
      metalness: 0.16,
      roughness: 0.24,
      clearcoat: 0.72,
      clearcoatRoughness: 0.08,
      envMapIntensity: 1.12,
      transparent: hasAlpha,
      alphaTest: hasAlpha ? 0.04 : 0,
      depthWrite: !hasAlpha,
      polygonOffset: hasAlpha,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
      side: T.DoubleSide,
    })
    mesh.material = mat
    if (origMat && origMat !== mat) origMat.dispose()
    const stockColor = new T.Color('#ffffff')
    return {
      mesh,
      role: 'badge_textured',
      zone: 'none',
      paintHash: null,
      decalPlane: null,
      material: mat,
      zoneUniforms: {
        uFlBaseColor: { value: stockColor.clone() },
        uFlSecondaryColor: { value: stockColor.clone() },
        uFlFlopPower: { value: 0 },
        uFlFlakeIntensity: { value: 0 },
        uFlFlakeScale: { value: 110 },
        uFlPattern: { value: 0 },
        uFlIsGlass: { value: 0 },
        uFlGlassOpacity: { value: 1 },
      },
      stockColor,
      stockMetalness: 0.16,
      stockRoughness: 0.24,
      stockClearcoat: 0.72,
      stockClearcoatRoughness: 0.08,
      stockEnvIntensity: 1.12,
      stockSpecularIntensity: 1.0,
    }
  }
  const nativeName = String((extras?.material as { name?: string })?.name || '').toLowerCase()
  const fixedTrim =
    (role === 'brake_caliper' && /(?:wheeldonut|carbonfiber|metal_|sticker|badge|chrome|aluminum|blackhole|plastic|steel|gunmetal|screw|detail|rubber|backfac)/.test(nativeName)) ||
    (role === 'wheel_rim' && /^(?:wheel_badge|wheel_emblem|valve|hub|lug|black|center_cap|detail\d*$)/.test(nativeName))
  const zone = fixedTrim ? 'none' : inferZoneFromMesh(role, extras)
  const rawHash = typeof extras?.paint_hash === 'string' ? extras.paint_hash.trim().toLowerCase() : ''
  const paintHash = rawHash && !/^0+$/.test(rawHash) ? rawHash : null
  const isDecorative = extras?.decorative === true
  const rawPlane = isDecorative ? null : extras?.decal_plane
  const decalPlane: 0 | 1 | null = rawPlane === 0 ? 0 : rawPlane === 1 ? 1 : null

  if (!mesh.geometry.getAttribute('normal')) {
    mesh.geometry.computeVertexNormals()
  }
  attachDecalUvAttribute(mesh.geometry, decalPlane, uvXScale)

  const defaults = stockSurface(role, extras)
  const stockColor = new T.Color(defaults.color)

  const isGlass = role === 'glass'
  const shaderName = String(extras?.material_shader || '').toLowerCase()
  const heater =
    role === 'trim_rubber' &&
    (nativeName.startsWith('defrostlines') || shaderName === 'detail/defrostlines_ch1') &&
    mesh.geometry.hasAttribute('uv')
  const lensTransparent = role === 'light_lens' && (defaults.opacity ?? 1) < 0.995
  const isClearLens = lensTransparent && /clear/.test(nativeName)
  const isTransparent = isGlass || lensTransparent || heater
  const hasGlassSpecular = isGlass || lensTransparent
  if (heater) stockColor.set('#af8052')

  const zoneUniforms: ZoneUniforms = {
    uFlBaseColor: { value: stockColor.clone() },
    uFlSecondaryColor: { value: stockColor.clone() },
    uFlFlopPower: { value: 0 },
    uFlFlakeIntensity: { value: 0 },
    uFlFlakeScale: { value: 110 },
    uFlPattern: {
      value: role === 'carbon_fiber' ? PATTERN_CODE.carbon : role === 'brake_rotor' ? PATTERN_CODE.brushed : 0,
    },
    uFlIsGlass: { value: isGlass ? 1 : 0 },
    uFlGlassOpacity: { value: defaults.opacity ?? 1 },
  }

  const tire = role === 'tire_rubber'
  const rotor = role === 'brake_rotor'
  const wheel = new T.Vector3()
  if (tire || rotor) {
    if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox()
    const box = mesh.geometry.boundingBox!
    const center = box.getCenter(new T.Vector3())
    const size = box.getSize(new T.Vector3())
    wheel.set(center.y, center.z, 2 / Math.max(0.01, size.y, size.z))
  }

  const stockClearcoatRoughness =
    isGlass || isClearLens ? 0.016 : role === 'carpaint' || lensTransparent ? 0.032 : 0.14
  const stockSpecularIntensity = role === 'trim_rubber' ? 0.58 : role === 'tire_rubber' ? 0.60 : 1
  const mat = new T.MeshPhysicalMaterial({
    color: 0xffffff,
    metalness: defaults.metalness,
    roughness: defaults.roughness,
    clearcoat: defaults.clearcoat,
    clearcoatRoughness: stockClearcoatRoughness,
    specularIntensity: stockSpecularIntensity,
    ior: isClearLens ? 1.56 : isGlass ? 1.52 : 1.5,
    envMapIntensity: defaults.envIntensity,
    transparent: isTransparent,
    opacity: defaults.opacity ?? 1,
    depthWrite: !isTransparent,
    side: T.DoubleSide,
  })

  const matDefines = ((mat as unknown as { defines?: Record<string, number> }).defines ??= {})
  if (tire) matDefines.FL_SIDEWALL = 1
  if (rotor) matDefines.FL_ROTOR = 1
  if (heater) {
    matDefines.FL_HEATER_GRID = 1
    mat.forceSinglePass = true
    mat.opacity = 0.85
  }
  if (hasGlassSpecular) matDefines.FL_GLASS_SPECULAR = 1
  if (isClearLens) matDefines.FL_CLEAR_LENS = 1

  const progKey =
    'formloom-fh6-showroom-v4' +
    (tire ? '-T' : '') +
    (rotor ? '-R' : '') +
    (heater ? '-H' : '') +
    (hasGlassSpecular ? '-G' : '') +
    (isClearLens ? '-C' : '')
  mat.customProgramCacheKey = () => progKey

  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, shared, zoneUniforms)
    if (tire || rotor) shader.uniforms.uFlWheel = { value: wheel }
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\n' + VERT_PARS)
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n' + VERT_BODY)
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\n' + FRAG_PARS)
      .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\n' + FRAG_AFTER_NORMAL)
      .replace(
        '#include <lights_physical_fragment>',
        '#include <lights_physical_fragment>\n' + FRAG_AFTER_LIGHTS_PHYSICAL,
      )
      .replace('#include <opaque_fragment>', FRAG_BEFORE_OPAQUE)
      .replace(
        '#include <tonemapping_fragment>',
        `
        vec3 baseLinear = gl_FragColor.rgb;
        #include <tonemapping_fragment>
        gl_FragColor.rgb = mix(baseLinear, gl_FragColor.rgb, smoothstep(0.025, 0.36, max3(baseLinear)));
      `,
      )
  }

  if (!mesh.geometry.hasAttribute('flShadow')) {
    mesh.geometry.setAttribute(
      'flShadow',
      new T.BufferAttribute(new Uint8Array(mesh.geometry.attributes.position.count), 1, true),
    )
  }
  const prevMats = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : []
  for (const prev of prevMats) {
    if (prev && prev !== mat) prev.dispose()
  }
  mesh.material = mat
  mesh.userData.pickPassThrough = Boolean(heater || isClearLens)
  if (isGlass) mesh.renderOrder = 4
  else if (isTransparent) mesh.renderOrder = (defaults.opacity ?? 1) < 0.75 ? 3 : 2

  return {
    mesh,
    role,
    zone,
    paintHash,
    decalPlane,
    material: mat,
    zoneUniforms,
    stockColor,
    stockMetalness: defaults.metalness,
    stockRoughness: defaults.roughness,
    stockClearcoat: defaults.clearcoat,
    stockClearcoatRoughness,
    stockEnvIntensity: defaults.envIntensity,
    stockSpecularIntensity,
  }
}

/**
 * Apply the full multi-part FH6 paint state + vinyl finish to all showroom materials in <0.1ms.
 */
export function applyShowroomPaint(
  entries: ShowroomMaterialEntry[],
  shared: SharedDecalUniforms,
  paint: LiveryPaintState,
): void {
  const gloss = paint.vinyl_finish?.gloss ?? 0
  shared.uVinylRoughness.value = vinylGlossToRoughness(gloss)
  shared.uVinylMetalness.value = Math.max(0, Math.min(1, paint.vinyl_finish?.metallic ?? 0))
  shared.uVinylClearcoat.value = vinylGlossToClearcoat(gloss)
  shared.uVinylClearcoatRoughness.value = gloss >= 0 ? 0.035 + (1 - gloss) * 0.11 : 0.35

  const tintColor = new T.Color(paint.window_tint?.hex || '#0E131A')
  const tintOpacity = Math.max(0.14, Math.min(0.96, paint.window_tint?.opacity ?? 0.50))

  for (const entry of entries) {
    const { role, zone, paintHash, material, zoneUniforms } = entry

    if (role === 'glass' || zone === 'window_tint') {
      zoneUniforms.uFlBaseColor.value.copy(tintColor)
      zoneUniforms.uFlGlassOpacity.value = tintOpacity
      material.opacity = tintOpacity
      continue
    }

    const slot = resolveEffectivePaintSlot(paint, zone, paintHash)
    if (!slot) {
      // Restore stock appearance for non-paintable or stock-mode parts (wheels/calipers/trim/tires)
      zoneUniforms.uFlBaseColor.value.copy(entry.stockColor)
      zoneUniforms.uFlSecondaryColor.value.copy(entry.stockColor)
      zoneUniforms.uFlFlopPower.value = 0
      zoneUniforms.uFlFlakeIntensity.value = 0
      zoneUniforms.uFlPattern.value =
        role === 'carbon_fiber' ? PATTERN_CODE.carbon : role === 'brake_rotor' ? PATTERN_CODE.brushed : 0
      material.metalness = entry.stockMetalness
      material.roughness = entry.stockRoughness
      material.clearcoat = entry.stockClearcoat
      material.clearcoatRoughness = entry.stockClearcoatRoughness
      material.envMapIntensity = entry.stockEnvIntensity
      material.specularIntensity = entry.stockSpecularIntensity
      continue
    }

    const preset = resolveFinishPreset(slot.finish, slot.finish_code)
    const baseHex = preset.tintable ? slot.hex || preset.defaultHex : preset.defaultHex
    const secHex = slot.secondary_hex || preset.defaultSecondaryHex || baseHex

    // Decoded C_livery slots carry backend default metallic=0.15 / roughness=0.16 / clearcoat=1.0
    // alongside an authoritative non-gloss finish_code (e.g. matte=7, metallic=16, two-tone=50-52).
    // Honor the resolved preset's calibrated PBR instead of letting stale gloss defaults flatten it.
    const finishKey = (slot.finish || '').toLowerCase().trim()
    const staleBackendGloss =
      preset.id !== 'gloss' &&
      (!finishKey || finishKey === 'gloss' || finishKey === 'normalpaint') &&
      Math.abs((slot.metallic ?? 0.15) - 0.15) < 0.002 &&
      Math.abs((slot.roughness ?? 0.16) - 0.16) < 0.002 &&
      Math.abs((slot.clearcoat ?? 1.0) - 1.0) < 0.002

    zoneUniforms.uFlBaseColor.value.set(baseHex)
    zoneUniforms.uFlSecondaryColor.value.set(secHex)
    zoneUniforms.uFlFlopPower.value =
      preset.twoTone || slot.secondary_hex ? Math.max(preset.flopPower, 1.8) : preset.flopPower
    zoneUniforms.uFlFlakeIntensity.value =
      !staleBackendGloss && typeof slot.flake_intensity === 'number' && slot.flake_intensity > 0
        ? slot.flake_intensity
        : preset.flakeIntensity
    zoneUniforms.uFlFlakeScale.value = preset.flakeScale
    zoneUniforms.uFlPattern.value = PATTERN_CODE[preset.pattern] ?? 0

    material.metalness = !staleBackendGloss && typeof slot.metallic === 'number' ? slot.metallic : preset.metallic
    material.roughness = !staleBackendGloss && typeof slot.roughness === 'number' ? slot.roughness : preset.roughness
    material.clearcoat = !staleBackendGloss && typeof slot.clearcoat === 'number' ? slot.clearcoat : preset.clearcoat
    material.clearcoatRoughness = preset.clearcoatRoughness
    // Unify studio reflection & specular calibration across all painted zones (body/hood/wing/mirror/rims/brakes)
    material.envMapIntensity = ROLE_DEFAULTS.carpaint.envIntensity
    material.specularIntensity = 1.0
  }
}

// Estimate stationary car cavity occlusion & 4-lobe silhouette tire contact shadow.
// Zero camera dependence: computed once per loaded vehicle, sliced across micro-ticks so UI never stalls.
const GRID = 288
const AMBIENT_AXES: ReadonlyArray<readonly [number, number, number]> = [
  [0, 1, 0],
  [1, 0, 0],
  [0, 0, 1],
  [1, 1, 1],
  [-1, 1, 1],
  [1, 1, -1],
  [-1, 1, -1],
]

function projectShell(
  projected: Float32Array,
  indices: Uint32Array,
  high: Float32Array,
  low: Float32Array,
): void {
  high.fill(-Infinity)
  low.fill(Infinity)
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t] * 3
    const b = indices[t + 1] * 3
    const c = indices[t + 2] * 3
    const x = projected[a]
    const y = projected[a + 1]
    const z = projected[a + 2]
    const x1 = projected[b]
    const y1 = projected[b + 1]
    const x2 = projected[c]
    const y2 = projected[c + 1]
    const x0 = Math.max(0, Math.ceil(Math.min(x, x1, x2)))
    const xMax = Math.min(GRID - 1, Math.floor(Math.max(x, x1, x2)))
    const y0 = Math.max(0, Math.ceil(Math.min(y, y1, y2)))
    const yMax = Math.min(GRID - 1, Math.floor(Math.max(y, y1, y2)))
    if (xMax < x0 || yMax < y0) continue
    const dx = x1 - x
    const dy = y1 - y
    const du = x2 - x
    const dv = y2 - y
    const area = dx * dv - dy * du
    if (Math.abs(area) < 1e-6) continue
    const dz = projected[b + 2] - z
    const dw = projected[c + 2] - z
    for (let j = y0; j <= yMax; j++) {
      for (let i = x0; i <= xMax; i++) {
        const u = ((i - x) * dv - (j - y) * du) / area
        const v = ((j - y) * dx - (i - x) * dy) / area
        if (u < 0 || v < 0 || u + v > 1) continue
        const id = j * GRID + i
        const depth = z + u * dz + v * dw
        if (depth > high[id]) high[id] = depth
        if (depth < low[id]) low[id] = depth
      }
    }
  }
}

function softenFootprint(low: Float32Array, scale: number, height: number, plane: T.Mesh): void {
  const texture = (plane.material as T.MeshBasicMaterial).map
  if (!texture?.image) return
  const canvas = texture.image as HTMLCanvasElement
  const ctx = canvas.getContext('2d')
  const src = document.createElement('canvas')
  src.width = src.height = GRID
  const pick = src.getContext('2d')
  if (!ctx || !pick) return
  const pixels = pick.createImageData(GRID, GRID)
  ctx.clearRect(0, 0, canvas.width, canvas.height)
  const w = (canvas.width * GRID) / (plane.scale.x * scale)
  const h = (canvas.height * GRID) / (plane.scale.y * scale)
  // 4-lobe progressive blur: wide underbody penumbra -> mid chassisumbra -> skirt shadow -> tight tire-tread contact crease
  const lobes: ReadonlyArray<readonly [number, number, number]> = [
    [0.28, 1.0, 0.72],
    [0.105, 0.41, 0.88],
    [0.028, 0.11, 0.94],
    [0.011, 0.038, 0.98],
  ]
  for (const [spread, falloff, strength] of lobes) {
    for (let i = 0; i < low.length; i++) {
      const gap = Math.max(0, low[i] + height * 0.5)
      pixels.data[i * 4 + 3] = 255 * strength * Math.max(0, 1 - gap / falloff)
    }
    pick.putImageData(pixels, 0, 0)
    ctx.filter = `blur(${(spread * canvas.height) / plane.scale.y}px)`
    ctx.drawImage(src, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h)
  }
  ctx.filter = 'none'
  texture.needsUpdate = true
}

/**
 * Reset the contact shadow plane back to a clean, generic soft underbody gradient
 * so switching or unloading vehicles never leaves the previous car's tire footprint behind.
 */
export function resetContactShadow(plane: T.Mesh): void {
  const texture = (plane.material as T.MeshBasicMaterial | undefined)?.map
  if (!texture?.image) return
  const canvas = texture.image as HTMLCanvasElement
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  const w = canvas.width
  const h = canvas.height
  if (w <= 0 || h <= 0) return
  const size = Math.min(w, h)
  const cx = w * 0.5
  const cy = h * 0.5

  ctx.save()
  ctx.filter = 'none'
  ctx.clearRect(0, 0, w, h)

  const outer = ctx.createRadialGradient(cx, cy, size * 0.06, cx, cy, size * 0.49)
  outer.addColorStop(0.0, 'rgba(0, 0, 0, 0.72)')
  outer.addColorStop(0.44, 'rgba(0, 0, 0, 0.38)')
  outer.addColorStop(0.76, 'rgba(0, 0, 0, 0.08)')
  outer.addColorStop(1.0, 'rgba(0, 0, 0, 0.0)')
  ctx.fillStyle = outer
  ctx.fillRect(0, 0, w, h)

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

  texture.needsUpdate = true
}

const yieldSlice = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

export async function bakeAmbientAsync(
  entries: ShowroomMaterialEntry[],
  bounds: T.Box3,
  plane: T.Mesh,
  isAlive: () => boolean = () => true,
  onUpdate?: () => void,
): Promise<void> {
  const opaque = entries.filter((e) => !e.material.transparent)
  let count = 0
  let length = 0
  for (const { mesh } of opaque) {
    const g = mesh.geometry
    count += g.attributes.position.count
    length += g.index?.count ?? g.attributes.position.count
  }
  if (!count || count > 650000 || length > 3600000) return

  const points = new Float32Array(count * 3)
  const normals = new Float32Array(count * 3)
  const projected = new Float32Array(count * 3)
  const indices = new Uint32Array(length)
  const weight = new Float32Array(count)
  const blocked = new Float32Array(count)
  const center = bounds.getCenter(new T.Vector3())
  const size = bounds.getSize(new T.Vector3())
  const scale = (GRID - 3) / size.length()
  const t = new T.Vector3()
  const normalMat = new T.Matrix3()

  let off = 0
  let index = 0
  for (const { mesh } of opaque) {
    const g = mesh.geometry
    const pos = g.attributes.position
    const norm = g.attributes.normal
    normalMat.getNormalMatrix(mesh.matrixWorld)
    for (let j = 0; j < pos.count; j++) {
      t.fromBufferAttribute(pos, j).applyMatrix4(mesh.matrixWorld).sub(center).toArray(points, (off + j) * 3)
      t.fromBufferAttribute(norm, j).applyNormalMatrix(normalMat).normalize().toArray(normals, (off + j) * 3)
    }
    const n = g.index?.count ?? pos.count
    for (let j = 0; j < n; j++) indices[index++] = off + (g.index ? g.index.getX(j) : j)
    off += pos.count
  }

  await yieldSlice()
  if (!isAlive()) return

  const high = new Float32Array(GRID * GRID)
  const low = new Float32Array(GRID * GRID)
  const half = (GRID - 1) * 0.5
  const axis = new T.Vector3()
  const right = new T.Vector3()
  const up = new T.Vector3()

  for (const [x, y, z] of AMBIENT_AXES) {
    axis.set(x, y, z).normalize()
    if (!x && !z) right.set(1, 0, 0)
    else right.set(z, 0, -x).normalize()
    up.crossVectors(right, axis)

    for (let i = 0; i < points.length; i += 3) {
      t.fromArray(points, i)
      projected[i] = t.dot(right) * scale + half
      projected[i + 1] = t.dot(up) * scale + half
      projected[i + 2] = t.dot(axis)
    }
    projectShell(projected, indices, high, low)

    if (!x && !z) {
      softenFootprint(low, scale, size.y, plane)
      onUpdate?.()
    }

    for (let i = 0, j = 0; i < count; i++, j += 3) {
      const dot = normals[j] * axis.x + normals[j + 1] * axis.y + normals[j + 2] * axis.z
      const facing = Math.abs(dot)
      if (facing < 0.12) continue
      const px = T.MathUtils.clamp(Math.round(projected[j]), 0, GRID - 1)
      const py = T.MathUtils.clamp(Math.round(projected[j + 1]), 0, GRID - 1)
      const pixel = px + py * GRID
      const gap = dot > 0 ? high[pixel] - projected[j + 2] : projected[j + 2] - low[pixel]
      const w = facing * (1 + (dot > 0 ? 0.53 : -0.53) * axis.y)
      weight[i] += w
      blocked[i] += w * T.MathUtils.clamp((gap * scale * facing - 0.7) / 1.4, 0, 1)
    }

    await yieldSlice()
    if (!isAlive()) return
  }

  // Diffuse samples along intra-mesh edges only (never across panel seams)
  const accum = new Float32Array(count)
  const degree = new Uint16Array(count)
  for (let i = 0; i < count; i++) blocked[i] /= Math.max(weight[i], 0.01)
  for (let pass = 0; pass < 2; pass++) {
    accum.fill(0)
    degree.fill(0)
    for (let kIdx = 0; kIdx < indices.length; kIdx += 3) {
      const i = indices[kIdx]
      const j = indices[kIdx + 1]
      const k = indices[kIdx + 2]
      accum[i] += blocked[j] + blocked[k]
      accum[j] += blocked[k] + blocked[i]
      accum[k] += blocked[i] + blocked[j]
      degree[i] += 2
      degree[j] += 2
      degree[k] += 2
    }
    for (let j = 0; j < count; j++) {
      if (degree[j]) blocked[j] = 0.32 * blocked[j] + (0.68 * accum[j]) / degree[j]
    }
  }

  // Weight ground bounce occlusion by downward-facing normal so outward-facing wheel spokes,
  // brake rotors, tire ribs, and lower rocker decals remain crisp and well-lit like in-game FH6.
  off = 0
  const invH = 1 / Math.max(size.y, 0.01)
  for (const { mesh } of opaque) {
    const g = mesh.geometry
    const n = g.attributes.position.count
    const ao = new Uint8Array(n)
    for (let j = 0; j < n; j++, off++) {
      const yNorm = points[3 * off + 1] * invH + 0.5
      const groundProx = 1 - T.MathUtils.smoothstep(yNorm, 0, 0.38)
      const downFacing = T.MathUtils.clamp(-normals[3 * off + 1], 0, 1)
      const groundAo = groundProx * (0.07 + 0.62 * Math.pow(downFacing, 0.85))
      const occ = blocked[off] + groundAo * (1 - blocked[off])
      ao[j] = Math.round(255 * T.MathUtils.clamp(occ, 0, 1))
    }
    g.setAttribute('flShadow', new T.BufferAttribute(ao, 1, true))
  }
  onUpdate?.()
}
