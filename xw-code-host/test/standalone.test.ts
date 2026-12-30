import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'
import { compileFunction } from 'node:vm'
import { transformSync } from 'esbuild'
import { loopbackRequestUrl } from '../src/loopback-http.ts'

// Exercise the actual entry point without starting agents, accessing credentials,
// or installing signal handlers on the test runner.
const require = createRequire(import.meta.url)
const source = readFileSync(new URL('../src/standalone.ts', import.meta.url))
const { code } = transformSync(source, { loader: 'ts', format: 'cjs', platform: 'node' })
const load = compileFunction(code, ['module', 'require', 'process', 'setInterval', 'clearInterval'])

function fixture(options: {
  published?: boolean
  ipc?: boolean
  localOnly?: boolean
  missingPipe?: boolean
  failStart?: boolean
  failBind?: boolean
  failClose?: boolean
  failInventory?: boolean
  interrupt?: 'bind' | 'probe'
} = {}) {
  const events: string[] = []
  const output: string[] = []
  const proc = Object.assign(new EventEmitter(), {
    argv: ['node', 'standalone'], env: {
      ...(options.published && { XW_DESKTOP_HOST: '1' }),
      ...(options.ipc && { XW_DESKTOP_LOCAL_IPC: '1' }),
      ...(options.localOnly && { XW_DESKTOP_LOCAL_ONLY: '1', DSH_SERVER_URL: 'invalid' }),
    }, cwd: () => '/', execPath: process.execPath,
    ...(options.ipc && !options.missingPipe && { send: () => {} }),
    exitCode: 0, exit: (code: number) => { events.push(`exit ${code}`) },
  })
  const server = Object.assign(new EventEmitter(), {
    listen(_port: number, _host: string, ready: () => void) {
      events.push('listen')
      queueMicrotask(() => {
        if (options.interrupt === 'bind') proc.emit('SIGTERM', 'SIGTERM')
        if (options.failBind) server.emit('error', new Error('listen EADDRINUSE'))
        else ready()
      })
    },
    address: () => ({ port: 1234 }),
    close(done: () => void) {
      events.push('health.close')
      if (options.failClose) throw new Error('health close failed')
      done()
    },
  })
  let update: () => void
  let handle: (req: object, res: object) => void
  let status = {}
  let config: { desktopIpc: boolean; serverUrl?: string; hostControl: { enabled: boolean } }
  function remoteOnly() {
    if (options.localOnly) throw new Error('unexpected server bootstrap or identity access')
  }
  const mocks = {
    loopbackRequestUrl,
    PLUGIN_VERSION: 'fixture-host',
    existsSync: () => false, mkdir: async () => {}, hostPath: () => '/',
    createServer: (listener: typeof handle) => { handle = listener; return server }, DEFAULT_REMOTE_SERVER_URL: 'https://example.invalid',
    desktopBootstrap: async () => {
      remoteOnly()
      return { endpoint: 'https://example.invalid', account: 'test', deviceId: 'test', operation: 'run' }
    },
    unlockDesktopStore() {},
    normalizeServerUrl: (url: string) => new URL(url).origin,
    diagnosticOutput: () => (line: string) => output.push(line),
    createLog: () => ({ async end() {
      events.push('log.end')
      if (options.failClose) throw new Error('log close failed')
    } }),
    SafeLogger: class { error(message: string) { output.push(message) } },
    IdentityStore: class { directory = '/'; async loadOrCreate() { remoteOnly(); return { deviceId: 'test' } } },
    ServerCredentialStore: class { constructor() { remoteOnly() } async load() { return { account: 'test', authorizationMethod: 'owned_device', refreshTokenExpiresAt: Infinity } } },
    HostServerApi: class { constructor() { remoteOnly() } bindIdentity() {} async loadStoredPolicy() {} },
    HostPluginRuntime: class {
      constructor(options: typeof config) { config = options }
      localHarnessVersion() { return 'fixture-gateway' }
      hostStatus() { return status }
      acpStatus() {}
      codexStatus() {}
      async start() {
        events.push('runtime.start')
        if (options.failStart) throw new Error('runtime start failed')
      }
      async close() {
        events.push('runtime.close')
        if (options.failClose) throw new Error('runtime close failed')
      }
    },
    createHostAgentInventory: () => async () => {
      if (options.interrupt === 'probe') proc.emit('SIGINT', 'SIGINT')
      if (options.failInventory) throw new Error('private-probe-detail')
      return []
    },
  }
  const entry = { exports: {} as { startHost(gateway?: object): Promise<void> } }
  const timer = { unref() {} }
  load(entry, (id: string) => ['node:path', 'node:os'].includes(id) ? require(id) : mocks,
    proc, (tick: typeof update) => { update = tick; return timer }, (handle: unknown) => { if (handle === timer) events.push('clearInterval') })
  function get(path: string, headers: Record<string, string> = { host: '127.0.0.1:1234' }) {
    return new Promise<{ code: number; headers: Record<string, string>; body: string }>(resolve => {
      let code = 0
      const result: Record<string, string> = {}
      handle({
        method: 'GET', url: path, socket: { localAddress: '127.0.0.1', localPort: 1234 }, headers,
        headersDistinct: Object.fromEntries(Object.entries(headers).map(([key, value]) => [key, [value]])),
      }, {
        setHeader(key: string, value: string) { result[key.toLowerCase()] = value },
        writeHead(status: number, fields: object) { code = status; Object.assign(result, fields) },
        end(body: string) { resolve({ code, headers: result, body }) },
      })
    })
  }
  function health(next: object) {
    status = next
    update()
    let body = ''
    handle({
      method: 'GET', url: '/health', headers: { host: '127.0.0.1:1234' },
      headersDistinct: { host: ['127.0.0.1:1234'] }, socket: { localAddress: '127.0.0.1', localPort: 1234 },
    }, { setHeader() {}, writeHead() {}, end(value: string) { body = value } })
    return JSON.parse(body)
  }
  return { startHost: entry.exports.startHost, events, output, proc, health, get, config: () => config }
}

test('Host diagnostics accept only the bound loopback authority and local or same-origin requests', async () => {
  const f = fixture({ localOnly: true, ipc: true })
  await f.startHost()
  const host = '127.0.0.1:1234'
  for (const path of ['/health', '/', '/agents', '/status']) {
    for (const headers of [
      { host: 'example.invalid:1234' }, { host: '127.0.0.1:5678' }, { host, origin: 'null' },
      { host, origin: 'http://localhost:1234' }, { host, 'sec-fetch-site': 'cross-site' },
    ] as Record<string, string>[]) {
      const denied = await f.get(path, headers)
      assert.equal(denied.code, 403)
      assert.doesNotMatch(denied.body, /hostDeviceId|fixture-host|agents/)
    }
    for (const headers of [
      { host }, { host, origin: 'http://' + host, 'sec-fetch-site': 'same-origin' },
      { host: 'localhost:1234', 'sec-fetch-site': 'none' },
    ] as Record<string, string>[]) {
      const allowed = await f.get(path, headers)
      assert.equal(allowed.code, 200)
      assert.equal(allowed.headers['cache-control'], 'no-store')
      assert.equal(allowed.headers['cross-origin-resource-policy'], 'same-origin')
      assert.equal(allowed.headers['x-content-type-options'], 'nosniff')
    }
  }
  assert.equal((await f.get('/not-found')).code, 404)
})

test('Host diagnostics keep runtime and inventory exception details out of responses and error logs', async () => {
  const f = fixture({ failInventory: true })
  await f.startHost()
  const inventory = await f.get('/agents')
  assert.equal(inventory.code, 500)
  assert.doesNotMatch(inventory.body, /private-probe-detail/)
  for (const event of ['unhandledRejection', 'uncaughtException']) {
    f.proc.emit(event, new Error('private-runtime-detail'))
    const health = await f.get('/health')
    assert.equal(health.code, event === 'uncaughtException' ? 503 : 200)
    assert.ok(JSON.parse(health.body).error)
    assert.doesNotMatch(health.body + (await f.get('/status')).body + f.output.join(' '), /private-runtime-detail/)
  }
})

test('desktop IPC-only Host skips pairing and credentials and shuts down with the parent in both runtimes', async () => {
  for (const gateway of [undefined, {}]) {
    const f = fixture({ ipc: true, localOnly: true, published: true })
    await f.startHost(gateway)
    assert.equal(f.config().serverUrl, undefined)
    assert.equal(f.config().hostControl.enabled, false)
    assert.equal(f.config().desktopIpc, true)
    const status = f.health({})
    assert.equal(status.status, 'ready')
    assert.equal(status.localIpc, true)
    assert.equal(status.hostDeviceId, 'local-desktop')
    assert.equal(status.clientVersion, 'fixture-host')
    assert.equal(status.harnessVersion, gateway ? 'fixture-gateway' : undefined)
    assert.equal(status.online, false)
    assert.equal(status.harness, !!gateway)
    assert.equal(status.account, undefined)
    f.proc.emit('disconnect')
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(f.events, ['runtime.start', 'listen', 'clearInterval', 'health.close', 'runtime.close', 'log.end', 'exit 0'])
  }
})

test('desktop IPC is explicit and cannot silently switch a local-only Host to remote service', async () => {
  for (const options of [{ ipc: false }, { ipc: true, missingPipe: true }]) {
    const denied = fixture({ ...options, localOnly: true })
    await denied.startHost()
    assert.deepEqual(denied.events, ['log.end'])
    assert.match(denied.output.at(-1)!, /requires parent IPC/)
    const ordinary = fixture(options)
    await ordinary.startHost()
    assert.equal(ordinary.health({}).localIpc, undefined)
  }
  const f = fixture({ ipc: true, published: true })
  await f.startHost()
  const status = f.health({ online: false, reconnecting: true, error: 'CONNECTION_FAILED' })
  assert.equal(status.localIpc, true)
  assert.equal(status.hostDeviceId, 'test')
  assert.equal(status.status, 'ready')
  assert.equal(f.config().serverUrl, 'https://example.invalid')
  assert.equal(f.config().hostControl.enabled, true)
})

test('published Host health distinguishes a terminal refresh lock from a retry without leaking raw errors', async () => {
  for (const embedded of [true, false]) {
    const f = fixture({ published: true })
    await f.startHost(embedded ? {} : undefined)
    for (const error of ['CONNECTION_FAILED', 'SERVER_CREDENTIALS_BUSY']) {
      const data = f.health({ online: false, reconnecting: error === 'CONNECTION_FAILED', error })
      assert.equal(data.connectionError, error)
      assert.equal(data.online, false)
    }
    assert.doesNotMatch(JSON.stringify(f.health({ error: 'private-detail' })), /private-detail/)
    assert.equal(f.health({ online: true, error: 'CONNECTION_FAILED' }).connectionError, undefined)
  }
  const local = fixture()
  await local.startHost()
  assert.equal(local.health({ error: 'SERVER_CREDENTIALS_BUSY' }).connectionError, undefined)
})

test('a failed health bind releases the embedded runtime and reports the original error', async () => {
  const { startHost, events, output, proc } = fixture({ failBind: true, failClose: true })
  await startHost({})
  assert.deepEqual(events, ['runtime.start', 'listen', 'runtime.close', 'log.end'])
  assert.equal(proc.exitCode, 1)
  assert.deepEqual(output, ['standalone host failed: listen EADDRINUSE', 'HOST_FAILED {"error":"listen EADDRINUSE"}'])
  assert.deepEqual(proc.eventNames(), [])
})

test('a partially started runtime is closed before returning a startup failure', async () => {
  const { startHost, events, output, proc } = fixture({ failStart: true })
  await startHost()
  assert.deepEqual(events, ['runtime.start', 'runtime.close', 'log.end'])
  assert.equal(proc.exitCode, 1)
  assert.equal(output.at(-1), 'HOST_FAILED {"error":"runtime start failed"}')
  assert.deepEqual(proc.eventNames(), [])
})

test('a signal during listen cannot turn a bind failure into a successful exit', async () => {
  const { startHost, events, output, proc } = fixture({ failBind: true, interrupt: 'bind' })
  await startHost()
  assert.deepEqual(events, ['runtime.start', 'listen', 'runtime.close', 'log.end'])
  assert.equal(proc.exitCode, 1)
  assert.equal(output.at(-1), 'HOST_FAILED {"error":"listen EADDRINUSE"}')
  assert.deepEqual(proc.eventNames(), [])
})

test('interrupted startup closes a late listener without announcing readiness', async () => {
  for (const interrupt of ['bind', 'probe'] as const) {
    const { startHost, events, output, proc } = fixture({ interrupt })
    await startHost()
    assert.deepEqual(events, ['runtime.start', 'listen', 'health.close', 'runtime.close', 'log.end', 'exit 0'])
    assert.deepEqual(output, [])
    assert.deepEqual(proc.eventNames(), [])
  }
})

test('embedded startup leaves signals to the parent until ready', async () => {
  const { startHost, events, output, proc } = fixture({ interrupt: 'probe' })
  await startHost({})
  assert.deepEqual(events, ['runtime.start', 'listen'])
  assert.match(output[0]!, /^HOST_READY /)
  assert.equal(proc.listenerCount('SIGTERM'), 1)
})

test('overlapping termination signals drain every resource once even if close fails', async () => {
  const { startHost, events, output, proc } = fixture({ failClose: true })
  await startHost()
  assert.match(output[0]!, /^HOST_READY /)
  proc.emit('SIGTERM', 'SIGTERM')
  proc.emit('SIGINT', 'SIGINT')
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(events, ['runtime.start', 'listen', 'clearInterval', 'health.close', 'runtime.close', 'log.end', 'exit 0'])
})
