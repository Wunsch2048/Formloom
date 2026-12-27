import { useEffect, useRef, useState } from 'react'
import { api, chooseDataLocation, dataLocation, migrateDataLocation, openDataFolder } from './api'
import type { DataLocation } from './api'
import { Info } from './controls'
import { Switch } from './ui'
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
  ['vehicles', '车模与车辆缩略图'],
  ['editor', '编辑器缩略图'],
  ['replay', '旧失败或中止任务的过程帧'],
] as const
type Kind = (typeof groups)[number][0]
type Plan = { plan: string; groups: Record<Kind, Group> }
type Cleanup = { freed_bytes: number; removed_files: number; skipped_files: number }
const usageRows = [
  ['documents', '工程、资产与贴图库'],
  ['deliveries', '内部导出与摆位'],
  ['generation', '生成与回放'],
  ['cache', '可重建缓存'],
  ['diagnostics', '诊断记录'],
] as const

function size(bytes: number | null | undefined) {
  if (bytes == null) return '—'
  if (!bytes) return '0 B'
  const units = ['B', 'KiB', 'MiB', 'GiB']
  const power = Math.min(3, Math.floor(Math.log(bytes) / Math.log(1024)))
  return `${Number((bytes / 1024 ** power).toFixed(power ? 1 : 0))} ${units[power]}`
}

function lines(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

export function StorageSettings({ active }: { active: boolean }) {
  const { upgradeDataTarget, dismissUpgradeDataTarget, jobs, getExitWork, capabilityReady, editorWorkspace, workspaceRecovery } = useApp()
  const confirmation = useRef<HTMLDivElement>(null)
  const [usage, setUsage] = useState<Usage | null>(null)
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
  const [selection, setSelection] = useState<Kind[]>([])
  const [working, setWorking] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [refresh, setRefresh] = useState(0)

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
    void dataLocation().then(value => {
      if (here) { setLocation(value); setLocationError('') }
    }).catch(problem => { if (here) setLocationError(lines(problem)) })
    void api<Usage>('/storage').then(value => {
      if (here) {
        setUsage(value)
        setError('')
      }
    }).catch(problem => { if (here) setError(lines(problem)) })
    return () => { here = false }
  }, [active, refresh])
  async function chooseTarget() {
    if (choosing || moving || restarting) return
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
        if (win.__FORMLOOM_MODELS_INSTALLING__) risks.push('正在补装本地 AI 抠图模型')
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

  const previewCleanup = async () => {
    setWorking(true)
    setNotice('')
    setError('')
    try {
      const result = await api<Plan>('/storage/cleanup/preview', {})
      setPreview(result)
      setSelection(groups.filter(([key]) => result.groups[key].files > 0 && key !== 'replay').map(([key]) => key))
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
      setRefresh(value => value + 1)
    } catch (problem) {
      setError(lines(problem))
      setPreview(null)
    } finally { setWorking(false) }
  }
  const cleanSize = selection.reduce((total, key) => total + (preview?.groups[key].bytes ?? 0), 0)

  return (
    <div className="panel fl-settings-panel fl-storage-panel" aria-label="存储管理">
      <div className="section-head">
        <span className="section-title">存储管理</span>
        <span className="section-meta dot-num">{usage ? `业务数据 ${size(usage.total_bytes)}` : '—'}</span>
      </div>
      <div className="ctrl-card">
        {usage && <>
          <div className="fl-storage-sizes">
            {usageRows.map(([key, label]) => <div className="toggle-row" key={key}>
              <span className="ctrl-label">{label}</span>
              <span className="dot-num">{size(usage.categories[key] ?? 0)}</span>
            </div>)}
            <div className="toggle-row"><span className="ctrl-label">安装程序</span><span className="dot-num">{size(usage.program_bytes)}</span></div>
            <div className="toggle-row"><span className="ctrl-label">界面数据</span><span className="dot-num">{size(usage.webview_bytes)}</span></div>
          </div>
        </>}
        {(location || usage) && <div className="toggle-row fl-storage-path"><span className="ctrl-label">数据目录</span>
          <span className="text-muted">{location?.path || usage?.data_path}</span></div>}
        <div className="fl-storage-actions">
          <button type="button" className="btn-secondary" onClick={() => void openDataFolder().catch(problem => setError(lines(problem)))}>打开数据目录</button>
          {location && (() => {
            const migrateDisabled = !location.migration_available || location.source === 'environment' || choosing || moving || restarting || working
            const migrateTip =
              location.source === 'environment'
                ? '当前数据目录由环境变量指定，请在启动配置中更改'
                : !location.migration_available
                  ? '当前运行环境不支持在线迁移数据目录'
                  : moving || restarting
                    ? '正在迁移并准备重启服务…'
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
                迁移数据目录
              </button>
            )
          })()}
          <button type="button" className="btn-secondary" disabled={working || moving || restarting} onClick={() => setRefresh(value => value + 1)}>刷新</button>
          {(() => {
            const previewDisabled = working || choosing || !!target || moving || restarting || !usage
            const previewTip =
              target
                ? '请先完成或取消当前的数据目录迁移确认'
                : moving || restarting
                  ? '正在迁移数据目录…'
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
        {target && <div ref={confirmation} tabIndex={-1} role="group" className="fl-storage-preview" aria-label="确认迁移数据目录">
          <div className="toggle-row fl-storage-path"><span className="ctrl-label">迁移到</span><span>{target}</span></div>
          <p className="fl-storage-status">确认后开始复制工程、资产和成品。请选空文件夹。完成后自动重启，原目录保留。</p>
          {migrationError && <p className="fl-storage-status" role="alert">{migrationError}</p>}
          <div className="fl-storage-actions">
            <button className="btn-secondary" type="button" disabled={moving} onClick={() => { setTarget(null); setMigrationError('') }}>取消</button>
            <button className="btn-primary" type="button" disabled={moving} onClick={() => void moveData()}>
              {moving ? '迁移中…' : '迁移并重启'}</button>
          </div>
        </div>}
        {preview && <div className="fl-storage-preview" aria-label="清理预览">
          <div className="toggle-row">
            <span className="ctrl-label studio-inline">清理预览
              <Info text="近期使用的缓存会保留。只可清理可重建缓存，以及七天前未被工程或草稿引用的失败日志对应过程帧。原图、工程、成品和编辑原图均保留。" />
            </span>
            <span className="dot-num">预计释放 {size(cleanSize)}</span>
          </div>
          {groups.map(([key, label]) => {
            const group = preview.groups[key]
            return <div className="toggle-row" key={key}>
              <span className="ctrl-label">{label}</span>
              <span className="fl-storage-amount"><span className="dot-num">{group.files} 项 · {size(group.bytes)}</span>
                <Switch label={label} checked={selection.includes(key)} disabled={working || !group.files}
                  onChange={on => setSelection(current => on ? [...current, key] : current.filter(item => item !== key))} />
              </span>
            </div>
          })}
          <div className="fl-storage-actions">
            <button type="button" className="btn-secondary" disabled={working} onClick={() => setPreview(null)}>取消</button>
            <button type="button" className="btn-primary" disabled={working || !selection.length} onClick={() => void clean()}>{working ? '清理中…' : '确认清理'}</button>
          </div>
        </div>}
        {error && <div role="alert" className="fl-storage-status">{error}</div>}
        {notice && <div role="status" className="fl-storage-status">{notice}</div>}
      </div>
    </div>
  )
}
