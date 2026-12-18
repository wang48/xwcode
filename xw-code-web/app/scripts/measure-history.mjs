// Synthetic fixtures, no network. From app/ run:
// node --expose-gc --experimental-transform-types scripts/measure-history.mjs
import assert from 'node:assert/strict'
import { register } from 'node:module'
register(new URL('./ts-resolve-hooks.mjs', import.meta.url))
const { RemoteConnection } = await import('../src/lib/connection.ts')
const { projectCodexHistory } = await import('../src/vendor/client-core/codex-client.ts')
const { SessionHistoryCache } = await import('../src/ui/session-history-cache.ts')
const { outgoingTurn, trimOutgoing } = await import('../src/ui/outgoing-turn.ts')
if (!global.gc) throw new Error('Run this benchmark with --expose-gc')

const MiB = 1024 * 1024
const payload = (size, n) => JSON.parse(JSON.stringify(String.fromCharCode(65 + n % 26).repeat(size)))
const session = () => new RemoteConnection({ host: { deviceId: 'host' }, onEvent() {}, onState() {} })
const cache = () => new SessionHistoryCache({ serverUrl: 'http://example.test', account: 'example' }, true)
const message = (seq, text) => ({ event: { seq, type: 'user/message', data: { content: [{ type: 'text', text }] } } })
function heap() {
  global.gc()
  return process.memoryUsage().heapUsed
}
function report(name, delta) {
  console.log(name, (delta / MiB).toFixed(2), 'MiB of additional V8 heap after GC')
}

// End each retaining frame before measuring so the benchmark's own last
// row cannot keep an otherwise evicted payload alive.
async function visit(connection, id) {
  await connection.openSession(id)
  const rows = await connection.history(id)
  assert.equal(rows[0].text.length, MiB * 3)
  await connection.closeSession()
}

// Visit eight conversations with large text, then open a small one.
async function switches() {
  const connection = session()
  connection.alpha = {
    sessionHistory: async id => ({
      events: [message(1, id === 'last' ? 'hello' : payload(MiB * 3, Number(id)))],
    }),
  }
  const start = heap()
  for (let i = 0; i < 8; i++) await visit(connection, String(i))
  await connection.openSession('last')
  report('Eight 3 MiB conversations, after switching away:', heap() - start)
  assert.equal((await connection.history('last'))[0].text, 'hello')
}

function populateCache(previews) {
  for (let i = 0; i < 6; i++) {
    previews.write('host', String(i), [{ id: 'm', role: 'user', text: payload(1.5 * MiB, i) }], Date.now())
  }
}
function warmCache() {
  const previews = cache()
  const start = heap()
  populateCache(previews)
  report('Six recent 1.5 MiB conversations cached by the UI:', heap() - start)
  assert.equal(previews.isCurrent(), true)
}

// A passive preview must not pin the entire text it was sliced from.
function populatePreviews(previews) {
  for (let i = 0; i < 12; i++) {
    previews.writePreview('host', String(i), [{ id: 'm', role: 'assistant', text: payload(2 * MiB, i) }], Date.now())
  }
}
function prefetch() {
  const previews = cache()
  const start = heap()
  populatePreviews(previews)
  report('Twelve previews from 2 MiB responses:', heap() - start)
  assert.match(previews.read('host', '0')[0].text, /^A+…$/)
}

// Keep the projection alive without keeping its original thread or flattening
// its text in a renderer. The displayed prefix should own its storage.
function projectCommand() {
  const item = { id: 'cmd', type: 'commandExecution', command: 'run', aggregatedOutput: 'x'.repeat(100 * MiB) }
  return projectCodexHistory({ id: 'thread', turns: [{ id: 'turn', items: [item] }] })
}
function commandPreview() {
  const start = heap()
  const items = projectCommand()
  const held = heap() - start
  report('Codex command preview from 100 MiB of output:', held)
  assert.ok(held < 4 * MiB, 'the preview must release the original command output')
  assert.equal(items[0].text.length, 256 * 1024 + 2)
}

// Simulate navigating away from an accepted send before the other half
// of the echo/finish pair reaches the foreground subscription.
function populateSends(turns, running, trim) {
  for (let i = 0; i < 100; i++) {
    const id = 'codex:test-' + i
    const rows = Array.from({ length: 200 }, (_, n) => ({ id: id + '-' + n }))
    const text = 'check-' + i
    const image = { name: 'x.png', mediaType: 'image/png', data: payload(MiB / 2, i) }
    const turn = outgoingTurn(rows, text, [image])
    turn.acknowledged = true
    turn.started = running
    turn.finished = !running
    if (running) turn.echo = { id: 'echo-' + i, role: 'user', text, attachments: [{ name: 'x.png', reference: { attachmentId: 'x' } }] }
    turns.set(id, turn)
    if (trim) trimOutgoing(turns)
  }
}
function sends(running, trim) {
  const turns = new Map()
  const start = heap()
  populateSends(turns, running, trim)
  const state = running ? 'still running' : 'finished before echo'
  report('100 accepted 512 KiB sends, ' + state + (trim ? ', budgeted:' : ', unbounded:'), heap() - start)
  if (running) assert.equal(turns.size, 100)
  if (trim) assert.ok([...turns.values()].every(turn => !turn.user.attachments?.[0]?.uri))
  else assert.equal(turns.size, 100)
}

// Keep the number of entries, tools, text and token counts constant.
async function breakdown() {
  const connection = session()
  let reads = 0
  let atLastRead = 0
  connection.alpha = {
    sessionHistory: async () => {
      if (reads === 30) atLastRead = heap()
      const seq = 31 - reads++
      return { events: [message(seq, payload(MiB, seq))], hasMore: seq > 1 }
    },
  }
  const start = heap()
  await connection.history('sample')
  const result = await connection.contextBreakdown('sample')
  assert.equal(result.messagesTokens, 31 * (MiB / 4 + 8))
  report('DSH context estimate just before reading page 31:', atLastRead - start)
}

// A live turn followed by a native read. Allocate new strings on both reads,
// including one edited command, and keep the live reducer and UI rows in use.
async function reconciledTools() {
  const connection = session()
  const project = changed => projectCodexHistory({ id: 'thread', turns: [{
    id: 'turn', status: 'completed', items: Array.from({ length: 64 }, (_, i) => ({
      id: 'tool-' + i, type: 'commandExecution', command: 'run ' + i,
      aggregatedOutput: payload(240 * 1024, i === 0 && changed ? 1 : i),
    })),
  }] })
  const live = project(false)
  const start = heap()
  const client = { history: async () => ({ items: project(true), observedState: 'idle', running: false, awaitingSync: false }) }
  const { messages } = await connection.readCodexHistory(client, 'thread', 'codex:thread', 200, live)
  report('Reconcile 64 live tools, one changed:', heap() - start)
  assert.equal(messages.length, live.length)
  assert.notEqual(messages[0].toolOutput, live[0].text)
  assert.equal(messages[0].toolOutput.at(-1), 'B')
  for (let i = 1; i < messages.length; i++) assert.equal(messages[i].toolOutput, live[i].text)
}

console.log('Node', process.version)
await reconciledTools()
await switches()
warmCache()
prefetch()
commandPreview()
for (const running of [true, false]) {
  sends(running, false)
  sends(running, true)
}
await breakdown()
