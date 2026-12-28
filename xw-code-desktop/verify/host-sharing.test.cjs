const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { spawn } = require('node:child_process')
const { randomUUID, randomBytes } = require('node:crypto')
const { once, EventEmitter } = require('node:events')
const { createServer } = require('node:net')
const { setTimeout: delay } = require('node:timers/promises')
const { sharingStore, publishedEnv, attachUnlock, authorizeHost, readWorkspaceGrant } = require('../src/host-sharing.cjs')
const { sharingOrigin } = require('../src/server-endpoints.cjs')

const entry = process.env.XW_TEST_RELAY_ENTRY ?? path.resolve(__dirname, '../resources/server/dist/main.js')
const host = path.resolve(__dirname, '../../xw-code-host/dist/standalone.mjs')
const account = 'share@example.invalid'
const seal = {
  isEncryptionAvailable: () => true,
  encryptString: s => Buffer.from(s).reverse(),
  decryptString: b => b.reverse().toString(),
}
function temporary(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'host-share-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  return root
}

test('sharing needs an explicit safe origin and a working system key store', t => {
  for (const url of ['http://100.63.255.255', 'http://100.128.0.1', 'http://public.example', 'https://a:b@host', 'https://host/?token=x']) assert.equal(sharingOrigin(url), null)
  for (const url of ['http://100.64.0.1:8080', 'http://100.127.255.255', 'http://[fd7a:115c:a1e0::1]', 'https://home.test']) assert.equal(sharingOrigin(url), url)
  const root = temporary(t)
  const store = sharingStore(root, seal)
  const a = store.create('https://a.test', account)
  assert.equal(a.enabled, false)
  assert.notEqual(path.dirname(a.dataDir), path.dirname(store.create('https://b.test', account).dataDir))
  assert.notEqual(path.dirname(a.dataDir), path.dirname(store.create(a.endpoint, 'b@example.invalid').dataDir))
  store.save(a)
  assert.equal(store.load().key, a.key)
  assert.ok(!fs.readFileSync(path.join(root, 'host-sharing.bin')).includes(a.key))
  for (const failed of [{ isEncryptionAvailable: () => false }, { ...seal, getSelectedStorageBackend: () => 'basic_text' }]) {
    assert.throws(() => sharingStore(root, failed).load(), /安全存储/)
    assert.throws(() => sharingStore(root, failed).save(a), /安全存储/)
  }
  a.enabled = true
  store.save(a)
  sharingStore(root, { isEncryptionAvailable: () => false }).pause()
  assert.equal(store.load().enabled, false)
  assert.equal(store.load().key, a.key)
  store.save(a)
  assert.equal(store.load().enabled, true)
  store.clear()
  assert.equal(store.load(), null)
})

test('a grant requires the same origin, account and login across confirmation', async () => {
  class Channel {
    port1 = Object.assign(new EventEmitter(), { close() {}, start() {} })
    port2 = { postMessage: data => this.port1.emit('message', { data }), close() {} }
  }
  const endpoint = 'https://a.test'
  const data = { endpoint, account, deviceId: randomUUID(), generation: randomUUID() }
  const read = (reply, generation) => readWorkspaceGrant(Channel, { postMessage: (_, target, [port]) => {
    assert.equal(target.generation, generation)
    port.postMessage(reply)
    port.postMessage(null)
  } }, endpoint, account, generation)
  const token = { ...data, accessToken: randomUUID() }
  assert.deepEqual(await read(data), data)
  await assert.rejects(read(token))
  for (const mismatch of [{ endpoint: 'https://wrong.test' }, { account: 'other' }, { generation: 'old' }, { accessToken: '' }]) {
    await assert.rejects(read({ ...token, ...mismatch }, data.generation), /登录/)
  }
  assert.deepEqual(await read(token, data.generation), token)
})

test('the workspace preload sends one token per confirmation and invalidates stale grants', async () => {
  const endpoint = 'https://office.example.invalid'
  const exposed = {}
  const ipcRenderer = new EventEmitter()
  const session = { account, serverUrl: endpoint, accessToken: randomUUID(), deviceId: randomUUID(), accessTokenExpiresAt: Date.now() + 3600000 }
  let expire
  require('node:vm').runInNewContext(fs.readFileSync(require.resolve('../preload.js'), 'utf8'), {
    require: () => ({ ipcRenderer, contextBridge: { exposeInMainWorld(name, value) { exposed[name] = value } } }),
    process: { argv: ['--dsh-workspace-settings'], isMainFrame: true, platform: 'darwin' },
    window: { addEventListener() {} }, localStorage: { getItem: () => JSON.stringify(session) },
    location: new URL(endpoint + '/__dsh_console__/index.html'), crypto: require('node:crypto').webcrypto,
    setTimeout(callback) { expire = callback },
  })
  assert.equal(exposed.desktopShell, undefined)
  const calls = []
  ipcRenderer.invoke = (...args) => { calls.push(args); return 'offline' }
  const readIssue = exposed.desktopSettings.publishedHostIssue
  assert.equal(await readIssue('another', 'host'), undefined)
  assert.equal(await readIssue(account, 'host'), 'offline')
  assert.deepEqual(calls, [['desktop:published-host-issue', account, 'host']])
  class Channel {
    port1 = Object.assign(new EventEmitter(), { start() {}, close() {} })
    port2 = { postMessage: data => this.port1.emit('message', { data }), close() {} }
  }
  const contents = { postMessage: (name, target, ports) => ipcRenderer.emit(name, { ports }, target) }
  const read = (generation, verifyOnly) => readWorkspaceGrant(Channel, contents, endpoint, account, generation, verifyOnly)
  const first = await read()
  assert.equal(first.accessToken, undefined)
  assert.equal((await read(first.generation)).accessToken, session.accessToken)
  assert.equal((await read(first.generation, true)).accessToken, undefined)
  await assert.rejects(read(first.generation))
  const second = await read()
  session.accessToken = randomUUID()
  await assert.rejects(read(second.generation))
  const third = await read()
  expire()
  await assert.rejects(read(third.generation))
  const fourth = await read()
  await read(fourth.generation)
  session.deviceId = randomUUID()
  await assert.rejects(read(fourth.generation, true))
})

// Terminate TLS on loopback for an isolated Relay. Only the test clients
// trust this temporary certificate. Keep certificate and hostname checks on.
async function tlsEndpoint(t, root, relayPort) {
  const cert = path.join(root, 'server.pem'), key = path.join(root, 'server.key')
  const config = path.join(root, 'tls.cnf')
  fs.writeFileSync(config, '[req]\ndistinguished_name=dn\nprompt=no\nx509_extensions=ext\n[dn]\nCN=localhost\n[ext]\nsubjectAltName=IP:127.0.0.1\n')
  require('node:child_process').execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes',
    '-days', '1', '-config', config, '-keyout', key, '-out', cert], { stdio: 'ignore' })
  const sockets = new Set()
  const server = require('node:tls').createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(cert) }, client => {
    const upstream = require('node:net').connect(relayPort, '127.0.0.1')
    upstream.on('error', () => client.destroy()).on('close', () => client.destroy())
    client.on('error', () => upstream.destroy()).on('close', () => upstream.destroy())
    client.pipe(upstream).pipe(client)
  })
  server.on('connection', socket => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.close(); for (const socket of sockets) socket.destroy() })
  return { endpoint: `https://127.0.0.1:${server.address().port}`, cert }
}

for (const secure of [false, true]) test(`${secure ? 'HTTPS' : 'HTTP'} Relay grants two outbound Hosts, preserves encrypted identities on restart and revokes independently`, {
  skip: !fs.existsSync(entry) || !fs.existsSync(host) ? 'requires built Host and prepared Relay'
    : secure && require('node:child_process').spawnSync('openssl', ['version']).status !== 0 ? 'requires openssl' : false,
  timeout: 30000,
}, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'host-share-'))
  const server = createServer().listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address()
  await new Promise(resolve => server.close(resolve))
  const relay = `http://127.0.0.1:${port}`
  const { endpoint, cert } = secure ? await tlsEndpoint(t, root, port) : { endpoint: relay }
  if (cert) {
    // authorizeHost only passes through explicitly selected environment values.
    // Node reads NODE_EXTRA_CA_CERTS on process start, so this applies to children.
    const previous = process.env.NODE_EXTRA_CA_CERTS
    process.env.NODE_EXTRA_CA_CERTS = cert
    t.after(() => {
      if (previous === undefined) delete process.env.NODE_EXTRA_CA_CERTS
      else process.env.NODE_EXTRA_CA_CERTS = previous
    })
  }
  const password = randomUUID()
  const children = new Set()
  const start = (script, env) => {
    const child = spawn(process.execPath, [script], { cwd: root, stdio: ['ignore', 'ignore', 'pipe', 'ipc'], env: {
      SystemRoot: process.env.SystemRoot || '', HOME: root, USERPROFILE: root, CLAUDE_CONFIG_DIR: path.join(root, '.claude'),
      CODEX_HOME: path.join(root, '.codex'), DSH_HOME: path.join(root, '.dsh'), ...env,
    } })
    child.stderr.resume()
    children.add(child)
    child.done = once(child, 'exit').then(() => children.delete(child))
    return child
  }
  t.after(async () => {
    await Promise.all([...children].map(child => { child.kill(); return child.done }))
    fs.rmSync(root, { recursive: true, force: true })
  })
  const wait = async (check, label) => {
    for (let i = 0; i < 100; i++) {
      if (await check()) return
      await delay(60)
    }
    assert.fail(label)
  }
  start(entry, { DSH_SERVER_HOST: '127.0.0.1', DSH_SERVER_PORT: String(port), DSH_SERVER_PUBLIC_URL: endpoint,
    DSH_SERVER_DATA_FILE: path.join(root, 'relay.json'), DSH_SERVER_ACCOUNT: account, DSH_SERVER_PASSWORD: password })
  await wait(() => fetch(relay + '/healthz').then(res => res.ok, () => false), 'Relay startup')
  const http = secure ? require('node:https') : require('node:http')
  const ca = cert && fs.readFileSync(cert)
  const request = async (route, body, token) => {
    const req = http.request(endpoint + '/api/v1/' + route, { method: body ? 'POST' : 'GET', ca,
      headers: { origin: endpoint, 'content-type': 'application/json', ...(token && { authorization: 'Bearer ' + token }) } })
    const response = once(req, 'response')
    req.end(JSON.stringify(body))
    const [res] = await response
    assert.equal(res.statusCode, 200, route)
    if (secure) assert.equal(res.socket.authorized, true)
    return new Response(res).json()
  }
  const login = await request('auth/login', { email: account, password })
  const { accessToken } = await request('devices/register', { v: 1, device: { name: 'Browser', platform: 'web', role: 'client',
    deviceId: randomUUID(), clientVersion: '0.6.4', identityKey: randomBytes(32).toString('base64url') } }, login.token)
  const list = async () => (await request('devices', undefined, accessToken)).items
  const store = sharingStore(root, seal)
  const a = store.create(endpoint, account), b = store.create(endpoint, account)
  await assert.rejects(authorizeHost(host, a, 'authorize', randomUUID()))
  assert.equal((await list()).length, 0)
  for (const target of [a, b]) {
    target.deviceId = await authorizeHost(host, target, 'authorize', accessToken)
    for (const file of ['device.key', 'server-credentials.json']) {
      const blob = fs.readFileSync(path.join(target.dataDir, 'identity', file), 'utf8')
      assert.ok(blob.startsWith('xw1:') && !blob.includes(account) && !blob.includes(accessToken))
    }
  }
  assert.notEqual(a.deviceId, b.deviceId)
  const run = target => {
    const child = start(host, { ...publishedEnv(target), ...(cert && { NODE_EXTRA_CA_CERTS: cert }),
      DSH_HOST_FORCE_RELAY: '1', DSH_HOST_CODEX: '0', DSH_HOST_CLAUDE: '0' })
    attachUnlock(child, target)
    return child
  }
  const first = run(a)
  const second = run(b)
  const both = async () => (await list()).filter(x => x.online).length === 2
  await wait(both, 'both computers online')
  assert.ok((await list()).every(x => x.webRtcEnabled === false))
  first.kill()
  await first.done
  await wait(async () => (await list()).filter(x => x.online).length === 1, 'stopped only first')
  const invalid = run({ ...a, key: b.key })
  await invalid.done
  assert.notEqual(invalid.exitCode, 0)
  a.enabled = true
  store.save(a)
  const resumed = run(store.load())
  await wait(both, 'same pairing after restart')
  resumed.disconnect()
  await resumed.done
  // Also exercise the first hello after an offline revocation. The running
  // installation still has its original sealed credentials in this case.
  const cached = path.join(a.dataDir, 'identity', 'server-credentials.json')
  const sealed = fs.readFileSync(cached)
  await authorizeHost(host, a, 'revoke')
  fs.writeFileSync(cached, sealed, { mode: 0o600 })
  const stale = run(a)
  let refused = false
  stale.on('message', message => { if (message?.type === 'xw-host-unauthorized') refused = true })
  await wait(() => refused && !children.has(stale), 'offline revocation stops the returning Host')
  const remaining = await list()
  assert.deepEqual(remaining.map(x => x.deviceId), [b.deviceId])
  assert.ok(remaining[0].online)
  await assert.rejects(authorizeHost(host, a, 'authorize', accessToken), /撤销/)
  // The second Host is still running. A server-side invalidation must make
  // the live process notify the desktop and quit instead of registering again.
  let unauthorized = false
  second.on('message', message => { if (message?.type === 'xw-host-unauthorized') unauthorized = true })
  await authorizeHost(host, b, 'revoke')
  await wait(() => unauthorized && !children.has(second), 'revoked Host stopped and notified its owner')
  assert.deepEqual(await list(), [])
})
