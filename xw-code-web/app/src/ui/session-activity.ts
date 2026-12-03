import type { AccountInfo } from '../lib/types.js'

export const sessionActivityKey = (hostId: string, sessionId: string) => JSON.stringify([hostId, sessionId])

/** Track observed turns across host switches and reloads of this client window. */
export class SessionActivity {
  private running = new Set<string>()
  private unread = new Set<string>()
  private readonly listeners = new Set<() => void>()
  private readonly storageKey?: string

  constructor(account: AccountInfo | undefined, mock: boolean) {
    if (!account) return
    this.storageKey = JSON.stringify(['xw.session-activity.v1', mock, account.serverUrl, account.account])
    try {
      const raw = sessionStorage.getItem(this.storageKey)
      if (!raw) return
      const saved = JSON.parse(raw)
      if (Array.isArray(saved.running) && Array.isArray(saved.unread) &&
          [...saved.running, ...saved.unread].every(id => typeof id === 'string')) {
        this.running = new Set(saved.running)
        this.unread = new Set(saved.unread)
      }
    } catch { /* Keep activity in memory when storage is unavailable. */ }
  }

  snapshot = (): ReadonlySet<string> => this.unread
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private save() {
    if (!this.storageKey) return
    try {
      if (this.running.size + this.unread.size === 0) sessionStorage.removeItem(this.storageKey)
      else sessionStorage.setItem(this.storageKey, JSON.stringify({running: [...this.running], unread: [...this.unread]}))
    } catch { /* The in-memory state is still current. */ }
  }

  observe(hostId: string, sessionId: string, running: boolean, reading: boolean) {
    const key = sessionActivityKey(hostId, sessionId)
    if (this.running.has(key) === running) return
    if (running) this.running.add(key)
    else this.running.delete(key)
    this.setUnread(key, !running && !reading)
    this.save()
  }

  read(hostId: string, sessionId: string) {
    if (this.setUnread(sessionActivityKey(hostId, sessionId), false)) this.save()
  }

  clear() {
    this.running.clear()
    this.unread = new Set()
    this.save()
    this.listeners.forEach(listener => listener())
  }

  forgetHost(hostId: string) {
    const prefix = JSON.stringify([hostId]).slice(0, -1) + ','
    for (const key of this.running) if (key.startsWith(prefix)) this.running.delete(key)
    this.unread = new Set([...this.unread].filter(key => !key.startsWith(prefix)))
    this.save()
    this.listeners.forEach(listener => listener())
  }

  private setUnread(key: string, unread: boolean): boolean {
    if (this.unread.has(key) === unread) return false
    this.unread = new Set(this.unread)
    if (unread) this.unread.add(key)
    else this.unread.delete(key)
    this.listeners.forEach(listener => listener())
    return true
  }
}
