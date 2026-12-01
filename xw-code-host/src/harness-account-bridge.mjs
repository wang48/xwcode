import { z } from 'zod'
import { HarnessRemoteBridge as UpstreamBridge } from '../vendor/ds-harness-remote/dist/harness-remote-bridge.js'
import { RpcError } from '../vendor/ds-harness-remote/dist/safe-error.js'
import { dshBalance, readDshApiWallet } from './account-quota.mjs'

const client = z.object({
  version: z.string().min(1).max(128),
  locale: z.string().min(1).max(128),
  timezoneOffsetSeconds: z.number().int().min(-86400).max(86400),
}).strict()
const balanceRequest = z.object({
  endpoint: z.literal('account/getBalance'),
  payload: z.object({args: z.object({client}).strict()}).strict(),
}).strict()
const unsupported = new Set([
  'gateway/method-unavailable', 'gateway/definition-unavailable', 'gateway/service-unavailable',
  'FEATURE_NOT_SUPPORTED', 'METHOD_NOT_FOUND', 'METHOD_NOT_ALLOWED', 'TYPERT_ENDPOINT_NOT_ALLOWED',
])

export class HarnessRemoteBridge extends UpstreamBridge {
  async call(input) {
    if (input?.endpoint !== 'account/getBalance') return super.call(input)
    const parsed = balanceRequest.safeParse(input)
    if (!parsed.success) throw new RpcError('INVALID_MESSAGE', 'Invalid DSH balance request.')
    // Keep the peer-scoped native carrier. Only the read operation and wallet amounts cross it.
    const timeout = AbortSignal.timeout(30_000)
    const signal = this.gateway.peer?.signal ? AbortSignal.any([timeout, this.gateway.peer.signal]) : timeout
    const response = await this.gateway.dispatch(parsed.data.endpoint, parsed.data.payload, signal)
    const missingMethod = !response?.ok && unsupported.has(response?.error?.code)
    if ((missingMethod || (response?.ok && response.value === null)) && this.gateway.apiWalletConnection) {
      try {
        const wallet = await readDshApiWallet(await this.gateway.apiWalletConnection(), signal)
        if (wallet !== null) return {ok: true, value: wallet}
      } catch {
        throw new RpcError('DSH_BALANCE_READ_FAILED', 'Could not read the DeepSeek API wallet.', undefined, true)
      }
    }
    if (!response?.ok) {
      if (missingMethod) throw new RpcError('FEATURE_NOT_SUPPORTED', 'DSH account balance is unavailable on this Host.')
      throw new RpcError('DSH_BALANCE_READ_FAILED', 'Could not read DSH account balance.', undefined, true)
    }
    const value = dshBalance.safeParse(response.value)
    if (!value.success) throw new RpcError('DSH_BALANCE_READ_FAILED', 'DSH returned an invalid wallet balance.')
    return {ok: true, value: value.data}
  }
}
