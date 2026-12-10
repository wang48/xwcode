import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ConnectionState, HostRuntimeCapabilities, RemoteClient, RemoteHostInfo } from '../lib/types.js'
import { HostDetails } from './HostDetails'
import { CONNECTION_LABEL } from './host-connection'
import { formatLastSeen } from './format'
import type { ServerHealth } from './useServerHealth'
import { hostMenuButton, useHostPopoverPosition } from './useHostPopoverPosition'
import { useMediaQuery } from './useMediaQuery'
import { isDialogBackdrop } from './dialog-backdrop'
import { ServerEndpoints } from './ServerEndpoints'
import { PwaInstallAction } from './PwaInstallAction'
import {
  IconAlertCircle,
  IconCheck,
  IconChevronRight,
  IconGlobe,
  IconInfo,
  IconMonitor,
  IconRefresh,
  IconSettings,
  IconX,
} from './icons'

import { defaultHostPreferences, type HostPreferences } from './host-preferences'
import type { CatalogSnapshot } from './session-groups'

function displayPlatform(platform: string) {
  return platform.replace(/^win32\b/i, 'Windows').replace(/^darwin\b/i, 'macOS').replace(/^linux\b/i, 'Linux')
}

type DetailView = { id: string; settings: boolean }

export interface HostPickerProps {
  client: RemoteClient
  capabilities?: HostRuntimeCapabilities
  serverHealth: ServerHealth
  preferences: Record<string, HostPreferences>
  catalogs: Record<string, CatalogSnapshot>
  onSave: (id: string, settings: HostPreferences) => void
  sessionFilter: string | undefined
  onShowAll: () => void
  activeId?: string
  currentHost?: RemoteHostInfo
  connection: ConnectionState
  onReconnectHost?: () => void
  isMock: boolean
  hosts: RemoteHostInfo[]
  loading: boolean
  retryConnection: boolean
  error?: string
  connectingHostId?: string
  onConnect: (host: RemoteHostInfo, keepPickerOpen?: boolean) => void
  onDismiss: () => void
  onRefresh: () => void
  onSignIn?: () => void
}

export function HostPicker({
  client, activeId, currentHost, connection, onReconnectHost, isMock, sessionFilter, onShowAll, serverHealth,
  preferences, catalogs, onSave, capabilities,
  hosts,
  loading,
  retryConnection,
  error,
  connectingHostId,
  onConnect,
  onDismiss,
  onRefresh,
  onSignIn,
}: HostPickerProps) {
  const [view, setView] = useState<DetailView>()
  const [manageError, setManageError] = useState(false)
  const panel = useRef<HTMLElement>(null)
  const restoreSheet = useRef(false)
  const mobile = useMediaQuery('(max-width: 719px)')
  const Surface = mobile ? 'dialog' : 'div'
  const listScroll = useRef(0)
  const previousView = useRef<DetailView>(undefined)
  useHostPopoverPosition(panel, !mobile)
  useLayoutEffect(() => {
    const sheet = panel.current
    if (!(sheet instanceof HTMLDialogElement)) return
    sheet.showModal()
    return () => sheet.close()
  }, [mobile])
  const missingHost = currentHost && !hosts.some(host => host.deviceId === currentHost.deviceId) ? currentHost : undefined
  const visibleHosts = missingHost ? [missingHost, ...hosts] : hosts
  const detailHost = view && visibleHosts.find(host => host.deviceId === view.id)
  const detailId = detailHost?.deviceId

  function deviceLabel(id: string) {
    const suffix = id.slice(-6)
    return visibleHosts.some(other => other.deviceId !== id && other.deviceId.endsWith(suffix)) ? id : suffix
  }

  function back() {
    setView(value => value?.settings ? { ...value, settings: false } : undefined)
  }
  useLayoutEffect(() => {
    const root = panel.current
    if (!root) return
    const previous = previousView.current
    previousView.current = view
    if (view && !detailId) { setView(undefined); return }
    root.scrollTop = view ? 0 : listScroll.current
    const selector = view
      ? previous?.settings && !view.settings ? '[data-testid=host-details-settings]' : '[data-testid=host-details-back]'
      : previous && `[data-details-for="${CSS.escape(previous.id)}"]`
    const target = (selector && root.querySelector<HTMLButtonElement>(selector)) || root
    target.focus({ preventScroll: true })
  }, [view, detailId, mobile])
  useEffect(() => {
    if (mobile) return
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !panel.current?.contains(event.target) && !hostMenuButton()?.contains(event.target)) onDismiss()
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (view) back()
      else { onDismiss(); hostMenuButton()?.focus({ preventScroll: true }) }
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [view, onDismiss, mobile])
  const errorBanner = error ? <div className="banner-error" role="alert" data-testid="host-error">
    <IconAlertCircle size={15} /><span>{error}</span>
    {onSignIn && <button type="button" className="connection-retry" onClick={onSignIn}>重新登录</button>}
  </div> : null

  return (
    <Surface ref={(element: HTMLElement | null) => { panel.current = element }} tabIndex={-1} role="dialog"
      className="host-picker-dropdown" aria-labelledby="picker-title" data-testid="host-picker"
      onKeyDown={event => {
        if (!mobile || event.key !== 'Escape' || event.defaultPrevented) return
        event.preventDefault()
        event.stopPropagation()
        if (view) back()
        else onDismiss()
      }}
      onCancel={event => {
        event.preventDefault()
        // Repeated system back requests can force a native close. Finish the
        // inner navigation in the same sheet as a tap on its back button.
        restoreSheet.current = Boolean(view) && !event.cancelable
        if (view) back()
        else onDismiss()
      }}
      onClose={event => {
        const sheet = event.currentTarget
        if (restoreSheet.current && sheet instanceof HTMLDialogElement && sheet.isConnected && !sheet.open) sheet.showModal()
        restoreSheet.current = false
      }}
      onClick={event => {
        if (mobile && isDialogBackdrop(event)) onDismiss()
      }}>
      {detailHost && view ? <HostDetails key={detailHost.deviceId} host={detailHost} platform={displayPlatform(detailHost.platform)}
        deviceLabel={deviceLabel(detailHost.deviceId)}
        preferences={preferences[view.id] ?? defaultHostPreferences} catalog={catalogs[view.id]}
        client={activeId === view.id && connection === 'connected' && !connectingHostId ? client : undefined}
        capabilities={capabilities} settingsOpen={view.settings} error={errorBanner}
        canConnect={(detailHost !== missingHost && detailHost.online) || (detailHost.deviceId === currentHost?.deviceId && !!onReconnectHost)}
        connecting={connectingHostId ? connectingHostId === view.id : connection === 'connecting' && currentHost?.deviceId === view.id}
        switchingHost={!!connectingHostId}
        onConnect={() => onConnect(detailHost, true)} onSettings={() => setView({ ...view, settings: true })}
        onBack={back} onSave={onSave} onDismiss={onDismiss} /> : <>
      <header><strong id="picker-title">{sessionFilter === undefined ? '选择主机' : '会话范围'}</strong>
        {isMock && <span className="dev-badge">演示</span>}
        <span className="picker-relay-state connection-indicator" role="status" data-state={serverHealth.state}>
          <span className="state-dot" aria-hidden="true" />{serverHealth.label}
        </span>
        {retryConnection || serverHealth.state === 'error' ? (
          <button type="button" className="connection-retry" data-testid="host-refresh" disabled={loading}
            aria-label="重新检查服务器并刷新主机列表" onClick={onRefresh}>{loading ? '正在重连…' : '重连'}</button>
        ) : (
          <button type="button" className="icon-btn" data-testid="host-refresh" aria-label="刷新主机列表" title="刷新主机列表"
            disabled={loading} onClick={onRefresh}><IconRefresh size={15}/></button>
        )}
        {mobile && <button type="button" className="icon-btn" aria-label="关闭主机列表" onClick={onDismiss}><IconX size={20}/></button>}
      </header>
      {!isMock && <PwaInstallAction placement="workspace" />}
      <ServerEndpoints current={serverHealth.target} />
      {errorBanner}

        <div className="host-list" data-testid="host-list" aria-busy={loading}>
          {sessionFilter !== undefined && <button
            type="button" className="host-card host-scope-all" data-testid="host-scope-all"
            aria-pressed={sessionFilter === 'all'} disabled={Boolean(connectingHostId)} onClick={onShowAll}
          >
            <span className="host-icon"><IconMonitor size={19}/></span>
            <span className="host-meta"><span className="host-name">全部主机</span></span>
            {sessionFilter === 'all' && <IconCheck size={15}/>}
          </button>}
          {loading && !visibleHosts.length ? (
            <>
              <div className="host-skeleton" />
              <div className="host-skeleton" />
            </>
          ) : visibleHosts.length === 0 && error ? null : visibleHosts.length === 0 ? (
            <div className="empty-state" data-testid="host-empty">
              <h3>还没有可用主机</h3>
              <p>
                在电脑上启动主机服务，并用同一账号连接上方的服务器。主机上线后会自动出现在这里。
              </p>
            </div>
          ) : (
            visibleHosts.map(host => {
              const platform = displayPlatform(host.platform)
              const HostIcon = /windows|mac|linux/i.test(platform) ? IconMonitor : IconGlobe
              const connecting = connectingHostId ? connectingHostId === host.deviceId
                : connection === 'connecting' && host.deviceId === currentHost?.deviceId
              const current = connection === 'connected' && host.deviceId === activeId
              const online = host !== missingHost && host.online
              const retry = host.deviceId === currentHost?.deviceId && !!onReconnectHost && (connection === 'disconnected' || connection === 'error')
              const settings = preferences[host.deviceId] ?? defaultHostPreferences
              const name = settings.alias || host.name
              const sameName = visibleHosts.some(other => other.deviceId !== host.deviceId && (preferences[other.deviceId]?.alias || other.name) === name)
              const identifier = sameName ? deviceLabel(host.deviceId) : ''
              const selected = sessionFilter === host.deviceId
              return (
                <div key={host.deviceId} className="host-settings-row" data-selected={(sessionFilter === undefined ? current : selected) || undefined}>
                <button
                  type="button"
                  className={
                    online || current ? 'host-card online' : 'host-card offline'
                  }
                  data-testid="host-item"
                  data-host-id={host.deviceId}
                  data-online={online}
                  data-reconnect={retry || undefined}
                  disabled={(!online && !current && !retry) || connecting || Boolean(connectingHostId)}
                  aria-label={retry ? `重连主机 ${name} · ${sameName ? identifier + ' · ' : ''}${CONNECTION_LABEL[connection]}` : undefined}
                  aria-pressed={sessionFilter === undefined ? undefined : selected}
                  title={current ? `${name} · 已连接` : retry ? `重连主机 ${name}` : online ? `连接到 ${name}` : `${name} · 离线`}
                  onClick={() => {
                    if (retry) onReconnectHost?.()
                    else if (current && sessionFilter === undefined) onDismiss()
                    else onConnect(host)
                  }}
                >
                  <span className="host-icon">
                    <HostIcon size={19} />
                  </span>
                  <span className="host-meta">
                    <span className="host-name">{name}</span>
                    <span className="host-sub" title={sameName ? host.deviceId : undefined}>{sameName ? `${identifier} · ${platform}` : platform}
                      {retry && <> · <span className="connection-indicator" data-state={connection}>{CONNECTION_LABEL[connection]}</span></>}
                    </span>
                    {!current && host !== missingHost && !online && host.lastSeenAt !== undefined && (
                      <span className="host-sub">上次在线 {formatLastSeen(host.lastSeenAt)}</span>
                    )}
                  </span>
                  <span className="host-status connection-indicator" data-current={current} data-state={connecting ? 'connecting' : current ? 'connected' : undefined}>
                    {connecting ? (
                      <><span className="spinner" aria-hidden="true" />连接中</>
                    ) : current ? (
                      <>{(sessionFilter === undefined || selected) && <IconCheck size={13} />}已连接</>
                    ) : retry ? (
                      <><IconRefresh size={13} />重连</>
                    ) : online ? (
                      '在线'
                    ) : '离线'}
                  </span>
                </button>
                <button type="button" className="host-detail-link" data-testid="host-settings" data-details-for={host.deviceId}
                  title={name + ' 的主机详情'} aria-label={name + ' 的主机详情'} onClick={() => {
                    listScroll.current = panel.current?.scrollTop ?? 0
                    setView({ id: host.deviceId, settings: false })
                  }}><IconInfo size={17}/></button>
                </div>
              )
            })
          )}
        </div>
        {window.desktopSettings?.onReadHostDirectory && <div className="host-manager-link">
          <button type="button" className="link-btn" onClick={async () => {
            try {
              await window.desktopSettings!.open('hosts')
              onDismiss()
            } catch { setManageError(true) }
          }}><IconSettings size={16}/>管理主机<IconChevronRight size={14}/></button>
          {manageError && <span role="alert">无法打开主机设置，请重试。</span>}
        </div>}
      </>}
    </Surface>
  )
}
