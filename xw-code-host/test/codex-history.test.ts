import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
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
    CREATE INDEX turn_page ON thread_turns(thread_id,rollout_ordinal);
    CREATE INDEX idx_thread_items_by_turn_page ON thread_items(thread_id,turn_id,rollout_ordinal);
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
    entryPoints: {domain: resolve(import.meta.dirname, '../src/codex-domain.mjs'), client: join(vendor, 'client-core/codex-client.ts')},
    outdir: directory, outExtension: {'.js': '.cjs'},
    bundle: true, platform: 'node', format: 'cjs', plugins: [codexUsageLimitPlugin],
    alias: {
      '@dsh-remote/client-core': join(vendor, 'client-core/codex-client.ts'),
      '@dsh-remote/protocol': join(vendor, 'protocol/index.ts'),
    },
  })
  const { CodexRemoteDomain } = await import(pathToFileURL(entry).href)
  const { CodexRemoteClient, projectCodexHistoryView } = await import(pathToFileURL(join(directory, 'client.cjs')).href)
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
  const preview = (threadId: string, maxTurns = 2) => peer.call({method:'dsh/threadHistoryTail', params:{threadId, maxTurns}})
  const warm = (threadId: string) => peer.call({method:'dsh/threadHistoryTail', params:{threadId, maxTurns:2, indexedOnly:true}})
  const display = (threadId:string) => peer.call({method:'dsh/threadDisplayHistory', params:{threadId, version:1}})
  const wire = (value:unknown) => JSON.parse(JSON.stringify(value))
  await t.test('versioned display history matches the client projection of the authorized full read', async t => {
    const threadId = 'display'
    const upstream = domain.appServer.call
    const png = 'data:image/png;base64,iVBORw0KGgo='
    const output = 'x'.repeat(3 * 1024 * 1024)
    const items = [
      {type:'userMessage', id:'prompt', content:[{type:'text', text:'你好'}, {type:'image', url:png}]},
      {type:'commandExecution', id:'cmd', command:'echo hello', status:'completed', aggregatedOutput:output},
      {type:'mcpToolCall', id:'tool', result:{content:[{type:'image', url:png}]}},
      {type:'agentMessage', id:'reply', phase:'final_answer', text:'done'},
    ]
    let reads = 0
    t.mock.method(domain.appServer, 'call', async (method:string, params:any) => {
      if (method !== 'thread/read' || !params.includeTurns) return upstream(method, params)
      reads++
      assert.equal(params.threadId, threadId)
      return {permissionPreset:'workspace-write', thread:{...metadata(threadId), model:'demo', turns:[
        {id:'turn', status:'completed', startedAt:100, completedAt:103, durationMs:3000, items},
      ]}}
    })
    const summary = await peer.call({method:'thread/read', params:{threadId, includeTurns:false}})
    assert.equal(summary.displayHistoryVersion, 1)
    assert.equal(reads, 0)
    const raw = await peer.call({method:'thread/read', params:{threadId, includeTurns:true}})
    assert.equal(raw.displayHistoryVersion, undefined)
    assert.equal(raw.thread.turns[0].items[1].aggregatedOutput, output)
    const actual = wire(await display(threadId))
    assert.equal(reads, 2)
    assert.deepEqual(actual, wire(projectCodexHistoryView(wire(raw))))
    assert.equal(actual.permissionPreset, 'workspace-write')
    assert.equal(actual.items[0].text, '你好')
    assert.equal(actual.items[0].images[0].uri, png)
    assert.equal(actual.items[2].images[0].uri, png)
    assert.equal(actual.items[3].text, 'done')
    const bytes = (value:unknown) => Buffer.byteLength(JSON.stringify(value))
    assert.ok(bytes(actual) * 10 < bytes(raw))
    t.diagnostic(`Codex tool history: ${bytes(raw)} B raw, ${bytes(actual)} B display`)
  })
  await t.test('a large idle history skips identical rows only after a fresh authorized read', async t => {
    const threadId = 'display'
    const upstream = domain.appServer.call
    const tools = Array.from({length:6}, (_, i) => ({
      type:'commandExecution', id:'cmd-' + i, status:'completed', command:'echo ' + i,
      aggregatedOutput:'日志\n'.repeat(80000),
    }))
    let reads = 0
    let model = 'first'
    let completedAt = 100
    t.mock.method(domain.appServer, 'call', async (method:string, params:any) => {
      if (method !== 'thread/read' || !params.includeTurns) return upstream(method, params)
      reads++
      return {thread:{...metadata(threadId), model, turns:[{id:'t', status:'completed', completedAt, items:tools}]}}
    })
    const refresh = (ifItemsRevision:string, id = threadId) => peer.call({
      method:'dsh/threadDisplayHistory', params:{threadId:id, version:1, ifItemsRevision},
    })
    const initial = await display(threadId)
    assert.match(initial.itemsRevision, /^[a-f0-9]{64}$/)
    assert.equal(initial.items.length, tools.length)
    model = 'second'
    const same = await refresh(initial.itemsRevision)
    assert.equal(same.itemsUnchanged, true)
    assert.equal(same.session.model, model)
    assert.equal(same.itemsRevision, initial.itemsRevision)
    assert.deepEqual(same.items, [])
    assert.ok(Buffer.byteLength(JSON.stringify(same)) < 4096)
    const first = tools[0]!
    first.aggregatedOutput = '变化' + first.aggregatedOutput.slice(2)
    const changed = await refresh(initial.itemsRevision)
    assert.notEqual(changed.itemsRevision, initial.itemsRevision)
    assert.equal(changed.itemsUnchanged, undefined)
    assert.match(changed.items[0].text, /变化/)
    completedAt++
    const retimed = await refresh(changed.itemsRevision)
    assert.notEqual(retimed.itemsRevision, changed.itemsRevision)
    assert.equal(retimed.items.length, tools.length)
    await assert.rejects(refresh(retimed.itemsRevision, 'foreign'), {code:'CODEX_THREAD_NOT_ALLOWED'})
    await assert.rejects(refresh('invalid'), {code:'INVALID_MESSAGE'})
    assert.equal(reads, 4)
  })
  await t.test('only the authorized reader of an unfinished display transfer reuses its two text turns', async t => {
    const threadId = 'stored'
    const other = domain.createPeer({connectionId:'tablet', peerDeviceId:'another-device'}, async () => {})
    t.after(() => other.closeAll())
    const upstream = domain.appServer.call
    const output = 'x'.repeat(230 * 1024)
    const tools = Array.from({length:10}, (_, n) =>
      ({type:'commandExecution', id:'tool-' + n, command:'private-command', aggregatedOutput:output}))
    const png = 'data:image/png;base64,iVBORw0KGgo='
    const turns = [
      {id:'old', status:'completed', items:[{id:'old-message', type:'agentMessage', text:'old reply'}]},
      {id:'previous', status:'completed', items:[{id:'prior', type:'agentMessage', text:'previous reply'}]},
      {id:'latest', status:'completed', items:[
        {id:'prompt', type:'userMessage', content:[{type:'text', text:'new request'}, {type:'image', url:png}]},
        ...tools,
        {id:'reply', type:'agentMessage', text:'new reply', delivery:'async', questions:[{title:'private-question'}]},
      ]},
    ]
    let checks = 0
    let denyAt = 0
    const reads = {full:0, turns:0, items:0}
    t.mock.method(domain.appServer, 'call', async (method:string, params:any) => {
      if (method === 'thread/read' && params.includeTurns) {
        reads.full++
        assert.equal(params.threadId, threadId)
        return {thread:{...metadata(threadId), turns}}
      }
      if (method === 'thread/read' && ++checks === denyAt) return {thread:{...metadata(threadId), cwd:tmpdir()}}
      if (method === 'thread/turns/list') {
        reads.turns++
        return {data:[{id:'native', status:'completed', itemsView:'summary'}]}
      }
      if (method === 'thread/items/list') {
        reads.items++
        return {data:[{item:{id:'fresh', type:'agentMessage', text:'native ' + params.threadId}}]}
      }
      return upstream(method, params)
    })
    const start = async () => {
      const id = {transferId:randomUUID()}
      const bytes = Buffer.from(JSON.stringify({method:'dsh/threadDisplayHistory', params:{threadId, version:1}}))
      peer.openTransfer({...id, totalChunks:1, totalBytes:bytes.length})
      peer.appendTransfer({...id, index:0, data:bytes.toString('base64')})
      const descriptor = await peer.commitTransfer(id)
      assert.equal(descriptor.kind, 'chunked')
      assert.ok(descriptor.totalBytes > 2 * 1024 * 1024)
      return {id, descriptor}
    }
    const {id, descriptor} = await start()
    const chunks: Buffer[] = []
    const read = (index:number) => chunks.push(Buffer.from(peer.readTransfer({...id, index}).data, 'base64'))
    read(0)
    const cached = await preview(threadId)
    assert.equal(cached.hasMoreTurns, true)
    assert.deepEqual(cached.items.map((item:any) => item.text), ['previous reply', 'new request', 'new reply'])
    assert.ok(cached.items.every((item:any) => item.kind === 'message'))
    assert.ok(Buffer.byteLength(JSON.stringify(cached)) <= 48 * 1024)
    assert.doesNotMatch(JSON.stringify(cached), /old reply|private-command|private-question|data:image|delivery|questions/)
    assert.deepEqual(reads, {full:1, turns:0, items:0})
    denyAt = checks + 2
    await assert.rejects(preview(threadId), {code:'CODEX_THREAD_NOT_ALLOWED'})
    assert.equal(checks, denyAt)
    const indexed = await warm(threadId)
    assert.deepEqual(indexed.items.filter((item:any) => item.kind === 'message').map((item:any) => item.text), ['question', 'hello'])
    assert.deepEqual(reads, {full:1, turns:0, items:0})
    const otherTail = await other.call({method:'dsh/threadHistoryTail', params:{threadId, maxTurns:2}})
    assert.equal(otherTail.items[0].text, 'native stored')
    assert.equal((await preview('other')).items[0].text, 'native other')
    assert.equal((await preview(threadId, 1)).items[0].text, 'native stored')
    assert.deepEqual(reads, {full:1, turns:3, items:3})
    for (let index = 1; index < descriptor.totalChunks - 1; index++) read(index)
    assert.deepEqual(await preview(threadId), cached)
    assert.deepEqual(reads, {full:1, turns:3, items:3})
    read(descriptor.totalChunks - 1)
    const complete = JSON.parse(Buffer.concat(chunks).toString())
    assert.equal(complete.items.filter((item:any) => item.kind === 'tool').length, tools.length)
    assert.equal(complete.items.find((item:any) => item.role === 'user').images[0].uri, png)
    assert.equal(complete.items.at(-1).questions[0].title, 'private-question')
    assert.equal((await preview(threadId)).items[0].text, 'native stored')
    assert.equal(peer.closeTransfer(id).closed, true)
    const interrupted = await start()
    assert.equal((await preview(threadId)).items.at(-1).text, 'new reply')
    assert.equal(peer.closeTransfer(interrupted.id).closed, true)
    assert.equal((await preview(threadId)).items[0].text, 'native stored')
    assert.deepEqual(reads, {full:2, turns:5, items:5})
  })
  await t.test('display history preserves missing, inferred and explicitly cleared permissions on the wire', async t => {
    let preset:string | null | undefined
    let infer = false
    t.mock.method(domain, 'reportedPermission', async () => preset)
    const upstream = domain.appServer.call
    t.mock.method(domain.appServer, 'call', async (method:string, params:any) => {
      const response = await upstream(method, params)
      if (infer && method === 'thread/read' && params.includeTurns) {
        return {...response, permissionPreset:undefined, sandboxPolicy:{type:'readOnly'}, approvalPolicy:'on-request'}
      }
      return response
    })
    for (preset of [undefined, null, 'unrecognized', 'auto-review']) {
      const view = wire(await display('external'))
      assert.equal('permissionPreset' in view, preset !== undefined)
      assert.equal(view.permissionPreset, preset === 'unrecognized' ? null : preset)
    }
    preset = undefined
    infer = true
    assert.equal(wire(await display('external')).permissionPreset, 'read-only')
  })
  await t.test('display history rejects invalid versions, denied workspaces and mismatched native threads', async t => {
    const upstream = domain.appServer.call
    let fullReads = 0
    t.mock.method(domain.appServer, 'call', async (method:string, params:any) => {
      if (method === 'thread/read' && params.includeTurns) {
        fullReads++
        return {thread:{...metadata('foreign'), turns:[]}}
      }
      return upstream(method, params)
    })
    for (const params of [{threadId:'external'}, {threadId:'external', version:2}, {threadId:'external', version:1, extra:true}]) {
      await assert.rejects(peer.call({method:'dsh/threadDisplayHistory', params}), {code:'INVALID_MESSAGE'})
    }
    await assert.rejects(display('foreign'), {code:'CODEX_THREAD_NOT_ALLOWED'})
    assert.equal(fullReads, 0)
    await assert.rejects(display('external'), {code:'CODEX_INVALID_RESPONSE'})
    assert.equal(fullReads, 1)
  })
  await t.test('clipboard reads refresh stale paths and require authorized native images in the temp root', async t => {
    const threadId = 'clipboard'
    const read = (name: string) => peer.call({method:'dsh/sessionAttachment', params:{threadId, attachmentId:'clipboard:' + name}})
    const content: {type:string; path:string}[] = []
    const turns = [{id:'t', status:'completed', items:[{type:'userMessage', id:'u', content}]}]
    let reads = 0
    let denied = false
    const upstream = domain.appServer.call
    t.mock.method(domain.appServer, 'call', async (method: string, params: any) => {
      if (method === 'thread/read' && params.threadId === threadId) {
        return {thread:{...metadata(threadId), ...(denied && {cwd:tmpdir()}), ...(params.includeTurns && {turns})}}
      }
      if (method === 'thread/turns/list' && params.threadId === threadId) {
        reads++
        return {data:turns, nextCursor:null}
      }
      return upstream(method, params)
    })
    const add = async (extension: string, header: string, type = 'localImage', root = tmpdir()) => {
      const name = 'codex-clipboard-' + randomUUID() + '.' + extension
      const path = join(root, name)
      await writeFile(path, Buffer.from(header, 'hex'), {flag:'wx'})
      t.after(() => rm(path, {force:true}))
      content.push({type, path})
      return name
    }
    await peer.call({method:'thread/read', params:{threadId, includeTurns:true}})
    const jpeg = await add('JPEG', 'ffd8ffe0')
    assert.deepEqual(await read(jpeg), {mediaType:'image/jpeg', data:'/9j/4A=='})
    await read(jpeg)
    assert.equal(reads, 1)
    const png = await add('png', '89504e470d0a1a0a')
    const gif = await add('gif', '474946383961')
    const webp = await add('webp', '524946460800000057454250')
    assert.equal((await read(png)).mediaType, 'image/png')
    assert.equal((await read(gif)).mediaType, 'image/gif')
    assert.equal((await read(webp)).mediaType, 'image/webp')
    assert.equal(reads, 2)
    for (const name of [
      await add('jpg', '89504e470d0a1a0a'), await add('png', 'ffd8ff'),
      await add('jpg', 'ffd8ff', 'text'), await add('jpg', 'ffd8ff', 'localImage', directory),
      await add('svg', 'ffd8ff'), 'codex-clipboard-invalid.jpg',
    ]) await assert.rejects(read(name), {code:'CODEX_ATTACHMENT_NOT_FOUND'})
    denied = true
    await assert.rejects(read(jpeg), {code:'CODEX_THREAD_NOT_ALLOWED'})
  })
  await t.test('simultaneous devices share in-flight catalog and preview pages, then fetch fresh data', async t => {
    const readers = Array.from({length: 10}, (_, i) =>
      domain.createPeer({connectionId:'reader-' + i, peerDeviceId:'device-' + i}, async () => {}))
    const upstream = domain.appServer.call
    const reads = {catalog:0, models:0, turns:0, items:0}
    const transactions = t.mock.method(DatabaseSync.prototype, 'exec')
    let title = 'First'
    domain.appServer.call = async (method: string, params: any) => {
      if (method === 'thread/list') {
        reads.catalog++
        return {data:[
          {...metadata('external'), name:title, model:title, reasoningEffort:'ultra', serviceTier:'priority', extra:'private'},
          {...metadata('foreign'), cwd:tmpdir(), model:'other-model'},
        ]}
      }
      if (method === 'model/list') {
        reads.models++
        return {data:[{model:title}], nextCursor:null}
      }
      if (method === 'thread/turns/list') {
        reads.turns++
        return {data:[{id:'recent', status:'completed', itemsView:'summary'}]}
      }
      if (method === 'thread/items/list') {
        reads.items++
        return {data:[{item:{id:'last', type:'agentMessage', text:title}}]}
      }
      return upstream(method, params)
    }
    try {
      const list = {method:'thread/list', params:{limit:100}}
      const models = {method:'model/list', params:{limit:100, includeHidden:false}}
      const tail = {method:'dsh/threadHistoryTail', params:{threadId:'external', maxTurns:2}}
      const pages = await Promise.all(readers.map(reader => reader.call(list)))
      const catalogs = await Promise.all(readers.map(reader => reader.call(models)))
      const previews = await Promise.all(readers.map(reader => reader.call(tail)))
      assert.ok(pages.every(page => page.data.length === 1 && page.data[0].name === title &&
        page.data[0].model === title && page.data[0].reasoningEffort === 'ultra' &&
        page.data[0].serviceTier === 'priority' && !('extra' in page.data[0])))
      assert.ok(catalogs.every(result => result.data[0].model === title))
      assert.ok(previews.every(result => result.items.at(-1)?.text === title))
      const starts = transactions.mock.calls.filter(call => call.arguments[0] === 'BEGIN').length
      t.diagnostic(`10 simultaneous readers: ${JSON.stringify(reads)}, catalog transactions: ${starts}`)
      assert.equal(starts, 1)
      assert.deepEqual(reads, {catalog:1, models:1, turns:1, items:1})
      title = 'Updated'
      assert.equal((await peer.call(list)).data[0].model, title)
      assert.equal((await peer.call(models)).data[0].model, title)
      assert.equal((await peer.call(tail)).items.at(-1).text, title)
      assert.deepEqual(reads, {catalog:2, models:2, turns:2, items:2})
    } finally {
      domain.appServer.call = upstream
      await Promise.all(readers.map(reader => reader.closeAll()))
    }
  })
  await t.test('closing one reader leaves the other connected and failed reads are retried', async () => {
    const detached = domain.createPeer({connectionId:'detached', peerDeviceId:'other'}, async () => {})
    const upstream = domain.appServer.call
    const list = {method:'thread/list', params:{}}
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    let reads = 0
    domain.appServer.call = async (method: string, params: any) => {
      if (method === 'thread/list') {
        reads++
        await gate
        if (reads === 2) throw new Error('temporary failure')
      }
      return upstream(method, params)
    }
    try {
      const closed = assert.rejects(detached.call(list), {code:'CODEX_CONNECTION_CLOSED'})
      const remaining = peer.call(list)
      await detached.closeAll()
      release()
      await closed
      assert.equal((await remaining).data[0].id, 'external')
      assert.equal(reads, 1)
      await assert.rejects(peer.call(list), {code:'CODEX_UPSTREAM_ERROR'})
      assert.equal((await peer.call(list)).data[0].id, 'external')
      assert.equal(reads, 3)
    } finally { release(); domain.appServer.call = upstream }
  })
  await t.test('concurrent archive and active lists derive fallback workspaces from their own pages', async () => {
    const upstream = domain.appServer.call
    let projects = 0
    domain.appServer.call = async (method: string, params: any) => {
      if (method === 'project/list') { projects++; return {data:[]} }
      if (method === 'thread/list') {
        const id = params.archived ? 'archived' : 'active'
        return {data:[{...metadata(id), cwd:join(directory, id)}]}
      }
      return upstream(method, params)
    }
    try {
      const results = await Promise.all([false, true].map(archived => peer.call({method:'thread/list', params:{archived}})))
      assert.deepEqual(results.map(result => result.data[0]?.id), ['active', 'archived'])
      assert.equal(projects, 1)
    } finally { domain.appServer.call = upstream }
  })
  await t.test('ordinary previews fall back to indexed items of authorized recent turns', async t => {
    const transactions = t.mock.method(DatabaseSync.prototype, 'exec')
    const results = await Promise.all(Array.from({length:10}, () => preview('stored')))
    const [data] = results
    assert.equal(transactions.mock.calls.filter(call => call.arguments[0] === 'BEGIN').length, 1)
    for (const result of results) assert.deepEqual(result, data)
    assert.equal(data.hasMoreTurns, false)
    assert.deepEqual(data.items.filter((item: any) => item.kind === 'message').map((item: any) => item.text), ['question', 'hello'])
    assert.doesNotMatch(JSON.stringify(data), /another transcript|local diagnostic text/)
    await assert.rejects(preview('foreign'), {code:'CODEX_THREAD_NOT_ALLOWED'})
    await assert.rejects(preview('unknown'), {code:'CODEX_TAIL_UNAVAILABLE'})
    await assert.rejects(preview('stored', 0), {code:'INVALID_MESSAGE'})
  })
  await t.test('passive previews require a bounded index and recheck access without native history reads', async t => {
    const upstream = domain.appServer.call
    const transactions = t.mock.method(DatabaseSync.prototype, 'exec')
    let revokeAt = 0
    let checks = 0
    const unexpected: string[] = []
    t.mock.method(domain.appServer, 'call', async (method:string, params:any) => {
      if (method === 'thread/read' && !params.includeTurns) {
        if (++checks === revokeAt) return {thread:{...metadata(params.threadId), cwd:tmpdir()}}
      } else if (method !== 'project/list') unexpected.push(method)
      return upstream(method, params)
    })
    await assert.rejects(warm('foreign'), {code:'CODEX_THREAD_NOT_ALLOWED'})
    assert.equal(transactions.mock.calls.length, 0)
    revokeAt = checks + 2
    await assert.rejects(warm('stored'), {code:'CODEX_THREAD_NOT_ALLOWED'})
    assert.equal(checks, revokeAt)
    await assert.rejects(warm('unknown'), {code:'CODEX_TAIL_UNAVAILABLE'})
    const empty = join(directory, 'without-index')
    await mkdir(empty)
    process.env.CODEX_HOME = empty
    try {
      await assert.rejects(warm('stored'), {code:'CODEX_TAIL_UNAVAILABLE'})
    } finally { process.env.CODEX_HOME = directory }
    await assert.rejects(peer.call({method:'dsh/threadHistoryTail', params:{threadId:'stored', maxTurns:2, indexedOnly:'true'}}),
      {code:'INVALID_MESSAGE'})
    db.exec("INSERT INTO thread_turns VALUES ('large','t',1,'completed',1,2,1000,NULL)")
    const insert = db.prepare("INSERT INTO thread_items VALUES ('large','t',?,?,?)")
    insert.run('message', 1, JSON.stringify({id:'message', type:'agentMessage', text:'small'}))
    insert.run('too-big', 2, JSON.stringify({id:'too-big', type:'agentMessage', text:'x'.repeat(1024 * 1024)}))
    const page = await warm('large')
    assert.deepEqual(page.items.map((item:any) => item.text), ['small'])
    assert.deepEqual(unexpected, [])
  })
  await t.test('concurrent passive and foreground reads keep separate sources and share only matching previews', async t => {
    const upstream = domain.appServer.call
    const statements = t.mock.method(DatabaseSync.prototype, 'prepare')
    const reads = {turns:0, items:0, full:0}
    const item = {id:'fresh', type:'agentMessage', text:'native reply'}
    t.mock.method(domain.appServer, 'call', async (method:string, params:any) => {
      if (method === 'thread/turns/list') {
        reads.turns++
        return {data:[{id:'t', status:'completed', itemsView:'summary'}]}
      }
      if (method === 'thread/items/list') {
        reads.items++
        return {data:[{item}]}
      }
      if (method === 'thread/read' && params.includeTurns) {
        reads.full++
        return {thread:{...metadata('stored'), turns:[{id:'t', status:'completed', items:[item]}]}}
      }
      return upstream(method, params)
    })
    const [first, second, native, full] = await Promise.all([
      warm('stored'), warm('stored'), preview('stored'),
      peer.call({method:'thread/read', params:{threadId:'stored', includeTurns:true}}),
    ])
    assert.deepEqual(first, second)
    assert.deepEqual(first.items.filter((row:any) => row.kind === 'message').map((row:any) => row.text), ['question', 'hello'])
    assert.equal(native.items.at(-1).text, 'native reply')
    assert.equal(full.thread.turns[0].items[0].text, 'native reply')
    // The full read has its own transaction for pending desktop questions.
    const indexedReads = statements.mock.calls.filter(call => call.arguments[0].includes("pragma_table_info('thread_items')"))
    assert.equal(indexedReads.length, 1)
    assert.deepEqual(reads, {turns:1, items:1, full:1})
  })
  for (const count of [240, 2400]) await t.test(`a two-turn preview stays bounded across ${count} native turns`, async t => {
    const turns = Array.from({length: count}, (_, n) => ({
      id: 'turn-' + n, status: 'completed', startedAt: 10 + n, completedAt: 11 + n, items: [
        {id: 'u' + n, type: 'userMessage', content: [{type:'text', text:'Question ' + n}]},
        {id: 'a' + n, type: 'agentMessage', text: 'Response ' + n + ' ' + 'x'.repeat(2048)},
      ],
    }))
    let fullReads = 0
    let pages = 0
    const upstream = domain.appServer.call
    domain.appServer.call = (method: string, params: any) => {
      if (method === 'thread/read' && params.includeTurns && params.threadId === 'external') {
        fullReads++
        return {thread:{...metadata('external'), turns}}
      }
      if (method === 'thread/turns/list' && params.threadId === 'external') {
        pages++
        assert.equal(params.limit, 2)
        assert.equal(params.sortDirection, 'desc')
        assert.equal(params.itemsView, 'summary')
        return {data: turns.slice(-2).reverse().map(({items, ...turn}) => ({...turn, itemsView:'summary'})), nextCursor: 'older'}
      }
      if (method === 'thread/items/list' && params.threadId === 'external') {
        assert.equal(params.limit, 32)
        assert.equal(params.sortDirection, 'desc')
        return {data: turns[Number(params.turnId.slice(5))]!.items.map(item => ({item})).reverse(), nextCursor: null}
      }
      return upstream(method, params)
    }
    try {
      const read = () => peer.call({method:'thread/read', params:{threadId:'external', includeTurns:true}})
      const full = await read()
      const last = await preview('external')
      assert.equal(fullReads, 1)
      assert.equal(pages, 1)
      assert.equal(last.hasMoreTurns, true)
      assert.deepEqual(last.items.map((item: any) => item.nativeRef.itemId), [`u${count-2}`,`a${count-2}`,`u${count-1}`,`a${count-1}`])
      const beforeBytes = Buffer.byteLength(JSON.stringify(full))
      const afterBytes = Buffer.byteLength(JSON.stringify(last))
      assert.ok(afterBytes * 10 < beforeBytes)
      t.diagnostic(`${count} turns, two most recent: full JSON ${beforeBytes} B, preview ${afterBytes} B (${(beforeBytes / afterBytes).toFixed(1)}x smaller)`)
      const rpcCalls: string[] = []
      const handlers: Record<string, string> = {
        'codex.app.call': 'call', 'codex.app.transfer.open': 'openTransfer', 'codex.app.transfer.chunk': 'appendTransfer',
        'codex.app.transfer.commit': 'commitTransfer', 'codex.app.transfer.read': 'readTransfer', 'codex.app.transfer.close': 'closeTransfer',
      }
      // Exercise the production transfer/chunk/JSON and projection paths on
      // loopback, with no artificial RTT or throughput limit.
      const client = new CodexRemoteClient({async rpc(method: string, params: unknown) {
        rpcCalls.push(method)
        const result = await peer[handlers[method]!](JSON.parse(JSON.stringify(params)))
        return JSON.parse(JSON.stringify(result))
      }})
      const samples = [[], []] as [number[], number[]]
      let fullCalls = 0
      for (let i = 0; i < 8; i++) {
        for (const mode of (i % 2 ? [1, 0] : [0, 1]) as (0|1)[]) {
          rpcCalls.length = 0
          const start = performance.now()
          const data = mode === 0 ? await client.history('external') : await client.historyTail('external', 2)
          if (i > 0) samples[mode].push(performance.now() - start)
          assert.equal(data.items.at(-1)?.nativeRef.itemId, `a${count - 1}`)
          if (mode === 0) fullCalls = rpcCalls.length
          else assert.deepEqual(rpcCalls, ['codex.app.call'])
        }
      }
      const [fullMs, tailMs] = samples.map(values => values.sort((a,b) => a-b)[3]!)
      t.diagnostic(`Same-process RPC median (7 samples, ${count} turns): ${fullMs!.toFixed(2)} ms across ${fullCalls} RPCs → ${tailMs!.toFixed(2)} ms across 1 RPC`)
    } finally { domain.appServer.call = upstream }
  })
  await t.test('a busy turn only previews recent text and rechecks access before delivery', async () => {
    const upstream = domain.appServer.call
    const turns = [{id:'busy', status:'inProgress', itemsView:'summary'}]
    let revoke = false
    let itemPages = 0
    domain.appServer.call = (method: string, params: any) => {
      if (method === 'thread/turns/list') return {data:turns}
      if (method === 'thread/items/list') {
        itemPages++
        assert.equal(params.cursor, undefined)
        if (revoke) revoked = true
        const data = Array.from({length:30}, (_, n) => ({item:{id:'reply-'+n, type:'agentMessage', text:'word '.repeat(1600)}}))
        return {data:[
          {item:{id:'latest', type:'userMessage', content:[{type:'text',text:'new message'},{type:'image',url:'data:image/png;base64,private-image'}]}},
          {item:{id:'tool', type:'commandExecution', command:'private-command', aggregatedOutput:'x'.repeat(1024 * 1024)}},
          ...data,
        ], nextCursor:'older-items'}
      }
      return upstream(method, params)
    }
    try {
      const latest = await preview('external')
      assert.equal(itemPages, 1)
      assert.equal(latest.items.at(-1).text, 'new message')
      assert.ok(Buffer.byteLength(JSON.stringify(latest)) <= 48 * 1024)
      assert.doesNotMatch(JSON.stringify(latest), /private-command|private-image/)
      revoke = true
      await assert.rejects(preview('external'), {code:'CODEX_THREAD_NOT_ALLOWED'})
    } finally {
      revoked = false
      domain.appServer.call = upstream
    }
  })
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

  await t.test('desktop async questions supplement authorized native turns and only the requested history page', async () => {
    available = false
    db.exec(`ALTER TABLE thread_items ADD COLUMN item_type TEXT;
      ALTER TABLE thread_items ADD COLUMN updated_at_ordinal INTEGER;
      CREATE INDEX idx_thread_items_updated_page ON thread_items(thread_id,updated_at_ordinal)`)
    const insert = db.prepare('INSERT INTO thread_items VALUES(?,?,?,?,?,?,?)')
    const item = (id: string) => ({ type: 'agentMessage', id, text: id })
    const choices = [{ title: '选择环境', options: ['本地', '测试'] }]
    const free = [{ title: '补充信息', options: null }]
    function save(thread: string, turn: string, order: number, id: string, questions?: typeof choices | typeof free) {
      const entry = questions ? { ...item(id), phase: 'final_answer', delivery: 'async', questions, unrelated: 'private-extra' } : item(id)
      insert.run(thread, turn, id, order, JSON.stringify(entry), entry.type, order)
    }
    const selected = 'question-turn'
    externalTurns.splice(0, externalTurns.length, { id: selected, status: 'completed', startedAt: 15,
      items: ['first', 'call_stripped', 'last'].map(item) })
    save('external', selected, 1, 'first')
    save('external', selected, 2, 'call_stripped', choices)
    save('external', selected, 3, 'call_missing', free)
    save('external', selected, 4, 'call_second', choices)
    save('external', selected, 5, 'last')
    save('external', 'unrequested-turn', 6, 'call_wrong_turn', choices)
    save('foreign', selected, 7, 'call_stripped', [{title:'foreign-only', options:null}])
    const full = await peer.call({ method: 'thread/read', params: { threadId: 'external', includeTurns: true } })
    const restored = full.thread.turns[0].items
    assert.deepEqual(restored.map((entry: any) => entry.id), ['first', 'call_stripped', 'call_missing', 'call_second', 'last'])
    assert.deepEqual(restored[1].questions, choices)
    assert.equal(restored[1].phase, 'final_answer')
    assert.deepEqual(restored[2].questions, free)
    assert.doesNotMatch(JSON.stringify(restored), /call_wrong_turn|foreign-only|private-extra|requestId/)
    const visible = wire(await display('external'))
    assert.deepEqual(visible.items[1].questions, choices)
    assert.deepEqual(visible.items[2].questions, free)
    assert.doesNotMatch(JSON.stringify(visible), /call_wrong_turn|foreign-only|private-extra|requestId/)
    const latest = await peer.call({ method: 'dsh/sessionHistory', params: { threadId: 'external', maxMessages: 1 } })
    assert.equal(latest.questionItems, undefined)
    const previous = await peer.call({ method: 'dsh/sessionHistory', params: {
      threadId: 'external', beforeSeq: latest.records[0].event.seq, maxMessages: 2,
    } })
    assert.deepEqual(previous.questionItems, { call_missing: free, call_second: choices })
    assert.doesNotMatch(JSON.stringify(previous), /call_wrong_turn|foreign-only|private-extra|call_stripped/)
    const legacyQuestion = { ...item('old-item'), questions: [{ id: 'recorded-question', title: '旧版问题' }] }
    externalTurns[0]!.items.push(legacyQuestion)
    const legacy = await history('external')
    assert.deepEqual(legacy.questionItems['old-item'], [{ questionItemId: 'recorded-question', title: '旧版问题', options: null }])
    const summary = () => peer.call({ method: 'thread/read', params: { threadId: 'external', includeTurns: false } })
    const first = await summary()
    assert.deepEqual(first.thread.turns, [])
    assert.equal(first.desktopHistoryRevision, '6')
    const catalogRevision = async () => (await peer.call({method:'thread/list', params:{}})).data[0].historyRevision
    assert.equal(await catalogRevision(), '6')
    save('foreign', selected, 9, 'another-private-question', free)
    assert.equal((await summary()).desktopHistoryRevision, first.desktopHistoryRevision)
    save('external', selected, 10, 'late-question', free)
    const changed = await summary()
    assert.equal(changed.desktopHistoryRevision, '10')
    assert.equal(await catalogRevision(), '10')
    assert.equal(changed.questionItems, undefined)
    assert.deepEqual((await history('external')).questionItems['late-question'], free)
    await assert.rejects(history('foreign'), { code: 'CODEX_THREAD_NOT_ALLOWED' })
  })
  await t.test('unloaded permission follows the latest indexed native turn and respects a newer explicit sandbox', async () => {
    const threadId = '11111111-1111-4111-8111-111111111111'
    const path = join(directory, 'sessions', 'rollout-test-' + threadId + '.jsonl')
    await mkdir(join(directory, 'sessions'), {recursive:true})
    const context = (turn_id: string, approvals_reviewer: string) => JSON.stringify({type:'turn_context', payload:{
      turn_id, approvals_reviewer, approval_policy:'on-request', sandbox_policy:{type:'workspace-write'},
    }}) + '\n'
    const earlier = context('old', 'user')
    await writeFile(path, earlier + context('old', 'user') + context('latest', 'auto_review'))
    state.prepare('INSERT INTO threads VALUES (?, ?, ?, ?, 1)').run(threadId, '{"type":"managed"}', 'on-request', path)
    db.exec('ALTER TABLE thread_turns ADD COLUMN rollout_byte_offset INTEGER')
    db.prepare('INSERT INTO thread_turns(thread_id,turn_id,rollout_ordinal,rollout_byte_offset) VALUES(?,?,?,?)')
      .run(threadId, 'latest', 2, Buffer.byteLength(earlier))
    const read = () => domain.reportedPermission(threadId, {status:{type:'notLoaded'}})
    assert.equal(await read(), 'auto-review')
    state.prepare('UPDATE threads SET sandbox_policy=? WHERE id=?').run('{"type":"read-only"}', threadId)
    assert.equal(await read(), 'read-only')
    domain.rememberPermission(threadId, {sandbox:{type:'workspaceWrite'}, approvalPolicy:'on-request', approvalsReviewer:'user'})
    assert.equal(await domain.reportedPermission(threadId, {status:{type:'idle'}}), 'workspace-write')
  })
})
