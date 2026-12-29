import { useId, useRef, useState, type Ref } from 'react'
import { createPortal } from 'react-dom'
import type { AccountInfo, RemoteClient, RemoteHostInfo } from '../lib/types'
import { themeChoices, themeLabels, type ThemeController } from './theme'
import { nativeMobileShell } from './pwa'
import { AboutDialog } from './AboutDialog'
import { PwaDialog } from './PwaDialog'
import { PwaInstallAction } from './PwaInstallAction'
import { IconSmartphone } from './icons'
import { IconArchive, IconCheck, IconInfo, IconLogOut, IconMonitor, IconMoon, IconMore, IconSearch, IconSettings, IconSun, IconWifiOff } from './icons'
import { useToolPopup } from './useToolPopup'

export function ThemeToggle({ theme, placement = 'toolbar' }: {
  theme: ThemeController; placement?: 'rail' | 'toolbar'
}) {
  const next = theme.theme === 'dark' ? 'light' : 'dark'
  const label = '切换到' + themeLabels[next] + '主题'
  return <button type="button" className={placement === 'rail' ? 'rail-button theme-btn' : 'icon-btn theme-btn'} data-testid="theme-toggle"
    title={label} aria-label={label} onClick={() => theme.setPreference(next)}>
    {next === 'light' ? <IconSun size={17} /> : <IconMoon size={17} />}
  </button>
}

export function SearchToggle({ onToggleSearch, ref }: {
  onToggleSearch: () => void
  ref?: Ref<HTMLButtonElement>
}) {
  return <button type="button" className="mobile-search-button" data-testid="search-toggle"
    ref={ref} aria-expanded={false} aria-label="搜索会话" onClick={onToggleSearch}>
    <IconSearch size={17} />搜索会话或工作区
  </button>
}

interface AccountMenuProps {
  client: RemoteClient
  placement?: 'toolbar' | 'rail'
  account: AccountInfo | undefined
  host: RemoteHostInfo | undefined
  theme: ThemeController
  isMock: boolean
  settingsSelected?: boolean
  beforeOpen?: () => Promise<boolean | void> | boolean | void
  onOpenHostPicker: () => void
  onShowArchive?: (() => void) | undefined
  onDisconnect: () => void
  onLogout: () => void
}

export function AccountMenu({ client, placement, account, theme, host, isMock, settingsSelected, beforeOpen, onOpenHostPicker, onShowArchive, onDisconnect, onLogout }: AccountMenuProps) {
  const settings = window.desktopSettings
  const [open, setOpen] = useState(false)
  const [aboutOpen, setAboutOpen] = useState(false)
  const [pwaOpen, setPwaOpen] = useState(false)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const rail = placement === 'rail'
  const menuId = useId()
  const direct = !!window.desktopLocalHost
  const name = direct ? '本机工作区' : account?.displayName ?? account?.account ?? '未登录'
  useToolPopup(open, setOpen, rail, buttonRef, panelRef)
  const panel = open && (
    <div className={rail ? 'menu-panel rail-menu-panel' : 'menu-panel'} role="menu" id={menuId} aria-label="账号菜单" ref={panelRef}
      onKeyDown={event => {
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
        const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button[role^="menuitem"]:enabled'))
        const index = items.indexOf(document.activeElement as HTMLButtonElement)
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 :
          (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
        event.preventDefault()
        items[next]?.focus()
      }}>
      <div className="menu-account">
        <span className="menu-item-body">
          <span className="menu-account-name">
            {name}
          </span>
          {!direct && account?.displayName && account.displayName !== account.account && (
            <span className="menu-account-sub">{account.account}</span>
          )}
        </span>
      </div>
      <div className="menu-sep" />
      {!nativeMobileShell() && !settings && !isMock && !('desktopClient' in window) && <button type="button" className="menu-item" role="menuitem" data-testid="pwa-settings" aria-haspopup="dialog"
        onClick={() => { setOpen(false); setPwaOpen(true) }}><IconSmartphone size={16}/>安装与通知</button>}
      {onShowArchive && <button type="button" className="menu-item" role="menuitem"
        data-testid="mobile-show-archived-sessions" aria-haspopup="dialog"
        onClick={() => { setOpen(false); buttonRef.current?.focus(); onShowArchive() }}>
        <IconArchive size={16} />已归档会话
      </button>}
      {settings ? <button type="button" className="menu-item" role="menuitem" data-testid="account-settings"
        onClick={() => { setOpen(false); void settings.open() }}>
        <IconSettings size={15} />设置
      </button> : <button type="button" className="menu-item" role="menuitem" aria-haspopup="dialog"
        onClick={() => { setOpen(false); setAboutOpen(true) }}>
        <IconInfo size={15} />关于 XW Code
      </button>}
      <div className="menu-label">外观</div>
      <div role="group" aria-label="外观">
        {themeChoices.map(choice => (
          <button key={choice} type="button" className="menu-item" role="menuitemradio"
            data-testid={'theme-' + choice} aria-checked={choice === theme.preference}
            onClick={() => {
              theme.setPreference(choice)
              setOpen(false)
              buttonRef.current?.focus()
            }}>
            {themeLabels[choice]}
            {choice === theme.preference && <IconCheck className="menu-check" size={15} />}
          </button>
        ))}
      </div>
      <div className="menu-sep" />
      <button
        type="button"
        className="menu-item"
        data-testid="open-host-picker"
        role="menuitem"
        onClick={() => {
          setOpen(false)
          onOpenHostPicker()
        }}
      >
        <IconMonitor size={15} />
        {account ? '我的电脑' : '登录 XW Code'}
      </button>
      {host && !direct && <button type="button" className="menu-item" role="menuitem" data-testid="disconnect-host"
        onClick={() => { setOpen(false); onDisconnect() }}>
        <IconWifiOff size={15} />断开连接
      </button>}
      {account && !direct && <>
      <div className="menu-sep" />
      <div className="menu-label">登录地址</div>
      <div className="menu-account-sub" style={{ padding: '0 10px 8px' }}>
        {account?.serverUrl ?? '—'}
      </div>
      {isMock ? (
        <div className="menu-account-sub" style={{ padding: '0 10px 6px' }}>
          当前为演示数据（?mock=1）
        </div>
      ) : null}
      <div className="menu-sep" />
      <button type="button" className="menu-item danger" role="menuitem" data-testid="logout"
        onClick={() => { setOpen(false); onLogout() }}>
        <IconLogOut size={15} />退出登录
      </button>
      </>}
    </div>
  )
  return <>
    {!direct && !isMock && <PwaInstallAction placement={rail ? 'rail' : 'toolbar'} />}
    <div className={rail ? 'rail-account' : 'menu'} data-menu-root>
      <button type="button" className={rail ? 'rail-button avatar-btn' : 'icon-btn mobile-more-button'} ref={buttonRef} data-testid="account-menu"
        aria-current={settingsSelected ? 'page' : undefined}
        aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined}
        aria-label={rail ? '账号菜单' : '更多选项'} title={rail ? direct ? name : '账号 · ' + name : '更多选项'}
        onClick={async () => {
          if (open) { setOpen(false); return }
          if (beforeOpen && await beforeOpen() === false) return
          setOpen(true)
        }}>{rail ? <span aria-hidden="true">{account ? name.slice(0, 1).toUpperCase() : '?'}</span> : <IconMore size={20} />}</button>
      {rail && panel ? createPortal(panel, document.body) : panel}
      {aboutOpen && <AboutDialog onClose={() => { setAboutOpen(false); buttonRef.current?.focus() }} />}
      {pwaOpen && <PwaDialog key={account?.serverUrl + '/' + account?.account} client={client} account={account}
        onClose={() => { setPwaOpen(false); buttonRef.current?.focus() }} />}
    </div>
  </>
}
