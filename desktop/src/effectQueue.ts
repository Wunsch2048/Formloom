type Work = () => Promise<void>
const pending = new Map<string, Work>()
const running = new Map<string, Promise<void>>()
const timers = new Map<string, ReturnType<typeof setTimeout>>()
const failures = new Map<string, unknown>()
export function draftFaceEffects(
  key: string,
  task: Work,
  onFailure: (e: unknown) => void,
) {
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
    await inFlight
    return flushFaceEffects(key)
  }
  const task = pending.get(key)
  if (!task) {
    if (failures.has(key)) throw failures.get(key)
    return
  }
  pending.delete(key)
  const p = task()
  running.set(key, p)
  try {
    await p
    failures.delete(key)
  } catch (e) {
    failures.set(key, e)
    throw e
  } finally {
    running.delete(key)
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
    clearTimeout(timers.get(key))
    timers.delete(key)
    pending.delete(key)
    failures.delete(key)
  }
  await Promise.allSettled(keys.map((key) => running.get(key)))
}

export const hasPendingFaceEffects = (project?: string) =>
  [...pending.keys(), ...running.keys(), ...failures.keys()].some((key) => !project || key.startsWith(project + '/'))
