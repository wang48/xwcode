import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type {
  AccountInfo,
  AgentBackend,
  SessionCatalog,
  ConnectionState,
  LoginInput,
  RemoteClient,
  RemoteHostInfo,
  SessionInfo,
} from '../lib/types.js'
import { hasHarnessAgent } from '../lib/harness-input.js'
import { desktopDevice } from '../lib/desktop-transport.js'
import { errorMessage } from './errors'
import { SignInRequiredError } from '../lib/errors.js'
import { defaultHostPreferences, readHostPreferences, withNativeSource, type HostPreferences } from './host-preferences'
import { HostPicker } from './HostPicker'
import { HostConnections, sameHost } from './host-connections'
import { connectionIssue, HOST_RETRY_DELAYS, needsConnectionAction, needsLogin } from './host-reconnect'
import { IconAlertCircle } from './icons'
import { LoginScreen } from './LoginScreen'
import { rememberLoginAccount } from './login-history'
import { draftHostScope, PromptDrafts } from './prompt-draft'
import { watchNativeDrafts } from './native-navigation'
import { Shell } from './Shell'
import { SessionHistoryCache } from './session-history-cache.js'
import { SessionActivity } from './session-activity.js'
import { clearCatalogPreviews } from './catalog-preview'
import { BackgroundHost } from './BackgroundHost'
import { matchingCatalogs, replaceCatalogSource, type CatalogSnapshot, type HostFilter } from './session-groups.js'
import { useTheme } from './theme'
import { useServerHealth } from './useServerHealth'
import { useMobileViewport } from './useMobileViewport'
import { clearLaunchHash, conversationTarget, discardLocalNotifications, launchTarget, readResume, saveResume, standalone, type ConversationTarget } from './pwa'

type Phase = 'boot' | 'login' | 'hosts' | 'shell'

// These fragments select the next local screen only. They never authorize a computer.
function desktopLoginIntent(hash: string) {
  if (hash === '#add-computer' || hash === '#use-computer') return { hash, add: hash === '#add-computer', fromSettings: false }
  if (hash === '#settings-add-computer' || hash === '#settings-use-computer') {
    return { hash, add: hash === '#settings-add-computer', fromSettings: true }
  }
}

export interface AppProps {
  client: RemoteClient
  isMock: boolean
}

interface SwitchOptions {
  filter?: HostFilter
  sessionId?: string
  harnessHandoff?: SessionInfo
  listOnly?: boolean
  keepPickerOpen?: boolean
}

function hostKey(account: AccountInfo) {
  return JSON.stringify(['remote.lastHost.v1', account.serverUrl, account.account])
}

function readChoice(key: string) {
  try { return localStorage.getItem(key) } catch { return null }
}

function rememberChoice(key: string, value: string) {
  try { localStorage.setItem(key, value) } catch { /* optional in private browsing */ }
}

/**
 * Root state machine:
 *   boot(restore) -> login(未登录) | hosts(已登录未选主机) -> shell(已连接)
 *
 * Also owns cross-host concerns that must survive a Shell remount:
 * the per-host catalog cache for the all-hosts view, the active host filter,
 * live channels and the session to resume when returning to each Host.
 */
export function App({ client, isMock }: AppProps) {
  useMobileViewport()
  const theme = useTheme()
  const desktopHome = 'desktopClient' in window
  // The desktop IPC workspace has a storage scope but no Relay account.
  const direct = !!window.desktopLocalHost
  const settings = window.desktopSettings
  const takeWorkspaceComputer = direct ? undefined : settings?.takeWorkspaceComputer
  const requestedComputer = useRef<string | null | undefined>(undefined)
  const loginIntent = useRef(!direct && !desktopHome && settings?.onReadHostDirectory ? desktopLoginIntent(location.hash) : undefined)
  const finishLoginIntent = useCallback(() => {
    const intent = loginIntent.current
    loginIntent.current = undefined
    if (intent && location.hash === intent.hash) history.replaceState(history.state, '', location.pathname + location.search)
    return intent
  }, [])
  const [settingsSection, setSettingsSection] = useState<string | null>(null)
  useEffect(() => settings?.onVisibilityChange?.(setSettingsSection), [settings])
  const [desktopRoute, setDesktopRoute] = useState(location.hash)
  useEffect(() => {
    if (!desktopHome) return
    const sync = () => setDesktopRoute(location.hash)
    window.addEventListener('hashchange', sync)
    return () => window.removeEventListener('hashchange', sync)
  }, [desktopHome])
  const [phase, setPhase] = useState<Phase>('boot')
  const [account, setAccount] = useState<AccountInfo | undefined>(undefined)
  useEffect(() => {
    // Reopening the current address may only change the fragment in Chromium.
    if (direct || desktopHome || !settings?.onReadHostDirectory || account) return
    const reopen = () => {
      const intent = desktopLoginIntent(location.hash)
      if (!intent || (!intent.fromSettings && intent.add)) return
      loginIntent.current = intent
      setLoginError(undefined)
      setPhase('login')
    }
    window.addEventListener('hashchange', reopen)
    return () => window.removeEventListener('hashchange', reopen)
  }, [account, direct, desktopHome, settings])
  const activity = useMemo(() => new SessionActivity(account, isMock), [account?.serverUrl, account?.account, isMock])
  const unreadSessions = useSyncExternalStore(activity.subscribe, activity.snapshot)
  useEffect(() => { settings?.reportUnreadCount?.(unreadSessions.size) }, [settings, unreadSessions.size])
  const [loginHint, setLoginHint] = useState<AccountInfo>()
  const knownAccount = account ?? loginHint
  useEffect(() => {
    // Include sessions restored from versions that predate the login picker.
    if (!direct && !isMock && knownAccount) rememberLoginAccount(knownAccount)
  }, [knownAccount, isMock, direct])
  const drafts = useMemo(() => new PromptDrafts(), [knownAccount?.serverUrl, knownAccount?.account])
  useEffect(() => settings?.reportPendingDrafts && drafts.watchPending(settings.reportPendingDrafts), [settings, drafts])
  useLayoutEffect(() => {
    if (!settings) return watchNativeDrafts(drafts, isMock)
  }, [settings, drafts, isMock])
  const historyCache = useMemo(() => account ? new SessionHistoryCache(account, isMock) : undefined,
    [account?.serverUrl, account?.account, isMock])
  const [directoryState, setConnection] = useState<ConnectionState>('idle')
  const [hosts, setHosts] = useState<RemoteHostInfo[]>([])
  const [hostsLoading, setHostsLoading] = useState(false)
  const [hostNotice, setHostNotice] = useState<string>()
  const [directoryProblem, setDirectoryProblem] = useState<{ message: string; login: boolean }>()
  const hostsError = directoryProblem?.message ?? hostNotice
  const [localNotice, setLocalNotice] = useState<string>()
  const [currentHost, setCurrentHost] = useState<RemoteHostInfo | undefined>(undefined)
  const [catalogs, setCatalogs] = useState<Record<string, CatalogSnapshot>>({})
  const [pickerMode, setPickerMode] = useState<'session-scope' | 'sidebar'>()
  const [pickerTarget, setPickerTarget] = useState<{ id: string, revision: number }>()
  const pickerRevision = useRef(0)
  const [hostFilter, setHostFilter] = useState<HostFilter>('all')
  const [switchingHostId, setSwitchingHostId] = useState<string | undefined>(undefined)
  const [failedSwitch, setSwitchError] = useState<{ host: RemoteHostInfo; message?: string }>()
  const [directoryError, setReconnectError] = useState<string | null>(null)
  const [retryDirectory, setRetryDirectory] = useState(false)
  const directoryRequest = useRef(0)
  const fetchingHosts = useRef<Promise<RemoteHostInfo[]> | undefined>(undefined)
  const hostOperation = useRef(0)
  const switching = useRef(false)
  const selections = useMemo(() => new Map<string, string>(), [drafts])
  const rememberSession = useCallback((scope: string, id?: string) => {
    if (id) selections.set(scope, id)
    else selections.delete(scope)
  }, [selections])
  const [pendingSessionId, setPendingSessionId] = useState<string | undefined>(undefined)
  const consumePendingSession = useCallback(() => setPendingSessionId(undefined), [])
  const [loginError, setLoginError] = useState<string | undefined>(undefined)

  function leaveLogin(changeAddress = false) {
    const intent = finishLoginIntent()
    if (desktopHome) location.hash = ''
    setPhase('shell')
    if (!intent?.fromSettings) return
    const destination = changeAddress ? (intent.add ? 'add-computer' : 'use-computer') : 'hosts'
    void settings?.open(destination).catch(() => {
      setLoginError('无法返回设置，请重试。')
      setPhase('login')
    })
  }
  const [loggingIn, setLoggingIn] = useState(false)
  const notificationTarget = useRef(direct ? undefined : launchTarget(location.hash))

  const preferenceKey = JSON.stringify(['remote.hostPreferences.v1', account?.serverUrl, account?.account])
  const [preferenceRevision, refreshPreferences] = useState(0)
  const preferences = useMemo(() => readHostPreferences(preferenceKey), [preferenceKey, preferenceRevision])
  function savePreferences(id: string, value: HostPreferences) {
    localStorage.setItem(preferenceKey, JSON.stringify({...readHostPreferences(preferenceKey), [id]:withNativeSource(value)}))
    refreshPreferences(n => n + 1)
  }
  const displayHost = useCallback((host: RemoteHostInfo) => {
    const name = preferences[host.deviceId]?.alias || host.name
    const duplicate = hosts.some(other => other.deviceId !== host.deviceId && (preferences[other.deviceId]?.alias || other.name) === name)
    if (!duplicate && name === host.name) return host
    return { ...host, name: duplicate ? `${name} · ${host.deviceId.slice(-6)}` : name }
  }, [preferences, hosts])
  const displayCurrent = useMemo(() => currentHost && displayHost(currentHost), [currentHost, displayHost])
  const pairedCatalogs = useMemo(() => matchingCatalogs(catalogs, hosts), [catalogs, hosts])
  useEffect(() => {
    if (pairedCatalogs !== catalogs) setCatalogs(previous => matchingCatalogs(previous, hosts))
  }, [pairedCatalogs, catalogs, hosts])
  const visibleCatalogs = useMemo(() => Object.fromEntries(Object.entries(pairedCatalogs).map(([id, snapshot]) => {
    const sources = (preferences[id] ?? defaultHostPreferences).sources
    const original = hosts.find(host => host.deviceId === id) ?? snapshot.host
    return [id, { ...snapshot, host: displayHost(original),
      sessions: snapshot.sessions.filter(item => sources.includes(item.backend ?? 'harness')) }]
  })), [pairedCatalogs, preferences, displayHost, hosts])

  const readHostDirectory = useCallback(() => {
    if (fetchingHosts.current) return fetchingHosts.current
    const request = client.listHosts().then(list => {
      if (direct && (list.length !== 1 || list[0].deviceId !== desktopDevice)) {
        throw new Error('暂时找不到本机会话服务，请重试。')
      }
      return list
    }).finally(() => {
      if (fetchingHosts.current === request) fetchingHosts.current = undefined
    })
    fetchingHosts.current = request
    return request
  }, [client, direct])

  const acceptDirectory = useCallback((list: RemoteHostInfo[]) => {
    setHosts(list)
    setDirectoryProblem(undefined)
  }, [])
  const pool = useMemo(() => new HostConnections(client, readHostDirectory, acceptDirectory, direct),
    [client, readHostDirectory, acceptDirectory, direct])
  const channels = useSyncExternalStore(pool.subscribe, pool.snapshot)
  const active = currentHost && channels.find(entry => sameHost(entry.host, currentHost))
  const activeClient = active?.client ?? client
  const connection = active?.state ?? directoryState
  const reconnectError = active ? active.error ?? null : directoryError
  // A retained channel keeps retrying in the background. Follow its current
  // reason instead of copying it into a banner that outlives the outage.
  const switchMessage = failedSwitch?.message ?? (failedSwitch && channels.find(entry => sameHost(entry.host, failedSwitch.host))?.error)
  const switchError = failedSwitch && switchMessage ? { host: failedSwitch.host, message: switchMessage } : undefined
  useEffect(() => {
    if (failedSwitch && !switchMessage) setSwitchError(undefined)
  }, [failedSwitch, switchMessage])
  const serverHealth = useServerHealth(direct ? null : account?.serverUrl, isMock, connection)
  useEffect(() => {
    if (account && !direct && active?.state === 'connected') rememberChoice(hostKey(account), active.host.deviceId)
  }, [account, direct, active?.state, active?.host.deviceId])

  const cancelHostIntent = useCallback(() => {
    requestedComputer.current = undefined
    ++hostOperation.current
    ++directoryRequest.current
    fetchingHosts.current = undefined
    switching.current = false
    setSwitchingHostId(undefined)
    setHostsLoading(false)
    setRetryDirectory(false)
    setReconnectError(null)
  }, [])

  const showLogin = useCallback((hint?: AccountInfo, message?: string) => {
    cancelHostIntent()
    void pool.clear()
    setConnection('idle')
    setLoginHint(hint)
    setAccount(undefined)
    setCurrentHost(undefined)
    setHosts([])
    setCatalogs({})
    setHostFilter('all')
    setSwitchError(undefined)
    setPendingSessionId(undefined)
    setHostNotice(undefined)
    setDirectoryProblem(undefined)
    setLoginError(message)
    setPhase('login')
  }, [cancelHostIntent, pool])

  useEffect(() => {
    const unsubscribe = client.onState((_, error) => {
      if (!direct && error instanceof SignInRequiredError) showLogin(error.previousAccount, error.message)
    })
    window.addEventListener('online', pool.online)
    return () => {
      directoryRequest.current++
      hostOperation.current++
      void pool.clear()
      unsubscribe()
      window.removeEventListener('online', pool.online)
    }
  }, [client, direct, pool, showLogin])

  const loadHosts = useCallback(async (resume?: AccountInfo, background = false, restoreView = false): Promise<void> => {
    const request = ++directoryRequest.current
    // Keep an explicit device selection across directory retries. Never
    // substitute the last-used computer when the pairing doesn't match.
    const chooseComputer = !!loginIntent.current
    if (chooseComputer) requestedComputer.current = undefined
    const own = resume && requestedComputer.current
    const device = direct ? undefined : client.getDeviceId?.()
    const requested = notificationTarget.current
    const notification = resume?.serverUrl === location.origin && requested?.deviceId === device ? requested : undefined
    if (resume && requested && !notification) {
      notificationTarget.current = undefined
      clearLaunchHash()
    }
    const saved = resume && device && standalone() ? readResume(resume, device) : undefined
    const lastHost = direct ? desktopDevice : own !== undefined ? own : (resume && !chooseComputer ? readChoice(hostKey(resume)) : null)
    const preview = restoreView && saved && saved.host.deviceId === (notification?.hostId ?? lastHost) ? saved : undefined
    if (preview) {
      setCurrentHost(preview.host)
      setPendingSessionId(notification?.sessionId ?? preview.sessionId)
      setPhase('shell')
    }
    if (resume) setConnection('connecting')
    else if (!background) setPhase('hosts')
    if (resume || !background) setHostsLoading(true)
    if (!background) setHostNotice(undefined)
    try {
      const list = await readHostDirectory()
      if (request !== directoryRequest.current) return
      // A local service may be accepting logins while its computer is unavailable.
      // A working directory never requires a new login just to start that computer.
      const requestedId = notification?.hostId ?? lastHost
      const local = !chooseComputer && own !== null && requestedId === null && 'desktopLocalLogin' in window
        ? await window.desktopShell?.getHostStatus().catch(() => undefined) : undefined
      if (request !== directoryRequest.current) return
      const unavailable = local?.localHost === false ? '这台电脑有其他共享设置，请点「管理」查看。'
        : local?.hostStatus === 'disabled' ? '这台电脑的会话服务已停用，只能使用其他在线电脑。'
        : local?.hostStatus === 'missing' ? '这台电脑缺少会话服务，请安装完整的 XW Code 桌面版。'
        : local?.hostStatus === 'error' || local?.hostStatus === 'stopped'
          ? '这台电脑未能上线。请在「设置 → 应用与维护」中点「重试启动」。' : undefined
      acceptDirectory(list)
      setHostNotice(undefined)
      setLocalNotice(unavailable)
      if (resume) {
        setReconnectError(null)
        if (own === null) {
          requestedComputer.current = undefined
          setRetryDirectory(false)
          setConnection(client.getState())
          setHostNotice('本机配对信息已变化，请确认登录的是配对账号，或手动选择电脑。')
          setPhase('hosts')
          return
        }
        const id = requestedId ?? (unavailable ? undefined : local?.hostDeviceId)
        const target = list.find(host => host.deviceId === id)
        if (local && !unavailable && !target?.online) {
          setLocalNotice('正在等待这台电脑上线…')
          setRetryDirectory(true)
          if (!background) setPhase('hosts')
          return
        }
        if (target) {
          requestedComputer.current = undefined
          setRetryDirectory(false)
          setCurrentHost(target)
          if (saved?.host.deviceId === target.deviceId && (saved.host.identityKey !== target.identityKey || saved.host.membershipId !== target.membershipId)) {
            if (device) saveResume(resume, device)
            notificationTarget.current = undefined
            clearLaunchHash()
            setPendingSessionId(undefined)
            setSwitchError({ host: target, message: '这台电脑的设备身份已更换，请重新选择会话。' })
          } else if (notification) {
            notificationTarget.current = undefined
            clearLaunchHash()
            setPendingSessionId(notification.sessionId)
          }
          setPhase('shell')
          await pool.open(target).catch(() => {})
          return
        }
        if (id) {
          if (saved && saved.host.deviceId === id) {
            if (device) saveResume(resume, device)
            setCurrentHost(undefined)
            setPendingSessionId(undefined)
          }
          const reason = notification ? '暂时找不到通知对应的电脑。'
            : own ? '配对账号中暂时找不到这台电脑。请重试或选择其他电脑。' : '暂时找不到上次使用的电脑。请重试或选择其他电脑。'
          setHostNotice(reason)
          setReconnectError(reason)
          setRetryDirectory(true)
          setConnection('error')
        } else {
          setRetryDirectory(false)
          setConnection(client.getState())
        }
        if (!background) setPhase('hosts')
      }
    } catch (error) {
      if (request !== directoryRequest.current) return
      const message = connectionIssue(error, 'directory', direct)
      setDirectoryProblem({ message, login: !direct && needsLogin(error) })
      if (resume) {
        setReconnectError(message)
        // describe() may start the local Host. Don't repeat a failed startup
        // without the user's retry; live channel interruptions recover separately.
        setRetryDirectory(!direct && !needsConnectionAction(error))
        setConnection('error')
      }
      if (!background && !preview) setPhase(direct && resume ? 'shell' : 'hosts')
    } finally {
      if (request === directoryRequest.current) setHostsLoading(false)
    }
  }, [client, direct, readHostDirectory, acceptDirectory, pool])

  // Reopening the active local server can be a same-document navigation.
  // Keep its live channels, but show the directory for an explicit selection.
  useEffect(() => {
    if (direct || desktopHome || !settings?.onReadHostDirectory || !account) return
    const choose = () => {
      const intent = desktopLoginIntent(location.hash)
      if (!intent || intent.add) return
      loginIntent.current = intent
      cancelHostIntent()
      setPickerTarget(undefined)
      setPickerMode(undefined)
      void loadHosts()
    }
    window.addEventListener('hashchange', choose)
    return () => window.removeEventListener('hashchange', choose)
  }, [account, cancelHostIntent, desktopHome, direct, loadHosts, settings])

  const previousSettings = useRef<string | null>(null)
  useEffect(() => {
    const previous = previousSettings.current
    previousSettings.current = settingsSection
    // Wait until both the account and its directory are loaded. The native
    // one-shot selection can resolve after the account's first React commit.
    if (account && loginIntent.current && (phase === 'shell' ||
        (!loginIntent.current.add && phase === 'hosts' && !hostsLoading && !hostsError))) finishLoginIntent()
    if (settingsSection !== null || !account || phase !== 'hosts') return
    if (loginIntent.current?.add && settings && !hostsLoading && !hostsError) {
      const intent = finishLoginIntent()
      void settings.open(intent?.fromSettings ? 'hosts-join' : 'join').catch(() => setHostNotice('请打开「设置 → 我的电脑」检查本机共享。'))
    } else if (previous && !hostsLoading && (['hosts', 'join', 'invite', 'setup', 'hosts-join', 'hosts-setup', 'invite-setup'].includes(previous) || previous.startsWith('hosts/'))) {
      // A native selection already reads the current directory. A second
      // refresh here would invalidate it when both events arrive together.
      void loadHosts(retryDirectory ? account : undefined, true)
    }
  }, [settings, settingsSection, phase, account, hostsLoading, hostsError, retryDirectory, loadHosts, finishLoginIntent])

  const canDiscover = phase === 'hosts' && Boolean(account) && settingsSection === null && !hostsLoading && !hostsError && !retryDirectory
  const waitingForFirstHost = canDiscover && !currentHost && !hosts.some(host => host.online)
  const discover = useCallback(() => {
    if (document.visibilityState === 'visible' && !fetchingHosts.current && !switching.current) void loadHosts(undefined, true)
  }, [loadHosts])
  useEffect(() => {
    if (!waitingForFirstHost) return
    const timer = window.setInterval(discover, 5000)
    document.addEventListener('visibilitychange', discover)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', discover)
    }
  }, [waitingForFirstHost, discover])

  useEffect(() => {
    if (!retryDirectory || !account) return
    let stopped = false
    let timer: ReturnType<typeof setTimeout>
    const schedule = (index: number) => {
      if (stopped) return
      timer = setTimeout(async () => {
        await loadHosts(account, true)
        schedule(index + 1)
      }, HOST_RETRY_DELAYS[Math.min(index, HOST_RETRY_DELAYS.length - 1)])
    }
    schedule(0)
    return () => { stopped = true; clearTimeout(timer) }
  }, [account, loadHosts, retryDirectory])

  // boot: restore the persisted device session, then decide the first screen.
  useEffect(() => {
    if (desktopHome) { setPhase('shell'); return }
    let cancelled = false
    void (async () => {
      try {
        let restored = await client.restore()
        if (cancelled) return
        if (!restored && !direct && readChoice('remote.skipLocalLogin') !== 'yes') restored = await client.loginLocal?.()
        if (cancelled) return
        if (restored === undefined) {
          if (direct) throw new Error('本机工作区未能启动，请重新加载。')
          setPhase('login')
          return
        }
        setAccount(restored)
        setLoginError(undefined)
        const own = await takeWorkspaceComputer?.(restored.account).catch(() => null)
        if (cancelled) return
        requestedComputer.current = own
        await loadHosts(restored, false, true)
      } catch (error) {
        if (cancelled) return
        setLoginError(direct ? '本机工作区未能启动，请重新加载。' : errorMessage(error, '恢复登录状态失败，请重新登录'))
        setPhase('login')
      }
    })()
    return () => {
      cancelled = true
    }
  }, [client, desktopHome, direct, loadHosts, takeWorkspaceComputer])

  const handleLogin = useCallback(
    async (input: LoginInput): Promise<void> => {
      setLoggingIn(true)
      setLoginError(undefined)
      try {
        const nextAccount = await client.login(input)
        setAccount(nextAccount)
        setLoginHint(undefined)
        rememberChoice('remote.skipLocalLogin', '')
        requestedComputer.current = await takeWorkspaceComputer?.(nextAccount.account).catch(() => null)
        await loadHosts(nextAccount)
      } catch (error) {
        setLoginError(errorMessage(error))
      } finally {
        setLoggingIn(false)
      }
    },
    [client, loadHosts, takeWorkspaceComputer],
  )

  const handleConnect = useCallback(
    async (host: RemoteHostInfo, keepPickerOpen = false): Promise<void> => {
      if (switching.current) return
      requestedComputer.current = undefined
      ++directoryRequest.current
      setHostsLoading(false)
      setRetryDirectory(false)
      setHostNotice(undefined)
      setReconnectError(null)
      setCurrentHost(host)
      setHostFilter('all')
      setSwitchError(undefined)
      setPendingSessionId(undefined)
      if (!keepPickerOpen) setPhase('shell')
      await pool.open(host).catch(() => {})
    },
    [pool],
  )

  // Keep the original Host usable until the requested channel has been validated.
  const switchHost = useCallback(
    async (target: RemoteHostInfo, options?: SwitchOptions): Promise<void> => {
      if (switching.current) {
        // A slow handshake may finish in the background. Only the latest
        // selection can change the screen or complete a draft handoff.
        if (options?.harnessHandoff || !pool.snapshot().some(entry => sameHost(entry.host, target) && entry.state === 'connected')) return
        cancelHostIntent()
      }
      if (currentHost && sameHost(target, currentHost) && pool.has(target)) {
        setSwitchError(undefined)
        if (options?.filter !== undefined) setHostFilter(options.filter)
        if (options?.sessionId !== undefined) setPendingSessionId(options.sessionId)
        if (!options?.keepPickerOpen) setPhase('shell')
        await pool.open(target, true).catch(() => {})
        return
      }
      if (!target.online && !pool.has(target)) {
        setSwitchError({ host: target, message: `电脑「${target.name}」当前离线，无法切换` })
        return
      }
      const previousHost = currentHost
      const existing = pool.has(target)
      const source = options?.harnessHandoff
      const moveDraft = source && previousHost && drafts.prepareHandoff(previousHost, target, source.sessionId)
      const operation = ++hostOperation.current
      ++directoryRequest.current
      switching.current = true
      setHostsLoading(false)
      setReconnectError(null)
      setSwitchingHostId(target.deviceId)
      setSwitchError(previous => previous && !previous.message && sameHost(previous.host, target) ? previous : undefined)

      try {
        const next = await pool.open(target, existing)
        if (hostOperation.current !== operation) return
        if (source) {
          // Check over the newly authenticated connection. Cached catalogs can
          // contain the same history even when a different process owns it.
          const backends = await next.agentBackends()
          if (hostOperation.current !== operation) return
          if (!backends.some(row => row.backend === 'harness' && row.available)) {
            throw new Error('该主机未启用 DSH。请选择原 DSH 桌面端配对的主机，草稿已保留。')
          }
          const { sessions } = await next.listBackendCatalog('harness')
          if (hostOperation.current !== operation) return
          if (!moveDraft || next.getState() !== 'connected' || !hasHarnessAgent(source, sessions)) {
            throw new Error('该主机未持有这条 DSH 会话，草稿仍在原主机。')
          }
          moveDraft()
          setHosts(list => [...list.filter(item => item.deviceId !== target.deviceId), target])
        }
        if (!options?.keepPickerOpen) setPhase('shell')
        setCurrentHost(target)
        setHostFilter(options?.filter ?? 'all')
        setPendingSessionId(options?.sessionId ?? (options?.listOnly ? undefined : selections.get(draftHostScope(target))))
      } catch (error) {
        if (hostOperation.current !== operation) return
        const message = connectionIssue(error, 'host')
        if (!existing && pool.has(target)) void pool.remove(target.deviceId)
        const followChannel = existing && pool.snapshot().some(entry => sameHost(entry.host, target) && entry.error === message)
        setSwitchError({ host: target, message: followChannel ? undefined : message })
        // Only a legacy Relay has displaced the original channel.
        if (previousHost && !pool.has(previousHost) && previousHost.deviceId !== target.deviceId) {
          await pool.open(previousHost, true).catch(() => {})
        }
      } finally {
        if (hostOperation.current === operation) {
          switching.current = false
          setSwitchingHostId(undefined)
        }
      }
    },
    [cancelHostIntent, currentHost, drafts, pool, selections],
  )

  const handleOpenSessionOnHost = useCallback(
    (host: RemoteHostInfo, sessionId: string): void => {
      void switchHost(host, { sessionId, filter: hostFilter === 'all' ? 'all' : host.deviceId })
    },
    [switchHost, hostFilter],
  )

  // A notification can cold-start the PWA, or focus a different, already open
  // conversation. Resolve only against this signed-in device's host directory.
  useEffect(() => {
    if (direct || desktopHome || isMock) return
    const accept = (target: ConversationTarget) => {
      const owner = client.getAccount()
      if (!owner) { notificationTarget.current = target; return true }
      if (owner.serverUrl !== location.origin || target.deviceId !== client.getDeviceId?.()) return false
      if (switching.current) cancelHostIntent()
      const host = hosts.find(item => item.deviceId === target.hostId)
      if (host?.online) {
        notificationTarget.current = undefined
        clearLaunchHash()
        void switchHost(host, { sessionId: target.sessionId, filter: host.deviceId })
      } else {
        notificationTarget.current = target
        void loadHosts(owner)
      }
      return true
    }
    const open = (event: MessageEvent) => {
      if (event.origin !== location.origin || event.data?.type !== 'xw-open-conversation') return
      const target = conversationTarget(event.data)
      if (target && accept(target)) event.ports[0]?.postMessage({ type: 'xw-conversation-received' })
    }
    const followHash = () => {
      const target = launchTarget(location.hash)
      if (target && !accept(target)) clearLaunchHash()
    }
    window.addEventListener('hashchange', followHash)
    navigator.serviceWorker?.addEventListener('message', open)
    return () => {
      window.removeEventListener('hashchange', followHash)
      navigator.serviceWorker?.removeEventListener('message', open)
    }
  }, [client, desktopHome, direct, isMock, hosts, switchHost, loadHosts, cancelHostIntent])

  const handleCatalogLoaded = useCallback((snapshot: CatalogSnapshot): void => {
    setCatalogs(previous => ({ ...previous, [snapshot.host.deviceId]: snapshot }))
  }, [])

  const updateBackgroundCatalog = useCallback((host: RemoteHostInfo, source: AgentBackend, update: SessionCatalog) => {
    setCatalogs(previous => {
      const old = previous[host.deviceId]
      const base = old && sameHost(old.host, host) ? old : { workspaces: [], sessions: [] }
      const workspaces = replaceCatalogSource(base.workspaces, source, update.workspaces)
      const sessions = replaceCatalogSource(base.sessions, source, update.sessions)
      if (workspaces === base.workspaces && sessions === base.sessions) return previous
      return { ...previous, [host.deviceId]: { host, workspaces, sessions } }
    })
  }, [])

  const backToHosts = useCallback(async (): Promise<void> => {
    cancelHostIntent()
    notificationTarget.current = undefined
    clearLaunchHash()
    if (account) rememberChoice(hostKey(account), '')
    setCurrentHost(undefined)
    setHostFilter('all')
    setPendingSessionId(undefined)
    setSwitchError(undefined)
    setConnection('idle')
    setCatalogs({})
    await pool.clear()
    setPhase('hosts')
    await loadHosts()
  }, [account, cancelHostIntent, pool, loadHosts])

  const disconnectHost = useCallback((id: string) => {
    const next = channels.find(entry => entry.host.deviceId !== id && entry.state === 'connected')
      ?? channels.find(entry => entry.host.deviceId !== id)
    if (currentHost?.deviceId === id) {
      if (!next) { void backToHosts(); return }
      cancelHostIntent()
      setCurrentHost(next.host)
      setHostFilter(next.host.deviceId)
      setPendingSessionId(selections.get(draftHostScope(next.host)))
    }
    void pool.remove(id)
    setSwitchError(undefined)
    setCatalogs(previous => {
      const copy = { ...previous }
      delete copy[id]
      return copy
    })
  }, [currentHost, channels, pool, cancelHostIntent, backToHosts, selections])

  // A fresh directory may reuse a device ID for a different pairing. Retire
  // the stale channel before mounting its replacement with a new draft scope.
  useEffect(() => {
    if (switching.current || !account) return
    pool.reconcileRelay(currentHost)
    for (const entry of pool.snapshot()) {
      const next = hosts.find(host => host.deviceId === entry.host.deviceId)
      if (!next || sameHost(next, entry.host)) continue
      void pool.remove(entry.host.deviceId)
      selections.delete(draftHostScope(entry.host))
      drafts.forgetHost(entry.host.deviceId)
      activity.forgetHost(entry.host.deviceId)
      if (currentHost?.deviceId === next.deviceId) {
        setCurrentHost(next)
        setPendingSessionId(undefined)
        void pool.open(next).catch(() => {})
      }
    }
  }, [account, activity, channels, currentHost, drafts, hosts, pool, selections, switchingHostId])

  const handleLogout = useCallback(async (): Promise<void> => {
    if (window.desktopSettings?.confirmLogout && !await window.desktopSettings.confirmLogout().catch(() =>
      window.confirm('退出登录不会停止已开启的本机共享。仍要退出吗？'))) return
    finishLoginIntent()
    notificationTarget.current = undefined
    clearLaunchHash()
    const device = client.getDeviceId?.()
    if (account && device) saveResume(account, device)
    if (!desktopHome && !isMock) void discardLocalNotifications().catch(() => {})
    activity.clear()
    historyCache?.clear()
    cancelHostIntent()
    if (historyCache) clearCatalogPreviews(historyCache)
    if (account) rememberChoice(hostKey(account), '')
    rememberChoice('remote.skipLocalLogin', 'yes')
    await pool.clear()
    try {
      await client.logout()
    } catch {
      // logging out locally is still the right outcome
    }
    showLogin()
  }, [account, activity, cancelHostIntent, client, desktopHome, finishLoginIntent, historyCache, isMock, showLogin, pool])

  const selectedHost = useRef(currentHost)
  useLayoutEffect(() => { selectedHost.current = currentHost }, [currentHost])
  useEffect(() => settings?.onReadHostDirectory?.(async () => {
    if (direct) return null
    const owner = client.getAccount()
    if (!owner) return null
    const channelIds = pool.snapshot().map(entry => entry.host.deviceId)
    const list = await (client.listHostSummaries?.(channelIds) ?? readHostDirectory())
    const latest = client.getAccount()
    if (latest?.account !== owner.account || latest?.serverUrl !== owner.serverUrl) throw new Error('登录账号已变化，请刷新电脑列表。')
    // Directory reads can outlive a switch or a disconnect. Use the latest
    // channel snapshot, and never infer a live connection from presence.
    const snapshot = pool.snapshot().filter(entry => list.some(row =>
      'identityKey' in row && sameHost(row, entry.host)))
    const selected = selectedHost.current
    const active = selected && snapshot.find(entry => sameHost(entry.host, selected))
    return {
      endpoint: owner.serverUrl, account: owner.account,
      activeHostId: active?.state === 'connected' ? active.host.deviceId : undefined,
      hosts: list.map(({ deviceId, name, platform, online, lastSeenAt, harnessVersion, clientVersion }) => {
        const state = snapshot.find(entry => entry.host.deviceId === deviceId)?.state
        return { deviceId, name, platform, online, lastSeenAt, harnessVersion, clientVersion,
          connection: state === 'idle' ? undefined : state }
      }),
    }
  }), [settings, client, direct, pool, readHostDirectory])

  // Settings uses account-scoped routes. Recheck the active account and use
  // the current directory rather than carrying a connection or credentials
  // across the native view boundary.
  useEffect(() => settings?.onOpenWorkspaceComputer?.(target => {
    const { endpoint, account: owner, deviceId, action } = target
    if (!account || endpoint !== account.serverUrl || owner !== account.account || !deviceId) return
    if (direct && deviceId !== desktopDevice) return
    cancelHostIntent()
    if (direct && action === 'connect') {
      // A failed initial describe() has no active channel to reconnect.
      // Retry the same local startup path, without opening a remote picker.
      setPhase('shell')
      if (currentHost && pool.has(currentHost)) void pool.open(currentHost, true).catch(() => {})
      else void loadHosts(account)
      return
    }
    const request = ++directoryRequest.current
    setHostsLoading(true)
    void readHostDirectory().then(list => {
      if (request !== directoryRequest.current) return
      acceptDirectory(list)
      const host = list.find(item => item.deviceId === deviceId)
      if (!host) {
        setHostNotice('这台电脑已从当前账号移除。')
        setPhase('hosts')
        return
      }
      setHostNotice(undefined)
      setPickerMode(undefined)
      if (action === 'settings') {
        setPickerTarget({ id: deviceId, revision: ++pickerRevision.current })
        setPhase('hosts')
      } else if (!host.online && !pool.has(host)) {
        setPickerTarget(undefined)
        setPhase('hosts')
        setHostNotice(`「${host.name}」已离线。请在那台电脑上打开 XW Code 后刷新列表。`)
      } else {
        setPickerTarget(undefined)
        void switchHost(host, { filter: deviceId })
      }
    }).catch(error => {
      if (request !== directoryRequest.current) return
      setDirectoryProblem({ message: connectionIssue(error, 'directory', direct), login: !direct && needsLogin(error) })
      setPhase('hosts')
    }).finally(() => {
      if (request === directoryRequest.current) setHostsLoading(false)
    })
  }), [settings, account, currentHost, direct, pool, cancelHostIntent, readHostDirectory, acceptDirectory, loadHosts, switchHost])

  useEffect(() => {
    if (phase !== 'hosts') setPickerTarget(undefined)
  }, [phase])

  useEffect(() => settings?.onManagedHostRemoved?.(({ endpoint, account: owner, deviceId }) => {
    if (!account || account.serverUrl !== endpoint || account.account !== owner) return
    // Ignore any directory request started before the removal was confirmed.
    ++directoryRequest.current
    fetchingHosts.current = undefined
    pool.invalidateDirectory()
    setHostsLoading(false)
    setHosts(previous => previous.filter(host => host.deviceId !== deviceId))
    disconnectHost(deviceId)
    activity.forgetHost(deviceId)
    drafts.forgetHost(deviceId)
    if (readChoice(hostKey(account)) === deviceId) rememberChoice(hostKey(account), '')
    setHostFilter(filter => filter === deviceId ? 'all' : filter)
  }), [settings, account, activity, drafts, disconnectHost, pool])

  if (direct && phase === 'login') return <StartupError message={loginError ?? '本机工作区未能启动。'} />
  if (phase === 'boot') {
    return (
      <div className="boot-screen" data-testid="boot-screen" role="status">
        <span className="spinner" aria-hidden="true" />
        <p>正在打开工作区…</p>
      </div>
    )
  }

  const addressDialog = desktopHome && ['#connect', '#add-computer', '#use-computer'].includes(desktopRoute)
  const hostConnection = switchingHostId && !active ? 'connecting' : connection
  // A paired computer with no connection or cached sessions adds nothing to
  // the scope. A legacy Relay can, however, leave a useful cached catalog.
  const multipleComputers = !!currentHost && (
    channels.some(entry => entry.host.deviceId !== currentHost.deviceId && entry.state === 'connected') ||
    Object.values(visibleCatalogs).some(snapshot => snapshot.host.deviceId !== currentHost.deviceId && snapshot.sessions.length > 0)
  )
  const reconnectHost = currentHost ? () => { if (!switching.current) void pool.open(currentHost, true).catch(() => {}) }
    : (direct || retryDirectory) && account ? () => { void loadHosts(account) } : undefined
  return (
    <>
    {channels.map(entry => entry.state === 'connected' && entry.client !== activeClient && entry.host.deviceId !== switchingHostId &&
      <BackgroundHost key={draftHostScope(entry.host)} host={entry.host} client={entry.client} activity={activity}
        sources={(preferences[entry.host.deviceId] ?? defaultHostPreferences).sources} onCatalog={updateBackgroundCatalog} />)}
    <Shell
      activity={activity}
      unreadSessions={unreadSessions}
      settingsSection={settingsSection}
      drafts={drafts}
      historyCache={historyCache}
      pickerOpen={phase === 'hosts' || addressDialog}
      showInstallNotice={!direct && phase === 'shell' && !isMock}
      key={currentHost ? draftHostScope(currentHost) : 'none'}
      client={activeClient}
      account={account}
      host={displayCurrent}
      serverHealth={serverHealth}
      hosts={hosts.map(displayHost)}
      connection={hostConnection}
      reconnectError={reconnectError}
      onReconnectHost={reconnectHost}
      theme={theme}
      isMock={isMock}
      visibleSources={(preferences[currentHost?.deviceId ?? ''] ?? defaultHostPreferences).sources}
      catalogs={visibleCatalogs}
      hostFilter={hostFilter}
      multipleComputers={multipleComputers}
      switchingHostId={active && channels.some(entry => entry.host.deviceId === switchingHostId && entry.client !== active.client)
        ? undefined : switchingHostId}
      switchError={switchError?.message}
      pendingSessionId={pendingSessionId}
      onRememberSession={rememberSession}
      hostShortcuts={channels.filter(entry => entry.state === 'connected').map(entry => displayHost(entry.host))}
      onQuickSwitch={host => {
        if (!host) {
          if (switching.current) cancelHostIntent()
          setHostFilter('all')
          return
        }
        const target = pool.snapshot().find(entry => sameHost(entry.host, host))
        if (target) void switchHost(target.host, { filter: host.deviceId })
      }}
      onOpenSessionOnHost={handleOpenSessionOnHost}
      onHandoffHarness={(target, session) => void switchHost(target, {
        sessionId: session.sessionId, filter: target.deviceId, harnessHandoff: session,
      })}
      onCatalogLoaded={handleCatalogLoaded}
      onConsumePendingSession={consumePendingSession}
      onDismissSwitchError={() => setSwitchError(undefined)}
      onOpenHostPicker={mode => {
        setPickerTarget(undefined)
        setPickerMode(mode)
        if (desktopHome) location.hash = addressDialog ? '' : 'connect'
        else if (!account) setPhase('login')
        else if (phase === 'hosts') setPhase('shell')
        else void loadHosts()
      }}
      onDisconnect={() => {
        if (desktopHome) location.hash = 'connect'
        else if (!account) setPhase('login')
        else if (currentHost) disconnectHost(currentHost.deviceId)
      }}
      onLogout={() => {
        void handleLogout()
      }}
    />
    {phase === 'hosts' && (
      <HostPicker
        key={pickerTarget?.revision}
        openSettingsFor={pickerTarget?.id}
        fromSidebar={pickerMode === 'sidebar'}
        account={account}
        channels={channels}
        onDisconnect={disconnectHost}
        serverHealth={serverHealth}
        currentHost={currentHost}
        connection={hostConnection}
        onReconnectHost={reconnectHost}
        isMock={isMock}
        sessionFilter={multipleComputers ? hostFilter : undefined}
        onDiscover={canDiscover && !waitingForFirstHost ? discover : undefined}
        onShowAll={() => {
          setHostFilter('all')
          setPhase('shell')
        }}
        preferences={preferences}
        onSave={savePreferences}
        catalogs={pairedCatalogs}
        onDismiss={() => {
          if (loginIntent.current) leaveLogin()
          else setPhase('shell')
        }}
        activeId={connection === 'connected' ? currentHost?.deviceId : undefined}
        hosts={hosts}
        loading={hostsLoading}
        localNotice={currentHost ? undefined : localNotice}
        retryConnection={retryDirectory && (!localNotice || !!hostsError)}
        directoryUnavailable={!!directoryProblem}
        onSignIn={directoryProblem?.login && account && !desktopHome ? () => {
          showLogin(account)
        } : undefined}
        directoryError={hostsError}
        switchError={switchError}
        connectingHostId={switchingHostId}
        onConnect={(host, keepPickerOpen) => {
          notificationTarget.current = undefined
          clearLaunchHash()
          if (currentHost) void switchHost(host, {
            filter: host.deviceId,
            listOnly: pickerMode === 'session-scope', keepPickerOpen,
          })
          else void handleConnect(host, keepPickerOpen)
        }}
        onRefresh={() => {
          serverHealth.retry()
          void loadHosts(retryDirectory || (direct && !currentHost) ? account : undefined)
        }}
      />
    )}
    {(phase === 'login' || addressDialog) && (
      <LoginScreen previousAccount={loginHint} suspended={settingsSection !== null}
        adding={desktopHome ? desktopRoute === '#add-computer' : loginIntent.current?.add}
        onChangeAddress={loginIntent.current?.fromSettings ? () => leaveLogin(true) : undefined}
        onDismiss={() => leaveLogin()} error={loginError} loading={loggingIn} isMock={isMock} theme={theme} onLogin={handleLogin} />
    )}
    </>
  )
}

export interface StartupErrorProps {
  message: string
}

/** Rendered by main.tsx when the transport factory cannot be created. */
export function StartupError({ message }: StartupErrorProps) {
  return (
    <div className="fatal-screen" data-testid="startup-error">
      <IconAlertCircle size={26} aria-hidden="true" />
      <h1>客户端未能启动</h1>
      <p role="alert">{message}</p>
      <button type="button" className="btn-primary" onClick={() => window.location.reload()}>
        重新加载
      </button>
    </div>
  )
}
