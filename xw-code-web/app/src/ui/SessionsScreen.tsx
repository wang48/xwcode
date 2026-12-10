import { useEffect, useRef } from 'react'
import { IconPlus } from './icons'
import { SessionList, type LiveSessionStatus, type ProjectActions, type SessionListFolds } from './SessionList'
import { SourceOrderEditor, SourceOrderToggle, useSessionSourceOrder } from './SourceOrderControls'
import type { SessionGroup } from './session-groups.js'
import type { SessionInfo } from '../lib/types.js'
import { useChromeAutoHide } from './useChromeAutoHide'

export interface SessionsScreenProps {
  syncStatus: string
  harnessNotice?: string | undefined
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
  syncStatus,
  harnessNotice,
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
  const order = useSessionSourceOrder(groups, harnessNotice)
  const { handleChromeScroll, resetChrome } = useChromeAutoHide(onChromeAutoHide)

  // Show the toolbar again when returning to the list.
  useEffect(() => {
    resetChrome()
  }, [resetChrome])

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
          harnessNotice={harnessNotice}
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
          onSelect={onSelect}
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
