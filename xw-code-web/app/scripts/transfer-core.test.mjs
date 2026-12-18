// node --expose-gc --experimental-transform-types --test scripts/transfer-core.test.mjs
import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { register } from 'node:module'

register(new URL('./ts-resolve-hooks.mjs', import.meta.url))
const { frameTransferStats, withFrameTransfers } = await import('../src/lib/transfer-core.ts')

function fixture(read) {
  const listeners = new Set()
  const reads = []
  const core = withFrameTransfers({
    onEvent(handler) {
      listeners.add(handler)
      return () => listeners.delete(handler)
    },
    async rpc(method, { transferId, index }) {
      assert.equal(method, 'harness.remote.transfer.read')
      reads.push([transferId, index])
      return { index, data: await read(transferId, index) }
    },
  })
  return { core, reads, emit(event) { for (const handler of listeners) handler(event) } }
}

function marker(transferId, totalBytes, totalChunks) {
  return { event: 'harness.remote.frame', data: { transfer: { kind: 'chunked', transferId, totalBytes, totalChunks } } }
}

test('broadcasts share a single ordered read, ignoring repeated markers before and after delivery', async () => {
  const gate = Promise.withResolvers()
  const { core, reads, emit } = fixture(async (id, index) => {
    await gate.promise
    return Buffer.from(index === 0 ? '{"value":"' : id + '"}').toString('base64')
  })
  const received = []
  const subscribe = name => core.onEvent(event => received.push([name, event.data]))
  subscribe('first')
  const unsubscribe = subscribe('second')
  const a = marker('a', 13, 2)
  emit(a)
  emit(structuredClone(a))
  emit({ event: 'inline', data: { value: 'middle' } })
  emit(marker('b', 13, 2))
  await setImmediate()
  assert.deepEqual(reads, [['a', 0]])
  assert.deepEqual(received, [])
  emit(a)
  unsubscribe()
  gate.resolve()
  await setImmediate()
  emit(structuredClone(a))
  emit({ event: 'inline', data: { value: 'end' } })
  await setImmediate()
  assert.deepEqual(reads, [['a', 0], ['a', 1], ['b', 0], ['b', 1]])
  assert.equal(received[0][1], received[1][1])
  assert.deepEqual(received.map(([name, data]) => [name, data.value]), [
    ['first', 'a'], ['second', 'a'], ['first', 'middle'], ['second', 'middle'],
    ['first', 'b'], ['second', 'b'], ['first', 'end'],
  ])
})

test('partial read failure affects all subscribers once and leaves subsequent deliveries usable', async t => {
  t.mock.method(console, 'warn', () => {})
  const { core, reads, emit } = fixture((id, index) => {
    if (id === 'broken' && index === 1) throw Error('interrupted')
    return 'e30=' // {}
  })
  const before = frameTransferStats.failed
  const received = []
  const record = event => received.push(event.data)
  core.onEvent(record)
  core.onEvent(record)
  emit(marker('broken', 4, 2))
  emit(marker('next', 2, 1))
  await setImmediate()
  emit(marker('broken', 4, 2))
  await setImmediate()
  assert.deepEqual(reads, [['broken', 0], ['broken', 1], ['next', 0]])
  assert.equal(frameTransferStats.failed - before, 1)
  assert.deepEqual(received, [{}, {}])
})

test('checks byte counts before allocation and decodes characters spanning chunks', async t => {
  t.mock.method(console, 'warn', () => {})
  const bytes = Buffer.from('"草稿"')
  const { core, reads, emit } = fixture((_, index) =>
    (index === 0 ? bytes.subarray(0, 2) : bytes.subarray(2)).toString('base64'))
  const values = []
  core.onEvent(event => values.push(event.data))
  const before = frameTransferStats.failed
  emit(marker('oversize', Number.MAX_SAFE_INTEGER, 1))
  emit(marker('overflow', bytes.length - 1, 2))
  emit(marker('short', bytes.length + 1, 2))
  emit(marker('valid', bytes.length, 2))
  await setImmediate()
  assert.ok(!reads.some(([id]) => id === 'oversize'))
  assert.equal(frameTransferStats.failed - before, 3)
  assert.deepEqual(values, ['草稿'])
})

test('idle subscribers release large frames without another transfer or a timer', {
  skip: !global.gc && 'requires node --expose-gc',
}, async () => {
  const bytes = Buffer.from(JSON.stringify({ streamId: 'stream-1', hasValue: true, value: { text: 'x'.repeat(4 * 1024 * 1024) } }))
  const chunks = []
  const size = 256 * 1024
  for (let i = 0; i < bytes.length; i += size) chunks.push(bytes.subarray(i, i + size).toString('base64'))
  const { core, reads, emit } = fixture((_, index) => chunks[index])
  const frames = []
  for (let i = 0; i < 4; i++) core.onEvent(event => frames.push(new WeakRef(event.data)))
  for (let i = 0; i < 16; i++) emit(marker(String(i), bytes.length, chunks.length))
  await setImmediate()
  assert.equal(reads.length, 16 * chunks.length)
  assert.equal(frames.length, 64)
  global.gc()
  assert.ok(frames.every(ref => ref.deref() === undefined))
  // Keep the same connection and subscriptions live across collection.
  emit(marker('15', bytes.length, chunks.length))
  await setImmediate()
  assert.equal(frames.length, 64)
  assert.equal(reads.length, 16 * chunks.length)
})
