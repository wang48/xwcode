const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { createServer } = require('node:net')
const { spawn } = require('node:child_process')
const { randomUUID, randomBytes } = require('node:crypto')
const { once } = require('node:events')
const { setTimeout: delay } = require('node:timers/promises')
const { ClientConnections, accountDevicesReader, relayAuditLevel } = require('../src/client-connections.cjs')

const entry = process.env.XW_TEST_RELAY_ENTRY ?? path.join(__dirname, '../resources/server/dist/main.js')

test('Relay reports two live clients and retains the replaced and signed-out phone in history', {
  skip: fs.existsSync(entry) ? false : 'requires the prepared desktop Relay',
  timeout: 20000,
}, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xw-relay-clients-'))
  const server = createServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address()
  await new Promise(resolve => server.close(resolve))
  const origin = 'http://127.0.0.1:' + port
  const credentials = { account: 'test@local.invalid', password: randomUUID() }
  const relay = spawn(process.execPath, [entry], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: {
    ...process.env, DSH_SERVER_PORT: String(port), DSH_SERVER_HOST: '127.0.0.1', DSH_SERVER_PUBLIC_URL: origin,
    DSH_SERVER_ACCOUNT: credentials.account, DSH_SERVER_PASSWORD: credentials.password,
    DSH_SERVER_LOG_LEVEL: relayAuditLevel('silent'), DSH_SERVER_DATA_FILE: path.join(dir, 'state.json'),
  } })
  const closed = once(relay, 'close')
  const sockets = []
  t.after(async () => {
    for (const ws of sockets) ws.close()
    relay.kill()
    await closed
    fs.rmSync(dir, { recursive: true, force: true })
  })
  const monitor = new ClientConnections(dir, credentials.account, assert.fail)
  monitor.observe(relay, 'silent', () => {})
  const list = accountDevicesReader(port, credentials)
  const snapshot = () => monitor.snapshot(list)
  const post = async (route, body, token) => {
    const response = await fetch(origin + route, { method: 'POST', body: JSON.stringify(body),
      headers: { 'content-type': 'application/json', ...(token && { authorization: 'Bearer ' + token }) } })
    assert.ok(response.ok, route + ' returned ' + response.status)
    return response.json()
  }
  for (let i = 0; i < 100; i++) {
    if (await fetch(origin + '/healthz').then(r => r.ok).catch(() => false)) break
    await delay(50)
  }
  const { token } = await post('/api/v1/auth/login', { email: credentials.account, password: credentials.password })
  const register = async name => {
    const device = { deviceId: randomUUID(), name, role: 'client', platform: 'web',
      identityKey: randomBytes(32).toString('base64url'), clientVersion: '0.5.21-web' }
    const { accessToken } = await post('/api/v1/devices/register', { v: 1, device }, token)
    return { deviceId: device.deviceId, accessToken }
  }
  const connect = async (reader, capabilities = []) => {
    const ws = new WebSocket(origin.replace('http:', 'ws:') + '/ws/v1/connect')
    sockets.push(ws)
    await once(ws, 'open', { signal: AbortSignal.timeout(3000) })
    const ack = once(ws, 'message', { signal: AbortSignal.timeout(3000) })
    ws.send(JSON.stringify({ v: 1, type: 'hello', id: randomUUID(), timestamp: Date.now(),
      payload: { role: 'client', ...reader, protocols: [1], capabilities } }))
    assert.equal(JSON.parse((await ack)[0].data).type, 'hello.ack')
    return ws
  }
  const phone = await register('Phone')
  const desktop = await register('Desktop')
  assert.deepEqual(await snapshot(), { online: [], history: [] })
  const group = () => ['xw.multi-host.v1.' + randomUUID()]
  const closedWith = async (ws, code) => {
    const [event] = await once(ws, 'close', { signal: AbortSignal.timeout(3000) })
    assert.equal(event.code, code)
  }
  const first = group()
  const original = await connect(phone, first)
  const legacy = await connect(desktop)
  const [desktopSocket] = await Promise.all([connect(desktop), closedWith(legacy, 4003)])
  const sibling = await connect(phone, first)
  const extra = await connect(phone, first)
  original.close()
  await once(original, 'close', { signal: AbortSignal.timeout(3000) })
  assert.equal(sibling.readyState, WebSocket.OPEN)
  assert.equal(extra.readyState, WebSocket.OPEN)
  assert.equal((await snapshot()).online.length, 2)
  // A different page replaces all old sockets in one device-level transition.
  const second = group()
  const [replacement] = await Promise.all([connect(phone, second), closedWith(sibling, 4003), closedWith(extra, 4003)])
  const parallel = await connect(phone, second)
  assert.equal((await snapshot()).online.length, 2)
  const [revoke] = await Promise.all([
    fetch(origin + '/api/v1/devices/self', {
      method: 'DELETE', headers: { authorization: 'Bearer ' + phone.accessToken },
    }),
    closedWith(replacement, 4001), closedWith(parallel, 4001),
  ])
  assert.ok(revoke.ok)
  desktopSocket.close()
  let result
  for (let i = 0; i < 50; i++) {
    result = await snapshot()
    if (result.online.length === 0 && result.history.length === 8) break
    await delay(30)
  }
  assert.deepEqual(result.online, [])
  assert.deepEqual(result.history.filter(e => e.deviceId === phone.deviceId).map(e => e.kind),
    ['disconnected', 'connected', 'disconnected', 'connected'])
  assert.equal(result.history.length, 8)
  assert.ok(result.history.filter(e => e.deviceId === phone.deviceId).every(e => e.name === 'Phone'))
  relay.kill()
  await closed
  const restored = await new ClientConnections(dir, credentials.account, assert.fail).snapshot()
  assert.deepEqual(restored.online, [])
  assert.equal(restored.history.length, 8)
})
