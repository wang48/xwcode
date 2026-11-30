import { useEffect, useState } from 'react'
import type { AgentBackend, SessionInfo } from '../lib/types.js'
import { BACKEND_META } from './backend.js'
import { formatRelativeTime } from './format'
import { isBackgroundBrowserTab } from '../lib/page-visibility.js'
import { IconChevronRight, IconFolder } from './icons'
import type { SessionGroup } from './session-groups.js'

export interface SessionListFolds {
  collapsed: Readonly<Record<string, boolean>>
  toggle: (key: string) => void
}

export interface LiveSessionStatus {
  hostId: string
  sessionId: string
  state: 'running' | 'waitingApproval' | 'waitingInput' | 'idle'
}

export interface SessionListProps {
  sources: readonly AgentBackend[]
  harnessNotice?: string | undefined
  folds: SessionListFolds
  groups: SessionGroup[]
  loading: boolean
  selectedSessionId: string | undefined
  liveSession: LiveSessionStatus | undefined
  /** Show the host name next to each workspace (when '全部' spans hosts). */
  showHost: boolean
  emptyText: string
  skeletonCount?: number
  onSelect: (group: SessionGroup, session: SessionInfo) => void
}

export function SessionList({
  sources,
  harnessNotice,
  folds: { collapsed, toggle },
  groups,
  loading,
  selectedSessionId,
  liveSession,
  showHost,
  emptyText,
  skeletonCount = 7,
  onSelect,
}: SessionListProps) {
  const [now, setNow] = useState(Date.now)
  const hasRows = !loading && groups.length > 0

  useEffect(() => {
    if (!hasRows) return
    let timer: number | undefined
    const tick = () => setNow(Date.now())
    const syncClock = () => {
      window.clearInterval(timer)
      if (isBackgroundBrowserTab()) return
      tick()
      timer = window.setInterval(tick, 60_000)
    }
    syncClock()
    document.addEventListener('visibilitychange', syncClock)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', syncClock)
    }
  }, [hasRows])

  if (loading) {
    return (
      <div className="session-list session-list-loading" data-testid="session-list" aria-busy="true">
        {Array.from({ length: skeletonCount }, (_, index) => (
          <div className="session-skeleton-row" data-testid="session-skeleton" key={index}>
            <span className="skeleton-bar skeleton-bar-title" />
            <span className="skeleton-bar skeleton-bar-time" />
          </div>
        ))}
      </div>
    )
  }

  if (groups.length === 0 && !harnessNotice) {
    return (
      <div className="session-list" data-testid="session-list">
        <div className="session-empty-state">{emptyText}</div>
      </div>
    )
  }

  return (
    <div className="session-list" data-testid="session-list">
      {sources.map(backend => {
        const sections = groups.filter(group => group.backend === backend)
        const notice = backend === 'harness' ? harnessNotice : undefined
        if (!sections.length) return notice && (
          <section className="backend-section" key={backend} aria-label={BACKEND_META[backend].label}>
            <h3 className="source-status-row"><span>{BACKEND_META[backend].label}</span><small>{notice}</small></h3>
          </section>
        )
        return <section className="backend-section" key={backend} aria-label={BACKEND_META[backend].label}>
          <h3><button className="backend-section-toggle" type="button" aria-expanded={!collapsed[backend]} onClick={() => toggle(backend)}>
            <IconChevronRight size={12} /><span>{BACKEND_META[backend].label}</span>
            <span className="ws-count">{sections.reduce((count, group) => count + group.sessions.length, 0)}</span>
          </button></h3>
          {notice && !collapsed[backend] && <p className="source-status-note">{notice}</p>}
          {!collapsed[backend] && sections.map(group => {
            const open = collapsed[group.key] !== true
            return (
              <section className="session-group" key={group.key}>
                <button
                  type="button"
                  className="session-group-head"
                  data-testid="workspace-item"
                  data-workspace-id={group.workspaceId}
                  data-host-id={group.hostId}
                  aria-expanded={open}
                  title={group.workspacePath}
                  onClick={() => toggle(group.key)}
                >
                  <IconChevronRight className="chev" size={13} />
                  <IconFolder size={14} />
                  <span className="session-group-title">{group.workspaceTitle}</span>
                  {showHost ? <span className="session-group-host" title={group.hostName}>{group.hostName}</span> : null}
                  <span className="ws-count">{group.sessions.length}</span>
                </button>

                {open ? (
                  <div className="session-rows">
                    {group.sessions.map(session => {
                      const state = liveSession?.hostId === group.hostId && liveSession.sessionId === session.sessionId
                        ? liveSession.state : session.running ? 'running' : 'idle'
                      const status = state === 'waitingApproval' ? '等待批准' : state === 'waitingInput' ? '等待输入'
                        : state === 'running' ? '运行中' : formatRelativeTime(session.updatedAt, now)
                      const selected = session.sessionId === selectedSessionId
                      return (
                        <button
                          type="button"
                          key={session.sessionId}
                          className={selected ? 'session-row selected' : 'session-row'}
                          data-testid="session-item"
                          data-session-id={session.sessionId}
                          data-host-id={group.hostId}
                          data-backend={backend}
                          data-running={state !== 'idle'}
                          aria-current={selected ? 'true' : undefined}
                          title={session.title}
                          onClick={() => onSelect(group, session)}
                        >
                          <span className="session-row-title">{session.title}</span>
                          <span className="session-row-time">
                            {state === 'running' ? <span className="working-text">{status}</span> : status}
                          </span>
                        </button>
                      )
                    })}
                  </div>
                ) : null}
              </section>
            )
          })}
        </section>
      })}
    </div>
  )
}
