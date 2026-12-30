import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { CodexPromptLimitError } from '../lib/codex-usage-limit.js'
import { HarnessWaitCancelled } from '../lib/harness-input.js'
import type {
  AccountInfo,
  AgentBackend,
  AgentBackendStatus,
  ChatMessage,
  CodexWriteControl,
  CodexWriteControlResult,
  ConnectionState,
  CreateSessionOptions,
  ModelSelection,
  RemoteClient,
  RemoteHostInfo,
  RemoteUsage,
  SessionInfo,
  WorkspaceInfo,
} from '../lib/types.js'
import { backendLabel, backendOf, claudeModeHint, isHarnessBackend } from './backend.js'
import { canContinueClaude, claudeMode, sameClaudeDesktopSession } from '../lib/host-runtime-capabilities.js'
import { sessionBackendFromId } from '../lib/agent-backends.js'
import { mergeHarnessUsage } from '../lib/usage.js'
import { withSessionModel } from '../lib/session-models.js'
import { isBackgroundBrowserTab } from '../lib/page-visibility.js'
import { isSessionUnavailable, sessionWriteConflict } from '../lib/errors.js'
import { ChatView } from './ChatView'
import { instanceTitle } from './instance'
import { saveResume, standalone } from './pwa'
import { readCatalogPreview, saveCatalogPreview } from './catalog-preview'
import { useHistoryPrefetch } from './useHistoryPrefetch'
import type { LiveSessionStatus, ProjectActions } from './SessionList'
import { sessionActivityKey, type ReadPosition, type SessionActivity } from './session-activity.js'
import { echoesPrompt, observeOutgoing, outgoingTurn, reconcileOutgoingSnapshot, trimOutgoing, withOutgoingUser, type OutgoingTurn } from './outgoing-turn'
import { DesktopMenuBar } from './DesktopMenuBar'
import { DesktopUpdateButton } from './DesktopUpdateButton'
import { useSharedDshWindow } from './SharedDshWindow'
import { ClaudeDesktopSetup } from './ClaudeDesktopSetup'
import { NativeContinuation } from './NativeContinuation'
import { releaseClaudeInput, type ClaudeReleaseResult } from './claude-continuation.js'
import { HostMenuButton } from './HostMenuButton'
import { HostQuotaButton } from './HostQuotaButton'
import { CreateSessionDialog } from './CreateSessionDialog'
import type { ComposerProps } from './Composer'
import { errorMessage } from './errors'
import { buildSessionMarkdown, downloadMarkdown } from './export-logs.js'
import { IconAlertCircle, IconX } from './icons'
import { SessionsScreen } from './SessionsScreen'
import { buildSessionGroups, matchesClaudeDesktop, reconcileSessionActivity, replaceCatalogSource, sessionWorkspace, type CatalogSnapshot, type HostFilter, type LiveCatalogChanges, type SessionGroup, type SourceNotices } from './session-groups.js'
import { useProjectPins } from './project-pins'
import { Sidebar } from './Sidebar'
import { ArchivedSessionsDialog } from './ArchivedSessionsDialog'
import { applyArchiveChange, ArchiveNotice, type ArchiveChange } from './ArchiveNotice'
import { HarnessHandoffDialog } from './HarnessHandoffDialog'
import { SessionSearch } from './SessionSearch'
import { AccountMenu, ThemeToggle } from './WorkspaceTools'
import { PwaInstallAction } from './PwaInstallAction'
import { ServerConnectionStatus } from './ServerConnectionStatus'
import type { ServerHealth } from './useServerHealth'
import { Topbar } from './Topbar'
import { useMediaQuery } from './useMediaQuery.js'
import { IconMessageSquare, IconMonitor } from './icons'
import { ComputerStart } from './ComputerStart'
import type { ThemeController } from './theme.js'

import { draftHostScope, type PromptDrafts } from './prompt-draft'
import { historyPreview, type SessionHistoryCache } from './session-history-cache.js'

export interface ShellProps {
  settingsSection: string | null
  activity: SessionActivity
  unreadSessions: ReadonlySet<string>
  drafts: PromptDrafts
  historyCache: SessionHistoryCache | undefined
  pickerOpen: boolean
  showInstallNotice: boolean
  client: RemoteClient
  account: AccountInfo | undefined
  host: RemoteHostInfo | undefined
  hosts: RemoteHostInfo[]
  connection: ConnectionState
  serverHealth: ServerHealth
  onReconnectHost: (() => void) | undefined
  reconnectError: string | null
  theme: ThemeController
  isMock: boolean
  visibleSources: import('../lib/types.js').AgentBackend[]
  catalogs: Record<string, CatalogSnapshot>
  hostFilter: HostFilter
  multipleComputers: boolean
  switchingHostId: string | undefined
  switchError: string | undefined
  pendingSessionId: string | undefined
  onRememberSession: (scope: string, id?: string) => void
  hostShortcuts: RemoteHostInfo[]
  onQuickSwitch: (host?: RemoteHostInfo) => void
  onOpenSessionOnHost: (host: RemoteHostInfo, sessionId: string) => void
  onHandoffHarness: (host: RemoteHostInfo, session: SessionInfo) => void
  onCatalogLoaded: (snapshot: CatalogSnapshot) => void
  onConsumePendingSession: () => void
  onDismissSwitchError: () => void
  onOpenHostPicker: (mode?: 'session-scope' | 'sidebar') => void
  onDisconnect: () => void
  onLogout: () => void
}

type MobileScreen = 'sessions' | 'chat'

function upsertMessage(list: ChatMessage[], message: ChatMessage): ChatMessage[] {
  const index = list.findIndex(item => item.id === message.id)
  if (index < 0) return [...list, message]
  const next = [...list]
  next[index] = { ...message }
  return next
}

/**
 * Append a streaming delta to an assistant message. `kind === 'reasoning'`
 * fills the thinking block, otherwise the visible answer text. The id is
 * resolved by the caller so this updater stays pure (StrictMode-safe).
 */
function applyAssistantDelta(
  list: ChatMessage[],
  id: string,
  kind: 'text' | 'reasoning',
  delta: string,
): ChatMessage[] {
  const index = list.findIndex(message => message.id === id)
  if (index < 0) {
    return [
      ...list,
      {
        id,
        role: 'assistant',
        text: kind === 'text' ? delta : '',
        ...(kind === 'reasoning' ? { reasoning: delta } : {}),
        createdAt: Date.now(),
      },
    ]
  }
  const target = list[index]
  const next = [...list]
  next[index] =
    kind === 'reasoning'
      ? { ...target, reasoning: (target.reasoning ?? '') + delta }
      : { ...target, text: target.text + delta }
  return next
}

export function Shell({
  activity,
  unreadSessions,
  settingsSection,
  drafts,
  historyCache,
  pickerOpen,
  showInstallNotice,
  client,
  account,
  host,
  hosts,
  connection,
  serverHealth,
  onReconnectHost,
  reconnectError,
  theme,
  isMock,
  catalogs,
  visibleSources,
  hostFilter,
  multipleComputers,
  switchingHostId,
  switchError,
  pendingSessionId,
  onRememberSession,
  hostShortcuts,
  onQuickSwitch,
  onOpenSessionOnHost,
  onHandoffHarness,
  onCatalogLoaded,
  onConsumePendingSession,
  onDismissSwitchError,
  onOpenHostPicker,
  onDisconnect,
  onLogout,
}: ShellProps) {
  const isMobile = useMediaQuery('(max-width: 719px)')

  const [preview] = useState(() => host && historyCache ? readCatalogPreview(historyCache, host) : undefined)
  const [initial] = useState(() => {
    const known = host && catalogs[host.deviceId]
    return known && draftHostScope(known.host) === draftHostScope(host) ? known : preview
  })
  const [allWorkspaces, setWorkspaces] = useState<WorkspaceInfo[]>(initial?.workspaces ?? [])
  const [allSessions, setSessions] = useState<SessionInfo[]>(initial?.sessions ?? [])
  const [archiveChange, setArchiveChange] = useState<ArchiveChange>()
  const dismissArchiveNotice = useCallback((change: ArchiveChange) =>
    setArchiveChange(current => current === change ? undefined : current), [])
  const pendingArchive = archiveChange?.status === 'pending' ? archiveChange : undefined
  const [loadedSources, setLoadedSources] = useState<AgentBackend[]>([])
  const [claudeCatalog, setClaudeCatalog] = useState<SessionInfo[]>()
  const workspaces = useMemo(() => allWorkspaces.filter(item => visibleSources.includes(item.backend ?? 'harness')), [allWorkspaces, visibleSources])
  const sessions = useMemo(() => allSessions.filter(item => visibleSources.includes(item.backend ?? 'harness')), [allSessions, visibleSources])
  // Only project unconfirmed changes into the three directory views. The open
  // conversation, remembered host catalogs and disk preview stay committed.
  const directorySessions = useMemo(() => pendingArchive && visibleSources.includes(backendOf(pendingArchive.session))
    ? applyArchiveChange(sessions, pendingArchive) : sessions, [sessions, pendingArchive, visibleSources])
  const [catalogSync, setCatalogSync] = useState('同步中')
  const catalogLoading = connection === 'connected' && loadedSources.length === 0 && catalogSync === '同步中'
  const [failedSources, setFailedSources] = useState<AgentBackend[]>([])
  const [selectedId, setSelectedId] = useState<string | undefined>(undefined)
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const latestMessages = useRef(messages)
  latestMessages.current = messages
  const [awaitingSync, setAwaitingSync] = useState<false | 'pending' | 'active'>(false)
  const [historyLoading, setHistoryLoading] = useState(false)
  const [historySync, setHistorySync] = useState<'current' | 'updating' | 'retrying'>('current')
  // A fast background check used to repaint the title twice every 2.5 s,
  // even for an unchanged conversation. Keep read tracking on the real phase
  // and delay only the refresh indicator. Initial reads and errors stay immediate.
  const [syncIndicator, setSyncIndicator] = useState(historySync)
  useEffect(() => {
    if (historySync !== 'updating' || syncIndicator !== 'current') {
      setSyncIndicator(historySync)
      return
    }
    const timer = window.setTimeout(() => setSyncIndicator('updating'), 350)
    return () => window.clearTimeout(timer)
  }, [historySync, syncIndicator])
  const [subscribedInputSession, setSubscribedInputSession] = useState<string>()
  const [historyError, setHistoryError] = useState<string>()
  const [cachedPreview, setCachedPreview] = useState(false)
  const loadedHistory = useRef<string | undefined>(undefined)
  const [historyPosition, setHistoryPosition] = useState<ReadPosition>({})
  const transcriptVersion = useRef(0)
  const openingHistoryVersion = useRef(0)
  const openingBaseline = useRef<Set<ChatMessage> | undefined>(undefined)
  const deviceId = host?.deviceId
  // Re-pairing can reuse both the device ID and the native thread IDs.
  const hostScope = host && draftHostScope(host)
  useEffect(() => {
    if (!deviceId || !hostScope) return
    activity.bindHost(deviceId, hostScope)
    drafts.bindHost(deviceId, hostScope)
  }, [activity, drafts, deviceId, hostScope])
  useLayoutEffect(() => {
    if (hostScope && !pendingSessionId) onRememberSession(hostScope, selectedId)
  }, [hostScope, pendingSessionId, selectedId, onRememberSession])
  const liveSessions = useMemo(() => sessions.filter(row => loadedSources.includes(backendOf(row))), [sessions, loadedSources])
  useHistoryPrefetch(client, historyCache, hostScope, liveSessions, selectedId,
    connection === 'connected' && !switchingHostId && loadedSources.length > 0)
  const [outgoing, setOutgoing] = useState<OutgoingTurn>()
  const [observedState, setObservedState] = useState<ComposerProps['observedState']>()
  const [sendError, setSendError] = useState<string | undefined>(undefined)
  const [writeConflict, setWriteConflict] = useState<ReturnType<typeof sessionWriteConflict>>()
  const [writeControl, setWriteControl] = useState<CodexWriteControl & { status?: CodexWriteControlResult['status'] }>()
  const [shellError, setShellError] = useState<string | undefined>(undefined)
  const [creatingSession, setCreatingSession] = useState(false)
  const [models, setModels] = useState<ComposerProps['models']>()
  const [modelsLoading, setModelsLoading] = useState(false)
  const [modelsError, setModelsError] = useState<string | undefined>(undefined)
  const [permission, setPermission] = useState('')
  const receivedPermission = useRef(false)
  const [modelReload, setModelReload] = useState(0)
  const [usage, setUsage] = useState<RemoteUsage | undefined>(undefined)
  const [query, setQuery] = useState('')
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchFolds, setSearchFolds] = useState<Record<string, boolean>>({})
  const [expandedProjects, setExpandedProjects] = useState<Record<string, boolean>>({})
  // Retain the loaded range when a mobile chat replaces the list or a
  // collapsed sidebar releases its rows, so scroll restoration can find them.
  const directoryScope = JSON.stringify([hostFilter, query.trim()])
  const [directory, setDirectory] = useState<{ scope: string; pages: Record<string, number> }>({ scope: '', pages: {} })
  const loadMore = useCallback((key: string) => {
    setDirectory(current => {
      const pages = current.scope === directoryScope ? current.pages : {}
      return { scope: directoryScope, pages: { ...pages, [key]: (pages[key] ?? 1) + 1 } }
    })
  }, [directoryScope])
  const listPosition = useRef({ scope: '', top: 0 })
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({})
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => !host && !!window.desktopSettings)
  const searchInput = useRef<HTMLInputElement>(null)
  const [mobileScreen, setMobileScreen] = useState<MobileScreen>('sessions')
  useEffect(() => {
    const device = client.getDeviceId?.()
    if (!account || !host || !device || !selectedId || !standalone() || !historyCache?.isCurrent()) return
    saveResume(account, device, host, isMobile && mobileScreen === 'sessions' ? undefined : selectedId)
  }, [client, account, host, selectedId, mobileScreen, isMobile, historyCache])
  const [chromeHidden, setChromeHidden] = useState(false)
  const shellViewport = useRef<HTMLDivElement>(null)
  const holdChrome = useRef(false)
  useEffect(() => {
    if (!drawerOpen || !isMobile) return
    const previousFocus = document.activeElement
    shellViewport.current?.querySelector<HTMLButtonElement>('.sidebar-close')?.focus()
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && !event.isComposing &&
          !document.querySelector('dialog[open]')) setDrawerOpen(false)
    }
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('keydown', closeOnEscape)
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus({ preventScroll: true })
    }
  }, [drawerOpen, isMobile])
  useEffect(() => {
    const viewport = window.visualViewport
    const shell = shellViewport.current
    if (!viewport || !shell || navigator.maxTouchPoints === 0) return
    const resized = () => {
      holdChrome.current = true
      setChromeHidden(false)
    }
    const allowScrollHide = () => { holdChrome.current = false }
    const onTouchMove = (event: TouchEvent) => {
      if (event.touches.length === 1 && viewport.scale === 1) allowScrollHide()
    }
    shell.addEventListener('touchmove', onTouchMove, { passive: true })
    shell.addEventListener('wheel', allowScrollHide, { passive: true })
    viewport.addEventListener('resize', resized)
    window.addEventListener('resize', resized)
    window.addEventListener('pageshow', resized)
    return () => {
      shell.removeEventListener('touchmove', onTouchMove)
      shell.removeEventListener('wheel', allowScrollHide)
      viewport.removeEventListener('resize', resized)
      window.removeEventListener('resize', resized)
      window.removeEventListener('pageshow', resized)
    }
  }, [])

  const [backendStatuses, setBackendStatuses] = useState<AgentBackendStatus[]>([])
  const runtime = client.hostRuntimeCapabilities?.()
  const desktopDisabled = connection === 'connected' && runtime?.hostDeviceId === deviceId && runtime?.claudeDesktop === 'unsupported'
  const noServices = connection === 'connected' && backendStatuses.length > 0 && !backendStatuses.some(status => status.available)
  const lastWritableClaude = useRef<{ hostScope: string; sessionId: string }>(undefined)
  const releaseInFlight = useRef(false)
  const [createDialogOpen, setCreateDialogOpen] = useState(false)
  const [archiveOpen, setArchiveOpen] = useState(false)
  const [handoffSession, setHandoffSession] = useState<SessionInfo>()
  useEffect(() => { setHandoffSession(undefined) }, [selectedId, connection])
  const [organizing, setOrganizing] = useState(false)
  const organizingRef = useRef<{ change?: ArchiveChange }>(undefined)
  useLayoutEffect(() => {
    setOrganizing(false)
    setArchiveChange(undefined)
    return () => { organizingRef.current = undefined }
  }, [hostScope, client, account?.serverUrl, account?.account, connection])
  const hostGeneration = useRef(0)
  const creatingOnGeneration = useRef<number | undefined>(undefined)
  const unindexed = useMemo(() => hostScope ? drafts.unindexedSessions(hostScope) : new Map<string, SessionInfo>(),
    [drafts, hostScope])
  const projectNavigation = useRef(0)
  // A project shortcut doesn't block navigation while the Host creates the thread.
  // Track changes, including a trip away and back to the same view.
  useLayoutEffect(() => {
    projectNavigation.current++
  }, [selectedId, mobileScreen, query, searchOpen, hostFilter, drawerOpen, pickerOpen, switchingHostId, settingsSection, archiveOpen])
  useEffect(() => {
    setCreatingSession(false)
    setCreateDialogOpen(false)
    setArchiveOpen(false)
    return () => {
      hostGeneration.current++
    }
  }, [host?.deviceId, connection])

  const selectedRef = useRef<string | undefined>(undefined)
  const latestSessions = useRef(allSessions)
  latestSessions.current = allSessions
  const readingSession = useRef<string | undefined>(undefined)
  const [followingLatest, setFollowingLatest] = useState(true)
  const outgoingBySession = useRef(new Map<string, OutgoingTurn>())
  const publishOutgoing = useCallback((id: string, turn: OutgoingTurn | undefined) => {
    outgoingBySession.current.delete(id)
    if (turn) outgoingBySession.current.set(id, turn)
    if (selectedRef.current === id) setOutgoing(turn)
    // A prompt may be acknowledged after its live subscription was closed.
    else if (turn?.acknowledged) trimOutgoing(outgoingBySession.current, selectedRef.current)
  }, [])
  const finishOutgoing = useCallback((id: string) => {
    const turn = outgoingBySession.current.get(id)
    if (turn && !turn.finished) publishOutgoing(id, turn.echo || turn.statusOnly ? undefined : { ...turn, finished: true })
  }, [publishOutgoing])
  const confirmFirstTurn = useCallback((id: string, at?: number) => {
    setSessions(previous => {
      const index = previous.findIndex(row => row.sessionId === id && row.blank)
      if (index < 0) return previous
      const next = [...previous]
      const session = previous[index]!
      next[index] = { ...session, blank: false, updatedAt: Math.max(at ?? 0, session.updatedAt ?? 0) }
      return next
    })
  }, [])
  const observeMessages = useCallback((id: string, items: ChatMessage[]) => {
    // An older Host can omit blank even after another client sent the first prompt.
    const user = items.find(message => message.role === 'user')
    if (user) confirmFirstTurn(id, user.createdAt)
    const turn = outgoingBySession.current.get(id)
    if (!turn) return
    const next = observeOutgoing(turn, items)
    if (next !== turn) publishOutgoing(id, next)
  }, [confirmFirstTurn, publishOutgoing])
  const streamIdRef = useRef<string | null>(null)
  const requestRef = useRef(0)
  const refreshCatalog = useRef<(source: AgentBackend) => Promise<void>>(undefined)
  const catalogLiveUpdates = useRef(new Map<AgentBackend, LiveCatalogChanges>())
  const usageCacheRef = useRef(new Map<string, RemoteUsage>())
  const usageRequest = useRef<{ live?: RemoteUsage } | undefined>(undefined)

  useEffect(() => {
    if (host && (!catalogLoading || allSessions.length > 0)) onCatalogLoaded({host, workspaces:allWorkspaces, sessions:allSessions})
  }, [host, catalogLoading, allWorkspaces, allSessions, onCatalogLoaded])

  useEffect(() => {
    if (historyCache && host && connection === 'connected' && (loadedSources.length || (noServices && !allSessions.length))) {
      saveCatalogPreview(historyCache, host, { workspaces: allWorkspaces, sessions: allSessions })
    }
  }, [historyCache, host, connection, loadedSources, noServices, allWorkspaces, allSessions])

  useEffect(() => {
    if (!host || connection !== 'connected' || switchingHostId || !backendStatuses.length) return
    const available = backendStatuses.filter(status => status.available).map(status => status.backend)
    const sources = visibleSources.filter(source => available.includes(source))
    // A reconnect may temporarily lose a backend. Keep the open chat while its
    // history is restored, but don't leave other unavailable rows in the sidebar.
    setSessions(previous => previous.filter(row => available.includes(backendOf(row)) || row.sessionId === selectedRef.current))
    setWorkspaces(previous => previous.filter(row => available.includes(backendOf(row))))
    let stopped = false
    const status = new Map<AgentBackend, 'slow' | 'failed'>(sources.map(source => [source, 'slow']))
    const publish = () => {
      if (stopped) return
      const failed = sources.filter(source => status.get(source) === 'failed')
      setFailedSources(previous => previous.length === failed.length && previous.every((s, i) => s === failed[i]) ? previous : failed)
      setCatalogSync(!sources.length ? '' : failed.length ? failed.map(backendLabel).join('、') + ' 等待重试' : status.size ? '同步中' : '已同步')
    }
    publish()
    const inFlight = catalogLiveUpdates.current
    const dirty = new Set<AgentBackend>()
    const pending = new Map<AgentBackend, number>()
    const lastInvalidationRead = new Map<AgentBackend, number>()
    function schedule(source: AgentBackend) {
      dirty.add(source)
      if (stopped || inFlight.has(source) || pending.has(source) || isBackgroundBrowserTab()) return
      const delay = Math.max(0, (lastInvalidationRead.get(source) ?? 0) + 800 - Date.now())
      pending.set(source, window.setTimeout(() => { pending.delete(source); void sync(source) }, delay))
    }
    const sync = async (source: AgentBackend, afterMutation = false) => {
      if (stopped || (!afterMutation && (inFlight.has(source) || isBackgroundBrowserTab()))) return
      if (dirty.delete(source)) lastInvalidationRead.set(source, Date.now())
      window.clearTimeout(pending.get(source))
      pending.delete(source)
      // A successful mutation supersedes only the affected source's previous read.
      const liveUpdates: LiveCatalogChanges = new Map()
      inFlight.set(source, liveUpdates)
      const currentRead = () => !stopped && inFlight.get(source) === liveUpdates
      const visible = sources.includes(source)
      const slow = window.setTimeout(() => {
        if (currentRead() && visible && !status.has(source)) { status.set(source, 'slow'); publish() }
      }, 650)
      try {
        const catalog = await client.listBackendCatalog(source)
        if (!currentRead()) return
        const saving = organizingRef.current?.change
        if (saving && backendOf(saving.session) === source) return
        if (visible) {
          activity.observeCatalog(host.deviceId, source, catalog.sessions,
            preview?.sessions.filter(row => backendOf(row) === source), preview?.savedAt)
          setLoadedSources(previous => previous.includes(source) ? previous : [...previous, source])
        }
        status.delete(source)
        // The sidebar also retains cached, missing and unindexed selections.
        // Only live rows can identify an existing desktop text destination.
        if (source === 'claude') setClaudeCatalog(catalog.sessions)
        setWorkspaces(previous => replaceCatalogSource(previous, source, catalog.workspaces))
        // Stop retaining a local thread as soon as the Host indexes it. A later
        // omission then reflects an archive or removal on another device.
        if (unindexed.size) for (const item of catalog.sessions) unindexed.delete(item.sessionId)
        const local = [...unindexed.values()].filter(item => backendOf(item) === source)
        setSessions(previous => {
          const current = previous.find(item => item.sessionId === selectedRef.current && backendOf(item) === source)
          const incoming = reconcileSessionActivity(previous, catalog.sessions, liveUpdates)
          if (current) {
            const index = incoming.findIndex(item => item.sessionId === current.sessionId)
            if (index < 0) incoming.push(current)
            // A draft belongs to the selected Code tab. Don't retarget it to a
            // different project or a plain CLI row with the same native ID.
            else if (current.claudeDesktop && !sameClaudeDesktopSession(current, incoming[index])) incoming[index] = current
          }
          if (local.length) {
            const prior = new Map(previous.map(item => [item.sessionId, item]))
            for (const item of local) {
              if (item.sessionId !== current?.sessionId) incoming.push(prior.get(item.sessionId) ?? item)
            }
          }
          return replaceCatalogSource(previous, source, incoming)
        })
      } catch {
        // Retry this source on its own schedule, keeping its last good rows.
        if (!currentRead() || !visible) return
        status.set(source, 'failed')
      } finally {
        window.clearTimeout(slow)
        if (currentRead()) {
          inFlight.delete(source)
          publish()
          if (dirty.has(source)) schedule(source)
        }
      }
    }
    refreshCatalog.current = source => sync(source, true)
    const syncVisible = () => { for (const source of sources) void sync(source) }
    const unsubscribe = client.onEvent(event => {
      if (event.type === 'catalog/changed' && sources.includes(event.backend)) schedule(event.backend)
    })
    const timers = sources.map(source => window.setInterval(() => void sync(source),
      source === 'harness' || source === 'codex' ? 5000 : 30000))
    // Read each source once on connection, including optional agents discoverable
    // from host preferences. The first ready source can be opened immediately.
    for (const source of available) void sync(source)
    window.addEventListener('focus', syncVisible)
    window.addEventListener('pageshow', syncVisible)
    document.addEventListener('visibilitychange', syncVisible)
    return () => {
      stopped = true
      refreshCatalog.current = undefined
      inFlight.clear()
      unsubscribe()
      pending.forEach(timer => window.clearTimeout(timer))
      timers.forEach(timer => window.clearInterval(timer))
      window.removeEventListener('focus', syncVisible)
      window.removeEventListener('pageshow', syncVisible)
      document.removeEventListener('visibilitychange', syncVisible)
    }
  }, [activity, preview, backendStatuses, client, connection, host, switchingHostId, unindexed, visibleSources])

  // Agent capabilities of the connected Host (native Harness + Codex/ACP).
  useEffect(() => {
    let cancelled = false
    setBackendStatuses([])
    setClaudeCatalog(undefined)
    setLoadedSources([])
    setCatalogSync('同步中')
    setFailedSources([])
    if (connection !== 'connected' || host === undefined) return undefined
    setShellError(undefined)
    const applyStatuses = (statuses: AgentBackendStatus[]) => {
      if (cancelled) return
      setBackendStatuses(statuses.length ? statuses : [{ backend: 'harness', available: false }])
    }
    if (typeof client.agentBackends !== 'function') {
      applyStatuses([{ backend: 'harness', available: true }])
      return undefined
    }
    void client
      .agentBackends()
      .then(applyStatuses)
      .catch(() => applyStatuses([{ backend: 'harness', available: true }]))
    const unsubscribe = client.onEvent(event => {
      if (event.type === 'codex/ready') void client.agentBackends().then(applyStatuses).catch(() => {})
    })
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [client, connection, host?.deviceId])

  // A queued pagehide or effect cleanup must not save a discarded branch again.
  const pendingSnapshot = useRef<{ sessionId: string }>(undefined)
  const forgetHistory = useCallback((sessionId: string) => {
    if (pendingSnapshot.current?.sessionId === sessionId) pendingSnapshot.current = undefined
    if (hostScope) historyCache?.forget(hostScope, sessionId)
  }, [historyCache, hostScope])

  const invalidateHistory = useCallback((sessionId: string) => {
    setSubscribedInputSession(undefined)
    loadedHistory.current = undefined
    setCachedPreview(false)
    setMessages([])
    forgetHistory(sessionId)
  }, [forgetHistory])

  const selectSession = useCallback(
    async (sessionId: string, reason: 'select' | 'retry' | 'reconnect' = 'select'): Promise<void> => {
      const same = selectedRef.current === sessionId
      if (same && reason === 'select') return
      // The original Code tab can advance or edit the transcript while we are away.
      const freshDesktop = sessionId.startsWith('claude:') && client.getState() === 'connected' &&
        latestSessions.current.find(row => row.sessionId === sessionId)?.claudeDesktop === true
      // A previous refusal can also remove the UUID from the Host's catalog.
      // Re-establish the mapping before reading history on the next retry.
      const relistClaude = reason === 'retry' && sessionId.startsWith('claude:') && loadedHistory.current !== sessionId
      const retain = same && !freshDesktop
      const cacheScope = !same && !freshDesktop ? hostScope : undefined
      const full = cacheScope ? historyCache?.readFull(cacheScope, sessionId) : undefined
      const initial = retain ? latestMessages.current : full ?? (cacheScope ? historyCache?.read(cacheScope, sessionId) : undefined) ?? []
      const hasSnapshot = full !== undefined || initial.length > 0 || (retain && loadedHistory.current === sessionId)
      openingBaseline.current = undefined
      if (!same) {
        setModels(undefined)
        setModelsError(undefined)
      }
      receivedPermission.current = false
      setPermission('')
      selectedRef.current = sessionId
      if (!same) trimOutgoing(outgoingBySession.current, sessionId)
      setSubscribedInputSession(undefined)
      setWriteControl(undefined)
      streamIdRef.current = null
      if (freshDesktop && outgoingBySession.current.get(sessionId)?.finished) outgoingBySession.current.delete(sessionId)
      setOutgoing(outgoingBySession.current.get(sessionId))
      setObservedState(undefined)
      setSelectedId(sessionId)
      if (!same) {
        usageRequest.current = undefined
        setUsage(usageCacheRef.current.get(sessionId))
      }
      if (!retain) setMessages(initial)
      setCachedPreview(previous => hasSnapshot || (retain && previous))
      loadedHistory.current = undefined
      // Older adapters without transcript cursors can only confirm the directory
      // known at the start of this read, never a row arriving while it is in flight.
      setHistoryPosition(deviceId ? activity.catalogPosition(deviceId, sessionBackendFromId(sessionId), sessionId) : {})
      setAwaitingSync(false)
      setHistoryLoading(true)
      setHistorySync('current')
      setHistoryError(undefined)
      setSendError(undefined)
      // A rejected handoff reconnects this same session. Let the user choose
      // another host or fork without submitting the draft again.
      if (!same || reason !== 'reconnect' || sessionBackendFromId(sessionId) !== 'harness') {
        setWriteConflict(undefined)
      }

      const token = requestRef.current + 1
      requestRef.current = token
      const openingVersion = transcriptVersion.current
      if (client.getState() !== 'connected') {
        setHistoryLoading(false)
        return
      }

      openingBaseline.current = new Set(initial)
      try {
        if (reason !== 'reconnect') await client.closeSession()
        if (requestRef.current !== token || client.getState() !== 'connected') return
        if (relistClaude) {
          await refreshCatalog.current?.('claude')
          if (requestRef.current !== token || client.getState() !== 'connected') return
        }
        const historyOptions = { limit: 200 }
        await client.openSession(sessionId, historyOptions)
        if (requestRef.current !== token || client.getState() !== 'connected') return
        const version = transcriptVersion.current
        // Older adapters may emit a provisional transcript while subscribing.
        // Skip the history read only when the open delivered its verified snapshot.
        if (version !== openingVersion && version === openingHistoryVersion.current) return
        const history = await client.history(sessionId, historyOptions)
        if (requestRef.current !== token || transcriptVersion.current !== version) return
        loadedHistory.current = sessionId
        setCachedPreview(false)
        observeMessages(sessionId, history)
        // Fresh history replaces cached rows. Keep only events delivered while
        // this particular read was in flight, including streaming updates.
        const baseline = openingBaseline.current
        setMessages(previous => previous.filter(item => !baseline?.has(item)).reduce(upsertMessage, history))
      } catch (error) {
        if (requestRef.current === token) {
          const message = errorMessage(error)
          if (isSessionUnavailable(error)) {
            invalidateHistory(sessionId)
          } else if (transcriptVersion.current !== openingVersion) {
            // The subscription already supplied a fresh transcript during this read.
            return
          }
          const upstreamFailure = /^(?:CODEX_UPSTREAM_ERROR|Codex App Server (?:rejected|could not complete) the request)\.?$/i.test(message)
          setHistoryError(sessionId.startsWith('codex:') && upstreamFailure ? 'Codex 暂时无法同步会话历史。' : message)
        }
      } finally {
        if (requestRef.current === token) {
          openingBaseline.current = undefined
          setHistoryLoading(false)
        }
      }
    },
    [client, hostScope, historyCache, invalidateHistory, observeMessages, activity, deviceId],
  )

  useEffect(() => {
    if (!selectedId || selectedId !== loadedHistory.current || !hostScope || !historyCache) return
    const observedAt = Date.now()
    const snapshot = { sessionId: selectedId }
    pendingSnapshot.current = snapshot
    const flush = () => {
      if (pendingSnapshot.current !== snapshot) return
      pendingSnapshot.current = undefined
      historyCache.write(hostScope, selectedId, messages, observedAt)
    }
    const onHidden = () => { if (document.hidden) flush() }
    const timer = setTimeout(flush, 400)
    document.addEventListener('visibilitychange', onHidden)
    window.addEventListener('pagehide', flush)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', onHidden)
      window.removeEventListener('pagehide', flush)
      if (selectedRef.current !== selectedId && latestSessions.current.some(row => row.sessionId === selectedId)) flush()
    }
  }, [messages, hostScope, historyCache, selectedId])

  // A native tail request can read megabytes of tool output just to show
  // two short replies. Give the authoritative read a brief head start.
  // Slow opens still get a preview while the full transcript is in flight.
  useEffect(() => {
    if (!selectedId?.startsWith('codex:') || !historyLoading || cachedPreview ||
        connection !== 'connected' || !client.previewHistory) return
    const token = requestRef.current
    const preview = client.previewHistory.bind(client)
    const controller = new AbortController()
    const pending = () => !controller.signal.aborted && token === requestRef.current && loadedHistory.current !== selectedId
    const timer = window.setTimeout(() => {
      if (!pending()) return
      void preview(selectedId, controller.signal).then(messages => {
        if (!pending()) return
        const rows = historyPreview(messages)
        if (!rows.length) return
        openingBaseline.current = new Set(rows)
        setCachedPreview(true)
        setMessages(previous => previous.reduce(upsertMessage, rows))
      }).catch(() => { /* The foreground read owns access checks and errors. */ })
    }, 120)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [selectedId, historyLoading, cachedPreview, connection, client])

  const clearSession = useCallback(() => {
    openingBaseline.current = undefined
    loadedHistory.current = undefined
    setCachedPreview(false)
    setHistoryError(undefined)
    ++requestRef.current
    selectedRef.current = undefined
    trimOutgoing(outgoingBySession.current)
    setSubscribedInputSession(undefined)
    setWriteControl(undefined)
    setSelectedId(undefined)
    usageRequest.current = undefined
    setUsage(undefined)
    setMessages([])
    setOutgoing(undefined)
    setObservedState(undefined)
    setHistoryLoading(false)
    setAwaitingSync(false)
    setSendError(undefined)
    setWriteConflict(undefined)
    setMobileScreen('sessions')
    if (client.getState() === 'connected') void client.closeSession().catch(() => undefined)
  }, [client])

  const previousConnection = useRef(connection)
  useEffect(() => {
    const wasConnected = previousConnection.current === 'connected'
    previousConnection.current = connection
    // Explicit revocation supersedes the cached selection. A temporary disconnect
    // or a Host that predates the capability declaration does not revoke access.
    if (desktopDisabled) {
      const removed = latestSessions.current.filter(row => row.claudeDesktop)
      if (removed.some(row => row.sessionId === selectedRef.current)) clearSession()
      for (const row of removed) forgetHistory(row.sessionId)
      if (removed.length) setSessions(rows => rows.filter(row => !row.claudeDesktop))
    }
    if (!wasConnected && connection === 'connected' && selectedRef.current) {
      void selectSession(selectedRef.current, 'reconnect')
    } else if (connection !== 'connected') {
      ++requestRef.current
      openingBaseline.current = undefined
      receivedPermission.current = false
      setPermission('')
      setHistoryLoading(false)
    }
  }, [connection, selectSession, clearSession, desktopDisabled, forgetHistory])

  useEffect(() => {
    const active = allSessions.find(item => item.sessionId === selectedId)
    if (active && !visibleSources.includes(active.backend ?? 'harness')) clearSession()
  }, [allSessions, selectedId, visibleSources, clearSession])

  const pendingListed = !!pendingSessionId && sessions.some(session => session.sessionId === pendingSessionId)
  useEffect(() => {
    if (!pendingSessionId || switchingHostId) return
    if (desktopDisabled && latestSessions.current.some(row => row.sessionId === pendingSessionId && row.claudeDesktop)) {
      onConsumePendingSession()
      return
    }
    if (pendingListed) {
      onConsumePendingSession()
      setDrawerOpen(false)
      setMobileScreen('chat')
      void selectSession(pendingSessionId)
      return
    }
    const source = sessionBackendFromId(pendingSessionId)
    if (!visibleSources.includes(source)) {
      onConsumePendingSession()
      setShellError(`这台电脑已隐藏 ${backendLabel(source)} 会话。可在电脑设置中开启此来源。`)
      return
    }
    if (connection !== 'connected' || catalogLoading) return

    // Another source may have finished first. Join the pending source's read
    // before declaring this session gone.
    let cancelled = false
    void client.listBackendCatalog(source).then(catalog => {
      if (cancelled) return
      const row = catalog.sessions.find(session => session.sessionId === pendingSessionId)
      if (row) {
        setSessions(previous => previous.some(session => session.sessionId === pendingSessionId) ? previous : [...previous, row])
        return
      }
      onConsumePendingSession()
      setShellError('未在电脑上找到这条会话，可能已归档或删除。')
    }).catch(() => {
      if (cancelled || client.getState() !== 'connected') return
      onConsumePendingSession()
      setShellError(`暂时无法读取 ${backendLabel(source)} 会话列表，请稍后重试。`)
    })
    return () => { cancelled = true }
  }, [catalogLoading, client, connection, desktopDisabled, onConsumePendingSession, pendingListed, pendingSessionId, selectSession, switchingHostId, visibleSources])

  const selectedSession = useMemo(
    () => sessions.find(session => session.sessionId === selectedId),
    [selectedId, sessions],
  )
  const recentSessions = useMemo(() => selectedId || isMobile ? [] : directorySessions
    .filter(session => loadedSources.includes(backendOf(session)) && !session.blank && session.title.trim())
    .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
    .slice(0, 3)
    .map(row => row.cwd ? row : { ...row, cwd: sessionWorkspace(row, allWorkspaces)?.path }),
  [selectedId, isMobile, directorySessions, loadedSources, allWorkspaces])
  const selectedWorkspace = useMemo(
    () => selectedSession && sessionWorkspace(selectedSession, allWorkspaces),
    [selectedSession, allWorkspaces],
  )

  const selectedBackend = backendOf(selectedSession)
  const claude = claudeMode(backendStatuses, runtime)
  const liveClaude = useMemo(() => selectedBackend === 'claude'
    ? claudeCatalog?.find(row => row.sessionId === selectedId) : undefined, [selectedBackend, claudeCatalog, selectedId])
  const unverifiedDesktop = !!selectedSession?.claudeDesktop && !sameClaudeDesktopSession(selectedSession, liveClaude)
  const limitedDesktop = unverifiedDesktop && !liveClaude && !!selectedWorkspace?.sessionListLimit
  const claudeWritable = selectedBackend === 'claude' && !unverifiedDesktop &&
    canContinueClaude(claude, claude === 'desktop-text' ? liveClaude : selectedSession)
  const checkingClaude = connection !== 'connected' || !backendStatuses.length || (claude === 'desktop-text' && !claudeCatalog)
  useLayoutEffect(() => {
    if (!checkingClaude) lastWritableClaude.current = claudeWritable && hostScope && selectedId ? { hostScope, sessionId: selectedId } : undefined
  }, [checkingClaude, claudeWritable, hostScope, selectedId])
  const supportsComposer = isHarnessBackend(selectedBackend) || selectedBackend === 'codex' || claudeWritable
  const supportsModels = selectedBackend === 'claude' ? claude === 'acp' && claudeWritable && !historyError : supportsComposer
  useEffect(() => {
    if (connection !== 'connected' || selectedSession === undefined || !supportsModels) {
      setModels(undefined)
      setModelsError(undefined)
      setModelsLoading(false)
      return
    }
    let cancelled = false
    const sessionId = selectedSession.sessionId
    setModelsLoading(true)
    // Fetch options in parallel with openSession. Long transcripts must not
    // delay the picker, and a refresh should leave cached choices usable.
    void client
      .sessionModels(sessionId, {
        alongsideHistory: true,
        onSnapshot(snapshot) {
          if (cancelled || selectedRef.current !== sessionId) return
          if (snapshot.groups.length) {
            setModels(snapshot)
            setModelsLoading(false)
            setModelsError(undefined)
          } else {
            setModels(previous => previous ?? { ...snapshot, selectionOnly: true })
          }
        },
      })
      .then(result => {
        if (!cancelled && selectedRef.current === sessionId) {
          setModels(result)
          setModelsError(undefined)
          if (!receivedPermission.current) setPermission(result.permissionPreset ?? '')
        }
      })
      .catch(error => {
        if (!cancelled && selectedRef.current === sessionId) {
          setModelsError(errorMessage(error, '无法读取模型列表'))
        }
      })
      .finally(() => {
        if (!cancelled) setModelsLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [client, connection, hostScope, selectedSession?.sessionId, supportsModels, modelReload])

  // Polling is a fallback for hosts without live usage. Never let a stale
  // timer supersede an in-flight request for the newly selected session.
  const loadUsage = useCallback(
    async (sessionId: string): Promise<void> => {
      if (selectedRef.current !== sessionId || client.getState() !== 'connected' || isBackgroundBrowserTab()) return
      if (typeof client.sessionUsage !== 'function') return
      const request: { live?: RemoteUsage } = {}
      usageRequest.current = request
      try {
        const snapshot = await client.sessionUsage(sessionId)
        if (selectedRef.current !== sessionId || usageRequest.current !== request) return
        const next = request.live ? mergeHarnessUsage(snapshot, request.live) : snapshot
        usageCacheRef.current.set(sessionId, next)
        setUsage(next)
      } catch {
        // Host/lib may not provide usage yet — keep the cached value or hide stats.
      } finally {
        if (usageRequest.current === request) usageRequest.current = undefined
      }
    },
    [client],
  )

  useEffect(() => {
    if (selectedId === undefined || connection !== 'connected') return
    const refresh = () => { void loadUsage(selectedId) }
    const onVisible = () => { if (!document.hidden) refresh() }
    refresh()
    const timer = window.setInterval(refresh, 20_000)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      usageRequest.current = undefined
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [connection, loadUsage, selectedId])

  // Live updates for the open session + session list metadata.
  useEffect(() => {
    if (switchingHostId) return
    const unsubscribe = client.onEvent(event => {
      switch (event.type) {
        case 'assistant/delta': {
          if (event.sessionId !== selectedRef.current) return
          const turn = outgoingBySession.current.get(event.sessionId)
          if (turn && !turn.started) publishOutgoing(event.sessionId, { ...turn, started: true })
          const kind = event.kind ?? 'text'
          const delta = event.text
          // Capture the stream id in the event callback: state updaters run
          // later (and may run twice under StrictMode), so they stay pure.
          let streamId = streamIdRef.current
          if (streamId === null) {
            streamId = `stream-${event.sessionId}-${Date.now()}`
            streamIdRef.current = streamId
          }
          const targetId = streamId
          setMessages(previous => applyAssistantDelta(previous, targetId, kind, delta))
          break
        }
        case 'assistant/done': {
          if (event.sessionId === selectedRef.current) {
            streamIdRef.current = null
            void loadUsage(event.sessionId)
            if (event.turnCompletedAt !== undefined) setMessages(previous => {
              for (let index = previous.length - 1; index >= 0; index--) {
                const message = previous[index]
                if (message.role === 'user') break
                if (message.role === 'notice') continue
                const next = [...previous]
                next[index] = { ...message, turnCompletedAt: event.turnCompletedAt,
                  ...(event.turnStartedAt === undefined ? {} : { turnStartedAt: event.turnStartedAt }) }
                return next
              }
              return previous
            })
          }
          // Harness also emits assistant/done for intermediate model messages.
          // Its turn/end provides a duration or the separate running:false event.
          const turn = outgoingBySession.current.get(event.sessionId)
          if (event.failed || ((turn?.started || turn?.acknowledged || turn?.echo) &&
              (event.sessionId.startsWith('codex:') || event.turnCompletedAt !== undefined))) finishOutgoing(event.sessionId)
          break
        }
        case 'session/model': {
          if (event.sessionId === selectedRef.current) {
            setModels(previous => previous && !previous.selectionOnly
              ? withSessionModel(previous, event.current, sessionBackendFromId(event.sessionId))
              : { groups: [], routable: false, current: event.current, selectionOnly: true })
          }
          break
        }
        case 'session/permission': {
          if (event.sessionId === selectedRef.current) {
            receivedPermission.current = true
            setPermission(event.preset ?? '')
          }
          break
        }
        case 'session/inputSubscription': {
          if (event.sessionId === selectedRef.current) setSubscribedInputSession(event.connected ? event.sessionId : undefined)
          break
        }
        case 'session/writeControl': {
          if (event.sessionId === selectedRef.current) {
            setWriteControl(event.control)
            if (event.control.canRelease || event.control.canTakeOver || event.control.canQueue) {
              setWriteConflict(previous => previous === 'writer-held' ? undefined : previous)
            }
          }
          break
        }
        case 'session/historySync':
          if (event.sessionId === selectedRef.current) setHistorySync(event.phase)
          break
        case 'session/historyRevision':
          if (event.sessionId === selectedRef.current) setHistoryPosition(previous => ({
            historyRevision: event.revision, updatedAt: event.updatedAt ?? previous.updatedAt,
          }))
          break
        case 'session/observed': {
          if (event.sessionId === selectedRef.current) setObservedState(event.state)
          const turn = outgoingBySession.current.get(event.sessionId)
          if (turn?.acknowledged && (turn.started || turn.statusOnly) && event.state === 'idle') finishOutgoing(event.sessionId)
          break
        }
        case 'session/transcript': {
          if (event.sessionId === selectedRef.current) {
            transcriptVersion.current++
            if (event.openingHistory) openingHistoryVersion.current = transcriptVersion.current
            if (openingBaseline.current) openingBaseline.current = new Set(event.messages)
            loadedHistory.current = event.sessionId
            setCachedPreview(false)
            setHistoryLoading(false)
            const turn = outgoingBySession.current.get(event.sessionId)
            observeMessages(event.sessionId, event.messages)
            setAwaitingSync(event.awaitingSync)
            setMessages(previous => reconcileOutgoingSnapshot(previous, event.messages, turn))
            setHistoryError(undefined)
          }
          break
        }
        case 'message/added':
        case 'message/updated': {
          if (event.sessionId !== selectedRef.current) return
          const message = { ...event.message }
          const turn = outgoingBySession.current.get(event.sessionId)
          const isEcho = turn && echoesPrompt(turn, message)
          observeMessages(event.sessionId, [message])
          if (message.role === 'assistant' && message.text === '') {
            streamIdRef.current = message.id
          }
          setMessages(previous => {
            const next = upsertMessage(previous, message)
            return isEcho ? withOutgoingUser(next, turn) : next
          })
          break
        }
        case 'session/updated': {
          if (event.sessionId === selectedRef.current && event.historyRevision) setHistoryPosition(previous => ({
            historyRevision: event.historyRevision, updatedAt: event.updatedAt ?? previous.updatedAt,
          }))
          const unconfirmed = event.observedState === 'unknown'
          if (deviceId && event.running !== undefined && !unconfirmed) {
            activity.observe(deviceId, event.sessionId, event.running,
              document.hasFocus() && !document.hidden && readingSession.current === event.sessionId)
          }
          const source = sessionBackendFromId(event.sessionId)
          const observedAt = Date.now()
          const updates = catalogLiveUpdates.current.get(source)
          if (updates) updates.set(event.sessionId, { ...updates.get(event.sessionId),
            ...(event.title !== undefined && { title: event.title }),
            ...((event.running !== undefined || event.updatedAt !== undefined || unconfirmed) && { activity: true }),
          })
          setSessions(previous =>
            previous.map(session =>
              session.sessionId === event.sessionId
                ? {
                    ...session,
                    title: event.title ?? session.title,
                    running: unconfirmed ? undefined : event.running ?? session.running,
                    blank: event.running ? false : session.blank,
                    updatedAt: event.updatedAt ?? (event.running && session.blank ? observedAt : session.updatedAt),
                  }
                : session,
            ),
          )
          if (event.sessionId === selectedRef.current && event.running === false) {
            setWriteConflict(previous => previous === 'remote-turn' ? undefined : previous)
          }
          const turn = outgoingBySession.current.get(event.sessionId)
          if (turn && event.running === true && !turn.started) publishOutgoing(event.sessionId, { ...turn, started: true })
          if ((turn?.started || turn?.statusOnly) && event.running === false && !unconfirmed) finishOutgoing(event.sessionId)
          break
        }
        case 'usage/updated': {
          const partial = sessionBackendFromId(event.sessionId) === 'harness'
          const next = partial
            ? mergeHarnessUsage(usageCacheRef.current.get(event.sessionId), event.usage)
            : event.usage
          usageCacheRef.current.set(event.sessionId, next)
          if (event.sessionId === selectedRef.current) {
            // DSH can send just the context count immediately after assistant/done.
            // Keep that delta over the pending totals. Codex replaces the whole snapshot.
            const request = usageRequest.current
            if (request && partial) request.live = mergeHarnessUsage(request.live, event.usage)
            else usageRequest.current = undefined
            setUsage(next)
          }
          break
        }
        case 'state': {
          if (event.state === 'disconnected' || event.state === 'error') {
            setSubscribedInputSession(undefined)
            setWriteControl(undefined)
            setObservedState('unknown')
            outgoingBySession.current.clear()
            setOutgoing(undefined)
          }
          break
        }
        case 'error': {
          setSendError(event.message)
          break
        }
        default:
          break
      }
    })
    return unsubscribe
  }, [activity, deviceId, client, loadUsage, finishOutgoing, publishOutgoing, observeMessages, switchingHostId])

  // Release the open session when the shell unmounts.
  useEffect(() => {
    return () => {
      ++requestRef.current
      openingBaseline.current = undefined
      const wasSelected = selectedRef.current !== undefined
      selectedRef.current = undefined
      if (wasSelected && client.getState() === 'connected') void client.closeSession().catch(() => undefined)
    }
  }, [client])

  // Mobile: close the drawer when returning to desktop.
  useEffect(() => {
    if (!isMobile) setDrawerOpen(false)
  }, [isMobile])

  useEffect(() => {
    if (isMobile || !host || settingsSection !== null || pickerOpen) return
    let pending: number | undefined
    const focusSearch = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.repeat ||
          event.altKey || event.shiftKey || !(event.ctrlKey || event.metaKey) ||
          event.key.toLowerCase() !== 'k' || document.querySelector('dialog[open]')) return
      event.preventDefault()
      setSidebarCollapsed(false)
      pending = requestAnimationFrame(() => {
        searchInput.current?.focus({ preventScroll: true })
        searchInput.current?.select()
      })
    }
    document.addEventListener('keydown', focusSearch)
    return () => {
      document.removeEventListener('keydown', focusSearch)
      if (pending !== undefined) cancelAnimationFrame(pending)
    }
  }, [isMobile, host?.deviceId, settingsSection, pickerOpen])

  useEffect(() => {
    document.title =
      selectedSession !== undefined
        ? `${selectedSession.title} · ${instanceTitle}`
        : instanceTitle
  }, [selectedSession?.title])

  useEffect(() => {
    return () => {
      document.title = instanceTitle
    }
  }, [])

  const sending = outgoing !== undefined && !outgoing.finished
  const externalActive = observedState === 'active' || observedState === 'waitingApproval' || observedState === 'waitingInput'
  // The catalog is an initial preview. Once the selected thread has been
  // observed, even an explicit unknown supersedes its cached running flag.
  const remoteRunning = externalActive || (observedState === undefined && (selectedSession?.running === true || awaitingSync === 'active'))
  const running = sending || remoteRunning
  const liveState = observedState === 'waitingApproval' || observedState === 'waitingInput'
    ? observedState : running ? 'running' : 'idle'
  const liveSession: LiveSessionStatus | undefined = host && selectedId && (running || observedState !== undefined)
    ? { hostId: host.deviceId, sessionId: selectedId, state: liveState } : undefined
  const visibleMessages = useMemo(() => withOutgoingUser(messages, outgoing), [messages, outgoing])
  const messageCounts = useMemo(() => {
    let turnCount = 0, stepCount = 0
    for (const message of messages) {
      if (message.role === 'user') turnCount++
      else if (message.role === 'tool') stepCount++
    }
    return { turnCount, stepCount }
  }, [messages])
  const busyCatalog = (catalogLoading && !allSessions.length) || switchingHostId !== undefined

  const { pinned: pinnedProjects, toggle: toggleProjectPin } = useProjectPins(account)
  const groups = useMemo(() => {
    // Parent snapshots are published after paint. Use the same render as home
    // for this Host, preserving the independent snapshots of all other Hosts.
    const current = host && catalogs[host.deviceId]
    const directory = host && current && draftHostScope(current.host) === hostScope
      ? { ...catalogs, [host.deviceId]: { ...current, workspaces: allWorkspaces, sessions: directorySessions } } : catalogs
    const result = buildSessionGroups(directory, hostFilter, query, host?.deviceId)
    return result.sort((a, b) => Number(pinnedProjects.has(b.key)) - Number(pinnedProjects.has(a.key)))
  }, [catalogs, host, hostScope, allWorkspaces, directorySessions, hostFilter, query, pinnedProjects])
  const showHostLabel = hostFilter === 'all' && multipleComputers
  const searchTerm = query.trim()
  const singleMatch = searchTerm && groups.length === 1 && groups[0]?.sessions.length === 1 ? groups[0] : undefined
  const emptyServiceHint = (!window.desktopShell || isMobile) && visibleSources.includes('claude')
    ? '可在原电脑的「设置 → 我的电脑」中启用 Claude 桌面端。' : ''
  const searchEmptyText = searchTerm ? `没有与「${searchTerm}」匹配的会话。试试项目路径、会话 ID，或清除搜索。`
    : host && noServices && (hostFilter === host.deviceId || (hostFilter === 'all' && !multipleComputers))
      ? `已连接这台电脑，暂无可用的会话服务。${emptyServiceHint}` : undefined
  const sourceNotices: SourceNotices = {}
  if (host && connection === 'connected' && !noServices && !searchTerm && (hostFilter === 'all' || hostFilter === host.deviceId)) {
    const prefix = hostFilter === 'all' && Object.keys(catalogs).some(id => id !== host.deviceId) ? host.name + ' · ' : ''
    for (const { backend, available, enabled } of backendStatuses) {
      if ((backend !== 'harness' && backend !== 'codex') || !visibleSources.includes(backend) ||
          directorySessions.some(item => backendOf(item) === backend)) continue
      if (!available) {
        if (backend === 'harness') sourceNotices.harness = prefix + '主机未提供接入'
        else sourceNotices.codex = prefix + (enabled === false ? '未启用' : '暂不可用')
      } else if (failedSources.includes(backend)) sourceNotices[backend] = prefix + '暂时无法读取，正在重试'
      else if (loadedSources.includes(backend)) sourceNotices[backend] = prefix + '暂无会话'
    }
  }
  const screen: MobileScreen =
    isMobile && mobileScreen === 'chat' && selectedSession !== undefined ? 'chat' : 'sessions'

  const catalogStatusLabel = !host ? '' : connection !== 'connected' ? '等待连接' : catalogLoading ? '同步中' : catalogSync
  const displayedSession = followingLatest && (!isMobile || screen === 'chat') && !drawerOpen && !pickerOpen &&
    settingsSection === null && !historyLoading && !historyError && historySync === 'current' && connection === 'connected' &&
    loadedHistory.current === selectedId ? selectedId : undefined
  readingSession.current = displayedSession
  const selectedUnread = !!deviceId && !!selectedId && unreadSessions.has(sessionActivityKey(deviceId, selectedId))
  const { historyRevision: readRevision, updatedAt: readTimestamp } = historyPosition
  useEffect(() => {
    if (!deviceId || !displayedSession) return
    const markRead = () => {
      if (!document.hidden && document.hasFocus()) {
        activity.read(deviceId, displayedSession, { historyRevision: readRevision, updatedAt: readTimestamp })
      }
    }
    markRead()
    window.addEventListener('focus', markRead)
    document.addEventListener('visibilitychange', markRead)
    return () => {
      window.removeEventListener('focus', markRead)
      document.removeEventListener('visibilitychange', markRead)
    }
  }, [activity, deviceId, displayedSession, selectedUnread, readRevision, readTimestamp])

  // Background sessions can finish between subscriptions. Reconcile their latest
  // known running state with the Host catalog, ignoring cached startup previews.
  useEffect(() => {
    if (!deviceId || connection !== 'connected') return
    const reading = document.hasFocus() && !document.hidden ? readingSession.current : undefined
    for (const session of liveSessions) {
      const selected = session.sessionId === selectedId && observedState !== undefined
      if (selected && observedState === 'unknown') continue
      const active = selected ? observedState !== 'idle' : session.running
      if (active !== undefined) activity.observe(deviceId, session.sessionId, active, session.sessionId === reading)
    }
  }, [activity, deviceId, connection, liveSessions, selectedId, observedState])

  const handleSelectGroupSession = useCallback(
    (group: { hostId: string }, session: SessionInfo): void => {
      if (group.hostId === host?.deviceId && organizingRef.current?.change?.session.sessionId === session.sessionId) return
      // Re-selecting the same row is also an explicit choice.
      projectNavigation.current++
      onConsumePendingSession()
      if (group.hostId !== host?.deviceId) {
        const target = hosts.find(item => item.deviceId === group.hostId)
        if (target !== undefined) onOpenSessionOnHost(target, session.sessionId)
        return
      }
      setMobileScreen('chat')
      setDrawerOpen(false)
      // On mobile the session remains selected behind the list.
      const returning = session.claudeDesktop && session.sessionId === selectedRef.current &&
        !running && !historyLoading && !releaseInFlight.current
      void selectSession(session.sessionId, returning ? 'retry' : 'select')
    },
    [host?.deviceId, hosts, onConsumePendingSession, onOpenSessionOnHost, selectSession, running, historyLoading],
  )

  const handleNewSession = useCallback(async (): Promise<void> => {
    if (!host) { onOpenHostPicker(); return }
    if (client.getState() !== 'connected') { onReconnectHost?.(); return }
    setCreateDialogOpen(true)
  }, [client, host, onOpenHostPicker, onReconnectHost])

  const createChosenSession = async (options: CreateSessionOptions, project?: SessionGroup): Promise<void> => {
    const generation = hostGeneration.current
    const navigation = projectNavigation.current
    if (creatingOnGeneration.current === generation) return
    const startDraft = !project && !isMobile && !selectedId ? drafts.get(hostScope) : undefined
    if (startDraft?.snapshot().reading) throw new Error('图片正在读取，请稍后再创建会话。')
    if (options.backend === 'claude' && claude !== 'acp') throw new Error(claudeModeHint(claude))
    if (options.backend === 'claude' && startDraft?.snapshot().images.length) {
      throw new Error('当前 Claude 会话仅支持文字，请移除草稿中的图片或选择 Codex、DSH。')
    }
    creatingOnGeneration.current = generation
    setCreatingSession(true)
    setShellError(undefined)
    try {
      const created = await client.createSession(options)
      if (generation !== hostGeneration.current || client.getState() !== 'connected') return
      // Only conversations created from the start screen inherit its draft.
      const draft = startDraft?.snapshot()
      if (draft && (draft.text.trim() || draft.images.length)) {
        drafts.moveToSession(hostScope, undefined, created)
      }
      // Some Hosts omit a new thread from the catalog until its first turn.
      setSessions(previous => {
        const indexed = previous.find(item => item.sessionId === created.sessionId)
        if (!indexed) return [{ ...created, blank: true }, ...previous]
        if (indexed.running || indexed.blank !== undefined) return previous
        return previous.map(item => item === indexed ? { ...item, blank: true } : item)
      })
      unindexed.set(created.sessionId, { ...created, blank: true })
      if (!project || navigation === projectNavigation.current) {
        if (project) {
          changeQuery('')
          setSearchOpen(false)
          setCollapsedGroups(previous => ({ ...previous, [project.backend]: false, [project.key]: false }))
        }
        setCreateDialogOpen(false)
        setDrawerOpen(false)
        setMobileScreen('chat')
        void selectSession(created.sessionId)
      }
      void refreshCatalog.current?.(backendOf(created))
    } catch (error) {
      if (generation === hostGeneration.current) throw error
    } finally {
      if (creatingOnGeneration.current === generation) {
        creatingOnGeneration.current = undefined
        if (generation === hostGeneration.current) setCreatingSession(false)
      }
    }
  }

  function projectCreateDisabledReason(project: SessionGroup) {
    if (project.workspaceId === '__orphan') return '此组没有对应的项目目录。'
    if (switchingHostId || connection !== 'connected' || client.getState() !== 'connected' || project.hostId !== deviceId) {
      return '请先连接此项目所在的电脑。'
    }
    if (!backendStatuses.length) return '正在检查这台电脑可用的服务。'
    const { backend } = project
    if (backend !== 'codex' && backend !== 'harness' && backend !== 'claude') return '此来源暂不支持新建对话。'
    if (!backendStatuses.some(status => status.backend === backend && status.available)) return '这台电脑尚未启用该服务。'
    if (backend === 'claude' && claude !== 'acp') return claudeModeHint(claude)
    if (backend !== 'harness' && !/^(?:[A-Za-z]:[\\/]|\/|\\\\)/.test(project.workspacePath)) return '此项目缺少可用的工作目录。'
    if (creatingSession) return '正在新建对话。'
    return undefined
  }

  const projectActions: ProjectActions = {
    createDisabledReason: projectCreateDisabledReason,
    isPinned: project => pinnedProjects.has(project.key),
    togglePin: project => toggleProjectPin(project.key),
    create(project) {
      const { backend, workspaceId, workspacePath } = project
      if (projectCreateDisabledReason(project) || (backend !== 'codex' && backend !== 'harness' && backend !== 'claude')) return
      void createChosenSession({ backend, workspaceId, cwd: workspacePath || undefined }, project)
        .catch(reason => setShellError(errorMessage(reason, '新建会话失败')))
    },
  }

  const interrupt = useCallback(async (sessionId: string, localUserId: string | undefined, expectedTurnId?: string) => {
    const selection = requestRef.current
    try {
      await client.cancel(sessionId, expectedTurnId)
      if (localUserId && outgoingBySession.current.get(sessionId)?.user.id !== localUserId) return
      finishOutgoing(sessionId)
      setSessions(previous => previous.map(session => session.sessionId === sessionId ? { ...session, running: false } : session))
    } catch (error) {
      const current = outgoingBySession.current.get(sessionId)
      if (localUserId && current?.user.id !== localUserId) return
      if (current) publishOutgoing(sessionId, { ...current, stopping: false })
      if (requestRef.current === selection && selectedRef.current === sessionId) setSendError(errorMessage(error))
    }
  }, [client, finishOutgoing, publishOutgoing])

  // The Host validates each submission for this thread. Reading a long
  // transcript can still be in flight after its live subscription is ready.
  const [releasingClaude, setReleasingClaude] = useState<string>()
  // Keep an active turn and its approvals usable. A tab returning before the
  // turn ends still cannot validate the old transcript for the next prompt.
  const invalidatedTurn = useRef<number>(undefined)
  useLayoutEffect(() => {
    if (!selectedId || selectedRef.current !== selectedId || desktopDisabled || connection !== 'connected' ||
        switchingHostId || releasingClaude || historyLoading) return
    const missing = unverifiedDesktop && claudeCatalog && !limitedDesktop
    if (invalidatedTurn.current !== requestRef.current && (!missing || (loadedHistory.current !== selectedId && !cachedPreview))) return
    if (running) {
      invalidatedTurn.current = requestRef.current
      loadedHistory.current = undefined
      forgetHistory(selectedId)
      return
    }
    invalidatedTurn.current = undefined
    invalidateHistory(selectedId)
    if (outgoingBySession.current.get(selectedId)?.finished) publishOutgoing(selectedId, undefined)
    setSendError(undefined)
    setHistoryError('无法核对原生会话。请在原电脑的 Claude 中确认会话和项目，再重新同步。')
  }, [unverifiedDesktop, claudeCatalog, limitedDesktop, desktopDisabled, connection, selectedId, switchingHostId,
    running, releasingClaude, historyLoading, cachedPreview, forgetHistory, invalidateHistory, publishOutgoing])
  const claudeReady = claudeWritable && loadedHistory.current === selectedId && !historyLoading && !historyError && !cachedPreview
  const inputReady = !releasingClaude && (selectedBackend === 'claude' ? claudeReady :
    (!historyLoading && !cachedPreview) || (selectedId !== undefined && subscribedInputSession === selectedId && !!client.submitCodexInput))
  const releaseClaude = async (nativeId: string, cwd: string, launch: boolean): Promise<ClaudeReleaseResult> => {
    if (!host || !selectedSession || !selectedId || selectedId !== `claude:${nativeId}` || !claudeWritable ||
        !inputReady || running || switchingHostId || releaseInFlight.current) return false
    const token = requestRef.current
    const current = () => requestRef.current === token && selectedRef.current === selectedId && client.getState() === 'connected'
    releaseInFlight.current = true
    setReleasingClaude(selectedId)
    setShellError(undefined)
    try {
      const result = await releaseClaudeInput({ client, session: selectedSession, hostId: host.deviceId, cwd, launch,
        desktop: window.desktopHandoff, current })
      if (result && selectedSession.claudeDesktop) forgetHistory(selectedId)
      return result
    } catch (error) {
      if (current()) setShellError(errorMessage(error, '无法交还 Claude 输入，草稿已保留。'))
      return false
    } finally {
      // Reopen read-only even if the Host refused the second acknowledgement.
      if (current()) await selectSession(selectedId, 'retry')
      releaseInFlight.current = false
      setReleasingClaude(undefined)
    }
  }
  useEffect(() => {
    if (!selectedId?.startsWith('claude:') || (!selectedSession?.claudeDesktop && !messageCounts.turnCount) ||
        running || historyLoading || releasingClaude || switchingHostId || connection !== 'connected' || settingsSection !== null) return
    const token = requestRef.current
    const refresh = () => {
      if (!document.hidden && !releaseInFlight.current && token === requestRef.current && selectedRef.current === selectedId &&
          !outgoingBySession.current.get(selectedId)?.stopping && client.getState() === 'connected') void selectSession(selectedId, 'retry')
    }
    window.addEventListener('focus', refresh)
    window.addEventListener('pageshow', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      window.removeEventListener('focus', refresh)
      window.removeEventListener('pageshow', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [client, selectedId, selectedSession?.claudeDesktop, messageCounts.turnCount, running, historyLoading, releasingClaude,
    switchingHostId, connection, settingsSection, selectSession])
  const selectedDraft = drafts.get(hostScope, selectedSession ?? selectedId)
  const handleSend = useCallback<ComposerProps['onSend']>(
    async (text, images, followUpBehavior, options) => {
      const sessionId = selectedRef.current
      if (!sessionId || sessionId !== selectedId || !inputReady || client.getState() !== 'connected') return false
      const existing = outgoingBySession.current.get(sessionId)
      const backend = sessionBackendFromId(sessionId)
      const automatic = backend === 'codex' && !!client.submitCodexInput
      const harnessFollowUp = backend === 'harness' && running
      let waitingForWriter = false
      if (!automatic && !harnessFollowUp && existing && !existing.finished) return false
      const selection = requestRef.current
      const pending = !harnessFollowUp && (!automatic || (!running && !writeControl?.canQueue && !writeControl?.canTakeOver))
        ? outgoingTurn(messages, text, images) : undefined
      if (pending) publishOutgoing(sessionId, pending)
      setWriteConflict(undefined)
      setSendError(undefined)
      try {
        const { draftId } = selectedDraft.snapshot()
        let submittedTurnId: string | undefined
        const result = automatic
          ? await client.submitCodexInput!(sessionId, text, images, followUpBehavior, draftId, id => { submittedTurnId = id })
          : await client.prompt(sessionId, text, images, backend === 'harness' ? {
            draftId, signal: options?.signal,
            onWriterWait: () => {
              // The writer rejected this prompt before acceptance. Keep only the draft while waiting.
              if (pending && outgoingBySession.current.get(sessionId)?.user.id === pending.user.id) publishOutgoing(sessionId, undefined)
              if (selectedRef.current !== sessionId || selection !== requestRef.current) return
              waitingForWriter = true
              setWriteConflict('writer-held')
              options?.onWriterWait?.()
            },
          } : undefined)
        if (waitingForWriter && selectedRef.current === sessionId && selection === requestRef.current) setWriteConflict(undefined)
        if (result !== 'queued') confirmFirstTurn(sessionId, Date.now())
        const current = outgoingBySession.current.get(sessionId)
        if (pending && current?.user.id === pending.user.id) {
          if (result === 'queued' || result === 'steered') publishOutgoing(sessionId, undefined)
          else {
            // A delayed stop belongs to the submitted turn, not whichever turn
            // another device happens to control when the receipt arrives.
            const deferredStop = !current.finished && current.stopping
            const canStop = !automatic || (!!submittedTurnId && selection === requestRef.current)
            publishOutgoing(sessionId, { ...current, acknowledged: true, stopping: deferredStop && canStop })
            if (deferredStop && canStop) void interrupt(sessionId, current.user.id, submittedTurnId)
            else if (deferredStop && selectedRef.current === sessionId) setSendError('尚未确认原轮次，请核对运行状态后再停止。')
          }
        }
        return result === 'queued' ? 'queued' : true
      } catch (error) {
        const current = outgoingBySession.current.get(sessionId)
        if (pending && current?.user.id === pending.user.id) publishOutgoing(sessionId, undefined)
        if (selectedRef.current === sessionId && selection === requestRef.current) {
          // A cancelled timer or an explicit writer refusal proves non-admission.
          // A generic abort, timeout or dropped transport does not.
          if (waitingForWriter && options?.signal?.aborted && error instanceof Error &&
            (error instanceof HarnessWaitCancelled || error.name === 'SessionAlreadyOwnedError' ||
              ('code' in error && error.code === 'session/writer-held'))) {
            options.onWriterCancelled?.()
            return false
          }
          if (backend === 'harness' && error instanceof Error && error.name === 'AbortError') return false
          if (backend === 'claude' && isSessionUnavailable(error)) {
            invalidateHistory(sessionId)
            setHistoryError(error instanceof Error && 'code' in error && error.code === 'ACP_WORKSPACE_UNAVAILABLE'
              ? '消息未发送，草稿已保留。请在原电脑的 Claude 中核对会话和项目。'
              : errorMessage(error))
            return false
          }
          const conflict = sessionWriteConflict(error)
          if (backend === 'claude' && conflict) {
            setSendError('消息未发送，草稿已保留。请先在 Claude 确认任务和审批已结束。若仍被占用，请关闭原会话后重试。')
            return false
          }
          setWriteConflict(conflict)
          if (conflict && !automatic && sessionBackendFromId(sessionId) === 'codex') {
            setSendError('消息尚未发送。可在「＋」里的「输入权与分支」继续操作。')
          } else if ((!conflict || automatic) && !(error instanceof CodexPromptLimitError)) setSendError(errorMessage(error))
        }
        return false
      }
    },
    [client, selectedDraft, selectedId, inputReady, messages, running, writeControl, publishOutgoing, confirmFirstTurn, interrupt, invalidateHistory],
  )

  const handleCancel = useCallback(async (): Promise<void> => {
    const sessionId = selectedRef.current
    if (!sessionId || sessionId !== selectedId || client.getState() !== 'connected') return
    const turn = outgoingBySession.current.get(sessionId)
    if (turn && !turn.finished) {
      if (turn.stopping) return
      publishOutgoing(sessionId, { ...turn, stopping: true })
      if (!turn.acknowledged) return
    }
    return interrupt(sessionId, turn?.finished ? undefined : turn?.user.id, writeControl?.turnId)
  }, [client, interrupt, publishOutgoing, selectedId, writeControl?.turnId])

  const handleSelectModel = useCallback(
    async (selection: ModelSelection): Promise<void> => {
      const sessionId = selectedRef.current
      if (sessionId === undefined) throw new Error('尚未选择会话')
      const next = await client.selectModel(sessionId, selection)
      if (selectedRef.current !== sessionId) return
      setModels(previous => previous && withSessionModel(previous, next, sessionBackendFromId(sessionId)))
    },
    [client],
  )

  const handleSelectPermission = useCallback(
    async (preset: string): Promise<void> => {
      const sessionId = selectedRef.current
      if (sessionId === undefined) throw new Error('尚未选择会话')
      await client.selectPermission(sessionId, preset)
    },
    [client],
  )

  const handleReloadModels = useCallback((): void => {
    setModelReload(attempt => attempt + 1)
  }, [])

  const handleExecuteCommand = useCallback(
    async (command: string): Promise<string> => {
      const sessionId = selectedRef.current
      if (sessionId === undefined) throw new Error('尚未选择会话')
      const result = await client.executeCommand(sessionId, command)
      if (result.kind === 'error') {
        throw new Error(result.text !== undefined && result.text !== '' ? result.text : `${command} 执行失败`)
      }
      return result.text !== undefined && result.text !== '' ? result.text : `${command} 已执行`
    },
    [client],
  )

  const handleDownloadLogs = useCallback(async (): Promise<string> => {
    if (selectedSession === undefined) throw new Error('尚未选择会话')
    const markdown = buildSessionMarkdown({ session: selectedSession, host, workspace: selectedWorkspace, messages })
    downloadMarkdown(selectedSession.title, markdown)
    return '当前会话已导出为 Markdown'
  }, [host, messages, selectedSession, selectedWorkspace])

  const handleChromeAutoHide = useCallback((hidden: boolean): void => {
    setChromeHidden(hidden && !holdChrome.current)
  }, [])

  // Switching session / screen always restores the expanded chrome.
  useLayoutEffect(() => {
    setChromeHidden(false)
  }, [selectedId, mobileScreen])

  async function closeSettings() {
    try {
      await window.desktopSettings?.close()
      return true
    } catch (error) {
      setShellError(errorMessage(error))
      return false
    }
  }

  function changeQuery(value: string) {
    setQuery(value)
    if (value.trim() !== searchTerm) setSearchFolds({})
  }

  function openMatch() {
    const session = singleMatch?.sessions[0]
    if (singleMatch && session) handleSelectGroupSession(singleMatch, session)
  }

  const mobileSearchOpen = searchOpen || query.length > 0
  async function toggleSearch() {
    if (settingsSection !== null) {
      if (!await closeSettings()) return
    } else if (mobileSearchOpen) {
      changeQuery('')
      setSearchOpen(false)
      return
    }
    setChromeHidden(false)
    setSearchOpen(true)
  }

  const toggleSidebar = (): void => {
    if (isMobile) setDrawerOpen(current => !current)
    else setSidebarCollapsed(current => !current)
  }

  const guidedSetup = settingsSection === 'setup' || settingsSection === 'join'
  const shellClass = [
    'shell',
    window.desktopChrome ? 'with-desktop-menu' : '',
    !isMobile && (guidedSetup || (sidebarCollapsed && settingsSection === null)) ? 'sidebar-collapsed' : '',
    isMobile && drawerOpen ? 'drawer-open' : '',
  ]
    .filter(Boolean)
    .join(' ')

  // A dropped connection shouldn't replace an editable Claude draft with a
  // read-only notice while the same host is negotiating its capabilities again.
  const lastWritable = lastWritableClaude.current
  const keepClaudeDraft = (checkingClaude && lastWritable && lastWritable.hostScope === hostScope && lastWritable.sessionId === selectedId) ||
    ((claude === 'desktop-text' || claude === 'acp') && unverifiedDesktop)
  const selectedReadOnly = selectedSession !== undefined && !supportsComposer && !keepClaudeDraft
  const readOnlyReason = selectedReadOnly && selectedBackend === 'claude' && checkingClaude
    ? connection === 'connected' ? '正在检查 Claude 会话的输入权限…' : '电脑未连接。重新连接后将检查 Claude 输入权限。'
    : undefined

  const writeLocked = writeConflict === 'writer-held' || writeControl?.canTakeOver === true || writeControl?.canQueue === true
  const hasWriteControl = selectedBackend === 'codex' && !!client.controlCodexSession
  const canBranch = writeLocked || (selectedBackend === 'codex' && !sending && (remoteRunning || writeConflict === 'remote-turn'))
  const composerNotice = writeConflict === 'remote-turn' ? '草稿已保留，可在本轮结束后发送。'
    : writeLocked && !writeControl?.canTakeOver && !writeControl?.canQueue ? `消息尚未发送。退出占用此会话的 ${selectedBackend === 'codex' ? 'Codex' : 'DSH'} 客户端后，可在这里重试。` : undefined
  const composerProps: ComposerProps = {
    draft: selectedDraft,
    backend: selectedBackend,
    automaticInput: selectedBackend === 'codex' && !!client.submitCodexInput,
    connected: connection === 'connected',
    hasSession: selectedSession !== undefined,
    canSend:
      connection === 'connected' && (selectedSession ? supportsComposer && inputReady
        : !selectedId && !isMobile && !!host && !switchingHostId && !creatingSession),
    disabledReason: selectedReadOnly
      ? readOnlyReason
      : connection !== 'connected'
        ? connection === 'connecting'
          ? '正在重连，可继续编辑草稿。'
          : reconnectError || '电脑已断开。可继续编辑草稿，重连后点发送。'
        : undefined,
    readOnly: selectedReadOnly,
    readOnlyReason,
    claudeAccess: selectedReadOnly && selectedBackend === 'claude' && !checkingClaude && deviceId
      ? { hostId: deviceId, mode: claude, reason: backendStatuses.find(item => item.backend === 'claude')?.reason }
      : undefined,
    running,
    observedState,
    onQueueExternal: writeControl?.canQueue && client.queueExternalCodexTurn && selectedId
      ? async (text, images) => {
        if (selectedRef.current !== selectedId) throw new Error('请选择原会话。')
        await client.queueExternalCodexTurn!(selectedId, text, images, selectedDraft.snapshot().draftId)
        if (selectedRef.current === selectedId) setSendError(undefined)
      } : undefined,
    observingTurn: selectedBackend === 'codex' && running && (writeControl?.canTakeOver === true || (!sending && !writeControl?.canRelease)),
    onSteer: writeControl?.canSteer && writeControl.turnId && observedState !== 'waitingApproval' && observedState !== 'waitingInput' && client.steerCodexTurn
      ? async (text, images) => {
        if (!selectedId || selectedRef.current !== selectedId || !writeControl.turnId || !client.steerCodexTurn) return false
        try {
          await client.steerCodexTurn(selectedId, writeControl.turnId, text, images)
          return true
        } catch (error) {
          if (selectedRef.current === selectedId) setSendError(errorMessage(error, '追加失败，草稿已保留。'))
          return false
        }
      } : undefined,
    error: sendError,
    placeholder: selectedBackend === 'claude' && claude === 'desktop-text' ? '给 Claude 发消息…' : undefined,
    notice: composerNotice ?? (limitedDesktop && !historyError && !running
      ? `列表只显示最近 ${selectedWorkspace?.sessionListLimit} 条会话。请在原电脑的 Claude 中打开这条会话后重试。`
      : selectedBackend === 'claude' && claude === 'desktop-text' ? '仅支持文字续聊，不能使用工具。' : undefined),
    blockedInput: writeLocked ? (hasWriteControl && writeControl?.status !== 'unsupported' ? 'acquire' : 'retry') : undefined,
    writeControl,
    onControlSession: hasWriteControl && settingsSection === null && !(isMobile && drawerOpen) && !selectedReadOnly
      ? async (action, turnId, signal): Promise<CodexWriteControlResult> => {
        const id = selectedId
        const selection = requestRef.current
        if (!id || selectedRef.current !== id || !client.controlCodexSession || client.getState() !== 'connected') {
          throw new Error('电脑连接已断开，请重连后再试。')
        }
        const result = await client.controlCodexSession(id, action, turnId, signal)
        signal?.throwIfAborted()
        if (requestRef.current !== selection || selectedRef.current !== id || client.getState() !== 'connected') return result
        setWriteControl(result)
        if (result.canRelease) {
          setWriteConflict(undefined)
          setSendError(undefined)
        }
        if ((result.status === 'external' || result.status === 'busy') && !result.canRelease && !result.canQueue && !result.canTakeOver) {
          setWriteConflict('writer-held')
        }
        if (result.status === 'stopping') {
          const turn = outgoingBySession.current.get(id)
          if (turn && !turn.finished) publishOutgoing(id, { ...turn, stopping: true })
        }
        if (result.status === 'ready' || result.status === 'released') {
          setWriteConflict(undefined)
          setSendError(undefined)
          setAwaitingSync(false)
          setObservedState('idle')
          finishOutgoing(id)
          setSessions(previous => previous.map(item => item.sessionId === id ? { ...item, running: false } : item))
        }
        return result
      } : undefined,
    onHandoffHarness: selectedBackend === 'harness' && selectedSession && host && !switchingHostId ? () => {
      if (selectedRef.current === selectedSession.sessionId && client.getState() === 'connected') {
        setHandoffSession(selectedSession)
      }
    } : undefined,
    onForkLockedSession: canBranch && client.forkSession ? async () => {
      const source = selectedRef.current
      const selection = requestRef.current
      if (!source || source !== selectedId || !client.forkSession) return
      const backend = sessionBackendFromId(source)
      if (!host || switchingHostId || client.getState() !== 'connected') return
      const moveDraft = drafts.prepareFork(host, source)
      // Back to the mobile list and back into this same chat keeps the original
      // subscription, but cancels the earlier intent to move to a branch.
      const navigation = projectNavigation.current
      const current = () => requestRef.current === selection && navigation === projectNavigation.current &&
        selectedRef.current === source && client.getState() === 'connected'
      const fork = await client.forkSession(source)
      if (!current()) return
      if (sessionBackendFromId(fork) !== backend) throw new Error('主机返回的分支与当前服务不符，草稿已保留。')
      await refreshCatalog.current?.(backend)
      if (current()) {
        moveDraft(fork)
        // The fork can exist before the next catalog snapshot includes it.
        if (selectedSession) setSessions(previous => previous.some(item => item.sessionId === fork) ? previous : [
          { ...selectedSession, sessionId: fork, running: false, updatedAt: Date.now() }, ...previous,
        ])
        await selectSession(fork)
      }
    } : undefined,
    models,
    modelsLoading,
    modelsError,
    onReloadModels: handleReloadModels,
    permission,
    onSend: handleSend,
    onCancel: handleCancel,
    onSelectModel: supportsModels ? handleSelectModel : undefined,
    onSelectPermission: handleSelectPermission,
    onNewSession: handleNewSession,
    canCreateSession: !selectedSession || selectedBackend !== 'claude' || claude === 'acp',
    newSessionBusy: creatingSession,
    onExecuteCommand: handleExecuteCommand,
    onDownloadLogs: handleDownloadLogs,
    ...messageCounts,
    usage,
    client,
    sessionId: selectedSession?.sessionId,
    messages,
  }

  const settings = window.desktopSettings
  const settingsVisible = settingsSection !== null
  const quotaHost = connection === 'connected' && !switchingHostId ? host : undefined
  const sessionListOpen = !settingsVisible && (isMobile ? drawerOpen : !sidebarCollapsed)
  const hideToolbar = chromeHidden && connection === 'connected' && !settingsVisible && !pickerOpen
  async function openHostPicker(mode?: 'session-scope' | 'sidebar') {
    setChromeHidden(false)
    setDrawerOpen(false)
    if (settingsVisible && settings) {
      if (!await closeSettings()) return
      if (pickerOpen) {
        requestAnimationFrame(() => document.querySelector<HTMLElement>('.host-picker-dropdown, .server-connect-dropdown input')?.focus({ preventScroll: true }))
        return
      }
    }
    onOpenHostPicker(mode)
  }
  const setFolds = searchTerm ? setSearchFolds : setCollapsedGroups
  async function organizeSession(session: SessionInfo, action: 'pin' | 'archive' | 'restore', undo = false) {
    if (organizingRef.current || !host || switchingHostId) return
    const id = session.sessionId
    // Device-local archives may only retain a title. Keep the project, time and
    // pin of the row we just removed so undo can restore its exact position.
    const change: ArchiveChange | undefined = action === 'pin' ? undefined : {
      session: action === 'restore' && archiveChange?.session.sessionId === id
        ? { ...archiveChange.session, ...session, title: session.title === id ? archiveChange.session.title : session.title }
        : session,
      archived: action === 'archive', undo, status: 'pending',
      keyboard: !!document.activeElement?.matches(':focus-visible'),
    }
    const operation = { change }
    organizingRef.current = operation
    setOrganizing(true)
    if (change) setArchiveChange(change)
    try {
      if (client.getState() !== 'connected') throw new Error('请连接电脑后重试。')
      // Restored rows may have started running since the undo control appeared.
      if (action === 'archive' && (liveSession?.sessionId === id
        ? liveSession.state !== 'idle' : latestSessions.current.find(row => row.sessionId === id)?.running)) {
        throw new Error('这条会话正在运行，请在本轮结束后归档。')
      }
      if (change) await client.setSessionArchived(id, change.archived)
      else await client.setSessionPinned(id, !session.pinned)
      if (organizingRef.current !== operation) return
      if (action === 'archive') {
        unindexed.delete(id)
        const turn = outgoingBySession.current.get(id)
        if (turn?.acknowledged && turn.finished) outgoingBySession.current.delete(id)
        activity.read(host.deviceId, id)
        if (selectedRef.current === id) clearSession()
      }
      setSessions(rows => change ? applyArchiveChange(rows, change)
        : rows.map(row => row.sessionId === id ? { ...row, pinned: !session.pinned } : row))
      if (change) {
        setArchiveChange({ ...change, status: 'success' })
        // Supersede any pre-write read now. A slow refresh must not block undo.
        void refreshCatalog.current?.(backendOf(session))
      } else await refreshCatalog.current?.(backendOf(session))
    } catch (reason) {
      if (organizingRef.current !== operation) return
      if (change) {
        setArchiveChange({ ...change, status: 'failure', error: errorMessage(reason) })
        // Replace a poll that may have been ignored during the write.
        void refreshCatalog.current?.(backendOf(session))
      } else setShellError(errorMessage(reason))
    } finally {
      if (organizingRef.current === operation) {
        organizingRef.current = undefined
        setOrganizing(false)
      }
    }
  }
  const archiveNotice = archiveChange && <ArchiveNotice change={archiveChange} onDismiss={dismissArchiveNotice}
    disabled={organizing || !!switchingHostId || connection !== 'connected'}
    onUndo={() => {
      const archive = archiveChange.status === 'failure' ? archiveChange.archived : !archiveChange.archived
      void organizeSession(archiveChange.session, archive ? 'archive' : 'restore', true)
    }} />
  const listFolds = {
    query: searchTerm,
    scope: directoryScope, selectedHostId: host?.deviceId,
    pages: directory.scope === directoryScope ? directory.pages : {}, loadMore,
    expanded: expandedProjects,
    toggleExpanded: (key: string) => setExpandedProjects(current => ({ ...current, [key]: !current[key] })),
    collapsed: searchTerm ? searchFolds : collapsedGroups,
    toggle: (key: string) => setFolds(current => ({ ...current, [key]: !current[key] })),
  }
  const localDshCandidate = selectedSession && selectedBackend === 'harness' && !settingsVisible && (!isMobile || screen === 'chat') &&
    connection === 'connected' && !switchingHostId && backendStatuses.some(status => status.backend === 'harness' && status.available)
  const sharedDshWindow = useSharedDshWindow(localDshCandidate ? host?.deviceId : undefined, setShellError)
  const showDesktopSetup = !isMobile && sessionListOpen && connection === 'connected' && !switchingHostId &&
    (hostFilter === 'all' || hostFilter === deviceId) && visibleSources.includes('claude') &&
    matchesClaudeDesktop(searchTerm) && !claudeCatalog?.some(row => row.claudeDesktop)
  const sidebar = (
    <Sidebar
      syncStatus={catalogStatusLabel}
      shortcuts={!isMobile && account && <>
        <button type="button" className="computer-switch" data-testid="computer-switch" aria-haspopup="dialog"
          aria-expanded={pickerOpen} title={host?.name} onClick={() => void openHostPicker('sidebar')}>
          <IconMonitor size={16}/><span>{host?.name || '我的电脑'}</span><small>{host ? '切换电脑' : '选择电脑'}</small>
        </button>
        {hostShortcuts.some(item => item.deviceId !== deviceId) && <div className="host-shortcuts" role="group" aria-label="快速切换电脑">
        <button type="button" aria-pressed={hostFilter === 'all'} disabled={!!switchingHostId}
          onClick={() => onQuickSwitch()}>全部</button>
        {hostShortcuts.map(item => <button type="button" key={item.deviceId} data-host-id={item.deviceId}
          title={item.name} aria-label={'切换到 ' + item.name} aria-pressed={hostFilter === item.deviceId}
          aria-current={item.deviceId === deviceId ? 'true' : undefined} disabled={!!switchingHostId}
          onClick={() => onQuickSwitch(item)}><span>{item.name}</span></button>)}
        </div>}
      </>}
      wide={isMobile ? undefined : {
        selectedHostId: host?.deviceId, connected: connection === 'connected' && !switchingHostId,
        pending: organizing, searching: !!searchTerm,
        sharedDshWindow,
        togglePin: session => { void organizeSession(session, 'pin') },
        archive: session => { void organizeSession(session, 'archive') },
      }}
      onShowArchive={() => setArchiveOpen(true)}
      showSettingsHeading={settingsVisible && !guidedSetup && !isMobile}
      showConnectionFooter={isMobile}
      searchField={!isMobile && !settingsVisible && <>
        <SessionSearch inputRef={searchInput} query={query} onQueryChange={changeQuery} onOpenMatch={singleMatch ? openMatch : undefined} />
        {showDesktopSetup && deviceId && <ClaudeDesktopSetup key={hostScope} hostId={deviceId}
          checked={claudeCatalog !== undefined} onError={setShellError} />}
      </>}
      inert={guidedSetup || (isMobile ? settingsVisible || !drawerOpen : !settingsVisible && sidebarCollapsed)}
      folds={listFolds}
      projectActions={projectActions}
      sourceNotices={sourceNotices}
      searchEmptyText={searchEmptyText}
      host={host}
      connection={connection}
      onReconnectHost={onReconnectHost}
      isMock={isMock}
      groups={groups}
      loading={busyCatalog}
      selectedSessionId={selectedId}
      liveSession={liveSession}
      unreadSessions={unreadSessions}
      showHost={showHostLabel}
      creatingSession={creatingSession}
      onSelectSession={handleSelectGroupSession}
      onNewSession={() => {
        setDrawerOpen(false)
        void handleNewSession().catch(() => undefined)
      }}
      onCloseDrawer={() => setDrawerOpen(false)}
    />
  )

  return (
    <div ref={shellViewport} className={shellClass} data-testid="app-shell" data-mock={isMock ? 'true' : 'false'} data-settings-visible={settingsVisible || undefined}>
      {handoffSession && handoffSession.sessionId === selectedId && host && connection === 'connected' && !switchingHostId &&
        <HarnessHandoffDialog client={client} host={host} hosts={hosts} onClose={() => setHandoffSession(undefined)}
          onChoose={target => {
            setHandoffSession(undefined)
            if (selectedRef.current === handoffSession.sessionId && client.getState() === 'connected') {
              onHandoffHarness(target, handoffSession)
            }
          }} />}
      {archiveOpen && host && connection === 'connected' && <ArchivedSessionsDialog
        client={client} hostName={host.name}
        change={archiveChange} notice={archiveNotice}
        sources={visibleSources}
        initialSource={archiveChange?.archived && archiveChange.status === 'success'
          ? backendOf(archiveChange.session) : selectedSession?.backend ?? 'codex'}
        onClose={() => setArchiveOpen(false)} onRestore={session => organizeSession(session, 'restore')} />}
      {createDialogOpen && host && connection === 'connected' && <CreateSessionDialog key={hostScope} hostId={host.deviceId}
        hostName={host.name} statuses={backendStatuses} visibleSources={visibleSources} workspaces={workspaces}
        currentWorkspace={selectedWorkspace} currentBackend={selectedSession?.backend} claudeMode={claude}
        onCreate={createChosenSession} onClose={() => setCreateDialogOpen(false)} />}
      {window.desktopChrome && <DesktopMenuBar
        section={settingsSection}
        sessionId={isMobile && screen === 'sessions' ? undefined : selectedId}
        sessions={sessions}
        sidebarExpanded={isMobile ? drawerOpen : settingsVisible || !sidebarCollapsed}
        toggleSidebar={() => { if (settingsVisible) void settings?.close(); toggleSidebar() }}
        showSession={id => {
          if (id === undefined) {
            if (isMobile) setMobileScreen('sessions')
            else if (selectedRef.current !== undefined) clearSession()
          } else {
            setMobileScreen('chat')
            if (id !== selectedRef.current) void selectSession(id)
          }
        }}
        onError={error => setShellError(errorMessage(error))}
      />}
      {(settings || !isMobile) && <nav className="desktop-rail" aria-label="工作区功能">
        <button type="button" className="rail-button rail-chat" aria-current={!settingsVisible ? 'page' : undefined}
          aria-expanded={sessionListOpen} aria-controls="workspace-sidebar"
          data-testid={!isMobile && !window.desktopChrome ? 'sidebar-toggle' : undefined}
          title={settingsVisible ? '返回会话' : sessionListOpen ? '收起会话列表' : '展开会话列表'}
          onClick={() => { if (settingsVisible) void settings?.close(); else toggleSidebar() }}>
          <IconMessageSquare size={19}/><span className="sr-only">会话</span>
        </button>
        <div className="rail-bottom">
          {window.desktopChrome?.onUpdate && <DesktopUpdateButton onError={error => setShellError(errorMessage(error))} />}
          {!isMobile && <>
            <ThemeToggle placement="rail" theme={theme} />
            <HostQuotaButton key={JSON.stringify([account?.serverUrl, account?.account, quotaHost?.deviceId])}
              client={client} hostName={quotaHost?.name} beforeOpen={settingsVisible ? closeSettings : undefined} />
            <HostMenuButton placement="rail" label="我的电脑" connection={host || onReconnectHost ? connection : 'idle'}
              description={host ? '切换电脑，' + (connection === 'connected' ? '正在使用 ' : '') + host.name : account ? '我的电脑' : '登录 XW Code'}
              open={pickerOpen && !settingsVisible} busy={switchingHostId !== undefined} onClick={() => void openHostPicker()} />
          </>}
          <ServerConnectionStatus health={serverHealth} serviceSelected={settingsSection === 'network'}
            beforeOpen={settingsVisible ? closeSettings : undefined} />
          <AccountMenu placement="rail" client={client} account={account} theme={theme} host={host} isMock={isMock}
            settingsSelected={settingsVisible && settingsSection !== 'network'} beforeOpen={settingsVisible ? closeSettings : undefined}
            onOpenHostPicker={openHostPicker} onDisconnect={onDisconnect} onLogout={onLogout} />
        </div>
      </nav>}
      {sidebar}
      {isMobile ? <div className="scrim" aria-hidden="true" onClick={() => setDrawerOpen(false)} /> : null}

      <div className="shell-main" inert={isMobile && drawerOpen && !settingsVisible}>
        <div
          className={hideToolbar ? 'topbar-wrap autohide-hidden' : 'topbar-wrap'}
          data-testid={isMobile && screen === 'sessions' ? 'sessions-topbar-autohide' : 'header-autohide'}
          data-hidden={hideToolbar ? 'true' : 'false'}
          onClickCapture={event => {
            const target = event.target
            if (settingsVisible && target instanceof Element && target.closest('button, input') && !target.closest('.theme-btn, [data-testid=host-menu]')) void settings?.close()
          }}
        >
          <Topbar
            client={client}
            settingsVisible={settingsVisible}
            isMobile={isMobile}
            screen={screen}
            host={host}
            pickerOpen={pickerOpen}
            connection={connection}
            serverHealth={serverHealth}
            session={selectedSession}
            sharedDshWindow={sharedDshWindow}
            continuation={host && selectedId && selectedSession && !switchingHostId &&
              (selectedBackend === 'claude' || selectedBackend === 'codex' || selectedBackend === 'harness') &&
              <NativeContinuation key={JSON.stringify([hostScope, selectedId, selectedSession.claudeDesktop, claude])}
                sessionId={selectedId} host={host} claudeDesktop={selectedSession.claudeDesktop}
                cwd={selectedSession.cwd ?? selectedWorkspace?.path} pending={!!releasingClaude}
                busy={running || liveState === 'waitingApproval' || liveState === 'waitingInput'}
                onRelease={claudeReady && client.releaseClaudeForDesktop && connection === 'connected' &&
                  (selectedSession.claudeDesktop || messageCounts.turnCount) ? releaseClaude : undefined} />}
            syncStatus={connection !== 'connected' ? (cachedPreview || messages.length ? '离线缓存' : '等待连接')
              : historyError ? '同步失败' : historySync === 'retrying' ? '等待重试'
              : historyLoading || cachedPreview || (historySync === 'updating' && syncIndicator !== 'current') ? '同步中' : '已同步'}
            workspace={selectedWorkspace}
            account={account}
            theme={theme}
            isMock={isMock}
            switchingHostId={switchingHostId}
            searchOpen={mobileSearchOpen}
            onOpenMatch={singleMatch ? openMatch : undefined}
            query={query}
            onToggleSidebar={toggleSidebar}
            onBack={() => setMobileScreen('sessions')}
            onShowArchive={() => setArchiveOpen(true)}
            onToggleSearch={() => void toggleSearch()}
            onQueryChange={value => {
              setSearchOpen(true)
              changeQuery(value)
            }}
            scopeLabel={showHostLabel ? '全部电脑' : host?.name}
            onOpenHostPicker={openHostPicker}
            onDisconnect={onDisconnect}
            onLogout={onLogout}
          />
        </div>

        {showInstallNotice && <PwaInstallAction placement="workspace" />}
        {window.desktopLocalHost && host && onReconnectHost && (connection === 'error' || connection === 'disconnected') &&
          <div className="banner-error" role="alert">
            <IconAlertCircle size={15} />
            <span>{reconnectError || '本机会话服务已断开。重连后可继续使用本机。'}</span>
            <button type="button" className="connection-retry" data-testid="local-host-retry" onClick={onReconnectHost}>重试</button>
          </div>}
        {switchError !== undefined ? (
          <div className="banner-error banner-dismissable" role="alert" data-testid="switch-error">
            <IconAlertCircle size={15} />
            <span>{switchError}</span>
            <button
              type="button"
              className="banner-dismiss"
              title="关闭"
              aria-label="关闭提示"
              onClick={onDismissSwitchError}
            >
              <IconX size={14} />
            </button>
          </div>
        ) : null}

        {!archiveOpen && archiveNotice}
        {shellError !== undefined ? (
          <div className="banner-error banner-dismissable" role="alert" data-testid="shell-error">
            <IconAlertCircle size={15} />
            <span>{shellError}</span>
            <button
              type="button"
              className="banner-dismiss"
              title="关闭"
              aria-label="关闭提示"
              onClick={() => setShellError(undefined)}
            >
              <IconX size={14} />
            </button>
          </div>
        ) : null}

        {!host && window.desktopLocalHost ? (
          <div className="computer-start">
            <section>
              <h1>使用这台电脑</h1>
              {connection === 'connecting' ? <p role="status">正在启动本机会话服务…</p> : <>
                <p role="alert">{reconnectError || '暂时无法打开本机会话，请重试。'}</p>
                <button type="button" className="btn-primary" data-testid="local-host-retry" onClick={onReconnectHost}>重试</button>
                <button type="button" className="start-link" onClick={() => void settings?.open('tools').catch(() =>
                  setShellError('无法打开「应用与维护」，请重试。'))}>检查应用与维护</button>
              </>}
            </section>
          </div>
        ) : !host && !switchingHostId && !onReconnectHost ? (
          <ComputerStart signedIn={!!account} settingsSection={settingsSection} guide={location.hash === '#setup'} onOpen={() => void openHostPicker()} />
        ) : isMobile && screen === 'sessions' ? (
          <SessionsScreen
            listPosition={listPosition}
            scope={directoryScope}
            syncStatus={catalogStatusLabel}
            selectedHostId={deviceId}
            searching={!!searchTerm}
            folds={listFolds}
            projectActions={projectActions}
            sourceNotices={sourceNotices}
            groups={groups}
            loading={busyCatalog}
            selectedSessionId={selectedId}
            liveSession={liveSession}
            unreadSessions={unreadSessions}
            showHost={showHostLabel}
            searchEmptyText={searchEmptyText}
            creatingSession={creatingSession}
            onChromeAutoHide={handleChromeAutoHide}
            onSelect={handleSelectGroupSession}
            onNewSession={() => void handleNewSession()}
          />
        ) : (
          <section className="chat-screen" data-testid="chat-screen">
            <ChatView
              key={hostScope}
              atBottom={followingLatest}
              setAtBottom={setFollowingLatest}
              unread={selectedUnread}
              recentSessions={recentSessions}
              onOpenRecent={id => {
                const session = recentSessions.find(row => row.sessionId === id)
                if (deviceId && session) handleSelectGroupSession({ hostId: deviceId }, session)
              }}
              client={client}
              session={selectedSession}
              backend={selectedBackend}
              workspace={selectedWorkspace}
              messages={visibleMessages}
              liveAssistantId={streamIdRef.current ?? undefined}
              outgoing={sending ? outgoing : undefined}
              awaitingSync={!sending && (observedState === undefined || observedState === 'unknown' && awaitingSync === 'pending') && awaitingSync}
              historyLoading={historyLoading}
              historyError={historyError}
              cachedPreview={cachedPreview}
              onRetryHistory={() => { if (selectedId) void selectSession(selectedId, 'retry') }}
              running={running}
              connection={connection}
              sendError={sendError}
              composer={composerProps}
              onChromeAutoHide={handleChromeAutoHide}
              onSend={handleSend}
              onCancel={handleCancel}
            />
          </section>
        )}
      </div>
    </div>
  )
}
