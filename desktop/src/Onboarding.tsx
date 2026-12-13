import { useEffect, useState } from 'react'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { api, pickDirectory, setPgsRoot } from './api'
import { fetchAiModelsStatus } from './aiModels'
import { useApp } from './store'
import { installedEngine, portraitDevice } from './computeCapabilities'
import { Icon } from './ui'
import type { Data, ThemeMode } from './types'

const isTauriEnv = () => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window

interface OnboardingProps {
  active?: boolean
  tone: 'dark' | 'light'
  reducedMotion: boolean
  changeTheme: (theme: ThemeMode) => void
  onAcceptTerms: () => Promise<boolean>
  onExit: () => void
  onFinish: () => void
}

const WORKFLOW_STEPS = [
  { num: '01', title: '选车排雷', desc: '绑定 3D 车壳，提前标出高畸变区域' },
  { num: '02', title: '抠图配色', desc: '快速粗抠与手动修补，整理主色与轮廓' },
  { num: '03', title: '立绘生图', desc: '拟合高精度矢量，控制层数上限' },
  { num: '04', title: '离线精修', desc: '在编辑器中逐层微调或自由手绘' },
  { num: '05', title: '写入游戏', desc: '打包导出并安全写入 FH6 本地存档' },
]

export function Onboarding({
  active = true,
  tone,
  reducedMotion,
  changeTheme,
  onAcceptTerms,
  onExit,
  onFinish,
}: OnboardingProps) {
  const { caps, settings, setSettings, notify, go } = useApp()
  const [step, setStep] = useState<1 | 2 | 3 | 4>(1)
  const [handoffDone, setHandoffDone] = useState(false)
  const [modeChoice, setModeChoice] = useState<'full' | 'minimal' | 'handdraw'>(() =>
    settings.workspaceMode ?? (settings.simpleMode ? 'minimal' : 'full'),
  )
  const [termsBusy, setTermsBusy] = useState(false)
  const [sources, setSources] = useState<Data[]>([])
  const [checkingEnv, setCheckingEnv] = useState(false)
  const [picking, setPicking] = useState<'media' | 'pgs' | null>(null)

  useEffect(() => {
    let alive = true
    void fetchAiModelsStatus().then((st) => {
      if (!alive || !st) return
      if (st.mode === 'minimal' || st.mode === 'handdraw') setModeChoice(st.mode)
    })
    return () => { alive = false }
  }, [])

  useEffect(() => {
    if (!active || reducedMotion || handoffDone) return
    const t = window.setTimeout(() => setHandoffDone(true), 960)
    return () => window.clearTimeout(t)
  }, [active, reducedMotion, handoffDone])

  useEffect(() => {
    if (step !== 3) return
    let alive = true
    setCheckingEnv(true)
    void api<{ sources?: Data[] }>('/vehicles/sources')
      .then((res) => {
        if (!alive) return
        const list = Array.isArray(res?.sources) ? res.sources : []
        setSources(list)
        if (!settings.mediaPath && list[0]?.media_dir) {
          setSettings({ mediaPath: list[0].media_dir })
        }
      })
      .catch(() => {})
      .finally(() => {
        if (alive) setCheckingEnv(false)
      })
    return () => { alive = false }
  }, [step, settings.mediaPath, setSettings])

  const handleAgreeTerms = async () => {
    if (termsBusy) return
    setTermsBusy(true)
    try {
      const ok = await onAcceptTerms()
      if (ok) setStep(3)
    } finally {
      setTermsBusy(false)
    }
  }

  const pickMediaDir = async () => {
    if (picking) return
    setPicking('media')
    try {
      const dir = await pickDirectory()
      if (!dir) return
      const res = await api<{ media_dir?: string }>('/vehicles/index', { media_dir: dir })
      const resolved = res?.media_dir || dir
      setSettings({ mediaPath: resolved })
      window.dispatchEvent(new Event('formloom:vehicle-index'))
      notify('已更新 FH6 游戏媒体目录')
    } catch (err) {
      notify('设置游戏目录失败：' + String(err))
    } finally {
      setPicking(null)
    }
  }

  const pickPgsDir = async () => {
    if (picking) return
    setPicking('pgs')
    try {
      const dir = await pickDirectory()
      if (!dir) return
      await setPgsRoot(dir)
      setSettings({ pgsPath: dir })
      notify('已指定本地存档目录，下次启动生效')
    } catch (err) {
      notify('设置存档目录失败：' + String(err))
    } finally {
      setPicking(null)
    }
  }

  const mediaDir = settings.mediaPath || sources[0]?.media_dir || ''
  const portrait = portraitDevice(caps)
  const engine = installedEngine(caps)

  return (
    <div
      className={'fl-onboarding ' + (tone === 'light' ? 'is-light' : 'is-dark')}
      role="dialog"
      aria-modal="true"
      aria-label="欢迎使用织形 Formloom"
    >
      <header className="fl-onboard-bar" data-tauri-drag-region>
        <div className="fl-onboard-brand" data-tauri-drag-region>
          <span className="fl-onboard-dot" aria-hidden="true" />
          <span>FORMLOOM · 织形</span>
        </div>

        <div className="fl-onboard-steps" aria-label="引导步骤">
          {[1, 2, 3, 4].map((idx) => (
            <span
              key={idx}
              className={
                'fl-onboard-step-dot' +
                (step === idx ? ' is-current' : step > idx ? ' is-done' : '')
              }
            />
          ))}
        </div>

        <div className="fl-onboard-bar-right">
          <button
            type="button"
            className="theme-switch"
            aria-label={tone === 'dark' ? '切换到日间主题' : '切换到夜间主题'}
            aria-pressed={tone === 'dark'}
            onClick={() => changeTheme(tone === 'dark' ? 'light' : 'dark')}
          >
            <span className="theme-switch-thumb" />
            <span className="theme-switch-icon sun">
              <Icon name="sun" size={14} />
            </span>
            <span className="theme-switch-icon moon">
              <Icon name="moon" size={13} />
            </span>
          </button>
          <div className="fl-splash-win-controls">
            <button
              type="button"
              className="fl-win-btn"
              aria-label="最小化"
              onClick={() => { if (isTauriEnv()) void getCurrentWindow().minimize().catch(() => {}) }}
            >
              <svg viewBox="0 0 12 12" width="11" height="11" stroke="currentColor" strokeWidth="1.35" aria-hidden="true">
                <line x1="2" y1="6" x2="10" y2="6" />
              </svg>
            </button>
            <button
              type="button"
              className="fl-win-btn is-close"
              aria-label="退出织形"
              onClick={onExit}
            >
              <svg viewBox="0 0 12 12" width="11" height="11" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" aria-hidden="true">
                <line x1="2.5" y1="2.5" x2="9.5" y2="9.5" />
                <line x1="9.5" y1="2.5" x2="2.5" y2="9.5" />
              </svg>
            </button>
          </div>
        </div>
      </header>

      <main className="fl-onboard-stage">
        {step === 1 && (
          <div
            className={
              'fl-onboard-hero' +
              (active && !reducedMotion && !handoffDone ? ' is-handoff' : '') +
              (!active ? ' is-waiting' : '')
            }
          >
            <div className="fl-onboard-emblem">
              <img src="/formloom.webp" alt="Formloom" />
            </div>
            <h1 className="fl-onboard-headline">更快，更细，更少层数。</h1>
            <p className="fl-onboard-sub">
              本地离线运行，从 3D 车壳畸变排雷、高精度矢量拟合到直接写入游戏存档一站完成。
            </p>
            <div className="fl-onboard-hero-actions">
              <button
                type="button"
                className="fl-onboard-cta"
                onClick={() => {
                  setHandoffDone(true)
                  setStep(2)
                }}
              >
                <span>开始使用</span>
                <span aria-hidden="true">→</span>
              </button>
            </div>
          </div>
        )}

        {step === 2 && (
          <section className="fl-onboard-card">
            <div className="fl-onboard-card-head">
              <span className="fl-onboard-badge">STEP 02 · 使用约定</span>
              <h2>使用约定与风险提示</h2>
              <p>首次使用前请阅读并确认以下约定，后续常规更新不会重复弹出。</p>
            </div>
            <ul className="fl-onboard-terms" style={{maxHeight: 'max(150px, calc(100dvh - 340px))', overflowY: 'auto'}}>
              <li>
                <strong>非商业使用与手绘例外</strong>
                <span>
                  本软件永久免费，禁止打包售卖本体。使用自动生图/拟合功能生成的结果（含在其基础上二次修图微调的产物）仅供个人学习交流与非商业用途，禁止有偿代制或倒卖；若创作者完全独立使用内置离线编辑器人工手绘，其原创作品权益归创作者本人所有。
                </span>
              </li>
              <li>
                <strong>运行方式与账号风险</strong>
                <span>
                  织形不挂载、不注入游戏进程，不修改内存也不模拟键鼠，导出环节仅读写本地存档文件。但修改本地存档仍属第三方非官方操作，无法完全排除存档损坏、云同步冲突或风控风险，请务必提前备份并自行承担使用风险。
                </span>
              </li>
              <li>
                <strong>本机读取与更新</strong>
                <span>
                  选车时自动检查存档。读取器就绪且账号确定后，车辆与收藏会同步到本机。贴图库和导出页会读取本机账号与作品信息。同意约定后，织形会联网检查更新，检查时无需上传存档或作品。
                </span>
              </li>
              <li>
                <strong>版权尊重与非官方声明</strong>
                <span>
                  请仅导入拥有合法使用权的素材，切勿将机绘生成结果冒充纯手绘作品；本软件与 Playground Games / Turn 10 / Microsoft 无任何关联。
                </span>
              </li>
            </ul>
            <div className="fl-onboard-card-actions">
              <button type="button" className="fl-onboard-ghost" disabled={termsBusy} onClick={() => setStep(1)}>
                ← 返回
              </button>
              <div className="fl-onboard-action-right">
                <button type="button" className="fl-onboard-ghost" disabled={termsBusy} onClick={onExit}>
                  退出织形
                </button>
                <button
                  type="button"
                  className="fl-onboard-cta is-sm"
                  disabled={termsBusy}
                  onClick={() => void handleAgreeTerms()}
                >
                  {termsBusy ? '保存中…' : '同意并继续 →'}
                </button>
              </div>
            </div>
          </section>
        )}

        {step === 3 && (
          <section className="fl-onboard-card">
            <div className="fl-onboard-card-head">
              <span className="fl-onboard-badge">STEP 03 · 环境检查</span>
              <h2>本机环境与游戏目录</h2>
              <p>已自动检查常用路径与硬件状态，缺项可现在指定，也可以稍后在设置里补充。</p>
            </div>
            <div className="fl-onboard-env-list">
              <div className="fl-onboard-env-row">
                <div className="fl-onboard-env-info">
                  <div className="fl-onboard-env-title">
                    <span>FH6 游戏媒体目录</span>
                    <span className={'fl-onboard-pill ' + (mediaDir ? 'is-ok' : 'is-warn')}>
                      {checkingEnv ? '检测中…' : mediaDir ? '已就绪' : '未检测到'}
                    </span>
                  </div>
                  <div className="fl-onboard-env-path">
                    {mediaDir || '用于「01 选车排雷」加载 3D 车壳模型；未配置仍可做通用平面贴纸。'}
                  </div>
                </div>
                {!mediaDir && (
                  <button
                    type="button"
                    className="fl-onboard-ghost"
                    disabled={picking !== null}
                    onClick={() => void pickMediaDir()}
                  >
                    {picking === 'media' ? '选择中…' : '选择目录'}
                  </button>
                )}
              </div>

              <div className="fl-onboard-env-row">
                <div className="fl-onboard-env-info">
                  <div className="fl-onboard-env-title">
                    <span>本地 Xbox 云存档</span>
                    <span className="fl-onboard-pill is-ok">
                      {settings.pgsPath ? '已指定' : '自动识别'}
                    </span>
                  </div>
                  <div className="fl-onboard-env-path">
                    {settings.pgsPath ? '重启后使用 ' + settings.pgsPath : '自动查找本机 Xbox PGS 目录，用于车库同步、贴图库和写入游戏。'}
                  </div>
                </div>
                <button
                  type="button"
                  className="fl-onboard-ghost"
                  disabled={picking !== null}
                  onClick={() => void pickPgsDir()}
                >
                  {picking === 'pgs' ? '选择中…' : settings.pgsPath ? '更改' : '手动指定'}
                </button>
              </div>

              <div className="fl-onboard-env-row">
                <div className="fl-onboard-env-info">
                  <div className="fl-onboard-env-title">
                    <span>立绘加速（{engine.shortLabel}）</span>
                    <span className={'fl-onboard-pill ' + (portrait.ready ? 'is-ok' : 'is-warn')}>
                      {portrait.ready ? '已就绪' : '03 不可用'}
                    </span>
                  </div>
                  <div className="fl-onboard-env-path">
                    {portrait.ready ? portrait.name : portrait.warning}
                  </div>
                </div>
              </div>
            </div>
            <div className="fl-onboard-card-actions">
              <button type="button" className="fl-onboard-ghost" onClick={() => setStep(4)}>
                稍后配置
              </button>
              <button type="button" className="fl-onboard-cta is-sm" onClick={() => setStep(4)}>
                下一步 →
              </button>
            </div>
          </section>
        )}

        {step === 4 && (
          <section className="fl-onboard-card is-wide">
            <div className="fl-onboard-card-head">
              <span className="fl-onboard-badge">STEP 04 · 准备就绪</span>
              <h2>
                {modeChoice === 'handdraw'
                  ? '专注手绘与贴图库管理'
                  : modeChoice === 'minimal'
                    ? '轻量完成生图、图标与写入'
                    : '五步完成一张痛车贴图'}
              </h2>
              <p>
                {modeChoice === 'handdraw'
                  ? '当前已启用纯手绘模式，仅保留离线编辑器与贴图库；随时可在「设置」切换完整工作站。'
                  : modeChoice === 'minimal'
                    ? '当前已启用极简模式，保留立绘生图、车标字标、打包导出与贴图库；随时可在「设置」切回完整工作站。'
                    : '左侧导航栏随时可切换步骤，也可以跳过选车直接制作通用贴纸；随时可在「设置」切换极简或纯手绘模式。'}
              </p>
            </div>
            <div className={'fl-onboard-flow' + (modeChoice !== 'full' ? ' is-simple' : '')}>
              {(modeChoice === 'handdraw'
                ? [
                    { num: '06', title: '离线编辑器', desc: '全量游戏原生图元、参考底图临摹与历史快照' },
                    { num: '库', title: '贴图库', desc: '统一管理游戏内外贴图分组并一键同步回存档' },
                  ]
                : modeChoice === 'minimal'
                  ? [
                      { num: '03', title: '立绘生图', desc: '直接拖入图片，本地拟合高精度矢量图层' },
                      { num: '04', title: '车标字标', desc: '快速生成高清车标、文字贴纸并自动入库' },
                      { num: '05', title: '写入游戏', desc: '一键打包导出或安全写入 FH6 本地存档' },
                      { num: '库', title: '贴图库', desc: '统一管理、备份与批量整理游戏内外贴图' },
                    ]
                  : WORKFLOW_STEPS
              ).map((item) => (
                <div key={item.num} className="fl-onboard-flow-item">
                  <span className="fl-onboard-flow-num">{item.num}</span>
                  <strong>{item.title}</strong>
                  <p>{item.desc}</p>
                </div>
              ))}
            </div>
            <div className="fl-onboard-card-actions">
              <button type="button" className="fl-onboard-ghost" onClick={() => setStep(3)}>
                ← 上一步
              </button>
              <button
                type="button"
                className="fl-onboard-cta is-sm"
                onClick={() => {
                  if (modeChoice === 'handdraw') {
                    setSettings({ workspaceMode: 'handdraw', startPage: '06', simpleModePreference: settings.simpleModePreference })
                    go('06')
                  } else if (modeChoice === 'minimal') {
                    setSettings({ workspaceMode: 'minimal', startPage: '03', simpleModePreference: settings.simpleModePreference })
                    go('03')
                  }
                  onFinish()
                }}
              >
                进入工作台 →
              </button>
            </div>
          </section>
        )}
      </main>
    </div>
  )
}
