import { ConnectionCheck } from './ConnectionCheck'
import { ServerEndpoints } from './ServerEndpoints'
import { PwaInstallAction } from './PwaInstallAction'
import { previewInstance } from './instance'
import { hostMenuButton, useHostPopoverPosition } from './useHostPopoverPosition'
import { useMediaQuery } from './useMediaQuery'
import { isDialogBackdrop } from './dialog-backdrop'
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import type { AccountInfo, LoginInput } from '../lib/types.js'
import { requiresServerPage } from '../lib/server-api'
import type { Theme } from './theme'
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

export interface LoginScreenProps {
  previousAccount?: AccountInfo
  suspended?: boolean
  loading: boolean
  error?: string
  isMock: boolean
  theme: Theme
  onToggleTheme: () => void
  onDismiss?: () => void
  onLogin: (input: LoginInput) => void
}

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
  previousAccount,
  suspended = false,
  loading,
  error,
  isMock,
  theme,
  onToggleTheme,
  onLogin,
  onDismiss,
}: LoginScreenProps) {
  const client = (window as Window & { desktopClient?: { connect(address: string): Promise<void>; settings(): Promise<void>; status(): Promise<{ defaultAddress: string }> } }).desktopClient
  const guideOpen = location.hash === '#setup'
  const modal = !(client && guideOpen)
  const mobile = useMediaQuery('(max-width: 719px)')
  const dialog = useRef<HTMLDialogElement>(null)
  useHostPopoverPosition(dialog, Boolean(client && modal && !mobile))
  const serverInput = useRef<HTMLInputElement>(null)
  const emailInput = useRef<HTMLInputElement>(null)
  const passwordInput = useRef<HTMLInputElement>(null)
  const [connecting, setConnecting] = useState(false)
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
  const [server, setServer] = useState(() => client ? '' : previousAccount?.serverUrl ?? initialServer())
  useEffect(() => {
    if (!client) return
    let active = true
    void client.status().then(info => { if (active) setServer(current => current || info.defaultAddress) }).catch(() => {})
    return () => { active = false }
  }, [client])
  const [email, setEmail] = useState(() => {
    const hint = new URLSearchParams(location.hash.slice(1)).get('account') ?? ''
    if (!client && server === location.origin && hint.length <= 254 && /^[^\s@]+@[^\s@]+$/.test(hint)) return hint
    return previousAccount?.account ?? ''
  })
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [localError, setLocalError] = useState<string | undefined>(undefined)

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
  try { serverUrl = new URL(server.trim() || (client ? '' : location.origin)) } catch { /* Validate incomplete input on submit. */ }
  const destination = !client && !isMock && serverUrl && !serverUrl.username && !serverUrl.password && requiresServerPage(serverUrl)
    ? serverUrl.origin : undefined
  const message = destination ? undefined : localError ?? error

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    if (loading || connecting) return
    const address = server.trim() || (client ? '' : window.location.origin)
    if (!serverUrl || !['https:', 'http:'].includes(serverUrl.protocol) || serverUrl.username || serverUrl.password
        || (client && (serverUrl.pathname !== '/' || serverUrl.search || serverUrl.hash))) {
      serverInput.current?.focus()
      setLocalError('请输入完整的服务器地址，例如 http://192.168.1.10:8080')
      return
    }
    if (destination) {
      window.location.assign(destination)
      return
    }
    if (client) {
      setLocalError(undefined)
      setConnecting(true)
      void client.connect(address).catch(() => {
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

  const form = (
    <form className="auth-card" onSubmit={handleSubmit} onChange={() => setLocalError(undefined)} noValidate>
        <header className="login-header">
          <div className="login-title-row">
            <BrandMark size={30} />
            <h1 id="login-title" tabIndex={mobile ? -1 : undefined}>{client ? '连接已有服务器' : previewInstance ? '登录预览实例' : '登录服务器'}</h1>
            {onDismiss && <button type="button" className="icon-btn" aria-label="关闭登录" disabled={connecting || loading}
              onClick={onDismiss}><IconX size={18}/></button>}
          </div>
          <p id="login-description">{client ? '服务地址可在那台电脑的「设置 → 本机服务」中查看。' : destination
            ? '请在目标服务器的网页上登录。' : '使用服务器账号登录。账号和密码可在桌面版的「设置 → 本机服务」中查看。'}</p>
        </header>

        <div className="field">
          <label className="field-label" htmlFor="login-server">服务器地址</label>
          <div className="input-wrap">
            <IconServer size={15} />
            <input
              id="login-server"
              data-testid="login-server"
              type="text"
              ref={serverInput}
              disabled={connecting}
              inputMode="url"
              autoComplete="url"
              spellCheck={false}
              value={server}
              placeholder="http://192.168.1.10:8080"
              onChange={event => setServer(event.target.value)}
            />
          </div>
        </div>

        {!client && !isMock && !destination && <ConnectionCheck server={server} />}
        {!client && !destination && <>
        <div className="field">
          <label className="field-label" htmlFor="login-email">
            邮箱
          </label>
          <div className="input-wrap">
            <IconMail size={15} />
            <input
              id="login-email"
              data-testid="login-email"
              type="email"
              inputMode="email"
              autoComplete="username"
              spellCheck={false}
              ref={emailInput}
              value={email}
              placeholder="you@example.com"
              disabled={loading}
              onChange={event => setEmail(event.target.value)}
            />
          </div>
        </div>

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
            client ? '连接服务器' : destination ? '打开服务器登录页' : '登录'
          )}
        </button>

        {isMock ? (
          <div className="demo-hint">
            演示模式：任意邮箱 + 非空密码即可登录；密码填 <strong>wrong</strong> 可预览错误状态。
          </div>
        ) : null}

      </form>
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
        {!isMock && !client && <PwaInstallAction placement="login" />}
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
          title={theme === 'dark' ? '切换到浅色' : '切换到深色'}
          aria-label={theme === 'dark' ? '切换到浅色主题' : '切换到深色主题'}
          onClick={onToggleTheme}
        >
          {theme === 'dark' ? <IconSun size={17} /> : <IconMoon size={17} />}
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
