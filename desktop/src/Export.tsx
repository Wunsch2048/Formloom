import { Choice, Info, SelectMenu } from './controls'
import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { api, bytes, blobUrl, openExportFolder, readExportBundle, saveFile, selectDeliveryDestination } from './api'
import { persist, recall, useApp } from './store'
import { Switch } from './ui'
import { CountUp, onSpotlightMove, triggerClickSpark } from './motion/MotionPrimitives'
import { asBase64, deriveGameGroupName, faceNames, fileName, fromBase64, prepareExport, trimUtf16Units } from './deliveryPack'
import type { Card } from './deliveryPack'
import { EXPORT_FORMAT_LABELS, saveFormattedBundle, useExportFormat } from './exportFormat'
import { openDocument, validName } from './editorModel'
import { useModalFocus } from './useModalFocus'
import type { Data, DeliveryItem, Side } from './types'
import './editorDelivery.css'
import { deliveryReason } from './errorMessages'

const sideOrder = Object.keys(faceNames) as Side[]
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e))
const projectUrl = (p: Data) => '/projects/' + p.id
function previewSource(c: Card) {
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
    [surfaceWarning, setSurfaceWarning] = useState(''),
    [fitted, setFitted] = useState(''),
    [fullFrame, setFullFrame] = useState(false),
    src = previewSource(card)
  const isCrop = !!card.meta?.splitId
  useEffect(() => {
    setUrl('')
    setIssue('')
    setSurfaceWarning('')
    setFitted('')
    setFullFrame(false)
    if (!active) return
    let alive = true,
      own = '', fitUrl = ''
    if (!src) {
      if (card.meta?.document || card.source)
        (card.meta?.document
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
      ) : (
        <span className="section-meta" data-tooltip={issue}>
          {issue ? '预览不可用' : src ? '正在载入' : '暂无预览'}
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
    return [
      {
        id: 'face:' + project.id + ':' + side,
        kind: 'face',
        project: project.id,
        side,
        label: faceNames[side],
        layers: (f.editable_group_layers ?? 0) + (f.mark_layers ?? 0),
        blocked:
          f.status === 'ready'
            ? undefined
            : (f.reasons ?? [])
                .map(deliveryReason)
                .join('、') || '等待预检',
        source:
          f.status === 'ready' && !markOnly
            ? { kind: 'project_face', project: project.id, side }
            : undefined,
        preview: (modified || markOnly) && f.status === 'ready'
          ? projectUrl(project) + '/faces/' + side + '/delivery-preview?revision=' + project.revision
          : '',
        meta: { revision: project.revision, vehicleSurface: modified, delivery: f.delivery_identity, markOnly },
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

type WriteOptions = { accounts: { account: string; profile: string; label?: string }[]; message?: string; close_game?: boolean }
type WrittenGroup = { name: string; layers: number; slot: string; status: 'written' | 'existing' | 'failed'; archived: boolean; error?: string }

export function Delivery() {
  const { project, settings, items, removedItems, page, setProject, notify, go, mutateProject, removeItem } = useApp()
  const [pendingRemoval, setPendingRemoval] = useState<Card | null>(null)
  const removalDialog = useRef<HTMLDivElement>(null)
  useModalFocus(removalDialog, pendingRemoval !== null, () => setPendingRemoval(null))
  const [merge, setMerge] = useState(false),
    [name, setName] = useState('Formloom'),
    [cardNames, setCardNames] = useState<Record<string, string>>({}),
    [excluded, setExcluded] = useState<Set<string>>(new Set())
  const [exportFormat, setExportFormat] = useExportFormat()
  const [pre, setPre] = useState<Data | null>(null),
    [recipe, setRecipe] = useState<Data | null>(null),
    [history, setHistory] = useState<Data[]>([]),
    [stamp, refresh] = useState(0)
  const [busy, setBusy] = useState(false),
    [loading, setLoading] = useState(false),
    [error, setError] = useState(''),
    [recent, setRecent] = useState(''),
    [surfaceNote, setSurfaceNote] = useState('')
  const showing = useRef<string | undefined>(undefined)
  const working = useRef(false)
  const [options, setOptions] = useState<WriteOptions>()
  const [checkingAccounts, setCheckingAccounts] = useState(true)
  const [account, setAccount] = useState(() => recall<string>('deliveryAccount', ''))
  const accountUnavailable = !!account && !!options && !options.accounts.some(row => row.account === account)
  const targetAccount = account || (options?.accounts.length === 1 ? options.accounts[0].account : '')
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
  }>()
  const [duplicateWriteAlert, setDuplicateWriteAlert] = useState<WrittenGroup[] | null>(null)
  const duplicateWriteAlertRef = useRef<HTMLDivElement>(null)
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
    setDuplicateWriteAlert(null)
    setApprovedPair('')
    setError('')
  }, [context])
  useEffect(() => {
    if (page !== '05') return
    let live = true
    setCheckingAccounts(true)
    setApprovedPair('')
    void Promise.all([
      api<WriteOptions>('/vinyl-library/write-options'),
      api('/vehicles/player-garage'),
    ]).then(([value, garage]) => {
      if (!live) return
      setGarageAccount(garage.selected || '')
      setOptions(value)
    }).catch(error => { if (live) setOptions({ accounts: [], message: msg(error) }) })
      .finally(() => { if (live) setCheckingAccounts(false) })
    return () => { live = false }
  }, [page])

  useEffect(() => {
    if (page !== '05') return
    let live = true
    if (showing.current !== project?.id) {
      showing.current = project?.id
      setPre(null)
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
    Promise.all([
      api(root + '/export-preflight?revision=' + project.revision),
      api(root + '/paint-recipe'),
      api(root + '/exports'),
    ])
      .then(([p, c, h]) => {
        if (live) {
          setPre(p)
          setRecipe(c)
          setHistory(h.items ?? [])
        }
      })
      .catch((e) => {
        if (live) {
          setError(msg(e))
          if ((e as Data)?.status === 409)
            void api(root)
              .then((fresh) => {
                if (live) setProject(fresh)
              })
              .catch(() => {})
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
    setExcluded(new Set())
    setCardNames({})
    setName(trimUtf16Units(project?.name || '', 11) || 'Formloom')
    setPendingRemoval(null)
    setRecent('')
    setSurfaceNote('')
    setLastWrite(undefined)
  }, [project?.id])
  const cards = useMemo<Card[]>(() => {
    const others = (items as DeliveryItem[]).filter(
        (item) =>
          !removedItems.has(item.id) &&
          (!item.project || item.project === project?.id) &&
          (!item.meta?.splitId || project?.removed_split_deliveries?.[item.meta.splitId]?.[item.meta.section] !== item.source?.job) &&
          (item.kind !== 'face' || !!item.meta?.splitId),
      ),
      splitSides = new Set(
        others.filter((item) => item.meta?.splitId && item.side).map((item) => item.side),
      ),
      faces = faceCards(project, pre).filter(
        (card) => !card.blocked || !splitSides.has(card.side),
      )
    return [...faces, ...others].map((item: Card) =>
      item.layers > settings.safeLimit
        ? {
            ...item,
            blocked:
              item.layers + ' / ' + settings.safeLimit + ' 层，超过安全上限',
          }
        : item,
    )
  }, [project, pre, items, removedItems, settings.safeLimit])
  async function confirmRemoval(card: Card) {
    if (working.current || busy) return
    working.current = true
    setBusy(true)
    try {
      if (card.faceExport) {
        if (!project || !card.meta || project.id !== card.project || project.revision !== card.meta.revision)
          throw Error('工程已更新，请重新选择')
        await mutateProject(projectUrl(project) + '/faces/' + card.side + '/remove-delivery', {
          delivery: card.meta.delivery,
        })
      } else if (card.meta?.splitId) {
        if (!project || project.id !== card.project) throw Error('工程已切换，请重新选择')
        await mutateProject(projectUrl(project) + '/remove-split-delivery', {
          split: card.meta.splitId, section: card.meta.section, job: card.source?.job,
        })
      } else removeItem(card.id)
      setPendingRemoval(null)
      notify('已从导出移除「' + card.label + '」')
    } catch (error) {
      notify(msg(error))
    } finally {
      working.current = false
      setBusy(false)
    }
  }
  const selected = cards.filter((c) => !excluded.has(c.id) && !c.blocked),
    layers = selected.reduce((a, c) => a + c.layers, 0),
    tooMany = merge && layers > settings.safeLimit
  const autoCardNames = useMemo(() => {
    const out: Record<string, string> = {}
    const used = new Set<string>()
    selected.forEach((card, idx) => {
      let candidate = deriveGameGroupName(name, card, idx, selected.length)
      if (used.has(candidate.toLowerCase())) {
        let n = 2
        while (n < 100) {
          const tag = '-' + String(n)
          const head = trimUtf16Units(candidate, Math.max(1, 11 - tag.length))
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
  const resolvedGameNames = useMemo(() => {
    const out: Record<string, string> = {}
    if (merge) return out
    if (selected.length === 1) {
      out[selected[0].id] = name.trim()
      return out
    }
    for (const card of selected) {
      const hasCustom = Object.prototype.hasOwnProperty.call(cardNames, card.id)
      out[card.id] = (hasCustom ? cardNames[card.id] : autoCardNames[card.id] ?? '').trim()
    }
    return out
  }, [merge, selected, name, cardNames, autoCardNames])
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
      ? (selected.length >= 2 || !!name.trim()) && !/[\x00-\x1F]/.test(name)
      : validName(name.trim())
  const enabled =
    !loading &&
    !busy &&
    selected.length > 0 &&
    !tooMany &&
    nameOK &&
    (!merge || layers >= 3)
  const writeEnabled =
    !loading &&
    !busy &&
    selected.length > 0 &&
    !tooMany &&
    !gameNameProblem &&
    (!merge || layers >= 3)
  const run = async (fn: () => Promise<void>, refreshHistory = false) => {
    if (working.current) return
    working.current = true
    setBusy(true)
    setError('')
    try {
      await fn()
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
      setBusy(false)
      if (refreshHistory) refresh((x) => x + 1)
    }
  }
  const exportNow = () =>
    void run(async () => {
      if (!enabled) return
      const exportStem = !merge && selected.length === 1 && resolvedGameNames[selected[0].id]
        ? resolvedGameNames[selected[0].id]
        : (name.trim() || 'Formloom')
      let ticket: number | undefined
      if (exportFormat === 'zip') {
        const picked = await selectDeliveryDestination(fileName(exportStem) + '.zip')
        if (picked == null) return
        ticket = picked
      }
      const output = await prepareExport(
        selected,
        project,
        merge,
        exportStem,
        settings.safeLimit,
        next => { if (activeContext.current === context) setProject(next) },
        resolvedGameNames,
      )
      let bundleZip = output.zip
      if (exportFormat === 'zip' && !merge && Object.keys(output.nameOverrides).length > 0) {
        const renamed = await api<{ zip_base64: string }>('/editor/documents/rename-bundle', {
          zip_base64: asBase64(output.zip),
          name_overrides: output.nameOverrides,
        })
        bundleZip = fromBase64(renamed.zip_base64)
      }
      const saved = await saveFormattedBundle(output.name, bundleZip, exportFormat, false, ticket)
      if (saved.path && activeContext.current === context) {
        setRecent(saved.path)
        setSurfaceNote(output.notes.join(' '))
        const extraNote = exportFormat !== 'zip' && saved.count > 1 ? `（${saved.count} 组已打包为 ZIP）` : ''
        const rasterNote = saved.rasterized > 0 ? `，${saved.rasterized} 组 SVG 内嵌原生位图` : ''
        notify(`已导出 ${selected.length} 项，${layers} 层${extraNote}${rasterNote}`)
      }
    }, true)
  const writeNow = () => void run(async () => {
    if (!writeEnabled) return
    setLastWrite(undefined)
    setDuplicateWriteAlert(null)
    const selectedAccount = targetAccount
    const [targets, garage] = await Promise.all([
      api<WriteOptions>('/vinyl-library/write-options'), api('/vehicles/player-garage'),
    ])
    setGarageAccount(garage.selected || '')
    setOptions(targets)
    if (targets.message) throw Error(targets.message)
    if (selectedAccount && !targets.accounts.some(row => row.account === selectedAccount))
      throw Error('所选游戏账号已不可用，请重新选择')
    if (!selectedAccount) throw Error('请核对要写入的游戏账号后重试')
    if (garage.selected && garage.selected !== selectedAccount && approvedPair !== garage.selected + '/' + selectedAccount)
      throw Error('写入账号与车库读取的账号不同，请核对后确认')
    if (activeContext.current !== context) throw Error('目标已变化，请重新核对')
    const writeBaseName = merge ? name.trim() : (name.trim() || 'Formloom')
    const output = await prepareExport(
      selected,
      project,
      merge,
      writeBaseName,
      settings.safeLimit,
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
    const result = await api<{ groups: WrittenGroup[] }>('/vinyl-library/write-selected', payload)
    if (activeContext.current !== context) return
    if (!result.groups?.length) throw Error('写入未返回任何图组，请核对游戏存档')
    const added = result.groups.filter(group => group.status === 'written').length
    const failed = result.groups.filter(group => group.status === 'failed').length
    const existingGroups = result.groups.filter(group => group.status === 'existing')
    const existing = existingGroups.length
    const summaryText = [added ? `已写入游戏 ${added} 组` : '', existing ? `${existing} 组已存在（未重复写入）` : '', failed ? `${failed} 组未写入` : ''].filter(Boolean).join('，')
    notify(summaryText || '写入完成')
    setLastWrite({
      context, groups: result.groups,
      time: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
      summary: (target?.label || target?.profile || '') + '　' + (summaryText || '写入完成'),
      detail: result.groups.map(g => `${g.name} (${g.layers} 层)`).slice(0, 4).join('、'),
      tone: failed > 0 || (existing > 0 && added === 0) ? 'warn' : 'ok',
    })
    if (existingGroups.length > 0) {
      setDuplicateWriteAlert(existingGroups)
    }
  }, true)
  const openHistory = (row: Data, action: 'folder' | 'download') =>
    void run(async () => {
      if (!project) return
      // The detail endpoint verifies original hashes and registers this exact directory with the host.
      const h = await api(projectUrl(project) + '/exports/' + row.id)
      if (action === 'folder') {
        await openExportFolder(h.folder)
        return
      }
      const saved = await saveFile(
        'Formloom-r' + h.project_revision + '-' + row.id.slice(0, 8) + '.zip',
        await readExportBundle(h.folder),
      )
      if (saved) {
        setRecent(saved)
        setSurfaceNote(h.vehicle_surface?.note || (h.appearance ? '请按包内各车面的摆位说明在游戏中核对。' : ''))
        notify('历史交付已下载')
      }
    })
  function toggle(card: Card) {
    if (busy || card.blocked) return
    setExcluded((v) => {
      const copy = new Set(v)
      if (copy.has(card.id)) copy.delete(card.id)
      else copy.add(card.id)
      return copy
    })
  }
  return (
    <div className="m05-grid">
      <section className="panel export-stage">
        <div className="section-head">
          <span className="section-title">即将导入内容预览</span>
          <span className={'badge ' + (tooMany ? 'fl-ed-danger' : 'ok')}>
            已选 {selected.length} 项，<CountUp value={layers} /> 层
          </span>
        </div>
        {writeReceipt && (
          <div className={'fl-persistent-receipt ' + (writeReceipt.tone === 'ok' ? 'is-ok' : 'is-warn')} role="status">
            <span className="fl-receipt-dot" aria-hidden="true">{writeReceipt.tone === 'ok' ? '✓' : '!'}</span>
            <div className="fl-receipt-body">
              <strong>{writeReceipt.summary}</strong>
              <span className="section-meta">{writeReceipt.time}{writeReceipt.detail ? '，' + writeReceipt.detail : ''}</span>
              {writeReceipt.tone === 'ok' && project?.vehicle?.ordinal && (
                <span className="section-meta">
                  3D 车壳图组在游戏内对应车面加载后保持 (0, 0) 即可自动对齐；如需自由旋转，可在游戏内解组并重新成组以居中锚点。
                </span>
              )}
            </div>
            <button type="button" className="btn-secondary fl-receipt-close" onClick={() => setLastWrite(prev => prev && { ...prev, dismissed: true })}>我知道了</button>
          </div>
        )}
        <div className="export-cards">
          {cards.map((card) => (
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
                <div className="fl-exp-label" tabIndex={0} data-tooltip={card.label}>
                  <strong>{card.label}</strong>
                  <span className="dot-num section-meta">
                    {card.blocked || card.layers + ' 层'}
                  </span>
                </div>
                {card.faceExport && card.side && pre?.faces[card.side]?.adoptable_job && (
                  <button type="button" className="btn-primary" disabled={busy}
                    onClick={async () => {
                      setBusy(true)
                      try {
                        const job = pre.faces[card.side!].adoptable_job
                        await mutateProject(projectUrl(project!) + '/faces/' + card.side + '/adopt', {job_id:job})
                        notify('已采用成品')
                      } catch (error) { notify(msg(error)) }
                      finally { setBusy(false) }
                    }}>立即采用</button>
                )}
                <div className="fl-exp-card-actions">
                  <Switch
                    label={'选择' + card.label}
                    checked={!excluded.has(card.id) && !card.blocked}
                    disabled={!!card.blocked || busy}
                    onChange={() => toggle(card)}
                  />
                  {(!card.blocked || !card.faceExport || !!card.source) && <button
                    type="button" className="sys-icon-btn" disabled={busy}
                    aria-label={'移除' + card.label} data-tooltip="从导出移除"
                    onClick={() => setPendingRemoval(card)}>
                    <svg aria-hidden="true" viewBox="0 0 20 20" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5">
                      <path d="M4 5.5h12M8 5.5V3.7h4v1.8M6 5.5l.6 10h6.8l.6-10M9 8.5v4.5m2-4.5v4.5" />
                    </svg>
                  </button>}
                </div>
              </div>
            </div>
          ))}
        </div>
        {pendingRemoval && <div className="fl-scrim" onClick={() => { if (!busy) setPendingRemoval(null) }}>
          <div ref={removalDialog} className="panel fl-confirm" role="alertdialog" aria-modal="true"
            aria-label="从导出移除" onClick={event => event.stopPropagation()}>
            <strong>移除「{pendingRemoval.label}」？</strong>
            <span className="section-meta">{pendingRemoval.project ? '会从当前工程的导出清单移除此项。' : '会从本次导出清单移除此项。'}
              已另存的 ZIP、游戏槽位和图库归档将保留。</span>
            <div className="fl-exp-card-actions">
              <button type="button" className="btn-secondary" disabled={busy} onClick={() => setPendingRemoval(null)}>取消</button>
              <button type="button" className="btn-primary fl-btn-danger" disabled={busy}
                onClick={() => void confirmRemoval(pendingRemoval)}>移除</button>
            </div>
          </div>
        </div>}
        {!cards.length && (
          <div className="fl-exp-empty">
            {loading ? '正在预检工程' : '暂无可导出的成品'}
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
            {project && !settings.simpleMode && (
              <button className="btn-secondary" onClick={() => go('02')}>
                去抠图配色
              </button>
            )}
          </div>
        )}
      </section>
      <aside className="panel inspector">
        <div className="section-head">
          <span className="section-title">导出设置</span>
        </div>
        <div className="ctrl-card">
          <span className="ctrl-label fl-help-label">图组打包 <Info text="图组包包含可编辑图组和摆位清单。" /></span>
              <div className="toggle-row">
                <span className="ctrl-label">合并为单组导入</span>
                <Switch
                  label="合并为单组导入"
                  checked={merge}
                  onChange={setMerge}
                />
              </div>
              {merge && (
                <span
                  className={'section-meta ' + (tooMany ? 'fl-ed-danger' : '')}
                >
                  {layers} / {settings.safeLimit} 层
                </span>
              )}
        </div>
        <div className="ctrl-card">
          <div className="fl-exp-name-head">
            <label className="ctrl-label" htmlFor="flExportName">
              {merge || selected.length <= 1 ? '游戏内图组名称' : '游戏内名称前缀'}
            </label>
            {(merge || selected.length <= 1) && (
              <span className={'dot-num section-meta' + (!validName(name.trim()) ? ' fl-ed-danger' : '')}>
                {name.trim().length} / 11
              </span>
            )}
          </div>
          <input
            className="text-input"
            id="flExportName"
            value={name}
            placeholder={merge || selected.length <= 1 ? '输入游戏内显示的图组名称（1–11 字符）' : '输入统一前缀，自动派生各面不重名'}
            onChange={(e) => setName(e.target.value)}
            aria-invalid={merge || selected.length <= 1 ? !validName(name.trim()) : !nameOK}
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
                        ↺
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
            <span className="ctrl-label">写入游戏账号</span>
            {options.accounts.length === 1 && target
              ? <strong className="fl-ed-wrap">{target.label || target.profile}</strong>
              : <SelectMenu aria-label="游戏账号" disabled={busy || checkingAccounts}
                  value={accountUnavailable ? '' : account} onValueChange={chooseAccount}>
                  <Choice value="" disabled>{accountUnavailable ? '上次账号不可用，请选择' : '请选择游戏账号'}</Choice>
                  {options.accounts.map(row => <Choice key={row.account} value={row.account}>{row.label || row.profile}</Choice>)}
                </SelectMenu>}
            {pair && <label className="fl-inline">
              <input type="checkbox" disabled={busy || checkingAccounts}
                checked={approvedPair === pair} onChange={e => setApprovedPair(e.target.checked ? pair : '')} />
              与车库账号不同，确认写入此账号
            </label>}
          </div>
        )}
        {options?.message && (
          <div className="ctrl-card" role="status">
            <span className="section-meta">{options.message}</span>
            {!options.close_game && <button type="button" className="btn-secondary" onClick={() => go('settings')}>打开设置</button>}
          </div>
        )}
        {!!written.length && (
          <div className="ctrl-card" role="status">
            <strong className="ctrl-label">上次写入</strong>
            <ul className="fl-exp-history-list">
              {written.map((group, index) => <li key={group.slot + '/' + index}>
                <strong>{group.name}，{group.layers} 层</strong>
                <span className="fl-exp-history-meta">{group.status !== 'failed'
                  ? (group.status === 'written' ? '已写入' : '已在游戏内') + (group.archived ? '并备份' : '，图库不可用，未备份')
                  : `${group.error}${group.archived ? '，已备份' : ''}`}</span>
              </li>)}
            </ul>
          </div>
        )}
        <div className="ctrl-card">
          <span className="ctrl-label">导出归档</span>
          {recent && <div className="section-meta fl-ed-wrap">{recent}</div>}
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
                      {date && <><span aria-hidden="true">，</span><time dateTime={date.toISOString()} data-tooltip="交付清单的本机文件时间">{historyClock.format(date)}</time></>}
                    </span>
                    <div className="fl-exp-history-actions">
                      <button type="button" disabled={busy || !row.manifest_present} onClick={() => openHistory(row, 'folder')}>打开目录</button>
                      <button type="button" disabled={busy || !row.manifest_present} onClick={() => openHistory(row, 'download')}>下载</button>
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
        {error && (
          <div className="fl-ed-note" role="alert">
            {error}
          </div>
        )}
        <div className="fl-exp-submit-group">
          <button
            type="button"
            className="btn-primary rb-glare-hover"
            disabled={!writeEnabled || !target || checkingAccounts || Boolean(pair && approvedPair !== pair)}
            onClick={(e) => {
              triggerClickSpark(e)
              writeNow()
            }}
          >
            <span className="rec-dot" />
            {busy ? '正在核验交付' : '直接写入游戏'}
          </button>
          <div className="fl-exp-file-row">
            <SelectMenu aria-label="导出文件格式" value={exportFormat} disabled={busy} onValueChange={setExportFormat}>
              <Choice value="json">{EXPORT_FORMAT_LABELS.json.menu}</Choice>
              <Choice value="fp_json">{EXPORT_FORMAT_LABELS.fp_json.menu}</Choice>
              <Choice value="svg">{EXPORT_FORMAT_LABELS.svg.menu}</Choice>
              <Choice value="zip">{EXPORT_FORMAT_LABELS.zip.menu}</Choice>
            </SelectMenu>
            <button type="button" className="btn-secondary" disabled={!enabled} onClick={exportNow}>
              {EXPORT_FORMAT_LABELS[exportFormat].button}
            </button>
          </div>
          {exportFormat === 'fp_json' && (
            <span className="section-meta">
              拖入 FH4 / FH5 原版 forza-painter.exe 即可导入（请先在游戏内解组占位模板）
            </span>
          )}
        </div>
      </aside>
      {page === '05' && duplicateWriteAlert && createPortal(
        <div ref={duplicateWriteAlertRef} className="fl-hard-alert-backdrop" role="alertdialog" aria-modal="true" aria-label="游戏存档重复导入提醒">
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
              以下 {duplicateWriteAlert.length} 组贴图内容已存在于当前游戏存档中，本次已自动跳过，未产生重复槽位：
            </p>
            <ul className="fl-hard-alert-list is-kv">
              {duplicateWriteAlert.map((g, idx) => (
                <li key={(g.slot || idx) + '/' + idx}>
                  <strong>{g.name}</strong>
                  <span className="section-meta">{g.layers} 层，已在游戏内</span>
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
