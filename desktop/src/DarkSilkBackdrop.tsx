import { useEffect, useRef, useState, type RefObject } from 'react'

export interface DarkSilkBackdropProps {
  variant: 'stage' | 'card'
  reducedMotion?: boolean
  paused?: boolean
  centerDim?: number
  revealMs?: number
  revealDelayMs?: number
  openingPulse?: boolean
  premiumTint?: boolean
  pointerScopeRef?: RefObject<HTMLElement | null>
  className?: string
  onUnavailable?: () => void
}

const TAU = Math.PI * 2
const PRECISION_GLYPHS = '0123456789·+×/°#:=-<>[]{}0123456789·+×/°#'

const TANH_LUT = new Float32Array(513)
for (let i = 0; i < 513; i++) TANH_LUT[i] = Math.tanh(i * 0.01)

function clamp(v: number, a: number, b: number): number {
  return v < a ? a : v > b ? b : v
}

function fTanh(x: number): number {
  const a = x < 0 ? -x : x
  const v = a >= 5.12 ? 1 : TANH_LUT[(a * 100 + 0.5) | 0]
  return x < 0 ? -v : v
}

function hash2(a: number, b: number): number {
  let h = (a * 374761393 + b * 668265263) | 0
  h = Math.imul(h ^ (h >>> 13), 1274126177) | 0
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

function vNoise(x: number, y: number): number {
  const x0 = Math.floor(x)
  const y0 = Math.floor(y)
  const fx = x - x0
  const fy = y - y0
  const sx = fx * fx * (3 - 2 * fx)
  const sy = fy * fy * (3 - 2 * fy)
  const t = hash2(x0, y0) + (hash2(x0 + 1, y0) - hash2(x0, y0)) * sx
  const b = hash2(x0, y0 + 1) + (hash2(x0 + 1, y0 + 1) - hash2(x0, y0 + 1)) * sx
  return t + (b - t) * sy
}

function parseCssColorRgb(raw: string): [number, number, number] {
  const s = raw.trim()
  if (s.startsWith('#')) {
    const hex = s.slice(1)
    if (hex.length === 3) {
      const r = parseInt(hex[0] + hex[0], 16)
      const g = parseInt(hex[1] + hex[1], 16)
      const b = parseInt(hex[2] + hex[2], 16)
      if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
        return [r / 255, g / 255, b / 255]
      }
    } else if (hex.length === 6) {
      const r = parseInt(hex.slice(0, 2), 16)
      const g = parseInt(hex.slice(2, 4), 16)
      const b = parseInt(hex.slice(4, 6), 16)
      if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
        return [r / 255, g / 255, b / 255]
      }
    }
  }
  const m = s.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i)
  if (m) {
    return [
      clamp(Number(m[1]) / 255, 0, 1),
      clamp(Number(m[2]) / 255, 0, 1),
      clamp(Number(m[3]) / 255, 0, 1),
    ]
  }
  return [232 / 255, 53 / 255, 46 / 255]
}

type Rgb3 = [number, number, number]

function rgbToHsl(rgb: Rgb3): [number, number, number] {
  const [r, g, b] = rgb
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const l = (max + min) * 0.5
  const d = max - min
  if (d < 1e-5) return [0, 0, l]
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  let h = 0
  if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6
  else if (max === g) h = ((b - r) / d + 2) / 6
  else h = ((r - g) / d + 4) / 6
  return [h, s, l]
}

function hslToRgb(h: number, s: number, l: number): Rgb3 {
  const hh = ((h % 1) + 1) % 1
  if (s < 1e-5) return [l, l, l]
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s
  const p = 2 * l - q
  const hue2rgb = (t: number) => {
    const tt = ((t % 1) + 1) % 1
    if (tt < 1 / 6) return p + (q - p) * 6 * tt
    if (tt < 1 / 2) return q
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6
    return p
  }
  return [hue2rgb(hh + 1 / 3), hue2rgb(hh), hue2rgb(hh - 1 / 3)]
}

function mixRgb(a: Rgb3, b: Rgb3, t: number): Rgb3 {
  const k = clamp(t, 0, 1)
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k]
}

interface SilkPalette {
  spec0: Rgb3
  spec1: Rgb3
  spec2: Rgb3
  spec3: Rgb3
  accent: Rgb3
}

function readHostSilkPalette(): SilkPalette {
  let accentRgb: Rgb3 = [232 / 255, 53 / 255, 46 / 255]
  let accentName = ''
  let glowMode = 'subtle'
  try {
    const root = document.documentElement
    accentName = (root.dataset.accent || '').trim().toLowerCase()
    glowMode = (root.dataset.glow || 'subtle').trim().toLowerCase()
    const raw = getComputedStyle(root).getPropertyValue('--nothing-red')
    if (raw && raw.trim()) accentRgb = parseCssColorRgb(raw)
  } catch {
    // fallback defaults
  }

  const [h, s] = rgbToHsl(accentRgb)
  const isMono = accentName === 'mono' || glowMode === 'off' || s < 0.08
  if (isMono) {
    return {
      spec0: [0.33, 0.36, 0.42],
      spec1: [0.26, 0.30, 0.36],
      spec2: [0.49, 0.52, 0.58],
      spec3: [0.75, 0.78, 0.83],
      accent: [0.78, 0.80, 0.85],
    }
  }

  const vivid = glowMode === 'vivid'
  const satScale = vivid ? 1.18 : 0.90
  const obsidianSteel: Rgb3 = [0.30, 0.34, 0.42]
  const coolSilver: Rgb3 = [0.74, 0.77, 0.83]

  // Anchor fold-body in refined obsidian steel tinted subtly by user's accent family
  const deepBase = hslToRgb(h - 0.055, clamp(s * 0.44 * satScale, 0.16, 0.56), 0.37)
  const spec0 = mixRgb(obsidianSteel, deepBase, vivid ? 0.58 : 0.44)

  // Analogous counter-tone (~ -30deg hue shift) so silk folds keep rich dual-tone depth
  const spec1 = hslToRgb(h - 0.088, clamp(s * 0.54 * satScale, 0.22, 0.68), vivid ? 0.41 : 0.37)

  // Primary crest silk glow directly derived from user's active accent hue
  const spec2 = hslToRgb(h, clamp(s * 0.72 * satScale, 0.32, 0.82), vivid ? 0.54 : 0.49)

  // Pearlescent edge sheen blending titanium silver with soft accent tint
  const softAccent = hslToRgb(h, clamp(s * 0.46 * satScale, 0.18, 0.56), 0.74)
  const spec3 = mixRgb(coolSilver, softAccent, vivid ? 0.50 : 0.38)

  return { spec0, spec1, spec2, spec3, accent: accentRgb }
}

interface WaveSource {
  col: number
  row: number
  time: number
  delay: number
  duration: number
  radScale: number
  ampScale: number
  freq: number
  skimmer: boolean
}

interface WaveField {
  cols: number
  rows: number
  cellW: number
  cellH: number
  active: () => boolean
  disturb: (
    col: number,
    row: number,
    o?: {
      delay?: number
      duration?: number
      radScale?: number
      ampScale?: number
      freq?: number
      loadWeight?: number
    },
  ) => void
  skimmer: (col: number, row: number, speedNorm?: number) => void
  advance: (dtSec: number, maxSteps?: number) => void
  packToTexture: (buf: Uint8Array, dtSec: number) => void
  reset: () => void
}

function createWaveField(cols: number, rows: number, cellW: number, cellH: number): WaveField {
  const cells = cols * rows
  const height = new Float32Array(cells)
  const vel = new Float32Array(cells)
  const glow = new Float32Array(cells)
  const speedSq = new Float32Array(cells)
  const speedFac = new Float32Array(cells)
  const damp = new Float32Array(cells)
  const invW2 = 1 / (cellW * cellW)
  const invH2 = 1 / (cellH * cellH)
  const STEP = 1 / 480
  const MAX_ADV = 0.05
  // Keep wave speed nearly uniform across the field so acoustic impedance stays smooth
  // (avoids the ~84% mid-field reflection caused by large near/far speed cliffs).
  const speedNear = 420
  const speedFar = 320
  const falloff = 260
  const knee = 0.85
  const span = 0.6
  const seed = Math.random() * 900
  const borderCells = Math.max(6, Math.min(12, Math.floor(Math.min(cols, rows) * 0.24)))

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c
      const n = vNoise((c * cellW) / 220 + seed, (r * cellH) / 220 + seed)
      speedFac[i] = clamp(1 + 0.14 * (n - 0.5) * 2.0, 0.86, 1.14)
      const edge = Math.min(c, r, cols - 1 - c, rows - 1 - r)
      const bd = Math.max(0, 1 - edge / borderCells)
      // Wide absorbing sponge near borders so ripples dissolve cleanly without bouncing back
      damp[i] = 2.35 + bd * bd * 34
    }
  }

  const sources: WaveSource[] = []
  let moving = false
  let behind = 0
  let load = 0
  let wakeLoad = 0
  let primed = false
  let glowing = false
  let actC0 = cols
  let actC1 = -1
  let actR0 = rows
  let actR1 = -1
  const loadDec = Math.exp(-STEP / 0.9)
  const wakeDec = Math.exp(-STEP / 0.2)

  function primeFar() {
    if (primed) return
    for (let i = 0; i < cells; i++) {
      const s = speedFar * speedFac[i]
      if (s * s > speedSq[i]) speedSq[i] = s * s
    }
    primed = true
  }

  function boost(col: number, row: number, reachPx: number, b: number, fl: number) {
    primeFar()
    const maxSq = reachPx * reachPx
    const rC = Math.ceil(reachPx / cellW)
    const rR = Math.ceil(reachPx / cellH)
    const r0 = Math.max(0, row - rR)
    const r1 = Math.min(rows - 1, row + rR)
    const c0 = Math.max(0, col - rC)
    const c1 = Math.min(cols - 1, col + rC)
    for (let r = r0; r <= r1; r++) {
      const dy = (r - row) * cellH
      const dy2 = dy * dy
      const rb = r * cols
      for (let c = c0; c <= c1; c++) {
        const dx = (c - col) * cellW
        const d2 = dx * dx + dy2
        if (d2 > maxSq) continue
        const idx = rb + c
        const sp = (speedFar + b * Math.exp(-Math.sqrt(d2) / fl)) * speedFac[idx]
        if (sp * sp > speedSq[idx]) speedSq[idx] = sp * sp
      }
    }
  }

  const softGain = (k: number, ld: number) => {
    const n = 1 + ld
    return Math.tanh(k * n) / (Math.tanh(k) * n)
  }

  function drive() {
    let keep = 0
    for (let s = 0; s < sources.length; s++) {
      const src = sources[s]
      if (src.delay > 0) {
        src.delay -= STEP
        sources[keep++] = src
        continue
      }
      const u = src.time / Math.max(src.duration, 1e-4)
      const env = Math.sin(Math.PI * u)
      // Single clean outward wave crest (no multi-cycle pumping at the origin)
      const rate = src.skimmer
        ? Math.cos(TAU * src.freq * src.time) * TAU * 4.2
        : Math.cos(Math.PI * 1.15 * u) * TAU * 4.6
      const rad = 36 * src.radScale
      const inv2r2 = 1 / (2 * rad * rad)
      const gain = 1.18 * src.ampScale * env * rate * STEP
      const rc = Math.ceil((rad * 3) / cellW)
      const rr = Math.ceil((rad * 3) / cellH)
      const r0 = Math.max(0, src.row - rr)
      const r1 = Math.min(rows - 1, src.row + rr)
      const c0 = Math.max(0, src.col - rc)
      const c1 = Math.min(cols - 1, src.col + rc)
      if (r0 < actR0) actR0 = r0
      if (r1 > actR1) actR1 = r1
      if (c0 < actC0) actC0 = c0
      if (c1 > actC1) actC1 = c1
      for (let r = r0; r <= r1; r++) {
        const dy = (r - src.row) * cellH
        const ey = Math.exp(-(dy * dy) * inv2r2)
        const rb = r * cols
        for (let c = c0; c <= c1; c++) {
          const dx = (c - src.col) * cellW
          const i = rb + c
          let v = height[i] + gain * ey * Math.exp(-(dx * dx) * inv2r2)
          const av = v < 0 ? -v : v
          if (av > knee) v = (v < 0 ? -1 : 1) * (knee + span * fTanh((av - knee) / span))
          height[i] = v
        }
      }
      src.time += STEP
      if (src.time < src.duration) sources[keep++] = src
    }
    sources.length = keep
  }

  function step() {
    let peak = 0
    if (actC0 <= actC1 && actR0 <= actR1) {
      const r0 = Math.max(0, actR0 - 1)
      const r1 = Math.min(rows - 1, actR1 + 1)
      const c0 = Math.max(0, actC0 - 1)
      const c1 = Math.min(cols - 1, actC1 + 1)
      const decMul = 1 - 1.15 * STEP
      for (let r = r0; r <= r1; r++) {
        const rb = r * cols
        const ha = r > 0
        const hb = r < rows - 1
        for (let c = c0; c <= c1; c++) {
          const i = rb + c
          const h0 = height[i]
          // Zero-anchored outer boundary + wide damping sponge eliminates free-end edge rebound
          const l = c > 0 ? height[i - 1] : 0
          const ri = c < cols - 1 ? height[i + 1] : 0
          const a = ha ? height[i - cols] : 0
          const b = hb ? height[i + cols] : 0
          const lap = (l + ri - 2 * h0) * invW2 + (a + b - 2 * h0) * invH2
          vel[i] += (speedSq[i] * lap - damp[i] * vel[i]) * STEP
        }
      }
      let nC0 = cols
      let nC1 = -1
      let nR0 = rows
      let nR1 = -1
      for (let r = r0; r <= r1; r++) {
        const rb = r * cols
        for (let c = c0; c <= c1; c++) {
          const i = rb + c
          const vl = vel[i]
          const h = (height[i] + vl * STEP) * decMul
          const ah = h < 0 ? -h : h
          const av = vl < 0 ? -vl : vl
          if (ah > peak) peak = ah
          if (ah > 1e-5 || av > 5e-5) {
            height[i] = h
            if (c < nC0) nC0 = c
            if (c > nC1) nC1 = c
            if (r < nR0) nR0 = r
            if (r > nR1) nR1 = r
          } else if (h !== 0 || vl !== 0) {
            height[i] = 0
            vel[i] = 0
          }
        }
      }
      actC0 = nC0
      actC1 = nC1
      actR0 = nR0
      actR1 = nR1
    }
    drive()
    if (peak === 0 && actC0 <= actC1) {
      for (let r = actR0; r <= actR1; r++) {
        const rb = r * cols
        for (let c = actC0; c <= actC1; c++) {
          const a = Math.abs(height[rb + c])
          if (a > peak) peak = a
        }
      }
    }
    load *= loadDec
    wakeLoad *= wakeDec
    moving = sources.length > 0 || peak > 0.003
    if (!moving) {
      height.fill(0)
      vel.fill(0)
      speedSq.fill(0)
      load = 0
      wakeLoad = 0
      primed = false
      actC0 = cols
      actC1 = -1
      actR0 = rows
      actR1 = -1
    }
  }

  return {
    cols,
    rows,
    cellW,
    cellH,
    active: () => moving || glowing,
    disturb(col, row, o = {}) {
      const c = clamp(Math.floor(col), 0, cols - 1)
      const r = clamp(Math.floor(row), 0, rows - 1)
      boost(c, r, falloff * 4.2, speedNear - speedFar, falloff)
      sources.push({
        col: c,
        row: r,
        time: 0,
        delay: o.delay ?? 0,
        duration: o.duration ?? 2.4 / 6,
        radScale: o.radScale ?? 0.95 + Math.random() * 0.45,
        ampScale: (o.ampScale ?? 1.1) * softGain(0.8, load),
        freq: o.freq ?? 6,
        skimmer: false,
      })
      load += o.loadWeight ?? 0.9
      moving = true
    },
    skimmer(col, row, speedNorm = 0.5) {
      const c = clamp(Math.floor(col), 0, cols - 1)
      const r = clamp(Math.floor(row), 0, rows - 1)
      const s = clamp(speedNorm, 0, 1)
      boost(c, r, falloff * 0.68, (speedNear - speedFar) * (0.16 + 0.16 * s), falloff * 0.55)
      const amp = (0.065 + 0.11 * s) * softGain(0.85, wakeLoad)
      const last = sources[sources.length - 1]
      if (
        last &&
        last.skimmer &&
        Math.abs(last.col - c) <= 2 &&
        Math.abs(last.row - r) <= 2 &&
        last.time < 0.036
      ) {
        last.col = c
        last.row = r
        last.ampScale = Math.min(0.18, Math.max(last.ampScale, amp))
        moving = true
        return
      }
      if (sources.length >= 20) {
        const idx = sources.findIndex((x) => x.skimmer)
        if (idx >= 0) sources.splice(idx, 1)
      }
      sources.push({
        col: c,
        row: r,
        time: 0,
        delay: 0,
        duration: 0.11,
        radScale: 0.56,
        ampScale: amp,
        freq: 7.5,
        skimmer: true,
      })
      wakeLoad = Math.min(2.4, wakeLoad + 0.28)
      moving = true
    },
    advance(dtSec, maxSteps = 10) {
      const d = Math.min(dtSec, MAX_ADV)
      behind = Math.min(behind + d, MAX_ADV * 2)
      let n = 0
      while (behind >= STEP && n < maxSteps) {
        step()
        behind -= STEP
        n++
      }
    },
    packToTexture(buf, dtSec) {
      const dec = Math.exp(-Math.max(0.008, dtSec) / 1.15)
      const inv2W = 1 / (2 * cellW)
      const inv2H = 1 / (2 * cellH)
      let maxG = 0
      for (let r = 0; r < rows; r++) {
        const rb = r * cols
        const ha = r > 0
        const hb = r < rows - 1
        for (let c = 0; c < cols; c++) {
          const i = rb + c
          const h0 = height[i]
          const str = h0 === 0 ? 0 : fTanh(3.5 * Math.abs(h0))
          const gNext = Math.max(glow[i] * dec, str)
          const gVal = gNext < 0.01 ? 0 : gNext
          glow[i] = gVal
          if (gVal > maxG) maxG = gVal
          const at = i << 2
          if (h0 === 0 && gVal === 0) {
            buf[at] = 128
            buf[at + 1] = 0
            buf[at + 2] = 128
            buf[at + 3] = 128
            continue
          }
          const l = c > 0 ? height[i - 1] : h0
          const ri = c < cols - 1 ? height[i + 1] : h0
          const a = ha ? height[i - cols] : h0
          const b = hb ? height[i + cols] : h0
          const gx = fTanh((ri - l) * inv2W * 38.0)
          const gy = fTanh((b - a) * inv2H * 38.0)
          buf[at] = clamp(Math.round((fTanh(h0 * 2.2) * 0.5 + 0.5) * 255), 0, 255)
          buf[at + 1] = clamp(Math.round(gVal * 255), 0, 255)
          buf[at + 2] = clamp(Math.round((gx * 0.5 + 0.5) * 255), 0, 255)
          buf[at + 3] = clamp(Math.round((gy * 0.5 + 0.5) * 255), 0, 255)
        }
      }
      glowing = maxG > 0
      if (!moving && !glowing) glow.fill(0)
    },
    reset() {
      sources.length = 0
      height.fill(0)
      vel.fill(0)
      glow.fill(0)
      speedSq.fill(0)
      moving = false
      glowing = false
      primed = false
      load = 0
      wakeLoad = 0
      behind = 0
      actC0 = cols
      actC1 = -1
      actR0 = rows
      actR1 = -1
    },
  }
}

const VS_FULLSCREEN = `#version 300 es
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`

const VS_3D = `#version 300 es
layout(location = 0) in vec2 aUv;
uniform vec2 uRes;
uniform float uTime, uLayer, uDpr, uIsCard, uCenterDim;
uniform sampler2D uWaveTex;

out vec3 vWorldPos;
out vec3 vNormal;
out vec2 vMatUv;
out float vPinch;
out float vBasinCore;
out float vBasinRim;

void addGerstner(vec2 p, vec2 d, float k, float amp, float steep, float spd, float ph, float t,
                 inout vec3 pos, inout vec3 tx, inout vec3 ty) {
  float th = dot(d, p) * k - t * spd + ph;
  float s = sin(th);
  float c = cos(th);
  float qa = steep * amp;
  pos.xy -= d * (qa * s);
  pos.z  += amp * c;
  float qka = qa * k * c;
  float ka  = amp * k * s;
  tx.x -= d.x * d.x * qka;
  tx.y -= d.y * d.x * qka;
  tx.z -= d.x * ka;
  ty.x -= d.x * d.y * qka;
  ty.y -= d.y * d.y * qka;
  ty.z -= d.y * ka;
}

void main() {
  float asp = uRes.x / max(uRes.y, 1.0);
  vec2 base = (aUv * 2.0 - 1.0) * vec2(1.78 * asp, 1.78);
  float t = uTime;
  float lay = uLayer;

  // 3D sunken central sanctuary (safe against center (0,0) atan undefined behavior)
  vec2 holeScale = vec2(max(1.0, asp * mix(0.72, 0.80, uIsCard)), 1.0);
  vec2 qHole = base / holeScale;
  float rHole = length(qHole);
  float angHole = rHole > 1e-4 ? atan(qHole.y, qHole.x) : 0.0;
  float holeBase = mix(0.54, 0.62, uIsCard) + (uCenterDim - 0.28) * 0.22;
  float rBreath = holeBase + 0.052 * sin(angHole * 2.0 - t * 0.36) + 0.030 * cos(angHole * 3.0 + t * 0.25);

  // Subtle slow phase precession + fluid potential-flow deflection around the central basin
  float driftA = t * 0.052 + 0.24 * sin(t * 0.19);
  float cd = cos(driftA), sd = sin(driftA);
  vec2 rotP = mat2(cd, -sd, sd, cd) * base;
  float deflect = 0.36 / (rHole * rHole + 0.30);
  vec2 radialPush = qHole * deflect;
  vec2 tangBend = vec2(-qHole.y, qHole.x) * (0.28 * exp(-rHole * 1.02));
  vec2 waveP = rotP + (radialPush + tangBend) * holeScale;

  float ampEnv = mix(0.18, 1.06, smoothstep(0.18, 0.88, rHole / max(rBreath, 0.22)));
  vec3 pos = vec3(base, -0.30 * lay);
  vec3 tx = vec3(1.0, 0.0, 0.0);
  vec3 ty = vec3(0.0, 1.0, 0.0);

  float aMul = mix(1.0, 0.84, lay) * ampEnv;
  float phShift = lay * 2.45;
  addGerstner(waveP, normalize(vec2( 0.78, -0.62)), 2.05, 0.24 * aMul, 0.66, 1.38, 0.20 + phShift, t, pos, tx, ty);
  addGerstner(waveP, normalize(vec2( 0.36, -0.93)), 1.68, 0.19 * aMul, 0.60, 1.04, 1.75 + phShift * 0.72, t, pos, tx, ty);
  addGerstner(waveP, normalize(vec2(lay > 0.5 ? 0.68 : -0.68, -0.73)), 1.32, 0.15 * aMul, 0.46, 0.82, 3.10, t, pos, tx, ty);
  addGerstner(waveP, normalize(vec2( 0.93,  0.36)), 2.95, 0.088 * aMul, 0.52, 1.16, 0.90 - phShift * 0.5, t, pos, tx, ty);

  // True 3D sunken basin depression with exact analytical partial derivatives
  float invS2 = 1.0 / max(rBreath * rBreath * 0.88, 0.12);
  float eBasin = exp(-rHole * rHole * invS2);
  float bDepth = 0.92 * mix(1.0, 0.78, lay);
  pos.z -= bDepth * eBasin;
  float dFac = 2.0 * bDepth * invS2 * eBasin;
  tx.z += dFac * (base.x / (holeScale.x * holeScale.x));
  ty.z += dFac * (base.y / (holeScale.y * holeScale.y));
  float rimBand = 4.0 * eBasin * (1.0 - eBasin);
  pos.z += sin(angHole * 2.0 - t * 0.66 + lay * 2.1) * 0.082 * rimBand;
  pos.xy += qHole * (0.062 * eBasin) * holeScale;
  vBasinCore = eBasin;
  vBasinRim = rimBand;

  float tilt = 0.14;
  float ct = cos(tilt), st = sin(tilt);
  pos = vec3(pos.x, pos.y * ct - pos.z * st, pos.y * st + pos.z * ct);
  tx  = vec3(tx.x,  tx.y  * ct - tx.z  * st, tx.y  * st + tx.z  * ct);
  ty  = vec3(ty.x,  ty.y  * ct - ty.z  * st, ty.y  * st + ty.z  * ct);

  // 5-tap smoothed shallow-water heightfield driving C2-smooth 3D silk lift
  vec2 wUv = clamp(vec2(base.x / (2.30 * asp) + 0.5, 0.5 - base.y / 2.30), 0.0, 1.0);
  vec2 texel = 1.6 / vec2(textureSize(uWaveTex, 0));
  vec4 ws = texture(uWaveTex, wUv) * 0.40
          + texture(uWaveTex, clamp(wUv + vec2( texel.x, 0.0), 0.0, 1.0)) * 0.15
          + texture(uWaveTex, clamp(wUv + vec2(-texel.x, 0.0), 0.0, 1.0)) * 0.15
          + texture(uWaveTex, clamp(wUv + vec2(0.0,  texel.y), 0.0, 1.0)) * 0.15
          + texture(uWaveTex, clamp(wUv + vec2(0.0, -texel.y), 0.0, 1.0)) * 0.15;
  float wH = (ws.r - 0.5) * 2.0;
  float wGlow = ws.g;
  vec2 wG = (ws.ba - 0.5) * 2.0;
  float wAmp = mix(1.0, 0.52, lay) * mix(1.0, 0.78, uIsCard);
  pos.z += wH * 0.17 * wAmp;
  pos.xy -= vec2(wG.x, -wG.y) * (0.034 * (0.35 + wGlow) * wAmp);

  vec3 nrm = normalize(cross(tx, ty));
  nrm = normalize(nrm + vec3(-wG.x, wG.y, 0.0) * (0.50 * wAmp));
  float areaXY = max(0.18, abs(tx.x * ty.y - tx.y * ty.x));
  vPinch = clamp(1.0 / areaXY - 0.55, 0.0, 2.2);

  vWorldPos = pos;
  vNormal = nrm;

  mat2 rot17 = mat2(0.9563, 0.2924, -0.2924, 0.9563);
  float cssH = max(240.0, uRes.y / max(uDpr, 0.5));
  float dotDensity = uIsCard > 0.5
    ? clamp(cssH * 0.175, 44.0, 82.0)
    : clamp(cssH * 0.118, 72.0, 148.0) * mix(1.0, 0.92, lay);
  vMatUv = (rot17 * base) * dotDensity;

  vec3 camPos = vec3(0.0, -0.06, 2.55);
  vec3 rel = pos - camPos;
  float f = 2.475;
  float depth = max(0.35, -rel.z);
  float ndcX = (rel.x * f / asp) / depth;
  float ndcY = (rel.y * f) / depth;
  float ndcZ = clamp((depth - 0.5) / 6.0 * 2.0 - 1.0, -0.99, 0.99);
  gl_Position = vec4(ndcX, ndcY, ndcZ, 1.0);
}`

const FS_3D = `#version 300 es
precision highp float;
uniform vec2 uRes;
uniform float uTime, uLayer, uIsCard, uReveal, uCenterDim, uPremium;
uniform vec3 uSpec0, uSpec1, uSpec2, uSpec3, uAccent;
uniform vec4 uAura;
uniform sampler2D uWaveTex;

in vec3 vWorldPos;
in vec3 vNormal;
in vec2 vMatUv;
in float vPinch;
in float vBasinCore;
in float vBasinRim;

out vec4 outColor;

const float TAU = 6.2831853;

vec3 spectrum(float t) {
  float f = fract(t) * 4.0;
  vec3 a = mix(uSpec0, uSpec1, clamp(f, 0.0, 1.0));
  vec3 b = mix(a, uSpec2, clamp(f - 1.0, 0.0, 1.0));
  vec3 c = mix(b, uSpec3, clamp(f - 2.0, 0.0, 1.0));
  return mix(c, uSpec0, clamp(f - 3.0, 0.0, 1.0));
}

float microDot(vec2 uv) {
  vec2 fw = max(fwidth(uv), vec2(0.0004));
  float lod = max(fw.x, fw.y);
  float aa = 1.0 - smoothstep(0.34, 0.88, lod);
  vec2 p = abs(fract(uv) - 0.5);
  float d = mix(max(p.x, p.y), length(p), 0.30);
  float e = max(0.065, lod * 0.78);
  float core = 1.0 - smoothstep(0.245 - e, 0.245 + e, d);
  float silkHalo = exp(-dot(p, p) * 11.5) * 0.28;
  return mix(0.28, clamp(core * 0.94 + silkHalo, 0.0, 1.0), aa);
}

void main() {
  vec2 uvGL = gl_FragCoord.xy / max(uRes, vec2(1.0));
  vec2 posTD = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  vec2 uvTD = vec2(uvGL.x, 1.0 - uvGL.y);

  vec4 ws = texture(uWaveTex, uvTD);
  float wH = (ws.r - 0.5) * 2.0;
  float wGlow = ws.g;
  vec2 wGrad = (ws.ba - 0.5) * 2.0;
  float wSlope = length(wGrad);
  float wEnergy = clamp(max(wGlow, abs(wH) * 1.4), 0.0, 1.0);
  float wRing = smoothstep(0.06, 0.68, wSlope) * (0.45 + 0.55 * wEnergy);

  vec3 camPos = vec3(0.0, -0.06, 2.55);
  vec3 V = normalize(camPos - vWorldPos);
  vec3 N = normalize(vNormal + vec3(-wGrad.x, wGrad.y, 0.0) * 0.36);
  float rawNdv = dot(N, V);
  float ndv = abs(rawNdv);
  float backSoft = rawNdv >= 0.0 ? 1.0 : 0.62;

  float grazing = pow(1.0 - clamp(ndv, 0.0, 1.0), 1.75);
  float ridgeCaustic = clamp(grazing * 0.92 + vPinch * 0.32 + vBasinRim * 0.24, 0.0, 1.42);

  // Barely-perceptible ~25s orbital studio rim light anchored near top-left
  float orb = uTime * 0.24 + 0.52 * sin(uTime * 0.14);
  vec2 orbDir = vec2(cos(orb + 2.35), sin(orb + 2.35));
  vec2 lXY = mix(vec2(-0.46, 0.52), orbDir * 0.78, 0.56);
  vec3 L = normalize(vec3(lXY, 0.60));
  float keyDiff = clamp(dot(N, L) * 0.5 + 0.5, 0.0, 1.0);
  float keySpec = pow(max(dot(reflect(-L, N), V), 0.0), 4.0);
  float depthFade = smoothstep(-0.42, 0.30, vWorldPos.z + wH * 0.15);
  float troughShadow = mix(0.025, 1.0, pow(depthFade, 1.55));

  float baseBias = clamp((1.0 - uvGL.x) * 0.34 + uvGL.y * 0.52 + (1.0 - uvGL.x) * uvGL.y * 0.24, 0.0, 1.0);
  vec2 fromC = uvGL - 0.5;
  float fromCLen = length(fromC);
  vec2 fromCDir = fromCLen > 1e-4 ? fromC / fromCLen : vec2(0.0, 1.0);
  float orbLobe = 0.5 + 0.5 * dot(fromCDir, orbDir);
  float cornerBias = mix(0.50, 1.12, mix(baseBias, orbLobe, 0.42));

  // Smooth 3D sunken-basin void fade protecting center text/logo
  float voidLo = mix(0.22, 0.18, uIsCard);
  float voidHi = mix(0.80, 0.74, uIsCard);
  float wellVoid = 1.0 - smoothstep(voidLo, voidHi, vBasinCore);
  float softVoid = wellVoid * wellVoid * (3.0 - 2.0 * wellVoid);
  float centerFloor = clamp(0.055 - uCenterDim * 0.14, 0.008, 0.06);
  float spatialMask = clamp(mix(centerFloor, 1.0, softVoid) + wEnergy * 0.28 * vBasinCore, 0.0, 1.0);

  // Fast ease-out black-to-silk startup reveal wave (cleanly hidden while uReveal == 0, unfolds smoothly once triggered)
  float revLin = clamp(uReveal, 0.0, 1.0);
  float rev = 1.0 - pow(1.0 - revLin, 2.35);
  float revFront = (1.0 - uvGL.x) * 0.44 + uvGL.y * 0.36 + (1.0 - vBasinCore) * 0.20;
  float revSweep = mix(0.08, 1.48, rev);
  float revGate = smoothstep(0.0, 0.08, revLin);
  float revMask = (1.0 - smoothstep(revSweep - 0.44, revSweep, revFront)) * revGate;

  // Mouse proximity aura
  float wAura = 0.0;
  vec3 auraRgb = uSpec2;
  if (uAura.w > 0.001) {
    vec2 rel = posTD - uAura.xy;
    float d = length(rel);
    if (d < uAura.z) {
      float rn = d / uAura.z;
      float u = 1.0 - rn;
      float s = u * u * (3.0 - 2.0 * u);
      wAura = s * (0.35 + 0.65 * s) * uAura.w;
      float ang = (d > 1e-4 ? atan(rel.y, rel.x) : 0.0) / TAU + 0.5;
      auraRgb = mix(spectrum(ang - rn * 0.40 + uTime * 0.14), uAccent, 0.30);
    }
  }

  vec2 dispDir = normalize(vec2(N.x, N.y) + wGrad * 2.2 + vec2(0.0001));
  float dispAmt = 0.038 + grazing * 0.090 + wSlope * 0.24;
  vec3 dots = vec3(
    microDot(vMatUv + dispDir * dispAmt),
    microDot(vMatUv),
    microDot(vMatUv - dispDir * dispAmt)
  );

  // Subtle slow color-field drift across obsidian teal / steel-indigo / twilight-violet
  float ca = uTime * 0.075 + 0.20 * sin(uTime * 0.16);
  float cs = cos(ca), sn = sin(ca);
  vec2 cRot = mat2(cs, -sn, sn, cs) * fromC + 0.5;
  vec3 spatialCol = mix(
    mix(uSpec1, uSpec0, smoothstep(0.05, 0.58, cRot.x + cRot.y * 0.35)),
    uSpec2,
    smoothstep(0.36, 0.94, cRot.x * 0.82 + cRot.y * 0.42)
  );

  float filmT = grazing * 1.35 + vBasinRim * 0.32 + vWorldPos.z * 0.52 + wH * 0.38 + uTime * 0.04;
  vec3 harmonicFilm = mix(uSpec1, uSpec2, 0.5 + 0.5 * sin(filmT * 3.6));
  vec3 pearlTint = mix(uSpec3, mix(uSpec3, vec3(0.88, 0.76, 0.64), 0.36), uPremium);
  vec3 pearlCol = mix(
    spatialCol,
    mix(pearlTint, harmonicFilm, 0.42),
    smoothstep(0.24, 0.86, grazing + vBasinRim * 0.22) * 0.66
  );

  // Active water ripple rings carry a clear, restrained echo of the active Formloom accent color
  float wHue = atan(wGrad.y, wGrad.x + 1e-5) / TAU * 1.20 + wH * 0.28 + uTime * 0.08;
  vec3 wPrism = mix(spectrum(wHue), uAccent, 0.56);
  vec3 baseCol = mix(pearlCol, wPrism, clamp(wRing * 0.74 + wEnergy * 0.22, 0.0, 0.84));
  baseCol = mix(baseCol, auraRgb, clamp(wAura * 0.54, 0.0, 0.62));

  float layerMul = mix(1.0, 0.54, uLayer);
  float lightBody = (0.14 + 0.56 * keyDiff + 0.66 * keySpec + 1.08 * ridgeCaustic) * troughShadow * cornerBias;
  float excite = wRing * 0.88 + wEnergy * 0.38 + wAura * 0.48;
  float cardScale = mix(0.88, 0.76, uIsCard);
  float gain = (lightBody + excite) * spatialMask * revMask * layerMul * backSoft * cardScale;

  vec3 lit = dots * baseCol * gain;
  lit = lit / (vec3(1.0) + lit * 0.70);
  outColor = vec4(lit, 1.0);
}`

const FS_CODE3D = `#version 300 es
precision highp float;
uniform vec2 uRes;
uniform float uTime, uDpr, uIsCard, uTick, uGlyphCount, uReveal;
uniform vec2 uCellPx;
uniform vec3 uSpec0, uSpec1, uSpec2, uSpec3, uAccent;
uniform vec4 uAura;
uniform sampler2D uWaveTex;
uniform sampler2D uAtlasTex;

out vec4 outColor;

const float TAU = 6.2831853;

vec3 spectrum(float t) {
  float f = fract(t) * 4.0;
  vec3 a = mix(uSpec0, uSpec1, clamp(f, 0.0, 1.0));
  vec3 b = mix(a, uSpec2, clamp(f - 1.0, 0.0, 1.0));
  vec3 c = mix(b, uSpec3, clamp(f - 2.0, 0.0, 1.0));
  return mix(c, uSpec0, clamp(f - 3.0, 0.0, 1.0));
}

float hashGlyph(vec2 cell, float tick) {
  vec2 p = cell + vec2(tick * 17.31, tick * 43.17);
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

void main() {
  vec2 posTD = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  vec2 uvTD = posTD / max(uRes, vec2(1.0));

  vec4 wsPx = texture(uWaveTex, uvTD);
  float wHPx = (wsPx.r - 0.5) * 2.0;
  float wEPx = clamp(max(wsPx.g, abs(wHPx) * 1.35), 0.0, 1.0);
  vec2 wGPx = (wsPx.ba - 0.5) * 2.0;
  vec2 posRef = posTD - wGPx * (7.5 * uDpr * wEPx);

  vec2 cell = floor(posRef / uCellPx);
  vec2 local = fract(posRef / uCellPx);
  vec2 cellCenterTD = (cell + 0.5) * uCellPx;
  vec2 cellUvTD = clamp(cellCenterTD / max(uRes, vec2(1.0)), 0.0, 1.0);
  vec2 cellUvGL = vec2(cellUvTD.x, 1.0 - cellUvTD.y);

  // Sparse telemetry occupancy (~70%) so digits accent the silk ridge without hiding it
  if (hashGlyph(cell, 1.73) > 0.70) discard;

  vec4 ws = texture(uWaveTex, cellUvTD);
  float wH = (ws.r - 0.5) * 2.0;
  float wGlow = ws.g;
  vec2 wGrad = (ws.ba - 0.5) * 2.0;
  float wSlope = length(wGrad);
  float wEnergy = clamp(max(wGlow, abs(wH) * 1.4), 0.0, 1.0);
  float wRing = smoothstep(0.06, 0.62, wSlope) * (0.42 + 0.58 * wEnergy);

  float wAura = 0.0;
  vec3 auraRgb = uSpec2;
  if (uAura.w > 0.001) {
    vec2 rel = cellCenterTD - uAura.xy;
    float d = length(rel);
    if (d < uAura.z) {
      float rn = d / uAura.z;
      float u = 1.0 - rn;
      float s = u * u * (3.0 - 2.0 * u);
      wAura = s * (0.35 + 0.65 * s) * uAura.w;
      float ang = (d > 1e-4 ? atan(rel.y, rel.x) : 0.0) / TAU + 0.5;
      auraRgb = mix(spectrum(ang - rn * 0.40 + uTime * 0.14), uAccent, 0.30);
    }
  }

  float jitter = hashGlyph(cell, 0.0);
  float excite = wRing * 1.08 + wEnergy * 0.15 + wAura * 0.34;
  float thresh = mix(0.20, 0.56, jitter);
  float cellVis = smoothstep(thresh, thresh + 0.28, excite);
  if (cellVis < 0.004) discard;

  // Respect central dark sanctuary
  vec2 cVec = (cellUvGL - vec2(0.50, 0.50)) * vec2(mix(1.16, 1.05, uIsCard), 1.02);
  float well = smoothstep(mix(0.22, 0.26, uIsCard), mix(0.62, 0.66, uIsCard), length(cVec));
  float spatialMask = mix(0.04, 1.0, well * well);

  float localTick = uTick + floor(wEnergy * 5.0 + jitter * 2.5);
  float pick = hashGlyph(cell, localTick);
  float gIdx = floor(pick * uGlyphCount);
  vec2 atlasUv = vec2((gIdx + local.x) / uGlyphCount, local.y);
  float cov = texture(uAtlasTex, atlasUv).a;
  if (cov < 0.01) discard;

  float wHue = atan(wGrad.y, wGrad.x + 1e-5) / TAU * 1.20 + wH * 0.28 + uTime * 0.08;
  vec3 prismCol = mix(spectrum(wHue), uAccent, 0.30);
  vec3 tint = mix(prismCol, auraRgb, clamp(wAura * 0.52, 0.0, 0.62));
  float alpha = clamp(
    cov * cellVis * spatialMask * smoothstep(0.0, 0.6, uReveal) * mix(0.68, 0.54, uIsCard),
    0.0,
    0.72
  );
  vec3 pearlHi = mix(tint * 1.32, vec3(0.88, 0.91, 0.98), clamp(wRing * 0.34 + 0.14, 0.0, 0.44));
  outColor = vec4(clamp(pearlHi, 0.0, 1.0), alpha);
}`

function compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader | null {
  const sh = gl.createShader(type)
  if (!sh) return null
  gl.shaderSource(sh, src)
  gl.compileShader(sh)
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    gl.deleteShader(sh)
    return null
  }
  return sh
}

function linkProgram(gl: WebGL2RenderingContext, vsSrc: string, fsSrc: string): WebGLProgram | null {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc)
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc)
  if (!vs || !fs) {
    if (vs) gl.deleteShader(vs)
    if (fs) gl.deleteShader(fs)
    return null
  }
  const prog = gl.createProgram()
  if (!prog) {
    gl.deleteShader(vs)
    gl.deleteShader(fs)
    return null
  }
  gl.attachShader(prog, vs)
  gl.attachShader(prog, fs)
  gl.linkProgram(prog)
  gl.deleteShader(vs)
  gl.deleteShader(fs)
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    gl.deleteProgram(prog)
    return null
  }
  return prog
}

export function DarkSilkBackdrop({
  variant,
  reducedMotion = false,
  paused = false,
  centerDim = variant === 'card' ? 0.34 : 0.28,
  revealMs = variant === 'card' ? 380 : 760,
  revealDelayMs = 0,
  openingPulse = variant === 'stage',
  premiumTint = false,
  pointerScopeRef,
  className = '',
  onUnavailable,
}: DarkSilkBackdropProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [contextGeneration, setContextGeneration] = useState(0)
  const optsRef = useRef({ reducedMotion, paused, centerDim, revealMs, revealDelayMs, premiumTint })
  optsRef.current = { reducedMotion, paused, centerDim, revealMs, revealDelayMs, premiumTint }
  const onUnavailableRef = useRef(onUnavailable)
  onUnavailableRef.current = onUnavailable
  const syncRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
      powerPreference: 'default',
    })
    if (!gl) {
      onUnavailableRef.current?.()
      return
    }

    const prog3d = linkProgram(gl, VS_3D, FS_3D)
    if (!prog3d) {
      onUnavailableRef.current?.()
      return
    }

    // Defer compiling progCode + glyph atlas until waves/aura actually need it so frame 1 paints fast.
    let progCode: WebGLProgram | null = null
    let progCodeTried = false
    let uc: {
      uRes: WebGLUniformLocation | null
      uTime: WebGLUniformLocation | null
      uDpr: WebGLUniformLocation | null
      uIsCard: WebGLUniformLocation | null
      uTick: WebGLUniformLocation | null
      uGlyphCount: WebGLUniformLocation | null
      uReveal: WebGLUniformLocation | null
      uCellPx: WebGLUniformLocation | null
      uSpec0: WebGLUniformLocation | null
      uSpec1: WebGLUniformLocation | null
      uSpec2: WebGLUniformLocation | null
      uSpec3: WebGLUniformLocation | null
      uAccent: WebGLUniformLocation | null
      uAura: WebGLUniformLocation | null
      uWaveTex: WebGLUniformLocation | null
      uAtlasTex: WebGLUniformLocation | null
    } | null = null

    const isCard = variant === 'card'
    const meshX = isCard ? 56 : 84
    const meshY = isCard ? 40 : 56
    const meshVerts = new Float32Array((meshX + 1) * (meshY + 1) * 2)
    let vp = 0
    for (let iy = 0; iy <= meshY; iy++) {
      const v = iy / meshY
      for (let ix = 0; ix <= meshX; ix++) {
        meshVerts[vp++] = ix / meshX
        meshVerts[vp++] = v
      }
    }
    const meshIdx = new Uint16Array(meshX * meshY * 6)
    let ip = 0
    const stride = meshX + 1
    for (let iy = 0; iy < meshY; iy++) {
      for (let ix = 0; ix < meshX; ix++) {
        const a = iy * stride + ix
        const b = a + 1
        const c = a + stride
        const d = c + 1
        meshIdx[ip++] = a
        meshIdx[ip++] = b
        meshIdx[ip++] = c
        meshIdx[ip++] = b
        meshIdx[ip++] = d
        meshIdx[ip++] = c
      }
    }

    const meshVao = gl.createVertexArray()
    const meshVbo = gl.createBuffer()
    const meshIbo = gl.createBuffer()
    const waveTex = gl.createTexture()
    const atlasTex = gl.createTexture()
    if (!meshVao || !meshVbo || !meshIbo || !waveTex || !atlasTex) {
      gl.deleteProgram(prog3d)
      onUnavailableRef.current?.()
      return
    }

    gl.bindVertexArray(meshVao)
    gl.bindBuffer(gl.ARRAY_BUFFER, meshVbo)
    gl.bufferData(gl.ARRAY_BUFFER, meshVerts, gl.STATIC_DRAW)
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, meshIbo)
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, meshIdx, gl.STATIC_DRAW)
    gl.bindVertexArray(null)

    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, waveTex)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)

    gl.activeTexture(gl.TEXTURE1)
    gl.bindTexture(gl.TEXTURE_2D, atlasTex)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)

    const u3 = {
      uRes: gl.getUniformLocation(prog3d, 'uRes'),
      uTime: gl.getUniformLocation(prog3d, 'uTime'),
      uLayer: gl.getUniformLocation(prog3d, 'uLayer'),
      uDpr: gl.getUniformLocation(prog3d, 'uDpr'),
      uIsCard: gl.getUniformLocation(prog3d, 'uIsCard'),
      uReveal: gl.getUniformLocation(prog3d, 'uReveal'),
      uCenterDim: gl.getUniformLocation(prog3d, 'uCenterDim'),
      uPremium: gl.getUniformLocation(prog3d, 'uPremium'),
      uSpec0: gl.getUniformLocation(prog3d, 'uSpec0'),
      uSpec1: gl.getUniformLocation(prog3d, 'uSpec1'),
      uSpec2: gl.getUniformLocation(prog3d, 'uSpec2'),
      uSpec3: gl.getUniformLocation(prog3d, 'uSpec3'),
      uAccent: gl.getUniformLocation(prog3d, 'uAccent'),
      uAura: gl.getUniformLocation(prog3d, 'uAura'),
      uWaveTex: gl.getUniformLocation(prog3d, 'uWaveTex'),
    }

    gl.useProgram(prog3d)
    gl.uniform1i(u3.uWaveTex, 0)

    const atlasCv = document.createElement('canvas')
    const atlasCtx = atlasCv.getContext('2d')
    let builtAtlasDpr = -1
    const rebuildAtlas = (dprVal: number) => {
      if (!atlasCtx || Math.abs(dprVal - builtAtlasDpr) < 0.02) return
      builtAtlasDpr = dprVal
      const cw = 8
      const ch = 15
      const w = Math.max(1, Math.ceil(cw * dprVal))
      const h = Math.max(1, Math.ceil(ch * dprVal))
      atlasCv.width = w * PRECISION_GLYPHS.length
      atlasCv.height = h
      atlasCtx.setTransform(w / cw, 0, 0, h / ch, 0, 0)
      atlasCtx.clearRect(0, 0, cw * PRECISION_GLYPHS.length, ch)
      atlasCtx.font = '500 10.5px "Cascadia Code", "JetBrains Mono", Consolas, ui-monospace, monospace'
      atlasCtx.textAlign = 'center'
      atlasCtx.textBaseline = 'middle'
      atlasCtx.fillStyle = '#ffffff'
      for (let i = 0; i < PRECISION_GLYPHS.length; i++) {
        atlasCtx.fillText(PRECISION_GLYPHS[i], i * cw + cw / 2, ch / 2 + 0.5)
      }
      gl.activeTexture(gl.TEXTURE1)
      gl.bindTexture(gl.TEXTURE_2D, atlasTex)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, atlasCv)
    }

    const ensureCodeProgram = () => {
      if (progCodeTried) return progCode !== null
      progCodeTried = true
      progCode = linkProgram(gl, VS_FULLSCREEN, FS_CODE3D)
      if (!progCode) return false
      uc = {
        uRes: gl.getUniformLocation(progCode, 'uRes'),
        uTime: gl.getUniformLocation(progCode, 'uTime'),
        uDpr: gl.getUniformLocation(progCode, 'uDpr'),
        uIsCard: gl.getUniformLocation(progCode, 'uIsCard'),
        uTick: gl.getUniformLocation(progCode, 'uTick'),
        uGlyphCount: gl.getUniformLocation(progCode, 'uGlyphCount'),
        uReveal: gl.getUniformLocation(progCode, 'uReveal'),
        uCellPx: gl.getUniformLocation(progCode, 'uCellPx'),
        uSpec0: gl.getUniformLocation(progCode, 'uSpec0'),
        uSpec1: gl.getUniformLocation(progCode, 'uSpec1'),
        uSpec2: gl.getUniformLocation(progCode, 'uSpec2'),
        uSpec3: gl.getUniformLocation(progCode, 'uSpec3'),
        uAccent: gl.getUniformLocation(progCode, 'uAccent'),
        uAura: gl.getUniformLocation(progCode, 'uAura'),
        uWaveTex: gl.getUniformLocation(progCode, 'uWaveTex'),
        uAtlasTex: gl.getUniformLocation(progCode, 'uAtlasTex'),
      }
      gl.useProgram(progCode)
      gl.uniform1i(uc.uWaveTex, 0)
      gl.uniform1i(uc.uAtlasTex, 1)
      rebuildAtlas(dpr)
      return true
    }

    let palette = readHostSilkPalette()
    const accentObs = new MutationObserver(() => {
      palette = readHostSilkPalette()
      if (optsRef.current.reducedMotion && !optsRef.current.paused) {
        drawFrame(performance.now(), true)
      }
    })
    accentObs.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-accent', 'data-glow', 'data-theme', 'style'],
    })

    let cssW = 0
    let cssH = 0
    let dpr = 1
    let waves: WaveField | null = null
    let waveBuf: Uint8Array | null = null
    let waveCleanUploaded = true
    let contextLost = false
    let raf = 0
    let drawReady = false
    const startMs = performance.now()
    let simTime = isCard ? 4.4 : 3.2
    let lastFrame = 0
    let lastTick = startMs

    const aura = { x: 0, y: 0, active: false, lastMove: 0, wakeAt: 0 }
    let lx: number | null = null
    let ly: number | null = null
    let lTime = 0
    let carry = 0

    const resize = () => {
      if (contextLost || gl.isContextLost()) return
      const parent = canvas.parentElement
      const w = parent ? parent.clientWidth : window.innerWidth
      const h = parent ? parent.clientHeight : window.innerHeight
      if (w < 4 || h < 4) return
      cssW = w
      cssH = h
      const rawDpr = window.devicePixelRatio || 1
      dpr = isCard ? Math.min(rawDpr, 1.15) : Math.min(rawDpr, w * h > 1800000 ? 1.05 : 1.2)
      canvas.width = Math.max(2, Math.round(w * dpr))
      canvas.height = Math.max(2, Math.round(h * dpr))

      const cellTarget = isCard ? 16 : 18
      const cols = isCard ? clamp(Math.ceil(w / cellTarget), 24, 48) : clamp(Math.ceil(w / cellTarget), 32, 96)
      const rows = isCard ? clamp(Math.ceil(h / cellTarget), 16, 32) : clamp(Math.ceil(h / cellTarget), 20, 60)
      waves = createWaveField(cols, rows, w / cols, h / rows)
      waveBuf = new Uint8Array(cols * rows * 4)
      waveBuf.fill(128)
      for (let i = 1; i < waveBuf.length; i += 4) waveBuf[i] = 0
      gl.activeTexture(gl.TEXTURE0)
      gl.bindTexture(gl.TEXTURE_2D, waveTex)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, cols, rows, 0, gl.RGBA, gl.UNSIGNED_BYTE, waveBuf)
      waveCleanUploaded = true
      if (progCode) rebuildAtlas(dpr)
      if (drawReady) {
        if (optsRef.current.reducedMotion || optsRef.current.paused) {
          drawFrame(performance.now(), true)
        } else {
          syncSchedule()
        }
      }
    }

    const stopLoop = () => {
      if (raf) {
        cancelAnimationFrame(raf)
        raf = 0
      }
    }

    const drawFrame = (now: number, singleFrame = false) => {
      if (!singleFrame) raf = 0
      if (contextLost || gl.isContextLost()) return
      const opts = optsRef.current
      if (!singleFrame && (opts.paused || document.hidden)) return
      if (cssW < 4 || cssH < 4 || !waves || !waveBuf) return

      const auraAge = aura.active ? now - aura.lastMove : 9999
      const auraAlive = !opts.reducedMotion && aura.active && auraAge < 1100
      const waveAlive = !opts.reducedMotion && waves.active()
      const elapsedSinceStart = now - startMs
      const revealEnd = opts.revealDelayMs + opts.revealMs + 180
      const waitingForReveal = !opts.reducedMotion && elapsedSinceStart < opts.revealDelayMs
      const hiFps = waveAlive || auraAlive || (!waitingForReveal && elapsedSinceStart < revealEnd)
      const targetFps = waitingForReveal ? 12 : isCard ? (hiFps ? 45 : 16) : hiFps ? 60 : 24

      if (!singleFrame && now - lastFrame < 1000 / targetFps - 1) {
        raf = requestAnimationFrame(loop)
        return
      }
      lastFrame = now

      const dt = opts.reducedMotion ? 0 : Math.min((now - lastTick) / 1000, 0.05)
      lastTick = now
      if (!opts.reducedMotion) simTime += dt

      if (!opts.reducedMotion && (waveAlive || !waveCleanUploaded)) {
        waves.advance(dt, isCard ? 8 : 11)
        waves.packToTexture(waveBuf, dt)
        gl.activeTexture(gl.TEXTURE0)
        gl.bindTexture(gl.TEXTURE_2D, waveTex)
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, waves.cols, waves.rows, gl.RGBA, gl.UNSIGNED_BYTE, waveBuf)
        waveCleanUploaded = !waves.active()
      }

      let auraStr = 0
      if (auraAlive) {
        const fadeOut = auraAge <= 680 ? 1 : clamp((1100 - auraAge) / 420, 0, 1)
        const fadeIn = clamp((now - aura.wakeAt) / 180, 0.12, 1)
        auraStr = fadeOut * fadeOut * (3 - 2 * fadeOut) * fadeIn * (isCard ? 0.72 : 0.92)
      } else {
        aura.active = false
      }

      const rev =
        opts.reducedMotion || opts.revealMs <= 0
          ? 1
          : clamp((elapsedSinceStart - opts.revealDelayMs) / opts.revealMs, 0, 1)

      gl.viewport(0, 0, canvas.width, canvas.height)
      gl.clearColor(15 / 255, 15 / 255, 16 / 255, 1.0)
      gl.clear(gl.COLOR_BUFFER_BIT)
      gl.enable(gl.BLEND)
      gl.blendFunc(gl.ONE, gl.ONE)

      gl.useProgram(prog3d)
      gl.bindVertexArray(meshVao)
      gl.activeTexture(gl.TEXTURE0)
      gl.bindTexture(gl.TEXTURE_2D, waveTex)
      gl.uniform2f(u3.uRes, canvas.width, canvas.height)
      gl.uniform1f(u3.uTime, opts.reducedMotion ? (isCard ? 4.4 : 3.2) : simTime)
      gl.uniform1f(u3.uDpr, dpr)
      gl.uniform1f(u3.uIsCard, isCard ? 1 : 0)
      gl.uniform1f(u3.uReveal, rev)
      gl.uniform1f(u3.uCenterDim, opts.centerDim)
      gl.uniform1f(u3.uPremium, opts.premiumTint ? 1 : 0)
      // Obsidian silk palette derived live from active Formloom accent & glow level
      gl.uniform3f(u3.uSpec0, palette.spec0[0], palette.spec0[1], palette.spec0[2])
      gl.uniform3f(u3.uSpec1, palette.spec1[0], palette.spec1[1], palette.spec1[2])
      gl.uniform3f(u3.uSpec2, palette.spec2[0], palette.spec2[1], palette.spec2[2])
      gl.uniform3f(u3.uSpec3, palette.spec3[0], palette.spec3[1], palette.spec3[2])
      gl.uniform3f(u3.uAccent, palette.accent[0], palette.accent[1], palette.accent[2])
      gl.uniform4f(u3.uAura, aura.x * dpr, aura.y * dpr, (isCard ? 165 : 235) * dpr, auraStr)

      if (!isCard) {
        gl.uniform1f(u3.uLayer, 1.0)
        gl.drawElements(gl.TRIANGLES, meshIdx.length, gl.UNSIGNED_SHORT, 0)
      }
      gl.uniform1f(u3.uLayer, 0.0)
      gl.drawElements(gl.TRIANGLES, meshIdx.length, gl.UNSIGNED_SHORT, 0)
      gl.bindVertexArray(null)

      // Zero-cost skip when waves & aura are asleep: pure obsidian 3D silk at rest
      if (!opts.reducedMotion && (waveAlive || auraAlive) && ensureCodeProgram() && progCode && uc) {
        if (Math.abs(dpr - builtAtlasDpr) >= 0.02) rebuildAtlas(dpr)
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA)
        gl.useProgram(progCode)
        gl.activeTexture(gl.TEXTURE0)
        gl.bindTexture(gl.TEXTURE_2D, waveTex)
        gl.activeTexture(gl.TEXTURE1)
        gl.bindTexture(gl.TEXTURE_2D, atlasTex)
        gl.uniform2f(uc.uRes, canvas.width, canvas.height)
        gl.uniform1f(uc.uTime, simTime)
        gl.uniform1f(uc.uDpr, dpr)
        gl.uniform1f(uc.uIsCard, isCard ? 1 : 0)
        gl.uniform1f(uc.uTick, Math.floor(simTime * 2.4))
        gl.uniform1f(uc.uGlyphCount, PRECISION_GLYPHS.length)
        gl.uniform1f(uc.uReveal, rev)
        gl.uniform2f(uc.uCellPx, (isCard ? 9.0 : 9.5) * dpr, (isCard ? 15.0 : 16.0) * dpr)
        gl.uniform3f(uc.uSpec0, palette.spec0[0], palette.spec0[1], palette.spec0[2])
        gl.uniform3f(uc.uSpec1, palette.spec1[0], palette.spec1[1], palette.spec1[2])
        gl.uniform3f(uc.uSpec2, palette.spec2[0], palette.spec2[1], palette.spec2[2])
        gl.uniform3f(uc.uSpec3, palette.spec3[0], palette.spec3[1], palette.spec3[2])
        gl.uniform3f(uc.uAccent, palette.accent[0], palette.accent[1], palette.accent[2])
        gl.uniform4f(uc.uAura, aura.x * dpr, aura.y * dpr, (isCard ? 155 : 225) * dpr, auraStr)
        gl.drawArrays(gl.TRIANGLES, 0, 3)
      }

      gl.disable(gl.BLEND)

      if (!singleFrame && !opts.reducedMotion && !opts.paused && !document.hidden) {
        raf = requestAnimationFrame(loop)
      }
    }

    const loop = (now: number) => drawFrame(now, false)

    const syncSchedule = () => {
      if (contextLost || gl.isContextLost()) return
      const opts = optsRef.current
      if (opts.paused || document.hidden) {
        stopLoop()
        return
      }
      if (opts.reducedMotion) {
        stopLoop()
        aura.active = false
        waves?.reset()
        if (waves && waveBuf) {
          waveBuf.fill(128)
          for (let i = 1; i < waveBuf.length; i += 4) waveBuf[i] = 0
          gl.activeTexture(gl.TEXTURE0)
          gl.bindTexture(gl.TEXTURE_2D, waveTex)
          gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, waves.cols, waves.rows, gl.RGBA, gl.UNSIGNED_BYTE, waveBuf)
          waveCleanUploaded = true
        }
        drawFrame(performance.now(), true)
        return
      }
      if (!raf) {
        lastFrame = 0
        lastTick = performance.now()
        raf = requestAnimationFrame(loop)
      }
    }
    syncRef.current = syncSchedule

    const onMove = (e: PointerEvent) => {
      if (optsRef.current.reducedMotion || optsRef.current.paused || !waves) return
      const rect = canvas.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) return
      const x = e.clientX - rect.left
      const y = e.clientY - rect.top
      if (x < 0 || y < 0 || x > rect.width || y > rect.height) return
      const now = performance.now()
      if (!aura.active) aura.wakeAt = now
      aura.x = x
      aura.y = y
      aura.active = true
      aura.lastMove = now
      if (lx !== null && ly !== null) {
        const dist = Math.hypot(x - lx, y - ly)
        const dt = Math.max(0.004, (now - lTime) / 1000)
        const spd = dist / dt
        if (spd >= (isCard ? 130 : 170)) {
          carry += dist
          const stepPx = isCard ? 26 : 32
          if (carry >= stepPx) {
            carry = Math.min(16, carry - stepPx)
            waves.skimmer(
              x / waves.cellW,
              y / waves.cellH,
              clamp((spd - 130) / 1500, 0.08, 1),
            )
          }
        } else {
          carry *= 0.85
        }
      }
      lx = x
      ly = y
      lTime = now
    }

    const onDown = (e: PointerEvent) => {
      if (e.button !== 0 || optsRef.current.reducedMotion || optsRef.current.paused || !waves) return
      const rect = canvas.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) return
      const x = e.clientX - rect.left
      const y = e.clientY - rect.top
      if (x < 0 || y < 0 || x > rect.width || y > rect.height) return
      waves.disturb(x / waves.cellW, y / waves.cellH, {
        ampScale: isCard ? 0.88 : 1.06,
        radScale: isCard ? 0.92 : 1.15,
        duration: 0.21,
        freq: 2.4,
      })
    }

    const onLeave = () => {
      lx = null
      ly = null
      carry = 0
      aura.active = false
    }

    const onVisibility = () => {
      if (document.hidden) {
        stopLoop()
      } else {
        syncSchedule()
      }
    }

    const onContextLost = (e: Event) => {
      e.preventDefault()
      contextLost = true
      stopLoop()
      if (onUnavailableRef.current) {
        onUnavailableRef.current()
      }
    }

    const onContextRestored = () => {
      setContextGeneration((g) => g + 1)
    }

    resize()
    drawReady = true
    drawFrame(startMs, true)

    let pulseTimer = 0
    let prewarmCodeTimer = 0
    if (openingPulse && !optsRef.current.reducedMotion && !optsRef.current.paused) {
      const pulseDelay = Math.max(110, (optsRef.current.revealDelayMs || 0) + 40)
      if (pulseDelay >= 420) {
        // Prewarm the secondary glyph shader + atlas while the backdrop is still quietly dark
        // so the 1120ms opening wave never stalls on shader link.
        prewarmCodeTimer = window.setTimeout(() => {
          if (contextLost || gl.isContextLost() || optsRef.current.reducedMotion || optsRef.current.paused) return
          ensureCodeProgram()
        }, Math.min(620, pulseDelay - 240))
      }
      pulseTimer = window.setTimeout(() => {
        if (contextLost || !waves || optsRef.current.reducedMotion || optsRef.current.paused) return
        const cx = waves.cols * 0.5
        const cy = waves.rows * 0.5
        waves.disturb(cx, cy, {
          ampScale: 1.12,
          radScale: 1.65,
          duration: 0.24,
          freq: 2.2,
          loadWeight: 0.16,
        })
      }, pulseDelay)
    }

    const ro = new ResizeObserver(resize)
    if (canvas.parentElement) ro.observe(canvas.parentElement)

    const scopeEl: Window | HTMLElement = isCard ? (pointerScopeRef?.current ?? canvas.parentElement ?? window) : window
    scopeEl.addEventListener('pointermove', onMove as EventListener, { passive: true })
    scopeEl.addEventListener('pointerdown', onDown as EventListener, { passive: true })
    scopeEl.addEventListener('pointerleave', onLeave as EventListener, { passive: true })
    document.addEventListener('visibilitychange', onVisibility)
    canvas.addEventListener('webglcontextlost', onContextLost)
    canvas.addEventListener('webglcontextrestored', onContextRestored)

    syncSchedule()

    return () => {
      syncRef.current = null
      if (pulseTimer) window.clearTimeout(pulseTimer)
      if (prewarmCodeTimer) window.clearTimeout(prewarmCodeTimer)
      stopLoop()
      accentObs.disconnect()
      ro.disconnect()
      scopeEl.removeEventListener('pointermove', onMove as EventListener)
      scopeEl.removeEventListener('pointerdown', onDown as EventListener)
      scopeEl.removeEventListener('pointerleave', onLeave as EventListener)
      document.removeEventListener('visibilitychange', onVisibility)
      canvas.removeEventListener('webglcontextlost', onContextLost)
      canvas.removeEventListener('webglcontextrestored', onContextRestored)
      if (!contextLost && !gl.isContextLost()) {
        gl.deleteVertexArray(meshVao)
        gl.deleteBuffer(meshVbo)
        gl.deleteBuffer(meshIbo)
        gl.deleteTexture(waveTex)
        gl.deleteTexture(atlasTex)
        gl.deleteProgram(prog3d)
        if (progCode) gl.deleteProgram(progCode)
        gl.getExtension('WEBGL_lose_context')?.loseContext()
      }
    }
  }, [variant, openingPulse, pointerScopeRef, contextGeneration])

  useEffect(() => {
    syncRef.current?.()
  }, [reducedMotion, paused, centerDim, revealMs, revealDelayMs, premiumTint])

  return (
    <canvas
      key={contextGeneration}
      ref={canvasRef}
      aria-hidden="true"
      className={className}
    />
  )
}
