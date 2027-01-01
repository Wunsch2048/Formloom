import { Choice, Info, Range, SelectMenu, SliderReset } from './controls'
import { useCallback, useEffect, useRef, useState } from 'react'
import { api, pickDirectory } from './api'
import { useApp } from './store'
import { Icon, Seg } from './ui'
import { onSpotlightMove, triggerClickSpark } from './motion/MotionPrimitives'
import { LatticeLoader } from './motion/MicroPrimitives'
import { Scene, useScene } from './Scene'
import type { Look, RiskFocus } from './Scene'
import type { Data } from './types'
import { ResourceImage } from './sceneAssets'
import { AppearancePanel, appearanceKey } from './Appearance'
import {
  clearLiveryVehiclePick,
  createLiveryDocument,
  deleteLiveryDocument,
  dispatchLivery3DTransfer,
  dispatchLiveryLibraryRefresh,
  getLiveryVehiclePick,
  LIVERY_VEHICLE_PICK_EVENT,
  type LiveryVehiclePickIntent,
} from './livery3d/liveryApi'

const opts = (entries: string[][]) =>
  entries.map(([value, label]) => ({ value, label }))
const carName = (v: Data) =>
  v.short_zh || v.short_en || v.full_name || v.model || '车型 ' + v.ordinal
function carSubtitle(v: Data, title: string, brandsMap?: Record<string, string>): string {
  const parts: string[] = []
  if (v.game_favorite) parts.push('游戏收藏')
  if (v.year) parts.push(String(v.year))
  const en = String(v.short_en || v.model_en || '').trim()
  if (en && en !== title) {
    parts.push(en)
  } else if (!v.year) {
    const brand = String(v.brand_name || brandsMap?.[v.brand_id] || '').trim()
    if (brand && !title.toLowerCase().includes(brand.toLowerCase())) parts.push(brand)
    const modelEn = String(v.model_en || '').trim()
    if (modelEn && !title.toLowerCase().includes(modelEn.toLowerCase())) parts.push(modelEn)
    if (!parts.length && brand) parts.push(brand)
  }
  return parts.join(' · ')
}
const carPageSize = 48
const localityKey = (path?: string) => (path ?? '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
const hasDirtyArtwork = () =>
  Boolean((window as unknown as { __FORMLOOM_ARTWORK_DIRTY__?: boolean }).__FORMLOOM_ARTWORK_DIRTY__)
const sanitizeUdpPort = (raw: unknown): number => {
  const n = Math.trunc(Number(raw))
  return Number.isFinite(n) && n >= 1 && n <= 65535 ? n : 5500
}
const isValidUdpPort = (raw: unknown): boolean => {
  const n = Number(raw)
  return Number.isInteger(n) && n >= 1 && n <= 65535
}
function inventoryFingerprint(v: Data | null): string {
  if (!v) return ''
  const brands = v.brands && typeof v.brands === 'object'
    ? Object.entries(v.brands as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))
    : []
  return JSON.stringify([
    v.version ?? null,
    localityKey(v.media_dir),
    v.count ?? null,
    v.media_available ?? null,
    v.media_error ?? null,
    v.rescan_required ?? null,
    brands,
  ])
}
function telemetryEqual(a: Data, b: Data): boolean {
  if (a === b) return true
  const aIps = Array.isArray(a.lan_ips) ? a.lan_ips : []
  const bIps = Array.isArray(b.lan_ips) ? b.lan_ips : []
  if (aIps.length !== bIps.length || aIps.some((ip, i) => String(ip) !== String(bIps[i]))) return false
  return (
    a.state === b.state &&
    Number(a.port || 0) === Number(b.port || 0) &&
    Number(a.ordinal || 0) === Number(b.ordinal || 0) &&
    Number(a.packets || 0) === Number(b.packets || 0) &&
    Number(a.last_packet_len || 0) === Number(b.last_packet_len || 0) &&
    Boolean(a.port_conflict_risk) === Boolean(b.port_conflict_risk) &&
    Number(a.vehicle?.ordinal || 0) === Number(b.vehicle?.ordinal || 0) &&
    (a.vehicle?.short_zh ?? '') === (b.vehicle?.short_zh ?? '') &&
    (a.vehicle?.short_en ?? '') === (b.vehicle?.short_en ?? '') &&
    (a.vehicle?.full_name ?? '') === (b.vehicle?.full_name ?? '') &&
    (a.vehicle?.model ?? '') === (b.vehicle?.model ?? '')
  )
}
async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    /* Fallback to legacy execCommand below. */
  }
  try {
    const area = document.createElement('textarea')
    area.value = text
    area.style.position = 'fixed'
    area.style.opacity = '0'
    area.style.pointerEvents = 'none'
    document.body.appendChild(area)
    area.select()
    const ok = document.execCommand('copy')
    area.remove()
    return ok
  } catch {
    return false
  }
}
const status: Record<string, string> = {
  waiting: '等待 FH6 Data Out',
  driving: '行驶中',
  last_driven: '上次行驶',
  stopped: '未监听',
}
const regionNames: Record<string, string> = {
  Top: '顶部', Left: '左车身', Right: '右车身', Front: '车头', Back: '车尾', Wing: '尾翼',
  Glass_Top: '天窗', Glass_Left: '左侧车窗', Glass_Right: '右侧车窗',
  Glass_Front: '前挡风玻璃', Glass_Back: '后挡风玻璃',
}
const regionLooks: Record<string, Look> = {
  Top: 'top_rear', Left: 'left', Right: 'right', Front: 'front', Back: 'rear', Wing: 'rear',
  Glass_Top: 'top_rear', Glass_Left: 'left', Glass_Right: 'right', Glass_Front: 'front', Glass_Back: 'rear',
}
const riskSides: Partial<Record<Look, string>> = {
  left: '左车身', right: '右车身', front: '车头', rear: '车尾', top_rear: '顶部',
}
const riskCopy: Record<RiskFocus['kind'], [string, string]> = {
  blocked: ['车漆截断区', '红色沿着贴花会停下的漆面边缘标出。有独立贴花分区的车窗可另贴，饰件和未分区处需避开。'],
  stretch: ['拉伸变形区', '橙色区域的贴花沿两个方向的拉伸比例相差至少两倍。脸、眼睛和文字尽量避开。'],
  seam: ['接缝与串色风险', '紫色标出相邻贴花分区的交界和重复归属处。跨区的线条可能断开或串色。'],
  side_top: ['侧身借顶', '蓝色部位紧邻侧身，贴花却归车顶。图案跨到这里时需在顶部补齐。支持跨顶的车面可用「跨车身裁切」拼接。'],
}

function HazardView({ project, active }: { project: Data | null; active: boolean }) {
  const { mutateProject, notify } = useApp()
  const vehicle = project?.vehicle
  const config = appearanceKey(vehicle?.appearance)
  const info = useScene(vehicle?.ordinal ? project?.id : undefined, 'right', vehicle?.ordinal, config, active)
  const vehicleKey = (project?.id || '') + '/' + (vehicle?.ordinal || '')
  const vehicleConfigKey = vehicleKey + '/' + config
  const lastSupportedVehicle = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (info.scene) lastSupportedVehicle.current = info.scene.appearance_available ? vehicleKey : undefined
  }, [info.scene, vehicleKey])
  const showAppearance = info.scene?.appearance_available ?? (lastSupportedVehicle.current === vehicleKey)
  const [look, setLook] = useState<Look>('right'),
    [reset, setReset] = useState(0)
  const [haz, setHaz] = useState(true),
    [uv, setUv] = useState(false),
    [grid, setGrid] = useState(false)
  const [riskReport, setRiskReport] = useState<{ model: string; cards: RiskFocus[] } | null>(null)
  const [riskFailed, setRiskFailed] = useState<'' | 'missing' | 'load'>('')
  const [riskAttempt, setRiskAttempt] = useState(0)
  const [selectedRisk, setSelectedRisk] = useState<RiskFocus | null>(null)
  const [trySquare, setTrySquare] = useState(false),
    [squareSize, setSquareSize] = useState(10),
    [squareStatus, setSquareStatus] = useState<'atlas' | 'surface' | 'unavailable' | null>(null)
  const [regions, setRegions] = useState(false)
  const regionColors = Object.entries((info.scene?.livery_regions || {}) as Record<string, string>)
  const model = info.scene?.model_sha256 as string | undefined
  const cards = riskReport?.model === model ? riskReport?.cards || [] : []
  const focused = cards.find(card => card === selectedRisk) || null
  const riskLoadedKeyRef = useRef('')
  useEffect(() => {
    setTrySquare(false)
    setSquareStatus(null)
    setSelectedRisk(null)
  }, [vehicleConfigKey])
  useEffect(() => {
    if (info.scene && !regionColors.length) setRegions(false)
  }, [info.scene, regionColors.length])
  useEffect(() => {
    if (trySquare && info.scene && !info.scene.model_url) {
      setTrySquare(false)
      setSquareStatus(null)
    }
  }, [trySquare, info.scene])
  useEffect(() => {
    const requestKey = (project?.id || '') + ':' + (model || '') + ':' + riskAttempt
    if (!model || !project?.id) {
      riskLoadedKeyRef.current = ''
      setRiskReport(null)
      setRiskFailed('')
      setSelectedRisk(null)
      setSquareStatus(null)
      return
    }
    if (riskLoadedKeyRef.current === requestKey) return
    if (!active) return
    let alive = true
    // A → B → A may cancel B after it has already cleared A's cards.
    riskLoadedKeyRef.current = ''
    setRiskReport(null)
    setRiskFailed('')
    setSelectedRisk(null)
    setSquareStatus(null)
    void api('/projects/' + project.id + '/vehicle-scene/player-risks?model=' + model)
      .then(result => {
        if (!alive) return
        if (result?.model_sha256 === model && result.has_native_seams && Array.isArray(result.cards) &&
            result.cards.every((card: RiskFocus) => card.samples && card.depth_axis && card.sections)) {
          riskLoadedKeyRef.current = requestKey
          setRiskReport({ model, cards: result.cards })
        } else {
          setRiskFailed(result?.model_sha256 === model && result.has_native_seams === false ? 'missing' : 'load')
        }
      })
      .catch(() => { if (alive) setRiskFailed('load') })
    return () => { alive = false }
  }, [model, project?.id, riskAttempt, active])
  const selectLook = (view: Look) => {
    setSelectedRisk(null)
    setLook(view)
    setReset(n => n + 1)
  }
  const toggleOverlayLayer = (isOn: boolean, setter: (value: boolean) => void) => {
    if (selectedRisk && isOn) {
      setSelectedRisk(null)
      return
    }
    setSelectedRisk(null)
    setter(!isOn)
  }
  const vehicleLabel = vehicle?.ordinal ? carName(vehicle) : '未选择车辆'
  const riskReady = Boolean(riskReport?.model === model && riskReport)
  const riskLoading = !riskReady && !riskFailed && (Boolean(model) || (Boolean(vehicle?.ordinal) && !info.error))
  return (
    <div className="m01-3d-grid">
      <div className="panel viewport-3d-panel">
        <div className="stage-toolbar m01-3d-toolbar">
          <Seg
            value={look}
            onChange={(v) => selectLook(v as Look)}
            options={opts([
              ['left', '左车身'],
              ['right', '右车身'],
              ['front', '车头'],
              ['front45', '前 45°'],
              ['top_rear', '俯视'],
              ['rear', '车尾'],
            ])}
          />
          {trySquare && (
            <label className="studio-inline studio-square-tools">
              试贴大小
              <Range
                min={3}
                max={22}
                value={squareSize}
                aria-label="试贴大小"
                onChange={event => setSquareSize(event.target.valueAsNumber)}
              />
              <SliderReset dirty={squareSize !== 10} onReset={() => setSquareSize(10)} />
            </label>
          )}
          <div className="studio-inline">
            {[
              [haz, setHaz, '禁区红斜纹'],
              [uv, setUv, '贴花拉伸'],
              [grid, setGrid, '棋盘格'],
            ].map(([on, set, label]) => (
              <button
                key={String(label)}
                type="button"
                className={'btn-secondary btn-compact' + (on && !focused ? ' active' : '')}
                aria-pressed={Boolean(on && !focused)}
                onClick={() => toggleOverlayLayer(Boolean(on), set as (a: boolean) => void)}
                disabled={!info.catalog && !info.scene?.model_url}
              >
                {String(label)}
              </button>
            ))}
            <button
              type="button"
              className={'btn-secondary btn-compact' + (regions && !focused ? ' active' : '')}
              aria-pressed={regions && !focused}
              disabled={!regionColors.length}
              onClick={() => toggleOverlayLayer(regions, setRegions)}
            >
              游戏部位
            </button>
            <button
              type="button"
              className={'btn-secondary btn-compact' + (trySquare ? ' active' : '')}
              aria-pressed={trySquare}
              disabled={!info.scene?.model_url}
              onClick={() => {
                setTrySquare(!trySquare)
                setSquareStatus(null)
                setSelectedRisk(null)
              }}
            >
              方形试贴
            </button>
            <Info text="点击车漆放置或移动方形，观察贴花被拉长、剪切或截断的位置。" />
          </div>
        </div>
        <div className={'viewport-3d-stage' + (trySquare ? ' studio-square-active' : '')}>
          <div className="floor-grid" />
          {active && (
            <Scene
              info={info}
              look={look}
              reset={reset}
              hazards={haz}
              stretch={uv}
              checker={grid}
              liveryRegions={regions}
              riskFocus={focused}
              smoothLook
              inspectShell
              squareSize={trySquare ? squareSize : 0}
              onSquare={setSquareStatus}
            />
          )}
          <div className="stage-corner tl" data-tooltip={vehicleLabel}>
            {vehicleLabel}
          </div>
          <div className="orbit-hud">
            <button
              type="button"
              className="btn-secondary btn-compact"
              onClick={() => setReset((v) => v + 1)}
            >
              重置镜头
            </button>
          </div>
        </div>
      </div>
      <aside className="panel defect-sidebar">
        <div className="section-head">
          <strong className="section-title">避坑清单</strong>
          <Info text="检查左右、前后和顶部，每类只列占比最高的一面。百分比按该视角可识别的车壳采样点计算，标记边线已加粗。" />
        </div>
        {riskLoading ? (
          <div className="studio-risk-summary" role="status">
            <LatticeLoader size={15} inline label={model ? '正在检查车壳…' : '正在载入车壳…'} />
          </div>
        ) : (
          <strong className="studio-risk-summary" role="status">
            {riskReady
              ? cards.length ? '点击查看标记 · ' + cards.length + ' 项提示' : '未发现明显风险'
              : riskFailed === 'missing'
                ? '缺少可核验的贴花分区，暂时无法判断风险'
                : riskFailed ? '避坑清单未加载，请重新检查车壳' : '车壳未就绪'}
          </strong>
        )}
        {riskFailed && (
          <button
            type="button"
            className="btn-secondary btn-compact"
            onClick={() => setRiskAttempt(n => n + 1)}
          >
            重新检查车壳
          </button>
        )}
        {trySquare && squareStatus === 'unavailable' && (
          <span role="status" className="appearance-note">此处无法试贴</span>
        )}
        <div className="defect-list">
          {cards.map(card => (
            <div className="studio-risk-row" key={card.kind} data-kind={card.kind}>
              <button
                type="button"
                className="studio-defect"
                aria-pressed={card === focused}
                onClick={() => {
                  setSelectedRisk(card === focused ? null : card)
                  setLook(card.view)
                  setReset(n => n + 1)
                  setTrySquare(false)
                }}
              >
                <strong>{riskCopy[card.kind]?.[0] || card.kind}</strong>
                <span className="section-meta">{riskSides[card.view]} · {card.share < 1 ? '<1' : Math.round(card.share)}%</span>
              </button>
              <Info text={riskCopy[card.kind]?.[1] || ''} />
            </div>
          ))}
          {regions && !focused && !!regionColors.length && (
            <div className="studio-region-legend">
              <strong>原厂贴花部位</strong>
              <ul className="studio-region-key">
                {regionColors.map(([key, color]) => (
                  <li key={key}>
                    <button type="button" onClick={() => selectLook(regionLooks[key] || 'front45')}>
                      <span style={{ backgroundColor: color }} />{regionNames[key] || key}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
        {info.scene?.appearance_warnings?.map((message: string) => (
          <span key={message} role="status" className="appearance-note">{message}</span>
        ))}
        {!!project && !!vehicle?.ordinal && (showAppearance || !!config) && (
          <AppearancePanel
            key={vehicleKey}
            ordinal={vehicle.ordinal}
            value={vehicle.appearance}
            onSave={async (appearance) => {
              try {
                return await mutateProject('/projects/' + project.id + '/appearance', { appearance }, vehicle.ordinal)
              } catch (err) {
                notify(err instanceof Error ? err.message : String(err))
                throw err
              }
            }}
          />
        )}
      </aside>
    </div>
  )
}

function useVehicleInventory(ready: boolean, active: boolean, mediaPath: string,
  setSettings: (patch: { mediaPath: string }) => void, notify: (text: string) => void) {
  const [inventory, setInventory] = useState<Data | null>(null)
  const [syncing, setSyncing] = useState(false)
  const [needsLocation, setNeedsLocation] = useState(false)
  const [indexError, setIndexError] = useState('')
  const [signal, setSignal] = useState(0)
  const work = useRef({
    generation: 0,
    path: undefined as string | undefined,
    read: 0,
    scan: 0,
    checked: false,
    inventory: null as Data | null,
  })
  const commit = useCallback((value: Data) => {
    const previous = work.current.inventory
    const changed = Boolean(value.changed) || (Boolean(previous) && (
      previous!.version !== value.version ||
      localityKey(previous!.media_dir) !== localityKey(value.media_dir)
    ))
    if (previous && !changed && inventoryFingerprint(previous) === inventoryFingerprint(value)) {
      return
    }
    work.current.inventory = value
    setInventory(value)
    if (changed) {
      window.dispatchEvent(new CustomEvent('formloom:vehicle-index', { detail: 'garage' }))
    }
  }, [])
  const sync = useCallback(async (path: string | null, fallback?: Data) => {
    const state = work.current
    if (!path || state.scan) return
    const run = ++state.generation
    state.scan = run
    state.read = 0
    performance.mark('formloom.vehicle.rebuild')
    setSyncing(true)
    setIndexError('')
    try {
      const result = await api('/vehicles/index', { media_dir: path })
      if (run !== state.generation) return
      state.path = localityKey(result.media_dir)
      state.checked = true
      setSettings({ mediaPath: result.media_dir })
      setNeedsLocation(false)
      setIndexError('')
      commit(result)
      if (!fallback) notify('已同步 ' + result.count + ' 台车辆')
    } catch (error) {
      if (run !== state.generation) return
      const detail = error instanceof Error ? error.message : String(error)
      if (fallback && !state.inventory) commit(fallback)
      if (!state.inventory?.version) setIndexError(detail)
      if (!fallback || !fallback.version) notify(detail)
    } finally {
      state.scan = 0
      setSyncing(false)
      if (run !== state.generation) setSignal(value => value + 1)
    }
  }, [commit, notify, setSettings])
  const retryIndex = useCallback(() => {
    const state = work.current
    state.checked = false
    setIndexError('')
    setSignal(value => value + 1)
  }, [])
  useEffect(() => {
    const state = work.current
    const invalidate = (event: Event) => {
      if (event instanceof CustomEvent && event.detail === 'garage') return
      state.generation++
      state.read = 0
      state.checked = false
      setSignal(value => value + 1)
    }
    window.addEventListener('formloom:vehicle-index', invalidate)
    return () => {
      state.generation++
      state.checked = false
      state.read = 0
      window.removeEventListener('formloom:vehicle-index', invalidate)
    }
  }, [])
  useEffect(() => {
    const state = work.current
    const mediaKey = ready ? localityKey(mediaPath) : undefined
    if (state.path !== mediaKey) {
      state.path = mediaKey
      state.generation++
      state.read = 0
      state.checked = false
    }
    if (!ready) return
    let lastCheckAt = 0
    const check = async (quiet: boolean) => {
      if (state.read || state.scan) return
      lastCheckAt = Date.now()
      const run = ++state.generation
      state.read = run
      try {
        const index = await api('/vehicles/index')
        if (run !== state.generation) return
        setIndexError('')
        if (index.media_available === false) {
          state.checked = true
          setNeedsLocation(false)
          commit(index)
          return
        }
        let path = mediaPath || index.media_dir
        if (index.version && !index.rescan_required && localityKey(index.media_dir) === localityKey(path)) {
          state.checked = true
          if (!quiet) performance.mark('formloom.vehicle.cached-index')
          setNeedsLocation(false)
          commit(index)
          return
        }
        if (!path && !quiet) {
          performance.mark('formloom.vehicle.discover')
          const detected = await api('/vehicles/sources')
          if (run !== state.generation) return
          if (detected.sources.length === 1) path = detected.sources[0].media_dir
          setNeedsLocation(detected.sources.length !== 1)
        }
        state.checked = true
        if (path) await sync(path, index)
        else commit(index)
      } catch (error) {
        if (run === state.generation) {
          if (!state.inventory) {
            state.checked = false
            setIndexError(error instanceof Error ? error.message : String(error))
          }
          if (!quiet) notify(error instanceof Error ? error.message : String(error))
        }
      } finally {
        if (state.read === run) state.read = 0
      }
    }
    if (!state.checked) void check(false)
    if (!active) return
    const refresh = () => {
      if (document.hidden || state.inventory?.media_available === false) return
      void check(true)
    }
    const focusRefresh = () => {
      if (document.hidden || state.inventory?.media_available === false || Date.now() - lastCheckAt < 10_000) return
      void check(true)
    }
    const timer = window.setInterval(refresh, 30000)
    window.addEventListener('focus', focusRefresh)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', focusRefresh)
    }
  }, [ready, active, mediaPath, signal, commit, notify, sync])
  return { inventory, needsLocation, syncing, sync, indexError, retryIndex }
}

const garageCollator = new Intl.Collator(['zh-CN', 'en'], {
  numeric: true,
  sensitivity: 'base',
})

export function Garage() {
  const {
    project,
    go,
    createProject,
    mutateProject,
    setSide,
    settings,
    setSettings,
    notify,
    openProject,
    caps,
    lastProject,
    page,
    cueArtwork,
    editorWorkspace,
  } = useApp()
  const [mode, setMode] = useState('wall'),
    [access, setAccess] = useState('manual'),
    [scope, setScope] = useState('all'),
    [brand, setBrand] = useState(''),
    [sortBy, setSortBy] = useState<'default' | 'name_asc' | 'name_desc' | 'brand_asc' | 'year_desc' | 'year_asc' | 'ordinal_asc'>('default')
  const [term, setTerm] = useState(''),
    [q, setQ] = useState(''),
    [cars, setCars] = useState<Data[]>([]),
    [total, setTotal] = useState(0)
  const [refresh, setRefresh] = useState(0),
    [chosen, setChosen] = useState<Data | null>(null)
  const [busy, setBusy] = useState(false),
    [message, setMessage] = useState(''),
    [recent, setRecent] = useState<Data | null>(null)
  const [tele, setTele] = useState<Data>({})
  const [teleError, setTeleError] = useState('')
  const [teleBusy, setTeleBusy] = useState(false)
  const [autoFollowTele, setAutoFollowTele] = useState(true)
  const configuredUdpPort = sanitizeUdpPort(settings.udpPort)
  const [portDraft, setPortDraft] = useState(() => String(configuredUdpPort))
  const lastTeleOrdinal = useRef<number | null>(null)
  const failedTeleOrdinal = useRef<number | null>(null)
  const teleFreshRef = useRef(false)
  const [guideDismissed, dismissGuide] = useState(false)
  const [player, setPlayer] = useState<Data | null>(null),
    [playerSyncing, setPlayerSyncing] = useState(false),
    [playerError, setPlayerError] = useState(''),
    [playerStatusError, setPlayerStatusError] = useState(false)
  const playerAccount = String(player?.selected || '')
  const playerName = player?.accounts?.find((a: Data) => a.key === playerAccount)?.label
  const garageRequest = useRef(0)
  const syncingGarage = useRef(false)
  const failedAccount = useRef('')
  const playerScope = scope === 'owned' || scope === 'fav'
  const listAccount = playerScope ? playerAccount : ''
  const playerWarning = playerStatusError ? '暂时无法核对游戏车库状态' : playerError ||
    (playerScope && player?.location?.configured && !player.location.available
      ? '指定的存档目录不可用，请接回原磁盘或到设置更改'
      : playerScope && player?.stale ? '游戏存档已变动或不可读，当前显示上次同步的车库' : '')
  const needsPlayerSave = scope === 'owned' && !player?.synced
  const ready = !!caps && Object.keys(caps).length > 0
  const { inventory, needsLocation, syncing, sync, indexError, retryIndex } = useVehicleInventory(
    ready,
    page === '01',
    settings.mediaPath,
    setSettings,
    notify,
  )
  const indexVersion = inventory?.version
  const indexMedia = inventory?.media_dir
  const indexReady = inventory !== null
  const mediaUnavailable = inventory?.media_available === false
  const brandsRef = useRef<Record<string, string> | undefined>(undefined)
  brandsRef.current = inventory?.brands as Record<string, string> | undefined
  const activeBrand = inventory?.brands?.[brand] ? brand : ''
  const selecting = useRef(false)
  const favInFlightRef = useRef<Set<number>>(new Set())
  const favRemovedRef = useRef<Set<number>>(new Set())
  const offsetRef = useRef(0)
  const pickSeqRef = useRef(0)
  const pageRef = useRef(page)
  pageRef.current = page
  const garageGrid = useRef<HTMLDivElement>(null)
  const garageTail = useRef<HTMLDivElement>(null)
  const loadGaragePage = useRef<() => void>(() => {})
  const allPagesCacheRef = useRef<Map<string, Data[]>>(new Map())
  useEffect(() => {
    setPortDraft(String(configuredUdpPort))
  }, [configuredUdpPort])
  useEffect(() => {
    if (inventory) setBrand(previous => previous && !inventory.brands?.[previous] ? '' : previous)
  }, [inventory])
  useEffect(() => {
    setChosen(null)
  }, [project?.id, project?.vehicle?.ordinal])
  useEffect(() => {
    lastTeleOrdinal.current = null
    failedTeleOrdinal.current = null
  }, [project?.id])
  useEffect(() => {
    if (mode === '3d' && !project?.vehicle?.ordinal) setMode('wall')
  }, [mode, project?.vehicle?.ordinal])
  useEffect(() => {
    if (!ready || page !== '01') return
    let live = true, pending = false, attempted = '', lastCheckAt = 0
    const check = async () => {
      if (!live || pending || syncingGarage.current || document.hidden) return
      lastCheckAt = Date.now()
      pending = true
      const ticket = ++garageRequest.current
      try {
        const result = await api('/vehicles/player-garage')
        if (!live || ticket !== garageRequest.current) return
        setPlayerStatusError(false)
        setPlayer(result)
        if (result.synced && !result.stale) {
          setPlayerError('')
          failedAccount.current = ''
        }
        const version = result.selected + ':' + result.source_version
        if (result.available && result.selected && (!result.synced || result.stale) && result.source_version && version !== attempted) {
          attempted = version
          await syncPlayerGarage(result.selected)
        }
      } catch {
        if (live && ticket === garageRequest.current) setPlayerStatusError(true)
      } finally {
        pending = false
      }
    }
    const focusCheck = () => {
      if (document.hidden || Date.now() - lastCheckAt < 10_000) return
      void check()
    }
    void check()
    const timer = window.setInterval(check, 15000)
    window.addEventListener('focus', focusCheck)
    document.addEventListener('visibilitychange', focusCheck)
    return () => {
      live = false
      window.clearInterval(timer)
      window.removeEventListener('focus', focusCheck)
      document.removeEventListener('visibilitychange', focusCheck)
    }
  }, [ready, page])
  useEffect(() => {
    const t = window.setTimeout(() => setQ(term.trim()), 180)
    return () => window.clearTimeout(t)
  }, [term])
  const [carsLoading, setCarsLoading] = useState(true)
  const [scopeAnim, setScopeAnim] = useState<'left' | 'right' | ''>('')
  const scopeRef = useRef(scope)
  scopeRef.current = scope
  const prevScopeRef = useRef(scope)
  useEffect(() => {
    const order = ['all', 'owned', 'fav', 'recent']
    const prevIdx = order.indexOf(prevScopeRef.current)
    const nextIdx = order.indexOf(scope)
    prevScopeRef.current = scope
    if (prevIdx !== -1 && nextIdx !== -1 && prevIdx !== nextIdx) {
      setScopeAnim(nextIdx > prevIdx ? 'right' : 'left')
      const t = window.setTimeout(() => setScopeAnim(''), 180)
      return () => window.clearTimeout(t)
    }
  }, [scope])
  const playerReadyForScope = playerScope ? Boolean(player) : false
  const prevPlayerAccountRef = useRef(playerAccount)
  const lastQueryKeyRef = useRef('')
  useEffect(() => {
    if (!ready || !indexReady) return
    const queryKey = [q, activeBrand, scope, sortBy, listAccount, String(needsPlayerSave)].join('|')
    const queryChanged = lastQueryKeyRef.current !== '' && lastQueryKeyRef.current !== queryKey
    lastQueryKeyRef.current = queryKey
    const accountChanged = Boolean(
      playerScope &&
      prevPlayerAccountRef.current &&
      prevPlayerAccountRef.current !== playerAccount,
    )
    let live = true
    let limit = Infinity, pending = false
    let yearMatches: Data[] | undefined
    offsetRef.current = 0
    favRemovedRef.current.clear()
    setMessage('')
    if (needsPlayerSave) {
      setCars([])
      setTotal(0)
      setCarsLoading(false)
      loadGaragePage.current = () => {}
      return
    }
    if (scope === 'fav' && !player && !playerStatusError) {
      setCars([])
      setTotal(0)
      setCarsLoading(true)
      loadGaragePage.current = () => {}
      return
    }
    if (queryChanged || accountChanged || cars.length === 0) {
      setCarsLoading(true)
    }
    if (accountChanged) {
      setCars([])
      setTotal(0)
    }
    async function fetchCars() {
      const reqOffset = offsetRef.current
      const filters = (query: string) => new URLSearchParams({q: query, brand: activeBrand,
        player_scope: scope === 'owned' ? 'owned' : scope === 'fav' ? 'combined_favorites' : 'all',
        ...(playerScope ? {player_account: listAccount} : {}),
        recent: String(scope === 'recent'), wall_order:'true'})
      async function allPages(query: string) {
        const cacheKey = [
          String(indexVersion ?? ''),
          String(indexMedia ?? ''),
          scope,
          listAccount,
          activeBrand,
          String(refresh),
          query,
        ].join('|')
        const cached = allPagesCacheRef.current.get(cacheKey)
        if (cached) return cached
        const url = '/vehicles?' + filters(query) + '&limit=200'
        const first = await api(url)
        const pages = await Promise.all(
          Array.from({length: Math.max(0, Math.ceil(first.total / 200) - 1)},
                     (_, i) => api(url + '&offset=' + (i + 1) * 200)),
        )
        const combined = [...first.items, ...pages.flatMap(page => page.items)] as Data[]
        const cache = allPagesCacheRef.current
        if (cache.size >= 24) {
          const oldest = cache.keys().next().value
          if (oldest !== undefined) cache.delete(oldest)
        }
        cache.set(cacheKey, combined)
        return combined
      }
      let rows: Data[], totalCount: number
      const cmpText = (a: string, b: string) => garageCollator.compare(a, b)
      const brandLabel = (car: Data, brandsMap?: Record<string, string>) =>
        String(car.brand_name || brandsMap?.[car.brand_id] || car.brand_id || car.brand || '')
      const applySort = (list: Data[]) => {
        const brandsMap = brandsRef.current
        const copy = [...list]
        if (sortBy === 'name_asc') {
          copy.sort((a, b) => cmpText(carName(a), carName(b)) || a.ordinal - b.ordinal)
        } else if (sortBy === 'name_desc') {
          copy.sort((a, b) => cmpText(carName(b), carName(a)) || a.ordinal - b.ordinal)
        } else if (sortBy === 'brand_asc') {
          copy.sort((a, b) =>
            cmpText(brandLabel(a, brandsMap), brandLabel(b, brandsMap)) ||
            cmpText(carName(a), carName(b)) ||
            a.ordinal - b.ordinal,
          )
        } else if (sortBy === 'year_desc') {
          copy.sort((a, b) => (Number(b.year) || -1) - (Number(a.year) || -1) || cmpText(carName(a), carName(b)))
        } else if (sortBy === 'year_asc') {
          copy.sort((a, b) => (Number(a.year) || 99999) - (Number(b.year) || 99999) || cmpText(carName(a), carName(b)))
        } else if (sortBy === 'ordinal_asc') {
          copy.sort((a, b) => Number(a.ordinal) - Number(b.ordinal))
        } else {
          copy.sort((a, b) => Number(b.last_selected || 0) - Number(a.last_selected || 0)
            || Number(b.thumbnail_available) - Number(a.thumbnail_available) || a.ordinal - b.ordinal)
        }
        return copy
      }
      if (/^(19|20)\d{2}$/.test(q) || sortBy !== 'default') {
        if (!yearMatches) {
          if (/^(19|20)\d{2}$/.test(q)) {
            const [named, abbreviated] = await Promise.all([allPages(q), allPages("'" + q.slice(-2))])
            const matches = abbreviated.filter(car => car.year == null || Number(car.year) === Number(q))
            yearMatches = applySort(Array.from(new Map([...named, ...matches].map(car => [car.ordinal, car])).values()))
          } else {
            yearMatches = applySort(await allPages(q))
          }
        }
        const effectiveMatches = favRemovedRef.current.size
          ? yearMatches.filter(car => !favRemovedRef.current.has(car.ordinal))
          : yearMatches
        totalCount = effectiveMatches.length
        rows = effectiveMatches.slice(reqOffset, reqOffset + carPageSize)
      } else {
        const start = performance.now()
        const page = await api('/vehicles?' + filters(q) + '&limit=' + carPageSize + '&offset=' + reqOffset)
        rows = page.items
        totalCount = page.total
        if (live) performance.measure('formloom.vehicle.page', {
          start, end: performance.now(), detail: { offset: reqOffset, limit: carPageSize, delivered: rows.length },
        })
      }
      if (live) {
        if (reqOffset === 0) {
          setCars(rows)
          if (garageGrid.current) garageGrid.current.scrollTop = 0
        } else setCars(previous => {
          const known = new Set(previous.map(car => car.ordinal))
          return [...previous, ...rows.filter(car => !known.has(car.ordinal))]
        })
        setTotal(totalCount)
        setCarsLoading(false)
        limit = totalCount
        offsetRef.current = rows.length ? reqOffset + rows.length : limit
        setMessage('')
      }
    }
    const requestNext = () => {
      if (!live || pending || offsetRef.current >= limit) return
      pending = true
      void fetchCars().catch((e) => {
        if (live) {
          setMessage(String(e))
          setCarsLoading(false)
        }
      }).finally(() => { pending = false })
    }
    loadGaragePage.current = requestNext
    requestNext()
    return () => {
      live = false
    }
  }, [ready, indexReady, q, activeBrand, scope, sortBy, refresh, indexVersion, indexMedia, needsPlayerSave,
    listAccount, playerScope, playerReadyForScope, playerStatusError])
  useEffect(() => {
    if (playerAccount) prevPlayerAccountRef.current = playerAccount
  }, [playerAccount])
  useEffect(() => {
    const root = garageGrid.current, tail = garageTail.current
    if (!root || !tail || cars.length >= total || message) return
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) loadGaragePage.current()
    }, { root, rootMargin: '0px 0px 360px' })
    observer.observe(tail)
    return () => observer.disconnect()
  }, [mode, cars, total, message])
  useEffect(() => {
    if (!ready || project) return
    let live = true
    api<Data[]>('/projects')
      .then((xs) => {
        if (live)
          setRecent(xs.find((p) => p.id === lastProject) || xs[0] || null)
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [project, ready, lastProject])
  useEffect(() => {
    if (!ready || page !== '01' || access !== 'udp') {
      teleFreshRef.current = false
      return
    }
    teleFreshRef.current = false
    setTeleError('')
    let live = true,
      pollInFlight = false,
      timer: ReturnType<typeof setTimeout> | undefined
    const schedule = () => {
      if (!live || document.hidden) return
      if (timer !== undefined) clearTimeout(timer)
      timer = setTimeout(() => { void poll() }, 1000)
    }
    async function poll() {
      if (!live || document.hidden || pollInFlight) return
      pollInFlight = true
      try {
        const t = await api('/vehicles/telemetry')
        if (!live) return
        teleFreshRef.current = true
        setTeleError('')
        setTele(prev => (telemetryEqual(prev, t) ? prev : t))
      } catch (e) {
        if (live) setTeleError(e instanceof Error ? e.message : String(e))
      } finally {
        pollInFlight = false
        schedule()
      }
    }
    const onVisibility = () => {
      if (!live) return
      if (document.hidden) {
        if (timer !== undefined) {
          clearTimeout(timer)
          timer = undefined
        }
      } else {
        void poll()
      }
    }
    document.addEventListener('visibilitychange', onVisibility)
    void poll()
    return () => {
      live = false
      document.removeEventListener('visibilitychange', onVisibility)
      if (timer !== undefined) clearTimeout(timer)
    }
  }, [ready, page, access])
  const teleVehicle = tele.ordinal
    ? (tele.vehicle || cars.find((c) => c.ordinal === tele.ordinal) || { ordinal: tele.ordinal })
    : null
  const activeUdpPort = sanitizeUdpPort(tele.port || configuredUdpPort)
  const udpPortRisk = Boolean(tele.port_conflict_risk) || (activeUdpPort >= 5200 && activeUdpPort <= 5300)
  const udpRunningPort = tele.port ? Number(tele.port) : 0
  const udpPortOutOfSync = Boolean(udpRunningPort && udpRunningPort !== configuredUdpPort)
  const lanIps: string[] = Array.isArray(tele.lan_ips)
    ? tele.lan_ips.map((ip: unknown) => String(ip).trim()).filter(Boolean)
    : []
  const draftPortNum = Number(portDraft.trim())
  const draftPortValid = isValidUdpPort(draftPortNum)
  const draftPortChanged = draftPortValid && (
    draftPortNum !== configuredUdpPort || (Boolean(udpRunningPort) && draftPortNum !== udpRunningPort)
  )
  const [liveryPick, setLiveryPick] = useState<LiveryVehiclePickIntent | null>(() => getLiveryVehiclePick())
  const liveryPickRef = useRef(liveryPick)
  liveryPickRef.current = liveryPick
  useEffect(() => {
    const syncPick = () => setLiveryPick(getLiveryVehiclePick())
    window.addEventListener(LIVERY_VEHICLE_PICK_EVENT, syncPick)
    return () => window.removeEventListener(LIVERY_VEHICLE_PICK_EVENT, syncPick)
  }, [])
  useEffect(() => {
    if (page === '01') setLiveryPick(getLiveryVehiclePick())
    else if (getLiveryVehiclePick()) {
      pickSeqRef.current++
      clearLiveryVehiclePick()
    }
  }, [page])
  useEffect(() => {
    if (liveryPick) {
      setMode('wall')
      setAccess('manual')
    }
  }, [liveryPick])
  const selected = chosen || (project?.vehicle?.ordinal ? project.vehicle : null)
  const showLocationGuide = needsLocation && !indexMedia && !settings.mediaPath && !guideDismissed && !mediaUnavailable
  async function rebindUdpPort(nextPort: number) {
    if (teleBusy) return
    if (!isValidUdpPort(nextPort)) {
      notify('UDP 端口需在 1–65535 之间')
      return
    }
    setTeleBusy(true)
    setTeleError('')
    try {
      const wasListening = Boolean(tele.port)
      if (wasListening) await api('/vehicles/telemetry/stop', {})
      setSettings({ udpPort: nextPort })
      setPortDraft(String(nextPort))
      if (wasListening) {
        lastTeleOrdinal.current = null
        failedTeleOrdinal.current = null
        const next = await api('/vehicles/telemetry/listen', { port: nextPort })
        teleFreshRef.current = true
        setTele(next)
      } else {
        setTele((prev) => ({
          ...prev,
          port_conflict_risk: nextPort >= 5200 && nextPort <= 5300,
        }))
      }
      notify(`已将自动识车端口切换至 ${nextPort}，请同步修改 FH6 游戏内数据输出端口`)
    } catch (e) {
      const detail = e instanceof Error ? e.message : String(e)
      setTeleError(detail)
      notify(detail)
    } finally {
      setTeleBusy(false)
    }
  }
  async function toggleUdpListening() {
    if (teleBusy) return
    setTeleBusy(true)
    setTeleError('')
    try {
      if (tele.port) {
        const next = await api('/vehicles/telemetry/stop', {})
        teleFreshRef.current = true
        setTele(next)
      } else {
        const targetPort = draftPortValid ? draftPortNum : configuredUdpPort
        if (targetPort !== configuredUdpPort) setSettings({ udpPort: targetPort })
        lastTeleOrdinal.current = null
        failedTeleOrdinal.current = null
        const next = await api('/vehicles/telemetry/listen', { port: targetPort })
        teleFreshRef.current = true
        setTele(next)
      }
    } catch (e) {
      const detail = e instanceof Error ? e.message : String(e)
      setTeleError(detail)
      notify(detail)
    } finally {
      setTeleBusy(false)
    }
  }
  async function selectProject(next: 'stay' | '3d', car?: Data): Promise<boolean> {
    if (selecting.current) return false
    const source = car ? 'manual' : access === 'udp' ? 'udp' : 'manual'
    const ordinal = car?.ordinal ?? (source === 'udp' ? tele.ordinal : selected?.ordinal)
    if (!ordinal) {
      notify('请先选择车辆')
      return false
    }
    const needsMutation =
      !project ||
      project.vehicle?.ordinal !== ordinal ||
      (source === 'udp' && project.vehicle?.source !== 'udp')
    if (needsMutation && hasDirtyArtwork()) {
      notify('抠图配色还有未应用的修改，请先应用或放弃后再切换/解绑车辆')
      return false
    }
    selecting.current = true
    setBusy(true)
    try {
      if (needsMutation) {
        const vehicle = car || (source === 'udp' ? tele.vehicle : null) || cars.find((c) => c.ordinal === ordinal) ||
          chosen || { ordinal }
        const choice = {
          ordinal,
          source,
          kit: 'stock',
        }
        const projectHasContent = Boolean(
          project &&
            (Object.values(project.faces || {}) as Data[]).some(
              (f) => f?.asset_id || f?.artwork_revision || f?.accepted || (Array.isArray(f?.marks) && f.marks.length > 0),
            ),
        )
        const editorDirtyForCurrent = Boolean(editorWorkspace?.dirty && editorWorkspace.project === project?.id)
        const hasCustomAppearance = Boolean(appearanceKey(project?.vehicle?.appearance))
        const isSavedOrCustomizedProject = Boolean(
          project &&
            (!project.temporary ||
              (Array.isArray(project.palette?.colors) && project.palette.colors.length > 0)),
        )
        const canAutoResumeOther =
          !projectHasContent && !editorDirtyForCurrent && !hasCustomAppearance && !isSavedOrCustomizedProject
        const prevEmptyTempProject =
          project && canAutoResumeOther
            ? { id: project.id, revision: Number(project.revision || 0) }
            : null
        let reused = false
        if (canAutoResumeOther) {
          const existingList = await api<Data[]>('/projects').catch(() => [])
          const match = existingList.find(
            (row) => row.id !== project?.id && row.vehicle?.ordinal === ordinal,
          )
          if (match) {
            await openProject(match.id)
            if (prevEmptyTempProject && prevEmptyTempProject.id !== match.id && prevEmptyTempProject.revision >= 1) {
              void api('/projects/' + encodeURIComponent(prevEmptyTempProject.id) + '/discard-workspace', {
                revision: prevEmptyTempProject.revision,
              }).catch(() => {})
            }
            notify(`已续接已有工程：${match.name || carName(vehicle)}`)
            reused = true
          }
        }
        if (!reused) {
          if (project)
            await mutateProject('/projects/' + project.id + '/vehicle', choice)
          else
            await createProject({ ...choice, name: carName(vehicle) })
        }
        allPagesCacheRef.current.clear()
        setChosen(vehicle)
        if (car) cueArtwork()
      }
      if (next === '3d') setMode('3d')
      return true
    } catch (e) {
      notify(String(e))
      return false
    } finally {
      selecting.current = false
      setBusy(false)
    }
  }
  useEffect(() => {
    if (
      page !== '01' ||
      liveryPick ||
      access !== 'udp' ||
      !autoFollowTele ||
      !teleFreshRef.current ||
      !tele.port ||
      !tele.ordinal ||
      !tele.vehicle ||
      (tele.state !== 'driving' && tele.state !== 'last_driven') ||
      selecting.current ||
      busy ||
      hasDirtyArtwork() ||
      editorWorkspace?.dirty
    ) {
      return
    }
    const ord = Number(tele.ordinal)
    if (!ord || lastTeleOrdinal.current === ord || failedTeleOrdinal.current === ord) return
    if (project?.vehicle?.ordinal === ord) {
      lastTeleOrdinal.current = ord
      failedTeleOrdinal.current = null
      return
    }
    const detected = tele.vehicle
    const projectHasContent = Boolean(
      project &&
        (Object.values(project.faces || {}) as Data[]).some(
          (f) => f?.asset_id || f?.artwork_revision || f?.accepted || (Array.isArray(f?.marks) && f.marks.length > 0),
        ),
    )
    const hasCustomAppearance = Boolean(appearanceKey(project?.vehicle?.appearance))
    if (!projectHasContent && !hasCustomAppearance) {
      void selectProject('stay').then((ok) => {
        if (ok) {
          lastTeleOrdinal.current = ord
          failedTeleOrdinal.current = null
        } else {
          failedTeleOrdinal.current = ord
        }
      })
    } else {
      lastTeleOrdinal.current = ord
      failedTeleOrdinal.current = null
      notify(`检测到 FH6 驾驶车型：${carName(detected)}（当前工程已有涂装或改件，点「使用当前车型」确认切换）`)
    }
  }, [
    page,
    liveryPick,
    access,
    autoFollowTele,
    tele.port,
    tele.ordinal,
    tele.state,
    tele.vehicle,
    busy,
    editorWorkspace?.dirty,
    project?.id,
    project?.vehicle?.ordinal,
  ])
  async function favorite(car: Data) {
    if (favInFlightRef.current.has(car.ordinal)) return
    favInFlightRef.current.add(car.ordinal)
    const reqScope = scope
    const nextFav = !car.favorite
    const removeFromFavTab = reqScope === 'fav' && !nextFav && !car.game_favorite
    setCars((prev) =>
      removeFromFavTab
        ? prev.filter((item) => item.ordinal !== car.ordinal)
        : prev.map((item) =>
            item.ordinal === car.ordinal ? { ...item, favorite: nextFav } : item,
          ),
    )
    if (removeFromFavTab) {
      favRemovedRef.current.add(car.ordinal)
      setTotal((t) => Math.max(0, t - 1))
      offsetRef.current = Math.max(0, offsetRef.current - 1)
    }
    setChosen((prev: Data | null) =>
      prev && prev.ordinal === car.ordinal ? { ...prev, favorite: nextFav } : prev,
    )
    try {
      await api('/vehicles/' + car.ordinal + '/favorite', {
        enabled: nextFav,
      })
      allPagesCacheRef.current.clear()
      if (!nextFav && car.game_favorite) notify('已取消织形收藏，游戏收藏仍保留')
    } catch (e) {
      const stillSameScope = scopeRef.current === reqScope
      setCars((prev) => {
        if (removeFromFavTab) {
          if (!stillSameScope) return prev
          return prev.some((item) => item.ordinal === car.ordinal) ? prev : [...prev, car]
        }
        return prev.map((item) =>
          item.ordinal === car.ordinal ? { ...item, favorite: !!car.favorite } : item,
        )
      })
      if (removeFromFavTab && stillSameScope) {
        favRemovedRef.current.delete(car.ordinal)
        setTotal((t) => t + 1)
        offsetRef.current += 1
      }
      setChosen((prev: Data | null) =>
        prev && prev.ordinal === car.ordinal ? { ...prev, favorite: !!car.favorite } : prev,
      )
      notify(String(e))
    } finally {
      favInFlightRef.current.delete(car.ordinal)
    }
  }
  async function syncPlayerGarage(account: string) {
    if (!account || syncingGarage.current) return
    syncingGarage.current = true
    ++garageRequest.current
    setPlayerSyncing(true)
    setPlayerError('')
    try {
      const result = await api('/vehicles/player-garage/sync', { account })
      if (result.selected !== account || !result.synced) throw Error('游戏账号已变化，请重新选择')
      failedAccount.current = ''
      setPlayerStatusError(false)
      setPlayer(result)
      allPagesCacheRef.current.clear()
      setRefresh(n => n + 1)
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      failedAccount.current = account
      setPlayerError('车库同步失败，' + detail)
    } finally {
      syncingGarage.current = false
      setPlayerSyncing(false)
    }
  }
  async function clearVehicle() {
    if (selecting.current) return
    if (hasDirtyArtwork()) {
      notify('抠图配色还有未应用的修改，请先应用或放弃后再切换/解绑车辆')
      return
    }
    selecting.current = true
    setBusy(true)
    try {
      if (project && project.vehicle?.ordinal) {
        await mutateProject('/projects/' + project.id + '/vehicle', {
          ordinal: 0,
          source: 'standalone',
          kit: null,
        })
      } else {
        setSide('left')
      }
      lastTeleOrdinal.current = null
      failedTeleOrdinal.current = null
      setChosen(null)
      notify('已取消选择车辆')
    } catch (e) {
      notify(String(e))
    } finally {
      selecting.current = false
      setBusy(false)
    }
  }

  function choose(car: Data) {
    if (liveryPick) {
      if (selecting.current) return
      selecting.current = true
      setBusy(true)
      const seq = ++pickSeqRef.current
      const label = carName(car)
      const ultraMode = Boolean(settings.ultraLayers)
      void createLiveryDocument({
        name: `${label} 涂装`,
        vehicle: { ordinal: Number(car.ordinal), kit: 'stock' },
        allow_ultra_layers: ultraMode,
      })
        .then((created) => {
          if (seq !== pickSeqRef.current || pageRef.current !== '01' || !liveryPickRef.current) {
            void deleteLiveryDocument(created.id).catch(() => {})
            return
          }
          clearLiveryVehiclePick()
          setLiveryPick(null)
          dispatchLiveryLibraryRefresh()
          dispatchLivery3DTransfer({ kind: 'open_document', documentId: created.id })
          // If the portrait workspace has no vehicle bound and no user content yet,
          // silently bind the chosen vehicle so switching to Artwork / Studio shows
          // the vehicle side-rail and cross-window crop options right away.
          const projectHasContent = Boolean(
            project &&
              (Object.values(project.faces || {}) as Data[]).some(
                (f) => f?.asset_id || f?.artwork_revision || f?.accepted || (Array.isArray(f?.marks) && f.marks.length > 0),
              ),
          )
          const hasCustomAppearance = Boolean(appearanceKey(project?.vehicle?.appearance))
          const isSavedOrCustomized = Boolean(
            project &&
              (!project.temporary ||
                (Array.isArray(project.palette?.colors) && project.palette.colors.length > 0)),
          )
          const canSyncPortraitVehicle =
            !project?.vehicle?.ordinal &&
            !projectHasContent &&
            !hasCustomAppearance &&
            !isSavedOrCustomized &&
            !hasDirtyArtwork() &&
            !(editorWorkspace?.dirty && editorWorkspace.project === project?.id)
          if (canSyncPortraitVehicle) {
            const choice = { ordinal: Number(car.ordinal), source: 'manual', kit: 'stock' }
            const syncPromise = project
              ? mutateProject('/projects/' + project.id + '/vehicle', choice)
              : createProject({ ...choice, name: label })
            void syncPromise.then(() => { allPagesCacheRef.current.clear() }).catch(() => {})
          }
          notify(`已为「${label}」新建整车涂装并进入 3D 展厅`)
          go('livery3d')
        })
        .catch((err) => {
          if (seq === pickSeqRef.current && pageRef.current === '01') {
            notify(err instanceof Error ? err.message : '新建整车涂装失败')
          }
        })
        .finally(() => {
          selecting.current = false
          setBusy(false)
        })
      return
    }
    if (selected?.ordinal === car.ordinal) {
      void clearVehicle()
      return
    }
    setAccess('manual')
    void selectProject('stay', car)
  }
  const teleLampState = teleError
    ? 'error'
    : tele.state === 'driving'
      ? 'live'
      : tele.state === 'last_driven'
        ? 'ready'
        : tele.port && tele.state === 'waiting'
          ? 'waiting'
          : 'stopped'
  const teleStatusSummary = teleError
    ? `UDP 异常 · ${teleError}`
    : (tele.state === 'waiting' && Number(tele.packets || 0) > 0
      ? `已收 ${tele.packets} 包（${tele.last_packet_len}B），请驶入道路`
      : (status[tele.state] || '读取中')) + (teleVehicle ? ' · ' + carName(teleVehicle) : '')
  const wallEmptyHasError = Boolean((indexError && !inventory?.version) || message)
  const wallEmptyLoading = !wallEmptyHasError && (syncing || !indexReady || carsLoading)
  return (
    <div className="m01-shell">
      {liveryPick && (
        <div className="panel m01-pick-banner">
          <div className="m01-pick-banner-copy">
            <span className="m01-pick-banner-title">新建整车涂装 · 选车模式</span>
            <span className="m01-pick-banner-desc">点击下方任意实车卡片，将直接为该车创建整车涂装并进入 3D 展厅</span>
          </div>
          <button
            type="button"
            className="btn-secondary btn-compact"
            disabled={busy}
            onClick={() => {
              if (busy) return
              pickSeqRef.current++
              const target = liveryPick.returnPage
              clearLiveryVehiclePick()
              setLiveryPick(null)
              go(target)
            }}
          >
            取消返回
          </button>
        </div>
      )}
      <div className="panel m01-toolbar">
        <div className="studio-inline">
          <Seg
            value={mode}
            onChange={(v) => {
              if (liveryPick && v === '3d') return
              if (v === '3d' && selected?.ordinal) {
                if (project?.vehicle?.ordinal === selected.ordinal) setMode('3d')
                else void selectProject('3d', selected)
              } else setMode(v)
            }}
            options={[
              { value: 'wall', label: '缩略图墙' },
              { value: '3d', label: '3D 车壳排雷', disabled: busy || Boolean(liveryPick) || !selected?.ordinal },
            ]}
          />
          <Seg
            value={access}
            onChange={(v) => {
              if (liveryPick && v === 'udp') return
              setAccess(v)
            }}
            options={[
              { value: 'manual', label: '车库目录' },
              { value: 'udp', label: 'UDP 自动识车', disabled: Boolean(liveryPick) },
            ]}
          />
          <Info text="从游戏接收当前驾驶车型。Steam 版在 FH6 Data Out 将 IP 设为 127.0.0.1；Xbox / 微软商店版若因系统回环隔离收不到，请改填下方显示的本机局域网 IP。端口请避开 5200–5300，换车后需把车开出车库上路行驶才会发包。" />
        </div>
        <div className="studio-inline m01-toolbar-filters">
          <div className="m01-search-wrap">
            <svg className="m01-search-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <circle cx="7.2" cy="7.2" r="4.8" stroke="currentColor" strokeWidth="1.5" />
              <path d="M10.9 10.9L14 14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
            <input
              className="text-input m01-search-input"
              type="search"
              value={term}
              onChange={(e) => setTerm(e.target.value)}
              placeholder="搜索车名 / 品牌 / 年份"
              aria-label="搜索车库"
            />
            {term && (
              <button
                type="button"
                className="m01-search-clear"
                aria-label="清空搜索"
                onClick={() => setTerm('')}
              >
                ×
              </button>
            )}
          </div>
          <button
            type="button"
            className={'m01-refresh-btn' + (syncing ? ' is-spinning' : '')}
            disabled={syncing || !ready || !(indexMedia || settings.mediaPath)}
            aria-label="重扫车库"
            data-tooltip={syncing ? '正在扫描车库…' : '重扫车库'}
            onClick={() => void sync(settings.mediaPath || indexMedia)}
          >
            <Icon name="refresh" size={14} />
          </button>

          {player && player.accounts?.length > 1 && (
            <div className="m01-account-slot" data-tooltip={playerName || '选择游戏账号'}>
              <SelectMenu className="text-input"
                aria-label="本机游戏账号" value={playerAccount} disabled={playerSyncing}
                onValueChange={value => void syncPlayerGarage(value)}>
                <Choice value="" disabled>选择游戏账号</Choice>
                {player.accounts.map((account: Data) =>
                  <Choice key={account.key} value={account.key}>{account.label}</Choice>)}
              </SelectMenu>
            </div>
          )}
        </div>
      </div>
      <div className="panel studio-tele m01-status">
        {access === 'udp' ? (
          <>
            <div className="m01-tele-main">
              <span className={'m01-tele-dot is-' + teleLampState} aria-hidden="true" />
              <span
                className={'m01-status-text' + (teleError ? ' is-error' : '')}
                role={teleError ? 'alert' : 'status'}
                data-tooltip={teleStatusSummary}
              >
                {teleStatusSummary}
              </span>
            </div>
            <div className="m01-tele-ips">
              <button
                type="button"
                className="m01-ip-chip"
                data-tooltip="点击复制本机回环地址"
                onClick={() => {
                  const addr = `127.0.0.1:${activeUdpPort}`
                  void copyTextToClipboard(addr).then((ok) => notify(ok ? `已复制 ${addr}` : '复制失败，请手动填写'))
                }}
              >
                127.0.0.1:{activeUdpPort}
              </button>
              {lanIps.map((ip) => {
                const addr = `${ip}:${activeUdpPort}`
                return (
                  <button
                    key={ip}
                    type="button"
                    className="m01-ip-chip"
                    data-tooltip="点击复制局域网 IP 与端口"
                    onClick={() => {
                      void copyTextToClipboard(addr).then((ok) => notify(ok ? `已复制 ${addr}` : '复制失败，请手动填写'))
                    }}
                  >
                    局域网 {addr}
                  </button>
                )
              })}
            </div>
            <div className="m01-tele-controls">
              <label className="m01-tele-port">
                端口
                <input
                  type="number"
                  className="num-input"
                  min={1}
                  max={65535}
                  value={portDraft}
                  disabled={teleBusy}
                  aria-label="UDP 监听端口"
                  onChange={(e) => setPortDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && draftPortChanged) {
                      e.preventDefault()
                      void rebindUdpPort(draftPortNum)
                    }
                  }}
                />
              </label>
              {draftPortChanged && (
                <button
                  type="button"
                  className="btn-secondary btn-compact"
                  disabled={teleBusy}
                  onClick={() => void rebindUdpPort(draftPortNum)}
                >
                  应用
                </button>
              )}
              {!draftPortChanged && udpPortOutOfSync && (
                <button
                  type="button"
                  className="btn-secondary btn-compact"
                  disabled={teleBusy}
                  data-tooltip={`当前监听端口为 ${udpRunningPort}，与设置中的 ${configuredUdpPort} 不一致，点此立即重绑`}
                  onClick={() => void rebindUdpPort(configuredUdpPort)}
                >
                  同步端口 {configuredUdpPort}
                </button>
              )}
              {udpPortRisk && (
                <button
                  type="button"
                  className="btn-secondary btn-compact"
                  disabled={teleBusy}
                  data-tooltip="Forza 保留 5200–5300 端口段，易导致收不到 Data Out，点此一键切换至 5500"
                  onClick={() => void rebindUdpPort(5500)}
                >
                  端口冲突 · 改用 5500
                </button>
              )}
              <label
                className="m01-tele-switch"
                data-tooltip={autoFollowTele ? '开启中：换车上路后自动定位并同步无涂装工程' : '已关闭：仅显示识别车型，需手动点「使用当前车型」'}
              >
                <span>自动跟随</span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={autoFollowTele}
                  aria-label="自动跟随驾驶车型"
                  className="switch"
                  onClick={() => {
                    setAutoFollowTele((v) => {
                      const next = !v
                      if (next) {
                        lastTeleOrdinal.current = null
                        failedTeleOrdinal.current = null
                      }
                      return next
                    })
                  }}
                />
              </label>
              <button
                type="button"
                className="btn-secondary btn-compact"
                disabled={teleBusy}
                onClick={() => void toggleUdpListening()}
              >
                {tele.port ? '停止监听' : '开始监听'}
              </button>
              {(tele.state === 'driving' || tele.state === 'last_driven') && !!tele.ordinal && (
                <button
                  type="button"
                  className="btn-primary btn-compact"
                  disabled={busy || teleBusy || !tele.vehicle}
                  data-tooltip={!tele.vehicle ? '当前车型尚未在本机车库索引中识别到' : undefined}
                  onClick={() => void selectProject('stay')}
                >
                  使用当前车型
                </button>
              )}
            </div>
          </>
        ) : mediaUnavailable ? (
          <>
            <strong className="m01-status-text is-error" role="alert" data-tooltip={inventory?.media_error || '游戏目录暂不可用'}>
              {inventory?.media_error || '游戏目录暂不可用'}
            </strong>
            <button
              type="button"
              className="btn-primary btn-compact"
              disabled={syncing}
              onClick={() => void pickDirectory().then(path => sync(path)).catch(e => notify(String(e)))}
            >
              重新选择游戏目录
            </button>
            <button
              type="button"
              className="btn-secondary btn-compact"
              disabled={syncing || !(settings.mediaPath || indexMedia)}
              onClick={() => void sync(settings.mediaPath || indexMedia)}
            >
              重试扫描
            </button>
          </>
        ) : indexError && !inventory?.version ? (
          <strong className="m01-status-text is-error" role="alert" data-tooltip={indexError}>
            车库索引读取失败
          </strong>
        ) : showLocationGuide ? (
          <>
            <strong className="m01-status-text" role="status">未找到 FH6 游戏目录</strong>
            <button
              type="button"
              className="btn-primary btn-compact"
              disabled={syncing}
              onClick={() => void pickDirectory().then(path => sync(path)).catch(e => notify(String(e)))}
            >
              选择游戏目录
            </button>
            <button type="button" className="btn-secondary btn-compact" onClick={() => { dismissGuide(true); go('02') }}>
              跳过选车，去导入立绘
            </button>
          </>
        ) : (
          <>
            <span className="m01-status-text" role="status">
              {syncing ? '正在索引车辆…' : !indexReady ? '正在读取车库…' : selected?.ordinal ? carName(selected) : '未选择车辆'}
              {playerScope && playerName ? '　游戏账号 ' + playerName : ''}
            </span>
            {!syncing && indexReady && !liveryPick && !!selected?.ordinal && (
              <button
                type="button"
                className="btn-secondary btn-compact"
                disabled={busy}
                onClick={() => void clearVehicle()}
              >
                取消选车
              </button>
            )}
          </>
        )}
        {playerSyncing && <span className="section-meta" role="status">正在同步游戏车库…</span>}
        {playerScope && <Info text="进入选车后自动检查本机存档。读取器就绪且账号确定时，车辆和游戏收藏会同步到本机。收藏页同时显示游戏收藏和织形收藏，书签只修改织形收藏。" />}
      </div>
      {playerWarning && <div className="studio-inline" role="alert">
        <span className="fl-warn" style={{ flex: 1, overflowWrap: 'anywhere' }}>{playerWarning}
          {playerError && player?.synced && playerName ? '。当前仍显示 ' + playerName + ' 的上次同步结果' : ''}
        </span>
        {(failedAccount.current || playerAccount) && player?.available &&
          <button type="button" className="btn-secondary btn-compact" disabled={playerSyncing}
            onClick={() => void syncPlayerGarage(failedAccount.current || playerAccount)}>重试同步</button>}
      </div>}
      {mode === 'wall' ? (
        <div className="m01-view active">
          <div className="panel car-wall-box">
            <div className="studio-bar m01-wall-filters">
              <Seg
                value={scope}
                options={[
                  ...opts([['all', '全部'], ['owned', '游戏车库'], ['fav', '收藏'], ['recent', '最近']]),
                ]}
                onChange={setScope}
              />
              <div className="studio-inline m01-wall-right">
                <SelectMenu className="text-input m01-brand-select" aria-label="车辆品牌" value={activeBrand}
                  onValueChange={setBrand}>
                  <Choice value="">全部品牌</Choice>
                  {Object.entries(inventory?.brands || {}).sort((a, b) =>
                    String(a[1]).localeCompare(String(b[1]), 'zh-CN')).map(([id, label]) =>
                    <Choice key={id} value={id}>{String(label)}</Choice>)}
                </SelectMenu>
                <SelectMenu className="text-input m01-sort-select" aria-label="排序方式" value={sortBy}
                  onValueChange={(v) => setSortBy(v as typeof sortBy)}>
                  <Choice value="default">默认排序</Choice>
                  <Choice value="name_asc">首字母 A → Z</Choice>
                  <Choice value="name_desc">首字母 Z → A</Choice>
                  <Choice value="brand_asc">品牌 A → Z</Choice>
                  <Choice value="year_desc">年份 新 → 旧</Choice>
                  <Choice value="year_asc">年份 旧 → 新</Choice>
                  <Choice value="ordinal_asc">编号 升序</Choice>
                </SelectMenu>
                <button type="button" className="btn-secondary"
                  aria-label="重置品牌和排序" disabled={!activeBrand && sortBy === 'default'}
                  onClick={() => { setBrand(''); setSortBy('default') }}>
                  重置
                </button>
                {!liveryPick && recent && !project && (
                  <button
                    type="button"
                    className="btn-secondary m01-recent-btn"
                    data-tooltip={recent.name}
                    disabled={busy}
                    onClick={() => {
                      if (busy || selecting.current) return
                      if (hasDirtyArtwork()) {
                        notify('抠图配色还有未应用的修改，请先应用或放弃后再切换工程')
                        return
                      }
                      selecting.current = true
                      setBusy(true)
                      void openProject(recent.id)
                        .catch((e) => notify(String(e)))
                        .finally(() => {
                          selecting.current = false
                          setBusy(false)
                        })
                    }}
                  >
                    恢复上次工程
                  </button>
                )}
                <span className="section-meta m01-count">{needsPlayerSave || wallEmptyLoading || wallEmptyHasError ? '—' : total + ' 台'}</span>
              </div>
            </div>
            <div className="m01-wall-content" aria-busy={!needsPlayerSave && wallEmptyLoading}>
            {needsPlayerSave ? (
              <div className="studio-player-save">
                {playerStatusError && !player ? (
                  <span role="status">未能读取车库状态，稍后将自动重试</span>
                ) : playerSyncing || !player ? (
                  <LatticeLoader label="正在读取游戏车库…" size={20} showTimer />
                ) : !player.available ? (
                  <div className="fl-garage-guide">
                    <div className="fl-garage-guide-head">
                      <strong>同步游戏内已拥有车库</strong>
                      <span className="fl-about-ver-pill">可选</span>
                    </div>
                    <p className="fl-garage-guide-desc">
                      不影响正常使用：你可以直接在「全部」中搜索全部车型，或在顶栏切换至 <strong>UDP 自动识车</strong> 实现换车自动识别。
                    </p>
                    <p className="fl-garage-guide-warn">
                      风险提示：同步游戏车库需要对本地主存档 <code>C_ProfileData</code> 做离线只读解密。织形官方不内置、不分发任何第三方解密组件，是否自行配置由你自主决定并自担风险。
                    </p>
                    <div className="fl-garage-guide-checks">
                      <div className="fl-garage-guide-row">
                        <span className={player.decoder?.dotnet_ready ? 'fl-garage-status-ok' : 'fl-garage-status-miss'}>
                          {player.decoder?.dotnet_ready ? '已就绪' : '未安装'}
                        </span>
                        <span className="fl-garage-guide-name">.NET 8 运行时</span>
                        {!player.decoder?.dotnet_ready && (
                          <button
                            type="button"
                            className="btn-secondary btn-compact"
                            onClick={() => void api('/system/open-url', { url: 'https://dotnet.microsoft.com/zh-cn/download/dotnet/8.0' }).catch(() => window.open('https://dotnet.microsoft.com/zh-cn/download/dotnet/8.0', '_blank', 'noopener,noreferrer'))}
                          >
                            前往微软官网下载
                          </button>
                        )}
                      </div>
                      <div className="fl-garage-guide-row">
                        <span className={player.decoder?.files_ready ? 'fl-garage-status-ok' : 'fl-garage-status-miss'}>
                          {player.decoder?.files_ready ? '已就绪' : '未放入'}
                        </span>
                        <span className="fl-garage-guide-name">第三方离线读取组件</span>
                        <button
                          type="button"
                          className="btn-secondary btn-compact"
                          onClick={() => void api('/vehicles/player-garage/open-reader-dir', {}).catch((e) => notify('打开目录失败：' + String(e)))}
                        >
                          打开组件目录
                        </button>
                      </div>
                    </div>
                    <div className="fl-garage-guide-actions">
                      <button type="button" className="btn-secondary" onClick={() => setScope('all')}>
                        切回全部车型
                      </button>
                      <button
                        type="button"
                        className="btn-primary"
                        disabled={playerSyncing}
                        onClick={async () => {
                          if (syncingGarage.current) return
                          const ticket = ++garageRequest.current
                          try {
                            const next = await api('/vehicles/player-garage')
                            if (ticket !== garageRequest.current) return
                            setPlayerStatusError(false)
                            setPlayer(next)
                            const accounts: Data[] = Array.isArray(next?.accounts) ? next.accounts : []
                            const failedValid = Boolean(
                              failedAccount.current && accounts.some((a) => a.key === failedAccount.current),
                            )
                            const targetAcc = failedValid ? failedAccount.current : String(next?.selected || '')
                            if (next?.available && targetAcc) {
                              await syncPlayerGarage(targetAcc)
                            } else if (next?.available) {
                              notify(accounts.length ? '请先选择本机游戏账号' : '未找到本机游戏存档')
                            } else {
                              notify('尚未检测到完整的 .NET 8 或离线读取组件')
                            }
                          } catch (e) {
                            notify('检测失败：' + String(e))
                          }
                        }}
                      >
                        重新检测并同步
                      </button>
                    </div>
                  </div>
                ) : (
                  <span role="status">{!player.accounts?.length ? '未找到游戏存档，请核对设置中的存档目录' :
                    !playerAccount ? '请选择本机游戏账号' : '暂无已同步的游戏车库'}</span>
                )}
              </div>
            ) : <div
              className={
                'car-grid' +
                (carsLoading ? ' is-switching' : '') +
                (scopeAnim ? ' is-slide-' + scopeAnim : '')
              }
              ref={garageGrid}
            >
              {cars.map((c) => {
                const isCardSelected = !liveryPick && c.ordinal === selected?.ordinal
                const title = carName(c)
                const subtitle = carSubtitle(c, title, brandsRef.current)
                return (
                  <article
                    key={c.ordinal}
                    className={
                      'car-card rb-spotlight-card' +
                      (isCardSelected ? ' active' : '')
                    }
                    data-ordinal={c.ordinal}
                    onPointerMove={onSpotlightMove}
                  >
                    <button
                      type="button"
                      className="studio-car-select"
                      aria-label={(liveryPick ? '新建整车涂装：' : '选择 ') + title}
                      aria-pressed={liveryPick ? undefined : isCardSelected}
                      aria-disabled={busy || undefined}
                      onClick={() => choose(c)}
                    >
                      <span className="car-thumb">
                        <span className="car-ord">{c.ordinal}</span>
                        {c.thumbnail_available ? (
                          <ResourceImage
                            path={'/vehicles/' + c.ordinal + '/thumbnail'}
                            version={indexVersion}
                            alt={title}
                            placeholder="读取原厂缩略图…"
                          />
                        ) : (
                          <span className="studio-no-photo">暂无缩略图</span>
                        )}
                      </span>
                    </button>
                    <div className="studio-car-caption">
                      <button
                        type="button"
                        tabIndex={-1}
                        className="studio-car-title"
                        data-tooltip={title}
                        aria-disabled={busy || undefined}
                        onClick={() => choose(c)}
                      >
                        <strong>{title}</strong>
                        <small className="section-meta">{subtitle}</small>
                      </button>
                      <button
                        type="button"
                        className={'car-fav-btn' + (c.favorite ? ' fav' : '')}
                        aria-label={c.favorite ? '取消织形收藏' : '添加到织形收藏'}
                        data-tooltip={c.favorite ? '取消织形收藏' : '添加到织形收藏'}
                        aria-pressed={!!c.favorite}
                        onClick={(e) => {
                          if (!c.favorite) triggerClickSpark(e)
                          void favorite(c)
                        }}
                      >
                        <svg
                          width="14"
                          height="14"
                          viewBox="0 0 24 24"
                          fill={c.favorite ? 'currentColor' : 'none'}
                          stroke="currentColor"
                          strokeWidth="1.8"
                        >
                          <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />
                        </svg>
                      </button>
                    </div>
                  </article>
                )
              })}
              {cars.length < total && (
                <div ref={garageTail} className="studio-car-tail">
                  {message ? (
                    <button type="button" className="btn-secondary btn-compact" onClick={() => loadGaragePage.current()}>
                      重试加载
                    </button>
                  ) : (
                    <LatticeLoader size={16} inline label="加载更多车辆…" />
                  )}
                </div>
              )}
            </div>}
            {!needsPlayerSave && !cars.length && (
              <div
                className={'studio-empty m01-wall-empty' + (wallEmptyHasError ? ' is-interactive' : '')}
                role={wallEmptyHasError ? 'alert' : 'status'}
              >
                {wallEmptyLoading ? (
                  <LatticeLoader
                    size={20}
                    showTimer
                    label={syncing ? '正在索引车辆…' : !indexReady ? '正在读取车库…' : '正在读取车辆…'}
                  />
                ) : indexError && !inventory?.version ? (
                  <>
                    <span>车库索引读取失败：{indexError}</span>
                    <div className="m01-wall-empty-actions">
                      <button type="button" className="btn-secondary btn-compact" onClick={retryIndex}>
                        重试读取
                      </button>
                      <button
                        type="button"
                        className="btn-primary btn-compact"
                        onClick={() => void pickDirectory().then(path => sync(path)).catch(e => notify(String(e)))}
                      >
                        选择游戏目录
                      </button>
                    </div>
                  </>
                ) : message ? (
                  <>
                    <span>{message}</span>
                    <div className="m01-wall-empty-actions">
                      <button type="button" className="btn-secondary btn-compact" onClick={() => loadGaragePage.current()}>
                        重试加载
                      </button>
                    </div>
                  </>
                ) : q ? (
                  '没有匹配的车辆'
                ) : scope === 'all' ? (
                  '同步车库后选择车辆'
                ) : scope === 'fav' ? (
                  '尚无收藏车辆'
                ) : scope === 'owned' ? (
                  '游戏车库中没有可显示的车辆'
                ) : (
                  '尚无最近车辆'
                )}
              </div>
            )}
            </div>
          </div>
        </div>
      ) : (
        <div className="m01-view active">
          <HazardView project={project} active={page === '01'} />
        </div>
      )}
    </div>
  )
}
