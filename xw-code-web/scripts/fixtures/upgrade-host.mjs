// Only the local Harness backend is synthetic. The shipped standalone Host
// handles registration, reconnect, capability negotiation, Noise and RPC.
import { EventEmitter, on } from 'node:events'
import { createRequire } from 'node:module'

const { startHost } = createRequire(import.meta.url)(process.env.XW_TEST_HOST_ENTRY)
const sessionId = 'upgrade-transcript'
const backgroundId = 'unopened-dsh-session'
const workspaceId = 'upgrade-workspace'
const updates = new EventEmitter()
const records = []
let title = 'Maintenance conversation'
let backgroundTitle
let backgroundUpdatedAt = 0
let backgroundSeq = 6
let backgroundReads = 0

// Drive a separate native session from the fixture process, outside the browser.
process.on('message', command => {
  if (command === 'seed-background') {
    backgroundTitle = 'Untitled session'
    backgroundUpdatedAt = Date.now()
  } else if (command === 'rename-background') {
    backgroundTitle = 'Nightly import review'
    backgroundUpdatedAt = Date.now()
    updates.emit('session-event', { id: backgroundId }, {
      type: 'session/title', seq: ++backgroundSeq, time: backgroundUpdatedAt, data: { title: backgroundTitle },
    })
  } else if (command !== 'background-reads') return
  process.send?.({ command, backgroundReads })
})

function append(role, text, source) {
  const item = {
    type: 'event',
    event: { type: role + '/message', seq: records.length + 1, time: Date.now(), data: { content: text, source } },
  }
  records.push(item)
  updates.emit('record', item)
}
append('user', '@sample.csv\n\nSummarize these rows.')
append('user', '<system-reminder>\nThe following information describes your current session:\n\nCurrent working directory: "/fixture".\n</system-reminder>', {kind:'runtime-context'})
append('assistant', 'Saved before maintenance')

const ok = value => ({ ok: true, value })
const unsupported = endpoint => ({ code: 'method-not-found', message: 'Unsupported fixture endpoint ' + endpoint, details: {} })

const gateway = {
  supportsCarrier: true,
  onSessionEvent(listener) {
    updates.on('session-event', listener)
    return () => updates.off('session-event', listener)
  },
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
        return ok({ items: [
          { sessionId, title, blank: false, running: false, updatedAt: Date.now() },
          ...(backgroundTitle ? [{ sessionId: backgroundId, title: 'Untitled session', blank: false, running: false,
            updatedAt: backgroundUpdatedAt, projections: { asOfSeq: backgroundSeq, values: { title: backgroundTitle } } }] : []),
        ] })
      case 'session/page':
        if (request?.address?.sessionId === backgroundId) backgroundReads++
        return { ok: false, error: unsupported(endpoint) }
      case 'session/prompt': {
        if (request?.sessionId !== sessionId) throw new Error('Unexpected session ID')
        const text = request.content.find(block => block.type === 'text')?.text
        if (!text) throw new Error('Missing prompt')
        process.stdout.write('FIXTURE_PROMPT_ACCEPTED\n')
        append('user', text)
        append('user', 'Clock sample for the upgrade fixture', {kind:'plugin', plugin:'time-context', form:'snapshot'})
        append('assistant', 'Acknowledged ' + text)
        if (text === 'after upgrade') {
          title = 'Sample CSV totals'
          const event = { type: 'session/title', seq: records.length + 1, time: Date.now(), data: { title } }
          const record = { type: 'event', event }
          records.push(record)
          updates.emit('record', record)
          updates.emit('session-event', { id: sessionId }, event)
        }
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
      yield { type: 'baseline', value: { items: [{ workspaceId, title: 'Upgrade', path: '/upgrade',
        sessionIds: backgroundTitle ? [sessionId, backgroundId] : [sessionId] }], archivedSessionIds: [] } }
    } else if (endpoint === 'session/follow') {
      if (payload?.args?.request?.address?.sessionId === backgroundId) backgroundReads++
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
