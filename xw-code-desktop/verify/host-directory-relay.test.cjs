const assert = require('node:assert/strict')
const { randomUUID, randomBytes } = require('node:crypto')
const { once } = require('node:events')
const { existsSync, mkdtempSync, rmSync } = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const { setTimeout: delay } = require('node:timers/promises')
const { pathToFileURL } = require('node:url')

// Exercise both the standalone Relay and the shared loopback process when
// this suite runs against a prepared desktop distribution.
require('./local-relay-cases.cjs')

const entry = path.join(__dirname, '../resources/server/dist/server.js')
test('renaming the desktop login preserves device identity, tokens and revocations', {
  skip: existsSync(entry) ? false : 'requires the prepared desktop Relay',
}, async t => {
  const { createRemoteServer } = await import(pathToFileURL(entry))
  const directory = mkdtempSync(path.join(os.tmpdir(), 'xw-login-'))
  const config = { dataFile: path.join(directory, 'state.json'), publicUrl: 'http://localhost:8080',
    account: 'original@local.dsh', password: randomUUID(), logLevel: 'silent' }
  const previousLogin = process.env.XW_CODE_DESKTOP_LOGIN_ACCOUNT
  delete process.env.XW_CODE_DESKTOP_LOGIN_ACCOUNT
  let relay
  let origin
  async function start() {
    relay = createRemoteServer(config)
    relay.server.listen(0, '127.0.0.1')
    await once(relay.server, 'listening')
    origin = 'http://127.0.0.1:' + relay.server.address().port
  }
  t.after(async () => {
    if (previousLogin === undefined) delete process.env.XW_CODE_DESKTOP_LOGIN_ACCOUNT
    else process.env.XW_CODE_DESKTOP_LOGIN_ACCOUNT = previousLogin
    if (relay) await relay.close()
    rmSync(directory, { recursive: true, force: true })
  })
  const login = email => fetch(origin + '/api/v1/auth/login', { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({email, password: config.password}) })
  const who = accessToken => fetch(origin + '/api/v1/me', { headers: { authorization: 'Bearer ' + accessToken } })
  const device = name => ({ role: 'client', deviceId: randomUUID(), name, platform: 'web',
    identityKey: randomBytes(32).toString('base64url'), clientVersion: '1.0.0' })
  await start()
  const paired = device('phone')
  const pair = relay.store.register(paired)
  const revoked = device('revoked')
  relay.store.register(revoked)
  relay.store.revoke(revoked.deviceId)
  const membership = (await (await who(pair.accessToken)).json()).membershipId
  assert.ok(membership)
  assert.equal((await login(config.account)).status, 200)
  await relay.close()
  process.env.XW_CODE_DESKTOP_LOGIN_ACCOUNT = 'custom@example.com'
  await start()
  assert.equal((await login(config.account)).status, 401)
  const signedIn = await login('custom@example.com')
  assert.equal(signedIn.status, 200)
  assert.equal((await signedIn.json()).account, 'custom@example.com')
  assert.equal((await (await who(pair.accessToken)).json()).membershipId, membership)
  assert.throws(() => relay.store.get(revoked.deviceId), /DEVICE_REVOKED/)
  await relay.close()
  delete process.env.XW_CODE_DESKTOP_LOGIN_ACCOUNT
  await start()
  assert.equal((await login(config.account)).status, 200)
  assert.equal((await login('custom@example.com')).status, 401)
  assert.equal((await (await who(pair.accessToken)).json()).membershipId, membership)
})

test('only the account can forget an offline host; all its tokens expire together and it can pair again', {
  skip: existsSync(entry) ? false : 'requires the prepared desktop Relay',
}, async t => {
  const { createRemoteServer } = await import(pathToFileURL(entry))
  const directory = mkdtempSync(path.join(os.tmpdir(), 'xw-host-directory-'))
  const config = { dataFile: path.join(directory, 'state.json'), publicUrl: 'http://localhost:8080',
    account: 'owner@example.invalid', password: randomUUID(), logLevel: 'silent' }
  let relay
  let origin
  async function start() {
    relay = createRemoteServer(config)
    relay.server.listen(0, '127.0.0.1')
    await once(relay.server, 'listening')
    origin = 'http://127.0.0.1:' + relay.server.address().port
  }
  t.after(async () => {
    if (relay) await relay.close()
    rmSync(directory, { recursive: true, force: true })
  })
  await start()
  const request = async (method, route, token, body, extraHeaders) => {
    return fetch(origin + '/api/v1' + route, { method, headers: {
      ...(token && { authorization: 'Bearer ' + token }), ...(body && { 'content-type': 'application/json' }), ...extraHeaders,
    }, ...(body && { body: JSON.stringify(body) }) })
  }
  const login = async () => (await (await request('POST', '/auth/login', null, { email: config.account, password: config.password })).json()).token
  let account = await login()
  const descriptor = role => ({ role, deviceId: randomUUID(), name: 'Shared device name', platform: role === 'host' ? 'win32' : 'web',
    identityKey: randomBytes(32).toString('base64url'), clientVersion: '1.0.0' })
  const register = async device => {
    const response = await request('POST', '/devices/register', account, { v: 1, device })
    assert.equal(response.status, 200)
    return response.json()
  }
  const host = descriptor('host')
  const client = descriptor('client')
  const pair = await register(host)
  const browser = await register(client)
  const other = descriptor('host')
  await register(other)
  const hosts = async () => (await (await request('GET', '/devices', browser.accessToken)).json()).items.map(d => d.deviceId)
  const remove = (id, token, headers) => request('DELETE', '/account/hosts/' + id, token, undefined, headers)
  assert.equal((await remove(host.deviceId)).status, 401)
  assert.equal((await remove(host.deviceId, browser.accessToken)).status, 401)
  assert.equal((await remove(host.deviceId, pair.accessToken)).status, 401)
  assert.equal((await remove(host.deviceId, account, { Origin: 'https://other.invalid' })).status, 403)
  assert.equal((await remove(client.deviceId, account)).status, 403)

  const socket = new WebSocket(origin.replace('http:', 'ws:') + '/ws/v1/connect')
  await once(socket, 'open', { signal: AbortSignal.timeout(3000) })
  const ack = once(socket, 'message', { signal: AbortSignal.timeout(3000) })
  socket.send(JSON.stringify({ v: 1, id: randomUUID(), type: 'hello', timestamp: Date.now(),
    payload: { deviceId: host.deviceId, role: 'host', accessToken: pair.accessToken, protocols: [1], capabilities: [] } }))
  assert.equal(JSON.parse((await ack)[0].data).type, 'hello.ack')
  const conflict = await remove(host.deviceId, account)
  assert.equal(conflict.status, 409)
  assert.equal((await conflict.json()).error.code, 'HOST_ONLINE')
  const closed = once(socket, 'close')
  socket.close()
  await closed
  for (let i = 0; i < 100 && relay.gateway.peers.has(host.deviceId); i++) await delay(20)
  assert.equal(relay.gateway.peers.has(host.deviceId), false)
  const save = relay.store.save
  relay.store.save = () => { throw Error('simulated write failure') }
  assert.equal((await remove(host.deviceId, account)).status, 500)
  relay.store.save = save
  assert.ok((await hosts()).includes(host.deviceId))
  assert.equal((await request('GET', '/me', pair.accessToken)).status, 200)
  assert.equal((await remove(host.deviceId, account)).status, 200)
  assert.equal((await remove(host.deviceId, account)).status, 200)
  assert.deepEqual(await hosts(), [other.deviceId])
  await relay.close()
  relay = undefined
  await start()
  assert.deepEqual(await hosts(), [other.deviceId])
  account = await login()
  await register(host)
  assert.ok((await hosts()).includes(host.deviceId))
  assert.equal((await request('GET', '/me', pair.accessToken)).status, 401)
  assert.equal((await request('POST', '/auth/refresh', null, { deviceId: host.deviceId, refreshToken: pair.refreshToken })).status, 401)
})
