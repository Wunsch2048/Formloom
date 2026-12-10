import { version as appVersion } from '../package.json'
import { Choice, Info, Range, SelectMenu, SliderReset } from './controls'
import { DiagnosticButton } from './DiagnosticButton'
import { ContributorPlaqueModal } from './ContributorPlaque'
import { describeAiModelsInstall, fetchAiModelsStatus, runInstallAiModels, type AiModelsProgress, type AiModelsStatus } from './aiModels'
import { StorageSettings } from './StorageSettings'
import { useState, useEffect } from 'react'
import { createPortal } from 'react-dom'
import { fullStartupPages, minimalStartupPages, useApp } from './store'
import { api, changeDeliveryLocation, clearWorkingCopyEditor, pickDirectory, pickFile, setPgsRoot, workingCopyEditor } from './api'
import { Seg, Switch } from './ui'
import type { Settings, ThemeMode } from './types'
type Relocation = { kind: 'delivery' | 'library'; directory: string }
export type UpdateInfo = {
  state: 'idle' | 'manual'
  checked_at?: number
  current_version?: string
  latest_version?: string
  release_page?: string
  native_upgrade?: boolean
  notes?: string
  changelog?: string[]
  error?: string
}
function NumberSetting({
  value,
  min,
  max,
  label,
  change,
}: {
  value: number
  min: number
  max: number
  label: string
  change: (v: number) => void
}) {
  const [text, set] = useState(String(value))
  useEffect(() => set(String(value)), [value])
  const commit = () => {
    const n = Number(text)
    if (text.trim() && Number.isInteger(n) && n >= min && n <= max) change(n)
    else set(String(value))
  }
  return (
    <input
      className="num-input"
      type="number"
      value={text}
      min={min}
      max={max}
      aria-label={label}
      onChange={(e) => {
        const t = e.target.value
        set(t)
        const n = Number(t)
        if (t.trim() && Number.isInteger(n) && n >= min && n <= max) change(n)
      }}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur()
      }}
    />
  )
}
const CURRENT_RELEASE_NOTES: {
  version: string
  date: string
  summary: string
  sections: { title: string; items: string[] }[]
} = {
  version: '1.10.2',
  date: '2026-12-11',
  summary: '补齐 02 外部 PS 工作副本修订冲突保护与 06 覆盖图组自动刷新层数标签，新增设置页离线查看当前版本更新内容，并全面升级全站机械滚动数字、液压高度缓动、进退场过渡、文件夹落入回弹与编辑器快捷键回声动效。',
  sections: [
    {
      title: '问题修复（核心稳定性）',
      items: [
        '02 抠图配色载入外部 PS 工作副本时新增双方修订冲突检测：未修改原文件不会覆盖后续画笔，发生冲突时支持保留当前稿或显式载入后单步撤销恢复原图。',
        '06 离线编辑器覆盖保存贴图库图组时自动刷新新版系统层数标签，同时保留用户自定义备注，避免卡片角标与实际层数不一致。',
      ],
    },
    {
      title: '全站交互动效打磨',
      items: [
        '核心数值升级为机械滚轮数字过渡（RollingNumber），02 工具坞切换与 06 贴图库文件夹架折叠统一接入液压高度缓动（MorphHeight），画布缩放不再突兀跳变。',
        '补齐弹窗与 Toast 退场过渡、05 导出成功回执单次微光扫过、贴图拖入自定义文件夹压合回弹动效，以及 06 离线编辑器快捷键按键回声。',
      ],
    },
    {
      title: '设置与更新体验',
      items: [
        '设置页「检查更新」旁新增「当前版本更新内容」入口，无需联网即可随时查阅当前版本亮点与引擎版本。',
      ],
    },
  ],
}

export function Preferences({
  changeTheme,
  update, checkUpdate,
}: {
  changeTheme: (mode: ThemeMode) => void
  update: UpdateInfo
  checkUpdate: () => Promise<UpdateInfo>
}) {
  const { settings, setSettings, project, caps, notify, refreshModels, applyInstallMode, page: useAppPage } = useApp(),
    [busy, setBusy] = useState(false)
  const [sources, setSources] = useState<{media_dir:string}[]>([])
  const [notesOpen, setNotesOpen] = useState(false)
  const [localLibLoc, setLocalLibLoc] = useState<{ directory: string; default_directory: string; custom: boolean } | null>(null)
  const [libraryReadError, setLibraryReadError] = useState('')
  const [libraryRefresh, setLibraryRefresh] = useState(0)
  const [deliveryReady, setDeliveryReady] = useState(false)
  const [deliveryReadError, setDeliveryReadError] = useState('')
  const [deliveryRefresh, setDeliveryRefresh] = useState(0)
  const [pendingDir, setPendingDir] = useState<Relocation | null>(null)
  const [pathMessage, setPathMessage] = useState<{ kind: Relocation['kind']; text: string; error?: boolean } | null>(null)
  const [plaqueOpen, setPlaqueOpen] = useState(false)
  const [editorPath, setEditorPath] = useState('')
  useEffect(() => {
    if (useAppPage !== 'settings') return
    let alive = true
    void workingCopyEditor().then(path => { if (alive) setEditorPath(path || '') }).catch(() => {
      if (alive) setEditorPath('')
    })
    return () => { alive = false }
  }, [useAppPage])
  const [modelsStatus, setModelsStatus] = useState<AiModelsStatus | null>(null)
  const [modelsBusy, setModelsBusy] = useState(false)
  const [modelsProg, setModelsProg] = useState<AiModelsProgress | null>(null)

  useEffect(() => {
    if (useAppPage !== 'settings') return
    let alive = true
    void fetchAiModelsStatus().then((st) => {
      if (alive) setModelsStatus(st)
    })
    return () => { alive = false }
  }, [useAppPage])

  async function installOptionalModels() {
    if (modelsBusy) return
    setModelsBusy(true)
    setModelsProg({ phase: 'prepare', message: '正在准备下载本地 AI 抠图模型…', completed_bytes: 0, total_bytes: 0 })
    try {
      const next = await runInstallAiModels((p) => setModelsProg(p))
      setModelsStatus(next)
      applyInstallMode(next.mode)
      await refreshModels()
      notify(settings.simpleMode && settings.simpleModePreference === 'manual'
        ? '本地 AI 抠图模型已补装，可在设置中退出极简模式'
        : '本地 AI 抠图模型已补装完成，02 抠图配色现已可用')
    } catch (err) {
      notify('补装本地 AI 模型失败：' + String(err))
    } finally {
      setModelsBusy(false)
      setModelsProg(null)
    }
  }
  const appVer = update.current_version || appVersion
  const updateAvailable = !update.error && update.state === 'manual' && !!update.latest_version
  const updateSummary = update.error ? '未能确认版本' : updateAvailable ? `可更新至 v${update.latest_version}` :
    update.checked_at ? '已是最新' : '尚未检查'
  const engineVer = (() => {
    const raw = String(caps?.engine_id || '')
    const m = raw.match(/(\d+\.\d+)/)
    return m ? `Formloom ${m[1]}` : 'Formloom 1.2'
  })()
  const markEngineVer = String(caps?.module_c?.engine_version || 'Mark 2.0')
  async function openExternal(url: string) {
    try {
      await api('/system/open-url', { url })
    } catch {
      window.open(url, '_blank', 'noopener,noreferrer')
    }
  }
  async function copyHeybox() {
    try {
      await navigator.clipboard.writeText('43957618')
      notify('已复制小黑盒 ID：43957618（红棱镜RedPrism）')
    } catch {
      notify('小黑盒：红棱镜RedPrism · ID 43957618')
    }
  }
  async function changeLibrary(value: string) {
    if (!value) return
    setBusy(true)
    try {
      const result = await api('/vehicles/index', { media_dir: value })
      setSettings({ mediaPath: result.media_dir })
      window.dispatchEvent(new Event('formloom:vehicle-index'))
    } catch (error) { notify(String(error)) }
    finally { setBusy(false) }
  }
  async function applyLocation(target: Relocation, migrate: boolean) {
    setBusy(true)
    setPathMessage(null)
    try {
      if (target.kind === 'library') {
        const result = await api('/vinyl-library/location', {directory:target.directory, migrate})
        setLocalLibLoc({ directory:result.directory, default_directory:result.default_directory, custom:!!result.custom })
        setPathMessage({kind: target.kind, text: result.migrated ? '已复制现有备份并切换贴图库，原库已保留。'
          : migrate ? '贴图库已切换，无需复制。' : '贴图库已切换，旧目录中的备份仍在原处。'})
      } else {
        const result = await changeDeliveryLocation(target.directory, settings.deliveryPath || '', migrate)
        setSettings({deliveryPath:result.directory})
        setPathMessage({kind: target.kind, text:migrate
          ? `已复制 ${result.migrated} 个成品，目标目录已有 ${result.retained} 个相同成品，跳过 ${result.skipped} 个文件。原件全部保留在旧目录。`
          : '已更新以后导出的默认目录，现有文件仍在原处。'})
      }
      setPendingDir(null)
    } catch (error) {
      if (target.kind === 'delivery') setDeliveryRefresh(value => value + 1)
      setPathMessage({kind: target.kind, text:error instanceof Error ? error.message : String(error), error:true})
    } finally {
      setBusy(false)
    }
  }
  async function chooseLocation(kind: Relocation['kind'], migrate: boolean) {
    if (busy) return
    setBusy(true)
    setPendingDir(null)
    setPathMessage(null)
    try {
      const directory = await pickDirectory()
      if (directory === null) return
      const target = {kind, directory}
      if (migrate) setPendingDir(target)
      else await applyLocation(target, false)
    } catch (error) { setPathMessage({kind, text:error instanceof Error ? error.message : String(error), error:true}) }
    finally { setBusy(false) }
  }
  useEffect(() => {
    if (useAppPage !== 'settings') return
    let active = true
    void api('/vehicles/sources').then(data => { if (active) setSources(data.sources) }).catch(() => {})
    void api('/vinyl-library/location').then(data => {
      if (active && data?.directory) {
        setLocalLibLoc({ directory: data.directory, default_directory: data.default_directory, custom: Boolean(data.custom) })
        setLibraryReadError('')
      }
    }).catch(error => {
      if (active) {
        setLibraryReadError(error instanceof Error ? error.message : String(error))
        setLocalLibLoc(null)
      }
    })
    return () => { active = false }
  }, [useAppPage, libraryRefresh])
  useEffect(() => {
    if (useAppPage !== 'settings') return
    let current = true
    setDeliveryReady(false)
    void api<{ directory: string | null }>('/vinyl-library/native-deliveries/location').then(result => {
      if (!current) return
      // A null receipt belongs to a user who has only the older desktop preference.
      if (typeof result.directory === 'string') setSettings({ deliveryPath: result.directory })
      setDeliveryReady(true)
      setDeliveryReadError('')
    }).catch(error => {
      if (current) setDeliveryReadError(error instanceof Error ? error.message : String(error))
    })
    return () => { current = false }
  }, [useAppPage, deliveryRefresh, setSettings])
  async function storePgs(value: string) {
    try {
      await setPgsRoot(value)
      setSettings({ pgsPath: value })
      notify('存档目录将在下次启动时生效')
    } catch (e) {
      notify(String(e))
    }
  }
  const paths: [
    keyof Pick<Settings, 'pgsPath' | 'deliveryPath' | 'psPath' | 'mediaPath'>,
    string,
    string,
    string,
  ][] = [
    [
      'pgsPath',
      'FH6 存档目录（PGS）',
      '自动检测（C:\\XboxGames\\GameSave\\pgs）',
      '用于读取游戏内贴图库与执行存档直写。默认自动识别本机 Xbox PGS 存档目录，通常无需手动指定。',
    ],
    [
      'mediaPath',
      'FH6 车辆媒体目录',
      '例如：Steam\\steamapps\\common\\ForzaHorizon6\\media',
      'FH6 游戏安装目录下的 media 文件夹，用于加载 3D 车壳模型与改件投影（不同于上方存档目录）。',
    ],
    [
      'deliveryPath',
      '导出交付目录',
      '系统下载目录',
      '在 05 导出页打包压缩包时的默认保存目录，留空则保存到系统「下载」文件夹。',
    ],
    [
      'psPath',
      '外部 Photoshop 路径',
      '选填（指定 Photoshop.exe）',
      '选填。仅当你需要从软件内一键用 Photoshop 打开原图编辑时才需指定。',
    ],
  ]
  async function lab(on: boolean) {
    if (project) {
      try {
        const state = await api('/projects/' + project.id + '/poster-lab')
        if (state.available || state.enabled)
          await api('/projects/' + project.id + '/poster-lab/state', {
            enabled: on,
            lab_revision: state.lab_revision,
          })
      } catch (err) {
        notify(String(err))
        return
      }
    }
    setSettings({ lab: on })
  }
  function locationFeedback(kind: Relocation['kind']) {
    const target = pendingDir?.kind === kind ? pendingDir : null
    const message = pathMessage?.kind === kind ? pathMessage : null
    return <>
      {target && <div className="fl-storage-preview" role="group" aria-label={kind === 'library' ? '确认切换贴图库' : '确认迁移已有导出'}>
        <div className="toggle-row fl-storage-path">
          <span className="ctrl-label">目标目录</span>
          <span>{target.directory || localLibLoc?.default_directory}</span>
        </div>
        <p className="fl-storage-status">{kind === 'library'
          ? '复制当前贴图备份并切换到目标库，原库保留。'
          : settings.deliveryPath
            ? '复制并核对能确认来自织形的成品，随后切换导出目录。旧目录中的文件全部保留。'
            : '从系统下载目录复制并核对能确认来自织形的成品。原文件全部保留。'}</p>
        <div className="fl-storage-actions">
          <button type="button" className="btn-secondary" disabled={busy}
            onClick={() => { setPendingDir(null); setPathMessage(null) }}>取消</button>
          {kind === 'library' && !target.directory && <button type="button" className="btn-secondary" disabled={busy}
            onClick={() => void applyLocation(target, false)}>仅切换到默认库</button>}
          <button type="button" className="btn-primary" disabled={busy || (kind === 'delivery' && !deliveryReady)} onClick={() => void applyLocation(target, true)}>
            {busy ? '处理中…' : kind === 'library' ? '复制备份并切换' : '确认迁移已有导出'}
          </button>
        </div>
      </div>}
      {message && <div className="fl-storage-status" role={message.error ? 'alert' : 'status'}>{message.text}</div>}
    </>
  }
  return (
    <div className="settings-grid">
      <div className="panel fl-settings-panel">
        <div className="section-head">
          <span className="section-title">外观与启动</span>
        </div>
        <div className="ctrl-card">
          <div className="toggle-row">
            <span className="ctrl-label">主题模式</span>
            <Seg
              value={settings.theme}
              options={[
                { value: 'light', label: '日间' },
                { value: 'dark', label: '夜间' },
                { value: 'system', label: '跟随系统' },
              ]}
              onChange={changeTheme}
            />
          </div>
          <div className="divider" />
          {(
            [
              ['splash', '启动点阵动画'],
              ['notifications', '完成通知'],
            ] as const
          ).map(([key, label]) => (
            <div key={key} className="toggle-row">
              <span className="ctrl-label">{label}</span>
              <Switch
                label={label}
                checked={settings[key]}
                onChange={(v) => setSettings({ [key]: v })}
              />
            </div>
          ))}
          <div className="divider" />
          <div className="toggle-row">
            <span className="ctrl-label">点睛强调色</span>
            <div className="fl-accent-swatches" role="radiogroup" aria-label="点睛强调色">
              {(
                [
                  ['red', 'Nothing 红', '#E8352E'],
                  ['orange', '竞速橙', '#F97316'],
                  ['blue', '电光蓝', '#3B82F6'],
                  ['emerald', '翡翠绿', '#10B981'],
                  ['violet', '紫罗兰', '#8B5CF6'],
                  ['mono', '极简黑白', '#8A93A3'],
                ] as const
              ).map(([id, name, color]) => (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  aria-checked={(settings.accentColor || 'red') === id}
                  aria-label={name}
                  data-tooltip={name}
                  className={'fl-accent-dot' + ((settings.accentColor || 'red') === id ? ' active' : '')}
                  style={{ '--swatch': color } as React.CSSProperties}
                  onClick={() => setSettings({ accentColor: id })}
                />
              ))}
            </div>
          </div>
          <div className="toggle-row">
            <span className="ctrl-label">背景氛围光晕</span>
            <Seg
              value={settings.ambientGlow || 'soft'}
              onChange={(ambientGlow) => setSettings({ ambientGlow })}
              options={[
                { value: 'off', label: '关闭' },
                { value: 'soft', label: '柔和' },
                { value: 'vivid', label: '鲜明' },
              ]}
            />
          </div>
          <div className="toggle-row">
            <span className="ctrl-label">默认启动页面</span>
            <Seg
              value={settings.startPage || '01'}
              onChange={(startPage) => setSettings({ startPage })}
              options={settings.simpleMode ? minimalStartupPages : fullStartupPages}
            />
          </div>
          <div className="toggle-row">
            <span className="ctrl-label fl-help-label">
              极简模式
              <Info text="开启后只保留「03 立绘生图」与「05 打包导出 / 写入游戏」，隐藏选车、抠图、车标、贴图库和离线编辑器；随时可切回完整工作站。" />
            </span>
            <Switch
              label="极简模式"
              checked={Boolean(settings.simpleMode)}
              onChange={(next) => {
                setSettings({ simpleMode: next, ...(next ? { startPage: '03' } : {}) })
                if (!next && modelsStatus && modelsStatus.status !== 'installed') {
                  notify('已切回完整工作站；如需使用 02 抠图配色，可点击下方补装本地 AI 模型')
                }
              }}
            />
          </div>
          {modelsStatus && modelsStatus.status !== 'installed' && (
            <div className="fl-models-banner">
              <div className="fl-models-banner-top">
                <div className="fl-models-banner-info">
                  <strong>本地 AI 抠图模型未安装</strong>
                  <span className="section-meta">
                    {modelsProg?.message || describeAiModelsInstall(modelsStatus)}
                  </span>
                </div>
                <button
                  type="button"
                  className="btn-primary btn-compact"
                  disabled={modelsBusy}
                  onClick={() => void installOptionalModels()}
                >
                  {modelsBusy ? '补装中…' : '一键补装'}
                </button>
              </div>
              {modelsBusy && modelsProg && modelsProg.total_bytes > 0 && (
                <div className="fl-update-progress-wrap">
                  <div className="fl-update-progress">
                    <div
                      className="fl-update-progress-fill"
                      style={{ width: `${Math.min(100, Math.round((modelsProg.completed_bytes / modelsProg.total_bytes) * 100))}%` }}
                    />
                  </div>
                  <span className="fl-update-pct dot-num">
                    {Math.min(100, Math.round((modelsProg.completed_bytes / modelsProg.total_bytes) * 100))}%
                  </span>
                </div>
              )}
            </div>
          )}
          <div className="toggle-row">
            <span className="ctrl-label">工作台默认底色</span>
            <Seg
              value={settings.canvasBg || 'neutral'}
              onChange={(canvasBg) => setSettings({ canvasBg })}
              options={[
                { value: 'neutral', label: '中性灰' },
                { value: 'dark', label: '深暗' },
                { value: 'checker', label: '棋盘格' },
              ]}
            />
          </div>
        </div>
        <div className="section-head">
          <span className="section-title">关于织形 · 版本与更新</span>
        </div>
        <div className="ctrl-card fl-about-card">
          <div className="fl-about-versions">
            <div className="fl-about-ver-tile">
              <span className="fl-about-ver-label">软件版本</span>
              <div className="fl-about-ver-row">
                <strong className="dot-num fl-about-ver-val">v{appVer}</strong>
                {updateSummary && (
                  !updateAvailable ? (
                    <span role="status" className={updateSummary === '已是最新' ? 'fl-about-ver-pill' : 'section-meta'}>{updateSummary}</span>
                  ) : (
                    <button
                      type="button"
                      className="fl-about-ver-pill is-action"
                      onClick={() => window.dispatchEvent(new CustomEvent('formloom:open-update-modal'))}
                      title="点击查看更新内容"
                    >
                      {updateSummary} · 查看
                    </button>
                  )
                )}
              </div>
            </div>
            <div className="fl-about-ver-tile">
              <span className="fl-about-ver-label">立绘引擎</span>
              <div className="fl-about-ver-row">
                <strong className="dot-num fl-about-ver-val">{engineVer}</strong>
              </div>
            </div>
            <div className="fl-about-ver-tile">
              <span className="fl-about-ver-label">图标引擎</span>
              <div className="fl-about-ver-row">
                <strong className="dot-num fl-about-ver-val">{markEngineVer}</strong>
              </div>
            </div>
          </div>
          <div className="divider" />
          <div className="toggle-row">
            <span className="ctrl-label">检查软件更新</span>
            <div className="fl-inline">
              <button
                type="button"
                className="btn-secondary btn-compact"
                data-tooltip="查看当前已安装版本的更新亮点"
                onClick={() => setNotesOpen(true)}
              >
                当前版本更新内容
              </button>
              <button
                type="button"
                className="btn-secondary btn-compact"
                disabled={busy}
                onClick={async () => {
                  setBusy(true)
                  try {
                    const res = await checkUpdate()
                    if (res.error) {
                      notify('未能检查新版，请检查网络后重试。')
                    } else if (res.state === 'manual') {
                      notify(`发现新版本 v${res.latest_version}`)
                    } else if (res.checked_at) {
                      notify(`当前已是最新版本（软件 v${res?.current_version || appVer} · 引擎 ${engineVer}）`)
                    } else {
                      notify('正在检查版本，请稍候')
                    }
                  } finally {
                    setBusy(false)
                  }
                }}
              >
                检查更新
              </button>
            </div>
          </div>
          <div className="divider" />
          <div className="fl-about-section-label">创作者与社区</div>
          <div className="fl-about-links">
            <button
              type="button"
              className="fl-about-link-pill"
              onClick={() => void openExternal('https://github.com/Wunsch2048/Formloom')}
              data-tooltip="打开 GitHub 仓库主页"
            >
              <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true">
                <path d="M12 .5a11.5 11.5 0 0 0-3.64 22.41c.58.11.79-.25.79-.56v-2.16c-3.2.7-3.88-1.36-3.88-1.36-.52-1.33-1.28-1.69-1.28-1.69-1.05-.72.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.7 1.26 3.36.96.1-.75.4-1.26.73-1.55-2.55-.29-5.24-1.28-5.24-5.68 0-1.25.45-2.28 1.18-3.08-.12-.29-.51-1.46.11-3.04 0 0 .97-.31 3.17 1.18a11 11 0 0 1 5.76 0c2.2-1.49 3.16-1.18 3.16-1.18.63 1.58.24 2.75.12 3.04.74.8 1.18 1.83 1.18 3.08 0 4.41-2.69 5.39-5.25 5.67.41.36.78 1.06.78 2.14v3.17c0 .31.21.67.8.56A11.5 11.5 0 0 0 12 .5Z" />
              </svg>
              <span>GitHub</span>
              <span className="fl-about-link-sub">Wunsch2048</span>
            </button>
            <button
              type="button"
              className="fl-about-link-pill"
              onClick={() => void openExternal('https://github.com/Wunsch2048/Formloom/issues/new/choose')}
              data-tooltip="前往 GitHub 提交 Bug 或功能建议"
            >
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="9" />
                <path d="M12 8v4m0 4h.01" />
              </svg>
              <span>问题反馈</span>
              <span className="fl-about-link-sub">Issues</span>
            </button>
            <button
              type="button"
              className="fl-about-link-pill"
              onClick={() => void copyHeybox()}
              data-tooltip="点击复制小黑盒 ID：43957618"
            >
              <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true">
                <path d="M12 1.8 3.2 6.9v10.2L12 22.2l8.8-5.1V6.9L12 1.8Zm0 2.15 6.45 3.73-2.55 1.48-3.9-2.26-3.9 2.26-2.55-1.48L12 3.95ZM5.1 9.55l2.55 1.48v4.52l2.35 1.36v-3.25l2 1.15 2-1.15v3.25l2.35-1.36v-4.52l2.55-1.48v6.5L12 20.05l-6.9-4V9.55Z" />
              </svg>
              <span>小黑盒</span>
              <span className="fl-about-link-sub">红棱镜RedPrism · 43957618</span>
            </button>
          </div>
          <div className="fl-about-foot">
            <button
              type="button"
              className="fl-about-plaque-btn"
              onClick={() => setPlaqueOpen(true)}
              data-tooltip="查看共创协作者 3D 翻转铭牌与致谢"
            >
              <span className="fl-plaque-dot" aria-hidden="true" />
              <span>在场记录 · 协作者铭牌</span>
            </button>
            <button
              type="button"
              className="fl-about-plaque-btn"
              onClick={() => window.dispatchEvent(new CustomEvent('formloom:open-terms'))}
              data-tooltip="查看非商用约定、存档风险说明与免责声明"
            >
              <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M8 2 3 4.3v3.5c0 3.1 2.2 5.7 5 6.5 2.8-.8 5-3.4 5-6.5V4.3L8 2Z" />
              </svg>
              <span>查看使用约定与风险提示</span>
            </button>
          </div>
          <ContributorPlaqueModal open={plaqueOpen} onClose={() => setPlaqueOpen(false)} />
        </div>
      </div>
      <div className="panel fl-settings-panel">
        <div className="section-head">
          <span className="section-title">层数上限、显存与路径</span>
        </div>
        <div className="ctrl-card">
          <div className="slider-row">
            <div className="slider-top">
              <span className="ctrl-label fl-help-label">单面 / 单组安全层数上限 <Info text="此值用于织形预检。游戏实际车面上限和已占层数仍会限制交付。" /></span>
              <span className="fl-slider-val-wrap">
                <NumberSetting
                  value={settings.safeLimit}
                  min={1000}
                  max={3000}
                  label="单面安全层数上限"
                  change={(v) => setSettings({ safeLimit: v })}
                />
                <SliderReset
                  dirty={settings.safeLimit !== 3000}
                  onReset={() => setSettings({ safeLimit: 3000 })}
                />
              </span>
            </div>
            <Range
              aria-label="安全层数"
              
              min={1000}
              max={3000}
              step={1}
              value={settings.safeLimit}
              onChange={(e) =>
                setSettings({ safeLimit: Number(e.target.value) })
              }
            />
            <div className="fl-presets">
              {[2000, 2500, 3000].map((n) => (
                <button
                  key={n}
                  className={
                    'preset-chip ' + (settings.safeLimit === n ? 'active' : '')
                  }
                  onClick={() => setSettings({ safeLimit: n })}
                >
                  {n}
                </button>
              ))}
            </div>
          </div>
          <div className="divider" />
          <div className="toggle-row">
            <span className="ctrl-label">本地 AI 模型显存</span>
            <button
              className="btn-secondary"
              disabled={busy}
              onClick={async () => {
                setBusy(true)
                try {
                  await api('/artwork-models/unload', {})
                  await refreshModels()
                  notify('已释放本地模型显存')
                } catch (e) {
                  notify(String(e))
                } finally {
                  setBusy(false)
                }
              }}
            >
              释放显存
            </button>
          </div>
          <div className="divider" />
          {paths.map(([field, label, placeholder, help]) => (
            <div key={field} className="prop-field">
              <span className="fl-help-label">
                <label htmlFor={'settings-' + field}>{label}</label>
                <Info text={help} />
              </span>
              <span className="fl-path">
                <input
                  className="text-input"
                  id={'settings-' + field}
                  aria-label={label}
                  placeholder={placeholder}
                  readOnly
                  value={field === 'psPath' ? editorPath : settings[field]}
                />
                <button
                  type="button"
                  className="btn-secondary"
                  aria-label={'选择' + label}
                  disabled={busy || (field === 'deliveryPath' && !deliveryReady)}
                  onClick={async () => {
                    if (field === 'deliveryPath') { await chooseLocation('delivery', false); return }
                    try {
                      const v = await (field === 'psPath'
                        ? pickFile('executable')
                        : pickDirectory())
                      if (v) {
                        if (field === 'pgsPath') await storePgs(v)
                        else if (field === 'mediaPath') await changeLibrary(v)
                        else setEditorPath(v)
                      }
                    } catch (e) {
                      notify(String(e))
                    }
                  }}
                >
                  选择
                </button>
                {field === 'deliveryPath' && (
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={busy || !deliveryReady}
                    title="将已有导出文件复制到新目录并切换"
                    onClick={() => void chooseLocation('delivery', true)}
                  >
                    迁移
                  </button>
                )}
                {field === 'deliveryPath' && settings.deliveryPath && <button type="button" className="btn-secondary btn-compact"
                  disabled={busy || !deliveryReady} aria-label="恢复默认导出交付目录" onClick={() => void applyLocation({kind:'delivery', directory:''}, false)}>默认</button>}
                {field === 'psPath' && editorPath && <button type="button" className="btn-secondary btn-compact"
                  disabled={busy} aria-label="清除外部 Photoshop 路径" onClick={async () => {
                    try { await clearWorkingCopyEditor(); setEditorPath('') }
                    catch (e) { notify(String(e)) }
                  }}>清除</button>}
                {field === 'pgsPath' && settings.pgsPath && (
                  <button
                    className="btn-secondary btn-compact"
                    type="button"
                    onClick={() => void storePgs('')}
                  >
                    默认
                  </button>
                )}
              </span>
              {field === 'mediaPath' && sources.length > 1 && (
                <SelectMenu className="text-input" aria-label="切换已检测的游戏目录"
                  disabled={busy} value={sources.some(s => s.media_dir === settings.mediaPath) ? settings.mediaPath : ''}
                  onValueChange={value => void changeLibrary(value)}>
                  <Choice value="">快速切换已检测的游戏目录</Choice>
                  {sources.map(source => <Choice key={source.media_dir} value={source.media_dir}>{source.media_dir}</Choice>)}
                </SelectMenu>
              )}
              {field === 'deliveryPath' && locationFeedback('delivery')}
              {field === 'deliveryPath' && deliveryReadError && <div className="fl-storage-actions"><span role="alert" className="fl-storage-status">{deliveryReadError}</span>
                <button type="button" className="btn-secondary btn-compact" onClick={() => setDeliveryRefresh(value => value + 1)}>重试读取导出目录</button></div>}
            </div>
          ))}
          <div className="prop-field">
            <span className="fl-help-label">
              <label htmlFor="settings-library-dir">贴图本地库目录</label>
              <Info text="织形本地备份贴图的存放位置。仅切换会打开目标目录的贴图库；迁移会先复制当前备份，原库保留。" />
            </span>
            <span className="fl-path">
              <input
                className="text-input"
                id="settings-library-dir"
                aria-label="贴图本地库目录"
                readOnly
                placeholder="默认跟随织形数据目录"
                value={localLibLoc?.directory || ''}
              />
              <button
                type="button"
                className="btn-secondary"
                disabled={busy || !localLibLoc}
                aria-label="选择贴图本地库目录"
                onClick={() => void chooseLocation('library', false)}
              >
                仅切换
              </button>
              <button
                type="button"
                className="btn-secondary"
                disabled={busy || !localLibLoc}
                title="复制当前贴图备份并切换到目标目录"
                onClick={() => void chooseLocation('library', true)}
              >
                迁移
              </button>
              {localLibLoc?.custom && (
                <button
                  type="button"
                  className="btn-secondary btn-compact"
                  disabled={busy}
                  aria-label="恢复默认贴图本地库目录"
                  onClick={() => { setPathMessage(null); setPendingDir({kind:'library',directory:''}) }}
                >
                  默认
                </button>
              )}
            </span>
            {locationFeedback('library')}
            {libraryReadError && <div className="fl-storage-actions"><span role="alert" className="fl-storage-status">{libraryReadError}</span>
              <button type="button" className="btn-secondary btn-compact" onClick={() => setLibraryRefresh(value => value + 1)}>重试读取贴图库</button></div>}
          </div>
          <div className="divider" />
          <div className="prop-field">
            <div className="toggle-row fl-udp-row">
              <span className="ctrl-label fl-help-label">
                UDP 遥测端口（自动识车）
                <Info text="可选功能：开启后，在 FH6 中切换车辆时织形会自动同步当前车型，无需手动搜索；不开启也不影响正常手动选车。" />
              </span>
              <NumberSetting
                value={settings.udpPort}
                min={1}
                max={65535}
                label="UDP 遥测端口"
                change={(v) => setSettings({ udpPort: v })}
              />
            </div>
            <p className="fl-setting-hint">
              可选：在 FH6「设置 → HUD 和游戏性 → 数据输出」开启，IP 填 <code className="fl-selectable">127.0.0.1</code>，端口填 <code className="fl-selectable">{settings.udpPort}</code>，换车时即可自动识别当前车型。
            </p>
          </div>
        </div>
        <div className="section-head">
          <span className="section-title">实验室与诊断</span>
        </div>
        <div className="ctrl-card">
          <div className="toggle-row">
            <span className="ctrl-label fl-help-label">
              3D 海报参考板
              <span className="fl-about-ver-pill">半成品</span>
            </span>
            <Switch
              label="3D 海报参考板"
              checked={settings.lab}
              onChange={(v) => void lab(v)}
            />
          </div>
          <p className="fl-setting-hint">
            当前为未完成的实验性半成品功能，建议保持关闭，日常制作痛车与贴图无需开启。
          </p>
          <div className="divider" />
          <div className="toggle-row">
            <span className="ctrl-label">运行环境与日志诊断</span>
            <DiagnosticButton page="settings" />
          </div>
        </div>
      </div>
      <StorageSettings active={useAppPage === 'settings'} />
      {notesOpen && createPortal(
        <div
          className="fl-hard-alert-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={`织形 v${appVer} 更新内容`}
          onClick={() => setNotesOpen(false)}
        >
          <div
            className="fl-hard-alert-card"
            style={{ width: 'min(560px, calc(100vw - 32px))', maxHeight: 'calc(100vh - 48px)', overflowY: 'auto' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="fl-hard-alert-head" style={{ justifyContent: 'space-between' }}>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
                <strong className="fl-hard-alert-title">织形 v{appVer} 更新内容</strong>
                <span className="section-meta">{CURRENT_RELEASE_NOTES.date}</span>
              </div>
              <span className="section-meta">{engineVer} · {markEngineVer}</span>
            </div>
            <p className="fl-hard-alert-body" style={{ marginBottom: 4 }}>
              {CURRENT_RELEASE_NOTES.summary}
            </p>
            <div style={{ display: 'grid', gap: 10 }}>
              {CURRENT_RELEASE_NOTES.sections.map((sec) => (
                <div
                  key={sec.title}
                  style={{
                    padding: '9px 11px',
                    borderRadius: 10,
                    background: 'var(--surface-subtle)',
                    border: '1px solid var(--border)',
                    display: 'grid',
                    gap: 5,
                  }}
                >
                  <strong style={{ fontSize: 12.5, color: 'var(--text-1)' }}>{sec.title}</strong>
                  <ul style={{ margin: 0, paddingLeft: 18, display: 'grid', gap: 4, fontSize: 12, color: 'var(--text-2)', lineHeight: 1.48 }}>
                    {sec.items.map((item, idx) => (
                      <li key={idx}>{item}</li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
            <div className="fl-hard-alert-actions">
              <button
                type="button"
                className="btn-secondary"
                onClick={() => void openExternal(`https://github.com/Wunsch2048/Formloom/releases/tag/v${appVer}`)}
              >
                在 GitHub 查看
              </button>
              <button
                type="button"
                className="btn-primary"
                onClick={() => setNotesOpen(false)}
              >
                我知道了
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </div>
  )
}
