import type { AccountInfo } from '../lib/types.js'

const bookmarksKey = 'xw.serverBookmarks.v1'
const accountsPrefix = 'xw.loginAccounts.v1:'
const changeEvent = 'xw-login-history-change'

export function serverOrigin(value: unknown): string | undefined {
  if (typeof value !== 'string') return
  try {
    const url = new URL(value.trim())
    if ((url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password &&
        url.pathname === '/' && !url.search && !url.hash) return url.origin
  } catch { /* An incomplete address is not a server choice. */ }
}

function readList(key: string): unknown[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(key) ?? '[]')
    if (Array.isArray(saved)) return saved
  } catch { /* Browsers may disable storage or retain a malformed entry. */ }
  return []
}

export function readBookmarks(): string[] {
  return [...new Set(readList(bookmarksKey).map(serverOrigin).filter((origin): origin is string => !!origin))]
}

function isEmail(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 254 && /^[^\s@]+@[^\s@]+$/.test(value)
}

export function readLoginAccounts(address: string): string[] {
  const origin = serverOrigin(address)
  return origin ? [...new Set(readList(accountsPrefix + origin).filter(isEmail))] : []
}

// Explicit bookmark changes surface storage errors in the manager. Remembering
// a successful login is best effort and must never prevent the user signing in.
export function changeBookmark(address: string, add: boolean): void {
  const origin = serverOrigin(address)
  if (!origin) return
  const next = readBookmarks().filter(other => other !== origin)
  if (add) next.unshift(origin)
  else localStorage.removeItem(accountsPrefix + origin)
  localStorage.setItem(bookmarksKey, JSON.stringify(next))
  window.dispatchEvent(new Event(changeEvent))
}

export function rememberLoginAccount({ serverUrl, account }: AccountInfo): void {
  const origin = serverOrigin(serverUrl)
  const email = account.trim()
  if (!origin || !isEmail(email)) return
  try {
    const accounts = readLoginAccounts(origin)
    const addServer = !readBookmarks().includes(origin)
    if (accounts[0] === email && !addServer) return
    localStorage.setItem(accountsPrefix + origin, JSON.stringify([email, ...accounts.filter(other => other !== email)]))
    if (addServer) changeBookmark(origin, true)
    else window.dispatchEvent(new Event(changeEvent))
  } catch { /* Account hints are optional in private browsing. */ }
}

export function subscribeLoginHistory(refresh: () => void): () => void {
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === bookmarksKey || event.key.startsWith(accountsPrefix)) refresh()
  }
  window.addEventListener(changeEvent, refresh)
  window.addEventListener('storage', onStorage)
  return () => {
    window.removeEventListener(changeEvent, refresh)
    window.removeEventListener('storage', onStorage)
  }
}
