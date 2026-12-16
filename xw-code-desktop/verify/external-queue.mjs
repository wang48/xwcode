import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'
import sharedCodex from '../src/shared-codex.cjs'
import { SharedCodexAppServerClient } from '../../xw-code-host/src/codex-shared-client.mjs'
import { withNativeCodex } from './external-catalog.mjs'
import { modelReceivedPhoto, photoBase64 } from './mobile-image.mjs'

// The owner must persist the answer envelope intact for its question card to resolve.
const idlePrompt = ['<send_user_message_question_reply>', JSON.stringify([{
  questionItemId: JSON.stringify(['request_user_input_async', 'call_fixture', 0]),
  question: 'Which option should be used?', answer: 'Option B',
}]), '</send_user_message_question_reply>'].join('\n')
const activePrompt = 'Keep the native turn running until the queue has been checked'
const photoPrompt = 'Send the queued photo after the native turn'
const hostPrompt = 'Hold the XW-owned turn until the queue has been checked'
const steerPrompt = 'Guide the current XW-owned turn'
const followUp = 'Start one follow-up turn after the XW-owned turn'
const beforeMove = 'Hold the independent writer for the queue handoff'
const afterMove = 'Hold the same thread on the shared server'
const movedSteer = 'Steer the transferred queue message once'
const textInput = text => [{type:'text', text}]

async function until(check, description) {
  const deadline = Date.now() + 30000
  do {
    if (await check()) return
    await sleep(100)
  } while (Date.now() < deadline)
  throw new Error('Timed out waiting for ' + description)
}

// A hold in the loopback model keeps the owner busy independently of machine speed.
export function createExternalQueueFixture() {
  const requests = []
  let releaseModel
  const gate = new Promise(resolve => { releaseModel = resolve })
  let releaseHost
  const hostGate = new Promise(resolve => { releaseHost = resolve })
  const heldNative = Promise.withResolvers()
  const heldShared = Promise.withResolvers()
  async function observeModel(messages) {
    const last = messages.findLast(message => message.role === 'user')
    const prompt = last?.content?.find(item => item.type === 'input_text')?.text
    requests.push({prompt, photo:modelReceivedPhoto(messages)})
    if (prompt === activePrompt) await gate
    if (prompt === hostPrompt) await hostGate
    if (prompt === beforeMove) await heldNative.promise
    if (prompt === afterMove) await heldShared.promise
  }

  async function verifyMovedThread(binary, env, CodexRemoteDomain) {
    const probe = createServer().listen(0,'127.0.0.1')
    await new Promise((resolve, reject) => { probe.once('listening',resolve); probe.once('error',reject) })
    const port = probe.address().port
    await new Promise(resolve => probe.close(resolve))
    const service = await sharedCodex.startSharedCodex({profile:env.CODEX_HOME, cwd:dirname(env.CODEX_HOME), binary, port, onExit() {}})
    const previousEndpoint = process.env.XW_CODE_CODEX_ENDPOINT
    const previousToken = process.env.XW_CODE_CODEX_TOKEN_FILE
    process.env.XW_CODE_CODEX_ENDPOINT = service.endpoint
    process.env.XW_CODE_CODEX_TOKEN_FILE = service.tokenFile
    const domain = new CodexRemoteDomain({enabled:true, dataDir:env.CODEX_HOME}, {info(){},warn(){}})
    if (previousEndpoint === undefined) delete process.env.XW_CODE_CODEX_ENDPOINT
    else process.env.XW_CODE_CODEX_ENDPOINT = previousEndpoint
    if (previousToken === undefined) delete process.env.XW_CODE_CODEX_TOKEN_FILE
    else process.env.XW_CODE_CODEX_TOKEN_FILE = previousToken
    const terminal = new SharedCodexAppServerClient(service.endpoint, service.tokenFile)
    try {
      await Promise.all([domain.start(), terminal.start()])
      assert.ok(domain.isAvailable(), JSON.stringify(domain.status()))
      const desktop = domain.createPeer({connectionId:'moved-desktop',peerDeviceId:'moved-desktop'}, async () => {})
      let threadId, firstId, queuedId
      const list = async () => (await desktop.call({method:'dsh/threadQueue/list',params:{threadId}})).items
      const loadedHere = async () => (await domain.appServer.call('thread/loaded/list',{limit:256})).data.includes(threadId)
      await withNativeCodex(binary, async native => {
        const started = await native(2, 'thread/start', {cwd:dirname(env.CODEX_HOME),model:'web-chat-test'})
        threadId = started.thread.id
        await native(3, 'turn/start', {threadId, input:textInput(beforeMove)})
        await until(() => requests.some(r => r.prompt === beforeMove), 'independent writer to start')
        await desktop.openStream({streamId:'same-stream',threadId})
        assert.ok((await native(4, 'thread/loaded/list', {})).data.includes(threadId))
        assert.equal(await loadedHere(), false)
        const first = await native(5,'thread/queue/add',{threadId,clientUserMessageId:randomUUID(),input:textInput(afterMove)})
        firstId = first.queuedSubmission.id
        const queued = await native(6,'thread/queue/add',{threadId,clientUserMessageId:randomUUID(),input:textInput(movedSteer)})
        queuedId = queued.queuedSubmission.id
        const item = (await list()).find(entry => entry.id === queuedId)
        assert.equal(item?.canSteer, false)
        assert.equal(item?.steerUnavailableReason, 'external')
        // Closing this isolated writer leaves its two pending entries on disk.
      }, {env})
      heldNative.resolve()
      await until(async () => {
        try { await terminal.call('thread/resume',{threadId,excludeTurns:true}); return true }
        catch (error) { if (!/active writer/i.test(error.message)) throw error; return false }
      }, 'shared terminal to resume the released thread')
      assert.equal(await loadedHere(), true)
      // Some native versions pause the queue after an interrupted turn.
      // Act as the terminal user only for that state and the original first ID.
      const latest = (await terminal.call('thread/read',{threadId,includeTurns:true})).thread
      if (latest.status.type === 'idle' && latest.turns.at(-1)?.status === 'interrupted') {
        const {data} = await terminal.call('thread/queue/list',{threadId})
        if (data[0]?.id === firstId) {
          assert.equal(data[1]?.id, queuedId)
          await terminal.call('thread/queue/start', {threadId, queuedSubmissionId:firstId})
          console.log('Native terminal resumed the paused queue after its previous writer was interrupted')
        }
      }
      await until(() => requests.some(r => r.prompt === afterMove), 'first transferred queue entry to start on the shared server')
      const {data:[live]} = await terminal.call('thread/turns/list',{threadId,limit:1,sortDirection:'desc',itemsView:'summary'})
      assert.equal(live.status, 'inProgress')
      const item = (await list()).find(entry => entry.id === queuedId)
      assert.deepEqual([item?.canSteer,item?.turnId], [true,live.id])
      const steer = {method:'dsh/threadQueue/steer',params:{threadId,itemId:queuedId,expectedTurnId:live.id}}
      assert.deepEqual(await desktop.call(steer), {steered:true})
      assert.deepEqual(await desktop.call(steer), {steered:true})
      heldShared.resolve()
      const turns = async () => (await terminal.call('thread/read',{threadId,includeTurns:true})).thread.turns
      await until(async () => (await turns()).some(turn => turn.id === live.id && turn.status === 'completed'), 'shared turn to finish')
      assert.deepEqual((await turns()).flatMap(turn => turn.items.filter(i => i.type === 'userMessage' &&
        i.content.some(part => part.text === movedSteer)).map(() => turn.id)), [live.id])
      assert.equal(requests.filter(r => r.prompt === afterMove).length, 1)
      assert.equal(requests.filter(r => r.prompt === movedSteer).length, 1)
      assert.deepEqual(await list(), [])
      console.log('PASS  The same XW stream followed the native queue onto the shared server and steered its pending message into the active turn exactly once')
    } finally {
      heldNative.resolve()
      heldShared.resolve()
      try { await Promise.all([terminal.close(), domain.close()]) } finally { await service.stop() }
    }
  }

  async function verify({binary, env, threadId, owner, lines}) {
    const hostRoot = resolve(import.meta.dirname, '../../xw-code-host')
    const vendor = resolve(import.meta.dirname, '../../xw-code-web/app/src/vendor')
    const {build} = createRequire(join(hostRoot,'package.json'))('esbuild')
    const outfile = join(env.CODEX_HOME,'host-queue-domain.cjs')
    await build({entryPoints:[join(hostRoot,'src/codex-domain.mjs')], bundle:true, outfile, platform:'node', format:'cjs', alias:{
      '@dsh-remote/client-core':join(vendor,'client-core/codex-client.ts'), '@dsh-remote/protocol':join(vendor,'protocol/index.ts'),
    }})
    const {CodexRemoteDomain} = await import(pathToFileURL(outfile))
    await withNativeCodex(binary, async observer => {
      // Two OS processes share only a private test profile. The first one keeps
      // the already-completed, seeded thread open throughout all assertions.
      await assert.rejects(observer(2, 'thread/resume', {threadId, excludeTurns:true}), /active writer/i)
      const queue = params => observer(3, 'thread/queue/add', {threadId, ...params})
      const list = () => observer(4, 'thread/queue/list', {threadId})
      const readTurns = async () => (await owner('thread/read', {threadId, includeTurns:true})).thread.turns
      const inTurn = (turn, text) => turn.items?.some(item => item.type === 'userMessage' && item.content?.some(part => part.text === text))
      const waitForCompletion = text => until(async () =>
        (await readTurns()).some(turn => turn.status === 'completed' && inTurn(turn, text)), text)
      const idle = {clientUserMessageId:randomUUID(), input:textInput(idlePrompt)}
      const added = await queue(idle)
      assert.equal(added.queuedSubmission.clientUserMessageId, idle.clientUserMessageId)
      assert.ok(added.queuedSubmission.id)
      await waitForCompletion(idlePrompt)
      assert.equal(requests.filter(request => request.prompt === idlePrompt).length, 1)

      const {turn} = await owner('turn/start', {threadId, input:textInput(activePrompt)})
      try {
        await until(() => requests.some(request => request.prompt === activePrompt), 'active native turn')
        const submission = {
          clientUserMessageId:randomUUID(),
          input:[...textInput('Pending draft before editing'), {type:'image', url:'data:image/png;base64,' + photoBase64}],
        }
        const {queuedSubmission} = await queue(submission)
        assert.equal(queuedSubmission.clientUserMessageId, submission.clientUserMessageId)
        // A second App Server can see the queue on disk, but cannot send to
        // the in-memory turn on the first one, even with the exact turn ID.
        await assert.rejects(observer(8, 'turn/steer', {
          threadId, expectedTurnId:turn.id, clientUserMessageId:submission.clientUserMessageId,
          input:submission.input,
        }), /thread not found|unknown thread|not loaded|active writer|no active turn/i)
        await assert.rejects(observer(9, 'thread/queue/start', {
          threadId, queuedSubmissionId:queuedSubmission.id,
        }), /resume the thread before starting a queued message|active writer/i)
        const duplicate = await queue(submission)
        const duplicateId = duplicate.queuedSubmission.id
        const {data} = await list()
        assert.ok(data.some(item => item.id === queuedSubmission.id))
        if (duplicateId !== queuedSubmission.id) {
          // Current native servers do not deduplicate by clientUserMessageId.
          // Remove only our duplicate, before releasing the owner's held turn.
          assert.ok(data.some(item => item.id === duplicateId))
          await observer(5, 'thread/queue/delete', {threadId, queuedSubmissionId:duplicateId})
          console.log('Native queue/add accepted a duplicate clientUserMessageId as a separate message')
        }
        // Edit through the second App Server while the first still owns the turn.
        const editor = new CodexRemoteDomain({enabled:true,dataDir:env.CODEX_HOME}, {warn(){}})
        editor.available = true
        let sequence = 100
        editor.appServer = {isReady:() => true, call:(method, params) => observer(sequence++, method, params)}
        const peer = editor.createPeer({connectionId:'editor',peerDeviceId:'editor'}, async () => {})
        const params = {threadId, itemId:queuedSubmission.id}
        const draft = await peer.call({method:'dsh/threadQueue/readEdit', params})
        assert.equal(draft.text, submission.input[0].text)
        assert.equal(draft.imageCount, 1)
        const update = {method:'dsh/threadQueue/update', params:{...params, text:photoPrompt, revision:draft.revision}}
        assert.deepEqual(await peer.call(update), {updated:true})
        await assert.rejects(peer.call(update), {code:'CODEX_QUEUE_CHANGED'})
        const edited = (await list()).data
        assert.deepEqual(edited.map(item => item.id), [queuedSubmission.id])
        assert.equal(edited[0].clientUserMessageId, submission.clientUserMessageId)
        assert.equal(edited[0].input[1].url, submission.input[1].url)
        assert.equal((await readTurns()).find(item => item.id === turn.id)?.status, 'inProgress')
        assert.equal(requests.some(request => request.prompt === photoPrompt), false)
        await withNativeCodex(binary, async stable => {
          // A future release may graduate this API. Either outcome is useful to report.
          try {
            const probe = await stable(2, 'thread/queue/add', {threadId, clientUserMessageId:randomUUID(), input:textInput('Check stable API support')})
            await observer(6, 'thread/queue/delete', {threadId, queuedSubmissionId:probe.queuedSubmission.id})
            console.log('Native queue/add accepted without experimentalApi')
          } catch (error) {
            assert.match(error.message, /experimental|method not found|unknown (?:variant|method)/i)
            console.log('Native queue/add requires experimentalApi')
          }
        }, {env, experimentalApi:false})
      } finally { releaseModel() }
      await waitForCompletion(photoPrompt)
      assert.equal(requests.some(request => request.prompt === 'Pending draft before editing'), false)
      assert.deepEqual(requests.filter(request => request.prompt === photoPrompt), [{prompt:photoPrompt, photo:true}])
      assert.equal((await list()).data.length, 0)
      await assert.rejects(observer(7, 'thread/resume', {threadId, excludeTurns:true}), /active writer/i)
      console.log('PASS  An independent native writer persisted the question reply and processed the queued photo on its original thread')
    }, {env})
    const domain = new CodexRemoteDomain({enabled:true,dataDir:env.CODEX_HOME}, {warn(){}})
    domain.available = true
    let steerCalls = 0
    domain.appServer = {isReady:() => true, async call(method, params) {
      const result = await owner(method, params)
      if (method === 'turn/steer') {
        steerCalls++
        throw new Error('Simulated lost native steer acknowledgement')
      }
      return result
    }}
    const phone = domain.createPeer({connectionId:'phone',peerDeviceId:'phone'}, async () => {})
    const completed = new Set()
    const owners = new Map()
    const observe = line => {
      const event = JSON.parse(line)
      if (event.id !== undefined || event.params?.threadId !== threadId || !event.method) return
      // Native idle status clears ownership before turn/completed. Observe the
      // actual route after the native user item arrives, while the turn is active.
      if (event.method === 'item/completed' && event.params.item?.type === 'userMessage') {
        owners.set(event.params.turnId, domain.turnOwners.get(threadId))
      }
      if (event.method === 'turn/completed') completed.add(event.params.turn.id)
      void domain.handleInbound({...event,kind:'notification'})
    }
    const previousHome = process.env.CODEX_HOME
    process.env.CODEX_HOME = env.CODEX_HOME
    lines.on('line',observe)
    try {
      await phone.openStream({streamId:'phone-stream',threadId})
      const submit = (text, followUpBehavior) => phone.call({method:'dsh/submitInput',params:{
        threadId, clientUserMessageId:randomUUID(), input:textInput(text), followUpBehavior,
      }})
      const list = () => phone.call({method:'dsh/threadQueue/list',params:{threadId}})
      assert.equal((await submit(hostPrompt)).status,'started')
      await until(() => requests.some(r => r.prompt === hostPrompt),'Host-owned held turn')
      assert.equal((await submit(steerPrompt,'queue')).status,'queued')
      const {data:[pending]} = await owner('thread/queue/list', {threadId})
      await owner('thread/queue/update', {threadId, queuedSubmissionId:pending.id,
        input:pending.input, responsesapiClientMetadata:{source:'native-queue-test'}})
      const [item] = (await list()).items
      assert.equal(item.canSteer,true)
      const steer = {method:'dsh/threadQueue/steer',params:{threadId,itemId:item.id,expectedTurnId:item.turnId}}
      await assert.rejects(phone.call(steer), {code:'CODEX_SUBMIT_UNCONFIRMED'})
      await assert.rejects(phone.call(steer), {code:'CODEX_SUBMIT_UNCONFIRMED'})
      assert.equal((await list()).items.length,1)
      assert.equal((await submit(followUp,'queue')).status,'queued')
      releaseHost()
      await until(() => completed.size === 2,'both original and auto-drained completion notifications')
      assert.equal(requests.filter(r => r.prompt === steerPrompt).length,1)
      assert.equal(requests.filter(r => r.prompt === followUp).length,1)
      assert.deepEqual(await phone.call(steer),{steered:true})
      assert.equal(steerCalls,1)
      assert.equal((await list()).items.length,0)
      const turns = (await owner('thread/read',{threadId,includeTurns:true})).thread.turns
      assert.ok(turns.find(t => t.id === item.turnId)?.items.some(i => i.type === 'userMessage' && i.content.some(b => b.text === steerPrompt)))
      const queued = turns.find(t => t.items.some(i => i.type === 'userMessage' && i.content.some(b => b.text === followUp)))
      assert.ok(queued)
      assert.deepEqual(owners.get(queued.id), {connectionId:'phone',peerDeviceId:'phone',turnId:queued.id})
      console.log('PASS  XW steered once and routed the auto-started follow-up to its submitting phone')
      await verifyMovedThread(binary, env, CodexRemoteDomain)
    } finally {
      releaseHost()
      lines.off('line',observe)
      if (previousHome === undefined) delete process.env.CODEX_HOME
      else process.env.CODEX_HOME = previousHome
    }
  }
  return {observeModel, verify}
}
