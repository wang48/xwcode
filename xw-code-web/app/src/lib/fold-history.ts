/**
 * Fold a Harness session history page (or a V3 stream snapshot) into the flat
 * `ChatMessage[]` the UI renders.
 *
 * Ported from the MIT VS Code client (`apps/vscode/src/remote.ts` `foldHistory`)
 * and adapted to this app's frozen `ChatMessage` contract:
 *   - messages carry an `id` derived from the event seq (stable for a session),
 *   - `createdAt` comes from the Harness event time,
 *   - assistant `reasoning` (thinking) text is kept in the dedicated `reasoning`
 *     field so the UI can render it collapsed, never mixed into `text`,
 *   - tool rows carry the desktop-style card/input/output/error fields.
 *
 * Rules:
 *   - `user/message`: flush the pending assistant stream; if the event is a
 *     Host notification (`source.kind` starts with `subagent`, e.g.
 *     `subagent-settled`) emit a `role: 'notice'` row instead of a user row:
 *     `noticeKind`/`noticeSummary`/`senderId` from `source`, `text` = the
 *     subagent's final markdown after removing the duplicated summary and the
 *     `Its closing message:` separator. Otherwise append the user text blocks;
 *   - `assistant/message`: flush the stream, then append the message's text
 *     blocks and its `reasoning`/`thinking` content blocks; a message with only
 *     reasoning still produces a `role: 'assistant'`, `text: ''` entry;
 *   - `assistant/chunk`: `text-delta` and `reasoning-delta` accumulate into two
 *     separate buffers; the buffers are flushed together as one assistant
 *     message when the next non-chunk event arrives (`text` = visible answer,
 *     `reasoning` = thinking). A chunk run that only produced reasoning flushes
 *     a reasoning-only assistant message;
 *   - `tool/call`: flush the stream, then insert a `tool` row (state running)
 *     carrying `toolCard` / `toolDetail` / `toolInput`;
 *   - `tool/result`: flush the stream, then update the matching `tool/call` row
 *     by `callId` with state/output/error/card; unknown call ids insert a new
 *     row;
 *   - unknown event types are ignored.
 */
import { turnFailureNotice } from './turn-failure.js'
import { codexAssistantContent } from './codex-question-reply.js'
import type { HarnessHistoryEntry, HarnessSessionEvent } from '@dsh-remote/client-core'
import {
  dshUserMessageText,
  hostMessageId,
  messageContentReasoning,
  messageContentText,
  messageAttachments,
  messageTurnStep,
  messageUsage,
  noticeFields,
  toolCallFields,
  toolResultFields,
  type ToolView,
} from './message-fields.js'
import type { ChatMessage } from './types.js'

/**
 * @param entries history entries as returned by `HarnessAlphaClient.sessionHistory`
 * @param sessionId used as the message id namespace (ids must only be unique per session)
 */
export function foldHistory(entries: HarnessHistoryEntry[], sessionId = '', codexQuestionItems?: Record<string, unknown>,
  userText = dshUserMessageText): ChatMessage[] {
  const messages: ChatMessage[] = []
  const failures = new Set<string>()
  const toolRows = new Map<string, number>()
  const idPrefix = sessionId.length > 0 ? `${sessionId}:` : ''
  let textStream = ''
  let reasoningStream = ''
  let streamSeq = 0
  let streamTime: number | undefined
  let firstStreamTime: number | undefined
  let turnStartedAt: number | undefined
  let turnFirstRow = 0
  let streamTurn: number | undefined
  let streamStep: number | undefined

  const flushStream = (): void => {
    if (textStream.length === 0 && reasoningStream.length === 0) return
    messages.push({
      id: `${idPrefix}s${streamSeq}`,
      role: 'assistant',
      // Reasoning-only chunk runs intentionally keep `text: ''`; the UI renders
      // the reasoning block collapsed and the answer stays empty.
      text: textStream,
      ...(reasoningStream.length === 0 ? {} : { reasoning: reasoningStream }),
      ...(firstStreamTime === undefined ? {} : { createdAt: firstStreamTime }),
      ...(streamTime === undefined ? {} : { completedAt: streamTime }),
      ...(streamTurn === undefined ? {} : { turn: streamTurn }),
      ...(streamStep === undefined ? {} : { step: streamStep }),
    })
    textStream = ''
    reasoningStream = ''
    streamTurn = undefined
    streamStep = undefined
    streamTime = undefined
    firstStreamTime = undefined
  }

  for (const entry of entries) {
    const event: HarnessSessionEvent = entry.event
    const data = isRecord(event.data) ? event.data : {}
    const createdAt = typeof event.time === 'number' ? { createdAt: event.time } : {}
    if (event.type === 'turn/start') {
      flushStream()
      turnStartedAt = createdAt.createdAt
      turnFirstRow = messages.length
      continue
    }
    if (event.type === 'turn/end') {
      flushStream()
      for (let index = messages.length - 1; index >= turnFirstRow; index--) {
        const message = messages[index]!
        if (message.role === 'user') break
        if (message.role === 'notice') continue
        if (turnStartedAt !== undefined) message.turnStartedAt = turnStartedAt
        if (createdAt.createdAt !== undefined) message.turnCompletedAt = createdAt.createdAt
        break
      }
      const notice = turnFailureNotice(sessionId, event.seq, data.reason, event.time)
      if (notice && !failures.has(notice.id)) {
        failures.add(notice.id)
        messages.push({ ...notice, ...createdAt, turnCompletedAt: createdAt.createdAt })
      }
      turnStartedAt = undefined
      turnFirstRow = messages.length
      continue
    }
    if (event.type === 'user/message') {
      // Subagent settle notifications are stored as `user/message` with a
      // `source.kind: 'subagent-*'`; they are Host notices, not user turns.
      const notice = noticeFields(data)
      if (notice !== undefined) {
        flushStream()
        messages.push({
          id: `${idPrefix}n${event.seq}`,
          role: 'notice',
          text: notice.text,
          noticeKind: notice.noticeKind,
          ...(notice.noticeSummary === undefined ? {} : { noticeSummary: notice.noticeSummary }),
          ...(notice.senderId === undefined ? {} : { senderId: notice.senderId }),
          ...createdAt,
        })
        continue
      }
      const text = userText(data)
      const attachments = messageAttachments(data)
      if (text.length > 0 || attachments.length > 0) {
        flushStream()
        // A legacy Codex virtual event may be dated at the time the history
        // was read. Only the explicit Host timestamp is reliable for a prompt.
        const sentAt = sessionId.startsWith('codex:') ? data.sentAt : event.time
        messages.push({
          id: hostMessageId(data) ?? `${idPrefix}e${event.seq}`,
          role: 'user',
          text,
          ...(attachments.length ? {attachments} : {}),
          ...(typeof sentAt === 'number' && sentAt > 0 && Number.isFinite(sentAt) ? { createdAt: sentAt } : {}),
        })
      }
      continue
    }
    if (event.type === 'assistant/message') {
      let text = messageContentText(data)
      let reasoning = messageContentReasoning(data)
      // A durable assistant message often repeats the deltas immediately before it.
      const repeatsStream = (text !== '' && text === textStream) || (reasoning !== '' && reasoning === reasoningStream)
      if (repeatsStream) {
        text ||= textStream
        reasoning ||= reasoningStream
        textStream = ''
        reasoningStream = ''
        streamTime = undefined
        firstStreamTime = undefined
      } else flushStream()
      const id = hostMessageId(data) ?? `${idPrefix}e${event.seq}`
      const content = codexQuestionItems && Object.hasOwn(codexQuestionItems, id)
        ? codexAssistantContent(text, codexQuestionItems[id], id) : { text }
      if (content.text.length === 0 && reasoning.length === 0) continue
      const usage = messageUsage(data)
      const { turn, step } = messageTurnStep(data)
      const phase = isRecord(data.message) ? data.message.phase : data.phase
      messages.push({
        id,
        role: 'assistant',
        ...(phase === 'commentary' || phase === 'final_answer' ? { assistantPhase: phase } : {}),
        ...content,
        ...(reasoning.length === 0 ? {} : { reasoning }),
        ...(usage === undefined ? {} : { usage }),
        ...createdAt,
        ...(typeof event.time === 'number' ? { completedAt: event.time } : {}),
        ...(turn === undefined ? {} : { turn }),
        ...(step === undefined ? {} : { step }),
      })
      continue
    }
    if (event.type === 'assistant/chunk') {
      const chunk = isRecord(data.chunk) ? data.chunk : {}
      if (typeof chunk.text !== 'string' || chunk.text.length === 0) continue
      if (chunk.type === 'text-delta') {
        if (textStream.length === 0 && reasoningStream.length === 0) {
          streamSeq = event.seq
          const { turn, step } = messageTurnStep(data)
          streamTurn = turn
          streamStep = step
        }
        textStream += chunk.text
      } else if (chunk.type === 'reasoning-delta') {
        if (textStream.length === 0 && reasoningStream.length === 0) {
          streamSeq = event.seq
          const { turn, step } = messageTurnStep(data)
          streamTurn = turn
          streamStep = step
        }
        reasoningStream += chunk.text
      } else {
        // Other chunk kinds (`tool-call-delta`, usage, ...) are not transcript text.
        continue
      }
      if (typeof event.time === 'number') {
        firstStreamTime ??= event.time
        streamTime = event.time
      }
      continue
    }
    if (event.type === 'tool/call') {
      flushStream()
      const fields = toolCallFields(data, toolView(entry, 'call'))
      const { turn, step } = messageTurnStep(data)
      const message: ChatMessage = {
        id: `${idPrefix}t${event.seq}`,
        role: 'tool',
        text: fields.name,
        ...createdAt,
        toolState: 'running',
        ...(fields.callId === undefined ? {} : { toolCallId: fields.callId }),
        ...(fields.kind === undefined ? {} : { toolKind: fields.kind }),
        ...(fields.card === undefined ? {} : { toolCard: fields.card }),
        ...(fields.detail === undefined ? {} : { toolDetail: fields.detail }),
        ...(fields.input === undefined ? {} : { toolInput: fields.input }),
        ...(turn === undefined ? {} : { turn }),
        ...(step === undefined ? {} : { step }),
      }
      messages.push(message)
      if (fields.callId !== undefined) toolRows.set(fields.callId, messages.length - 1)
      continue
    }
    if (event.type === 'tool/result') {
      flushStream()
      const fields = toolResultFields(data, toolView(entry, 'result'))
      const { turn, step } = messageTurnStep(data)
      const row = fields.callId === undefined ? undefined : toolRows.get(fields.callId)
      if (row !== undefined) {
        const existing = messages[row]!
        messages[row] = {
          ...existing,
          // A result view usually carries the final title; otherwise keep the
          // call-time label instead of blanking the row.
          text: fields.name === 'Tool' ? existing.text : fields.name,
          toolState: fields.state,
          ...(fields.kind === undefined ? {} : { toolKind: fields.kind }),
          ...(fields.card === undefined ? {} : { toolCard: fields.card }),
          ...(fields.output === undefined ? {} : { toolOutput: fields.output }),
          ...(fields.error === undefined ? {} : { toolError: fields.error }),
          ...(turn === undefined ? {} : { turn }),
          ...(step === undefined ? {} : { step }),
        }
        continue
      }
      messages.push({
        id: `${idPrefix}r${event.seq}`,
        role: 'tool',
        text: fields.name,
        ...createdAt,
        toolState: fields.state,
        ...(fields.callId === undefined ? {} : { toolCallId: fields.callId }),
        ...(fields.kind === undefined ? {} : { toolKind: fields.kind }),
        ...(fields.card === undefined ? {} : { toolCard: fields.card }),
        ...(fields.output === undefined ? {} : { toolOutput: fields.output }),
        ...(fields.error === undefined ? {} : { toolError: fields.error }),
        ...(turn === undefined ? {} : { turn }),
        ...(step === undefined ? {} : { step }),
      })
      continue
    }
    // Unknown event types (turn/start, turn/end, session metadata, approvals, ...)
    // are not part of the folded transcript and are ignored here.
  }
  flushStream()
  return messages
}

function toolView(entry: HarnessHistoryEntry, expected: 'call' | 'result'): ToolView | undefined {
  const view = entry.view
  if (view === undefined || view.for !== expected) return undefined
  return view
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
