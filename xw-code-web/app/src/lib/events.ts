/**
 * Translate Harness mux frames (`HarnessAlphaClient`'s `onFrame` payloads) into
 * the UI's frozen `ChatEvent` union.
 *
 * Frame payload types produced by the vendored client-core:
 *   session/event      { sessionId, event: HarnessSessionEvent, view? }
 *   session/projection { sessionId, key, value, seq? }
 *   approval/requested | approval/resolved | question/requested | question/resolved
 *   stream/closed      { reason, error }
 *
 * Mapping:
 *   user/message       -> message/added (role user), or role 'notice' when the
 *                         event carries a `source.kind: 'subagent-*'` Host
 *                         notification (subagent settle): noticeKind/
 *                         noticeSummary/senderId + markdown body in text
 *   assistant/message  -> message/added (role assistant, with `reasoning` when
 *                         the message carries a reasoning block), or
 *                         assistant/done when everything it contains was already
 *                         streamed as deltas. Final `text` never mixes reasoning.
 *   assistant/chunk    -> assistant/delta (kind 'text' for text-delta, kind
 *                         'reasoning' for reasoning-delta; other kinds dropped)
 *   tool/call          -> message/added (role tool, state running) with
 *                         toolCard/toolDetail/toolInput
 *   tool/result        -> message/updated (existing tool row) or message/added,
 *                         carrying toolOutput/toolError/toolCard
 *   turn/start         -> session/updated { running: true }
 *   turn/end           -> session/updated { running: false } + assistant/done
 *   session/projection -> session/updated { title } for a title key;
 *                         usage/updated for tokenUsage/sessionStats/
 *                         contextPressure projections (merged per session)
 *   stream/closed      -> error
 *
 * Deliberately ignored in this version (documented limitation): approval and
 * question frames, other projections (model/todos), and
 * `surfaceOp: replace` history rewrites — the latter would require re-folding a
 * paginated history snapshot, which this app does not do while a session is
 * open.
 */
import { turnFailureNotice } from './turn-failure.js'
import { isDshQuotaFailure } from './account-quota.js'
import { harnessTitle } from './session-models.js'
import { sessionBackendFromId } from './agent-backends.js'
import type { HarnessClientFrame, HarnessHistoryEntry, HarnessSessionEvent } from '@dsh-remote/client-core'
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
import type { ChatEvent, ChatMessage, ContextPressure, SessionStats, TokenUsage } from './types.js'
import {
  readContextPressure,
  readSessionStats,
  readTokenUsage,
  usageChunkContextTokens,
  usageFromParts,
} from './usage.js'

export class MuxFrameMapper {
  /** Assistant text streamed as deltas, to reconcile the final message. */
  private readonly streamedText = new Map<string, string>()
  /** Assistant reasoning (thinking) streamed as deltas, kept apart from text. */
  private readonly streamedReasoning = new Map<string, string>()
  private readonly turnStarts = new Map<string, number>()
  private readonly recentWalletFailures: string[] = []
  /** Tool row (full message) per `${sessionId}\0${callId}` so a result can update it. */
  private readonly toolMessages = new Map<string, ChatMessage>()
  /** Accumulated usage projections per session (merged into usage/updated). */
  private readonly usageParts = new Map<string, {
    tokenUsage?: TokenUsage
    sessionStats?: SessionStats
    contextPressure?: ContextPressure
  }>()
  /** Latest context size from live usage chunks, per session. */
  private readonly usageContext = new Map<string, number>()

  map(frame: HarnessClientFrame): ChatEvent[] {
    const payload = frame.payload
    const type = typeof payload.type === 'string' ? payload.type : ''
    if (type === 'session/event') return this.sessionEvent(payload)
    if (type === 'session/projection') return this.projection(payload)
    if (type === 'stream/closed') return [errorEvent(payload)]
    // approval/requested, approval/resolved, question/requested,
    // question/resolved: no approval/question UI in this version.
    return []
  }

  /** Forget per-session reconciliation state (on session switch / disconnect). */
  reset(sessionId?: string): void {
    if (sessionId === undefined) {
      this.streamedText.clear()
      this.streamedReasoning.clear()
      this.turnStarts.clear()
      this.recentWalletFailures.length = 0
      this.toolMessages.clear()
      this.usageParts.clear()
      this.usageContext.clear()
      return
    }
    this.streamedText.delete(sessionId)
    this.streamedReasoning.delete(sessionId)
    this.turnStarts.delete(sessionId)
    this.usageParts.delete(sessionId)
    this.usageContext.delete(sessionId)
    const prefix = `${sessionId}\0`
    for (const key of [...this.toolMessages.keys()]) {
      if (key.startsWith(prefix)) this.toolMessages.delete(key)
    }
  }

  private sessionEvent(payload: Record<string, unknown>): ChatEvent[] {
    const sessionId = typeof payload.sessionId === 'string' ? payload.sessionId : ''
    const event = isRecord(payload.event) ? payload.event as unknown as HarnessSessionEvent : undefined
    if (sessionId.length === 0 || event === undefined || typeof event.type !== 'string') return []
    const data = isRecord(event.data) ? event.data : {}
    const view = toolView(payload)
    const entry: HarnessHistoryEntry = {
      event,
      ...(view === undefined ? {} : { view }),
    }
    switch (event.type) {
      case 'session/title': {
        const title = harnessTitle(data)
        return title ? [{ type: 'session/updated', sessionId, title, titleSeq: event.seq }] : []
      }
      case 'user/message':
        return this.userMessage(sessionId, event, entry)
      case 'assistant/message':
        return this.assistantMessage(sessionId, entry)
      case 'assistant/chunk':
        return this.assistantChunk(sessionId, event, data)
      case 'tool/call':
        return this.toolCall(sessionId, event, entry)
      case 'tool/result':
        return this.toolResult(sessionId, event, entry)
      case 'turn/start':
        this.clearStream(sessionId)
        if (typeof event.time === 'number') this.turnStarts.set(sessionId, event.time)
        else this.turnStarts.delete(sessionId)
        return [{ type: 'session/updated', sessionId, running: true, ...(typeof event.time === 'number' ? { updatedAt: event.time } : {}) }]
      case 'turn/end': {
        this.clearStream(sessionId)
        const start = this.turnStarts.get(sessionId)
        this.turnStarts.delete(sessionId)
        const notice = turnFailureNotice(sessionId, event.seq, data.reason, event.time)
        const walletFailure = this.newWalletFailure(sessionId, event.seq, data.reason)
        return [
          ...(walletFailure ? [{ type: 'quota-invalidated' as const, backend: 'harness' as const }] : []),
          ...(notice ? [{ type: 'message/updated' as const, sessionId, message: notice }] : []),
          { type: 'session/updated', sessionId, running: false, ...(typeof event.time === 'number' ? { updatedAt: event.time } : {}),
            ...(Number.isSafeInteger(event.seq) && { historyRevision: String(event.seq) }) },
          { type: 'assistant/done', sessionId, ...(notice && { failed: true as const }), ...(start === undefined ? {} : { turnStartedAt: start }),
            ...(typeof event.time === 'number' ? { turnCompletedAt: event.time } : {}) },
        ]
      }
      default:
        // Other Harness session events (approvals, queue, attachments, ...) are
        // outside this app's first-version scope.
        return []
    }
  }

  private newWalletFailure(sessionId: string, seq: number, reason: unknown): boolean {
    if (!isRecord(reason) || reason.kind !== 'error' || sessionBackendFromId(sessionId) !== 'harness' ||
        !isDshQuotaFailure(reason.error)) return false
    const key = `${sessionId}\0${seq}`
    if (this.recentWalletFailures.includes(key)) return false
    this.recentWalletFailures.push(key)
    if (this.recentWalletFailures.length > 32) this.recentWalletFailures.shift()
    return true
  }

  private assistantChunk(sessionId: string, event: HarnessSessionEvent, data: Record<string, unknown>): ChatEvent[] {
    const chunk = isRecord(data.chunk) ? data.chunk : {}
    if (chunk.type === 'usage') {
      // Live usage chunks carry the current context size and are the only
      // context-size source on Host 0.6.4 (it has no contextPressure
      // projection). Cache it and publish a footer update.
      const contextTokens = usageChunkContextTokens(chunk)
      if (contextTokens === undefined) return []
      this.usageContext.set(sessionId, contextTokens)
      return [{
        type: 'usage/updated',
        sessionId,
        usage: usageFromParts({ ...(this.usageParts.get(sessionId) ?? {}), contextTokens }),
      }]
    }
    if (typeof chunk.text !== 'string' || chunk.text.length === 0) return []
    if (chunk.type === 'text-delta') {
      this.appendStream(sessionId, 'text', chunk.text)
      return [{ type: 'assistant/delta', sessionId, text: chunk.text, kind: 'text' }]
    }
    if (chunk.type === 'reasoning-delta') {
      this.appendStream(sessionId, 'reasoning', chunk.text)
      return [{ type: 'assistant/delta', sessionId, text: chunk.text, kind: 'reasoning' }]
    }
    // `tool-call-delta` and other chunk kinds are not transcript text.
    return []
  }

  private userMessage(sessionId: string, event: HarnessSessionEvent, entry: HarnessHistoryEntry): ChatEvent[] {
    // Subagent settle notifications arrive as `user/message` with a
    // `source.kind: 'subagent-*'`; render them as a notice card, not a user
    // bubble (they must not take part in the assistant delta reconciliation).
    const notice = noticeFields(entry.event.data)
    if (notice !== undefined) {
      const message: ChatMessage = {
        id: `${sessionId}:n${event.seq}`,
        role: 'notice',
        text: notice.text,
        noticeKind: notice.noticeKind,
        ...(notice.noticeSummary === undefined ? {} : { noticeSummary: notice.noticeSummary }),
        ...(notice.senderId === undefined ? {} : { senderId: notice.senderId }),
        ...(typeof event.time === 'number' ? { createdAt: event.time } : {}),
      }
      return [{ type: 'message/added', sessionId, message }]
    }
    const text = sessionBackendFromId(sessionId) === 'harness'
      ? dshUserMessageText(event.data) : messageContentText(event.data)
    const attachments = messageAttachments(event.data)
    if (!text.length && !attachments.length) return []
    const message = historyMessage(sessionId, entry, 'user', text, '')
    if (attachments.length) message.attachments = attachments
    return [{ type: 'message/added', sessionId, message }]
  }

  private assistantMessage(sessionId: string, entry: HarnessHistoryEntry): ChatEvent[] {
    const text = messageContentText(entry.event.data)
    const reasoning = messageContentReasoning(entry.event.data)
    const streamedText = this.streamedText.get(sessionId) ?? ''
    const streamedReasoning = this.streamedReasoning.get(sessionId) ?? ''
    this.clearStream(sessionId)
    // `assistant/message` carries per-message usage and the current context
    // size (`usage.totalTokens`) — cache it for the footer and publish an
    // update (Host 0.6.4 has no contextPressure projection).
    const usage = messageUsage(entry.event.data)
    const contextTokens = usage?.totalTokens
    const usageEvents: ChatEvent[] = []
    if (contextTokens !== undefined) {
      this.usageContext.set(sessionId, contextTokens)
      usageEvents.push({
        type: 'usage/updated',
        sessionId,
        usage: usageFromParts({ ...(this.usageParts.get(sessionId) ?? {}), contextTokens }),
      })
    }
    // The V3 Host both synthesizes assistant/chunk deltas and emits the durable
    // assistant/message for the same turn. Suppress the message only when every
    // non-empty field it carries was already delivered as deltas; otherwise the
    // final payload is authoritative (e.g. a cleaned-up answer).
    const textAccounted = text.length === 0 || text === streamedText
    const reasoningAccounted = reasoning.length === 0 || reasoning === streamedReasoning
    if (textAccounted && reasoningAccounted) return [{ type: 'assistant/done', sessionId }, ...usageEvents]
    return [
      { type: 'message/added', sessionId, message: historyMessage(sessionId, entry, 'assistant', text, reasoning) },
      { type: 'assistant/done', sessionId },
      ...usageEvents,
    ]
  }

  private toolCall(sessionId: string, event: HarnessSessionEvent, entry: HarnessHistoryEntry): ChatEvent[] {
    const fields = toolCallFields(entry.event.data, viewFor(entry, 'call'))
    const { turn, step } = messageTurnStep(entry.event.data)
    const message: ChatMessage = {
      id: `${sessionId}:t${event.seq}`,
      role: 'tool',
      text: fields.name,
      ...(typeof event.time === 'number' ? { createdAt: event.time } : {}),
      toolState: 'running',
      ...(fields.callId === undefined ? {} : { toolCallId: fields.callId }),
      ...(fields.kind === undefined ? {} : { toolKind: fields.kind }),
      ...(fields.card === undefined ? {} : { toolCard: fields.card }),
      ...(fields.detail === undefined ? {} : { toolDetail: fields.detail }),
      ...(fields.input === undefined ? {} : { toolInput: fields.input }),
      ...(turn === undefined ? {} : { turn }),
      ...(step === undefined ? {} : { step }),
    }
    if (fields.callId !== undefined) this.toolMessages.set(`${sessionId}\0${fields.callId}`, message)
    return [{ type: 'message/added', sessionId, message }]
  }

  private toolResult(sessionId: string, event: HarnessSessionEvent, entry: HarnessHistoryEntry): ChatEvent[] {
    const fields = toolResultFields(entry.event.data, viewFor(entry, 'result'))
    const existing = fields.callId === undefined ? undefined : this.toolMessages.get(`${sessionId}\0${fields.callId}`)
    if (existing !== undefined) {
      const updated: ChatMessage = {
        ...existing,
        // Keep the row's known label unless the Host result view provides a
        // final title; the UI replaces the whole message on message/updated.
        text: fields.name === 'Tool' ? existing.text : fields.name,
        toolState: fields.state,
        ...(fields.kind === undefined ? {} : { toolKind: fields.kind }),
        ...(fields.card === undefined ? {} : { toolCard: fields.card }),
        ...(fields.output === undefined ? {} : { toolOutput: fields.output }),
        ...(fields.error === undefined ? {} : { toolError: fields.error }),
      }
      this.toolMessages.set(`${sessionId}\0${fields.callId!}`, updated)
      return [{ type: 'message/updated', sessionId, message: updated }]
    }
    const added: ChatMessage = {
      id: `${sessionId}:r${event.seq}`,
      role: 'tool',
      text: fields.name,
      ...(typeof event.time === 'number' ? { createdAt: event.time } : {}),
      toolState: fields.state,
      ...(fields.callId === undefined ? {} : { toolCallId: fields.callId }),
      ...(fields.kind === undefined ? {} : { toolKind: fields.kind }),
      ...(fields.card === undefined ? {} : { toolCard: fields.card }),
      ...(fields.output === undefined ? {} : { toolOutput: fields.output }),
      ...(fields.error === undefined ? {} : { toolError: fields.error }),
    }
    return [{ type: 'message/added', sessionId, message: added }]
  }

  private projection(payload: Record<string, unknown>): ChatEvent[] {
    const sessionId = typeof payload.sessionId === 'string' ? payload.sessionId : ''
    const key = typeof payload.key === 'string' ? payload.key : ''
    if (sessionId.length === 0) return []
    if (key === 'permissions' && isRecord(payload.value) && 'currentValue' in payload.value) {
      const preset = payload.value.currentValue
      return [{ type: 'session/permission', sessionId, preset: typeof preset === 'string' ? preset : undefined }]
    }
    if (key === 'title' || key === 'sessionTitle') {
      const title = harnessTitle(payload.value)
      if (title) return [{ type: 'session/updated', sessionId, title, ...(typeof payload.seq === 'number' && { titleSeq: payload.seq }) }]
    }
    if (key === 'tokenUsage' || key === 'sessionStats' || key === 'contextPressure') {
      // Newer Hosts publish footer statistics as projections. Merge the three
      // keys per session and derive the footer contract with the same rules as
      // `RemoteConnection.sessionUsage()`.
      const parts = this.usageParts.get(sessionId) ?? {}
      if (key === 'tokenUsage') {
        const parsed = readTokenUsage(payload.value)
        if (parsed !== undefined) parts.tokenUsage = parsed
      } else if (key === 'sessionStats') {
        const parsed = readSessionStats(payload.value)
        if (parsed !== undefined) parts.sessionStats = parsed
      } else {
        const parsed = readContextPressure(payload.value)
        if (parsed !== undefined) parts.contextPressure = parsed
      }
      this.usageParts.set(sessionId, parts)
      return [{ type: 'usage/updated', sessionId, usage: usageFromParts({ ...parts, contextTokens: this.usageContext.get(sessionId) }) }]
    }
    // Other projections (model / todo / goal) are outside this
    // app's UI scope (model selection is read on demand by `sessionUsage`).
    return []
  }

  private appendStream(sessionId: string, channel: 'text' | 'reasoning', delta: string): void {
    if (channel === 'text') this.streamedText.set(sessionId, (this.streamedText.get(sessionId) ?? '') + delta)
    else this.streamedReasoning.set(sessionId, (this.streamedReasoning.get(sessionId) ?? '') + delta)
  }

  private clearStream(sessionId: string): void {
    this.streamedText.delete(sessionId)
    this.streamedReasoning.delete(sessionId)
  }
}

function toolView(payload: Record<string, unknown>): ToolView | undefined {
  const view = payload.view
  if (!isRecord(view) || (view.for !== 'call' && view.for !== 'result')) return undefined
  return view as unknown as ToolView
}

function viewFor(entry: HarnessHistoryEntry, expected: 'call' | 'result'): ToolView | undefined {
  const view = entry.view
  if (view === undefined || view.for !== expected) return undefined
  return view
}

function errorEvent(payload: Record<string, unknown>): ChatEvent {
  const error = isRecord(payload.error) ? payload.error : undefined
  const message = typeof error?.message === 'string'
    ? error.message
    : typeof payload.reason === 'string'
      ? `The remote stream closed (${payload.reason}).`
      : 'The remote stream closed unexpectedly.'
  return { type: 'error', message }
}

function historyMessage(
  sessionId: string,
  entry: HarnessHistoryEntry,
  role: 'user' | 'assistant',
  text: string,
  reasoning: string,
): ChatMessage {
  const event = entry.event
  const data = event.data
  const usage = role === 'assistant' ? messageUsage(data) : undefined
  const { turn, step } = messageTurnStep(data)
  return {
    // Keep the durable Host message id when present so `setMessageFeedback`
    // can address the message; fall back to a session-scoped synthetic id.
    id: hostMessageId(data) ?? `${sessionId}:e${event.seq}`,
    role,
    text,
    ...(reasoning.length === 0 ? {} : { reasoning }),
    ...(usage === undefined ? {} : { usage }),
    ...(typeof event.time === 'number' ? { createdAt: event.time } : {}),
    ...(typeof event.time === 'number' && role === 'assistant' ? { completedAt: event.time } : {}),
    ...(turn === undefined ? {} : { turn }),
    ...(step === undefined ? {} : { step }),
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
