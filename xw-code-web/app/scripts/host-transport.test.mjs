import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'

register(new URL('./ts-resolve-hooks.mjs', import.meta.url))
const { createControlFrame, encodeControlFrame } = await import('@dsh-remote/protocol')
const { connectHostTransport, hostConnectionDetails } = await import('../src/lib/host-transport.ts')
const { ServerApi, normalizeServerUrl } = await import('../src/lib/server-api.ts')
const { createRemoteClient } = await import('../src/lib/index.ts')
const { RemoteConnection } = await import('../src/lib/connection.ts')
const { needsConnectionAction } = await import('../src/ui/host-reconnect.ts')

const host = { deviceId: 'host', identityKey: 'invalid', membershipId: 'm', online: true }
const options = {
  host, serverUrl: 'https://server.test', accessToken: 'device-token', account: 'test',
  clientGroup: 'group', identity: { deviceId: 'client' }, onEvent() {}, onState() {},
}

function replace(t, name, value) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, name)
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value })
  t.after(() => previous ? Object.defineProperty(globalThis, name, previous) : delete globalThis[name])
}

test('HTTP login requires loopback or a same-origin private literal, never a public origin or URL credentials', t => {
  replace(t, 'location', {})
  for (const address of ['192.168.1.1', '10.1.2.3', '172.31.0.1', '100.64.0.1', '100.127.255.255', '[fd7a:115c:a1e0::1]']) {
    location.origin = `http://${address}:8080`
    assert.equal(normalizeServerUrl(location.origin), location.origin)
    assert.throws(() => normalizeServerUrl(`http://${address}:9999`))
  }
  for (const address of ['public.test', '10.1.1.1.example', '100.63.255.255', '100.128.0.0', '172.32.0.1', '[2001:db8::1]']) {
    location.origin = `http://${address}`
    assert.throws(() => normalizeServerUrl(location.origin), /HTTPS/)
  }
  for (const address of ['https://user:secret@public.test', 'http://user@localhost']) {
    assert.throws(() => normalizeServerUrl(address), /用户名/)
  }
  assert.equal(normalizeServerUrl('https://public.test/'), 'https://public.test')
  assert.equal(normalizeServerUrl('http://127.0.0.1'), 'http://127.0.0.1')
})

test('directory reads RTC support from each live Host, independently of presence and server version', async () => {
  const api = new ServerApi(options.serverUrl)
  api.request = async path => path === '/api/v1/devices'
    ? { multiHost: true, items: [false, true, undefined].map((webRtcEnabled, i) => ({ deviceId: String(i), role: 'host', webRtcEnabled })) }
    : { ...host, deviceId: path.split('/')[4] }
  const hosts = await api.hosts()
  assert.deepEqual(hosts.map(item => item.webRtcEnabled), [false, true, undefined])
  assert.equal(api.multiHost, true)
})

// Exercise the real AdaptiveTransport, including its internal Relay fallback.
// Only the native browser APIs are replaced; no network or stored login is used.
function browser(t, { succeed = 'direct', ice, reject } = {}) {
  const sockets = [], calls = [], configs = [], frames = []
  const sent = type => frames.filter(frame => frame.type === type).map(frame => frame.payload)
  replace(t, 'WebSocket', class {
    static OPEN = 1
    readyState = 1
    constructor() {
      this.id = `link/${sockets.push(this)}`
      queueMicrotask(() => this.onopen())
    }
    deliver(type, payload) {
      const data = encodeControlFrame(createControlFrame(type, payload))
      queueMicrotask(() => this.onmessage({ data }))
    }
    send(data) {
      const frame = JSON.parse(data)
      frames.push(frame)
      if (frame.type === 'hello') this.deliver('hello.ack', {
        protocol: 1, serverVersion: 'test', connectionSessionId: 'test', heartbeatIntervalMs: 5000,
        maxControlFrameBytes: 65536, maxRelayFrameBytes: 1048576,
        capabilities: frame.payload.capabilities.filter(c => c.startsWith('transport.')),
      })
      if (frame.type === 'connect.request') {
        if (reject) this.deliver('connect.rejected', { connectionId: this.id, code: reject })
        else this.deliver('connect.accepted', { connectionId: this.id })
      }
      if (frame.type === 'signal.offer') this.deliver('signal.answer', { connectionId: this.id, targetDeviceId: 'client', sdp: 'answer' })
    }
    close() { this.readyState = 3 }
  })
  replace(t, 'fetch', async (url, init) => {
    calls.push({ url, init })
    if (ice) return ice(init.signal, calls.length)
    return Response.json({ iceServers: [
      { urls: ['stun:stun.test', 'turn:turn.test', 'https://not-ice.test'], username: 'user', credential: `temporary-${calls.length}` },
      { urls: 'turn:missing-credentials.test' }, null,
    ] })
  })
  replace(t, 'RTCPeerConnection', class {
    constructor(config) {
      configs.push(config)
      this.turn = config.iceTransportPolicy === 'relay'
    }
    createDataChannel() { return this.channel = { readyState: 'connecting', close() {}, send() {} } }
    async createOffer() {
      if ((this.turn ? 'turn' : 'direct') !== succeed) throw new Error('unreachable')
      return { type: 'offer', sdp: 'offer' }
    }
    async setLocalDescription() {}
    async setRemoteDescription() { this.channel.readyState = 'open'; this.channel.onopen() }
    async getStats() {
      return new Map([
        ['p', { type: 'candidate-pair', selected: true, localCandidateId: 'local', remoteCandidateId: 'remote', currentRoundTripTime: 0.017 }],
        ['local', { id: 'local', type: 'local-candidate', address: '10.0.0.1', candidateType: this.turn ? 'relay' : 'host' }],
        ['remote', { id: 'remote', type: 'remote-candidate', address: '10.0.0.2', candidateType: 'host' }],
      ])
    }
    close() {}
  })
  return { calls, configs, sockets, sent }
}

async function connect(t, overrides) {
  const link = await connectHostTransport({ ...options, ...overrides }, new AbortController().signal)
  t.after(() => link.close())
  return link
}

test('direct offer uses STUN only and reports a verified path without leaking candidate or signaling data', async t => {
  const { calls, configs, sent } = browser(t)
  const link = await connect(t)
  assert.equal(calls[0].url, 'https://server.test/api/v1/turn/credentials?connection_id=link%2F1')
  assert.equal(calls[0].init.headers.Authorization, 'Bearer device-token')
  assert.equal(calls[0].init.redirect, 'error')
  assert.equal(calls[0].init.cache, 'no-store')
  assert.deepEqual(configs, [{ iceServers: [{ urls: ['stun:stun.test'] }], iceTransportPolicy: 'all' }])
  assert.deepEqual(sent('connect.request')[0].preferredTransports, ['lan', 'p2p', 'relay'])
  await link.send(new Uint8Array(32))
  assert.deepEqual(await hostConnectionDetails(link, 'host'), { hostDeviceId: 'host', mode: 'LAN', bytesSent: 32, bytesReceived: 0, rttMs: 17 })
  assert.equal(sent('relay').length, 0)
  await link.close()
  assert.equal(await hostConnectionDetails(link, 'host'), undefined)
})

test('an open control socket and a default P2P mode do not prove a selected direct pair', async () => {
  const link = {
    getStats: () => ({ connected: true, mode: 'P2P', bytesSent: 8, bytesReceived: 12 }),
    connectionDetails: async () => ({ controlChannelUrl: 'ws://100.64.0.2', controlChannelState: 'open', webRtc: { mode: 'P2P' } }),
  }
  assert.deepEqual(await hostConnectionDetails(link, 'host'), { hostDeviceId: 'host', mode: 'WebRTC', bytesSent: 8, bytesReceived: 12 })
})

for (const succeed of ['turn', 'neither']) test(`failed direct starts a fresh TURN-only link before Relay (${succeed})`, async t => {
  const { calls, configs, sockets, sent } = browser(t, { succeed })
  const link = await connect(t)
  assert.equal(sockets[0].readyState, 3)
  assert.deepEqual(sent('connect.request').map(row => row.preferredTransports), [['lan', 'p2p', 'relay'], ['turn', 'relay']])
  assert.ok(sent('hello').every(row => row.capabilities.includes('xw.multi-host.v1.group')))
  assert.deepEqual(calls.map(call => new URL(call.url).searchParams.get('connection_id')), ['link/1', 'link/2'])
  assert.deepEqual(configs[1], { iceTransportPolicy: 'relay', iceServers: [{ urls: ['turn:turn.test'], username: 'user', credential: 'temporary-2' }] })
  assert.deepEqual(sent('transport.selected').map(row => row.transport), [succeed === 'turn' ? 'turn' : 'relay'])
  assert.equal((await hostConnectionDetails(link, 'host')).mode, succeed === 'turn' ? 'TURN' : 'Relay')
})

test('forceRelay, a known Relay-only Host, or a missing browser RTC implementation skip ICE entirely', async t => {
  const { calls, sent } = browser(t)
  await connect(t, { forceRelay: true })
  await connect(t, { host: { ...host, webRtcEnabled: false } })
  globalThis.RTCPeerConnection = undefined
  await connect(t)
  assert.equal(calls.length, 0)
  assert.deepEqual(sent('connect.request').map(row => row.preferredTransports), [['relay'], ['relay'], ['relay']])
})

test('without ICE credentials the LAN attempt may still succeed but a failure skips TURN', async t => {
  const { sockets, configs } = browser(t, { succeed: 'neither', ice: () => Response.json({ iceServers: [] }) })
  assert.equal((await connect(t)).getStats().mode, 'Relay')
  assert.deepEqual(configs, [{ iceTransportPolicy: 'all', iceServers: [] }])
  assert.equal(sockets.length, 1)
})

for (const failure of ['AUTH_INVALID', 'ICE 401', 'TURN 403', 'Noise']) test(`${failure} is terminal, with no intermediate disconnect, downgrade or replay`, async t => {
  const { sockets, sent } = browser(t, {
    reject: failure === 'AUTH_INVALID' ? failure : undefined,
    succeed: 'turn',
    ice: (_, n) => failure === 'ICE 401' ? new Response(null, { status: 401 })
      : failure === 'TURN 403' && n === 2 ? new Response(null, { status: 403 })
        : Response.json({ iceServers: [{ urls: 'turn:turn.test', username: 'u', credential: 'p' }] }),
  })
  const states = []
  const connection = new RemoteConnection({ ...options, onState: state => states.push(state) })
  await assert.rejects(connection.connect(), needsConnectionAction)
  assert.deepEqual(states, ['connecting', 'error'])
  assert.equal(sockets.length, failure === 'TURN 403' || failure === 'Noise' ? 2 : 1)
  assert.ok(sockets.every(socket => socket.readyState === 3))
  assert.equal(sent('relay').length, 0)
  assert.deepEqual(sent('transport.selected').map(row => row.transport), failure === 'Noise' ? ['turn'] : [])
})

test('disconnect preempts ICE on just that Host without waiting on a serialized connect', async t => {
  const pending = Promise.withResolvers()
  const { sockets, sent, configs } = browser(t, { ice: signal => {
    pending.resolve(signal)
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
  } })
  const client = createRemoteClient()
  client.identity = options.identity
  client.credentials = { ...options, accessTokenExpiresAt: Date.now() + 60_000 }
  const states = []
  client.onState(state => states.push(state))
  const cancelled = assert.rejects(client.connect(host))
  const signal = await pending.promise
  await client.disconnect()
  await cancelled
  assert.equal(signal.aborted, true)
  assert.equal(sockets[0].readyState, 3)
  assert.deepEqual(states, ['connecting', 'disconnected'])
  assert.equal(configs.length, 0)
  assert.equal(sent('transport.selected').length, 0)
})

test('Claude desktop handoff requires an idle current selection and explicit Host confirmation, then reloads native history', async () => {
  const connection = new RemoteConnection(options)
  connection.state = 'connected'
  connection.core = {}
  connection.features = { capabilities: ['agent.acp.claude.v1', 'xw.claude.input.v1'] }
  let confirmation = {}, reads = 0
  const calls = []
  connection.acpClient = () => ({
    async call(method, { sessionId }) { calls.push([method, sessionId]); return confirmation },
    async transferCall() { reads++; return { events: [] } },
  })
  const id = 'claude:native'
  await connection.openSession(id)
  const session = connection.claudeSession
  await assert.rejects(connection.releaseClaudeForDesktop('claude:other'))
  session.running = true
  await assert.rejects(connection.releaseClaudeForDesktop(id), /审批/)
  session.running = false
  const submitting = Promise.withResolvers()
  session.prompt = () => submitting.promise
  const prompt = connection.prompt(id, 'pending')
  await assert.rejects(connection.releaseClaudeForDesktop(id), /审批/)
  submitting.resolve()
  await prompt
  const message = { id: 'review', noticeKind: 'claude-permission' }
  session.emit({ type: 'message/added', message: { ...message, claudePermission: { handle: 'h' } } })
  await assert.rejects(connection.releaseClaudeForDesktop(id), /审批/)
  assert.deepEqual(calls, [])
  session.emit({ type: 'message/updated', message })
  await assert.rejects(connection.releaseClaudeForDesktop(id), /未确认/)
  await connection.openSession(id)
  assert.notEqual(connection.claudeSession, session)
  confirmation = { released: true }
  connection.newClaudeSessions.add('native')
  connection.ownedClaudeSessions.add('native')
  await connection.releaseClaudeForDesktop(id)
  assert.ok(calls.every(([method, key]) => method === 'xw/releaseClaudeInput' && key === 'native'))
  assert.equal(connection.currentSessionId, undefined)
  assert.equal(connection.ownedClaudeSessions.size, 0)
  await connection.openSession(id)
  await connection.history(id)
  assert.equal(reads, 1)
})
