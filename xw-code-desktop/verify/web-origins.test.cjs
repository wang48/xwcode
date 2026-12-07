const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { randomUUID } = require('node:crypto')
const { once } = require('node:events')
const { existsSync } = require('node:fs')
const { mkdir, mkdtemp, rm, writeFile } = require('node:fs/promises')
const http = require('node:http')
const { createRequire } = require('node:module')
const os = require('node:os')
const path = require('node:path')
const { createInterface } = require('node:readline')
const test = require('node:test')
const { pathToFileURL } = require('node:url')
const { probePort, requestOrigin, networkServiceUrls } = require('../src/web-port.cjs')

test('all-address mode advertises current interfaces and validates each numeric IPv4 origin against its socket', () => {
  const port = 18080
  const addresses = ['192.168.1.10', '10.0.0.20']
  const urls = addresses.map(address => 'http://' + address + ':' + port)
  const state = { phase: 'ready', bindAddress: '0.0.0.0', webPort: port, url: 'http://127.0.0.1:' + port }
  assert.deepEqual(networkServiceUrls(state, addresses), [...urls, state.url])
  assert.deepEqual(networkServiceUrls(state, []), [state.url])
  assert.deepEqual(networkServiceUrls({ ...state, bindAddress: addresses[0], url: urls[0] }, [addresses[1]]), [])
  for (const [index, address] of addresses.entries()) {
    const host = address + ':' + port
    const origin = urls[index]
    const req = { socket: { localAddress: address, localPort: port }, headers: { host, origin },
      headersDistinct: { host: [host], origin: [origin] } }
    assert.equal(requestOrigin(req, state.url), origin)
    assert.equal(requestOrigin({ ...req, socket: { ...req.socket, localAddress: addresses[1 - index] } }, state.url), null)
  }
})

const entry = path.join(__dirname, '../resources/server/dist/server.js')
test('an alternate Web origin supports login, directory discovery and WebSockets', {
  skip: existsSync(entry) ? false : 'requires the prepared desktop Relay',
  timeout: 10000,
}, async t => {
  const { createRemoteServer } = await import(pathToFileURL(entry))
  const WebSocket = createRequire(entry)('ws')
  const directory = await mkdtemp(path.join(os.tmpdir(), 'xw-web-origins-'))
  const staticRoot = path.join(directory, 'web')
  await mkdir(staticRoot)
  await writeFile(path.join(staticRoot, 'index.html'), '<html>XW Code</html>')
  const email = 'fixture@example.invalid'
  const password = randomUUID()
  const port = await probePort(0, '0.0.0.0')
  const canonical = 'http://127.0.0.1:' + port
  const alternate = 'http://localhost:' + port
  const relay = createRemoteServer({ publicUrl: canonical, account: email, password, logLevel: 'silent', dataFile: path.join(directory, 'state.json') })
  relay.server.listen(0, '127.0.0.1')
  await once(relay.server, 'listening')
  const proxy = spawn(process.execPath, [path.join(__dirname, '../src/web-server.mjs')], {
    windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, PORT: String(port), HOST: '0.0.0.0',
      BACKEND: 'http://127.0.0.1:' + relay.server.address().port, XW_CODE_RELAY_ORIGIN: canonical, STATIC_ROOT: staticRoot },
  })
  const closed = once(proxy, 'close')
  t.after(async () => {
    proxy.kill()
    await closed
    await relay.close()
    await rm(directory, { recursive: true, force: true })
  })
  for await (const line of createInterface({ input: proxy.stdout })) {
    if (line.startsWith('[web] listening on')) break
  }
  // Node fetch sets its own Fetch Metadata. Send the headers a browser uses for a link.
  const navigationHeaders = { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' }
  const getStatus = (pathname, headers) => new Promise((resolve, reject) => {
    http.get(canonical + pathname, { headers }, res => {
      res.resume()
      resolve(res.statusCode)
    }).on('error', reject)
  })
  assert.equal(await getStatus('/', navigationHeaders), 200)
  assert.equal(await getStatus('/', { ...navigationHeaders, 'sec-fetch-dest': 'iframe' }), 403)
  assert.equal(await getStatus('/api/v1/account/devices', navigationHeaders), 403)
  for (const origin of [canonical, alternate]) {
    const login = await fetch(origin + '/api/v1/auth/login', { method: 'POST',
      headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) })
    assert.equal(login.status, 200)
    const { token } = await login.json()
    const devices = await fetch(origin + '/api/v1/account/devices', { headers: { authorization: 'Bearer ' + token } })
    assert.equal((await devices.json()).serverUrl, origin)
    const socket = new WebSocket(origin.replace('http:', 'ws:') + '/ws/v1/connect', { family: 4, origin })
    await once(socket, 'open')
    const disconnected = once(socket, 'close')
    socket.close()
    await disconnected
  }
  const crossOrigin = await fetch(alternate + '/api/v1/auth/login', { method: 'POST', headers: { origin: canonical } })
  assert.equal(crossOrigin.status, 403)
  const foreignSocket = new WebSocket(alternate.replace('http:', 'ws:') + '/ws/v1/connect', { family: 4, origin: canonical })
  await once(foreignSocket, 'error')
})
