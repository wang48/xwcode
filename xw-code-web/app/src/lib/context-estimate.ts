/**
 * Exact replica of the official DSH token heuristic
 * (`@deepseek-ai/dsh-token-meter/lib/types/estimate.js`), used for the
 * context-composition card.
 *
 * Official constants (authoritative, read from the DSH app.asar bundle):
 *   CHARS_PER_TOKEN = 4, BLOCK_OVERHEAD = 4, ROLE_OVERHEAD = 4
 *   - text/reasoning block: ceil(len / 4) + 4
 *   - tool-call block:      ceil(name / 4) + ceil(arguments / 4) + 4
 *   - other/image block:   4 + ceil(JSON.stringify(block).length / 4)
 *   - message:             sum(blocks) + 4
 *   - system message:      ceil(chars / 4) + 4 (chars = text or JSON per block)
 *   - tools:               ceil(JSON.stringify(tools).length / 4) + 4
 *
 * `contextBreakdown` is the official *heuristic composition of the whole
 * retained surface* (the last surviving non-empty `system/message` counts as
 * system tokens; every other visible node is a message; tool schemas come from
 * the latest `request/header`). It is explicitly NOT provider context pressure,
 * so the sum is allowed to differ from the usage `contextTokens`.
 *
 * Only pure helpers here; unit-tested offline.
 */
import type { ContextBreakdown } from './types.js'
import { toolCallFields } from './message-fields.js'

export const CHARS_PER_TOKEN = 4
export const BLOCK_OVERHEAD = 4
export const ROLE_OVERHEAD = 4

/** Structural JSON price of any non-typed block (images are priced by reference). */
export function estimateStructuralBlock(block: unknown): number {
  const record = isRecord(block) ? block : {}
  if (record.type === 'image') {
    const { offloaded: _offloaded, ...reference } = record
    return BLOCK_OVERHEAD + Math.ceil(jsonLength(reference) / CHARS_PER_TOKEN)
  }
  return BLOCK_OVERHEAD + Math.ceil(jsonLength(block) / CHARS_PER_TOKEN)
}

/** Price content blocks under the fixed density heuristic. */
export function estimateContent(blocks: readonly unknown[]): number {
  let tokens = 0
  for (const block of blocks) {
    if (!isRecord(block)) {
      tokens += estimateStructuralBlock(block)
      continue
    }
    switch (block.type) {
      case 'text':
      case 'reasoning':
        tokens += Math.ceil((typeof block.text === 'string' ? block.text : '').length / CHARS_PER_TOKEN) + BLOCK_OVERHEAD
        break
      case 'tool-call': {
        const name = typeof block.name === 'string' ? block.name : ''
        const args = typeof block.arguments === 'string' ? block.arguments : jsonString(block.arguments)
        tokens += Math.ceil(name.length / CHARS_PER_TOKEN) + Math.ceil(args.length / CHARS_PER_TOKEN) + BLOCK_OVERHEAD
        break
      }
      default:
        tokens += estimateStructuralBlock(block)
    }
  }
  return tokens
}

/** Price a rendered system message (text density + role framing, no block overhead). */
export function estimateSystemMessage(content: readonly unknown[]): number {
  if (content.length === 0) return 0
  let characters = 0
  for (const block of content) {
    if (isRecord(block) && block.type === 'text' && typeof block.text === 'string') characters += block.text.length
    else characters += jsonLength(block)
  }
  return Math.ceil(characters / CHARS_PER_TOKEN) + ROLE_OVERHEAD
}

/** Price one model-visible message (non-system). */
export function estimateMessage(content: readonly unknown[]): number {
  return estimateContent(content) + ROLE_OVERHEAD
}

/** Price the tool-schema part of a request header. */
export function estimateToolsTokens(tools: unknown): number {
  if (!Array.isArray(tools) || tools.length === 0) return 0
  return Math.ceil(jsonLength(tools) / CHARS_PER_TOKEN) + BLOCK_OVERHEAD
}

/** A surfaced node of the session (the parts the official projection prices). */
interface SurfaceNode {
  kind: 'system' | 'message'
  tokens: number
}

/** Map one session event to its priced surface node, if it is a surface event. */
export function surfaceNodeForEvent(event: {
  type?: unknown
  data?: unknown
}): SurfaceNode | undefined {
  const type = typeof event.type === 'string' ? event.type : ''
  const data = isRecord(event.data) ? event.data : {}
  if (type === 'system/message') {
    const content = messageContentBlocks(data)
    const tokens = estimateSystemMessage(content)
    return tokens === 0 ? undefined : { kind: 'system', tokens }
  }
  if (type === 'user/message' || type === 'assistant/message') {
    return { kind: 'message', tokens: estimateMessage(messageContentBlocks(data)) }
  }
  if (type === 'tool/call') {
    const fields = toolCallFields(data)
    const argumentsText = fields.input ?? ''
    return {
      kind: 'message',
      tokens: Math.ceil(fields.name.length / CHARS_PER_TOKEN)
        + Math.ceil(argumentsText.length / CHARS_PER_TOKEN)
        + BLOCK_OVERHEAD
        + ROLE_OVERHEAD,
    }
  }
  if (type === 'tool/result') {
    return { kind: 'message', tokens: estimateMessage(messageContentBlocks(data)) }
  }
  return undefined
}

/** Structural shape shared by history events / mux payload events. */
export interface SurfaceEventLike {
  type?: unknown
  seq?: unknown
  data?: unknown
  surfaceOp?: unknown
}

/**
 * JSON length of the latest `request/header.header.tools` in the events.
 * Paging supplies pages newest-first, so the header is chosen by event seq
 * (greatest seq) rather than by array position.
 */
export function latestToolsJson(entries: readonly { event?: SurfaceEventLike }[]): number | undefined {
  let latest: { seq?: number; length: number } | undefined
  for (const entry of entries) {
    const event = entry?.event
    if (event === undefined || event.type !== 'request/header') continue
    const data = isRecord(event.data) ? event.data : {}
    const header = isRecord(data.header) ? data.header : data
    const tools = header.tools ?? data.tools
    if (!Array.isArray(tools) || tools.length === 0) continue
    const length = jsonLength(tools)
    const seq = eventSeq(event)
    if (latest === undefined) latest = { ...(seq === undefined ? {} : { seq }), length }
    else if (seq !== undefined && (latest.seq === undefined || seq > latest.seq)) latest = { seq, length }
  }
  return latest?.length
}

export interface SurfaceEstimate {
  surfaceTokens: number
  /** Price of the last surviving non-empty system message; omitted when absent. */
  systemTokens?: number
  toolsTokens: number
}

/**
 * Fold surface events into the official composition.
 *
 * The whole history is priced, then DSH's retained-surface semantics are
 * applied so compacted history does not inflate the numbers:
 *   - events are processed in **seq order** (the page loader collects
 *     newest-first);
 *   - `compaction/prune` removes the `shadowedSeqs` (or `shadowedRange`)
 *     contributions;
 *   - `compaction/summary` additionally prices the summary text as a new
 *     message node (the summary replaces the shadowed range on the surface);
 *   - any surface event carrying `surfaceOp: {op:'replace', ...}` removes the
 *     replaced range before its own price is added;
 *   - `assistant/chunk` and other non-surface events are skipped.
 *
 * `systemTokens` is the last surviving non-empty `system/message` price, so
 * `messagesTokens = surfaceTokens - systemTokens` matches the official
 * composition.
 */
export function foldSurfaceEstimate(entries: readonly { event?: SurfaceEventLike }[]): SurfaceEstimate {
  const ordered = [...entries].sort((left, right) => {
    const leftSeq = eventSeq(left?.event)
    const rightSeq = eventSeq(right?.event)
    return (leftSeq ?? Number.MAX_SAFE_INTEGER) - (rightSeq ?? Number.MAX_SAFE_INTEGER)
  })
  const contributions = new Map<number, { tokens: number; kind: 'system' | 'message' }>()
  let syntheticSeq = -1

  for (const entry of ordered) {
    const event = entry?.event
    if (event === undefined) continue
    const data = isRecord(event.data) ? event.data : {}
    const seq = eventSeq(event) ?? syntheticSeq--
    if (event.type === 'compaction/prune' || event.type === 'compaction/summary') {
      removeShadowed(contributions, data)
      if (event.type === 'compaction/summary') {
        const summary = summaryText(data)
        if (summary.length > 0) {
          contributions.set(seq, { tokens: estimateMessage([{ type: 'text', text: summary }]), kind: 'message' })
        }
      }
      continue
    }
    // Generic surface rewrite (`surfaceOp: replace`): drop the replaced range
    // before pricing the replacement node.
    const op = isRecord(event.surfaceOp) ? event.surfaceOp : undefined
    if (op?.op === 'replace') {
      const range = seqRange(op, 'startSeq', 'endSeq') ?? seqRange(op, 'start', 'end')
      if (range !== undefined) removeRange(contributions, range.start, range.end)
    }
    const node = surfaceNodeForEvent({ type: event.type, data: event.data })
    if (node === undefined) continue
    contributions.set(seq, { tokens: node.tokens, kind: node.kind })
  }

  let surfaceTokens = 0
  let system: { seq: number; tokens: number } | undefined
  for (const [seq, contribution] of contributions) {
    surfaceTokens += contribution.tokens
    if (contribution.kind === 'system' && contribution.tokens > 0 && (system === undefined || seq > system.seq)) {
      system = { seq, tokens: contribution.tokens }
    }
  }
  const toolsJson = latestToolsJson(entries)
  const toolsTokens = toolsJson === undefined ? 0 : Math.ceil(toolsJson / CHARS_PER_TOKEN) + BLOCK_OVERHEAD
  return {
    surfaceTokens,
    ...(system === undefined ? {} : { systemTokens: system.tokens }),
    toolsTokens,
  }
}

function removeShadowed(
  contributions: Map<number, { tokens: number; kind: 'system' | 'message' }>,
  data: Record<string, unknown>,
): void {
  const seqs = Array.isArray(data.shadowedSeqs)
    ? data.shadowedSeqs.filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
    : []
  let removed = 0
  for (const seq of seqs) {
    if (contributions.delete(seq)) removed += 1
  }
  if (removed === 0) {
    // Defensive fallback for shapes that only expose the shadowed range.
    const range = rangeFromValue(data.shadowedRange)
    if (range !== undefined) removeRange(contributions, range.start, range.end)
  }
}

function removeRange(
  contributions: Map<number, { tokens: number; kind: 'system' | 'message' }>,
  start: number,
  end: number,
): void {
  for (const seq of [...contributions.keys()]) {
    if (seq >= start && seq <= end) contributions.delete(seq)
  }
}

/** Range from an object field holding `{start,end}` / `{startSeq,endSeq}`. */
function seqRange(record: Record<string, unknown>, startKey: string, endKey?: string): { start: number; end: number } | undefined {
  const start = numberValue(record[startKey])
  const end = endKey === undefined ? undefined : numberValue(record[endKey])
  if (start === undefined || end === undefined || end < start) return undefined
  return { start, end }
}

function rangeFromValue(value: unknown): { start: number; end: number } | undefined {
  const record = isRecord(value) ? value : undefined
  if (record === undefined) return undefined
  const start = numberValue(record.start) ?? numberValue(record.startSeq)
  const end = numberValue(record.end) ?? numberValue(record.endSeq)
  if (start === undefined || end === undefined || end < start) return undefined
  return { start, end }
}

/** Summary/raw output text of a compaction event. */
function summaryText(data: Record<string, unknown>): string {
  const direct = stringValue(data.summary) ?? stringValue(data.rawOutput) ?? stringValue(data.text)
  if (direct !== undefined) return direct
  const blocks = messageContentBlocks(data)
  return blocks
    .flatMap(block => (isRecord(block) && block.type === 'text' && typeof block.text === 'string' ? [block.text] : []))
    .join('\n')
}

function eventSeq(event: SurfaceEventLike | undefined): number | undefined {
  const seq = event?.seq
  return typeof seq === 'number' && Number.isFinite(seq) ? seq : undefined
}

function numberValue(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

/**
 * Compose the `contextBreakdown` contract. `messagesTokens` is the official
 * surface total minus the known system prompt; when the Host does not expose a
 * `system/message` node, `systemTokens` is omitted (never fabricated from a
 * provider-pressure difference).
 */
export function composeContextBreakdown(estimate: SurfaceEstimate): ContextBreakdown {
  const systemTokens = estimate.systemTokens
  return {
    ...(systemTokens === undefined ? {} : { systemTokens }),
    toolsTokens: estimate.toolsTokens,
    messagesTokens: Math.max(0, estimate.surfaceTokens - (systemTokens ?? 0)),
    estimated: true,
  }
}

function messageContentBlocks(data: Record<string, unknown>): unknown[] {
  const message = isRecord(data.message) ? data.message : data
  return Array.isArray(message.content) ? message.content : []
}

function jsonLength(value: unknown): number {
  try {
    const json = JSON.stringify(value)
    return typeof json === 'string' ? json.length : 0
  } catch {
    return 0
  }
}

function jsonString(value: unknown): string {
  try {
    return JSON.stringify(value) ?? ''
  } catch {
    return ''
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
