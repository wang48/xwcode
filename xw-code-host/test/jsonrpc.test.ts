import assert from 'node:assert/strict'
import type { ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough, Writable } from 'node:stream'
import test from 'node:test'
import { JsonRpcPeer } from '../src/agent-runtimes/jsonrpc.ts'

function fixture() {
  const stdout = new PassThrough()
  const stdin = new PassThrough()
  const child = Object.assign(new EventEmitter(), { stdout, stdin })
  const notifications: string[] = []
  const peer = new JsonRpcPeer(child as unknown as ChildProcess, {
    label: 'adapter',
    onRequest: method => method === 'session/request_permission' ? { outcome: 'cancelled' } : undefined,
    onNotification: method => notifications.push(method),
  })
  const receive = (frame: unknown) => stdout.write(JSON.stringify(frame) + '\n')
  const read = () => JSON.parse(stdin.read().toString())
  return { stdout, stdin, receive, read, notifications, peer }
}

test('an inbound call cannot resolve an outbound request with the same numeric ID', async () => {
  const { peer, receive, read, notifications } = fixture()
  const pending = peer.request('session/load', {})
  const { id } = read()
  receive({ id, method: 'session/request_permission', params: {} })
  assert.deepEqual(read(), { jsonrpc: '2.0', id, result: { outcome: 'cancelled' } })
  receive({ id: 0, method: 'unknown' })
  assert.equal(read().error.code, -32601)
  receive({ method: 'session/update' })
  assert.deepEqual(notifications, ['session/update'])
  receive({ id })
  receive({ id, result: { ok: true } })
  assert.deepEqual(await pending, { ok: true })
  const failure = peer.request('thread/read', {})
  receive({ id: read().id, error: { message: 'unavailable' } })
  await assert.rejects(failure, /adapter error: unavailable/)
})

test('an asynchronous stdin EPIPE rejects every pending call and closes the peer once', async () => {
  const failure = Object.assign(new Error('write EPIPE'), { code: 'EPIPE' })
  const stdin = new Writable({ write(_chunk, _encoding, done) { setImmediate(done, failure) } })
  const signals: string[] = []
  const child = Object.assign(new EventEmitter(), { stdin, kill: (signal: string) => signals.push(signal) })
  const peer = new JsonRpcPeer(child as unknown as ChildProcess, { label: 'adapter', defaultTimeoutMs: 1_000 })
  await Promise.all(['first', 'second'].map(method =>
    assert.rejects(peer.request(method, {}), error => error === failure),
  ))
  await assert.rejects(peer.request('later', {}), /adapter is closed/)
  peer.close()
  stdin.emit('error', failure)
  child.emit('close', 1, null)
  assert.deepEqual(signals, ['SIGTERM'])
})

test('a stdin error after a successful write also rejects an outstanding request', async () => {
  const { peer, stdin, read } = fixture()
  const pending = peer.request('initialize', {}, 1_000)
  assert.equal(read().method, 'initialize')
  const failure = new Error('broken pipe')
  stdin.destroy(failure)
  await assert.rejects(pending, error => error === failure)
})

test('a destroyed stdin reports a write callback error without waiting for a timeout', async () => {
  const stdin = new PassThrough().destroy()
  const child = Object.assign(new EventEmitter(), { stdin })
  const peer = new JsonRpcPeer(child as unknown as ChildProcess, { label: 'adapter', defaultTimeoutMs: 1_000 })
  await assert.rejects(peer.request('initialize', {}), { code: 'ERR_STREAM_DESTROYED' })
})

test('UTF-8 in JSON-RPC results survives arbitrary pipe boundaries', async () => {
  const { peer, receive, read, stdout } = fixture()
  const pending = peer.request('thread/list', {})
  const { id } = read()
  const result = { title: '中文 💡' }
  for (const byte of Buffer.from(JSON.stringify({ id, result }) + '\r\n')) stdout.write(Buffer.from([byte]))
  assert.deepEqual(await pending, result)
  const next = peer.request('thread/list', {})
  receive({ id: read().id, result: null })
  assert.equal(await next, null)
})
