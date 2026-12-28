import type { AgentBackend, RemoteHostInfo, SessionInfo, WorkspaceInfo } from '../lib/types.js'
import { sameSnapshot } from '../lib/history-memory.js'
import { sameHost } from './host-connections.js'

// Priority items remain in their original positions and do not consume the
// ordinary page. Loading another page always reveals additional rows.
export function directoryPage<T>(rows: T[], limit: number, priority: (row: T) => boolean): T[] {
  if (rows.length <= limit) return rows
  let regular = 0
  return rows.filter(row => priority(row) || regular++ < limit)
}

// Most background refreshes are unchanged. Compare the rows in place so even
// a large multi-host catalog needs no serialized copies just to detect this.
export function replaceCatalogSource<T extends { backend?: AgentBackend }>(previous: T[], source: AgentBackend, incoming: T[]): T[] {
  let index = 0
  const unchanged = previous.every(item =>
    (item.backend ?? 'harness') !== source || sameSnapshot(item, incoming[index++]))
  if (unchanged && index === incoming.length) return previous
  const first = previous.findIndex(item => (item.backend ?? 'harness') === source)
  if (first < 0) return [...previous, ...incoming]
  return [...previous.slice(0, first), ...incoming, ...previous.slice(first).filter(item => (item.backend ?? 'harness') !== source)]
}

export type HostFilter = 'all' | string
export type SourceNotices = Partial<Record<AgentBackend, string>>

export interface CatalogSnapshot {
  host: RemoteHostInfo
  workspaces: WorkspaceInfo[]
  sessions: SessionInfo[]
}

// A reused device ID must not relabel the old pairing's workspace paths, even
// during the first render before its replacement has loaded a fresh catalog.
export function matchingCatalogs(catalogs: Record<string, CatalogSnapshot>, hosts: RemoteHostInfo[]) {
  let result = catalogs
  for (const host of hosts) {
    const snapshot = catalogs[host.deviceId]
    if (!snapshot || sameHost(host, snapshot.host)) continue
    if (result === catalogs) result = { ...catalogs }
    delete result[host.deviceId]
  }
  return result
}

export interface SessionGroup {
  key: string
  hostId: string
  hostName: string
  hostOnline: boolean
  workspaceId: string
  workspaceTitle: string
  sessionListLimit?: number
  workspacePath: string
  backend: AgentBackend
  sessions: SessionInfo[]
  latest: number
}

export function matchesClaudeDesktop(query: string): boolean {
  const name = query.trim().toLowerCase()
  return '桌面端'.includes(name) || 'claude desktop'.includes(name) || 'claude 桌面端'.includes(name)
}

function matchesQuery(
  session: SessionInfo,
  workspace: WorkspaceInfo | undefined,
  hostName: string,
  query: string,
): boolean {
  if (query === '') return true
  if (session.claudeDesktop && matchesClaudeDesktop(query)) return true
  return [session.title, workspace?.title ?? '未分组', hostName, workspace?.path, session.cwd, session.sessionId]
    .some(value => value?.toLowerCase().includes(query))
}

export function sessionWorkspace(session: SessionInfo, candidates: readonly WorkspaceInfo[]): WorkspaceInfo | undefined {
  const backend = session.backend ?? 'harness'
  return candidates.find(item => item.workspaceId === session.workspaceId && (item.backend ?? 'harness') === backend)
    // Older shared workspaces explicitly list sessions from several agents.
    ?? candidates.find(item => item.workspaceId === session.workspaceId && item.backend === undefined && item.sessionIds.includes(session.sessionId))
}

export type LiveCatalogChanges = Map<string, { title?: string; activity?: boolean }>

/** Merge directory metadata with the fields that changed while the read was in flight. */
export function reconcileSessionActivity(previous: SessionInfo[], incoming: SessionInfo[], changes?: LiveCatalogChanges): SessionInfo[] {
  const known = new Map(previous.map(row => [row.sessionId, row]))
  return incoming.map(row => {
    const prior = known.get(row.sessionId)
    const live = changes?.get(row.sessionId)
    if (live?.title !== undefined) row = { ...row, title: live.title }
    if (prior && live?.activity) {
      const updatedAt = (prior.updatedAt ?? 0) > (row.updatedAt ?? 0) ? prior.updatedAt : row.updatedAt
      row = { ...row, running: prior.running, blank: prior.blank, updatedAt }
    }
    // Once a real turn has been observed, an older snapshot cannot make it blank again.
    const blank = row.running || prior?.blank === false ? false : row.blank ?? prior?.blank
    if (blank === row.blank) return row
    if (prior?.blank === false && row.blank === true && (prior.updatedAt ?? 0) > (row.updatedAt ?? 0)) {
      return { ...row, blank, updatedAt: prior.updatedAt }
    }
    return { ...row, blank }
  })
}

/**
 * Merge the per-host catalog cache into renderable workspace groups.
 * `filter` is `'all'` (every cached host) or a single deviceId.
 */
export function buildSessionGroups(
  catalogs: Record<string, CatalogSnapshot>,
  filter: HostFilter,
  query: string,
  currentHostId: string | undefined,
): SessionGroup[] {
  const normalizedQuery = query.trim().toLowerCase()
  const snapshots =
    filter === 'all'
      ? Object.values(catalogs)
      : catalogs[filter] !== undefined
        ? [catalogs[filter]]
        : []

  const ordered = [...snapshots].sort((left, right) => {
    if (left.host.deviceId === currentHostId) return -1
    if (right.host.deviceId === currentHostId) return 1
    return left.host.name.localeCompare(right.host.name)
  })

  const groups = new Map<string, SessionGroup>()

  for (const snapshot of ordered) {
    const workspaces = new Map<string, WorkspaceInfo[]>()
    for (const workspace of snapshot.workspaces) {
      const candidates = workspaces.get(workspace.workspaceId)
      if (candidates) candidates.push(workspace)
      else workspaces.set(workspace.workspaceId, [workspace])
    }

    for (const session of snapshot.sessions) {
      const backend = session.backend ?? 'harness'
      const candidates = session.workspaceId === undefined ? undefined : workspaces.get(session.workspaceId)
      const workspace = candidates && sessionWorkspace(session, candidates)
      const title = workspace?.title ?? '未分组'
      if (!matchesQuery(session, workspace, snapshot.host.name, normalizedQuery)) continue
      const key = JSON.stringify([snapshot.host.deviceId, backend, workspace?.workspaceId ?? null])
      let group = groups.get(key)
      if (!group) {
        group = {
          key,
          hostId: snapshot.host.deviceId,
          hostName: snapshot.host.name,
          hostOnline: snapshot.host.online,
          workspaceId: workspace?.workspaceId ?? '__orphan',
          workspaceTitle: title,
          sessionListLimit: workspace?.sessionListLimit,
          workspacePath: workspace?.path ?? '',
          backend,
          sessions: [],
          latest: 0,
        }
        groups.set(key, group)
      }
      group.sessions.push(session)
      // A fresh thread belongs at the top of its folder, but creating the empty
      // thread is not activity that should move the folder itself.
      if (!session.blank || session.running) group.latest = Math.max(group.latest, session.updatedAt ?? 0)
    }
  }

  for (const group of groups.values()) {
    group.sessions.sort((left, right) => (right.updatedAt ?? 0) - (left.updatedAt ?? 0))
  }
  return [...groups.values()].sort((left, right) => {
    if (left.hostId === currentHostId && right.hostId !== currentHostId) return -1
    if (right.hostId === currentHostId && left.hostId !== currentHostId) return 1
    return right.latest - left.latest || left.key.localeCompare(right.key)
  })
}

/** Flatten groups into a session list (used for running/lookup needs). */
export function flattenGroups(groups: SessionGroup[]): SessionInfo[] {
  return groups.flatMap(group => group.sessions)
}
