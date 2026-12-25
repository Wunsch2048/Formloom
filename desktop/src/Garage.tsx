import { Choice, Info, Range, SelectMenu, SliderReset } from './controls'
import { useCallback, useEffect, useRef, useState } from 'react'
import { api, pickDirectory } from './api'
import { useApp } from './store'
import { Seg } from './ui'
import { onSpotlightMove, triggerClickSpark } from './motion/MotionPrimitives'
import { LoadingIndicator } from './motion/MicroPrimitives'
import { Scene, useScene } from './Scene'
import type { Look, RiskFocus } from './Scene'
import type { Data } from './types'
import { ResourceImage } from './sceneAssets'
import { AppearancePanel, appearanceKey } from './Appearance'
import {
  clearLiveryVehiclePick,
  createLiveryDocument,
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
const carPageSize = 48
const localityKey = (path?: string) => (path ?? '').replace(/\\/g,'/').replace(/\/+$/,'').toLowerCase()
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
  blocked: ['车漆截断区', '车漆贴花遇到玻璃、胶条或饰件会被截断。其中前/后挡风与车窗支持独立贴花或跨窗生成，胶条与饰件无法喷涂。'],
  stretch: ['拉伸变形区', '这些外露车漆上的图案可能被拉长两倍或更多。脸、眼睛和文字尽量避开。'],
  seam: ['接缝与串色风险', '贴花跨区或落在重叠处时，边缘可能断开或串色。重要线条旁留一点空白。'],
  side_top: ['侧身借顶（跨顶拼接）', '车窗下方或车肩一带有部分车漆原生归属「车顶（Top）」，需要在立绘生图开启「跨车身裁切」（自动包含共享顶部），否则这块会被裁空。'],
}

function HazardView({ project }: { project: Data | null }) {
  const { mutateProject } = useApp()
  const vehicle = project?.vehicle
  const config = appearanceKey(vehicle?.appearance)
  const info = useScene(vehicle?.ordinal ? project?.id : undefined, 'right', vehicle?.ordinal, config)
  const vehicleKey = project?.id + '/' + vehicle?.ordinal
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
  const [riskReport, setRiskReport] = useState<{model: string; cards: RiskFocus[]} | null>(null)
  const [riskFailed, setRiskFailed] = useState(false)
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
  useEffect(() => {
    let alive = true
    setRiskReport(null)
    setRiskFailed(false)
    setSelectedRisk(null)
    setSquareStatus(null)
    if (!model || !project?.id) return
    void api('/projects/' + project.id + '/vehicle-scene/player-risks?model=' + model)
      .then(result => { if (alive && result.model_sha256 === model) setRiskReport({model, cards:result.cards}) })
      .catch(() => { if (alive) setRiskFailed(true) })
    return () => { alive = false }
  }, [model, project?.id, riskAttempt])
  const selectLook = (view: Look) => {
    setSelectedRisk(null)
    setLook(view)
    setReset(n => n + 1)
  }
  return (
    <div className="m01-3d-grid">
      <div className="panel viewport-3d-panel">
        <div className="stage-toolbar studio-hazard-toolbar">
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
          <label className={'studio-inline studio-square-tools' + (trySquare ? '' : ' is-hidden')}>
            试贴大小
            <Range min={3} max={22} value={squareSize} aria-label="试贴大小"
              disabled={!trySquare} onChange={event => setSquareSize(event.target.valueAsNumber)} />
            <SliderReset dirty={squareSize !== 10} disabled={!trySquare} onReset={() => setSquareSize(10)} />
          </label>
          <div className="studio-inline">
            {[
              [haz, setHaz, '禁区红斜纹'],
              [uv, setUv, '贴花拉伸'],
              [grid, setGrid, '棋盘格'],
            ].map(([on, set, label]) => (
              <button
                key={String(label)}
                className={'btn-secondary ' + (on ? 'on' : '')}
                aria-pressed={Boolean(on)}
                onClick={() => { setSelectedRisk(null); (set as (a: boolean) => void)(!on) }}
                disabled={!info.catalog && !info.scene?.model_url}
              >
                {String(label)}
              </button>
            ))}
            <button type="button" className={'btn-secondary ' + (regions ? 'on' : '')}
              aria-pressed={regions} disabled={!regionColors.length}
              onClick={() => { setSelectedRisk(null); setRegions(!regions) }}>
              游戏部位
            </button>
            <button
              type="button"
              className={'btn-secondary ' + (trySquare ? 'on' : '')}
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
            squareSize={trySquare ? squareSize : 0}
            onSquare={setSquareStatus}
          />
          <div className="stage-corner tl">
            {project?.vehicle?.model || '未选择车辆'}
          </div>
          <div className="orbit-hud">
            <button
              className="btn-secondary"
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
          <Info text="比例按该视角看得见的车漆、玻璃和相关禁区计算。每类标出比例最高的一侧，点击查看。" />
        </div>
        <strong className="studio-risk-summary" role="status">
          {riskReport?.model === model && riskReport
            ? cards.length ? '建议避开标记区 · ' + cards.length + ' 项提示' : '未发现明显风险'
            : riskFailed ? '避坑清单未加载，暂时无法判断哪些位置不适合贴图'
              : model ? '正在检查车壳…' : vehicle?.ordinal && !info.error ? '正在载入车壳…' : '车壳未就绪'}
        </strong>
        {riskFailed && <button type="button" className="btn-secondary btn-compact"
          onClick={() => setRiskAttempt(n => n + 1)}>重新检查车壳</button>}
        {trySquare && squareStatus === 'unavailable' && <span role="status">此处无法试贴</span>}
        <div className="defect-list">
          {cards.map(card => <div className="studio-risk-row" key={card.kind} data-kind={card.kind}>
            <button type="button" className="studio-defect" aria-pressed={card === focused} onClick={() => {
              setSelectedRisk(card === focused ? null : card)
              setLook(card.view)
              setReset(n => n + 1)
              setTrySquare(false)
            }}>
              <strong>{riskCopy[card.kind]?.[0] || card.kind}</strong>
              <span className="section-meta">{riskSides[card.view]} · {card.share < 1 ? '<1' : Math.round(card.share)}%</span>
            </button>
            <Info text={riskCopy[card.kind]?.[1] || ''} />
          </div>)}
          {regions && !!regionColors.length && <div className="studio-region-legend">
            <strong>原厂贴花部位</strong>
            <ul className="studio-region-key">
              {regionColors.map(([key, color]) => <li key={key}>
                <button type="button" onClick={() => selectLook(regionLooks[key] || 'front45')}>
                  <span style={{backgroundColor: color}} />{regionNames[key] || key}
                </button>
              </li>)}
            </ul>
          </div>}
        </div>
        {info.scene?.appearance_warnings?.map((message: string) =>
          <span key={message} role="status" className="appearance-note">{message}</span>)}
        {!!project && !!vehicle?.ordinal && (showAppearance || !!config) && <AppearancePanel
          key={vehicleKey}
          ordinal={vehicle.ordinal} value={vehicle.appearance}
          onSave={appearance => mutateProject('/projects/' + project.id + '/appearance', { appearance }, vehicle.ordinal)}
        />}
      </aside>
    </div>
  )
}

function useVehicleInventory(ready: boolean, active: boolean, mediaPath: string,
  setSettings: (patch: { mediaPath: string }) => void, notify: (text: string) => void) {
  const [inventory, setInventory] = useState<Data | null>(null)
  const [syncing, setSyncing] = useState(false)
  const [needsLocation, setNeedsLocation] = useState(false)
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
    work.current.inventory = value
    setInventory(value)
    if (value.changed || (previous && (previous.version !== value.version ||
        localityKey(previous.media_dir) !== localityKey(value.media_dir)))) {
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
    try {
      const result = await api('/vehicles/index', { media_dir: path })
      if (run !== state.generation) return
      state.path = localityKey(result.media_dir)
      state.checked = true
      setSettings({ mediaPath: result.media_dir })
      setNeedsLocation(false)
      commit(result)
      if (!fallback) notify('已同步 ' + result.count + ' 台车辆')
    } catch (error) {
      if (run !== state.generation) return
      if (fallback && !state.inventory) commit(fallback)
      if (!fallback || !fallback.version) notify(String(error))
    } finally {
      state.scan = 0
      setSyncing(false)
      if (run !== state.generation) setSignal(value => value + 1)
    }
  }, [commit, notify, setSettings])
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
    const check = async (quiet: boolean) => {
      if (state.read || state.scan) return
      const run = ++state.generation
      state.read = run
      state.checked = true
      try {
        const index = await api('/vehicles/index')
        if (run !== state.generation) return
        let path = mediaPath || index.media_dir
        if (index.version && !index.rescan_required && localityKey(index.media_dir) === localityKey(path)) {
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
        if (path) await sync(path, index)
        else commit(index)
      } catch (error) {
        if (run === state.generation && !quiet) {
          if (!state.inventory) commit({})
          notify(String(error))
        }
      } finally {
        if (state.read === run) state.read = 0
      }
    }
    if (!state.checked) void check(false)
    if (!active) return
    const refresh = () => { if (!document.hidden) void check(true) }
    const timer = window.setInterval(refresh, 30000)
    window.addEventListener('focus', refresh)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', refresh)
    }
  }, [ready, active, mediaPath, signal, commit, notify, sync])
  return { inventory, needsLocation, syncing, sync }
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
    settings,
    setSettings,
    notify,
    openProject,
    caps,
    lastProject,
    page,
    cueArtwork,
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
  const [autoFollowTele, setAutoFollowTele] = useState(true)
  const lastTeleOrdinal = useRef<number | null>(null)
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
  const { inventory, needsLocation, syncing, sync } = useVehicleInventory(ready, page === '01', settings.mediaPath,
    setSettings, notify)
  const indexVersion = inventory?.version
  const indexMedia = inventory?.media_dir
  const indexReady = inventory !== null
  const activeBrand = inventory?.brands?.[brand] ? brand : ''
  const selecting = useRef(false)
  const garageGrid = useRef<HTMLDivElement>(null)
  const garageTail = useRef<HTMLDivElement>(null)
  const loadGaragePage = useRef<() => void>(() => {})
  useEffect(() => {
    if (inventory) setBrand(previous => previous && !inventory.brands?.[previous] ? '' : previous)
  }, [inventory])
  useEffect(() => {
    setChosen(null)
  }, [project?.id])
  useEffect(() => {
    if (!ready || page !== '01') return
    let live = true, pending = false, attempted = ''
    const check = async () => {
      if (!live || pending || syncingGarage.current || document.hidden) return
      pending = true
      const ticket = ++garageRequest.current
      try {
        const result = await api('/vehicles/player-garage')
        if (!live || ticket !== garageRequest.current) return
        setPlayerStatusError(false)
        setPlayer(result)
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
    void check()
    const timer = window.setInterval(check, 15000)
    window.addEventListener('focus', check)
    document.addEventListener('visibilitychange', check)
    return () => {
      live = false
      window.clearInterval(timer)
      window.removeEventListener('focus', check)
      document.removeEventListener('visibilitychange', check)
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
  const prevPlayerAccountRef = useRef(playerAccount)
  useEffect(() => {
    if (!ready || !indexReady) return
    const accountChanged = Boolean(
      playerScope &&
      prevPlayerAccountRef.current &&
      prevPlayerAccountRef.current !== playerAccount,
    )
    let live = true
    let offset = 0, limit = Infinity, pending = false
    let yearMatches: Data[] | undefined
    setMessage('')
    if (needsPlayerSave || (scope === 'fav' && !player && !playerStatusError)) {
      setCars([])
      setTotal(0)
      setCarsLoading(false)
      loadGaragePage.current = () => {}
      return
    }
    setCarsLoading(true)
    if (accountChanged) {
      setCars([])
      setTotal(0)
    }
    async function fetchCars() {
      const filters = (query: string) => new URLSearchParams({q: query, brand: activeBrand,
        player_scope: scope === 'owned' ? 'owned' : scope === 'fav' ? 'combined_favorites' : 'all',
        ...(playerScope ? {player_account: listAccount} : {}),
        recent: String(scope === 'recent'), wall_order:'true'})
      async function allPages(query: string) {
        const url = '/vehicles?' + filters(query) + '&limit=200'
        const first = await api(url)
        const pages = await Promise.all(
          Array.from({length: Math.max(0, Math.ceil(first.total / 200) - 1)},
                     (_, i) => api(url + '&offset=' + (i + 1) * 200)),
        )
        return [...first.items, ...pages.flatMap(page => page.items)] as Data[]
      }
      let rows:Data[], totalCount:number
      const cmpText = (a: string, b: string) => garageCollator.compare(a, b)
      const brandLabel = (car: Data, brandsMap?: Record<string, string>) =>
        String(car.brand_name || brandsMap?.[car.brand_id] || car.brand_id || car.brand || '')
      const applySort = (list: Data[]) => {
        const brandsMap = inventory?.brands as Record<string, string> | undefined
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
        totalCount = yearMatches.length
        rows = yearMatches.slice(offset, offset + carPageSize)
      } else {
        const start = performance.now()
        const page=await api('/vehicles?'+filters(q)+'&limit='+carPageSize+'&offset='+offset)
        rows=page.items
        totalCount=page.total
        if (live) performance.measure('formloom.vehicle.page', {
          start, end: performance.now(), detail: {offset, limit:carPageSize, delivered:rows.length},
        })
      }
      if (live) {
        if (offset === 0) {
          setCars(rows)
          if (garageGrid.current) garageGrid.current.scrollTop = 0
        } else setCars(previous => {
          const known = new Set(previous.map(car => car.ordinal))
          return [...previous, ...rows.filter(car => !known.has(car.ordinal))]
        })
        setTotal(totalCount)
        setCarsLoading(false)
        limit = totalCount
        offset = rows.length ? offset + rows.length : limit
        setMessage('')
      }
    }
    const requestNext = () => {
      if (!live || pending || offset >= limit) return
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
    inventory?.brands, listAccount, playerScope, !!player, playerStatusError])
  useEffect(() => {
    if (playerAccount) prevPlayerAccountRef.current = playerAccount
  }, [playerAccount])
  useEffect(() => {
    const root = garageGrid.current, tail = garageTail.current
    if (!root || !tail || cars.length >= total || message) return
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) loadGaragePage.current()
    }, {root, rootMargin:'0px 0px 360px'})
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
    if (!ready || page !== '01' || access !== 'udp') return
    let live = true,
      timer: ReturnType<typeof setTimeout>
    async function poll() {
      try {
        const t = await api('/vehicles/telemetry')
        if (live) setTele(t)
      } catch (e) {
        if (live) setMessage(String(e))
      }
      if (live) timer = setTimeout(poll, 1000)
    }
    poll()
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [ready, page, access])
  const teleVehicle = tele.ordinal
    ? (tele.vehicle || cars.find((c) => c.ordinal === tele.ordinal) || { ordinal: tele.ordinal })
    : null
  const activeUdpPort = Number(tele.port || settings.udpPort || 5500)
  const udpPortRisk = Boolean(tele.port_conflict_risk) || (activeUdpPort >= 5200 && activeUdpPort <= 5300)
  const primaryLanIp = Array.isArray(tele.lan_ips) && tele.lan_ips.length > 0 ? String(tele.lan_ips[0]) : ''
  const [liveryPick, setLiveryPick] = useState<LiveryVehiclePickIntent | null>(() => getLiveryVehiclePick())
  useEffect(() => {
    const syncPick = () => setLiveryPick(getLiveryVehiclePick())
    window.addEventListener(LIVERY_VEHICLE_PICK_EVENT, syncPick)
    return () => window.removeEventListener(LIVERY_VEHICLE_PICK_EVENT, syncPick)
  }, [])
  useEffect(() => {
    if (page === '01') setLiveryPick(getLiveryVehiclePick())
    else if (getLiveryVehiclePick()) clearLiveryVehiclePick()
  }, [page])
  useEffect(() => {
    if (liveryPick) {
      setMode('wall')
      setAccess('manual')
    }
  }, [liveryPick])
  useEffect(() => {
    if (page !== '01' || liveryPick || access !== 'udp' || !autoFollowTele || !tele.port || !tele.ordinal) return
    const ord = Number(tele.ordinal)
    if (!ord || lastTeleOrdinal.current === ord) return
    lastTeleOrdinal.current = ord
    const detected = tele.vehicle || cars.find((c) => c.ordinal === ord) || { ordinal: ord }
    if (project?.vehicle?.ordinal === ord) return
    const projectHasContent = Boolean(
      project &&
        (Object.values(project.faces || {}) as Data[]).some(
          (f) => f?.asset_id || f?.artwork_revision || f?.accepted || (Array.isArray(f?.marks) && f.marks.length > 0),
        ),
    )
    if (!projectHasContent) {
      setChosen(detected)
      void selectProject('stay')
    } else {
      notify(`检测到 FH6 驾驶车型：${carName(detected)}（当前工程已有涂装，点「使用当前车型」确认切换）`)
    }
  }, [page, liveryPick, access, autoFollowTele, tele.port, tele.ordinal])
  const selected = chosen || project?.vehicle
  const showLocationGuide = needsLocation && !indexMedia && !settings.mediaPath && !guideDismissed
  async function selectProject(next: 'stay' | '3d', car?: Data) {
    if (selecting.current) return
    const source = car ? 'manual' : access === 'udp' ? 'udp' : 'manual'
    const ordinal = car?.ordinal ?? (source === 'udp' ? tele.ordinal : selected?.ordinal)
    if (!ordinal) {
      notify('请先选择车辆')
      return
    }
    selecting.current = true
    setBusy(true)
    try {
      if (
        !project ||
        project.vehicle.ordinal !== ordinal ||
        (source === 'udp' && project.vehicle.source !== 'udp')
      ) {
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
        let reused = false
        if (!projectHasContent) {
          const existingList = await api<Data[]>('/projects').catch(() => [])
          const match = existingList.find(
            (row) => row.id !== project?.id && row.vehicle?.ordinal === ordinal,
          )
          if (match) {
            await openProject(match.id)
            notify(`已续接已有工程：${match.name || carName(vehicle)}`)
            reused = true
          }
        }
        if (!reused) {
          if (project)
            await mutateProject('/projects/' + project.id + '/vehicle', choice)
          else
            await createProject({...choice, name: carName(vehicle)})
        }
        setChosen(vehicle)
        if (car) cueArtwork()
      }
      if (next === '3d') setMode('3d')
    } catch (e) {
      notify(String(e))
    } finally {
      selecting.current = false
      setBusy(false)
    }
  }
  async function favorite(car: Data) {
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
    if (removeFromFavTab) setTotal((t) => Math.max(0, t - 1))
    setChosen((prev: Data | null) =>
      prev && prev.ordinal === car.ordinal ? { ...prev, favorite: nextFav } : prev,
    )
    try {
      await api('/vehicles/' + car.ordinal + '/favorite', {
        enabled: nextFav,
      })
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
      if (removeFromFavTab && stillSameScope) setTotal((t) => t + 1)
      setChosen((prev: Data | null) =>
        prev && prev.ordinal === car.ordinal ? { ...prev, favorite: !!car.favorite } : prev,
      )
      notify(String(e))
    }
  }
  async function syncPlayerGarage(account: string) {
    if (!account || syncingGarage.current) return
    syncingGarage.current = true
    ++garageRequest.current
    setPlayerSyncing(true)
    setPlayerError('')
    try {
      const result = await api('/vehicles/player-garage/sync', {account})
      if (result.selected !== account || !result.synced) throw Error('游戏账号已变化，请重新选择')
      failedAccount.current = ''
      setPlayerStatusError(false)
      setPlayer(result)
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
    selecting.current = true
    setBusy(true)
    try {
      if (project && project.vehicle?.ordinal) {
        await mutateProject('/projects/' + project.id + '/vehicle', {
          ordinal: 0,
          source: 'standalone',
          kit: null,
        })
      }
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
      const label = carName(car)
      const ultraMode = Boolean(settings.ultraLayers)
      void createLiveryDocument({
        name: `${label} 涂装`,
        vehicle: { ordinal: Number(car.ordinal), kit: 'stock' },
        allow_ultra_layers: ultraMode,
      })
        .then((created) => {
          clearLiveryVehiclePick()
          setLiveryPick(null)
          dispatchLiveryLibraryRefresh()
          dispatchLivery3DTransfer({ kind: 'open_document', documentId: created.id })
          notify(`已为「${label}」新建整车涂装并进入 3D 展厅`)
          go('livery3d')
        })
        .catch((err) => {
          notify(err instanceof Error ? err.message : '新建整车涂装失败')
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
  return (
    <div className="m01-shell">
      {liveryPick && (
        <div
          className="panel"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            padding: '10px 14px',
            borderColor: 'color-mix(in srgb, var(--accent) 55%, var(--border))',
            background: 'color-mix(in srgb, var(--accent) 10%, var(--surface-solid))',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 13 }}>
            <span style={{ fontWeight: 700, color: 'var(--text-1)' }}>新建整车涂装 · 选车模式</span>
            <span style={{ color: 'var(--text-2)' }}>点击下方任意实车卡片，将直接为该车创建整车涂装并进入 3D 展厅</span>
          </div>
          <button
            type="button"
            className="btn-secondary"
            onClick={() => {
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
              {value: 'wall', label: '缩略图墙'},
              {value: '3d', label: '3D 车壳排雷', disabled: busy || Boolean(liveryPick)},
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
          <input
            className="text-input studio-search"
            type="search"
            value={term}
            onChange={(e) => setTerm(e.target.value)}
            placeholder="搜索车名 / 品牌 / 年份"
            aria-label="搜索车库"
          />
          <button
            className="btn-secondary"
            disabled={syncing || !ready || !(indexMedia || settings.mediaPath)}
            onClick={() => void sync(settings.mediaPath || indexMedia)}
          >
            {syncing ? '扫描中…' : '重扫车库'}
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
        {access === 'udp' ? <>
          <span className="m01-status-text" role="status">
            UDP · 127.0.0.1:{activeUdpPort}
            {primaryLanIp ? ` / 局域网 ${primaryLanIp}:${activeUdpPort}` : ''}
            {' · '}
            {tele.state === 'waiting' && Number(tele.packets || 0) > 0
              ? `已收 ${tele.packets} 包（${tele.last_packet_len}B），请驶入道路`
              : (status[tele.state] || '读取中')}
            {teleVehicle ? ' · ' + carName(teleVehicle) : ''}
          </span>
          {udpPortRisk && (
            <button
              type="button"
              className="btn-secondary btn-compact"
              data-tooltip="Forza 保留 5200–5300 端口段，易导致收不到 Data Out，点此一键切换至 5500"
              onClick={async () => {
                try {
                  const wasListening = Boolean(tele.port)
                  if (wasListening) await api('/vehicles/telemetry/stop', {})
                  setSettings({ udpPort: 5500 })
                  if (wasListening) {
                    lastTeleOrdinal.current = null
                    setTele(await api('/vehicles/telemetry/listen', { port: 5500 }))
                  } else {
                    setTele((prev) => ({ ...prev, port_conflict_risk: false }))
                  }
                  notify('已将自动识车端口切换至 5500，请同步修改 FH6 游戏内数据输出端口')
                } catch (e) {
                  notify(String(e))
                }
              }}
            >
              端口冲突 · 改用 5500
            </button>
          )}
          <button
            type="button"
            className={autoFollowTele ? 'btn-primary btn-compact' : 'btn-secondary btn-compact'}
            data-tooltip={autoFollowTele ? '开启中：换车上路后自动定位并同步无涂装工程' : '已关闭：仅显示识别车型，需手动点「使用当前车型」'}
            onClick={() => setAutoFollowTele((v) => !v)}
          >
            {autoFollowTele ? '自动跟随：开' : '自动跟随：关'}
          </button>
          <button
            className="btn-secondary btn-compact"
            onClick={async () => {
              try {
                if (!tele.port) lastTeleOrdinal.current = null
                setTele(
                  await api(
                    '/vehicles/telemetry/' + (tele.port ? 'stop' : 'listen'),
                    tele.port ? {} : { port: settings.udpPort },
                  ),
                )
              } catch (e) {
                notify(String(e))
              }
            }}
          >
            {tele.port ? '停止监听' : '开始监听'}
          </button>
          {(tele.state === 'driving' || tele.state === 'last_driven') && !!tele.ordinal && (
            <button type="button" className="btn-primary btn-compact" disabled={busy}
              onClick={() => void selectProject('stay')}>使用当前车型</button>
          )}
        </> : showLocationGuide ? <>
          <strong className="m01-status-text" role="status">未找到 FH6 游戏目录</strong>
          <button className="btn-primary" disabled={syncing}
            onClick={() => void pickDirectory().then(path => sync(path)).catch(e => notify(String(e)))}>选择游戏目录</button>
          <button className="btn-secondary" onClick={() => { dismissGuide(true); go('02') }}>跳过选车，去导入立绘</button>
        </> : <span className="m01-status-text" role="status">
          {syncing ? '正在索引车辆…' : !indexReady ? '正在读取车库…' : selected?.ordinal ? carName(selected) : '未选择车辆'}
          {playerScope && playerName ? '　游戏账号 ' + playerName : ''}
        </span>}
        {playerSyncing && <span className="section-meta" role="status">正在同步游戏车库…</span>}
        {playerScope && <Info text="进入选车后自动检查本机存档。读取器就绪且账号确定时，车辆和游戏收藏会同步到本机。收藏页同时显示游戏收藏和织形收藏，书签只修改织形收藏。" />}
      </div>
      {playerWarning && <div className="studio-inline" role="alert">
        <span className="fl-warn" style={{flex: 1, overflowWrap: 'anywhere'}}>{playerWarning}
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
                {recent && !project && (
                  <button
                    className="btn-secondary m01-recent-btn"
                    data-tooltip={recent.name}
                    disabled={busy}
                    onClick={() => {
                      if (busy) return
                      setBusy(true)
                      void openProject(recent.id)
                        .catch((e) => notify(String(e)))
                        .finally(() => setBusy(false))
                    }}
                  >
                    恢复上次工程
                  </button>
                )}
                <span className="section-meta m01-count">{needsPlayerSave || carsLoading ? '—' : total + ' 台'}</span>
              </div>
            </div>
            <div className="m01-wall-content" aria-busy={!needsPlayerSave && carsLoading}>
            {needsPlayerSave ? (
              <div className="studio-player-save">
                {playerStatusError && !player ? (
                  <span role="status">未能读取车库状态，稍后将自动重试</span>
                ) : playerSyncing || !player ? (
                  <LoadingIndicator label="正在读取游戏车库…" size={16} showBar />
                ) : !player.available ? (
                  <div className="fl-garage-guide">
                    <div className="fl-garage-guide-head">
                      <strong>可选扩展 · 同步游戏内已拥有车库</strong>
                      <span className="fl-about-ver-pill">非必需</span>
                    </div>
                    <p className="fl-garage-guide-desc">
                      不配置此项也完全不影响正常使用：你可以直接在「全部」中搜索全部车型，或在设置中开启 <strong>UDP 自动识车</strong> 实现换车自动识别。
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
                        onClick={async () => {
                          try {
                            const next = await api('/vehicles/player-garage')
                            setPlayer(next)
                            if (next?.available && (failedAccount.current || next.selected)) {
                              await syncPlayerGarage(failedAccount.current || next.selected)
                            } else if (next?.available) {
                              notify(next.accounts?.length ? '请先选择本机游戏账号' : '未找到本机游戏存档')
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
              {cars.map((c) => (
                <article
                  key={c.ordinal}
                  className={
                    'car-card rb-spotlight-card' +
                    (c.ordinal === selected?.ordinal ? ' active' : '')
                  }
                  data-ordinal={c.ordinal}
                  onPointerMove={onSpotlightMove}
                >
                  <button
                    className="studio-car-select"
                    aria-label={'选择 ' + carName(c)}
                    aria-pressed={c.ordinal === selected?.ordinal}
                    disabled={busy}
                    onClick={() => choose(c)}
                  >
                    <span className="car-thumb">
                      <span className="car-ord">{c.ordinal}</span>
                      {c.thumbnail_available ? (
                        <ResourceImage
                          path={'/vehicles/' + c.ordinal + '/thumbnail'}
                          version={indexVersion}
                          alt={carName(c)}
                          placeholder="读取原厂缩略图…"
                        />
                      ) : (
                        <span className="studio-no-photo">暂无缩略图</span>
                      )}
                    </span>
                  </button>
                  <div className="studio-car-caption">
                    <button
                      className="studio-car-title"
                      disabled={busy}
                      onClick={() => choose(c)}
                    >
                      <strong>{carName(c)}</strong>
                      <small className="section-meta">
                        {[c.game_favorite && '游戏收藏', c.year, c.short_en || c.model_en]
                          .filter(Boolean)
                          .join(' · ')}
                      </small>
                    </button>
                    <button
                      className={'car-fav-btn' + (c.favorite ? ' fav' : '')}
                      aria-label={c.favorite ? '取消织形收藏' : '添加到织形收藏'}
                      data-tooltip={c.favorite ? '取消织形收藏' : '添加到织形收藏'}
                      aria-pressed={!!c.favorite}
                      onClick={(e) => {
                        if (!c.favorite) triggerClickSpark(e)
                        favorite(c)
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
              ))}
              {cars.length < total && <div ref={garageTail} className="studio-car-tail">
                {message && <button type="button" className="btn-secondary" onClick={() => loadGaragePage.current()}>
                  重试加载
                </button>}
              </div>}
            </div>}
            {!needsPlayerSave && !cars.length && (
              <div className="studio-empty m01-wall-empty" role="status">
                {syncing
                  ? '正在索引车辆…'
                  : carsLoading ? '正在读取车辆…'
                  : message ||
                    (q
                      ? '没有匹配的车辆'
                      : scope === 'all'
                        ? '同步车库后选择车辆'
                        : scope === 'fav'
                          ? '尚无收藏车辆'
                          : scope === 'game-fav'
                            ? '游戏内没有收藏车辆'
                            : scope === 'owned'
                              ? '游戏车库中没有可显示的车辆'
                          : '尚无最近车辆')}
              </div>
            )}
            </div>
          </div>
        </div>
      ) : (
        <div className="m01-view active">
          <HazardView project={project} />
        </div>
      )}
    </div>
  )
}
