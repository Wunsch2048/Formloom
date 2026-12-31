import { useEffect, useRef, useState } from 'react'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { api, pickDirectory, setPgsRoot } from './api'
import { fetchAiModelsStatus } from './aiModels'
import { defaultPageForSettings, pageAvailable, resolveWorkspaceMode, useApp } from './store'
import { installedEngine, portraitDevice, stripLeadingPortraitNotice } from './computeCapabilities'
import { Icon, RailGlyph } from './ui'
import { useModalFocus } from './useModalFocus'
import type { Data, Page, ThemeMode, WorkspaceMode } from './types'

const isTauriEnv = () => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window

interface OnboardingProps {
  active?: boolean
  initialStep?: 1 | 2 | 3 | 4
  isReplay?: boolean
  tone: 'dark' | 'light'
  reducedMotion: boolean
  changeTheme: (theme: ThemeMode) => void
  onAcceptTerms: () => Promise<boolean>
  onExit: () => void
  onCancelReplay?: () => void
  onFinish: () => void
}

type FlowCard = { id: Page; title: string; desc: string }
type PgsLocation = { path: string; configured: boolean; available: boolean; next_path?: string | null; error?: string }

const WORKFLOW_STEPS: FlowCard[] = [
  { id: '01', title: '选车排雷', desc: '绑定 3D 实车与原厂改件，提前标出高畸变区域' },
  { id: '02', title: '抠图配色', desc: 'AI 粗抠与笔刷精修，整理主色与轮廓' },
  { id: '03', title: '立绘生图', desc: '本地生成高精度痛车立绘，支持标准与 MAX | 30K 模式' },
  { id: '04', title: '车标字标', desc: '游戏字形打字或图片转贴图，生成后自动入库' },
  { id: '05', title: '导入游戏', desc: '支持拖入贴图包或汇总成品，自定义名称直写 FH6 存档' },
]

const STANDALONE_TOOLS: FlowCard[] = [
  { id: 'library', title: '贴图库', desc: '统一管理与备份游戏内外贴图，支持一键同步与自定义快捷顶栏' },
  { id: '06', title: '贴图编辑器', desc: '全量游戏形状、参考底图临摹、局部精修与历史快照' },
  { id: 'liveries', title: '涂装库', desc: '浏览与备份游戏内整车涂装，支持顶替上车与跨车移植拉花' },
  { id: 'livery3d', title: '涂装编辑器', desc: '实时 3D 展厅预览，支持改件热换、多选框选与全系车漆目录' },
  { id: 'telemetry', title: '车库仪表盘', desc: '总览车库涂装与贴图资产、色盘 DNA、12 级执照与成就铭牌墙' },
]

const MINIMAL_STEPS: FlowCard[] = [
  { id: '03', title: '立绘生图', desc: '直接拖入图片，本地生成高精度痛车贴纸图层' },
  { id: '04', title: '车标字标', desc: '游戏字形打字或图片转贴图，自动入库管理' },
  { id: '05', title: '导入游戏', desc: '支持拖入贴图包或汇总成品，自定义名称直写 FH6 存档' },
]

const MINIMAL_TOOLS: FlowCard[] = [
  { id: 'library', title: '贴图库', desc: '统一管理、备份与批量整理游戏内外贴图' },
  { id: 'liveries', title: '涂装库', desc: '浏览与备份整车涂装，支持跨车移植拉花' },
  { id: 'livery3d', title: '涂装编辑器', desc: '实时 3D 展厅预览，自由调整 11 面贴图与车漆' },
  { id: 'telemetry', title: '车库仪表盘', desc: '总览车库资产、色盘 DNA、执照等级与成就墙' },
]

const HANDDRAW_STEPS: FlowCard[] = [
  { id: '06', title: '贴图编辑器', desc: '全量游戏形状、参考底图临摹与历史快照' },
  { id: 'library', title: '贴图库', desc: '统一管理游戏内外贴图分组并一键同步回存档' },
  { id: 'livery3d', title: '涂装编辑器', desc: '实时 3D 展厅预览，支持改件热换、多选框选与全系车漆' },
  { id: 'liveries', title: '涂装库', desc: '统一管理与安全备份整车涂装，支持跨车移植拉花' },
  { id: 'telemetry', title: '车库仪表盘', desc: '总览车库涂装与贴图资产、色盘 DNA、执照与成就墙' },
]

const PROJECTS_CARD: FlowCard = {
  id: 'projects',
  title: '工程列表',
  desc: '集中收纳痛车工程、整车涂装草稿与贴图草稿，随时按名称或车型检索接续',
}

export function Onboarding({
  active = true,
  initialStep,
  isReplay = false,
  tone,
  reducedMotion,
  changeTheme,
  onAcceptTerms,
  onExit,
  onCancelReplay,
  onFinish,
}: OnboardingProps) {
  const { caps, settings, setSettings, notify, go } = useApp()
  const dialogRef = useRef<HTMLDivElement>(null)
  useModalFocus(dialogRef, active, () => {
    if (isReplay) onCancelReplay?.()
  })
  const [step, setStep] = useState<1 | 2 | 3 | 4>(() => initialStep ?? 1)
  useEffect(() => {
    if (initialStep && initialStep > step) {
      setStep(initialStep)
    }
  }, [initialStep])
  const [handoffDone, setHandoffDone] = useState(false)
  const [modeChoice, setModeChoice] = useState<WorkspaceMode>(() => resolveWorkspaceMode(settings))
  const [userPickedMode, setUserPickedMode] = useState(false)
  const userPickedModeRef = useRef(false)
  const selectModeChoice = (next: WorkspaceMode) => {
    userPickedModeRef.current = true
    setUserPickedMode(true)
    setModeChoice(next)
  }
  void selectModeChoice
  const [termsBusy, setTermsBusy] = useState(false)
  const [sources, setSources] = useState<Data[]>([])
  const [pgsInfo, setPgsInfo] = useState<PgsLocation | null>(null)
  const [checkingMedia, setCheckingMedia] = useState(false)
  const [checkingPgs, setCheckingPgs] = useState(false)
  const [picking, setPicking] = useState<'media' | 'pgs' | null>(null)
  const mediaPathRef = useRef(settings.mediaPath)
  mediaPathRef.current = settings.mediaPath

  useEffect(() => {
    if (settings.simpleModePreference === 'manual') return
    let alive = true
    void fetchAiModelsStatus().then((st) => {
      if (!alive || !st || userPickedModeRef.current) return
      if (st.mode === 'minimal' || st.mode === 'handdraw' || st.mode === 'full') {
        setModeChoice(st.mode)
      }
    })
    return () => { alive = false }
  }, [settings.simpleModePreference])

  useEffect(() => {
    if (!active || reducedMotion || handoffDone) return
    const t = window.setTimeout(() => setHandoffDone(true), 960)
    return () => window.clearTimeout(t)
  }, [active, reducedMotion, handoffDone])

  const needsMedia =
    modeChoice === 'custom'
      ? pageAvailable('01', settings) || pageAvailable('livery3d', settings)
      : pageAvailable('01', modeChoice) || pageAvailable('livery3d', modeChoice)

  useEffect(() => {
    if (step !== 3) return
    let alive = true
    setCheckingPgs(true)
    void api<PgsLocation>('/vehicles/player-garage/location')
      .then((loc) => {
        if (alive) setPgsInfo(loc)
      })
      .catch(() => {
        if (alive) setPgsInfo(null)
      })
      .finally(() => {
        if (alive) setCheckingPgs(false)
      })

    if (needsMedia) {
      setCheckingMedia(true)
      void api<{ sources?: Data[] }>('/vehicles/sources')
        .then((res) => {
          if (!alive) return
          const list = Array.isArray(res?.sources) ? res.sources : []
          setSources(list)
          if (!mediaPathRef.current && list[0]?.media_dir) {
            setSettings({ mediaPath: list[0].media_dir })
          }
        })
        .catch(() => {})
        .finally(() => {
          if (alive) setCheckingMedia(false)
        })
    } else {
      setCheckingMedia(false)
    }
    return () => { alive = false }
  }, [step, needsMedia, setSettings])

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
      notify('已更新 FH6 游戏安装目录（media）')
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
      void api<PgsLocation>('/vehicles/player-garage/location')
        .then((loc) => setPgsInfo(loc))
        .catch(() => {})
      notify('已指定本地存档目录，下次启动生效')
    } catch (err) {
      notify('设置存档目录失败：' + String(err))
    } finally {
      setPicking(null)
    }
  }

  const mediaDir = settings.mediaPath || sources[0]?.media_dir || ''
  const nextPgs = pgsInfo?.next_path ?? settings.pgsPath
  const pgsResetPending = Boolean(pgsInfo && pgsInfo.configured && pgsInfo.next_path === '')
  const pgsSetPending = Boolean(
    nextPgs &&
      (!pgsInfo ||
        !pgsInfo.configured ||
        pgsInfo.path.toLowerCase() !== nextPgs.toLowerCase()),
  )
  const pgsPending = pgsSetPending || pgsResetPending
  const pgsPill = checkingPgs
    ? { cls: 'is-muted', label: '检测中…' }
    : pgsSetPending
      ? { cls: 'is-ok', label: '已指定（重启生效）' }
      : pgsResetPending
        ? { cls: 'is-ok', label: '待恢复自动识别' }
        : pgsInfo?.available
          ? { cls: 'is-ok', label: pgsInfo.configured ? '已指定' : '已自动识别' }
          : pgsInfo?.error
            ? { cls: 'is-warn', label: '路径无效' }
            : pgsInfo?.configured
              ? { cls: 'is-warn', label: '目录不可用' }
              : pgsInfo
                ? { cls: 'is-warn', label: '未检测到' }
                : { cls: 'is-warn', label: '待确认' }
  const pgsDesc = pgsSetPending
    ? '重启后使用 ' + nextPgs
    : pgsResetPending
      ? '重启后恢复自动识别（当前仍使用 ' + pgsInfo!.path + '）'
      : pgsInfo?.available && pgsInfo.path
        ? pgsInfo.path
        : pgsInfo?.error
          ? pgsInfo.error
          : pgsInfo?.configured
            ? '当前指定的存档目录不可用：' + pgsInfo.path + '；请接回原磁盘或重新指定。'
            : '未自动找到 Steam / Xbox 版 FH6 本地存档目录，可手动指定。'
  const portrait = portraitDevice(caps)
  const engine = installedEngine(caps)

  return (
    <div
      ref={dialogRef}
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

        <nav className="fl-onboard-stepper" aria-label="引导步骤">
          {(
            [
              [1, '欢迎'],
              [2, '约定'],
              [3, '目录'],
              [4, '就绪'],
            ] as const
          ).map(([idx, label]) => {
            const isDone = step > idx || (step === 4 && idx === 4)
            const isCurrent = step === idx
            const canJump = idx < step && !termsBusy && picking === null
            return (
              <button
                key={idx}
                type="button"
                className={
                  'fl-onboard-stepper-item' +
                  (isCurrent ? ' is-current' : '') +
                  (isDone ? ' is-done' : '')
                }
                disabled={!canJump}
                aria-current={isCurrent ? 'step' : undefined}
                onClick={() => {
                  if (canJump) setStep(idx)
                }}
              >
                <span className="fl-onboard-stepper-badge" aria-hidden="true">
                  {isDone ? (
                    <svg viewBox="0 0 14 14" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
                      <path className="fl-onboard-stepper-tick" d="M3 7.4 5.8 10.1 11 4.4" />
                    </svg>
                  ) : (
                    <span className="fl-onboard-stepper-num dot-num">{idx}</span>
                  )}
                </span>
                <span className="fl-onboard-stepper-label">{label}</span>
              </button>
            )
          })}
        </nav>

        <div className="fl-onboard-bar-right">
          {isReplay && onCancelReplay && (
            <button
              type="button"
              className="btn-secondary"
              style={{ height: 28, padding: '0 11px', fontSize: 12 }}
              onClick={onCancelReplay}
            >
              返回工作区
            </button>
          )}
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
              本地离线运行，集 3D 车壳排雷、立绘与车标矢量生成、3D 整车涂装、贴图与涂装双库管理、离线手绘及车库仪表盘于一体，支持直写 FH6 存档。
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
              <span className="fl-onboard-badge">STEP 02</span>
              <h2>使用约定与风险提示</h2>
              <p>首次使用前请阅读并确认以下约定，后续常规更新不会重复弹出。</p>
            </div>
            <ul className="fl-onboard-terms" style={{maxHeight: 'max(150px, calc(100dvh - 340px))', overflowY: 'auto'}}>
              <li>
                <strong>非商业使用与手绘例外</strong>
                <span>
                  本软件永久免费，禁止打包售卖本体。使用自动生图/拟合功能生成的结果（含在其基础上二次修图微调的产物）仅供个人学习交流与非商业用途，禁止有偿代制或倒卖；若创作者完全独立使用内置贴图编辑器或涂装编辑器人工手绘，其原创作品权益归创作者本人所有。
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
              <p>
                {modeChoice === 'handdraw'
                  ? '配置游戏与存档目录即可畅用 3D 涂装预览与存档读写，未配置也可先离线手绘。'
                  : '已自动检查常用路径与硬件状态，缺项可现在指定，也可以稍后在设置里补充。'}
              </p>
            </div>
            <div className="fl-onboard-env-list">
              {needsMedia && (
                <div className="fl-onboard-env-row">
                  <div className="fl-onboard-env-info">
                    <div className="fl-onboard-env-title">
                      <span>FH6 游戏安装目录（media）</span>
                      <span className={'fl-onboard-pill ' + (checkingMedia ? 'is-muted' : mediaDir ? 'is-ok' : 'is-warn')}>
                        {checkingMedia ? '检测中…' : mediaDir ? '已就绪' : '未检测到'}
                      </span>
                    </div>
                    <div className="fl-onboard-env-path">
                      {mediaDir || '用于「选车排雷」与「涂装编辑器」加载 3D 实车模型及原厂改件；未配置仍可制作通用平面贴纸。'}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="fl-onboard-ghost"
                    disabled={picking !== null}
                    onClick={() => void pickMediaDir()}
                  >
                    {picking === 'media' ? '选择中…' : mediaDir ? '更改' : '选择目录'}
                  </button>
                </div>
              )}

              <div className="fl-onboard-env-row">
                <div className="fl-onboard-env-info">
                  <div className="fl-onboard-env-title">
                    <span>FH6 本地存档目录</span>
                    <span className={'fl-onboard-pill ' + pgsPill.cls}>{pgsPill.label}</span>
                  </div>
                  <div className="fl-onboard-env-path">{pgsDesc}</div>
                </div>
                <button
                  type="button"
                  className="fl-onboard-ghost"
                  disabled={picking !== null}
                  onClick={() => void pickPgsDir()}
                >
                  {picking === 'pgs' ? '选择中…' : pgsPending || pgsInfo?.available || pgsInfo?.configured ? '更改' : '手动指定'}
                </button>
              </div>

              {modeChoice !== 'handdraw' && (modeChoice !== 'custom' || pageAvailable('03', settings) || pageAvailable('04', settings)) ? (
                <div className="fl-onboard-env-row">
                  <div className="fl-onboard-env-info">
                    <div className="fl-onboard-env-title">
                      <span>立绘加速（{engine.shortLabel}）</span>
                      <span className={'fl-onboard-pill ' + (portrait.ready ? 'is-ok' : 'is-warn')}>
                        {portrait.ready ? '已就绪' : '立绘不可用'}
                      </span>
                    </div>
                    <div className="fl-onboard-env-path">
                      {portrait.ready ? portrait.name : stripLeadingPortraitNotice(portrait.warning)}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="fl-onboard-env-row">
                  <div className="fl-onboard-env-info">
                    <div className="fl-onboard-env-title">
                      <span>{modeChoice === 'custom' ? '自定义工作区模式' : '纯手绘工作模式'}</span>
                      <span className="fl-onboard-pill is-ok">已就绪</span>
                    </div>
                    <div className="fl-onboard-env-path">
                      {modeChoice === 'custom'
                        ? '已保留你在设置中手动选择的侧栏模块配置，未启用 GPU 生图模块。'
                        : '当前仅启用贴图/涂装编辑器与资源库，无需 GPU 生图引擎。'}
                    </div>
                  </div>
                </div>
              )}
            </div>
            <div className="fl-onboard-card-actions">
              {((needsMedia && !mediaDir) || (!pgsPending && !pgsInfo?.available && !pgsInfo?.configured)) ? (
                <button
                  type="button"
                  className="fl-onboard-ghost"
                  disabled={picking !== null}
                  onClick={() => setStep(4)}
                >
                  稍后配置
                </button>
              ) : <span />}
              <button
                type="button"
                className="fl-onboard-cta is-sm"
                disabled={picking !== null}
                onClick={() => setStep(4)}
              >
                下一步 →
              </button>
            </div>
          </section>
        )}

        {step === 4 && (
          <section className="fl-onboard-card is-wide">
            <div className="fl-onboard-ready-banner">
              <span className="fl-onboard-ready-icon" aria-hidden="true">
                <svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="10" cy="10" r="7.4" />
                  <path className="fl-onboard-stepper-tick" d="M6.8 10.2 9.1 12.4 13.5 7.8" />
                </svg>
              </span>
              <div className="fl-onboard-ready-copy">
                <strong>
                  {modeChoice === 'handdraw'
                    ? '工作台已就绪 · 纯手绘与双库模式'
                    : modeChoice === 'minimal'
                      ? '工作台已就绪 · 极简创作模式'
                      : modeChoice === 'custom'
                        ? '工作台已就绪 · 自定义工作区'
                        : '工作台已就绪 · 完整痛车工作站'}
                </strong>
                <span>
                  {modeChoice === 'handdraw'
                    ? '左侧栏随时切换以下模块，随时可在「设置」切回完整模式。'
                    : modeChoice === 'minimal'
                      ? '左侧栏随时切换以下模块，随时可在「设置」调整工作区模式。'
                      : modeChoice === 'custom'
                        ? '已保留你在设置中手动勾选的侧栏模块与启动页；随时可在「设置」继续微调。'
                        : `${portrait.ready ? `${engine.shortLabel}可用` : '本地环境检查完成'} · 左侧栏随时可切换任意模块，也可以在「设置」调整工作区模式。`}
                </span>
              </div>
            </div>
            <div className="fl-onboard-flow-wrap">
              {(() => {
                const flowItems =
                  modeChoice === 'handdraw'
                    ? HANDDRAW_STEPS
                    : modeChoice === 'minimal'
                      ? MINIMAL_STEPS
                      : modeChoice === 'custom'
                        ? [...WORKFLOW_STEPS, ...STANDALONE_TOOLS, PROJECTS_CARD].filter((item) => pageAvailable(item.id, settings))
                        : WORKFLOW_STEPS
                const toolItems =
                  modeChoice === 'full'
                    ? STANDALONE_TOOLS
                    : modeChoice === 'minimal'
                      ? MINIMAL_TOOLS
                      : []
                const flowClass =
                  modeChoice === 'minimal'
                    ? 'fl-onboard-flow is-trio'
                    : modeChoice !== 'full'
                      ? 'fl-onboard-flow is-simple'
                      : 'fl-onboard-flow'
                return (
                  <>
                    <div className={flowClass}>
                      {flowItems.map((item, idx) => {
                        const fullSpan =
                          modeChoice !== 'full' &&
                          modeChoice !== 'minimal' &&
                          flowItems.length % 2 === 1 &&
                          idx === flowItems.length - 1
                        return (
                          <div
                            key={item.id}
                            className={'fl-onboard-flow-item' + (fullSpan ? ' is-full-span' : '')}
                          >
                            <span className="fl-onboard-flow-icon" aria-hidden="true">
                              <RailGlyph id={item.id} size={18} />
                            </span>
                            {fullSpan ? (
                              <div className="fl-onboard-tool-body">
                                <strong>{item.title}</strong>
                                <p>{item.desc}</p>
                              </div>
                            ) : (
                              <>
                                <strong>{item.title}</strong>
                                <p>{item.desc}</p>
                              </>
                            )}
                          </div>
                        )
                      })}
                    </div>
                    {toolItems.length > 0 && (
                      <div className="fl-onboard-tools" aria-label="常驻独立工具">
                        {toolItems.map((item, idx) => (
                          <div
                            key={item.id}
                            className={
                              'fl-onboard-tool-item' +
                              (toolItems.length % 2 === 1 && idx === toolItems.length - 1 ? ' is-full-span' : '')
                            }
                          >
                            <span className="fl-onboard-flow-icon" aria-hidden="true">
                              <RailGlyph id={item.id} size={17} />
                            </span>
                            <div className="fl-onboard-tool-body">
                              <strong>{item.title}</strong>
                              <p>{item.desc}</p>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </>
                )
              })()}
            </div>
            <div className="fl-onboard-card-actions">
              <button type="button" className="fl-onboard-ghost" onClick={() => setStep(3)}>
                ← 上一步
              </button>
              <button
                type="button"
                className="fl-onboard-cta is-sm"
                onClick={() => {
                  const isManual = settings.simpleModePreference === 'manual'
                  const shouldApplyMode = (!isManual || userPickedMode) && modeChoice !== 'custom'
                  if (shouldApplyMode) {
                    const nextStart =
                      modeChoice === 'handdraw' ? '06' : modeChoice === 'minimal' ? '03' : '01'
                    const nextPref = userPickedMode ? 'manual' : (settings.simpleModePreference ?? 'automatic')
                    if (modeChoice === 'handdraw' || modeChoice === 'minimal' || userPickedMode) {
                      setSettings({
                        workspaceMode: modeChoice,
                        startPage: nextStart,
                        simpleModePreference: nextPref,
                      })
                    }
                    const nextScope = { workspaceMode: modeChoice, simpleMode: modeChoice === 'minimal' }
                    if (pageAvailable(nextStart, nextScope)) {
                      go(nextStart)
                    }
                  } else {
                    const target = pageAvailable(settings.startPage, settings)
                      ? settings.startPage
                      : defaultPageForSettings(settings)
                    go(target)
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
