import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { RpcError } from '../vendor/ds-harness-remote/dist/safe-error.js'
import { parseCodexCall } from '../vendor/ds-harness-remote/dist/codex/method-policy.js'
import { submissionHash, withQueueReceipts } from './codex-queue-receipts.mjs'
import { parseReplies, replyPreview } from '../../xw-code-web/app/src/lib/codex-question-envelope.ts'

const id = z.string().min(1).max(256)
const thread = z.object({threadId:id}).strict()
const item = thread.extend({itemId:id}).strict()
const maxEditLength = 256 * 1024
const update = item.extend({
  text:z.string().max(maxEditLength).refine(text => Boolean(text.trim()) && !parseReplies(text)),
  revision:z.string().regex(/^[a-f0-9]{64}$/),
}).strict()
export const queueRequest = z.discriminatedUnion('method', [
  z.object({method:z.literal('dsh/threadQueue/list'), params:thread}).strict(),
  z.object({method:z.literal('dsh/threadQueue/readEdit'), params:item}).strict(),
  z.object({method:z.literal('dsh/threadQueue/update'), params:update}).strict(),
  z.object({method:z.literal('dsh/threadQueue/steer'), params:item.extend({expectedTurnId:id}).strict()}).strict(),
  z.object({method:z.literal('dsh/threadQueue/remove'), params:item}).strict(),
])

export async function readThreadQueue(domain, threadId, {assertCurrent, preview, itemId, firstPage} = {}) {
  const items = new Map()
  const cursors = new Set()
  let cursor
  do {
    assertCurrent?.()
    let response
    try {
      response = await domain.callUpstream('thread/queue/list', {threadId, limit:100, ...(cursor && {cursor})})
    } catch (error) {
      if (!cursor && ['METHOD_NOT_FOUND','METHOD_NOT_ALLOWED'].includes(error.code)) return null
      throw error
    }
    assertCurrent?.()
    if (!Array.isArray(response?.data) || response.data.some(entry =>
      !id.safeParse(entry?.id).success || !Array.isArray(entry.input))) {
      throw new RpcError('CODEX_INVALID_RESPONSE', '无法读取 Codex 消息队列。')
    }
    for (const entry of response.data) {
      if (itemId && itemId === entry.id) return [entry]
      if (!itemId) items.set(entry.id, preview ? preview(entry) : entry)
    }
    if (firstPage) break
    cursor = response.nextCursor
    if (cursor != null && (typeof cursor !== 'string' || !cursor || cursor.length > 4096 ||
        cursors.has(cursor) || cursors.size >= 255)) throw new RpcError('CODEX_INVALID_RESPONSE', 'Codex 消息队列分页无效。')
    if (cursor) cursors.add(cursor)
  } while (cursor)
  return [...items.values()]
}

// Only steer inputs accepted by Remote's normal send policy. A native draft
// can also contain local file paths, mentions or other app-specific context.
export function steerableInput(entry) {
  if (!id.safeParse(entry.clientUserMessageId).success || entry.input.length > 16) return
  const input = []
  for (const block of entry.input) {
    if (block?.type === 'text' && !block.text_elements?.length) {
      input.push({type:'text', text:block.text})
    } else if (block?.type === 'image' && typeof block.url === 'string' && !block.detail) {
      const comma = block.url.indexOf(',')
      const mime = comma >= 0 && /^data:(image\/(?:png|jpeg|webp|gif));base64$/.exec(block.url.slice(0, comma))
      if (!mime) return
      input.push({type:'image', mediaType:mime[1], data:block.url.slice(comma + 1)})
    } else return
  }
  try { return parseCodexCall('turn/steer', {threadId:'_', expectedTurnId:'_', input}).params.input }
  catch { return undefined }
}

export function nativeQueueInput(input) {
  return input.map(block => block.type === 'image'
    ? {type:'image', url:'data:' + block.mediaType + ';base64,' + block.data}
    : block)
}

// Ignore native defaults (e.g. empty text_elements) but never infer a match
// from a preview, the client's UUID alone, or a subset of the attachments.
export function queueInputDigest(entry) {
  const input = steerableInput(entry)
  if (input) return submissionHash(nativeQueueInput(input))
}

// A single plain text block can be replaced without reordering attachments
// or losing any spans. Image paths and metadata never leave the native queue.
function editableBlock(entry) {
  if (!id.safeParse(entry.clientUserMessageId).success || entry.input.length > 16) return
  let text
  for (const block of entry.input) {
    if (block?.type === 'image' || block?.type === 'localImage') continue
    if (text || block?.type !== 'text' || typeof block.text !== 'string' || block.text.length > maxEditLength ||
        (block.text_elements !== undefined && (!Array.isArray(block.text_elements) || block.text_elements.length)) ||
        parseReplies(block.text)) return
    text = block
  }
  return text
}

export function queuePreview(entry, checkInput) {
  let text = ''
  let imageCount = 0
  for (const block of entry.input) {
    if (block?.type === 'text' && typeof block.text === 'string' && text.length < 512) {
      text = (text + (text ? '\n' : '') + block.text.slice(0, 512)).slice(0, 512)
    }
    if (block?.type === 'image' || block?.type === 'localImage') imageCount++
  }
  // Project the IDs before shortening the preview. A long answer or a batch of
  // answers still belongs to the same questions when another client reopens it.
  const block = entry.input.length === 1 && entry.input[0]
  const replies = block?.type === 'text' && typeof block.text === 'string' && block.text.length <= 256 * 1024 && parseReplies(block.text)
  const questionIds = replies && replies.length <= 16 && replies.every(reply => reply.questionItemId.length <= 512)
    ? replies.map(reply => reply.questionItemId) : undefined
  if (questionIds) text = replyPreview(replies).slice(0, 512)
  return {id:entry.id, text, imageCount, canRemove:true, canEdit:Boolean(editableBlock(entry)),
    canSteer:Boolean(checkInput && steerableInput(entry)),
    ...(questionIds && {questionIds})}
}

export const queueItemDigest = entry => submissionHash([entry.clientUserMessageId, entry.input, entry.responsesapiClientMetadata])

// Run under the same writer lock as steer/remove. Refetch immediately before
// updating because another client may have edited or consumed the queued item.
export async function editThreadQueue(domain, {method, params}, assertCurrent, onUpdated) {
  const {threadId, itemId} = params
  const entries = await readThreadQueue(domain, threadId, {assertCurrent, itemId})
  if (entries === null) throw new RpcError('CODEX_QUEUE_UNAVAILABLE', '当前 Codex 版本不支持消息队列。')
  const entry = entries[0]
  if (!entry) throw new RpcError('CODEX_QUEUE_CHANGED', '这条消息已不在队列中，请重新查看队列。')
  const block = editableBlock(entry)
  if (!block) throw new RpcError('CODEX_QUEUE_UNAVAILABLE', '这条排队消息不支持编辑。')
  const revision = submissionHash([threadId, itemId, queueItemDigest(entry)])
  if (method === 'dsh/threadQueue/readEdit') return {text:block.text, revision, imageCount:entry.input.length - 1}
  if (revision !== params.revision) throw new RpcError('CODEX_QUEUE_CHANGED', '这条消息已被修改，请重新打开编辑。')
  const input = entry.input.map(part => part === block ? {...part, text:params.text} : part)
  assertCurrent()
  let result
  try {
    // Omitting responsesapiClientMetadata preserves it on the App Server.
    result = await domain.callUpstream('thread/queue/update', {threadId, queuedSubmissionId:itemId, input})
  } catch (error) {
    if (['METHOD_NOT_FOUND','METHOD_NOT_ALLOWED'].includes(error.code)) {
      throw new RpcError('CODEX_QUEUE_UNAVAILABLE', '当前 Codex 版本不支持编辑排队消息。')
    }
    if (['CODEX_UPSTREAM_ERROR','CODEX_REQUEST_TIMEOUT'].includes(error.code)) {
      throw new RpcError('CODEX_QUEUE_UNCONFIRMED', '未能确认编辑结果，请重新查看队列。')
    }
    throw error
  }
  const saved = result?.queuedSubmission
  if (saved?.id !== itemId || saved.clientUserMessageId !== entry.clientUserMessageId ||
      !isDeepStrictEqual(saved.input, input) ||
      !isDeepStrictEqual(saved.responsesapiClientMetadata ?? null, entry.responsesapiClientMetadata ?? null)) {
    throw new RpcError('CODEX_INVALID_RESPONSE', '未能确认编辑结果，请重新查看队列。')
  }
  onUpdated?.(saved)
  return {updated:true}
}

// Codex may acknowledge turn/steer after XW loses its RPC connection. Its
// eventual userMessage has a server item id AND the original clientId.
// Keep only identifiers and hashes so that event can confirm just this steer.
function withSteers(directory, operation) {
  return withQueueReceipts(directory, db => {
    db.exec(`CREATE TABLE IF NOT EXISTS queue_steers (
      receipt TEXT PRIMARY KEY, event TEXT NOT NULL, turn_id TEXT NOT NULL, item_id TEXT NOT NULL,
      digest TEXT NOT NULL, input_hash TEXT NOT NULL, created INTEGER NOT NULL
    ); CREATE INDEX IF NOT EXISTS queue_steers_event ON queue_steers(event)`)
    return operation(db)
  })
}

export function rememberQueueSteer(directory, receipt, threadId, turnId, entry, input) {
  const digest = queueItemDigest(entry)
  const event = submissionHash([threadId,turnId,entry.clientUserMessageId])
  return withSteers(directory, db => {
    db.prepare('DELETE FROM queue_steers WHERE created < ?').run(Date.now() - 90 * 86400_000)
    db.prepare('INSERT OR REPLACE INTO queue_steers VALUES(?,?,?,?,?,?,?)')
      .run(receipt, event, turnId, entry.id, digest, submissionHash(input), Date.now())
    return {digest, event}
  })
}

export function forgetQueueSteer(directory, receipt) {
  return withSteers(directory, db => db.prepare('DELETE FROM queue_steers WHERE receipt=? RETURNING event').get(receipt)?.event)
}

export function confirmQueueSteer(directory, threadId, turnId, item) {
  if (item?.type !== 'userMessage' || !item.clientId || !Array.isArray(item.content)) return
  const event = submissionHash([threadId,turnId,item.clientId])
  return withSteers(directory, db => {
    const rows = db.prepare('SELECT * FROM queue_steers WHERE event=?').all(event)
    // Native queue/add can accept duplicate client ids. Never remove a draft
    // on the strength of an ambiguous match.
    if (rows.length !== 1) return
    const row = rows[0]
    const input = steerableInput({clientUserMessageId:item.clientId, input:item.content})
    if (!input || submissionHash(input) !== row.input_hash) return
    db.prepare('UPDATE input_receipts SET result=? WHERE id=? AND result IS NULL')
      .run(JSON.stringify({steered:true, digest:row.digest}), row.receipt)
    return row
  })
}

export async function findSteerConfirmation(domain, directory, receipt, threadId, assertCurrent, watch) {
  const record = await withSteers(directory, db => db.prepare('SELECT turn_id, event FROM queue_steers WHERE receipt=?').get(receipt))
  if (!record) return
  watch(record.event)
  let cursor
  // The newest user input is normally on the first page. Never infer delivery
  // from the absence of a message, including older servers without this API.
  for (let page = 0; page < 16; page++) {
    assertCurrent()
    const result = await domain.callUpstream('thread/items/list', {
      threadId, turnId:record.turn_id, sortDirection:'desc', limit:32, ...(cursor && {cursor}),
    }).catch(() => null)
    assertCurrent()
    if (!Array.isArray(result?.data)) return
    for (const entry of result.data) {
      if (entry?.turnId !== record.turn_id) continue
      const confirmed = await confirmQueueSteer(directory, threadId, record.turn_id, entry.item)
      if (confirmed?.receipt === receipt) return {steered:true, digest:confirmed.digest}
    }
    if (typeof result.nextCursor !== 'string' || !result.nextCursor || result.nextCursor === cursor) return
    cursor = result.nextCursor
  }
}
