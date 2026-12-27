import type { SessionInfo } from '../lib/types.js'
import { backendLabel, backendOf } from './backend.js'
import { formatRelativeTime } from './format'
import { IconChevronRight, IconMessageSquare, IconPlus } from './icons'
import { SessionIndicator } from './SessionIndicator'
import './session-start.css'

interface SessionStartProps {
  recentSessions?: readonly SessionInfo[]
  onOpenRecent?: (sessionId: string) => void
  onNewSession: () => void
  newSessionBusy: boolean
}

export function SessionStart({ recentSessions, onOpenRecent, onNewSession, newSessionBusy }: SessionStartProps) {
  const hasRecent = Boolean(onOpenRecent && recentSessions?.length)
  return (
    <div className="chat-empty" data-testid="session-start">
      <section className="session-start" aria-labelledby="session-start-title">
        <div className="session-start-heading">
          <h1 id="session-start-title">{hasRecent ? '最近会话' : '已连接电脑'}</h1>
          <button type="button" className="session-start-new" onClick={onNewSession} disabled={newSessionBusy}
            data-testid="session-start-new">
            <IconPlus size={16} />新建会话
          </button>
        </div>
        {onOpenRecent && recentSessions?.slice(0, 3).map(session => {
          const title = session.title.trim() || '未命名会话'
          const source = session.claudeDesktop ? 'Claude 桌面端' : backendLabel(backendOf(session))
          const folder = session.cwd?.split(/[\\/]/u).filter(Boolean).at(-1)
          return (
            <button key={session.sessionId} type="button" className="session-start-row"
              data-recent-id={session.sessionId} onClick={() => onOpenRecent(session.sessionId)}
              title={[title, source, session.cwd].filter(Boolean).join('\n')}>
              <IconMessageSquare size={17} />
              <span className="session-start-label">
                <span>{title}</span>
                <small>{folder ? source + ' · ' + folder : source}</small>
              </span>
              {session.running ? <SessionIndicator state="running" /> : <small>{formatRelativeTime(session.updatedAt)}</small>}
              <IconChevronRight size={14} />
            </button>
          )
        })}
      </section>
    </div>
  )
}
