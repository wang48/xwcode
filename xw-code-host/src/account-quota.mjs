import { z } from 'zod'
import { RpcError } from '../vendor/ds-harness-remote/dist/safe-error.js'

const amount = z.string().max(80).regex(/^-?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i)
const label = z.string().trim().min(1).max(128)
const window = z.object({
  usedPercent: z.number().nonnegative(),
  windowDurationMins: z.number().int().positive().nullable().catch(null),
  resetsAt: z.number().int().nonnegative().nullable().catch(null),
})
const credits = z.object({
  hasCredits: z.boolean(), unlimited: z.boolean(), balance: amount.nullable().catch(null),
})
const bucket = z.object({
  limitId: label.nullable().catch(null), limitName: label.nullable().catch(null),
  primary: window.nullable().catch(null), secondary: window.nullable().catch(null),
  credits: credits.nullable().catch(null),
})

export const rateLimitsRequest = z.object({
  method: z.literal('account/rateLimits/read'), params: z.object({}).strict(),
}).strict()

// The native response may also contain an account ID and arbitrary billing/upsell metadata.
export async function readCodexRateLimits(domain, assertCurrent) {
  let result
  try {
    result = await domain.callUpstream('account/rateLimits/read', {})
  } catch (error) {
    assertCurrent()
    if (error.code !== 'CODEX_UPSTREAM_ERROR') throw error
    // Several native versions redact both network failures and non-ChatGPT login failures
    // to the same error. Classify only a known login mode, without refreshing credentials.
    const auth = await domain.callUpstream('account/read', {refreshToken: false}).catch(() => null)
    assertCurrent()
    if (['apiKey', 'amazonBedrock', 'gcp'].includes(auth?.account?.type) ||
        (auth?.account === null && auth.requiresOpenaiAuth === false)) {
      throw new RpcError('FEATURE_NOT_SUPPORTED', 'This Codex login does not provide ChatGPT account limits.')
    }
    if (auth?.account === null && auth.requiresOpenaiAuth === true) {
      throw new RpcError('CODEX_AUTH_REQUIRED', 'Sign in to Codex on the Host to read account limits.')
    }
    throw error
  }
  assertCurrent()
  const limits = bucket.safeParse(result?.rateLimits)
  const entries = []
  if (result?.rateLimitsByLimitId && typeof result.rateLimitsByLimitId === 'object' && !Array.isArray(result.rateLimitsByLimitId)) {
    for (const [key, value] of Object.entries(result.rateLimitsByLimitId)) {
      const parsed = bucket.safeParse(value)
      if (label.safeParse(key).success && parsed.success) entries.push([key, parsed.data])
    }
  }
  if (!limits.success && !entries.length) throw new RpcError('CODEX_INVALID_RESPONSE', 'Codex returned an invalid account limit response.')
  return {rateLimits: limits.data ?? null, rateLimitsByLimitId: entries.length ? Object.fromEntries(entries) : null}
}

const wallet = z.object({currency: z.enum(['CNY', 'USD']), balance: amount})
export const dshBalance = z.discriminatedUnion('status', [
  z.object({status: z.literal('ready'), value: z.array(wallet), bonusWallets: z.array(wallet)}),
  z.object({status: z.literal('failed')}),
]).nullable()
