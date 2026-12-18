import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type {
  AccountInfo,
  ConnectionState,
  LoginInput,
  RemoteClient,
  RemoteHostInfo,
  SessionInfo,
} from '../lib/types.js'
import { hasHarnessAgent } from '../lib/harness-input.js'
import { errorMessage } from './errors'
import { SignInRequiredError } from '../lib/errors.js'
import { defaultHostPreferences, readHostPreferences, withNativeSource, type HostPreferences } from './host-preferences'
import { HostPicker } from './HostPicker'
import { connectionIssue, HostReconnect, HOST_RETRY_DELAYS, needsConnectionAction } from './host-reconnect'
import { IconAlertCircle } from './icons'
import { LoginScreen } from './LoginScreen'
import { rememberLoginAccount } from './login-history'
import { draftHostScope, PromptDrafts } from './prompt-draft'
import { watchNativeDrafts } from './native-navigation'
import { Shell } from './Shell'
import { SessionHistoryCache } from './session-history-cache.js'
import { SessionActivity } from './session-activity.js'
import { clearCatalogPreviews } from './catalog-preview'
import type { CatalogSnapshot, HostFilter } from './session-groups.js'
import { useTheme } from './theme'
import { useServerHealth } from './useServerHealth'
import { useMobileViewport } from './useMobileViewport'
import { clearLaunchHash, conversationTarget, discardLocalNotifications, launchTarget, readResume, saveResume, standalone, type ConversationTarget } from './pwa'

type Phase = 'boot' | 'login' | 'hosts' | 'shell'

export interface AppProps {
  client: RemoteClient
  isMock: boolean
}

interface SwitchOptions {
  filter?: HostFilter
  sessionId?: string
  harnessHandoff?: SessionInfo
  forceReconnect?: boolean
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
 * host-switch rollback state and a pending session to open after switching.
 */
export function App({ client, isMock }: AppProps) {
  useMobileViewport()
  const theme = useTheme()
  const desktopHome = 'desktopClient' in window
  const settings = window.desktopSettings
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
  const activity = useMemo(() => new SessionActivity(account, isMock), [account?.serverUrl, account?.account, isMock])
  const unreadSessions = useSyncExternalStore(activity.subscribe, activity.snapshot)
  useEffect(() => { settings?.reportUnreadCount?.(unreadSessions.size) }, [settings, unreadSessions.size])
  const [loginHint, setLoginHint] = useState<AccountInfo>()
  const knownAccount = account ?? loginHint
  useEffect(() => {
    // Include sessions restored from versions that predate the login picker.
    if (!isMock && knownAccount) rememberLoginAccount(knownAccount)
  }, [knownAccount, isMock])
  const drafts = useMemo(() => new PromptDrafts(), [knownAccount?.serverUrl, knownAccount?.account])
  useEffect(() => settings?.reportPendingDrafts && drafts.watchPending(settings.reportPendingDrafts), [settings, drafts])
  useLayoutEffect(() => {
    if (!settings) return watchNativeDrafts(drafts, isMock)
  }, [settings, drafts, isMock])
  const historyCache = useMemo(() => account ? new SessionHistoryCache(account, isMock) : undefined,
    [account?.serverUrl, account?.account, isMock])
  const [connection, setConnection] = useState<ConnectionState>(() => client.getState())
  const serverHealth = useServerHealth(account?.serverUrl, isMock, connection)
  const [hosts, setHosts] = useState<RemoteHostInfo[]>([])
  const [hostsLoading, setHostsLoading] = useState(false)
  const [hostsError, setHostsError] = useState<string | undefined>(undefined)
  const [connectingHostId, setConnectingHostId] = useState<string | undefined>(undefined)
  const [currentHost, setCurrentHost] = useState<RemoteHostInfo | undefined>(undefined)
  const [catalogs, setCatalogs] = useState<Record<string, CatalogSnapshot>>({})
  const [pickerMode, setPickerMode] = useState<'session-scope'>()
  const [hostFilter, setHostFilter] = useState<HostFilter>('all')
  const [switchingHostId, setSwitchingHostId] = useState<string | undefined>(undefined)
  const [switchError, setSwitchError] = useState<string | undefined>(undefined)
  const [reconnectError, setReconnectError] = useState<string | null>(null)
  const [retryDirectory, setRetryDirectory] = useState(false)
  const directoryRequest = useRef(0)
  const fetchingHosts = useRef<Promise<RemoteHostInfo[]> | undefined>(undefined)
  const hostOperation = useRef(0)
  const switching = useRef(false)
  const [pendingSessionId, setPendingSessionId] = useState<string | undefined>(undefined)
  const consumePendingSession = useCallback(() => setPendingSessionId(undefined), [])
  const [loginError, setLoginError] = useState<string | undefined>(undefined)
  const [loggingIn, setLoggingIn] = useState(false)
  const notificationTarget = useRef(launchTarget(location.hash))

  const preferenceKey = JSON.stringify(['remote.hostPreferences.v1', account?.serverUrl, account?.account])
  const [preferenceRevision, refreshPreferences] = useState(0)
  const preferences = useMemo(() => readHostPreferences(preferenceKey), [preferenceKey, preferenceRevision])
  function savePreferences(id: string, value: HostPreferences) {
    localStorage.setItem(preferenceKey, JSON.stringify({...readHostPreferences(preferenceKey), [id]:withNativeSource(value)}))
    refreshPreferences(n => n + 1)
  }
  const displayHost = useCallback((host: RemoteHostInfo) => {
    const alias = preferences[host.deviceId]?.alias
    return alias ? {...host, name:alias} : host
  }, [preferences])
  const displayCurrent = useMemo(() => currentHost && displayHost(currentHost), [currentHost, displayHost])
  const visibleCatalogs = useMemo(() => Object.fromEntries(Object.entries(catalogs).map(([id, snapshot]) => {
    const sources = (preferences[id] ?? defaultHostPreferences).sources
    const original = hosts.find(host => host.deviceId === id) ?? snapshot.host
    const sameHost = original.identityKey === snapshot.host.identityKey && original.membershipId === snapshot.host.membershipId
    return [id, {...snapshot, host:displayHost(original), sessions:sameHost ? snapshot.sessions.filter(item => sources.includes(item.backend ?? 'harness')) : []}]
  })), [catalogs, preferences, displayHost, hosts])

  const readHostDirectory = useCallback(() => {
    if (fetchingHosts.current) return fetchingHosts.current
    const request = client.listHosts().finally(() => {
      if (fetchingHosts.current === request) fetchingHosts.current = undefined
    })
    fetchingHosts.current = request
    return request
  }, [client])

  const recovery = useMemo(() => new HostReconnect({listHosts: readHostDirectory, connect: host => client.connect(host)}, {
    attempting(target) {
      setConnectingHostId(target.deviceId)
      setConnection('connecting')
    },
    hosts: setHosts,
    connected(target) {
      const owner = client.getAccount()
      if (owner) rememberChoice(hostKey(owner), target.deviceId)
      setCurrentHost(target)
      setConnectingHostId(undefined)
      setReconnectError(null)
      setConnection('connected')
    },
    failed(error, stage) {
      setConnectingHostId(undefined)
      setConnection('error')
      setReconnectError(connectionIssue(error, stage))
    },
  }), [client, readHostDirectory])

  const cancelHostIntent = useCallback(() => {
    ++hostOperation.current
    ++directoryRequest.current
    fetchingHosts.current = undefined
    switching.current = false
    recovery.clear()
    setConnectingHostId(undefined)
    setSwitchingHostId(undefined)
    setHostsLoading(false)
    setRetryDirectory(false)
    setReconnectError(null)
  }, [recovery])

  const showLogin = useCallback((hint?: AccountInfo, message?: string) => {
    cancelHostIntent()
    setLoginHint(hint)
    setAccount(undefined)
    setCurrentHost(undefined)
    setHosts([])
    setCatalogs({})
    setHostFilter('all')
    setSwitchError(undefined)
    setPendingSessionId(undefined)
    setHostsError(undefined)
    setLoginError(message)
    setPhase('login')
  }, [cancelHostIntent])

  useEffect(() => {
    const unsubscribe = client.onState((state, error) => {
      setConnection(state)
      if (error instanceof SignInRequiredError) {
        showLogin(error.previousAccount, error.message)
        return
      }
      if (state === 'disconnected' || state === 'error') recovery.schedule(error)
    })
    const online = () => {
      if (client.getState() !== 'connected') recovery.schedule()
    }
    window.addEventListener('online', online)
    return () => {
      directoryRequest.current++
      hostOperation.current++
      recovery.clear()
      unsubscribe()
      window.removeEventListener('online', online)
    }
  }, [client, recovery, showLogin])

  const loadHosts = useCallback(async (resume?: AccountInfo, background = false, restoreView = false): Promise<void> => {
    const request = ++directoryRequest.current
    const device = client.getDeviceId?.()
    const requested = notificationTarget.current
    const notification = resume?.serverUrl === location.origin && requested?.deviceId === device ? requested : undefined
    if (resume && requested && !notification) {
      notificationTarget.current = undefined
      clearLaunchHash()
    }
    const saved = resume && device && standalone() ? readResume(resume, device) : undefined
    const lastHost = resume ? readChoice(hostKey(resume)) : null
    const preview = restoreView && saved && saved.host.deviceId === (notification?.hostId ?? lastHost) ? saved : undefined
    if (preview) {
      setCurrentHost(preview.host)
      setPendingSessionId(notification?.sessionId ?? preview.sessionId)
      setPhase('shell')
    }
    if (resume) setConnection('connecting')
    else if (!background) setPhase('hosts')
    if (resume || !background) setHostsLoading(true)
    if (!background) setHostsError(undefined)
    try {
      const list = await readHostDirectory()
      if (request !== directoryRequest.current) return
      setHosts(list)
      setHostsError(undefined)
      if (resume) {
        setReconnectError(null)
        let id = notification?.hostId ?? lastHost
        let waitingForLocalHost = false
        if (id === null) {
          const local = window.desktopShell
          if ('desktopLocalLogin' in window && local) {
            id = (await local.getHostStatus()).hostDeviceId || null
            waitingForLocalHost = !id
          }
        }
        if (request !== directoryRequest.current) return
        const target = list.find(host => host.deviceId === id)
        if (target) {
          setRetryDirectory(false)
          setCurrentHost(target)
          if (saved?.host.deviceId === target.deviceId && (saved.host.identityKey !== target.identityKey || saved.host.membershipId !== target.membershipId)) {
            if (device) saveResume(resume, device)
            notificationTarget.current = undefined
            clearLaunchHash()
            setPendingSessionId(undefined)
            setSwitchError('这台主机的设备身份已更换，请重新选择会话。')
          } else if (notification) {
            notificationTarget.current = undefined
            clearLaunchHash()
            setPendingSessionId(notification.sessionId)
          }
          setPhase('shell')
          recovery.watch(target)
          await recovery.retry(target)
          return
        }
        if (id || waitingForLocalHost) {
          if (saved && saved.host.deviceId === id) {
            if (device) saveResume(resume, device)
            setCurrentHost(undefined)
            setPendingSessionId(undefined)
          }
          const reason = waitingForLocalHost ? '正在等待本机主机出现在服务器列表中。'
            : notification ? '此通知对应的主机暂未出现在服务器列表中。' : '上次连接的主机暂未出现在服务器列表中。可以重试或选择其他主机。'
          setHostsError(reason)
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
      const message = connectionIssue(error, 'directory')
      setHostsError(message)
      if (resume) {
        setReconnectError(message)
        setRetryDirectory(!needsConnectionAction(error))
        setConnection('error')
      }
      if (!background && !preview) setPhase('hosts')
    } finally {
      if (request === directoryRequest.current) setHostsLoading(false)
    }
  }, [client, readHostDirectory, recovery])

  const waitingForFirstHost = phase === 'hosts' && Boolean(account) && !currentHost && settingsSection === null
    && !hostsLoading && !hostsError && !retryDirectory && !hosts.some(host => host.online)
  useEffect(() => {
    if (!waitingForFirstHost) return
    function discover() {
      if (document.visibilityState === 'visible' && !fetchingHosts.current) void loadHosts(undefined, true)
    }
    const timer = window.setInterval(discover, 5000)
    document.addEventListener('visibilitychange', discover)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', discover)
    }
  }, [waitingForFirstHost, loadHosts])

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
        if (!restored && readChoice('remote.skipLocalLogin') !== 'yes') restored = await client.loginLocal?.()
        if (cancelled) return
        if (restored === undefined) {
          setPhase('login')
          return
        }
        setAccount(restored)
        setLoginError(undefined)
        await loadHosts(restored, false, true)
      } catch (error) {
        if (cancelled) return
        setLoginError(errorMessage(error, '恢复登录状态失败，请重新登录'))
        setPhase('login')
      }
    })()
    return () => {
      cancelled = true
    }
  }, [client, desktopHome, loadHosts])

  const handleLogin = useCallback(
    async (input: LoginInput): Promise<void> => {
      setLoggingIn(true)
      setLoginError(undefined)
      try {
        const nextAccount = await client.login(input)
        setAccount(nextAccount)
        setLoginHint(undefined)
        rememberChoice('remote.skipLocalLogin', '')
        await loadHosts(nextAccount)
      } catch (error) {
        setLoginError(errorMessage(error))
      } finally {
        setLoggingIn(false)
      }
    },
    [client, loadHosts],
  )

  const handleConnect = useCallback(
    async (host: RemoteHostInfo, keepPickerOpen = false): Promise<void> => {
      if (switching.current) return
      ++directoryRequest.current
      setHostsLoading(false)
      setRetryDirectory(false)
      setHostsError(undefined)
      setReconnectError(null)
      setCurrentHost(host)
      setHostFilter('all')
      setSwitchError(undefined)
      setPendingSessionId(undefined)
      if (!keepPickerOpen) setPhase('shell')
      recovery.watch(host)
      await recovery.retry(host)
    },
    [recovery],
  )

  /** Switch connections without losing cached catalogs when the new host is unavailable. */
  const switchHost = useCallback(
    async (target: RemoteHostInfo, options?: SwitchOptions): Promise<void> => {
      if (switching.current) return
      if (!options?.forceReconnect && target.deviceId === currentHost?.deviceId) {
        if (options?.filter !== undefined) setHostFilter(options.filter)
        if (options?.sessionId !== undefined) setPendingSessionId(options.sessionId)
        if (!options?.keepPickerOpen) setPhase('shell')
        if (client.getState() !== 'connected') await recovery.retry()
        return
      }
      if (!target.online) {
        setSwitchError(`主机「${target.name}」当前离线，无法切换`)
        return
      }
      const previousHost = currentHost
      const previousFilter = hostFilter
      const source = options?.harnessHandoff
      const moveDraft = source && previousHost && drafts.prepareHandoff(previousHost, target, source.sessionId)
      const operation = ++hostOperation.current
      ++directoryRequest.current
      switching.current = true
      recovery.clear()
      setConnectingHostId(undefined)
      setHostsLoading(false)
      setReconnectError(null)
      setSwitchingHostId(target.deviceId)
      setSwitchError(undefined)

      try {
        await client.disconnect()
        if (hostOperation.current !== operation) return
        await client.connect(target)
        if (hostOperation.current !== operation) return
        if (source) {
          // Check over the newly authenticated connection. Cached catalogs can
          // contain the same history even when a different process owns it.
          const backends = await client.agentBackends()
          if (hostOperation.current !== operation) return
          if (!backends.some(row => row.backend === 'harness' && row.available)) {
            throw new Error('该主机未启用 DSH。请选择原 DSH 桌面端配对的主机，草稿已保留。')
          }
          const { sessions } = await client.listBackendCatalog('harness')
          if (hostOperation.current !== operation) return
          if (!moveDraft || client.getState() !== 'connected' || !hasHarnessAgent(source, sessions)) {
            throw new Error('该主机未持有这条 DSH 会话，草稿仍在原主机。')
          }
          moveDraft()
          setHosts(list => [...list.filter(item => item.deviceId !== target.deviceId), target])
        }
        recovery.watch(target)
        if (account) rememberChoice(hostKey(account), target.deviceId)
        if (!options?.keepPickerOpen) setPhase('shell')
        setCurrentHost(target)
        setHostFilter(options?.filter ?? 'all')
        setPendingSessionId(options?.sessionId)
      } catch (error) {
        if (hostOperation.current !== operation) return
        const message = connectionIssue(error, 'host')
        let rolledBack = false
        if (previousHost !== undefined) {
          try {
            await client.disconnect()
            if (hostOperation.current !== operation) return
            await client.connect(previousHost)
            if (hostOperation.current !== operation) return
            recovery.watch(previousHost)
            setCurrentHost(previousHost)
            rolledBack = true
          } catch {
            rolledBack = false
          }
        }
        if (hostOperation.current !== operation) return
        setHostFilter(previousFilter)
        if (rolledBack) {
          setSwitchError(message)
        } else {
          if (previousHost) {
            recovery.watch(previousHost)
            recovery.schedule()
          }
          setReconnectError('切换主机失败，原主机也已断开。可以重试连接原主机。')
          setConnection('error')
          if (!options?.keepPickerOpen) setPhase('shell')
        }
      } finally {
        if (hostOperation.current === operation) {
          switching.current = false
          setSwitchingHostId(undefined)
        }
      }
    },
    [account, client, currentHost, drafts, hostFilter, recovery],
  )

  const handleOpenSessionOnHost = useCallback(
    (host: RemoteHostInfo, sessionId: string): void => {
      void switchHost(host, { sessionId, filter: host.deviceId })
    },
    [switchHost],
  )

  // A notification can cold-start the PWA, or focus a different, already open
  // conversation. Resolve only against this signed-in device's host directory.
  useEffect(() => {
    if (desktopHome || isMock) return
    const accept = (target: ConversationTarget) => {
      const owner = client.getAccount()
      if (!owner) { notificationTarget.current = target; return true }
      if (owner.serverUrl !== location.origin || target.deviceId !== client.getDeviceId?.()) return false
      // The transport may already be on the new host while DSH is still
      // validating its catalog and the UI still shows the original host.
      const interrupted = switching.current
      if (interrupted) cancelHostIntent()
      const host = hosts.find(item => item.deviceId === target.hostId)
      if (host?.online) {
        notificationTarget.current = undefined
        clearLaunchHash()
        void switchHost(host, { sessionId: target.sessionId, filter: host.deviceId, forceReconnect: interrupted })
      } else {
        if (interrupted) void client.disconnect().catch(() => {})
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
  }, [client, desktopHome, isMock, hosts, switchHost, loadHosts, cancelHostIntent])

  const handleCatalogLoaded = useCallback((snapshot: CatalogSnapshot): void => {
    setCatalogs(previous => ({ ...previous, [snapshot.host.deviceId]: snapshot }))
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
    try {
      await client.disconnect()
    } catch {
      // already disconnected — the picker still works
    }
    setPhase('hosts')
    await loadHosts()
  }, [account, cancelHostIntent, client, loadHosts])

  const handleLogout = useCallback(async (): Promise<void> => {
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
    try {
      await client.disconnect()
    } catch { /* already disconnected */ }
    try {
      await client.logout()
    } catch {
      // logging out locally is still the right outcome
    }
    showLogin()
  }, [account, activity, cancelHostIntent, client, desktopHome, historyCache, isMock, showLogin])

  useEffect(() => settings?.onReadHostDirectory?.(async () => {
    const owner = client.getAccount()
    if (!owner) return null
    const list = await (client.listHostSummaries?.() ?? readHostDirectory())
    const latest = client.getAccount()
    if (latest?.account !== owner.account || latest?.serverUrl !== owner.serverUrl) throw new Error('服务器账号已变化，请刷新主机列表。')
    return {
      endpoint: owner.serverUrl, account: owner.account,
      activeHostId: client.getState() === 'connected' ? currentHost?.deviceId : undefined,
      hosts: list.map(({ deviceId, name, platform, online, lastSeenAt, harnessVersion, clientVersion }) =>
        ({ deviceId, name, platform, online, lastSeenAt, harnessVersion, clientVersion })),
    }
  }), [settings, client, readHostDirectory, currentHost?.deviceId])

  useEffect(() => settings?.onManagedHostRemoved?.(({ endpoint, account: owner, deviceId }) => {
    if (!account || account.serverUrl !== endpoint || account.account !== owner) return
    // Ignore any directory request started before the removal was confirmed.
    ++directoryRequest.current
    fetchingHosts.current = undefined
    setHostsLoading(false)
    setHosts(previous => previous.filter(host => host.deviceId !== deviceId))
    setCatalogs(previous => {
      const next = { ...previous }
      delete next[deviceId]
      return next
    })
    activity.forgetHost(deviceId)
    drafts.forgetHost(deviceId)
    if (readChoice(hostKey(account)) === deviceId) rememberChoice(hostKey(account), '')
    setHostFilter(filter => filter === deviceId ? 'all' : filter)
    if (currentHost?.deviceId === deviceId) void backToHosts()
  }), [settings, account, currentHost?.deviceId, activity, drafts, backToHosts])

  if (phase === 'boot') {
    return (
      <div className="boot-screen" data-testid="boot-screen" role="status">
        <span className="spinner" aria-hidden="true" />
        <p>正在打开工作区…</p>
      </div>
    )
  }

  if (desktopHome && desktopRoute === '#setup') {
    return (
      <LoginScreen
        loading={loggingIn}
        error={loginError}
        isMock={isMock}
        theme={theme}
        onLogin={input => {
          void handleLogin(input)
        }}
      />
    )
  }

  const hostConnection = switchingHostId ? 'connecting' : connection
  const reconnectHost = currentHost ? () => { if (!switching.current) void recovery.retry() }
    : retryDirectory && account ? () => { void loadHosts(account) } : undefined
  return (
    <>
    <Shell
      activity={activity}
      unreadSessions={unreadSessions}
      settingsSection={settingsSection}
      drafts={drafts}
      historyCache={historyCache}
      pickerOpen={phase === 'hosts' || (desktopHome && desktopRoute === '#connect')}
      showInstallNotice={phase === 'shell' && !isMock}
      key={currentHost ? draftHostScope(currentHost) : 'none'}
      client={client}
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
      switchingHostId={switchingHostId}
      switchError={switchError}
      pendingSessionId={pendingSessionId}
      onOpenSessionOnHost={handleOpenSessionOnHost}
      onHandoffHarness={(target, session) => void switchHost(target, {
        sessionId: session.sessionId, filter: target.deviceId, harnessHandoff: session,
      })}
      onCatalogLoaded={handleCatalogLoaded}
      onConsumePendingSession={consumePendingSession}
      onDismissSwitchError={() => setSwitchError(undefined)}
      onOpenHostPicker={mode => {
        setPickerMode(mode)
        if (desktopHome) location.hash = desktopRoute === '#connect' ? '' : 'connect'
        else if (!account) setPhase('login')
        else if (phase === 'hosts') setPhase('shell')
        else void loadHosts()
      }}
      onDisconnect={() => {
        if (desktopHome) location.hash = 'connect'
        else if (!account) setPhase('login')
        else void backToHosts()
      }}
      onLogout={() => {
        void handleLogout()
      }}
    />
    {phase === 'hosts' && (
      <HostPicker
        client={client}
        serverHealth={serverHealth}
        capabilities={hostConnection === 'connected' ? client.hostRuntimeCapabilities?.() : undefined}
        currentHost={displayCurrent}
        connection={hostConnection}
        onReconnectHost={reconnectHost}
        isMock={isMock}
        sessionFilter={pickerMode === 'session-scope' && currentHost ? hostFilter : undefined}
        onShowAll={() => {
          setHostFilter('all')
          setPhase('shell')
        }}
        preferences={preferences}
        onSave={savePreferences}
        catalogs={catalogs}
        onDismiss={() => setPhase('shell')}
        activeId={connection === 'connected' ? currentHost?.deviceId : undefined}
        hosts={hosts}
        loading={hostsLoading}
        retryConnection={retryDirectory}
        onSignIn={hostsError && account && !desktopHome ? () => {
          showLogin(account)
          void client.disconnect().catch(() => {})
        } : undefined}
        error={hostsError ?? switchError ?? (hostConnection === 'error' || hostConnection === 'disconnected' ? reconnectError ?? undefined : undefined)}
        connectingHostId={connectingHostId ?? switchingHostId}
        onConnect={(host, keepPickerOpen) => {
          notificationTarget.current = undefined
          clearLaunchHash()
          if (currentHost) void switchHost(host, {
            filter: host.deviceId !== currentHost.deviceId || pickerMode === 'session-scope' ? host.deviceId : undefined,
            keepPickerOpen,
          })
          else void handleConnect(host, keepPickerOpen)
        }}
        onRefresh={() => {
          serverHealth.retry()
          void loadHosts(retryDirectory ? account : undefined)
        }}
      />
    )}
    {(phase === 'login' || (desktopHome && desktopRoute === '#connect')) && (
      <LoginScreen previousAccount={loginHint} suspended={settingsSection !== null} onDismiss={() => { if (desktopHome) location.hash = ''; setPhase('shell') }} error={loginError} loading={loggingIn} isMock={isMock} theme={theme} onLogin={handleLogin} />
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
