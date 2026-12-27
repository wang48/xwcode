// Windows or macOS. DSH_VERIFY_HARNESS_DIR may point to the installation folder or .app.
// node --experimental-transform-types verify/dsh-shared-window.mjs [--published]
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createRequire, register } from 'node:module'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as pause } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { createDshModel } from './plugin-chat.mjs'
import { attachUnlock, authorizeHost, publishedEnv, sharingStore } from '../src/host-sharing.cjs'

// Run the actual browser client, including Noise and retry handling, with memory-only storage.
register(new URL('../../xw-code-web/app/scripts/ts-resolve-hooks.mjs', import.meta.url))
Object.defineProperty(globalThis, 'localStorage', { value: undefined })
const { createRemoteClient } = await import('../../xw-code-web/app/src/lib/index.ts')
const { loadCredentials } = await import('../../xw-code-web/app/src/lib/identity.ts')
const client = createRemoteClient()
const published = process.argv.includes('--published')
let enrollment
assert.ok(['darwin', 'win32'].includes(process.platform), 'Requires DeepSeek Harness Desktop on macOS or Windows')
const mac = process.platform === 'darwin'
const install = process.env.DSH_VERIFY_HARNESS_DIR || (mac ? '/Applications/DeepSeek Harness.app'
  : path.join(process.env.LOCALAPPDATA, 'Programs', 'DeepSeek Harness'))
const executable = path.resolve(install, mac ? 'Contents/MacOS/DeepSeek Harness' : 'DeepSeek Harness.exe')
const cli = path.resolve(install, mac ? 'Contents/Resources' : 'resources', 'app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js')
const resources = path.resolve(import.meta.dirname, '../resources')
const relay = path.join(resources, 'server/dist/main.js')
const WebSocket = createRequire(relay)('ws')
const adapter = path.join(resources, 'host/dsh-host.mjs')
await Promise.all([executable, relay, adapter, path.join(resources, 'host/standalone.cjs')].map(file => access(file)))
const root = await mkdtemp(path.join(tmpdir(), 'xw-shared-dsh-'))
const cwd = path.join(root, 'project')
const modelInputs = []
const model = createDshModel(messages => modelInputs.push(JSON.stringify(messages)))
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
  const stdio = ['ignore', 'pipe', 'ignore']
  if (env.XW_DESKTOP_HOST === '1') stdio.push('ipc')
  const child = spawn(file, args, { cwd, env, windowsHide: true, stdio })
  if (child.connected) attachUnlock(child, enrollment)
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
    ...(enrollment ? publishedEnv(enrollment) : {
      DSH_SERVER_URL: serverUrl, DSH_SERVER_ACCOUNT: account, DSH_SERVER_PASSWORD: password,
      DSH_HOST_DATA_DIR: path.join(root, 'host'),
    }),
    DSH_HOST_NAME: profile, DSH_HOST_FORCE_RELAY: '1',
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
      body: JSON.stringify({ type: 'client-request', method, rpcId, payload: {
        args: method === 'session/list' ? { _request: {} } : { request },
      } }),
    })
    const json = await response.json()
    assert.equal(json.rpcId, rpcId)
    assert.equal(json.result.ok, true, method + ': ' + json.result.error?.code)
    return json.result.value
  }
  async function workspaces() {
    // DSH 0.3 exposes the workspace list as the first workspace/follow frame.
    const socket = new WebSocket(origin.replace('http:', 'ws:') + '/api/remote.mux', {
      headers: { Origin: origin, Cookie: cookie },
    })
    try {
      await once(socket, 'open', { signal: timeout(5000) })
      socket.send(JSON.stringify({ type: 'open', endpoint: 'workspace/follow', streamId: randomUUID(), payload: { args: {} } }))
      const [data] = await once(socket, 'message', { signal: timeout(5000) })
      const frame = JSON.parse(data.toString())
      assert.equal(frame.type, 'item')
      assert.equal(frame.value.type, 'baseline')
      return frame.value.value.items
    } finally {
      socket.close()
    }
  }
  return { child, call, workspaces }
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

async function inspectWorkspace(web, workspaceId, sessionId, firstInput, live = false) {
  // After a restart 0.3.0-rc.4 can reconstruct the title from the first
  // user message even when the original process showed the generated title.
  const titles = new Set(['REMOTE_DSH_OK', firstInput])
  const workspace = (await web.workspaces()).find(row => row.workspaceId === workspaceId)
  assert.ok(workspace, 'Missing original workspace')
  let item, title
  for (let attempt = 0; attempt < 40; attempt++) {
    const { items } = await web.call('session/list')
    item = items.find(row => row.sessionId === sessionId)
    title = item?.projections?.values?.title ?? item?.projections?.values?.sessionTitle
    if (item && (live || titles.has(title))) break
    await pause(125)
  }
  assert.ok(item, 'Missing session in the native DSH session list')
  const attached = workspace.sessionIds.includes(sessionId)
  // A running DSH process may cache workspace membership and title projections.
  if (live) console.log('PASS independent DSH lists the XW session while running', { attached, title })
  else {
    assert.ok(attached, 'Missing session in the native DSH workspace')
    assert.ok(typeof title === 'string' && titles.has(title), 'Missing generated or first-message title for this session')
  }
}

async function connectShared(previous) {
  let host
  for (let i = 0; !host && i < 60; i++) {
    host = (await client.listHosts()).find(row => row.online &&
      (enrollment ? row.deviceId === enrollment.deviceId : row.name === 'shared'))
    if (!host) await pause(200)
  }
  assert.ok(host, 'The bundled XW Host did not come online')
  if (previous) {
    assert.equal(host.deviceId, previous.deviceId)
    assert.equal(host.identityKey, previous.identityKey)
  }
  await client.connect(host)
  return host
}

// Check the model's actual request as well as the history displayed afterwards.
async function continueWithContext(web, id, earlier, next, viaClient) {
  const start = modelInputs.length
  await turn(web, id, next, viaClient ? text => client.prompt(id, text) : undefined)
  const request = modelInputs.slice(start).find(body => body.includes(next) && body.includes(earlier[0]))
  assert.ok(request, 'Resuming must pass the original user turn to the model')
  let offset = -1
  for (const text of [...earlier, next]) {
    const at = request.indexOf(text, offset + 1)
    assert.ok(at > offset, 'Missing or reordered user context after handoff')
    offset = at
  }
}

async function verify() {
  await mkdir(cwd)
  model.listen(0, loopback)
  await once(model, 'listening', { signal: deadline })
  const serverUrl = await startRelay()
  const first = await startDsh('independent')
  const { workspace: { workspaceId } } = await first.call('workspace/create', { path: cwd })
  const { sessionId } = await first.call('session/create', { workspaceId })
  const turns = ['independent start', 'XW resume', 'shared web reply', 'XW follow-up']
  await turn(first, sessionId, turns[0])
  await inspectWorkspace(first, workspaceId, sessionId, turns[0])
  await client.login({ serverUrl, email: account, password })
  if (published) {
    // Test the desktop enrollment and IPC paths. Keep the binding in memory
    // for this run, without touching the real OS key store or a user profile.
    const store = sharingStore(root, { isEncryptionAvailable: () => true })
    enrollment = store.create(serverUrl, account)
    enrollment.deviceId = await authorizeHost(path.join(resources, 'host/standalone.mjs'), enrollment,
      'authorize', loadCredentials().accessToken)
  }
  const shared = await startDsh('shared', serverUrl)
  const host = await connectShared()
  if (published) console.log('PASS Harness unlocked the enrolled desktop Host over IPC without an account password')
  // Exercise the installed adapter's route resolver with the loopback model, before opening a session.
  assert.deepEqual(await client.backendAccountQuota('harness'), { status: 'unavailable', reason: 'custom-provider' })
  console.log('PASS the installed DSH adapter identifies the custom wallet endpoint')
  const created = await client.createSession({ backend: 'harness', cwd })
  assert.equal(created.workspaceId, workspaceId, 'XW should resolve cwd to the existing native workspace')
  const added = created.sessionId
  const input = 'XW native workspace check'
  await client.openSession(added)
  await turn(shared, added, input, text => client.prompt(added, text))
  await client.closeSession()
  await inspectWorkspace(shared, workspaceId, added, input)
  await inspectWorkspace(first, workspaceId, added, input, true)
  // Exercise the installed gateway through the bundled bridge (0.3 moved
  // the catalog endpoint). Never change a real profile or call a paid model.
  const fresh = await shared.call('session/create', { cwd })
  await client.openSession(fresh.sessionId)
  const catalog = await client.sessionModels(fresh.sessionId)
  assert.ok(catalog.current.provider && catalog.current.model, 'Expected a default DSH model')
  assert.ok(catalog.routable, 'The default DSH model should be routable')
  const chosen = await client.selectModel(fresh.sessionId, catalog.current)
  assert.equal(chosen.provider, catalog.current.provider)
  assert.equal(chosen.model, catalog.current.model)
  const failed = new Set()
  const off = client.onEvent(event => {
    if (event.sessionId === fresh.sessionId && event.message?.noticeKind === 'dsh-error') failed.add(event.message.id)
  })
  try {
    await client.prompt(fresh.sessionId, 'XW_TEST_REJECT_MODEL_REQUEST')
    for (let count = 0; count < 100 && !failed.size; count++) await pause(100)
    assert.equal(failed.size, 1, 'The live client should surface a model error')
    await client.closeSession()
    await client.openSession(fresh.sessionId)
    const notices = (await client.history(fresh.sessionId)).filter(row => row.noticeKind === 'dsh-error')
    assert.equal(notices.length, 1, 'DSH history should show the failed turn')
    assert.match(notices[0].text, /凭据/)
    assert.doesNotMatch(notices[0].text, /test-private-diagnostic/)
    assert.deepEqual([...failed], [notices[0].id], 'DSH live and history errors should agree')
    console.log('PASS failed model requests surface once in the live client and history')
  } finally {
    off()
  }
  await client.closeSession()
  console.log('PASS the installed DSH gateway lists the default model and accepts model selection')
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
  const restarted = await startDsh('independent')
  await inspectWorkspace(restarted, workspaceId, added, input)
  const saved = await restarted.call('session/events', { address: { kind: 'session', sessionId: added }, maxMessages: 30 })
  assert.ok(JSON.stringify(saved.records).includes(input))
  assert.ok(JSON.stringify(saved.records).includes('REMOTE_DSH_OK'))
  console.log('PASS independent DSH recovers the XW session, workspace, title and history on restart')
  await turn(shared, sessionId, turns[2])
  await turn(shared, sessionId, turns[3], text => client.prompt(sessionId, text))
  const history = await shared.call('session/events', { address: { kind: 'session', sessionId }, maxMessages: 30 })
  const inputs = history.records.filter(row => row.event.type === 'user/message' && row.event.data.source?.kind === 'user')
  assert.equal(inputs.length, turns.length)
  turns.forEach((text, i) => assert.ok(JSON.stringify(inputs[i].event.data.content).includes(text)))
  await client.closeSession()
  await client.openSession(sessionId)
  const messages = await client.history(sessionId)
  assert.ok(messages.filter(item => item.role === 'user').every(item => item.createdAt > 0), 'Missing send time')
  assert.deepEqual(messages.filter(item => item.role === 'user').map(item => item.text), turns)
  assert.equal(messages.filter(item => item.role === 'assistant' && item.text.includes('REMOTE_DSH_OK')).length, turns.length)
  console.log('PASS DSH Web and XW Host alternated in one process, both histories contain each input exactly once')

  // Actually write through an independent, unpatched Harness. Testing the
  // shared web endpoint alone would leave the original writer in memory.
  await client.closeSession()
  await client.disconnect()
  await stop(shared.child)
  await stop(restarted.child)
  const native = await startDsh('independent')
  const cases = [[sessionId, turns], [added, [input]]]
  for (const [id, earlier] of cases) {
    await inspectWorkspace(native, workspaceId, id, earlier[0])
    await continueWithContext(native, id, earlier, 'Independent resume ' + id, false)
  }
  await stop(native.child)
  console.log('PASS independent Harness wrote to both original session IDs with their earlier context')

  const returning = await startDsh('shared', serverUrl)
  await connectShared(host)
  for (const [id, earlier] of cases) {
    const expected = [...earlier, 'Independent resume ' + id]
    const next = 'XW after restart ' + id
    await client.openSession(id)
    const inputs = async () => (await client.history(id)).filter(row => row.role === 'user').map(row => row.text)
    assert.deepEqual(await inputs(), expected)
    await continueWithContext(returning, id, expected, next, true)
    await client.closeSession()
    await client.openSession(id)
    assert.deepEqual(await inputs(), [...expected, next])
    await client.closeSession()
  }
  console.log('PASS XW reconnected to the same Host and continued both sessions in order without duplicate inputs')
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
