import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { RpcError } from '../vendor/ds-harness-remote/dist/safe-error.js'

const id = z.string().min(1).max(256)
const option = z.object({ label: z.string().min(1).max(4096), description: z.string().max(8192).default('') })
const question = z.object({
  id, header: z.string().max(2048), question: z.string().min(1).max(16384),
  isOther: z.boolean().default(false), isSecret: z.boolean().default(false),
  options: z.array(option).max(64).nullish(),
})
const nativeRequest = z.object({ threadId: id, turnId: id, itemId: id, questions: z.array(question).min(1).max(16) })
const answerRequest = z.object({
  threadId: id, handle: z.string().uuid(),
  answers: z.array(z.object({ id, value: z.string().max(16384) }).strict()).max(16),
}).strict()

// Request IDs are scoped to the particular JSON-RPC transport. Never accept
// native IDs or arbitrary response payloads from a remote device.
export class CodexQuestions {
  pending = new Map()

  async receive(server, message) {
    const parsed = nativeRequest.safeParse(message.params)
    if (!parsed.success || new Set(parsed.data.questions.map(q => q.id)).size !== parsed.data.questions.length ||
        Buffer.byteLength(JSON.stringify(parsed.data)) > 64000 || this.pending.size >= 128) {
      await server.respondError(message.id, -32602, 'Unsupported question payload.')
      return false
    }
    const handle = randomUUID()
    this.pending.set(handle, { ...parsed.data, handle, server, upstreamId: message.id })
    return true
  }

  list(server, threadId, canAnswer) {
    return [...this.pending.values()].filter(q => q.server === server && q.threadId === threadId)
      .map(q => ({ handle: q.handle, questions: q.questions, canAnswer: canAnswer(q.turnId) }))
  }

  has(server, threadId) {
    return [...this.pending.values()].some(q => q.server === server && q.threadId === threadId)
  }

  clear(server, matches) {
    let changed = false
    for (const [handle, request] of this.pending) {
      if (request.server === server && matches(request)) {
        this.pending.delete(handle)
        changed = true
      }
    }
    return changed
  }

  async answer(server, params, canAnswer) {
    const parsed = answerRequest.safeParse(params)
    if (!parsed.success) throw new RpcError('INVALID_MESSAGE', '回答格式无效。')
    const { threadId, handle, answers } = parsed.data
    const request = this.pending.get(handle)
    if (!request || request.threadId !== threadId || request.server !== server || request.sending) {
      throw new RpcError('CODEX_QUESTION_EXPIRED', '问题已处理或已失效。')
    }
    if (!canAnswer(request.turnId)) throw new RpcError('CODEX_TURN_OWNED', '请先接管这轮会话的输入。')
    const entries = new Map(answers.map(a => [a.id, a.value.trim()]))
    if (entries.size !== request.questions.length || entries.size !== answers.length ||
        request.questions.some(q => !entries.has(q.id) || (entries.get(q.id) && q.options?.length && !q.isOther &&
          !q.options.some(o => o.label === entries.get(q.id))))) {
      throw new RpcError('INVALID_MESSAGE', '回答与当前问题不匹配。')
    }
    request.sending = true
    try {
      const result = Object.fromEntries([...entries].map(([id, value]) => [id, { answers: value ? [value] : [] }]))
      await server.respond(request.upstreamId, { answers: result })
      this.pending.delete(handle)
    } finally {
      request.sending = false
    }
  }
}
