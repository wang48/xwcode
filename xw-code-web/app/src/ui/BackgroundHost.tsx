import { useEffect } from 'react'
import type { AgentBackend, RemoteClient, RemoteHostInfo, SessionCatalog } from '../lib/types.js'
import { isBackgroundBrowserTab } from '../lib/page-visibility.js'
import type { SessionActivity } from './session-activity.js'
import { draftHostScope } from './prompt-draft.js'

interface Props {
  host: RemoteHostInfo
  client: RemoteClient
  activity: SessionActivity
  sources: AgentBackend[]
  onCatalog: (host: RemoteHostInfo, source: AgentBackend, catalog: SessionCatalog) => void
}

// Inactive channels only follow the directory. Never select a thread, poll
// its history or take input ownership on behalf of an inactive window.
export function BackgroundHost({ host, client, activity, sources, onCatalog }: Props) {
  useEffect(() => {
    activity.bindHost(host.deviceId, draftHostScope(host))
    let stopped = false
    let available: AgentBackend[] | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    const pending = new Set<AgentBackend>()
    const read = async (source: AgentBackend) => {
      if (pending.has(source)) return
      pending.add(source)
      try {
        const result = await client.listBackendCatalog(source)
        if (stopped || client.getState() !== 'connected') return
        activity.observeCatalog(host.deviceId, source, result.sessions)
        for (const row of result.sessions) {
          if (row.running !== undefined) activity.observe(host.deviceId, row.sessionId, row.running, false)
        }
        onCatalog(host, source, result)
      } catch { /* Keep the last successful catalog until the next refresh. */ }
      finally { pending.delete(source) }
    }
    const sync = async () => {
      if (stopped || isBackgroundBrowserTab()) return
      if (!available) {
        try {
          const backends = await client.agentBackends()
          if (stopped || client.getState() !== 'connected') return
          available = backends.filter(b => b.available && sources.includes(b.backend)).map(b => b.backend)
          // A stopped Desktop-only backend will never produce a fresh list.
          if (backends.some(b => b.backend === 'claude' && !b.available) && client.hostRuntimeCapabilities?.()?.claudeDesktop === 'unsupported') {
            onCatalog(host, 'claude', { workspaces: [], sessions: [] })
          }
        } catch { return }
      }
      if (!stopped) available.forEach(source => void read(source))
    }
    const unsubscribe = client.onEvent(event => {
      if (event.type === 'codex/ready' && sources.includes('codex')) {
        available = undefined
        void sync()
        return
      }
      if (event.type !== 'catalog/changed' || !sources.includes(event.backend) || timer !== undefined) return
      timer = setTimeout(() => { timer = undefined; void sync() }, 800)
    })
    const interval = setInterval(sync, 15000)
    document.addEventListener('visibilitychange', sync)
    void sync()
    return () => {
      stopped = true
      unsubscribe()
      clearInterval(interval)
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', sync)
    }
  }, [host, client, activity, sources, onCatalog])
  return null
}
