/**
 * Fold conversation statistics (model/tool time, TTFT, decode speed, context
 * breakdown) out of the loaded history window.
 *
 * Host 0.6.4 does not project `sessionStats`/`contextPressure`, but the history
 * events carry everything needed locally:
 *   - `step/start` / `step/end` / `turn/start` / `turn/end` (event.time);
 *   - `assistant/message` (`data.turn/step`, `data.usage`, `data.stream[]` with
 *     chunk timestamps, event.time = completion);
 *   - `tool/call` / `tool/result` (event.time → tool duration);
 *   - `request/header.header.tools` (tool definitions → token estimate).
 *
 * Values are `windowScoped` when the history page had `hasMore`: the footer can
 * label them as "loaded window" statistics instead of whole-session totals.
 *
 * Only types + pure helpers are imported, so this is unit-tested offline.
 */
import type { HarnessHistoryEntry } from '@dsh-remote/client-core'
import { messageContentText, messageTurnStep, toolCallFields, toolResultFields, type ToolView } from './message-fields.js'
import type { ContextBreakdown, HistoryStats, SessionStats } from './types.js'
import { latestUsageContextTokens } from './usage.js'

export interface HistoryStatsOptions {
  /** Current context size (usage chunk `totalTokens`) for the breakdown. */
  contextTokens?: number
  /** Whether the page had older events (`false` = whole session loaded). */
  hasMore?: boolean
}

/**
 * Fold one history page into `HistoryStats`.
 *
 * First-token latency: the earliest stream timestamp of the assistant message
 * (`stream[].time` for chunk rows, `stream[].time0` for chunk runs) minus its
 * `step/start` time. Decode speed covers first-token → message time.
 */
export function foldHistoryStats(entries: HarnessHistoryEntry[], options: HistoryStatsOptions = {}): HistoryStats {
  const stepStarts = new Map<string, number>()
  const assistantSteps = new Set<string>()
  const pendingToolCalls = new Map<string, number>()
  let steps = 0
  let turnStarts = 0
  let maxTurn: number | undefined
  let llmMs = 0
  let llmReported = false
  let ttftMs = 0
  let ttftSteps = 0
  let decodeMs = 0
  let decodeReported = false
  let decodeTokens = 0
  let toolMs = 0
  let toolReported = false

  for (const entry of entries) {
    const event = entry?.event
    if (event === undefined) continue
    const data = record(event.data) ?? {}
    const time = finiteTime(event.time)
    const { turn, step } = messageTurnStep(data)
    if (turn !== undefined) maxTurn = Math.max(maxTurn ?? 0, turn)
    const stepKey = turn !== undefined && step !== undefined ? `${turn}:${step}` : undefined
    switch (event.type) {
      case 'step/start':
        if (stepKey !== undefined && time !== undefined) stepStarts.set(stepKey, time)
        break
      case 'step/end':
        steps += 1
        break
      case 'turn/start':
        turnStarts += 1
        break
      case 'assistant/message': {
        if (stepKey !== undefined) assistantSteps.add(stepKey)
        const usage = messageUsageTokens(data)
        const start = stepKey === undefined ? undefined : stepStarts.get(stepKey)
        if (start !== undefined && time !== undefined) {
          llmMs += Math.max(0, time - start)
          llmReported = true
        }
        const firstToken = firstStreamTime(data.stream)
        if (start !== undefined && firstToken !== undefined) {
          ttftMs += Math.max(0, firstToken - start)
          ttftSteps += 1
        }
        if (firstToken !== undefined && time !== undefined) {
          decodeMs += Math.max(0, time - firstToken)
          decodeReported = true
        }
        if (usage !== undefined) decodeTokens += usage
        break
      }
      case 'tool/call': {
        const fields = toolCallFields(data, viewOf(entry, 'call'))
        if (fields.callId !== undefined && time !== undefined) pendingToolCalls.set(fields.callId, time)
        break
      }
      case 'tool/result': {
        const fields = toolResultFields(data, viewOf(entry, 'result'))
        if (fields.callId !== undefined && time !== undefined) {
          const start = pendingToolCalls.get(fields.callId)
          if (start !== undefined) {
            toolMs += Math.max(0, time - start)
            toolReported = true
            pendingToolCalls.delete(fields.callId)
          }
        }
        break
      }
      default:
        break
    }
  }

  const stats: HistoryStats = {}
  const turns = maxTurn ?? (turnStarts > 0 ? turnStarts : undefined)
  if (turns !== undefined) stats.turns = turns
  const effectiveSteps = steps > 0 ? steps : assistantSteps.size
  if (effectiveSteps > 0) stats.steps = effectiveSteps
  if (llmReported) stats.llmMs = Math.round(llmMs)
  if (toolReported) stats.toolMs = Math.round(toolMs)
  if (ttftSteps > 0) {
    stats.ttftMs = Math.round(ttftMs)
    stats.ttftSteps = ttftSteps
  }
  if (decodeReported) stats.decodeMs = Math.round(decodeMs)
  if (decodeTokens > 0) stats.decodeTokens = decodeTokens
  stats.windowScoped = options.hasMore === true

  const contextTokens = nonNegative(options.contextTokens) ?? latestUsageContextTokens(entries)
  if (contextTokens !== undefined && contextTokens > 0) {
    stats.breakdown = contextBreakdownFrom(
      contextTokens,
      latestHeaderToolsLength(entries),
      messageCharsFromEntries(entries),
    )
  }
  return stats
}

/**
 * JSON length of the latest `request/header.header.tools` in the window, or
 * `undefined` when the window has no request header (common: a 200-message
 * window of a long session starts after the last header).
 */
export function latestHeaderToolsLength(entries: HarnessHistoryEntry[]): number | undefined {
  let latest: number | undefined
  for (const entry of entries) {
    const event = entry?.event
    if (event === undefined || event.type !== 'request/header') continue
    const data = record(event.data) ?? {}
    const header = record(data.header) ?? data
    const tools = header.tools ?? data.tools
    if (tools === undefined) continue
    const json = safeJsonLength(tools)
    if (json !== undefined) latest = json
  }
  return latest
}

/**
 * Rough character count of the conversation carried by the window
 * (user/assistant text + serialized tool call/result payloads). Used with the
 * `/4` token heuristic.
 */
export function messageCharsFromEntries(entries: HarnessHistoryEntry[]): number {
  let chars = 0
  for (const entry of entries) {
    const event = entry?.event
    if (event === undefined) continue
    const data = record(event.data) ?? {}
    if (event.type === 'user/message' || event.type === 'assistant/message') {
      chars += messageContentText(data).length
    } else if (event.type === 'tool/call' || event.type === 'tool/result') {
      chars += safeJsonLength(data) ?? 0
    }
  }
  return chars
}

/**
 * Estimated context-window split. Host 0.6.4 exposes no projection, so the
 * numbers are derived from the loaded window:
 *   tools    = ceil(JSON(request/header.tools).length / 4)
 *   messages = ceil(loaded user/assistant/tool text length / 4)
 *   system   = remainder of the reported context size.
 */
export function contextBreakdownFrom(
  contextTokens: number,
  toolsJsonLength: number | undefined,
  messageChars: number,
): ContextBreakdown {
  const toolsTokens = toolsJsonLength === undefined ? undefined : Math.ceil(toolsJsonLength / 4)
  const messagesTokens = Math.ceil(messageChars / 4)
  const systemTokens = Math.max(0, contextTokens - (toolsTokens ?? 0) - messagesTokens)
  return {
    ...(toolsTokens === undefined ? {} : { toolsTokens }),
    messagesTokens,
    systemTokens,
    estimated: true,
  }
}

/** Map folded history numbers onto the `SessionStats` the footer understands. */
export function sessionStatsFromHistory(stats: HistoryStats | undefined): SessionStats | undefined {
  if (stats === undefined) return undefined
  const mapped: SessionStats = {}
  for (const key of ['turns', 'steps', 'llmMs', 'toolMs', 'ttftMs', 'ttftSteps', 'decodeMs', 'decodeTokens'] as const) {
    const value = stats[key]
    if (value !== undefined) mapped[key] = value
  }
  return Object.keys(mapped).length === 0 ? undefined : mapped
}

/**
 * Merge Host-projected stats with the history fallback: a projected value wins,
 * each missing field is filled from `foldHistoryStats`.
 */
export function mergeSessionStats(
  projected: SessionStats | undefined,
  history: HistoryStats | undefined,
): SessionStats | undefined {
  const fallback = sessionStatsFromHistory(history)
  if (projected === undefined) return fallback
  if (fallback === undefined) return projected
  const merged: SessionStats = { ...fallback }
  for (const [key, value] of Object.entries(projected)) {
    if (value !== undefined) (merged as Record<string, unknown>)[key] = value
  }
  return merged
}

function messageUsageTokens(data: Record<string, unknown>): number | undefined {
  const usage = record(data.usage)
  const output = usage === undefined ? undefined : nonNegative(usage.outputTokens)
  return output
}

/** Earliest timestamp in `assistant/message.data.stream[]`. */
function firstStreamTime(stream: unknown): number | undefined {
  if (!Array.isArray(stream)) return undefined
  let earliest: number | undefined
  for (const item of stream) {
    const entry = record(item)
    if (entry === undefined) continue
    for (const key of ['time', 'time0'] as const) {
      const value = nonNegative(entry[key])
      if (value !== undefined && (earliest === undefined || value < earliest)) earliest = value
    }
  }
  return earliest
}

function viewOf(entry: HarnessHistoryEntry, expected: 'call' | 'result'): ToolView | undefined {
  const view = entry.view
  if (view === undefined || view.for !== expected) return undefined
  return view
}

function safeJsonLength(value: unknown): number | undefined {
  try {
    const json = JSON.stringify(value)
    return typeof json === 'string' ? json.length : undefined
  } catch {
    return undefined
  }
}

function finiteTime(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

function nonNegative(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}
