const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { EventEmitter } = require('node:events')
const { PassThrough } = require('node:stream')
const { ClientConnections, accountDevicesReader } = require('../src/client-connections.cjs')

test('shows authenticated clients, handles replaced sockets, and restores only this account’s history', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xw-client-history-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const directory = [ { deviceId: 'phone', role: 'client', name: '手机', platform: 'web', lastSeenAt: 3, online: true, identityKey: 'private-to-manager' },
    { deviceId: 'host', role: 'host', online: true }, { deviceId: 'unused', role: 'client', online: false } ]
  const monitor = new ClientConnections(dir, 'a', assert.fail)
  const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() })
  monitor.observe(child, 'silent', () => assert.fail('silent logging should not emit diagnostics'))
  const emit = (at, event, meta) => child.stdout.write(JSON.stringify({ scope: 'server:gateway', level: 'info', ts: new Date(at).toISOString(), event, meta }) + '\n')
  emit(1, 'ws_hello_authenticated', { role: 'host', deviceId: 'host' })
  emit(1, 'ws_hello_authenticated', { role: 'client', deviceId: 'phone' })
  emit(2, 'ws_peer_disconnected', { peerId: 'phone', code: 'CONNECTION_REPLACED' })
  emit(3, 'ws_hello_authenticated', { role: 'client', deviceId: 'phone' })
  emit(4, 'ws_connection_closed', { role: 'client', peerId: 'phone' })
  const connected = await monitor.snapshot(async () => directory)
  assert.deepEqual(connected.online.map(c => c.name), ['手机'])
  assert.deepEqual(connected.history.map(e => [e.at, e.kind]), [[3, 'connected'], [2, 'disconnected'], [1, 'connected']])
  assert.ok(!JSON.stringify(connected).includes('identityKey'))
  const afterLogout = await monitor.snapshot(async () => [])
  assert.equal(afterLogout.online.length, 0)
  assert.equal(afterLogout.history.length, 3)
  child.stdout.end()
  child.emit('close')
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ account: 'a', devices: {
    phone: { descriptor: { deviceId: 'phone', role: 'client', name: '手机', platform: 'web' }, lastSeenAt: 3 },
  } }))
  const reopened = await new ClientConnections(dir, 'a', assert.fail).snapshot()
  assert.equal(reopened.online.length, 0)
  assert.equal(reopened.history.length, 4)
  assert.equal(reopened.history[0].kind, 'disconnected')
  assert.deepEqual(await new ClientConnections(dir, 'b', assert.fail).snapshot(), { online: [], history: [] })
})

test('reuses the manager session for concurrent polls and renews it once when the Relay expires it', async t => {
  let logins = 0
  let minimum = 1
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.endsWith('/api/v1/auth/login')) return Response.json({ token: 'session-' + ++logins })
    assert.equal(new URL(url).pathname, '/api/v1/account/devices')
    return options.headers.authorization === 'Bearer session-' + minimum
      ? Response.json({ items: ['ok'] }) : new Response(null, { status: 401 })
  })
  const read = accountDevicesReader(8080, { account: 'tester', password: 'test-password' })
  assert.deepEqual(await Promise.all([read(), read()]), [['ok'], ['ok']])
  assert.equal(logins, 1)
  minimum = 2
  assert.deepEqual(await Promise.all([read(), read()]), [['ok'], ['ok']])
  assert.equal(logins, 2)
})
