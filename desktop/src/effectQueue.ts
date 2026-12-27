type Work = (isCurrent: () => boolean) => Promise<void>
const pending = new Map<string, { gen: number; task: Work }>()
const running = new Map<string, Promise<void>>()
const timers = new Map<string, ReturnType<typeof setTimeout>>()
const failures = new Map<string, unknown>()
const generations = new Map<string, number>()
const cancelListeners = new Map<string, Set<() => void>>()

function bumpGeneration(key: string) {
  const next = (generations.get(key) ?? 0) + 1
  generations.set(key, next)
  return next
}

export function effectGeneration(key: string) {
  return generations.get(key) ?? 0
}

export function onFaceEffectsCancel(key: string, listener: () => void): () => void {
  let set = cancelListeners.get(key)
  if (!set) {
    set = new Set()
    cancelListeners.set(key, set)
  }
  set.add(listener)
  return () => {
    set?.delete(listener)
    if (set && set.size === 0) cancelListeners.delete(key)
  }
}

export function clearFaceEffects(key: string) {
  bumpGeneration(key)
  clearTimeout(timers.get(key))
  timers.delete(key)
  pending.delete(key)
  failures.delete(key)
  const listeners = cancelListeners.get(key)
  if (listeners) {
    for (const fn of [...listeners]) {
      try {
        fn()
      } catch {
        /* ignore listener errors */
      }
    }
  }
}

export function clearProjectFaceEffects(project: string) {
  const prefix = project + '/'
  const keys = new Set<string>()
  for (const key of timers.keys()) if (key.startsWith(prefix)) keys.add(key)
  for (const key of pending.keys()) if (key.startsWith(prefix)) keys.add(key)
  for (const key of running.keys()) if (key.startsWith(prefix)) keys.add(key)
  for (const key of failures.keys()) if (key.startsWith(prefix)) keys.add(key)
  for (const key of cancelListeners.keys()) if (key.startsWith(prefix)) keys.add(key)
  for (const key of keys) clearFaceEffects(key)
}

export function draftFaceEffects(
  key: string,
  task: Work,
  onFailure: (e: unknown) => void,
) {
  const gen = bumpGeneration(key)
  failures.delete(key)
  pending.set(key, { gen, task })
  clearTimeout(timers.get(key))
  timers.set(
    key,
    setTimeout(() => {
      void flushFaceEffects(key).catch((e) => {
        if ((generations.get(key) ?? 0) === gen) onFailure(e)
      })
    }, 650),
  )
  return gen
}
// A page switch or Generate click can drain a pending slider gesture before the service reserves layers.
export async function flushFaceEffects(key: string): Promise<void> {
  clearTimeout(timers.get(key))
  timers.delete(key)
  const inFlight = running.get(key)
  if (inFlight) {
    try {
      await inFlight
    } catch (e) {
      if (!pending.has(key)) {
        failures.delete(key)
        throw e
      }
    }
    return flushFaceEffects(key)
  }
  const entry = pending.get(key)
  if (!entry) {
    if (failures.has(key)) {
      const err = failures.get(key)
      failures.delete(key)
      throw err
    }
    return
  }
  pending.delete(key)
  const { gen, task } = entry
  const isCurrent = () => (generations.get(key) ?? 0) === gen
  if (!isCurrent()) return
  const p = task(isCurrent)
  running.set(key, p)
  try {
    await p
    if (isCurrent()) failures.delete(key)
  } catch (e) {
    if (isCurrent() && !pending.has(key)) failures.set(key, e)
    throw e
  } finally {
    if (running.get(key) === p) running.delete(key)
  }
  if (pending.has(key)) await flushFaceEffects(key)
}

export async function finishFaceEffects(save: boolean, project?: string): Promise<void> {
  const includes = (key: string) => !project || key.startsWith(project + '/')
  const keys = [...new Set([...pending.keys(), ...running.keys(), ...failures.keys()])].filter(includes)
  if (save) {
    await Promise.all(keys.map(flushFaceEffects))
    return
  }
  for (const key of keys) {
    clearFaceEffects(key)
  }
  await Promise.allSettled(keys.map((key) => running.get(key)))
  for (const key of keys) {
    failures.delete(key)
  }
}

export const hasPendingFaceEffect = (key: string) =>
  pending.has(key) || running.has(key) || failures.has(key)

export const hasPendingFaceEffects = (project?: string) =>
  [...pending.keys(), ...running.keys(), ...failures.keys()].some((key) => !project || key.startsWith(project + '/'))
