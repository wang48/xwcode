import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { CODEX_QUOTA_REFRESH_MS } from '../lib/account-quota'
import type { AccountQuota, AccountQuotaBackend, RemoteClient } from '../lib/types'

export function useAccountQuota(client: RemoteClient, backend: AccountQuotaBackend | undefined) {
  const scope = useMemo(() => ({ client, backend }), [client, backend])
  const sequence = useRef(0)
  const [response, setResponse] = useState<{
    scope: typeof scope; status: 'loading' | 'ready' | 'error'; value?: AccountQuota
  }>()
  const current = response?.scope === scope ? response : undefined
  const result = current?.value ?? (backend && client.cachedAccountQuota?.(backend))
  const loading = current ? current.status === 'loading' : !!backend && !result

  const readQuota = useCallback(async (force = false) => {
    const { client, backend } = scope
    if (!backend) return
    const id = ++sequence.current
    const cached = client.cachedAccountQuota?.(backend)
    setResponse(previous => ({ scope, status: 'loading', value: cached ?? (previous?.scope === scope ? previous.value : undefined) }))
    try {
      const options = force ? { force: true } : undefined
      const query = client.backendAccountQuota?.(backend, options)
      const value = await query ?? { status: 'unavailable', reason: 'unsupported-host' } as const
      if (sequence.current === id) setResponse({ scope, status: 'ready', value })
    } catch {
      if (sequence.current === id) setResponse(previous => ({ scope, status: 'error', value: previous?.scope === scope ? previous.value : cached }))
    }
  }, [scope])

  useEffect(() => {
    if (!backend) return
    let poll: number | undefined
    let refresh: number | undefined
    const visibleAndConnected = () => !document.hidden && client.getState() === 'connected'
    const cancelRefresh = () => { window.clearTimeout(refresh); refresh = undefined }
    const resume = () => {
      window.clearInterval(poll)
      cancelRefresh()
      if (!visibleAndConnected()) return
      void readQuota()
      if (backend === 'codex') {
        poll = window.setInterval(() => { if (visibleAndConnected()) void readQuota() }, CODEX_QUOTA_REFRESH_MS)
      }
    }
    const unsubscribe = client.onEvent(event => {
      if (event.type === 'quota-invalidated' && event.backend === backend) {
        sequence.current++
        if (visibleAndConnected() && refresh === undefined) refresh = window.setTimeout(() => {
          refresh = undefined
          if (visibleAndConnected()) void readQuota()
        }, 750)
      }
      if (event.type === 'state') {
        sequence.current++
        resume()
      }
      if (event.type === 'quota-updated' && event.backend === backend) {
        cancelRefresh()
        sequence.current++
        setResponse({ scope, status: 'ready', value: event.value })
      }
    })
    document.addEventListener('visibilitychange', resume)
    resume()
    return () => {
      document.removeEventListener('visibilitychange', resume)
      window.clearInterval(poll)
      cancelRefresh()
      sequence.current++
      unsubscribe()
    }
  }, [scope, client, backend, readQuota])

  return { result, loading, failed: current?.status === 'error', readQuota }
}
