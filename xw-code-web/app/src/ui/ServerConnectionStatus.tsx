import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { IconChevronRight, IconRefresh, IconServer, IconSettings } from './icons'
import { useHostPopoverPosition } from './useHostPopoverPosition'
import { useToolPopup } from './useToolPopup'
import type { ServerHealth } from './useServerHealth'

const localStates = {
  online: { state: 'connected', label: '已启动' },
  stopped: { state: 'idle', label: '未启动' },
  starting: { state: 'connecting', label: '正在启动' },
  error: { state: 'error', label: '异常' },
  unknown: { state: 'idle', label: '状态未知' },
} as const

function useLocalService(open: boolean) {
  const [info, setInfo] = useState<DesktopServiceInfo>()
  const [refreshing, setRefreshing] = useState(false)
  const refresh = useRef<() => void>(undefined)
  const readLocal = window.desktopSettings?.localServerState
  const readDetails = open || !readLocal ? window.desktopSettings?.localServiceInfo : undefined
  useEffect(() => {
    if (!readLocal && !readDetails) return
    let active = true
    let pending = false
    const check = async () => {
      if (pending || document.hidden) return
      pending = true
      if (open) setRefreshing(true)
      try {
        const value = readDetails ? await readDetails() : { status: await readLocal!() }
        if (active) setInfo(value)
      } catch {
        if (active) setInfo(undefined)
      } finally {
        pending = false
        if (active && open) setRefreshing(false)
      }
    }
    refresh.current = check
    void check()
    const timer = window.setInterval(check, 5000)
    document.addEventListener('visibilitychange', check)
    window.addEventListener('focus', check)
    return () => {
      active = false
      refresh.current = undefined
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', check)
      window.removeEventListener('focus', check)
    }
  }, [open, readLocal, readDetails])
  return { info, refreshing, refresh }
}

export function ServerConnectionStatus({ health, serviceSelected, beforeOpen }: {
  health: ServerHealth
  serviceSelected?: boolean
  beforeOpen?: () => Promise<boolean>
}) {
  const [open, setOpen] = useState(false)
  const [settingsError, setSettingsError] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const panelId = useId()
  const settings = window.desktopSettings
  const { info, refreshing, refresh } = useLocalService(open)
  // Only the desktop rail represents a local service. The Web rail shows
  // the current server and must keep its offline/reconnect controls.
  const visible = !settings || (!!info && !info.privateWorkspace && ['online', 'starting', 'error'].includes(info.status))
  useHostPopoverPosition(panel, open && visible, trigger)
  useToolPopup(open && visible, setOpen, false, trigger, panel)
  useEffect(() => {
    if (visible || !open) return
    setOpen(false)
    if (document.activeElement === document.body) {
      document.querySelector<HTMLButtonElement>('.desktop-rail [data-testid=account-menu]')?.focus({ preventScroll: true })
    }
  }, [visible, open])
  if (!visible) return null
  const local = localStates[info?.status ?? 'unknown']
  const state = settings ? local.state : health.state
  const label = settings ? '自建服务' + local.label : health.label
  const { retry, target } = health
  const relayRetry = !settings && state === 'error'
  return <div className="rail-server">
    <button type="button" className="rail-button" data-testid="server-menu" ref={trigger}
      aria-label={label + (settings ? '，查看自建服务' : '，查看服务器状态')}
      title={'服务 · ' + label} aria-current={serviceSelected ? 'page' : undefined}
      aria-haspopup="dialog" aria-expanded={open}
      aria-controls={open ? panelId : undefined}
      onClick={async () => {
        if (open) { setOpen(false); return }
        if (beforeOpen && !await beforeOpen()) return
        setSettingsError(false)
        setOpen(true)
      }}>
      <span className="host-menu-icon">
        <IconServer className="rail-server-glyph" />
        <span className="host-menu-state connection-indicator" data-state={state} data-testid="connection-state" role="status">
          <span className="state-dot" aria-hidden="true" /><span className="sr-only">{label}</span>
        </span>
      </span>
    </button>
    {relayRetry && <button type="button" className="rail-button" title="重连服务器" aria-label="重连服务器"
      data-testid="toolbar-reconnect" onClick={() => { trigger.current?.focus(); retry() }}>
      <IconRefresh size={17} />
    </button>}
    {open && createPortal(
      <div ref={panel} id={panelId} role="dialog" aria-label={settings ? '自建服务' : '服务器状态'} tabIndex={-1}
        className="menu-panel rail-menu-panel rail-server-panel" data-testid="server-popover">
        {settings ? <>
          <header>
            <strong>自建服务</strong>
            <span className="connection-indicator" data-state={state} role="status">
              <span className="state-dot" aria-hidden="true" />{local.label}
            </span>
            {(settings.localServerState || settings.localServiceInfo) &&
              <button type="button" className="icon-btn" aria-label="刷新自建服务状态" title="刷新自建服务状态"
                aria-disabled={refreshing} onClick={() => refresh.current?.()}><IconRefresh size={15}/></button>}
          </header>
          {info?.status === 'online' ? <dl>
            {info.webOnline !== undefined && <div><dt>登录网页</dt><dd>{info.webOnline ? '可访问' : '不可达'}</dd></div>}
            {info.hostOnline !== undefined && <div><dt>这台电脑</dt><dd>{info.hostOnline ? '在线' : '离线'}</dd></div>}
            {info.urls && <div><dt>访问地址</dt><dd>{info.urls.length
              ? info.urls.map(url => <span key={url}>{url}</span>) : '暂无可用地址'}</dd></div>}
          </dl> : <p>{info?.status === 'starting' ? '启动完成后将自动刷新。'
            : '请刷新状态或在设置中检查自建服务。'}</p>}
          <div className="host-manager-link">
            <button type="button" className="link-btn" data-testid="local-service-settings" onClick={async () => {
              try {
                await settings.open('network')
                setOpen(false)
              } catch { setSettingsError(true) }
            }}><IconSettings size={16}/>自建登录地址<IconChevronRight size={14}/></button>
            {settingsError && <span role="alert">无法打开自建登录地址，请重试。</span>}
          </div>
        </> : <>
          <span className="connection-indicator" data-state={state}><span className="state-dot" aria-hidden="true" />{label}</span>
          {target && <p>{target}</p>}
          {relayRetry && <button type="button" className="connection-retry" onClick={() => { panel.current?.focus(); retry() }}>重连服务器</button>}
        </>}
      </div>, document.body)}
  </div>
}
