const test = require('node:test')
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { randomBytes, randomUUID } = require('node:crypto')
const { once } = require('node:events')
const fs = require('node:fs')
const { createRequire } = require('node:module')
const { createServer } = require('node:net')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const { probePort } = require('../src/web-port.cjs')

const resources = path.join(__dirname, '../resources')
const relay = path.join(resources, 'server/dist/xw-local-relay.mjs')
const options = { skip: fs.existsSync(relay) ? false : 'requires the prepared desktop Relay', timeout: 15000 }
const host = '127.0.0.1'

async function start(t, busy) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xw-local-relay-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const root = path.join(dir, 'web')
  fs.mkdirSync(root)
  fs.writeFileSync(path.join(root, 'index.html'), '<html>fixture</html>')
  const blocker = createServer().listen(0, host)
  await once(blocker, 'listening')
  const first = blocker.address().port
  const second = await probePort(0, host)
  if (busy) t.after(() => blocker.close())
  else await new Promise(resolve => blocker.close(resolve))
  const [webPort, relayPort] = busy === 'relay' ? [second, first] : [first, second]
  const web = 'http://' + host + ':' + webPort
  const backend = 'http://' + host + ':' + relayPort
  const credentials = { email: 'fixture@example.invalid', password: randomUUID() }
  const child = spawn(process.execPath, [path.join(resources, 'web-server.mjs'), '--local-relay'], {
    windowsHide: true, cwd: dir, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], env: {
      ...process.env, HOST: host, PORT: String(webPort), STATIC_ROOT: root, BACKEND: backend, XW_CODE_RELAY_ORIGIN: '',
      DSH_SERVER_HOST: host, DSH_SERVER_PORT: String(relayPort), DSH_SERVER_PUBLIC_URL: web,
      DSH_SERVER_DATA_FILE: path.join(dir, 'state.json'), DSH_SERVER_LOG_LEVEL: 'info',
      DSH_SERVER_ACCOUNT: credentials.email, XW_CODE_DESKTOP_LOGIN_ACCOUNT: credentials.email, DSH_SERVER_PASSWORD: credentials.password,
    },
  })
  // Node can omit 'close' when the parent disconnects IPC before exit.
  const closed = once(child, 'exit')
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await closed
  })
  const webLog = []
  const relayLog = []
  child.on('message', message => { if (message.channel === 'web') webLog.push(message.line) })
  for (const stream of [child.stdout, child.stderr]) stream.on('data', data => relayLog.push(data))
  if (!busy) {
    let response
    for (let i = 0; i < 100 && child.exitCode === null; i++) {
      response = await fetch(web + '/healthz').catch(() => null)
      if (response?.ok) break
      await response?.body?.cancel()
      await delay(50)
    }
    assert.ok(response?.ok, 'local Web proxy did not become ready')
    assert.equal((await response.json()).status, 'ok')
    assert.equal(response.headers.get('x-dsh-lan'), 'disabled')
    assert.equal((await (await fetch(backend + '/healthz')).json()).status, 'ok')
  }
  return { child, closed, web, backend, webPort, relayPort, credentials, webLog, relayLog }
}

test('loopback Web and Relay serve the SPA and authenticated socket, keeping their logs separate', options, async t => {
  const { child, closed, web, backend, credentials, webLog, relayLog } = await start(t)
  assert.equal(await (await fetch(web + '/')).text(), '<html>fixture</html>')
  const post = (route, data, origin, token) => fetch(web + route, { method: 'POST', body: JSON.stringify(data),
    headers: { origin, 'content-type': 'application/json', ...(token && { authorization: 'Bearer ' + token }) } })
  const login = '/api/v1/auth/login'
  assert.equal((await post(login, credentials, backend)).status, 403)
  const { token } = await (await post(login, credentials, web)).json()
  const device = { deviceId: randomUUID(), name: 'Phone', role: 'client', platform: 'web',
    identityKey: randomBytes(32).toString('base64url'), clientVersion: '0.5.21-web' }
  const { accessToken } = await (await post('/api/v1/devices/register', { v: 1, device }, web, token)).json()
  const WebSocket = createRequire(relay)('ws')
  const url = web.replace('http:', 'ws:') + '/ws/v1/connect'
  await once(new WebSocket(url, { origin: backend }), 'error')
  const socket = new WebSocket(url, { origin: web })
  t.after(() => socket.terminate())
  await once(socket, 'open')
  const ack = once(socket, 'message')
  socket.send(JSON.stringify({ v: 1, type: 'hello', id: randomUUID(), timestamp: Date.now(),
    payload: { role: 'client', deviceId: device.deviceId, accessToken, protocols: [1], capabilities: [] } }))
  assert.equal(JSON.parse((await ack)[0]).type, 'hello.ack')
  // A live upgraded socket must not keep the shared child alive during restart.
  child.send({ type: 'shutdown' })
  assert.equal((await closed)[0], 0)
  assert.ok(webLog.some(line => line.startsWith('[web] listening on')))
  assert.match(relayLog.join(''), /ws_hello_authenticated/)
  assert.doesNotMatch(relayLog.join(''), /\[web\]/)
})

test('disconnecting the parent releases both loopback ports', options, async t => {
  const { child, closed, webPort, relayPort } = await start(t)
  child.disconnect()
  assert.equal((await closed)[0], 0)
  for (const port of [webPort, relayPort]) assert.equal(await probePort(port, host), port)
})

for (const busy of ['web', 'relay']) {
  test('an occupied ' + busy + ' port fails the entire local service', options, async t => {
    const { closed, webPort, relayPort } = await start(t, busy)
    assert.ok((await closed)[0] > 0)
    const free = busy === 'web' ? relayPort : webPort
    assert.equal(await probePort(free, host), free)
  })
}
