// Only the local Harness backend is synthetic. The shipped standalone Host
// handles registration, reconnect, capability negotiation, Noise and RPC.
import { EventEmitter, on } from 'node:events'
import { createRequire } from 'node:module'

const { startHost } = createRequire(import.meta.url)(process.env.XW_TEST_HOST_ENTRY)
const sessionId = 'upgrade-transcript'
const workspaceId = 'upgrade-workspace'
const updates = new EventEmitter()
const records = []

function append(role, text) {
  const item = {
    type: 'event',
    event: { type: role + '/message', seq: records.length + 1, time: Date.now(), data: { content: text } },
  }
  records.push(item)
  updates.emit('record', item)
}
append('user', 'Conversation before maintenance')
append('assistant', 'Saved before maintenance')

const ok = value => ({ ok: true, value })
const unsupported = endpoint => ({ code: 'method-not-found', message: 'Unsupported fixture endpoint ' + endpoint, details: {} })

const gateway = {
  supportsCarrier: true,
  failure(error) { return unsupported(error.message) },
  async invoke({ namespace, method, args, signal }) {
    const result = await this.dispatch(namespace + '/' + method, { args }, signal)
    if (!result.ok) throw new Error(result.error.message)
    return result.value
  },
  async dispatch(endpoint, payload) {
    const request = payload?.args?.request
    switch (endpoint) {
      case 'session/list':
        return ok({ items: [{ sessionId, title: 'Maintenance conversation', blank: false, running: false, updatedAt: Date.now() }] })
      case 'session/prompt': {
        if (request?.sessionId !== sessionId) throw new Error('Unexpected session ID')
        const text = request.content.find(block => block.type === 'text')?.text
        if (!text) throw new Error('Missing prompt')
        process.stdout.write('FIXTURE_PROMPT_ACCEPTED\n')
        append('user', text)
        append('assistant', 'Acknowledged ' + text)
        return ok({ accepted: true })
      }
      case 'session/projections':
        return ok({ asOfSeq: records.length, values: {} })
      case 'messageFeedback/list':
        return ok({ items: [] })
      default:
        return { ok: false, error: unsupported(endpoint) }
    }
  },
  async *open(endpoint, payload, signal) {
    if (endpoint === 'workspace/follow') {
      yield { type: 'baseline', value: { items: [{ workspaceId, title: 'Upgrade', path: '/upgrade', sessionIds: [sessionId] }], archivedSessionIds: [] } }
    } else if (endpoint === 'session/follow') {
      if (payload?.args?.request?.address?.sessionId !== sessionId) throw new Error('Unexpected follow address')
      const changes = on(updates, 'record', { signal })
      try {
        yield { type: 'snapshot', cursor: records.length, records: [...records], hasMore: false }
        for await (const [item] of changes) yield item
      } finally {
        await changes.return()
      }
    } else if (!['$events', 'session/control'].includes(endpoint)) {
      throw new Error(unsupported(endpoint).message)
    }
    if (!signal.aborted) await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
  },
}

await startHost(gateway)
