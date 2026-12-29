import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { AccountInfo, ConnectionState, RemoteHostInfo } from '../lib/types.js'
import { sameHost, type HostChannel } from './host-connections'
import { HostDetails, HostTransport } from './HostDetails'
import { CONNECTION_LABEL } from './host-connection'
import { formatLastSeen } from './format'
import type { ServerHealth } from './useServerHealth'
import { hostMenuButton, useHostPopoverPosition } from './useHostPopoverPosition'
import { useMediaQuery } from './useMediaQuery'
import { isDialogBackdrop } from './dialog-backdrop'
import { ServerEndpoints } from './ServerEndpoints'
import { serverOrigin } from './login-history'
import { PwaInstallAction } from './PwaInstallAction'
import {
  IconAlertCircle,
  IconCheck,
  IconChevronLeft,
  IconChevronRight,
  IconGlobe,
  IconInfo,
  IconList,
  IconMonitor,
  IconPlus,
  IconRefresh,
  IconSmartphone,
  IconX,
} from './icons'

import { defaultHostPreferences, type HostPreferences } from './host-preferences'
import type { CatalogSnapshot } from './session-groups'
import './host-picker.css'

function displayPlatform(platform: string) {
  return platform.replace(/^win32\b/i, 'Windows').replace(/^darwin\b/i, 'macOS').replace(/^linux\b/i, 'Linux')
}

type PickerPage = 'guide' | { id: string; settings: boolean }

// Only the desktop publishing this device can explain a directory "offline".
// The main process verifies the workspace origin, account and device ID.
function usePublishedHostIssue(account?: AccountInfo, host?: RemoteHostInfo) {
  const [issue, setIssue] = useState<{ account: AccountInfo; host: RemoteHostInfo; message: string }>()
  const read = window.desktopSettings?.publishedHostIssue
  useEffect(() => {
    if (!read || !account || !host || account.serverUrl !== location.origin) {
      setIssue(undefined)
      return
    }
    let active = true
    let timer: number
    const refresh = async () => {
      const message = await read(account.account, host.deviceId).catch(() => undefined)
      if (!active) return
      setIssue(previous => !message ? undefined : previous?.account === account &&
        sameHost(previous.host, host) && previous.message === message ? previous : { account, host, message })
      timer = window.setTimeout(refresh, 5000)
    }
    void refresh()
    return () => { active = false; window.clearTimeout(timer) }
  }, [read, account, host?.deviceId, host?.membershipId, host?.identityKey])
  return issue && issue.account === account && host && sameHost(issue.host, host) ? issue.message : undefined
}

function localAddress(origin: string) {
  // URL canonicalizes shorthand IPv4 and IPv4-mapped IPv6 literals.
  const host = new URL(origin).hostname.replace(/\.$/, '')
  return host === 'localhost' || host.endsWith('.localhost') || host === '0.0.0.0' || /^127(?:\.\d+){3}$/.test(host) ||
    host === '[::]' || host === '[::1]' || /^\[::ffff:(?:7f[\da-f]{2}:[\da-f]+|0:0)\]$/.test(host)
}

function GuideAddress({ address }: { address: string }) {
  const value = useRef<HTMLSpanElement>(null)
  const [feedback, setFeedback] = useState('')
  async function copyAddress() {
    let copied = false
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(address)
        copied = true
      } else if (value.current) {
        // On HTTP, select the actual address. A temporary field appended to body
        // would be inert outside the modal sheet.
        const selection = window.getSelection()
        selection?.selectAllChildren(value.current)
        copied = selection?.toString() === address && document.execCommand('copy')
        if (copied) selection?.removeAllRanges()
      }
    } catch { /* The visible address remains selectable when copying is denied. */ }
    setFeedback(copied ? '已复制登录地址' : '无法自动复制，请选中地址手动复制。')
  }
  return <>
    <div className="guide-address">
      <span ref={value} dir="ltr">{address}</span>
      <button type="button" className="link-btn" onClick={copyAddress}>复制地址</button>
    </div>
    <span role="status">{feedback}</span>
  </>
}

function AddComputerGuide({ address, account, hosts, loading, onBack, onDismiss, onRefresh, onDiscover }: {
  address?: string; account?: string; hosts: RemoteHostInfo[]; loading: boolean
  onBack: () => void; onDismiss: () => void; onRefresh: () => void; onDiscover?: () => void
}) {
  const [initial] = useState(() => hosts.filter(host => host.online))
  const found = hosts.find(host => host.online && !initial.some(previous => sameHost(previous, host)))
  useEffect(() => {
    if (!onDiscover || found) return
    const timer = window.setInterval(onDiscover, 5000)
    document.addEventListener('visibilitychange', onDiscover)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onDiscover)
    }
  }, [onDiscover, found])
  return <section id="add-computer-guide" className="computer-guide" aria-labelledby="picker-title">
    <header>
      <button type="button" className="guide-back" data-testid="add-computer-back" aria-label="返回电脑列表" onClick={onBack}>
        <IconChevronLeft size={18}/>返回
      </button>
      <strong id="picker-title">添加电脑</strong>
      <button type="button" className="icon-btn" aria-label="关闭电脑列表" onClick={onDismiss}><IconX size={19}/></button>
    </header>
    <ol tabIndex={0} aria-label="添加步骤">
      <li>在要添加的电脑上打开 XW Code 桌面版
        <p>进入「允许其他设备访问这台电脑」，选择用同一账号共享。旧版点「添加这台电脑」。</p>
      </li>
      <li>用同一个地址和账号登录
        <div className="guide-login">
          {!address ? <p>请向提供登录服务的人确认登录地址。</p> : localAddress(address)
            ? <p>当前地址只在本机有效。请在第一台电脑的「设置 → 我的电脑」里点「添加另一台电脑」，查看可用地址。</p>
            : <GuideAddress key={address} address={address} />}
          {account && <div className="guide-account">账号 <bdi>{account}</bdi></div>}
        </div>
      </li>
      <li>在那台电脑上允许远程访问
        <p>点「允许远程访问这台电脑」并确认。保持 XW Code 运行。</p>
      </li>
    </ol>
    {found && <p role="status" className="guide-found">已发现在线电脑「{found.name}」</p>}
    <button type="button" className="btn-ghost" data-testid="host-refresh" disabled={loading}
      onClick={() => { onBack(); if (!found) onRefresh() }}>
      {found ? '查看电脑列表' : <><IconRefresh size={16}/>刷新电脑列表</>}
    </button>
  </section>
}

export interface HostPickerProps {
  fromSidebar?: boolean
  openSettingsFor?: string
  account?: AccountInfo
  channels: HostChannel[]
  onDisconnect: (id: string) => void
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
  directoryUnavailable: boolean
  directoryError?: string
  localNotice?: string
  switchError?: { host: RemoteHostInfo; message: string }
  connectingHostId?: string
  onDiscover?: () => void
  onConnect: (host: RemoteHostInfo, keepPickerOpen?: boolean) => void
  onDismiss: () => void
  onRefresh: () => void
  onSignIn?: () => void
}

export function HostPicker({
  fromSidebar, openSettingsFor, account, channels, onDisconnect, activeId, currentHost, connection, onReconnectHost, isMock, sessionFilter, onShowAll, serverHealth,
  preferences, catalogs, onSave,
  hosts,
  loading,
  retryConnection,
  directoryUnavailable,
  directoryError,
  localNotice,
  switchError,
  connectingHostId,
  onDiscover,
  onConnect,
  onDismiss,
  onRefresh,
  onSignIn,
}: HostPickerProps) {
  const [page, setPage] = useState<PickerPage | undefined>(() => openSettingsFor ? { id: openSettingsFor, settings: true } : undefined)
  const view = page === 'guide' ? undefined : page
  const [manageError, setManageError] = useState(false)
  const direct = !!window.desktopLocalHost
  const desktop = direct || !!window.desktopSettings?.onReadHostDirectory
  const localConsole = desktop && 'desktopLocalLogin' in window
  const mobile = useMediaQuery('(max-width: 719px)')
  // The first handshake sets currentHost while the details page is still open.
  const [openedCentered] = useState(!currentHost && !fromSidebar)
  const centered = !mobile && openedCentered
  const Surface = mobile ? 'dialog' : 'div'
  const panel = useRef<HTMLElement>(null)
  const restoreSheet = useRef(false)
  const settingsTrigger = useRef<HTMLButtonElement | null>(null)
  const [settingsVisible, setSettingsVisible] = useState(() => !!document.querySelector('.shell[data-settings-visible]'))
  const listScroll = useRef(0)
  const previousPage = useRef<PickerPage>(undefined)

  async function openSettings(section: 'join' | 'invite' | 'setup' | 'hosts' | 'use-computer', trigger: HTMLButtonElement) {
    settingsTrigger.current = trigger
    try {
      setManageError(false)
      await window.desktopSettings!.open(section)
    } catch {
      if (settingsTrigger.current === trigger) settingsTrigger.current = null
      setManageError(true)
    }
  }

  useHostPopoverPosition(panel, !mobile && !centered, undefined, fromSidebar)
  useLayoutEffect(() => {
    const picker = panel.current
    if (!centered || !picker) return
    // Measure the canvas below the toolbar so the window controls, rail and
    // collapsible sidebar stay accessible even in a short desktop window.
    const workspace = document.querySelector('.shell-main') ?? document.documentElement
    const toolbar = workspace.querySelector('.topbar-wrap')
    const position = () => {
      const bounds = workspace.getBoundingClientRect()
      const top = toolbar?.getBoundingClientRect().bottom ?? bounds.top
      picker.style.left = `${bounds.left + bounds.width / 2}px`
      picker.style.top = `${(top + bounds.bottom) / 2}px`
      picker.style.maxWidth = `${Math.max(0, bounds.width - 32)}px`
      picker.style.maxHeight = `${Math.max(0, Math.min(620, bounds.bottom - top - 24))}px`
      picker.style.translate = '-50% -50%'
      picker.dataset.positioned = ''
    }
    position()
    const observer = new ResizeObserver(position)
    observer.observe(workspace)
    if (toolbar) observer.observe(toolbar)
    return () => observer.disconnect()
  }, [centered, currentHost?.deviceId, currentHost?.membershipId])
  useLayoutEffect(() => window.desktopSettings?.onVisibilityChange?.(section => {
    // Nested controls (e.g. saved addresses) can open native settings too.
    const focused = document.activeElement
    if (section !== null && focused instanceof HTMLButtonElement && panel.current?.contains(focused)) {
      settingsTrigger.current ??= focused
    }
    setSettingsVisible(section !== null)
  }), [])
  useLayoutEffect(() => {
    // Wait for React to reveal the workspace. A hidden modal would still
    // make the desktop controls inert at phone widths.
    const picker = panel.current
    if (!picker || settingsVisible) return
    const sheet = picker instanceof HTMLDialogElement ? picker : null
    sheet?.showModal()
    const trigger = settingsTrigger.current
    settingsTrigger.current = null
    // The shell and the picker receive separate native visibility events.
    // If the shell still hides this button, retry after both have rendered.
    const focused = document.activeElement
    let frame: number | undefined
    if (trigger && (sheet || focused === document.body || picker.contains(focused))) {
      const restore = () => {
        if (document.activeElement === focused && picker.contains(trigger) && !trigger.disabled) trigger.focus()
      }
      restore()
      if (document.activeElement !== trigger) frame = requestAnimationFrame(restore)
    }
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame)
      sheet?.close()
    }
  }, [mobile, settingsVisible])
  // A directory refresh may omit a channel that is still connected or retrying.
  // Keep its disconnect action, but never carry over a stale online flag or
  // replace a newly paired identity with the same device ID.
  const listed = new Set(hosts.map(host => host.deviceId))
  const retained = channels.filter(entry => !listed.has(entry.host.deviceId)).map(entry => entry.host)
  if (currentHost && !listed.has(currentHost.deviceId) && !retained.some(host => host.deviceId === currentHost.deviceId)) {
    retained.unshift(currentHost)
  }
  const visibleHosts = [...retained.map(host => ({ ...host, online: false, lastSeenAt: undefined })), ...hosts]
  const detailHost = view && visibleHosts.find(host => host.deviceId === view.id)
  const detailId = detailHost?.deviceId
  const waitingForDetails = !!view && !detailId && loading
  const detailChannel = detailHost && channels.find(entry => sameHost(entry.host, detailHost))
  const detailClient = detailChannel?.state === 'connected' ? detailChannel.client : undefined
  const connectedCount = channels.filter(entry => entry.state === 'connected').length
  const currentError = currentHost && channels.find(entry => sameHost(entry.host, currentHost))?.error
  const target = detailHost ?? switchError?.host ?? (currentError ? currentHost : undefined)
  const localIssue = usePublishedHostIssue(account, !isMock && target && !channels.some(entry =>
    sameHost(entry.host, target) && entry.state === 'connected') ? target : undefined)
  const hostError = localIssue ?? (detailHost
    ? detailChannel?.error ?? (switchError && sameHost(switchError.host, detailHost) ? switchError.message : undefined)
    : switchError?.message ?? currentError)
  const error = directoryError ?? hostError
  const retryServer = !direct && (directoryUnavailable || retryConnection || serverHealth.state === 'error')
  const retryList = directoryUnavailable && serverHealth.state !== 'error'
  const ready = !loading && !error && !retryServer
  const empty = ready && !visibleHosts.length
  const offline = ready && visibleHosts.length > 0 && !connectingHostId && !hosts.some(host => host.online) &&
    !channels.some(entry => entry.state === 'connected' || entry.state === 'connecting')

  function deviceLabel(id: string) {
    const suffix = id.slice(-6)
    return visibleHosts.some(other => other.deviceId !== id && other.deviceId.endsWith(suffix)) ? id : suffix
  }

  function openPage(next: PickerPage) {
    listScroll.current = panel.current?.scrollTop ?? 0
    setPage(next)
  }
  function back() {
    setPage(view?.settings ? { ...view, settings: false } : undefined)
  }
  useLayoutEffect(() => {
    const root = panel.current
    if (!root) return
    const previous = previousPage.current
    previousPage.current = page
    if (view && !detailId) {
      // Native settings may open a computer before its directory refresh completes.
      if (!waitingForDetails) setPage(undefined)
      return
    }
    root.scrollTop = page ? 0 : listScroll.current
    let selector: string | undefined
    if (page === 'guide') selector = '[data-testid=add-computer-back]'
    else if (view) selector = previous !== 'guide' && previous?.settings && !view.settings
      ? '[data-testid=host-details-settings]' : '[data-testid=host-details-back]'
    else if (previous === 'guide') selector = '[data-testid=add-computer]'
    else if (previous) selector = `[data-details-for="${CSS.escape(previous.id)}"]`
    const target = (selector && root.querySelector<HTMLButtonElement>(selector)) || root
    target.focus({ preventScroll: true })
  }, [page, view, detailId, mobile, waitingForDetails])
  function dismiss() {
    onDismiss()
    if (!mobile) hostMenuButton(fromSidebar)?.focus({ preventScroll: true })
  }
  useEffect(() => {
    if (mobile) return
    const outside = (event: PointerEvent) => {
      if (document.querySelector('.shell[data-settings-visible]')) return
      if (event.target instanceof Node && !panel.current?.contains(event.target) && !hostMenuButton()?.contains(event.target) &&
          !(event.target instanceof Element && event.target.closest('[data-testid=computer-switch], [data-testid=start-open-computers]'))) onDismiss()
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector('.shell[data-settings-visible]')) return
      if (page) back()
      else dismiss()
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [page, onDismiss, mobile, fromSidebar])
  const errorBanner = error ? <div className="banner-error" role="alert" data-testid="host-error">
    <IconAlertCircle size={15} /><span>{error}
      {detailHost && hostError && hostError !== error && <><br />{hostError}</>}
      {detailChannel?.lastHostError && detailChannel.lastHostError !== hostError &&
        <><br />上次连接失败时，客户端提示「{detailChannel.lastHostError}」</>}
    </span>
    {onSignIn && <button type="button" className="connection-retry" onClick={onSignIn}>重新登录</button>}
  </div> : null

  return (
    <Surface ref={(element: HTMLElement | null) => { panel.current = element }} tabIndex={-1} role="dialog"
      className="host-picker-dropdown" aria-labelledby="picker-title" data-testid="host-picker"
      data-placement={mobile ? 'sheet' : centered ? 'center' : 'popover'}
      data-page={page === 'guide' ? 'guide' : detailHost ? 'details' : 'list'}
      onKeyDown={event => {
        if (!mobile || event.key !== 'Escape' || event.defaultPrevented) return
        event.preventDefault()
        event.stopPropagation()
        if (page) back()
        else onDismiss()
      }}
      onCancel={event => {
        event.preventDefault()
        // Repeated system back requests can force a native close. Finish the
        // inner navigation in the same sheet as a tap on its back button.
        restoreSheet.current = Boolean(page) && !event.cancelable
        if (page) back()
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
        client={detailClient} onDisconnect={!direct && detailChannel ? () => { back(); onDisconnect(view.id) } : undefined}
        capabilities={detailClient?.hostRuntimeCapabilities?.()} settingsOpen={view.settings} error={errorBanner}
        canConnect={(!directoryUnavailable && detailHost.online) || !!detailChannel || (!!currentHost && sameHost(detailHost, currentHost) && !!onReconnectHost)}
        checking={loading} onRefresh={onRefresh}
        connecting={connectingHostId === view.id || detailChannel?.state === 'connecting'}
        switchingHost={!!connectingHostId}
        onConnect={() => onConnect(detailHost, true)} onSettings={() => setPage({ ...view, settings: true })}
        onBack={back} onSave={onSave} onDismiss={onDismiss} /> : <>
        {page === 'guide' ? <AddComputerGuide
          address={serverOrigin(account?.serverUrl || serverHealth.target)} account={account?.account}
          hosts={hosts} loading={loading} onBack={back} onDismiss={dismiss} onRefresh={onRefresh} onDiscover={onDiscover} /> : <>
          <header className="picker-header">
            <strong id="picker-title">{!currentHost && visibleHosts.length ? '选择电脑' : sessionFilter === undefined ? '我的电脑' : '切换电脑'}</strong>
            {isMock && <span className="dev-badge">演示</span>}
            {desktop && <button type="button" className="picker-manage" data-testid="manage-computers"
              aria-label="管理电脑" title="管理电脑与远程访问" onClick={event => void openSettings('hosts', event.currentTarget)}>管理</button>}
            {retryList ? (
              <button type="button" className="connection-retry" data-testid="host-refresh" disabled={loading}
                aria-label={direct ? '重试检查本机会话服务' : '重试读取电脑列表'} onClick={onRefresh}>{loading ? '检查中' : '重试'}</button>
            ) : retryServer ? (
              <button type="button" className="connection-retry" data-testid="host-refresh" disabled={loading}
                aria-label="重新检查服务器并刷新电脑列表" onClick={onRefresh}>{loading ? '重连中' : '重连'}</button>
            ) : (
              <button type="button" className="icon-btn" data-testid="host-refresh" aria-label="刷新电脑列表" title="刷新电脑列表"
                disabled={loading} onClick={onRefresh}><IconRefresh size={17}/></button>
            )}
            <button type="button" className="icon-btn" aria-label="关闭电脑列表" onClick={dismiss}><IconX size={19}/></button>
          </header>
          {direct && <span className="picker-relay-state" role="status">本机直连 · 无需登录服务器</span>}
          {!direct && serverHealth.state === 'error' && <span className="picker-relay-state connection-indicator" role="status" data-state={serverHealth.state}>
            <span className="state-dot" aria-hidden="true" />{serverHealth.label}
          </span>}
          {errorBanner}
          {desktop && !direct && !localConsole && (directoryUnavailable || serverHealth.state === 'error') &&
            <button type="button" className="link-btn" data-testid="open-local-settings" onClick={event => void openSettings('hosts', event.currentTarget)}>
              打开「我的电脑」使用本机
            </button>}
        </>}
        <div className="host-list" data-testid="host-list" aria-busy={loading} hidden={page === 'guide'}>
          {sessionFilter !== undefined && <button
            type="button" className="host-card host-scope-all" data-testid="host-scope-all"
            aria-pressed={sessionFilter === 'all'} disabled={Boolean(connectingHostId)} onClick={onShowAll}
          >
            <span className="host-icon">{sessionFilter === 'all' ? <IconCheck size={19}/> : <IconList size={19}/>}</span>
            <span className="host-meta"><span className="host-name">全部电脑</span>
              <span className="host-sub">{connectedCount > 1 ? `已连接 ${connectedCount} 台` : '查看所有已连接电脑的会话'}</span>
            </span>
          </button>}
          {localNotice && !error && !retryServer && <p className="picker-message" role="status" data-testid="local-computer-status">{localNotice}</p>}
          {loading && !visibleHosts.length && !localNotice ? (
            <p className="picker-message" role="status">{direct ? '正在检查本机会话服务…' : '正在查找电脑…'}</p>
          ) : empty && !localNotice ? (
            <div className="picker-empty" data-testid="host-empty">
              <h3>还没有添加电脑</h3>
              <p>{desktop ? '在要连接的电脑上允许此账号访问，然后刷新列表。' : '添加后，就能在这里继续电脑上的会话。'}</p>
            </div>
          ) : (
            visibleHosts.map(host => {
              const platform = displayPlatform(host.platform).split(' · ')[0]
              const HostIcon = /windows|mac|linux/i.test(platform) ? IconMonitor : IconGlobe
              const channel = channels.find(entry => sameHost(entry.host, host))
              const connected = channel?.state === 'connected'
              const connecting = connectingHostId === host.deviceId || channel?.state === 'connecting'
              const current = connected && host.deviceId === activeId
              // A failed refresh cannot confirm the previous presence. Keep
              // already authenticated channels usable, including their retries.
              const unknown = directoryUnavailable && !connected && !connecting
              const online = !unknown && host.online
              const retry = !!channel && !connected && !connecting || !channel && !!currentHost && sameHost(host, currentHost) && !!onReconnectHost && (connection === 'disconnected' || connection === 'error')
              const state = channel?.state ?? connection
              const settings = preferences[host.deviceId] ?? defaultHostPreferences
              const name = settings.alias || host.name
              const sameName = visibleHosts.some(other => other.deviceId !== host.deviceId && (preferences[other.deviceId]?.alias || other.name) === name)
              const identifier = sameName ? deviceLabel(host.deviceId) : ''
              const selected = sessionFilter === host.deviceId
              const detailsLabel = `${name}${sameName ? ' ' + identifier : ''} 的电脑详情`
              return (
                <div key={host.deviceId} className="host-settings-row" data-selected={(sessionFilter === undefined ? current : selected) || undefined}>
                  <button
                    type="button"
                    className={online || connected ? 'host-card online' : 'host-card offline'}
                    data-testid="host-item"
                    data-host-id={host.deviceId}
                    data-online={unknown ? undefined : online}
                    data-reconnect={retry || undefined}
                    disabled={connecting || (!connected && (Boolean(connectingHostId) || (!online && !retry)))}
                    aria-label={retry ? `重新连接 ${name} · ${sameName ? identifier + ' · ' : ''}${CONNECTION_LABEL[state]}` : undefined}
                    aria-pressed={sessionFilter === undefined ? undefined : selected}
                    title={current ? `${name} · 正在使用` : connected ? `切换到 ${name}` : retry ? `重新连接 ${name}` : unknown ? '请刷新电脑列表确认状态' : online ? `连接到 ${name}` : `${name} · 离线`}
                    onClick={() => {
                      if (retry && currentHost && sameHost(host, currentHost)) onReconnectHost?.()
                      else if (current && sessionFilter === undefined && !connectingHostId) onDismiss()
                      else onConnect(host)
                    }}
                  >
                    <span className="host-icon">{selected ? <IconCheck size={19}/> : <HostIcon size={19}/>}</span>
                    <span className="host-meta">
                      <span className="host-name">{name}</span>
                      <span className="host-sub" title={sameName ? host.deviceId : undefined}>{sameName ? `${identifier} · ${platform}` : platform}
                        {connected && <HostTransport compact client={channel.client} hostId={host.deviceId} />}
                        {retry && <> · <span className="connection-indicator" data-state={state}>{CONNECTION_LABEL[state]}</span></>}
                        {online && !connected && !connecting && !retry && (direct ? ' · 本机可用' : ' · 在线')}
                      </span>
                      {!connected && !online && !unknown && host.lastSeenAt !== undefined && (
                        <span className="host-sub">上次在线 {formatLastSeen(host.lastSeenAt)}</span>
                      )}
                    </span>
                    <span className="host-status connection-indicator" data-current={!!current} data-state={connecting ? 'connecting' : connected ? 'connected' : undefined}>
                      {connecting ? (
                        <><span className="spinner" aria-hidden="true" />连接中</>
                      ) : connected ? (
                        <><span className="state-dot" aria-hidden="true" />{current ? '正在使用' : '已连接'}</>
                      ) : retry ? '重连' : unknown ? '待确认' : online ? '连接' : '离线'}
                    </span>
                  </button>
                  <button type="button" className="host-detail-link" data-testid="host-settings" data-details-for={host.deviceId}
                    title={detailsLabel} aria-label={detailsLabel} onClick={() => openPage({ id: host.deviceId, settings: false })}>
                    <IconInfo size={18}/>
                  </button>
                </div>
              )
            })
          )}
          {offline && !localNotice && <p className="picker-message" role="status">{direct ? '本机会话服务尚未就绪，请重试。'
            : '电脑离线。请在要连接的电脑上打开 XW Code 并保持联网，然后刷新列表。'}</p>}
        </div>
        {page !== 'guide' && <>
          <div className="picker-actions" data-empty={empty || undefined}>
            {desktop ? <>
              <button type="button" data-testid="add-computer" aria-labelledby="picker-local" aria-describedby="picker-local-hint"
                onClick={event => void openSettings(direct ? 'hosts' : localConsole ? 'setup' : 'join', event.currentTarget)}>
                <IconSmartphone size={20}/>
                <span>
                  <span id="picker-local">允许其他设备访问这台电脑</span>
                  <small id="picker-local-hint">{direct ? '查看和管理本机共享' : localConsole ? '设置局域网登录地址，连接手机' : '在本机确认或管理共享授权'}</small>
                </span>
                <IconChevronRight size={15}/>
              </button>
              <button type="button" data-testid="invite-computer" aria-labelledby="picker-invite" aria-describedby="picker-invite-hint"
                onClick={event => void openSettings(direct ? 'use-computer' : 'invite', event.currentTarget)}>
                <IconMonitor size={20}/>
                <span>
                  <span id="picker-invite">从这台电脑连接其他设备</span>
                  <small id="picker-invite-hint">{direct ? '登录已有账号，选择其他电脑' : '查看如何将另一台电脑添加到此账号'}</small>
                </span>
                <IconChevronRight size={15}/>
              </button>
            </> : <button type="button" data-testid="add-computer" onClick={() => openPage('guide')}>
              <IconPlus size={18}/>添加电脑{!empty && <IconChevronRight size={15}/>}
            </button>}
            {manageError && <p role="alert">无法打开设置，请重试。</p>}
          </div>
          {!direct && <ServerEndpoints current={serverOrigin(serverHealth.target)} />}
          {!direct && !isMock && <PwaInstallAction placement="workspace" />}
        </>}
      </>}
    </Surface>
  )
}
