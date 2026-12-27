import { useCallback, useEffect, useRef, useState } from 'react'
import { DarkSilkBackdrop } from './DarkSilkBackdrop'

interface BootBackdropProps {
  tone: 'dark' | 'light'
  reducedMotion?: boolean
  paused?: boolean
  centerDim?: number
  revealMs?: number
  revealDelayMs?: number
  className?: string
}

const VERT_SRC = `
attribute vec2 aPos;
varying vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`

// Dark theme: Formloom Graphite / Silver / Active Accent stipple gradient in OKLab
const FRAG_STIPPLE = `
precision highp float;
varying vec2 vUv;
uniform float uTime;
uniform float uReveal;
uniform float uCenterDim;
uniform vec2 uRes;
uniform vec3 uAccent;
uniform vec3 uTrail[24];

vec3 srgbToLinear(vec3 c) { return pow(max(c, 0.0), vec3(2.2)); }
vec3 linearToSrgb(vec3 c) { return pow(max(c, 0.0), vec3(1.0 / 2.2)); }

vec3 rgbToOklab(vec3 c) {
  c = srgbToLinear(c);
  float l = 0.4122214708 * c.r + 0.5363325363 * c.g + 0.0514459929 * c.b;
  float m = 0.2119034982 * c.r + 0.6806995451 * c.g + 0.1073969566 * c.b;
  float s = 0.0883024619 * c.r + 0.2817188376 * c.g + 0.6299787005 * c.b;
  float l_ = pow(max(l, 1e-6), 1.0 / 3.0);
  float m_ = pow(max(m, 1e-6), 1.0 / 3.0);
  float s_ = pow(max(s, 1e-6), 1.0 / 3.0);
  return vec3(
    0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_,
    1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_,
    0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_
  );
}

vec3 oklabToRgb(vec3 lab) {
  float l_ = lab.x + 0.3963377774 * lab.y + 0.2158037573 * lab.z;
  float m_ = lab.x - 0.1055613458 * lab.y - 0.0638541728 * lab.z;
  float s_ = lab.x - 0.0894841775 * lab.y - 1.2914855480 * lab.z;
  float l = l_ * l_ * l_;
  float m = m_ * m_ * m_;
  float s = s_ * s_ * s_;
  return linearToSrgb(clamp(vec3(
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s
  ), 0.0, 1.0));
}

float ign(vec2 p) {
  return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
}

float stipple(vec2 px) {
  return fract(ign(px) * 0.68 + ign(px + vec2(5.0, 11.0)) * 0.32);
}

void main() {
  vec2 uv = vUv;
  float aspect = uRes.x / max(1.0, uRes.y);
  float t = uTime * 0.24;

  float stir = 0.0;
  vec2 stirDir = vec2(0.0);
  for (int i = 0; i < 24; i++) {
    vec3 pt = uTrail[i];
    if (pt.z > 0.001) {
      vec2 d = (uv - pt.xy) * vec2(aspect, 1.0);
      float w = pt.z * exp(-dot(d, d) * 26.0);
      stir += w;
      stirDir += d * w;
    }
  }

  vec2 p = (uv - 0.5) * vec2(aspect, 1.0) * 1.45 - stirDir * 0.35;
  float localT = t + min(stir, 1.6) * 0.55;
  vec2 acc = p;
  mat2 rot = mat2(0.8, -0.6, 0.6, 0.8);
  float amp = 0.28;
  for (int i = 0; i < 10; i++) {
    float fi = float(i);
    acc = rot * acc;
    acc.x += amp * sin(acc.y * (1.5 + fi * 0.14) + localT * (0.65 + fi * 0.07) + fi * 1.1);
    acc.y += amp * cos(acc.x * (1.4 + fi * 0.12) - localT * (0.55 + fi * 0.06) + fi * 0.7);
    amp *= 0.82;
  }
  vec2 f = clamp(uv + (acc - p) * 0.24, -0.2, 1.2);

  // Formloom Graphite / Silver / Active Accent palette (aligned with HomeSilkCorner #09090D base)
  vec3 cTL = rgbToOklab(vec3(0.165, 0.195, 0.275));
  vec3 cTR = rgbToOklab(vec3(0.66, 0.72, 0.82));
  vec3 cBR = rgbToOklab(uAccent);
  vec3 cBG = rgbToOklab(vec3(0.0353, 0.0353, 0.0510));

  vec3 labCol = mix(
    mix(cBG, cBR, smoothstep(0.18, 0.88, f.x)),
    mix(cTL, cTR, smoothstep(0.05, 0.95, f.x)),
    smoothstep(0.04, 0.94, f.y)
  );

  // Fast ease-out black-to-color emergence reveal (edge0 < edge1 strictly for GLSL ES 1.0)
  float revLin = clamp(uReveal, 0.0, 1.0);
  float rev = 1.0 - pow(1.0 - revLin, 2.35);
  float front = (1.0 - f.x) * 0.52 + (1.0 - f.y) * 0.48;
  float sweep = mix(0.08, 1.48, rev);
  float revGate = smoothstep(0.0, 0.08, revLin);
  labCol = mix(cBG, labCol, (1.0 - smoothstep(sweep - 0.44, sweep, front)) * revGate);

  vec3 rgb = oklabToRgb(labCol);
  float centerDim = smoothstep(0.52, 0.05, length((uv - 0.5) * vec2(1.1, 1.5)));
  rgb *= (1.0 - centerDim * uCenterDim);

  float n = stipple(gl_FragCoord.xy);
  vec3 q = floor(rgb * 3.0 + n) / 3.0;
  gl_FragColor = vec4(mix(rgb, q, 0.58), 1.0);
}
`

// Light theme: v1 silky watercolor ink wash (ambient only, no cursor interaction)
const FRAG_WATERCOLOR = `
precision highp float;
varying vec2 vUv;
uniform float uTime;
uniform float uReveal;
uniform vec2 uRes;

vec2 hash2(vec2 p) {
  p = vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)));
  return -1.0 + 2.0 * fract(sin(p) * 43758.5453123);
}

float gnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  return mix(
    mix(dot(hash2(i), f), dot(hash2(i + vec2(1.0, 0.0)), f - vec2(1.0, 0.0)), u.x),
    mix(dot(hash2(i + vec2(0.0, 1.0)), f - vec2(0.0, 1.0)), dot(hash2(i + vec2(1.0, 1.0)), f - vec2(1.0, 1.0)), u.x),
    u.y
  ) * 0.5 + 0.5;
}

float fbm4(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  float fr = 1.0;
  mat2 rot = mat2(0.8, -0.6, 0.6, 0.8);
  for (int i = 0; i < 4; i++) {
    v += a * gnoise(p * fr);
    p = rot * p;
    fr *= 2.4;
    a *= 0.60;
  }
  return v / 1.09;
}

float fbm5(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  float fr = 1.0;
  mat2 rot = mat2(0.8, -0.6, 0.6, 0.8);
  for (int i = 0; i < 5; i++) {
    v += a * gnoise(p * fr);
    p = rot * p;
    fr *= 2.4;
    a *= 0.60;
  }
  return v / 1.16;
}

void main() {
  vec2 uv = vUv;
  float aspect = uRes.x / max(1.0, uRes.y);
  float t = uTime * 0.60;

  vec2 p = (uv - 0.5) * vec2(aspect, 1.0) * 1.65;
  vec2 drift = vec2(t * 0.04, -t * 0.032);
  vec2 warpShift = vec2(-t * 0.08, t * 0.065);

  vec2 q = vec2(fbm4(p + drift), fbm4(p + drift + vec2(5.2, 1.3)));
  vec2 r = vec2(
    fbm4(p + 2.6 * q + warpShift + vec2(1.7, 9.2)),
    fbm4(p + 2.6 * q - warpShift * 0.8 + vec2(8.3, 2.8))
  );
  float f = fbm5(p + 2.2 * r + drift * 0.5);

  float wash = clamp(f * 1.18 + 0.03, 0.0, 1.0);
  float rings = sin(wash * 26.0 + q.x * 4.0) * 0.022
    * smoothstep(0.15, 0.75, wash)
    * (1.0 - smoothstep(0.75, 0.96, wash));
  float centerClear = smoothstep(0.82, 0.12, length((uv - vec2(0.5, 0.52)) * vec2(1.05, 1.25)));
  wash = clamp(wash + rings + centerClear * 0.32, 0.0, 1.0);

  vec3 col = mix(vec3(0.08, 0.08, 0.09), vec3(0.78, 0.79, 0.81), smoothstep(0.18, 0.68, wash));
  col = mix(col, vec3(0.961, 0.965, 0.973), smoothstep(0.56, 0.88, wash));

  // Soft ink-bloom emergence synced with wordmark unfold completion (matches HomeSilkCorner #F5F6F8 base)
  float revLin = clamp(uReveal, 0.0, 1.0);
  float rev = 1.0 - pow(1.0 - revLin, 2.2);
  vec3 paper = vec3(0.961, 0.965, 0.973);
  col = mix(paper, col, rev);

  float tooth = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5;
  gl_FragColor = vec4(clamp(col + tooth * 0.012 * rev, 0.0, 1.0), 1.0);
}
`

function readCssAccentRgb(): [number, number, number] {
  const fallback: [number, number, number] = [0.865, 0.135, 0.175]
  if (typeof document === 'undefined') return fallback
  const raw = getComputedStyle(document.documentElement).getPropertyValue('--nothing-red').trim()
  if (!raw) return fallback
  if (raw.startsWith('#')) {
    const hex = raw.slice(1)
    const full = hex.length === 3 ? hex.split('').map((c) => c + c).join('') : hex
    if (/^[0-9a-fA-F]{6}$/.test(full)) {
      return [
        parseInt(full.slice(0, 2), 16) / 255,
        parseInt(full.slice(2, 4), 16) / 255,
        parseInt(full.slice(4, 6), 16) / 255,
      ]
    }
  }
  const m = raw.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i)
  if (m) {
    return [
      Math.max(0, Math.min(1, Number(m[1]) / 255)),
      Math.max(0, Math.min(1, Number(m[2]) / 255)),
      Math.max(0, Math.min(1, Number(m[3]) / 255)),
    ]
  }
  return fallback
}

function compileProgram(gl: WebGLRenderingContext, fragSrc: string) {
  const vs = gl.createShader(gl.VERTEX_SHADER)
  const fs = gl.createShader(gl.FRAGMENT_SHADER)
  if (!vs || !fs) return null
  gl.shaderSource(vs, VERT_SRC)
  gl.compileShader(vs)
  if (!gl.getShaderParameter(vs, gl.COMPILE_STATUS)) {
    gl.deleteShader(vs)
    gl.deleteShader(fs)
    return null
  }
  gl.shaderSource(fs, fragSrc)
  gl.compileShader(fs)
  if (!gl.getShaderParameter(fs, gl.COMPILE_STATUS)) {
    gl.deleteShader(vs)
    gl.deleteShader(fs)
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

export function BootBackdrop({
  tone,
  reducedMotion = false,
  paused = false,
  centerDim = 0.28,
  revealMs = 760,
  revealDelayMs = 1080,
  className = '',
}: BootBackdropProps) {
  const [darkFallbackWebgl1, setDarkFallbackWebgl1] = useState(false)
  const useDarkSilk = tone === 'dark' && !darkFallbackWebgl1
  const handleDarkSilkUnavailable = useCallback(() => setDarkFallbackWebgl1(true), [])

  const canvasRef = useRef<HTMLCanvasElement>(null)
  const optsRef = useRef({ reducedMotion, paused, centerDim, revealMs, revealDelayMs })
  optsRef.current = { reducedMotion, paused, centerDim, revealMs, revealDelayMs }
  const syncScheduleRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    if (useDarkSilk) return
    const canvas = canvasRef.current
    if (!canvas) return
    const gl = canvas.getContext('webgl', {
      antialias: false,
      alpha: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
      powerPreference: 'default',
    })
    if (!gl) return

    const isLight = tone === 'light'
    const prog = compileProgram(gl, isLight ? FRAG_WATERCOLOR : FRAG_STIPPLE)
    if (!prog) return

    const buf = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, buf)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW)

    const aPos = gl.getAttribLocation(prog, 'aPos')
    const uTime = gl.getUniformLocation(prog, 'uTime')
    const uRes = gl.getUniformLocation(prog, 'uRes')
    const uReveal = gl.getUniformLocation(prog, 'uReveal')
    const uCenterDim = isLight ? null : gl.getUniformLocation(prog, 'uCenterDim')
    const uAccent = isLight ? null : gl.getUniformLocation(prog, 'uAccent')
    const uTrail = isLight ? null : gl.getUniformLocation(prog, 'uTrail[0]')
    let accentRgb = isLight ? ([0, 0, 0] as [number, number, number]) : readCssAccentRgb()

    const MAX_TRAIL = 24
    const trail: Array<{ x: number; y: number; t: number }> = []
    const trailArr = new Float32Array(MAX_TRAIL * 3)

    const startMs = performance.now()
    let raf = 0
    let drawReady = false
    let dprMedia: MediaQueryList | null = null

    const resize = () => {
      const parent = canvas.parentElement
      const w = parent ? parent.clientWidth : window.innerWidth
      const h = parent ? parent.clientHeight : window.innerHeight
      // Soft watercolor ink mist upscales smoothly via GPU bilinear filtering at 0.72x, cutting fragment load ~3x.
      const dpr = isLight ? Math.min(window.devicePixelRatio || 1, 0.72) : 1
      canvas.width = Math.max(1, Math.round(w * dpr))
      canvas.height = Math.max(1, Math.round(h * dpr))
      gl.viewport(0, 0, canvas.width, canvas.height)
      if (drawReady && (optsRef.current.reducedMotion || optsRef.current.paused)) {
        draw(performance.now(), true)
      }
    }
    resize()

    const onDprChange = () => {
      watchDpr()
      resize()
    }
    const watchDpr = () => {
      if (!isLight) return
      dprMedia?.removeEventListener('change', onDprChange)
      dprMedia = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`)
      dprMedia.addEventListener('change', onDprChange, { once: true })
    }
    if (isLight) watchDpr()

    const ro = new ResizeObserver(resize)
    if (canvas.parentElement) ro.observe(canvas.parentElement)

    const onMove = (e: PointerEvent) => {
      if (isLight || optsRef.current.reducedMotion || optsRef.current.paused) return
      const rect = canvas.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) return
      const nx = (e.clientX - rect.left) / rect.width
      const ny = 1 - (e.clientY - rect.top) / rect.height
      if (nx < 0 || nx > 1 || ny < 0 || ny > 1) return
      const now = performance.now() * 0.001
      const last = trail[trail.length - 1]
      if (!last || Math.hypot(nx - last.x, ny - last.y) >= 0.014) {
        trail.push({ x: nx, y: ny, t: now })
        while (trail.length > MAX_TRAIL) trail.shift()
      }
    }
    if (!isLight) {
      window.addEventListener('pointermove', onMove, { passive: true })
    }

    const stopLoop = () => {
      if (raf) {
        cancelAnimationFrame(raf)
        raf = 0
      }
    }

    const draw = (now: number, singleFrame = false) => {
      if (!singleFrame) raf = 0
      if (gl.isContextLost()) return
      const opts = optsRef.current
      if (opts.paused && !singleFrame) {
        return
      }
      const nowSec = now * 0.001
      gl.useProgram(prog)
      gl.bindBuffer(gl.ARRAY_BUFFER, buf)
      gl.enableVertexAttribArray(aPos)
      gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0)
      gl.uniform1f(uTime, opts.reducedMotion ? 2.4 : nowSec)
      gl.uniform2f(uRes, canvas.width, canvas.height)

      if (uReveal) {
        const rev =
          opts.reducedMotion || opts.revealMs <= 0
            ? 1
            : Math.max(0, Math.min(1, (now - startMs - opts.revealDelayMs) / opts.revealMs))
        gl.uniform1f(uReveal, rev)
      }

      if (!isLight) {
        for (let i = 0; i < MAX_TRAIL; i++) {
          const pt = trail[i]
          if (pt && !opts.reducedMotion) {
            const k = Math.max(0, 1 - (nowSec - pt.t) / 0.85)
            trailArr[i * 3] = pt.x
            trailArr[i * 3 + 1] = pt.y
            trailArr[i * 3 + 2] = k * k
          } else {
            trailArr[i * 3 + 2] = 0
          }
        }
        if (uCenterDim) gl.uniform1f(uCenterDim, opts.centerDim)
        if (uAccent) gl.uniform3f(uAccent, accentRgb[0], accentRgb[1], accentRgb[2])
        if (uTrail) gl.uniform3fv(uTrail, trailArr)
      }

      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
      if (!singleFrame && !opts.reducedMotion && !opts.paused) {
        raf = requestAnimationFrame(draw)
      }
    }

    const syncSchedule = () => {
      if (gl.isContextLost()) return
      const opts = optsRef.current
      if (opts.paused) {
        stopLoop()
        return
      }
      if (opts.reducedMotion) {
        stopLoop()
        trail.length = 0
        draw(performance.now(), true)
        return
      }
      if (!raf) {
        raf = requestAnimationFrame(draw)
      }
    }
    syncScheduleRef.current = syncSchedule
    drawReady = true

    const accentObserver = !isLight
      ? new MutationObserver(() => {
          accentRgb = readCssAccentRgb()
          if (drawReady && (optsRef.current.reducedMotion || optsRef.current.paused)) {
            draw(performance.now(), true)
          }
        })
      : null
    if (accentObserver) {
      accentObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['data-accent', 'data-theme', 'style'],
      })
    }

    // Draw the very first frame synchronously; schedule rAF only when active & not reduced-motion.
    draw(startMs, optsRef.current.paused || optsRef.current.reducedMotion)

    return () => {
      syncScheduleRef.current = null
      stopLoop()
      accentObserver?.disconnect()
      dprMedia?.removeEventListener('change', onDprChange)
      dprMedia = null
      ro.disconnect()
      if (!isLight) {
        window.removeEventListener('pointermove', onMove)
      }
      if (!gl.isContextLost()) {
        gl.deleteBuffer(buf)
        gl.deleteProgram(prog)
        gl.getExtension('WEBGL_lose_context')?.loseContext()
      }
    }
  }, [tone, useDarkSilk])

  useEffect(() => {
    if (!useDarkSilk) syncScheduleRef.current?.()
  }, [useDarkSilk, reducedMotion, paused, centerDim, revealMs, revealDelayMs])

  if (useDarkSilk) {
    return (
      <DarkSilkBackdrop
        key="dark-silk"
        variant="stage"
        reducedMotion={reducedMotion}
        paused={paused}
        centerDim={centerDim}
        revealMs={revealMs}
        revealDelayMs={revealDelayMs}
        openingPulse
        className={'fl-boot-backdrop is-dark' + (className ? ' ' + className : '')}
        onUnavailable={handleDarkSilkUnavailable}
      />
    )
  }

  return (
    <canvas
      key={tone + (darkFallbackWebgl1 ? '-fb1' : '')}
      ref={canvasRef}
      aria-hidden="true"
      className={'fl-boot-backdrop ' + (tone === 'light' ? 'is-light' : 'is-dark') + (className ? ' ' + className : '')}
    />
  )
}
