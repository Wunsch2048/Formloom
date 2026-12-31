export type ToastTone = 'neutral' | 'success' | 'warn' | 'error'

export type ToastAction = {
  label: string
  onClick: () => void | Promise<void>
}

export type ToastInput = {
  id?: string
  text: string
  detail?: string
  tone?: ToastTone
  durationMs?: number
  action?: ToastAction
  showProgress?: boolean
  onExpire?: () => void
}

export type ToastItem = {
  id: string
  text: string
  detail?: string
  tone: ToastTone
  durationMs: number
  createdAt: number
  remainingMs: number
  action?: ToastAction
  showProgress: boolean
  exiting?: boolean
}

type ToastRecord = {
  item: ToastItem
  onExpire?: () => void
  timerId: ReturnType<typeof setTimeout> | null
  exitTimerId: ReturnType<typeof setTimeout> | null
  startedAt: number | null
  lastPushedAt: number
  expiredFired: boolean
}

const MAX_ACTIVE_TOASTS = 5
const DEDUPE_WINDOW_MS = 600
const EXIT_ANIMATION_MS = 180

const ERROR_PATTERN = /(失败|无法|错误|冲突|异常|超时|损坏)/
const WARN_PATTERN = /(请先|注意|警告|暂不可用|已取消|已跳过|超出)/
const SUCCESS_PATTERN =
  /(已保存|已完成|已删除|已移除|已导出|已复制|已写入|已重命名|已还原|已撤销|已同步|已清理|已切换)/

let idSeq = 0
let stackPaused = false
const records: ToastRecord[] = []
let snapshot: ToastItem[] = []
const listeners = new Set<(items: ToastItem[]) => void>()

function rebuildSnapshot(): void {
  snapshot = records.map((rec) => rec.item)
}

function emit(): void {
  rebuildSnapshot()
  const current = snapshot
  for (const listener of Array.from(listeners)) {
    try {
      listener(current)
    } catch {
      // 忽略单个订阅者异常，确保通知总线稳定
    }
  }
}

function defaultDurationFor(tone: ToastTone, hasAction: boolean): number {
  if (hasAction) return 5000
  if (tone === 'error') return 4600
  if (tone === 'warn') return 3800
  return 3000
}

function clearRecordTimer(rec: ToastRecord): void {
  if (rec.timerId !== null) {
    clearTimeout(rec.timerId)
    rec.timerId = null
  }
}

function clearRecordExitTimer(rec: ToastRecord): void {
  if (rec.exitTimerId !== null) {
    clearTimeout(rec.exitTimerId)
    rec.exitTimerId = null
  }
}

function removeRecordImmediately(id: string): void {
  const idx = records.findIndex((r) => r.item.id === id)
  if (idx === -1) return
  const [removed] = records.splice(idx, 1)
  clearRecordTimer(removed)
  clearRecordExitTimer(removed)
  emit()
}

function fireExpireCallback(rec: ToastRecord): void {
  if (rec.expiredFired) return
  rec.expiredFired = true
  const cb = rec.onExpire
  rec.onExpire = undefined
  if (cb) {
    try {
      cb()
    } catch {
      // 防止业务回调同步抛出异常破坏总线状态
    }
  }
}

function handleExpire(id: string): void {
  const rec = records.find((r) => r.item.id === id)
  if (!rec || rec.item.exiting || rec.expiredFired) return
  clearRecordTimer(rec)
  rec.startedAt = null
  rec.item = { ...rec.item, remainingMs: 0 }
  beginDismiss(rec, false)
  fireExpireCallback(rec)
}

function startRecordTimer(rec: ToastRecord): void {
  clearRecordTimer(rec)
  if (rec.item.exiting || stackPaused) {
    rec.startedAt = null
    return
  }
  const duration = rec.item.durationMs
  if (!Number.isFinite(duration) || duration <= 0) {
    rec.startedAt = null
    return
  }
  const delay = Math.max(0, rec.item.remainingMs)
  if (delay === 0) {
    handleExpire(rec.item.id)
    return
  }
  rec.startedAt = Date.now()
  rec.timerId = setTimeout(() => {
    handleExpire(rec.item.id)
  }, delay)
}

function pauseRecordTimer(rec: ToastRecord, now: number): void {
  clearRecordTimer(rec)
  if (rec.startedAt !== null) {
    const elapsed = Math.max(0, now - rec.startedAt)
    rec.item = {
      ...rec.item,
      remainingMs: Math.max(0, rec.item.remainingMs - elapsed),
    }
    rec.startedAt = null
  }
}

function beginDismiss(rec: ToastRecord, triggerExpire: boolean): void {
  if (rec.item.exiting) return
  clearRecordTimer(rec)
  rec.startedAt = null
  rec.item = { ...rec.item, exiting: true }
  emit()

  clearRecordExitTimer(rec)
  rec.exitTimerId = setTimeout(() => {
    removeRecordImmediately(rec.item.id)
  }, EXIT_ANIMATION_MS)

  if (triggerExpire) {
    fireExpireCallback(rec)
  }
}

function enforceActiveCapacity(): void {
  let activeCount = 0
  for (const rec of records) {
    if (!rec.item.exiting) activeCount += 1
  }
  if (activeCount <= MAX_ACTIVE_TOASTS) return

  // 从最早的条目开始（数组末尾），仅移除无 action 的非撤销通知
  for (let i = records.length - 1; i >= 0 && activeCount > MAX_ACTIVE_TOASTS; i -= 1) {
    const candidate = records[i]
    if (candidate.item.exiting || candidate.item.action) continue
    activeCount -= 1
    beginDismiss(candidate, false)
  }
}

export function inferToastTone(text: string): ToastTone {
  const trimmed = text.trim()
  if (!trimmed) return 'neutral'
  if (ERROR_PATTERN.test(trimmed)) return 'error'
  if (WARN_PATTERN.test(trimmed)) return 'warn'
  if (SUCCESS_PATTERN.test(trimmed)) return 'success'
  return 'neutral'
}

export function pushToast(input: string | ToastInput): string {
  const normalized: ToastInput =
    typeof input === 'string' ? { text: input } : input
  const text = String(normalized.text ?? '').trim()
  if (!text) return ''

  const detail =
    typeof normalized.detail === 'string' && normalized.detail.trim()
      ? normalized.detail.trim()
      : undefined
  const tone: ToastTone = normalized.tone ?? inferToastTone(text)
  const hasAction = Boolean(normalized.action)
  const durationMs =
    typeof normalized.durationMs === 'number'
      ? Math.max(0, normalized.durationMs)
      : defaultDurationFor(tone, hasAction)
  const showProgress =
    normalized.showProgress ?? (hasAction && durationMs > 0)
  const now = Date.now()

  // 1) 若指定了已存在的 id，原地更新并重置倒计时
  if (normalized.id) {
    const existingIdx = records.findIndex((r) => r.item.id === normalized.id)
    if (existingIdx !== -1) {
      const existing = records[existingIdx]
      clearRecordTimer(existing)
      clearRecordExitTimer(existing)
      existing.expiredFired = false
      existing.onExpire = normalized.onExpire
      existing.lastPushedAt = now
      existing.startedAt = null
      existing.item = {
        id: existing.item.id,
        text,
        detail,
        tone,
        durationMs,
        createdAt: now,
        remainingMs: durationMs,
        action: normalized.action,
        showProgress,
        exiting: false,
      }
      if (existingIdx !== 0) {
        records.splice(existingIdx, 1)
        records.unshift(existing)
      }
      startRecordTimer(existing)
      emit()
      return existing.item.id
    }
  }

  // 2) 短时间内（600ms 内）完全相同的无 action 文本去重并刷新计时
  if (!hasAction && !normalized.id) {
    const dupIdx = records.findIndex(
      (r) =>
        !r.item.exiting &&
        !r.item.action &&
        r.item.text === text &&
        r.item.detail === detail &&
        now - r.lastPushedAt <= DEDUPE_WINDOW_MS,
    )
    if (dupIdx !== -1) {
      const dup = records[dupIdx]
      clearRecordTimer(dup)
      dup.expiredFired = false
      dup.onExpire = normalized.onExpire ?? dup.onExpire
      dup.lastPushedAt = now
      dup.startedAt = null
      dup.item = {
        ...dup.item,
        tone,
        durationMs,
        createdAt: now,
        remainingMs: durationMs,
        showProgress,
      }
      if (dupIdx !== 0) {
        records.splice(dupIdx, 1)
        records.unshift(dup)
      }
      startRecordTimer(dup)
      emit()
      return dup.item.id
    }
  }

  // 3) 创建新记录并置于顶部（index 0）
  const id = normalized.id || `fl-toast-${now}-${++idSeq}`
  const rec: ToastRecord = {
    item: {
      id,
      text,
      detail,
      tone,
      durationMs,
      createdAt: now,
      remainingMs: durationMs,
      action: normalized.action,
      showProgress,
      exiting: false,
    },
    onExpire: normalized.onExpire,
    timerId: null,
    exitTimerId: null,
    startedAt: null,
    lastPushedAt: now,
    expiredFired: false,
  }

  records.unshift(rec)
  enforceActiveCapacity()
  startRecordTimer(rec)
  emit()
  return id
}

export function dismissToast(
  id: string,
  options?: { triggerExpire?: boolean },
): void {
  if (!id) return
  const rec = records.find((r) => r.item.id === id)
  if (!rec) return
  beginDismiss(rec, Boolean(options?.triggerExpire))
}

export function clearToasts(): void {
  if (records.length === 0) return
  for (const rec of records) {
    clearRecordTimer(rec)
    clearRecordExitTimer(rec)
    rec.onExpire = undefined
  }
  records.length = 0
  stackPaused = false
  emit()
}

export function setToastStackPaused(paused: boolean): void {
  if (stackPaused === paused) return
  stackPaused = paused
  const now = Date.now()
  if (paused) {
    for (const rec of records) {
      if (!rec.item.exiting) {
        pauseRecordTimer(rec, now)
      }
    }
    emit()
  } else {
    const expiredIds: string[] = []
    for (const rec of records) {
      if (rec.item.exiting) continue
      if (
        Number.isFinite(rec.item.durationMs) &&
        rec.item.durationMs > 0 &&
        rec.item.remainingMs <= 0
      ) {
        expiredIds.push(rec.item.id)
      } else {
        startRecordTimer(rec)
      }
    }
    emit()
    for (const id of expiredIds) {
      handleExpire(id)
    }
  }
}

export function getToasts(): ToastItem[] {
  return snapshot
}

export function subscribeToasts(
  listener: (items: ToastItem[]) => void,
): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
