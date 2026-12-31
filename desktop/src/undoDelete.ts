import { dismissToast, pushToast } from './toastBus'

export function isUncertainDeleteError(error: unknown): boolean {
  const detail = error instanceof Error ? error.message || error.name : String(error ?? '')
  return /timeout|timed out|network|abort|fetch|failed to fetch|断开|超时|连接|网络/i.test(detail)
}

export class PartialDeleteError extends Error {
  readonly succeededCount: number
  readonly failedCount: number
  readonly uncertainCount: number

  constructor(succeededCount: number, failedCount: number, message: string, uncertainCount = 0) {
    super(message)
    this.name = 'PartialDeleteError'
    this.succeededCount = succeededCount
    this.failedCount = failedCount
    this.uncertainCount = uncertainCount
  }
}

export function consumeUnverifiedExitDeletes(prefix?: string): string[] {
  try {
    const raw = localStorage.getItem(UNVERIFIED_EXIT_DELETES_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as { keys?: unknown }
    const keys = Array.isArray(parsed?.keys)
      ? parsed.keys.filter((k): k is string => typeof k === 'string' && k.length > 0)
      : []
    if (!prefix) {
      localStorage.removeItem(UNVERIFIED_EXIT_DELETES_KEY)
      return keys
    }
    const matched = keys.filter((k) => k.startsWith(prefix))
    const remaining = keys.filter((k) => !k.startsWith(prefix))
    if (remaining.length === 0) {
      localStorage.removeItem(UNVERIFIED_EXIT_DELETES_KEY)
    } else if (matched.length > 0) {
      localStorage.setItem(UNVERIFIED_EXIT_DELETES_KEY, JSON.stringify({ keys: remaining, at: Date.now() }))
    }
    return matched
  } catch {
    return []
  }
}

const UNVERIFIED_EXIT_DELETES_KEY = 'formloom:unverified-exit-deletes'

export type PendingDeleteOptions<T> = {
  key: string
  label: string
  detail?: string
  durationMs?: number
  payload: T
  onOptimisticRemove: (payload: T) => void
  onRestore: (payload: T) => void
  onCommit: (payload: T) => Promise<void>
  onCommitSuccess?: (payload: T) => void
  onCommitError?: (payload: T, error: unknown) => void
}

type PendingEntry = {
  key: string
  toastId: string
  payload: unknown
  onRestore: (payload: unknown) => void
  onCommit: (payload: unknown) => Promise<void>
  onCommitSuccess?: (payload: unknown) => void
  onCommitError?: (payload: unknown, error: unknown) => void
}

const DEFAULT_UNDO_DURATION_MS = 5000

let toastSeq = 0
const pendingMap = new Map<string, PendingEntry>()
const committingSet = new Set<string>()
const committingPromises = new Map<string, Promise<void>>()
const listeners = new Set<() => void>()

function notifyPendingListeners(): void {
  for (const listener of Array.from(listeners)) {
    try {
      listener()
    } catch {
      // 忽略单个订阅者异常，防止影响删除状态流转
    }
  }
}

function formatErrorDetail(error: unknown): string {
  if (error instanceof Error) {
    return error.message || error.name
  }
  return String(error ?? '未知错误')
}

function commitPendingDelete(key: string): Promise<void> {
  const existingPromise = committingPromises.get(key)
  if (existingPromise) return existingPromise

  const entry = pendingMap.get(key)
  if (!entry || committingSet.has(key)) {
    return Promise.resolve()
  }

  pendingMap.delete(key)
  committingSet.add(key)
  notifyPendingListeners()

  const task = (async () => {
    try {
      await entry.onCommit(entry.payload)
      committingSet.delete(key)
      committingPromises.delete(key)
      notifyPendingListeners()
      try {
        entry.onCommitSuccess?.(entry.payload)
      } catch {
        // 忽略成功后的辅助回调异常
      }
    } catch (error) {
      committingSet.delete(key)
      committingPromises.delete(key)
      notifyPendingListeners()
      try {
        entry.onRestore(entry.payload)
      } catch {
        // 确保恢复回调异常不阻断错误提示
      }
      try {
        entry.onCommitError?.(entry.payload, error)
      } catch {
        // 忽略错误回调自身的异常
      }
      if (error instanceof PartialDeleteError) {
        const parts: string[] = []
        if (error.succeededCount > 0) parts.push(`${error.succeededCount} 项已删除`)
        if (error.uncertainCount > 0) parts.push(`${error.uncertainCount} 项结果待核对`)
        if (error.failedCount > 0) parts.push(`${error.failedCount} 项未删除`)
        const text =
          error.uncertainCount > 0
            ? `删除结果待核对（${parts.join('，')}），已刷新列表`
            : error.succeededCount > 0
              ? `部分项目已删除（${parts.join('，')}）`
              : '删除失败，未删除的项目已保留'
        pushToast({
          text,
          detail: formatErrorDetail(error),
          tone: 'error',
          durationMs: 6000,
        })
      } else {
        const detail = formatErrorDetail(error)
        const uncertain = isUncertainDeleteError(error)
        pushToast({
          text: uncertain ? '删除结果待核对，已刷新列表' : '删除失败，已保留原项目',
          detail,
          tone: 'error',
          durationMs: 5000,
        })
      }
    }
  })()

  committingPromises.set(key, task)
  return task
}

export function scheduleUndoableDelete<T>(
  opts: PendingDeleteOptions<T>,
): string {
  const existing = pendingMap.get(opts.key)
  if (existing) {
    return existing.toastId
  }
  if (committingSet.has(opts.key)) {
    return ''
  }

  const toastId = `undo-delete:${opts.key}:${++toastSeq}`
  const entry: PendingEntry = {
    key: opts.key,
    toastId,
    payload: opts.payload,
    onRestore: (p) => opts.onRestore(p as T),
    onCommit: (p) => opts.onCommit(p as T),
    onCommitSuccess: opts.onCommitSuccess
      ? (p) => opts.onCommitSuccess?.(p as T)
      : undefined,
    onCommitError: opts.onCommitError
      ? (p, err) => opts.onCommitError?.(p as T, err)
      : undefined,
  }

  pendingMap.set(opts.key, entry)
  notifyPendingListeners()

  try {
    opts.onOptimisticRemove(opts.payload)
  } catch (err) {
    pendingMap.delete(opts.key)
    notifyPendingListeners()
    throw err
  }

  const actualToastId = pushToast({
    id: toastId,
    text: opts.label,
    detail: opts.detail,
    tone: 'warn',
    durationMs: opts.durationMs ?? DEFAULT_UNDO_DURATION_MS,
    showProgress: true,
    action: {
      label: '撤销',
      onClick: () => {
        cancelUndoableDelete(opts.key)
      },
    },
    onExpire: () => {
      void commitPendingDelete(opts.key)
    },
  })

  entry.toastId = actualToastId || toastId
  return entry.toastId
}

export function cancelUndoableDelete(key: string): boolean {
  const entry = pendingMap.get(key)
  if (!entry) return false

  pendingMap.delete(key)
  notifyPendingListeners()
  dismissToast(entry.toastId)

  try {
    entry.onRestore(entry.payload)
  } finally {
    pushToast({
      text: '已撤销移除',
      tone: 'neutral',
      durationMs: 2200,
    })
  }
  return true
}

export function hasPendingUndoableDeletes(): boolean {
  return pendingMap.size > 0 || committingSet.size > 0 || committingPromises.size > 0
}

export async function flushUndoableDeletes(): Promise<void> {
  const keysToCommit = Array.from(pendingMap.keys())
  const tasks: Promise<void>[] = []

  for (const key of keysToCommit) {
    const entry = pendingMap.get(key)
    if (entry) {
      dismissToast(entry.toastId)
    }
    tasks.push(commitPendingDelete(key))
  }

  for (const inFlight of committingPromises.values()) {
    if (!tasks.includes(inFlight)) {
      tasks.push(inFlight)
    }
  }

  if (tasks.length > 0) {
    await Promise.allSettled(tasks)
  }
}

export async function flushUndoableDeletesBeforeExit(timeoutMs = 1800): Promise<void> {
  if (!hasPendingUndoableDeletes()) return
  await Promise.race([
    flushUndoableDeletes(),
    new Promise<void>((resolve) => {
      setTimeout(resolve, timeoutMs)
    }),
  ]).catch(() => {})
  if (hasPendingUndoableDeletes()) {
    // Persist unresolved keys so next launch can refresh/reconcile without replaying destructive deletes (P1-11).
    try {
      const unresolved = Array.from(getPendingDeleteKeys())
      if (unresolved.length > 0) {
        localStorage.setItem(
          UNVERIFIED_EXIT_DELETES_KEY,
          JSON.stringify({ keys: unresolved, at: Date.now() }),
        )
      }
    } catch {
      // Ignore storage quota/availability errors on shutdown
    }
  }
}

export function isPendingDelete(key: string): boolean {
  return pendingMap.has(key) || committingSet.has(key)
}

export function getPendingDeleteKeys(prefix?: string): Set<string> {
  const result = new Set<string>()
  for (const key of pendingMap.keys()) {
    if (!prefix || key.startsWith(prefix)) {
      result.add(key)
    }
  }
  for (const key of committingSet) {
    if (!prefix || key.startsWith(prefix)) {
      result.add(key)
    }
  }
  return result
}

export function subscribePendingDeletes(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => {
    void flushUndoableDeletes()
  })
}
