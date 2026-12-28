import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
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
  await t.test('authenticated goal commands and automatic review use the native thread and respect its writer', async () => {
    const domain = new CodexRemoteDomain({enabled:true}, {warn() {}})
    const threadId = 'goal-thread'
    const thread = {id:threadId, cwd:directory, status:{type:'idle'}}
    let goal: {threadId:string; objective:string; status:string} | null = null
    let supportsReviewer = true
    const writes: string[] = []
    domain.available = true
    domain.readKnownThread = async (id: string) => {
      if (id !== threadId) throw Object.assign(new Error('denied'), {code:'CODEX_THREAD_NOT_ALLOWED'})
      return {thread, cwd:directory}
    }
    domain.appServer = {
      isReady: () => true,
      async call(method: string, params: Record<string, string>) {
        assert.equal(params.threadId, threadId)
        switch (method) {
          case 'thread/resume': return {thread}
          case 'thread/goal/get': return {goal}
          case 'thread/goal/set':
            assert.equal(params.origin, 'user')
            writes.push(method)
            goal = {threadId, objective:params.objective!, status:'active'}
            return {goal}
          case 'thread/settings/update':
            if (params.model) {
              assert.deepEqual(params, {threadId, model:'chosen', effort:'high', serviceTier:'fast'})
              writes.push(method)
              return {}
            }
            assert.deepEqual(params, {threadId, approvalPolicy:'on-request', approvalsReviewer:'auto_review', permissions:':workspace'})
            await domain.handleInbound({kind:'notification', method:'thread/settings/updated', params:{
              threadId, threadSettings:{approvalPolicy:'on-request', approvalsReviewer:supportsReviewer ? 'auto_review' : 'user', sandboxPolicy:{type:'workspaceWrite'}},
            }})
            return {}
          default: throw new Error(method)
        }
      },
    }
    const phone = domain.createPeer({connectionId:'phone-goal', peerDeviceId:'phone'}, async () => {})
    const other = domain.createPeer({connectionId:'other-goal', peerDeviceId:'other'}, async () => {})
    const get = {method:'thread/goal/get', params:{threadId}}
    const set = {method:'thread/goal/set', params:{threadId, objective:'Verify the release'}}
    const review = {method:'thread/resume', params:{threadId, permissionPreset:'auto-review'}}
    assert.deepEqual(await phone.call(get), {goal:null})
    await assert.rejects(phone.call({...get, params:{threadId:'private'}}), {code:'CODEX_THREAD_NOT_ALLOWED'})
    await assert.rejects(phone.call({...set, params:{...set.params, origin:'automatic'}}), {code:'INVALID_MESSAGE'})
    assert.deepEqual(await phone.call(review), {permissionPreset:'auto-review'})
    assert.equal(await domain.reportedPermission(threadId, thread), 'auto-review')
    supportsReviewer = false
    await assert.rejects(phone.call(review), {code:'CODEX_PERMISSION_UNCONFIRMED'})
    const result = await phone.call({...set, params:{...set.params, model:'chosen', effort:'high', serviceTier:'fast'}})
    assert.equal(result.goal.objective, set.params.objective)
    assert.deepEqual(await other.call(get), result)
    await assert.rejects(other.call(set), {code:'CODEX_THREAD_BUSY'})
    await assert.rejects(other.call(review), {code:'CODEX_THREAD_BUSY'})
    await domain.handleInbound({kind:'notification', method:'turn/started', params:{threadId, turn:{id:'goal-turn'}}})
    assert.equal(domain.turnOwners.get(threadId)?.connectionId, 'phone-goal')
    await domain.handleInbound({kind:'notification', method:'turn/completed', params:{threadId, turn:{id:'goal-turn', status:'completed'}}})
    assert.equal(await domain.releaseNativeWriter(threadId), false)
    await domain.handleInbound({kind:'notification', method:'turn/started', params:{threadId, turn:{id:'goal-continuation'}}})
    assert.equal(domain.turnOwners.get(threadId)?.connectionId, 'phone-goal')
    assert.equal(domain.turnOwners.get(threadId)?.turnId, 'goal-continuation')
    assert.deepEqual(writes, ['thread/settings/update', 'thread/goal/set'])
  })
  async function startGoal(threadId: string) {
    const domain = new CodexRemoteDomain({enabled:true}, {warn() {}})
    const thread = {id:threadId, cwd:directory, status:{type:'idle'}}
    const responses: unknown[] = []
    domain.available = true
    domain.readKnownThread = async () => ({thread, cwd:directory})
    domain.appServer = {
      isReady: () => true,
      async respond(id: number, response: unknown) { responses.push([id, response]) },
      async call(method: string, params: Record<string, string>) {
        if (method === 'thread/resume') return {thread}
        if (method === 'thread/goal/set') return {goal:params}
        throw new Error(method)
      },
    }
    const requests: {connectionId:string; requestHandle:string}[] = []
    const connect = (connectionId:string, peerDeviceId:string) =>
      domain.createPeer({connectionId, peerDeviceId}, async (_event:string, data:any) => {
        if (data.frame?.params.requestHandle) requests.push({connectionId, requestHandle:data.frame.params.requestHandle})
      })
    const phone = connect('mobile', 'phone')
    await phone.call({method:'thread/goal/set', params:{threadId, objective:'Stay connected'}})
    return {domain, threadId, phone, connect, requests, responses}
  }
  await t.test('a goal follows an idle takeover before Codex starts its first turn', async () => {
    const {domain, threadId, phone, connect} = await startGoal('idle-goal')
    const desktop = connect('window', 'desk')
    const control = {method:'dsh/threadWriteControl', params:{threadId, action:'takeover'}}
    assert.equal((await desktop.call(control)).status, 'ready')
    await domain.handleInbound({kind:'notification', method:'turn/started', params:{threadId, turn:{id:'first'}}})
    assert.deepEqual(domain.turnOwners.get(threadId), {connectionId:'window', peerDeviceId:'desk', turnId:'first'})
    await assert.rejects(phone.call(control), {code:'CODEX_CONTROL_CHANGED'})
    await phone.call({...control, params:{...control.params, expectedTurnId:'first'}})
    await domain.handleInbound({kind:'notification', method:'turn/completed', params:{threadId, turn:{id:'first',status:'completed'}}})
    await domain.handleInbound({kind:'notification', method:'turn/started', params:{threadId, turn:{id:'second'}}})
    assert.deepEqual(domain.turnOwners.get(threadId), {connectionId:'mobile', peerDeviceId:'phone', turnId:'second'})
  })
  await t.test('a reconnected goal owner receives approvals on subsequent turns', async () => {
    const {domain, threadId, connect, requests, responses} = await startGoal('reconnected-goal')
    const request = (id:number, turnId:string) => domain.handleInbound({kind:'request', id,
      method:'item/commandExecution/requestApproval', params:{threadId, turnId, command:'review'}})
    await domain.handleInbound({kind:'notification', method:'turn/started', params:{threadId, turn:{id:'turn-1'}}})
    await domain.detachPeer('mobile')
    const observer = connect('observer', 'other')
    await observer.openStream({threadId, streamId:'reading'})
    await request(31, 'turn-1')
    const replacement = connect('new', 'phone')
    await replacement.openStream({threadId, streamId:'writing'})
    await request(32, 'old-turn')
    await connect('extra', 'phone').openStream({threadId, streamId:'duplicate'})
    await request(33, 'turn-1')
    await domain.detachPeer('extra')
    assert.equal(requests.length, 0)
    assert.deepEqual(responses.splice(0), [31,32,33].map(id => [id, {decision:'decline'}]))
    for (const id of [1, 2]) {
      const turnId = 'turn-' + id
      if (id === 2) await domain.handleInbound({kind:'notification', method:'turn/started', params:{threadId, turn:{id:turnId}}})
      await request(id, turnId)
      assert.equal(requests.length, id)
      assert.equal(requests.at(-1)?.connectionId, 'new')
      assert.equal(responses.length, id - 1)
      const answer = {requestHandle:requests.at(-1)!.requestHandle, decision:'decline'}
      await assert.rejects(observer.respond(answer), {code:'CODEX_APPROVAL_NOT_FOUND'})
      await replacement.respond(answer)
      assert.deepEqual(responses.at(-1), [id, {decision:'decline'}])
      await domain.handleInbound({kind:'notification', method:'turn/completed', params:{threadId, turn:{id:turnId,status:'completed'}}})
    }
  })
  await t.test('a successful Codex turn can notify without a phone stream, subject to Host workspace access', async () => {
    const instance = new CodexRemoteDomain({ enabled: true }, { warn() {} })
    const results: unknown[][] = []
    const pending: Promise<void>[] = []
    instance.readKnownThread = async (id: string) => {
      if (id === 'private') throw new Error('not in workspace')
      return { thread: { id, source: id === 'child' ? { subAgent: {} } : 'cli' } }
    }
    instance.reportTask = (backend: string, id: string, kind: string, occurrence: string, eligible: () => Promise<boolean>) => {
      pending.push(eligible().then(allowed => { if (allowed) results.push([backend, id, kind, occurrence]) }).catch(() => {}))
    }
    for (const [threadId, status] of [['ok', 'completed'], ['failed', 'failed'], ['cancel', 'interrupted'], ['private', 'completed'], ['child', 'completed']]) {
      await instance.handleInbound({ kind: 'notification', method: 'turn/completed', params: { threadId, turn: { id: 't', status } } })
    }
    await Promise.all(pending)
    assert.deepEqual(results, [['codex', 'ok', 'completed', 't']])
  })
  await t.test('archive waits for concurrent starts and declines live native turns without interrupting them', async () => {
    const instance = new CodexRemoteDomain({enabled:true}, {warn() {}})
    const writes: string[] = []
    let signalStart!: () => void
    let allowStart!: () => void
    const starting = new Promise<void>(resolve => { signalStart = resolve })
    const proceed = new Promise<void>(resolve => { allowStart = resolve })
    let status = 'idle'
    let flags: string[] = []
    instance.available = true
    instance.readKnownThread = async (id: string) => {
      if (id === 'private') throw Object.assign(new Error('denied'), {code:'CODEX_THREAD_NOT_ALLOWED'})
      return {thread:{id, cwd:directory, status:{type:status, activeFlags:flags}}, cwd:directory}
    }
    instance.appServer = {
      isReady: () => true,
      async call(method: string, params: {threadId:string; serviceTier?: string | null}) {
        writes.push(method + ':' + params.threadId)
        if (method === 'turn/start') {
          assert.equal(params.serviceTier, null)
          signalStart()
          await proceed
          return {turn:{id:'pending'}}
        }
        assert.equal(method, 'thread/archive')
        return {}
      },
    }
    const peer = instance.createPeer({connectionId:'archive', peerDeviceId:'desktop'}, async () => {})
    const archive = (threadId: string) => peer.call({method:'thread/archive', params:{threadId}})
    const busy = {code:'CODEX_ARCHIVE_ACTIVE_TURN'}
    await assert.rejects(archive('private'), {code:'CODEX_THREAD_NOT_ALLOWED'})
    status = 'active'
    for (flags of [[], ['waitingOnApproval'], ['waitingOnUserInput']]) await assert.rejects(archive('native'), busy)
    status = 'notLoaded'
    db.exec("INSERT INTO thread_turns VALUES ('indexed','last','inProgress',1,10,NULL,NULL)")
    await assert.rejects(archive('indexed'), busy)
    await archive('unloaded-old')
    status = 'idle'
    await archive('idle')
    const start = {method:'turn/start', params:{threadId:'race', input:[{type:'text', text:'test'}], serviceTier:null}}
    await assert.rejects(peer.call({...start, params:{...start.params, serviceTier:{}}}), {code:'INVALID_MESSAGE'})
    await assert.rejects(peer.call({...start, params:{...start.params, unknown:true}}), {code:'INVALID_MESSAGE'})
    const turn = peer.call(start)
    await starting
    const concurrent = archive('race')
    allowStart()
    await turn
    await assert.rejects(concurrent, busy)
    assert.deepEqual(writes, ['thread/archive:unloaded-old','thread/archive:idle','turn/start:race'])
  })
  await t.test('restore of a cwd-only archive requires its ID in the authorized archived catalog', async () => {
    const instance = new CodexRemoteDomain({enabled:true}, {warn() {}})
    const writes: string[] = []
    let registered = false
    let restored = false
    instance.available = true
    instance.readKnownThread = async () => { throw Object.assign(new Error('unavailable'), {code:'CODEX_THREAD_NOT_ALLOWED'}) }
    instance.readWorkspaceAuthority = async (listed?: unknown[]) => ({
      projectIds: new Set(registered ? ['other-project'] : []), roots:listed || restored ? [directory] : [],
    })
    instance.appServer = {
      isReady: () => true,
      async call(method: string, params: {threadId:string; archived?: boolean}) {
        if (method === 'thread/list') {
          assert.equal(params.archived, true)
          return {data:[{id:'visible', cwd:directory}, {id:'filtered',cwd:tmpdir()}]}
        }
        assert.equal(method, 'thread/unarchive')
        writes.push(params.threadId)
        restored = true
        return {thread:{id:params.threadId, cwd:directory}}
      },
    }
    const peer = instance.createPeer({connectionId:'restore', peerDeviceId:'desktop'}, async () => {})
    const restore = (threadId: string) => peer.call({method:'thread/unarchive',params:{threadId}})
    const denied = {code:'CODEX_THREAD_NOT_ALLOWED'}
    await assert.rejects(restore('missing'), denied)
    await assert.rejects(restore('filtered'), denied)
    registered = true
    await assert.rejects(restore('visible'), denied)
    registered = false
    assert.equal((await restore('visible')).thread.id, 'visible')
    assert.deepEqual(writes, ['visible'])
  })

  for (const method of ['thread/closed', 'thread/status/changed', 'turn/completed']) {
    await t.test(`${method} alone retires the writer, pending questions and approvals before the next send`, async () => {
      const threadId = 'retired-' + method
      const instance = new CodexRemoteDomain({enabled:true, dataDir:directory}, {warn() {}})
      let status = 'idle'
      let starts = 0
      const thread = () => ({id:threadId, cwd:directory, status:{type:status}})
      const calls: string[] = []
      instance.available = true
      instance.readKnownThread = async () => ({thread:thread(), cwd:directory})
      instance.appServer = {
        isReady: () => true,
        async respond() {},
        async call(method: string) {
          calls.push(method)
          if (method === 'thread/resume') { status = 'idle'; return {thread:thread(), model:'test'} }
          if (method === 'turn/start') { status = 'active'; return {turn:{id:'turn-' + ++starts}} }
          if (method === 'thread/unsubscribe') return {status:'notLoaded'}
          throw Error('unexpected ' + method)
        },
      }
      const frames: any[] = []
      const peer = instance.createPeer({connectionId:'here',peerDeviceId:'phone'}, async (_event: string, data: any) => {
        if (data.frame) frames.push(data.frame)
      })
      const send = () => peer.call({method:'dsh/submitInput', params:{threadId, clientUserMessageId:randomUUID(),
        input:[{type:'text',text:'test'}]}})
      await peer.openStream({streamId:'observed',threadId})
      assert.equal((await send()).turnId,'turn-1')
      await instance.handleInbound({kind:'request', id:71, method:'item/tool/requestUserInput', params:{
        threadId, turnId:'turn-1', itemId:'ask', questions:[{id:'option',header:'Title',question:'Choice?'}],
      }})
      await instance.handleInbound({kind:'request', id:72, method:'item/commandExecution/requestApproval',
        params:{threadId, turnId:'turn-1', command:'review'}})
      const latest = (event: string) => [...frames].reverse().find(f => f.method === event)?.params
      const request = () => latest('dsh/question/changed').request
      assert.equal(request().canAnswer, true)
      assert.equal(instance.approvals.size, 1)
      await instance.handleInbound({kind:'notification', method:'turn/completed', params:{threadId, turn:{id:'older'}}})
      assert.equal(request().canAnswer, true)
      assert.equal(instance.approvals.size, 1)
      status = 'notLoaded'
      const params = method === 'turn/completed' ? {threadId,turn:{id:'turn-1'}}
        : method === 'thread/status/changed' ? {threadId,status:{type:status}} : {threadId}
      await instance.handleInbound({kind:'notification',method,params})
      const read = await peer.call({method:'thread/read',params:{threadId}})
      assert.deepEqual(read.writeControl, {canRelease:false})
      if (method !== 'turn/completed') {
        assert.ok(frames.some(f => f.method === 'thread/status/changed' && f.params.status.type === 'notLoaded'))
      }
      assert.deepEqual(latest('dsh/writeControl/changed').writeControl, read.writeControl)
      assert.equal(request(), null)
      assert.equal(instance.approvals.size, 0)
      assert.equal(instance.turnOwners.has(threadId), false)
      assert.equal((await send()).turnId,'turn-2')
      assert.deepEqual(calls, ['thread/resume','turn/start',...(method === 'turn/completed' ? ['thread/unsubscribe'] : []),
        'thread/resume','turn/start'])
    })
  }

  await t.test('a completion racing turn/start retires only the matching turn, even after a disconnect', async () => {
    const instance = new CodexRemoteDomain({enabled:true}, {warn() {}})
    const threadId = 'quick-turn'
    const peer = (id: string) => instance.createPeer({connectionId:id,peerDeviceId:id}, async () => {})
    const start = {method:'turn/start', params:{threadId,input:[{type:'text',text:'test'}]}}
    const complete = (id: string) => instance.handleInbound({kind:'notification',method:'turn/completed',params:{threadId,turn:{id}}})
    let attempt = 0
    instance.available = true
    instance.readKnownThread = async () => ({thread:{id:threadId, cwd:directory, status:{type:'idle'}}, cwd:directory})
    instance.appServer = {
      isReady: () => true,
      async call(method: string) {
        if (method === 'thread/unsubscribe') return {status:'notLoaded'}
        assert.equal(method,'turn/start')
        const id = 'quick-' + ++attempt
        if (attempt === 1) await instance.detachPeer('first')
        if (attempt < 3) await complete(id)
        // A late completion for another turn cannot overwrite a match or drop
        // the current connection's authority before the start reply arrives.
        await complete('late')
        return {turn:{id}}
      },
    }
    await assert.rejects(peer('first').call(start), {code:'CODEX_CONNECTION_CLOSED'})
    const next = peer('next')
    assert.equal((await next.call(start)).turn.id, 'quick-2')
    assert.equal(instance.turnOwners.has(threadId), false)
    assert.equal((await next.call(start)).turn.id, 'quick-3')
    assert.equal(instance.turnOwners.get(threadId)?.turnId, 'quick-3')
    await complete('quick-3')
  })

  await t.test('concurrent sends start then steer, recover their receipts and respect approvals', async () => {
    const threadId = 'auto-thread'
    let state = 'idle'
    let waiting = false
    let failSteer = false
    let allowed = true
    const writes: string[] = []
    const instance = new CodexRemoteDomain({enabled:true, dataDir:directory}, {warn() {}})
    const thread = () => ({id:threadId, cwd:directory, status:{type:state, activeFlags:waiting ? ['waitingOnApproval'] : []}})
    instance.available = true
    instance.readKnownThread = async () => {
      if (!allowed) throw Object.assign(new Error('denied'), {code:'CODEX_THREAD_NOT_ALLOWED'})
      return {thread:thread(), cwd:directory}
    }
    instance.appServer = {
      isReady: () => true,
      async call(method: string, params: {expectedTurnId?: string; serviceTier?: string; model?: string; effort?: string}) {
        if (method === 'thread/resume') return {thread:thread(), model:'test'}
        if (method === 'config/read') return {config:{desktop:{}}}
        writes.push(method)
        if (method === 'turn/start') {
          assert.equal(params.serviceTier, 'priority')
          assert.equal(params.model, 'test-model')
          assert.equal(params.effort, 'high')
          state = 'active'
          return {turn:{id:'live'}}
        }
        assert.equal(method, 'turn/steer')
        assert.equal(Object.hasOwn(params, 'serviceTier'), false)
        assert.equal(params.expectedTurnId, 'live')
        if (failSteer) throw new Error('response lost')
        return {turnId:'live'}
      },
    }
    const phone = instance.createPeer({connectionId:'phone',peerDeviceId:'phone'}, async () => {})
    const desktop = instance.createPeer({connectionId:'desktop',peerDeviceId:'desktop'}, async () => {})
    const input = (text: string) => ({method:'dsh/submitInput', params:{threadId, clientUserMessageId:randomUUID(), input:[{type:'text',text}]}})
    const firstInput = input('first')
    const a = {...firstInput, params:{...firstInput.params, model:'test-model', effort:'high', serviceTier:'priority'}}
    const b = input('second')
    const [first, second, retry] = await Promise.all([desktop.call(a), phone.call(b), desktop.call(a)])
    assert.deepEqual([first.status, second.status], ['started','steered'])
    assert.deepEqual(first, retry)
    assert.equal(first.turnId, second.turnId)
    const control = (peer: typeof phone) => peer.call({method:'thread/read', params:{threadId}})
    await instance.handleInbound({kind:'notification', method:'thread/settings/updated', params:{threadId, threadSettings:{serviceTier:'priority'}}})
    assert.equal((await control(phone)).thread.serviceTier, 'priority')
    assert.equal((await control(phone)).writeControl.canSteer, true)
    assert.equal((await control(desktop)).writeControl.canTakeOver, true)
    waiting = true
    await assert.rejects(desktop.call(input('wait')), {code:'CODEX_INPUT_WAITING'})
    assert.equal((await control(phone)).writeControl.canSteer, true)
    waiting = false
    allowed = false
    await assert.rejects(desktop.call(a), {code:'CODEX_THREAD_NOT_ALLOWED'})
    allowed = true
    failSteer = true
    const lost = input('do once')
    await assert.rejects(phone.call(lost), {code:'CODEX_SUBMIT_UNCONFIRMED'})
    await assert.rejects(phone.call(lost), {code:'CODEX_SUBMIT_UNCONFIRMED'})
    await assert.rejects(phone.call({...lost,params:{...lost.params,input:b.params.input}}), {code:'REQUEST_CONFLICT'})
    assert.deepEqual(writes, ['turn/start','turn/steer','turn/steer'])
  })
  await t.test('queue projections, scoped actions and two-device retries use the native submission and turn IDs', async () => {
    const threadId = 'queue-management'
    let state = 'idle'
    let preference = 'queue'
    let allowed = true
    let failDelete = false
    let failSteer = false
    let repeatCursor = false
    const realId = randomUUID()
    const thread = () => ({id:threadId, status:{type:state}, cwd:directory})
    const domain = new CodexRemoteDomain({enabled:true,dataDir:directory}, {warn() {}})
    domain.available = true
    domain.readKnownThread = async (id: string) => {
      if (id !== threadId || !allowed) throw Object.assign(new Error('denied'), {code:'CODEX_THREAD_NOT_ALLOWED'})
      return {thread:thread(), cwd:directory}
    }
    const items = new Map<string, any>()
    const steers: any[] = []
    domain.appServer = {
      isReady: () => true,
      async call(method: string, params: any) {
        if (method === 'config/read') return {config:{desktop:{followUpQueueMode:preference}}}
        assert.equal(params.threadId, threadId)
        switch (method) {
          case 'thread/resume': return {thread:thread(), model:'test'}
          case 'turn/start': state = 'active'; return {turn:{id:realId}}
          case 'thread/queue/list': {
            const entries = [...items.values()]
            const i = Number(params.cursor ?? 0)
            return {data:entries.slice(i, i+1), nextCursor:repeatCursor ? '1' : i+1 < entries.length ? String(i+1) : null}
          }
          case 'thread/queue/add': {
            const queuedSubmission = {id:randomUUID(), clientUserMessageId:params.clientUserMessageId, input:params.input}
            items.set(queuedSubmission.id, queuedSubmission)
            return {queuedSubmission}
          }
          case 'turn/steer':
            assert.equal(params.expectedTurnId, realId)
            steers.push(params)
            if (failSteer) throw new Error('lost ack')
            return {turnId:realId}
          case 'thread/queue/delete':
            if (failDelete) throw new Error('lost delete')
            return {deleted:items.delete(params.queuedSubmissionId)}
          default: throw new Error('Unexpected ' + method)
        }
      },
    }
    const connect = (device: string) => domain.createPeer({connectionId:device,peerDeviceId:device}, async () => {})
    const desktop = connect('queue-desktop')
    const phone = connect('queue-phone')
    const submit = (text: string, followUpBehavior?: string) => ({method:'dsh/submitInput', params:{
      threadId, clientUserMessageId:randomUUID(), input:[{type:'text',text}], followUpBehavior,
    }})
    const list = {method:'dsh/threadQueue/list',params:{threadId}}
    const action = (name: string, itemId: string, turn = realId) => ({method:'dsh/threadQueue/' + name, params:{
      threadId, itemId, ...(name === 'steer' && {expectedTurnId:turn}),
    }})
    assert.equal((await desktop.call(submit('start'))).status, 'started')
    const first = submit('from desktop')
    assert.equal((await desktop.call(first)).status, 'queued')
    assert.equal((await phone.call(submit('guide now','alternate'))).status, 'steered')
    preference = 'steer'
    assert.equal((await phone.call(submit('from phone','alternate'))).status, 'queued')
    const nativeMetadata = {'x-native-source':'native-private'}
    items.values().next().value.responsesapiClientMetadata = nativeMetadata
    items.set('local', {id:'local',input:[{type:'localImage',path:'private'}],clientUserMessageId:'local-message'})
    const {supported, items:rows} = await desktop.call(list)
    assert.equal(supported, true)
    assert.deepEqual(rows.map((row: any) => [row.text, row.imageCount, row.canSteer]), [
      ['from desktop',0,true], ['from phone',0,true], ['',1,false],
    ])
    assert.ok(!JSON.stringify(rows).includes('private'))
    assert.equal(rows[2].steerUnavailableReason, 'unsupportedInput')
    assert.equal(rows[0].turnId, realId)
    repeatCursor = true
    await assert.rejects(phone.call(list), {code:'CODEX_INVALID_RESPONSE'})
    repeatCursor = false
    await assert.rejects(phone.call(action('steer',rows[1].id,randomUUID())), {code:'CODEX_CONTROL_CHANGED'})
    await assert.rejects(phone.call(action('steer','local')), {code:'CODEX_QUEUE_UNAVAILABLE'})
    allowed = false
    await assert.rejects(phone.call(action('remove','local')), {code:'CODEX_THREAD_NOT_ALLOWED'})
    allowed = true
    failDelete = true
    await assert.rejects(desktop.call(action('steer',rows[0].id)))
    assert.equal(steers[1].clientUserMessageId, first.params.clientUserMessageId)
    assert.deepEqual(steers[1].responsesapiClientMetadata, nativeMetadata)
    failDelete = false
    assert.deepEqual(await phone.call(action('steer',rows[0].id)), {steered:true})
    assert.deepEqual(await desktop.call(action('steer',rows[0].id)), {steered:true})
    assert.equal(steers.length, 2)
    failSteer = true
    await assert.rejects(phone.call(action('steer',rows[1].id)), {code:'CODEX_SUBMIT_UNCONFIRMED'})
    await assert.rejects(desktop.call(action('steer',rows[1].id)), {code:'CODEX_SUBMIT_UNCONFIRMED'})
    assert.equal(steers.length, 3)
    assert.equal(items.has(rows[1].id), true)
    assert.deepEqual(await phone.call(action('remove',rows[1].id)), {deleted:true})
    assert.deepEqual(await phone.call(action('remove',rows[1].id)), {deleted:false})
    assert.deepEqual(await phone.call(action('steer','gone')), {steered:false})
  })
  for (const shared of [false, true]) await t.test(`queued approvals follow the proven sender, shared=${shared}`, async () => {
    const threadId = 'queue-approval-' + shared
    const domain = new CodexRemoteDomain({enabled:true, dataDir:directory}, {warn() {}})
    const thread = {id:threadId, cwd:directory, status:{type:'idle'}}
    const queue: {id:string; clientUserMessageId:string; input:unknown[]}[] = []
    const approvals: {connectionId:string; requestHandle:string}[] = []
    const responses: unknown[] = []
    domain.sharedAppServer = shared
    domain.available = true
    domain.readKnownThread = async () => ({thread, cwd:directory})
    domain.appServer = {
      isReady: () => true,
      async respond(id:number, response:unknown) { responses.push([id, response]) },
      async call(method:string, params:any) {
        if (method === 'thread/resume') return {thread, model:'test'}
        if (method === 'turn/start') {
          thread.status.type = 'active'
          return {turn:{id:'initial'}}
        }
        if (method === 'thread/queue/list') return {data:queue}
        if (method === 'thread/queue/add') {
          const queuedSubmission = {id:randomUUID(), clientUserMessageId:params.clientUserMessageId, input:params.input}
          queue.push(queuedSubmission)
          return {queuedSubmission}
        }
        if (method === 'thread/queue/update') {
          const queuedSubmission = queue.find(entry => entry.id === params.queuedSubmissionId)!
          queuedSubmission.input = params.input
          return {queuedSubmission}
        }
        throw new Error(method)
      },
    }
    const connect = async (connectionId:string, peerDeviceId:string) => {
      const peer = domain.createPeer({connectionId, peerDeviceId}, async (_event:string, data:any) => {
        if (data.frame?.params.requestHandle) approvals.push({connectionId, requestHandle:data.frame.params.requestHandle})
      })
      await peer.openStream({threadId, streamId:connectionId})
      return peer
    }
    const send = (text:string) => ({method:'dsh/submitInput', params:{
      threadId, input:[{type:'text', text}], clientUserMessageId:randomUUID(), followUpBehavior:'queue',
    }})
    const notify = (method:string, params:object) => domain.handleInbound({kind:'notification',method,params:{threadId,...params}})
    const finish = async (id:string) => {
      thread.status.type = 'idle'
      await notify('turn/completed', {turn:{id,status:'completed'}})
    }
    const request = (turnId:string, id:number) => domain.handleInbound({kind:'request', id,
      method:'item/fileChange/requestApproval', params:{threadId, turnId, itemId:'file'}})
    const desktop = await connect('desktop','desk')
    const phone = await connect('mobile','phone')
    assert.equal((await desktop.call(send('start'))).status, 'started')
    assert.equal((await phone.call(send('same'))).status, 'queued')
    assert.equal((await desktop.call(send('same'))).status, 'queued')
    const collision = send('ambiguous')
    await phone.call(collision)
    await desktop.call(collision)
    const edit = {threadId, itemId:queue[0]!.id}
    const {revision} = await phone.call({method:'dsh/threadQueue/readEdit', params:edit})
    await phone.call({method:'dsh/threadQueue/update', params:{...edit, revision, text:'edited'}})
    await domain.detachPeer('mobile')
    const replacement = await connect('reconnected','phone')
    await finish('initial')

    // Another native turn cannot inherit an approval route from queue order,
    // a colliding client ID with different content, or a later steer.
    thread.status.type = 'active'
    const clientId = queue[0]!.clientUserMessageId
    await notify('turn/started', {turn:{id:'native'}})
    await notify('item/started', {turnId:'native',item:{type:'userMessage',clientId,content:[{type:'text',text:'other'}]}})
    await notify('item/started', {turnId:'native',item:{type:'userMessage',clientId,content:queue[0]!.input}})
    assert.equal(domain.turnOwners.has(threadId), false)
    await request('native', 10)
    assert.deepEqual(approvals.slice(), [])
    assert.deepEqual(responses.splice(0), shared ? [] : [[10, {decision:'decline'}]])
    await finish('native')

    for (const [index, connectionId] of ['reconnected','desktop'].entries()) {
      const next = queue.shift()!
      const id = 'queued-' + index
      thread.status.type = 'active'
      const item = {type:'userMessage', clientId:next.clientUserMessageId, content:next.input}
      await notify('turn/started', {turn:{id, items:index ? [item] : []}})
      if (!index) await notify('item/started', {turnId:id, item})
      await request('initial', 42)
      assert.deepEqual(approvals.slice(), [])
      assert.deepEqual(responses.splice(0), shared ? [] : [[42, {decision:'decline'}]])
      await request(id, index)
      assert.equal(approvals.length, 1)
      const delivered = approvals.shift()!
      assert.equal(delivered.connectionId, connectionId)
      assert.deepEqual(responses, [])
      const answer = {requestHandle:delivered.requestHandle, decision:'decline'}
      await assert.rejects((index ? replacement : desktop).respond(answer), {code:'CODEX_APPROVAL_NOT_FOUND'})
      await (index ? desktop : replacement).respond(answer)
      assert.deepEqual(responses.splice(0), [[index, {decision:'decline'}]])
      await finish(id)
    }
    const ambiguous = queue.shift()!
    thread.status.type = 'active'
    await notify('turn/started', {turn:{id:'ambiguous',items:[
      {type:'userMessage',clientId:ambiguous.clientUserMessageId,content:ambiguous.input},
    ]}})
    assert.equal(domain.turnOwners.has(threadId), false)
    await request('ambiguous', 12)
    assert.deepEqual(approvals, [])
    assert.deepEqual(responses, shared ? [] : [[12, {decision:'decline'}]])
  })
  await t.test('queued drafts edit in place with private attachments, full text and stale-write protection', async () => {
    const threadId = 'queue-edit'
    const thread = {id:threadId, status:{type:'idle'}, cwd:directory}
    const domain = new CodexRemoteDomain({enabled:true,dataDir:directory}, {warn() {}})
    domain.available = true
    let allowed = true
    domain.readKnownThread = async (id: string) => {
      if (!allowed || id !== threadId) throw Object.assign(new Error('denied'), {code:'CODEX_THREAD_NOT_ALLOWED'})
      return {thread, cwd:directory}
    }
    const text = '原文'.repeat(350) + '\n末尾  '
    const local = {type:'localImage', path:'private.png'}
    const image = {type:'image', fileId:'private-file', detail:'high'}
    const native = {id:'draft', clientUserMessageId:'private-id', responsesapiClientMetadata:{origin:'private'},
      input:[local, {type:'text',text,text_elements:[]}, image]}
    const reply = '<send_user_message_question_reply>{"questionItemId":"q","question":"?","answer":"yes"}</send_user_message_question_reply>'
    const unsupported = [
      [local], [{type:'text',text:reply}], [{type:'text',text:'a',text_elements:[{placeholder:'a'}]}],
      [{type:'text',text:'a'},{type:'text',text:'b'}], [{type:'mention',name:'file',path:'private'},{type:'text',text:'b'}],
    ].map((input, i) => ({id:'unsupported-' + i,clientUserMessageId:'id-' + i,input}))
    const changes: string[] = []
    const writes: any[] = []
    let removed = false
    let wrongAck = false
    domain.appServer = {
      isReady: () => true,
      async call(method: string, params: any) {
        if (method === 'thread/resume') return {thread,model:'test'}
        if (method === 'thread/queue/list') return params.cursor
          ? {data:removed ? [] : [structuredClone(native)]}
          : {data:unsupported,nextCursor:'second'}
        writes.push({method, params})
        if (method !== 'thread/queue/update') throw new Error('Unexpected ' + method)
        if (wrongAck) return {queuedSubmission:{...native,id:'different'}}
        native.input = params.input
        return {queuedSubmission:structuredClone(native)}
      },
    }
    const connect = (device:string) => domain.createPeer({connectionId:device,peerDeviceId:device}, async (_event:string, data:any) => {
      if (data.frame?.method === 'dsh/threadQueue/changed') changes.push(device)
    })
    const desktop = connect('edit-desktop')
    const phone = connect('edit-phone')
    await desktop.openStream({streamId:'edit', threadId})
    const read = (itemId = native.id) => phone.call({method:'dsh/threadQueue/readEdit',params:{threadId,itemId}})
    const update = (revision:string, text:string, extra = {}) => ({
      method:'dsh/threadQueue/update', params:{threadId,itemId:native.id,revision,text,...extra},
    })
    const {items} = await desktop.call({method:'dsh/threadQueue/list',params:{threadId}})
    assert.equal(items.at(-1).text, text.slice(0,512))
    assert.equal(items.at(-1).canEdit, true)
    assert.ok(!JSON.stringify(items).includes('private'))
    for (const row of items.slice(0,-1)) {
      assert.equal(row.canEdit, false)
      await assert.rejects(read(row.id), {code:'CODEX_QUEUE_UNAVAILABLE'})
    }
    const draft = await read()
    assert.deepEqual(draft, {text,revision:draft.revision,imageCount:2})
    allowed = false
    await assert.rejects(read(), {code:'CODEX_THREAD_NOT_ALLOWED'})
    await assert.rejects(phone.call(update(draft.revision,'change')), {code:'CODEX_THREAD_NOT_ALLOWED'})
    allowed = true
    for (const invalid of [update(draft.revision,'  '), update(draft.revision,reply), update(draft.revision,'x'.repeat(256*1024+1)),
      update(draft.revision,'change',{input:[]}), update(draft.revision,'change',{responsesapiClientMetadata:{}})]) {
      await assert.rejects(phone.call(invalid), {code:'INVALID_MESSAGE'})
    }
    native.responsesapiClientMetadata.origin = 'changed'
    await assert.rejects(phone.call(update(draft.revision,'stale')), {code:'CODEX_QUEUE_CHANGED'})
    const {revision} = await read()
    const edited = '  新消息\n第二行 '
    const [first, second] = await Promise.allSettled([
      desktop.call(update(revision, edited)), phone.call(update(revision,'conflicting edit')),
    ])
    assert.deepEqual(first, {status:'fulfilled',value:{updated:true}})
    assert.ok(second.status === 'rejected' && second.reason.code === 'CODEX_QUEUE_CHANGED')
    assert.deepEqual(writes, [{method:'thread/queue/update', params:{threadId,queuedSubmissionId:native.id,
      input:[local,{type:'text',text:edited,text_elements:[]},image]}}])
    assert.deepEqual(changes, ['edit-desktop'])
    const current = await read()
    assert.equal(current.text, edited)
    assert.notEqual(current.revision, revision)
    wrongAck = true
    await assert.rejects(phone.call(update(current.revision,'unconfirmed')), {code:'CODEX_INVALID_RESPONSE'})
    removed = true
    await assert.rejects(read(), {code:'CODEX_QUEUE_CHANGED'})
    await assert.rejects(phone.call(update(current.revision,'gone')), {code:'CODEX_QUEUE_CHANGED'})
    assert.equal(writes.length, 2)
  })
  await t.test('shared CLI turns reach two subscribers and continue through explicit takeover', async () => {
    const shared = new CodexRemoteDomain({enabled: true, dataDir: directory}, {warn() {}})
    const threadId = 'shared-thread'
    const turnId = 'native-turn'
    let state = 'idle'
    const thread = () => ({id: threadId, cwd: directory, status: {type: state}, turns: []})
    const calls: string[] = []
    const decisions: unknown[] = []
    shared.sharedAppServer = true
    shared.available = true
    shared.readKnownThread = async () => ({thread: thread(), cwd: directory})
    shared.appServer = {
      isReady: () => true,
      async call(method: string) {
        calls.push(method)
        if (method === 'thread/goal/set') return {goal:{threadId, objective:'Shared goal', status:'active'}}
        if (method === 'thread/turns/list') return {data: [{id: turnId, status: 'inProgress'}]}
        if (method === 'thread/queue/list') return {data:[{id:'pending',clientUserMessageId:'native',input:[{type:'text',text:'guide me'}]}]}
        if (method === 'thread/resume') return {thread: thread(), model:'test'}
        if (method === 'thread/unsubscribe') return {status:'unsubscribed'}
        return {}
      },
      async respond(...args: unknown[]) { decisions.push(args) },
    }
    const frames: {device: string, method: string, params: any}[] = []
    const connect = (device: string) => shared.createPeer({connectionId:device, peerDeviceId:device}, async (_event: string, data: any) => {
      if (data.frame) frames.push({device, ...data.frame})
    })
    const phone = connect('phone')
    const desktop = connect('desktop')
    await phone.openStream({streamId:'p', threadId})
    await desktop.openStream({streamId:'d', threadId})
    assert.equal(calls.filter(method => method === 'thread/resume').length, 1)
    const list = () => phone.call({method:'dsh/threadQueue/list',params:{threadId}})
    assert.equal((await list()).items[0].steerUnavailableReason, 'idle')
    state = 'active' // The terminal started a turn; its turn/started event was missed.
    const read = () => phone.call({method:'thread/read', params:{threadId}})
    assert.deepEqual((await read()).writeControl, {canRelease:false, canTakeOver:true, turnId})
    const recovered = (await list()).items[0]
    assert.equal(recovered.canSteer, true)
    assert.equal(recovered.turnId, turnId)
    assert.equal(calls.filter(method => method === 'thread/resume').length, 1)
    const setGoal = {method:'thread/goal/set', params:{threadId, objective:'Shared goal'}}
    assert.equal((await phone.call(setGoal)).goal.objective, 'Shared goal')
    assert.equal(shared.turnOwners.has(threadId), false)
    await shared.handleInbound({kind:'notification', method:'item/agentMessage/delta', params:{threadId, turnId, delta:'native output'}})
    assert.deepEqual(frames.filter(frame => frame.method === 'item/agentMessage/delta').map(frame => frame.device).sort(), ['desktop', 'phone'])
    await shared.handleInbound({kind:'request', id:1, method:'item/commandExecution/requestApproval', params:{threadId, turnId}})
    assert.deepEqual(decisions, [])
    await phone.call({method:'dsh/threadWriteControl', params:{threadId, expectedTurnId:turnId, action:'takeover'}})
    await assert.rejects(desktop.call(setGoal), {code:'CODEX_THREAD_BUSY'})
    const steer = {method:'turn/steer', params:{threadId, expectedTurnId:turnId, input:[{type:'text', text:'change direction'}]}}
    await assert.rejects(desktop.call(steer), {code:'CODEX_TURN_OWNED'})
    await phone.call(steer)
    await shared.handleInbound({kind:'notification', method:'thread/goal/updated',
      params:{threadId, goal:{threadId, objective:'Shared goal', status:'complete'}}})
    state = 'idle'
    await shared.handleInbound({kind:'notification', method:'turn/completed', params:{threadId, turn:{id:turnId}}})
    await phone.closeStream({streamId:'p'})
    assert.equal(calls.includes('thread/unsubscribe'), false)
    await desktop.closeStream({streamId:'d'})
    assert.equal(calls.filter(method => method === 'thread/unsubscribe').length, 1)
  })

  await t.test('a queue open under an independent writer follows the same thread onto the shared server', async () => {
    const domain = new CodexRemoteDomain({enabled:true, dataDir:directory}, {warn() {}})
    const threadId = 'moved-to-shared'
    const item = {id:'pending', clientUserMessageId:'moved-message', input:[{type:'text', text:'steer this'}]}
    let local = false
    let state = 'active'
    let queued = true
    let resumes = 0
    let secondPageCursor = ''
    const loadedPages: (string | undefined)[] = []
    const steers: string[] = []
    const thread = () => ({id:threadId, cwd:directory, status:{type:state}, turns:[]})
    domain.sharedAppServer = true
    domain.available = true
    domain.readKnownThread = async () => ({thread:thread(), cwd:directory})
    domain.callUpstream = async (method: string, params: {expectedTurnId?:string, cursor?:string}) => {
      switch (method) {
        case 'thread/resume':
          resumes++
          if (!local) throw Object.assign(new Error('held by another server'), {code:'CODEX_THREAD_BUSY'})
          return {thread:thread(), model:'test'}
        case 'thread/loaded/list':
          loadedPages.push(params.cursor)
          if (!params.cursor) return {data:['another-thread'], nextCursor:'second-page'}
          return {data:local ? [threadId] : [], nextCursor:secondPageCursor}
        case 'thread/turns/list': return {data:[{id:'current', status:'inProgress'}]}
        case 'thread/queue/list': return {data:queued ? [item] : []}
        case 'turn/steer':
          assert.equal(params.expectedTurnId, 'current')
          steers.push('current')
          return {turnId:'current'}
        case 'thread/queue/delete': queued = false; return {deleted:true}
        default: throw new Error('Unexpected ' + method)
      }
    }
    domain.appServer = {isReady:() => true, call:domain.callUpstream}
    const peer = domain.createPeer({connectionId:'observer',peerDeviceId:'observer'}, async () => {})
    const list = () => peer.call({method:'dsh/threadQueue/list', params:{threadId}})
    const steer = (expectedTurnId: string) => peer.call({method:'dsh/threadQueue/steer', params:{threadId,itemId:item.id,expectedTurnId}})
    await peer.openStream({streamId:'watch',threadId})
    queued = false
    assert.deepEqual((await list()).items, [])
    assert.deepEqual(loadedPages, [], 'an empty queue never enumerates in-memory threads')
    queued = true
    assert.equal((await list()).items[0].steerUnavailableReason, 'external')
    assert.deepEqual(loadedPages.splice(0), [undefined, 'second-page'])
    secondPageCursor = 'second-page'
    assert.equal((await list()).items[0].canSteer, false)
    assert.deepEqual(loadedPages.splice(0), [undefined, 'second-page'], 'repeated cursors fail closed')
    await assert.rejects(steer('current'), {code:'CODEX_CONTROL_CHANGED'})
    local = true
    state = 'idle'
    assert.equal((await list()).items[0].canSteer, false)
    state = 'active'
    const read = () => peer.call({method:'thread/read', params:{threadId}})
    assert.equal((await read()).writeControl.turnId, 'current')
    await assert.rejects(peer.call({method:'dsh/threadWriteControl', params:{threadId, action:'takeover', expectedTurnId:'previous'}}), {code:'CODEX_CONTROL_CHANGED'})
    const row = (await list()).items[0]
    assert.deepEqual([row.canSteer, row.turnId], [true, 'current'])
    await assert.rejects(steer('previous'), {code:'CODEX_CONTROL_CHANGED'})
    assert.equal(resumes, 1, 'passive polls and stale gestures must not acquire the writer')
    assert.deepEqual(await steer('current'), {steered:true})
    assert.deepEqual(steers, ['current'])
    assert.deepEqual((await list()).items, [])
  })

  await t.test('a client sending before its shared stream joins discovers the live native turn', async () => {
    const shared = new CodexRemoteDomain({enabled:true, dataDir:directory}, {warn() {}})
    const threadId = 'late-shared-client'
    const turnId = 'already-running'
    const thread = {id:threadId, cwd:directory, status:{type:'active'}}
    const writes: string[] = []
    shared.sharedAppServer = true
    shared.available = true
    shared.readKnownThread = async () => ({thread, cwd:directory})
    shared.appServer = {isReady:() => true, async call(method: string, params: {expectedTurnId?:string}) {
      if (method === 'config/read') return {config:{}}
      if (method === 'thread/resume') return {thread}
      if (method === 'thread/turns/list') return {data:[{id:turnId, status:'inProgress'}]}
      assert.equal(method, 'turn/steer')
      assert.equal(params.expectedTurnId, turnId)
      writes.push(method)
      return {turnId}
    }}
    const phone = shared.createPeer({connectionId:'late',peerDeviceId:'phone'}, async () => {})
    const result = await phone.call({method:'dsh/submitInput', params:{threadId,
      clientUserMessageId:randomUUID(), input:[{type:'text', text:'join'}]}})
    assert.equal(result.status, 'steered')
    assert.deepEqual(writes, ['turn/steer'])
  })

  await t.test('external native queue requires scope, probes support and dispatches at most once across reconnects', async () => {
    const threadId = 'external'
    let dispatched = 0
    let loseResponse = false
    let queueSupported = true
    let threadStatus = 'notLoaded'
    let allowed = true
    let lastNativeInput: unknown
    let recoveredMessageId: string | undefined
    function host() {
      const native = new CodexRemoteDomain({enabled: true, dataDir:directory}, {warn() {}})
      native.available = true
      native.appServer = {isReady: () => true}
      native.readKnownThread = async (id: string) => {
        if (!allowed || id !== threadId) throw Object.assign(new Error('unauthorized'), {code:'CODEX_THREAD_NOT_ALLOWED'})
        return {thread:{id, status:{type:threadStatus}}, cwd:directory}
      }
      native.callUpstream = async (method: string, params: {clientUserMessageId?: string, input?: unknown, cursor?: string}) => {
        if (method === 'thread/resume') throw Object.assign(new Error('native writer'), {code:'CODEX_THREAD_BUSY'})
        if (method === 'thread/queue/list' && queueSupported) {
          if (!recoveredMessageId) return {data:[]}
          return params.cursor === 'next'
            ? {data:[{id:'native-recovered',clientUserMessageId:recoveredMessageId,input:lastNativeInput}]}
            : {data:[],nextCursor:'next'}
        }
        if (method === 'thread/queue/add') {
          dispatched++
          lastNativeInput = params.input
          if (loseResponse) throw new Error('connection lost')
          return {queuedSubmission:{clientUserMessageId:params.clientUserMessageId}}
        }
        throw new Error('unknown method')
      }
      return native.createPeer({connectionId:randomUUID(), peerDeviceId:'test-phone'}, async () => {})
    }
    const phone = host()
    const acquire = {method:'dsh/threadWriteControl', params:{threadId, action:'acquire'}}
    const submit = {method:'dsh/queueExternalTurn', params:{threadId, clientUserMessageId:randomUUID(), input:[{type:'text', text:'queued'}]}}
    await assert.rejects(phone.call(submit), {code:'CODEX_QUEUE_UNAVAILABLE'})
    await assert.rejects(phone.call({method:'thread/goal/set', params:{threadId, objective:'Remote goal'}}), {
      code:'CODEX_THREAD_BUSY', message:/Codex 窗口发送目标.*草稿已保留/,
    })
    assert.equal(dispatched, 0)
    queueSupported = false
    assert.deepEqual(await phone.call(acquire), {status:'external', canRelease:false})
    queueSupported = true
    assert.equal((await phone.call(acquire)).canQueue, true)
    assert.equal((await phone.call({method:'thread/read',params:{threadId}})).writeControl.canQueue, true)
    await assert.rejects(phone.call({...submit, params:{...submit.params, input:[{type:'localImage',path:'unexpected'}]}}), {code:'INVALID_MESSAGE'})
    const [first, duplicate] = await Promise.all([phone.call(submit), phone.call(submit)])
    assert.equal(first.status, 'queued')
    assert.deepEqual(duplicate, first)
    assert.deepEqual(await host().call(submit), first)
    await assert.rejects(phone.call({...submit, params:{...submit.params, input:[{type:'text',text:'different'}]}}), {code:'REQUEST_CONFLICT'})
    assert.equal(dispatched, 1)
    const image = {type:'image', mediaType:'image/png', data:'AQID'}
    await phone.call({...submit, params:{...submit.params, clientUserMessageId:randomUUID(), input:[...submit.params.input, image]}})
    assert.deepEqual(lastNativeInput, [...submit.params.input, {type:'image', url:'data:image/png;base64,AQID'}])
    loseResponse = true
    submit.params.clientUserMessageId = randomUUID()
    await assert.rejects(phone.call(submit), {code:'CODEX_QUEUE_UNCONFIRMED'})
    await assert.rejects(host().call(submit), {code:'CODEX_QUEUE_UNCONFIRMED'})
    recoveredMessageId = submit.params.clientUserMessageId
    assert.deepEqual(await host().call(submit), {status:'queued', clientUserMessageId:recoveredMessageId})
    const external = (await phone.call({method:'dsh/threadQueue/list', params:{threadId}})).items[0]
    assert.equal(external.canSteer, false)
    assert.equal(external.steerUnavailableReason, 'external')
    const answers = ['q1', 'q2'].map(questionItemId => ({ questionItemId, question:'选哪一个？', answer:'甲'.repeat(600) }))
    lastNativeInput = [{type:'text', text:['<send_user_message_question_reply>', JSON.stringify(answers), '</send_user_message_question_reply>'].join('\n')}]
    const reply = (await phone.call({method:'dsh/threadQueue/list', params:{threadId}})).items[0]
    assert.deepEqual(reply.questionIds, ['q1', 'q2'])
    assert.ok(reply.text.startsWith('选哪一个？\n甲'))
    assert.equal(reply.text.length, 512)
    recoveredMessageId = undefined
    assert.equal(dispatched, 3)
    loseResponse = false
    const auto = {method:'dsh/submitInput', params:{threadId, clientUserMessageId:randomUUID(), input:[image]}}
    threadStatus = 'active'
    const automatic = await host().call(auto)
    assert.deepEqual(automatic, {status:'queued',clientUserMessageId:auto.params.clientUserMessageId})
    await assert.rejects(host().call({...auto, params:{...auto.params, clientUserMessageId:randomUUID(), followUpBehavior:'steer'}}),
      {code:'CODEX_QUEUE_STEER_UNAVAILABLE'})
    queueSupported = false
    assert.deepEqual(await host().call(auto), automatic)
    assert.equal(dispatched, 4)
    // A new Host process can repair both layers of a lost automatic queue
    // receipt, without routing the retry through a now idle writer.
    queueSupported = true
    loseResponse = true
    const pending = {...auto, params:{...auto.params, clientUserMessageId:randomUUID()}}
    const uncertain = {code:'CODEX_SUBMIT_UNCONFIRMED'}
    await assert.rejects(host().call(pending), uncertain)
    const nativeInput = lastNativeInput
    threadStatus = 'idle'
    await assert.rejects(host().call(pending), uncertain)
    recoveredMessageId = randomUUID()
    await assert.rejects(host().call(pending), uncertain)
    recoveredMessageId = pending.params.clientUserMessageId
    lastNativeInput = [{type:'image',url:'data:image/png;base64,AQIE'}]
    await assert.rejects(host().call(pending), uncertain)
    lastNativeInput = nativeInput
    const confirmed = {status:'queued',clientUserMessageId:recoveredMessageId}
    assert.deepEqual(await host().call(pending), confirmed)
    recoveredMessageId = undefined
    queueSupported = false
    assert.deepEqual(await host().call(pending), confirmed)
    assert.deepEqual(await host().call({...pending,method:'dsh/queueExternalTurn'}), confirmed)
    await assert.rejects(host().call({...pending,params:{...pending.params,input:submit.params.input}}), {code:'REQUEST_CONFLICT'})
    assert.equal(dispatched, 5)
    allowed = false
    await assert.rejects(phone.call(submit), {code:'CODEX_THREAD_NOT_ALLOWED'})
    assert.equal(dispatched, 5)
  })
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
  const frames: {device: string, method: string, params: any}[] = []
  const connect = (connectionId: string, peerDeviceId: string) => domain.createPeer({connectionId, peerDeviceId}, async (_event: string, data: any) => {
    if (data.frame) frames.push({device:peerDeviceId, ...data.frame})
  })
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
  assert.deepEqual((await metadata(reconnected)).writeControl, {canRelease: true, canSteer:true, turnId: 'turn-1'})
  assert.equal((await control(desktop, 'release', 'turn-1')).status, 'busy')
  await assert.rejects(desktop.call({method: 'turn/interrupt', params: {threadId, turnId: 'turn-1'}}), {code: 'CODEX_TURN_OWNED'})
  assert.equal((await control(reconnected, 'release', 'old-turn')).status, 'busy')
  assert.equal(calls.includes('turn/interrupt'), false)
  await desktop.openStream({streamId:'desktop', threadId})
  await reconnected.openStream({streamId:'phone', threadId})
  await assert.rejects(control(desktop, 'takeover', 'old-turn'), {code: 'CODEX_CONTROL_CHANGED'})
  assert.deepEqual((await metadata(desktop)).writeControl, {canRelease:false, canTakeOver:true, turnId:'turn-1'})
  await control(reconnected, 'takeover', 'turn-1')
  await t.test('native user input recovers across subscriptions, routes only owner answers and clears resolved requests', async () => {
    const replies: unknown[] = []
    domain.appServer.respond = async (id: number, response: unknown) => { replies.push([id, response]) }
    const request = (id: number) => domain.handleInbound({kind:'request', id, method:'item/tool/requestUserInput', params:{
      threadId, turnId:'turn-1', itemId:'ask-' + id, questions:[
        {id:'choice', header:'选择', question:'选择后端', options:[{label:'DSH', description:'DSH 主机'}]},
        {id:'note', header:'备注', question:'其他说明', isOther:true, options:null},
      ],
    }})
    const current = (device: string) => [...frames].reverse().find(frame => frame.device === device && frame.method === 'dsh/question/changed')?.params.request
    const answer = (peer: typeof phone, handle: string, first = 'DSH') => peer.call({method:'dsh/question/answer', params:{
      threadId, handle, answers:[{id:'choice', value:first}, {id:'note', value:'手机回复'}],
    }})
    await request(81)
    const handle = current('phone').handle
    assert.equal(current('phone').questions[1].question, '其他说明')
    assert.equal(current('phone').canAnswer, true)
    assert.equal(current('desktop').canAnswer, false)
    await assert.rejects(answer(desktop, handle), {code:'CODEX_TURN_OWNED'})
    await assert.rejects(answer(reconnected, handle, 'invalid'), {code:'INVALID_MESSAGE'})
    await reconnected.closeStream({streamId:'phone'})
    await assert.rejects(answer(reconnected, handle), {code:'CODEX_THREAD_NOT_ALLOWED'})
    await reconnected.openStream({streamId:'phone', threadId})
    assert.equal(current('phone').handle, handle)
    await answer(reconnected, handle)
    assert.deepEqual(replies, [[81,{answers:{choice:{answers:['DSH']}, note:{answers:['手机回复']}}}]])
    assert.equal(current('phone'), null)
    await assert.rejects(answer(reconnected, handle), {code:'CODEX_QUESTION_EXPIRED'})
    await request(82)
    const stale = current('phone').handle
    await domain.handleInbound({kind:'notification', method:'serverRequest/resolved', params:{threadId,requestId:82}})
    assert.equal(current('desktop'), null)
    await assert.rejects(answer(reconnected, stale), {code:'CODEX_QUESTION_EXPIRED'})
    await request(83)
    await reconnected.call({method:'dsh/question/answer', params:{threadId,handle:current('phone').handle,
      answers:[{id:'choice', value:''}, {id:'note', value:''}]}})
    assert.deepEqual(replies[1], [83,{answers:{choice:{answers:[]}, note:{answers:[]}}}])
  })
  domain.appServer.respond = async () => {}
  let approvalStillPending = () => false
  domain.reportTask = (backend: string, id: string, kind: string, _key: string, eligible: () => boolean) => {
    if (kind === 'approval') {
      assert.deepEqual([backend, id], ['codex', threadId])
      approvalStillPending = eligible
    }
  }
  await domain.handleInbound({kind:'request', id:91, method:'item/commandExecution/requestApproval', params:{threadId, turnId:'turn-1', command:'review'}})
  assert.equal(approvalStillPending(), true)
  const oldHandle = [...frames].reverse().find(frame => frame.device === 'phone' && frame.method.endsWith('requestApproval'))?.params.requestHandle
  assert.ok(oldHandle)
  assert.deepEqual(await control(desktop, 'takeover', 'turn-1'), {status:'busy', canRelease:true, canSteer:true, turnId:'turn-1'})
  const nextHandle = [...frames].reverse().find(frame => frame.device === 'desktop' && frame.method.endsWith('requestApproval'))?.params.requestHandle
  assert.ok(nextHandle && nextHandle !== oldHandle)
  assert.equal(approvalStillPending(), true)
  await assert.rejects(reconnected.respond({requestHandle:oldHandle, decision:'accept'}), {code:'CODEX_APPROVAL_NOT_FOUND'})
  await assert.rejects(reconnected.respond({requestHandle:nextHandle, decision:'accept'}), {code:'CODEX_APPROVAL_NOT_FOUND'})
  await desktop.respond({requestHandle:nextHandle, decision:'decline'})
  assert.equal(approvalStillPending(), false)
  const steer = {method:'turn/steer', params:{threadId, expectedTurnId:'turn-1', input:[{type:'text',text:'new direction'}]}}
  await assert.rejects(reconnected.call(steer), {code:'CODEX_TURN_OWNED'})
  await desktop.call(steer)
  assert.equal(calls.filter(method => method === 'turn/steer').length, 1)
  assert.equal(calls.includes('turn/interrupt'), false)
  assert.equal([...frames].reverse().find(frame => frame.device === 'phone' && frame.method === 'dsh/writeControl/changed')?.params.writeControl.canTakeOver, true)
  await control(reconnected, 'takeover', 'turn-1')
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
  assert.equal((await metadata(desktop)).observedState, 'unknown')
  const releases = () => calls.filter(method => method === 'thread/unsubscribe').length
  const previousReleases = releases()
  assert.deepEqual(await control(desktop, 'acquire'), {status: 'ready', canRelease: true})
  assert.equal((await metadata(desktop)).observedState, 'idle')
  assert.deepEqual((await metadata(desktop)).writeControl, {canRelease: true})
  assert.deepEqual(await control(reconnected, 'acquire'), {status: 'busy', canRelease: false, canTakeOver:true})
  await assert.rejects(reconnected.call({method: 'turn/start', params: {threadId, input: [{type: 'text', text: 'fixture'}]}}),
    {code: 'CODEX_THREAD_BUSY'})
  assert.deepEqual(await control(reconnected, 'takeover'), {status:'ready', canRelease:true})
  assert.deepEqual(await control(desktop, 'takeover'), {status:'ready', canRelease:true})
  await reconnected.call({method: 'thread/unsubscribe', params: {threadId}})
  assert.equal(releases(), previousReleases)
  await domain.detachPeer('connection-2')
  assert.equal(releases(), previousReleases + 1)

  t.mock.timers.enable({apis: ['setTimeout']})
  assert.equal((await control(reconnected, 'acquire')).canRelease, true)
  t.mock.timers.tick(90_000)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(releases(), previousReleases + 2)
  assert.deepEqual((await metadata(reconnected)).writeControl, {canRelease: false})
  t.mock.timers.reset()
  db.prepare("INSERT INTO thread_turns VALUES ('t','new','inProgress',2,?,null,null)").run(Math.floor(Date.now() / 1000))
  assert.equal((await metadata(reconnected)).observedState, 'active')
  domain.readKnownThread = async () => { throw Object.assign(new Error(), {code: 'CODEX_THREAD_NOT_ALLOWED'}) }
  const lastCalls = calls.length
  await assert.rejects(control(reconnected, 'acquire'), {code: 'CODEX_THREAD_NOT_ALLOWED'})
  assert.equal(calls.length, lastCalls)
})
