import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'

test('a listed Codex thread with unreadable native history uses its authorized local history', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'codex-indexed-history-'))
  const before = process.env.CODEX_HOME
  const db = new DatabaseSync(join(directory, 'thread_history_1.sqlite'))
  const state = new DatabaseSync(join(directory, 'state_5.sqlite'))
  t.after(async () => {
    if (before === undefined) delete process.env.CODEX_HOME
    else process.env.CODEX_HOME = before
    db.close()
    state.close()
    await rm(directory, { recursive: true, force: true })
  })
  process.env.CODEX_HOME = directory
  state.exec(`CREATE TABLE threads (id TEXT PRIMARY KEY, sandbox_policy TEXT, approval_mode TEXT, rollout_path TEXT, updated_at INTEGER);
    INSERT INTO threads VALUES ('stored', '{"type":"workspace-write"}', 'on-request', NULL, 1)`)
  db.exec(`
    CREATE TABLE thread_turns (thread_id,turn_id,rollout_ordinal,status,started_at,completed_at,duration_ms,error_json);
    CREATE TABLE thread_items (thread_id,turn_id,item_id,rollout_ordinal,item_json);
    INSERT INTO thread_turns VALUES ('stored','t',1,'failed',1,2,1000,'{"codexErrorInfo":"usageLimitExceeded","message":"local diagnostic text"}');
    INSERT INTO thread_turns VALUES ('foreign','t',1,'completed',1,2,1000,NULL);
    INSERT INTO thread_items VALUES ('stored','t','reply',3,'{"type":"agentMessage","id":"reply","text":"hello"}');
    INSERT INTO thread_items VALUES ('stored','t','prompt',2,'{"type":"userMessage","id":"prompt","content":[{"type":"text","text":"question"}]}');
    INSERT INTO thread_items VALUES ('foreign','t','private',2,'{"type":"agentMessage","id":"private","text":"another transcript"}')
  `)
  const entry = join(directory, 'domain.cjs')
  const vendor = resolve(import.meta.dirname, '../../xw-code-web/app/src/vendor')
  const {codexUsageLimitPlugin} = await import(pathToFileURL(resolve(import.meta.dirname, '../scripts/codex-usage-limit-plugin.mjs')).href)
  await build({
    entryPoints: [resolve(import.meta.dirname, '../src/codex-domain.mjs')], outfile: entry,
    bundle: true, platform: 'node', format: 'cjs', plugins: [codexUsageLimitPlugin],
    alias: {
      '@dsh-remote/client-core': join(vendor, 'client-core/codex-client.ts'),
      '@dsh-remote/protocol': join(vendor, 'protocol/index.ts'),
    },
  })
  const { CodexRemoteDomain } = await import(pathToFileURL(entry).href)
  const domain = new CodexRemoteDomain({ enabled: true }, { warn() {}, debug() {} })
  let externalStatus: {type:string; activeFlags?:string[]} = {type:'notLoaded'}
  const firstTurn = {id:'open', status:'inProgress', startedAt:10, items:[{id:'comment', type:'agentMessage', text:'partial progress'}]}
  const externalTurns = [firstTurn]
  const metadata = (id: string) => ({ id, cwd: directory, status: id === 'external' ? externalStatus : { type: 'notLoaded' } })
  let available = false
  let revokeOnRead = false
  let revoked = false
  domain.appServer = {
    isReady: () => true,
    async call(method: string, params: {threadId: string, includeTurns?: boolean}) {
      if (method === 'project/list') return { data: [{ id: 'p', name: 'Project', roots: [{path: directory}] }] }
      if (method === 'thread/settings/update') return {}
      if (method === 'thread/list') return { data: [metadata('external')] }
      if (method === 'thread/read' && params.threadId === 'external' && params.includeTurns)
        return {thread:{...metadata('external'), turns:externalTurns.map(turn => ({...turn}))}}
      if (method === 'thread/read' && !params.includeTurns) {
        return { thread: { ...metadata(params.threadId), cwd: revoked || params.threadId === 'foreign' ? tmpdir() : directory } }
      }
      if (method === 'thread/read' && revokeOnRead) revoked = true
      if (available && method === 'thread/turns/list') return { data: [], nextCursor: null }
      throw new Error('cannot read stored turns')
    },
  }
  domain.available = true
  const peer = domain.createPeer({ connectionId: 'phone', peerDeviceId: 'device' }, async () => {})
  const history = (threadId: string) => peer.call({method: 'dsh/sessionHistory', params: {threadId}})
  await t.test('unloaded unfinished history is not permanent live activity', async () => {
    const id = 'external'
    db.prepare('INSERT INTO thread_turns VALUES (?, ?, 1, ?, 10, NULL, NULL, NULL)').run(id, 'open', 'inProgress')
    const read = () => peer.call({method:'thread/read', params:{threadId:id}})
    const fullRead = () => peer.call({method:'thread/read', params:{threadId:id, includeTurns:true}})
    const catalog = () => peer.call({method:'thread/list', params:{}})
    const list = await catalog()
    assert.deepEqual(list.data[0].status, {type:'notLoaded'})
    assert.equal(list.data[0].observedState, 'unknown')
    assert.equal((await fullRead()).observedState, 'unknown')
    const metadata = await read()
    assert.equal(metadata.observedState, 'unknown')
    assert.equal(metadata.writeControl.turnId, undefined)
    const stale = await history(id)
    assert.equal(stale.observedState, 'unknown')
    assert.equal(stale.activeTurnId, undefined)
    assert.match(JSON.stringify(stale.records), /partial progress/)
    assert.ok(stale.records.every((item: any) => item.event.type !== 'turn/end'))

    externalStatus = {type:'active', activeFlags:['waitingOnApproval']}
    assert.equal((await history(id)).observedState, 'waitingApproval')
    externalStatus = {type:'notLoaded'}
    firstTurn.status = 'completed'
    assert.equal((await history(id)).observedState, 'idle')
    firstTurn.status = 'inProgress'
    db.prepare('UPDATE thread_turns SET started_at=? WHERE thread_id=?').run(Date.now(), id)
    const recent = await history(id)
    assert.equal(recent.observedState, 'active')
    assert.equal(recent.activeTurnId, 'open')
    db.prepare("INSERT INTO thread_turns VALUES (?, 'finished', 2, 'completed', 20, 22, 2000, NULL)").run(id)
    externalTurns.push({id:'finished', status:'inProgress', startedAt:20, items:[]})
    const finished = await history(id)
    assert.equal(finished.observedState, 'idle')
    assert.equal(finished.activeTurnId, undefined)
    assert.equal((await read()).observedState, 'idle')
    assert.equal((await fullRead()).thread.turns.at(-1).status, 'completed')
  })
  const thread = await domain.readThreadForHistory('phone', 'stored')
  assert.deepEqual(thread.turns[0].items.map((item: {id: string}) => item.id), ['prompt', 'reply'])
  assert.equal(thread.turns[0].error.codexErrorInfo, 'usageLimitExceeded')
  const page = await history('stored')
  assert.equal(page.permissionPreset, 'workspace-write')
  domain.rememberPermission('stored', { sandbox: 'workspace-write', approvalPolicy: 'on-request' })
  state.exec(`UPDATE threads SET sandbox_policy = '{"type":"read-only"}', updated_at = 2 WHERE id = 'stored'`)
  const settings = await peer.call({method: 'thread/read', params: {threadId: 'stored', includeTurns: false}})
  assert.equal(settings.permissionPreset, 'read-only')
  const selectPermission = (permissionPreset: string) => peer.call({ method: 'thread/resume', params: {threadId: 'stored', permissionPreset} })
  assert.equal((await selectPermission('workspace-write')).permissionPreset, 'workspace-write')
  // An unpersisted draft's compatibility response echoes the desired settings
  // without issuing the successful settings notification.
  domain.changeThreadPermission = async () => ({ thread: metadata('stored'), sandbox: 'danger-full-access', approvalPolicy: 'never' })
  assert.equal((await selectPermission('danger-full-access')).permissionPreset, 'workspace-write')
  assert.match(JSON.stringify(page.records), /question/)
  assert.match(JSON.stringify(page.records), /hello/)
  assert.deepEqual(page.records.at(-1).event.data.reason, {
    kind: 'error', turnId: 't', error: {code: 'usageLimitExceeded', message: 'Codex subscription usage limit reached.'},
  })
  assert.doesNotMatch(JSON.stringify(page), /another transcript|local diagnostic text/)
  const callUpstream = domain.callUpstream.bind(domain)
  domain.callUpstream = (method: string, params: {threadId: string}) => {
    if (method === 'thread/turns/list') throw Object.assign(new Error('Usage limit reached'), {code: 'CODEX_USAGE_LIMIT_EXCEEDED'})
    return callUpstream(method, params)
  }
  assert.deepEqual((await history('stored')).records, page.records)
  await assert.rejects(history('unknown'), {code: 'CODEX_USAGE_LIMIT_EXCEEDED'})
  domain.callUpstream = callUpstream
  await assert.rejects(history('foreign'), {code: 'CODEX_THREAD_NOT_ALLOWED'})
  await assert.rejects(history('unknown'), {code: 'CODEX_UPSTREAM_ERROR'})
  revokeOnRead = true
  await assert.rejects(history('stored'), {code: 'CODEX_THREAD_NOT_ALLOWED'})
  revokeOnRead = revoked = false
  db.exec("UPDATE thread_items SET item_json='invalid' WHERE item_id='reply'")
  await assert.rejects(history('stored'), {code: 'CODEX_UPSTREAM_ERROR'})
  available = true
  assert.deepEqual((await history('stored')).records, [])
})
