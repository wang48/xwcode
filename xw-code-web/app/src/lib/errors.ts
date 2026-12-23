/**
 * Turn every error that can escape the transport layer into a readable `Error`
 * the UI can render directly. Raw Error messages from the wire can be cryptic
 * (`RPC_TIMEOUT`, `TRANSPORT_CLOSED`, `FEATURE_NOT_SUPPORTED`) or empty.
 */
import { CodexPromptLimitError, usageLimitMessage } from './codex-usage-limit.js'
import { claudeFailureMessage } from './claude-session.js'
import { HarnessWaitCancelled } from './harness-input.js'
import { codexUsageLimit, RemoteClientError as ClientCoreError, RemoteGatewayError } from '@dsh-remote/client-core'
import { ServerApiError } from './server-api.js'
import type { AccountInfo } from './types.js'

export class SignInRequiredError extends Error {
  constructor(readonly previousAccount: AccountInfo) {
    super('登录已失效，请使用当前服务器的账号和密码重新登录。')
  }
}

export class ConnectionReplacedError extends Error {
  constructor() {
    super('另一个窗口已接管此连接。如需在这里继续，请点击重连。')
  }
}

export function isSessionUnavailable(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const code = 'code' in error ? error.code : undefined
  const message = 'message' in error ? error.message : undefined
  return (typeof code === 'string' && /^(?:FORBIDDEN|UNAUTHORIZED|ACCESS_DENIED|SESSION_NOT_FOUND|WORKSPACE_NOT_FOUND|CODEX_THREAD_NOT_ALLOWED|CODEX_THREAD_UNAVAILABLE|ACP_WORKSPACE_UNAVAILABLE)$/i.test(code))
    || (typeof message === 'string' && /not authorized|outside (?:the )?workspace|session not found|thread not found|not available through this remote host/i.test(message))
}

export function sessionWriteConflict(error: unknown): 'remote-turn' | 'writer-held' | undefined {
  if (!(error instanceof Error)) return undefined
  const code = 'code' in error ? error.code : undefined
  // The plugin also uses CODEX_THREAD_BUSY for settings held by a Remote peer.
  if (code === 'CODEX_TURN_OWNED' || /another remote (connection owns|client is writing)|CODEX_TURN_OWNED/i.test(error.message)) return 'remote-turn'
  if (code === 'CODEX_THREAD_BUSY' || code === 'session/writer-held' || error.name === 'SessionAlreadyOwnedError'
    || /already (?:owned by an active write handle|active in another codex client|has an active writer)|CODEX_THREAD_BUSY/i.test(error.message)) return 'writer-held'
  return undefined
}

export function toReadableError(error: unknown): Error {
  if (error instanceof HarnessWaitCancelled) return error
  if (error instanceof SignInRequiredError) return error
  if (error instanceof Error && 'code' in error && typeof error.code === 'string') {
    if (error.code === 'ACP_WORKSPACE_UNAVAILABLE') return Object.assign(new Error('无法核对原生会话和项目目录，请在原电脑上确认项目与工作树。'), { code: error.code })
    if (error.code.startsWith('CLAUDE_')) return new Error(claudeFailureMessage(error.code))
    if (error.code === 'CURSOR_SESSION_OWNED') return new Error('另一台设备连接着这条会话。请在那台设备断开主机后重试。')
  }
  // Callers use the gateway code to invalidate a previously cached transcript.
  if (error instanceof Error && isSessionUnavailable(error)) return error
  if (error instanceof CodexPromptLimitError) return error
  const limit = codexUsageLimit(error)
  if (limit) return new Error(usageLimitMessage(limit))
  if (error instanceof ConnectionReplacedError) return error
  if (error instanceof Error && 'code' in error && error.code === 'CONNECTION_REPLACED') return new ConnectionReplacedError()
  if (error instanceof Error && sessionWriteConflict(error)) return error
  if ((error instanceof ClientCoreError || error instanceof RemoteGatewayError) && error.code === 'TRANSPORT_CLOSED') {
    return new Error('与主机的连接已中断，重新连接后可查看最新进度。')
  }
  if (error instanceof ServerApiError) {
    if (error.code === 'DEVICE_REVOKED') return new Error('此设备的访问权限已被撤销，请联系服务器管理员。')
    if (error.isUnauthorized) return new Error('Your session is no longer valid. Sign in again.')
    if (error.status === 403) return new Error('The Server refused this request (403). It only allows the configured public origin.')
    if (error.status === 404) return new Error(error.message === '' ? 'The Server endpoint was not found (404).' : error.message)
    if (error.status === 429) return new Error('The Server is rate limiting requests. Try again in a moment.')
    if (error.status >= 500) return new Error('The Server reported an internal error. Try again shortly.')
    return new Error(readableMessage(error.message, 'The Server rejected the request.'))
  }
  if (error instanceof ClientCoreError) {
    switch (error.code) {
      case 'RPC_TIMEOUT':
        return new Error('The Host did not answer in time. It may be busy or the link may be slow.')
      case 'CLIENT_CLOSED':
        return new Error('The remote connection is closed.')
      case 'RPC_ABORTED':
        return new Error('The remote request was cancelled.')
    }
  }
  if (error instanceof RemoteGatewayError) {
    switch (error.code) {
      case 'FEATURE_NOT_SUPPORTED':
        return new Error('This Host does not expose a supported Remote protocol. Update the ds-harness-remote plugin on the Host.')
      case 'UNSUPPORTED':
        return new Error(readableMessage(error.message, 'The Host does not support this operation.'))
      case 'METHOD_NOT_FOUND':
      case 'NOT_SUPPORTED':
        return new Error('This Host version does not support this operation. Update the ds-harness-remote plugin on the Host.')
      case 'COMMAND_FAILED':
        return new Error(readableMessage(error.message, 'The Host rejected the command.'))
      case 'CANCELLED':
        return new Error('The remote operation was cancelled.')
      case 'STREAM_TIMEOUT':
        return new Error('The Host stream did not open in time.')
      case 'INVALID_MESSAGE':
        return new Error('The Host returned an unexpected response. It may run an incompatible version.')
      default:
        // Official gateway errors use a mix of upper- and lower-case codes for
        // "unknown endpoint" on Host versions that predate an API.
        if (isUnsupportedCode(error.code)) {
          return new Error('This Host version does not support this operation. Update the ds-harness-remote plugin on the Host.')
        }
        return new Error(readableMessage(error.message, 'The Host rejected the request.'))
    }
  }
  if (error instanceof Error) {
    if (error.name === 'TimeoutError') return new Error('The request timed out.')
    if (error.name === 'AbortError') return new Error('The request was cancelled.')
    if (error.name === 'TypeError' && /fetch|network|load failed/i.test(error.message)) {
      return new Error('Cannot reach the Server. Check the Server URL and network connection.')
    }
    if (error.name === 'SecurityError') return new Error('The browser blocked this operation for security reasons.')
    return new Error(readableMessage(error.message, 'Remote operation failed.'))
  }
  return new Error('Remote operation failed.')
}

function readableMessage(message: string, fallback: string): string {
  const trimmed = message.trim()
  return trimmed.length > 0 ? trimmed : fallback
}

function isUnsupportedCode(code: string): boolean {
  return /^(method[_ ]?not[_ ]?found|not[_ ]?supported|unsupported|unknown[_ ]?(method|endpoint)|no[_ ]?such[_ ]?(method|endpoint))$/i.test(code.trim())
}
