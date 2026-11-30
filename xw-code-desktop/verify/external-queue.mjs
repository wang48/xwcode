import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { withNativeCodex } from './external-catalog.mjs'
import { modelReceivedPhoto, photoBase64 } from './mobile-image.mjs'

const idlePrompt = 'Queue a message in the idle native window'
const activePrompt = 'Keep the native turn running until the queue has been checked'
const photoPrompt = 'Send the queued photo after the native turn'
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
  async function observeModel(messages) {
    const last = messages.findLast(message => message.role === 'user')
    const prompt = last?.content?.find(item => item.type === 'input_text')?.text
    requests.push({prompt, photo:modelReceivedPhoto(messages)})
    if (prompt === activePrompt) await gate
  }

  async function verify({binary, env, threadId, owner}) {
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
          input:[...textInput(photoPrompt), {type:'image', url:'data:image/png;base64,' + photoBase64}],
        }
        const {queuedSubmission} = await queue(submission)
        assert.equal(queuedSubmission.clientUserMessageId, submission.clientUserMessageId)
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
      assert.deepEqual(requests.filter(request => request.prompt === photoPrompt), [{prompt:photoPrompt, photo:true}])
      assert.equal((await list()).data.length, 0)
      await assert.rejects(observer(7, 'thread/resume', {threadId, excludeTurns:true}), /active writer/i)
      console.log('PASS  An independent native writer processed the idle message and queued photo on its original thread')
    }, {env})
  }
  return {observeModel, verify}
}
