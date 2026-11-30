import { useEffect, useRef, useState } from 'react'
import type { ConnectionState, RemoteHostInfo } from '../lib/types.js'
import { CONNECTION_LABEL } from './host-connection'
import { formatLastSeen } from './format'
import type { ServerHealth } from './useServerHealth'
import { hostMenuButton, useHostPopoverPosition } from './useHostPopoverPosition'
import {
  IconAlertCircle,
  IconCheck,
  IconChevronRight,
  IconGlobe,
  IconMonitor,
  IconRefresh,
  IconSettings,
} from './icons'

import { BACKEND_META, BACKEND_ORDER } from './backend'
import { defaultHostPreferences, type HostPreferences } from './host-preferences'
import type { CatalogSnapshot } from './session-groups'

export interface HostPickerProps {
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
  onConnect: (host: RemoteHostInfo) => void
  onDismiss: () => void
  onRefresh: () => void
  onSignIn?: () => void
}

export function HostPicker({
  activeId, currentHost, connection, onReconnectHost, isMock, sessionFilter, onShowAll, serverHealth,
  preferences, catalogs, onSave,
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
  const [editing, setEditing] = useState<string>()
  const [draft, setDraft] = useState(defaultHostPreferences)
  const [saveError, setSaveError] = useState('')
  const panel = useRef<HTMLDivElement>(null)
  useHostPopoverPosition(panel)
  const editorTrigger = useRef<HTMLButtonElement>(null)
  const missingHost = currentHost && !hosts.some(host => host.deviceId === currentHost.deviceId) ? currentHost : undefined
  const visibleHosts = missingHost ? [missingHost, ...hosts] : hosts
  function closeEditor() {
    setEditing(undefined)
    editorTrigger.current?.focus({ preventScroll: true })
  }
  useEffect(() => { panel.current?.focus({ preventScroll: true }) }, [])
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !panel.current?.contains(event.target) && !hostMenuButton()?.contains(event.target)) onDismiss()
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (editing) closeEditor()
      else { onDismiss(); hostMenuButton()?.focus({ preventScroll: true }) }
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [editing, onDismiss])
  return (
    <div ref={panel} tabIndex={-1} role="dialog" className="host-picker-dropdown" aria-labelledby="picker-title" data-testid="host-picker">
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
      </header>
        {error !== undefined && error !== '' ? (
          <div className="banner-error" role="alert" data-testid="host-error">
            <IconAlertCircle size={15} />
            <span>{error}</span>
            {onSignIn && <button type="button" className="connection-retry" onClick={onSignIn}>重新登录</button>}
          </div>
        ) : null}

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
                在要连接的电脑上启动主机服务，使用同一账号登录服务器，然后刷新主机列表。
              </p>
            </div>
          ) : (
            visibleHosts.map(host => {
              const platform = host.platform.replace(/^win32\b/i, 'Windows').replace(/^darwin\b/i, 'macOS').replace(/^linux\b/i, 'Linux')
              const HostIcon = /windows|mac|linux/i.test(platform) ? IconMonitor : IconGlobe
              const connecting = connectingHostId ? connectingHostId === host.deviceId
                : connection === 'connecting' && host.deviceId === currentHost?.deviceId
              const current = connection === 'connected' && host.deviceId === activeId
              const online = host !== missingHost && host.online
              const retry = host.deviceId === currentHost?.deviceId && !!onReconnectHost && (connection === 'disconnected' || connection === 'error')
              const settings = preferences[host.deviceId] ?? defaultHostPreferences
              const name = settings.alias || host.name
              const sameName = visibleHosts.some(other => other.deviceId !== host.deviceId && (preferences[other.deviceId]?.alias || other.name) === name)
              const deviceSuffix = host.deviceId.slice(-6)
              const deviceLabel = visibleHosts.some(other => other.deviceId !== host.deviceId && other.deviceId.endsWith(deviceSuffix))
                ? host.deviceId : deviceSuffix
              const selected = sessionFilter === host.deviceId
              return (
                <div key={host.deviceId} className="host-settings-row">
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
                  aria-label={retry ? `重连主机 ${name} · ${sameName ? deviceLabel + ' · ' : ''}${CONNECTION_LABEL[connection]}` : undefined}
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
                    <span className="host-sub" title={sameName ? host.deviceId : undefined}>{sameName ? `${deviceLabel} · ${platform}` : platform}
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
                      <>在线<IconChevronRight size={13} /></>
                    ) : '离线'}
                  </span>
                </button>
                <button type="button" className="icon-btn" aria-label={name + ' 的主机设置'} title={name + ' 的主机设置'} data-testid="host-settings"
                  aria-expanded={editing === host.deviceId} onClick={event => {
                    editorTrigger.current = event.currentTarget
                    setEditing(editing === host.deviceId ? undefined : host.deviceId)
                    setDraft(settings)
                    setSaveError('')
                  }}><IconSettings size={16}/></button>
                {editing === host.deviceId && <form className="host-preferences" onSubmit={event => {
                  event.preventDefault()
                  try {
                    onSave(host.deviceId, {...draft, alias:draft.alias.trim()})
                    closeEditor()
                  } catch { setSaveError('保存失败，请检查浏览器是否允许本地存储。') }
                }}>
                  {(host.harnessVersion || host.clientVersion) && (
                    <p className="host-version">{[
                      host.harnessVersion && `Harness ${host.harnessVersion}`,
                      host.clientVersion && `Client ${host.clientVersion}`,
                    ].filter(Boolean).join(' · ')}</p>
                  )}
                  <label>主机显示名称<input autoFocus maxLength={80} value={draft.alias} placeholder={host.name}
                    onChange={event => setDraft({...draft, alias:event.target.value})}/></label>
                  <fieldset><legend>显示的会话</legend>
                    {BACKEND_ORDER.filter(source => ['harness','codex','claude'].includes(source) ||
                      draft.sources.includes(source) || catalogs[host.deviceId]?.sessions.some(item => item.backend === source)
                    ).map(source => <label key={source}><input type="checkbox" data-source={source}
                      checked={draft.sources.includes(source)} disabled={source === 'harness'}
                      onChange={event => setDraft({...draft, sources:event.target.checked ? [...draft.sources, source] : draft.sources.filter(item => item !== source)})}/>
                      {BACKEND_META[source].label}</label>)}
                  </fieldset>
                  {saveError && <span role="alert">{saveError}</span>}
                  <div className="host-preference-actions"><button type="button" className="btn-ghost" onClick={closeEditor}>取消</button>
                    <button type="submit" className="btn-primary">保存</button></div>
                </form>}
                </div>
              )
            })
          )}
        </div>

    </div>
  )
}
