import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'

test('bundled Codex RPC, live and paged history preserve subscription exhaustion', async t => {
  const root = resolve(import.meta.dirname, '..')
  const vendor = resolve(root, '../xw-code-web/app/src/vendor')
  const directory = await mkdtemp(join(tmpdir(), 'codex-limit-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const outfile = join(directory, 'quota.cjs')
  const { codexUsageLimitPlugin } = await import(pathToFileURL(join(root, 'scripts/codex-usage-limit-plugin.mjs')).href)
  await build({
    stdin: {
      resolveDir: join(root, 'vendor/ds-harness-remote/dist/codex'),
      contents: `export { CodexAppServerClient } from './app-server.js'
export { projectCodexNativeHistory, paginateCodexNativeHistory } from './virtual-history.js'
export { CodexLiveProjection } from './virtual-live.js'
export { CodexRemoteDomain } from '../../../../src/codex-domain.mjs'
export { RpcError } from '../safe-error.js'`,
    },
    bundle: true, outfile, platform: 'node', format: 'cjs', plugins: [codexUsageLimitPlugin],
    alias: {
      '@dsh-remote/client-core': join(vendor, 'client-core/codex-client.ts'),
      '@dsh-remote/protocol': join(vendor, 'protocol/index.ts'),
    },
  })
  const { CodexAppServerClient, projectCodexNativeHistory, paginateCodexNativeHistory, CodexLiveProjection, CodexRemoteDomain, RpcError } =
    await import(pathToFileURL(outfile).href)
  const client = new CodexAppServerClient('fixture')
  let requestId: number
  client.write = (request: { id: number }) => { requestId = request.id }
  const rpcError = (error: object) => {
    const pending = client.request('turn/start', {}, 1000)
    client.handleLine(Buffer.from(JSON.stringify({ id: requestId, error })))
    return pending
  }
  const message = 'Codex subscription usage limit reached.'
  const privateDetail = 'private diagnostic'
  await assert.rejects(rpcError({code:-32600, message:'goals feature is disabled'}), {code:'CODEX_GOALS_DISABLED'})
  await assert.rejects(rpcError({code:-32600, message:"unknown variant 'thread/goal/set', expected ..."}), {code:'METHOD_NOT_FOUND'})
  await assert.rejects(rpcError({ code: -1, data: { codexErrorInfo: 'usageLimitExceeded' }, message: privateDetail }),
    { code: 'CODEX_USAGE_LIMIT_EXCEEDED', message })
  await assert.rejects(rpcError({ code: -1, message: 'You’ve hit your usage limit. ' + privateDetail }),
    { code: 'CODEX_USAGE_LIMIT_EXCEEDED', message })
  await assert.rejects(rpcError({ code: -32000, message: 'upstream rejected request', data: {
    error: { type: 'usage_limit_reached', message: privateDetail, resets_at: 1780001234 },
  } }), { code: 'CODEX_USAGE_LIMIT_EXCEEDED', message })
  await assert.rejects(rpcError({ code: 429, data: { codexErrorInfo: 'rateLimitExceeded' }, message: 'Usage limit reached.' }),
    { code: 'CODEX_UPSTREAM_ERROR', message: 'Codex App Server rejected the request.' })

  const turn = { id: 't1', status: 'failed', items: [], error: { codexErrorInfo: 'usageLimitExceeded', message: privateDetail } }
  const expected = { kind: 'error', turnId: 't1', error: { code: 'usageLimitExceeded', message } }
  const thread = { id: 'thread', turns: [turn] }
  const page = paginateCodexNativeHistory(projectCodexNativeHistory(thread, 'codex:thread'), {})
  assert.deepEqual(page.records.at(-1).event.data.reason, expected)
  const questions = [{title:'选择方式', options:['甲','乙']}]
  const questionThread = { id:'thread', turns:[{ id:'q', status:'completed', items:[{ type:'agentMessage', id:'ask', text:'', questions }] }] }
  const questionPage = paginateCodexNativeHistory(projectCodexNativeHistory(questionThread, 'codex:thread'), {})
  const projected = questionPage.records.find((row: {event:{type:string}}) => row.event.type === 'assistant/message')
  assert.equal(projected.event.data.message.content[0].text, '选择方式\n- 甲\n- 乙')
  const reply = '<send_user_message_question_reply>\n' + JSON.stringify([{questionItemId:'["request_user_input_async","ask",0]',question:'选择方式',answer:'乙'}]) + '\n</send_user_message_question_reply>'
  const steer = {type:'steeringUserMessage', input:[{type:'text', text:reply}]}
  const steers = projectCodexNativeHistory({id:'thread', turns:[{id:'q', status:'completed', items:[
    {...steer, id:'draft', status:'pending'}, {...steer, id:'confirmed', steerAcknowledged:true},
  ]}]}, 'codex:thread')
  const users = paginateCodexNativeHistory(steers, {}).records.filter((row: {event:{type:string}}) => row.event.type === 'user/message')
  assert.equal(users.length, 1)
  assert.equal(users[0].event.data.content[0].text, reply)
  const sent = projectCodexNativeHistory({ id: 'thread', createdAt: 1780000000, turns: [
    { id: 'q1', status: 'completed', startedAt: 1780000005, items: [
      { id: 'prompt', type: 'userMessage', content: [{ type: 'text', text: 'Hi' }] },
      { ...steer, id: 'untimed', status: 'accepted' },
      { ...steer, id: 'timed', status: 'accepted', createdAt: 1780000007123 },
    ] },
    { id: 'q2', status: 'completed', items: [{ id: 'other', type: 'userMessage', content: [{ type: 'text', text: 'Next' }] }] },
  ] }, 'codex:thread')
  const sends = paginateCodexNativeHistory(sent, {}).records.filter((row: { event: { type: string } }) => row.event.type === 'user/message')
  assert.deepEqual(sends.map((row: { event: { data: { sentAt: number } } }) => row.event.data.sentAt), [1780000005000, 0, 1780000007123, 0])
  const timed = { ...turn, error: { ...turn.error, message: 'You’ve hit your usage limit. ' + privateDetail + '. Try again at Nov 26th, 2026 9:32 PM.' } }
  const history = projectCodexNativeHistory({ ...thread, turns: [timed] }, 'codex:thread')
  const timedReason = paginateCodexNativeHistory(history, {}).records.at(-1).event.data.reason
  assert.deepEqual(timedReason.error, { code: 'usageLimitExceeded', message: message + ' Try again at Nov 26th, 2026 9:32 PM.' })
  const live = new CodexLiveProjection({
    emitRemoteEvent() {}, refreshAndPublishWorkspaces() {}, pendingRequestIds: new Map(),
  })
  const records: { event: { data: { reason: unknown } } }[] = []
  live.acceptCodexFrame({ sessionId: 'codex:thread', turn: 1, nextSeq: 0, queue: { push: (r: typeof records[number]) => records.push(r) } },
    { method: 'turn/completed', params: { threadId: thread.id, turn } })
  assert.deepEqual(records.at(-1)?.event.data.reason, expected)

  const terminalRecords: typeof records = []
  const statusEvents: unknown[][] = []
  const follow = { sessionId: 'codex:thread', threadId: thread.id, turn: 2, nextSeq: 0, activeTurnId: 't2', stepOpen: false,
    queue: { push: (record: typeof records[number]) => terminalRecords.push(record) } }
  const terminalLive = new CodexLiveProjection({
    emitRemoteEvent(event: string, args: unknown[]) { if (event === 'api-session/status') statusEvents.push(args) },
    refreshAndPublishWorkspaces() {}, pendingRequestIds: new Map([['codex:thread', 'request']]),
  })
  terminalLive.acceptCodexFrame(follow,
    { method: 'error', params: { threadId: thread.id, turnId: 't2', willRetry: false, error: turn.error } })
  assert.deepEqual(terminalRecords.at(-1)?.event.data.reason, { ...expected, turnId: 't2' })
  assert.equal(follow.activeTurnId, undefined)
  assert.deepEqual(statusEvents.at(-1), ['codex:thread', false])
  const settledRecords = terminalRecords.length
  terminalLive.acceptCodexFrame(follow,
    { method: 'turn/completed', params: { threadId: thread.id, turn: { ...turn, id: 't2' } } })
  assert.equal(terminalRecords.length, settledRecords)

  const domain = new CodexRemoteDomain({ enabled: true }, { warn() {} })
  const domainCalls: string[] = []
  let onStart = async (): Promise<unknown> => { throw new RpcError('CODEX_USAGE_LIMIT_EXCEEDED', message) }
  let status = 'idle'
  const materialized = () => ({ id: 'persisted', cwd: directory, status: { type: status }, turns: [{ id: 'old', status: 'completed', items: [] }] })
  domain.appServer = {
    isReady: () => true,
    async call(method: string) {
      domainCalls.push(method)
      if (method === 'thread/resume') { status = 'idle'; return { thread: materialized(), model: 'test' } }
      if (method === 'turn/start') return onStart()
      if (method === 'thread/unsubscribe') {
        status = 'notLoaded'
        queueMicrotask(() => domain.handleInbound({ kind: 'notification', method: 'thread/closed', params: { threadId: 'persisted' } }))
        return { status: 'unsubscribed' }
      }
      return { thread: materialized() }
    },
  }
  domain.available = true
  domain.readKnownThread = async () => ({ thread: materialized(), cwd: directory })
  domain.assertResultThreadAllowed = async () => {}
  domain.requireCodexWorkspacePath = async () => directory
  const peer = domain.createPeer({ connectionId: 'connection', peerDeviceId: 'phone' }, async () => {})
  await peer.call({ method: 'thread/resume', params: { threadId: 'persisted' } })
  await assert.rejects(peer.call({ method: 'turn/start', params: { threadId: 'persisted', input: [{ type: 'text', text: 'retry' }] } }),
    { code: 'CODEX_USAGE_LIMIT_EXCEEDED' })
  assert.equal(domainCalls.filter(call => call === 'thread/unsubscribe').length, 1)
  await peer.call({ method: 'thread/resume', params: { threadId: 'persisted' } })
  assert.equal(domainCalls.filter(call => call === 'thread/resume').length, 2)
  const start = () => peer.call({ method: 'turn/start', params: { threadId: 'persisted', input: [{ type: 'text', text: 'retry' }] } })
  const terminal = (id: string, willRetry: boolean) => domain.handleInbound({ kind: 'notification', method: 'error',
    params: { threadId: 'persisted', turnId: id, willRetry, error: turn.error } })
  onStart = async () => ({ turn: { id: 'notification-only' } })
  await start()
  await terminal('old', false)
  await terminal('notification-only', true)
  assert.equal(domain.turnOwners.get('persisted')?.turnId, 'notification-only')
  await terminal('notification-only', false)
  assert.equal(domain.turnOwners.has('persisted'), false)
  onStart = async () => {
    await terminal('early', false)
    return { turn: { id: 'early' } }
  }
  await start()
  assert.equal(domain.turnOwners.has('persisted'), false)
  onStart = async () => ({ turn: { ...turn, id: 'immediate-failure' } })
  await start()
  assert.equal(domain.turnOwners.has('persisted'), false)
  onStart = async () => ({ turn: { id: 'next' } })
  await start()
  await domain.handleInbound({ kind: 'notification', method: 'turn/completed',
    params: { threadId: 'persisted', turn: { ...turn, id: 'early' } } })
  assert.equal(domain.turnOwners.get('persisted')?.turnId, 'next')
})
