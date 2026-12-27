import { useEffect, useRef, useState } from 'react'
import { api } from './api'

type Archive = { account: string; label: string; local_available: boolean }

// Never infer a destination from the order of accounts. A bound edit retains
// its source, even when the player has several independent saves.
export function useLibraryTarget(active: boolean, scope: string, bound = '') {
  const [state, setState] = useState<{
    scope: string; bound: string; accounts: Archive[]; selected: string; error?: string
  }>()
  const rememberedRef = useRef<Record<string, string>>({})
  const [attempt, retry] = useState(0)
  const current = state?.scope === scope && state?.bound === bound ? state : undefined
  useEffect(() => {
    if (!active) {
      setState(undefined)
      return
    }
    let live = true
    void api<Archive[]>('/vinyl-library/accounts').then(accounts => {
      if (!live) return
      if (!accounts.length || (bound && !accounts.some(item => item.account === bound))) {
        throw Error('贴图库不可用，请核对保存位置')
      }
      const remembered = rememberedRef.current[scope] || ''
      const selected =
        bound ||
        (remembered && accounts.some(item => item.account === remembered) ? remembered : '') ||
        (accounts.length === 1 ? accounts[0].account : '')
      setState({ scope, bound, accounts, selected })
    }).catch(error => {
      if (live) setState({ scope, bound, accounts: [], selected: '', error: String(error.message || error) })
    })
    return () => { live = false }
  }, [active, scope, bound, attempt])
  const accounts = current?.accounts ?? []
  return {
    accounts,
    target: accounts.find(item => item.account === current?.selected),
    select: (selected: string) => {
      if (!bound && current && accounts.some(item => item.account === selected)) {
        rememberedRef.current[scope] = selected
        setState({ ...current, selected })
      }
    },
    error: current?.error,
    retry: () => retry(value => value + 1),
  }
}
