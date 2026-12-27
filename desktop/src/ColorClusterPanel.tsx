import { useEffect, useMemo, useState } from 'react'
import { Range, SliderReset } from './controls'
import type { Layer, Path } from './editorModel'

function walkLayers(nodes: Layer[], fn: (node: Layer, path: Path) => void, prefix: Path = []) {
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i]
    if (node.hidden || node.locked) continue
    const path = [...prefix, i]
    fn(node, path)
    if (node.type === 'group' && Array.isArray(node.children)) {
      walkLayers(node.children as Layer[], fn, path)
    }
  }
}

type RGB = [number, number, number]

export type ColorCluster = {
  id: number
  rgb: RGB
  hex: string
  paths: Path[]
}

function rgbToHex([r, g, b]: RGB): string {
  return (
    '#' +
    [r, g, b]
      .map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0'))
      .join('')
  )
}

export function rgbToHsl([r0, g0, b0]: RGB): [number, number, number] {
  const r = r0 / 255, g = g0 / 255, b = b0 / 255
  const max = Math.max(r, g, b), min = Math.min(r, g, b)
  const l = (max + min) / 2
  let h = 0, s = 0
  if (max !== min) {
    const d = max - min
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6
    else if (max === g) h = ((b - r) / d + 2) / 6
    else h = ((r - g) / d + 4) / 6
  }
  return [h * 360, s * 100, l * 100]
}

export function hslToRgb([h0, s0, l0]: [number, number, number]): RGB {
  const h = (((h0 % 360) + 360) % 360) / 360
  const s = Math.max(0, Math.min(100, s0)) / 100
  const l = Math.max(0, Math.min(100, l0)) / 100
  if (s === 0) {
    const v = Math.round(l * 255)
    return [v, v, v]
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s
  const p = 2 * l - q
  const hue2rgb = (t0: number) => {
    let t = t0
    if (t < 0) t += 1
    if (t > 1) t -= 1
    if (t < 1 / 6) return p + (q - p) * 6 * t
    if (t < 1 / 2) return q
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6
    return p
  }
  return [
    Math.round(hue2rgb(h + 1 / 3) * 255),
    Math.round(hue2rgb(h) * 255),
    Math.round(hue2rgb(h - 1 / 3) * 255),
  ]
}

export function shiftRgbHsl(rgb: RGB, dH: number, dS: number, dL: number): RGB {
  const [h, s, l] = rgbToHsl(rgb)
  return hslToRgb([h + dH, s + dS, l + dL])
}

function buildClusters(
  layers: Layer[],
  scopePaths: Path[],
  threshold = 42,
  maxClusters = 8,
): ColorCluster[] {
  const scopeSet = scopePaths.length ? new Set(scopePaths.map((p) => p.join('.'))) : null
  const buckets: { sum: [number, number, number]; paths: Path[] }[] = []

  walkLayers(layers, (node: Layer, path: Path) => {
    if (node.type === 'group' || node.is_mask || node.hidden || node.locked || node.alpha === 0) return
    if (scopeSet) {
      let covered = false
      for (let len = 1; len <= path.length; len++) {
        if (scopeSet.has(path.slice(0, len).join('.'))) {
          covered = true
          break
        }
      }
      if (!covered) return
    }
    const c = node.color as RGB | undefined
    if (!c || c.length < 3) return
    let bestIdx = -1
    let bestDist = threshold
    for (let i = 0; i < buckets.length; i++) {
      const b = buckets[i]
      const n = b.paths.length
      const dr = c[0] - b.sum[0] / n
      const dg = c[1] - b.sum[1] / n
      const db = c[2] - b.sum[2] / n
      const d = Math.hypot(dr, dg, db)
      if (d < bestDist) {
        bestDist = d
        bestIdx = i
      }
    }
    if (bestIdx >= 0) {
      const b = buckets[bestIdx]
      b.sum[0] += c[0]
      b.sum[1] += c[1]
      b.sum[2] += c[2]
      b.paths.push(path)
    } else {
      buckets.push({ sum: [c[0], c[1], c[2]], paths: [path] })
    }
  })

  return buckets
    .sort((a, b) => b.paths.length - a.paths.length)
    .slice(0, maxClusters)
    .map((b, idx) => {
      const n = b.paths.length
      const rgb: RGB = [
        Math.round(b.sum[0] / n),
        Math.round(b.sum[1] / n),
        Math.round(b.sum[2] / n),
      ]
      return { id: idx, rgb, hex: rgbToHex(rgb), paths: b.paths }
    })
}

export function ColorClusterPanel({
  layers,
  selectedPaths,
  disabled,
  onSelectCluster,
  onApplyShift,
  embedded = false,
  active = true,
}: {
  layers: Layer[]
  selectedPaths: Path[]
  disabled: boolean
  onSelectCluster: (paths: Path[]) => void
  onApplyShift: (paths: Path[], dH: number, dS: number, dL: number) => void
  embedded?: boolean
  active?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [activeId, setActiveId] = useState<number>(0)
  const [dH, setDH] = useState(0)
  const [dS, setDS] = useState(0)
  const [dL, setDL] = useState(0)

  const scopeKey = useMemo(
    () => selectedPaths.map((p) => p.join('.')).join('|'),
    [selectedPaths],
  )
  useEffect(() => {
    setActiveId(0)
    setDH(0)
    setDS(0)
    setDL(0)
  }, [scopeKey])

  const isExpanded = embedded ? active : open
  const clusters = useMemo(
    () => (isExpanded ? buildClusters(layers, selectedPaths) : []),
    [isExpanded, layers, selectedPaths],
  )
  const current = clusters.find((c) => c.id === activeId) ?? clusters[0]
  const previewHex = current ? rgbToHex(shiftRgbHsl(current.rgb, dH, dS, dL)) : '#000000'
  const dirty = dH !== 0 || dS !== 0 || dL !== 0

  const body = isExpanded ? (
    <div className={embedded ? 'ed-cluster-body ed-cluster-embedded' : 'ed-cluster-body'}>
      {embedded && (
        <span className="section-meta">
          作用域：{selectedPaths.length ? `当前选区（${selectedPaths.length} 项）` : '整图可见图层'}
        </span>
      )}
      {!clusters.length ? (
        <span className="section-meta">无可调色的可见图层</span>
      ) : (
        <>
          <div className="ed-cluster-swatches" role="listbox" aria-label="主色聚类">
            {clusters.map((c) => (
              <button
                key={c.id}
                type="button"
                role="option"
                aria-selected={current?.id === c.id}
                className={'ed-cluster-chip' + (current?.id === c.id ? ' active' : '')}
                onClick={() => {
                  setActiveId(c.id)
                  setDH(0); setDS(0); setDL(0)
                }}
                data-tooltip={`${c.hex.toUpperCase()} · ${c.paths.length} 层`}
              >
                <span className="ed-cluster-dot" style={{ background: c.hex }} />
                <span className="dot-num">{c.paths.length}</span>
              </button>
            ))}
          </div>
          {current && (
            <div className="ed-cluster-controls">
              <div className="ed-cluster-preview-row">
                <span className="ed-cluster-pair">
                  <span className="ed-cluster-dot" style={{ background: current.hex }} />
                  <span>→</span>
                  <span className="ed-cluster-dot" style={{ background: previewHex }} />
                  <small className="section-meta">{current.paths.length} 层</small>
                </span>
                <button
                  type="button"
                  className="btn-secondary btn-compact"
                  disabled={disabled}
                  onClick={() => onSelectCluster(current.paths)}
                >
                  选中该色组
                </button>
              </div>
              <label className="ed-cluster-slider">
                <span>色相</span>
                <Range min="-30" max="30" value={dH} disabled={disabled} onChange={(e) => setDH(+e.target.value)} />
                <kbd className="dot-num">{dH > 0 ? `+${dH}°` : `${dH}°`}</kbd>
                <SliderReset dirty={dH !== 0} disabled={disabled} onReset={() => setDH(0)} />
              </label>
              <label className="ed-cluster-slider">
                <span>饱和</span>
                <Range min="-40" max="40" value={dS} disabled={disabled} onChange={(e) => setDS(+e.target.value)} />
                <kbd className="dot-num">{dS > 0 ? `+${dS}%` : `${dS}%`}</kbd>
                <SliderReset dirty={dS !== 0} disabled={disabled} onReset={() => setDS(0)} />
              </label>
              <label className="ed-cluster-slider">
                <span>明度</span>
                <Range min="-30" max="30" value={dL} disabled={disabled} onChange={(e) => setDL(+e.target.value)} />
                <kbd className="dot-num">{dL > 0 ? `+${dL}%` : `${dL}%`}</kbd>
                <SliderReset dirty={dL !== 0} disabled={disabled} onReset={() => setDL(0)} />
              </label>
              <div className="ed-cluster-actions">
                <button
                  type="button"
                  className="btn-secondary btn-compact"
                  disabled={!dirty || disabled}
                  onClick={() => { setDH(0); setDS(0); setDL(0) }}
                >
                  重置
                </button>
                <button
                  type="button"
                  className="btn-primary btn-compact"
                  disabled={!dirty || disabled}
                  onClick={() => {
                    onApplyShift(current.paths, dH, dS, dL)
                    setDH(0); setDS(0); setDL(0)
                  }}
                >
                  应用相对调色
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  ) : null

  if (embedded) return body

  return (
    <section className="ctrl-card ed-compact-card ed-cluster-card">
      <button
        type="button"
        className="ed-cluster-toggle"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="ctrl-label">
          同色聚类调色（{selectedPaths.length ? '当前选区' : '整图'}）
        </span>
        <span className="section-meta">{open ? '收起' : '展开'}</span>
      </button>
      {body}
    </section>
  )
}
