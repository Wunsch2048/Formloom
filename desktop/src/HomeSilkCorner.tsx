import { useEffect, useRef, useState } from 'react'

type Rgb3 = [number, number, number]

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v
}

function smooth(v: number): number {
  const c = clamp(v, 0, 1)
  return c * c * (3 - 2 * c)
}

function smoothstep(e0: number, e1: number, x: number): number {
  return smooth((x - e0) / (e1 - e0))
}

function ign(x: number, y: number): number {
  const f = (x * 0.06711056 + y * 0.00583715) % 1
  const g = (52.9829189 * (f < 0 ? f + 1 : f)) % 1
  return g < 0 ? g + 1 : g
}

function parseCssColorRgb(raw: string): Rgb3 {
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

interface HostSilkTheme {
  enabled: boolean
  isDark: boolean
  vivid: boolean
  spec0: Rgb3
  spec1: Rgb3
  spec2: Rgb3
  spec3: Rgb3
  key: string
}

/**
 * Dual-theme silk palette directly sharing BootBackdrop / DarkSilkBackdrop DNA:
 * - Dark: obsidian-steel + titanium-silver + active accent crest
 * - Light: morning ceramic slate + cool mist indigo + translucent watercolor accent crest
 */
function readSilkThemeFor(targetDark?: boolean): HostSilkTheme {
  const root = document.documentElement
  const rawTheme = (root.dataset.theme || 'light').trim().toLowerCase()
  const isDark = targetDark !== undefined ? targetDark : rawTheme === 'dark'
  const theme = isDark ? 'dark' : 'light'
  const glow = (root.dataset.glow || 'soft').trim().toLowerCase()
  const accentName = (root.dataset.accent || '').trim().toLowerCase()
  const rawAccent = getComputedStyle(root).getPropertyValue('--nothing-red').trim() || '#E8352E'
  const enabled = glow !== 'off'
  const vivid = glow === 'vivid'
  const accentRgb = parseCssColorRgb(rawAccent)
  const [h, s] = rgbToHsl(accentRgb)
  const isMono = accentName === 'mono' || s < 0.08
  const accentKey = accentName && accentName !== 'custom' ? accentName : rawAccent
  const key = `${theme}|${glow}|${accentKey}`

  if (!isDark) {
    if (isMono) {
      return {
        enabled,
        isDark: false,
        vivid,
        spec0: [0.42, 0.46, 0.54],
        spec1: [0.54, 0.58, 0.66],
        spec2: [0.34, 0.38, 0.46],
        spec3: [0.24, 0.28, 0.36],
        key,
      }
    }
    const satScale = vivid ? 1.16 : 0.90
    const ceramicSlate: Rgb3 = [0.44, 0.49, 0.59]
    const coolMist: Rgb3 = [0.30, 0.36, 0.46]
    const deepTint = hslToRgb(h - 0.055, clamp(s * 0.46 * satScale, 0.18, 0.56), 0.44)
    const spec0 = mixRgb(ceramicSlate, deepTint, vivid ? 0.44 : 0.32)
    const spec1 = hslToRgb(h - 0.085, clamp(s * 0.50 * satScale, 0.20, 0.62), 0.48)
    const spec2 = hslToRgb(h, clamp(s * 0.74 * satScale, 0.32, 0.80), vivid ? 0.44 : 0.48)
    const spec3 = mixRgb(coolMist, hslToRgb(h, clamp(s * 0.52 * satScale, 0.20, 0.60), 0.36), 0.42)
    return { enabled, isDark: false, vivid, spec0, spec1, spec2, spec3, key }
  }

  if (isMono) {
    return {
      enabled,
      isDark: true,
      vivid,
      spec0: [0.33, 0.36, 0.42],
      spec1: [0.26, 0.30, 0.36],
      spec2: [0.49, 0.52, 0.58],
      spec3: [0.75, 0.78, 0.83],
      key,
    }
  }

  const satScale = vivid ? 1.14 : 0.88
  const obsidianSteel: Rgb3 = [0.30, 0.34, 0.42]
  const coolSilver: Rgb3 = [0.74, 0.77, 0.83]

  const deepBase = hslToRgb(h - 0.055, clamp(s * 0.44 * satScale, 0.16, 0.54), 0.37)
  const spec0 = mixRgb(obsidianSteel, deepBase, vivid ? 0.56 : 0.42)
  const spec1 = hslToRgb(h - 0.088, clamp(s * 0.52 * satScale, 0.22, 0.64), vivid ? 0.41 : 0.37)
  const spec2 = hslToRgb(h, clamp(s * 0.68 * satScale, 0.30, 0.78), vivid ? 0.52 : 0.47)
  const softAccent = hslToRgb(h, clamp(s * 0.44 * satScale, 0.18, 0.54), 0.74)
  const spec3 = mixRgb(coolSilver, softAccent, vivid ? 0.48 : 0.36)

  return { enabled, isDark: true, vivid, spec0, spec1, spec2, spec3, key }
}

// Exact microDot primitive from DarkSilkBackdrop.tsx FS_3D (17-deg carbon/ceramic silk weave)
function microDot(u: number, v: number): number {
  const fu = u - Math.floor(u) - 0.5
  const fv = v - Math.floor(v) - 0.5
  const ax = fu < 0 ? -fu : fu
  const ay = fv < 0 ? -fv : fv
  const maxA = ax > ay ? ax : ay
  const lenA = Math.hypot(ax, ay)
  const d = maxA * 0.70 + lenA * 0.30
  const e = 0.095
  const core = 1 - smoothstep(0.245 - e, 0.245 + e, d)
  const silkHalo = Math.exp(-(ax * ax + ay * ay) * 11.5) * 0.28
  return clamp(core * 0.94 + silkHalo, 0, 1)
}

const BASE_WAVES = [
  { dx: 0.78 / Math.hypot(0.78, -0.62), dy: -0.62 / Math.hypot(0.78, -0.62), k: 2.05, a: 0.24, q: 0.66, ph: 0.20, spd: 1.38 },
  { dx: 0.36 / Math.hypot(0.36, -0.93), dy: -0.93 / Math.hypot(0.36, -0.93), k: 1.68, a: 0.19, q: 0.60, ph: 1.75, spd: 1.04 },
  { dx: -0.68 / Math.hypot(-0.68, -0.73), dy: -0.73 / Math.hypot(-0.68, -0.73), k: 1.32, a: 0.15, q: 0.46, ph: 3.10, spd: 0.82 },
  { dx: 0.93 / Math.hypot(0.93, 0.36), dy: 0.36 / Math.hypot(0.93, 0.36), k: 2.95, a: 0.088, q: 0.52, ph: 0.90, spd: 1.16 },
]

const OVERBLEED_PX = 24

function yieldChunkFrame(signal: { cancelled: boolean }): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal.cancelled) {
      resolve(false)
      return
    }
    requestAnimationFrame(() => resolve(!signal.cancelled))
  })
}

function evaluateSilkSurface(
  baseX: number,
  baseY: number,
  waves: { dx: number; dy: number; k: number; a: number; q: number; ph: number }[],
  lx: number,
  ly: number,
  lz: number,
  dotDensity: number,
) {
  let posX = baseX
  let posY = baseY
  let posZ = 0
  let txx = 1
  let txy = 0
  let txz = 0
  let tyx = 0
  let tyy = 1
  let tyz = 0

  for (let i = 0; i < 4; i++) {
    const w = waves[i]
    const theta = (w.dx * baseX + w.dy * baseY) * w.k + w.ph
    const c = Math.cos(theta)
    const s = Math.sin(theta)
    const qa = w.q * w.a
    const qak = qa * w.k
    const ak = w.a * w.k

    posX += w.dx * qa * c
    posY += w.dy * qa * c
    posZ += w.a * s

    txx -= w.dx * w.dx * qak * s
    txy -= w.dx * w.dy * qak * s
    txz += w.dx * ak * c

    tyx -= w.dy * w.dx * qak * s
    tyy -= w.dy * w.dy * qak * s
    tyz += w.dy * ak * c
  }

  let nx = txy * tyz - txz * tyy
  let ny = txz * tyx - txx * tyz
  let nz = txx * tyy - txy * tyx
  const nLen = Math.hypot(nx, ny, nz) || 1
  nx /= nLen
  ny /= nLen
  nz /= nLen

  const areaXY = Math.max(0.18, Math.abs(txx * tyy - txy * tyx))
  const pinch = clamp(1 / areaXY - 0.55, 0, 2.0)

  let vx = -posX
  let vy = -0.06 - posY
  let vz = 2.55 - posZ
  const vLen = Math.hypot(vx, vy, vz) || 1
  vx /= vLen
  vy /= vLen
  vz /= vLen

  const rawNdv = nx * vx + ny * vy + nz * vz
  const ndv = Math.abs(rawNdv)
  const backSoft = rawNdv >= 0 ? 1 : 0.62
  const grazing = Math.pow(1 - clamp(ndv, 0, 1), 1.75)
  const ridgeCaustic = clamp(grazing * 0.92 + pinch * 0.34, 0, 1.38)

  const nl = nx * lx + ny * ly + nz * lz
  const keyDiff = clamp(nl * 0.5 + 0.5, 0, 1)
  const rfx = 2 * nl * nx - lx
  const rfy = 2 * nl * ny - ly
  const rfz = 2 * nl * nz - lz
  const specDot = Math.max(0, rfx * vx + rfy * vy + rfz * vz)
  const keySpec = specDot * specDot * specDot * specDot

  const depthFade = smoothstep(-0.42, 0.32, posZ)
  const troughShadow = 0.03 + 0.97 * Math.pow(depthFade, 1.5)

  const rotC = 0.9563
  const rotS = 0.2924
  const mu = (rotC * posX - rotS * posY) * dotDensity
  const mv = (rotS * posX + rotC * posY) * dotDensity
  const n2Len = Math.hypot(nx, ny) + 1e-4
  const dispX = nx / n2Len
  const dispY = ny / n2Len
  const dispAmt = 0.036 + grazing * 0.088

  const dotR = microDot(mu + dispX * dispAmt, mv + dispY * dispAmt)
  const dotG = microDot(mu, mv)
  const dotB = microDot(mu - dispX * dispAmt, mv - dispY * dispAmt)

  const lightBody = (0.18 + 0.58 * keyDiff + 0.72 * keySpec + 1.18 * ridgeCaustic) * troughShadow * backSoft
  return { posZ, pinch, grazing, dotR, dotG, dotB, lightBody }
}

/**
 * Time-sliced 2D Canvas bake of a single phase-slice of Formloom's 3D Gerstner silk,
 * cropped strictly to the bottom-right quarter-circle region (plus 24px overbleed for drift).
 * Yields every ~6.5ms via rAF so WebGL splash and UI animations never drop frames.
 */
async function bakeSilkSliceAsync(
  canvas: HTMLCanvasElement,
  theme: HostSilkTheme,
  timePhase: number,
  layerScale: number,
  lightAngleOffset: number,
  signal: { cancelled: boolean },
  budgetMs = 6.5,
): Promise<boolean> {
  const cssW = Math.max(640, Math.min(window.innerWidth || 1440, 3840))
  const cssH = Math.max(480, Math.min(window.innerHeight || 900, 2160))
  const radX = Math.min(cssW * 0.56, cssH * 0.92)
  const radY = Math.min(cssH * 0.68, cssW * 0.46)

  const boxCssW = Math.ceil(radX * 1.04) + OVERBLEED_PX
  const boxCssH = Math.ceil(radY * 1.04) + OVERBLEED_PX
  const maxScaleForArea = boxCssW * boxCssH > 1_200_000 ? 0.72 : 1.0
  const scale = Math.min(window.devicePixelRatio || 1, maxScaleForArea)
  const pxW = Math.round(boxCssW * scale)
  const pxH = Math.round(boxCssH * scale)

  const ctx = canvas.getContext('2d')
  if (!ctx) return false

  const img = ctx.createImageData(pxW, pxH)
  const data = img.data

  const asp = cssW / Math.max(cssH, 1)
  const dotDensity = clamp(cssH * 0.092, 62, 118) * (layerScale < 0.8 ? 0.94 : 1.0)

  const lAng = 2.30 + lightAngleOffset
  const lRawX = Math.cos(lAng) * 0.72
  const lRawY = Math.sin(lAng) * 0.72
  const lLen = Math.hypot(lRawX, lRawY, 0.64)
  const lx = lRawX / lLen
  const ly = lRawY / lLen
  const lz = 0.64 / lLen

  const overallGain = theme.isDark
    ? (theme.vivid ? 1.14 : 0.92) * layerScale
    : (theme.vivid ? 0.52 : 0.40) * layerScale
  const { spec0, spec1, spec2, spec3 } = theme

  const waves = BASE_WAVES.map((w) => ({
    dx: w.dx,
    dy: w.dy,
    k: w.k,
    a: w.a,
    q: w.q,
    ph: w.ph + w.spd * timePhase,
  }))

  const anchorX = boxCssW - OVERBLEED_PX
  const anchorY = boxCssH - OVERBLEED_PX
  const originViewportX = cssW - anchorX
  const originViewportY = cssH - anchorY

  let sliceStart = performance.now()
  for (let ry = 0; ry < pxH; ry++) {
    if ((ry & 7) === 0 && ry > 0 && performance.now() - sliceStart >= budgetMs) {
      if (!(await yieldChunkFrame(signal))) return false
      sliceStart = performance.now()
    }
    const localY = ry / scale
    const py = originViewportY + localY
    const dyNorm = Math.max(0, (anchorY - localY) / radY)
    const dySq = dyNorm * dyNorm
    const uvY = 1 - py / cssH
    const baseY = (uvY * 2 - 1) * 1.78

    for (let rx = 0; rx < pxW; rx++) {
      const localX = rx / scale
      const dxNorm = Math.max(0, (anchorX - localX) / radX)
      const rSq = dxNorm * dxNorm + dySq
      const idx = (ry * pxW + rx) * 4

      if (rSq >= 1.02) continue

      const rNorm = Math.sqrt(rSq)
      const fanMask = 1 - smoothstep(0.18, 0.96, rNorm)
      if (fanMask <= 0.002) continue

      const px = originViewportX + localX
      const uvX = px / cssW
      const baseX = (uvX * 2 - 1) * 1.78 * asp

      const surf = evaluateSilkSurface(baseX, baseY, waves, lx, ly, lz, dotDensity)

      const sMix1 = smoothstep(0.10, 0.72, uvX * 0.72 + (1 - uvY) * 0.42)
      const sMix2 = smoothstep(0.32, 0.95, (1 - rNorm) * 0.85 + surf.pinch * 0.25)
      let colR = spec1[0] + (spec0[0] - spec1[0]) * sMix1
      let colG = spec1[1] + (spec0[1] - spec1[1]) * sMix1
      let colB = spec1[2] + (spec0[2] - spec1[2]) * sMix1

      colR += (spec2[0] - colR) * sMix2 * 0.65
      colG += (spec2[1] - colG) * sMix2 * 0.65
      colB += (spec2[2] - colB) * sMix2 * 0.65

      const filmSin = 0.5 + 0.5 * Math.sin((surf.grazing * 1.35 + surf.posZ * 0.55 + timePhase * 0.18) * 3.6)
      const hfR = spec1[0] + (spec2[0] - spec1[0]) * filmSin
      const hfG = spec1[1] + (spec2[1] - spec1[1]) * filmSin
      const hfB = spec1[2] + (spec2[2] - spec1[2]) * filmSin

      const pearlMix = smoothstep(0.24, 0.86, surf.grazing + surf.pinch * 0.16) * 0.68
      const pR = spec3[0] * 0.58 + hfR * 0.42
      const pG = spec3[1] * 0.58 + hfG * 0.42
      const pB = spec3[2] * 0.58 + hfB * 0.42

      colR += (pR - colR) * pearlMix
      colG += (pG - colG) * pearlMix
      colB += (pB - colB) * pearlMix

      const gain = surf.lightBody * fanMask * overallGain
      const dither = (ign(rx, ry) - 0.5) * 0.95

      if (theme.isDark) {
        let litR = surf.dotR * colR * gain
        let litG = surf.dotG * colG * gain
        let litB = surf.dotB * colB * gain
        litR = litR / (1 + litR * 0.70)
        litG = litG / (1 + litG * 0.70)
        litB = litB / (1 + litB * 0.70)

        const rByte = clamp(Math.round(litR * 255 + dither), 0, 255)
        const gByte = clamp(Math.round(litG * 255 + dither), 0, 255)
        const bByte = clamp(Math.round(litB * 255 + dither), 0, 255)
        if (Math.max(rByte, gByte, bByte) === 0) continue

        data[idx] = rByte
        data[idx + 1] = gByte
        data[idx + 2] = bByte
        data[idx + 3] = 255
      } else {
        // Ceramic light-mode silk: tinted micro-dot alpha over clean porcelain #F2F4F8
        const dotAvg = (surf.dotR + surf.dotG + surf.dotB) / 3
        const rawAlpha = dotAvg * gain
        const alpha = clamp(rawAlpha / (1 + rawAlpha * 0.55), 0, 0.42)
        const aByte = clamp(Math.round(alpha * 255 + dither * 0.6), 0, 255)
        if (aByte < 2) continue

        data[idx] = clamp(Math.round(colR * 255), 0, 255)
        data[idx + 1] = clamp(Math.round(colG * 255), 0, 255)
        data[idx + 2] = clamp(Math.round(colB * 255), 0, 255)
        data[idx + 3] = aByte
      }
    }
  }

  if (signal.cancelled) return false
  if (canvas.width !== pxW || canvas.height !== pxH) {
    canvas.width = pxW
    canvas.height = pxH
  }
  canvas.style.width = `${boxCssW}px`
  canvas.style.height = `${boxCssH}px`
  ctx.putImageData(img, 0, 0)
  return true
}

// Exact gradient noise + 5-octave domain-warped fbm from BootBackdrop.tsx FRAG_WATERCOLOR
function gradHash2(ix: number, iy: number): [number, number] {
  const s1 = Math.sin(ix * 127.1 + iy * 311.7) * 43758.5453123
  const s2 = Math.sin(ix * 269.5 + iy * 183.3) * 43758.5453123
  return [
    -1 + 2 * (s1 - Math.floor(s1)),
    -1 + 2 * (s2 - Math.floor(s2)),
  ]
}

function gnoise(x: number, y: number): number {
  const ix = Math.floor(x)
  const iy = Math.floor(y)
  const fx = x - ix
  const fy = y - iy
  const ux = fx * fx * fx * (fx * (fx * 6 - 15) + 10)
  const uy = fy * fy * fy * (fy * (fy * 6 - 15) + 10)

  const g00 = gradHash2(ix, iy)
  const g10 = gradHash2(ix + 1, iy)
  const g01 = gradHash2(ix, iy + 1)
  const g11 = gradHash2(ix + 1, iy + 1)

  const d00 = g00[0] * fx + g00[1] * fy
  const d10 = g10[0] * (fx - 1) + g10[1] * fy
  const d01 = g01[0] * fx + g01[1] * (fy - 1)
  const d11 = g11[0] * (fx - 1) + g11[1] * (fy - 1)

  const nx0 = d00 + (d10 - d00) * ux
  const nx1 = d01 + (d11 - d01) * ux
  return (nx0 + (nx1 - nx0) * uy) * 0.5 + 0.5
}

function fbmInk(px: number, py: number, octaves = 5): number {
  let v = 0
  let a = 0.5
  let fr = 1.0
  let x = px
  let y = py
  for (let i = 0; i < octaves; i++) {
    v += a * gnoise(x * fr, y * fr)
    const nx = 0.8 * x - 0.6 * y
    const ny = 0.6 * x + 0.8 * y
    x = nx
    y = ny
    fr *= 2.35
    a *= 0.58
  }
  return v / 1.15
}

function sampleInkMist(px: number, py: number, t: number): { wash: number; accentBand: number } {
  const dx = t * 0.04
  const dy = -t * 0.032
  const wx = -t * 0.08
  const wy = t * 0.065

  const qx = fbmInk(px + dx, py + dy, 4)
  const qy = fbmInk(px + dx + 5.2, py + dy + 1.3, 4)

  const rx = fbmInk(px + 2.5 * qx + wx + 1.7, py + 2.5 * qy + wy + 9.2, 4)
  const ry = fbmInk(px + 2.5 * qx - wx * 0.8 + 8.3, py + 2.5 * qy - wy * 0.8 + 2.8, 4)

  const f = fbmInk(px + 2.15 * rx + dx * 0.5, py + 2.15 * ry + dy * 0.5, 5)
  const wash = clamp(f * 1.16 + 0.02, 0, 1)
  // Subtle wispy contour band along mid-density mist filaments
  const rings = Math.sin(wash * 22 + qx * 3.8) * 0.024 * smoothstep(0.18, 0.72, wash) * (1 - smoothstep(0.72, 0.94, wash))
  return { wash: clamp(wash + rings, 0, 1), accentBand: clamp(rx * 0.65 + qy * 0.35, 0, 1) }
}

/**
 * Light-mode companion to bakeSilkSliceAsync: 1:1 BootBackdrop FRAG_WATERCOLOR domain-warped
 * ink mist strictly confined to the bottom-right quarter-circle (0 WebGL, 0 per-frame JS).
 */
async function bakeLightMistSliceAsync(
  canvas: HTMLCanvasElement,
  theme: HostSilkTheme,
  timePhase: number,
  layerScale: number,
  signal: { cancelled: boolean },
  budgetMs = 6.5,
): Promise<boolean> {
  const cssW = Math.max(640, Math.min(window.innerWidth || 1440, 3840))
  const cssH = Math.max(480, Math.min(window.innerHeight || 900, 2160))
  const radX = Math.min(cssW * 0.58, cssH * 0.96)
  const radY = Math.min(cssH * 0.70, cssW * 0.48)

  const boxCssW = Math.ceil(radX * 1.04) + OVERBLEED_PX
  const boxCssH = Math.ceil(radY * 1.04) + OVERBLEED_PX
  // Soft organic mist needs only ~0.42x internal resolution (capped on 4K) — crisp filaments + super fast
  const mistScale = boxCssW * boxCssH > 1_400_000 ? 0.32 : 0.42
  const pxW = Math.max(180, Math.round(boxCssW * mistScale))
  const pxH = Math.max(150, Math.round(boxCssH * mistScale))

  const ctx = canvas.getContext('2d')
  if (!ctx) return false

  const img = ctx.createImageData(pxW, pxH)
  const data = img.data

  const anchorX = boxCssW - OVERBLEED_PX
  const anchorY = boxCssH - OVERBLEED_PX
  const inkGain = (theme.vivid ? 0.90 : 0.74) * layerScale
  // Richer graphite ink contrast matching BootBackdrop light splash, kissed by user's accent hue
  const neutralInk: Rgb3 = [0.13, 0.15, 0.20]
  const softMistInk: Rgb3 = [0.38, 0.42, 0.50]
  const accentWhisper = mixRgb(softMistInk, theme.spec2, theme.vivid ? 0.36 : 0.24)

  let sliceStart = performance.now()
  for (let ry = 0; ry < pxH; ry++) {
    if ((ry & 7) === 0 && ry > 0 && performance.now() - sliceStart >= budgetMs) {
      if (!(await yieldChunkFrame(signal))) return false
      sliceStart = performance.now()
    }
    const localY = (ry / Math.max(pxH - 1, 1)) * boxCssH
    const dyNorm = Math.max(0, (anchorY - localY) / radY)
    const dySq = dyNorm * dyNorm
    const pY = (localY / boxCssH) * 1.75

    for (let rx = 0; rx < pxW; rx++) {
      const localX = (rx / Math.max(pxW - 1, 1)) * boxCssW
      const dxNorm = Math.max(0, (anchorX - localX) / radX)
      const rSq = dxNorm * dxNorm + dySq
      const idx = (ry * pxW + rx) * 4

      if (rSq >= 1.04) continue
      const rNorm = Math.sqrt(rSq)
      const pX = (localX / boxCssW) * 1.95

      const { wash, accentBand } = sampleInkMist(pX, pY, timePhase)
      // Organic cloud-feathered quarter-circle mask with fuller body inside the fan, clean porcelain outside
      const edgeWarp = (wash - 0.5) * 0.22
      const fanMask = 1 - smoothstep(0.24, 0.98, rNorm + edgeWarp)
      if (fanMask <= 0.004) continue

      const density = Math.pow(1 - smoothstep(0.18, 0.82, wash), 1.08)
      const coreBoost = 0.82 + 0.46 * (1 - smoothstep(0.0, 0.68, rNorm))
      const alpha = clamp(density * fanMask * coreBoost * inkGain, 0, 0.68)
      const tooth = (ign(rx, ry) - 0.5) * 0.018
      const aByte = clamp(Math.round((alpha + tooth) * 255), 0, 255)
      if (aByte < 2) continue

      const inkCol = mixRgb(
        mixRgb(softMistInk, neutralInk, smoothstep(0.25, 0.85, density)),
        accentWhisper,
        smoothstep(0.35, 0.88, accentBand) * (1 - rNorm * 0.45),
      )

      data[idx] = clamp(Math.round(inkCol[0] * 255), 0, 255)
      data[idx + 1] = clamp(Math.round(inkCol[1] * 255), 0, 255)
      data[idx + 2] = clamp(Math.round(inkCol[2] * 255), 0, 255)
      data[idx + 3] = aByte
    }
  }

  if (signal.cancelled) return false
  if (canvas.width !== pxW || canvas.height !== pxH) {
    canvas.width = pxW
    canvas.height = pxH
  }
  canvas.style.width = `${boxCssW}px`
  canvas.style.height = `${boxCssH}px`
  ctx.putImageData(img, 0, 0)
  return true
}

/**
 * Full-card light-mode domain-warped ink mist backdrop (1:1 BootBackdrop light theme DNA).
 * Keeps center-left KPI/title sanctuary bright porcelain while sweeping soft mountain mist around edges.
 */
function bakeLightCardSilk(
  canvas: HTMLCanvasElement,
  theme: HostSilkTheme,
  timePhase: number,
  layerScale: number,
  _lightAngleOffset: number,
): void {
  const rect = canvas.parentElement?.getBoundingClientRect()
  const cssW = Math.max(320, Math.min(Math.round(rect?.width || 720), 1200))
  const cssH = Math.max(180, Math.min(Math.round(rect?.height || 260), 600))
  const pxW = Math.max(180, Math.round(cssW * 0.42))
  const pxH = Math.max(96, Math.round(cssH * 0.42))
  if (canvas.width !== pxW || canvas.height !== pxH) {
    canvas.width = pxW
    canvas.height = pxH
  }
  const ctx = canvas.getContext('2d')
  if (!ctx) return

  const img = ctx.createImageData(pxW, pxH)
  const data = img.data
  const asp = cssW / Math.max(cssH, 1)
  const inkGain = (theme.vivid ? 0.46 : 0.36) * layerScale
  const neutralInk: Rgb3 = [0.22, 0.25, 0.31]
  const softMistInk: Rgb3 = [0.46, 0.50, 0.58]
  const accentWhisper = mixRgb(softMistInk, theme.spec2, theme.vivid ? 0.32 : 0.20)

  for (let ry = 0; ry < pxH; ry++) {
    const uvY = ry / Math.max(pxH - 1, 1)
    const pY = (uvY - 0.5) * 1.55

    for (let rx = 0; rx < pxW; rx++) {
      const uvX = rx / Math.max(pxW - 1, 1)
      const pX = (uvX - 0.5) * asp * 1.20
      const idx = (ry * pxW + rx) * 4

      // Keep left-center hero title serene white; mist rolls organically along right, top-right & bottom edges
      const dSanctuary = Math.hypot((uvX - 0.30) * 1.15, (uvY - 0.48) * 1.45)
      const spatialMask = 0.14 + 0.86 * smoothstep(0.22, 0.82, dSanctuary)

      const { wash, accentBand } = sampleInkMist(pX + 2.4, pY + 1.6, timePhase)
      const density = Math.pow(1 - smoothstep(0.14, 0.86, wash), 1.12)
      const alpha = clamp(density * spatialMask * inkGain, 0, 0.38)
      const tooth = (ign(rx, ry) - 0.5) * 0.014
      const aByte = clamp(Math.round((alpha + tooth) * 255), 0, 255)
      if (aByte < 2) continue

      const inkCol = mixRgb(
        mixRgb(softMistInk, neutralInk, smoothstep(0.25, 0.85, density)),
        accentWhisper,
        smoothstep(0.35, 0.88, accentBand) * (0.35 + uvX * 0.65),
      )

      data[idx] = clamp(Math.round(inkCol[0] * 255), 0, 255)
      data[idx + 1] = clamp(Math.round(inkCol[1] * 255), 0, 255)
      data[idx + 2] = clamp(Math.round(inkCol[2] * 255), 0, 255)
      data[idx + 3] = aByte
    }
  }

  ctx.putImageData(img, 0, 0)
}

function readSilkTheme(): HostSilkTheme {
  return readSilkThemeFor()
}

function scheduleIdleWork(fn: () => void, fallbackMs = 450): () => void {
  const w = window as unknown as {
    requestIdleCallback?: (cb: () => void, opts?: { timeout?: number }) => number
    cancelIdleCallback?: (id: number) => void
  }
  if (typeof w.requestIdleCallback === 'function') {
    const id = w.requestIdleCallback(fn, { timeout: 1400 })
    return () => w.cancelIdleCallback?.(id)
  }
  const id = window.setTimeout(fn, fallbackMs)
  return () => window.clearTimeout(id)
}

/**
 * Dual-track zero-lag HomeSilkCorner:
 * - Dark 3D carbon-dot silk & Light watercolor ink mist live in independent DOM tracks.
 * - Track visibility & backdrop base color switch in 0ms purely via CSS `:root[data-theme]`,
 *   so ViewTransition snapshots never capture stale theme backgrounds.
 * - The active track bakes immediately on mount; the inactive track pre-bakes during browser
 *   idle so subsequent dark <-> light toggles do 0px CPU work (instant 60fps transitions).
 */
export function HomeSilkCorner({ paused = false, bootActive = false }: { paused?: boolean; bootActive?: boolean }) {
  const darkARef = useRef<HTMLCanvasElement | null>(null)
  const darkBRef = useRef<HTMLCanvasElement | null>(null)
  const lightARef = useRef<HTMLCanvasElement | null>(null)
  const lightBRef = useRef<HTMLCanvasElement | null>(null)
  const darkKeyRef = useRef('')
  const lightKeyRef = useRef('')
  const bootActiveRef = useRef(bootActive)
  bootActiveRef.current = bootActive
  const syncTriggerRef = useRef<(() => void) | null>(null)
  const [hidden, setHidden] = useState(() => typeof document !== 'undefined' && document.hidden)

  useEffect(() => {
    const onVis = () => setHidden(document.hidden)
    document.addEventListener('visibilitychange', onVis)
    return () => document.removeEventListener('visibilitychange', onVis)
  }, [])

  useEffect(() => {
    const root = document.documentElement
    let debounceTimer: number | null = null
    let bootDelayTimer: number | null = null
    let cancelIdle: (() => void) | null = null
    let activeJob: { cancelled: boolean; key: string } | null = null
    let otherJob: { cancelled: boolean; key: string } | null = null

    const clearBootDelay = () => {
      if (bootDelayTimer !== null) {
        window.clearTimeout(bootDelayTimer)
        bootDelayTimer = null
      }
    }

    const cancelJobs = () => {
      if (activeJob) {
        activeJob.cancelled = true
        activeJob = null
      }
      if (otherJob) {
        otherJob.cancelled = true
        otherJob = null
      }
    }

    const viewportBucket = () => {
      const w = Math.max(640, Math.min(window.innerWidth || 1440, 3840))
      const h = Math.max(480, Math.min(window.innerHeight || 900, 2160))
      return `${w}x${h}`
    }

    const bakeTrackAsync = async (targetDark: boolean, signal: { cancelled: boolean }, budgetMs: number): Promise<boolean> => {
      const t = readSilkThemeFor(targetDark)
      if (!t.enabled) return false
      const fullKey = `${t.key}|${viewportBucket()}`
      if (targetDark) {
        if (darkKeyRef.current === fullKey) return true
        const a = darkARef.current
        const b = darkBRef.current
        if (!a || !b) return false
        const okA = await bakeSilkSliceAsync(a, t, 4.2, 0.94, 0.0, signal, budgetMs)
        if (!okA || signal.cancelled) return false
        const okB = await bakeSilkSliceAsync(b, t, 7.1, 0.72, 0.42, signal, budgetMs)
        if (!okB || signal.cancelled) return false
        darkKeyRef.current = fullKey
        return true
      } else {
        if (lightKeyRef.current === fullKey) return true
        const a = lightARef.current
        const b = lightBRef.current
        if (!a || !b) return false
        const okA = await bakeLightMistSliceAsync(a, t, 2.0, 0.96, signal, budgetMs)
        if (!okA || signal.cancelled) return false
        const okB = await bakeLightMistSliceAsync(b, t, 5.6, 0.76, signal, budgetMs)
        if (!okB || signal.cancelled) return false
        lightKeyRef.current = fullKey
        return true
      }
    }

    const schedulePrebakeOther = (otherDark: boolean) => {
      // Never pre-bake the inactive theme while the boot splash is animating.
      if (bootActiveRef.current) return
      if (cancelIdle) {
        cancelIdle()
        cancelIdle = null
      }
      if (otherJob) {
        otherJob.cancelled = true
        otherJob = null
      }
      cancelIdle = scheduleIdleWork(() => {
        cancelIdle = null
        if (bootActiveRef.current || root.dataset.themeSwitching === '1') return
        const otherTheme = readSilkThemeFor(otherDark)
        const otherKey = `${otherTheme.key}|${viewportBucket()}`
        if (otherJob && !otherJob.cancelled && otherJob.key === otherKey) return
        const job = { cancelled: false, key: otherKey }
        otherJob = job
        void bakeTrackAsync(otherDark, job, 5.0).finally(() => {
          if (otherJob === job) otherJob = null
        })
      }, 650)
    }

    const sync = (allowImmediateBake: boolean) => {
      clearBootDelay()
      const cur = readSilkTheme()
      if (!cur.enabled) return
      const fullKey = `${cur.key}|${viewportBucket()}`
      const activeCached = cur.isDark ? darkKeyRef.current === fullKey : lightKeyRef.current === fullKey

      // Fast path: already pre-baked for current theme -> 0ms CPU work!
      if (activeCached) {
        schedulePrebakeOther(!cur.isDark)
        return
      }

      // Already slicing the exact same theme+viewport; don't restart it.
      if (activeJob && !activeJob.cancelled && activeJob.key === fullKey) {
        return
      }

      // Never block an active ViewTransition clip-path animation; defer until finished.
      if (!allowImmediateBake || root.dataset.themeSwitching === '1') {
        if (debounceTimer !== null) window.clearTimeout(debounceTimer)
        debounceTimer = window.setTimeout(() => {
          debounceTimer = null
          sync(true)
        }, 440)
        return
      }

      cancelJobs()
      const job = { cancelled: false, key: fullKey }
      activeJob = job
      const budget = bootActiveRef.current ? 4.5 : 7.5
      void bakeTrackAsync(cur.isDark, job, budget).then((ok) => {
        if (activeJob === job) activeJob = null
        if (ok && !job.cancelled) {
          schedulePrebakeOther(!cur.isDark)
        }
      })
    }

    syncTriggerRef.current = () => sync(true)

    // Cold boot: yield the first 340ms to WebGL shader setup, then quietly slice-bake during
    // the wordmark unfold window (340-1050ms) before the 1080ms backdrop reveal bursts in.
    if (bootActiveRef.current) {
      bootDelayTimer = window.setTimeout(() => {
        bootDelayTimer = null
        sync(true)
      }, 340)
    } else {
      sync(true)
    }

    const mo = new MutationObserver((records) => {
      const onlyThemeOrSwitch = records.every(
        (r) => r.attributeName === 'data-theme' || r.attributeName === 'data-theme-switching',
      )
      if (root.dataset.themeSwitching === '1') {
        // Wait until themeSwitching clears; active track is already pre-baked and swapped by CSS in 0ms
        return
      }
      if (onlyThemeOrSwitch) {
        // Check cache immediately without debounce (0ms no-op when pre-baked)
        sync(true)
        return
      }
      // Accent/glow/style mutation: debounce rebake
      if (debounceTimer !== null) window.clearTimeout(debounceTimer)
      debounceTimer = window.setTimeout(() => {
        debounceTimer = null
        sync(true)
      }, 100)
    })
    mo.observe(root, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-theme-switching', 'data-glow', 'data-accent', 'style'],
    })

    const onResize = () => {
      if (debounceTimer !== null) window.clearTimeout(debounceTimer)
      debounceTimer = window.setTimeout(() => {
        debounceTimer = null
        sync(true)
      }, 140)
    }
    window.addEventListener('resize', onResize, { passive: true })

    return () => {
      syncTriggerRef.current = null
      cancelJobs()
      if (bootDelayTimer !== null) window.clearTimeout(bootDelayTimer)
      if (debounceTimer !== null) window.clearTimeout(debounceTimer)
      if (cancelIdle) cancelIdle()
      mo.disconnect()
      window.removeEventListener('resize', onResize)
    }
  }, [])

  useEffect(() => {
    if (!bootActive) {
      // Splash is exiting or finished: ensure active track is baked and schedule opposite-theme prebake.
      syncTriggerRef.current?.()
    }
  }, [bootActive])

  return (
    <div
      className={`fl-home-prism-bg${paused || hidden ? ' is-paused' : ''}`}
      aria-hidden="true"
    >
      <div className="fl-home-silk-track is-dark-track">
        <canvas ref={darkARef} className="fl-home-silk-layer is-a" />
        <canvas ref={darkBRef} className="fl-home-silk-layer is-b" />
        <div className="fl-home-prism-horizon" />
      </div>
      <div className="fl-home-silk-track is-light-track">
        <canvas ref={lightARef} className="fl-home-silk-layer is-a" />
        <canvas ref={lightBRef} className="fl-home-silk-layer is-b" />
        <div className="fl-home-prism-horizon" />
      </div>
    </div>
  )
}

interface LightCardCacheEntry {
  key: string
  pxW: number
  pxH: number
  a: HTMLCanvasElement
  b: HTMLCanvasElement
}

let lightCardCache: LightCardCacheEntry | null = null

function blitCanvas(src: HTMLCanvasElement, dst: HTMLCanvasElement): void {
  if (dst.width !== src.width || dst.height !== src.height) {
    dst.width = src.width
    dst.height = src.height
  }
  const ctx = dst.getContext('2d')
  if (!ctx) return
  ctx.clearRect(0, 0, dst.width, dst.height)
  ctx.drawImage(src, 0, 0)
}

export function LightSilkCardBackdrop({ paused = false, className = '' }: { paused?: boolean; className?: string }) {
  const layerARef = useRef<HTMLCanvasElement | null>(null)
  const layerBRef = useRef<HTMLCanvasElement | null>(null)
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const [hidden, setHidden] = useState(() => typeof document !== 'undefined' && document.hidden)

  useEffect(() => {
    const onVis = () => setHidden(document.hidden)
    document.addEventListener('visibilitychange', onVis)
    return () => document.removeEventListener('visibilitychange', onVis)
  }, [])

  useEffect(() => {
    const root = document.documentElement
    let debounceTimer: number | null = null

    const rebake = (allowCompute: boolean) => {
      const a = layerARef.current
      const b = layerBRef.current
      if (!a || !b) return
      const t = readSilkThemeFor(false)
      if (!t.enabled) return
      const rect = wrapRef.current?.getBoundingClientRect()
      const cssW = Math.max(320, Math.min(Math.round(rect?.width || 720), 1200))
      const cssH = Math.max(180, Math.min(Math.round(rect?.height || 260), 600))
      const pxW = Math.max(180, Math.round(cssW * 0.42))
      const pxH = Math.max(96, Math.round(cssH * 0.42))
      const key = `${t.key}|${pxW}x${pxH}`

      if (lightCardCache && lightCardCache.key === key) {
        blitCanvas(lightCardCache.a, a)
        blitCanvas(lightCardCache.b, b)
        return
      }

      if (!allowCompute || root.dataset.themeSwitching === '1') {
        if (debounceTimer !== null) window.clearTimeout(debounceTimer)
        debounceTimer = window.setTimeout(() => {
          debounceTimer = null
          rebake(true)
        }, 430)
        return
      }

      const offA = document.createElement('canvas')
      const offB = document.createElement('canvas')
      offA.width = pxW
      offA.height = pxH
      offB.width = pxW
      offB.height = pxH
      // Bake into offscreen buffers sized identically to target container
      const stubHost = wrapRef.current
      if (stubHost) {
        bakeLightCardSilk(a, t, 3.6, 0.96, 0.0)
        bakeLightCardSilk(b, t, 6.5, 0.74, 0.48)
        blitCanvas(a, offA)
        blitCanvas(b, offB)
        lightCardCache = { key, pxW, pxH, a: offA, b: offB }
      }
    }

    const schedule = () => {
      if (root.dataset.themeSwitching === '1') return
      if (debounceTimer !== null) window.clearTimeout(debounceTimer)
      debounceTimer = window.setTimeout(() => {
        debounceTimer = null
        rebake(true)
      }, 100)
    }

    rebake(root.dataset.themeSwitching !== '1')

    const mo = new MutationObserver((records) => {
      if (root.dataset.themeSwitching === '1') return
      const clearedSwitch = records.some((r) => r.attributeName === 'data-theme-switching')
      if (clearedSwitch) {
        if (debounceTimer !== null) {
          window.clearTimeout(debounceTimer)
          debounceTimer = null
        }
        rebake(true)
        return
      }
      schedule()
    })
    mo.observe(root, {
      attributes: true,
      attributeFilter: ['data-theme-switching', 'data-glow', 'data-accent', 'style'],
    })
    const ro = new ResizeObserver(schedule)
    if (wrapRef.current) ro.observe(wrapRef.current)
    return () => {
      if (debounceTimer !== null) window.clearTimeout(debounceTimer)
      mo.disconnect()
      ro.disconnect()
    }
  }, [])

  return (
    <div
      ref={wrapRef}
      className={`fl-light-card-silk${paused || hidden ? ' is-paused' : ''}${className ? ` ${className}` : ''}`}
      aria-hidden="true"
    >
      <canvas ref={layerARef} className="fl-light-card-silk-layer is-a" />
      <canvas ref={layerBRef} className="fl-light-card-silk-layer is-b" />
      <div className="fl-light-card-silk-glow" />
    </div>
  )
}
