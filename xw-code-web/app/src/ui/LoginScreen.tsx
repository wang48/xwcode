import { ConnectionCheck } from './ConnectionCheck'
import { ServerEndpoints } from './ServerEndpoints'
import { LoginSuggestionField } from './LoginSuggestionField'
import { readBookmarks, readLoginAccounts, serverOrigin, subscribeLoginHistory } from './login-history'
import { PwaInstallAction } from './PwaInstallAction'
import { nativeMobileShell } from './pwa'
import { previewInstance } from './instance'
import { hostMenuButton, useHostPopoverPosition } from './useHostPopoverPosition'
import { useMediaQuery } from './useMediaQuery'
import { isDialogBackdrop } from './dialog-backdrop'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import type { AccountInfo, LoginInput } from '../lib/types.js'
import { requiresServerPage } from '../lib/server-api'
import { themeChoices, themeLabels, type ThemeController, type ThemePreference } from './theme'
import {
  BrandMark,
  IconAlertCircle,
  IconEye,
  IconEyeOff,
  IconLock,
  IconMail,
  IconMoon,
  IconServer,
  IconSun,
  IconX,
} from './icons'

interface LoginViewProps {
  previousAccount?: AccountInfo
  suspended?: boolean
  loading: boolean
  error?: string
  isMock: boolean
  theme: ThemeController
  onDismiss?: () => void
}

export type LoginScreenProps = LoginViewProps & (
  | { mobileConnect: { address: string; open: (url: string) => void; retry: () => void }; onLogin?: never }
  | { mobileConnect?: undefined; onLogin: (input: LoginInput) => void }
)

function initialServer(): string {
  try {
    const param = new URLSearchParams(window.location.search).get('server')
    if (param !== null && param.trim() !== '') return param
  } catch {
    // ignore malformed URLs
  }
  return window.location.origin
}

export function LoginScreen({
  mobileConnect,
  previousAccount,
  suspended = false,
  loading,
  error,
  isMock,
  theme,
  onLogin,
  onDismiss,
}: LoginScreenProps) {
  const client = (window as Window & { desktopClient?: { connect(address: string): Promise<void>; settings(): Promise<void>; status(): Promise<{ defaultAddress: string }> } }).desktopClient
  const desktopServers = window.desktopLoginServers
  const guideOpen = location.hash === '#setup'
  const addressOnly = Boolean(client || mobileConnect)
  const modal = !mobileConnect && !(client && guideOpen)
  const mobile = useMediaQuery('(max-width: 719px)')
  const dialog = useRef<HTMLDialogElement>(null)
  useHostPopoverPosition(dialog, Boolean(client && modal && !mobile))
  const serverInput = useRef<HTMLInputElement>(null)
  const emailInput = useRef<HTMLInputElement>(null)
  const passwordInput = useRef<HTMLInputElement>(null)
  const [connecting, setConnecting] = useState(false)
  const [saved, setSaved] = useState(readBookmarks)
  const [desktopOrigins, setDesktopOrigins] = useState<string[]>()
  useEffect(() => subscribeLoginHistory(() => setSaved(readBookmarks())), [])
  useEffect(() => {
    if (suspended || !desktopServers?.list) return
    let active = true
    void desktopServers.list().then(origins => { if (active) setDesktopOrigins(origins) }).catch(() => {})
    return () => { active = false }
  }, [desktopServers, suspended])
  useLayoutEffect(() => {
    const element = dialog.current
    if (suspended || !modal || !element) return
    if (client && !mobile) element.show()
    else element.showModal()
    if (mobile) element.querySelector<HTMLElement>('#login-title')?.focus({ preventScroll: true })
    else if (client) serverInput.current?.focus({ preventScroll: true })
    else if (emailInput.current?.value) passwordInput.current?.focus()
    else emailInput.current?.focus()
    return () => element.close()
  }, [modal, client, suspended, mobile])
  const [server, setServer] = useState(() => mobileConnect?.address ?? (client ? '' : previousAccount?.serverUrl ?? initialServer()))
  useEffect(() => {
    if (!client) return
    let active = true
    void client.status().then(info => { if (active) setServer(current => current || info.defaultAddress) }).catch(() => {})
    return () => { active = false }
  }, [client])
  const [email, setEmail] = useState(() => {
    const hint = new URLSearchParams(location.hash.slice(1)).get('account') ?? ''
    const origin = serverOrigin(server)
    if (!client && origin === location.origin && hint.length <= 254 && /^[^\s@]+@[^\s@]+$/.test(hint)) return hint
    if (previousAccount && origin && serverOrigin(previousAccount.serverUrl) === origin) return previousAccount.account
    return readLoginAccounts(server)[0] ?? ''
  })
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [localError, setLocalError] = useState<string | undefined>(undefined)
  const servers = useMemo(() => {
    if (desktopServers?.pick) return []
    const known = new Set([location.origin, previousAccount?.serverUrl, ...(desktopOrigins ?? saved)].map(serverOrigin))
    return [...known].filter((origin): origin is string => !!origin)
      .map(value => ({ value, detail: readLoginAccounts(value)[0] }))
  }, [desktopServers, desktopOrigins, saved, previousAccount])
  const accounts = useMemo(() => readLoginAccounts(server).map(value => ({ value })), [server, saved])

  function changeServer(next: string) {
    const origin = serverOrigin(next)
    if (next !== server && (!origin || origin !== serverOrigin(server))) {
      setEmail(readLoginAccounts(next)[0] ?? '')
      setPassword('')
      setShowPassword(false)
    }
    setLocalError(undefined)
    setServer(next)
  }

  function changeEmail(next: string) {
    if (next !== email) {
      setPassword('')
      setShowPassword(false)
    }
    setEmail(next)
  }

  function selectServer(next: string) {
    changeServer(next)
    const remembered = readLoginAccounts(next)[0]
    if (remembered) changeEmail(remembered)
  }

  function pickDesktopServer() {
    const bounds = serverInput.current?.getBoundingClientRect()
    if (!bounds || !desktopServers?.pick) return
    void desktopServers.pick(bounds.left, bounds.bottom).then(result => {
      if (result === 'current') {
        selectServer(location.origin)
        emailInput.current?.focus({ preventScroll: true })
      }
    }).catch(() => setLocalError('无法打开服务器列表，请重新点击或手动输入地址。'))
  }

  useEffect(() => {
    if (!client || !modal || mobile || connecting) return
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !dialog.current?.contains(event.target) && !hostMenuButton()?.contains(event.target)) onDismiss?.()
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { onDismiss?.(); hostMenuButton()?.focus({ preventScroll: true }) }
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [client, modal, mobile, connecting, onDismiss])

  let serverUrl: URL | undefined
  try { serverUrl = new URL(server.trim() || (addressOnly ? '' : location.origin)) } catch { /* Validate incomplete input on submit. */ }
  const destination = !addressOnly && !isMock && serverUrl && !serverUrl.username && !serverUrl.password &&
    (desktopServers || nativeMobileShell() ? serverUrl.origin !== location.origin : requiresServerPage(serverUrl))
    ? serverUrl.origin : undefined
  const message = localError ?? (destination ? undefined : error)

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    if (loading || connecting) return
    const address = server.trim() || (client ? '' : window.location.origin)
    if (!serverUrl || !['https:', 'http:'].includes(serverUrl.protocol) || serverUrl.username || serverUrl.password
        || ((client || desktopServers) && (serverUrl.pathname !== '/' || serverUrl.search || serverUrl.hash))) {
      serverInput.current?.focus()
      setLocalError('请输入完整的服务器地址，例如 http://192.168.1.10:8080')
      return
    }
    if (destination && !desktopServers) {
      window.location.assign(nativeMobileShell() ? 'xwcode://servers?address=' + encodeURIComponent(destination) : destination)
      return
    }
    if (mobileConnect) {
      mobileConnect.open(serverUrl.href)
      return
    }
    if (client || (destination && desktopServers)) {
      setLocalError(undefined)
      setConnecting(true)
      const connect = desktopServers ? desktopServers.connect(address) : client!.connect(address)
      void connect.then(connected => { if (connected === false) setConnecting(false) }).catch(() => {
        setLocalError('无法连接。请核对电脑上显示的服务地址和端口，并确认服务已启动。')
        setConnecting(false)
      })
      return
    }
    if (email.trim() === '') {
      emailInput.current?.focus()
      setLocalError('请输入邮箱地址')
      return
    }
    if (emailInput.current?.validity.typeMismatch) {
      emailInput.current.focus()
      setLocalError('请填写完整的邮箱地址，例如 name@example.com')
      return
    }
    if (password === '') {
      passwordInput.current?.focus()
      setLocalError('请输入密码')
      return
    }
    setLocalError(undefined)
    onLogin({
      email: email.trim(),
      password,
      serverUrl: address,
    })
  }

  const themeChoice = (
    <label className="login-theme-choice">
      外观
      <select aria-label="外观" value={theme.preference} onChange={event => theme.setPreference(event.target.value as ThemePreference)}>
        {themeChoices.map(value => <option key={value} value={value}>{themeLabels[value]}</option>)}
      </select>
    </label>
  )
  const form = (
    <form className="auth-card" onSubmit={handleSubmit} onChange={() => setLocalError(undefined)} noValidate>
        <header className="login-header">
          <div className="login-title-row">
            <BrandMark size={30} />
            <h1 id="login-title" tabIndex={mobile ? -1 : undefined}>{addressOnly ? '连接已有服务器' : previewInstance ? '登录预览实例' : '登录服务器'}</h1>
            {onDismiss && <button type="button" className="icon-btn" aria-label="关闭登录" disabled={connecting || loading}
              onClick={onDismiss}><IconX size={18}/></button>}
          </div>
          <p id="login-description">{addressOnly ? '粘贴桌面端「设备配对」里的网址，或输入自己的服务地址。' : destination
            ? '请在目标服务器的网页上登录。' : '使用服务器账号登录。账号和密码可在桌面版的「设置 → 本机服务」中查看。'}</p>
        </header>

        {!isMock && !addressOnly && <PwaInstallAction placement="login" />}
        <LoginSuggestionField id="login-server" label="服务器地址" icon={<IconServer size={15} />}
          inputRef={serverInput} type="url" placeholder="http://192.168.1.10:8080"
          disabled={connecting || loading} value={server} suggestions={servers}
          onChange={changeServer} onSelect={selectServer} openNativePicker={desktopServers?.pick ? pickDesktopServer : undefined} />

        {!addressOnly && !isMock && !destination && <ConnectionCheck server={server} />}
        {!addressOnly && !destination && <>
        <LoginSuggestionField id="login-email" label="邮箱" icon={<IconMail size={15} />}
          inputRef={emailInput} type="email" placeholder="you@example.com"
          disabled={loading} value={email} suggestions={accounts} onChange={changeEmail} onSelect={changeEmail} />

        <div className="field">
          <label className="field-label" htmlFor="login-password">
            密码
          </label>
          <div className="input-wrap">
            <IconLock size={15} />
            <input
              ref={passwordInput}
              id="login-password"
              data-testid="login-password"
              type={showPassword ? 'text' : 'password'}
              autoComplete="current-password"
              value={password}
              placeholder="••••••••"
              disabled={loading}
              onChange={event => setPassword(event.target.value)}
            />
            <button
              type="button"
              className="input-action"
              title={showPassword ? '隐藏密码' : '显示密码'}
              aria-label={showPassword ? '隐藏密码' : '显示密码'}
              onClick={() => setShowPassword(current => !current)}
            >
              {showPassword ? <IconEyeOff size={15} /> : <IconEye size={15} />}
            </button>
          </div>
        </div>

        </>}
        {message !== undefined && message !== '' ? (
          <div className="form-error" role="alert" data-testid="login-error">
            <IconAlertCircle size={15} />
            <span>{message}</span>
          </div>
        ) : null}

        <button type="submit" className="btn-primary" data-testid="login-submit" disabled={loading || connecting}>
          {loading || connecting ? (
            <>
              <span className="spinner on-accent" aria-hidden="true" />
              {connecting ? '正在连接…' : '登录中…'}
            </>
          ) : (
            addressOnly ? '连接服务器' : destination ? '打开服务器登录页' : '登录'
          )}
        </button>

        {mobileConnect && themeChoice}
        {isMock ? (
          <div className="demo-hint">
            演示模式：任意邮箱 + 非空密码即可登录；密码填 <strong>wrong</strong> 可预览错误状态。
          </div>
        ) : null}

      </form>
  )
  if (mobileConnect) return (
    <main className="mobile-connect" data-testid="login-screen">
      {form}
      {error && <button type="button" className="link-btn" onClick={mobileConnect.retry}>重试</button>}
    </main>
  )
  if (modal) return (
    <dialog data-testid="login-screen" ref={dialog} className={client && !mobile ? 'server-login server-connect-dropdown' : 'server-login server-connect-dialog'} aria-labelledby="login-title" aria-describedby="login-description" onCancel={event => {
      event.preventDefault()
      if (!connecting && !loading) onDismiss?.()
    }} onClick={event => {
      if (mobile && !connecting && !loading && isDialogBackdrop(event)) onDismiss?.()
    }}>
      {form}
      <footer className="login-footer">
        <ServerEndpoints />
        {themeChoice}
      </footer>
    </dialog>
  )

  return (
    <div className="auth-page" data-testid="login-screen">
      <div className="auth-topbar">
        <div className="brand">
          <span className="brand-text">
            <span className="brand-name">XW Code</span>
          </span>
        </div>
        <button
          type="button"
          className="icon-btn"
          title={theme.theme === 'dark' ? '切换到浅色' : '切换到深色'}
          aria-label={theme.theme === 'dark' ? '切换到浅色主题' : '切换到深色主题'}
          onClick={() => theme.setPreference(theme.theme === 'dark' ? 'light' : 'dark')}
        >
          {theme.theme === 'dark' ? <IconSun size={17} /> : <IconMoon size={17} />}
        </button>
      </div>

      {client && guideOpen ? (
        <section className="auth-card" aria-labelledby="guide-title">
          <div className="auth-brand">
            <h1 id="guide-title">连接到工作区</h1>
            <p>要从手机访问这台电脑，请先配置本机服务。已有服务器也可以直接连接。</p>
          </div>
          <button type="button" className="btn-primary" onClick={() => void client.settings()}>配置本机服务</button>
          <button type="button" className="settings-entry" onClick={() => { location.hash = 'connect' }}>连接已有服务器</button>
          <button id="skip-guide" type="button" className="link-btn" onClick={() => { location.hash = '' }}>跳过，进入主页</button>
        </section>
      ) : form}
    </div>
  )
}
