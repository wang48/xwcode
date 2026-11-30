import type { AccountQuota } from './types.js'

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function amount(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 80 && /^-?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value)
}

/** Convert native window usage to remaining allowance. Epoch seconds on the wire, milliseconds in the UI. */
export function codexAccountQuota(response: unknown): AccountQuota {
  const source = record(response)
  const buckets = record(source?.rateLimitsByLimitId)
  const entries = Object.entries(buckets ?? {}).filter(([, bucket]) => record(bucket))
  if (!entries.length && record(source?.rateLimits)) entries.push(['codex', source?.rateLimits])
  const windows: Extract<AccountQuota, { status: 'available' }>['windows'] = []
  const balances: Extract<AccountQuota, { status: 'available' }>['balances'] = []
  for (const [id, value] of entries) {
    const bucket = record(value)!
    const name = typeof bucket.limitName === 'string' && bucket.limitName.trim() ? bucket.limitName : id
    const prefix = entries.length === 1 && id === 'codex' ? '' : name + ' · '
    for (const [key, label] of [['primary', '主要额度'], ['secondary', '次要额度']] as const) {
      const window = record(bucket[key])
      const used = window?.usedPercent
      if (typeof used !== 'number' || !Number.isFinite(used) || used < 0) continue
      const minutes = window?.windowDurationMins
      const reset = window?.resetsAt
      windows.push({ label: prefix + label, remainingPercent: Math.max(0, 100 - used),
        ...(typeof minutes === 'number' && Number.isSafeInteger(minutes) && minutes > 0 && { windowMinutes: minutes }),
        ...(typeof reset === 'number' && Number.isSafeInteger(reset) && reset > 0 && reset <= 8.64e12 && { resetsAt: reset * 1000 }) })
    }
    const credits = record(bucket.credits)
    if (credits?.unlimited === true || amount(credits?.balance)) {
      balances.push({ label: prefix + '账户点数', value: credits?.unlimited === true ? '不限' : String(credits?.balance) })
    }
  }
  return windows.length || balances.length ? { status: 'available', windows, balances } : { status: 'unavailable', reason: 'not-reported' }
}

export function dshAccountQuota(response: unknown): AccountQuota {
  if (response === null) return { status: 'unavailable', reason: 'authentication' }
  const wallet = record(response)
  if (wallet?.status === 'failed') throw new Error('DSH 暂时无法读取钱包余额。')
  const balances: Extract<AccountQuota, { status: 'available' }>['balances'] = []
  if (wallet?.status === 'ready') {
    for (const [key, label] of [['value', '普通余额'], ['bonusWallets', '赠送余额']] as const) {
      const rows = wallet[key]
      if (!Array.isArray(rows)) continue
      for (const row of rows.map(record)) {
        if ((row?.currency === 'CNY' || row?.currency === 'USD') && amount(row.balance)) {
          balances.push({ label, value: row.balance, unit: row.currency })
        }
      }
    }
  }
  return balances.length ? { status: 'available', windows: [], balances } : { status: 'unavailable', reason: 'not-reported' }
}
