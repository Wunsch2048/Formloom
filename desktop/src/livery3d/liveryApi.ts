/**
 * Typed REST client & cross-page event bridge for Livery Library (涂装库) and 3D Livery Editor (涂装编辑器).
 * Strictly aligned with backend Phase 2 API.md & SUPPLEMENT.md.
 */
import { api, bytes } from '../api'
import type { Layer, Path } from '../editorModel'
import type { Data } from '../types'
import type { LiveryLayoutSpec, SectionId } from './liveryAtlasBaker'
import {
  mergeDynamicFinishPresets,
  type LearnedPaintFinishEntry,
  type LiveryPaintState,
  type PaintCategory,
  type PaintFinishDictionaryMeta,
  type PaintPatternKind,
  type RemotePaintFinishEntry,
} from './paintCatalog'

export type LiveryTriage = 'none' | 'keep' | 'trash_candidate'
export type LiveryView = 'own_original' | 'all' | 'in_game' | 'archived' | 'readonly_external'
export type LiverySort = 'updated' | 'in_game' | 'custom' | 'layers' | 'name' | 'car'

export interface LiveryRef {
  slot: string
  stamp?: string
  archived?: boolean
}

export interface LiverySectionSummary {
  section: SectionId
  layer_count: number
  limit?: number
  ultra_limit?: number
  revision?: number
  has_masks?: boolean
  layers?: Layer[]
}

export interface LiveryVaultHealth {
  vault_available: boolean
  vault_error?: string | null
  vault_path?: string | null
}

export interface LiveryDocument {
  id: string
  name: string
  revision: number
  project_id?: string | null
  vehicle: {
    ordinal: number
    kit?: string
    appearance?: Record<string, unknown> | null
    display_name?: string
  }
  paint: LiveryPaintState
  sections: Record<string, LiverySectionSummary>
  total_layers?: number
  source_account?: string | null
  source_livery_slot?: string | null
  source_livery_guid?: string | null
  source_car_id?: number | null
  source_revision?: string | null
  has_thumbnail?: boolean
  thumb_url?: string | null
  updated_at?: number | string
  created_at?: number | string
}

export interface LiveryLibraryItem {
  slot: string
  revision?: string
  guid?: string
  name: string
  creator?: string
  car_id: number
  car_name?: string
  car_make?: string
  car_year?: number
  total_layers: number
  section_counts?: Record<string, number>
  own_original: boolean
  readonly_external?: boolean
  in_game: boolean
  archived: boolean
  has_backup?: boolean
  slot_occupied?: boolean
  is_auction?: boolean
  is_shared?: boolean
  ugc_id?: string | null
  applied_on_car?: boolean | null
  in_game_index?: number | null
  in_game_index_basis?: string | null
  thumb_phash?: string | null
  thumb_url?: string | null
  favorite?: boolean
  pinned?: boolean
  triage?: LiveryTriage
  note?: string
  folder_ids?: string[]
  stamp?: string
  updated_at?: number | string
}

export interface LiveryFolder {
  id: string
  name: string
  parent_id?: string | null
  count?: number
}

export interface LiveryAccountInfo {
  key: string
  label: string
  gamertag?: string
  xuid?: string
  active_root?: string
  livery_count?: number
  own_count?: number
}

export interface Pending3DTransfer {
  kind: 'open_document' | 'insert_vinyl'
  documentId?: string
  /** 显式要求从服务端重新检查/载入最新文档（如 2D 精修回传或手动强制刷新） */
  forceReload?: boolean
  /** 调用方已知的服务端目标版本（如有） */
  expectedRevision?: number
  /** 触发来源标识（如 external_writeback / manual_refresh） */
  source?: string
  vinylSource?: Data
  vinylName?: string
  targetSection?: SectionId
}

export const LIVERY_TRANSFER_EVENT = 'formloom:livery3d-transfer'
export const LIVERY_LIBRARY_REFRESH_EVENT = 'formloom:liveries-refresh'
export const LIVERY_SAVE_SHORTCUT_EVENT = 'formloom:livery3d-save'
export const LIVERY_VEHICLE_PICK_EVENT = 'formloom:livery-vehicle-pick'
export const PROJECTS_TAB_EVENT = 'formloom:projects-tab'

export type ProjectsTab = 'projects' | 'liveries' | 'stickers'

let pendingProjectsTab: ProjectsTab | null = null

export function openProjectsTab(tab: ProjectsTab): void {
  pendingProjectsTab = tab
  window.dispatchEvent(new CustomEvent<ProjectsTab>(PROJECTS_TAB_EVENT, { detail: tab }))
}

export function consumePendingProjectsTab(): ProjectsTab | null {
  const next = pendingProjectsTab
  pendingProjectsTab = null
  return next
}

const ephemeralLiveryDraftRevisions = new Map<string, number | undefined>()

export function markEphemeralLiveryDraft(id: string | null | undefined, revision?: number): void {
  if (!id) return
  ephemeralLiveryDraftRevisions.set(id, typeof revision === 'number' && Number.isFinite(revision) ? revision : undefined)
}

export function clearEphemeralLiveryDraft(id: string | null | undefined): void {
  if (id) ephemeralLiveryDraftRevisions.delete(id)
}

export function isEphemeralLiveryDraft(id: string | null | undefined): boolean {
  return Boolean(id && ephemeralLiveryDraftRevisions.has(id))
}

export function getEphemeralLiveryDraftRevision(id: string | null | undefined): number | undefined {
  return id ? ephemeralLiveryDraftRevisions.get(id) : undefined
}

export async function discardEphemeralLiveryDrafts(): Promise<void> {
  if (ephemeralLiveryDraftRevisions.size === 0) return
  const entries = Array.from(ephemeralLiveryDraftRevisions.entries())
  ephemeralLiveryDraftRevisions.clear()
  await Promise.allSettled(
    entries.map(([id, rev]) => {
      const qs = typeof rev === 'number' ? `?revision=${rev}` : ''
      return api(`/livery-documents/${encodeURIComponent(id)}${qs}`, undefined, 'DELETE')
    }),
  )
}

export interface LiveryVehiclePickIntent {
  returnPage: 'liveries' | 'livery3d'
  defaultName?: string
}

let pendingVehiclePick: LiveryVehiclePickIntent | null = null

export function startLiveryVehiclePick(intent: LiveryVehiclePickIntent): void {
  pendingVehiclePick = intent
  window.dispatchEvent(new CustomEvent<LiveryVehiclePickIntent | null>(LIVERY_VEHICLE_PICK_EVENT, { detail: intent }))
}

export function getLiveryVehiclePick(): LiveryVehiclePickIntent | null {
  return pendingVehiclePick
}

export function clearLiveryVehiclePick(): void {
  if (!pendingVehiclePick) return
  pendingVehiclePick = null
  window.dispatchEvent(new CustomEvent<LiveryVehiclePickIntent | null>(LIVERY_VEHICLE_PICK_EVENT, { detail: null }))
}

let queuedTransfer: Pending3DTransfer | null = null

export function dispatchLivery3DTransfer(payload: Pending3DTransfer): void {
  queuedTransfer = payload
  window.dispatchEvent(new CustomEvent<Pending3DTransfer>(LIVERY_TRANSFER_EVENT, { detail: payload }))
}

export function consumeQueuedLivery3DTransfer(): Pending3DTransfer | null {
  const next = queuedTransfer
  queuedTransfer = null
  return next
}

export function dispatchLiveryLibraryRefresh(): void {
  window.dispatchEvent(new CustomEvent(LIVERY_LIBRARY_REFRESH_EVENT))
}

/** Map 2D Studio/Delivery side id ('left'/'right'/'top'/'hood'/'front'/'rear'/'wing') to 3D FH6 SectionId. */
export function sideToSectionId(side?: string | null): SectionId | undefined {
  if (!side) return undefined
  const s = side.trim().toLowerCase()
  if (s === 'left' || s === 'left_side') return 'Left'
  if (s === 'right' || s === 'right_side') return 'Right'
  if (s === 'top' || s === 'top_rear' || s === 'hood' || s === 'roof') return 'Top'
  if (s === 'front' || s === 'front_bumper') return 'Front'
  if (s === 'back' || s === 'rear' || s === 'rear_bumper') return 'Back'
  if (s === 'wing' || s === 'spoiler') return 'Wing'
  if (s === 'glass_left') return 'Glass_Left'
  if (s === 'glass_right') return 'Glass_Right'
  if (s === 'glass_front') return 'Glass_Front'
  if (s === 'glass_back') return 'Glass_Back'
  if (s === 'glass_top') return 'Glass_Top'
  return undefined
}

export function refOf(item: Pick<LiveryLibraryItem, 'slot' | 'stamp' | 'archived'>): LiveryRef {
  return {
    slot: item.slot,
    ...(item.stamp ? { stamp: item.stamp } : {}),
    archived: !!item.archived,
  }
}

/** 涂装条目的复合稳定身份键（账号 + 槽位 + 版本戳 + 归档/在线来源），防止同槽位新旧版本串选 */
export function liveryItemKey(
  account: string,
  item: Pick<LiveryLibraryItem, 'slot' | 'stamp' | 'revision' | 'archived'>,
): string {
  const ver = item.stamp || item.revision || ''
  return `${account}::${item.slot}::${ver}::${item.archived ? 'arch' : 'live'}`
}

export type LiveryGameWriteAccess = 'writable' | 'readonly' | 'unknown'

export interface LiveryGameWriteStatus {
  access: LiveryGameWriteAccess
  running: boolean | null
  canWrite: boolean | null
  detail?: string
}

export function resolveLiveryGameWriteStatus(
  res?: { running?: boolean | null; detail?: string; can_write?: boolean } | null,
): LiveryGameWriteStatus {
  if (!res || typeof res !== 'object') {
    return {
      access: 'unknown',
      running: null,
      canWrite: null,
      detail: '尚未核实游戏运行与存档可写状态',
    }
  }
  const running = typeof res.running === 'boolean' ? res.running : null
  const canWrite = typeof res.can_write === 'boolean' ? res.can_write : null
  if (running === true) {
    return {
      access: 'readonly',
      running: true,
      canWrite: false,
      detail: res.detail || '检测到 FH6 正在运行，写入与删槽将在关闭游戏后解锁。',
    }
  }
  if (canWrite === false) {
    return {
      access: 'readonly',
      running,
      canWrite: false,
      detail: res.detail || '游戏存档目录当前为只读保护状态，暂不可执行写入、改名或删槽。',
    }
  }
  if (canWrite === true && running === false) {
    return {
      access: 'writable',
      running: false,
      canWrite: true,
      detail: res.detail || '游戏未运行，可安全归档移出、改名、恢复与清理槽位。',
    }
  }
  return {
    access: 'unknown',
    running,
    canWrite,
    detail: res.detail || '尚未核实游戏与存档可写状态，已暂停真实存档写入操作。',
  }
}

export function normalizeLiveryItem(raw: Data): LiveryLibraryItem {
  const carObj = typeof raw.car === 'object' && raw.car ? raw.car : null
  const carId = Number(raw.car_ordinal ?? raw.car_id ?? carObj?.ordinal ?? 0)
  const carName =
    (typeof raw.car === 'string' ? raw.car : undefined) ||
    carObj?.display_name ||
    carObj?.name ||
    raw.car_name ||
    (carId ? `车型 #${carId}` : '未知车型')
  const archived = !!raw.archived
  const inGame = typeof raw.in_game === 'boolean' ? raw.in_game : !archived
  return {
    slot: String(raw.slot || ''),
    revision: raw.revision,
    guid: raw.guid,
    name: String(raw.name || 'Forza Livery'),
    creator: raw.creator || undefined,
    car_id: carId,
    car_name: String(carName),
    car_make: carObj?.make || raw.car_make,
    car_year: carObj?.year || raw.car_year,
    total_layers: Number(raw.total_layers ?? 0),
    section_counts: raw.section_counts || undefined,
    own_original: Boolean(raw.own_original),
    readonly_external: Boolean(raw.readonly_external ?? !raw.own_original),
    in_game: inGame,
    archived,
    has_backup: Boolean(raw.has_backup),
    slot_occupied: typeof raw.slot_occupied === 'boolean' ? raw.slot_occupied : undefined,
    is_auction: Boolean(raw.is_auction || String(raw.slot || '').startsWith('SoulBoundLivery_')),
    is_shared: Boolean(raw.is_shared),
    ugc_id: raw.ugc_id ? String(raw.ugc_id) : null,
    applied_on_car: raw.applied_on_car === true ? true : raw.applied_on_car === false ? false : null,
    in_game_index: typeof raw.in_game_index === 'number' ? raw.in_game_index : null,
    in_game_index_basis: raw.in_game_index_basis ?? null,
    thumb_phash: raw.thumb_phash ?? null,
    thumb_url: raw.thumb_url ?? null,
    favorite: Boolean(raw.favorite),
    pinned: Boolean(raw.pinned),
    triage: raw.triage === 'keep' || raw.triage === 'trash_candidate' ? raw.triage : 'none',
    note: typeof raw.note === 'string' ? raw.note : '',
    folder_ids: Array.isArray(raw.folder_ids) ? raw.folder_ids : [],
    stamp: raw.stamp,
    updated_at: raw.updated_at,
  }
}

export function decodeBase64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

// ── Layout & Vehicle Scene ───────────────────────────────────────────────

export function fetchVehicleLiveryLayout(
  ordinal: number,
  appearance?: Record<string, unknown> | null,
): Promise<LiveryLayoutSpec> {
  const params = new URLSearchParams({ kit: 'stock' })
  if (appearance && Object.keys(appearance).length) {
    params.set('appearance', JSON.stringify(appearance))
  }
  return api<LiveryLayoutSpec>(`/vehicles/${ordinal}/livery-layout?${params.toString()}`)
}

export function fetchProjectLiveryLayout(projectId: string): Promise<LiveryLayoutSpec> {
  return api<LiveryLayoutSpec>(`/projects/${encodeURIComponent(projectId)}/vehicle-scene/livery-layout`)
}

export function fetchVehiclesCatalog(): Promise<{ vehicles?: Data[]; items?: Data[] } | Data[]> {
  return api('/vehicles')
}

// ── Livery Documents (3D Editor Drafts) ──────────────────────────────────

export async function listLiveryDocuments(): Promise<{ documents: LiveryDocument[] }> {
  const res = await api<Data>('/livery-documents')
  const rawList: Data[] = res.documents || res.items || (Array.isArray(res) ? res : [])
  const documents: LiveryDocument[] = rawList.map((d) => ({
    ...(d as LiveryDocument),
    total_layers:
      typeof d.total_layers === 'number'
        ? d.total_layers
        : typeof d.layer_count === 'number'
          ? d.layer_count
          : d.sections
            ? Object.values(d.sections as Record<string, Data>).reduce(
                (sum, s) => sum + Number(s?.layer_count ?? 0),
                0,
              )
            : 0,
  }))
  return { documents }
}

export async function createLiveryDocument(body: {
  name: string
  project_id?: string
  vehicle?: { ordinal: number; kit?: 'stock'; appearance?: Record<string, unknown> | null }
  paint?: Partial<LiveryPaintState>
  import_project_deliveries?: boolean
  allow_ultra_layers?: boolean
}): Promise<LiveryDocument> {
  const created = await api<LiveryDocument>('/livery-documents', body, 'POST')
  markEphemeralLiveryDraft(created?.id, created?.revision)
  return created
}

export function getLiveryDocument(id: string, includeLayers = false): Promise<LiveryDocument> {
  const qs = includeLayers ? '?include_layers=true' : '?include_layers=false'
  return api<LiveryDocument>(`/livery-documents/${encodeURIComponent(id)}${qs}`)
}

export function getLiverySection(
  id: string,
  section: SectionId,
): Promise<{ section: SectionId; document_revision?: number; revision: number; layers: Layer[]; layer_count: number }> {
  return api(`/livery-documents/${encodeURIComponent(id)}/sections/${encodeURIComponent(section)}`)
}

export function patchLiveryDocumentMeta(
  id: string,
  body: {
    revision: number
    name?: string
    vehicle?: { ordinal: number; kit?: 'stock'; appearance?: Record<string, unknown> | null }
    paint?: LiveryPaintState
    thumbnail_base64?: string
  },
): Promise<LiveryDocument> {
  return api<LiveryDocument>(`/livery-documents/${encodeURIComponent(id)}/meta`, body, 'PATCH')
}

export interface LiverySectionWriteResponse {
  id: string
  revision: number
  updated_at?: number
  section: SectionId
  layer_count: number
  limit: number
  layers: Layer[]
  from_section?: SectionId
  to_section?: SectionId
}

export function mergeSectionWriteIntoDoc(
  doc: LiveryDocument,
  res: LiverySectionWriteResponse,
): LiveryDocument {
  const prevSec = doc.sections?.[res.section]
  const nextSections: Record<string, LiverySectionSummary> = {
    ...(doc.sections || {}),
    [res.section]: {
      ...(prevSec || { section: res.section }),
      section: res.section,
      layer_count: res.layer_count,
      limit: res.limit,
      revision: res.revision,
    },
  }
  const totalLayers = Object.values(nextSections).reduce((sum, s) => sum + (s?.layer_count ?? 0), 0)
  return {
    ...doc,
    revision: res.revision,
    updated_at: res.updated_at ?? doc.updated_at,
    sections: nextSections,
    total_layers: totalLayers,
  }
}

export function saveLiverySection(
  id: string,
  section: SectionId,
  revision: number,
  layers: Layer[],
  allowUltraLayers = false,
): Promise<LiverySectionWriteResponse> {
  return api<LiverySectionWriteResponse>(
    `/livery-documents/${encodeURIComponent(id)}/sections/${encodeURIComponent(section)}`,
    { revision, layers, allow_ultra_layers: Boolean(allowUltraLayers) },
    'PUT',
  )
}

export function deleteLiveryDocument(id: string, revision?: number): Promise<{ deleted: boolean }> {
  clearEphemeralLiveryDraft(id)
  const qs = typeof revision === 'number' ? `?revision=${revision}` : ''
  return api(`/livery-documents/${encodeURIComponent(id)}${qs}`, undefined, 'DELETE')
}

export function importSourceIntoSection(
  id: string,
  section: SectionId,
  revision: number,
  source: Data,
  name?: string,
  allowUltraLayers = false,
): Promise<LiverySectionWriteResponse> {
  return api<LiverySectionWriteResponse>(
    `/livery-documents/${encodeURIComponent(id)}/sections/${encodeURIComponent(section)}/import-source`,
    { revision, source, name, allow_ultra_layers: Boolean(allowUltraLayers) },
    'POST',
  )
}

export function mirrorLiverySection(
  id: string,
  body: {
    revision: number
    from_section: SectionId
    to_section: SectionId
    mode?: 'append' | 'replace'
    layer_paths?: Path[]
    preserve_group_orientation?: boolean
    allow_ultra_layers?: boolean
  },
): Promise<LiverySectionWriteResponse> {
  return api<LiverySectionWriteResponse>(`/livery-documents/${encodeURIComponent(id)}/mirror`, body, 'POST')
}

export function exportLiverySection(
  id: string,
  body: {
    revision: number
    section: SectionId
    name?: string
    layer_paths?: Path[]
  },
): Promise<Data> {
  return api(`/livery-documents/${encodeURIComponent(id)}/export-section`, body, 'POST')
}

export function exportLiveryAll(
  id: string,
  body: {
    revision: number
    sections?: SectionId[]
    name_prefix?: string
  },
): Promise<Data> {
  return api(`/livery-documents/${encodeURIComponent(id)}/export-all`, body, 'POST')
}

// ── Livery Library (涂装库) ──────────────────────────────────────────────

export async function fetchLiveryAccounts(): Promise<{ accounts: LiveryAccountInfo[]; active?: string; message?: string }> {
  const res = await api<Data>('/livery-library/accounts')
  const list: Data[] = Array.isArray(res?.accounts) ? res.accounts : Array.isArray(res) ? res : []
  const accounts: LiveryAccountInfo[] = list.map((a) => {
    const key = String(a.key || a.account || '')
    const label = String(a.gamertag || a.label || a.profile || key)
    return { ...a, key, label }
  })
  const active = accounts.find((a) => a.key === res?.active)?.key
  return { accounts, active, message: typeof res?.message === 'string' ? res.message : undefined }
}

export function fetchLiveryGameStatus(): Promise<{ running: boolean | null; detail?: string; can_write?: boolean }> {
  return api('/livery-library/game-status')
}

export function fetchLiveryVaultHealth(): Promise<LiveryVaultHealth> {
  return api('/livery-library/health')
}

export interface PaintCatalogResponse {
  items?: Data[]
  observed_codes?: number[]
  source?: string
  remote_finishes?: RemotePaintFinishEntry[]
  learned_finishes?: LearnedPaintFinishEntry[]
  dictionary_meta?: PaintFinishDictionaryMeta
}

export interface SaveLearnedPaintFinishPayload {
  code: number
  id?: string
  label: string
  category?: PaintCategory
  materialName?: string
  twoTone?: boolean
  tintable?: boolean
  pattern?: PaintPatternKind
  metallic?: number
  roughness?: number
  clearcoat?: number
  clearcoatRoughness?: number
  flopPower?: number
  flakeIntensity?: number
  flakeScale?: number
  defaultHex?: string
  defaultSecondaryHex?: string | null
  sampleHex?: string
  sampleSecondaryHex?: string | null
}

export interface SaveLearnedPaintFinishResponse {
  item: LearnedPaintFinishEntry
  learned_finishes: LearnedPaintFinishEntry[]
}

export interface DeleteLearnedPaintFinishResponse {
  deleted: boolean
  code: number
  learned_finishes: LearnedPaintFinishEntry[]
}

export interface RefreshPaintFinishDictionaryResponse {
  remote_finishes: RemotePaintFinishEntry[]
  learned_finishes: LearnedPaintFinishEntry[]
  dictionary_meta: PaintFinishDictionaryMeta
}

let cachedRemoteFinishes: RemotePaintFinishEntry[] = []
let cachedLearnedFinishes: LearnedPaintFinishEntry[] = []

function syncPaintFinishCatalogCache(
  remoteFinishes?: RemotePaintFinishEntry[] | null,
  learnedFinishes?: LearnedPaintFinishEntry[] | null,
): void {
  if (Array.isArray(remoteFinishes)) cachedRemoteFinishes = remoteFinishes
  if (Array.isArray(learnedFinishes)) cachedLearnedFinishes = learnedFinishes
  mergeDynamicFinishPresets(cachedRemoteFinishes, cachedLearnedFinishes)
}

export async function fetchPaintCatalog(): Promise<PaintCatalogResponse> {
  const res = await api<PaintCatalogResponse>('/livery-library/paint-catalog')
  if (Array.isArray(res?.remote_finishes) || Array.isArray(res?.learned_finishes)) {
    syncPaintFinishCatalogCache(res.remote_finishes, res.learned_finishes)
  }
  return res
}

export async function saveLearnedPaintFinish(
  payload: SaveLearnedPaintFinishPayload,
): Promise<SaveLearnedPaintFinishResponse> {
  const res = await api<SaveLearnedPaintFinishResponse>(
    '/livery-library/paint-finishes/learned',
    payload,
    'POST',
  )
  if (Array.isArray(res?.learned_finishes)) {
    syncPaintFinishCatalogCache(undefined, res.learned_finishes)
  }
  return res
}

export async function deleteLearnedPaintFinish(
  code: number,
): Promise<DeleteLearnedPaintFinishResponse> {
  const res = await api<DeleteLearnedPaintFinishResponse>(
    `/livery-library/paint-finishes/learned/${encodeURIComponent(String(code))}`,
    undefined,
    'DELETE',
  )
  if (Array.isArray(res?.learned_finishes)) {
    syncPaintFinishCatalogCache(undefined, res.learned_finishes)
  }
  return res
}

export async function refreshPaintFinishDictionary(): Promise<RefreshPaintFinishDictionaryResponse> {
  const res = await api<RefreshPaintFinishDictionaryResponse>(
    '/livery-library/paint-finishes/refresh',
    {},
    'POST',
  )
  syncPaintFinishCatalogCache(res?.remote_finishes ?? [], res?.learned_finishes ?? [])
  return res
}

export async function browseLiveries(
  account: string,
  params: {
    q?: string
    car_ordinal?: number
    folder_id?: string
    sort?: LiverySort
    view?: LiveryView
    triage?: LiveryTriage
    favorite?: boolean
  } = {},
): Promise<{
  items: LiveryLibraryItem[]
  total?: number
  unreadable?: number
  vault_available?: boolean
  custom_orders?: Record<string, string[]>
}> {
  const qs = new URLSearchParams()
  if (params.q) qs.set('q', params.q)
  if (params.car_ordinal) qs.set('car_ordinal', String(params.car_ordinal))
  if (params.folder_id) qs.set('folder_id', params.folder_id)
  if (params.sort && params.sort !== 'in_game' && params.sort !== 'custom') qs.set('sort', params.sort)
  if (params.view) qs.set('view', params.view)
  if (params.triage && params.triage !== 'none') qs.set('triage', params.triage)
  if (params.favorite) qs.set('favorite', 'true')
  const suffix = qs.toString() ? `?${qs.toString()}` : ''
  const raw = await api<Data>(`/livery-library/${encodeURIComponent(account)}/liveries${suffix}`)
  const list = (raw.items || []).map(normalizeLiveryItem)
  if (params.sort === 'in_game') {
    list.sort((a: LiveryLibraryItem, b: LiveryLibraryItem) => {
      const ia = a.in_game_index ?? 999999
      const ib = b.in_game_index ?? 999999
      return ia - ib
    })
  }
  return {
    items: list,
    total: raw.total,
    unreadable: raw.unreadable,
    vault_available: typeof raw.vault_available === 'boolean' ? raw.vault_available : true,
    custom_orders: raw.custom_orders && typeof raw.custom_orders === 'object' ? raw.custom_orders : {},
  }
}

export function saveLiveryCustomOrder(
  account: string,
  scopeKey: string,
  itemKeys: string[],
): Promise<{ scope_key: string; item_keys: string[]; count: number }> {
  return api(
    `/livery-library/${encodeURIComponent(account)}/custom-order`,
    { scope_key: scopeKey, item_keys: itemKeys },
    'PUT',
  )
}

export async function fetchLiveryFolders(account: string): Promise<{ folders: LiveryFolder[] }> {
  const raw = await api<Data>(`/livery-library/${encodeURIComponent(account)}/folders`)
  return { folders: raw.items || raw.folders || [] }
}

export function createLiveryFolder(account: string, name: string, parentId?: string | null): Promise<LiveryFolder> {
  return api(
    `/livery-library/${encodeURIComponent(account)}/folders`,
    parentId ? { name, parent_id: parentId } : { name },
    'POST',
  )
}

export function renameLiveryFolder(
  account: string,
  folderId: string,
  name: string,
  parentId?: string | null,
): Promise<Data> {
  const payload: Data = { name }
  if (parentId !== undefined) payload.parent_id = parentId
  return api(
    `/livery-library/${encodeURIComponent(account)}/folders/${encodeURIComponent(folderId)}`,
    payload,
    'PATCH',
  )
}

export function deleteLiveryFolder(account: string, folderId: string): Promise<Data> {
  return api(
    `/livery-library/${encodeURIComponent(account)}/folders/${encodeURIComponent(folderId)}`,
    undefined,
    'DELETE',
  )
}

export function batchSetLiveryFolders(
  account: string,
  refs: LiveryRef[],
  folderIds: string[],
  mode: 'replace' | 'add' | 'remove' = 'replace',
): Promise<{ updated: string[]; mode: string; folder_ids: string[] }> {
  return api(
    `/livery-library/${encodeURIComponent(account)}/batch-set-folders`,
    { items: refs, folder_ids: folderIds, mode },
    'POST',
  )
}

export function batchArchiveLiverySlots(
  account: string,
  refs: LiveryRef[],
  release = false,
): Promise<Data> {
  return api(
    `/livery-library/${encodeURIComponent(account)}/batch-archive`,
    { items: refs, release: Boolean(release) },
    'POST',
  )
}

export async function batchExportLiveryPacks(
  account: string,
  refs: LiveryRef[],
): Promise<{ count: number; files: string[]; filename: string; bytes: Uint8Array }> {
  const res = await api<{ count: number; files: string[]; filename?: string; zip_base64: string }>(
    `/livery-library/${encodeURIComponent(account)}/batch-export-pack`,
    { items: refs },
    'POST',
  )
  return {
    count: Number(res.count || res.files?.length || refs.length),
    files: res.files || [],
    filename: res.filename || 'liveries.zip',
    bytes: decodeBase64ToBytes(res.zip_base64),
  }
}

export function setLiveryItemFolders(
  account: string,
  ref: LiveryRef,
  folderIds: string[],
): Promise<Data> {
  return api(
    `/livery-library/${encodeURIComponent(account)}/set-folders`,
    { ...ref, folder_ids: folderIds },
    'POST',
  )
}

export function updateLiveryItemMeta(
  account: string,
  ref: LiveryRef,
  meta: { favorite?: boolean; triage?: LiveryTriage; note?: string; pinned?: boolean },
): Promise<Data> {
  const { slot, ...refBody } = ref
  return api(
    `/livery-library/${encodeURIComponent(account)}/items/${encodeURIComponent(slot)}/meta`,
    { ...refBody, ...meta },
    'PATCH',
  )
}

export function archiveLiverySlot(account: string, ref: LiveryRef, release = false): Promise<Data> {
  return api(
    `/livery-library/${encodeURIComponent(account)}/archive`,
    { ...ref, release },
    'POST',
  )
}

export function restoreLiverySlot(account: string, ref: LiveryRef, bumpToTop = true): Promise<Data> {
  return api(
    `/livery-library/${encodeURIComponent(account)}/restore`,
    { ...ref, bump_to_top: bumpToTop },
    'POST',
  )
}

export function renameLiverySlot(account: string, ref: LiveryRef, name: string): Promise<Data> {
  return api(`/livery-library/${encodeURIComponent(account)}/rename`, { ...ref, name }, 'POST')
}

export function deleteLiverySlot(account: string, slot: string, stamp?: string): Promise<Data> {
  const qs = new URLSearchParams({ confirm: 'true' })
  if (stamp) qs.set('stamp', stamp)
  return api(
    `/livery-library/${encodeURIComponent(account)}/slots/${encodeURIComponent(slot)}?${qs.toString()}`,
    undefined,
    'DELETE',
  )
}

export function batchDeleteLiverySlots(account: string, refs: LiveryRef[]): Promise<Data> {
  return api(
    `/livery-library/${encodeURIComponent(account)}/batch-delete`,
    { items: refs, confirm: true },
    'POST',
  )
}

export async function openLiveryInEditor(account: string, ref: LiveryRef): Promise<{ document: LiveryDocument }> {
  const res = await api<Data>(
    `/livery-library/${encodeURIComponent(account)}/open-in-editor`,
    ref,
    'POST',
  )
  const doc = (res.document || res) as LiveryDocument
  markEphemeralLiveryDraft(doc?.id, doc?.revision)
  return { document: doc }
}

export interface LiveryWriteDocumentResponse extends Data {
  revision?: number
  slot?: string
  source_livery_slot?: string
  guid?: string
  source_livery_guid?: string
  stamp?: string
  source_revision?: string
  paint?: LiveryPaintState
  cleared_shared?: boolean
}

export function writeDocumentToGame(
  account: string,
  body: {
    document_id: string
    revision: number
    mode: 'overwrite_source' | 'create_new' | 'replace_slot'
    name?: string
    screenshot_base64?: string
    allow_ultra_layers?: boolean
    target_slot?: string
    target_stamp?: string
    refresh_timestamp?: boolean
  },
): Promise<LiveryWriteDocumentResponse> {
  return api<LiveryWriteDocumentResponse>(
    `/livery-library/${encodeURIComponent(account)}/write-document`,
    body,
    'POST',
  )
}

export interface UsedNativeDecalItem {
  word: number
  count: number
  livery_count: number
  sample_livery: string
  sources: string[]
}

export interface UsedNativeDecalsResponse {
  items: UsedNativeDecalItem[]
  scanned_liveries: number
  scanned_drafts: number
  missing_count?: number
  media_available: boolean
}

export function fetchUsedNativeDecals(opts?: {
  account?: string
  refresh?: boolean
}): Promise<UsedNativeDecalsResponse> {
  const qs = new URLSearchParams()
  if (opts?.account) qs.set('account', opts.account)
  if (opts?.refresh) qs.set('refresh', '1')
  const suffix = qs.toString() ? `?${qs.toString()}` : ''
  return api<UsedNativeDecalsResponse>(`/livery-library/used-native-decals${suffix}`)
}

export async function exportLiveryPack(
  account: string,
  ref: LiveryRef,
): Promise<{ filename: string; bytes: Uint8Array }> {
  const res = await api<{ filename?: string; zip_base64: string }>(
    `/livery-library/${encodeURIComponent(account)}/export-pack`,
    ref,
    'POST',
  )
  return {
    filename: res.filename || `${ref.slot}.livery.zip`,
    bytes: decodeBase64ToBytes(res.zip_base64),
  }
}

export function importLiveryPack(
  account: string,
  payload: {
    zip_base64?: string
    c_livery_base64?: string
    header_base64?: string
    mode?: 'archive' | 'draft'
    allow_ultra_layers?: boolean
  },
): Promise<Data> {
  return api(
    `/livery-library/${encodeURIComponent(account)}/import-pack`,
    { mode: 'archive', allow_ultra_layers: false, ...payload },
    'POST',
  )
}

export function fetchThumbBlobUrl(url: string): Promise<string> {
  return bytes(url).then((raw) => URL.createObjectURL(new Blob([raw], { type: 'image/webp' })))
}

// ── Cross-Vehicle Livery Transplant (跨车型移植拉花 / 涂装) ──────────────

export type LiveryTransplantMode = 'decals_only' | 'full'

export interface LiveryTransplantSourceInput {
  source_document_id?: string
  source_account?: string
  source_slot?: string
  source_stamp?: string
  source_archived?: boolean
}

export interface LiveryTransplantTopItem {
  index: number
  name: string
  is_group: boolean
  leaf_count: number
  hidden?: boolean
  is_portrait_like: boolean
  default_selected_decal_mode: boolean
}

export interface LiveryTransplantSectionPreview {
  section: SectionId
  label: string
  total_layers: number
  decal_layers: number
  portrait_layers: number
  portrait_group_count: number
  top_items: LiveryTransplantTopItem[]
}

export interface LiveryTransplantPaintSummary {
  body_hex?: string
  body_finish?: string
  body_finish_code?: number | null
  vinyl_gloss?: number
  has_window_tint?: boolean
  custom_zones?: string[]
}

export interface LiveryTransplantPreview {
  source_kind: 'document' | 'library'
  source_name: string
  source_car_id: number
  source_car_name: string
  has_custom_paint: boolean
  paint_summary?: LiveryTransplantPaintSummary
  portrait_threshold: number
  total_layers: number
  decal_mode_layers: number
  portrait_layers: number
  section_counts: Record<string, number>
  sections: LiveryTransplantSectionPreview[]
}

export interface LiveryTransplantRequest extends LiveryTransplantSourceInput {
  target_car_id: number
  target_name?: string
  mode: LiveryTransplantMode
  include_paint?: boolean
  skip_portrait_groups?: boolean
  portrait_threshold?: number
  selected_sections?: SectionId[]
  selected_top_indices?: Record<string, number[]>
  auto_fit_aspect?: boolean
  allow_ultra_layers?: boolean
}

export interface LiveryTransplantResult {
  document_id: string
  name: string
  target_car_id: number
  target_car_name: string
  copied_layers: number
  skipped_layers: number
  copied_sections: SectionId[]
  included_paint: boolean
  skipped_unavailable_sections?: SectionId[]
  section_scales?: Record<string, number>
}

export function previewLiveryTransplant(
  body: LiveryTransplantSourceInput & { portrait_threshold?: number },
): Promise<LiveryTransplantPreview> {
  return api<LiveryTransplantPreview>('/livery-library/transplant-preview', body, 'POST')
}

export function executeLiveryTransplant(
  body: LiveryTransplantRequest,
): Promise<LiveryTransplantResult> {
  return api<LiveryTransplantResult>('/livery-library/transplant', body, 'POST')
}
