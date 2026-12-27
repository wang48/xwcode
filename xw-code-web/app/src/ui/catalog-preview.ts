import type { RemoteHostInfo, SessionCatalog } from '../lib/types.js'

interface CacheScope {
  scopeKey: string
  readonly generation: string
  isCurrent(): boolean
}

const maxAge = 7 * 24 * 60 * 60 * 1000
const maxChars = 256 * 1024
const prefix = (scope: CacheScope) => JSON.stringify(['remote.catalog.v1', scope.scopeKey]) + '/'
const keyFor = (scope: CacheScope, host: RemoteHostInfo) =>
  prefix(scope) + JSON.stringify([scope.generation, host.deviceId, host.identityKey, host.membershipId])

export function readCatalogPreview(scope: CacheScope, host: RemoteHostInfo): (SessionCatalog & { savedAt: number }) | undefined {
  try {
    if (!scope.isCurrent()) return
    const key = keyFor(scope, host)
    const raw = localStorage.getItem(key)
    if (!raw) return
    const entry = raw.length <= maxChars && JSON.parse(raw)
    if (!Number.isFinite(entry?.savedAt) || Date.now() - entry.savedAt > maxAge ||
        !Array.isArray(entry.sessions) || !entry.sessions.every((s: SessionCatalog['sessions'][number]) =>
          typeof s?.sessionId === 'string' && typeof s.title === 'string') ||
        !Array.isArray(entry.workspaces) || !entry.workspaces.every((w: SessionCatalog['workspaces'][number]) =>
          typeof w?.workspaceId === 'string' && typeof w.title === 'string' && typeof w.path === 'string' && Array.isArray(w.sessionIds))) {
      localStorage.removeItem(key)
      return
    }
    return { sessions: entry.sessions, workspaces: entry.workspaces, savedAt: entry.savedAt }
  } catch { return undefined }
}

export function saveCatalogPreview(scope: CacheScope, host: RemoteHostInfo, catalog: SessionCatalog) {
  try {
    if (!scope.isCurrent()) return
    const sessions = [...catalog.sessions].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0)).slice(0, 600)
      .map(({ sessionId, workspaceId, title, updatedAt, historyRevision, backend, cwd, blank, pinned, claudeDesktop }) =>
        ({ sessionId, workspaceId, title: title.slice(0, 256), updatedAt, historyRevision, backend, cwd, blank, pinned, claudeDesktop }))
    const ids = new Set(sessions.map(s => s.sessionId))
    const workspaceIds = new Set(sessions.map(s => s.workspaceId))
    const workspaces = catalog.workspaces.filter(w => workspaceIds.has(w.workspaceId))
      .map(({ workspaceId, title, path, backend, sessionIds }) =>
        ({ workspaceId, title, path, backend, sessionIds: sessionIds.filter(id => ids.has(id)) }))
    const value = JSON.stringify({ savedAt: Date.now(), sessions, workspaces })
    const key = keyFor(scope, host)
    if (value.length > maxChars) { localStorage.removeItem(key); return }
    const others = Object.keys(localStorage).filter(k => k !== key && k.startsWith(prefix(scope)))
    if (others.length >= 3) {
      others.sort((a, b) => JSON.parse(localStorage.getItem(a) || '{}').savedAt - JSON.parse(localStorage.getItem(b) || '{}').savedAt)
      for (const old of others.slice(0, -2)) localStorage.removeItem(old)
    }
    localStorage.setItem(key, value)
  } catch { /* The live directory remains available when storage is full or disabled. */ }
}

export function clearCatalogPreviews(scope: CacheScope) {
  try {
    for (const key of Object.keys(localStorage)) if (key.startsWith(prefix(scope))) localStorage.removeItem(key)
  } catch { /* Storage may be disabled. */ }
}
