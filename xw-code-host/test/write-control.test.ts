import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'

test('Codex writer recovery respects the precise turn, authenticated device and native writer', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'codex-handoff-'))
  const db = new DatabaseSync(join(directory, 'thread_history_1.sqlite'))
  t.after(async () => {
    db.close()
    await rm(directory, {recursive: true, force: true})
  })
  const entry = join(directory, 'domain.cjs')
  const vendor = resolve(import.meta.dirname, '../../xw-code-web/app/src/vendor')
  await build({
    entryPoints: [resolve(import.meta.dirname, '../src/codex-domain.mjs')], bundle: true,
    outfile: entry, platform: 'node', format: 'cjs',
    alias: {
      '@dsh-remote/client-core': join(vendor, 'client-core/codex-client.ts'),
      '@dsh-remote/protocol': join(vendor, 'protocol/index.ts'),
    },
  })
  const previousHome = process.env.CODEX_HOME
  process.env.CODEX_HOME = directory
  t.after(() => {
    if (previousHome === undefined) delete process.env.CODEX_HOME
    else process.env.CODEX_HOME = previousHome
  })
  db.exec('CREATE TABLE thread_turns (thread_id,turn_id,status,rollout_ordinal,started_at,completed_at,duration_ms)')
  const {CodexRemoteDomain} = await import(pathToFileURL(entry).href)
  const domain = new CodexRemoteDomain({enabled: true}, {warn() {}})
  let status = 'idle'
  const threadId = 't'
  const thread = () => ({id: threadId, cwd: directory, status: {type: status}, turns: []})
  const calls: string[] = []
  let rejectRelease = false
  domain.appServer = {
    isReady: () => true,
    async call(method: string) {
      calls.push(method)
      if (method === 'turn/start') { status = 'active'; return {turn: {id: 'turn-1'}} }
      if (method === 'thread/unsubscribe') {
        if (rejectRelease) throw new Error('transient failure')
        status = 'notLoaded'
        queueMicrotask(() => domain.handleInbound({kind: 'notification', method: 'thread/closed', params: {threadId}}))
        return {status: 'unsubscribed'}
      }
      if (method === 'turn/interrupt') return {}
      if (method === 'thread/resume') status = 'idle'
      return {thread: thread(), model: 'test'}
    },
  }
  domain.available = true
  domain.readKnownThread = async () => ({thread: thread(), cwd: directory})
  domain.assertResultThreadAllowed = async () => {}
  domain.requireCodexWorkspacePath = async () => directory
  const connect = (connectionId: string, peerDeviceId: string) => domain.createPeer({connectionId, peerDeviceId}, async () => {})
  const phone = connect('connection-1', 'phone')
  const desktop = connect('connection-2', 'desktop')
  const control = (peer: typeof phone, action: string, expectedTurnId?: string) =>
    peer.call({method: 'dsh/threadWriteControl', params: {threadId, action, ...(expectedTurnId && {expectedTurnId})}})
  const metadata = (peer: typeof phone) => peer.call({method: 'thread/read', params: {threadId}})
  await phone.call({method: 'thread/start', params: {cwd: directory}})
  assert.equal((await control(desktop, 'acquire')).status, 'ready')
  assert.equal(calls.includes('thread/unsubscribe'), false)
  await assert.rejects(control(phone, 'release'), {code: 'CODEX_THREAD_UNMATERIALIZED'})
  await phone.call({method: 'turn/start', params: {threadId, input: [{type: 'text', text: 'fixture'}]}})
  await domain.detachPeer('connection-1')
  const reconnected = connect('connection-3', 'phone')
  assert.deepEqual((await metadata(reconnected)).writeControl, {canRelease: true, turnId: 'turn-1'})
  assert.equal((await control(desktop, 'release', 'turn-1')).status, 'busy')
  await assert.rejects(desktop.call({method: 'turn/interrupt', params: {threadId, turnId: 'turn-1'}}), {code: 'CODEX_TURN_OWNED'})
  assert.equal((await control(reconnected, 'release', 'old-turn')).status, 'busy')
  assert.equal(calls.includes('turn/interrupt'), false)
  assert.equal((await control(reconnected, 'release', 'turn-1')).status, 'stopping')
  await domain.handleInbound({kind: 'notification', method: 'turn/completed', params: {threadId, turn: {id: 'turn-1'}}})
  await desktop.call({method: 'thread/resume', params: {threadId}})
  assert.deepEqual((await metadata(desktop)).writeControl, {canRelease: true})
  const beforeStaleRelease = calls.length
  await assert.rejects(control(reconnected, 'release', 'turn-1'), {code: 'CODEX_CONTROL_CHANGED'})
  assert.equal(calls.length, beforeStaleRelease)
  assert.deepEqual((await metadata(desktop)).writeControl, {canRelease: true})
  assert.equal((await control(reconnected, 'release')).status, 'busy')
  rejectRelease = true
  await assert.rejects(control(desktop, 'release'), {code:'CODEX_THREAD_BUSY'})
  rejectRelease = false
  assert.equal((await control(desktop, 'release')).status, 'released')
  // A stale journal row loses to native idle proof for this specific turn.
  db.exec("INSERT INTO thread_turns VALUES ('t','stale','inProgress',1,1,null,null)")
  assert.equal((await metadata(desktop)).observedState, 'active')
  assert.equal((await control(desktop, 'acquire')).status, 'ready')
  assert.equal((await metadata(desktop)).observedState, 'idle')
  db.exec("INSERT INTO thread_turns VALUES ('t','new','inProgress',2,2,null,null)")
  assert.equal((await metadata(desktop)).observedState, 'active')
  domain.readKnownThread = async () => { throw Object.assign(new Error(), {code: 'CODEX_THREAD_NOT_ALLOWED'}) }
  const lastCalls = calls.length
  await assert.rejects(control(desktop, 'acquire'), {code: 'CODEX_THREAD_NOT_ALLOWED'})
  assert.equal(calls.length, lastCalls)
})
