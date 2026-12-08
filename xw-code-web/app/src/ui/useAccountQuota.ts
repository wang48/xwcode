import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { AccountQuota, AccountQuotaBackend, RemoteClient } from '../lib/types'

export function useAccountQuota(client: RemoteClient, backend: AccountQuotaBackend | undefined, sessionId?: string) {
  const scope = useMemo(() => ({ client, backend, sessionId }), [client, backend, sessionId])
  const sequence = useRef(0)
  const [response, setResponse] = useState<{
    scope: typeof scope; status: 'loading' | 'ready' | 'error'; value?: AccountQuota
  }>()
  const current = response?.scope === scope ? response : undefined
  const result = current?.value ?? (backend && client.cachedAccountQuota?.(backend))
  const loading = current ? current.status === 'loading' : !!backend && !result

  const readQuota = useCallback(async (force = false) => {
    const { client, backend, sessionId } = scope
    if (!backend) return
    const id = ++sequence.current
    const cached = client.cachedAccountQuota?.(backend)
    setResponse({ scope, status: 'loading', value: cached })
    try {
      const options = force ? { force: true } : undefined
      const query = sessionId ? client.accountQuota?.(sessionId, options) : client.backendAccountQuota?.(backend, options)
      const value = await query ?? { status: 'unavailable', reason: 'unsupported-host' } as const
      if (sequence.current === id) setResponse({ scope, status: 'ready', value })
    } catch {
      if (sequence.current === id) setResponse({ scope, status: 'error', value: cached })
    }
  }, [scope])

  useEffect(() => {
    if (!backend) return
    const unsubscribe = client.onEvent(event => {
      if (event.type === 'quota-invalidated' && event.backend === backend) void readQuota()
      if (event.type === 'state' && event.state === 'connected') void readQuota()
      if (event.type === 'quota-updated' && event.backend === backend) {
        sequence.current++
        setResponse({ scope, status: 'ready', value: event.value })
      }
    })
    void readQuota()
    return () => {
      sequence.current++
      unsubscribe()
    }
  }, [scope, client, backend, readQuota])

  return { result, loading, failed: current?.status === 'error', readQuota }
}
