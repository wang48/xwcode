import type { AgentBackend, RemoteHostInfo, SessionCatalog, SessionInfo } from './types.js'

/** Local sidebar choices for sources without a corresponding Host operation. */
export class SessionPreferences {
  private readonly prefix: string

  constructor(server: string, account: string, host: RemoteHostInfo) {
    this.prefix = 'xw.sidebar.v1.' + JSON.stringify([server, account, host.deviceId, host.identityKey, host.membershipId]) + '.'
  }

  private key(backend: AgentBackend, field: 'pin' | 'archive') {
    return this.prefix + backend + '.' + field + '.'
  }

  setPinned(backend: AgentBackend, sessionId: string, pinned: boolean) {
    try {
      // Each setting has its own key so concurrent tabs can update distinct rows.
      localStorage.setItem(this.key(backend, 'pin') + sessionId, pinned ? '1' : '0')
    } catch {
      throw new Error('无法保存此设备的置顶设置，请检查浏览器存储。')
    }
  }

  setArchived(backend: AgentBackend, sessionId: string, archived: boolean, title?: string) {
    const key = this.key(backend, 'archive') + sessionId
    try {
      if (archived) localStorage.setItem(key, title || sessionId)
      else localStorage.removeItem(key)
    } catch {
      throw new Error('无法保存此设备的归档设置，请检查浏览器存储。')
    }
  }

  archived(backend: AgentBackend): SessionInfo[] {
    const prefix = this.key(backend, 'archive')
    const sessions: SessionInfo[] = []
    try {
      for (let index = 0; index < localStorage.length; index++) {
        const key = localStorage.key(index)
        if (!key?.startsWith(prefix)) continue
        const sessionId = key.slice(prefix.length)
        if (sessionId) sessions.push({backend, sessionId, title:localStorage.getItem(key) || sessionId})
      }
    } catch {
      throw new Error('无法读取此设备的归档记录，请检查浏览器存储。')
    }
    return sessions
  }

  apply(backend: AgentBackend, catalog: SessionCatalog): SessionCatalog {
    const pins = this.key(backend, 'pin')
    const archives = this.key(backend, 'archive')
    const hidden = new Set<string>()
    const sessions: SessionInfo[] = []
    try {
      for (const session of catalog.sessions) {
        if (localStorage.getItem(archives + session.sessionId) !== null) {
          hidden.add(session.sessionId)
          continue
        }
        const pin = localStorage.getItem(pins + session.sessionId)
        sessions.push(pin === null ? session : {...session, pinned:pin === '1'})
      }
    } catch {
      // Private browsing can disable storage. Host conversations remain available.
      return catalog
    }
    const workspaces = hidden.size === 0 ? catalog.workspaces : catalog.workspaces.map(workspace => ({
      ...workspace, sessionIds:workspace.sessionIds.filter(id => !hidden.has(id)),
    }))
    return {sessions, workspaces}
  }
}
