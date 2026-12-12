import { CODEX_QUOTA_REFRESH_MS } from './account-quota.js'
import type { AccountQuota, AccountQuotaBackend, AccountQuotaOptions } from './types.js'

interface Entry {
  snapshot?: AccountQuota
  pending?: Promise<AccountQuota>
  invalidated?: boolean
  expiresAt?: number
}

/** One cache per connection. Entry identity guards against replies from a previous transport. */
export class AccountQuotaCache {
  private readonly entries = new Map<AccountQuotaBackend, Entry>()

  constructor(
    private readonly read: (backend: AccountQuotaBackend) => Promise<AccountQuota>,
    private readonly publish: (backend: AccountQuotaBackend, value: AccountQuota) => void,
  ) {}

  peek(backend: AccountQuotaBackend): AccountQuota | undefined {
    return this.entries.get(backend)?.snapshot
  }

  /** Detach the old reads so they cannot update a new connection or wallet. */
  clear(backend?: AccountQuotaBackend): void {
    if (backend === undefined) this.entries.clear()
    else this.entries.delete(backend)
  }

  /** Keep a pending read until it settles, then allow a single follow-up. */
  invalidate(backend: AccountQuotaBackend): void {
    const entry = this.entries.get(backend)
    if (!entry) return
    entry.invalidated = true
    entry.snapshot = undefined
  }

  async get(backend: AccountQuotaBackend, options?: AccountQuotaOptions): Promise<AccountQuota> {
    const entry = this.entries.get(backend) ?? {}
    if (entry.pending) {
      if (!entry.invalidated) return entry.pending
      // An event arrived during the previous RPC. Serialize the follow-up and
      // share it between the rail and any open quota panel.
      await entry.pending.catch(() => undefined)
      if (this.entries.get(backend) !== entry) throw new Error('主机连接已切换。')
      return this.get(backend)
    }
    const now = Date.now()
    if (!options?.force && !entry.invalidated && entry.snapshot && now < (entry.expiresAt ?? Infinity)) return entry.snapshot
    entry.invalidated = false
    entry.pending = this.read(backend)
    this.entries.set(backend, entry)
    let quota: AccountQuota
    try {
      quota = await entry.pending
    } catch (error) {
      entry.expiresAt = 0
      throw error
    } finally {
      entry.pending = undefined
    }
    if (this.entries.get(backend) !== entry || entry.invalidated) return quota
    if (quota.status === 'available') {
      entry.snapshot = quota
      entry.expiresAt = backend === 'codex' ? now + CODEX_QUOTA_REFRESH_MS : undefined
    } else {
      this.entries.delete(backend)
    }
    this.publish(backend, quota)
    return quota
  }
}
