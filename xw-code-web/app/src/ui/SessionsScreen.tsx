import { useLayoutEffect, useRef, type RefObject } from 'react'
import { IconPlus } from './icons'
import { SessionList, type LiveSessionStatus, type ProjectActions, type SessionListFolds } from './SessionList'
import { SourceOrderEditor, SourceOrderToggle, useSessionSourceOrder } from './SourceOrderControls'
import type { SessionGroup, SourceNotices } from './session-groups.js'
import type { SessionInfo } from '../lib/types.js'
import { useChromeAutoHide } from './useChromeAutoHide'

export interface SessionsScreenProps {
  scope: string
  listPosition: RefObject<{ scope: string; top: number; anchor?: { selector: string; offset: number } }>
  syncStatus: string
  sourceNotices: SourceNotices
  folds: SessionListFolds
  projectActions: ProjectActions
  groups: SessionGroup[]
  loading: boolean
  selectedSessionId: string | undefined
  selectedHostId: string | undefined
  liveSession: LiveSessionStatus | undefined
  unreadSessions: ReadonlySet<string>
  showHost: boolean
  searching: boolean
  searchEmptyText?: string | undefined
  creatingSession: boolean
  onChromeAutoHide: (hidden: boolean) => void
  onSelect: (group: SessionGroup, session: SessionInfo) => void
  onNewSession: () => void
}

/** Mobile-first full-screen session browser (Codex-style). */
export function SessionsScreen({
  scope,
  listPosition,
  syncStatus,
  sourceNotices,
  folds,
  projectActions,
  groups,
  loading,
  selectedSessionId,
  selectedHostId,
  liveSession,
  unreadSessions,
  showHost,
  searching,
  searchEmptyText,
  creatingSession,
  onChromeAutoHide,
  onSelect,
  onNewSession,
}: SessionsScreenProps) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const order = useSessionSourceOrder(groups, sourceNotices, folds.query)
  const { handleChromeScroll, resetChrome } = useChromeAutoHide(onChromeAutoHide)

  // Opening a chat unmounts this screen. Keep the row under the user's thumb
  // even if the catalog has moved the session up while they were away.
  useLayoutEffect(() => {
    const list = scrollRef.current
    if (!list) return
    resetChrome()
    const saved = listPosition.current
    if (saved.scope !== scope) {
      listPosition.current = { scope, top: 0 }
      list.scrollTop = 0
    } else {
      const anchor = saved.anchor
      const row = anchor && list.querySelector(anchor.selector)
      list.scrollTop = row ? list.scrollTop + row.getBoundingClientRect().top - list.getBoundingClientRect().top - anchor.offset : saved.top
    }
    handleChromeScroll(list, false)
  }, [scope, listPosition, handleChromeScroll, resetChrome])

  function openSession(group: SessionGroup, session: SessionInfo) {
    const list = scrollRef.current
    if (list) {
      const selector = `[data-host-id="${CSS.escape(group.hostId)}"][data-session-id="${CSS.escape(session.sessionId)}"]`
      const row = list.querySelector(selector)
      const position = { scope, top: list.scrollTop }
      listPosition.current = row ? { ...position, anchor: { selector, offset: row.getBoundingClientRect().top - list.getBoundingClientRect().top } } : position
    }
    onSelect(group, session)
  }

  return (
    <section className="sessions-screen" data-testid="sessions-screen">
      <div className="sessions-head">
        <div className="source-order-heading"><h2>会话</h2>
          <small className="session-sync-label" aria-label={'会话列表' + syncStatus}>{syncStatus}</small>
          <SourceOrderToggle order={order} />
        </div>
      </div>

      <div
        className="sessions-scroll"
        ref={scrollRef}
        onScroll={() => {
          const element = scrollRef.current
          if (element !== null) handleChromeScroll(element)
        }}
      >
        {order.editing ? <SourceOrderEditor order={order} /> : <SessionList
          sources={order.sources}
          mobileHome={{ hostId: selectedHostId, searching }}
          sourceNotices={sourceNotices}
          folds={folds}
          projectActions={projectActions}
          groups={groups}
          loading={loading}
          selectedSessionId={selectedSessionId}
          liveSession={liveSession}
          unreadSessions={unreadSessions}
          showHost={showHost}
          skeletonCount={8}
          emptyText={searchEmptyText ?? '还没有会话，点击「新建」开始一段新对话。'}
          onSelect={openSession}
        />}
      </div>
      <div className="sessions-footer">
        <button type="button" className="sessions-new-btn" disabled={creatingSession} onClick={onNewSession}>
          {creatingSession ? <span className="spinner" aria-hidden="true" /> : <IconPlus size={18} />}
          新建会话
        </button>
      </div>
    </section>
  )
}
