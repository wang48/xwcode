import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'

register(new URL('./ts-resolve-hooks.mjs', import.meta.url))
const { createControlFrame, encodeControlFrame, createRpcResponse, decodeMessage, encodeMessage } = await import('@dsh-remote/protocol')
const { connectHostTransport, hostConnectionDetails } = await import('../src/lib/host-transport.ts')
const { ServerApi, normalizeServerUrl } = await import('../src/lib/server-api.ts')
const { createRemoteClient, createDesktopClient } = await import('../src/lib/index.ts')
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

test('desktop IPC restores the local catalog without a login, reconnects and re-probes Claude permissions', async t => {
  const accessed = []
  replace(t, 'fetch', () => { accessed.push('network'); throw new Error('no network') })
  replace(t, 'localStorage', {
    getItem(key) { if (/identity|credential/i.test(key)) accessed.push(key); return null },
    setItem(key) { if (/identity|credential/i.test(key)) accessed.push(key) },
    removeItem(key) { accessed.push(key) },
  })
  let notify, channel = 0
  const client = createDesktopClient({
    async describe() { return { name: 'fixture', platform: 'win32', online: true } },
    async open() { return String(++channel) },
    subscribe(callback) { notify = callback; return () => { notify = undefined } },
    async send(id, data) {
      const request = decodeMessage(data)
      assert.equal(request.payload.method, 'harness.transport.describe')
      const capabilities = ['xw.host-capabilities.v1', 'agent.acp.claude.v1', 'xw.claude.desktop.v1']
      if (id === '2') capabilities.push('xw.claude.input.v1', 'xw.claude.desktop-text.v1')
      notify(id, encodeMessage(createRpcResponse(request.id, { capabilities })))
    },
    close() {},
  })
  t.after(() => client.dispose())
  assert.deepEqual(await client.restore(), { serverUrl: 'xw-local://desktop', account: '本机' })
  assert.equal(client.getDeviceId(), undefined)
  const [local] = await client.listHosts()
  assert.equal(local.deviceId, 'local-desktop')
  await assert.rejects(client.connect(host), /仅能连接这台电脑/)
  await client.connect(local)
  assert.equal(client.getState(), 'connected')
  assert.equal(client.hostRuntimeCapabilities().claudeInput, 'unsupported')
  notify('1')
  assert.equal(client.getState(), 'disconnected')
  await client.connect(local)
  notify('1')
  assert.equal(client.getState(), 'connected')
  assert.equal(client.hostRuntimeCapabilities().claudeInput, 'supported')
  await client.logout()
  assert.deepEqual(accessed, [])
})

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

test('a Host restart reports the disconnect to recovery without turning it into a failed chat message', () => {
  const states = [], events = []
  const connection = new RemoteConnection({ ...options,
    onState: (state, error) => states.push([state, error?.message]), onEvent: event => events.push(event),
  })
  const core = {}
  connection.state = 'connected'
  connection.core = core
  connection.handleCoreClose({}, new Error('stale connection'))
  assert.equal(connection.getState(), 'connected')
  connection.handleCoreClose(core, new Error('CONNECTION_FAILED'))
  assert.deepEqual(states, [['disconnected', 'CONNECTION_FAILED']])
  assert.deepEqual(events, [])

  connection.core = {}
  connection.state = 'connected'
  connection.handleFrame({ rpcId: '', payload: { type: 'stream/closed', error: { message: 'reply failed' } } })
  assert.deepEqual(events, [{ type: 'error', message: 'reply failed' }])
  connection.closedByUser = true
  connection.handleCoreClose(connection.core)
  assert.equal(states.length, 1)
  assert.equal(events.length, 1)
})

test('a paired XW Host can disable its last agent without enabling a fallback or accepting unknown protocols', async () => {
  const { probeRemoteHostFeatures, supportsStandaloneHost } = await import('@dsh-remote/client-core')
  const { hostExtension } = await import('../src/lib/host-runtime-capabilities.ts')
  const connection = new RemoteConnection(options)
  const describe = capabilities => probeRemoteHostFeatures({ async rpc(method) {
    assert.equal(method, 'harness.transport.describe')
    return { capabilities, workspaceTypes: [] }
  } })
  const flags = ['workspace.upload.v1', hostExtension.declaration, 'remote.history.compact.v1']
  connection.features = await describe(flags)
  connection.state = 'connected'
  connection.core = { rpc() { assert.fail('an empty catalog must not call an agent') } }
  assert.ok(supportsStandaloneHost(connection.features.capabilities))
  assert.equal(connection.features.remoteGateway, false)
  assert.equal(connection.features.apiProxy, false)
  assert.equal(connection.hostRuntimeCapabilities().claudeDesktop, 'unsupported')
  assert.equal(connection.hostRuntimeCapabilities().claudeInput, 'unsupported')
  assert.ok((await connection.agentBackends()).every(row => !row.available))
  assert.deepEqual(await connection.listCatalog(), { workspaces: [], sessions: [] })
  for (const unknown of [[], ['workspace.upload.v1'], ['xw.host-capabilities.v2'], ['agent.acp.v1']]) {
    await assert.rejects(describe(unknown), { code: 'FEATURE_NOT_SUPPORTED' })
  }
  assert.equal(supportsStandaloneHost((await describe(['harness.api.v1'])).capabilities), false)
  await assert.rejects(describe([...flags, null]), { code: 'INVALID_MESSAGE' })
  await assert.rejects(describe([...flags, 'harness.remote.v1', 'harness.remote.v3']), { code: 'INVALID_MESSAGE' })
})

test('only verified Claude Code tabs keep the native ID and desktop search label through previews', async t => {
  const { acpSessionInfo, agentCwdWorkspaceId } = await import('../src/lib/agent-backends.ts')
  const { buildSessionGroups, matchesClaudeDesktop, reconcileSessionActivity } = await import('../src/ui/session-groups.ts')
  const { saveCatalogPreview, readCatalogPreview } = await import('../src/ui/catalog-preview.ts')
  const path = '/project'
  const workspaceId = agentCwdWorkspaceId('claude', path)
  const conversationId = '11111111-2222-3333-4444-555555555555'
  const row = (id, claudeDesktop, backend = 'claude') => acpSessionInfo(backend, { conversationId: id, title: 'Review', claudeDesktop }, path, workspaceId)
  const mapped = row(conversationId, true)
  assert.equal(mapped.sessionId, `claude:${conversationId}`)
  assert.equal(mapped.claudeDesktop, true)
  assert.equal(row('other', true, 'cursor').claudeDesktop, undefined)
  assert.equal(row('other', 'true').claudeDesktop, undefined)
  const sessions = [mapped, row('cli', undefined)]
  const workspaces = [{ backend: 'claude', workspaceId, path, title: 'Project', sessionIds: sessions.map(row => row.sessionId) }]
  const storage = new Map()
  replace(t, 'localStorage', { setItem: (key, value) => storage.set(key, value), getItem: key => storage.get(key) })
  const scope = { scopeKey: 'test', generation: '1', isCurrent: () => true }
  saveCatalogPreview(scope, host, { sessions, workspaces })
  const catalog = readCatalogPreview(scope, host)
  assert.equal(matchesClaudeDesktop('其他项目'), false)
  assert.equal(matchesClaudeDesktop(''), true)
  assert.equal(matchesClaudeDesktop('claude'), true)
  for (const query of ['桌面端', ' Claude Desktop ', 'desktop', 'Claude 桌面端']) {
    assert.equal(matchesClaudeDesktop(query), true)
    const groups = buildSessionGroups({ host: { ...catalog, host } }, 'all', query, host.deviceId)
    assert.equal(groups[0].backend, 'claude')
    assert.deepEqual(groups[0].sessions, [mapped])
  }
  const changed = reconcileSessionActivity(sessions, [row(conversationId, false), row('cli', true)])
  assert.deepEqual(changed.map(row => row.claudeDesktop), [undefined, true])
})

test('Claude Desktop history uses a UUID transfer ID on LAN HTTP without crypto.randomUUID', async t => {
  replace(t, 'crypto', { getRandomValues: crypto.getRandomValues.bind(crypto) })
  const connection = new RemoteConnection(options)
  connection.state = 'connected'
  connection.features = { capabilities: ['agent.acp.claude.v1', 'xw.claude.desktop.v1'] }
  const calls = []
  const event = { type: 'user/message', seq: 1, time: 10, data: { message: { content: [{ type: 'text', text: 'hello' }] } } }
  connection.core = {
    async rpc(method, params) {
      calls.push([method, params.transferId])
      if (method === 'agent.acp.transfer.open') {
        // The Host validates transferId before decoding the history request.
        assert.match(params.transferId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i)
      }
      if (method === 'agent.acp.transfer.chunk') {
        assert.deepEqual(JSON.parse(atob(params.data)), { method: 'dsh/sessionHistory', params: { sessionId: 'native', backend: 'claude' } })
      }
      if (method === 'agent.acp.transfer.commit') return { kind: 'inline', response: { events: [{ event }] } }
    },
  }
  await connection.openSession('claude:native')
  const messages = await connection.history('claude:native')
  assert.equal(messages[0]?.text, 'hello')
  assert.deepEqual(calls, ['open', 'chunk', 'commit', 'close'].map(step => ['agent.acp.transfer.' + step, calls[0][1]]))
  await connection.closeSession()
})

test('Claude Desktop text mode needs an advertised writer and a current verified row, with no model, creation or tool RPC', async () => {
  const { claudeMode, canContinueClaude } = await import('../src/lib/host-runtime-capabilities.ts')
  const connection = new RemoteConnection(options)
  connection.core = {}
  connection.state = 'connected'
  const capabilities = ['agent.acp.claude.v1', 'xw.claude.desktop.v1', 'xw.claude.desktop-text.v1']
  connection.features = { capabilities }
  const statuses = await connection.agentBackends()
  const mode = () => claudeMode(statuses, connection.hostRuntimeCapabilities())
  assert.equal(mode(), 'desktop-read-only')
  assert.equal(claudeMode([], connection.hostRuntimeCapabilities()), 'unavailable')
  capabilities.push('xw.claude.input.v1')
  assert.equal(mode(), 'desktop-text')
  let mapped = true, frame, streamError
  const calls = []
  connection.acpClient = () => ({
    async listWorkspaces() { return [{ path: '/project' }] },
    async listSessions() { return [{ conversationId: 'native', claudeDesktop: mapped }, { conversationId: 'cli' }] },
    async openStream(id, receive) {
      if (streamError) throw streamError
      calls.push(['open', id])
      frame = receive
      return { async close() {} }
    },
    async prompt(id, text, signal, images, backend) { calls.push(['prompt', id, text, images, backend]) },
    async respond(handle, choice) { calls.push([handle, choice]) },
    async call(method) { assert.equal(method, 'xw/releaseClaudeInput') },
  })
  const id = 'claude:native'
  await connection.openSession(id)
  await assert.rejects(connection.prompt(id, 'cached'), /桌面端/)
  const { sessions } = await connection.listBackendCatalog('claude')
  assert.deepEqual(sessions.map(row => canContinueClaude(mode(), row)), [true, false])
  await assert.rejects(connection.createSession({ workspaceId: sessions[0].workspaceId, cwd: '/project' }), /ACP/)
  await assert.rejects(connection.prompt(id, 'image', [{}]), /文字/)
  connection.historyCache.set(id, { messages: [{ text: 'old branch' }], limit: 200 })
  streamError = Object.assign(new Error('Cannot verify session'), { code: 'ACP_WORKSPACE_UNAVAILABLE' })
  await assert.rejects(connection.prompt(id, 'stream refused'), { code: streamError.code })
  assert.equal(connection.historyCache.has(id), false, 'a refused stream has no events to invalidate the old history')
  assert.deepEqual(calls, [])
  streamError = undefined
  await connection.prompt(id, 'message')
  assert.equal((await connection.sessionModels(id)).routable, false)
  await assert.rejects(connection.selectModel(id, { provider: 'claude', model: 'other' }), /ACP/)
  frame({ frame: { method: 'session/request_permission', params: { sessionId: 'native', requestHandle: 'tool' } } })
  frame({ frame: { method: 'session/update', params: { sessionId: 'native', update: { sessionUpdate: 'prompt_completed' } } } })
  connection.historyCache.set(id, { messages: [{ text: 'old branch' }], limit: 200 })
  mapped = false
  await connection.listBackendCatalog('claude')
  assert.equal(connection.historyCache.has(id), false, 'a catalog poll alone must evict a lost Desktop mapping')
  connection.historyCache.set(id, { messages: [{ text: 'old branch' }], limit: 200 })
  await assert.rejects(connection.prompt(id, 'stale'), { code: 'ACP_WORKSPACE_UNAVAILABLE', message: /桌面端/ })
  assert.equal(connection.historyCache.has(id), false)
  mapped = true
  await connection.listBackendCatalog('claude')
  await assert.rejects(connection.prompt(id, 'before history refresh'), { code: 'ACP_WORKSPACE_UNAVAILABLE' })
  await connection.openSession('claude:cli')
  await assert.rejects(connection.prompt('claude:cli', 'other'), /桌面端/)
  assert.deepEqual(calls, [['open', 'native'], ['prompt', 'native', 'message', [], 'claude'], ['tool', 'cancel']])
  capabilities.splice(1, 2)
  assert.equal(mode(), 'acp')
  assert.equal(canContinueClaude(mode(), sessions[1]), true)
})

test('a late Claude Desktop history cannot repopulate the cache after the tab disappears and returns', async () => {
  const connection = new RemoteConnection(options)
  connection.core = {}
  connection.state = 'connected'
  connection.features = { capabilities: ['agent.acp.claude.v1', 'xw.claude.desktop.v1'] }
  const id = 'claude:native'
  const pending = Promise.withResolvers()
  const current = [{ conversationId: 'native', claudeDesktop: true }]
  let rows = current
  connection.acpClient = () => ({
    async listWorkspaces() { return [{ path: '/project' }] },
    async listSessions() { return rows },
    async transferCall() { return pending.promise },
  })
  const refresh = () => connection.listBackendCatalog('claude')
  await refresh()
  await connection.openSession(id)
  const history = connection.history(id)
  rows = []
  await refresh()
  rows = current
  await refresh()
  pending.resolve({ events: [] })
  await assert.rejects(history, { code: 'ACP_WORKSPACE_UNAVAILABLE' })
  assert.equal(connection.historyCache.has(id), false)
  await connection.closeSession()
  await connection.openSession(id)
  assert.deepEqual(await connection.history(id), [])
  rows = Array.from({ length: 100 }, (_, n) => ({ conversationId: `new-${n}` }))
  await refresh()
  assert.equal(connection.historyCache.has(id), true, 'a truncated list cannot invalidate a verified history')
  rows = []
  await refresh()
  assert.equal(connection.historyCache.has(id), false, 'the next complete list can still remove the tab')
  await connection.closeSession()
})

test('Claude rechecks the selected Code tab after async stream and permission setup, before dispatch', async () => {
  for (const text of [true, false]) {
    const connection = new RemoteConnection(options)
    connection.core = {}
    connection.state = 'connected'
    const capabilities = ['agent.acp.claude.v1', 'xw.claude.desktop.v1', 'xw.claude.input.v1']
    if (text) capabilities.push('xw.claude.desktop-text.v1')
    connection.features = { capabilities }
    const pause = Promise.withResolvers(), ready = Promise.withResolvers()
    const prepare = () => { ready.resolve(); return pause.promise }
    let mapped = true, prompts = 0, closed = 0
    connection.acpClient = () => ({
      async listWorkspaces() { return [{ path: '/project' }] },
      async listSessions() { return mapped ? [{ conversationId: 'native', claudeDesktop: true }] : [] },
      async transferCall() { return { events: [] } },
      async openStream() { if (text) await prepare(); return { async close() { closed++ } } },
      selectPermission: prepare,
      async prompt() { prompts++ },
      async call(method) { assert.equal(method, 'xw/releaseClaudeInput') },
    })
    const id = 'claude:native'
    await connection.listBackendCatalog('claude')
    await connection.openSession(id)
    await connection.history(id)
    const pending = connection.prompt(id, 'draft')
    await ready.promise
    mapped = false
    await connection.listBackendCatalog('claude')
    mapped = true
    await connection.listBackendCatalog('claude')
    pause.resolve()
    await assert.rejects(pending, { code: 'ACP_WORKSPACE_UNAVAILABLE' })
    assert.equal(prompts, 0)
    assert.equal(closed, 1)
    await connection.closeSession()
  }
})

test('Claude catalog invalidation keeps live ACP controls but blocks the next prompt, model change and handoff', async () => {
  const connection = new RemoteConnection(options)
  connection.core = {}
  connection.state = 'connected'
  connection.features = { capabilities: ['agent.acp.claude.v1', 'xw.claude.desktop.v1', 'xw.claude.input.v1'] }
  const id = 'claude:native'
  let cwd = '/project', frame
  const calls = []
  connection.acpClient = () => ({
    async listWorkspaces() { return [{ path: cwd }] },
    async listSessions() { return [{ conversationId: 'native', claudeDesktop: true }] },
    async transferCall() { return { events: [] } },
    async openStream(_, receive) { frame = receive; return { async close() {} } },
    async selectPermission() {},
    async prompt(_, text) { calls.push(text) },
    async respond(handle, choice, _, signal) { signal.throwIfAborted(); calls.push([handle, choice]) },
    async cancel(nativeId, signal) { signal.throwIfAborted(); calls.push(['stop', nativeId]) },
    async selectModel() { calls.push('model') },
    async call(method, params) {
      if (params.forDesktop) calls.push(method)
      return { released: true }
    },
  })
  const refresh = () => connection.listBackendCatalog('claude')
  await refresh()
  await connection.openSession(id)
  await connection.history(id)
  await connection.prompt(id, 'first')
  frame({ frame: { method: 'session/request_permission', params: {
    sessionId: 'native', requestHandle: 'review', options: [{ kind: 'reject_once', optionId: 'deny' }],
  } } })
  cwd = '/different/worktree'
  await refresh()
  assert.deepEqual(calls, ['first'])
  await connection.respondClaudePermission(id, 'review', false)
  await connection.cancel(id)
  cwd = '/project'
  await refresh()
  frame({ frame: { method: 'session/update', params: { sessionId: 'native', update: { sessionUpdate: 'prompt_completed' } } } })
  const unavailable = { code: 'ACP_WORKSPACE_UNAVAILABLE' }
  await assert.rejects(connection.prompt(id, 'stale'), unavailable)
  await assert.rejects(connection.selectModel(id, { provider: 'claude', model: 'other' }), unavailable)
  await assert.rejects(connection.releaseClaudeForDesktop(id), unavailable)
  assert.deepEqual(calls, ['first', ['review', 'reject-once'], ['stop', 'native']])
  await connection.closeSession()
  await connection.openSession(id)
  await connection.history(id)
  await connection.releaseClaudeForDesktop(id)
  assert.equal(calls.at(-1), 'xw/releaseClaudeInput')
})

test('Claude releases mapped sessions without importing them, including mappings gained during handoff', async () => {
  const { releaseClaudeInput } = await import('../src/ui/claude-continuation.ts')
  const cwd = '/project', hostId = 'host', nativeId = '11111111-2222-3333-4444-555555555555'
  const session = { backend: 'claude', sessionId: `claude:${nativeId}`, cwd }
  const calls = []
  let current = true, mapped = true, receipt = 'confirmation'
  const client = {
    async releaseClaudeForDesktop(id) { calls.push(['release', id]); return receipt },
    hostRuntimeCapabilities: () => ({ claudeDesktop: 'supported' }),
    async listBackendCatalog() { return { sessions: [{ ...session, claudeDesktop: mapped }] } },
  }
  let available = true
  const desktop = {
    async claudeStatus() { return { available } },
    async resumeClaude(...args) { calls.push(['launch', ...args]); return true },
  }
  const request = { client, session, hostId, cwd, launch: true, desktop, current: () => current }
  assert.equal(await releaseClaudeInput({ ...request, session: { ...session, claudeDesktop: true } }), 'released')
  assert.equal(await releaseClaudeInput(request), 'released')
  mapped = false
  assert.equal(await releaseClaudeInput({ ...request, launch: false }), 'released')
  const stale = releaseClaudeInput(request)
  current = false
  assert.equal(await stale, false)
  assert.deepEqual(calls, Array(4).fill(['release', session.sessionId]))
  current = true
  available = false
  assert.equal(await releaseClaudeInput(request), 'released')
  available = true
  assert.equal(await releaseClaudeInput(request), 'launched')
  delete client.hostRuntimeCapabilities
  assert.equal(await releaseClaudeInput(request), 'launched')
  receipt = undefined
  await assert.rejects(releaseClaudeInput(request), /交还确认/)
  assert.deepEqual(calls.filter(call => call[0] === 'launch'), Array(2).fill(['launch', hostId, nativeId, cwd, 'confirmation']))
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
