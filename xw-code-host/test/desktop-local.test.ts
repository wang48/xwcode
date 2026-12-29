import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import test from 'node:test'
import { compileFunction } from 'node:vm'
import { buildSync, transformSync } from 'esbuild'

// Exercise the bundled wire format and the pinned business router in memory.
// Replace the process, account, network, filesystem observers and all Agents.
const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..')
const wire = buildSync({
  stdin: { resolveDir: root, contents: `
    export { desktopLocalPeer } from './src/desktop-local.mjs'
    export { RpcRouter } from './vendor/ds-harness-remote/dist/rpc-router.js'
    export { DesktopTransport } from '../xw-code-web/app/src/lib/desktop-transport.ts'
    export { RemoteClientCore } from '../xw-code-web/app/src/vendor/client-core/index.ts'
    export { hostExtension } from '../xw-code-web/app/src/lib/host-runtime-capabilities.ts'
    export { createRpcRequest, createEvent, encodeMessage, decodeMessage, MAX_SECURE_MESSAGE_BYTES } from '@dsh-remote/protocol'
  ` },
  alias: { '@dsh-remote/protocol': resolve(root, '../xw-code-web/app/src/vendor/protocol/index.ts') },
  bundle: true, write: false, format: 'cjs', platform: 'node',
})
const api = { exports: {} as Record<string, any> }
compileFunction(wire.outputFiles[0]!.text, ['module', 'require'])(api, require)
const { RpcRouter, createRpcRequest, encodeMessage, decodeMessage, hostExtension, MAX_SECURE_MESSAGE_BYTES } = api.exports
const runtimeCode = transformSync(readFileSync(resolve(root, 'src/host-runtime.mjs')), { format: 'cjs' }).code
const tick = () => new Promise(resolve => setImmediate(resolve))
const encode = (value: unknown) => Buffer.from(encodeMessage(value)).toString('base64')
type Packet = { id: string; type: string; data?: string }

async function fixture(remote = false) {
  const sent: Packet[] = []
  const events: string[] = []
  const incoming: unknown[] = []
  const remoteEvents: unknown[] = []
  const ipc = Object.assign(new EventEmitter(), {
    connected: true, env: {},
    send(packet: Packet, done: (err?: Error) => void) { sent.push(packet); done() },
  })
  const gateway = {
    call(params: unknown): unknown { incoming.push(params); return params },
    closeAll() { events.push('streams.close') },
  }
  let changed!: (backend: string) => void
  class Upstream {
    config = { desktopIpc: true, forceRelay: remote }
    localGateway = { supportsCarrier: true }
    serverApi = remote ? {} : undefined
    codex = { start: () => events.push('codex'), status: () => ({ enabled: true }) }
    acp = { start: () => events.push('acp'), desktopMode: 'read', enabledBackends: () => ['claude'] }
    connections = {
      createRouter: (context: { connectionId: string; peerDeviceId: string }) => {
        events.push(context.connectionId)
        assert.equal(context.peerDeviceId, 'local-desktop')
        return new RpcRouter(undefined, undefined, undefined, gateway, () => this.hostCapabilities())
      },
      connectionCount: () => remote ? 1 : 0,
      async send(msg: unknown) { remoteEvents.push(msg) },
    }
    readHarnessVersion() { events.push('version'); return 'fixture' }
    hostCapabilities() { return ['agent.acp.claude.v1', 'agent.acp.terminal.v1', 'harness.remote.v3'] }
    start() { events.push('network') }
    close() { events.push('runtime.close') }
  }
  const mocks = {
    ...api.exports, HostPluginRuntime: Upstream, createTaskPushReporter() {},
    observeCatalogChanges({ notify }: { notify: typeof changed }) { changed = notify; return () => events.push('catalog.close') },
  }
  const entry = { exports: {} as Record<string, any> }
  compileFunction(runtimeCode, ['module', 'require', 'process'])(entry, () => mocks, ipc)
  const runtime = new entry.exports.HostPluginRuntime()
  await runtime.start()
  const emit = (type: string, id: string, data?: string) => ipc.emit('message', { type, id, data })
  const open = async (id: string) => { emit('xw-local-open', id); await tick() }
  const call = (id: string, method: string, params: unknown) =>
    emit('xw-local-send', id, encode(createRpcRequest(method, params)))
  const last = () => decodeMessage(Buffer.from(sent.at(-1)!.data!, 'base64'))
  return { runtime, ipc, sent, events, incoming, remoteEvents, gateway, changed, emit, open, call, last }
}

test('local IPC uses the same Host capabilities, read-only grants and catalog invalidations without remote authorization', async () => {
  for (const remote of [false, true]) {
    const f = await fixture(remote)
    assert.deepEqual(f.events, remote ? ['acp', 'network'] : ['acp', 'codex', 'version'])
    const id = randomUUID()
    await f.open(id)
    assert.deepEqual(f.sent, [{ type: 'xw-local-ready', id }])
    f.call(id, 'harness.transport.describe', {})
    await tick()
    const capabilities = f.last().payload.result.capabilities
    assert.ok(capabilities.includes(hostExtension.claudeDesktop))
    assert.ok(capabilities.includes(hostExtension.codexSubmit))
    assert.ok(!capabilities.includes(hostExtension.claudeInput))
    assert.ok(!capabilities.includes('agent.acp.terminal.v1'))
    f.call(id, 'harness.remote.call', { example: '本机' })
    await tick()
    assert.deepEqual(f.last().payload.result, { example: '本机' })
    f.changed('harness')
    assert.equal(f.last().payload.event, 'xw.catalog.changed')
    f.runtime.codex.onAccountQuotaChanged()
    assert.equal(f.last().payload.event, 'xw.accountQuota.changed')
    assert.equal(f.remoteEvents.length, remote ? 2 : 0)
    assert.equal(f.runtime.hostCapabilities().includes(hostExtension.claudeInput), false)
    await f.runtime.close()
    assert.deepEqual(f.sent.at(-1), { type: 'xw-local-closed', id })
    assert.deepEqual(f.events.slice(-3), ['streams.close', 'catalog.close', 'runtime.close'])
    assert.deepEqual(f.ipc.eventNames(), [])
  }
})

test('replacing local IPC releases streams and rejects old packets and late replies without blocking interrupts', async () => {
  const f = await fixture()
  const old = randomUUID()
  const next = randomUUID()
  await f.open(old)
  let finish!: () => void
  f.gateway.call = () => new Promise<void>(resolve => { finish = resolve })
  f.call(old, 'harness.remote.call', {})
  f.call(old, 'remote.history.configure', { compact: true })
  await tick()
  assert.equal(f.last().payload.result.compact, true)
  await f.open(next)
  assert.deepEqual(f.sent.slice(-2), [{ type: 'xw-local-closed', id: old }, { type: 'xw-local-ready', id: next }])
  assert.deepEqual(f.events.slice(-2), ['streams.close', 'ipc:' + next])
  const count = f.sent.length
  finish()
  await f.open(old)
  f.emit('xw-local-close', old)
  f.emit('xw-local-send', old, 'bad')
  f.call(old, 'harness.transport.describe', {})
  await tick()
  assert.equal(f.sent.length, count)
  f.ipc.connected = false
  f.ipc.emit('disconnect')
  await f.runtime.close()
  assert.equal(f.events.filter(event => event === 'streams.close').length, 2)
  assert.deepEqual(f.ipc.eventNames(), [])
})

test('local IPC drops malformed requests, caps packets and recovers after a large reply', async () => {
  const f = await fixture()
  await f.open('not-a-uuid')
  assert.deepEqual(f.sent, [])
  for (const data of ['bad!', encode({}), encode(api.exports.createEvent('xw.catalog.changed', {})),
    Buffer.alloc(MAX_SECURE_MESSAGE_BYTES + 1).toString('base64')]) {
    const id = randomUUID()
    await f.open(id)
    f.emit('xw-local-send', id, data)
    await tick()
    assert.deepEqual(f.sent.at(-1), { type: 'xw-local-closed', id })
  }
  assert.deepEqual(f.incoming, [])
  const id = randomUUID()
  await f.open(id)
  f.gateway.call = () => 'x'.repeat(MAX_SECURE_MESSAGE_BYTES)
  f.call(id, 'harness.remote.call', {})
  await tick()
  assert.equal(f.last().payload.code, 'RESPONSE_TOO_LARGE')
  f.call(id, 'harness.transport.describe', {})
  await tick()
  assert.equal(f.last().type, 'rpc.response')
  f.emit('xw-local-close', id)
  await f.runtime.close()
  assert.deepEqual(f.sent.at(-1), { type: 'xw-local-closed', id })
})

test('desktop IPC carries RemoteClientCore requests, events and reconnection through the main frame and Host', async t => {
  const { desktopPeer } = require('../../xw-code-desktop/src/desktop-peer.cjs')
  const { DesktopTransport, RemoteClientCore } = api.exports
  function link(host: Awaited<ReturnType<typeof fixture>>) {
    const child = Object.assign(new EventEmitter(), {
      connected: true,
      send(packet: Packet, done: () => void) {
        queueMicrotask(() => { host.ipc.emit('message', structuredClone(packet)); done() })
      },
    })
    host.ipc.send = (packet: Packet, done: () => void) => {
      host.sent.push(packet)
      queueMicrotask(() => { child.emit('message', structuredClone(packet)); done() })
    }
    t.after(async () => host.runtime.close())
    return child
  }
  const first = await fixture(true)
  let child = link(first)
  const renderer = new EventEmitter()
  const frame = {
    detached: false,
    send(channel: string, id: string, data?: Uint8Array) {
      queueMicrotask(() => renderer.emit(channel, id, structuredClone(data)))
    },
  }
  const event = { senderFrame: frame }
  const peer = desktopPeer({ current: () => child, allowed: (e: typeof event) => e.senderFrame === frame })
  const bridge = {
    open: () => peer.open(event),
    close: (id: string) => peer.release(event, id),
    send: (id: string, data: Uint8Array) => peer.send(event, id, structuredClone(data)),
    subscribe(fn: () => void) {
      renderer.on('desktop:local-data', fn)
      return () => renderer.off('desktop:local-data', fn)
    },
  }
  const connect = async () => {
    const core = new RemoteClientCore(new DesktopTransport(bridge), 1500)
    await core.connect()
    assert.deepEqual(core.getStats(), { mode: 'IPC', connected: true })
    assert.ok((await core.rpc('harness.transport.describe', {})).capabilities.includes(hostExtension.declaration))
    return core
  }
  const original = await connect()
  const notifications: string[] = []
  original.onEvent((msg: { event: string }) => notifications.push(msg.event))
  first.changed('harness')
  const params = { prompt: '本机测试', items: ['α', 'β'] }
  assert.deepEqual(await original.rpc('harness.remote.call', params), params)
  assert.deepEqual(notifications, ['xw.catalog.changed'])
  const old = first.sent[0]!.id
  assert.throws(() => peer.send({ senderFrame: {} }, old, new Uint8Array(1)))
  let finish!: () => void
  first.gateway.call = () => new Promise<void>(resolve => { finish = resolve })
  const interrupted = assert.rejects(original.rpc('harness.remote.call', {}), { code: 'TRANSPORT_CLOSED' })
  await tick()
  child.connected = first.ipc.connected = false
  child.emit('disconnect')
  first.ipc.emit('disconnect')
  await interrupted
  assert.equal(peer.connected(), false)
  assert.equal(renderer.listenerCount('desktop:local-data'), 0)

  const second = await fixture()
  child = link(second)
  const replacement = await connect()
  assert.notEqual(second.sent[0]!.id, old)
  finish()
  assert.throws(() => bridge.send(old, new Uint8Array(1)))
  bridge.close(old)
  assert.deepEqual(await replacement.rpc('harness.remote.call', { again: true }), { again: true })
  assert.deepEqual(second.incoming, [{ again: true }], 'never replay an interrupted send')
  await replacement.close()
  await tick()
  assert.equal(peer.connected(), false)
  assert.equal(child.listenerCount('message'), 0)
  assert.equal(renderer.listenerCount('desktop:local-data'), 0)
  assert.equal(second.events.at(-1), 'streams.close')
})
