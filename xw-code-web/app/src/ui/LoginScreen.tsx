import './login-flow.css'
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
import { privateAddress, requiresServerPage } from '../lib/server-api'
import { themeChoices, themeLabels, type ThemeController, type ThemePreference } from './theme'
import {
  BrandMark,
  IconAlertCircle,
  IconEye,
  IconEyeOff,
  IconLock,
  IconMail,
  IconServer,
  IconX,
} from './icons'

interface LoginViewProps {
  previousAccount?: AccountInfo
  suspended?: boolean
  adding?: boolean
  onChangeAddress?: () => void
  loading: boolean
  error?: string
  isMock: boolean
  theme: ThemeController
  onDismiss?: () => void
}

export type LoginScreenProps = LoginViewProps & (
  | { mobileConnect: { address: string; open: (url: string) => void; retry?: () => void }; onLogin?: never }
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
  adding = false,
  onChangeAddress,
  loading,
  error,
  isMock,
  theme,
  onLogin,
  onDismiss,
}: LoginScreenProps) {
  const client = window.desktopClient
  const desktopServers = window.desktopLoginServers
  const anchored = !!client && !mobileConnect && location.hash === '#connect'
  const addressOnly = Boolean(client || mobileConnect)
  const modal = !mobileConnect
  const [editingAddress, setEditingAddress] = useState(false)
  const mobile = useMediaQuery('(max-width: 719px)')
  const dialog = useRef<HTMLDialogElement>(null)
  useHostPopoverPosition(dialog, anchored && modal && !mobile)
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
    if (anchored && !mobile) element.show()
    else element.showModal()
    if (mobile) element.querySelector<HTMLElement>('#login-title')?.focus({ preventScroll: true })
    else if (client) serverInput.current?.focus({ preventScroll: true })
    else if (emailInput.current?.value) passwordInput.current?.focus()
    else emailInput.current?.focus()
    return () => element.close()
  }, [modal, client, anchored, suspended, mobile])
  const [server, setServer] = useState(() => mobileConnect?.address ?? (client ? '' : previousAccount?.serverUrl ?? initialServer()))
  useEffect(() => {
    if (!client || !anchored) return
    let active = true
    void client.status().then(info => { if (active && info.phase === 'ready') setServer(current => current || info.defaultAddress) }).catch(() => {})
    return () => { active = false }
  }, [client, anchored])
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
  // A native retry can include a private pairing link behind the displayed origin.
  // Once edited, even retyping the same origin must use the new input only.
  const [addressEdited, setAddressEdited] = useState(false)
  const retry = !addressEdited && error ? mobileConnect?.retry : undefined
  const servers = useMemo(() => {
    if (desktopServers?.pick) return []
    const known = new Set([location.origin, previousAccount?.serverUrl, ...(desktopOrigins ?? saved)].map(serverOrigin))
    return [...known].filter((origin): origin is string => !!origin)
      .map(value => ({ value, detail: readLoginAccounts(value)[0] }))
  }, [desktopServers, desktopOrigins, saved, previousAccount])
  const accounts = useMemo(() => readLoginAccounts(server).map(value => ({ value })), [server, saved])

  function changeServer(next: string) {
    if (mobileConnect) setAddressEdited(true)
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
    }).catch(() => setLocalError('无法打开已保存的地址。请重试或手动输入。'))
  }

  useEffect(() => {
    if (!anchored || !modal || mobile || connecting) return
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !dialog.current?.contains(event.target) && !hostMenuButton()?.contains(event.target) &&
          !(event.target instanceof Element && event.target.closest('[data-testid=start-open-computers]'))) onDismiss?.()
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
  }, [anchored, modal, mobile, connecting, onDismiss])

  let serverUrl: URL | undefined
  try { serverUrl = new URL(server.trim() || (addressOnly ? '' : location.origin)) } catch { /* Validate incomplete input on submit. */ }
  const [trustedOrigin, setTrustedOrigin] = useState<string>()
  const privateHttp = !isMock && serverUrl?.protocol === 'http:' && privateAddress(serverUrl.hostname)
  const trustedHttp = !!serverUrl && trustedOrigin === serverUrl.origin
  const destination = !addressOnly && !isMock && serverUrl && !serverUrl.username && !serverUrl.password &&
    (desktopServers || nativeMobileShell() ? serverUrl.origin !== location.origin : requiresServerPage(serverUrl))
    ? serverUrl.origin : undefined
  const addressKnown = !!desktopServers?.pick && !addressOnly && !editingAddress && server === location.origin
  const message = localError ?? (destination || addressEdited ? undefined : error)

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    if (loading || connecting) return
    if (retry) return retry()
    const address = server.trim() || (client ? '' : window.location.origin)
    if (!serverUrl || !['https:', 'http:'].includes(serverUrl.protocol) || serverUrl.username || serverUrl.password
        || (mobileConnect && (serverUrl.port === '0' || !/^https?:\/\//i.test(address) || address.includes('\\')))
        || ((client || desktopServers) && (serverUrl.pathname !== '/' || serverUrl.search || serverUrl.hash))) {
      serverInput.current?.focus()
      setLocalError('请输入完整的登录地址，例如 http://192.168.1.10:8080')
      return
    }
    if (!isMock && serverUrl.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(serverUrl.hostname)) {
      if (!privateAddress(serverUrl.hostname) && !(destination && !desktopServers && serverUrl.hostname.endsWith('.localhost'))) {
        setLocalError('公网服务请使用 HTTPS。HTTP 仅支持本机或可信内网 IP。')
        return
      }
      if (privateAddress(serverUrl.hostname) && !trustedHttp) {
        setLocalError('请先确认此地址属于可信内网或已连接的 Tailscale 网络。')
        return
      }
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
        setLocalError('无法连接。请核对登录地址，并确认提供这个地址的电脑已开机，网络可用。')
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
            <h1 id="login-title" tabIndex={mobile ? -1 : undefined}>{adding ? '添加这台电脑' : addressOnly ? '使用其他电脑' : previewInstance ? '登录 XW Code 预览版' : '登录 XW Code'}</h1>
            {onDismiss && <button type="button" className="icon-btn" aria-label="关闭登录" disabled={connecting || loading}
              onClick={onDismiss}><IconX size={18}/></button>}
          </div>
          <p id="login-description">{addressOnly
            ? '在已登录的电脑上打开「我的电脑」，点「添加另一台电脑」复制登录地址。'
            : destination ? '请到新地址的登录页输入账号和密码。'
            : adding ? '用第一台电脑上的账号登录。下一步，在这里确认是否允许远程访问。'
            : '登录后，选择一台电脑继续会话。'}</p>
        </header>

        {!isMock && !addressOnly && <PwaInstallAction placement="login" />}
        {addressKnown ? <div className="login-address-summary">
          <span><small>登录地址</small>{server}</span>
          <input id="login-server" type="hidden" value={server} />
          <button type="button" className="link-btn" disabled={loading} onClick={() => {
            if (onChangeAddress) return onChangeAddress()
            setEditingAddress(true)
            requestAnimationFrame(() => serverInput.current?.select())
          }}>更换</button>
        </div> : <LoginSuggestionField id="login-server" label="登录地址" icon={<IconServer size={15} />}
          inputRef={serverInput} type="url" placeholder="http://192.168.1.10:8080"
          disabled={connecting || loading} value={server} suggestions={servers}
          onChange={changeServer} onSelect={selectServer} openNativePicker={desktopServers?.pick ? pickDesktopServer : undefined} />}

        {privateHttp && <label className="login-http-trust"><input type="checkbox" checked={trustedHttp}
          onChange={event => setTrustedOrigin(event.target.checked ? serverUrl?.origin : undefined)} />
          我确认此 HTTP 地址在可信内网或 Tailscale 网络中</label>}
        {!addressOnly && !isMock && !destination && (!addressKnown || message) && <ConnectionCheck server={server} />}
        {!addressOnly && !destination && <>
        <LoginSuggestionField id="login-email" label="账号（邮箱）" icon={<IconMail size={15} />}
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
            retry ? '重试连接' : addressOnly ? '下一步' : destination ? '打开登录页' : '登录'
          )}
        </button>

        {!client && message && !mobileConnect && window.desktopSettings?.onReadHostDirectory &&
          <button type="button" className="link-btn login-new-address" disabled={loading || connecting}
            onClick={() => void window.desktopSettings!.open('hosts').catch(() => setLocalError('无法打开「我的电脑」，请重试。'))}>
            打开「我的电脑」使用本机
          </button>}
        {client && <button type="button" className="link-btn login-new-address" disabled={connecting}
          onClick={() => void window.desktopSettings?.open('setup').then(onDismiss).catch(() => setLocalError('无法打开设置，请重试。'))}>
          没有登录地址？设置第一台电脑
        </button>}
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
    </main>
  )
  return (
    <dialog data-testid="login-screen" ref={dialog} className={anchored && !mobile ? 'server-login server-connect-dropdown' : 'server-login server-connect-dialog'} aria-labelledby="login-title" aria-describedby="login-description" onCancel={event => {
      event.preventDefault()
      if (!connecting && !loading) onDismiss?.()
    }} onClick={event => {
      if (mobile && !connecting && !loading && isDialogBackdrop(event)) onDismiss?.()
    }}>
      {form}
      {!addressKnown && <footer className="login-footer">
        <ServerEndpoints />
        {themeChoice}
      </footer>}
    </dialog>
  )
}
