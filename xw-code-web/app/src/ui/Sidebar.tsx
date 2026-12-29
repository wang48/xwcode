import { useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from 'react'
import type { ConnectionState, RemoteHostInfo, SessionInfo } from '../lib/types.js'
import { CONNECTION_LABEL } from './host-connection'
import { IconArchive, IconPlus, IconX } from './icons'
import { SessionList, type LiveSessionStatus, type ProjectActions, type SessionListFolds, type WideListActions } from './SessionList'
import { SourceOrderEditor, SourceOrderToggle, useSessionSourceOrder } from './SourceOrderControls'
import type { SessionGroup, SourceNotices } from './session-groups.js'

export interface SidebarProps {
  syncStatus: string
  wide?: WideListActions | undefined
  onShowArchive: () => void
  inert: boolean
  showSettingsHeading: boolean
  shortcuts?: ReactNode
  searchField?: ReactNode
  sourceNotices: SourceNotices
  searchEmptyText?: string | undefined
  folds: SessionListFolds
  projectActions: ProjectActions
  host: RemoteHostInfo | undefined
  connection: ConnectionState
  showConnectionFooter: boolean
  onReconnectHost?: () => void
  isMock: boolean
  groups: SessionGroup[]
  loading: boolean
  selectedSessionId: string | undefined
  liveSession: LiveSessionStatus | undefined
  unreadSessions: ReadonlySet<string>
  showHost: boolean
  creatingSession: boolean
  onSelectSession: (group: SessionGroup, session: SessionInfo) => void
  onNewSession: () => void
  onCloseDrawer: () => void
}

export function Sidebar({
  syncStatus,
  wide,
  onShowArchive,
  inert,
  showSettingsHeading,
  shortcuts,
  searchField,
  sourceNotices,
  searchEmptyText,
  folds,
  projectActions,
  host,
  connection,
  showConnectionFooter,
  onReconnectHost,
  isMock,
  groups,
  loading,
  selectedSessionId,
  liveSession,
  unreadSessions,
  showHost,
  creatingSession,
  onSelectSession,
  onNewSession,
  onCloseDrawer,
}: SidebarProps) {
  const totalSessions = groups.reduce((total, group) => total + group.sessions.length, 0)
  const order = useSessionSourceOrder(groups, sourceNotices, folds.query)
  const scroll = useRef<HTMLDivElement>(null)
  const savedTop = useRef(0)
  const hidden = inert || showSettingsHeading
  useLayoutEffect(() => {
    savedTop.current = 0
  }, [folds.scope])
  useLayoutEffect(() => {
    if (!hidden && scroll.current) scroll.current.scrollTop = savedTop.current
  }, [folds.scope, hidden])
  // Use actual visible rows so pinned items, folds and source order match
  // what the user sees. Never keep an index across catalog refreshes.
  function navigateResults(event: KeyboardEvent<HTMLElement>) {
    if (!wide || hidden || event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229 ||
        event.shiftKey || event.metaKey || event.altKey || event.ctrlKey ||
        !['ArrowDown', 'ArrowUp', 'Escape'].includes(event.key)) return
    const input = event.currentTarget.querySelector<HTMLInputElement>('input[type=search]')
    const fromSearch = event.target === input
    if (!input || !(event.target instanceof HTMLElement) || (!fromSearch && !event.target.matches('button.session-row'))) return
    if (event.key === 'Escape') {
      if (fromSearch) return
      event.preventDefault()
      input.focus()
      return
    }
    const rows = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button.session-row:enabled'))
    if (!rows.length) return
    const index = fromSearch ? (event.key === 'ArrowUp' ? rows.length : -1) : rows.indexOf(event.target)
    const next = rows[index + (event.key === 'ArrowUp' ? -1 : 1)] ?? input
    event.preventDefault()
    next.focus({ preventScroll: true })
    next.scrollIntoView({ block: 'nearest' })
  }
  const state = !host && !onReconnectHost && connection === 'disconnected' ? 'idle' : connection
  return (
    <aside id="workspace-sidebar" className="sidebar" data-testid="sidebar" aria-label={showSettingsHeading ? '设置' : '会话侧栏'} inert={inert}
      onKeyDown={navigateResults}>
      {showSettingsHeading && <h1 className="sidebar-settings-heading">设置</h1>}
      <div className="sidebar-inner" hidden={showSettingsHeading}>
        <div className="sidebar-actions">
          <button
            type="button"
            className="new-session-btn"
            data-testid="new-session"
            title="新建会话"
            disabled={creatingSession}
            onClick={onNewSession}
          >
            <span className="plus-tile">
              {creatingSession ? <span className="spinner" aria-hidden="true" /> : <IconPlus size={16} />}
            </span>
            新建会话
          </button>
          <button
            type="button"
            className="icon-btn sidebar-close"
            data-testid="sidebar-close"
            title="关闭侧栏"
            aria-label="关闭侧栏"
            onClick={onCloseDrawer}
          >
            <IconX size={17} />
          </button>
        </div>

        {shortcuts}
        <div className="sidebar-list-head">
          <div className="side-label">
            <span className="source-order-heading">会话<SourceOrderToggle order={order} />
              <small className="session-sync-label" aria-label={'会话列表' + syncStatus}>{syncStatus}</small>
            </span>
            {wide ? <button type="button" className="source-order-toggle" disabled={!wide.connected || wide.pending}
              data-testid="show-archived-sessions" aria-label="已归档会话" title="已归档会话" onClick={onShowArchive}>
              <IconArchive size={16} />
            </button> : <span>{loading ? '…' : totalSessions}</span>}
          </div>
          {searchField}
        </div>
        <div className="sidebar-scroll" ref={scroll} onScroll={event => {
          if (!hidden) savedTop.current = event.currentTarget.scrollTop
        }}>
          {hidden ? null : order.editing ? <SourceOrderEditor order={order} /> : <SessionList
            wide={wide}
            sources={order.sources}
            sourceNotices={sourceNotices}
            folds={folds}
            projectActions={projectActions}
            groups={groups}
            loading={loading}
            selectedSessionId={selectedSessionId}
            liveSession={liveSession}
            unreadSessions={unreadSessions}
            showHost={showHost}
            skeletonCount={6}
            emptyText={searchEmptyText ?? '暂无会话。选择「新建会话」开始。'}
            onSelect={onSelectSession}
          />}
        </div>

        {showConnectionFooter && <div className="sidebar-foot">
          <span className="foot-host connection-indicator" data-state={state}
            data-testid="host-connection-state" role="status" title={host ? host.name + ' · ' + CONNECTION_LABEL[connection] : undefined}>
            <span className="state-dot" aria-hidden="true" />
            {host && <span className="foot-host-name">{host.name}</span>}
            <span className="foot-host-state">{host ? CONNECTION_LABEL[connection] : connection === 'error' ? '电脑连接失败' : connection === 'connecting' ? '正在连接电脑' : '尚未选择电脑'}</span>
          </span>
          {onReconnectHost && (connection === 'disconnected' || connection === 'error') &&
            <button type="button" className="connection-retry" data-testid="sidebar-reconnect" title="重新连接电脑"
              aria-label="重新连接电脑" onClick={onReconnectHost}>重连</button>}
          {isMock ? <span className="dev-badge">演示</span> : null}
        </div>}
      </div>
    </aside>
  )
}
