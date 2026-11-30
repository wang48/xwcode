import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { IconRefresh, IconServer } from './icons'
import { useToolPopup } from './useToolPopup'
import type { ServerHealth } from './useServerHealth'

const localStates = {
  online: { state: 'connected', label: '本机服务已启动' },
  stopped: { state: 'idle', label: '本机服务未启动' },
  starting: { state: 'connecting', label: '本机服务正在启动' },
  error: { state: 'error', label: '本机服务异常' },
  unknown: { state: 'idle', label: '本机服务状态未知' },
} as const

export function ServerConnectionStatus({ health, serviceSelected, onOpenService }: {
  health: ServerHealth
  serviceSelected?: boolean
  onOpenService?: () => void
}) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const panelId = useId()
  useToolPopup(open, setOpen, true, trigger, panel)
  const [localState, setLocalState] = useState<keyof typeof localStates>('unknown')
  const readLocal = window.desktopSettings?.localServerState
  useEffect(() => {
    if (!readLocal) return
    let active = true
    let pending = false
    const check = async () => {
      if (pending || document.hidden) return
      pending = true
      try {
        const value = await readLocal()
        if (active) setLocalState(value)
      } catch {
        if (active) setLocalState('unknown')
      } finally { pending = false }
    }
    void check()
    const timer = window.setInterval(check, 5000)
    document.addEventListener('visibilitychange', check)
    return () => {
      active = false
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', check)
    }
  }, [readLocal])
  const { state, label } = onOpenService ? localStates[localState] : health
  const { retry, target } = health
  const relayRetry = !onOpenService && state === 'error'
  return <div className="rail-server">
    <button type="button" className="rail-button" data-testid="server-menu" ref={trigger}
      aria-label={onOpenService ? label + '，打开服务设置' : label + '，查看服务器状态'}
      title={'服务 · ' + label} aria-current={serviceSelected ? 'page' : undefined}
      aria-haspopup={onOpenService ? undefined : 'dialog'} aria-expanded={onOpenService ? undefined : open}
      aria-controls={open ? panelId : undefined}
      onClick={onOpenService ?? (() => setOpen(!open))}>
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
      <div ref={panel} id={panelId} role="dialog" aria-label="服务器状态" tabIndex={-1} className="menu-panel rail-menu-panel rail-server-panel">
        <span className="connection-indicator" data-state={state}><span className="state-dot" aria-hidden="true" />{label}</span>
        {target && <p>{target}</p>}
        {relayRetry && <button type="button" className="connection-retry" onClick={() => { panel.current?.focus(); retry() }}>重连服务器</button>}
      </div>, document.body)}
  </div>
}
