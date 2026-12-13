type Work = () => Promise<void>
const pending = new Map<string, Work>()
const running = new Map<string, Promise<void>>()
const timers = new Map<string, ReturnType<typeof setTimeout>>()
const failures = new Map<string, unknown>()
const generations = new Map<string, number>()

function bumpGeneration(key: string) {
  const next = (generations.get(key) ?? 0) + 1
  generations.set(key, next)
  return next
}

export function clearFaceEffects(key: string) {
  bumpGeneration(key)
  clearTimeout(timers.get(key))
  timers.delete(key)
  pending.delete(key)
  failures.delete(key)
}

export function draftFaceEffects(
  key: string,
  task: Work,
  onFailure: (e: unknown) => void,
) {
  bumpGeneration(key)
  failures.delete(key)
  pending.set(key, task)
  clearTimeout(timers.get(key))
  timers.set(
    key,
    setTimeout(() => {
      void flushFaceEffects(key).catch(onFailure)
    }, 650),
  )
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
  const task = pending.get(key)
  if (!task) {
    if (failures.has(key)) {
      const err = failures.get(key)
      failures.delete(key)
      throw err
    }
    return
  }
  pending.delete(key)
  const gen = generations.get(key) ?? 0
  const p = task()
  running.set(key, p)
  try {
    await p
    if ((generations.get(key) ?? 0) === gen) failures.delete(key)
  } catch (e) {
    if ((generations.get(key) ?? 0) === gen && !pending.has(key)) failures.set(key, e)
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

export const hasPendingFaceEffects = (project?: string) =>
  [...pending.keys(), ...running.keys(), ...failures.keys()].some((key) => !project || key.startsWith(project + '/'))
