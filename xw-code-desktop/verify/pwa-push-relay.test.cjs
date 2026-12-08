const assert = require('node:assert/strict')
const { createECDH, createDecipheriv, createPublicKey, hkdfSync, verify, randomUUID, randomBytes } = require('node:crypto')
const { once } = require('node:events')
const { existsSync, mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const path = require('node:path')
const test = require('node:test')
const { pathToFileURL } = require('node:url')

// Decrypt as a browser per RFC 8291, independent of the sending library.
function receiver() {
  const key = createECDH('prime256v1')
  const publicKey = key.generateKeys()
  const auth = randomBytes(16)
  return {
    subscription: {
      endpoint: 'https://web.push.apple.com/' + randomUUID(), expirationTime: null,
      keys: { p256dh: publicKey.toString('base64url'), auth: auth.toString('base64url') },
    },
    read(request) {
      const wire = Buffer.from(request.body)
      const salt = wire.subarray(0, 16)
      const sender = wire.subarray(21, 21 + wire[20])
      const content = wire.subarray(21 + sender.length)
      const context = Buffer.concat([Buffer.from('WebPush: info\0'), publicKey, sender])
      const ikm = hkdfSync('sha256', key.computeSecret(sender), auth, context, 32)
      const aes = hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16)
      const iv = hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12)
      const decrypt = createDecipheriv('aes-128-gcm', aes, iv)
      decrypt.setAuthTag(content.subarray(-16))
      const plain = Buffer.concat([decrypt.update(content.subarray(0, -16)), decrypt.final()])
      const delimiter = plain.lastIndexOf(2)
      assert.ok(delimiter > 0 && plain.subarray(delimiter + 1).every(byte => byte === 0))
      return JSON.parse(plain.subarray(0, delimiter).toString())
    },
  }
}

const entry = path.join(__dirname, '../resources/server/dist/server.js')
test('enrolled clients receive encrypted events from their Relay after disconnect and restart', {
  skip: existsSync(entry) ? false : 'requires prepared Relay',
}, async t => {
  const { createRemoteServer } = await import(pathToFileURL(entry))
  const folder = mkdtempSync(path.join(tmpdir(), 'xw-push-'))
  const config = { account: 'owner@test.invalid', password: randomUUID(), publicUrl: 'https://xw.example',
    dataFile: path.join(folder, 'state.json'), logLevel: 'silent' }
  const sent = []
  let providerStatus = 201
  const http = globalThis.fetch
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(new URL(url).hostname, 'web.push.apple.com')
    sent.push(options)
    return new Response(null, { status: providerStatus })
  })
  let relay, origin
  async function start() {
    relay = createRemoteServer(config)
    relay.server.listen(0, '127.0.0.1')
    await once(relay.server, 'listening')
    origin = 'http://127.0.0.1:' + relay.server.address().port
  }
  t.after(async () => {
    if (relay) await relay.close()
    rmSync(folder, { recursive: true, force: true })
  })
  await start()
  function device(role) {
    const descriptor = { role, name: role, deviceId: randomUUID(), platform: role === 'host' ? 'win32' : 'web',
      identityKey: randomBytes(32).toString('base64url'), clientVersion: '1.0.0' }
    return { ...relay.store.register(descriptor), id: descriptor.deviceId }
  }
  const host = device('host'), phone = device('client'), spare = device('client')
  const client = receiver()
  function api(path, method, who, body) {
    return http(origin + '/api/v1/push/' + path, { method, headers: { 'content-type': 'application/json',
      ...(who && { authorization: 'Bearer ' + who.accessToken }) }, body: JSON.stringify(body) })
  }
  const key = () => api('key', 'GET', phone).then(r => r.json())
  const enabled = () => api('status', 'GET', host).then(r => r.json()).then(v => v.enabled)
  const subscribe = sub => api('subscription', 'PUT', phone, sub)
  const event = { kind: 'completed', backend: 'codex', sessionId: 'codex:session-id', eventId: 'turn-id' }
  const notify = (details = event) => api('events', 'POST', host, details)
  assert.equal((await api('key', 'GET')).status, 401)
  assert.equal((await api('events', 'POST', phone, event)).status, 403)
  assert.equal((await api('subscription', 'PUT', host, client.subscription)).status, 403)
  assert.equal(await enabled(), false)
  const { publicKey, subscribed } = await key()
  assert.equal(subscribed, false)
  for (const endpoint of ['https://127.0.0.1/local', 'https://web.push.apple.com.evil.test/a', 'http://fcm.googleapis.com/fcm/send/test']) {
    assert.equal((await subscribe({ ...client.subscription, endpoint })).status, 400)
  }
  assert.equal((await subscribe({ ...client.subscription, keys: { ...client.subscription.keys, p256dh: 'bad' } })).status, 400)
  assert.equal((await subscribe(client.subscription)).status, 200)
  assert.deepEqual(await key(), { publicKey, subscribed: true })
  assert.equal(await enabled(), true)
  assert.equal((await api('key', 'GET', spare).then(r => r.json())).subscribed, false)
  await relay.close()
  await start()
  assert.deepEqual(await key(), { publicKey, subscribed: true })
  assert.equal((await notify({ ...event, kind: 'arbitrary' })).status, 400)
  assert.equal((await notify({ ...event, deviceId: spare.id, hostId: 'spoof', text: 'private content' })).status, 200)
  assert.equal((await notify()).status, 200)
  assert.equal(sent.length, 1)
  const request = sent[0]
  assert.equal(request.redirect, 'manual')
  assert.equal(request.headers['content-encoding'], 'aes128gcm')
  assert.deepEqual(client.read(request), { kind: 'completed', backend: 'codex', sessionId: event.sessionId, hostId: host.id, deviceId: phone.id })
  const match = /^vapid t=([^,]+), k=(.+)$/.exec(request.headers.authorization)
  assert.equal(match[2], publicKey)
  const [header, claims, signature] = match[1].split('.')
  assert.equal(JSON.parse(Buffer.from(claims, 'base64url')).aud, 'https://web.push.apple.com')
  const point = Buffer.from(publicKey, 'base64url')
  const pem = createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: point.subarray(1, 33).toString('base64url'), y: point.subarray(33).toString('base64url') } })
  assert.equal(verify('sha256', Buffer.from(header + '.' + claims), { key: pem, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url')), true)
  const approval = { ...event, kind: 'approval', eventId: 'need-approval' }
  providerStatus = 503
  assert.equal((await notify(approval)).status, 503)
  providerStatus = 201
  assert.equal((await notify(approval)).status, 200)
  assert.equal(client.read(sent.at(-1)).kind, 'approval')
  assert.equal((await api('subscription', 'DELETE', phone)).status, 200)
  assert.equal(await enabled(), false)
  await subscribe(client.subscription)
  providerStatus = 410
  assert.equal((await notify({ ...event, eventId: 'expired' })).status, 200)
  assert.equal(await enabled(), false)
  await subscribe(client.subscription)
  relay.store.revoke(phone.id)
  assert.equal(await enabled(), false)
  const count = sent.length
  assert.equal((await notify({ ...event, eventId: 'after-revoke' })).status, 200)
  assert.equal(sent.length, count)
  assert.equal((await api('subscription', 'PUT', spare, client.subscription)).status, 200)
  await relay.close()
  config.password = randomUUID()
  await start()
  const freshHost = device('host')
  assert.equal((await api('status', 'GET', freshHost).then(r => r.json())).enabled, false)
  assert.equal((await api('key', 'GET', spare)).status, 401)
})
