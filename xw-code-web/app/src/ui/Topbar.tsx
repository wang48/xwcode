import { SessionTitle } from './SessionTitle'
import { previewInstance } from './instance'
import type { ServerHealth } from './useServerHealth'
import { HostMenuButton } from './HostMenuButton'
import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { AccountMenu, SearchToggle, ThemeToggle } from './WorkspaceTools'
import { PwaInstallAction } from './PwaInstallAction'
import { SessionSearch } from './SessionSearch'
import { CONNECTION_LABEL } from './host-connection'
import { backendLabel, backendOf } from './backend'
import type {
  AccountInfo,
  RemoteClient,
  ConnectionState,
  RemoteHostInfo,
  SessionInfo,
  WorkspaceInfo,
} from '../lib/types.js'
import type { Theme } from './theme.js'
import { IconChevronLeft, IconMenu } from './icons'

export interface TopbarProps {
  client: RemoteClient
  settingsVisible: boolean
  isMobile: boolean
  screen: 'sessions' | 'chat'
  host: RemoteHostInfo | undefined
  pickerOpen: boolean
  connection: ConnectionState
  serverHealth: ServerHealth
  session: SessionInfo | undefined
  sharedDshWindow?: ReactNode
  syncStatus: string
  workspace: WorkspaceInfo | undefined
  account: AccountInfo | undefined
  theme: Theme
  isMock: boolean
  switchingHostId: string | undefined
  searchOpen: boolean
  onOpenMatch: (() => void) | undefined
  query: string
  onToggleSidebar: () => void
  onBack: () => void
  onToggleSearch: () => void
  onQueryChange: (query: string) => void
  scopeLabel: string | undefined
  onOpenHostPicker: (mode?: 'session-scope') => void
  onShowArchive: () => void
  onToggleTheme: () => void
  onDisconnect: () => void
  onLogout: () => void
}

export function Topbar({
  client,
  settingsVisible,
  isMobile,
  screen,
  host,
  pickerOpen,
  connection,
  serverHealth,
  session,
  sharedDshWindow,
  syncStatus,
  workspace,
  account,
  theme,
  isMock,
  switchingHostId,
  searchOpen,
  onOpenMatch,
  query,
  onToggleSidebar,
  onBack,
  onToggleSearch,
  onQueryChange,
  scopeLabel,
  onOpenHostPicker,
  onShowArchive,
  onToggleTheme,
  onDisconnect,
  onLogout,
}: TopbarProps) {
  const searchButton = useRef<HTMLButtonElement>(null)
  const searchInput = useRef<HTMLInputElement>(null)
  // Only a request to open search should bring up the software keyboard.
  useLayoutEffect(() => {
    if (searchOpen) searchInput.current?.focus()
  }, [searchOpen])
  const isChatScreen = isMobile && screen === 'chat'
  const showScope = isMobile && screen === 'sessions' && Boolean(host && account)
  const hostLabel = (showScope ? scopeLabel : host?.name) ?? (account ? '选择主机' : '连接服务器')
  const hostDescription = showScope ? '选择会话范围与主机，当前范围：' + hostLabel : host ? '切换主机，当前主机：' + host.name : hostLabel
  const hostStatus = isMobile && connection !== 'connected' && host ? '主机' + CONNECTION_LABEL[connection] : undefined
  const subtitle = [isChatScreen && previewInstance && '预览', workspace?.title,
    isChatScreen && host?.name, session && backendLabel(backendOf(session)), hostStatus].filter(Boolean).join(' · ')
  const hostState = host ? connection : 'idle'
  const indicatorState = !host || serverHealth.state === 'error' ? serverHealth.state : hostState
  const indicatorLabel = host ? `${serverHealth.label}，主机${CONNECTION_LABEL[hostState]}` : serverHealth.label

  return (
    <header className={isChatScreen ? 'topbar topbar-chat' : 'topbar'} data-mobile-home={isMobile && !isChatScreen || undefined}>
      <div className="topbar-left">
        {isChatScreen ? (
          <button
            type="button"
            className="icon-btn"
            data-testid="back-button"
            title="返回会话列表"
            aria-label="返回会话列表"
            onClick={onBack}
          >
            <IconChevronLeft size={19} />
          </button>
        ) : !isMobile || window.desktopChrome ? null : (
          <button
            type="button"
            className="icon-btn"
            data-testid="sidebar-toggle"
            title="打开侧栏"
            aria-label="打开侧栏"
            onClick={onToggleSidebar}
          >
            <IconMenu size={19} />
          </button>
        )}
      </div>

      <div className="topbar-center">
        {isMobile && !isChatScreen ? (
          <div className="menu host-dropdown" data-testid="host-dropdown" data-menu-root>
            <HostMenuButton placement="toolbar" label={hostLabel} description={hostDescription}
              connection={indicatorState} statusLabel={indicatorLabel}
              open={pickerOpen} busy={switchingHostId !== undefined} onClick={() => onOpenHostPicker(showScope ? 'session-scope' : undefined)} />
          </div>
        ) : session && !settingsVisible ? (
          <div className="topbar-chat-title" data-testid="chat-header">
            <SessionTitle title={session.title} subtitle={subtitle} path={workspace?.path ?? session.cwd} singleLine={!isMobile} />
            {backendOf(session) === 'harness' && syncStatus === '已同步' ? (
              <span className="session-sync-label" data-testid="session-sync-status" role="status"
                title="已同步到当前主机。独立 DSH 窗口可能不会立即显示新会话，请在任务结束后完全退出并重新打开 DSH。">已同步到主机</span>
            ) : <span className="session-sync-label" data-testid="session-sync-status" role="status">{syncStatus}</span>}
          </div>
        ) : null}
      </div>
      {sharedDshWindow}
      {isChatScreen && !isMock && <PwaInstallAction placement="toolbar" />}
      {isChatScreen && <HostMenuButton placement="chat" label={hostLabel} description={hostDescription}
        connection={indicatorState} statusLabel={indicatorLabel}
        open={pickerOpen} busy={switchingHostId !== undefined} onClick={() => onOpenHostPicker()} />}

      {isMobile && !isChatScreen && <div className="topbar-right">
        {window.desktopSettings && <ThemeToggle theme={theme} onToggleTheme={onToggleTheme} />}
        {!window.desktopSettings && <AccountMenu client={client} account={account} theme={theme} host={host} isMock={isMock}
          onShowArchive={connection === 'connected' && !switchingHostId ? onShowArchive : undefined}
          onToggleTheme={onToggleTheme} onOpenHostPicker={onOpenHostPicker} onDisconnect={onDisconnect} onLogout={onLogout} />}
      </div>}
      {isMobile && !isChatScreen && <div className="mobile-session-search">
        {searchOpen ? <SessionSearch inputRef={searchInput} query={query} onQueryChange={onQueryChange} onOpenMatch={onOpenMatch} onClose={() => {
          onToggleSearch()
          requestAnimationFrame(() => searchButton.current?.focus())
        }} /> : <SearchToggle onToggleSearch={onToggleSearch} ref={searchButton} />}
      </div>}
    </header>
  )
}
