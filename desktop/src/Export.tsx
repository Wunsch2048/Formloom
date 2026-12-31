import { Check, Choice, Info, SelectMenu } from './controls'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { api, bytes, blobUrl, fileToBase64, openExportFolder, pickVinylImportSource, readExportBundle, saveFile, selectDeliveryDestination } from './api'
import { pageAvailable, persist, recall, useApp } from './store'
import { Icon, Seg, Switch } from './ui'
import { CountUp, onSpotlightMove, triggerClickSpark } from './motion/MotionPrimitives'
import { LoadingIndicator } from './motion/MicroPrimitives'
import { appearanceKey } from './Appearance'
import { asBase64, deriveGameGroupName, faceNames, fromBase64, isUltraCard, prepareExport, trimUtf16Units } from './deliveryPack'
import type { Card } from './deliveryPack'
import { defaultExportFilename, EXPORT_FORMAT_LABELS, saveFormattedBundle, useExportFormat } from './exportFormat'
import { openDocument, validName } from './editorModel'
import { useModalFocus } from './useModalFocus'
import { StepTrack, type StepNode, type StepStatus } from './StepTrack'
import type { Data, DeliveryItem, Side } from './types'
import './editorDelivery.css'
import { deliveryReason } from './errorMessages'
import {
  LIVERY_LIBRARY_REFRESH_EVENT,
  dispatchLivery3DTransfer,
  dispatchLiveryLibraryRefresh,
  fetchLiveryAccounts,
  fetchLiveryVaultHealth,
  importLiveryPack,
  listLiveryDocuments,
  sideToSectionId,
  type LiveryAccountInfo,
  type LiveryDocument,
} from './livery3d/liveryApi'

const sideOrder = Object.keys(faceNames) as Side[]
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e))
const projectUrl = (p: Data) => '/projects/' + p.id
function shortPathName(path: string) {
  const parts = path.split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] || path
}
function shortDeliveryError(text: string) {
  const clean = text.replace(/\s+/g, ' ').trim()
  return clean.length > 24 ? clean.slice(0, 23) + '…' : clean || '执行失败'
}
function previewSource(c: Card) {
  if (c.meta?.externalZipBase64 && c.preview) return c.preview
  if ((c.meta?.splitId || c.meta?.vehicleSurface) && c.preview) return c.preview
  if (c.meta?.splitId || (c.faceExport && c.source) || c.kind === 'pack')
    return ''
  if (c.preview) return c.preview
  if (c.source?.kind === 'module_c')
    return '/module-c/jobs/' + c.source.job + '/readback-320.png'
  return ''
}

async function fitVisiblePreview(data: Uint8Array) {
  const bitmap = await createImageBitmap(new Blob([new Uint8Array(data)]))
  try {
    const canvas = document.createElement('canvas')
    canvas.width = bitmap.width
    canvas.height = bitmap.height
    const draw = canvas.getContext('2d')
    if (!draw) return null
    draw.drawImage(bitmap, 0, 0)
    const { data: rgba } = draw.getImageData(0, 0, canvas.width, canvas.height)
    let x0 = bitmap.width, y0 = bitmap.height, x1 = 0, y1 = 0
    for (let y = 0; y < bitmap.height; y++) for (let x = 0; x < bitmap.width; x++) {
      if (!rgba[(y * bitmap.width + x) * 4 + 3]) continue
      x0 = Math.min(x0, x); y0 = Math.min(y0, y)
      x1 = Math.max(x1, x + 1); y1 = Math.max(y1, y + 1)
    }
    if (x1 <= x0 || y1 <= y0 || (x0 === 0 && y0 === 0 && x1 === bitmap.width && y1 === bitmap.height)) return null
    const w = x1 - x0, h = y1 - y0, pad = Math.ceil(Math.max(w, h) * 0.08)
    canvas.width = w + pad * 2
    canvas.height = h + pad * 2
    draw.drawImage(bitmap, x0, y0, w, h, pad, pad, w, h)
    return await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'))
  } finally {
    bitmap.close()
  }
}

function Thumbnail({ card, active }: { card: Card; active: boolean }) {
  const [url, setUrl] = useState(''),
    [issue, setIssue] = useState(''),
    [loadingPreview, setLoadingPreview] = useState(false),
    [surfaceWarning, setSurfaceWarning] = useState(''),
    [fitted, setFitted] = useState(''),
    [fullFrame, setFullFrame] = useState(false),
    src = previewSource(card)
  const isCrop = !!card.meta?.splitId
  const sourceKey = card.source ? JSON.stringify(card.source) : ''
  useEffect(() => {
    setUrl('')
    setIssue('')
    setLoadingPreview(false)
    setSurfaceWarning('')
    setFitted('')
    setFullFrame(false)
    if (!active) return
    let alive = true,
      own = '', fitUrl = ''
    if (!src) {
      if (card.meta?.document || card.source) {
        setLoadingPreview(true)
        ;(card.meta?.document
          ? openDocument(card.meta.document).then((d) => {
            const scale = 320 / Math.max(d.canvas.width, d.canvas.height)
            return bytes('/editor/documents/' + d.id + '/preview', {
              revision: d.revision,
              canvas: {
                ...d.canvas,
                width: Math.max(1, Math.round(d.canvas.width * scale)),
                height: Math.max(1, Math.round(d.canvas.height * scale)),
              },
            })
          })
          : bytes('/editor/documents/source-preview', { source: card.source })
        )
          .then((data) => {
            if (alive) {
              own = blobUrl(data)
              setUrl(own)
            }
          })
          .catch((e) => {
            if (alive) setIssue(msg(e))
          })
          .finally(() => {
            if (alive) setLoadingPreview(false)
          })
      }
      return () => {
        alive = false
        if (own) URL.revokeObjectURL(own)
      }
    }
    if (src.startsWith('blob:') || src.startsWith('data:')) {
      setUrl(src)
      return
    }
    if (!src.startsWith('/')) {
      setIssue('预览尚未发布')
      return
    }
    setLoadingPreview(true)
    const image = card.faceExport && card.meta?.vehicleSurface
      ? api(src + '&details=true').then(result => {
          if (alive && result.status === 'manual') setSurfaceWarning(result.note)
          return Uint8Array.from(atob(result.png_base64), c => c.charCodeAt(0))
        })
      : bytes(src)
    image
      .then(async (data) => {
        const fit = isCrop && alive ? await fitVisiblePreview(data).catch(() => null) : null
        if (alive) {
          own = blobUrl(data)
          setUrl(own)
          if (fit) {
            fitUrl = URL.createObjectURL(fit)
            setFitted(fitUrl)
          }
        }
      })
      .catch((e) => {
        if (alive) setIssue(msg(e))
      })
      .finally(() => {
        if (alive) setLoadingPreview(false)
      })
    return () => {
      alive = false
      if (own) URL.revokeObjectURL(own)
      if (fitUrl) URL.revokeObjectURL(fitUrl)
    }
  }, [
    src,
    active,
    isCrop,
    card.kind,
    card.meta?.document,
    card.meta?.revision,
    card.meta?.version,
    card.meta?.patchVersion,
    sourceKey,
  ])
  return (
    <div className="exp-thumb">
      {url ? (
        <img
          src={fitted && !fullFrame ? fitted : url}
          alt={card.label}
          onError={() => {
            setUrl('')
            setIssue('预览已过期')
          }}
        />
      ) : loadingPreview ? (
        <LoadingIndicator label="载入预览…" size={15} />
      ) : (
        <span className="section-meta" data-tooltip={issue || undefined}>
          {issue ? '预览不可用' : '暂无预览'}
        </span>
      )}
      {fitted && <button type="button" className="btn-secondary fl-exp-frame-toggle" aria-pressed={fullFrame}
        onClick={() => setFullFrame(value => !value)}>{fullFrame ? '查看成品' : '查看摆位'}</button>}
      {surfaceWarning && <span className="fl-surface-badge" data-tooltip={surfaceWarning}>手工摆位，遮挡待核</span>}
    </div>
  )
}
function faceCards(project: Data | null, pre: Data | null): Card[] {
  if (!project || !pre || pre.project !== project.id || pre.revision !== project.revision) return []
  const modified = !!project.vehicle?.appearance || !!(project.vehicle?.kit && project.vehicle.kit !== 'stock')
  return sideOrder.flatMap((side) => {
    const f = pre.faces[side],
      face = project.faces[side]
    if (!f || f.status === 'empty' || f.delivery_removed) return []
    const markOnly = !f.asset_id && Boolean(face.marks?.length)
    const editableGroupLayers = Number(f.editable_group_layers ?? 0)
    const markLayers = Number(f.mark_layers ?? 0)
    const blocked =
      f.status !== 'ready'
        ? (f.reasons ?? []).map(deliveryReason).join('、') || '等待检查'
        : editableGroupLayers > 3000 && markLayers > 0
          ? '高层数立绘不支持与挂载车标同面导出，请先移出挂载车标'
          : undefined
    return [
      {
        id: 'face:' + project.id + ':' + side,
        kind: 'face',
        project: project.id,
        side,
        label: faceNames[side],
        layers: editableGroupLayers + markLayers,
        blocked,
        source:
          f.status === 'ready' && !markOnly
            ? { kind: 'project_face', project: project.id, side }
            : undefined,
        preview: (modified || markOnly) && f.status === 'ready'
          ? projectUrl(project) + '/faces/' + side + '/delivery-preview?revision=' + project.revision
          : '',
        meta: {
          revision: project.revision,
          vehicleSurface: modified,
          delivery: f.delivery_identity,
          markOnly,
          editableGroupLayers,
          markLayers,
        },
        faceExport: true,
      } as Card,
    ]
  })
}
function historyLabel(row: Data) {
  return Object.entries(row.face_layers ?? {})
    .map(([s, n]) => (faceNames[s as Side] ?? s) + ' ' + n + ' 层')
    .join('，')
}

const historyClock = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})
function manifestTime(row: Data) {
  if (typeof row.manifest_mtime !== 'number') return null
  const date = new Date(row.manifest_mtime * 1000)
  return Number.isFinite(date.getTime()) ? date : null
}

type WriteAccount = {
  account: string
  profile: string
  label?: string
  group_count?: number
  last_modified?: number | null
}
type WriteOptions = { accounts: WriteAccount[]; message?: string; close_game?: boolean; game_running?: boolean }
type WrittenGroup = { name: string; layers: number; slot: string; status: 'written' | 'existing' | 'failed'; archived: boolean; error?: string }

const shortClock = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})
let sessionDroppedCards: Card[] = []

function formatAccountHint(row: WriteAccount) {
  const parts: string[] = []
  if (typeof row.group_count === 'number') parts.push(`${row.group_count} 组`)
  if (typeof row.last_modified === 'number' && Number.isFinite(row.last_modified)) {
    const dt = new Date(row.last_modified * 1000)
    if (Number.isFinite(dt.getTime())) parts.push(`最近 ${shortClock.format(dt)}`)
  }
  return parts.join(' · ')
}

const targetSectionLabels: Record<string, string> = {
  Left: '左车身', Right: '右车身', Front: '前脸', Back: '车尾', Top: '顶面',
  Glass_Left: '左车窗', Glass_Right: '右车窗', Glass_Front: '前风挡', Glass_Back: '后风挡', Glass_Top: '车顶窗',
}
const surfaceCapacityLimits: Record<string, { label: string; limit: number; faceKey?: Side }> = {
  Left: { label: '左车身', limit: 3000, faceKey: 'left' },
  Right: { label: '右车身', limit: 3000, faceKey: 'right' },
  Front: { label: '前脸', limit: 1000, faceKey: 'front' },
  Back: { label: '车尾', limit: 1000, faceKey: 'rear' },
  Top: { label: '顶面', limit: 3000, faceKey: 'top_rear' },
  Glass_Left: { label: '左车窗', limit: 1000 },
  Glass_Right: { label: '右车窗', limit: 1000 },
  Glass_Front: { label: '前风挡', limit: 1000 },
  Glass_Back: { label: '后风挡', limit: 1000 },
  Glass_Top: { label: '车顶窗', limit: 1000 },
}
const sideToSection: Record<Side, string> = {
  left: 'Left', right: 'Right', front: 'Front', rear: 'Back', top_rear: 'Top',
}
function cardTargetSurface(card: Card): string | null {
  if (typeof card.meta?.section === 'string' && surfaceCapacityLimits[card.meta.section]) {
    return card.meta.section
  }
  if (card.side && card.kind === 'face') return sideToSection[card.side] ?? null
  return null
}

function cardToLiverySource(card: Card): Data | null {
  if (card.blocked) return null
  if (card.meta?.document) {
    return {
      kind: 'editor_document',
      id: card.meta.document,
      ...(typeof card.meta.revision === 'number' ? { revision: card.meta.revision } : {}),
    }
  }
  if (card.meta?.externalZipBase64) {
    return {
      kind: 'c_group',
      data_base64: card.meta.externalZipBase64,
    }
  }
  if (card.source) {
    return card.source
  }
  return null
}

export function Delivery() {
  const { project, settings, caps, items, removedItems, page, setProject, notify, go, mutateProject, removeItem } = useApp()
  const ultraActive = Boolean(settings.ultraLayers && caps?.ultra_layers?.supported)
  const ultraCap = Number(caps?.ultra_layers?.max_capacity) || 30000
  const effectiveSafeLimit = ultraActive ? 3000 : settings.safeLimit
  const [importTrack, setImportTrack] = useState<'vinyl' | 'livery'>('vinyl')
  const liveTrackRef = useRef({ page, importTrack })
  liveTrackRef.current = { page, importTrack }
  const [liveryAccounts, setLiveryAccounts] = useState<LiveryAccountInfo[]>([])
  const [liverySelection, setLiveryAccount] = useState('')
  const liveryAccount = liveryAccounts.find((a) => a.key === liverySelection)?.key || ''
  const liveryAccountRef = useRef('')
  liveryAccountRef.current = liveryAccount
  const [liveryMode, setLiveryMode] = useState<'draft' | 'archive'>('draft')
  const [liveryVaultOk, setLiveryVaultOk] = useState(false)
  const [liveryLoadError, setLiveryLoadError] = useState('')
  const [liveryDrafts, setLiveryDrafts] = useState<LiveryDocument[]>([])
  const [liveryLoading, setLiveryLoading] = useState(false)
  const [liveryChecked, setLiveryChecked] = useState(false)
  const [liveryRefreshing, setLiveryRefreshing] = useState(false)
  const liveryBusyCheckingRef = useRef(false)
  liveryBusyCheckingRef.current = liveryLoading || liveryRefreshing || !liveryChecked
  const [liveryImporting, setLiveryImporting] = useState(false)
  const [liveryOutcome, setLiveryOutcome] = useState<{
    status: 'done' | 'error'
    detail: string
    mode: 'draft' | 'archive'
  } | null>(null)
  const liveryImportingRef = useRef(false)
  const [liveryDropOver, setLiveryDropOver] = useState(false)
  const liveryFileInputRef = useRef<HTMLInputElement>(null)
  const [pendingRemoval, setPendingRemoval] = useState<Card | null>(null)
  const [droppedCards, setDroppedCards] = useState<Card[]>(() => sessionDroppedCards)
  const [dragOver, setDragOver] = useState(false)
  const [importingFile, setImportingFile] = useState(false)
  const importingRef = useRef(false)
  const removalDialog = useRef<HTMLDivElement>(null)
  const [merge, setMerge] = useState(false),
    [name, setName] = useState('Formloom'),
    [cardNames, setCardNames] = useState<Record<string, string>>({}),
    [excluded, setExcluded] = useState<Set<string>>(new Set())
  const [exportFormat, setExportFormat] = useExportFormat()
  const [pre, setPre] = useState<Data | null>(null),
    [preflightError, setPreflightError] = useState(''),
    [recipe, setRecipe] = useState<Data | null>(null),
    [history, setHistory] = useState<Data[]>([]),
    [stamp, refresh] = useState(0)
  const [busyAction, setBusyAction] = useState<'write' | 'export' | 'adopt' | 'remove' | 'history' | null>(null),
    [loading, setLoading] = useState(false),
    [error, setError] = useState(''),
    [recent, setRecent] = useState(''),
    [surfaceNote, setSurfaceNote] = useState('')
  const busy = busyAction !== null
  const showing = useRef<string | undefined>(undefined)
  const working = useRef(false)
  const [options, setOptions] = useState<WriteOptions>()
  const [checkingAccounts, setCheckingAccounts] = useState(true)
  const [accountCheckFailed, setAccountCheckFailed] = useState(false)
  const [account, setAccount] = useState(() => recall<string>('deliveryAccount', ''))
  // Never silently switch the target if the selected or previously sole save disappears.
  const [firstSoleAccount, setFirstSoleAccount] = useState('')
  const preferredAccount = account || (options?.accounts.length === 1 ? firstSoleAccount : '')
  const accountUnavailable = !!preferredAccount && !!options && !options.accounts.some(row => row.account === preferredAccount)
  const targetAccount = accountUnavailable ? '' : preferredAccount
  const target = options?.accounts.find(row => row.account === targetAccount)
  const [garageAccount, setGarageAccount] = useState('')
  const [approvedPair, setApprovedPair] = useState('')
  const pair = garageAccount && target && garageAccount !== targetAccount ? garageAccount + '/' + targetAccount : ''
  const context = JSON.stringify([project?.id ?? null, targetAccount])
  const activeContext = useRef(context)
  activeContext.current = context
  const [lastWrite, setLastWrite] = useState<{
    context: string; groups: WrittenGroup[]; time: string; summary: string
    detail: string; tone: 'ok' | 'warn'; dismissed?: boolean
    merged?: boolean; hasSplit?: boolean; hasAppearance?: boolean; targets?: string[]
  }>()
  const [deliveryOutcome, setDeliveryOutcome] = useState<{
    context: string
    kind: 'write' | 'export'
    status: 'done' | 'error'
    stage?: 'pack' | 'deliver'
    detail: string
  } | null>(null)
  const [duplicateWriteAlert, setDuplicateWriteAlert] = useState<WrittenGroup[] | null>(null)
  const duplicateWriteAlertRef = useRef<HTMLDivElement>(null)
  useModalFocus(removalDialog, page === '05' && pendingRemoval !== null, () => { if (!busy && !importingFile) setPendingRemoval(null) })
  useModalFocus(duplicateWriteAlertRef, page === '05' && !!duplicateWriteAlert, () => setDuplicateWriteAlert(null))
  const receipt = !accountUnavailable && lastWrite?.context === context ? lastWrite : undefined
  const writeReceipt = receipt?.dismissed ? undefined : receipt
  const written = receipt?.groups ?? []
  function chooseAccount(value: string) {
    setAccount(value)
    persist('deliveryAccount', value)
    setError('')
  }
  useEffect(() => {
    setLastWrite(undefined)
    setDeliveryOutcome(null)
    setDuplicateWriteAlert(null)
    setApprovedPair('')
    setError('')
  }, [context])
  const writeOptSeq = useRef(0)
  const refreshWriteOptions = useCallback(async (silent = false) => {
    const seq = ++writeOptSeq.current
    if (!silent) {
      setCheckingAccounts(true)
      setApprovedPair('')
    }
    try {
      const [value, garage] = await Promise.all([
        api<WriteOptions>('/vinyl-library/write-options'),
        api('/vehicles/player-garage'),
      ])
      if (seq !== writeOptSeq.current) return
      setAccountCheckFailed(false)
      setGarageAccount(garage.selected || '')
      if (value.accounts.length === 1) setFirstSoleAccount((prev) => prev || value.accounts[0].account)
      setOptions(value)
    } catch {
      if (seq !== writeOptSeq.current) return
      setAccountCheckFailed(true)
      setApprovedPair('')
      setOptions({ accounts: [], message: '暂时无法确认游戏存档是否可写，请重新检测。' })
    } finally {
      if (seq === writeOptSeq.current) setCheckingAccounts(false)
    }
  }, [])
  useEffect(() => {
    if (page !== '05') return
    void refreshWriteOptions(false)
    const onFocus = () => {
      if (!document.hidden && liveTrackRef.current.importTrack === 'vinyl') void refreshWriteOptions(true)
    }
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onFocus)
    return () => {
      writeOptSeq.current += 1
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onFocus)
    }
  }, [page, refreshWriteOptions])
  useEffect(() => {
    if (page !== '05' || importTrack !== 'vinyl' || !options?.close_game) return
    const timer = window.setInterval(() => {
      if (!document.hidden && !working.current) void refreshWriteOptions(true)
    }, 6000)
    return () => window.clearInterval(timer)
  }, [page, importTrack, options?.close_game, refreshWriteOptions])

  useEffect(() => {
    if (page !== '05') return
    let live = true
    if (showing.current !== project?.id) {
      showing.current = project?.id
      setPre(null)
      setPreflightError('')
      setRecipe(null)
      setHistory([])
      setError('')
    }
    if (!project) {
      setLoading(false)
      return
    }
    const root = projectUrl(project)
    setLoading(true)
    setPreflightError('')
    Promise.allSettled([
      api(root + '/export-preflight?revision=' + project.revision),
      api(root + '/paint-recipe'),
      api(root + '/exports'),
    ])
      .then(([preRes, recRes, histRes]) => {
        if (!live) return
        if (preRes.status === 'fulfilled') {
          setPre(preRes.value)
          setPreflightError('')
        } else {
          const err = preRes.reason
          const detail = msg(err)
          setPreflightError(detail)
          setError(detail)
          if ((err as Data)?.status === 409) {
            void api(root)
              .then((fresh) => {
                if (live) setProject(fresh)
              })
              .catch(() => {})
          }
        }
        if (recRes.status === 'fulfilled') {
          setRecipe(recRes.value)
        }
        if (histRes.status === 'fulfilled') {
          setHistory(histRes.value.items ?? [])
        }
      })
      .finally(() => {
        if (live) setLoading(false)
      })
    return () => {
      live = false
    }
  }, [project?.id, project?.revision, page, stamp])
  useEffect(() => {
    setExcluded((prev) => new Set([...prev].filter((id) => id.startsWith('ext-'))))
    setCardNames((prev) =>
      Object.fromEntries(Object.entries(prev).filter(([id]) => id.startsWith('ext-'))),
    )
    setName(trimUtf16Units(project?.name || '', 11) || 'Formloom')
    setPendingRemoval(null)
    setRecent('')
    setSurfaceNote('')
    setLastWrite(undefined)
  }, [project?.id])
  const cards = useMemo<Card[]>(() => {
    const splitMatchesVehicle = (item: DeliveryItem) => {
      if (!item.meta?.splitId) return true
      if (!project?.vehicle?.ordinal) return false
      const manifest = item.meta.manifest
      if (!manifest) return false
      return (
        manifest.vehicle_ordinal === project.vehicle.ordinal &&
        (manifest.kit ?? 'stock') === (project.vehicle.kit ?? 'stock') &&
        appearanceKey(manifest.appearance) === appearanceKey(project.vehicle.appearance)
      )
    }
    const others = (items as DeliveryItem[]).filter(
        (item) =>
          !removedItems.has(item.id) &&
          (!item.project || item.project === project?.id) &&
          splitMatchesVehicle(item) &&
          (!item.meta?.splitId || project?.removed_split_deliveries?.[item.meta.splitId]?.[item.meta.section] !== item.source?.job) &&
          (item.kind !== 'face' || !!item.meta?.splitId),
      ),
      splitSides = new Set(
        others.filter((item) => item.meta?.splitId && item.side).map((item) => item.side),
      ),
      faces = faceCards(project, pre).filter(
        (card) => !card.blocked || !splitSides.has(card.side),
      )
    return [...faces, ...others, ...droppedCards].map((item: Card) => {
      if (item.blocked) return item
      const ultra = isUltraCard(item)
      if (ultra) {
        if (effectiveSafeLimit === 3000) return item
        return {
          ...item,
          blocked: item.layers + ' / ' + effectiveSafeLimit + ' 层，超过安全上限',
        }
      }
      const checkLayers =
        item.faceExport && typeof item.meta?.editableGroupLayers === 'number'
          ? item.meta.editableGroupLayers
          : item.layers
      return checkLayers > effectiveSafeLimit
        ? {
            ...item,
            blocked: checkLayers + ' / ' + effectiveSafeLimit + ' 层，超过安全上限',
          }
        : item
    })
  }, [project, pre, items, removedItems, droppedCards, effectiveSafeLimit])
  const updateDroppedCards = useCallback((updater: (prev: Card[]) => Card[]) => {
    setDroppedCards((prev) => {
      const next = updater(prev)
      sessionDroppedCards = next
      return next
    })
  }, [])
  const unpackExternalPayload = useCallback(async (payload: { path?: string; data_base64?: string; filename: string }) => {
    const res = await api<{
      count: number
      layers: number
      groups: { name: string; format: string; layers: number; source: string; thumb_data_url: string; zip_base64: string }[]
    }>('/vinyl-library/unpack-upload', payload)
    const stamp = Date.now().toString(36)
    const added: Card[] = (res.groups || []).map((g, idx) => ({
      id: `ext-${stamp}-${idx}-${Math.random().toString(36).slice(2, 7)}`,
      kind: 'mark',
      label: g.name,
      layers: g.layers,
      preview: g.thumb_data_url || undefined,
      meta: {
        externalZipBase64: g.zip_base64,
        externalFilename: payload.filename,
        externalFormat: g.format,
        defaultGameName: trimUtf16Units(g.name, 11) || g.name,
      },
    }))
    if (!added.length) throw Error('未在文件中识别到可导入的图组')
    const hadNone = cards.length === 0
    updateDroppedCards((prev) => [...prev, ...added])
    if (hadNone && added.length === 1 && added[0].meta?.defaultGameName) {
      setName(trimUtf16Units(added[0].meta.defaultGameName, 11) || 'Formloom')
    }
    notify(
      added.length > 1
        ? `已载入「${payload.filename}」中的 ${added.length} 个图组（共 ${res.layers} 层），可直接写入游戏`
        : `已载入「${added[0].label}」（${res.layers} 层），可直接写入游戏`,
    )
  }, [cards.length, notify, updateDroppedCards])
  const pickExternalPackage = useCallback(async () => {
    if (working.current || importingRef.current || busy || importingFile) return
    working.current = true
    importingRef.current = true
    setImportingFile(true)
    setError('')
    try {
      const picked = await pickVinylImportSource()
      if (!picked) return
      await unpackExternalPayload(picked)
    } catch (e) {
      const detail = msg(e)
      setError(detail)
      notify('载入贴图包失败 · ' + detail)
    } finally {
      working.current = false
      importingRef.current = false
      setImportingFile(false)
    }
  }, [busy, importingFile, notify, unpackExternalPayload])
  const handleDroppedFiles = useCallback(async (fileList: FileList | null) => {
    const files = Array.from(fileList || [])
    if (!files.length || working.current || importingRef.current || busy || importingFile) return
    working.current = true
    importingRef.current = true
    setImportingFile(true)
    setError('')
    try {
      for (const f of files) {
        if (f.size > 32 * 1024 * 1024) {
          throw Error(`「${f.name}」超过 32 MB 上限`)
        }
        const buf = new Uint8Array(await f.arrayBuffer())
        await unpackExternalPayload({ data_base64: fileToBase64(buf), filename: f.name })
      }
    } catch (e) {
      const detail = msg(e)
      setError(detail)
      notify('载入贴图包失败 · ' + detail)
    } finally {
      working.current = false
      importingRef.current = false
      setImportingFile(false)
    }
  }, [busy, importingFile, notify, unpackExternalPayload])
  const run = async (
    action: 'write' | 'export' | 'adopt' | 'remove' | 'history',
    fn: () => Promise<boolean | void>,
  ) => {
    if (working.current || importingRef.current) return
    working.current = true
    setBusyAction(action)
    setError('')
    let shouldRefresh = false
    try {
      shouldRefresh = (await fn()) === true
    } catch (e) {
      if (activeContext.current !== context) return
      setError(msg(e))
      if ((e as Data)?.status === 409 && project) {
        try {
          const fresh = await api(projectUrl(project))
          if (activeContext.current === context) setProject(fresh)
        } catch {}
      }
    } finally {
      working.current = false
      setBusyAction(null)
      if (shouldRefresh) refresh((x) => x + 1)
    }
  }
  const adoptFace = (card: Card) =>
    void run('adopt', async () => {
      const currentProject = project
      if (!currentProject || !card.side) throw Error('工程尚未就绪，请稍后重试')
      const job = pre?.faces?.[card.side]?.adoptable_job
      if (!job) throw Error('当前车面暂无可采用的成品')
      await mutateProject(projectUrl(currentProject) + '/faces/' + card.side + '/adopt', { job_id: job })
      if (activeContext.current === context) notify('已采用成品')
      return true
    })
  const confirmRemoval = (card: Card) =>
    void run('remove', async () => {
      if (card.meta?.externalZipBase64) {
        updateDroppedCards((prev) => prev.filter((item) => item.id !== card.id))
      } else if (card.faceExport) {
        if (!project || !card.meta || project.id !== card.project || project.revision !== card.meta.revision)
          throw Error('工程已更新，请重新选择')
        await mutateProject(projectUrl(project) + '/faces/' + card.side + '/remove-delivery', {
          delivery: card.meta.delivery,
        })
      } else if (card.meta?.splitId) {
        if (!project || project.id !== card.project) throw Error('工程已切换，请重新选择')
        try {
          await mutateProject(projectUrl(project) + '/remove-split-delivery', {
            split: card.meta.splitId, section: card.meta.section, job: card.source?.job,
          })
        } catch (err) {
          const status = (err as Data)?.status
          if (status === 404 || status === 409) {
            removeItem(card.id)
          } else {
            throw err
          }
        }
      } else removeItem(card.id)
      setPendingRemoval(null)
      notify('已从导入清单移除「' + card.label + '」')
    })
  const selected = cards.filter((c) => !excluded.has(c.id) && !c.blocked),
    layers = selected.reduce((a, c) => a + c.layers, 0),
    tooMany = merge && layers > effectiveSafeLimit,
    mergeTooFew = merge && selected.length > 0 && layers < 1,
    hasUltra = selected.some(isUltraCard),
    ultraConflictReason = hasUltra
      ? merge
        ? '高层数立绘须按对齐图组单独导出，请关闭「合并为单组导入」'
        : selected.length !== 1
          ? '高层数立绘不支持与其他内容同时导出，请仅勾选这一项'
          : effectiveSafeLimit !== 3000
            ? '高层数立绘导出要求单组上限为 3000 层（或开启超限模式）'
            : ''
      : ''
  const surfaceOverLimitWarnings = useMemo(() => {
    if (!project?.vehicle?.ordinal || selected.length === 0) return []
    const buckets = new Map<string, { cards: Card[]; layers: number; includesFaceMarks: boolean }>()
    for (const card of selected) {
      if (card.project && card.project !== project.id) continue
      const target = cardTargetSurface(card)
      if (!target) continue
      const entry = buckets.get(target) ?? { cards: [], layers: 0, includesFaceMarks: false }
      entry.cards.push(card)
      entry.layers += card.layers
      if (card.faceExport) entry.includesFaceMarks = true
      buckets.set(target, entry)
    }
    const warnings: { target: string; label: string; count: number; total: number; limit: number }[] = []
    for (const [target, bucket] of buckets.entries()) {
      const spec = surfaceCapacityLimits[target]
      if (!spec) continue
      const faceState = spec.faceKey ? project.faces?.[spec.faceKey] : undefined
      const manual = Number(faceState?.occupied_layers || 0)
      const marks = bucket.includesFaceMarks
        ? 0
        : (faceState?.marks || []).reduce((sum: number, m: Data) => sum + Number(m.layers || 0), 0)
      const total = bucket.layers + manual + marks
      const effectiveLimit = ultraActive && spec.limit === 3000 ? ultraCap : spec.limit
      if (bucket.cards.length >= 2 && total > effectiveLimit) {
        warnings.push({
          target,
          label: spec.label,
          count: bucket.cards.length,
          total,
          limit: effectiveLimit,
        })
      }
    }
    return warnings
  }, [project, selected, ultraActive, ultraCap])
  const autoCardNames = useMemo(() => {
    const out: Record<string, string> = {}
    const used = new Set<string>()
    selected.forEach((card, idx) => {
      let candidate = card.meta?.defaultGameName
        ? trimUtf16Units(card.meta.defaultGameName, 11) || deriveGameGroupName(name, card, idx, selected.length)
        : deriveGameGroupName(name, card, idx, selected.length)
      if (used.has(candidate.toLowerCase())) {
        let n = 2
        while (n < 100) {
          const tag = '-' + String(n)
          const head = trimUtf16Units(candidate, Math.max(1, 11 - tag.length)) || '作品'
          const next = head + tag
          if (!used.has(next.toLowerCase())) {
            candidate = next
            break
          }
          n += 1
        }
      }
      used.add(candidate.toLowerCase())
      out[card.id] = candidate
    })
    return out
  }, [selected, name])
  const singleCard = !merge && selected.length === 1 ? selected[0] : null
  const singleCardHasCustom = Boolean(
    singleCard && Object.prototype.hasOwnProperty.call(cardNames, singleCard.id),
  )
  const primaryNameValue =
    singleCard && singleCardHasCustom ? cardNames[singleCard.id] : name
  const resolvedGameNames = useMemo(() => {
    const out: Record<string, string> = {}
    if (merge) return out
    if (singleCard) {
      out[singleCard.id] = primaryNameValue.trim()
      return out
    }
    for (const card of selected) {
      const hasCustom = Object.prototype.hasOwnProperty.call(cardNames, card.id)
      out[card.id] = (hasCustom ? cardNames[card.id] : autoCardNames[card.id] ?? '').trim()
    }
    return out
  }, [merge, singleCard, primaryNameValue, selected, cardNames, autoCardNames])
  const { duplicateGameNames, gameNameProblem } = useMemo(() => {
    const dups = new Set<string>()
    if (merge) {
      return {
        duplicateGameNames: dups,
        gameNameProblem: !validName(name.trim()) ? '游戏内图组名称须为 1–11 个字符' : '',
      }
    }
    const seen = new Map<string, string>()
    let firstProblem = ''
    for (const card of selected) {
      const val = resolvedGameNames[card.id] ?? ''
      if (!validName(val)) {
        if (!firstProblem) {
          firstProblem = selected.length === 1
            ? `直写游戏名称须为 1–11 个字符（当前 ${val.length}/11）`
            : `「${card.label}」的游戏内名称须为 1–11 个字符`
        }
        continue
      }
      const low = val.toLowerCase()
      if (seen.has(low)) {
        dups.add(low)
        if (!firstProblem) firstProblem = `存在重复的游戏内名称「${val}」，请区分后再写入`
      } else {
        seen.set(low, card.label)
      }
    }
    return { duplicateGameNames: dups, gameNameProblem: firstProblem }
  }, [merge, name, selected, resolvedGameNames])
  const nameOK =
    !merge
      ? !gameNameProblem && !/[\x00-\x1F\x7F-\x9F]/.test(primaryNameValue)
      : validName(name.trim())
  const enabled =
    !loading &&
    !busy &&
    !importingFile &&
    selected.length > 0 &&
    !tooMany &&
    !mergeTooFew &&
    !ultraConflictReason &&
    nameOK
  const writeEnabled =
    !loading &&
    !busy &&
    !importingFile &&
    selected.length > 0 &&
    !tooMany &&
    !mergeTooFew &&
    !ultraConflictReason &&
    !gameNameProblem
  const exportNow = () =>
    void run('export', async () => {
      if (!enabled) return false
      const exportStem = !merge && selected.length === 1 && resolvedGameNames[selected[0].id]
        ? resolvedGameNames[selected[0].id]
        : (name.trim() || 'Formloom')
      const expectMultiZip =
        hasUltra ||
        (!merge && (selected.length > 1 || selected.some((c) => Boolean(c.meta?.markOnly))))
      const picked = await selectDeliveryDestination(
        defaultExportFilename(exportStem, exportFormat, expectMultiZip),
      )
      if (activeContext.current !== context) return false
      if (picked == null) return false
      setDeliveryOutcome(null)
      let deliveryPhase: 'pack' | 'deliver' = 'pack'
      try {
        const output = await prepareExport(
          selected,
          project,
          merge,
          exportStem,
          effectiveSafeLimit,
          next => { if (activeContext.current === context) setProject(next) },
          resolvedGameNames,
        )
        if (activeContext.current !== context) return true
        let bundleZip = output.zip
        if (exportFormat === 'zip' && !merge && Object.keys(output.nameOverrides).length > 0) {
          const renamed = await api<{ zip_base64: string }>('/editor/documents/rename-bundle', {
            zip_base64: asBase64(output.zip),
            name_overrides: output.nameOverrides,
          })
          if (activeContext.current !== context) return true
          bundleZip = fromBase64(renamed.zip_base64)
        }
        deliveryPhase = 'deliver'
        const saved = await saveFormattedBundle(output.name, bundleZip, exportFormat, false, picked)
        if (activeContext.current !== context) return true
        if (saved.path) {
          setRecent(saved.path)
          setSurfaceNote(output.notes.join(' '))
          setDeliveryOutcome({
            context,
            kind: 'export',
            status: 'done',
            detail: `已导出 ${saved.count || selected.length} 项 · ${shortPathName(saved.path)}`,
          })
          const extraNote = exportFormat !== 'zip' && saved.count > 1 ? `（${saved.count} 组已打包为 ZIP）` : ''
          const rasterNote = saved.rasterized > 0 ? `，${saved.rasterized} 组 SVG 内嵌原生位图` : ''
          notify(`已导出 ${selected.length} 项，${layers} 层${extraNote}${rasterNote}`)
        }
        return true
      } catch (e) {
        if (activeContext.current === context) {
          setDeliveryOutcome({
            context,
            kind: 'export',
            status: 'error',
            stage: deliveryPhase,
            detail: shortDeliveryError(msg(e)),
          })
        }
        throw e
      }
    })
  const writeNow = () => void run('write', async () => {
    if (!writeEnabled) return false
    setLastWrite(undefined)
    setDeliveryOutcome(null)
    setDuplicateWriteAlert(null)
    let deliveryPhase: 'pack' | 'deliver' = 'pack'
    try {
      const selectedAccount = targetAccount
      const [targets, garage] = await Promise.all([
        api<WriteOptions>('/vinyl-library/write-options'), api('/vehicles/player-garage'),
      ])
      if (activeContext.current !== context) throw Error('目标已变化，请重新核对')
      setGarageAccount(garage.selected || '')
      setOptions(targets)
      if (targets.message) throw Error(targets.message)
      if (selectedAccount && !targets.accounts.some(row => row.account === selectedAccount))
        throw Error('所选游戏账号已不可用，请重新选择')
      if (!selectedAccount) throw Error('请核对要写入的游戏账号后重试')
      if (garage.selected && garage.selected !== selectedAccount && approvedPair !== garage.selected + '/' + selectedAccount)
        throw Error('写入账号与车库读取的账号不同，请核对后确认')
      const writeBaseName = merge ? name.trim() : (primaryNameValue.trim() || 'Formloom')
      const output = await prepareExport(
        selected,
        project,
        merge,
        writeBaseName,
        effectiveSafeLimit,
        next => { if (activeContext.current === context) setProject(next) },
        resolvedGameNames,
      )
      if (activeContext.current !== context) throw Error('目标已变化，本次未写入')
      if (output.zip.byteLength > 64 * 1024 * 1024) throw Error('图组包超过 64 MB，请分批写入')
      const payload: Data = {
        account: selectedAccount,
        data_base64: asBase64(output.zip),
      }
      if (!merge && Object.keys(output.nameOverrides).length > 0) {
        payload.name_overrides = output.nameOverrides
      }
      deliveryPhase = 'deliver'
      const result = await api<{ groups: WrittenGroup[] }>('/vinyl-library/write-selected', payload)
      if (activeContext.current !== context) return true
      if (!result.groups?.length) throw Error('写入未返回任何图组，请核对游戏存档')
      if (selected.some(isUltraCard)) notify('请按编号从小到大，在相同位置与缩放下依次叠放。')
      const added = result.groups.filter(group => group.status === 'written').length
      const failed = result.groups.filter(group => group.status === 'failed').length
      const existingGroups = result.groups.filter(group => group.status === 'existing')
      const existing = existingGroups.length
      const summaryText = [added ? `已写入游戏 ${added} 组` : '', existing ? `${existing} 组已存在（未重复写入）` : '', failed ? `${failed} 组未写入` : ''].filter(Boolean).join('，')
      notify(summaryText || '写入完成')
      const writeTargets = [...new Set(
        selected.map(cardTargetSurface)
          .filter((s): s is string => Boolean(s))
          .map((s) => targetSectionLabels[s] ?? s),
      )]
      const latestTarget = targets.accounts.find(row => row.account === selectedAccount)
      setLastWrite({
        context, groups: result.groups,
        time: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
        summary: (latestTarget?.label || latestTarget?.profile || target?.label || target?.profile || '') + '　' + (summaryText || '写入完成'),
        detail: result.groups.map(g => `${g.name} (${g.layers} 层)`).slice(0, 4).join('、'),
        tone: failed > 0 || (existing > 0 && added === 0) ? 'warn' : 'ok',
        merged: merge,
        hasSplit: selected.some(card => Boolean(card.meta?.splitId)),
        hasAppearance: Boolean(project?.vehicle?.appearance),
        targets: writeTargets,
      })
      if (existingGroups.length > 0) {
        setDuplicateWriteAlert(existingGroups)
      }
      return true
    } catch (e) {
      if (activeContext.current === context) {
        setDeliveryOutcome({
          context,
          kind: 'write',
          status: 'error',
          stage: deliveryPhase,
          detail: shortDeliveryError(msg(e)),
        })
      }
      throw e
    }
  })
  const openHistory = (row: Data, action: 'folder' | 'download') =>
    void run('history', async () => {
      if (!project) return false
      // The detail endpoint verifies original hashes and registers this exact directory with the host.
      const h = await api(projectUrl(project) + '/exports/' + row.id)
      if (activeContext.current !== context) return false
      if (action === 'folder') {
        await openExportFolder(h.folder)
        return false
      }
      const bundle = await readExportBundle(h.folder)
      if (activeContext.current !== context) return false
      const saved = await saveFile(
        'Formloom-r' + h.project_revision + '-' + row.id.slice(0, 8) + '.zip',
        bundle,
      )
      if (activeContext.current !== context) return false
      if (saved) {
        setRecent(saved)
        setSurfaceNote(h.vehicle_surface?.note || (h.appearance ? '请按包内各车面的摆位说明在游戏中核对。' : ''))
        notify('历史导出包已下载')
      }
      return false
    })
  const liverySeqRef = useRef(0)
  const liveryConfirmedSeqRef = useRef(0)
  const refreshLiveryTrack = useCallback(async (silent = false) => {
    const seq = ++liverySeqRef.current
    if (silent) {
      setLiveryRefreshing(true)
    } else {
      setLiveryLoading(true)
      setLiveryLoadError('')
    }
    try {
      const [accRes, healthRes, docsRes] = await Promise.all([
        fetchLiveryAccounts().then(
          (val) => ({ ok: true as const, val }),
          (err) => ({ ok: false as const, err }),
        ),
        fetchLiveryVaultHealth().then(
          (val) => ({ ok: true as const, val }),
          () => ({ ok: false as const }),
        ),
        listLiveryDocuments().catch(() => ({ documents: [] as LiveryDocument[] })),
      ])
      if (seq !== liverySeqRef.current) return
      if (!accRes.ok) {
        setLiveryLoadError(accRes.err instanceof Error ? accRes.err.message : '读取游戏存档账号失败，请重试')
        setLiveryAccounts([])
        setLiveryVaultOk(false)
        setLiveryMode('draft')
      } else {
        const accs = accRes.val.accounts || []
        setLiveryLoadError(accs.length ? '' : accRes.val.message || '')
        setLiveryAccounts(accs)
        setLiveryAccount((prev) => prev || accRes.val.active || (accs.length === 1 ? accs[0].key : ''))
        const vaultReady = healthRes.ok ? Boolean(healthRes.val.vault_available) : false
        setLiveryVaultOk(vaultReady)
        if (!vaultReady) setLiveryMode('draft')
        liveryConfirmedSeqRef.current = seq
      }
      setLiveryDrafts(docsRes.documents || [])
    } finally {
      if (seq === liverySeqRef.current) {
        setLiveryLoading(false)
        setLiveryRefreshing(false)
        setLiveryChecked(true)
      }
    }
  }, [])
  useEffect(() => {
    if (page !== '05' || importTrack !== 'livery') return
    void refreshLiveryTrack(false)
    const onRefresh = () => {
      void refreshLiveryTrack(true)
    }
    window.addEventListener(LIVERY_LIBRARY_REFRESH_EVENT, onRefresh)
    return () => {
      liverySeqRef.current += 1
      window.removeEventListener(LIVERY_LIBRARY_REFRESH_EVENT, onRefresh)
    }
  }, [page, importTrack, refreshLiveryTrack])

  const handleImportLiveryFiles = async (files: FileList | null) => {
    if (!files?.length || liveryImportingRef.current) return
    // Block import while accounts/vault health are still refreshing or failed (P1-13).
    if (liveryBusyCheckingRef.current || liveryConfirmedSeqRef.current !== liverySeqRef.current) {
      notify('正在同步游戏存档账号与本地库状态，请稍候再导入')
      return
    }
    if (liveryLoadError) {
      notify('存档账号状态读取失败，请先刷新后再导入')
      return
    }
    const batchSeq = liveryConfirmedSeqRef.current
    const acc = liveryAccountRef.current
    const modeSnap: 'draft' | 'archive' = liveryMode === 'archive' && liveryVaultOk ? 'archive' : 'draft'
    if (!acc) {
      notify(liveryAccounts.length ? '请先在右侧选择目标游戏账号' : '未检测到可用的 FH6 游戏存档账号')
      return
    }
    const MAX_LIVERY_BYTES = 32 * 1024 * 1024
    const list = Array.from(files)
    const ultra = ultraActive
    liveryImportingRef.current = true
    setLiveryImporting(true)
    setLiveryOutcome(null)
    let openedDocId = ''
    let draftCount = 0
    let archivedCount = 0
    const failedErrors: string[] = []
    try {
      const zipFiles = list.filter((f) => f.name.toLowerCase().endsWith('.zip'))
      const rawLivery = list.find((f) => f.name === 'C_livery' || f.name.toLowerCase().endsWith('c_livery'))
      const rawHeader = list.find((f) => f.name === 'header' || f.name.toLowerCase().endsWith('.header'))
      const hasRawPair = Boolean(rawLivery && rawHeader)

      if (!hasRawPair && zipFiles.length === 0) {
        notify('请拖入整车涂装包（.zip），或同时拖入 C_livery 与 header 两个原件文件')
        return
      }
      if (rawLivery && rawHeader) {
        if (rawLivery.size > MAX_LIVERY_BYTES || rawHeader.size > MAX_LIVERY_BYTES) {
          failedErrors.push('原件文件超过 32 MB 上限')
        } else {
          try {
            const [clBuf, hdBuf] = await Promise.all([rawLivery.arrayBuffer(), rawHeader.arrayBuffer()])
            // Re-verify account & refresh batch after async file read (P1-13).
            if (liverySeqRef.current !== batchSeq || (liveryAccountRef.current && liveryAccountRef.current !== acc)) {
              failedErrors.push('导入前目标账号已刷新变更，已中止本次导入，请确认账号后重试')
            } else {
              const res = await importLiveryPack(acc, {
                c_livery_base64: fileToBase64(new Uint8Array(clBuf)),
                header_base64: fileToBase64(new Uint8Array(hdBuf)),
                mode: modeSnap,
                allow_ultra_layers: ultra,
              })
              if (modeSnap === 'draft' && (res?.id || res?.document?.id)) {
                openedDocId = res.id || res.document.id
                draftCount += 1
              } else {
                archivedCount += 1
              }
            }
          } catch (err) {
            failedErrors.push(err instanceof Error ? err.message : '导入原件失败')
          }
        }
      }
      if (zipFiles.length > 0) {
        for (const zf of zipFiles) {
          if (zf.size > MAX_LIVERY_BYTES) {
            failedErrors.push(`${zf.name}：超过 32 MB 上限`)
            continue
          }
          try {
            const buf = new Uint8Array(await zf.arrayBuffer())
            if (liverySeqRef.current !== batchSeq || (liveryAccountRef.current && liveryAccountRef.current !== acc)) {
              failedErrors.push(`${zf.name}：目标账号已刷新变更，已中止导入，请确认账号后重试`)
              break
            }
            const res = await importLiveryPack(acc, {
              zip_base64: fileToBase64(buf),
              mode: modeSnap,
              allow_ultra_layers: ultra,
            })
            if (modeSnap === 'draft' && (res?.id || res?.document?.id)) {
              openedDocId = res.id || res.document.id
              draftCount += 1
            } else {
              archivedCount += 1
            }
          } catch (err) {
            failedErrors.push(`${zf.name}：${err instanceof Error ? err.message : '导入失败'}`)
          }
        }
      }
    } catch (err) {
      failedErrors.push(err instanceof Error ? err.message : '导入整车涂装包失败')
    } finally {
      const okCount = draftCount + archivedCount
      try {
        if (okCount > 0 || openedDocId) {
          dispatchLiveryLibraryRefresh()
          const stillOnLiveryTrack =
            liveTrackRef.current.page === '05' && liveTrackRef.current.importTrack === 'livery'
          if (failedErrors.length > 0) {
            const docsRes = await listLiveryDocuments().catch(() => ({ documents: [] as LiveryDocument[] }))
            setLiveryDrafts(docsRes.documents || [])
            setLiveryOutcome({ status: 'error', detail: `成功 ${okCount} 份，${failedErrors.length} 份失败`, mode: liveryMode })
            notify(`已成功导入 ${okCount} 份，另有 ${failedErrors.length} 份失败：${failedErrors[0]}`)
          } else if (openedDocId) {
            setLiveryOutcome({ status: 'done', detail: `已生成 3D 整车草稿（${draftCount} 份）`, mode: 'draft' })
            if (stillOnLiveryTrack && pageAvailable('livery3d', settings)) {
              notify('整车涂装已导入为 3D 草稿，正在打开涂装编辑器…')
              dispatchLivery3DTransfer({ kind: 'open_document', documentId: openedDocId })
              go('livery3d')
            } else {
              notify(
                pageAvailable('livery3d', settings)
                  ? '整车涂装已导入为本地 3D 草稿，可在涂装编辑器中打开'
                  : '整车涂装已导入为本地 3D 草稿（当前工作区未开启涂装编辑器）',
              )
              const docsRes = await listLiveryDocuments().catch(() => ({ documents: [] as LiveryDocument[] }))
              setLiveryDrafts(docsRes.documents || [])
            }
          } else if (archivedCount > 0) {
            setLiveryOutcome({ status: 'done', detail: `已存入本地备份库（${archivedCount} 份）`, mode: 'archive' })
            notify(`已将 ${archivedCount} 份整车涂装包存入本地备份库`)
            const docsRes = await listLiveryDocuments().catch(() => ({ documents: [] as LiveryDocument[] }))
            setLiveryDrafts(docsRes.documents || [])
          }
        } else if (failedErrors.length > 0) {
          setLiveryOutcome({ status: 'error', detail: failedErrors[0], mode: liveryMode })
          notify(failedErrors[0])
        }
      } finally {
        liveryImportingRef.current = false
        setLiveryImporting(false)
      }
    }
  }

  function toggle(card: Card) {
    if (busy || importingFile || card.blocked) return
    setExcluded((v) => {
      const copy = new Set(v)
      if (copy.has(card.id)) copy.delete(card.id)
      else copy.add(card.id)
      return copy
    })
  }
  const selectedSignature = selected.map((c) => c.id).join(',')
  useEffect(() => {
    setDeliveryOutcome((prev) => (prev?.status === 'error' ? null : prev))
  }, [selectedSignature, merge, name, cardNames, options?.close_game, approvedPair])

  const exportSteps = useMemo<StepNode[]>(() => {
    const activeOutcome = deliveryOutcome?.context === context ? deliveryOutcome : null
    const inFlight = busyAction === 'write' || busyAction === 'export'

    let selectStatus: StepStatus = 'active'
    let selectDetail = cards.length > 0 ? '请勾选待导入项' : '暂无可导入成品'
    if (loading && cards.length === 0) {
      selectStatus = 'active'
      selectDetail = '正在预检工程…'
    } else if (preflightError && cards.length === 0) {
      selectStatus = 'error'
      selectDetail = '工程预检失败'
    } else if (selected.length > 0) {
      selectStatus = 'done'
      selectDetail = `已选 ${selected.length} 项 · ${layers} 层`
    }

    let checkStatus: StepStatus = 'pending'
    let checkDetail = '等待选取成品'
    if (selected.length > 0) {
      if (tooMany) {
        checkStatus = 'error'
        checkDetail = `超限 ${layers}/${effectiveSafeLimit} 层`
      } else if (mergeTooFew) {
        checkStatus = 'error'
        checkDetail = '合并单组至少 3 层'
      } else if (ultraConflictReason) {
        checkStatus = 'error'
        checkDetail = '超限立绘需单独导出'
      } else if (gameNameProblem || !nameOK) {
        checkStatus = 'error'
        checkDetail = duplicateGameNames.size > 0 ? '图组名称存在重复' : '名称须为 1–11 字符'
      } else if (options?.game_running || options?.close_game) {
        checkStatus = 'error'
        checkDetail = '请先退出游戏再直写'
      } else if (surfaceOverLimitWarnings.length > 0) {
        checkStatus = 'error'
        checkDetail = `${surfaceOverLimitWarnings[0].label}超单面层数上限`
      } else if (pair && approvedPair !== pair) {
        checkStatus = 'active'
        checkDetail = '请核对目标写入账号'
      } else if (checkingAccounts) {
        checkStatus = 'active'
        checkDetail = '正在检测游戏存档…'
      } else {
        checkStatus = 'done'
        const targetLabel = target?.label || target?.profile
        checkDetail = targetLabel ? `就绪 · ${targetLabel}` : '校验通过 · 可导出文件'
      }
    }

    const writtenGroups = receipt?.groups ?? []
    const addedCount = writtenGroups.filter((g) => g.status === 'written').length
    const existingCount = writtenGroups.filter((g) => g.status === 'existing').length
    const failedCount = writtenGroups.filter((g) => g.status === 'failed').length

    let packStatus: StepStatus = 'pending'
    let packDetail = checkStatus === 'done' ? '待触发写入或导出' : '等待体检通过'
    let deliverStatus: StepStatus = 'pending'
    let deliverDetail = '直写存档或导出文件'

    if (inFlight) {
      packStatus = 'active'
      packDetail = busyAction === 'write' ? '正在编码并写入存档…' : '正在编码导出文件…'
      deliverStatus = 'pending'
      deliverDetail = busyAction === 'write' ? '等待写入回执' : '等待落盘保存'
    } else if (activeOutcome?.status === 'error') {
      if (activeOutcome.stage === 'deliver') {
        packStatus = 'done'
        packDetail = '图组包编码完成'
        deliverStatus = 'error'
        deliverDetail = activeOutcome.detail
      } else {
        packStatus = 'error'
        packDetail = activeOutcome.detail
        deliverStatus = 'error'
        deliverDetail = '未完成交付'
      }
    } else if (writtenGroups.length > 0) {
      packStatus = 'done'
      packDetail = '图组包编码完成'
      const targetLabel = target?.label || target?.profile
      if (failedCount > 0) {
        deliverStatus = 'error'
        deliverDetail =
          addedCount > 0
            ? `写入 ${addedCount} 组 · ${failedCount} 组失败`
            : `${failedCount} 组写入失败`
      } else {
        deliverStatus = 'done'
        deliverDetail =
          addedCount > 0
            ? `已写入${targetLabel ? ' ' + targetLabel : '游戏'} · ${addedCount} 组`
            : `游戏内已有 ${existingCount} 组`
      }
    } else if (activeOutcome?.status === 'done') {
      packStatus = 'done'
      packDetail = '文件编码完成'
      deliverStatus = 'done'
      deliverDetail = activeOutcome.detail
    } else if (recent) {
      packStatus = 'done'
      packDetail = '文件编码完成'
      deliverStatus = 'done'
      deliverDetail = `已落盘 · ${shortPathName(recent)}`
    }

    return [
      { id: 'select', label: '选取成品', detail: selectDetail, status: selectStatus },
      { id: 'check', label: '命名与体检', detail: checkDetail, status: checkStatus },
      { id: 'pack', label: '编码打包', detail: packDetail, status: packStatus },
      { id: 'deliver', label: '完成交付', detail: deliverDetail, status: deliverStatus },
    ]
  }, [
    deliveryOutcome,
    context,
    busyAction,
    cards.length,
    loading,
    preflightError,
    selected.length,
    layers,
    tooMany,
    effectiveSafeLimit,
    mergeTooFew,
    ultraConflictReason,
    gameNameProblem,
    nameOK,
    duplicateGameNames.size,
    options?.game_running,
    options?.close_game,
    surfaceOverLimitWarnings,
    pair,
    approvedPair,
    checkingAccounts,
    target?.label,
    target?.profile,
    receipt,
    recent,
  ])

  const canLivery3D = pageAvailable('livery3d', settings)
  const canLiveries = pageAvailable('liveries', settings)
  const canArtwork = pageAvailable('02', settings)

  const liverySteps = useMemo<StepNode[]>(() => {
    const activeAcc = liveryAccount
    const accLabel = liveryAccounts.find((a) => a.key === activeAcc)?.label || activeAcc
    const isDraftMode = liveryMode === 'draft'
    const hasDrafts = liveryDrafts.length > 0

    let selectStatus: StepStatus = 'active'
    let selectDetail = '等待拖入或选择'
    let parseStatus: StepStatus = 'pending'
    let parseDetail = activeAcc ? `目标账号 · ${accLabel}` : '等待检测 FH6 存档账号'
    let stageStatus: StepStatus = 'pending'
    let stageDetail = isDraftMode
      ? (hasDrafts ? `已有 ${liveryDrafts.length} 份 3D 草稿` : '待导入生成')
      : '待校验入库'
    let publishStatus: StepStatus = 'pending'
    let publishDetail = isDraftMode ? '编辑器预览后发布' : '涂装库随时恢复'

    if (liveryImporting) {
      selectStatus = 'done'
      selectDetail = '已接收整车涂装包'
      parseStatus = 'active'
      parseDetail = '正在解析车漆与 11 面图层…'
      stageStatus = 'pending'
      stageDetail = isDraftMode ? '等待生成 3D 草稿' : '等待写入备份库'
    } else if (liveryOutcome?.status === 'error') {
      selectStatus = 'done'
      selectDetail = '已选择整车包'
      parseStatus = 'error'
      parseDetail = liveryOutcome.detail
    } else if (liveryOutcome?.status === 'done') {
      selectStatus = 'done'
      selectDetail = '整车包已导入'
      parseStatus = 'done'
      parseDetail = '车漆与全车图层校验通过'
      stageStatus = 'done'
      stageDetail = liveryOutcome.detail
      publishStatus = 'active'
      publishDetail = liveryOutcome.mode === 'draft'
        ? '可点下方草稿去涂装编辑器发布'
        : '前往「涂装库 → 本地备份库」恢复'
    } else if (liveryLoading || liveryRefreshing || !liveryChecked) {
      selectDetail = '正在同步本地草稿与账号…'
      parseDetail = '正在检测游戏存档账号…'
    } else if (liveryLoadError) {
      parseStatus = 'error'
      parseDetail = '存档账号查询失败，请刷新重试'
    } else if (!activeAcc && liveryAccounts.length === 0) {
      parseStatus = 'error'
      parseDetail = '未检测到 FH6 本地存档账号'
    } else if (hasDrafts && isDraftMode) {
      selectStatus = 'done'
      selectDetail = '可继续拖入新包或复用草稿'
      parseStatus = 'done'
      parseDetail = activeAcc ? `已就绪 · ${accLabel}` : '整车解析就绪'
      stageStatus = 'active'
      stageDetail = `已有 ${liveryDrafts.length} 份本地 3D 草稿`
    }

    return [
      { id: 'livery-select', label: '选择整车包', detail: selectDetail, status: selectStatus },
      { id: 'livery-parse', label: '解析与校验', detail: parseDetail, status: parseStatus },
      { id: 'livery-stage', label: isDraftMode ? '生成 3D 草稿' : '存入备份库', detail: stageDetail, status: stageStatus },
      { id: 'livery-publish', label: '发布写入游戏', detail: publishDetail, status: publishStatus },
    ]
  }, [
    liveryAccount,
    liveryAccounts,
    liveryMode,
    liveryDrafts.length,
    liveryImporting,
    liveryOutcome,
    liveryLoading,
    liveryRefreshing,
    liveryChecked,
    liveryLoadError,
  ])
  return (
    <div className="m05-grid">
      {importTrack === 'livery' ? (
        <>
          <section
            key="livery-stage"
            className={'panel export-stage fl-file-drop fl-tab-swap' + (liveryDropOver ? ' fl-file-over' : '')}
            data-drop-label="拖放整车涂装包（.zip 或 C_livery + header）"
            onDragOver={(e) => {
              if (liveryImporting || liveryImportingRef.current || liveryBusyCheckingRef.current || Boolean(liveryLoadError)) return
              if (e.dataTransfer.types.includes('Files')) {
                e.preventDefault()
                e.dataTransfer.dropEffect = 'copy'
                setLiveryDropOver(true)
              }
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node)) setLiveryDropOver(false)
            }}
            onDrop={(e) => {
              if (!e.dataTransfer.types.includes('Files')) return
              e.preventDefault()
              setLiveryDropOver(false)
              if (liveryImporting || liveryImportingRef.current || liveryBusyCheckingRef.current || Boolean(liveryLoadError)) return
              void handleImportLiveryFiles(e.dataTransfer.files)
            }}
          >
            <input
              ref={liveryFileInputRef}
              type="file"
              multiple
              style={{ display: 'none' }}
              onChange={(e) => {
                void handleImportLiveryFiles(e.target.files)
                e.target.value = ''
              }}
            />
            <div className="section-head">
              <div className="fl-inline" style={{ gap: 10 }}>
                <Seg<'vinyl' | 'livery'>
                  label="导入轨道切换"
                  value={importTrack}
                  onChange={setImportTrack}
                  options={[
                    { value: 'vinyl', label: '贴图组导入' },
                    { value: 'livery', label: '整车涂装导入' },
                  ]}
                />
              </div>
              <button
                type="button"
                className="btn-secondary btn-compact"
                disabled={liveryImporting || liveryLoading || liveryRefreshing || !liveryChecked || Boolean(liveryLoadError)}
                onClick={() => liveryFileInputRef.current?.click()}
              >
                {liveryImporting ? '正在解析…' : '选择文件'}
              </button>
            </div>
            <StepTrack steps={liverySteps} className="fl-exp-step-track" />

            <div
              className={'fl-exp-livery-drop' + (liveryDropOver ? ' is-over' : '')}
              role="button"
              tabIndex={liveryImporting || liveryLoading || liveryRefreshing || !liveryChecked || Boolean(liveryLoadError) ? -1 : 0}
              aria-disabled={liveryImporting || liveryLoading || liveryRefreshing || !liveryChecked || Boolean(liveryLoadError) || undefined}
              onClick={() => {
                if (liveryImporting || liveryImportingRef.current || liveryBusyCheckingRef.current || Boolean(liveryLoadError)) return
                liveryFileInputRef.current?.click()
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  if (liveryImporting || liveryImportingRef.current || liveryBusyCheckingRef.current || Boolean(liveryLoadError)) return
                  liveryFileInputRef.current?.click()
                }
              }}
            >
              <strong>拖入 .zip 或 C_livery + header，或点击选择</strong>
              <span>
                {liveryMode === 'draft'
                  ? '导入后生成 3D 草稿，可预览全车后再发布到游戏。'
                  : '导入后存入本地备份库，随时可在涂装库恢复回游戏。'}
              </span>
              {ultraActive && (
                <span className="badge ok">已开启超限模式 · 支持单面最高 30,000 层整车包</span>
              )}
            </div>

            <div className="divider" />
            <div className="section-head">
              <span className="section-title">本地 3D 整车草稿</span>
              <div className="fl-inline">
                <button
                  type="button"
                  className={'sys-icon-btn fl-exp-refresh-btn' + (liveryLoading || liveryRefreshing ? ' is-spinning' : '')}
                  disabled={liveryLoading || liveryRefreshing || liveryImporting}
                  aria-label="刷新本地 3D 整车涂装草稿"
                  data-tooltip="刷新涂装草稿与账号"
                  onClick={() => void refreshLiveryTrack(true)}
                >
                  <Icon name="refresh" size={14} />
                </button>
                {canLiveries && (
                  <button type="button" className="btn-secondary btn-compact" onClick={() => go('liveries')}>
                    打开涂装库 →
                  </button>
                )}
              </div>
            </div>
            {liveryLoading || !liveryChecked ? (
              <div className="fl-exp-empty" style={{ minHeight: 140 }}>
                <LoadingIndicator label="正在读取本地 3D 整车草稿…" size={16} />
              </div>
            ) : liveryDrafts.length === 0 ? (
              <div className="fl-exp-empty" style={{ minHeight: 140 }}>
                <span>暂无本地 3D 涂装草稿</span>
                <span className="section-meta">可拖入整车包生成草稿，或前往「涂装库」打开你游戏内的原创涂装。</span>
              </div>
            ) : (
              <div className="fl-exp-livery-grid">
                {liveryDrafts.slice(0, 12).map((doc) => {
                  const docTitle = doc.name || '未命名整车涂装'
                  const docMeta = `${doc.vehicle?.display_name || '整车涂装'} · ${doc.total_layers ?? 0} 层`
                  return (
                    <div
                      key={doc.id}
                      className={'fl-exp-livery-card' + (canLivery3D ? '' : ' is-disabled')}
                      role={canLivery3D ? 'button' : undefined}
                      tabIndex={canLivery3D ? 0 : undefined}
                      aria-disabled={!canLivery3D || undefined}
                      data-tooltip={!canLivery3D ? '当前工作区未开启「涂装编辑器」，请在「设置」中开启' : undefined}
                      onClick={canLivery3D ? () => {
                        if (!pageAvailable('livery3d', settings)) return
                        dispatchLivery3DTransfer({ kind: 'open_document', documentId: doc.id })
                        go('livery3d')
                      } : undefined}
                      onKeyDown={canLivery3D ? (e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault()
                          if (!pageAvailable('livery3d', settings)) return
                          dispatchLivery3DTransfer({ kind: 'open_document', documentId: doc.id })
                          go('livery3d')
                        }
                      } : undefined}
                    >
                      <strong data-tooltip={docTitle}>{docTitle}</strong>
                      <span className="section-meta fl-exp-livery-meta" data-tooltip={docMeta}>
                        {docMeta}
                      </span>
                      <span className="fl-exp-livery-cta">
                        {canLivery3D ? '编辑并发布 →' : '请先在设置开启涂装编辑器'}
                      </span>
                    </div>
                  )
                })}
              </div>
            )}
          </section>

          <aside key="livery-inspector" className="panel inspector">
            <div className="fl-exp-settings">
              <div className="section-head">
                <span className="section-title">整车导入设置</span>
              </div>
              <div className="ctrl-card">
                <div className="ctrl-head">
                  <span className="ctrl-label">目标游戏账号</span>
                  <button
                    type="button"
                    className={'sys-icon-btn fl-exp-refresh-btn' + (liveryLoading || liveryRefreshing ? ' is-spinning' : '')}
                    disabled={liveryLoading || liveryRefreshing || liveryImporting}
                    aria-label="重新检测游戏账号"
                    data-tooltip="重新检测游戏账号"
                    onClick={() => void refreshLiveryTrack(true)}
                  >
                    <Icon name="refresh" size={14} />
                  </button>
                </div>
                {liveryLoading || !liveryChecked ? (
                  <LoadingIndicator label="检测游戏账号中…" size={15} inline />
                ) : liveryAccounts.length > 0 ? (
                  <>
                    <SelectMenu
                      aria-label="选择整车导入账号"
                      disabled={liveryImporting}
                      value={liveryAccount}
                      onValueChange={setLiveryAccount}
                    >
                      {!liveryAccount && (
                        <Choice value="" disabled>
                          {liverySelection ? '上次账号不可用，请选择' : '请选择目标游戏账号'}
                        </Choice>
                      )}
                      {liveryAccounts.map((a) => {
                        const accLabel = a.gamertag || a.label
                        return (
                          <Choice key={a.key} value={a.key} title={accLabel}>
                            {accLabel}
                          </Choice>
                        )
                      })}
                    </SelectMenu>
                    {!liveryAccount && (
                      <span className="section-meta fl-exp-livery-warn">
                        {liverySelection ? '上次账号不可用，请核对后重新选择目标存档。' : '检测到多个游戏存档，请先选择目标账号后再导入。'}
                      </span>
                    )}
                  </>
                ) : (
                  <span className="section-meta">{liveryLoadError || '未检测到 FH6 存档账号'}</span>
                )}
              </div>
              <div className="ctrl-card">
                <span className="ctrl-label">导入去向</span>
                <Seg<'draft' | 'archive'>
                  className="full"
                  label="整车导入去向"
                  value={liveryMode}
                  onChange={setLiveryMode}
                  options={[
                    { value: 'draft', label: '3D 涂装草稿' },
                    { value: 'archive', label: '涂装库归档', disabled: !liveryVaultOk },
                  ]}
                />
                {!liveryVaultOk && (
                  <span className="section-meta fl-exp-livery-warn">
                    本地备份库暂不可用，已自动切换为导入 3D 草稿。
                  </span>
                )}
                <span className="section-meta">
                  {liveryMode === 'draft'
                    ? '推荐：先进入 3D 涂装编辑器核对实车外观与 11 面贴图，确认无误后再点「发布到游戏涂装」。'
                    : '直接存入本地备份库（不占用游戏槽位），需要上车时在涂装库点「恢复回游戏」。'}
                </span>
              </div>
              {(canLivery3D || canLiveries) && (
                <div className="ctrl-card">
                  <span className="ctrl-label">快速跳转</span>
                  <div style={{ display: 'grid', gap: 6 }}>
                    {canLivery3D && (
                      <button type="button" className="btn-primary" onClick={() => go('livery3d')}>
                        进入 3D 涂装编辑器
                      </button>
                    )}
                    {canLiveries && (
                      <button type="button" className="btn-secondary" onClick={() => go('liveries')}>
                        管理游戏内涂装库
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          </aside>
        </>
      ) : (
      <>
      <section
        key="vinyl-stage"
        className={'panel export-stage fl-file-drop fl-tab-swap' + (dragOver ? ' fl-file-over' : '')}
        data-drop-label="拖放贴图包（.zip / .json / 原版游戏贴图文件）准备写入游戏"
        onDragOver={(e) => {
          if (working.current || importingRef.current || busy || importingFile) return
          if (e.dataTransfer.types.includes('Files')) {
            e.preventDefault()
            e.dataTransfer.dropEffect = 'copy'
            setDragOver(true)
          }
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragOver(false)
        }}
        onDrop={(e) => {
          if (!e.dataTransfer.types.includes('Files')) return
          e.preventDefault()
          setDragOver(false)
          if (working.current || importingRef.current || busy || importingFile) return
          void handleDroppedFiles(e.dataTransfer.files)
        }}
      >
        <div className="section-head">
          <div className="fl-inline" style={{ gap: 10 }}>
            <Seg<'vinyl' | 'livery'>
              label="导入轨道切换"
              value={importTrack}
              onChange={setImportTrack}
              options={[
                { value: 'vinyl', label: '贴图组导入' },
                { value: 'livery', label: '整车涂装导入' },
              ]}
            />
            <span className="section-title">即将导入内容预览</span>
          </div>
          <div className="fl-inline">
            <button
              type="button"
              className="btn-secondary btn-compact"
              disabled={busy || importingFile}
              data-tooltip="选择或直接拖入 .zip / .json / .vinyl / 原版游戏贴图文件"
              onClick={() => void pickExternalPackage()}
            >
              {importingFile ? '正在解析…' : '添加本地贴图包'}
            </button>
            <span className={'badge ' + (tooMany ? 'fl-ed-danger' : 'ok')}>
              已选 {selected.length} 项，<CountUp value={layers} /> 层
            </span>
          </div>
        </div>
        <StepTrack steps={exportSteps} className="fl-exp-step-track" />
        {writeReceipt && (
          <div className={'fl-persistent-receipt ' + (writeReceipt.tone === 'ok' ? 'is-ok' : 'is-warn')} role="status">
            <span className="fl-receipt-dot" aria-hidden="true">{writeReceipt.tone === 'ok' ? '✓' : '!'}</span>
            <div className="fl-receipt-body">
              <strong>{writeReceipt.summary}</strong>
              <span className="section-meta">{writeReceipt.time}{writeReceipt.detail ? '，' + writeReceipt.detail : ''}</span>
              {writeReceipt.tone === 'ok' && project?.vehicle?.ordinal && (
                <span className="section-meta">
                  {writeReceipt.merged
                    ? '已合并为单组（未套用原厂分面坐标），请在游戏内按对应车面手动调整位置与比例。'
                    : writeReceipt.hasSplit || writeReceipt.hasAppearance
                      ? `已按目标部位写入${writeReceipt.targets?.length ? `（${writeReceipt.targets.join('、')}）` : ''}；车壳裁切包为离线图集坐标，请在游戏内对应车面加载后按车身轮廓微调位置与缩放。`
                      : `请在游戏内对应车面${writeReceipt.targets?.length ? `（${writeReceipt.targets.join('、')}）` : ''}加载图组，按需微调位置、缩放或解组重设锚点。`}
                </span>
              )}
            </div>
            <button type="button" className="btn-secondary fl-receipt-close" onClick={() => setLastWrite(prev => prev && { ...prev, dismissed: true })}>我知道了</button>
          </div>
        )}
        <div className="export-cards">
          {cards.map((card) => {
            const cardUltra = isUltraCard(card)
            const ultraLayers = card.faceExport
              ? Number(card.meta?.editableGroupLayers ?? card.layers)
              : card.layers
            const canAdopt = Boolean(card.faceExport && card.side && pre?.faces[card.side]?.adoptable_job)
            return (
              <div
                className={
                  'exp-card' +
                  (card.meta?.splitId ? ' is-vehicle-crop' : '') +
                  (!card.blocked ? ' rb-spotlight-card' : '') +
                  (!excluded.has(card.id) && !card.blocked ? ' checked' : '')
                }
                key={card.id}
                onPointerMove={card.blocked ? undefined : onSpotlightMove}
              >
                <Thumbnail card={card} active={page === '05' && !card.blocked} />
                <div className="fl-exp-foot">
                  <div className="fl-exp-label" data-tooltip={card.label}>
                    <strong>{card.label}</strong>
                    <span className="dot-num section-meta">
                      {card.blocked || card.layers + ' 层' + (cardUltra ? ' · ' + Math.ceil(ultraLayers / 3000) + ' 组对齐切片' : '')}
                    </span>
                  </div>
                  <div className="fl-exp-card-actions">
                    {canLivery3D && (() => {
                      const src = cardToLiverySource(card)
                      if (!src) return null
                      const targetSec = sideToSectionId(cardTargetSurface(card) || card.side)
                      return (
                        <button
                          type="button"
                          className="sys-icon-btn"
                          disabled={busy || importingFile}
                          aria-label={'贴到涂装编辑器：' + card.label}
                          data-tooltip={
                            targetSec
                              ? `贴到 3D 涂装编辑器（自动对准${targetSectionLabels[targetSec] || targetSec}）`
                              : '直接贴到 3D 涂装编辑器'
                          }
                          onClick={() => {
                            if (!pageAvailable('livery3d', settings)) return
                            dispatchLivery3DTransfer({
                              kind: 'insert_vinyl',
                              vinylSource: src,
                              vinylName: resolvedGameNames[card.id] || cardNames[card.id]?.trim() || card.label,
                              targetSection: targetSec,
                            })
                            go('livery3d')
                          }}
                        >
                          <svg aria-hidden="true" viewBox="0 0 20 20" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M3.2 12.2 4.8 7.8A2 2 0 0 1 6.7 6.5h6.6a2 2 0 0 1 1.9 1.3l1.6 4.4" />
                            <rect x="2.6" y="11.6" width="14.8" height="4.2" rx="1.4" />
                            <circle cx="5.8" cy="13.7" r="0.9" fill="currentColor" stroke="none" />
                            <circle cx="14.2" cy="13.7" r="0.9" fill="currentColor" stroke="none" />
                          </svg>
                        </button>
                      )
                    })()}
                    <Switch
                      label={'选择' + card.label}
                      checked={!excluded.has(card.id) && !card.blocked}
                      disabled={!!card.blocked || busy || importingFile}
                      onChange={() => toggle(card)}
                    />
                    {(!card.blocked || !card.faceExport || !!card.source) && <button
                      type="button" className="sys-icon-btn fl-exp-remove-btn" disabled={busy || importingFile}
                      aria-label={'移除' + card.label} data-tooltip="从导入清单移除"
                      onClick={() => setPendingRemoval(card)}>
                      <Icon name="trash" size={14} />
                    </button>}
                  </div>
                </div>
                {canAdopt && (
                  <div className="fl-exp-adopt-bar">
                    <span className="section-meta">有新的立绘成品待确认</span>
                    <button
                      type="button"
                      className="btn-primary btn-compact"
                      disabled={busy || importingFile}
                      onClick={() => adoptFace(card)}
                    >
                      {busyAction === 'adopt' ? '正在采用…' : '立即采用'}
                    </button>
                  </div>
                )}
              </div>
            )
          })}
        </div>
        {page === '05' && pendingRemoval && createPortal(
          <div
            className="fl-hard-alert-backdrop"
            role="alertdialog"
            aria-modal="true"
            aria-label="从导入清单移除"
            onClick={() => { if (!busy && !importingFile) setPendingRemoval(null) }}
          >
            <div ref={removalDialog} className="fl-hard-alert-card" onClick={(event) => event.stopPropagation()}>
              <div className="fl-hard-alert-head">
                <span className="fl-hard-alert-icon" aria-hidden="true">
                  <Icon name="trash" size={16} />
                </span>
                <strong className="fl-hard-alert-title">移除「{pendingRemoval.label}」？</strong>
              </div>
              <p className="fl-hard-alert-body">
                {pendingRemoval.project ? '会从当前工程的导入清单移除此项。' : '会从本次导入清单移除此项。'}
                已另存的 ZIP、游戏槽位和图库归档将保留。
              </p>
              <div className="fl-hard-alert-actions">
                <button type="button" className="btn-secondary" disabled={busy} onClick={() => setPendingRemoval(null)}>取消</button>
                <button
                  type="button"
                  className="btn-primary fl-btn-danger"
                  disabled={busy}
                  onClick={() => confirmRemoval(pendingRemoval)}
                >
                  {busyAction === 'remove' ? '正在移除…' : '移除'}
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
        {!cards.length && (
          <div className="fl-exp-empty">
            {loading ? (
              <LoadingIndicator label="正在预检工程…" size={16} />
            ) : preflightError ? (
              <>
                <span>工程预检失败</span>
                <span className="section-meta">{preflightError}</span>
                <button
                  type="button"
                  className="btn-secondary btn-compact"
                  disabled={loading || busy || importingFile}
                  onClick={() => refresh((x) => x + 1)}
                >
                  重新检查
                </button>
              </>
            ) : (
              <>
                <span>暂无待导入内容</span>
                <span className="section-meta">可直接将外部 .zip / .json / 原版游戏贴图文件拖入此处，或在立绘生图、车标字标生成成品后汇总写入游戏。</span>
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={busy || importingFile}
                  onClick={() => void pickExternalPackage()}
                >
                  {importingFile ? '正在解析…' : '选择本地贴图包'}
                </button>
              </>
            )}
          </div>
        )}
        <div className="divider fl-ed-last" />
        <div className="section-head">
          <span className="section-title fl-help-label">整车 HSV 喷漆参考 <Info text="依次显示色相、饱和度和明度，值为 0–1。" /></span>
        </div>
        <div className="exp-hsv-strip">
          {(recipe?.colors ?? []).map((c: Data) => (
            <div
              key={c.role}
              className="exp-hsv-item"
              data-tooltip={c.use + '，' + c.hex}
            >
              <i className="exp-hsv-dot" style={{ background: c.hex }} />
              <div>
                <strong>{c.label}</strong>
                <span className="dot-num section-meta">
                  {[c.hsv.h, c.hsv.s, c.hsv.v]
                    .map((v) => Number(v).toFixed(2))
                    .join(' / ')}
                </span>
              </div>
            </div>
          ))}
        </div>
        {!recipe?.colors?.length && (
          <div className="fl-ed-actions">
            <span className="section-meta">尚未绑定工程五色卡</span>
            {project && canArtwork && (
              <button type="button" className="btn-secondary" onClick={() => go('02')}>
                去抠图配色
              </button>
            )}
          </div>
        )}
      </section>
      <aside key="vinyl-inspector" className="panel inspector">
        <div className="fl-exp-settings">
        <div className="section-head">
          <span className="section-title">导入与导出设置</span>
        </div>
        <div className="ctrl-card">
          <span className="ctrl-label fl-help-label">图组打包 <Info text="图组包包含可编辑图组和摆位清单。" /></span>
              <div className="toggle-row">
                <span className="ctrl-label">合并为单组导入</span>
                <Switch
                  label="合并为单组导入"
                  checked={merge}
                  disabled={busy || importingFile}
                  onChange={setMerge}
                />
              </div>
              {merge && (() => {
                const ratio = effectiveSafeLimit > 0 ? layers / effectiveSafeLimit : 0
                const pct = Math.min(100, Math.round(ratio * 100))
                const stateCls = tooMany ? ' is-over' : ratio >= 0.85 ? ' is-warn' : ''
                return (
                  <div className="fl-budget-meter-wrap">
                    <div className="fl-budget-meter-head">
                      <span className={'section-meta ' + (tooMany ? 'fl-ed-danger' : ratio >= 0.85 ? 'fl-warn' : '')}>
                        {layers} / {effectiveSafeLimit} 层
                        {tooMany ? `（超出 ${layers - effectiveSafeLimit} 层）` : ratio >= 0.85 ? '（接近上限）' : ''}
                      </span>
                      <span className="section-meta dot-num">{pct}%</span>
                    </div>
                    <div className={'fl-budget-meter' + stateCls} role="progressbar" aria-valuenow={layers} aria-valuemin={0} aria-valuemax={effectiveSafeLimit}>
                      <span className="fl-budget-meter-fill" style={{ width: `${pct}%` }} />
                    </div>
                    {tooMany && (
                      <span className="section-meta fl-ed-danger" role="alert">
                        请取消部分勾选项或关闭合并。
                      </span>
                    )}
                    {mergeTooFew && (
                      <span className="section-meta fl-ed-danger" role="alert">
                        合并为单组导入至少需要 3 层（当前 {layers} 层），请增加勾选项或关闭「合并为单组导入」。
                      </span>
                    )}
                  </div>
                )
              })()}
              {ultraConflictReason && (
                <span className="section-meta fl-ed-danger" role="alert">
                  {ultraConflictReason}
                </span>
              )}
        </div>
        <div className="ctrl-card">
          <div className="fl-exp-name-head">
            <label className="ctrl-label" htmlFor="flExportName">
              {merge || selected.length <= 1 ? '游戏内图组名称' : '游戏内名称前缀'}
            </label>
            {(merge || selected.length <= 1) && (
              <span className={'dot-num section-meta' + (!validName(primaryNameValue.trim()) ? ' fl-ed-danger' : '')}>
                {primaryNameValue.trim().length} / 11
              </span>
            )}
          </div>
          <input
            className="text-input"
            id="flExportName"
            value={primaryNameValue}
            placeholder={merge || selected.length <= 1 ? '输入游戏内显示的图组名称（1–11 字符）' : '输入统一前缀，自动派生各面不重名'}
            onChange={(e) => {
              const val = e.target.value
              setName(val)
              if (singleCard && singleCardHasCustom) {
                setCardNames((prev) => ({ ...prev, [singleCard.id]: val }))
              }
            }}
            aria-invalid={merge || selected.length <= 1 ? !validName(primaryNameValue.trim()) : !nameOK}
          />
          <span className="section-meta">
            {merge || selected.length <= 1
              ? '直写游戏后会在贴图库中显示此名称（同步用作导出文件名）'
              : `已按前缀为 ${selected.length} 项派生游戏内名称，可点击下方单独修改`}
          </span>
          {!merge && selected.some(card => card.meta?.markOnly) && (
            <span className="section-meta">纯车标面有多个图组时自动加序号，共用图组按首个车面命名。</span>
          )}
          {!merge && selected.length >= 2 && (
            <div className="fl-exp-name-list" aria-label="各项写入游戏内名称">
              {selected.map((card) => {
                const autoVal = autoCardNames[card.id] ?? ''
                const hasCustom = Object.prototype.hasOwnProperty.call(cardNames, card.id)
                const rawVal = hasCustom ? cardNames[card.id] : autoVal
                const trimmed = rawVal.trim()
                const itemValid = validName(trimmed)
                const isDup = !!trimmed && duplicateGameNames.has(trimmed.toLowerCase())
                return (
                  <div key={card.id} className="fl-exp-name-row">
                    <span className="fl-exp-name-tag" data-tooltip={card.label}>{card.label}</span>
                    <input
                      className="text-input fl-exp-name-input"
                      aria-label={card.label + ' 游戏内名称'}
                      value={rawVal}
                      maxLength={24}
                      aria-invalid={!itemValid || isDup}
                      onChange={(e) => {
                        const val = e.target.value
                        setCardNames((prev) => ({ ...prev, [card.id]: val }))
                      }}
                    />
                    <span className={'dot-num fl-exp-name-count' + (!itemValid || isDup ? ' fl-ed-danger' : '')}>
                      {trimmed.length}/11
                    </span>
                    {hasCustom && (
                      <button
                        type="button"
                        className="fl-exp-name-reset"
                        aria-label={'恢复 ' + card.label + ' 自动命名'}
                        data-tooltip="恢复按前缀自动命名"
                        onClick={() => setCardNames((prev) => {
                          const next = { ...prev }
                          delete next[card.id]
                          return next
                        })}
                      >
                        <Icon name="undo" size={13} />
                      </button>
                    )}
                  </div>
                )
              })}
            </div>
          )}
          {gameNameProblem && selected.length > 0 && (
            <span className="section-meta fl-ed-danger" role="alert">
              {gameNameProblem}
            </span>
          )}
        </div>
        {!!options?.accounts.length && (
          <div className="ctrl-card">
            <div className="ctrl-head">
              <span className="ctrl-label">写入游戏账号</span>
              <button
                type="button"
                className={'sys-icon-btn fl-exp-refresh-btn' + (checkingAccounts ? ' is-spinning' : '')}
                disabled={busy || importingFile || checkingAccounts}
                aria-label="重新检测游戏账号"
                data-tooltip="重新检测游戏账号"
                onClick={() => void refreshWriteOptions(false)}
              >
                <Icon name="refresh" size={14} />
              </button>
            </div>
            {options.accounts.length === 1 && target
              ? <>
                  <strong className="fl-ed-wrap">{target.label || target.profile}</strong>
                  {formatAccountHint(target) && (
                    <span className="section-meta">{formatAccountHint(target)}</span>
                  )}
                </>
              : <>
                  <SelectMenu aria-label="游戏账号" disabled={busy || importingFile || checkingAccounts}
                    value={targetAccount} onValueChange={chooseAccount}>
                    <Choice value="" disabled>{accountUnavailable ? '上次账号不可用，请选择' : '请选择游戏账号'}</Choice>
                    {options.accounts.map(row => {
                      const hint = formatAccountHint(row)
                      const label = (row.label || row.profile) + (hint ? `（${hint}）` : '')
                      return (
                        <Choice key={row.account} value={row.account} title={label}>
                          {label}
                        </Choice>
                      )
                    })}
                  </SelectMenu>
                  <span className={accountUnavailable ? 'section-meta fl-exp-livery-warn' : 'section-meta'}>
                    {accountUnavailable ? '上次账号不可用，请核对后重新选择目标存档。' : '检测到多个游戏存档，请按图组数与活跃时间核对主账号。'}
                  </span>
                </>}
            {pair && <label className="fl-inline">
              <Check
                aria-label="与车库账号不同，确认写入此账号"
                disabled={busy || importingFile || checkingAccounts}
                checked={approvedPair === pair}
                onChange={(checked) => setApprovedPair(checked ? pair : '')}
              />
              与车库账号不同，确认写入此账号
            </label>}
          </div>
        )}
        {surfaceOverLimitWarnings.length > 0 && (
          <div className="ctrl-card fl-exp-game-alert" role="status">
            {surfaceOverLimitWarnings.map((w) => (
              <span key={w.target} className="fl-warn">
                「{w.label}」当前已勾选 {w.count} 组（含手填与车标共 {w.total} 层，超出单面 {w.limit} 层上限）。可分开写入贴图库备选，但无法全部同时贴在{w.label}，请按需取消部分勾选项。
              </span>
            ))}
          </div>
        )}
        {options?.message && (
          <div className={'ctrl-card' + (options.close_game ? ' fl-exp-game-alert' : '')} role="status">
            <span className={options.close_game ? 'fl-warn' : 'section-meta'}>
              {options.game_running
                ? '检测到《极限竞速：地平线 6》正在运行，写入存档前请先完全退出游戏（退出后会自动变为可写）。'
                : options.message}
            </span>
            <div className="fl-inline">
              {!options.accounts.length && <span className="section-meta">仍可直接导出 JSON / SVG / ZIP 文件</span>}
              {options.close_game || accountCheckFailed
                ? <button type="button" className="btn-secondary btn-compact" disabled={busy || importingFile || checkingAccounts} onClick={() => void refreshWriteOptions(false)}>重新检测</button>
                : <button type="button" className="btn-secondary btn-compact" onClick={() => go('settings')}>打开设置</button>}
            </div>
          </div>
        )}
        {!!written.length && (
          <div className="ctrl-card" role="status">
            <strong className="ctrl-label">
              上次写入{target ? ` · ${target.label || target.profile}` : ''}
            </strong>
            <ul className="fl-exp-history-list">
              {written.map((group, index) => <li key={group.slot + '/' + index}>
                <strong>{group.name}，{group.layers} 层</strong>
                <span className="fl-exp-history-meta">{group.status !== 'failed'
                  ? (group.status === 'written' ? '已写入' : '已在游戏内') + (group.archived ? '并备份' : '，图库不可用，未备份')
                  : `${group.error}${group.archived ? '，已备份' : ''}`}</span>
              </li>)}
            </ul>
            {written.some(g => g.status !== 'failed') && (
              <span className="section-meta fl-exp-guide-hint">
                启动或重启《极限竞速：地平线 6》→ 涂装与贴花 → 我的图层组，按上方名称即可找到。
              </span>
            )}
          </div>
        )}
        <div className="ctrl-card">
          <span className="ctrl-label">导出归档</span>
          {recent && (
            <div className="section-meta fl-exp-recent-path" data-tooltip={recent}>
              {recent}
            </div>
          )}
          {recent && surfaceNote && <p className="section-meta" role="status">{surfaceNote}</p>}
          {history.length > 0 && (
            <ul className="fl-exp-history-list" aria-label="最近导出记录">
              {history.slice(0, 5).map((row) => {
                const date = manifestTime(row)
                return (
                  <li key={row.id}>
                    <strong>{historyLabel(row)}</strong>
                    <span className="fl-exp-history-meta">
                      {row.manifest_present ? '已归档' : '清单缺失'}，{row.kind === 'face' ? '单面' : '工程'}
                      {date && <><span aria-hidden="true">，</span><time dateTime={date.toISOString()}>{historyClock.format(date)}</time></>}
                    </span>
                    <div className="fl-exp-history-actions">
                      <button type="button" disabled={busy || importingFile || !row.manifest_present} onClick={() => openHistory(row, 'folder')}>打开目录</button>
                      <button type="button" disabled={busy || importingFile || !row.manifest_present} onClick={() => openHistory(row, 'download')}>下载</button>
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
          {!recent && !history.length && (
            <span className="section-meta">暂无导出记录</span>
          )}
        </div>
        {error && error !== preflightError && (
          <div className="fl-ed-note" role="alert">
            {error}
          </div>
        )}
        </div>
        <div className="fl-exp-submit-group">
          <button
            type="button"
            className="btn-primary rb-glare-hover"
            disabled={!writeEnabled || !target || checkingAccounts || Boolean(options?.close_game) || Boolean(pair && approvedPair !== pair)}
            onClick={(e) => {
              triggerClickSpark(e)
              writeNow()
            }}
          >
            <span className="rec-dot" />
            {busyAction === 'write'
              ? '正在写入游戏…'
              : busy
                ? '正在处理…'
                : options?.game_running
                  ? '请先退出游戏'
                  : '直接写入游戏'}
          </button>
          <div className="fl-exp-file-row">
            <SelectMenu aria-label="导出文件格式" value={exportFormat} disabled={busy || importingFile} onValueChange={setExportFormat}>
              <Choice value="json">{EXPORT_FORMAT_LABELS.json.menu}</Choice>
              <Choice value="fp_json">{EXPORT_FORMAT_LABELS.fp_json.menu}</Choice>
              <Choice value="svg">{EXPORT_FORMAT_LABELS.svg.menu}</Choice>
              <Choice value="zip">{EXPORT_FORMAT_LABELS.zip.menu}</Choice>
            </SelectMenu>
            <button type="button" className="btn-secondary" disabled={!enabled} onClick={exportNow}>
              {busyAction === 'export' ? '正在导出…' : '导出'}
            </button>
          </div>
          {exportFormat === 'fp_json' && (
            <span className="section-meta">
              拖入 FH4 / FH5 原版 forza-painter.exe 即可导入（请先在游戏内解组占位模板）
            </span>
          )}
        </div>
      </aside>
      </>
      )}
      {page === '05' && duplicateWriteAlert && createPortal(
        <div
          ref={duplicateWriteAlertRef}
          className="fl-hard-alert-backdrop"
          role="alertdialog"
          aria-modal="true"
          aria-label="游戏存档重复导入提醒"
          onClick={() => setDuplicateWriteAlert(null)}
        >
          <div className="fl-hard-alert-card" onClick={(e) => e.stopPropagation()}>
            <div className="fl-hard-alert-head">
              <span className="fl-hard-alert-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M12 9v4m0 4h.01M10.3 3.8 2.6 17.2A2 2 0 0 0 4.3 20h15.4a2 2 0 0 0 1.7-2.8L13.7 3.8a2 2 0 0 0-3.4 0Z" />
                </svg>
              </span>
              <strong className="fl-hard-alert-title">游戏存档中已存在相同贴图</strong>
            </div>
            <p className="fl-hard-alert-body">
              以下 {duplicateWriteAlert.length} 组已自动跳过，未重复占用槽位：
            </p>
            <ul className="fl-hard-alert-list is-kv">
              {duplicateWriteAlert.map((g, idx) => (
                <li key={(g.slot || idx) + '/' + idx}>
                  <strong>{g.name}</strong>
                  <span className="section-meta">{g.layers} 层</span>
                </li>
              ))}
            </ul>
            <div className="fl-hard-alert-actions">
              <button type="button" className="btn-primary" onClick={() => setDuplicateWriteAlert(null)}>我知道了</button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </div>
  )
}
