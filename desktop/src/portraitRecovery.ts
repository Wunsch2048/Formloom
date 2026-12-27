import type { Data, Page, Side } from './types'
import { invoke } from '@tauri-apps/api/core'

type Workspace = { page: Page; project: string; side: Side }
type Portrait = { studio: Data; deliveryState?: string | null; deliveryIssue?: string | null; portrait_capacity_plan?: Data }
type Recovery = { serial?: number; page?: Page; workspace?: Workspace; workspaceSession?: string; cutoff?: number; activeAtClear?: string[]; clearedQueue?: string[]; selectedSections?: Record<string, string>; portraits: Record<string, Portrait> }
const key = 'formloom.webview-portrait-recovery'
const MAX_PORTRAIT_ENTRIES = 50

function prunePortraits(map: Record<string, Portrait>) {
  const keys = Object.keys(map)
  if (keys.length <= MAX_PORTRAIT_ENTRIES) return
  for (const oldKey of keys.slice(0, keys.length - MAX_PORTRAIT_ENTRIES)) {
    delete map[oldKey]
  }
}

function read(): Recovery {
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) || 'null')
    if (saved?.portraits) {
      prunePortraits(saved.portraits)
      return saved
    }
  } catch { /* A disabled storage area leaves recovery in memory. */ }
  return { portraits: {} }
}

const state = read()
export const recovery = state

export async function restorePortraitRecovery() {
  try {
    const saved = await invoke<Recovery | null>('portrait_checkpoint')
    if (saved?.portraits && (saved.serial ?? 0) >= (state.serial ?? 0)) {
      Object.assign(state, saved)
      prunePortraits(state.portraits)
    }
    if (!saved) {
      state.workspaceSession = undefined
      if (state.page === '06') state.page = undefined
    }
  } catch { /* A browser preview still has its own session storage. */ }
}

export async function savePortraitRecovery() {
  prunePortraits(state.portraits)
  state.serial = (state.serial ?? 0) + 1
  const payload = { ...state, portraits: { ...state.portraits } }
  try { sessionStorage.setItem(key, JSON.stringify(payload)) } catch { /* Keep the current view usable. */ }
  try { await invoke('portrait_checkpoint', { payload }) } catch { /* Session storage remains available on an older host. */ }
}

export function rememberPortraits(requests: { request: string; studio: Data }[]) {
  for (const { request, studio } of requests) {
    delete state.portraits[request]
    state.portraits[request] = { studio }
  }
  prunePortraits(state.portraits)
  return savePortraitRecovery()
}
