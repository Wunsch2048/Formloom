import type { Layer } from './editorModel'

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
  reference?: { mode: string; asset?: string; x: number; y: number; scale: number; opacity: number; visible: boolean }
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

export function fingerprintLayers(layers: Layer[]): string {
  const raw = JSON.stringify(layers)
  let h = 2166136261
  for (let i = 0; i < raw.length; i++) {
    h ^= raw.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return `${raw.length}:${(h >>> 0).toString(16)}`
}

function readDocSnapshots(db: IDBDatabase, docId: string): Promise<EditorSnapshot[]> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly')
    const idx = tx.objectStore(STORE_NAME).index('byDoc')
    const req = idx.getAll(IDBKeyRange.only(docId))
    req.onsuccess = () => {
      const rows = (req.result as EditorSnapshot[]).sort((a, b) => b.savedAt - a.savedAt)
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

export async function saveDocSnapshot(
  entry: Omit<EditorSnapshot, 'id' | 'savedAt'>,
): Promise<{ saved: boolean; items: EditorSnapshot[]; error?: boolean }> {
  if (!entry.docId) return { saved: false, items: [] }
  if (typeof indexedDB === 'undefined') return { saved: false, items: [], error: true }
  try {
    const db = await openDb()
    const existing = await readDocSnapshots(db, entry.docId)
    if (
      existing[0]?.fingerprint === entry.fingerprint &&
      (entry.kind === 'auto' || (entry.label || '').trim() === (existing[0]?.label || '').trim())
    ) {
      return { saved: false, items: existing }
    }
    const now = Date.now()
    const record: EditorSnapshot = {
      ...entry,
      id: `${entry.docId}:${now}:${Math.random().toString(36).slice(2, 7)}`,
      savedAt: now,
    }
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite')
      const store = tx.objectStore(STORE_NAME)
      store.put(record)
      const nextList = [record, ...existing]
      for (const stale of nextList.slice(MAX_PER_DOC)) {
        store.delete(stale.id)
      }
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
    })
    return { saved: true, items: await readDocSnapshots(db, entry.docId) }
  } catch {
    return { saved: false, items: [], error: true }
  }
}

export async function deleteDocSnapshot(
  docId: string,
  id: string,
): Promise<{ items: EditorSnapshot[]; error?: boolean }> {
  if (!docId) return { items: [] }
  if (typeof indexedDB === 'undefined') return { items: [], error: true }
  try {
    const db = await openDb()
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite')
      tx.objectStore(STORE_NAME).delete(id)
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
    })
    return { items: await readDocSnapshots(db, docId) }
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
    const existing = await readDocSnapshots(db, docId)
    if (!existing.length) return { items: [] }
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite')
      const store = tx.objectStore(STORE_NAME)
      for (const item of existing) store.delete(item.id)
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
    })
    return { items: [] }
  } catch {
    return { items: [], error: true }
  }
}
