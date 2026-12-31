import type { Layer } from './editorModel'

export type EditorSnapshotReference = {
  mode: string
  asset?: string
  x: number
  y: number
  scale: number
  opacity: number
  visible: boolean
}

export type EditorSnapshot = {
  id: string
  docId: string
  savedAt: number
  kind: 'auto' | 'manual'
  label?: string
  thumb?: string
  layerCount: number
  fingerprint: string
  layers: Layer[]
  reference?: EditorSnapshotReference
}

const DB_NAME = 'formloom-editor-snapshots'
const STORE_NAME = 'snapshots'
const MAX_PER_DOC = 20

let dbPromise: Promise<IDBDatabase> | null = null

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise
  const pending = new Promise<IDBDatabase>((resolve, reject) => {
    let req: IDBOpenDBRequest
    try {
      req = indexedDB.open(DB_NAME, 1)
    } catch (err) {
      reject(err)
      return
    }
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' })
        store.createIndex('byDoc', 'docId', { unique: false })
      }
    }
    req.onsuccess = () => {
      const db = req.result
      db.onclose = () => {
        if (dbPromise === pending) dbPromise = null
      }
      db.onversionchange = () => {
        if (dbPromise === pending) dbPromise = null
        db.close()
      }
      resolve(db)
    }
    req.onerror = () => reject(req.error)
    req.onblocked = () => reject(new Error('IndexedDB open blocked'))
  })
  dbPromise = pending
  void pending.catch(() => {
    if (dbPromise === pending) dbPromise = null
  })
  return pending
}

function fnvHash(raw: string): string {
  let h = 2166136261
  for (let i = 0; i < raw.length; i++) {
    h ^= raw.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return `${raw.length}:${(h >>> 0).toString(16)}`
}

export function normalizeSnapshotReference(ref?: EditorSnapshotReference | null): EditorSnapshotReference | undefined {
  if (!ref) return undefined
  const mode = ref.mode === 'local' || ref.mode === 'source' ? ref.mode : 'none'
  return {
    mode,
    asset: mode === 'local' ? ref.asset : undefined,
    x: Number.isFinite(ref.x) ? Math.round(ref.x * 1000) / 1000 : 0,
    y: Number.isFinite(ref.y) ? Math.round(ref.y * 1000) / 1000 : 0,
    scale: Number.isFinite(ref.scale) ? Math.round(ref.scale * 10000) / 10000 : 1,
    opacity: Number.isFinite(ref.opacity) ? Math.round(ref.opacity * 1000) / 1000 : 1,
    visible: Boolean(ref.visible),
  }
}

export function fingerprintLayers(layers: Layer[], reference?: EditorSnapshotReference | null): string {
  const normRef = normalizeSnapshotReference(reference)
  if (!normRef) return fnvHash(JSON.stringify(layers))
  return fnvHash(JSON.stringify({ l: layers, r: normRef }))
}

function isQuotaError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const name = (err as { name?: unknown }).name
  const msg = String((err as { message?: unknown }).message || '')
  return name === 'QuotaExceededError' || /quota/i.test(msg)
}

function readDocSnapshots(db: IDBDatabase, docId: string): Promise<EditorSnapshot[]> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly')
    const idx = tx.objectStore(STORE_NAME).index('byDoc')
    const req = idx.getAll(IDBKeyRange.only(docId))
    req.onsuccess = () => {
      const rows = (req.result as EditorSnapshot[])
        .filter((row) => row && row.docId === docId)
        .sort((a, b) => b.savedAt - a.savedAt)
      resolve(rows)
    }
    req.onerror = () => reject(req.error)
  })
}

export async function listDocSnapshots(docId: string): Promise<EditorSnapshot[]> {
  if (!docId || typeof indexedDB === 'undefined') return []
  try {
    const db = await openDb()
    return await readDocSnapshots(db, docId)
  } catch {
    return []
  }
}

export type SaveSnapshotResult = {
  saved: boolean
  duplicate?: boolean
  promotedAuto?: boolean
  skippedManualFull?: boolean
  evictedManual?: { label?: string; savedAt: number } | null
  quotaExceeded?: boolean
  items: EditorSnapshot[]
  error?: boolean
}

function runAtomicSaveTx(
  db: IDBDatabase,
  entry: Omit<EditorSnapshot, 'id' | 'savedAt'>,
  extraPruneAuto: number,
): Promise<SaveSnapshotResult> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite')
    const store = tx.objectStore(STORE_NAME)
    const idx = store.index('byDoc')
    const getReq = idx.getAll(IDBKeyRange.only(entry.docId))
    let outcome: SaveSnapshotResult | null = null

    getReq.onsuccess = () => {
      try {
        const existing = (getReq.result as EditorSnapshot[])
          .filter((row) => row && row.docId === entry.docId)
          .sort((a, b) => b.savedAt - a.savedAt)

        if (existing[0]?.fingerprint === entry.fingerprint) {
          if (entry.kind === 'auto') {
            outcome = { saved: false, duplicate: true, items: existing }
            return
          }
          const incomingLabel = (entry.label || '').trim()
          const existingLabel = (existing[0].label || '').trim()
          if (existing[0].kind === 'auto') {
            const promoted: EditorSnapshot = {
              ...existing[0],
              kind: 'manual',
              label: incomingLabel || existingLabel || undefined,
              savedAt: Date.now(),
            }
            store.put(promoted)
            const nextItems = [promoted, ...existing.slice(1)].sort((a, b) => b.savedAt - a.savedAt)
            outcome = { saved: true, promotedAuto: true, items: nextItems }
            return
          }
          if (incomingLabel === existingLabel) {
            outcome = { saved: false, duplicate: true, items: existing }
            return
          }
        }

        const autoOldest = existing.filter((item) => item.kind === 'auto').reverse()
        const manualOldest = existing.filter((item) => item.kind !== 'auto').reverse()

        // Auto snapshots must NEVER evict manual milestones (P1-06).
        if (entry.kind === 'auto' && existing.length >= MAX_PER_DOC && autoOldest.length === 0) {
          outcome = { saved: false, skippedManualFull: true, items: existing }
          return
        }

        const now = Date.now()
        const record: EditorSnapshot = {
          ...entry,
          reference: normalizeSnapshotReference(entry.reference),
          id: `${entry.docId}:${now}:${Math.random().toString(36).slice(2, 7)}`,
          savedAt: now,
        }

        const overflow = Math.max(0, existing.length + 1 - MAX_PER_DOC)
        const toDeleteIds = new Set<string>()
        let evictedManual: { label?: string; savedAt: number } | null = null
        if (entry.kind === 'auto') {
          const pruneCount = Math.min(autoOldest.length, Math.max(overflow, extraPruneAuto))
          for (const stale of autoOldest.slice(0, pruneCount)) toDeleteIds.add(stale.id)
        } else {
          const autoTarget = Math.min(autoOldest.length, Math.max(overflow, extraPruneAuto))
          for (const stale of autoOldest.slice(0, autoTarget)) toDeleteIds.add(stale.id)
          const remainingOverflow = overflow - toDeleteIds.size
          if (remainingOverflow > 0) {
            const victims = manualOldest.slice(0, remainingOverflow)
            for (const stale of victims) toDeleteIds.add(stale.id)
            if (victims[0]) {
              evictedManual = { label: victims[0].label, savedAt: victims[0].savedAt }
            }
          }
        }

        for (const staleId of toDeleteIds) {
          store.delete(staleId)
        }
        store.put(record)

        const nextItems = [record, ...existing.filter((item) => !toDeleteIds.has(item.id))]
          .sort((a, b) => b.savedAt - a.savedAt)
        outcome = { saved: true, evictedManual, items: nextItems }
      } catch (err) {
        try { tx.abort() } catch {}
        reject(err)
      }
    }
    getReq.onerror = () => reject(getReq.error)
    tx.oncomplete = () => resolve(outcome ?? { saved: false, items: [] })
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'))
  })
}

export async function saveDocSnapshot(
  entry: Omit<EditorSnapshot, 'id' | 'savedAt'>,
): Promise<SaveSnapshotResult> {
  if (!entry.docId) return { saved: false, items: [] }
  if (typeof indexedDB === 'undefined') return { saved: false, items: [], error: true }
  try {
    const db = await openDb()
    try {
      return await runAtomicSaveTx(db, entry, 0)
    } catch (firstErr) {
      if (isQuotaError(firstErr)) {
        // Retry once after pruning older auto snapshots (never manual) to reclaim quota (P1-06 / P1-17).
        try {
          return await runAtomicSaveTx(db, entry, 4)
        } catch (secondErr) {
          const items = await readDocSnapshots(db, entry.docId).catch(() => [])
          return {
            saved: false,
            items,
            error: true,
            quotaExceeded: isQuotaError(secondErr) || isQuotaError(firstErr),
          }
        }
      }
      const items = await readDocSnapshots(db, entry.docId).catch(() => [])
      return { saved: false, items, error: true }
    }
  } catch (err) {
    return { saved: false, items: [], error: true, quotaExceeded: isQuotaError(err) }
  }
}

export async function deleteDocSnapshot(
  docId: string,
  id: string,
): Promise<{ deleted?: boolean; items: EditorSnapshot[]; error?: boolean }> {
  if (!docId || !id) return { items: [] }
  if (typeof indexedDB === 'undefined') return { items: [], error: true }
  try {
    const db = await openDb()
    let deleted = false
    let mismatched = false
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite')
      const store = tx.objectStore(STORE_NAME)
      const getReq = store.get(id)
      getReq.onsuccess = () => {
        const rec = getReq.result as EditorSnapshot | undefined
        // Enforce ownership inside the same readwrite transaction (P0-06).
        if (!rec) return
        if (rec.docId !== docId) {
          mismatched = true
          return
        }
        store.delete(id)
        deleted = true
      }
      getReq.onerror = () => reject(getReq.error)
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
      tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'))
    })
    return { deleted, items: await readDocSnapshots(db, docId), error: mismatched || undefined }
  } catch {
    return { items: [], error: true }
  }
}

export async function clearDocSnapshots(
  docId: string,
): Promise<{ items: EditorSnapshot[]; error?: boolean }> {
  if (!docId) return { items: [] }
  if (typeof indexedDB === 'undefined') return { items: [], error: true }
  try {
    const db = await openDb()
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite')
      const store = tx.objectStore(STORE_NAME)
      const idx = store.index('byDoc')
      const req = idx.getAll(IDBKeyRange.only(docId))
      req.onsuccess = () => {
        for (const item of req.result as EditorSnapshot[]) {
          if (item && item.docId === docId) store.delete(item.id)
        }
      }
      req.onerror = () => reject(req.error)
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
    })
    return { items: [] }
  } catch {
    return { items: [], error: true }
  }
}
