import type { AccountQuota } from './types.js'

export const CODEX_QUOTA_REFRESH_MS = 60_000

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function amount(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 80 && /^-?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value)
}

// Public labels from Codex KnownPlan::display_name. The wire IDs also distinguish Pro tiers.
const codexPlans = new Map([
  ['free', 'Free'], ['go', 'Go'], ['plus', 'Plus'], ['prolite', 'Pro'], ['pro', 'Pro (More)'], ['promax', 'Pro (Max)'],
  ['team', 'Team'], ['business', 'Business'], ['enterprise', 'Enterprise'], ['ent26', 'Enterprise'],
  ['self_serve_business_prolite', 'Self Serve Business ProLite'], ['self_serve_business_usage_based', 'Self Serve Business Usage Based'],
  ['enterprise_cbp_automation', 'Enterprise (Automation)'], ['enterprise_cbp_usage_based', 'Enterprise CBP Usage Based'],
  ['edu', 'Edu'], ['edu_plus', 'Edu Plus'], ['edu_pro', 'Edu Pro'], ['sci', 'Academic Researchers'], ['sci_plus', 'Academic Researchers Plus'],
])

function planName(bucket?: Record<string, unknown>) {
  return typeof bucket?.planType === 'string' ? codexPlans.get(bucket.planType) : undefined
}

/** DSH reports provider failures on turn/end or on a rejected prompt RPC. */
export function isDshQuotaFailure(error: unknown): boolean {
  const failure = record(error)
  const rows = [failure, record(failure?.details), record(failure?.error)].filter(row => row !== undefined)
  return rows.some(row => [row.status, row.statusCode, row.httpStatus, row.code].some(value => String(value) === '402') ||
    [row.code, row.type, row.message].some(value => typeof value === 'string' &&
      /\binsufficient[ _-](?:balance|quota|credits?)\b|\bpayment[ _-]required\b|\bquota[ _-](?:exceeded|exhausted)\b|(?:余额|额度)不足|(?:余额|额度)已用[完尽]/i.test(value)))
}

/** Convert native window usage to remaining allowance. Epoch seconds on the wire, milliseconds in the UI. */
export function codexAccountQuota(response: unknown): AccountQuota {
  const source = record(response)
  const buckets = new Map<string, Record<string, unknown>>()
  const primary = record(source?.rateLimits)
  if (primary) buckets.set(typeof primary.limitId === 'string' && primary.limitId ? primary.limitId : 'codex', primary)
  for (const [id, raw] of Object.entries(record(source?.rateLimitsByLimitId) ?? {})) {
    const bucket = record(raw)
    if (!bucket) continue
    // The keyed view can omit the default bucket or leave its credits or windows empty.
    const fallback = buckets.get(id)
    buckets.set(id, fallback ? { ...fallback, ...Object.fromEntries(Object.entries(bucket).filter(([, field]) => field != null)) } : bucket)
  }
  const windows: Extract<AccountQuota, { status: 'available' }>['windows'] = []
  const balances: Extract<AccountQuota, { status: 'available' }>['balances'] = []
  const plan = planName(primary) ?? planName(buckets.get('codex'))
  for (const [id, bucket] of buckets) {
    const name = typeof bucket.limitName === 'string' && bucket.limitName.trim() ? bucket.limitName : id === 'codex' ? 'Codex' : id
    const prefix = buckets.size === 1 && id === 'codex' ? '' : name + ' · '
    for (const [key, label] of [['primary', '主要额度'], ['secondary', '次要额度']] as const) {
      const window = record(bucket[key])
      const used = window?.usedPercent
      if (typeof used !== 'number' || !Number.isFinite(used) || used < 0) continue
      const minutes = window?.windowDurationMins
      const reset = window?.resetsAt
      windows.push({ label: prefix + label, limitId: id, remainingPercent: Math.max(0, 100 - used),
        ...(typeof minutes === 'number' && Number.isSafeInteger(minutes) && minutes > 0 && { windowMinutes: minutes }),
        ...(typeof reset === 'number' && Number.isSafeInteger(reset) && reset > 0 && reset <= 8.64e12 && { resetsAt: reset * 1000 }) })
    }
    const credits = record(bucket.credits)
    if (credits?.unlimited === true || amount(credits?.balance)) {
      balances.push({ label: prefix + '账户点数', value: credits?.unlimited === true ? '不限' : String(credits?.balance) })
    } else if (credits?.hasCredits === false) {
      balances.push({ label: prefix + '账户点数', value: '无可用点数' })
    }
  }
  const resets = record(source?.rateLimitResetCredits)?.availableCount
  if (typeof resets === 'number' && Number.isSafeInteger(resets) && resets >= 0) {
    balances.push({ label: '可用额度重置次数', value: String(resets), unit: '次' })
  }
  return windows.length || balances.length || plan ? { status: 'available', windows, balances, ...(plan && {plan}) } : { status: 'unavailable', reason: 'not-reported' }
}

/** Overall subscription allowance for the rail. The projection lists primary before secondary. */
export function codexPlanWindow(quota: AccountQuota | undefined) {
  if (quota?.status !== 'available') return undefined
  const planWindows = quota.windows.filter(window => {
    if (!Number.isFinite(window.remainingPercent) || window.remainingPercent < 0 || window.remainingPercent > 100) return false
    if (window.limitId !== undefined) return window.limitId === 'codex'
    // Older projections qualified model limits with a display-name prefix.
    return !window.label.includes(' · ') || window.label.startsWith('Codex · ')
  })
  return planWindows.find(window => window.windowMinutes === 7 * 24 * 60) ?? planWindows[0]
}

export function dshAccountQuota(response: unknown): AccountQuota {
  if (response === null) return { status: 'unavailable', reason: 'authentication' }
  const wallet = record(response)
  if (wallet?.status === 'failed') throw new Error('DSH 暂时无法读取钱包余额。')
  if (wallet?.status === 'custom-provider') return { status: 'unavailable', reason: 'custom-provider' }
  if (wallet?.status === 'key-rejected') return { status: 'unavailable', reason: 'key-rejected' }
  const walletSource = wallet?.source === 'deepseek-api' ? 'deepseek-api' : 'dsh-platform'
  const balances: Extract<AccountQuota, { status: 'available' }>['balances'] = []
  if (wallet?.status === 'ready') {
    for (const [key, label] of [['totalWallets', '可用总余额'], ['value', walletSource === 'deepseek-api' ? '充值余额' : '普通余额'], ['bonusWallets', '赠送余额']] as const) {
      const rows = wallet[key]
      if (!Array.isArray(rows)) continue
      for (const row of rows.map(record)) {
        if ((row?.currency === 'CNY' || row?.currency === 'USD') && amount(row.balance)) {
          balances.push({ label, value: row.balance, unit: row.currency })
        }
      }
    }
  }
  return balances.length ? { status: 'available', windows: [], balances, walletSource } : { status: 'unavailable', reason: 'not-reported' }
}
