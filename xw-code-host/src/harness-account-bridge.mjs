import { z } from 'zod'
import { HarnessRemoteBridge as UpstreamBridge } from '../vendor/ds-harness-remote/dist/harness-remote-bridge.js'
import { RpcError } from '../vendor/ds-harness-remote/dist/safe-error.js'
import { dshBalance, readDshApiWallet } from './account-quota.mjs'
import { isDshSystemReminderSource, stripDshSystemReminders } from '../../xw-code-web/app/src/lib/dsh-system-reminders.ts'
import { withDshCatalogTitles } from './dsh-catalog-titles.mjs'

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
const catalogPayload = z.object({args:z.object({}).strict()}).strict()
const missingCatalog = new Set(['gateway/invocation-unavailable', 'gateway/method-unavailable',
  'gateway/definition-unavailable', 'gateway/service-unavailable', 'METHOD_NOT_FOUND'])

const previewRequest = z.object({
  endpoint: z.literal('xw/sessionTextPreview'),
  payload: z.object({args: z.object({
    sessionId: z.string().min(1).max(256), maxMessages: z.number().int().min(1).max(16),
  }).strict()}).strict(),
}).strict()

// session/page and compactHistory preserve attachments, tool identities and
// reasoning for an open transcript. The passive cache only uses durable text.
function textRecord(row) {
  const event = row?.event
  if (row?.type !== 'event' || !['user/message','assistant/message'].includes(event?.type) ||
      !Number.isSafeInteger(event.seq) || !Number.isFinite(event.time)) return
  const data = event.data
  const message = data?.message ?? data
  if (!message) return
  const source = message.source?.kind ? message.source : data.source
  if (typeof source?.kind === 'string' && /^(?:subagent|agent-message$)/i.test(source.kind.trim())) return
  const user = event.type === 'user/message'
  if (user && isDshSystemReminderSource(source)) return
  const content = message.content
  const blocks = typeof content === 'string' ? [content] : Array.isArray(content)
    ? content.slice(0, 256).filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => block.text)
    : []
  // Remove legacy frames before clipping, including catalogs much longer than the preview.
  const legacy = user && !source?.kind
  const containsFrame = legacy && blocks.some(text => text.includes('<system-reminder>') || text.includes('Time sampled while preparing turn '))
  let text = ''
  if (containsFrame) text = stripDshSystemReminders(blocks.join('\n'))
  else for (const block of blocks) {
    text += (text ? '\n' : '') + block.slice(0, 4097 - text.length)
    if (text.length >= 4097) break
  }
  if (!text) return
  const id = message.id ?? data.id
  return {type:'event', event:{type:event.type, seq:event.seq, time:event.time, data:{
    content: text.slice(0, 4096).replace(/data:[^\s)<>]+/gi, '[内嵌数据]') + (text.length > 4096 ? '…' : ''),
    ...(user && typeof source?.kind === 'string' && source.kind.length <= 64 && {source:{kind:source.kind}}),
    ...(typeof id === 'string' && id.length && id.length <= 400 && {id}),
    ...(Number.isSafeInteger(data.turn) && {turn:data.turn}), ...(Number.isSafeInteger(data.step) && {step:data.step}),
    ...(['commentary','final_answer'].includes(message.phase) && {phase:message.phase}),
  }}}
}

export class HarnessRemoteBridge extends UpstreamBridge {
  async call(input) {
    if (input?.endpoint === 'session/list') return withDshCatalogTitles(await super.call(input), this.gateway)
    if (input?.endpoint === 'session/modelCatalog') {
      // Keep the allowlisted 0.2 wire method. DSH 0.3 moved this read to the
      // global model controller. Never forward client-supplied args to it.
      if (!catalogPayload.safeParse(input.payload).success) throw new RpcError('INVALID_MESSAGE', 'Invalid model catalog request.')
      const result = await super.call(input)
      if (result?.ok !== false || !missingCatalog.has(result.error?.code)) return result
      const timeout = AbortSignal.timeout(60_000)
      const signal = this.gateway.peer?.signal ? AbortSignal.any([timeout, this.gateway.peer.signal]) : timeout
      signal.throwIfAborted()
      return this.gateway.dispatch('models/catalog', {args:{}}, signal)
    }
    if (input?.endpoint === 'xw/sessionTextPreview') {
      const parsed = previewRequest.safeParse(input)
      if (!parsed.success) throw new RpcError('INVALID_MESSAGE', 'Invalid DSH history preview request.')
      const {sessionId, maxMessages} = parsed.data.payload.args
      const timeout = AbortSignal.timeout(15_000)
      const signal = this.gateway.peer?.signal ? AbortSignal.any([timeout, this.gateway.peer.signal]) : timeout
      signal.throwIfAborted()
      const response = await this.gateway.dispatch('session/page', {args:{request:{
        address:{kind:'session', sessionId}, maxMessages,
      }}}, signal)
      signal.throwIfAborted()
      if (!response?.ok || !Array.isArray(response.value?.records)) {
        if (unsupported.has(response?.error?.code)) throw new RpcError('FEATURE_NOT_SUPPORTED', 'DSH history previews are unavailable.')
        throw new RpcError('DSH_PREVIEW_UNAVAILABLE', 'The DSH preview is unavailable.')
      }
      const records = []
      let remaining = 32 * 1024 - Buffer.byteLength(JSON.stringify({ok:true, value:{sessionId, records:[]}}))
      // Native pages may include many chunk/tool records per requested message.
      const page = response.value.records
      for (let i = page.length - 1; i >= Math.max(0, page.length - 256) && records.length < maxMessages; i--) {
        const row = textRecord(page[i])
        if (!row) continue
        remaining -= Buffer.byteLength(JSON.stringify(row)) + 1
        if (remaining < 0) break
        records.push(row)
      }
      return {ok:true, value:{sessionId, records:records.reverse()}}
    }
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
