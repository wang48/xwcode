import type { RemoteUsage, SessionStats } from '../lib/types.js'

export interface UsageDetailRow {
  label: string
  value: string
  /** Render the value as muted secondary text (e.g. Host did not expose it). */
  muted?: boolean
}

export interface UsageDetail {
  title: string
  total?: string
  rows: UsageDetailRow[]
  contextRows: UsageDetailRow[]
  tps?: string
}

export interface SessionStatsDetail {
  rows: UsageDetailRow[]
  windowScoped: boolean
}

export interface ContextSegment {
  key: 'system' | 'tools' | 'messages'
  label: string
  tokens: number
  percent: number
}

export interface ContextStatsDetail {
  percent?: number
  tokensText: string
  rows: UsageDetailRow[]
  segments: ContextSegment[]
  estimated: boolean
}

export interface ComposerStats {
  turns: number
  steps: number
  tps?: string
  tokens?: string
  cache?: string
  tokenTitle?: string
  context?: string
  contextTitle?: string
  detail?: UsageDetail
  sessionDetail?: SessionStatsDetail
  contextDetail?: ContextStatsDetail
}

function trimDecimal(text: string): string {
  return text.replace(/\.0$/, '')
}

/** DSH style: <1000 raw, K/M with one decimal (trailing .0 trimmed). */
export function formatTokens(value: number | undefined): string | undefined {
  if (value === undefined || !Number.isFinite(value) || value < 0) return undefined
  if (value < 1000) return String(Math.round(value))
  if (value < 1_000_000) return `${trimDecimal((value / 1000).toFixed(1))}K`
  return `${trimDecimal((value / 1_000_000).toFixed(1))}M`
}

function formatNumber(value: number | undefined): string | undefined {
  if (value === undefined || !Number.isFinite(value)) return undefined
  return Math.round(value).toLocaleString('en-US')
}

function tokenTooltip(detail: UsageDetail | undefined): string | undefined {
  if (detail === undefined) return undefined
  const lines = [
    detail.total !== undefined ? `${detail.title} · ${detail.total}` : detail.title,
    ...detail.rows.map(row => `${row.label} ${row.value}`),
  ]
  return lines.join('\n')
}

/** DSH duration: seconds under a minute, otherwise `X分Y秒`. */
export function formatDuration(ms: number | undefined): string | undefined {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return undefined
  const seconds = Math.round(ms / 1000)
  if (seconds < 60) return `${seconds} 秒`
  return `${Math.floor(seconds / 60)}分${seconds % 60}秒`
}

function formatTps(decodeTokens: number | undefined, decodeMs: number | undefined): string | undefined {
  if (
    decodeTokens === undefined ||
    decodeMs === undefined ||
    !Number.isFinite(decodeTokens) ||
    decodeTokens < 0 ||
    !Number.isFinite(decodeMs) ||
    decodeMs <= 0
  ) {
    return undefined
  }
  return `${trimDecimal(((decodeTokens / decodeMs) * 1000).toFixed(1))} tok/s`
}

function buildSessionDetail(
  usage: RemoteUsage | undefined,
  turns: number,
  steps: number,
  tps: string | undefined,
): SessionStatsDetail | undefined {
  const projection = usage?.sessionStats
  const history = usage?.historyStats
  const pick = (key: keyof SessionStats): number | undefined =>
    projection?.[key] ?? history?.[key]
  const llmMs = pick('llmMs')
  const toolMs = pick('toolMs')
  const ttftMs = pick('ttftMs')
  const ttftSteps = pick('ttftSteps')
  const usedHistory =
    projection === undefined ||
    (['turns', 'steps', 'llmMs', 'toolMs', 'ttftMs', 'ttftSteps', 'decodeMs', 'decodeTokens'] as const).some(
      key => projection[key] === undefined && history?.[key] !== undefined,
    )
  const ttft =
    ttftMs !== undefined && ttftSteps !== undefined && ttftSteps > 0
      ? `${trimDecimal((ttftMs / ttftSteps / 1000).toFixed(1))} 秒`
      : undefined
  const rows = [
    { label: '模型用时', value: formatDuration(llmMs) },
    { label: '工具调用用时', value: formatDuration(toolMs) },
    { label: '首 token 平均（TTFT）', value: ttft },
    { label: '输出速度（TPS）', value: tps },
  ].filter((row): row is UsageDetailRow => row.value !== undefined)
  if (rows.length === 0 && turns === 0 && steps === 0 && pick('turns') === undefined && pick('steps') === undefined) {
    return undefined
  }
  return {
    rows: [
      { label: '对话轮数', value: `${turns} 轮` },
      { label: '执行步数', value: `${steps} 步` },
      ...rows,
    ],
    windowScoped: usedHistory && history?.windowScoped === true,
  }
}

function buildContextDetail(usage: RemoteUsage | undefined): ContextStatsDetail | undefined {
  const contextTokens = usage?.contextTokens
  if (contextTokens === undefined || !Number.isFinite(contextTokens) || contextTokens < 0) return undefined
  const contextWindow = usage?.contextWindow
  const percent = contextWindow !== undefined && Number.isFinite(contextWindow) && contextWindow > 0
    ? Math.min(100, Math.round((contextTokens / contextWindow) * 100))
    : undefined
  const tokensText =
    contextWindow !== undefined && Number.isFinite(contextWindow) && contextWindow > 0
      ? `~${formatTokens(contextTokens)} / ${formatTokens(contextWindow)} tok`
      : `~${formatTokens(contextTokens)} tok`
  const breakdown = usage?.historyStats?.breakdown
  const rows: UsageDetailRow[] = []
  const values: { key: ContextSegment['key']; label: string; value?: number }[] = [
    { key: 'system', label: '系统提示词', value: breakdown?.systemTokens },
    { key: 'tools', label: '工具定义', value: breakdown?.toolsTokens },
    { key: 'messages', label: '对话消息', value: breakdown?.messagesTokens },
  ]
  for (const item of values) {
    if (item.value !== undefined && Number.isFinite(item.value) && item.value >= 0) {
      rows.push({ label: item.label, value: `~${formatTokens(item.value)}` })
    }
  }
  const breakdownTotal = values.reduce((sum, item) => sum + (item.value ?? 0), 0)
  const denominator = breakdownTotal > 0 ? breakdownTotal : contextTokens
  const segments: ContextSegment[] =
    breakdownTotal > 0
      ? values
          .filter(item => item.value !== undefined && item.value >= 0)
          .map(item => ({
            key: item.key,
            label: item.label,
            tokens: item.value ?? 0,
            percent: Math.max(0, Math.min(100, ((item.value ?? 0) / denominator) * 100)),
          }))
      : []
  return {
    percent,
    tokensText,
    rows,
    segments,
    estimated: breakdown?.estimated === true,
  }
}

/** Build the DSH footer stats from host usage, falling back to local counts. */
export function buildComposerStats(
  usage: RemoteUsage | undefined,
  localTurns: number,
  localSteps: number,
): ComposerStats {
  // Host projections can lag a just-started turn; never show fewer turns/steps
  // than the locally known messages.
  const turns = Math.max(usage?.sessionStats?.turns ?? usage?.historyStats?.turns ?? 0, localTurns)
  const steps = Math.max(usage?.sessionStats?.steps ?? usage?.historyStats?.steps ?? 0, localSteps)
  const stats: ComposerStats = { turns, steps }

  const detail: UsageDetail = { title: 'Token 用量', rows: [], contextRows: [] }

  const tps = usage?.decodeTokensPerSecond
  stats.tps = tps !== undefined && Number.isFinite(tps) && tps >= 0
    ? `${trimDecimal(tps.toFixed(1))} tok/s`
    : formatTps(
        usage?.sessionStats?.decodeTokens ?? usage?.historyStats?.decodeTokens,
        usage?.sessionStats?.decodeMs ?? usage?.historyStats?.decodeMs,
      )
  detail.tps = stats.tps

  const tokenUsage = usage?.tokenUsage
  const total = formatTokens(usage?.totalTokens)
  if (total !== undefined) {
    stats.tokens = `${total} tok`
    detail.total = `${total} tok`
  }
  if (usage?.cacheHitPercent !== undefined && Number.isFinite(usage.cacheHitPercent)) {
    detail.rows.push({ label: '缓存命中', value: `${Math.round(usage.cacheHitPercent)}%` })
  }
  if (tokenUsage !== undefined) {
    const uncached = formatTokens(tokenUsage.uncachedInputTokens)
    const read = formatTokens(tokenUsage.cacheReadTokens)
    const write = formatTokens(tokenUsage.cacheWriteTokens)
    const output = formatTokens(tokenUsage.outputTokens)
    if (uncached !== undefined) detail.rows.push({ label: '未缓存输入', value: `${uncached} tok` })
    if (read !== undefined) detail.rows.push({ label: '缓存读取', value: `${read} tok` })
    if (write !== undefined) detail.rows.push({ label: '缓存写入', value: `${write} tok` })
    if (output !== undefined) detail.rows.push({ label: '输出', value: `${output} tok` })
  }
  const cache = usage?.cacheHitPercent
  if (cache !== undefined && Number.isFinite(cache)) {
    stats.cache = `缓存命中 ${Math.round(cache)}%`
  }
  const contextTokens = usage?.contextTokens
  const contextWindow = usage?.contextWindow
  if (
    contextTokens !== undefined &&
    Number.isFinite(contextTokens) && contextTokens >= 0 &&
    contextWindow !== undefined &&
    Number.isFinite(contextWindow) &&
    contextWindow > 0
  ) {
    const contextPercent = Math.min(100, Math.round((contextTokens / contextWindow) * 100))
    stats.context = `上下文 ${contextPercent}%`
    detail.contextRows.push({ label: '上下文已用', value: `${contextPercent}%` })
    detail.contextRows.push({ label: '上下文', value: `${formatNumber(contextTokens)} tok` })
    detail.contextRows.push({ label: '窗口', value: `${formatNumber(contextWindow)} tok` })
    stats.contextTitle = detail.contextRows.map(row => `${row.label} ${row.value}`).join(' / ')
  } else if (contextTokens !== undefined && Number.isFinite(contextTokens)) {
    const formatted = formatTokens(contextTokens)
    if (formatted !== undefined) {
      stats.context = `上下文 ${formatted} tok`
      detail.contextRows.push({ label: '上下文', value: `${formatNumber(contextTokens)} tok` })
      stats.contextTitle = detail.contextRows.map(row => `${row.label} ${row.value}`).join(' / ')
    }
  }

  if (detail.total !== undefined || detail.rows.length > 0) {
    stats.tokenTitle = tokenTooltip(detail)
    stats.detail = detail
  }
  stats.sessionDetail = buildSessionDetail(usage, turns, steps, stats.tps)
  stats.contextDetail = buildContextDetail(usage)

  return stats
}
