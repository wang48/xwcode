import { useEffect, useState } from 'react'
import type { AgentBackend, SessionInfo } from '../lib/types.js'
import { BACKEND_META } from './backend.js'
import { formatRelativeTime } from './format'
import { isBackgroundBrowserTab } from '../lib/page-visibility.js'
import { IconChevronRight, IconFolder } from './icons'
import { WideProjectRow, WideSessionRow } from './WideSessionRow'
import { sessionActivityKey } from './session-activity.js'
import { SessionIndicator, type SessionIndicatorState } from './SessionIndicator'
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

export interface WideListActions {
  selectedHostId: string | undefined
  connected: boolean
  pending: boolean
  searching: boolean
  togglePin: (session: SessionInfo) => void
  archive: (session: SessionInfo) => void
}

export interface SessionListProps {
  wide?: WideListActions | undefined
  mobileHome?: { hostId: string | undefined; searching: boolean }
  sources: readonly AgentBackend[]
  harnessNotice?: string | undefined
  folds: SessionListFolds
  groups: SessionGroup[]
  loading: boolean
  selectedSessionId: string | undefined
  liveSession: LiveSessionStatus | undefined
  unreadSessions: ReadonlySet<string>
  /** Show the host name next to each workspace (when '全部' spans hosts). */
  showHost: boolean
  emptyText: string
  skeletonCount?: number
  onSelect: (group: SessionGroup, session: SessionInfo) => void
}

export function SessionList({
  wide,
  mobileHome,
  sources,
  harnessNotice,
  folds: { collapsed, toggle },
  groups,
  loading,
  selectedSessionId,
  liveSession,
  unreadSessions,
  showHost,
  emptyText,
  skeletonCount = 7,
  onSelect,
}: SessionListProps) {
  const [now, setNow] = useState(Date.now)
  const [expandedProjects, setExpandedProjects] = useState<Record<string, boolean>>({})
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

  function renderSession(group: SessionGroup, session: SessionInfo, includeProject = false) {
    const active = liveSession?.hostId === group.hostId && liveSession.sessionId === session.sessionId
      ? liveSession.state : session.running ? 'running' : 'idle'
    const state: SessionIndicatorState = active === 'idle' && unreadSessions.has(sessionActivityKey(group.hostId, session.sessionId))
      ? 'unread' : active
    const selectedHost = wide?.selectedHostId ?? mobileHome?.hostId
    const selected = session.sessionId === selectedSessionId && (!selectedHost || group.hostId === selectedHost)
    if (wide) {
      const editable = wide.connected && group.hostId === wide.selectedHostId
      return <WideSessionRow key={JSON.stringify([group.key, session.sessionId])} group={group} session={session}
        selected={selected} state={state} now={now} pinned={!!session.pinned} disabled={wide.pending}
        onSelect={() => onSelect(group, session)}
        {...(editable ? { onTogglePin: () => wide.togglePin(session) } : {})}
        {...(editable && active === 'idle' ? { onToggleArchive: () => wide.archive(session) } : {})} />
    }
    return (
      <button
        type="button"
        key={JSON.stringify([group.key, session.sessionId])}
        className={selected ? 'session-row selected' : 'session-row'}
        data-testid="session-item"
        data-session-id={session.sessionId}
        data-host-id={group.hostId}
        data-backend={group.backend}
        data-running={active !== 'idle'}
        data-state={state}
        aria-current={selected ? 'true' : undefined}
        title={session.title}
        onClick={() => onSelect(group, session)}
      >
        {includeProject ? <span className="pinned-row-label">
          <span className="session-row-title">{session.title}</span>
          <small>{[group.workspaceTitle, showHost && group.hostName, BACKEND_META[group.backend].label].filter(Boolean).join(' · ')}</small>
        </span> : <span className="session-row-title">{session.title}</span>}
        {state === 'idle' ? <span className="session-row-time">{formatRelativeTime(session.updatedAt, now)}</span>
          : <SessionIndicator state={state} />}
      </button>
    )
  }

  const pinned = wide || mobileHome ? groups.flatMap(group => group.sessions.filter(s => s.pinned).map(session => ({group, session}))) : []
  const projects = mobileHome && pinned.length ? groups.map(group => ({
    ...group, sessions: group.sessions.filter(session => !session.pinned),
  })).filter(group => group.sessions.length) : groups
  return (
    <div className="session-list" data-testid="session-list">
      {pinned.length > 0 && <section className="pinned-sessions" aria-label="置顶">
        <h3 className="side-label">置顶</h3>
        <div className="session-rows">{pinned.map(({group, session}) => renderSession(group, session, !!mobileHome))}</div>
      </section>}
      {sources.map(backend => {
        const sections = projects.filter(group => group.backend === backend)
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
            const rows = wide ? group.sessions.filter(session => !session.pinned) : group.sessions
            const limitRows = wide ? !wide.searching : mobileHome && !mobileHome.searching
            const currentHost = wide?.selectedHostId ?? mobileHome?.hostId
            const collapsedRows = limitRows && rows.length > 5
              ? rows.filter((session, i) => i < 5 || (session.sessionId === selectedSessionId && group.hostId === currentHost)) : rows
            const canExpand = collapsedRows.length < rows.length
            const expanded = !!expandedProjects[group.key]
            const visible = expanded ? rows : collapsedRows
            const open = collapsed[group.key] !== true
            return (
              <section className="session-group" key={group.key}>
                {wide ? <WideProjectRow group={group} open={open} showHost={showHost} onToggle={() => toggle(group.key)} /> : <button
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
                </button>}

                {open ? (
                  <div className="session-rows">
                    {visible.map(session => renderSession(group, session))}
                    {canExpand && <button type="button" className="session-show-more" aria-expanded={expanded}
                      onClick={() => setExpandedProjects(previous => ({ ...previous, [group.key]: !expanded }))}>
                      {expanded ? '收起' : '展开显示'}
                    </button>}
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
