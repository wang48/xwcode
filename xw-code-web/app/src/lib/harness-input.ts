import type { PromptOptions, SessionInfo } from './types.js'

export function harnessPathKey(path: string): string {
  if (/^(?:[a-z]:[\\/]|\\\\)/i.test(path)) return path.replaceAll('\\', '/').toLowerCase().replace(/\/+$/, '')
  return path.replace(/\/+$/, '') || '/'
}

// Multiple processes can list the same idle session. Only the one with a live
// agent can accept input without waiting for the other process to exit.
export function hasHarnessAgent(source: SessionInfo, sessions: SessionInfo[]) {
  return (source.backend ?? 'harness') === 'harness' && sessions.some(row =>
    (row.backend ?? 'harness') === 'harness' && row.sessionId === source.sessionId && row.agentAvailable === true &&
    (!source.cwd || !row.cwd || harnessPathKey(source.cwd) === harnessPathKey(row.cwd)))
}

const WAIT_LIMIT_MS = 30_000
const RETRY_INTERVAL_MS = 1500

export class HarnessWaitCancelled extends Error {
  constructor() {
    super('已取消等待 DSH 输入权，草稿已保留。')
    this.name = 'AbortError'
  }
}

function waitForRetry(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(new HarnessWaitCancelled()); return }
    const abort = () => { clearTimeout(timer); reject(new HarnessWaitCancelled()) }
    const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve() }, ms)
    signal.addEventListener('abort', abort, { once: true })
  })
}

// session/follow is a reader. Only session/prompt resolves the native Agent's
// writer. Its explicit owner rejection precedes message admission.
export async function sendHarnessInput(send: () => Promise<void>, signal: AbortSignal, onWait: PromptOptions['onWriterWait']) {
  let deadline: number | undefined
  for (;;) {
    if (signal.aborted) throw new HarnessWaitCancelled()
    if (deadline !== undefined && Date.now() >= deadline) {
      throw Object.assign(new Error('另一个 DSH 进程仍持有此会话。请在原进程释放会话后重试，草稿已保留。'), { code: 'session/writer-held' })
    }
    try {
      await send()
      return
    } catch (error) {
      // A timeout, dropped connection, or generic busy error can arrive after
      // admission. Never automatically replay a message on those errors.
      if (!(error instanceof Error) || !(('code' in error && error.code === 'session/writer-held') ||
          error.name === 'SessionAlreadyOwnedError')) throw error
      if (signal.aborted) throw new HarnessWaitCancelled()
      if (deadline === undefined) {
        deadline = Date.now() + WAIT_LIMIT_MS
        onWait?.()
      }
      await waitForRetry(Math.min(RETRY_INTERVAL_MS, Math.max(0, deadline - Date.now())), signal)
    }
  }
}
