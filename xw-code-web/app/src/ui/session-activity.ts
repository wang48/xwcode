import type { AccountInfo, AgentBackend, SessionInfo } from '../lib/types.js'

export const sessionActivityKey = (hostId: string, sessionId: string) => JSON.stringify([hostId, sessionId])

export type ReadPosition = Pick<SessionInfo, 'historyRevision' | 'updatedAt'>

function alreadyRead(row: ReadPosition, read: ReadPosition | undefined) {
  if (!read) return false
  if (row.historyRevision && read.historyRevision) {
    // DSH sequence numbers and desktop item ordinals are monotonic within a
    // pairing. Opaque revisions from other Hosts only support equality.
    const revision = row.historyRevision, seen = read.historyRevision
    if (revision === seen) return true
    return /^(0|[1-9]\d*)$/.test(revision) && /^(0|[1-9]\d*)$/.test(seen) &&
      Number.isSafeInteger(Number(revision)) && Number.isSafeInteger(Number(seen)) && Number(revision) < Number(seen)
  }
  return row.updatedAt !== undefined && read.updatedAt !== undefined && row.updatedAt <= read.updatedAt
}

/** Track observed turns across host switches and reloads of this client window. */
export class SessionActivity {
  private readonly pairings = new Map<string, string>()
  private catalogs = new Map<string, Map<string, SessionInfo>>()
  private running = new Set<string>()
  private unread = new Set<string>()
  // Directory reads can lag behind a displayed transcript or temporarily omit
  // a row. Retain only recent cursors, never the messages or entire directory.
  private readonly readPositions = new Map<string, ReadPosition>()
  // A directory update may precede the transcript it describes. Neither a
  // focus event nor a running → idle transition proves that update was seen.
  private readonly pendingPositions = new Map<string, ReadPosition>()
  private readonly listeners = new Set<() => void>()
  private readonly storageKey?: string

  constructor(account: AccountInfo | undefined, mock: boolean) {
    if (!account) return
    this.storageKey = JSON.stringify(['xw.session-activity.v1', mock, account.serverUrl, account.account])
    try {
      const raw = sessionStorage.getItem(this.storageKey)
      if (!raw) return
      const saved = JSON.parse(raw)
      // Old unscoped badges cannot be attributed to the current pairing.
      if (saved.pairings && Array.isArray(saved.running) && Array.isArray(saved.unread) &&
          [...saved.running, ...saved.unread].every(id => typeof id === 'string')) {
        for (const [id, pairing] of Object.entries(saved.pairings)) {
          if (typeof pairing === 'string') this.pairings.set(id, pairing)
        }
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
      else sessionStorage.setItem(this.storageKey, JSON.stringify({
        pairings: Object.fromEntries(this.pairings), running: [...this.running], unread: [...this.unread],
      }))
    } catch { /* The in-memory state is still current. */ }
  }

  bindHost(hostId: string, pairing: string) {
    const previous = this.pairings.get(hostId)
    if (previous !== undefined && previous !== pairing) this.forgetHost(hostId)
    this.pairings.set(hostId, pairing)
  }

  observe(hostId: string, sessionId: string, running: boolean, reading: boolean) {
    const key = sessionActivityKey(hostId, sessionId)
    if (this.running.has(key) === running) return
    if (running) this.running.add(key)
    else this.running.delete(key)
    if (!running) this.setUnread(key, !reading || this.pendingPositions.has(key))
    this.save()
  }

  // A whole turn can begin and finish between catalog reads. The journal
  // revision (or old Hosts' updatedAt) still advances in that interval.
  observeCatalog(host: string, source: AgentBackend, rows: SessionInfo[], baseline?: SessionInfo[], savedAt?: number) {
    const key = JSON.stringify([host, source])
    const known = this.catalogs.get(key)
    const previous = known ?? (baseline
      ? new Map(baseline.map(row => [row.sessionId, row])) : undefined)
    this.catalogs.set(key, new Map(rows.map(row => [row.sessionId, row])))
    if (!previous) return
    const cutoff = savedAt ? Math.floor(savedAt / 1000) * 1000 : this.startedAt
    let changed = false
    for (const row of rows) {
      if (row.blank) continue
      const prior = previous.get(row.sessionId)
      // Opening a thread, renaming it or updating its settings may touch the
      // timestamp without appending anything to the journal.
      const advanced = row.historyRevision && prior?.historyRevision
        ? row.historyRevision !== prior.historyRevision
        : prior && row.title === prior.title && (row.updatedAt ?? 0) > (prior.updatedAt ?? 0)
      // A live directory is authoritative even when the Host clock differs.
      // A persisted directory may have been truncated to the most recent rows.
      const added = !prior && (known !== undefined || (row.updatedAt ?? 0) >= cutoff)
      if (advanced || added) {
        const id = sessionActivityKey(host, row.sessionId)
        if (alreadyRead(row, this.readPositions.get(id))) continue
        if ((row.historyRevision || row.updatedAt !== undefined) && !alreadyRead(row, this.pendingPositions.get(id))) {
          this.pendingPositions.set(id, { historyRevision: row.historyRevision, updatedAt: row.updatedAt })
        }
        if (this.unread.has(id)) continue
        if (!changed) this.unread = new Set(this.unread)
        this.unread.add(id)
        changed = true
      }
    }
    if (changed) {
      this.save()
      this.listeners.forEach(listener => listener())
    }
  }

  private readonly startedAt = Math.floor(Date.now() / 1000) * 1000

  catalogPosition(host: string, source: AgentBackend, sessionId: string): ReadPosition {
    const row = this.catalogs.get(JSON.stringify([host, source]))?.get(sessionId)
    return { historyRevision: row?.historyRevision, updatedAt: row?.updatedAt }
  }

  read(hostId: string, sessionId: string, position?: ReadPosition) {
    const id = sessionActivityKey(hostId, sessionId)
    const pending = this.pendingPositions.get(id)
    if (pending && position && !alreadyRead(pending, position)) return
    this.pendingPositions.delete(id)
    if (position && (position.historyRevision || position.updatedAt !== undefined) && !alreadyRead(position, this.readPositions.get(id))) {
      this.readPositions.delete(id)
      this.readPositions.set(id, { historyRevision: position.historyRevision, updatedAt: position.updatedAt })
      if (this.readPositions.size > 128) this.readPositions.delete(this.readPositions.keys().next().value!)
    }
    if (this.setUnread(id, false)) this.save()
  }

  clear() {
    this.pairings.clear()
    this.catalogs.clear()
    this.readPositions.clear()
    this.pendingPositions.clear()
    this.running.clear()
    this.unread = new Set()
    this.save()
    this.listeners.forEach(listener => listener())
  }

  forgetHost(hostId: string) {
    this.pairings.delete(hostId)
    const prefix = JSON.stringify([hostId]).slice(0, -1) + ','
    for (const key of this.catalogs.keys()) if (key.startsWith(prefix)) this.catalogs.delete(key)
    for (const key of this.running) if (key.startsWith(prefix)) this.running.delete(key)
    for (const key of this.readPositions.keys()) if (key.startsWith(prefix)) this.readPositions.delete(key)
    for (const key of this.pendingPositions.keys()) if (key.startsWith(prefix)) this.pendingPositions.delete(key)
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
