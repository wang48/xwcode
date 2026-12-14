// Windows, with desktop resources prepared and DSH_VERIFY_HARNESS_DIR set if needed:
// node --experimental-transform-types verify/dsh-shared-window.mjs
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { register } from 'node:module'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as pause } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { createDshModel } from './plugin-chat.mjs'

// Run the actual browser client, including Noise and retry handling, with memory-only storage.
register(new URL('../../xw-code-web/app/scripts/ts-resolve-hooks.mjs', import.meta.url))
Object.defineProperty(globalThis, 'localStorage', { value: undefined })
const { createRemoteClient } = await import('../../xw-code-web/app/src/lib/index.ts')
const client = createRemoteClient()
assert.equal(process.platform, 'win32')
const install = process.env.DSH_VERIFY_HARNESS_DIR || path.join(process.env.LOCALAPPDATA, 'Programs', 'DeepSeek Harness')
const executable = path.resolve(install, 'DeepSeek Harness.exe')
const cli = path.resolve(install, 'resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js')
const resources = path.resolve(import.meta.dirname, '../resources')
const relay = path.join(resources, 'server/dist/main.js')
const adapter = path.join(resources, 'host/dsh-host.mjs')
await Promise.all([executable, relay, adapter, path.join(resources, 'host/standalone.cjs')].map(file => access(file)))
const root = await mkdtemp(path.join(tmpdir(), 'xw-shared-dsh-'))
const cwd = path.join(root, 'project')
const model = createDshModel()
const children = []
const deadline = AbortSignal.timeout(110_000)
const timeout = ms => AbortSignal.any([deadline, AbortSignal.timeout(ms)])
const account = 'test@example.test'
const password = randomUUID()
const loopback = '127.0.0.1'

function start(file, args, vars = {}) {
  deadline.throwIfAborted()
  const env = {
    HOME: root, USERPROFILE: root, TEMP: root, TMP: root,
    APPDATA: path.join(root, 'roaming'), LOCALAPPDATA: path.join(root, 'local'),
    DSH_HOME: path.join(root, 'dsh'), DEEPSEEK_API_KEY: 'isolated-test',
    DEEPSEEK_BASE_URL: 'http://127.0.0.1:' + model.address().port,
    ELECTRON_RUN_AS_NODE: '1', OTEL_SDK_DISABLED: 'true', ...vars,
  }
  for (const key of ['SystemRoot', 'SystemDrive', 'WINDIR', 'ComSpec', 'PATH', 'PATHEXT', 'ProgramFiles']) {
    if (process.env[key]) env[key] = process.env[key]
  }
  const child = spawn(file, args, { cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
  children.push(child)
  return child
}

async function stop(child) {
  if (!child.pid || child.exitCode !== null || child.signalCode) return
  const done = once(child, 'exit', { signal: AbortSignal.timeout(5000) })
  child.kill()
  await done
}

async function startRelay() {
  const socket = createServer().listen(0, loopback)
  await once(socket, 'listening', { signal: deadline })
  const { port } = socket.address()
  await new Promise(resolve => socket.close(resolve))
  const serverUrl = 'http://127.0.0.1:' + port
  const child = start(process.execPath, [relay], {
    DSH_SERVER_HOST: loopback, DSH_SERVER_PORT: String(port), DSH_SERVER_PUBLIC_URL: serverUrl,
    DSH_SERVER_DATA_FILE: path.join(root, 'state.json'), DSH_SERVER_ACCOUNT: account, DSH_SERVER_PASSWORD: password,
  })
  child.stdout.resume()
  for (let i = 0; i < 80 && child.exitCode === null; i++) {
    if (await fetch(serverUrl + '/healthz', { signal: timeout(1500) }).then(r => r.ok, () => false)) return serverUrl
    await pause(125)
  }
  throw new Error('Isolated Relay did not start')
}

async function startDsh(profile, serverUrl) {
  // Only the second process gets the bundled XW Host. Neither installs ds-harness-remote.
  const args = ['--expose-internals', cli, '--profile', profile, '--from-default-profile', 'web']
  if (serverUrl) {
    const patch = path.join(root, 'host.patch.json')
    await writeFile(patch, JSON.stringify([{ insert: [{ id: 'remote-console-host', name: pathToFileURL(adapter).href }] }]))
    args.push('--patch', patch)
  }
  args.push('--no-open', '--host', loopback, '--port', '0')
  const child = start(executable, args, serverUrl && {
    DSH_SERVER_URL: serverUrl, DSH_SERVER_ACCOUNT: account, DSH_SERVER_PASSWORD: password,
    DSH_HOST_NAME: profile, DSH_HOST_FORCE_RELAY: '1', DSH_HOST_DATA_DIR: path.join(root, 'host'),
    DSH_HOST_CODEX: '0', DSH_HOST_CLAUDE: '0',
  })
  const lines = createInterface({ input: child.stdout, signal: timeout(40_000) })
  let boot
  for await (const line of lines) {
    boot = line.match(/^dsh web: (http:\/\/127\.0\.0\.1:\d+\/\?token=\S+)$/)?.[1]
    if (boot) break
  }
  child.stdout.resume()
  assert.ok(boot, profile + ' did not publish its local web address')
  const { origin } = new URL(boot)
  const auth = await fetch(boot, { redirect: 'manual', signal: timeout(5000) })
  assert.equal(auth.status, 303)
  const cookie = auth.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
  assert.ok(cookie)
  const page = await fetch(origin, { headers: { Cookie: cookie }, redirect: 'error', signal: timeout(5000) })
  assert.equal(page.status, 200)
  assert.match(await page.text(), /<html\b/i)
  async function call(method, request) {
    const rpcId = randomUUID()
    const response = await fetch(origin + '/api/' + method, {
      method: 'POST', redirect: 'error', signal: timeout(15000),
      headers: { 'Content-Type': 'application/json', Origin: origin, Cookie: cookie },
      body: JSON.stringify({ type: 'client-request', method, rpcId, payload: { args: { request } } }),
    })
    const json = await response.json()
    assert.equal(json.rpcId, rpcId)
    assert.equal(json.result.ok, true, method + ': ' + json.result.error?.code)
    return json.result.value
  }
  return { child, call }
}

async function turn(web, sessionId, text, send) {
  const { cursor } = await web.call('session/state', { sessionId })
  if (send) await send(text)
  else {
    const reply = await web.call('session/prompt', {
      sessionId, requestId: randomUUID(), mode: 'queue', content: [{ type: 'text', text }],
    })
    assert.equal(reply.accepted, true)
  }
  const reply = await web.call('session/wait', { sessionId, afterSeq: cursor, timeoutMs: 10_000 })
  assert.equal(reply.reason, 'idle')
  assert.ok(JSON.stringify(reply.output.records).includes('REMOTE_DSH_OK'))
}

async function verify() {
  await mkdir(cwd)
  model.listen(0, loopback)
  await once(model, 'listening', { signal: deadline })
  const serverUrl = await startRelay()
  const first = await startDsh('independent')
  const { sessionId } = await first.call('session/create', { cwd })
  const turns = ['independent start', 'XW resume', 'shared web reply', 'XW follow-up']
  await turn(first, sessionId, turns[0])
  const shared = await startDsh('shared', serverUrl)
  await client.login({ serverUrl, email: account, password })
  let host
  for (let i = 0; !host && i < 60; i++) {
    host = (await client.listHosts()).find(row => row.online && row.name === 'shared')
    if (!host) await pause(200)
  }
  assert.ok(host, 'The bundled XW Host did not come online')
  await client.connect(host)
  const hasAgent = async () => (await client.listBackendCatalog('harness')).sessions.find(row => row.sessionId === sessionId)?.agentAvailable
  assert.equal(await hasAgent(), false)
  await client.openSession(sessionId)
  await turn(shared, sessionId, turns[1], async text => {
    const waiting = Promise.withResolvers()
    const sent = client.prompt(sessionId, text, [], { signal: deadline, onWriterWait: () => waiting.resolve(true) })
    assert.equal(await Promise.race([waiting.promise, sent]), true, 'Expected the first attempt to block')
    await stop(first.child)
    await sent
  })
  assert.equal(await hasAgent(), true)
  console.log('PASS XW resumed the original session after the independent DSH writer exited')
  await turn(shared, sessionId, turns[2])
  await turn(shared, sessionId, turns[3], text => client.prompt(sessionId, text))
  const history = await shared.call('session/events', { address: { kind: 'session', sessionId }, maxMessages: 30 })
  const inputs = history.records.filter(row => row.event.type === 'user/message' && row.event.data.source?.kind === 'user')
  assert.equal(inputs.length, turns.length)
  turns.forEach((text, i) => assert.ok(JSON.stringify(inputs[i].event.data.content).includes(text)))
  await client.closeSession()
  await client.openSession(sessionId)
  const messages = await client.history(sessionId)
  assert.deepEqual(messages.filter(item => item.role === 'user').map(item => item.text), turns)
  assert.equal(messages.filter(item => item.role === 'assistant' && item.text.includes('REMOTE_DSH_OK')).length, turns.length)
  console.log('PASS DSH Web and XW Host alternated in one process, both histories contain each input exactly once')
}

try {
  await Promise.race([verify(), once(deadline, 'abort').then(() => { throw new Error('DSH shared window timed out') })])
} finally {
  client.dispose()
  model.close()
  model.closeAllConnections()
  await Promise.all(children.map(stop))
  assert.equal(path.dirname(root), path.resolve(tmpdir()))
  assert.ok(path.basename(root).startsWith('xw-shared-dsh-'))
  await rm(root, { recursive: true, force: true, maxRetries: 3 })
}
