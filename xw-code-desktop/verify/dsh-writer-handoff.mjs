// Windows: set DSH_VERIFY_HARNESS_DIR for a non-default installation, then run
// node verify/dsh-writer-handoff.mjs. Never attach to an existing DSH runtime.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { access, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { createDshModel } from './plugin-chat.mjs'

assert.equal(process.platform, 'win32', 'Requires DeepSeek Harness Desktop for Windows')
const install = process.env.DSH_VERIFY_HARNESS_DIR || path.join(process.env.LOCALAPPDATA, 'Programs', 'DeepSeek Harness')
const executable = path.resolve(install, 'DeepSeek Harness.exe')
const cli = path.resolve(install, 'resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js')
await access(executable)
const root = await mkdtemp(path.join(tmpdir(), 'xw-dsh-writers-'))
const cwd = path.join(root, 'project')
const model = createDshModel()
const children = []
const deadline = AbortSignal.timeout(120_000)
const timeout = ms => AbortSignal.any([deadline, AbortSignal.timeout(ms)])

function environment() {
  // Only pass Windows launch essentials. No inherited provider credentials,
  // proxy configuration, custom loader, or user's DSH profile.
  const env = {}
  for (const key of ['SystemRoot', 'SystemDrive', 'WINDIR', 'ComSpec', 'PATH', 'PATHEXT', 'ProgramFiles']) {
    if (process.env[key]) env[key] = process.env[key]
  }
  return {
    ...env, ELECTRON_RUN_AS_NODE: '1', OTEL_SDK_DISABLED: 'true',
    HOME: root, USERPROFILE: root, TEMP: root, TMP: root,
    APPDATA: path.join(root, 'roaming'), LOCALAPPDATA: path.join(root, 'local'),
    DSH_HOME: path.join(root, 'dsh'), DEEPSEEK_API_KEY: 'isolated-test',
    DEEPSEEK_BASE_URL: 'http://127.0.0.1:' + model.address().port,
  }
}

async function launch(profile) {
  const args = ['--expose-internals', cli, '--profile', profile, '--from-default-profile',
    'web', '--no-open', '--host', '127.0.0.1', '--port', '0']
  const child = spawn(executable, args, { cwd, env: environment(), windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
  children.push(child)
  const boot = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('DSH startup timed out')), 45_000)
    const lines = createInterface({ input: child.stdout })
    lines.on('line', line => {
      const url = line.match(/^dsh web: (http:\/\/127\.0\.0\.1:\d+\/\?token=\S+)/)?.[1]
      if (!url) return
      clearTimeout(timer)
      lines.close()
      child.stdout.resume()
      resolve(url)
    })
    child.once('error', error => { clearTimeout(timer); reject(error) })
    child.once('exit', code => { clearTimeout(timer); reject(new Error(profile + ' exited: ' + code)) })
  })
  const origin = new URL(boot).origin
  const auth = await fetch(boot, { redirect: 'manual', signal: timeout(5000) })
  assert.ok([302, 303].includes(auth.status), 'Expected the DSH login redirect')
  const cookie = auth.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
  assert.ok(cookie, 'Missing test gateway cookie')
  async function rpc(method, request) {
    const rpcId = randomUUID()
    const args = method === 'session/list' ? { _request: {} } : { request }
    const response = await fetch(origin + '/api/' + method, {
      method: 'POST', redirect: 'error', signal: timeout(15_000),
      headers: { 'Content-Type': 'application/json', Origin: origin, Cookie: cookie },
      body: JSON.stringify({ type: 'client-request', method, rpcId, payload: { args } }),
    })
    assert.equal(response.status, 200, method)
    const json = await response.json()
    assert.equal(json.rpcId, rpcId)
    return json.result
  }
  async function call(method, request) {
    const result = await rpc(method, request)
    assert.equal(result.ok, true, method + ': ' + result.error?.code)
    return result.value
  }
  return { rpc, call, stop: () => stop(child) }
}

async function stop(child) {
  if (child.exitCode !== null || child.signalCode || !child.pid) return
  const exited = once(child, 'exit', { signal: AbortSignal.timeout(5000) })
  child.kill()
  await exited
}

function prompt(sessionId, text) {
  return { sessionId, requestId: randomUUID(), mode: 'queue', content: [{ type: 'text', text }] }
}

async function complete(host, request) {
  const { sessionId } = request
  const { cursor } = await host.call('session/state', { sessionId })
  const receipt = await host.call('session/prompt', request)
  assert.equal(receipt.accepted, true)
  const result = await host.call('session/wait', { sessionId, afterSeq: cursor, timeoutMs: 10_000 })
  assert.equal(result.reason, 'idle')
  assert.ok(JSON.stringify(result.output.records).includes('REMOTE_DSH_OK'), 'Missing loopback model reply')
}

async function summary(host, sessionId) {
  const rows = (await host.call('session/list')).items.filter(item => item.sessionId === sessionId)
  assert.equal(rows.length, 1, 'Expected exactly one matching session')
  return rows[0]
}

async function verifyHistory(host, sessionId, expected) {
  const page = await host.call('session/events', { address: { kind: 'session', sessionId }, maxMessages: 30 })
  // DSH also stores its own reminders as user/message. Only user RPCs count.
  const inputs = page.records.filter(row => row.event.type === 'user/message' && row.event.data.source?.kind === 'user')
  assert.deepEqual(inputs.map(row => row.event.data.source.rpcId), expected.map(request => request.requestId))
  for (const [index, request] of expected.entries()) {
    assert.ok(JSON.stringify(inputs[index].event.data.content).includes(request.content[0].text), 'Unexpected user input')
  }
}

async function verify() {
  await mkdir(cwd)
  model.listen(0, '127.0.0.1')
  await once(model, 'listening', { signal: deadline })
  const owner = await launch('writer')
  const { sessionId } = await owner.call('session/create', { cwd })
  const first = prompt(sessionId, 'Original turn')
  await complete(owner, first)
  const other = await launch('observer')
  const followUp = prompt(sessionId, 'Continue the original session')
  const blocked = await other.rpc('session/prompt', followUp)
  assert.equal(blocked.error?.code, 'session/writer-held')
  await verifyHistory(owner, sessionId, [first])
  console.log('PASS completed turn still rejects a second writer before admission')

  const hosts = [other, owner]
  const rows = await Promise.all(hosts.map(host => summary(host, sessionId)))
  assert.deepEqual(rows.map(row => row.running), [false, false])
  assert.deepEqual(rows.map(row => row.agentAvailable), [false, true])
  const writers = hosts.filter((_, index) => rows[index].agentAvailable === true)
  assert.equal(writers.length, 1)
  await complete(writers[0], followUp)
  await verifyHistory(owner, sessionId, [first, followUp])
  console.log('PASS session/list finds the idle writer by sessionId and agentAvailable and it accepts the follow-up')

  const { sessionId: fork } = await other.call('session/fork', { sessionId })
  assert.ok(fork && fork !== sessionId)
  const forkPrompt = prompt(fork, 'Continue in the fork')
  await complete(other, forkPrompt)
  await verifyHistory(other, fork, [first, followUp, forkPrompt])
  await verifyHistory(owner, sessionId, [first, followUp])
  assert.equal((await summary(other, fork)).agentAvailable, true)
  assert.equal((await summary(owner, sessionId)).agentAvailable, true)
  console.log('PASS non-owner continues in a separate fork while the original writer remains active')

  // The observer must match by ID even when its fork now owns a live Agent.
  assert.equal((await summary(other, sessionId)).agentAvailable, false)
  await owner.stop()
  const resumed = prompt(sessionId, 'Resume after the original writer exits')
  await complete(other, resumed)
  await verifyHistory(other, sessionId, [first, followUp, resumed])
  assert.equal((await summary(other, sessionId)).agentAvailable, true)
  console.log('PASS the observer can resume the original ID after the disposable writer exits')
}

try {
  await verify()
} finally {
  model.close()
  model.closeAllConnections()
  await Promise.all(children.map(stop))
  assert.equal(path.dirname(root), path.resolve(tmpdir()))
  assert.ok(path.basename(root).startsWith('xw-dsh-writers-'))
  await rm(root, { recursive: true, force: true, maxRetries: 3 })
}
