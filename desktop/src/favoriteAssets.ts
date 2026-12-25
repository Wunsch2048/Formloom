/**
 * Shared persistence & live event bridge for starred Sticker Library assets.
 * Consumed by MarkLibrary (贴图库) and upcoming 3D Editor quick-insert trays.
 */
import { useCallback, useEffect, useMemo, useState } from 'react'

export const FAVORITE_STICKERS_STORAGE_KEY = 'formloom.favoriteStickers.v1'
export const FAVORITE_STICKERS_EVENT = 'formloom:favorite-stickers-changed'

export interface FavoriteStickerItem {
  /** Stable composite key (`${account}:${slot}` when account is present). */
  key: string
  slot: string
  account: string
  name: string
  layers?: number | null
  thumbUrl?: string | null
  revision?: string | null
  liveRevision?: string | null
  starredAt: number
}

export type FavoriteStickerInput = Omit<FavoriteStickerItem, 'starredAt'> & {
  starredAt?: number
}

export function favoriteStickerKey(account: string, slot: string): string {
  const cleanAccount = String(account || '').trim()
  const cleanSlot = String(slot || '').trim()
  return cleanAccount ? `${cleanAccount}:${cleanSlot}` : cleanSlot
}

function normalizeItem(raw: unknown): FavoriteStickerItem | null {
  if (!raw || typeof raw !== 'object') return null
  const obj = raw as Record<string, unknown>
  const slot = typeof obj.slot === 'string' ? obj.slot.trim() : ''
  const account = typeof obj.account === 'string' ? obj.account.trim() : ''
  const key = typeof obj.key === 'string' && obj.key.trim()
    ? obj.key.trim()
    : favoriteStickerKey(account, slot)
  if (!key || !slot) return null
  const name = typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim() : '未命名贴图'
  const layers = typeof obj.layers === 'number' && Number.isFinite(obj.layers) ? obj.layers : null
  const thumbUrl = typeof obj.thumbUrl === 'string' && obj.thumbUrl.trim() ? obj.thumbUrl.trim() : null
  const revision = typeof obj.revision === 'string' && obj.revision.trim() ? obj.revision.trim() : null
  const liveRevision = typeof obj.liveRevision === 'string' && obj.liveRevision.trim() ? obj.liveRevision.trim() : null
  const starredAt = typeof obj.starredAt === 'number' && Number.isFinite(obj.starredAt) ? obj.starredAt : Date.now()
  return {
    key,
    slot,
    account,
    name,
    layers,
    thumbUrl,
    revision,
    liveRevision,
    starredAt,
  }
}

export function loadFavoriteStickers(): FavoriteStickerItem[] {
  try {
    const raw = localStorage.getItem(FAVORITE_STICKERS_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const seen = new Set<string>()
    const out: FavoriteStickerItem[] = []
    for (const entry of parsed) {
      const item = normalizeItem(entry)
      if (!item || seen.has(item.key)) continue
      seen.add(item.key)
      out.push(item)
    }
    out.sort((a, b) => b.starredAt - a.starredAt)
    return out
  } catch {
    return []
  }
}

function saveFavoriteStickers(items: FavoriteStickerItem[]): void {
  try {
    localStorage.setItem(FAVORITE_STICKERS_STORAGE_KEY, JSON.stringify(items))
  } catch {
    // Ignore storage quota or private-mode failures.
  }
  window.dispatchEvent(new CustomEvent<FavoriteStickerItem[]>(FAVORITE_STICKERS_EVENT, { detail: items }))
}

export function isFavoriteSticker(key: string): boolean {
  if (!key) return false
  return loadFavoriteStickers().some((item) => item.key === key)
}

export function toggleFavoriteSticker(input: FavoriteStickerInput): boolean {
  const key = input.key?.trim() || favoriteStickerKey(input.account, input.slot)
  if (!key || !input.slot) return false
  const current = loadFavoriteStickers()
  const idx = current.findIndex((entry) => entry.key === key)
  if (idx >= 0) {
    const next = [...current.slice(0, idx), ...current.slice(idx + 1)]
    saveFavoriteStickers(next)
    return false
  }
  const created = normalizeItem({
    ...input,
    key,
    starredAt: typeof input.starredAt === 'number' ? input.starredAt : Date.now(),
  })
  if (!created) return false
  const next = [created, ...current]
  saveFavoriteStickers(next)
  return true
}

export function removeFavoriteSticker(key: string): void {
  if (!key) return
  const current = loadFavoriteStickers()
  const next = current.filter((entry) => entry.key !== key)
  if (next.length !== current.length) {
    saveFavoriteStickers(next)
  }
}

/**
 * Batch-upsert favorite sticker entries (used for legacy migration and
 * keeping cached names/layer counts/thumbnails fresh on library refresh).
 */
export function upsertFavoriteStickers(inputs: FavoriteStickerInput[]): void {
  if (!inputs.length) return
  const current = loadFavoriteStickers()
  const initialMap = new Map<string, FavoriteStickerItem>(current.map((it) => [it.key, it]))
  const deduped = new Map<string, FavoriteStickerItem>()
  for (const input of inputs) {
    const key = input.key?.trim() || favoriteStickerKey(input.account, input.slot)
    if (!key || !input.slot) continue
    const initial = initialMap.get(key)
    const normalized = normalizeItem({
      ...input,
      key,
      starredAt: initial ? initial.starredAt : (typeof input.starredAt === 'number' ? input.starredAt : Date.now()),
    })
    if (!normalized) continue
    deduped.set(key, normalized)
  }
  if (deduped.size === 0) return

  const nextMap = new Map<string, FavoriteStickerItem>(initialMap)
  let changed = false
  for (const [key, normalized] of deduped.entries()) {
    const prev = initialMap.get(key)
    if (
      !prev ||
      prev.name !== normalized.name ||
      prev.layers !== normalized.layers ||
      prev.thumbUrl !== normalized.thumbUrl ||
      prev.revision !== normalized.revision ||
      prev.liveRevision !== normalized.liveRevision ||
      prev.account !== normalized.account ||
      prev.slot !== normalized.slot
    ) {
      nextMap.set(key, normalized)
      changed = true
    }
  }
  if (!changed) return
  const next = Array.from(nextMap.values()).sort((a, b) => b.starredAt - a.starredAt)
  saveFavoriteStickers(next)
}

export function useFavoriteStickers() {
  const [items, setItems] = useState<FavoriteStickerItem[]>(() => loadFavoriteStickers())

  useEffect(() => {
    const sync = () => setItems(loadFavoriteStickers())
    const onCustom = (event: Event) => {
      const detail = (event as CustomEvent<FavoriteStickerItem[] | undefined>).detail
      if (Array.isArray(detail)) setItems(detail)
      else sync()
    }
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === FAVORITE_STICKERS_STORAGE_KEY) sync()
    }
    window.addEventListener(FAVORITE_STICKERS_EVENT, onCustom)
    window.addEventListener('storage', onStorage)
    return () => {
      window.removeEventListener(FAVORITE_STICKERS_EVENT, onCustom)
      window.removeEventListener('storage', onStorage)
    }
  }, [])

  const keys = useMemo(() => new Set(items.map((item) => item.key)), [items])

  const isFavorite = useCallback((key: string) => keys.has(key), [keys])
  const toggle = useCallback((input: FavoriteStickerInput) => toggleFavoriteSticker(input), [])

  return {
    items,
    keys,
    isFavorite,
    toggle,
  }
}
