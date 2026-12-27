import { z } from 'zod'
import { RpcError } from '../vendor/ds-harness-remote/dist/safe-error.js'

const amount = z.string().max(80).regex(/^-?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i)
const label = z.string().trim().min(1).max(128)
const planType = z.enum([
  'free', 'go', 'plus', 'pro', 'prolite', 'promax', 'team', 'business', 'enterprise',
  'self_serve_business_prolite', 'self_serve_business_usage_based', 'ent26',
  'enterprise_cbp_automation', 'enterprise_cbp_usage_based', 'edu', 'edu_plus', 'edu_pro', 'sci', 'sci_plus',
])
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
  planType: planType.nullable().catch(null),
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
  const resetCount = result?.rateLimitResetCredits?.availableCount
  return {rateLimits: limits.data ?? null, rateLimitsByLimitId: entries.length ? Object.fromEntries(entries) : null,
    ...(Number.isSafeInteger(resetCount) && resetCount >= 0 && {rateLimitResetCredits: {availableCount: resetCount}})}
}

const wallet = z.object({currency: z.enum(['CNY', 'USD']), balance: amount})
export const dshBalance = z.discriminatedUnion('status', [
  z.object({status: z.literal('ready'), value: z.array(wallet), bonusWallets: z.array(wallet)}),
  z.object({status: z.literal('failed')}),
]).nullable()

const apiWallets = z.object({balance_infos: z.array(z.object({
  currency: wallet.shape.currency, total_balance: amount, topped_up_balance: amount, granted_balance: amount,
}))})

const balanceURL = 'https://api.deepseek.com/user/balance'

async function walletAuthorization(connection, signal) {
  if (connection.readKey) {
    const key = await connection.readKey()
    return key ? 'Bearer ' + key : undefined
  }
  // Without a connected route Harness can fall back to a different, default key.
  const {auth} = connection
  if (auth?.routeKind('deepseek-official') !== 'api-key') return
  const grant = await auth.authorize({
    consumer: 'xw-code-host', accepts: ['api-key'], billing: 'api-key', destination: {url: balanceURL},
  }, signal)
  if (grant?.kind === 'api-key' && grant.endpoint === balanceURL) return grant.headers.authorization
}

// Platform sign-in and API-key billing are separate supported Harness login modes.
// Check the actual model route before resolving its key. A custom proxy may use the same key name.
export async function readDshApiWallet(connection, signal, request = fetch) {
  if (!connection) return null
  const route = new URL(connection.baseURL)
  if (route.origin !== 'https://api.deepseek.com' || route.username || route.password || route.search || route.hash ||
      !['/', '/v1', '/v1/', '/anthropic', '/anthropic/'].includes(route.pathname)) return {status: 'custom-provider'}
  signal.throwIfAborted()
  const authorization = await walletAuthorization(connection, signal)
  signal.throwIfAborted()
  if (!authorization) return null
  const response = await request(balanceURL, {
    headers: {Authorization: authorization, Accept: 'application/json'}, redirect: 'error', signal,
  })
  if (response.status === 401 || response.status === 403) return {status: 'key-rejected'}
  if (!response.ok) return {status: 'failed'}
  const {balance_infos} = apiWallets.parse(await response.json())
  const rows = field => balance_infos.map(row => ({currency: row.currency, balance: row[field]}))
  return {status: 'ready', source: 'deepseek-api', totalWallets: rows('total_balance'), value: rows('topped_up_balance'), bonusWallets: rows('granted_balance')}
}
