import { useEffect, useMemo, useRef, useState } from 'react'
import { api, chooseDataLocation, dataLocation, migrateDataLocation, openDataFolder } from './api'
import type { DataLocation } from './api'
import {
  describeAiModelsInstall,
  fetchAiModelsStatus,
  runInstallAiModels,
  runUninstallAiModels,
  type AiModelsProgress,
  type AiModelsStatus,
} from './aiModels'
import { Info } from './controls'
import { Seg, Switch } from './ui'
import { SmoothCollapse } from './motion/MicroPrimitives'
import { activeJob, jobState, useApp } from './store'
import type { Data } from './types'

type Usage = {
  data_path: string
  total_bytes: number
  program_bytes: number | null
  webview_bytes: number | null
  categories: Partial<Record<string, number>>
}

type Group = { bytes: number; files: number }

const groups = [
  ['vehicles', '车模与展厅缓存', '3D 车模、车辆缩略图与原厂壳投影，按需自动重建'],
  ['portrait_cache', '立绘预处理缓存', '立绘内容哈希与初始化加速缓存，二次生图按需重建'],
  ['editor', '编辑器与库索引缓存', '编辑器缩略图、孤立快照与双库索引缓存'],
  ['diagnostics', '历史运行日志与诊断', '旧服务日志、加载记录与崩溃诊断文件'],
  ['replay', '旧失败或中止任务的过程帧', '未被工程引用的旧失败/中止立绘中间回放帧'],
] as const

type Kind = (typeof groups)[number][0]
type Plan = { plan: string; include_recent?: boolean; groups: Record<Kind, Group> }
type Cleanup = { freed_bytes: number; removed_files: number; skipped_files: number }

interface StorageTreemapItem {
  key: string
  label: string
  short: string
  desc: string
  bytes: number
  share: number
  tone: number
  cleanable?: boolean
  cleanKind?: Kind
}

interface TreemapRect extends StorageTreemapItem {
  x: number
  y: number
  w: number
  h: number
}

const STORAGE_CAT_ORDER = [
  'vehicle_cache',
  'portrait_cache',
  'editor_cache',
  'diagnostics',
  'assets',
  'library_data',
  'deliveries',
] as const

const STORAGE_CAT_META: Record<
  string,
  { label: string; short: string; desc: string; tone: number; cleanable?: boolean; cleanKind?: Kind }
> = {
  vehicle_cache: {
    label: '车模与展厅缓存',
    short: '车模缓存',
    desc: '3D 车模、缩略图与车壳投影缓存，可安全清理并按需重建',
    tone: 0,
    cleanable: true,
    cleanKind: 'vehicles',
  },
  portrait_cache: {
    label: '立绘预处理缓存',
    short: '立绘缓存',
    desc: '立绘引擎内容哈希与初始化加速缓存，清理后按需自动重建',
    tone: 1,
    cleanable: true,
    cleanKind: 'portrait_cache',
  },
  editor_cache: {
    label: '编辑器与库索引缓存',
    short: '索引缓存',
    desc: '编辑器缩略图、孤立缓存与涂装/贴图库加速索引，可安全清理',
    tone: 2,
    cleanable: true,
    cleanKind: 'editor',
  },
  diagnostics: {
    label: '运行日志与诊断',
    short: '日志诊断',
    desc: '运行日志、加载记录与故障诊断记录，可安全清理历史文件',
    tone: 4,
    cleanable: true,
    cleanKind: 'diagnostics',
  },
  assets: {
    label: '导入原图与工程资产',
    short: '原图资产',
    desc: '导入的原图素材、抠图修订与已保存的编辑原图，自动保护不误删',
    tone: 0,
  },
  library_data: {
    label: '工程、涂装与贴图库',
    short: '工程与库',
    desc: '痛车工程记录、涂装草稿与贴图库本地数据库，自动保护不误删',
    tone: 2,
  },
  deliveries: {
    label: '生成成品与导出交付',
    short: '成品交付',
    desc: '立绘与车标成品、导出交付与过程回放（仅旧失败过程帧可清理）',
    tone: 3,
  },
  model_cache: {
    label: 'AI 模型下载缓存',
    short: '模型缓存',
    desc: '在线补装本地 AI 抠图模型时保留的离线压缩包，可在下方可选组件中一并清理',
    tone: 1,
  },
  runtime_cache: {
    label: '运行环境离线包缓存',
    short: '运行包缓存',
    desc: '安装或修复基础运行环境时暂存的离线包（卸载 AI 模型时不会删除）',
    tone: 3,
  },
}

function size(rawBytes: number | null | undefined) {
  if (rawBytes == null || !Number.isFinite(rawBytes)) return '—'
  const b = Math.max(0, rawBytes)
  if (!b) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const power = Math.min(units.length - 1, Math.floor(Math.log(b) / Math.log(1024)))
  const value = b / 1024 ** power
  const digits = power === 0 ? 0 : power >= 3 ? 2 : value >= 100 ? 0 : 1
  return `${Number(value.toFixed(digits))} ${units[power]}`
}

function formatSharePct(share: number): string {
  if (!Number.isFinite(share) || share <= 0) return '0%'
  if (share < 1) return '<1%'
  return `${Math.round(share)}%`
}

/** Standard Bruls-Huizing-van Wijk Squarified Treemap layout (zero deps, aspect-ratio balanced) */
function layoutSquarifiedTreemap(
  items: StorageTreemapItem[],
  width: number,
  height: number,
): TreemapRect[] {
  if (!items.length || width <= 0 || height <= 0) return []
  const totalBytes = items.reduce((acc, it) => acc + Math.max(0, it.bytes), 0)
  if (totalBytes <= 0) return []

  const floorWeight = items.length > 1 ? totalBytes * 0.018 : 0
  const weighted = items.map((item) => ({
    item,
    weight: Math.max(item.bytes, floorWeight),
  }))
  const totalWeight = weighted.reduce((acc, w) => acc + w.weight, 0)
  const totalArea = width * height
  const nodes = weighted
    .map((w) => ({ item: w.item, area: (w.weight / totalWeight) * totalArea }))
    .sort((a, b) => b.area - a.area)

  const worstRatio = (row: Array<{ area: number }>, side: number): number => {
    if (!row.length || side <= 0) return Infinity
    let sum = 0
    let maxA = 0
    let minA = Infinity
    for (const r of row) {
      sum += r.area
      if (r.area > maxA) maxA = r.area
      if (r.area < minA) minA = r.area
    }
    if (sum <= 0 || minA <= 0) return Infinity
    const s2 = side * side
    const sum2 = sum * sum
    return Math.max((s2 * maxA) / sum2, sum2 / (s2 * minA))
  }

  const out: TreemapRect[] = []
  let x = 0
  let y = 0
  let w = width
  let h = height
  let idx = 0

  while (idx < nodes.length && w > 0 && h > 0) {
    const horizontalStrip = w >= h
    const shortSide = Math.min(w, h)
    const row: typeof nodes = [nodes[idx++]]
    let curWorst = worstRatio(row, shortSide)

    while (idx < nodes.length) {
      const candidate = [...row, nodes[idx]]
      const nextWorst = worstRatio(candidate, shortSide)
      if (nextWorst <= curWorst) {
        row.push(nodes[idx++])
        curWorst = nextWorst
      } else {
        break
      }
    }

    const rowArea = row.reduce((acc, r) => acc + r.area, 0)
    if (horizontalStrip) {
      const stripW = h > 0 ? Math.min(w, rowArea / h) : 0
      let cy = y
      for (let i = 0; i < row.length; i++) {
        const isLast = i === row.length - 1
        const bh = isLast ? Math.max(0, y + h - cy) : stripW > 0 ? row[i].area / stripW : 0
        out.push({ ...row[i].item, x, y: cy, w: stripW, h: bh })
        cy += bh
      }
      x += stripW
      w = Math.max(0, w - stripW)
    } else {
      const stripH = w > 0 ? Math.min(h, rowArea / w) : 0
      let cx = x
      for (let i = 0; i < row.length; i++) {
        const isLast = i === row.length - 1
        const bw = isLast ? Math.max(0, x + w - cx) : stripH > 0 ? row[i].area / stripH : 0
        out.push({ ...row[i].item, x: cx, y, w: bw, h: stripH })
        cx += bw
      }
      y += stripH
      h = Math.max(0, h - stripH)
    }
  }

  return out
}

const STORAGE_SNAP_KEY = 'formloom.storage.snap.v1'

function readStorageSnapshot(): { usage?: Usage; modelsStatus?: AiModelsStatus } | null {
  try {
    const raw = localStorage.getItem(STORAGE_SNAP_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

function writeStorageSnapshot(patch: { usage?: Usage; modelsStatus?: AiModelsStatus }): void {
  try {
    const prev = readStorageSnapshot() ?? {}
    localStorage.setItem(STORAGE_SNAP_KEY, JSON.stringify({ ...prev, ...patch }))
  } catch {}
}

function lines(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

export function StorageSettings({ active }: { active: boolean }) {
  const {
    upgradeDataTarget,
    dismissUpgradeDataTarget,
    jobs,
    getExitWork,
    capabilityReady,
    editorWorkspace,
    workspaceRecovery,
    applyInstallMode,
    retryModels,
    setSettings,
    notify,
  } = useApp()
  const initialSnap = useMemo(() => readStorageSnapshot(), [])
  const confirmation = useRef<HTMLDivElement>(null)
  const previewPanelRef = useRef<HTMLDivElement>(null)
  const treemapStageRef = useRef<HTMLDivElement | null>(null)
  const [usage, setUsage] = useState<Usage | null>(() => initialSnap?.usage ?? null)
  const [usageLoading, setUsageLoading] = useState(false)
  const [hoverKey, setHoverKey] = useState<string | null>(null)
  const [treemapSize, setTreemapSize] = useState<{ w: number; h: number }>({ w: 0, h: 156 })
  const [location, setLocation] = useState<DataLocation | null>(null)
  const [locationError, setLocationError] = useState('')
  const [pickedTarget, setPickedTarget] = useState<string | null>(null)
  const target = pickedTarget ?? upgradeDataTarget
  function setTarget(path: string | null) {
    dismissUpgradeDataTarget()
    setPickedTarget(path)
  }
  const [choosing, setChoosing] = useState(false)
  const [moving, setMoving] = useState(false)
  const [migrationError, setMigrationError] = useState('')
  const [restarting, setRestarting] = useState(false)
  const [preview, setPreview] = useState<Plan | null>(null)
  const [includeRecent, setIncludeRecent] = useState(false)
  const [selection, setSelection] = useState<Kind[]>([])
  const [working, setWorking] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [refresh, setRefresh] = useState(0)

  // 可选组件：本地 AI 抠图模型（IS-Net + SAM）双向装卸状态
  const [modelsStatus, setModelsStatus] = useState<AiModelsStatus | null>(() => initialSnap?.modelsStatus ?? null)
  const [modelsBusy, setModelsBusy] = useState(false)
  const [modelsProg, setModelsProg] = useState<AiModelsProgress | null>(null)
  const [uninstallOpen, setUninstallOpen] = useState(false)
  const [uninstallMode, setUninstallMode] = useState<'minimal' | 'handdraw'>('minimal')
  const [removeModelCache, setRemoveModelCache] = useState(true)

  function showConfirmation() {
    confirmation.current?.focus({ preventScroll: true })
    confirmation.current?.scrollIntoView({ block: 'center', behavior: 'instant' })
  }

  const usageReady = !!usage
  useEffect(() => {
    if (active && target) showConfirmation()
  }, [active, target, usageReady])

  useEffect(() => {
    if (!active) return
    let here = true
    setUsageLoading(true)
    void dataLocation().then((value) => {
      if (here) { setLocation(value); setLocationError('') }
    }).catch((problem) => { if (here) setLocationError(lines(problem)) })
    void api<Usage>(refresh > 0 ? '/storage?force=1' : '/storage').then((value) => {
      if (here) {
        setUsage(value)
        writeStorageSnapshot({ usage: value })
        setError('')
      }
    }).catch((problem) => { if (here) setError(lines(problem)) })
      .finally(() => { if (here) setUsageLoading(false) })
    void fetchAiModelsStatus().then((st) => {
      if (here && st) {
        setModelsStatus(st)
        writeStorageSnapshot({ modelsStatus: st })
      }
    })
    return () => { here = false }
  }, [active, refresh])

  useEffect(() => {
    const onModelsChanged = (ev: Event) => {
      const detail = (ev as CustomEvent<AiModelsStatus | null>).detail
      if (detail) {
        setModelsStatus(detail)
        setRefresh((v) => v + 1)
      } else {
        void fetchAiModelsStatus().then((st) => {
          if (st) setModelsStatus(st)
        })
      }
    }
    window.addEventListener('formloom:ai-models-changed', onModelsChanged)
    return () => window.removeEventListener('formloom:ai-models-changed', onModelsChanged)
  }, [])

  useEffect(() => {
    const el = treemapStageRef.current
    if (!el || !active) return
    const sync = () => {
      const w = Math.max(0, Math.floor(el.clientWidth - 6))
      const h = Math.max(0, Math.floor(el.clientHeight - 6)) || 150
      setTreemapSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }))
    }
    sync()
    if (typeof ResizeObserver === 'undefined') return
    const obs = new ResizeObserver(sync)
    obs.observe(el)
    return () => obs.disconnect()
  }, [active, usageReady])

  const treemap = useMemo(() => {
    if (!usage) {
      return {
        items: [] as StorageTreemapItem[],
        legendItems: [] as StorageTreemapItem[],
        rects: [] as TreemapRect[],
        totalBytes: 0,
      }
    }
    const entries: Array<[string, number]> = []
    const seen = new Set<string>()
    for (const key of STORAGE_CAT_ORDER) {
      const val = Number(usage.categories[key] ?? 0)
      seen.add(key)
      entries.push([key, Number.isFinite(val) && val > 0 ? val : 0])
    }
    for (const [key, raw] of Object.entries(usage.categories)) {
      if (seen.has(key)) continue
      const val = Number(raw ?? 0)
      if (Number.isFinite(val) && val > 0) entries.push([key, val])
    }
    const sumBytes = entries.reduce((acc, [, v]) => acc + v, 0)
    const totalBytes = Math.max(sumBytes, Number.isFinite(usage.total_bytes) ? usage.total_bytes : 0)
    const allItems: StorageTreemapItem[] = entries
      .map(([key, b], idx) => {
        const meta = STORAGE_CAT_META[key] ?? {
          label: key,
          short: key.slice(0, 6),
          desc: '本地业务数据分类',
          tone: idx % 5,
        }
        return {
          key,
          label: meta.label,
          short: meta.short,
          desc: meta.desc,
          bytes: b,
          share: totalBytes > 0 ? (b / totalBytes) * 100 : 0,
          tone: meta.tone,
          cleanable: meta.cleanable,
          cleanKind: meta.cleanKind,
        }
      })
      .sort((a, b) => b.bytes - a.bytes)
    const items = allItems.filter((it) => it.bytes > 0)
    const layoutW = treemapSize.w > 0 ? treemapSize.w : 680
    const layoutH = treemapSize.h > 0 ? treemapSize.h : 150
    const rects = layoutSquarifiedTreemap(items, layoutW, layoutH)
    return { items, legendItems: allItems, rects, totalBytes }
  }, [usage, treemapSize.w, treemapSize.h])

  async function chooseTarget() {
    if (choosing || moving || restarting || modelsBusy) return
    setChoosing(true)
    setError('')
    setNotice('')
    setMigrationError('')
    try {
      const path = await chooseDataLocation()
      if (path) {
        if (path === target) showConfirmation()
        setTarget(path)
        setPreview(null)
        setUninstallOpen(false)
      }
    } catch (problem) { setError(lines(problem)) }
    finally { setChoosing(false) }
  }

  async function moveData() {
    if (!target || moving) return
    setMoving(true)
    setMigrationError('')
    try {
      const win = window as Data
      const collectClientRisks = () => {
        const risks: string[] = []
        const running = jobs.filter((j) => activeJob(jobState(j.row)))
        if (running.length > 0) risks.push(`当前有 ${running.length} 个生成任务正在运行`)
        if (win.__FORMLOOM_PATCH_RUNNING__) risks.push('局部补画任务正在运行')
        if (win.__FORMLOOM_MODELS_INSTALLING__) risks.push('正在维护本地 AI 抠图模型')
        if (workspaceRecovery) risks.push('存在尚未处理的异常关闭恢复提示')
        if (win.__FORMLOOM_ARTWORK_DIRTY__) risks.push('抠图配色尚有未应用的修改')
        if (win.__FORMLOOM_PATCH_DIRTY__) risks.push('局部精修尚有未提交的选区')
        if (win.__FORMLOOM_EDITOR_DIRTY__ || editorWorkspace?.dirty) risks.push('贴图编辑器尚有未保存的图层修改')
        if (win.__FORMLOOM_LIVERY3D_DIRTY__) risks.push('涂装编辑器尚有未保存的漆面或图层修改')
        if (win.__FORMLOOM_EDITOR_RECOVERY_PENDING__) risks.push('贴图编辑器尚有待恢复的贴图')
        return risks
      }
      const risks = collectClientRisks()
      if (capabilityReady) {
        const [work, liveJobs] = await Promise.all([
          getExitWork(),
          api<Data[]>('/jobs').catch(() => null),
        ])
        if (work.projects || work.controls) {
          risks.push('有工程修改尚未保存')
        }
        if (work.documents && !win.__FORMLOOM_EDITOR_DIRTY__ && !editorWorkspace?.dirty) {
          risks.push('贴图编辑器有尚未保存为草稿的内容')
        }
        if (Array.isArray(liveJobs)) {
          const runningRemote = liveJobs.filter((row) => activeJob(jobState(row))).length
          if (runningRemote > 0 && !risks.some((r) => r.includes('生成任务正在运行'))) {
            risks.push(`后台尚有 ${runningRemote} 个任务正在运行`)
          }
        }
        for (const extra of collectClientRisks()) {
          if (!risks.includes(extra)) risks.push(extra)
        }
      }
      if (risks.length > 0) {
        setMigrationError('迁移数据目录会重启本机服务，请先保存未完成的修改或等待任务完成后再迁移：' + risks.join('；') + '。')
        return
      }
      const result = await migrateDataLocation(target)
      setTarget(null)
      setRestarting(result.restart_required)
      setNotice('数据已复制到 ' + result.path + (result.restart_required ? '。织形即将重启并使用新目录。' : '。') + '旧目录已保留。')
    } catch (problem) { setMigrationError(lines(problem)) }
    finally { setMoving(false) }
  }

  const previewCleanup = async (opts?: { includeRecent?: boolean; focusKind?: Kind; preserveSelection?: boolean }) => {
    const nextIncludeRecent = opts?.includeRecent ?? includeRecent
    setWorking(true)
    setNotice('')
    setError('')
    setUninstallOpen(false)
    try {
      const result = await api<Plan>('/storage/cleanup/preview', { include_recent: nextIncludeRecent })
      setIncludeRecent(nextIncludeRecent)
      setPreview(result)
      const focusKind = opts?.focusKind
      if (focusKind) {
        // Explicit category click: ONLY select that category; if currently 0 cleanable, keep selection empty and explain (P1-08).
        if ((result.groups[focusKind]?.files ?? 0) > 0) {
          setSelection([focusKind])
        } else {
          setSelection([])
          const focusedLabel = groups.find(([k]) => k === focusKind)?.[1] || focusKind
          setNotice(
            `当前「${focusedLabel}」暂无可清理项${nextIncludeRecent ? '' : '（近 1 小时刚用过的缓存默认受保护，可打开右侧「包含近期使用」后勾选）'}`,
          )
        }
        window.requestAnimationFrame(() => {
          previewPanelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
        })
      } else if (opts?.preserveSelection) {
        // Recomputing with「包含近期使用」preserves user's chosen intersection without silently enabling unrelated categories (P1-08).
        setSelection((prev) => prev.filter((k) => (result.groups[k]?.files ?? 0) > 0))
      } else {
        setSelection(
          groups
            .filter(([key]) => (result.groups[key]?.files ?? 0) > 0 && key !== 'replay')
            .map(([key]) => key),
        )
      }
    } catch (problem) { setError(lines(problem)) }
    finally { setWorking(false) }
  }

  const clean = async () => {
    if (!preview || !selection.length) return
    setWorking(true)
    setError('')
    try {
      const result = await api<Cleanup>('/storage/cleanup', { plan: preview.plan, kinds: selection })
      setNotice(`已释放 ${size(result.freed_bytes)} · ${result.removed_files} 个文件${result.skipped_files ? ` · 跳过 ${result.skipped_files} 项` : ''}`)
      setPreview(null)
      setRefresh((value) => value + 1)
    } catch (problem) {
      setError(lines(problem))
      setPreview(null)
    } finally { setWorking(false) }
  }

  const installAiModelsFromStorage = async () => {
    if (modelsBusy || working || moving || restarting) return
    setModelsBusy(true)
    setError('')
    setNotice('')
    setUninstallOpen(false)
    setModelsProg({ phase: 'prepare', message: '正在准备补装本地 AI 抠图模型…', completed_bytes: 0, total_bytes: 0 })
    try {
      const next = await runInstallAiModels((p) => setModelsProg(p))
      setModelsStatus(next)
      applyInstallMode(next.mode)
      await retryModels()
      window.dispatchEvent(new CustomEvent('formloom:ai-models-changed', { detail: next }))
      setRefresh((v) => v + 1)
      const msg = '本地 AI 抠图模型已补装完成，抠图配色现已可用'
      setNotice(msg)
      notify(msg)
    } catch (problem) {
      setError('补装本地 AI 模型失败：' + lines(problem))
      void fetchAiModelsStatus().then((st) => { if (st) setModelsStatus(st) })
    } finally {
      setModelsBusy(false)
      setModelsProg(null)
    }
  }

  const uninstallAiModelsFromStorage = async () => {
    if (modelsBusy || working || moving || restarting) return
    const win = window as Data
    const running = jobs.filter((j) => activeJob(jobState(j.row)))
    if (running.length > 0 || win.__FORMLOOM_PATCH_RUNNING__) {
      setError('当前有生成或补画任务正在运行，请等待完成后再卸载本地 AI 模型。')
      return
    }
    if (win.__FORMLOOM_ARTWORK_DIRTY__) {
      setError('「抠图配色」尚有未应用的修改，请先应用或清空后再卸载本地 AI 模型。')
      return
    }
    const freedEstimate =
      (modelsStatus?.installed_bytes ?? modelsStatus?.unpacked_bytes ?? 0) +
      (removeModelCache ? (modelsStatus?.cache_bytes ?? 0) : 0)
    setModelsBusy(true)
    setError('')
    setNotice('')
    setModelsProg({ phase: 'remove', message: '正在释放句柄并卸载本地 AI 抠图模型…', completed_bytes: 0, total_bytes: 0 })
    try {
      const next = await runUninstallAiModels(
        { targetMode: uninstallMode, removeCache: removeModelCache },
        (p) => setModelsProg(p),
      )
      setModelsStatus(next)
      setUninstallOpen(false)
      applyInstallMode(next.mode)
      setSettings({
        workspaceMode: uninstallMode,
        simpleMode: uninstallMode === 'minimal',
        simpleModePreference: 'manual',
      })
      await retryModels()
      window.dispatchEvent(new CustomEvent('formloom:ai-models-changed', { detail: next }))
      setRefresh((v) => v + 1)
      const modeName = uninstallMode === 'handdraw' ? '纯手绘模式' : '极简模式'
      const msg = `已卸载本地 AI 抠图模型（约释放 ${size(freedEstimate)}）并切至${modeName}，随时可一键装回`
      setNotice(msg)
      notify(msg)
    } catch (problem) {
      setError('卸载本地 AI 模型失败：' + lines(problem))
      void fetchAiModelsStatus().then((st) => { if (st) setModelsStatus(st) })
    } finally {
      setModelsBusy(false)
      setModelsProg(null)
    }
  }

  const cleanSize = selection.reduce((total, key) => total + (preview?.groups[key]?.bytes ?? 0), 0)
  const previewDisabled = working || choosing || !!target || moving || restarting || modelsBusy || !usage
  const aiInstalledBytes = modelsStatus?.installed_bytes ?? (modelsStatus?.status === 'installed' ? (modelsStatus.unpacked_bytes ?? 0) : 0)
  const aiCacheBytes = modelsStatus?.cache_bytes ?? 0
  const aiHasInstalledFiles = Boolean(modelsStatus && (modelsStatus.status === 'installed' || aiInstalledBytes > 0))
  const aiModelBytes = modelsStatus?.unpacked_bytes ?? modelsStatus?.package_bytes ?? 388_366_146
  const aiProgPct =
    modelsProg && modelsProg.total_bytes > 0
      ? Math.min(100, Math.round((modelsProg.completed_bytes / modelsProg.total_bytes) * 100))
      : null

  return (
    <div className="panel fl-settings-panel fl-storage-panel" aria-label="存储管理">
      <div className="section-head">
        <span className="section-title studio-inline">
          存储管理
          <Info text="按 7 类常规业务数据及可选离线包缓存可视化展示本地磁盘占用比例；凡带斜纹的可清理区块均可点击直达清理预览，下方还支持按需卸载或补装本地 AI 抠图模型。" />
        </span>
        <span className="section-meta dot-num">
          {usage ? `业务数据 ${size(treemap.totalBytes)}` : usageLoading ? '统计中…' : '—'}
        </span>
      </div>
      <div className="ctrl-card">
        <div
          ref={treemapStageRef}
          className={`fl-storage-treemap-stage${hoverKey ? ' has-focus' : ''}`}
          aria-label="本地存储占用矩形树图"
          onMouseLeave={() => setHoverKey(null)}
        >
          {usageLoading && !usage ? (
            <div className="fl-storage-treemap-skeleton" aria-hidden="true">
              <span style={{ flex: 4.5 }} />
              <span style={{ flex: 2.8 }} />
              <span style={{ flex: 1.7 }} />
            </div>
          ) : treemap.rects.length > 0 ? (
            <div className="fl-storage-treemap-canvas">
              {treemap.rects.map((rect) => {
                const stageW = treemapSize.w > 0 ? treemapSize.w : 680
                const stageH = treemapSize.h > 0 ? treemapSize.h : 150
                const gap = 3
                const half = gap / 2
                const padL = rect.x <= 0.5 ? 0 : half
                const padT = rect.y <= 0.5 ? 0 : half
                const padR = rect.x + rect.w >= stageW - 0.5 ? 0 : half
                const padB = rect.y + rect.h >= stageH - 0.5 ? 0 : half
                const left = rect.x + padL
                const top = rect.y + padT
                const bw = Math.max(0, rect.w - padL - padR)
                const bh = Math.max(0, rect.h - padT - padB)
                const pctText = formatSharePct(rect.share)
                const sizeText = size(rect.bytes)
                const isFull = bw >= 126 && bh >= 72
                const isMedium = !isFull && ((bw >= 96 && bh >= 46) || (bw >= 72 && bh >= 64))
                const isNarrowMedium = isMedium && bw < 98
                const isCompact = !isFull && !isMedium && bw >= 48 && bh >= 24
                const densityClass = isFull ? 'is-full' : isMedium ? 'is-medium' : isCompact ? 'is-compact' : 'is-micro'
                const isHit = hoverKey === rect.key
                const isCleanableTile = Boolean(rect.cleanable)
                const tooltipText = `${rect.label} · ${sizeText}（占比 ${pctText}）— ${rect.desc}${isCleanableTile ? ' · 点击预览清理' : ''}`
                const tileContent = isFull ? (
                  <>
                    <span className="fl-storage-tm-top">
                      <span className="fl-storage-tm-name">{rect.label}</span>
                      <span className="fl-storage-tm-pct dot-num">{pctText}</span>
                    </span>
                    <span className="fl-storage-tm-bottom">
                      <strong className="fl-storage-tm-size dot-num">{sizeText}</strong>
                      {rect.cleanable && <span className="fl-storage-tm-tag">可清理</span>}
                    </span>
                  </>
                ) : isMedium ? (
                  <>
                    <span className="fl-storage-tm-name is-short">{rect.short}</span>
                    <span className={`fl-storage-tm-meta dot-num${isNarrowMedium ? ' is-stacked' : ''}`}>
                      <strong>{sizeText}</strong>
                      <span>{pctText}</span>
                    </span>
                  </>
                ) : isCompact ? (
                  <span className="fl-storage-tm-compact dot-num">
                    {bw >= 68 ? rect.short : pctText}
                  </span>
                ) : (
                  <span className="fl-storage-tm-micro-dot" aria-hidden="true" />
                )
                const commonClass = `fl-storage-tm-tile tone-${rect.tone} ${densityClass}${isCleanableTile ? ' is-cleanable is-clickable' : ''}${isHit ? ' is-hit' : ''}`
                const tileStyle = {
                  left: `${(left / stageW) * 100}%`,
                  top: `${(top / stageH) * 100}%`,
                  width: `${(bw / stageW) * 100}%`,
                  height: `${(bh / stageH) * 100}%`,
                }
                return isCleanableTile ? (
                  <button
                    key={rect.key}
                    type="button"
                    className={commonClass}
                    style={tileStyle}
                    disabled={previewDisabled}
                    data-tooltip={tooltipText}
                    aria-label={tooltipText}
                    onMouseEnter={() => setHoverKey(rect.key)}
                    onFocus={() => setHoverKey(rect.key)}
                    onBlur={() => setHoverKey(null)}
                    onClick={() => void previewCleanup({ focusKind: rect.cleanKind })}
                  >
                    {tileContent}
                  </button>
                ) : (
                  <div
                    key={rect.key}
                    className={commonClass}
                    style={tileStyle}
                    tabIndex={0}
                    data-tooltip={tooltipText}
                    aria-label={tooltipText}
                    onMouseEnter={() => setHoverKey(rect.key)}
                    onFocus={() => setHoverKey(rect.key)}
                    onBlur={() => setHoverKey(null)}
                  >
                    {tileContent}
                  </div>
                )
              })}
            </div>
          ) : (
            <div className="fl-storage-treemap-empty">
              <span>{error ? '暂无法读取存储占用分布' : '本地业务数据目录暂无占用记录'}</span>
            </div>
          )}
        </div>

        {usage && (
          <div className="fl-storage-treemap-foot">
            <div className="fl-storage-treemap-legend" onMouseLeave={() => setHoverKey(null)}>
              {treemap.legendItems.map((item) => {
                const isHit = hoverKey === item.key && item.bytes > 0
                const isEmpty = item.bytes <= 0
                const canTriggerClean = Boolean(item.cleanable && !isEmpty && !previewDisabled)
                return (
                  <button
                    key={item.key}
                    type="button"
                    className={`fl-storage-tm-chip tone-${item.tone}${item.cleanable ? ' is-cleanable' : ''}${isEmpty ? ' is-zero' : ''}${isHit ? ' is-hit' : ''}${canTriggerClean ? ' is-clickable' : ''}`}
                    data-tooltip={`${item.label}：${item.desc}${canTriggerClean ? '（点击预览清理）' : ''}`}
                    onMouseEnter={() => { if (!isEmpty) setHoverKey(item.key) }}
                    onFocus={() => { if (!isEmpty) setHoverKey(item.key) }}
                    onBlur={() => setHoverKey(null)}
                    onClick={canTriggerClean ? () => void previewCleanup({ focusKind: item.cleanKind }) : undefined}
                  >
                    <i className={`fl-storage-tm-swatch tone-${item.tone}${item.cleanable ? ' is-cleanable' : ''}`} aria-hidden="true" />
                    <span className="fl-storage-tm-chip-name">{item.short}</span>
                    <strong className="dot-num">{size(item.bytes)}</strong>
                    <small className="dot-num">{formatSharePct(item.share)}</small>
                  </button>
                )
              })}
            </div>
            {(usage.program_bytes != null || usage.webview_bytes != null) && (
              <span className="fl-storage-treemap-extra dot-num">
                {usage.program_bytes != null ? `安装程序 ${size(usage.program_bytes)}` : ''}
                {usage.program_bytes != null && usage.webview_bytes != null ? ' · ' : ''}
                {usage.webview_bytes != null ? `界面数据 ${size(usage.webview_bytes)}` : ''}
              </span>
            )}
          </div>
        )}

        {modelsStatus && (
          <div className="fl-storage-component-row">
            <div className="fl-storage-component-info">
              <div className="fl-storage-component-head">
                <span className="ctrl-label">可选组件 · 本地 AI 抠图模型</span>
                <span className={`fl-storage-component-pill${aiHasInstalledFiles ? ' is-installed' : ''}`}>
                  <i className="fl-storage-component-dot" aria-hidden="true" />
                  <span>
                    {modelsStatus.status === 'installed'
                      ? `已安装 · ${size(aiInstalledBytes)}`
                      : modelsStatus.status === 'incomplete'
                        ? `部分安装 · ${size(aiInstalledBytes)}`
                        : '未安装'}
                  </span>
                </span>
                {aiCacheBytes > 0 && (
                  <span className="section-meta dot-num">· 含下载包缓存 {size(aiCacheBytes)}</span>
                )}
              </div>
              <p className="fl-storage-component-desc">
                {aiHasInstalledFiles
                  ? 'IS-Net + SAM 本地抠图权重，仅「抠图配色」使用；切回极简或纯手绘模式时可随时卸载，需要时可一键装回。'
                  : describeAiModelsInstall(modelsStatus)}
              </p>
            </div>
            <div className="fl-storage-component-actions">
              {modelsStatus.status !== 'installed' && (
                <button
                  type="button"
                  className="btn-primary btn-compact"
                  disabled={modelsBusy || working || moving || restarting}
                  onClick={() => void installAiModelsFromStorage()}
                >
                  {modelsBusy ? '处理中…' : modelsStatus.status === 'incomplete' ? '补齐模型' : '一键补装'}
                </button>
              )}
              {aiHasInstalledFiles && (
                <button
                  type="button"
                  className="btn-secondary btn-compact"
                  disabled={modelsBusy || working || moving || restarting || !!target}
                  onClick={() => {
                    setPreview(null)
                    setError('')
                    setNotice('')
                    setUninstallOpen((v) => !v)
                  }}
                >
                  {uninstallOpen ? '收起' : '卸载模型'}
                </button>
              )}
            </div>
          </div>
        )}

        <SmoothCollapse open={Boolean(modelsBusy && modelsProg)}>
          {modelsBusy && modelsProg && (
            <div className="fl-storage-preview fl-storage-model-prog" role="status">
              <div className="toggle-row">
                <span className="ctrl-label">{modelsProg.message}</span>
                {aiProgPct !== null && <span className="dot-num">{aiProgPct}%</span>}
              </div>
              {aiProgPct !== null && (
                <div className="fl-storage-prog-track" aria-hidden="true">
                  <span className="fl-storage-prog-fill" style={{ width: `${aiProgPct}%` }} />
                </div>
              )}
            </div>
          )}
        </SmoothCollapse>

        <SmoothCollapse open={Boolean(uninstallOpen && aiHasInstalledFiles && !modelsBusy)}>
          {uninstallOpen && aiHasInstalledFiles && (
            <div className="fl-storage-preview" role="group" aria-label="确认卸载本地 AI 抠图模型">
              <div className="toggle-row">
                <span className="ctrl-label">卸载后切换工作区</span>
                <Seg<'minimal' | 'handdraw'>
                  value={uninstallMode}
                  onChange={setUninstallMode}
                  options={[
                    { value: 'minimal', label: '极简模式' },
                    { value: 'handdraw', label: '纯手绘模式' },
                  ]}
                />
              </div>
              <p className="fl-storage-status">
                仅移除 7 个官方 AI 抠图权重，立绘生图、车标字标、贴图与 3D 涂装编辑器均不受影响，也不会误删你的工程或自定义文件。
              </p>
              {aiCacheBytes > 0 && (
                <div className="toggle-row">
                  <span className="ctrl-label">同时删除本地模型下载缓存（{size(aiCacheBytes)}）</span>
                  <Switch
                    label="同时删除本地模型下载缓存"
                    checked={removeModelCache}
                    disabled={modelsBusy}
                    onChange={setRemoveModelCache}
                  />
                </div>
              )}
              <div className="fl-storage-actions">
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={modelsBusy}
                  onClick={() => setUninstallOpen(false)}
                >
                  取消
                </button>
                <button
                  type="button"
                  className="btn-primary"
                  disabled={modelsBusy}
                  onClick={() => void uninstallAiModelsFromStorage()}
                >
                  确认卸载（释放 {size(aiInstalledBytes + (removeModelCache ? aiCacheBytes : 0))}）
                </button>
              </div>
            </div>
          )}
        </SmoothCollapse>

        {(location || usage) && (
          <div className="toggle-row fl-storage-path">
            <span className="ctrl-label">数据目录</span>
            <span className="text-muted">{location?.path || usage?.data_path}</span>
          </div>
        )}
        <div className="fl-storage-actions">
          <button type="button" className="btn-secondary" onClick={() => void openDataFolder().catch((problem) => setError(lines(problem)))}>打开目录</button>
          {location && (() => {
            const migrateDisabled = !location.migration_available || location.source === 'environment' || choosing || moving || restarting || working || modelsBusy
            const migrateTip =
              location.source === 'environment'
                ? '当前数据目录由环境变量指定，请在启动配置中更改'
                : !location.migration_available
                  ? '当前运行环境不支持在线迁移数据目录'
                  : moving || restarting
                    ? '正在迁移并准备重启服务…'
                    : modelsBusy
                      ? '正在维护本地 AI 模型，请稍候再迁移'
                      : working
                        ? '正在清理缓存，请稍候再迁移'
                        : undefined
            return (
              <button
                type="button"
                className="btn-secondary"
                disabled={migrateDisabled}
                data-tooltip={migrateTip}
                onClick={() => void chooseTarget()}
              >
                迁移目录
              </button>
            )
          })()}
          <button type="button" className="btn-secondary" disabled={working || moving || restarting || modelsBusy} onClick={() => setRefresh((value) => value + 1)}>刷新</button>
          {(() => {
            const previewTip =
              target
                ? '请先完成或取消当前的数据目录迁移确认'
                : moving || restarting
                  ? '正在迁移数据目录…'
                  : modelsBusy
                    ? '正在维护本地 AI 模型…'
                    : !usage
                      ? '等待存储占用统计加载完成'
                      : undefined
            return (
              <button
                type="button"
                className="btn-primary"
                disabled={previewDisabled}
                data-tooltip={previewTip}
                onClick={() => void previewCleanup()}
              >
                预览可清理项
              </button>
            )
          })()}
        </div>
        {location?.source === 'environment' && <p className="fl-storage-status">当前数据目录由环境变量指定，请在启动配置中更改。</p>}
        {locationError && <p role="alert" className="fl-storage-status">{locationError}</p>}
        <SmoothCollapse open={Boolean(target)}>
          {target && (
            <div ref={confirmation} tabIndex={-1} role="group" className="fl-storage-preview" aria-label="确认迁移数据目录">
              <div className="toggle-row fl-storage-path"><span className="ctrl-label">迁移到</span><span>{target}</span></div>
              <p className="fl-storage-status">确认后开始复制工程、资产和成品。请选空文件夹。完成后自动重启，原目录保留。</p>
              {migrationError && <p className="fl-storage-status" role="alert">{migrationError}</p>}
              <div className="fl-storage-actions">
                <button className="btn-secondary" type="button" disabled={moving} onClick={() => { setTarget(null); setMigrationError('') }}>取消</button>
                <button className="btn-primary" type="button" disabled={moving} onClick={() => void moveData()}>
                  {moving ? '迁移中…' : '迁移并重启'}
                </button>
              </div>
            </div>
          )}
        </SmoothCollapse>
        <SmoothCollapse open={Boolean(preview)}>
          {preview && (
            <div ref={previewPanelRef} className="fl-storage-preview" aria-label="清理预览">
              <div className="toggle-row">
                <span className="ctrl-label studio-inline">
                  清理预览
                  <Info text="默认保留近 1 小时刚用过的车模缓存与 7 天内失败过程帧；开启右侧「包含近期使用」可立即释放全部可重建缓存。原图、工程、成品和数据库始终受保护。" />
                </span>
                <span className="fl-storage-preview-right">
                  <span className="fl-storage-recent-toggle">
                    <span className="section-meta">包含近期使用</span>
                    <Switch
                      label="包含近 1 小时刚用过的缓存"
                      checked={includeRecent}
                      disabled={working}
                      onChange={(next) => void previewCleanup({ includeRecent: next, preserveSelection: true })}
                    />
                  </span>
                  <span className="dot-num fl-storage-clean-sum">预计释放 {size(cleanSize)}</span>
                </span>
              </div>
              {groups.map(([key, label, hint]) => {
                const group = preview.groups[key] ?? { bytes: 0, files: 0 }
                return (
                  <div className="toggle-row" key={key}>
                    <span className="ctrl-label studio-inline">
                      {label}
                      <Info text={hint} />
                    </span>
                    <span className="fl-storage-amount">
                      <span className="dot-num">{group.files} 项 · {size(group.bytes)}</span>
                      <Switch
                        label={label}
                        checked={selection.includes(key)}
                        disabled={working || !group.files}
                        onChange={(on) => setSelection((current) => on ? [...current, key] : current.filter((item) => item !== key))}
                      />
                    </span>
                  </div>
                )
              })}
              <div className="fl-storage-actions">
                <button type="button" className="btn-secondary" disabled={working} onClick={() => setPreview(null)}>取消</button>
                <button type="button" className="btn-primary" disabled={working || !selection.length} onClick={() => void clean()}>
                  {working ? '清理中…' : '确认清理'}
                </button>
              </div>
            </div>
          )}
        </SmoothCollapse>
        {error && <div role="alert" className="fl-storage-status">{error}</div>}
        {notice && <div role="status" className="fl-storage-status">{notice}</div>}
      </div>
    </div>
  )
}
