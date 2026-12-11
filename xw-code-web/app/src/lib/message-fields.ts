/**
 * Defensive extraction of Harness session-event payload fields shared by the
 * history folder (`fold-history.ts`) and the live frame mapper (`events.ts`).
 *
 * The Harness wire format has accumulated several shapes across versions and
 * backends (native agent sessions, streamed assistant chunks, tool call/result
 * projections). These helpers accept every shape seen in the official clients
 * (Android `apps/android/src/state/event-reducer.ts`, VS Code
 * `apps/vscode/src/remote.ts`) and never throw on malformed input: a missing or
 * unexpected field simply yields `undefined`/empty text.
 *
 * Only types are imported here, so the module is pure and can be unit-tested in
 * Node (`scripts/smoke-lib.mjs`).
 */
import { PROMPT_IMAGE_TYPES, type ChatMessage, type MessageUsage } from './types.js'
import { isDshSystemReminderSource, stripDshSystemReminders } from './dsh-system-reminders.js'

/** A history/mux `view` wrapper (`{ for: 'call' | 'result', view }`). */
export interface ToolView {
  for: 'call' | 'result'
  view: unknown
}

export interface ToolCallFields {
  callId?: string
  name: string
  kind?: string
  card?: string
  detail?: string
  /** Serialized tool arguments/input, compact JSON when not already a string. */
  input?: string
  state: 'running'
}

export interface ToolResultFields {
  callId?: string
  name: string
  kind?: string
  card?: string
  /** Tool output text, when the Host persisted any. */
  output?: string
  /** Tool failure message, when the call failed. */
  error?: string
  state: 'completed' | 'failed'
}

/** Visible message text blocks of `user/message` / `assistant/message` data. */
export function messageContentText(data: unknown): string {
  const message = record(record(data)?.message) ?? record(data) ?? {}
  const content = message.content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.flatMap(block => (isRecord(block) && block.type === 'text' && typeof block.text === 'string' ? [block.text] : [])).join('\n')
}

/** Source attribution wins over wording, including when a user pastes an exact copy of a reminder. */
export function dshUserMessageText(data: unknown, preview = false): string {
  const root = record(data)
  const source = record(record(root?.message)?.source) ?? record(root?.source)
  if (isDshSystemReminderSource(source)) return ''
  const text = messageContentText(data)
  return typeof source?.kind === 'string' ? text : stripDshSystemReminders(text, preview && text.endsWith('…'))
}

export function messageAttachments(data: unknown): NonNullable<ChatMessage['attachments']> {
  const message = record(record(data)?.message) ?? record(data)
  if (!Array.isArray(message?.content)) return []
  return message.content.flatMap(block => {
    if (!isRecord(block) || block.type !== 'image') return []
    const ref = record(block.attachment) ?? block
    const mediaType = stringValue(ref.mediaType) ?? stringValue(block.mediaType)
    if (mediaType && !(PROMPT_IMAGE_TYPES as readonly string[]).includes(mediaType)) return []
    const name = stringValue(ref.name) ?? stringValue(block.name) ?? '图片附件'
    const image: NonNullable<ChatMessage['attachments']>[number] = { name }
    if (mediaType && typeof block.data === 'string' && /^[A-Za-z0-9+/]+={0,2}$/.test(block.data)) {
      image.uri = 'data:' + mediaType + ';base64,' + block.data
    } else if (typeof ref.attachmentId === 'string') {
      image.reference = {
        attachmentId: ref.attachmentId,
        ...(typeof ref.name === 'string' ? {name: ref.name} : {}),
        ...(mediaType ? {mediaType} : {}),
        ...(typeof ref.bytes === 'number' ? {bytes: ref.bytes} : {}),
        ...(typeof ref.width === 'number' ? {width: ref.width} : {}),
        ...(typeof ref.height === 'number' ? {height: ref.height} : {}),
      }
    } else return []
    return [image]
  })
}

/**
 * Per-message token usage reported on `assistant/message` data (`data.usage`).
 * Defensive: only finite non-negative numbers survive.
 */
export function messageUsage(data: unknown): MessageUsage | undefined {
  const root = record(data) ?? {}
  const usage = record(root.usage) ?? record(record(root.message)?.usage)
  if (usage === undefined) return undefined
  const parsed: MessageUsage = {}
  for (const key of ['inputTokens', 'outputTokens', 'totalTokens', 'cacheReadTokens', 'cacheWriteTokens'] as const) {
    const value = numberValue(usage[key])
    if (value !== undefined) parsed[key] = value
  }
  return Object.keys(parsed).length === 0 ? undefined : parsed
}

/** Engine turn/step carried by session events (`data.turn` / `data.step`). */
export function messageTurnStep(data: unknown): { turn?: number; step?: number } {
  const root = record(data) ?? {}
  const turn = numberValue(root.turn)
  const step = numberValue(root.step)
  return {
    ...(turn === undefined ? {} : { turn }),
    ...(step === undefined ? {} : { step }),
  }
}

/** The durable Host message id (`data.message.id`), used for message feedback. */
export function hostMessageId(data: unknown): string | undefined {
  const root = record(data) ?? {}
  return stringValue(record(root.message)?.id) ?? stringValue(root.id)
}

function numberValue(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

/**
 * Reasoning/thinking text of an assistant message. The official content block
 * is `{ type: 'reasoning', text }`; older/other backends use `thinking` blocks
 * or a top-level `thinking` field, all accepted defensively.
 */
export function messageContentReasoning(data: unknown): string {
  const message = record(record(data)?.message) ?? record(data) ?? {}
  const parts: string[] = []
  if (Array.isArray(message.content)) {
    for (const block of message.content) {
      if (!isRecord(block)) continue
      const type = block.type
      if (type !== 'reasoning' && type !== 'thinking' && type !== 'thought') continue
      const text = stringValue(block.text) ?? stringValue(block.thinking) ?? stringValue(block.reasoning)
      if (text !== undefined && text.length > 0) parts.push(text)
    }
  }
  if (parts.length === 0) {
    const fallback = stringValue(message.thinking) ?? stringValue(message.reasoning)
    if (fallback !== undefined && fallback.length > 0) parts.push(fallback)
  }
  return parts.join('\n')
}

/**
 * A Host notification carried inside a `user/message` event.
 *
 * Two shapes are recognized:
 *   - subagent settle notice (`source.kind` starts with `subagent`, e.g.
 *     `subagent-settled`) — summary comes from `source.summary`, body is the
 *     subagent's closing markdown after the duplicated summary/separator;
 *   - Agent Teams relay message (`source.kind === 'agent-message'`) — content is
 *     `['Team message from <name>:', '<markdown body>']`, so the first text
 *     segment is the summary and the rest is the body.
 */
export interface NoticeFields {
  noticeKind: string
  noticeSummary?: string
  /** Session id of the agent/subagent that produced the notice. */
  senderId?: string
  /** Markdown body after stripping the summary and separator segments. */
  text: string
}

/**
 * Detect a Host notification wrapped in a `user/message` event.
 *
 * Example real subagent payload (`data`):
 *   { message: { content: [
 *       { type: 'text', text: 'Background subagent <id> finished ...' },
 *       { type: 'text', text: 'Its closing message:' },
 *       { type: 'text', text: '<markdown answer>' },
 *     ], source: { kind: 'subagent-settled', form: 'notice',
 *                  summary: 'Background subagent <id> finished ...',
 *                  senderSessionId: '<id>' } } }
 *
 * Example real Agent Teams payload (`data`):
 *   { message: { content: [
 *       { type: 'text', text: 'Team message from transport-dev:' },
 *       { type: 'text', text: '<markdown body>' },
 *     ], source: { kind: 'agent-message', form: 'relay', senderSessionId: '<id>' } } }
 *
 * Any `source.kind` starting with `subagent` plus `agent-message` is a notice
 * (defensive: newer Host versions may add other `subagent-*` kinds). Returns
 * `undefined` for ordinary user messages (`kind: 'user'`, `time-context`,
 * `repeat-tool-reminder`, ...) and for malformed payloads; never throws.
 */
export function noticeFields(data: unknown): NoticeFields | undefined {
  const root = record(data) ?? {}
  const message = record(root.message) ?? root
  const source = record(message.source) ?? record(root.source)
  if (source === undefined) return undefined
  const kind = stringValue(source.kind)
  if (kind === undefined) return undefined
  const normalizedKind = kind.trim().toLowerCase()
  const isSubagentNotice = normalizedKind.startsWith('subagent')
  const isAgentMessage = normalizedKind === 'agent-message'
  if (!isSubagentNotice && !isAgentMessage) return undefined
  const blocks = noticeTextBlocks(message.content)
  const senderId = stringValue(source.senderSessionId) ?? stringValue(source.senderSession)
  const explicitSummary = stringValue(source.summary)
  // Agent Teams messages carry their title in the first text segment
  // ("Team message from <name>:"); subagent notices carry it in source.summary.
  const summary = explicitSummary !== undefined && explicitSummary.trim().length > 0
    ? explicitSummary
    : isAgentMessage ? blocks[0] : undefined
  return {
    noticeKind: kind,
    ...(summary === undefined ? {} : { noticeSummary: summary }),
    ...(senderId === undefined ? {} : { senderId }),
    text: noticeBody(blocks, summary),
  }
}

function noticeTextBlocks(content: unknown): string[] {
  const blocks = Array.isArray(content)
    ? content.flatMap(block => {
        if (typeof block === 'string') return [block]
        if (isRecord(block) && block.type === 'text' && typeof block.text === 'string') return [block.text]
        return []
      })
    : typeof content === 'string' ? [content] : []
  return blocks.map(block => block.trim()).filter(block => block.length > 0)
}

function noticeBody(blocks: string[], summary: string | undefined): string {
  const summaryText = summary?.trim()
  const body = blocks.filter(block => {
    // The notification's first text block duplicates the summary, and the
    // subagent form inserts an "Its closing message:" separator before the body.
    if (summaryText !== undefined && summaryText.length > 0 && block === summaryText) return false
    return !isClosingMessageSeparator(block)
  })
  return body.join('\n\n')
}

function isClosingMessageSeparator(text: string): boolean {
  return /^its closing message:?$/i.test(text)
}

/** Extract the tool-call fields (`tool/call` event data + its `call` view). */
export function toolCallFields(data: unknown, view?: ToolView): ToolCallFields {
  const recordData = record(data) ?? {}
  const callView = viewValue(view, 'call')
  const callId = stringValue(recordData.callId) ?? stringValue(recordData.id)
  const name = stringValue(callView?.title)
    ?? stringValue(recordData.name)
    ?? stringValue(recordData.toolName)
    ?? 'Tool'
  const kind = stringValue(callView?.kind)
  const card = stringValue(callView?.card)
  const detail = stringValue(callView?.description) ?? stringValue(callView?.cwd) ?? stringValue(recordData.summary)
  const input = serializeToolInput(recordData, callView)
  return {
    ...(callId === undefined ? {} : { callId }),
    name,
    ...(kind === undefined ? {} : { kind }),
    ...(card === undefined ? {} : { card }),
    ...(detail === undefined ? {} : { detail }),
    ...(input === undefined ? {} : { input }),
    state: 'running',
  }
}

/** Extract the tool-result fields (`tool/result` event data + its `result` view). */
export function toolResultFields(data: unknown, view?: ToolView): ToolResultFields {
  const recordData = record(data) ?? {}
  const message = record(recordData.message) ?? {}
  const source = record(message.source) ?? {}
  const resultView = viewValue(view, 'result')
  const callId = stringValue(source.callId) ?? stringValue(recordData.callId) ?? stringValue(recordData.id)
  const name = stringValue(resultView?.title)
    ?? stringValue(recordData.name)
    ?? stringValue(recordData.toolName)
    ?? 'Tool'
  const kind = stringValue(resultView?.kind)
  const card = stringValue(resultView?.card)
  const error = toolErrorMessage(recordData, message)
  const failed = error !== undefined || isRecord(recordData.error) || recordData.isError === true || message.isError === true || resultBlocksError(message)
  const output = toolResultOutput(recordData, message, resultView)
  return {
    ...(callId === undefined ? {} : { callId }),
    name,
    ...(kind === undefined ? {} : { kind }),
    ...(card === undefined ? {} : { card }),
    ...(output === undefined ? {} : { output }),
    ...(error === undefined ? {} : { error }),
    state: failed ? 'failed' : 'completed',
  }
}

/** Whether a tool result payload reports a failure. */
export function toolResultFailed(data: unknown): boolean {
  const recordData = record(data) ?? {}
  const message = record(recordData.message) ?? {}
  return isRecord(recordData.error) || recordData.isError === true || message.isError === true || resultBlocksError(message)
}

function viewValue(view: ToolView | undefined, expected: 'call' | 'result'): Record<string, unknown> | undefined {
  if (view === undefined || view.for !== expected) return undefined
  return record(view.view)
}

function serializeToolInput(data: Record<string, unknown>, view: Record<string, unknown> | undefined): string | undefined {
  // Harness has used `input`, `arguments` and `argumentsDelta` for the same
  // logical value; the generic View card exposes `rawInput`.
  const candidate = firstDefined(data.input, data.arguments, data.argumentsDelta, view?.rawInput)
  if (candidate === undefined || candidate === null) return undefined
  if (typeof candidate === 'string') return candidate.length === 0 ? undefined : candidate
  try {
    const json = JSON.stringify(candidate)
    return json === undefined || json.length === 0 ? undefined : json
  } catch {
    return undefined
  }
}

function toolErrorMessage(data: Record<string, unknown>, message: Record<string, unknown>): string | undefined {
  const fromError = (value: unknown): string | undefined => {
    if (typeof value === 'string') return value.length === 0 ? undefined : value
    const error = record(value)
    if (error === undefined) return undefined
    return stringValue(error.message)
      ?? stringValue(error.detail)
      ?? stringValue(error.reason)
      ?? (record(error.error) === undefined ? undefined : toolErrorMessage(record(error.error)!, {}))
  }
  return fromError(data.error) ?? fromError(message.error)
}

function resultBlocksError(message: Record<string, unknown>): boolean {
  if (!Array.isArray(message.content)) return false
  return message.content.some(block => isRecord(block) && block.type === 'tool-result' && block.isError === true)
}

function toolResultOutput(
  data: Record<string, unknown>,
  message: Record<string, unknown>,
  view: Record<string, unknown> | undefined,
): string | undefined {
  return contentBlocksText(message.content)
    ?? contentBlocksText(view?.content)
    ?? stringValue(view?.output)
    ?? stringValue(data.output)
}

/** Join visible text out of a content block array, unwrapping `tool-result`. */
function contentBlocksText(value: unknown): string | undefined {
  if (typeof value === 'string') return value.length === 0 ? undefined : value
  if (!Array.isArray(value)) return undefined
  const parts: string[] = []
  for (const block of value) {
    if (typeof block === 'string') {
      if (block.length > 0) parts.push(block)
      continue
    }
    if (!isRecord(block)) continue
    if ((block.type === 'text' || block.type === 'reasoning' || block.type === 'thinking') && typeof block.text === 'string') {
      if (block.text.length > 0) parts.push(block.text)
      continue
    }
    if (block.type === 'tool-result' && Array.isArray(block.content)) {
      const nested = contentBlocksText(block.content)
      if (nested !== undefined) parts.push(nested)
      continue
    }
    if (typeof block.content === 'string') {
      if (block.content.length > 0) parts.push(block.content)
      continue
    }
    if (Array.isArray(block.content)) {
      const nested = contentBlocksText(block.content)
      if (nested !== undefined) parts.push(nested)
    }
  }
  return parts.length === 0 ? undefined : parts.join('\n\n')
}

function firstDefined(...values: unknown[]): unknown {
  return values.find(value => value !== undefined)
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function record(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) ? value : undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
