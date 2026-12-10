import type { LiveSessionStatus } from './SessionList'

export type SessionIndicatorState = LiveSessionStatus['state'] | 'unread'
export const sessionStatusText = {
  running: '运行中',
  unread: '会话有新动态，未读',
  waitingApproval: '等待批准',
  waitingInput: '等待输入',
}

export function SessionIndicator({ state }: { state: Exclude<SessionIndicatorState, 'idle'> }) {
  return <span className="session-indicator" data-state={state} role="img"
    aria-label={sessionStatusText[state]} title={sessionStatusText[state]} />
}
