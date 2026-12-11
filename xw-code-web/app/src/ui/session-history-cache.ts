import type { AccountInfo, ChatMessage } from '../lib/types.js'
import { sessionBackendFromId } from '../lib/agent-backends.js'
import { stripDshSystemReminders } from '../lib/dsh-system-reminders.js'

const prefix = 'remote.history.v1:'
const maxEntries = 12
const maxAge = 7 * 24 * 60 * 60 * 1000
const maxEntryChars = 48 * 1024
const maxFullEntries = 6
const maxFullEntryBytes = 4 * 1024 * 1024

// Wire messages are shallow plain data. Count strings by length so checking an
// inline image or long tool result never creates another copy of its payload.
function estimatedBytes(value: unknown): number {
  if (typeof value === 'string') return 24 + value.length * 2
  if (!value || typeof value !== 'object') return 8
  let bytes = 64
  for (const child of Object.values(value)) {
    bytes += 16 + estimatedBytes(child)
    if (bytes > maxFullEntryBytes) break
  }
  return bytes
}

function browserStorage(): Storage | undefined {
  try { return window.localStorage } catch { return undefined }
}

// Only a bounded preview of conversation text survives a reload. Tool arguments,
// attachments, action requests and internal reasoning come from the live host.
export function historyPreview(messages: ChatMessage[]): ChatMessage[] {
  let remaining = maxEntryChars
  const rows: ChatMessage[] = []
  for (let i = messages.length - 1; i >= 0 && rows.length < 48; i--) {
    const m = messages[i]
    if ((m.role !== 'user' && m.role !== 'assistant') || !m.text || m.id.length > 400) continue
    // Omit inline media even when a backend put a data URI directly in Markdown.
    const text = m.text.slice(0, 8192).replace(/data:[^\s)<>]+/gi, '[内嵌数据]') +
      (m.text.length > 8192 ? '…' : '')
    const row: ChatMessage = { id: m.id, role: m.role, text }
    if (m.assistantPhase === 'commentary' || m.assistantPhase === 'final_answer') row.assistantPhase = m.assistantPhase
    if (Number.isFinite(m.turn)) row.turn = m.turn
    if (Number.isFinite(m.createdAt)) row.createdAt = m.createdAt
    if (Number.isFinite(m.turnCompletedAt)) row.turnCompletedAt = m.turnCompletedAt
    const size = JSON.stringify(row).length + 1
    if (size > remaining) break
    rows.push(row)
    remaining -= size
  }
  return rows.reverse()
}

export class SessionHistoryCache {
  readonly scopeKey: string
  private readonly epochKey: string
  readonly generation: string
  private closed = false
  private readonly full = new Map<string, { messages: ChatMessage[]; observedAt: number }>()
  private readonly tails = new Map<string, { messages: ChatMessage[]; observedAt: number }>()

  constructor(account: Pick<AccountInfo, 'account' | 'serverUrl'>, mock: boolean, private readonly store = browserStorage()) {
    this.scopeKey = JSON.stringify([mock ? 'mock' : 'live', account.serverUrl, account.account])
    this.epochKey = 'remote.cacheEpoch.v1:' + this.scopeKey
    try { this.generation = store?.getItem(this.epochKey) ?? '' } catch { this.generation = ''; this.closed = true }
  }

  isCurrent(): boolean {
    try { return !this.closed && (this.store?.getItem(this.epochKey) ?? '') === this.generation } catch { return false }
  }

  private key(host: string, session: string): string {
    return prefix + JSON.stringify([this.scopeKey, this.generation, host, session])
  }

  readFull(host: string, session: string): ChatMessage[] | undefined {
    if (!this.isCurrent()) return undefined
    const key = this.key(host, session)
    const entry = this.full.get(key)
    if (!entry) return undefined
    const tail = this.tails.get(key)
    if (tail && tail.observedAt > entry.observedAt) return undefined
    // Another window can warm this same session while this tab is suspended.
    try {
      const other = this.store?.getItem(key)
      if (other && Number(other.slice(0, other.indexOf('\n'))) > entry.observedAt) return undefined
    } catch { /* In-memory snapshots still work without storage. */ }
    this.full.delete(key)
    if (entry.observedAt < Date.now() - maxAge) return undefined
    this.full.set(key, entry)
    return entry.messages
  }

  forget(host: string, session: string): void {
    if (!this.isCurrent()) return
    const key = this.key(host, session)
    this.full.delete(key)
    this.tails.delete(key)
    try { this.store?.removeItem(key) } catch { /* Optional storage. */ }
  }

  read(host: string, session: string): ChatMessage[] {
    if (!this.isCurrent()) return []
    const key = this.key(host, session)
    const tail = this.tails.get(key)
    const recent = tail && tail.observedAt >= Date.now() - maxAge ? tail.messages : []
    try {
      const entry = this.store?.getItem(key)
      if (!entry) return recent
      const newline = entry.indexOf('\n')
      const time = Number(entry.slice(0, newline))
      if (!Number.isFinite(time) || time < Date.now() - maxAge || entry.length > maxEntryChars + 32) {
        this.store?.removeItem(key)
        return recent
      }
      if (tail && tail.observedAt >= time) return recent
      const stored = JSON.parse(entry.slice(newline + 1))
      const harness = sessionBackendFromId(session) === 'harness'
      const messages: ChatMessage[] = harness && !Array.isArray(stored) ? stored?.messages : stored
      if (!Array.isArray(messages) || messages.some(m => !m || typeof m.id !== 'string' || typeof m.text !== 'string')) return []
      if (harness && Array.isArray(stored)) {
        // Old previews flattened user input and model context into plain text.
        const rows = historyPreview(messages.flatMap(m => {
          if (m.role !== 'user') return [m]
          const text = stripDshSystemReminders(m.text, m.text.endsWith('…'))
          return text ? [{ ...m, text }] : []
        }))
        try {
          if (rows.length) this.store?.setItem(key, time + '\n' + JSON.stringify({ messages: rows }))
          else this.store?.removeItem(key)
        } catch { /* The cleaned preview is still usable if storage is full. */ }
        return rows
      }
      return historyPreview(messages)
    } catch { return recent }
  }

  writePreview(host: string, session: string, messages: ChatMessage[], observedAt: number): void {
    // Background pages can contain actions, tool data and attachments. Only
    // keep inert text until the foreground subscription verifies current state.
    const rows = historyPreview(messages)
    if (rows.length) this.storeSnapshot(host, session, rows, observedAt, true)
  }

  write(host: string, session: string, messages: ChatMessage[], observedAt: number): void {
    this.storeSnapshot(host, session, messages, observedAt, false)
  }

  private storeSnapshot(host: string, session: string, messages: ChatMessage[], observedAt: number, partial: boolean): void {
    const store = this.store
    if (!this.isCurrent()) return
    const key = this.key(host, session)
    const entry = this.full.get(key)
    if ((entry?.observedAt ?? 0) > observedAt || (this.tails.get(key)?.observedAt ?? 0) > observedAt) return
    try {
      const previous = store?.getItem(key)
      if (previous && Number(previous.split('\n', 1)[0]) > observedAt) return
      this.tails.delete(key)
      if (partial) {
        // Keep the detailed foreground snapshot when its entire text suffix still matches.
        const suffix = entry && historyPreview(entry.messages).slice(-messages.length)
        if (suffix?.length === messages.length && messages.every((row, i) =>
          row.id === suffix[i]?.id && row.text === suffix[i]?.text && row.role === suffix[i]?.role)) return
        this.tails.set(key, { messages, observedAt })
        const oldest = this.tails.keys().next()
        if (this.tails.size > maxEntries && !oldest.done) this.tails.delete(oldest.value)
      } else {
        this.full.delete(key)
      }
      if (!partial && estimatedBytes(messages) <= maxFullEntryBytes) {
        // Permissions belong to the live subscription that issued their handles.
        const snapshot = messages.map(row => row.claudePermission ? { ...row, claudePermission: undefined } : row)
        this.full.set(key, { messages: snapshot, observedAt })
        const oldest = this.full.keys().next()
        if (this.full.size > maxFullEntries && !oldest.done) this.full.delete(oldest.value)
      }
      if (!store) return
      const rows = partial ? messages : historyPreview(messages)
      if (!rows.length) { store.removeItem(key); return }
      const data = JSON.stringify(sessionBackendFromId(session) === 'harness' ? { messages: rows } : rows)
      if (previous?.slice(previous.indexOf('\n') + 1) === data &&
          observedAt - Number(previous.split('\n', 1)[0]) < 60_000) return
      if (!previous) {
        const entries = this.keys().map(id => ({ id, time: Number(store.getItem(id)?.split('\n', 1)[0] ?? 0) }))
        entries.sort((a, b) => b.time - a.time)
        for (const entry of entries.slice(maxEntries - 1)) store.removeItem(entry.id)
      }
      store.setItem(key, observedAt + '\n' + data)
    } catch { /* Private browsing and full storage fall back to host history. */ }
  }

  private keys(): string[] {
    const keys: string[] = []
    if (this.store) for (let i = 0; i < this.store.length; i++) {
      const key = this.store.key(i)
      if (key?.startsWith(prefix)) keys.push(key)
    }
    return keys
  }

  clear(): void {
    this.full.clear()
    this.tails.clear()
    if (!this.isCurrent()) return
    this.closed = true
    if (!this.store) return
    try {
      const accountKeys = prefix + '[' + JSON.stringify(this.scopeKey) + ','
      for (const key of this.keys()) if (key.startsWith(accountKeys)) this.store.removeItem(key)
      this.store.setItem(this.epochKey, Date.now().toString(36) + Math.random().toString(36).slice(2))
    } catch { /* Storage is optional. */ }
  }
}
