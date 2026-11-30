import { codexUsageLimit, type CodexUsageLimit } from '@dsh-remote/client-core'
import type { ChatMessage } from './types.js'

/** A rejected send whose quota notice is already visible in its transcript. */
export class CodexPromptLimitError extends Error {}

export function usageLimitMessage(limit: CodexUsageLimit): string {
  const reset = limit.resetsAt !== undefined
    ? new Date(limit.resetsAt).toLocaleString('zh-CN', { timeZoneName: 'short' })
    : limit.retryAtText
  return reset ? `Codex 订阅额度已用完。Codex 提示可在 ${reset} 重试。` : 'Codex 订阅额度已用完。请在额度重置后重试。'
}

/** The virtual Host history uses Harness turn/end records for Codex turns. */
export function projectedLimitNotice(sessionId: string, reason: unknown): ChatMessage | undefined {
  if (typeof reason !== 'object' || !reason || !('turnId' in reason) || typeof reason.turnId !== 'string'
    || !('kind' in reason) || reason.kind !== 'error' || !('error' in reason)) return undefined
  const limit = codexUsageLimit(reason.error)
  if (!limit) return undefined
  return { id: `${sessionId}:${reason.turnId}:usage-limit`, role: 'notice',
    noticeKind: 'codex-usage-limit', text: usageLimitMessage(limit) }
}
