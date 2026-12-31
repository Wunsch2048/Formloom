import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { api, bytes, inHost, saveFile } from './api'
import { Info } from './controls'
import { loadSeasonalMeta, nextSeasonalCheckDelay, SeasonalHonorBannerAction } from './SeasonalBannerCard'
import { DarkSilkBackdrop } from './DarkSilkBackdrop'
import { LightSilkCardBackdrop } from './HomeSilkCorner'
import { LatticeLoader, RollingNumber } from './motion/MicroPrimitives'
import { RoboText } from './RoboMaxBadge'
import { ResourceImage } from './sceneAssets'
import { pageAvailable, useApp } from './store'
import { Icon, Seg } from './ui'
import { dispatchLivery3DTransfer, LIVERY_LIBRARY_REFRESH_EVENT } from './livery3d/liveryApi'
import { editorProjectsRemovedEvent } from './editorModel'
import './telemetry.css'

const TELEMETRY_DIRTY_EVENT = 'formloom:telemetry-dirty'
const SEASONAL_FOLD_PREFIX = 'formloom:seasonal-folded:'

function isSeasonalBannerFolded(id: string): boolean {
  try {
    return localStorage.getItem(SEASONAL_FOLD_PREFIX + id) === '1'
  } catch {
    return false
  }
}

function setSeasonalBannerFolded(id: string, folded: boolean): void {
  try {
    if (folded) localStorage.setItem(SEASONAL_FOLD_PREFIX + id, '1')
    else localStorage.removeItem(SEASONAL_FOLD_PREFIX + id)
  } catch {}
}

interface CreatorTitle {
  level?: number
  max_level?: number
  tier_tag?: string
  code: string
  zh: string
  subtitle: string
  current_floor?: number
  next_target?: number | null
  next_tier_tag?: string | null
  next_zh?: string | null
  remaining?: number
  progress_pct?: number
  is_max?: boolean
}

interface TieredAchievement {
  id: string
  code: string
  title: string
  desc: string
  unlocked: boolean
  tier?: number
  max_tier?: number
  tier_roman?: string
  tier_label?: string
  next_tier_roman?: string | null
  next_tier_label?: string | null
  next_target?: number | null
  remaining?: number
  progress_pct?: number
  value?: number
  unit?: string
  thresholds?: number[]
  threshold_labels?: string[]
  progress: string
}

interface SeasonalHonor {
  id: string
  code: string
  title: string
  desc?: string
  note?: string
  unlocked_at?: number
}

interface TelemetryStats {
  account_label: string
  generated_at: number
  creator_title: CreatorTitle
  seasonal_honors?: SeasonalHonor[]
  achievements_summary?: {
    unlocked: number
    total: number
    tiers_earned: number
    tiers_max: number
  }
  summary: {
    total_layers: number
    layers_scope?: 'livery' | 'vinyl_fallback'
    pgs_total_layers: number
    draft_total_layers: number
    vinyl_total_layers: number
    own_liveries: number
    in_game_own: number
    archived_liveries: number
    applied_on_car: number
    downloaded_liveries: number
    vinyl_groups: number
    vinyl_archived: number
    projects_count: number
    livery_drafts_count: number
    sticker_drafts_count: number
    unique_cars: number
    catalog_cars: number
    coverage_pct: number
    ultra_count: number
    equiv_full_cars: number
    saved_hours: number
  }
  sections: {
    layers: Record<string, number>
    total: number
    dominant: string
    dominant_label: string
    style_tag: string
  }
  color_dna: {
    persona: string
    persona_desc: string
    swatches: Array<{ hex: string; share: number }>
  }
  top_makes: Array<{ make: string; count: number }>
  top_cars: Array<{ ordinal: number; name: string; count: number }>
  hall_of_fame: Array<{
    badge: string
    badge_code: string
    kind: 'game' | 'draft'
    name: string
    car_id: number
    car_name: string
    total_layers: number
    max_section_layers: number
    panel_count?: number
    section_counts?: Record<string, number>
    is_ultra: boolean
    applied: boolean
    updated_at: number
    thumb_url: string | null
    slot: string | null
    account: string | null
    document_id: string | null
  }>
  activity: {
    days: Array<{ date: string; count: number; future?: boolean }>
    weeks?: Array<{ index: number; start: string; month: number; count: number }>
    hours: number[]
    year_events?: number
    peak_day_count?: number
    active_days: number
    current_streak: number
    longest_streak: number
    peak_hour: number
    night_ratio: number
    chronotype: string
    chronotype_desc: string
  }
  compute: {
    portrait_done: number
    mark_done: number
    total_jobs_done: number
    total_compute_sec: number
    avg_compute_sec: number
    max_job_layers: number
  }
  achievements: TieredAchievement[]
}

const TIER_ROMANS = ['I', 'II', 'III', 'IV'] as const
const TIER_REPORT_COLORS = ['#6B7280', '#D2935B', '#CBD5E1', '#F0B928', '#38BDF8'] as const

type CarZoneKey = 'Left' | 'Right' | 'Top' | 'Glass' | 'Back' | 'Front' | 'Wing'
type ActivityTab = 'daily' | 'weekly' | 'hourly'

const WEEKDAY_LABELS = ['一', '', '三', '', '五', '', ''] as const

function getActivityLevel(count: number, peak: number): 0 | 1 | 2 | 3 | 4 {
  if (count <= 0) return 0
  if (peak <= 4) return Math.min(4, Math.max(1, Math.round(count))) as 1 | 2 | 3 | 4
  const ratio = count / peak
  if (ratio <= 0.25) return 1
  if (ratio <= 0.5) return 2
  if (ratio <= 0.75) return 3
  return 4
}

const ZONE_META: Record<CarZoneKey, { label: string; color: string; lightInk: string; darkInk: string }> = {
  Right: { label: '右车身', color: '#6366F1', lightInk: '#4338CA', darkInk: '#818CF8' },
  Left: { label: '左车身', color: '#38BDF8', lightInk: '#0369A1', darkInk: '#38BDF8' },
  Top: { label: '车顶', color: '#A855F7', lightInk: '#7E22CE', darkInk: '#C084FC' },
  Glass: { label: '全车窗', color: '#2DD4BF', lightInk: '#0F766E', darkInk: '#2DD4BF' },
  Back: { label: '车尾', color: '#F97316', lightInk: '#C2410C', darkInk: '#FB923C' },
  Front: { label: '车头', color: '#F43F5E', lightInk: '#BE123C', darkInk: '#FB7185' },
  Wing: { label: '尾翼', color: '#EAB308', lightInk: '#A16207', darkInk: '#FACC15' },
}

const ZONE_KEYS: CarZoneKey[] = ['Right', 'Left', 'Top', 'Glass', 'Back', 'Front', 'Wing']

const ZONE_SHORT: Record<CarZoneKey, string> = {
  Left: '左',
  Right: '右',
  Top: '顶',
  Glass: '窗',
  Front: '前',
  Back: '后',
  Wing: '翼',
}

function formatCompactLayers(n: number): string {
  if (n >= 10000) return `${(n / 1000).toFixed(0)}k`
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`
  return String(Math.round(n))
}

function formatHofDate(tsSec: number | undefined): string {
  if (!tsSec || !Number.isFinite(tsSec) || tsSec < 946684800) return ''
  const d = new Date(tsSec * 1000)
  if (Number.isNaN(d.getTime())) return ''
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  return d.getFullYear() === new Date().getFullYear() ? `${mm}-${dd}` : `${d.getFullYear()}-${mm}-${dd}`
}

function summarizeHofZones(counts?: Record<string, number>) {
  if (!counts) return []
  const agg: Partial<Record<CarZoneKey, number>> = {}
  for (const [k, raw] of Object.entries(counts)) {
    const v = Number(raw || 0)
    if (v <= 0) continue
    const key: CarZoneKey | null =
      k.startsWith('Glass_')
        ? 'Glass'
        : k === 'Left' || k === 'Right' || k === 'Top' || k === 'Front' || k === 'Back' || k === 'Wing'
          ? k
          : null
    if (key) agg[key] = (agg[key] || 0) + v
  }
  const items = (Object.entries(agg) as Array<[CarZoneKey, number]>)
    .filter(([, count]) => count > 0)
    .sort((a, b) => b[1] - a[1])
  const sum = items.reduce((acc, [, c]) => acc + c, 0)
  return items.map(([key, count]) => ({
    key,
    short: ZONE_SHORT[key],
    label: ZONE_META[key].label,
    color: ZONE_META[key].color,
    count,
    pct: sum > 0 ? (count / sum) * 100 : 0,
  }))
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isValidSwatch(entry: unknown): entry is { hex: string; share: number } {
  return (
    isPlainRecord(entry) &&
    typeof entry.hex === 'string' &&
    entry.hex.trim().length > 0 &&
    typeof entry.share === 'number' &&
    Number.isFinite(entry.share)
  )
}

function isValidTelemetryStats(raw: unknown): raw is TelemetryStats {
  if (!isPlainRecord(raw)) return false
  if (!isPlainRecord(raw.summary)) return false
  if (!isPlainRecord(raw.creator_title)) return false
  if (!isPlainRecord(raw.sections) || !isPlainRecord(raw.sections.layers)) return false
  if (!isPlainRecord(raw.color_dna) || !Array.isArray(raw.color_dna.swatches)) return false
  if (!raw.color_dna.swatches.every(isValidSwatch)) return false
  if (!Array.isArray(raw.top_makes)) return false
  if (!Array.isArray(raw.hall_of_fame)) return false
  if (
    !isPlainRecord(raw.activity) ||
    !Array.isArray(raw.activity.days) ||
    !Array.isArray(raw.activity.hours)
  ) {
    return false
  }
  if (!isPlainRecord(raw.compute)) return false
  if (!Array.isArray(raw.achievements)) return false
  return true
}

function formatNum(n: number | undefined | null): string {
  const num = typeof n === 'number' && Number.isFinite(n) ? n : 0
  return Math.max(0, Math.round(num)).toLocaleString('en-US')
}

function formatDuration(sec: number): string {
  if (!sec || sec <= 0) return '0 秒'
  if (sec < 60) return `${Math.round(sec)} 秒`
  const mins = Math.floor(sec / 60)
  if (mins < 60) return `${mins} 分 ${Math.round(sec % 60)} 秒`
  const hrs = Math.floor(mins / 60)
  return `${hrs} 小时 ${mins % 60} 分`
}

function formatLocalDateYMD(d: Date): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function formatHHMM(tsMs: number | null | undefined): string {
  if (!tsMs || !Number.isFinite(tsMs)) return ''
  const d = new Date(tsMs)
  if (Number.isNaN(d.getTime())) return ''
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

function clampDisplayPct(pct: number | undefined, remaining: number | undefined, isMax: boolean): number {
  const raw = Number.isFinite(pct) ? Number(pct) : 0
  if (isMax) return 100
  const clamped = Math.max(0, Math.min(100, raw))
  if ((remaining ?? 0) > 0 && clamped >= 100) return 99.9
  return clamped
}

const TELEMETRY_STALE_MS = 30_000

/** React Bits CountUp-inspired smooth easeOutExpo rolling number */
function useCountUp(target: number, duration = 680): number {
  const [val, setVal] = useState(target)
  const prevRef = useRef(target)
  const currentRef = useRef(target)

  useEffect(() => {
    const startVal = prevRef.current
    if (startVal === target) {
      currentRef.current = target
      setVal(target)
      return
    }
    const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    if (reduced) {
      prevRef.current = target
      currentRef.current = target
      setVal(target)
      return
    }
    let raf = 0
    const start = performance.now()
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / duration)
      const eased = t >= 1 ? 1 : 1 - Math.pow(2, -10 * t)
      const next = Math.round(startVal + (target - startVal) * eased)
      currentRef.current = next
      setVal(next)
      if (t < 1) {
        raf = requestAnimationFrame(step)
      } else {
        prevRef.current = target
        currentRef.current = target
      }
    }
    raf = requestAnimationFrame(step)
    return () => {
      cancelAnimationFrame(raf)
      prevRef.current = currentRef.current
    }
  }, [target, duration])

  return val
}

/** Track live resolved dark theme & reduced-motion preference for hero dark silk backdrop */
function useDarkSilkEnv(active: boolean): { isDark: boolean; reducedMotion: boolean } {
  const [env, setEnv] = useState(() => ({
    isDark: typeof document !== 'undefined' && document.documentElement.dataset.theme === 'dark',
    reducedMotion:
      typeof window !== 'undefined' &&
      Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches),
  }))

  useEffect(() => {
    if (!active) return
    const sync = () => {
      const nextDark = document.documentElement.dataset.theme === 'dark'
      const nextReduced = Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
      setEnv((prev) =>
        prev.isDark === nextDark && prev.reducedMotion === nextReduced
          ? prev
          : { isDark: nextDark, reducedMotion: nextReduced },
      )
    }
    sync()
    const obs = new MutationObserver(sync)
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    const mq = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    mq?.addEventListener('change', sync)
    return () => {
      obs.disconnect()
      mq?.removeEventListener('change', sync)
    }
  }, [active])

  return env
}

/** React Bits SpotlightCard-inspired zero-rerender pointer-tracking glow card */
function SpotlightCard({
  className,
  children,
  cardRef,
  backdrop,
}: {
  className: string
  children: ReactNode
  cardRef?: RefObject<HTMLElement | null>
  backdrop?: ReactNode
}) {
  const localRef = useRef<HTMLElement>(null)
  const targetRef = cardRef ?? localRef
  const onPointerMove = useCallback((e: React.PointerEvent<HTMLElement>) => {
    const el = targetRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    el.style.setProperty('--mx', `${e.clientX - rect.left}px`)
    el.style.setProperty('--my', `${e.clientY - rect.top}px`)
  }, [targetRef])
  return (
    <article ref={targetRef} className={`fl-tel-card ${className}`} onPointerMove={onPointerMove}>
      {backdrop}
      {children}
    </article>
  )
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const rad = Math.min(r, w / 2, h / 2)
  ctx.beginPath()
  ctx.moveTo(x + rad, y)
  ctx.arcTo(x + w, y, x + w, y + h, rad)
  ctx.arcTo(x + w, y + h, x, y + h, rad)
  ctx.arcTo(x, y + h, x, y, rad)
  ctx.arcTo(x, y, x + w, y, rad)
  ctx.closePath()
}

async function renderReportPng(
  stats: TelemetryStats,
  exportDateYmd = formatLocalDateYMD(new Date()),
  staleTimeLabel?: string,
): Promise<Uint8Array> {
  const W = 1280
  const H = 720
  const canvas = document.createElement('canvas')
  canvas.width = W
  canvas.height = H
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('无法初始化画布')

  const bg = ctx.createLinearGradient(0, 0, W, H)
  bg.addColorStop(0, '#0B0C10')
  bg.addColorStop(0.55, '#111319')
  bg.addColorStop(1, '#090A0E')
  ctx.fillStyle = bg
  ctx.fillRect(0, 0, W, H)

  ctx.fillStyle = 'rgba(255,255,255,0.045)'
  for (let gx = 28; gx < W; gx += 28) {
    for (let gy = 28; gy < H; gy += 28) {
      ctx.fillRect(gx, gy, 1.5, 1.5)
    }
  }

  const glow = ctx.createRadialGradient(220, 120, 10, 220, 120, 420)
  glow.addColorStop(0, 'rgba(14, 165, 233, 0.16)')
  glow.addColorStop(1, 'rgba(14, 165, 233, 0)')
  ctx.fillStyle = glow
  ctx.fillRect(0, 0, W, H)

  ctx.fillStyle = '#F3F4F6'
  ctx.font = '700 22px "Sarasa UI SC", "Inter", system-ui, sans-serif'
  ctx.fillText('FORMLOOM  //  车库创作战报', 44, 58)

  ctx.fillStyle = '#9CA3AF'
  ctx.font = '500 15px "Sarasa UI SC", "Inter", system-ui, sans-serif'
  const dateTag = staleTimeLabel ? `${exportDateYmd}（缓存汇总 ${staleTimeLabel}）` : exportDateYmd
  const rightMeta = `${stats.account_label}  ·  ${dateTag}`
  ctx.fillText(rightMeta, W - 44 - ctx.measureText(rightMeta).width, 56)

  ctx.strokeStyle = 'rgba(255,255,255,0.1)'
  ctx.lineWidth = 1
  ctx.beginPath()
  ctx.moveTo(44, 78)
  ctx.lineTo(W - 44, 78)
  ctx.stroke()

  // Hero panel
  drawRoundedRect(ctx, 44, 100, 720, 320, 18)
  ctx.fillStyle = 'rgba(255,255,255,0.035)'
  ctx.fill()
  ctx.strokeStyle = 'rgba(255,255,255,0.11)'
  ctx.stroke()

  const pillText = `${stats.creator_title.code}  ·  ${stats.creator_title.zh}`
  ctx.font = '600 14px "Sarasa UI SC", "Inter", system-ui, sans-serif'
  const pw = ctx.measureText(pillText).width + 28
  drawRoundedRect(ctx, 72, 126, pw, 30, 15)
  ctx.fillStyle = 'rgba(56, 189, 248, 0.16)'
  ctx.fill()
  ctx.strokeStyle = 'rgba(56, 189, 248, 0.45)'
  ctx.stroke()
  ctx.fillStyle = '#BAE6FD'
  ctx.fillText(pillText, 86, 146)

  ctx.fillStyle = '#FFFFFF'
  ctx.font = '700 76px "FormloomNdot", "Inter", monospace'
  ctx.fillText(formatNum(stats.summary.total_layers), 72, 240)
  ctx.fillStyle = '#9CA3AF'
  ctx.font = '600 15px "Inter", system-ui, sans-serif'
  ctx.fillText(
    stats.summary.layers_scope === 'vinyl_fallback' ? 'TOTAL LAYERS  /  累计贴图图层' : 'TOTAL LAYERS  /  累计落笔图层',
    74,
    270,
  )

  ctx.fillStyle = '#D1D5DB'
  ctx.font = '400 16px "Sarasa UI SC", "Inter", system-ui, sans-serif'
  ctx.fillText(
    `≈ 填满 ${stats.summary.equiv_full_cars} 面原生满编车侧   ·   相当于约 ${stats.summary.saved_hours} 小时纯手搓工作量`,
    74,
    302,
  )

  const kpis = [
    ['原创涂装', `${stats.summary.own_liveries} 套`],
    ['贴图库存', `${stats.summary.vinyl_groups} 组`],
    [
      '实车覆盖',
      stats.summary.catalog_cars > 0
        ? `${stats.summary.unique_cars} / ${stats.summary.catalog_cars}`
        : `${stats.summary.unique_cars} 台`,
    ],
    ['AI 生成', `${stats.compute.total_jobs_done} 次`],
  ]
  kpis.forEach(([k, v], i) => {
    const kx = 72 + i * 168
    const ky = 330
    drawRoundedRect(ctx, kx, ky, 154, 66, 12)
    ctx.fillStyle = 'rgba(255,255,255,0.03)'
    ctx.fill()
    ctx.strokeStyle = 'rgba(255,255,255,0.08)'
    ctx.stroke()
    ctx.fillStyle = '#9CA3AF'
    ctx.font = '500 12px "Sarasa UI SC", system-ui, sans-serif'
    ctx.fillText(k, kx + 14, ky + 24)
    ctx.fillStyle = '#F9FAFB'
    ctx.font = '700 20px "FormloomNdot", "Inter", sans-serif'
    ctx.fillText(v, kx + 14, ky + 52)
  })

  // Hall of Fame #1 cover
  drawRoundedRect(ctx, 784, 100, 452, 320, 18)
  ctx.fillStyle = 'rgba(255,255,255,0.035)'
  ctx.fill()
  ctx.strokeStyle = 'rgba(255,255,255,0.11)'
  ctx.stroke()

  const heroWork = stats.hall_of_fame[0]
  ctx.fillStyle = '#9CA3AF'
  ctx.font = '600 13px "Sarasa UI SC", system-ui, sans-serif'
  ctx.fillText(heroWork ? `代表作 · ${heroWork.badge}` : '车库名人堂', 808, 130)

  drawRoundedRect(ctx, 808, 146, 404, 210, 12)
  ctx.save()
  ctx.clip()
  ctx.fillStyle = '#151821'
  ctx.fillRect(808, 146, 404, 210)
  if (heroWork?.thumb_url) {
    try {
      const raw = await bytes(heroWork.thumb_url)
      const blob = new Blob([raw.slice().buffer])
      const url = URL.createObjectURL(blob)
      try {
        const img = await new Promise<HTMLImageElement>((resolve, reject) => {
          const el = new Image()
          el.onload = () => resolve(el)
          el.onerror = reject
          el.src = url
        })
        const scale = Math.max(404 / img.width, 210 / img.height)
        const dw = img.width * scale
        const dh = img.height * scale
        ctx.drawImage(img, 808 + (404 - dw) / 2, 146 + (210 - dh) / 2, dw, dh)
      } finally {
        URL.revokeObjectURL(url)
      }
    } catch {}
  }
  ctx.restore()

  ctx.fillStyle = '#F9FAFB'
  ctx.font = '600 16px "Sarasa UI SC", system-ui, sans-serif'
  ctx.fillText(heroWork ? String(heroWork?.name ?? '').slice(0, 22) : '等待你的第一套代表作', 808, 384)
  ctx.fillStyle = '#9CA3AF'
  ctx.font = '400 13px "Sarasa UI SC", system-ui, sans-serif'
  ctx.fillText(
    heroWork
      ? `${heroWork.car_name}  ·  ${formatNum(heroWork.total_layers)} 层${heroWork.is_ultra ? '  ·  MAX 超限' : ''}`
      : '在涂装编辑器或涂装库保存后将自动点亮',
    808,
    405,
  )

  // Bottom Left: Color DNA
  drawRoundedRect(ctx, 44, 440, 580, 236, 18)
  ctx.fillStyle = 'rgba(255,255,255,0.035)'
  ctx.fill()
  ctx.strokeStyle = 'rgba(255,255,255,0.11)'
  ctx.stroke()

  ctx.fillStyle = '#9CA3AF'
  ctx.font = '600 13px "Sarasa UI SC", system-ui, sans-serif'
  ctx.fillText('PERSONAL COLOR DNA  //  个人痛车色盘基因', 72, 472)

  ctx.fillStyle = '#F9FAFB'
  ctx.font = '700 20px "Sarasa UI SC", system-ui, sans-serif'
  ctx.fillText(stats.color_dna.persona, 72, 504)

  const swatches = (stats.color_dna.swatches || []).filter(
    (sw) => sw && typeof sw.hex === 'string' && sw.hex.trim().length > 0,
  )
  if (swatches.length > 0) {
    let sx = 72
    const barW = 524
    const n = swatches.length
    const minW = Math.min(20, Math.floor(barW / n))
    const distributable = Math.max(0, barW - n * minW)
    const weights = swatches.map((sw) => Math.max(0, Number.isFinite(sw.share) ? sw.share : 0))
    const totalWeight = weights.reduce((acc, w) => acc + w, 0)
    const segWidths = weights.map((w) => {
      const ratio = totalWeight > 0 ? w / totalWeight : 1 / n
      return minW + Math.floor(ratio * distributable)
    })
    const usedW = segWidths.reduce((acc, w) => acc + w, 0)
    segWidths[n - 1] += barW - usedW
    drawRoundedRect(ctx, 72, 524, barW, 44, 10)
    ctx.save()
    ctx.clip()
    swatches.forEach((sw, idx) => {
      const segW = segWidths[idx]
      ctx.fillStyle = sw.hex
      ctx.fillRect(sx, 524, segW, 44)
      sx += segW
    })
    ctx.restore()

    const legendSwatches = swatches.slice(0, 5)
    const legendStep = Math.floor(barW / Math.max(1, legendSwatches.length))
    legendSwatches.forEach((sw, idx) => {
      const lx = 72 + idx * legendStep
      ctx.fillStyle = sw.hex
      ctx.beginPath()
      ctx.arc(lx + 7, 592, 6, 0, Math.PI * 2)
      ctx.fill()
      ctx.fillStyle = '#D1D5DB'
      ctx.font = '600 12px monospace'
      ctx.fillText(sw.hex, lx + 19, 596)
    })
  } else {
    ctx.fillStyle = '#6B7280'
    ctx.font = '400 14px "Sarasa UI SC", system-ui, sans-serif'
    ctx.fillText('暂无足够配色样本，导入或调色后自动生成专属色带', 72, 554)
  }

  ctx.fillStyle = '#9CA3AF'
  ctx.font = '500 13px "Sarasa UI SC", system-ui, sans-serif'
  const makesLine = stats.top_makes.length
    ? '偏爱品牌：' + stats.top_makes.map((m) => `${m.make} (${m.count})`).join('  ·  ')
    : `流派画像：${stats.sections.style_tag}`
  ctx.fillText(makesLine, 72, 646)

  // Bottom Right: Activity + Achievements
  drawRoundedRect(ctx, 644, 440, 592, 236, 18)
  ctx.fillStyle = 'rgba(255,255,255,0.035)'
  ctx.fill()
  ctx.strokeStyle = 'rgba(255,255,255,0.11)'
  ctx.stroke()

  ctx.fillStyle = '#9CA3AF'
  ctx.font = '600 13px "Sarasa UI SC", system-ui, sans-serif'
  ctx.fillText('CIRCADIAN & HONORS  //  创作作息与成就', 672, 472)

  ctx.fillStyle = '#F9FAFB'
  ctx.font = '700 20px "Sarasa UI SC", system-ui, sans-serif'
  ctx.fillText(stats.activity.chronotype, 672, 504)

  ctx.fillStyle = '#D1D5DB'
  ctx.font = '400 14px "Sarasa UI SC", system-ui, sans-serif'
  ctx.fillText(
    `活跃 ${stats.activity.active_days} 天  ·  最长连续 ${stats.activity.longest_streak} 天  ·  峰值 ${String(stats.activity.peak_hour).padStart(2, '0')}:00`,
    672,
    534,
  )

  const unlockedList = stats.achievements.filter((a) => a.unlocked)
  const tiersEarned = stats.achievements_summary?.tiers_earned ?? stats.achievements.reduce((acc, a) => acc + (a.tier ?? (a.unlocked ? 1 : 0)), 0)
  const tiersMax = stats.achievements_summary?.tiers_max ?? stats.achievements.reduce((acc, a) => acc + (a.max_tier ?? 4), 0)
  const seasonalHonors = Array.isArray(stats.seasonal_honors) ? stats.seasonal_honors : []
  ctx.fillStyle = '#9CA3AF'
  ctx.font = '600 13px "Sarasa UI SC", system-ui, sans-serif'
  const honorSuffix = seasonalHonors.length > 0 ? `  ·  ✦ 限定 ${seasonalHonors[0].title}` : ''
  ctx.fillText(`已征服 ${tiersEarned} / ${tiersMax} 阶  ·  点亮 ${unlockedList.length} / ${stats.achievements.length} 枚${honorSuffix}`, 672, 574)

  const featuredAch = [...stats.achievements]
    .sort((a, b) => (b.tier ?? (b.unlocked ? 1 : 0)) - (a.tier ?? (a.unlocked ? 1 : 0)))
    .slice(0, 6)
  featuredAch.forEach((ach, idx) => {
    const col = idx % 3
    const row = Math.floor(idx / 3)
    const ax = 672 + col * 182
    const ay = 590 + row * 38
    const t = Math.max(0, Math.min(4, ach.tier ?? (ach.unlocked ? 1 : 0)))
    const tColor = TIER_REPORT_COLORS[t]
    drawRoundedRect(ctx, ax, ay, 172, 30, 8)
    ctx.fillStyle = t > 0 ? `${tColor}1F` : 'rgba(255,255,255,0.025)'
    ctx.fill()
    ctx.strokeStyle = t > 0 ? `${tColor}70` : 'rgba(255,255,255,0.08)'
    ctx.stroke()
    ctx.fillStyle = t > 0 ? '#F9FAFB' : '#6B7280'
    ctx.font = '500 12px "Sarasa UI SC", system-ui, sans-serif'
    const tag = ach.tier_roman ? `${ach.tier_roman} ` : ''
    ctx.fillText(`${t > 0 ? '● ' : '○ '}${tag}${ach.title}`, ax + 10, ay + 19)
  })

  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
  if (!blob) throw new Error('生成战报图失败')
  return new Uint8Array(await blob.arrayBuffer())
}

const TELEMETRY_SNAP_KEY = 'formloom.telemetry.snapshot.v1'

function readTelemetrySnapshot(): { data: TelemetryStats; savedAt: number } | null {
  try {
    const raw = localStorage.getItem(TELEMETRY_SNAP_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (!parsed || parsed.v !== 1 || !isValidTelemetryStats(parsed.data)) return null
    const savedAt = typeof parsed.savedAt === 'number' && Number.isFinite(parsed.savedAt) ? parsed.savedAt : Date.now()
    return { data: parsed.data, savedAt }
  } catch {
    return null
  }
}

let telemetrySnapTimer: ReturnType<typeof setTimeout> | null = null
let pendingTelemetrySnap: { data: TelemetryStats; savedAt: number } | null = null

function flushTelemetrySnapshot(): void {
  if (telemetrySnapTimer !== null) {
    clearTimeout(telemetrySnapTimer)
    telemetrySnapTimer = null
  }
  const latest = pendingTelemetrySnap
  pendingTelemetrySnap = null
  if (!latest) return
  try {
    localStorage.setItem(
      TELEMETRY_SNAP_KEY,
      JSON.stringify({ v: 1, savedAt: latest.savedAt, data: latest.data }),
    )
  } catch {
    // ignore storage quota errors
  }
}

function writeTelemetrySnapshot(data: TelemetryStats, savedAt: number): void {
  pendingTelemetrySnap = { data, savedAt }
  if (telemetrySnapTimer !== null) clearTimeout(telemetrySnapTimer)
  telemetrySnapTimer = setTimeout(() => {
    telemetrySnapTimer = null
    flushTelemetrySnapshot()
  }, 500)
}

export function GarageTelemetry() {
  const { page, go, notify, settings } = useApp()
  const active = page === 'telemetry'
  const { isDark, reducedMotion } = useDarkSilkEnv(active)
  const heroCardRef = useRef<HTMLElement | null>(null)
  const showHeroSilk = active && isDark
  const showHeroLightSilk = active && !isDark && settings.ambientGlow !== 'off'
  const canLiveries = pageAvailable('liveries', settings)
  const canLibrary = pageAvailable('library', settings)
  const canLivery3D = pageAvailable('livery3d', settings)
  const initialSnap = useMemo(() => readTelemetrySnapshot(), [])
  const [stats, setStats] = useState<TelemetryStats | null>(() => initialSnap?.data ?? null)
  const [loading, setLoading] = useState(false)
  const [err, setErr] = useState('')
  const [malformed, setMalformed] = useState(false)
  const [lastLoadedAt, setLastLoadedAt] = useState<number | null>(() => initialSnap?.savedAt ?? null)
  const [exporting, setExporting] = useState(false)
  const [hoverZone, setHoverZone] = useState<CarZoneKey | null>(null)
  const [pinnedZone, setPinnedZone] = useState<CarZoneKey | null>(null)
  const [actTab, setActTab] = useState<ActivityTab>('daily')
  const [actInspect, setActInspect] = useState<{ label: string; count: number; isRest?: boolean } | null>(null)
  const [flippedIds, setFlippedIds] = useState<Record<string, boolean>>({})
  const flippedIdsRef = useRef<Record<string, boolean>>({})
  flippedIdsRef.current = flippedIds
  const [flipAnims, setFlipAnims] = useState<Record<string, 'to-back' | 'to-front'>>({})
  const flipTimersRef = useRef<Record<string, number>>({})
  const reqSeqRef = useRef(0)
  const dirtyRef = useRef(false)
  const dirtyGenRef = useRef(0)
  const lastLoadedAtRef = useRef<number | null>(null)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    const onPageHide = () => flushTelemetrySnapshot()
    window.addEventListener('pagehide', onPageHide)
    window.addEventListener('beforeunload', onPageHide)
    return () => {
      mountedRef.current = false
      window.removeEventListener('pagehide', onPageHide)
      window.removeEventListener('beforeunload', onPageHide)
      flushTelemetrySnapshot()
      for (const t of Object.values(flipTimersRef.current)) window.clearTimeout(t)
      flipTimersRef.current = {}
    }
  }, [])

  const scheduleFlipAnim = useCallback((ids: string[], dir: 'to-back' | 'to-front') => {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
    setFlipAnims((prev) => {
      const next = { ...prev }
      for (const id of ids) next[id] = dir
      return next
    })
    for (const id of ids) {
      const prevTimer = flipTimersRef.current[id]
      if (prevTimer) window.clearTimeout(prevTimer)
      flipTimersRef.current[id] = window.setTimeout(() => {
        delete flipTimersRef.current[id]
        setFlipAnims((prev) => {
          if (!prev[id]) return prev
          const next = { ...prev }
          delete next[id]
          return next
        })
      }, 580)
    }
  }, [])

  const clearFlipAnim = useCallback((id: string) => {
    const prevTimer = flipTimersRef.current[id]
    if (prevTimer) {
      window.clearTimeout(prevTimer)
      delete flipTimersRef.current[id]
    }
    setFlipAnims((prev) => {
      if (!prev[id]) return prev
      const next = { ...prev }
      delete next[id]
      return next
    })
  }, [])

  const togglePlaqueFlip = useCallback((id: string) => {
    window.dispatchEvent(new CustomEvent('formloom:clear-tooltip'))
    const nextFlipped = !flippedIdsRef.current[id]
    const nextMap = { ...flippedIdsRef.current, [id]: nextFlipped }
    flippedIdsRef.current = nextMap
    scheduleFlipAnim([id], nextFlipped ? 'to-back' : 'to-front')
    setFlippedIds(nextMap)
  }, [scheduleFlipAnim])

  const animatedLayers = useCountUp(stats?.summary?.total_layers ?? 0, 720)

  const [seasonalRefresh, setSeasonalRefresh] = useState(0)
  const fetchStats = useCallback(async (force = false) => {
    if (force) setSeasonalRefresh((n) => n + 1)
    const seq = ++reqSeqRef.current
    const gen = dirtyGenRef.current
    setLoading(true)
    setErr('')
    setMalformed(false)
    try {
      const data = await api<unknown>(`/livery-library/telemetry-stats${force ? '?refresh=1' : ''}`)
      if (!mountedRef.current || seq !== reqSeqRef.current) return
      if (!isValidTelemetryStats(data)) {
        setMalformed(true)
        setErr('车库统计返回结构不完整或本地缓存异常，请点击「重新统计」重新计算。')
        return
      }
      setStats(data)
      setErr('')
      setMalformed(false)
      const now = Date.now()
      lastLoadedAtRef.current = now
      setLastLoadedAt(now)
      if (gen === dirtyGenRef.current) {
        dirtyRef.current = false
      }
      writeTelemetrySnapshot(data, now)
    } catch (e) {
      if (!mountedRef.current || seq !== reqSeqRef.current) return
      setMalformed(false)
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      if (mountedRef.current && seq === reqSeqRef.current) {
        setLoading(false)
      }
    }
  }, [])

  useEffect(() => {
    if (!active) return
    const last = lastLoadedAtRef.current
    const isDirty = dirtyRef.current
    const isExpired = last === null || Date.now() - last >= TELEMETRY_STALE_MS
    if (isDirty || isExpired) {
      void fetchStats(isDirty)
    }
  }, [active, fetchStats])

  useEffect(() => {
    const onRefresh = () => {
      dirtyGenRef.current += 1
      dirtyRef.current = true
      if (active) {
        void fetchStats(true)
      } else {
        reqSeqRef.current += 1
      }
    }
    window.addEventListener(LIVERY_LIBRARY_REFRESH_EVENT, onRefresh)
    window.addEventListener(TELEMETRY_DIRTY_EVENT, onRefresh)
    window.addEventListener(editorProjectsRemovedEvent, onRefresh)
    return () => {
      window.removeEventListener(LIVERY_LIBRARY_REFRESH_EVENT, onRefresh)
      window.removeEventListener(TELEMETRY_DIRTY_EVENT, onRefresh)
      window.removeEventListener(editorProjectsRemovedEvent, onRefresh)
    }
  }, [active, fetchStats])

  useEffect(() => {
    setActInspect(null)
  }, [actTab])

  // Build React Bits Stats-23 inspired 10x10 (100-dot) waffle breakdown across the 7 car zones
  const waffleData = useMemo(() => {
    const raw = stats?.sections?.layers || {}
    const glassSum =
      (raw.Glass_Front || 0) +
      (raw.Glass_Back || 0) +
      (raw.Glass_Top || 0) +
      (raw.Glass_Left || 0) +
      (raw.Glass_Right || 0)
    const counts: Record<CarZoneKey, number> = {
      Right: raw.Right || 0,
      Left: raw.Left || 0,
      Top: raw.Top || 0,
      Glass: glassSum,
      Back: raw.Back || 0,
      Front: raw.Front || 0,
      Wing: raw.Wing || 0,
    }
    const total = Object.values(counts).reduce((a, b) => a + b, 0)
    const ranked = ZONE_KEYS.map((key) => ({
      key,
      label: ZONE_META[key].label,
      color: ZONE_META[key].color,
      lightInk: ZONE_META[key].lightInk,
      darkInk: ZONE_META[key].darkInk,
      layers: counts[key],
      pct: total > 0 ? (counts[key] / total) * 100 : 0,
    })).sort((a, b) => b.layers - a.layers)

    // Largest-remainder allocation to exact 100 dots
    const cells: Array<CarZoneKey | null> = []
    if (total > 0) {
      const exact = ranked.map((r) => ({
        key: r.key,
        floor: Math.floor(r.pct),
        rem: r.pct - Math.floor(r.pct),
        layers: r.layers,
      }))
      // Ensure non-zero zones get at least 1 dot if room allows
      for (const e of exact) {
        if (e.layers > 0 && e.floor === 0) e.floor = 1
      }
      let sum = exact.reduce((a, b) => a + b.floor, 0)
      if (sum < 100) {
        const byRem = [...exact].sort((a, b) => b.rem - a.rem)
        let i = 0
        while (sum < 100) {
          byRem[i % byRem.length].floor += 1
          sum += 1
          i += 1
        }
      } else if (sum > 100) {
        const byFloor = [...exact].sort((a, b) => b.floor - a.floor)
        let i = 0
        while (sum > 100) {
          const t = byFloor[i % byFloor.length]
          if (t.floor > 1) {
            t.floor -= 1
            sum -= 1
          }
          i += 1
        }
      }
      for (const e of exact) {
        for (let k = 0; k < e.floor; k++) cells.push(e.key)
      }
    } else {
      for (let k = 0; k < 100; k++) cells.push(null)
    }

    return { ranked, cells: cells.slice(0, 100), total, hasAny: total > 0 }
  }, [stats])

  const activeZoneSet = useMemo(
    () => new Set(waffleData.ranked.filter((r) => r.layers > 0).map((r) => r.key)),
    [waffleData.ranked],
  )

  useEffect(() => {
    if (pinnedZone && !activeZoneSet.has(pinnedZone)) setPinnedZone(null)
  }, [pinnedZone, activeZoneSet])

  const effectivePinnedZone = pinnedZone && activeZoneSet.has(pinnedZone) ? pinnedZone : null
  const effectiveHoverZone = hoverZone && activeZoneSet.has(hoverZone) ? hoverZone : null
  const focusedZone = effectiveHoverZone ?? effectivePinnedZone

  const togglePinZone = useCallback(
    (key: CarZoneKey) => {
      if (!activeZoneSet.has(key)) return
      setPinnedZone((prev) => (prev === key ? null : key))
    },
    [activeZoneSet],
  )

  const activeZoneItem = useMemo(() => {
    if (!waffleData.hasAny) return null
    if (focusedZone) return waffleData.ranked.find((r) => r.key === focusedZone) || waffleData.ranked[0]
    return waffleData.ranked[0]
  }, [focusedZone, waffleData.hasAny, waffleData.ranked])

  // 60-tick radial gauge ring (telemetry tachometer style, strictly integer-allocated per active zone)
  const zoneRingTicks = useMemo(() => {
    const items = waffleData.ranked.filter((r) => r.layers > 0 && r.pct > 0)
    if (!items.length) return []
    const TOTAL_TICKS = 60
    const totalPct = items.reduce((s, r) => s + r.pct, 0) || 100
    const counts = items.map((r) => Math.max(1, Math.round((r.pct / totalPct) * TOTAL_TICKS)))
    let sum = counts.reduce((a, b) => a + b, 0)
    // Balance rounding delta on the largest zone so total is always exact 60 ticks
    while (sum > TOTAL_TICKS) {
      let maxIdx = 0
      for (let i = 1; i < counts.length; i++) if (counts[i] > counts[maxIdx]) maxIdx = i
      if (counts[maxIdx] <= 1) break
      counts[maxIdx]--
      sum--
    }
    while (sum < TOTAL_TICKS) {
      counts[0]++
      sum++
    }
    const ticks: {
      idx: number
      segIdx: number
      angle: number
      key: CarZoneKey
      color: string
      label: string
    }[] = []
    let cursor = 0
    items.forEach((item, i) => {
      for (let k = 0; k < counts[i]; k++) {
        ticks.push({
          idx: cursor,
          segIdx: k,
          angle: (cursor / TOTAL_TICKS) * 360,
          key: item.key,
          color: item.color,
          label: item.label,
        })
        cursor++
      }
    })
    return ticks
  }, [waffleData.ranked])
  const activeZoneCount = useMemo(
    () => waffleData.ranked.filter((r) => r.layers > 0 && r.pct > 0).length,
    [waffleData.ranked],
  )

  // Build 52-week columns & aligned month axis labels (top axis, non-overlapping)
  const calendarData = useMemo(() => {
    const days = Array.isArray(stats?.activity?.days) ? stats.activity.days : []
    const weeks = Array.isArray(stats?.activity?.weeks) ? stats.activity.weeks : []
    const totalCols = Math.max(1, weeks.length || Math.ceil(days.length / 7) || 52)
    const maxDay = Math.max(1, ...days.map((d) => (d.future ? 0 : d.count)))
    const peakDay = Math.max(1, stats?.activity?.peak_day_count ?? maxDay)
    const maxWeek = Math.max(1, ...weeks.map((w) => w.count))
    const colMonths: number[] = []
    const colYears: number[] = []
    const colHasNewYear: boolean[] = []
    for (let c = 0; c < totalCols; c++) {
      const slice = days.slice(c * 7, c * 7 + 7)
      const nonFuture = slice.filter((d) => !d.future && d.date)
      const jan1 = nonFuture.find((d) => d.date.endsWith('-01-01'))
      const refDate = jan1?.date || weeks[c]?.start || slice[0]?.date || ''
      const y = refDate ? Number(refDate.slice(0, 4)) : 0
      const m = jan1 ? 1 : (weeks[c]?.month || (refDate ? Number(refDate.slice(5, 7)) : 0))
      colYears.push(Number.isFinite(y) ? y : 0)
      colMonths.push(Number.isFinite(m) && m >= 1 && m <= 12 ? m : 0)
      colHasNewYear.push(Boolean(jan1))
    }
    const rawMonths: Array<{ col: number; label: string; yearTurn?: boolean }> = []
    let lastMonth = -1
    let lastYear = -1
    let lastCol = -99
    colMonths.forEach((month, idx) => {
      if (!month) return
      const year = colYears[idx] || 0
      const isNewYearTurn = colHasNewYear[idx] || (lastYear > 0 && year > lastYear)
      // Skip a partial leading tail week (e.g. Dec 29 right before Jan 1) so 1月 displays cleanly at start
      if (idx === 0 && !isNewYearTurn && colMonths[1] && colMonths[1] !== month) {
        lastMonth = month
        lastYear = year
        return
      }
      if (month !== lastMonth || isNewYearTurn) {
        const minGap = isNewYearTurn ? 2 : 3
        if (idx - lastCol >= minGap) {
          const isFirst = rawMonths.length === 0
          const showYear = Boolean(year && (isFirst || isNewYearTurn))
          rawMonths.push({
            col: idx,
            label: showYear ? `${year} · ${month}月` : `${month}月`,
            yearTurn: isNewYearTurn && !isFirst,
          })
          lastCol = idx
        }
        lastMonth = month
        if (year) lastYear = year
      }
    })
    const monthLabels = rawMonths.map((m, i) => {
      const nextCol = i + 1 < rawMonths.length ? rawMonths[i + 1].col : totalCols
      const remain = Math.max(1, totalCols - m.col)
      const span = Math.max(1, Math.min(4, nextCol - m.col, remain))
      const alignEnd = i === rawMonths.length - 1 && remain <= 3
      return { ...m, span, alignEnd }
    })
    return { days, weeks, totalCols, maxDay, peakDay, maxWeek, monthLabels }
  }, [stats])

  const hourMax = useMemo(() => {
    const hours = Array.isArray(stats?.activity?.hours) ? stats.activity.hours : []
    if (!hours.length) return 1
    return Math.max(1, ...hours)
  }, [stats])

  const handleCopyHex = useCallback(
    async (hex: string) => {
      let copied = false
      try {
        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(hex)
          copied = true
        }
      } catch {
        copied = false
      }
      if (!copied) {
        try {
          const area = document.createElement('textarea')
          area.value = hex
          area.style.position = 'fixed'
          area.style.opacity = '0'
          area.style.pointerEvents = 'none'
          document.body.appendChild(area)
          area.select()
          copied = document.execCommand('copy')
          area.remove()
        } catch {
          copied = false
        }
      }
      notify(copied ? `已复制色值 ${hex}` : `复制失败，请手动记录色值：${hex}`)
    },
    [notify],
  )

  const lastLoadedHHMM = formatHHMM(
    lastLoadedAt ?? (stats?.generated_at ? stats.generated_at * 1000 : null),
  )

  const handleExportReport = useCallback(async () => {
    if (!stats || exporting) return
    setExporting(true)
    try {
      const now = new Date()
      const exportDateYmd = formatLocalDateYMD(now)
      const staleLabel = err ? lastLoadedHHMM || '上次' : undefined
      const png = await renderReportPng(stats, exportDateYmd, staleLabel)
      const filename = `Formloom-车库战报-${exportDateYmd}.png`
      const okMsg = err
        ? `车库遥测战报图已导出（基于 ${lastLoadedHHMM || '上次'} 汇总数据）`
        : '车库遥测战报图已导出'
      if (inHost) {
        const saved = await saveFile(filename, png)
        if (saved) notify(okMsg)
      } else {
        const url = URL.createObjectURL(new Blob([png.slice().buffer], { type: 'image/png' }))
        const a = document.createElement('a')
        a.href = url
        a.download = filename
        a.click()
        window.setTimeout(() => URL.revokeObjectURL(url), 1000)
        notify(okMsg)
      }
    } catch (e) {
      notify(e instanceof Error ? e.message : '导出战报图失败')
    } finally {
      setExporting(false)
    }
  }, [stats, exporting, err, lastLoadedHHMM, notify])

  const openHallOfFameItem = useCallback(
    (item: TelemetryStats['hall_of_fame'][number]) => {
      if (item.kind === 'draft' && item.document_id) {
        if (!pageAvailable('livery3d', settings)) {
          notify('当前工作区模式未开启「涂装编辑器」，请在「设置」中开启后再打开草稿')
          return
        }
        dispatchLivery3DTransfer({ kind: 'open_document', documentId: item.document_id })
        go('livery3d')
        return
      }
      if (!pageAvailable('liveries', settings)) {
        notify('当前工作区模式未开启「涂装库」，请在「设置」中开启后再查看')
        return
      }
      go('liveries')
    },
    [go, notify, settings],
  )

  const safeAchievements = Array.isArray(stats?.achievements) ? stats.achievements : []
  const safeSwatches = Array.isArray(stats?.color_dna?.swatches)
    ? stats.color_dna.swatches.filter(isValidSwatch)
    : []
  const safeHallOfFame = Array.isArray(stats?.hall_of_fame) ? stats.hall_of_fame : []
  const safeTopMakes = Array.isArray(stats?.top_makes) ? stats.top_makes : []
  const safeHours = Array.isArray(stats?.activity?.hours) ? stats.activity.hours : []

  const unlockedCount = safeAchievements.filter((a) => a.unlocked).length
  const tiersEarned = stats
    ? stats.achievements_summary?.tiers_earned ?? safeAchievements.reduce((s, a) => s + (a.tier ?? (a.unlocked ? 1 : 0)), 0)
    : 0
  const tiersMax = stats
    ? stats.achievements_summary?.tiers_max ?? safeAchievements.reduce((s, a) => s + (a.max_tier ?? 4), 0)
    : 0
  const allFlipped = Boolean(safeAchievements.length > 0 && safeAchievements.every((a) => flippedIds[a.id]))

  const [activeSeasonalId, setActiveSeasonalId] = useState<string | null>(null)
  const [seasonalDrawerMode, setSeasonalDrawerMode] = useState<'auto' | 'open' | 'closed'>('auto')

  useEffect(() => {
    if (!active) return
    let alive = true
    let timer: number | undefined
    const check = () => {
      window.clearTimeout(timer)
      if (document.hidden) return
      void loadSeasonalMeta(true).then((meta) => {
        if (!alive || document.hidden) return
        setActiveSeasonalId(meta?.id || null)
        window.clearTimeout(timer)
        timer = window.setTimeout(check, nextSeasonalCheckDelay())
      })
    }
    check()
    window.addEventListener('focus', check)
    document.addEventListener('visibilitychange', check)
    return () => {
      alive = false
      window.clearTimeout(timer)
      window.removeEventListener('focus', check)
      document.removeEventListener('visibilitychange', check)
    }
  }, [active, seasonalRefresh])

  useEffect(() => {
    setSeasonalDrawerMode('auto')
  }, [activeSeasonalId])

  const seasonalHonors = useMemo(
    () => (Array.isArray(stats?.seasonal_honors) ? stats.seasonal_honors : []),
    [stats?.seasonal_honors],
  )
  // The banner request can unlock a medal after the stats snapshot was taken.
  const checkedHonorRef = useRef<string | null>(null)
  useEffect(() => {
    if (!active || loading || !stats || checkedHonorRef.current === activeSeasonalId) return
    checkedHonorRef.current = activeSeasonalId
    if (activeSeasonalId && !seasonalHonors.some((honor) => honor.id === activeSeasonalId)) {
      void fetchStats()
    }
  }, [active, loading, stats, activeSeasonalId, seasonalHonors, fetchStats])
  const visibleSeasonalHonors = useMemo(() => {
    if (!seasonalHonors.length) return []
    if (seasonalDrawerMode === 'open') return seasonalHonors
    if (seasonalDrawerMode === 'closed') return []
    if (!activeSeasonalId || isSeasonalBannerFolded(activeSeasonalId)) return []
    const activeHonor = seasonalHonors.find((h) => h.id === activeSeasonalId)
    return activeHonor ? [activeHonor] : []
  }, [seasonalHonors, seasonalDrawerMode, activeSeasonalId])
  const seasonalPanelOpen = visibleSeasonalHonors.length > 0
  const seasonalChipLabel =
    seasonalHonors.length === 1 && seasonalHonors[0].title.length <= 6
      ? seasonalHonors[0].title
      : `限定 ${seasonalHonors.length}`

  const collapseSeasonalDrawer = useCallback(() => {
    if (activeSeasonalId) setSeasonalBannerFolded(activeSeasonalId, true)
    setSeasonalDrawerMode('closed')
  }, [activeSeasonalId])

  const toggleSeasonalDrawer = useCallback(() => {
    if (seasonalPanelOpen) {
      collapseSeasonalDrawer()
    } else {
      setSeasonalDrawerMode('open')
    }
  }, [seasonalPanelOpen, collapseSeasonalDrawer])

  const toggleAllFlipped = useCallback(() => {
    if (!safeAchievements.length) return
    if (allFlipped) {
      const toFront = safeAchievements.filter((a) => flippedIdsRef.current[a.id]).map((a) => a.id)
      flippedIdsRef.current = {}
      if (toFront.length) scheduleFlipAnim(toFront, 'to-front')
      setFlippedIds({})
    } else {
      const toBack = safeAchievements.filter((a) => !flippedIdsRef.current[a.id]).map((a) => a.id)
      if (toBack.length) scheduleFlipAnim(toBack, 'to-back')
      const next: Record<string, boolean> = {}
      for (const a of safeAchievements) next[a.id] = true
      flippedIdsRef.current = next
      setFlippedIds(next)
    }
  }, [safeAchievements, allFlipped, scheduleFlipAnim])

  return (
    <section className="panel fl-tel-page" aria-label="车库数据仪表盘">
      <header className="fl-tel-head">
        <div className="fl-tel-head-left">
          <div className="fl-tel-title-row">
            <span className="section-title">车库仪表盘</span>
            <span className="fl-tel-pill-tag">
              <RoboText text="TELEMETRY" height={10} />
            </span>
            {stats?.account_label && <span className="section-meta">{stats.account_label}</span>}
            {stats && lastLoadedHHMM && (
              <span className="section-meta dot-num">
                汇总于 {lastLoadedHHMM}
              </span>
            )}
            <Info text="完全基于本机 FH6 存档与创作记录离线计算汇总，不上传任何数据。" />
          </div>
        </div>
        <div className="fl-tel-head-actions">
          <button
            type="button"
            className="btn-secondary"
            disabled={!stats || exporting}
            data-tooltip={
              exporting
                ? '正在生成 1280×720 车库战报图…'
                : !stats
                  ? '等待车库统计加载完成后可导出战报图'
                  : err
                    ? `刷新失败，将按上次汇总数据（${lastLoadedHHMM || '旧缓存'}）生成 1280×720 战报图`
                    : '导出 1280×720 高清车库创作战报图'
            }
            onClick={() => void handleExportReport()}
          >
            <Icon name="download" size={14} />
            <span>{exporting ? '生成中…' : '导出战报图'}</span>
          </button>
          <button
            type="button"
            className="btn-secondary"
            disabled={loading}
            onClick={() => void fetchStats(true)}
          >
            <Icon name="refresh" size={14} />
            <span>{loading ? '刷新中…' : '刷新'}</span>
          </button>
        </div>
      </header>

      <div className="fl-tel-scroll">
        {!stats && loading ? (
          <div className="fl-tel-center">
            <LatticeLoader label="正在扫描车库与创作遥测数据…" size={20} showTimer />
          </div>
        ) : err && !stats ? (
          <div className="fl-tel-center" role="alert">
            <strong>{malformed ? '车库统计数据不完整' : '读取车库遥测失败'}</strong>
            <span className="section-meta">{err}</span>
            <button type="button" className="btn-primary" disabled={loading} onClick={() => void fetchStats(true)}>
              重新统计
            </button>
          </div>
        ) : stats ? (
          <>
            {err && (
              <div className="fl-tel-stale-banner" role="alert">
                <div className="fl-tel-stale-text">
                  <strong>
                    {malformed
                      ? `刷新返回了不完整的统计结果，当前仍显示${lastLoadedHHMM ? ` ${lastLoadedHHMM} ` : '上次'}汇总数据`
                      : `刷新车库统计失败，当前仍显示${lastLoadedHHMM ? ` ${lastLoadedHHMM} ` : '上次'}汇总数据`}
                  </strong>
                  <span className="section-meta">{err}</span>
                </div>
                <button
                  type="button"
                  className="btn-secondary btn-compact"
                  disabled={loading}
                  onClick={() => void fetchStats(true)}
                >
                  重新统计
                </button>
              </div>
            )}
            <div className="fl-tel-bento">
            {/* Row 1 Left: Hero Milestone & Creator Title (CountUp + Spotlight + Dark 3D Silk) */}
            <SpotlightCard
              cardRef={heroCardRef}
              className={`fl-tel-hero${showHeroSilk ? ' has-dark-silk' : showHeroLightSilk ? ' has-light-silk' : ''}`}
              backdrop={
                showHeroSilk ? (
                  <DarkSilkBackdrop
                    variant="card"
                    reducedMotion={reducedMotion}
                    paused={!active}
                    centerDim={0.34}
                    revealMs={420}
                    openingPulse={false}
                    premiumTint={
                      stats.summary.ultra_count > 0 || (stats.creator_title.level ?? 1) >= 8
                    }
                    pointerScopeRef={heroCardRef}
                    className="fl-tel-hero-silk"
                  />
                ) : showHeroLightSilk ? (
                  <LightSilkCardBackdrop
                    paused={!active || reducedMotion}
                    className="fl-tel-hero-silk"
                  />
                ) : null
              }
            >
              <div className="fl-tel-hero-top">
                <span
                  className="fl-tel-rank-badge"
                  data-tooltip={
                    stats.creator_title.is_max
                      ? `已达最高执照段位「${stats.creator_title.zh}」（${stats.creator_title.level ?? 12} / ${stats.creator_title.max_level ?? 12}）`
                      : `段位 ${stats.creator_title.level ?? 1} / ${stats.creator_title.max_level ?? 12} · 距下一段位「${stats.creator_title.next_zh}」还差 ${formatNum(stats.creator_title.remaining ?? 0)} 层`
                  }
                >
                  <i className="fl-tel-live-dot" aria-hidden="true" />
                  <RoboText text={stats.creator_title.code} height={10} />
                  <span className="fl-tel-rank-sep">/</span>
                  <strong>{stats.creator_title.zh}</strong>
                </span>
                {stats.summary.ultra_count > 0 && (
                  <span className="fl-tel-ultra-chip" data-tooltip="车库中存在突破原生 3,000 层上限的 MAX 涂装">
                    <RoboText text="MAX" height={10} />
                    <span>×{stats.summary.ultra_count}</span>
                  </span>
                )}
              </div>

              <div className="fl-tel-big-metric">
                <span className="fl-tel-big-num dot-num">{formatNum(animatedLayers)}</span>
                <span className="fl-tel-big-unit">
                  {stats.summary.layers_scope === 'vinyl_fallback' ? '累计贴图图层' : '累计落笔图层'}
                </span>
              </div>

              <p className="fl-tel-fun-note">
                {stats.summary.total_layers > 0
                  ? `≈ 填满 ${stats.summary.equiv_full_cars} 面原生满编车侧 · 相当于约 ${stats.summary.saved_hours} 小时纯手搓工作量`
                  : stats.creator_title.subtitle}
              </p>

              <div className="fl-tel-tier-prog" aria-label="创作者执照进阶进度">
                {(() => {
                  const titlePct = clampDisplayPct(
                    stats.creator_title.progress_pct,
                    stats.creator_title.remaining,
                    Boolean(stats.creator_title.is_max),
                  )
                  return (
                    <>
                      <div className="fl-tel-tier-prog-head">
                        <span className="fl-tel-tier-prog-label">
                          {stats.creator_title.is_max ? (
                            <strong>已达最高段位</strong>
                          ) : (
                            <>下一段位 · <strong>{stats.creator_title.next_zh}</strong></>
                          )}
                        </span>
                        <span className="fl-tel-tier-prog-meta dot-num">
                          {stats.creator_title.is_max
                            ? 'MAX'
                            : `${titlePct}% · 还差 ${formatNum(stats.creator_title.remaining ?? 0)} 层`}
                        </span>
                      </div>
                      <div className="fl-tel-tier-track">
                        <span
                          className="fl-tel-tier-fill"
                          style={{ width: `${Math.max(2, Math.min(100, titlePct))}%` }}
                        />
                      </div>
                    </>
                  )
                })()}
              </div>

              <div className="fl-tel-kpi-grid">
                {(() => {
                  const ownSub = `已上车 ${stats.summary.applied_on_car} · 归档 ${stats.summary.archived_liveries}`
                  const vinylSub = `本地草稿 ${stats.summary.sticker_drafts_count + stats.summary.livery_drafts_count} 份`
                  const carSub =
                    stats.summary.catalog_cars > 0 ? `全库 ${stats.summary.coverage_pct}% 实车` : '等待扫描车库目录'
                  const computeSub = `立绘 ${stats.compute.portrait_done} · 车标 ${stats.compute.mark_done}`
                  return (
                    <>
                      {canLiveries ? (
                        <button type="button" className="fl-tel-kpi" onClick={() => go('liveries')}>
                          <span className="fl-tel-kpi-label">原创涂装</span>
                          <strong className="fl-tel-kpi-val dot-num">{stats.summary.own_liveries}</strong>
                          <small data-tooltip={ownSub}>{ownSub}</small>
                        </button>
                      ) : (
                        <div
                          className="fl-tel-kpi is-static"
                          data-tooltip="当前工作区模式未开启「涂装库」，可在设置中开启"
                        >
                          <span className="fl-tel-kpi-label">原创涂装</span>
                          <strong className="fl-tel-kpi-val dot-num">{stats.summary.own_liveries}</strong>
                          <small data-tooltip={ownSub}>{ownSub}</small>
                        </div>
                      )}
                      {canLibrary ? (
                        <button type="button" className="fl-tel-kpi" onClick={() => go('library')}>
                          <span className="fl-tel-kpi-label">贴图库藏</span>
                          <strong className="fl-tel-kpi-val dot-num">{stats.summary.vinyl_groups}</strong>
                          <small data-tooltip={vinylSub}>{vinylSub}</small>
                        </button>
                      ) : (
                        <div
                          className="fl-tel-kpi is-static"
                          data-tooltip="当前工作区模式未开启「贴图库」，可在设置中开启"
                        >
                          <span className="fl-tel-kpi-label">贴图库藏</span>
                          <strong className="fl-tel-kpi-val dot-num">{stats.summary.vinyl_groups}</strong>
                          <small data-tooltip={vinylSub}>{vinylSub}</small>
                        </div>
                      )}
                      <div className="fl-tel-kpi is-static">
                        <span className="fl-tel-kpi-label">实车涂装覆盖</span>
                        <strong className="fl-tel-kpi-val dot-num">
                          {stats.summary.unique_cars}
                          {stats.summary.catalog_cars > 0 ? <em className="fl-tel-kpi-den">/{stats.summary.catalog_cars}</em> : null}
                        </strong>
                        <small data-tooltip={carSub}>{carSub}</small>
                      </div>
                      <div className="fl-tel-kpi is-static">
                        <span className="fl-tel-kpi-label">AI 生成次数</span>
                        <strong className="fl-tel-kpi-val dot-num">{stats.compute.total_jobs_done}</strong>
                        <small data-tooltip={computeSub}>{computeSub}</small>
                      </div>
                    </>
                  )
                })()}
              </div>
            </SpotlightCard>

            {/* Row 1 Right: 60-Tick Radial Telemetry Gauge + Ranked Zone Breakdown */}
            <SpotlightCard className="fl-tel-waffle-card">
              <div className="fl-tel-card-head">
                <div>
                  <strong>车身分区占比</strong>
                  <span className="section-meta">
                    {stats.sections.style_tag} · {activeZoneCount} 个活跃分区
                  </span>
                </div>
                {activeZoneItem && (
                  <div className="fl-tel-zone-readout">
                    <div className="fl-tel-zone-readout-top">
                      {effectivePinnedZone && (
                        <button
                          type="button"
                          className="fl-tel-pin-badge"
                          data-tooltip="已固定该分区，点击取消固定"
                          onClick={() => setPinnedZone(null)}
                        >
                          取消固定
                        </button>
                      )}
                    </div>
                    <strong className="dot-num">
                      {formatNum(activeZoneItem.layers)} 层
                    </strong>
                  </div>
                )}
              </div>

              <div className="fl-tel-waffle-body">
                <div
                  className={`fl-tel-ring-wrap${focusedZone ? ' has-focus' : ''}${pinnedZone ? ' is-pinned' : ''}`}
                  aria-label="车身各分区图层占比刻度环"
                  onMouseLeave={() => setHoverZone(null)}
                >
                  <svg
                    className="fl-tel-ring-svg"
                    viewBox="0 0 160 160"
                    aria-hidden="true"
                    onClick={(e) => {
                      if (e.target === e.currentTarget && pinnedZone) setPinnedZone(null)
                    }}
                  >
                    {zoneRingTicks.length > 0 ? (
                      zoneRingTicks.map((tick) => {
                        const isHit = focusedZone === tick.key
                        const isPinnedTick = pinnedZone === tick.key
                        return (
                          <g
                            key={tick.idx}
                            transform={`rotate(${tick.angle.toFixed(1)} 80 80)`}
                            className={`fl-tel-ring-tick-g${isHit ? ' is-hit' : ''}${isPinnedTick ? ' is-pin' : ''}`}
                            style={
                              {
                                '--wdot': tick.color,
                                '--tick-boot-delay': `${tick.idx * 8}ms`,
                                '--tick-wave-delay': `${Math.min(tick.segIdx * 9, 126)}ms`,
                              } as React.CSSProperties
                            }
                            onMouseEnter={() => setHoverZone(tick.key)}
                            onClick={(e) => {
                              e.stopPropagation()
                              togglePinZone(tick.key)
                            }}
                          >
                            {/* Generous invisible hit wedge for effortless pointer scrubbing */}
                            <rect x="75" y="4" width="10" height="28" fill="transparent" />
                            <rect
                              className="fl-tel-ring-tick"
                              x="78.3"
                              y="11"
                              width="3.4"
                              height="15"
                              rx="1.7"
                              fill={tick.color}
                            />
                          </g>
                        )
                      })
                    ) : (
                      Array.from({ length: 60 }, (_, idx) => (
                        <rect
                          key={idx}
                          className="fl-tel-ring-tick is-empty"
                          x="78.3"
                          y="11"
                          width="3.4"
                          height="15"
                          rx="1.7"
                          transform={`rotate(${(idx * 6).toFixed(1)} 80 80)`}
                        />
                      ))
                    )}
                  </svg>
                  <div className="fl-tel-ring-center">
                    {activeZoneItem ? (
                      <>
                        <span
                          key={activeZoneItem.key}
                          className="fl-tel-ring-label"
                          style={{ color: isDark ? activeZoneItem.darkInk : activeZoneItem.lightInk }}
                        >
                          {activeZoneItem.label}
                        </span>
                        <strong
                          className={`fl-tel-ring-pct dot-num${Math.round(activeZoneItem.pct) >= 100 ? ' is-triple' : ''}`}
                        >
                          <RollingNumber value={Math.round(activeZoneItem.pct)} className="fl-tel-ring-pct-roll" />
                          <span>%</span>
                        </strong>
                      </>
                    ) : (
                      <span className="fl-tel-ring-sub">暂无数据</span>
                    )}
                  </div>
                </div>

                <div className="fl-tel-waffle-legend" onMouseLeave={() => setHoverZone(null)}>
                  {waffleData.ranked.map((item) => {
                    const hasLayers = item.layers > 0
                    const activeRow = hasLayers && focusedZone === item.key
                    const isPinnedRow = hasLayers && effectivePinnedZone === item.key
                    const barPct = hasLayers ? Math.max(3, Math.min(100, item.pct)) : 0
                    return (
                      <button
                        key={item.key}
                        type="button"
                        disabled={!hasLayers}
                        aria-pressed={isPinnedRow}
                        data-tooltip={
                          hasLayers
                            ? isPinnedRow
                              ? '已固定该分区 · 再次点击取消固定'
                              : '点击固定查看该分区'
                            : undefined
                        }
                        className={`fl-tel-waffle-row${activeRow ? ' is-focus' : ''}${isPinnedRow ? ' is-pinned' : ''}${!hasLayers ? ' is-zero' : ''}`}
                        style={
                          {
                            '--zone-color': item.color,
                            '--zone-pct': `${barPct.toFixed(1)}%`,
                          } as React.CSSProperties
                        }
                        onMouseEnter={() => hasLayers && setHoverZone(item.key)}
                        onFocus={() => hasLayers && setHoverZone(item.key)}
                        onBlur={() => setHoverZone(null)}
                        onClick={() => hasLayers && togglePinZone(item.key)}
                      >
                        <i className="fl-tel-waffle-swatch" style={{ background: item.color }} />
                        <span className="fl-tel-waffle-name">{item.label}</span>
                        <span className="fl-tel-waffle-layers dot-num">{formatNum(item.layers)}</span>
                        <strong className="fl-tel-waffle-pct dot-num">{Math.round(item.pct)}%</strong>
                        <span className="fl-tel-waffle-bar" aria-hidden="true" />
                      </button>
                    )
                  })}
                </div>
              </div>
            </SpotlightCard>

            {/* Row 2 Left: Personal Color DNA & Top Brands */}
            <SpotlightCard className="fl-tel-dna-card">
              <div className="fl-tel-card-head">
                <div>
                  <strong>个人痛车色盘 DNA</strong>
                  <span className="section-meta">{stats.color_dna.persona}</span>
                </div>
                <span className="fl-tel-mini-code">
                  <RoboText text="PALETTE" height={10} />
                </span>
              </div>

              {safeSwatches.length > 0 ? (
                <>
                  <div className="fl-tel-dna-bar" aria-label="专属痛车色带">
                    {safeSwatches.map((sw, idx) =>
                      typeof sw?.hex === 'string' ? (
                        <button
                          key={`${sw.hex}-${idx}`}
                          type="button"
                          className="fl-tel-dna-seg"
                          style={{ flex: Math.max(10, sw.share), background: sw.hex }}
                          data-tooltip={`点击复制 ${sw.hex}（占比 ${sw.share}%）`}
                          onClick={() => void handleCopyHex(sw.hex)}
                        />
                      ) : null,
                    )}
                  </div>
                  <div className="fl-tel-dna-swatches">
                    {safeSwatches.map((sw, idx) =>
                      typeof sw?.hex === 'string' ? (
                        <button
                          key={`${sw.hex}-${idx}`}
                          type="button"
                          className="fl-tel-swatch-chip"
                          onClick={() => void handleCopyHex(sw.hex)}
                          data-tooltip="点击复制 HEX 色值"
                        >
                          <i style={{ background: sw.hex }} />
                          <span>{sw.hex}</span>
                          <small className="dot-num">{Math.round(sw.share)}%</small>
                        </button>
                      ) : null,
                    )}
                  </div>
                  {stats.color_dna?.persona_desc && (
                    <p className="fl-tel-dna-desc">{stats.color_dna.persona_desc}</p>
                  )}
                </>
              ) : (
                <div className="fl-tel-inline-empty">{stats.color_dna?.persona_desc || ''}</div>
              )}

              {safeSwatches.length > 0 && (() => {
                const sws = safeSwatches
                let warmWeight = 0
                let coolWeight = 0
                let lumSum = 0
                let wSum = 0
                for (const sw of sws) {
                  if (typeof sw?.hex !== 'string') continue
                  const hex = sw.hex.replace('#', '')
                  if (hex.length !== 6) continue
                  const r = parseInt(hex.slice(0, 2), 16) / 255
                  const g = parseInt(hex.slice(2, 4), 16) / 255
                  const b = parseInt(hex.slice(4, 6), 16) / 255
                  const w = Math.max(1, Number.isFinite(sw.share) ? sw.share : 0)
                  wSum += w
                  lumSum += (0.299 * r + 0.587 * g + 0.114 * b) * w
                  if (r >= b + 0.08) warmWeight += w
                  else if (b >= r + 0.08) coolWeight += w
                }
                const avgLum = wSum > 0 ? lumSum / wSum : 0.5
                const tempLabel = warmWeight > coolWeight * 1.35 ? '暖调偏红橘' : coolWeight > warmWeight * 1.35 ? '冷调偏青蓝' : '冷暖均衡'
                const lumLabel = avgLum < 0.38 ? '深邃质感' : avgLum > 0.64 ? '明快高调' : '沉稳中调'
                const topShare = Math.round(sws[0]?.share || 0)
                return (
                  <div className="fl-tel-dna-metrics" aria-label="色盘特征概览">
                    <div className="fl-tel-dna-metric">
                      <span>色温倾向</span>
                      <strong>{tempLabel}</strong>
                    </div>
                    <div className="fl-tel-dna-metric">
                      <span>明度基调</span>
                      <strong>{lumLabel}</strong>
                    </div>
                    <div className="fl-tel-dna-metric">
                      <span>主色占比</span>
                      <strong className="dot-num">{topShare}% · {sws.length} 色</strong>
                    </div>
                  </div>
                )
              })()}

              <div className="fl-tel-subblock">
                <div className="fl-tel-subhead-row">
                  <span className="fl-tel-subhead">偏爱汽车品牌</span>
                  {safeTopMakes.length > 0 && (
                    <span className="fl-tel-submeta dot-num">Top {safeTopMakes.length}</span>
                  )}
                </div>
                {safeTopMakes.length > 0 ? (
                  <div className="fl-tel-bars">
                    {safeTopMakes.map((m) => {
                      const maxCnt = safeTopMakes[0]?.count || 1
                      return (
                        <div key={m.make} className="fl-tel-bar-row">
                          <span className="fl-tel-bar-name" data-tooltip={m.make}>{m.make}</span>
                          <div className="fl-tel-bar-track">
                            <span
                              className="fl-tel-bar-fill"
                              style={{ width: `${Math.max(12, Math.round((m.count / maxCnt) * 100))}%` }}
                            />
                          </div>
                          <strong className="fl-tel-bar-cnt dot-num">{m.count}</strong>
                        </div>
                      )
                    })}
                  </div>
                ) : stats.summary.own_liveries > 0 ? (
                  <div className="fl-tel-makes-cta">
                    <span className="section-meta">扫描车库目录后，自动匹配每台实车的品牌与车名</span>
                    {pageAvailable('01', settings) && (
                      <button
                        type="button"
                        className="btn-secondary btn-compact"
                        onClick={() => go('01')}
                      >
                        去选车排雷扫描 ↗
                      </button>
                    )}
                  </div>
                ) : (
                  <span className="section-meta">完成首套原创涂装后展示你的偏爱厂牌排行</span>
                )}
              </div>
            </SpotlightCard>

            {/* Row 2 Right: Hall of Fame (with fixed live game covers) */}
            <SpotlightCard className="fl-tel-hof-card">
              <div className="fl-tel-card-head">
                <div>
                  <strong className="fl-help-label">
                    车库名人堂
                    <Info text="点击任意代表作卡片可直达涂装库或 3D 涂装编辑器。" />
                  </strong>
                </div>
                <span className="fl-tel-mini-code">
                  <RoboText text="PODIUM" height={10} />
                </span>
              </div>

              {safeHallOfFame.length > 0 ? (
                <div className="fl-tel-hof-grid">
                  {safeHallOfFame.map((item) => {
                    const isStockFallback = Boolean(item.thumb_url?.includes('/vehicles/'))
                    const isDraftTarget = item.kind === 'draft' && Boolean(item.document_id)
                    const targetEnabled = isDraftTarget ? canLivery3D : canLiveries
                    const hofZones = summarizeHofZones(item.section_counts)
                    const panelCount = item.panel_count ?? Object.keys(item.section_counts || {}).length
                    const dateText = formatHofDate(item.updated_at)
                    return (
                      <div
                        key={`${item.badge_code}-${item.slot || item.document_id || item.name}`}
                        className={`fl-tel-hof-item${targetEnabled ? '' : ' is-unavailable'}`}
                        role="button"
                        tabIndex={0}
                        aria-disabled={!targetEnabled}
                        data-tooltip={
                          targetEnabled
                            ? undefined
                            : `当前工作区模式未开启「${isDraftTarget ? '涂装编辑器' : '涂装库'}」，点击查看提示`
                        }
                        onClick={() => openHallOfFameItem(item)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault()
                            openHallOfFameItem(item)
                          }
                        }}
                      >
                        <div className={`fl-tel-hof-thumb${isStockFallback ? ' is-stock' : ''}`}>
                          {item.thumb_url ? (
                            <ResourceImage path={item.thumb_url} alt={item.name} />
                          ) : (
                            <span className="fl-tel-hof-ph"><Icon name="image" size={22} /></span>
                          )}
                          <span className="fl-tel-hof-badge">{item.badge}</span>
                          {item.is_ultra && <span className="fl-tel-hof-ultra">MAX</span>}
                        </div>
                        <div className="fl-tel-hof-body">
                          <strong className="fl-tel-hof-name" data-tooltip={item.name}>{item.name}</strong>
                          <span className="section-meta fl-tel-hof-sub">
                            <span data-tooltip={item.car_name}>{item.car_name}</span>
                            <strong className="dot-num">{formatNum(item.total_layers)} 层</strong>
                          </span>
                          {hofZones.length > 0 && (
                            <div className="fl-tel-hof-mix" aria-label="各车面图层分布">
                              <div className="fl-tel-hof-mixbar">
                                {hofZones.map((z) => (
                                  <span
                                    key={z.key}
                                    style={{ width: `${Math.max(4, z.pct)}%`, background: z.color }}
                                    data-tooltip={`${z.label} · ${formatNum(z.count)} 层`}
                                  />
                                ))}
                              </div>
                              <div className="fl-tel-hof-zones dot-num">
                                {hofZones.slice(0, 4).map((z) => (
                                  <span key={z.key} className="fl-tel-hof-zone-chip">
                                    <i style={{ background: z.color }} aria-hidden="true" />
                                    <span>{z.short} {formatCompactLayers(z.count)}</span>
                                  </span>
                                ))}
                              </div>
                            </div>
                          )}
                          <div className="fl-tel-hof-foot dot-num">
                            <span>
                              {panelCount > 0 ? `${panelCount} 面 · ` : ''}
                              峰值 {formatNum(item.max_section_layers)} 层
                            </span>
                            <span className="fl-tel-hof-date">
                              {dateText || (item.kind === 'draft' ? '3D 草稿' : '涂装库')}
                              <span className="fl-tel-hof-arrow" aria-hidden="true">↗</span>
                            </span>
                          </div>
                        </div>
                      </div>
                    )
                  })}
                </div>
              ) : (
                <div className="fl-tel-inline-empty" style={{ minHeight: 160 }}>
                  车库名人堂正虚位以待——去「涂装编辑器」或「涂装库」创作第一套代表作吧！
                </div>
              )}
            </SpotlightCard>

            {/* Row 3 Full-Width: Full-Year 52-Week × 7-Day Interactive Activity Heatmap & 24h Rhythm */}
            <SpotlightCard className="fl-tel-act-card">
              <div className="fl-tel-card-head fl-tel-act-head">
                <div>
                  <strong>创作活跃热力图</strong>
                  <span className="section-meta">
                    {stats.activity.chronotype} · 活跃 {stats.activity.active_days} 天 · 最长连击 {stats.activity.longest_streak} 天
                  </span>
                </div>
                <div className="fl-tel-act-head-right">
                  <div
                    className={`fl-tel-act-pill dot-num${actInspect ? ' is-inspecting' : ''}`}
                    aria-live="polite"
                  >
                    <i className={`fl-tel-act-pill-dot${actInspect && !actInspect.isRest ? ' is-lit' : ''}`} aria-hidden="true" />
                    {actInspect ? (
                      <span>
                        {actInspect.label} · {actInspect.isRest ? '休整日' : `${actInspect.count} 次创作`}
                      </span>
                    ) : (
                      <span>
                        当前连续 {stats.activity.current_streak} 天
                      </span>
                    )}
                  </div>
                  <Seg<ActivityTab>
                    value={actTab}
                    onChange={setActTab}
                    className="fl-tel-act-seg"
                    label="活动图表模式"
                    options={[
                      { value: 'daily', label: '热力图' },
                      { value: 'weekly', label: '每周' },
                      { value: 'hourly', label: '24h时段' },
                    ]}
                  />
                </div>
              </div>

              <div className="fl-tel-act-stage">
                {actTab === 'daily' ? (
                  <div
                    key="act-daily"
                    className="fl-tel-cal-wrap fl-tab-swap"
                    style={{ '--cal-cols': calendarData.totalCols } as React.CSSProperties}
                  >
                    <div className="fl-tel-cal-head-row" aria-hidden="true">
                      <span className="fl-tel-cal-corner" />
                      <div className="fl-tel-cal-months">
                        {calendarData.monthLabels.map((m) => (
                          <span
                            key={`${m.col}-${m.label}`}
                            className={`fl-tel-cal-month${m.alignEnd ? ' is-end' : ''}${m.yearTurn ? ' is-year-turn dot-num' : ''}`}
                            style={{ gridColumn: `${m.col + 1} / span ${m.span}` }}
                          >
                            {m.label}
                          </span>
                        ))}
                      </div>
                    </div>
                    <div className="fl-tel-cal-body-row">
                      <div className="fl-tel-cal-weekdays" aria-hidden="true">
                        {WEEKDAY_LABELS.map((wd, idx) => (
                          <span key={idx} className="fl-tel-cal-weekday">{wd}</span>
                        ))}
                      </div>
                      <div
                        className="fl-tel-cal-grid"
                        role="grid"
                        aria-label="全年 52 周 × 7 天每日创作活跃热力图"
                        onMouseLeave={() => setActInspect(null)}
                        onBlur={(e) => {
                          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                            setActInspect(null)
                          }
                        }}
                      >
                        {calendarData.days.map((d) => {
                          if (d.future) {
                            return <span key={d.date} className="fl-tel-cell is-future" aria-hidden="true" />
                          }
                          const lvl = getActivityLevel(d.count, calendarData.peakDay)
                          const isRest = d.count <= 0
                          const detailLabel = `${d.date} · ${isRest ? '休整日' : `${d.count} 次创作`}`
                          return (
                            <button
                              key={d.date}
                              type="button"
                              className={`fl-tel-cell lvl-${lvl}`}
                              aria-label={detailLabel}
                              onMouseEnter={() => setActInspect({ label: d.date, count: d.count, isRest })}
                              onFocus={() => setActInspect({ label: d.date, count: d.count, isRest })}
                            />
                          )
                        })}
                      </div>
                    </div>
                  </div>
                ) : actTab === 'weekly' ? (
                  <div
                    key="act-weekly"
                    className="fl-tel-cal-wrap fl-tab-swap"
                    style={{ '--cal-cols': calendarData.totalCols } as React.CSSProperties}
                  >
                    <div className="fl-tel-cal-months fl-tel-cal-months-top" aria-hidden="true">
                      {calendarData.monthLabels.map((m) => (
                        <span
                          key={`${m.col}-${m.label}`}
                          className={`fl-tel-cal-month${m.alignEnd ? ' is-end' : ''}${m.yearTurn ? ' is-year-turn dot-num' : ''}`}
                          style={{ gridColumn: `${m.col + 1} / span ${m.span}` }}
                        >
                          {m.label}
                        </span>
                      ))}
                    </div>
                    <div
                      className="fl-tel-weekly-bars"
                      aria-label="全年 52 周每周创作分布"
                      onMouseLeave={() => setActInspect(null)}
                      onBlur={(e) => {
                        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                          setActInspect(null)
                        }
                      }}
                    >
                      {calendarData.weeks.map((w) => {
                        const pct = w.count > 0 ? Math.max(10, Math.round((w.count / calendarData.maxWeek) * 100)) : 5
                        const isPeak = w.count > 0 && w.count === calendarData.maxWeek
                        return (
                          <button
                            key={w.start}
                            type="button"
                            className="fl-tel-week-col"
                            aria-label={`${w.start} 起该周 · ${w.count} 次创作`}
                            onMouseEnter={() => setActInspect({ label: `${w.start} 起该周`, count: w.count, isRest: w.count <= 0 })}
                            onFocus={() => setActInspect({ label: `${w.start} 起该周`, count: w.count, isRest: w.count <= 0 })}
                          >
                            <span
                              className={`fl-tel-week-bar${isPeak ? ' is-peak' : w.count > 0 ? ' is-lit' : ''}`}
                              style={{ height: `${pct}%` }}
                            />
                          </button>
                        )
                      })}
                    </div>
                  </div>
                ) : (
                  <div key="act-hourly" className="fl-tel-hourly-wrap fl-tab-swap">
                    <div
                      className="fl-tel-hours-bars"
                      aria-label="24 小时活跃时段分布"
                      onMouseLeave={() => setActInspect(null)}
                      onBlur={(e) => {
                        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                          setActInspect(null)
                        }
                      }}
                    >
                      {safeHours.map((cnt, h) => {
                        const pct = cnt > 0 ? Math.max(12, Math.round((cnt / hourMax) * 100)) : 5
                        const isPeak = cnt > 0 && h === stats.activity.peak_hour
                        const hourRange = `${String(h).padStart(2, '0')}:00–${String(h).padStart(2, '0')}:59`
                        return (
                          <button
                            key={h}
                            type="button"
                            className="fl-tel-hour-col"
                            aria-label={`${hourRange} · ${cnt} 次创作`}
                            onMouseEnter={() => setActInspect({ label: hourRange, count: cnt, isRest: cnt <= 0 })}
                            onFocus={() => setActInspect({ label: hourRange, count: cnt, isRest: cnt <= 0 })}
                          >
                            <span
                              className={`fl-tel-hour-bar${isPeak ? ' is-peak' : cnt > 0 ? ' is-lit' : ''}`}
                              style={{ height: `${pct}%` }}
                            />
                          </button>
                        )
                      })}
                    </div>
                    <div className="fl-tel-hours-axis dot-num">
                      <span>00:00</span>
                      <span>06:00</span>
                      <span>12:00</span>
                      <span>18:00</span>
                      <span>23:00</span>
                    </div>
                  </div>
                )}
              </div>

              <div className="fl-tel-act-metrics">
                <div>
                  <span>近一年足迹</span>
                  <strong className="dot-num">{stats.activity.year_events ?? stats.activity.active_days} 次</strong>
                </div>
                <div>
                  <span>单日最高</span>
                  <strong className="dot-num">{stats.activity.peak_day_count ?? calendarData.maxDay} 次</strong>
                </div>
                <div>
                  <span>黄金峰值</span>
                  <strong className="dot-num">{String(stats.activity.peak_hour).padStart(2, '0')}:00</strong>
                </div>
                <div>
                  <span>夜间占比</span>
                  <strong className="dot-num">{stats.activity.night_ratio}%</strong>
                </div>
              </div>

              <div className="fl-tel-act-foot">
                <span className="section-meta">{stats.activity.chronotype_desc}</span>
                {actTab === 'daily' && (
                  <span className="fl-tel-legend-scale" aria-hidden="true">
                    <span>少</span>
                    <i className="fl-tel-legend-cell lvl-0" />
                    <i className="fl-tel-legend-cell lvl-1" />
                    <i className="fl-tel-legend-cell lvl-2" />
                    <i className="fl-tel-legend-cell lvl-3" />
                    <i className="fl-tel-legend-cell lvl-4" />
                    <span>多</span>
                  </span>
                )}
              </div>
            </SpotlightCard>

            {/* Row 4 Full-Width: GPU Compute Honors & 5x3 4-Tier Stacked 3D Flip Achievement Plaques */}
            <SpotlightCard className="fl-tel-ach-card">
              <div className="fl-tel-card-head">
                <div>
                  <strong className="fl-help-label">
                    算力功勋 & 成就铭牌墙
                    <Info text="每枚铭牌分青铜 / 钛银 / 鎏金 / 星曜四阶堆叠；点击任意铭牌可 3D 翻面查看下一阶进度与全路线。" />
                  </strong>
                  <span className="section-meta">
                    已征服 {tiersEarned} / {tiersMax} 阶 · 点亮 {unlockedCount} / {safeAchievements.length} 枚
                  </span>
                </div>
                <div className="fl-tel-ach-tools">
                  <div className="fl-tel-compute-pills dot-num">
                    <span>单次均耗 <strong>{(stats.compute?.avg_compute_sec ?? 0) > 0 ? `${stats.compute.avg_compute_sec}s` : '—'}</strong></span>
                    <span data-tooltip="立绘与车标（含游戏排字与 GPU 生成）累计耗时">
                      引擎 <strong>{formatDuration(stats.compute?.total_compute_sec ?? 0)}</strong>
                    </span>
                  </div>
                  {seasonalHonors.length > 0 && (
                    <button
                      type="button"
                      className={`fl-tel-seasonal-toggle${seasonalPanelOpen ? ' is-open' : ''}`}
                      aria-expanded={seasonalPanelOpen}
                      data-tooltip={seasonalPanelOpen ? '收起限定纪念陈列' : `查看已收藏的 ${seasonalHonors.length} 枚限定纪念勋章`}
                      onClick={toggleSeasonalDrawer}
                    >
                      <svg className="fl-tel-seasonal-toggle-star" width="11" height="11" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
                        <path d="M8 1.25c.42 3.12 1.63 5.33 6.75 6.75-5.12 1.42-6.33 3.63-6.75 6.75-.42-3.12-1.63-5.33-6.75-6.75 5.12-1.42 6.33-3.63 6.75-6.75Z" />
                      </svg>
                      <span className="dot-num">{seasonalChipLabel}</span>
                      <svg className="fl-tel-seasonal-toggle-caret" width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M4.2 6.2 8 10l3.8-3.8" />
                      </svg>
                    </button>
                  )}
                  <button
                    type="button"
                    className="fl-tel-flip-all"
                    onClick={toggleAllFlipped}
                  >
                    {allFlipped ? '全部翻回' : '全部翻面'}
                  </button>
                </div>
              </div>

              {visibleSeasonalHonors.length > 0 && (
                <div className="fl-tel-seasonal-strip" aria-label="限定纪念荣誉">
                  {visibleSeasonalHonors.map((honor, idx) => {
                    const d = honor.unlocked_at ? new Date(honor.unlocked_at * 1000) : null
                    const dateLabel = d && !Number.isNaN(d.getTime())
                      ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
                      : ''
                    return (
                      <div key={honor.id} className="fl-tel-seasonal-badge">
                        <span className="fl-tel-seasonal-emblem" aria-hidden="true">
                          <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
                            <path d="M8 1.25c.42 3.12 1.63 5.33 6.75 6.75-5.12 1.42-6.33 3.63-6.75 6.75-.42-3.12-1.63-5.33-6.75-6.75 5.12-1.42 6.33-3.63 6.75-6.75Z" />
                          </svg>
                        </span>
                        <div className="fl-tel-seasonal-main">
                          <div className="fl-tel-seasonal-title-row">
                            <span className="fl-tel-seasonal-code dot-num">{honor.code || 'LIMITED'}</span>
                            <strong className="fl-tel-seasonal-title">{honor.title}</strong>
                            <span className="fl-tel-seasonal-pill">限定纪念</span>
                            {dateLabel && <span className="fl-tel-seasonal-date dot-num">{dateLabel}</span>}
                          </div>
                          {(honor.desc || honor.note) && (
                            <p className="fl-tel-seasonal-desc">
                              {honor.desc || honor.note}
                            </p>
                          )}
                        </div>
                        <div className="fl-tel-seasonal-actions">
                          {honor.id === activeSeasonalId && <SeasonalHonorBannerAction honorId={honor.id} />}
                          {idx === 0 && (
                            <button
                              type="button"
                              className="fl-tel-seasonal-fold"
                              aria-label="收起限定纪念"
                              data-tooltip="收起至顶部胶囊"
                              onClick={collapseSeasonalDrawer}
                            >
                              <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                <path d="M4.2 10 8 6.2 11.8 10" />
                              </svg>
                            </button>
                          )}
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}

              <div className="fl-tel-ach-grid">
                {safeAchievements.map((ach) => {
                  const tier = Math.max(0, Math.min(4, ach.tier ?? (ach.unlocked ? 1 : 0)))
                  const flipped = Boolean(flippedIds[ach.id])
                  const flipAnim = flipAnims[ach.id]
                  const isMax = tier >= (ach.max_tier ?? 4)
                  const labels = ach.threshold_labels || (ach.thresholds || []).map((t) => formatNum(t))
                  return (
                    <button
                      key={ach.id}
                      type="button"
                      className={`fl-tel-plaque tier-${tier}${flipped ? ' is-flipped' : ''}${flipAnim ? ` is-anim-${flipAnim}` : ''}`}
                      aria-pressed={flipped}
                      data-tooltip={!flipped && !flipAnim ? (ach.desc || undefined) : undefined}
                      aria-label={`${ach.title}，${ach.desc || ''}，当前${ach.tier_label || '未点亮'}，${ach.progress}，点击翻面查看下一阶进度`}
                      onPointerMove={(e) => {
                        if (flipAnim || reducedMotion || e.pointerType === 'touch') return
                        const el = e.currentTarget
                        const rect = el.getBoundingClientRect()
                        if (rect.width <= 0 || rect.height <= 0) return
                        const nx = Math.max(-1, Math.min(1, ((e.clientX - rect.left) / rect.width) * 2 - 1))
                        const ny = Math.max(-1, Math.min(1, ((e.clientY - rect.top) / rect.height) * 2 - 1))
                        el.style.setProperty('--plaque-rx', `${(-ny * 5.2).toFixed(2)}deg`)
                        el.style.setProperty('--plaque-ry', `${(nx * 6.0).toFixed(2)}deg`)
                        el.style.setProperty('--plaque-gx', `${((nx + 1) * 50).toFixed(1)}%`)
                        el.style.setProperty('--plaque-gy', `${((ny + 1) * 50).toFixed(1)}%`)
                        if (!el.classList.contains('is-tilting')) el.classList.add('is-tilting')
                      }}
                      onPointerLeave={(e) => {
                        const el = e.currentTarget
                        el.classList.remove('is-tilting')
                        el.style.removeProperty('--plaque-rx')
                        el.style.removeProperty('--plaque-ry')
                      }}
                      onPointerCancel={(e) => {
                        const el = e.currentTarget
                        el.classList.remove('is-tilting')
                        el.style.removeProperty('--plaque-rx')
                        el.style.removeProperty('--plaque-ry')
                      }}
                      onClick={(e) => {
                        e.currentTarget.classList.remove('is-tilting')
                        e.currentTarget.style.removeProperty('--plaque-rx')
                        e.currentTarget.style.removeProperty('--plaque-ry')
                        togglePlaqueFlip(ach.id)
                      }}
                    >
                      <span className="fl-tel-plaque-inner" onAnimationEnd={() => clearFlipAnim(ach.id)}>
                        {/* Front: Sculpted Metallic Racing Nameplate */}
                        <span className="fl-tel-plaque-face fl-tel-plaque-front">
                          <span className="fl-tel-ach-top">
                            <i className="fl-tel-ach-led" aria-hidden="true" />
                            <span className="fl-tel-ach-code">{ach.code}</span>
                            <span className="fl-tel-ach-tier-pill">
                              {tier > 0 ? `${ach.tier_roman} · ${ach.tier_label}` : '未点亮'}
                            </span>
                          </span>
                          <strong className="fl-tel-ach-title">{ach.title}</strong>
                          <span className="fl-tel-ach-bottom">
                            <small className="fl-tel-ach-val dot-num">
                              {formatNum(ach.value ?? 0)} {ach.unit || ''}
                            </small>
                            <span className="fl-tel-ach-pips" aria-hidden="true">
                              {[1, 2, 3, 4].map((step) => (
                                <i
                                  key={step}
                                  className={`fl-tel-ach-pip pip-${step}${tier >= step ? ' is-lit' : ''}`}
                                />
                              ))}
                            </span>
                          </span>
                          <span className="fl-tel-flip-cue" aria-hidden="true">
                            <svg width="11" height="11" viewBox="0 0 16 16" fill="none">
                              <path d="M12.5 6.8A4.8 4.8 0 1 0 11 11.4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                              <path d="M12.8 3.6v3.3H9.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                            </svg>
                          </span>
                        </span>

                        {/* Back: Next-Tier Progress & Complete 4-Tier Route */}
                        <span className="fl-tel-plaque-face fl-tel-plaque-back">
                          <span className="fl-tel-back-head">
                            <span className="fl-tel-back-next">
                              {isMax
                                ? 'MAX · 已征服全 4 阶'
                                : `下阶 · ${ach.next_tier_roman} ${ach.next_tier_label}`}
                            </span>
                            <span className="fl-tel-back-ret" aria-hidden="true">↺</span>
                          </span>
                          {ach.desc && <span className="fl-tel-back-desc">{ach.desc}</span>}
                          <span className="fl-tel-back-stat dot-num">
                            {isMax
                              ? `${formatNum(ach.value ?? 0)} ${ach.unit || ''}`
                              : `${formatNum(ach.value ?? 0)} / ${formatNum(ach.next_target ?? 0)} ${ach.unit || ''} · 差 ${formatNum(ach.remaining ?? 0)}`}
                          </span>
                          <span className="fl-tel-back-bar" aria-hidden="true">
                            <i
                              style={{
                                width: `${Math.max(
                                  isMax ? 100 : 3,
                                  Math.min(100, clampDisplayPct(ach.progress_pct, ach.remaining, isMax)),
                                )}%`,
                              }}
                            />
                          </span>
                          <span className="fl-tel-back-steps dot-num" aria-hidden="true">
                            {TIER_ROMANS.map((rom, idx) => {
                              const stepNum = idx + 1
                              const done = tier >= stepNum
                              const isNext = !isMax && tier + 1 === stepNum
                              return (
                                <span
                                  key={rom}
                                  className={`fl-tel-back-step step-${stepNum}${done ? ' is-done' : ''}${isNext ? ' is-next' : ''}`}
                                >
                                  <b>{rom}</b>
                                  <em>{labels[idx] || ''}</em>
                                </span>
                              )
                            })}
                          </span>
                        </span>
                      </span>
                    </button>
                  )
                })}
              </div>
            </SpotlightCard>
          </div>
          </>
        ) : null}
      </div>
    </section>
  )
}
