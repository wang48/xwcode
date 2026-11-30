import { codexUsageLimit } from '@dsh-remote/client-core'

// Do not send raw JSON-RPC diagnostics to a remote client.
export const usageLimitMessage = 'Codex subscription usage limit reached.'

export function isRpcUsageLimit(error) {
  return codexUsageLimit(error) !== undefined
}

export function usageLimitEndReason(turn) {
  const limit = codexUsageLimit(turn.error)
  if (!limit) return
  return {
    kind: 'error',
    turnId: turn.id,
    error: {
      code: 'usageLimitExceeded',
      message: limit.retryAtText ? `${usageLimitMessage} Try again at ${limit.retryAtText}.` : usageLimitMessage,
      ...(limit.resetsAt !== undefined && { resetsAt: limit.resetsAt }),
    },
  }
}
