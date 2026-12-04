import { useEffect, useMemo, useReducer, useRef } from 'react'
import type { AccountInfo } from '../lib/types'

export function useProjectPins(account: AccountInfo | undefined) {
  const prefix = 'xw.sidebar.projectPins.' + JSON.stringify([account?.serverUrl, account?.account]) + '.'
  const unsaved = useRef(new Map<string, boolean>())
  const [revision, refresh] = useReducer((n: number) => n + 1, 0)
  useEffect(() => {
    function onStorage(event: StorageEvent) {
      if (event.key === null || event.key.startsWith(prefix)) {
        if (event.key === null) unsaved.current.clear()
        else unsaved.current.delete(event.key)
        refresh()
      }
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [prefix])
  const pinned = useMemo(() => {
    const keys = new Set<string>()
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i)
        if (key?.startsWith(prefix)) keys.add(key.slice(prefix.length))
      }
    } catch { /* Fall back to this window's preferences. */ }
    for (const [key, value] of unsaved.current) {
      if (!key.startsWith(prefix)) continue
      if (value) keys.add(key.slice(prefix.length))
      else keys.delete(key.slice(prefix.length))
    }
    return keys
  }, [prefix, revision])

  function toggle(projectKey: string) {
    const key = prefix + projectKey
    const value = !pinned.has(projectKey)
    try {
      if (value) localStorage.setItem(key, '1')
      else localStorage.removeItem(key)
      unsaved.current.delete(key)
    } catch {
      unsaved.current.set(key, value)
    }
    refresh()
  }
  return { pinned, toggle }
}
