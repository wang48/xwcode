import { useEffect, useRef, useState } from 'react'
import { readServerHealth } from '../lib/server-health'
import type { ConnectionState } from '../lib/types'

const relayLabels = {
  connected: '服务器在线',
  connecting: '正在检查服务器',
  error: '服务器不可达',
  idle: '未连接服务器',
}
type RelayState = keyof typeof relayLabels

export function useServerHealth(server: string | null | undefined, isMock: boolean, connection: ConnectionState) {
  const [sample, setSample] = useState<{ server: string; state: RelayState }>()
  const probe = useRef<((manual?: boolean) => void) | undefined>(undefined)
  const hostChanged = useRef(connection)
  const target = server === null ? undefined : server || (/^https?:$/.test(location.protocol) ? location.origin : undefined)
  useEffect(() => {
    if (!target || isMock) return
    const origin = target
    let active = true
    let pending: AbortController | undefined
    let next: number | undefined
    async function check(manual = false) {
      if (!active || pending || (!manual && document.hidden)) return
      window.clearTimeout(next)
      const controller = new AbortController()
      pending = controller
      const timeout = window.setTimeout(() => controller.abort(), 4500)
      if (manual) setSample({server: origin, state: 'connecting'})
      let state: RelayState = 'error'
      try {
        await readServerHealth(origin, controller.signal)
        state = 'connected'
      } catch { /* A network error, captive portal, or failed Relay cannot confirm reachability. */ }
      finally { window.clearTimeout(timeout) }
      if (!active || pending !== controller) return
      pending = undefined
      setSample({server: origin, state})
      next = window.setTimeout(check, state === 'connected' ? 30000 : 8000)
    }
    function offline() {
      pending?.abort()
      pending = undefined
      window.clearTimeout(next)
      setSample({server: origin, state: 'error'})
    }
    const checkVisible = () => { void check() }
    probe.current = check
    checkVisible()
    window.addEventListener('online', checkVisible)
    window.addEventListener('offline', offline)
    document.addEventListener('visibilitychange', checkVisible)
    return () => {
      active = false
      probe.current = undefined
      pending?.abort()
      window.clearTimeout(next)
      window.removeEventListener('online', checkVisible)
      window.removeEventListener('offline', offline)
      document.removeEventListener('visibilitychange', checkVisible)
    }
  }, [target, isMock])
  useEffect(() => {
    if (hostChanged.current === connection) return
    hostChanged.current = connection
    if (connection !== 'connecting') probe.current?.()
  }, [connection])
  const state: RelayState = !target ? 'idle' : isMock ? 'connected' : sample?.server === target ? sample.state : 'connecting'
  return { state, label: relayLabels[state], target, retry: () => probe.current?.(true) }
}

export type ServerHealth = ReturnType<typeof useServerHealth>
