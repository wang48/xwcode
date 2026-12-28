import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { AgentBackend, SessionInfo } from '../lib/types.js'
import { BACKEND_META, ClaudeDesktopBadge } from './backend.js'
import { formatRelativeTime } from './format'
import { isBackgroundBrowserTab } from '../lib/page-visibility.js'
import { IconChevronRight } from './icons'
import { WideSessionRow } from './WideSessionRow'
import { SessionMatch } from './SessionMatch'
import { ProjectRow } from './ProjectRow'
import { sessionActivityKey } from './session-activity.js'
import { SessionIndicator, type SessionIndicatorState } from './SessionIndicator'
import { directoryPage, type SessionGroup, type SourceNotices } from './session-groups.js'

export interface SessionListFolds {
  query: string
  scope: string
  selectedHostId: string | undefined
  pages: Readonly<Record<string, number>>
  loadMore: (key: string) => void
  expanded: Readonly<Record<string, boolean>>
  toggleExpanded: (key: string) => void
  collapsed: Readonly<Record<string, boolean>>
  toggle: (key: string) => void
}

function MoreRows({ pageKey, remaining, load, sessions = false }: {
  pageKey: string
  remaining: number
  load: SessionListFolds['loadMore']
  sessions?: boolean
}) {
  const button = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const target = button.current
    if (!target || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        observer.disconnect()
        load(pageKey)
      }
    }, { root: target.closest('.sidebar-scroll, .sessions-scroll'), rootMargin: '400px 0px' })
    observer.observe(target)
    return () => observer.disconnect()
  }, [pageKey, remaining, load])
  return <button type="button" ref={button} className="session-show-more" data-testid={sessions ? 'more-sessions' : 'more-projects'}
    onClick={() => load(pageKey)}>{sessions ? '显示更多会话' : '显示更多项目'}（剩余 {remaining}）<IconChevronRight size={12} /></button>
}

export interface LiveSessionStatus {
  hostId: string
  sessionId: string
  state: 'running' | 'waitingApproval' | 'waitingInput' | 'idle'
}

export interface WideListActions {
  sharedDshWindow?: ReactNode
  selectedHostId: string | undefined
  connected: boolean
  pending: boolean
  searching: boolean
  togglePin: (session: SessionInfo) => void
  archive: (session: SessionInfo) => void
}

export interface ProjectActions {
  createDisabledReason: (group: SessionGroup) => string | undefined
  create: (group: SessionGroup) => void
  isPinned: (group: SessionGroup) => boolean
  togglePin: (group: SessionGroup) => void
}

export interface SessionListProps {
  projectActions: ProjectActions
  wide?: WideListActions | undefined
  mobileHome?: { hostId: string | undefined; searching: boolean }
  sources: readonly AgentBackend[]
  sourceNotices: SourceNotices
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
  projectActions,
  wide,
  mobileHome,
  sources,
  sourceNotices,
  folds: { collapsed, toggle, expanded: expandedProjects, toggleExpanded, query, pages, loadMore, selectedHostId },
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

  if (sources.length === 0) {
    return (
      <div className="session-list" data-testid="session-list">
        <div role="status" className="session-empty-state">{emptyText}</div>
      </div>
    )
  }

  const isSelected = (group: SessionGroup, row: SessionInfo) =>
    row.sessionId === selectedSessionId && (!selectedHostId || group.hostId === selectedHostId)
  const priority = (group: SessionGroup, row: SessionInfo) =>
    isSelected(group, row) || !!row.running || !!row.pinned ||
    (unreadSessions.size > 0 && unreadSessions.has(sessionActivityKey(group.hostId, row.sessionId)))

  function renderSession(group: SessionGroup, session: SessionInfo, includeProject = false) {
    const active = liveSession?.hostId === group.hostId && liveSession.sessionId === session.sessionId
      ? liveSession.state : session.running ? 'running' : 'idle'
    const state: SessionIndicatorState = active === 'idle' && unreadSessions.has(sessionActivityKey(group.hostId, session.sessionId))
      ? 'unread' : active
    const selected = isSelected(group, session)
    if (wide) {
      const editable = wide.connected && group.hostId === wide.selectedHostId
      return <WideSessionRow key={JSON.stringify([group.key, session.sessionId])} group={group} session={session} query={query}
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
          <span className="session-row-title"><SessionMatch text={session.title} query={query} /></span>
          <small>{[group.workspaceTitle, showHost && group.hostName, BACKEND_META[group.backend].label].filter(Boolean).join(' · ')}</small>
        </span> : <span className="session-row-title"><SessionMatch text={session.title} query={query} /></span>}
        {session.claudeDesktop && <ClaudeDesktopBadge />}
        {state === 'idle' ? <span className="session-row-time">{formatRelativeTime(session.updatedAt, now)}</span>
          : <SessionIndicator state={state} />}
      </button>
    )
  }

  const pinned = wide || mobileHome ? groups.flatMap(group => group.sessions.filter(s => s.pinned).map(session => ({group, session}))) : []
  const hasUnread = (group: SessionGroup, rows = group.sessions) => rows.some(session => unreadSessions.has(sessionActivityKey(group.hostId, session.sessionId)))
  return (
    <div className="session-list" data-testid="session-list">
      {pinned.length > 0 && <section className="pinned-sessions" aria-label="置顶">
        <h3 className="side-label">置顶</h3>
        <div className="session-rows">{pinned.map(({group, session}) => renderSession(group, session, !!mobileHome))}</div>
      </section>}
      {sources.map(backend => {
        const sections = groups.filter(group => group.backend === backend)
        const notice = sourceNotices[backend]
        if (!sections.length) return notice && (
          <section className="backend-section" key={backend} aria-label={BACKEND_META[backend].label}>
            <h3 className="source-status-row"><span>{BACKEND_META[backend].label}</span><small>{notice}</small></h3>
          </section>
        )
        // Search the entire directory first, then mount matching folders in batches.
        const shown = collapsed[backend] ? sections : directoryPage(sections, 24 * (pages[backend] ?? 1),
          group => projectActions.isPinned(group) || group.sessions.some(row => priority(group, row)))
        return <section className="backend-section" key={backend} aria-label={BACKEND_META[backend].label}>
          <h3><button className="backend-section-toggle" type="button" aria-expanded={!collapsed[backend]} onClick={() => toggle(backend)}>
            <IconChevronRight size={12} /><span>{BACKEND_META[backend].label}</span>
            {collapsed[backend] && sections.some(group => hasUnread(group)) && <SessionIndicator state="unread" />}
            <span className="ws-count">{sections.reduce((count, group) => count + group.sessions.length, 0)}</span>
          </button>
          {backend === 'harness' && wide?.sharedDshWindow && sections.every(group => group.hostId === wide.selectedHostId)
            ? wide.sharedDshWindow : null}</h3>
          {notice && !collapsed[backend] && <p className="source-status-note">{notice}</p>}
          {!collapsed[backend] && shown.map(group => {
            const rows = wide || mobileHome ? group.sessions.filter(session => !session.pinned) : group.sessions
            const limitRows = wide ? !wide.searching : mobileHome && !mobileHome.searching
            const collapsedRows = limitRows && rows.length > 5
              ? rows.filter((session, i) => i < 5 || session.running || isSelected(group, session)) : rows
            const canExpand = collapsedRows.length < rows.length
            const expanded = !!expandedProjects[group.key]
            const open = collapsed[group.key] !== true
            const candidates = expanded ? rows : collapsedRows
            const visible = open ? directoryPage(candidates, 60 * (pages[group.key] ?? 1), row => priority(group, row)) : []
            return (
              <section className="session-group" key={group.key}>
                <ProjectRow group={group} query={query} open={open} unread={!open && hasUnread(group, rows)} wide={!!wide} showHost={showHost}
                  onToggle={() => toggle(group.key)} actions={projectActions} />

                {open ? (
                  <div className="session-rows">
                    {visible.map(session => renderSession(group, session))}
                    {visible.length < candidates.length && <MoreRows sessions pageKey={group.key}
                      remaining={candidates.length - visible.length} load={loadMore} />}
                    {!rows.length && <span className="session-all-pinned">会话均已置顶</span>}
                    {canExpand && <button type="button" className="session-show-more" aria-expanded={expanded}
                      onClick={() => toggleExpanded(group.key)}>
                      {expanded ? '收起' : `展开其余 ${rows.length - collapsedRows.length} 条`}
                      <IconChevronRight size={12} />
                      {!expanded && hasUnread(group, rows.filter(row => !visible.includes(row))) && <SessionIndicator state="unread" />}
                    </button>}
                  </div>
                ) : null}
              </section>
            )
          })}
          {shown.length < sections.length &&
            <MoreRows pageKey={backend} remaining={sections.length - shown.length} load={loadMore} />}
        </section>
      })}
    </div>
  )
}
