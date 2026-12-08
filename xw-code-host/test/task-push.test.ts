import assert from 'node:assert/strict'
import test from 'node:test'

const { createTaskPushReporter, harnessTaskListener } = await import(new URL('../src/task-push.mjs', import.meta.url).href)

test('DSH observes completed turns and outstanding approvals without forwarding text, automatic approvals or subagents', () => {
  const events: [string, string, string, string, (() => boolean)?][] = []
  const listen = harnessTaskListener((...event: typeof events[number]) => events.push(event))
  const session = { id: 'one', header: { cwd: '/private' } }
  const finished = { type: 'turn/end', seq: 4, data: { reason: { kind: 'completed' }, text: 'private' } }
  listen(session, finished)
  listen(session, { ...finished, data: { reason: { kind: 'aborted' } } })
  listen({ id: 'agent', header: { origin: 'subagent' } }, finished)
  listen(session, { type: 'approval/asked', data: { id: 'r', toolName: 'private tool' } })
  assert.equal(events[1]![4]?.(), true)
  listen(session, { type: 'approval/decided', data: { id: 'r' } })
  assert.equal(events[1]![4]?.(), false)
  assert.deepEqual(events.map(event => event.slice(0, 4)), [
    ['dsh', 'one', 'completed', '4'], ['dsh', 'one', 'approval', 'r'],
  ])
})

test('Host push checks for subscribers before sending metadata and still works with no foreground peer', async () => {
  const requests: { path: string; init: RequestInit; token: string }[] = []
  let deviceId: string | undefined = 'host'
  let enabled = false
  const report = createTaskPushReporter({
    authenticate: async () => ({ deviceId, accessToken: 'test-token' }),
    publicRequest: async (path: string, init: RequestInit, token: string) => {
      requests.push({ path, init, token })
      return { enabled }
    },
  }, () => deviceId)
  await report('codex', 'thread', 'completed', 'turn-1')
  assert.deepEqual(requests.map(item => item.path), ['/api/v1/push/status'])
  enabled = true
  const send = () => report('codex', 'thread', 'completed', 'turn-2')
  await Promise.all([send(), send()])
  const posts = () => requests.filter(item => item.path.endsWith('/events'))
  assert.equal(posts().length, 1)
  const { init, token } = posts()[0]!
  assert.equal(init.method, 'POST')
  assert.equal(init.redirect, 'error')
  assert.equal(token, 'test-token')
  const body = JSON.parse(String(init.body))
  assert.match(body.eventId, /^[a-f0-9]{64}$/)
  assert.deepEqual(body, { backend: 'codex', sessionId: 'codex:thread', kind: 'completed', eventId: body.eventId })
  await send()
  assert.deepEqual(posts()[1]?.init.body, init.body, 'Relay can deduplicate replayed events')
  await report('codex', 'forbidden', 'completed', 'turn-3', () => false)
  await report('codex', 'old', 'completed', 'turn-4', () => { deviceId = undefined; return true })
  await send()
  assert.equal(posts().length, 2)
})

test('pending approvals are rechecked at delivery and partial failure retries the same occurrence', async t => {
  // The daemon owns active sockets. Supply a live handle while its unreferenced
  // backoff timers run in the isolated test process.
  const keepAlive = setInterval(() => {}, 1000)
  t.after(() => clearInterval(keepAlive))
  const sent: Record<string, string>[] = []
  const report = createTaskPushReporter({
    authenticate: async () => ({ deviceId: 'host', accessToken: 'test-token' }),
    publicRequest: async (path: string, init: RequestInit) => {
      if (!path.endsWith('/events')) return { enabled: true }
      sent.push(JSON.parse(String(init.body)))
      if (sent.length === 1) throw Object.assign(new Error('temporary failure'), { retryable: true })
    },
  }, () => 'host')
  await Promise.all([
    report('dsh', 'auto-answered', 'approval', 'a', () => false),
    report('claude', 'waiting', 'approval', 'p', () => true),
  ])
  assert.deepEqual(sent.map(event => [event.sessionId, event.kind]), [
    ['claude:waiting', 'approval'], ['claude:waiting', 'approval'],
  ])
  assert.equal(sent[0]!.eventId, sent[1]!.eventId)
})
