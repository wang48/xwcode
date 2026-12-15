import { isDshQuotaFailure } from './account-quota.js'
import { projectedLimitNotice } from './codex-usage-limit.js'
import { sessionBackendFromId } from './session-id.js'
import type { ChatMessage } from './types.js'

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' ? value as Record<string, unknown> : undefined
}

// Provider diagnostics may contain request bodies, credentials and private URLs.
// Classify known failures locally. Never copy arbitrary upstream strings into chat.
export function dshAdapterFailure(error: unknown): string | undefined {
  const failure = record(error)
  const message = typeof error === 'string' ? error : typeof failure?.message === 'string' ? failure.message : ''
  if (failure?.code !== 'NO_ADAPTER' && !/\bNO_ADAPTER\b|no adapter registered for provider\b/i.test(message)) return undefined
  const provider = /no adapter registered for provider ["']deepseek["']/i.test(message) ? '服务商 “deepseek”' : '当前服务商'
  return `DSH 未注册${provider}的模型适配器（NO_ADAPTER）。请在主机的 DSH 中检查服务商配置，或切换到已配置的模型后重试。`
}

function dshFailure(reason: unknown): string | undefined {
  const end = record(reason)
  if (end?.kind === 'interrupted') return 'DSH 在本轮结束前退出，请重新启动 DSH 后重试。'
  if (end?.kind === 'aborted') {
    const stop = record(end.reason)
    return stop?.kind === 'hook' && stop.reason === 'deepseek-account/signed-out'
      ? 'DeepSeek 账号已退出，请在主机上重新登录后重试。' : undefined
  }
  if (end?.kind !== 'error') return undefined
  const adapter = dshAdapterFailure(end.error)
  if (adapter) return adapter
  const code = record(end.error)?.code
  if (code === 'QUOTA' || isDshQuotaFailure(end.error)) return '模型服务余额或额度不足，请检查当前服务商的账户额度。'
  switch (code) {
    case 'AUTH':
    case 'INVALID_CREDENTIAL':
    case 'MISSING_CREDENTIAL': return '模型服务凭据缺失或无效，请在主机的 DSH 中检查服务商凭据。'
    case 'MODEL_UNSUPPORTED':
    case 'UNKNOWN_MODEL': return '模型不可用，请切换到已配置的模型后重试。'
    case 'RATE_LIMIT': return '模型服务请求过于频繁，请稍后重试。'
    case 'TIMEOUT':
    case 'TRANSPORT': return '连接模型服务失败，请检查主机网络后重试。'
    default: return '请在主机的 DSH 中查看错误详情后重试。'
  }
}

/** The same terminal event can arrive live, on reconnect and in a history page. */
export function turnFailureNotice(sessionId: string, seq: number, reason: unknown, time?: number): ChatMessage | undefined {
  if (sessionBackendFromId(sessionId) !== 'harness') return projectedLimitNotice(sessionId, reason)
  const failure = dshFailure(reason)
  if (!failure) return undefined
  return {
    id: `${sessionId}:turn-error:${seq}`, role: 'notice', noticeKind: 'dsh-error', text: `本轮运行失败。${failure}`,
    ...(typeof time === 'number' && { createdAt: time, turnCompletedAt: time }),
  }
}
