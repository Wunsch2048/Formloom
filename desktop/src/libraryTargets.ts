import { useEffect, useState } from 'react'
import { api } from './api'

type Archive = { account: string; label: string; local_available: boolean }

// Never infer a destination from the order of accounts. A bound edit retains
// its source, even when the player has several independent saves.
export function useLibraryTarget(active: boolean, scope: string, bound = '') {
  const [state, setState] = useState<{
    scope: string; accounts: Archive[]; selected: string; error?: string
  }>()
  const [attempt, retry] = useState(0)
  const current = active && state?.scope === scope ? state : undefined
  useEffect(() => {
    setState(undefined)
    if (!active) return
    let live = true
    void api<Archive[]>('/vinyl-library/accounts').then(accounts => {
      if (!live) return
      const selected = bound || (accounts.length === 1 ? accounts[0].account : '')
      if (!accounts.length || (bound && !accounts.some(item => item.account === bound))) {
        throw Error('贴图库不可用，请核对保存位置')
      }
      setState({ scope, accounts, selected })
    }).catch(error => {
      if (live) setState({ scope, accounts: [], selected: '', error: String(error.message || error) })
    })
    return () => { live = false }
  }, [active, scope, bound, attempt])
  const accounts = current?.accounts ?? []
  return {
    accounts,
    target: accounts.find(item => item.account === current?.selected),
    select: (selected: string) => {
      if (!bound && current && accounts.some(item => item.account === selected))
        setState({ ...current, selected })
    },
    error: current?.error,
    retry: () => retry(value => value + 1),
  }
}
