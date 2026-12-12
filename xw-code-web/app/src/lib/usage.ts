/**
 * Session usage statistics for the chat footer (tokens / cache / context /
 * decode speed).
 *
 * Data sources on a real Host (dumped 2026-11-13, ds-harness-remote 0.6.4):
 *   - `session/list` -> `projections.values.tokenUsage`:
 *       `{ uncachedInputTokens, cacheReadTokens, cacheWriteTokens, outputTokens }`
 *     (real session: ~166M input-side tokens, ~99% served from cache);
 *   - history `assistant/chunk` with `chunk = { type: 'usage', usage: {
 *       inputTokens, outputTokens, totalTokens, cacheReadTokens } }` - here
 *     `totalTokens` is the current context size (real: 178655 ~ 35% of 512k);
 *   - official web also reads `projections.values.sessionStats`
 *     (`turns/steps/decodeMs/decodeTokens/llmMs/toolMs`) and
 *     `projections.values.contextPressure`
 *     (`pressureTokens/projectedTokens/contextWindow`), but Host 0.6.4 does not
 *     emit those yet, so callers must degrade gracefully.
 *
 * Only types are imported here, so the module is pure and unit-tested offline
 * (`scripts/smoke-lib.mjs`).
 */
import type { HarnessHistoryEntry } from '@dsh-remote/client-core'
import type { ContextPressure, ModelSelection, RemoteUsage, SessionStats, TokenUsage } from './types.js'

/**
 * Context window fallback for known DeepSeek models.
 *
 * Measured on the real Host: a usage chunk reported `totalTokens = 178655` and
 * the DSH desktop footer showed ~35% of the window, i.e. 178655 / 0.35 ~ 510k
 * -> the 512k window. Unknown providers/models are NOT guessed (no fallback).
 */
export const DEEPSEEK_CONTEXT_WINDOW = 512_000

/** Input-side tokens only (official desktop accounting excludes output tokens). */
export function readTokenUsage(value: unknown): TokenUsage | undefined {
  const record = recordValue(value)
  if (record === undefined) return undefined
  const usage: TokenUsage = {}
  const uncachedInputTokens = nonNegativeNumber(record.uncachedInputTokens)
  const cacheReadTokens = nonNegativeNumber(record.cacheReadTokens)
  const cacheWriteTokens = nonNegativeNumber(record.cacheWriteTokens)
  const outputTokens = nonNegativeNumber(record.outputTokens)
  if (uncachedInputTokens !== undefined) usage.uncachedInputTokens = uncachedInputTokens
  if (cacheReadTokens !== undefined) usage.cacheReadTokens = cacheReadTokens
  if (cacheWriteTokens !== undefined) usage.cacheWriteTokens = cacheWriteTokens
  if (outputTokens !== undefined) usage.outputTokens = outputTokens
  return Object.keys(usage).length === 0 ? undefined : usage
}

/** Codex reports cumulative model tokens and the latest request size separately.
 * Cached input is already included in inputTokens; reasoning is included in output. */
export function codexSessionUsage(snapshot: unknown): RemoteUsage | undefined {
  const data = recordValue(snapshot)
  const total = recordValue(data?.total)
  const totalTokens = nonNegativeNumber(total?.totalTokens)
  if (totalTokens === undefined) return undefined
  const input = nonNegativeNumber(total?.inputTokens)
  const cacheReadTokens = nonNegativeNumber(total?.cachedInputTokens)
  const cacheWriteTokens = nonNegativeNumber(total?.cacheWriteInputTokens)
  const uncached = input !== undefined && cacheReadTokens !== undefined
    ? input - cacheReadTokens - (cacheWriteTokens ?? 0) : undefined
  const tokenUsage = readTokenUsage({
    uncachedInputTokens: uncached, cacheReadTokens, cacheWriteTokens, outputTokens: total?.outputTokens,
  })
  const contextTokens = nonNegativeNumber(recordValue(data?.last)?.totalTokens)
  const window = nonNegativeNumber(data?.modelContextWindow)
  const usage: RemoteUsage = { totalTokens }
  if (tokenUsage) usage.tokenUsage = tokenUsage
  if (contextTokens !== undefined) usage.contextTokens = contextTokens
  if (window !== undefined && window > 0) usage.contextWindow = window
  if (input !== undefined && input > 0 && cacheReadTokens !== undefined && cacheReadTokens <= input) {
    usage.cacheHitPercent = round1(100 * cacheReadTokens / input)
  }
  return usage
}

export function readSessionStats(value: unknown): SessionStats | undefined {
  const record = recordValue(value)
  if (record === undefined) return undefined
  const stats: SessionStats = {}
  for (const key of ['turns', 'steps', 'decodeMs', 'decodeTokens', 'llmMs', 'toolMs', 'ttftMs', 'ttftSteps'] as const) {
    const parsed = nonNegativeNumber(record[key])
    if (parsed !== undefined) stats[key] = parsed
  }
  return Object.keys(stats).length === 0 ? undefined : stats
}

export function readContextPressure(value: unknown): ContextPressure | undefined {
  const record = recordValue(value)
  if (record === undefined) return undefined
  const pressure: ContextPressure = {}
  for (const key of ['pressureTokens', 'projectedTokens', 'contextWindow'] as const) {
    const parsed = nonNegativeNumber(record[key])
    if (parsed !== undefined) pressure[key] = parsed
  }
  return Object.keys(pressure).length === 0 ? undefined : pressure
}

/** Defensive model selection read from a projection/model-catalog value. */
export function readModelSelection(value: unknown): ModelSelection | undefined {
  const record = recordValue(value)
  if (record === undefined) return undefined
  for (const candidate of [record.next, record.lastUsed, record]) {
    const selection = recordValue(candidate)
    if (selection === undefined) continue
    const provider = stringValue(selection.provider)
    const model = stringValue(selection.model)
    if (provider === undefined || model === undefined) continue
    return {
      provider,
      model,
      ...(stringValue(selection.reasoningEffort) === undefined ? {} : { reasoningEffort: stringValue(selection.reasoningEffort)! }),
    }
  }
  return undefined
}

/**
 * Read `contextWindow` from a raw model-catalog group/model entry. The official
 * `SessionModels` type does not declare this field yet, so `catalog` is raw.
 */
export function readModelContextWindow(catalog: unknown, selection: ModelSelection | undefined): number | undefined {
  const root = recordValue(catalog)
  if (root === undefined || selection === undefined || !Array.isArray(root.groups)) return undefined
  for (const group of root.groups) {
    const groupRecord = recordValue(group)
    if (groupRecord === undefined || !Array.isArray(groupRecord.models)) continue
    for (const model of groupRecord.models) {
      const modelRecord = recordValue(model)
      if (modelRecord === undefined || stringValue(modelRecord.id) !== selection.model) continue
      return nonNegativeNumber(modelRecord.contextWindow)
        ?? nonNegativeNumber(modelRecord.contextWindowTokens)
        ?? nonNegativeNumber(modelRecord.maxContextTokens)
    }
  }
  return undefined
}

/** Known context window for a provider/model pair; unknown models return undefined. */
export function knownContextWindow(selection: ModelSelection | undefined): number | undefined {
  if (selection === undefined) return undefined
  const label = `${selection.provider}/${selection.model}`
  return /deepseek/i.test(label) ? DEEPSEEK_CONTEXT_WINDOW : undefined
}

export interface UsageParts {
  tokenUsage?: unknown
  sessionStats?: unknown
  contextPressure?: unknown
  /** Latest usage from a history usage chunk (context size), when available. */
  contextTokens?: unknown
  /** Context window read from the model catalog, when available. */
  modelContextWindow?: unknown
  /** Selection used for the known-model context-window fallback. */
  selection?: ModelSelection
}

/**
 * Merge raw projection/history parts into the footer contract.
 *
 * Precedence:
 *   contextTokens: contextPressure.pressureTokens -> projectedTokens -> usage chunk;
 *   contextWindow: contextPressure.contextWindow -> model catalog -> known DeepSeek 512k;
 *   totalTokens: uncached + cacheRead + cacheWrite (input side, no output);
 *   cacheHitPercent: cacheRead / totalTokens * 100 (1 decimal);
 *   decodeTokensPerSecond: decodeTokens * 1000 / decodeMs (1 decimal).
 */
export function usageFromParts(parts: UsageParts): RemoteUsage {
  const tokenUsage = readTokenUsage(parts.tokenUsage)
  const sessionStats = readSessionStats(parts.sessionStats)
  const contextPressure = readContextPressure(parts.contextPressure)
  const usage: RemoteUsage = {}
  if (tokenUsage !== undefined) usage.tokenUsage = tokenUsage
  if (sessionStats !== undefined) usage.sessionStats = sessionStats
  if (contextPressure !== undefined) usage.contextPressure = contextPressure

  const totalTokens = inputTokenTotal(tokenUsage)
  if (totalTokens !== undefined) {
    usage.totalTokens = totalTokens
    const cacheRead = tokenUsage?.cacheReadTokens
    if (cacheRead !== undefined && totalTokens > 0) usage.cacheHitPercent = round1((cacheRead / totalTokens) * 100)
  }

  const decodeTokens = sessionStats?.decodeTokens
  const decodeMs = sessionStats?.decodeMs
  if (decodeTokens !== undefined && decodeMs !== undefined && decodeMs > 0) {
    usage.decodeTokensPerSecond = round1((decodeTokens * 1000) / decodeMs)
  }

  const contextTokens = contextPressure?.pressureTokens
    ?? contextPressure?.projectedTokens
    ?? nonNegativeNumber(parts.contextTokens)
  if (contextTokens !== undefined) usage.contextTokens = contextTokens

  const contextWindow = contextPressure?.contextWindow
    ?? nonNegativeNumber(parts.modelContextWindow)
    ?? knownContextWindow(parts.selection)
  if (contextWindow !== undefined) usage.contextWindow = contextWindow
  return usage
}

/** A Harness live frame can contain just one projection or a context count.
 * Merge into the same session's snapshot, retiring any derived fields that
 * the replacement projection could no longer supply. Codex sends full snapshots. */
export function mergeHarnessUsage(previous: RemoteUsage | undefined, update: RemoteUsage): RemoteUsage {
  if (!previous) return update
  const next = { ...previous, ...update }
  if (update.tokenUsage !== undefined || update.totalTokens !== undefined) {
    if (update.tokenUsage === undefined) delete next.tokenUsage
    if (update.totalTokens === undefined) delete next.totalTokens
    if (update.cacheHitPercent === undefined) delete next.cacheHitPercent
  }
  if (update.sessionStats !== undefined && update.decodeTokensPerSecond === undefined) {
    delete next.decodeTokensPerSecond
  }
  if (update.contextTokens !== undefined && update.contextPressure === undefined) delete next.contextPressure
  return next
}

/**
 * Context size carried by one `assistant/chunk` usage chunk:
 * `chunk.usage.totalTokens`, or input + cacheRead + output when absent.
 */
export function usageChunkContextTokens(chunk: unknown): number | undefined {
  const record = recordValue(chunk)
  if (record?.type !== 'usage') return undefined
  const usage = recordValue(record.usage)
  if (usage === undefined) return undefined
  return nonNegativeNumber(usage.totalTokens) ?? sumDefined([
    nonNegativeNumber(usage.inputTokens),
    nonNegativeNumber(usage.cacheReadTokens),
    nonNegativeNumber(usage.outputTokens),
  ])
}

/**
 * Latest context size from a history page's `assistant/chunk` usage chunks.
 * `usage.totalTokens` is the context size on the real Host; fall back to
 * input + cacheRead + output when it is absent.
 */
export function latestUsageContextTokens(entries: HarnessHistoryEntry[]): number | undefined {
  let latest: number | undefined
  for (const entry of entries) {
    const event = recordValue(entry?.event)
    if (event === undefined || event.type !== 'assistant/chunk') continue
    const data = recordValue(event.data)
    const tokens = usageChunkContextTokens(data?.chunk)
    if (tokens !== undefined) latest = tokens
  }
  return latest
}

function inputTokenTotal(tokenUsage: TokenUsage | undefined): number | undefined {
  if (tokenUsage === undefined) return undefined
  return sumDefined([
    tokenUsage.uncachedInputTokens,
    tokenUsage.cacheReadTokens,
    tokenUsage.cacheWriteTokens,
  ])
}

function sumDefined(values: Array<number | undefined>): number | undefined {
  const defined = values.filter((value): value is number => value !== undefined)
  if (defined.length === 0) return undefined
  return defined.reduce((total, value) => total + value, 0)
}

function round1(value: number): number {
  return Math.round(value * 10) / 10
}

function nonNegativeNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function recordValue(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}
