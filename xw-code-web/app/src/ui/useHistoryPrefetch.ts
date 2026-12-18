import { useEffect, useRef } from 'react'
import type { RemoteClient, SessionInfo } from '../lib/types'
import type { SessionHistoryCache } from './session-history-cache'
import { backendOf } from './backend'
import { isSessionUnavailable } from '../lib/errors'

/** Warm the newest two chats per backend using one passive request at a time. */
export function useHistoryPrefetch(client: RemoteClient, cache: SessionHistoryCache | undefined,
  host: string | undefined, sessions: SessionInfo[], selected: string | undefined, enabled: boolean) {
  const state = useRef({ sessions, selected })
  state.current = { sessions, selected }
  const wake = useRef<() => void>(undefined)
  useEffect(() => {
    if (!enabled || !host || !cache || !client.previewHistory) return
    const network = (navigator as Navigator & {connection?: {saveData?: boolean}}).connection
    if (network?.saveData) return
    const fetchPage = client.previewHistory.bind(client)
    const done = new Map<string, string>()
    const retryAt = new Map<string, number>()
    const lastStarted = new Map<string, number>()
    let stopped = false
    let current: { id: string; controller: AbortController } | undefined
    const revision = (s: SessionInfo) => JSON.stringify([s.updatedAt, s.running, s.historyRevision])
    function candidates() {
      const list = state.current.sessions.filter(row => !row.blank && row.updatedAt && row.sessionId !== state.current.selected)
      list.sort((a, b) => b.updatedAt! - a.updatedAt!)
      return (['codex', 'harness'] as const).flatMap(source => list.filter(s => backendOf(s) === source).slice(0, 2))
    }
    const run = async () => {
      if (current && (current.id === state.current.selected || document.hidden)) current.controller.abort()
      if (stopped || current || document.hidden || !cache.isCurrent()) return
      const rows = candidates()
      for (const id of retryAt.keys()) if (!rows.some(row => row.sessionId === id)) retryAt.delete(id)
      for (const id of lastStarted.keys()) if (!rows.some(row => row.sessionId === id)) lastStarted.delete(id)
      const now = Date.now()
      const row = rows.find(s => done.get(s.sessionId) !== revision(s) && (retryAt.get(s.sessionId) ?? 0) <= now &&
        (!s.running || (lastStarted.get(s.sessionId) ?? 0) + 8000 <= now))
      if (!row) return
      const id = row.sessionId
      const stamp = revision(row)
      const observedAt = Date.now()
      lastStarted.set(id, observedAt)
      const controller = new AbortController()
      current = { id, controller }
      try {
        const messages = id.startsWith('codex:')
          ? await fetchPage(id, controller.signal, { indexedOnly: true })
          : await fetchPage(id, controller.signal)
        if (stopped || controller.signal.aborted || id === state.current.selected) return
        const latest = state.current.sessions.find(s => s.sessionId === id)
        if (!latest || revision(latest) !== stamp) return
        if (messages.length) cache.writePreview(host, id, messages, observedAt)
        done.delete(id)
        done.set(id, stamp)
        const oldest = done.keys().next()
        if (done.size > 12 && !oldest.done) done.delete(oldest.value)
      } catch (error) {
        if (!stopped && !controller.signal.aborted) {
          if (isSessionUnavailable(error)) cache.forget(host, id)
          retryAt.set(id, Date.now() + 60_000)
        }
      } finally {
        current = undefined
        if (!stopped) void run()
      }
    }
    const schedule = () => { void run() }
    wake.current = schedule
    schedule()
    document.addEventListener('visibilitychange', schedule)
    return () => {
      stopped = true
      current?.controller.abort()
      wake.current = undefined
      document.removeEventListener('visibilitychange', schedule)
    }
  }, [client, cache, host, enabled])
  useEffect(() => { wake.current?.() }, [sessions, selected])
}
