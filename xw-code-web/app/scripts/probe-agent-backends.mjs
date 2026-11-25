/**
 * Real-Host probe for the unified agent backends (Codex / Agent ACP).
 *
 * Runs the browser transport stack in Node (ServerApi -> Relay -> Noise ->
 * RemoteClientCore -> capability probe) and prints:
 *   - the advertised capabilities / workspaceTypes;
 *   - `agentBackendsFromFeatures()` availability;
 *   - Codex project/thread counts and ACP workspace/session counts for every
 *     enabled backend.
 *
 * Requirements: self-hosted Server reachable + an online ds-harness-remote Host.
 * Credentials are read from the environment (never hardcoded):
 *   $env:DSH_SERVER_URL='http://localhost:8080'
 *   $env:DSH_SERVER_ACCOUNT='you@example.com'
 *   $env:DSH_SERVER_PASSWORD='...'
 *   # optional: $env:DSH_HOST_DEVICE_ID to choose one Host
 * Run:
 *   cd app && node --disable-warning=ExperimentalWarning --experimental-transform-types scripts/probe-agent-backends.mjs
 */
import { register } from 'node:module'

register(new URL('./ts-resolve-hooks.mjs', import.meta.url))

const lib = new URL('../src/lib/', import.meta.url)
const { ServerApi } = await import(new URL('server-api.ts', lib))
const { SecureTransport } = await import(new URL('secure-transport.ts', lib))
const { generateDeviceIdentity } = await import(new URL('identity.ts', lib))
const { agentBackendsFromFeatures, ACP_AGENT_BACKENDS } = await import(new URL('agent-backends.ts', lib))
const { AdaptiveTransport } = await import('@dsh-remote/webrtc')
const {
  AgentAcpClient,
  CodexRemoteClient,
  RemoteClientCore,
  probeRemoteHostFeatures,
} = await import('@dsh-remote/client-core')

const serverUrl = (process.env.DSH_SERVER_URL ?? 'http://localhost:8080').replace(/\/+$/u, '')
const email = process.env.DSH_SERVER_ACCOUNT
const password = process.env.DSH_SERVER_PASSWORD
if (!email || !password) {
  console.error('missing DSH_SERVER_ACCOUNT / DSH_SERVER_PASSWORD')
  process.exit(2)
}

const summary = { server: serverUrl, steps: [], backends: undefined, codex: undefined, acp: {} }
let core
let api
try {
  api = new ServerApi(serverUrl)
  const login = await api.login(email.trim(), password)
  summary.steps.push(`login:${login.account}`)
  const identity = generateDeviceIdentity('agent-backend-probe')
  const pair = await api.registerClient({
    deviceId: identity.deviceId,
    name: identity.name,
    platform: 'web',
    identityKey: identity.publicKey,
  }, login.token)
  summary.steps.push('device-registered')
  api = new ServerApi(serverUrl, pair.accessToken)
  const hosts = await api.hosts()
  const candidates = []
  for (const host of hosts) {
    const presence = await api.presence(host.deviceId)
    candidates.push({ ...host, online: presence.online === true })
  }
  summary.hosts = candidates.map(host => ({ deviceId: host.deviceId, name: host.name, online: host.online }))
  const wanted = process.env.DSH_HOST_DEVICE_ID
  const online = candidates.filter(host => host.online)
  const host = wanted === undefined ? online[0] : online.find(item => item.deviceId === wanted)
  if (host === undefined) throw new Error('no online Host on this Server')
  summary.host = { deviceId: host.deviceId, name: host.name, clientVersion: host.clientVersion, harnessVersion: host.harnessVersion }

  const wsUrl = new URL('/ws/v1/connect', serverUrl)
  wsUrl.protocol = wsUrl.protocol === 'https:' ? 'wss:' : 'ws:'
  const transport = new AdaptiveTransport(wsUrl.toString(), {
    role: 'client',
    deviceId: identity.deviceId,
    accessToken: pair.accessToken,
    targetDeviceId: host.deviceId,
    capabilities: ['transport.relay', 'transport.relay.attach', 'harness.api.v1'],
    preferredTransports: ['relay'],
    forceRelay: true,
  })
  core = new RemoteClientCore(new SecureTransport(transport, identity, host), 60_000)
  await core.connect()
  summary.steps.push('relay-connected')

  let features
  try {
    features = await probeRemoteHostFeatures(core, host.clientVersion)
  } catch (error) {
    try {
      const raw = await core.rpc('harness.transport.describe', {})
      console.error('RAW DESCRIBE:', JSON.stringify(raw))
    } catch (inner) { console.error('DESCRIBE FAILED:', String(inner)) }
    throw error
  }
  summary.features = {
    remoteGateway: features.remoteGateway,
    sessionFormat: features.sessionFormat,
    capabilities: features.capabilities,
    workspaceTypes: features.workspaceTypes,
  }
  const backends = agentBackendsFromFeatures(features)
  summary.backends = backends
  summary.available = backends.filter(status => status.available).map(status => status.backend)

  const codex = new CodexRemoteClient(core)
  if (backends.find(status => status.backend === 'codex')?.available) {
    try {
      const threads = await codex.request('thread/list', {
        limit: 20,
        sortKey: 'updated_at',
        sortDirection: 'desc',
        archived: false,
      })
      const list = Array.isArray(threads?.data) ? threads.data : []
      let projects = []
      try {
        const result = await codex.request('project/list', { limit: 20 })
        projects = Array.isArray(result?.data) ? result.data : []
      } catch (error) {
        summary.codexProjectError = String(error).slice(0, 200)
      }
      summary.codex = {
        threads: list.length,
        projects: projects.length,
        sampleThreads: list.slice(0, 3).map(thread => ({ id: thread.id, name: thread.name, cwd: thread.cwd })),
        sampleProjects: projects.slice(0, 3).map(project => ({ id: project.id, name: project.name })),
      }
    } catch (error) {
      summary.codexError = String(error).slice(0, 300)
    }
  }

  const acp = new AgentAcpClient(core, features.capabilities)
  for (const backend of ACP_AGENT_BACKENDS) {
    if (!backends.find(status => status.backend === backend)?.available) continue
    try {
      const roots = await acp.listWorkspaces(backend)
      const list = Array.isArray(roots) ? roots : []
      let sessionCount = 0
      let sampled
      const first = list[0]
      if (first !== undefined && typeof first.path === 'string') {
        try {
          const items = await acp.listSessions(first.path, backend, 20)
          sessionCount = items.length
          sampled = items.slice(0, 3).map(row => ({ conversationId: row.conversationId, title: row.title }))
        } catch (error) {
          summary.acp[backend] = { ...(summary.acp[backend] ?? {}), sessionError: String(error).slice(0, 200) }
        }
      }
      summary.acp[backend] = {
        ...(summary.acp[backend] ?? {}),
        workspaces: list.length,
        samplePaths: list.slice(0, 3).map(root => root.path),
        firstRootSessions: sessionCount,
        sampleSessions: sampled,
      }
    } catch (error) {
      summary.acp[backend] = { error: String(error).slice(0, 300) }
    }
  }

  console.log(JSON.stringify(summary, null, 2))
  console.log('AGENT BACKEND PROBE PASSED')
} catch (error) {
  console.error('AGENT BACKEND PROBE FAILED:', error instanceof Error ? error.stack ?? error.message : error)
  console.error(JSON.stringify(summary, null, 2))
  process.exitCode = 1
} finally {
  try { await core?.close() } catch {}
  try { await api?.removeSelf() } catch {}
}
