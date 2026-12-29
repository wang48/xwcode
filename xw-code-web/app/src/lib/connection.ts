/**
 * One authenticated Remote connection: WebRTC or Relay (`AdaptiveTransport`)
 * -> Noise IK (`SecureTransport`) -> `RemoteClientCore` -> feature probe ->
 * `HarnessAlphaClient` (Typert Remote).
 */
import {
  AgentAcpClient,
  CodexRemoteClient,
  codexClipboardDataUrl,
  codexClipboardMediaType,
  codexObservedState,
  codexPermissionMode,
  codexUsageLimit,
  type CodexObservedState,
  createCodexTimelineState,
  reduceCodexTimelineFrame,
  type CodexStream,
  type DisplayHistoryItem,
  HarnessAlphaClient,
  RemoteClientCore,
  RemoteTypertGateway,
  probeRemoteHostFeatures,
  supportsStandaloneHost,
  projectCodexModel,
  projectCodexThread,
  type HarnessClientFrame,
  type HarnessHistoryEntry,
  type HarnessRemoteSession,
  type RemoteHostFeatures,
} from '@dsh-remote/client-core'
import type { AdaptiveTransport } from '@dsh-remote/webrtc'
import { authorizationFailure, connectHostTransport, hostConnectionDetails } from './host-transport.js'
import appPackage from '../../package.json' with { type: 'json' }
import { codexAccountQuota, dshAccountQuota, isDshQuotaFailure } from './account-quota.js'
import { AccountQuotaCache } from './account-quota-cache.js'
import { dshAdapterFailure } from './turn-failure.js'
import { canContinueClaude, claudeMode, readHostRuntimeCapabilities, sameClaudeDesktopSession } from './host-runtime-capabilities.js'
import { isBackgroundBrowserTab } from './page-visibility.js'
import {
  type AcpAgentBackend,
  acpEventsToMessages,
  acpHistoryEntries,
  acpSessionInfo,
  agentBackendsFromFeatures,
  agentCwdWorkspaceId,
  agentCwdWorkspacePath,
  codexCatalog,
  codexModelSelection,
  codexPathKey,
  codexSessionInfo,
  codexHistoryMessages,
  codexItemsToMessages,
  foldAgentHistory,
  mergeAgentCatalogs,
  resolveCreateBackend,
  sessionBackendFromId,
  splitAgentSessionId,
} from './agent-backends.js'
import { CodexPromptLimitError, usageLimitMessage } from './codex-usage-limit.js'
import { ClaudeSession } from './claude-session.js'
import { harnessPathKey, sendHarnessInput } from './harness-input.js'
import { executeHostCommand } from './commands.js'
import { composeContextBreakdown, foldSurfaceRecords, priceSurfacePage, type SurfaceRecord } from './context-estimate.js'
import { historyBytes, sameSnapshot, trimHistory } from './history-memory.js'
import { MuxFrameMapper } from './events.js'
import { isSessionUnavailable, sessionWriteConflict, toReadableError } from './errors.js'
import { foldHistory } from './fold-history.js'
import { dshUserMessageText } from './message-fields.js'
import { executeHostFileRead, executeHostListDir } from './host-files.js'
import { foldHistoryStats, mergeSessionStats } from './history-stats.js'
import { parseReplies } from './codex-question-envelope.js'
import { randomUuid, type DeviceIdentity } from './identity.js'
import { SessionPreferences } from './session-preferences.js'
import { sha256 } from '@noble/hashes/sha256'
import { bytesToHex } from '@noble/hashes/utils'
import { SecureTransport } from './secure-transport.js'
import { DesktopTransport, desktopDevice } from './desktop-transport.js'
import { createdSessionInfo, harnessTitle, toCodexModelOptions, toModelSelection, toSessionModels, withSessionModel } from './session-models.js'
import { withFrameTransfers } from './transfer-core.js'
import {
  codexSessionUsage,
  latestUsageContextTokens,
  readContextPressure,
  readModelContextWindow,
  readModelSelection,
  readSessionStats,
  usageFromParts,
} from './usage.js'
import type {
  AccountQuota,
  AccountQuotaBackend,
  AccountQuotaOptions,
  AgentBackend,
  AgentBackendStatus,
  ChatEvent,
  ChatMessage,
  CodexQuestionRequest,
  CodexWriteControl,
  CodexInputResult,
  CodexFollowUpBehavior,
  CodexQueueAction,
  CodexQueueEdit,
  CodexQueueSnapshot,
  CodexWriteControlResult,
  CommandResult,
  ConnectionState,
  ContextBreakdown,
  CreateSessionOptions,
  HistoryPreviewOptions,
  HistoryStats,
  HostFileRead,
  ModelSelection,
  PermissionPreset,
  PromptImage,
  PromptOptions,
  ImageReference,
  ReadFileOptions,
  RemoteHostInfo,
  RemoteUsage,
  SessionInfo,
  SessionCatalog,
  SessionModels,
  SessionModelOptions,
  ModelOption,
  WorkspaceEntry,
  WorkspaceInfo,
} from './types.js'
import { MAX_PROMPT_IMAGE_BYTES, PROMPT_IMAGE_TYPES } from './types.js'

/** Client-wide RPC deadline; the Host-side Typert call budget is 30s. */
const RPC_TIMEOUT_MS = 45_000
const DEFAULT_HISTORY_LIMIT = 60
const MAX_HISTORY_LIMIT = 500
const CODEX_MODEL_CATALOG_TTL_MS = 60_000
/** Paging for the on-demand context breakdown (unary `session/page` calls). */
const CONTEXT_BREAKDOWN_PAGE_SIZE = 200
const CONTEXT_BREAKDOWN_MAX_PAGES = 30
const CONTEXT_BREAKDOWN_TTL_MS = 5 * 60_000
const CLIENT_VERSION = '0.5.21-web'

export interface RemoteConnectionOptions {
  local?: never
  serverUrl: string
  account: string
  identity: DeviceIdentity
  host: RemoteHostInfo
  accessToken: string
  clientGroup?: string
  forceRelay?: boolean
  /** Called by the transport on control-channel recovery to rotate the token. */
  refreshAccessToken?: () => Promise<string>
  onEvent: (event: ChatEvent) => void
  onState: (state: ConnectionState, error?: Error) => void
}

type DesktopConnectionOptions = Pick<RemoteConnectionOptions, 'serverUrl' | 'account' | 'host' | 'onState' | 'onEvent'> &
  { local: DesktopLocalHost }

interface HistorySnapshot {
  messages: ChatMessage[]
  limit: number
  /** Metadata of an idle Codex thread whose host supplied a journal revision. */
  idleCodexMetadata?: string
  /** Digest of the projected rows, scoped to this exact cached selection. */
  codexItemsRevision?: string
  /** Restored with an unchanged idle transcript on older hosts without thread/list settings. */
  codexModel?: ModelSelection
  bytes?: number
  surface?: SurfaceRecord[]
  hasMore?: boolean
  /** Earliest event seq in the window; paging backwards starts here. */
  earliestSeq?: number
}

interface ContextBreakdownCacheEntry {
  value: ContextBreakdown | undefined
  expiresAt: number
}

interface ModelWindowCacheEntry {
  selection?: ModelSelection
  contextWindow?: number
}

export class RemoteConnection {
  private core?: RemoteClientCore
  private alpha?: HarnessAlphaClient
  private transport?: AdaptiveTransport | DesktopTransport
  private connecting?: AbortController
  private features?: RemoteHostFeatures
  private codexReadyTimer?: ReturnType<typeof setTimeout>
  private codexReadyProbe?: Promise<void>
  private readonly mapper = new MuxFrameMapper()
  private state: ConnectionState = 'idle'
  private closedByUser = false
  private codexStream?: CodexStream
  private question?: CodexQuestionRequest
  private claudeSession?: ClaudeSession
  private selectedClaudeDesktop?: SessionInfo
  private readonly claudeSubmitting = new WeakSet<ClaudeSession>()
  private readonly claudePermissions = new Set<string>()
  private claudeBackground = new Map<string, ClaudeSession>()
  private newClaudeSessions = new Set<string>()
  private ownedClaudeSessions = new Set<string>()
  private lastClaudeFailure = new Map<string, ChatMessage>()
  private codexSubscriptionNotice?: ChatMessage
  private readonly codexModels = new Map<string, ModelSelection>()
  // Options belong to this authenticated host connection. Never share thread
  // selections, permission presets or service tier choices between sessions.
  private codexModelCatalog?: { models: ModelOption[]; fetchedAt: number }
  private codexModelRequest?: Promise<ModelOption[]>
  // An RPC can reject a prompt before Codex records a turn. Keep that
  // attempt's notice until a subsequent prompt is accepted on this host.
  private readonly rejectedCodexPrompts = new Map<string, ChatMessage>()
  private readonly newCodexThreads = new Set<string>()
  private selectionGeneration = 0
  private historyController?: AbortController
  private historyModel?: { sessionId: string; current?: ModelSelection }
  private codexPermission?: { sessionId: string; preset: string | undefined }
  private permissionNotification = 0
  private currentSessionId?: string
  private readonly historyCache = new Map<string, HistorySnapshot>()
  private readonly accountQuotas = new AccountQuotaCache(
    backend => this.readAccountQuota(backend),
    (backend, value) => this.options.onEvent({ type: 'quota-updated', backend, value }),
  )
  /** Model selection/context window per session (avoids a catalog RPC per usage poll). */
  private readonly modelWindowCache = new Map<string, ModelWindowCacheEntry>()
  /** Entry identity tracks live updates during a history read, even if the count repeats. */
  private readonly usageContextCache = new Map<string, { tokens: number }>()
  private readonly codexUsage = new Map<string, RemoteUsage>()
  private lastWriteControl?: CodexWriteControl
  private readonly pendingInputIds = new Map<string, string>()
  private readonly harnessSubmissions = new Map<string, AbortController>()
  private observedCodexState?: CodexObservedState
  private writeControlVersion = 0
  private pendingWriteControls = new Map<string, Promise<CodexWriteControlResult>>()
  private liveTurnVersion = 0
  private lastTerminalCodexTurn?: { sessionId: string; turnId: string }
  /** Folded history statistics per session (model/tool time, TTFT, breakdown). */
  private readonly historyStatsCache = new Map<string, HistoryStats>()
  /** On-demand context breakdown cache (5 minute TTL, `undefined` included). */
  private readonly contextBreakdownCache = new Map<string, ContextBreakdownCacheEntry>()
  private readonly catalogRequests = new Map<AgentBackend, Promise<SessionCatalog>>()
  private readonly unsupportedCodexTails = new Set<'indexed' | 'native'>()
  private refreshCodexSelection?: () => void
  private readonly lastCatalogs = new Map<AgentBackend, SessionCatalog>()
  private readonly harnessTitles = new Map<string, { title: string; seq?: number; arrival: number }>()
  private titleArrival = 0
  private codexCatalogCache?: {
    head: string
    membership: string
    refreshedAt: number
    projects: Record<string, unknown>[]
    catalog: SessionCatalog
  }
  private codexCatalogVersion = 0
  /** Last turn started per Codex thread (needed for `turn/interrupt`). */
  private readonly codexTurnByThread = new Map<string, string>()
  /** Subagent sessions returned by `session/list` but not user-addressable. */
  private readonly hiddenSessionIds = new Set<string>()

  private readonly sidebarPreferences: SessionPreferences

  constructor(private readonly options: RemoteConnectionOptions | DesktopConnectionOptions) {
    this.sidebarPreferences = new SessionPreferences(options.serverUrl, options.account, options.host)
  }

  getState(): ConnectionState {
    return this.state
  }

  hostRuntimeCapabilities() {
    if (this.state !== 'connected' || !this.core || !this.features || this.closedByUser) return undefined
    return readHostRuntimeCapabilities(this.options.host.deviceId, this.features.capabilities)
  }

  async connectionDetails() {
    const transport = this.transport
    if (!transport || transport instanceof DesktopTransport || this.state !== 'connected' || this.closedByUser) return
    const details = await hostConnectionDetails(transport, this.options.host.deviceId)
    if (transport === this.transport && !this.closedByUser) return details
  }

  cancelConnecting(): void {
    if (!this.connecting || this.state !== 'connecting') return
    this.closedByUser = true
    this.connecting.abort()
    // After carrier selection, the Noise handshake and feature probe also
    // need to settle immediately, without waiting for their own deadlines.
    void this.transport?.close()
  }

  async connect(): Promise<void> {
    if (this.core || this.connecting) return
    const attempt = this.connecting = new AbortController()
    this.accountQuotas.clear()
    this.unsupportedCodexTails.clear()
    this.closedByUser = false
    this.setState('connecting')
    const { host } = this.options
    let core: RemoteClientCore | undefined
    try {
      if (this.options.local) {
        this.transport = new DesktopTransport(this.options.local)
        core = new RemoteClientCore(this.transport, RPC_TIMEOUT_MS)
      } else {
        const transport = await connectHostTransport(this.options, attempt.signal)
        // Never reopen a carrier lost before the secure handshake.
        if (attempt.signal.aborted || !transport.getStats().connected) {
          await transport.close()
          throw new Error('The remote connection closed during initialization.')
        }
        this.transport = transport
        core = new RemoteClientCore(new SecureTransport(transport, this.options.identity, host), RPC_TIMEOUT_MS)
      }
      this.core = core
      core.onEvent(event => {
        if (this.core !== core || !isRecord(event.data)) return
        const backend = event.data.backend
        if (event.event === 'xw.accountQuota.changed' && backend === 'codex') this.invalidateAccountQuota(backend)
        if (event.event === 'xw.catalog.changed' && (backend === 'codex' || backend === 'harness')) this.options.onEvent({ type: 'catalog/changed', backend })
      })
      let closed: Error | undefined
      const disconnected = new Promise<never>((_, reject) => {
        core!.onClose(error => {
          if (this.connecting !== attempt || this.state !== 'connecting') return this.handleCoreClose(core!, error)
          closed = error ?? new Error('The remote connection closed during initialization.')
          reject(closed)
        })
      })
      try {
        await Promise.race([core.connect(), disconnected])
      } catch (error) {
        // With the carrier still up, only Noise ran here. Fail closed on a
        // malformed handshake or pin mismatch, never retry it on another path.
        if (!this.options.local && !closed && this.transport?.getStats().connected && !(error instanceof Error && /timed out/i.test(error.message))) {
          throw new Error('Host identity mismatch.')
        }
        throw closed ?? error
      }
      const features = await Promise.race([probeRemoteHostFeatures(core, host.clientVersion), disconnected])
      if (closed) throw closed
      attempt.signal.throwIfAborted()
      this.features = features
      if (!features.remoteGateway) {
        if (!supportsStandaloneHost(features.capabilities)) {
          throw new Error('This Host does not support the Typert Remote protocol. Update the ds-harness-remote plugin on the Host.')
        }
        // Standalone Hosts can have an empty catalog. Never start Harness for them.
        this.alpha = undefined
        if (this.core !== core) throw new Error('The remote connection closed during initialization.')
        this.setState('connected')
        return
      }
      // Oversized stream items arrive as chunked transfer markers on Hosts that
      // advertise frame transfers; reassemble them before the Gateway sees them.
      const alphaCore = features.capabilities.includes('harness.remote.stream.transfer.v1')
        ? withFrameTransfers(core)
        : core
      const alpha = new HarnessAlphaClient(
        alphaCore,
        {
          clientVersion: host.clientVersion ?? CLIENT_VERSION,
          ...(host.harnessVersion === undefined ? {} : { harnessVersion: host.harnessVersion }),
          ...(features.sessionFormat === undefined ? {} : { sessionFormat: features.sessionFormat }),
        },
        frame => { if (this.core === core && !this.closedByUser) this.handleFrame(frame) },
      )
      this.alpha = alpha
      alpha.start()
      if (this.core !== core) throw new Error('The remote connection closed during initialization.')
      this.setState('connected')
    } catch (error) {
      if (this.core === core) {
        this.core = undefined
        this.alpha = undefined
        this.transport = undefined
        await core?.close().catch(() => undefined)
      }
      const readable = authorizationFailure(error) ?? toReadableError(error)
      if (!this.closedByUser) this.setState('error', readable)
      throw readable
    } finally {
      this.connecting = undefined
    }
  }

  async close(): Promise<void> {
    this.cancelConnecting()
    this.closedByUser = true
    clearTimeout(this.codexReadyTimer)
    this.codexReadyProbe = undefined
    this.accountQuotas.clear()
    this.abortHarnessWaits()
    await this.claudeSession?.close()
    this.claudeSession = undefined
    await Promise.allSettled([...this.claudeBackground.values()].map(session => session.close()))
    this.claudeBackground.clear()
    this.claudePermissions.clear()
    this.newClaudeSessions.clear()
    this.ownedClaudeSessions.clear()
    this.lastClaudeFailure.clear()
    ++this.selectionGeneration
    this.historyController?.abort()
    await this.codexStream?.close()
    this.codexStream = undefined
    const alpha = this.alpha
    const core = this.core
    this.alpha = undefined
    this.core = undefined
    this.transport = undefined
    this.currentSessionId = undefined
    this.question = undefined
    this.historyCache.clear()
    this.modelWindowCache.clear()
    this.usageContextCache.clear()
    this.codexUsage.clear()
    this.historyStatsCache.clear()
    this.contextBreakdownCache.clear()
    this.lastCatalogs.clear()
    this.harnessTitles.clear()
    this.catalogRequests.clear()
    this.codexCatalogCache = undefined
    this.newCodexThreads.clear()
    this.rejectedCodexPrompts.clear()
    this.codexModels.clear()
    this.codexModelCatalog = undefined
    this.codexModelRequest = undefined
    this.historyModel = undefined
    this.codexTurnByThread.clear()
    this.hiddenSessionIds.clear()
    this.mapper.reset()
    await alpha?.close().catch(() => undefined)
    await core?.close().catch(() => undefined)
    // The owning RemoteClient decides which terminal state to publish
    // (`idle` for logout, `disconnected` for an explicit disconnect).
  }

  async listWorkspaces(): Promise<WorkspaceInfo[]> {
    return (await this.listCatalog()).workspaces
  }

  async listSessions(): Promise<SessionInfo[]> {
    return (await this.listCatalog()).sessions
  }

  async listArchivedSessions(backend: AgentBackend): Promise<SessionInfo[]> {
    const core = this.requireCore()
    let sessions: SessionInfo[]
    if (backend === 'harness') {
      const alpha = this.requireAlpha()
      const [list, rows] = await Promise.all([alpha.workspaceList(), alpha.sessionList()])
      const byId = new Map(rows.map(row => [row.sessionId, row]))
      sessions = list.archivedSessionIds.flatMap(sessionId => {
        const row = byId.get(sessionId)
        if (row && isSubagentSession(row)) return []
        // Some Hosts omit archived rows from session/list. Their IDs still support restore.
        return [row ? toSessionInfo(row, undefined) : {sessionId, title:sessionId}]
      })
    } else if (backend === 'codex') {
      sessions = (await this.readCodexCatalog(true)).sessions
    } else {
      sessions = this.sidebarPreferences.archived(backend)
    }
    if (core !== this.core) throw new Error('连接的主机已发生变化。')
    return sessions
  }

  async setSessionPinned(sessionId: string, pinned: boolean): Promise<void> {
    const core = this.requireCore()
    const backend = sessionBackendFromId(sessionId)
    if (backend === 'harness') {
      const alpha = this.requireAlpha()
      if (pinned) await alpha.workspacePinSession(sessionId)
      else await alpha.workspaceUnpinSession(sessionId)
      const list = await alpha.workspaceList()
      if (!list.pinnedSessionIds || list.pinnedSessionIds.includes(sessionId) !== pinned) {
        throw new Error('主机未确认置顶设置，请刷新后重试。')
      }
    } else {
      this.sidebarPreferences.setPinned(backend, sessionId, pinned)
      return
    }
    this.invalidateSidebarCatalog(backend, core)
  }

  async setSessionArchived(sessionId: string, archived: boolean): Promise<void> {
    const core = this.requireCore()
    const {backend, nativeId} = splitAgentSessionId(sessionId)
    if (!backend) {
      const alpha = this.requireAlpha()
      if (archived) await alpha.workspaceArchiveSession(nativeId, {stopActivity:false})
      else await alpha.workspaceUnarchiveSession(nativeId)
      const list = await alpha.workspaceList()
      if (list.archivedSessionIds.includes(nativeId) !== archived) {
        throw new Error('主机未确认归档设置，请刷新后重试。')
      }
    } else if (backend === 'codex') {
      const codex = new CodexRemoteClient(core)
      if (archived) {
        // Older Hosts forward archive even while the native App Server is running a turn.
        const metadata = await codex.request('thread/read', {threadId:nativeId, includeTurns:false})
        if (!isRecord(metadata) || !isRecord(metadata.thread) || metadata.thread.id !== nativeId) {
          throw new Error('无法核对这条 Codex 会话的状态，请刷新后重试。')
        }
        const state = codexObservedState(metadata)
        if (state === 'active' || state === 'waitingApproval' || state === 'waitingInput') {
          throw new Error('这条会话正在运行，请在本轮结束后归档。')
        }
        if (core !== this.core) throw new Error('连接的主机已发生变化。')
      }
      const result = await codex.request(archived ? 'thread/archive' : 'thread/unarchive', {threadId:nativeId})
      if (!isRecord(result) || (!archived && (!isRecord(result.thread) || result.thread.id !== nativeId))) {
        throw new Error('Codex 未确认归档设置，请刷新后重试。')
      }
      const catalog = this.lastCatalogs.get('codex')
      if (catalog && this.core === core) {
        // The next catalog poll can fail. Its fallback must reflect the acknowledged write.
        const sessions = catalog.sessions.filter(item => item.sessionId !== sessionId)
        const restored = archived ? undefined : projectCodexThread(result.thread)
        const cwdKey = restored?.cwd ? codexPathKey(restored.cwd) : undefined
        const workspace = cwdKey ? catalog.workspaces.find(item => codexPathKey(item.path) === cwdKey) : undefined
        if (restored) sessions.push(codexSessionInfo(restored, workspace?.workspaceId))
        const workspaces = catalog.workspaces.map(item => {
          const ids = item.sessionIds.filter(id => id !== sessionId)
          if (item === workspace) ids.push(sessionId)
          return {...item, sessionIds:ids}
        })
        this.lastCatalogs.set('codex', {workspaces, sessions})
      }
    } else {
      const title = this.lastCatalogs.get(backend)?.sessions.find(row => row.sessionId === sessionId)?.title
      this.sidebarPreferences.setArchived(backend, sessionId, archived, title)
    }
    this.invalidateSidebarCatalog(backend ?? 'harness', core)
  }

  private invalidateSidebarCatalog(backend: AgentBackend, core: RemoteClientCore) {
    if (core !== this.core) throw new Error('连接的主机已发生变化。')
    this.catalogRequests.delete(backend)
    if (backend === 'codex') {
      this.codexCatalogCache = undefined
      this.codexCatalogVersion++
    }
  }

  private async listCatalog(): Promise<SessionCatalog> {
    const available = (await this.agentBackends()).filter(status => status.available)
    const catalogs = await Promise.all(available.map(({ backend }) =>
      this.listBackendCatalog(backend).catch(error => {
        if (backend === 'harness') throw error
        return this.sidebarPreferences.apply(backend, this.lastCatalogs.get(backend) ?? {workspaces:[], sessions:[]})
      })))
    return mergeAgentCatalogs([], [], catalogs.flatMap(item => item.workspaces), catalogs.flatMap(item => item.sessions))
  }

  /** One live metadata read per source, shared by concurrent list and foreground refresh requests. */
  listBackendCatalog(backend: AgentBackend): Promise<SessionCatalog> {
    const pending = this.catalogRequests.get(backend)
    if (pending) return pending
    const core = this.requireCore()
    const read = backend === 'harness' ? this.readHarnessCatalog()
      : backend === 'codex' ? this.readCodexCatalog() : this.readAcpCatalog(backend)
    const request = read.then(catalog => {
      if (this.core !== core) throw new Error('The remote connection changed.')
      if (this.catalogRequests.get(backend) === request) {
        const previous = this.lastCatalogs.get(backend)
        this.lastCatalogs.set(backend, catalog)
        if (backend === 'claude') this.checkClaudeCatalog(previous, catalog)
        if (backend === 'codex' && this.refreshCodexSelection && this.currentSessionId) {
          const id = this.currentSessionId
          const before = previous?.sessions.find(row => row.sessionId === id)
          const after = catalog.sessions.find(row => row.sessionId === id)
          if (before && after && (before.historyRevision !== after.historyRevision || before.updatedAt !== after.updatedAt)) this.refreshCodexSelection()
        }
      }
      return backend === 'harness' ? catalog : this.sidebarPreferences.apply(backend, catalog)
    }).finally(() => {
      if (this.catalogRequests.get(backend) === request) this.catalogRequests.delete(backend)
    })
    this.catalogRequests.set(backend, request)
    return request
  }

  private async readHarnessCatalog(): Promise<SessionCatalog> {
    const alpha = this.requireAlpha()
    const started = this.titleArrival
    const [list, rows] = await Promise.all([alpha.workspaceList(), alpha.sessionList()])
    if (this.alpha !== alpha) throw new Error('连接的主机已发生变化。')
    const workspaces: WorkspaceInfo[] = []
    const sessions: SessionInfo[] = []
    const workspaceBySession = new Map<string, string>()
    const workspaceByPath = new Map<string, WorkspaceInfo>()
    const archivedIds = new Set(list.archivedSessionIds)
    const pinnedIds = new Set(list.pinnedSessionIds)
    for (const item of list.items) {
      if (typeof item.workspaceId !== 'string') continue
      const sessionIds = Array.isArray(item.sessionIds) ? item.sessionIds.filter((id): id is string =>
        typeof id === 'string' && !archivedIds.has(id)) : []
      for (const id of sessionIds) workspaceBySession.set(id, item.workspaceId)
      const path = typeof item.path === 'string' ? item.path : ''
      const title = typeof item.title === 'string' && item.title.length > 0 ? item.title : path.split(/[\\/]/).filter(Boolean).at(-1) ?? item.workspaceId
      const workspace = { workspaceId: item.workspaceId, title, path, sessionIds }
      workspaces.push(workspace)
      if (path) workspaceByPath.set(harnessPathKey(path), workspace)
    }
    for (const row of rows) {
      if (isSubagentSession(row)) {
        // The Host requires a durable parent address to open a subagent's history.
        this.hiddenSessionIds.add(row.sessionId)
      } else if (!archivedIds.has(row.sessionId)) {
        let workspaceId = workspaceBySession.get(row.sessionId)
        // DSH persists sessions created by cwd without adding them to its workspace registry.
        if (!workspaceId && row.cwd) {
          const key = harnessPathKey(row.cwd)
          let workspace = workspaceByPath.get(key)
          if (!workspace) {
            workspace = { workspaceId: agentCwdWorkspaceId('harness', row.cwd), path: row.cwd,
              title: row.cwd.split(/[\\/]/).filter(Boolean).at(-1) ?? row.cwd, sessionIds: [] }
            workspaces.push(workspace)
            workspaceByPath.set(key, workspace)
          }
          workspace.sessionIds.push(row.sessionId)
          workspaceId = workspace.workspaceId
        }
        const cached = this.harnessTitles.get(row.sessionId)
        const titleSeq = row.projections?.values?.xwTitleAsOfSeq
        const seq = typeof titleSeq === 'number' && Number.isSafeInteger(titleSeq) && titleSeq >= 0
          ? titleSeq : row.projections?.asOfSeq
        let title = catalogHarnessTitle(row)
        // A native title record at the same cursor is authoritative over a stale list label.
        const newerLiveTitle = cached && (cached.seq !== undefined && seq !== undefined
          ? cached.seq > seq || (cached.seq === seq && cached.arrival > 0) : cached.arrival > started)
        if (cached && (title === undefined || newerLiveTitle)) {
          title = cached.title
        } else if (title !== undefined) {
          this.harnessTitles.set(row.sessionId, { title, seq, arrival: 0 })
        }
        const info = toSessionInfo(row, workspaceId, title)
        if (pinnedIds.has(row.sessionId)) info.pinned = true
        sessions.push(info)
      }
    }
    return { workspaces, sessions }
  }

  /** Availability of the native Harness + optional Codex/ACP domains on this Host. */
  async agentBackends(): Promise<AgentBackendStatus[]> {
    const features = this.features
    if (features === undefined) return [{ backend: 'harness', available: true }]
    return agentBackendsFromFeatures(features)
  }

  private waitingForCodex(): boolean {
    return !!this.features && this.state === 'connected' && !this.closedByUser &&
      agentBackendsFromFeatures(this.features).some(item => item.backend === 'codex' && item.enabled && !item.available)
  }

  // The shared App Server can finish starting after the Host handshake. Only
  // recheck an explicitly enabled, unready Codex. Never replay a thread RPC.
  private async checkCodexReady(): Promise<void> {
    if (this.codexReadyProbe) return this.codexReadyProbe
    const core = this.requireCore()
    const features = this.features
    if (!features || !this.waitingForCodex()) return
    const probe = probeRemoteHostFeatures(core, this.options.host.clientVersion).then(next => {
      if (core !== this.core || features !== this.features || this.closedByUser) return
      const codex = agentBackendsFromFeatures(next).find(item => item.backend === 'codex')
      if (!codex?.enabled || !codex.available) return
      // Keep the negotiated Harness transport, Claude permissions and all other
      // workspace entries. A readiness table must not disappear on refresh.
      const entry = next.workspaceTypes?.find(item => item.id === 'codex')
      if (features.workspaceTypes && !entry) return
      this.features = {
        ...features,
        capabilities: [...new Set([...features.capabilities, 'codex.appserver.v1'])],
        ...(features.workspaceTypes && entry && { workspaceTypes: [...features.workspaceTypes.filter(item => item.id !== 'codex'), entry] }),
      }
      clearTimeout(this.codexReadyTimer)
      this.options.onEvent({ type: 'codex/ready' })
      this.invalidateAccountQuota('codex')
    })
    this.codexReadyProbe = probe
    try { await probe } finally {
      if (this.codexReadyProbe === probe) this.codexReadyProbe = undefined
    }
  }

  private scheduleCodexCheck(delay = 5000): void {
    if (!this.waitingForCodex()) return
    const core = this.core
    this.codexReadyTimer = setTimeout(async () => {
      if (core !== this.core || this.closedByUser) return
      if (!isBackgroundBrowserTab()) await this.checkCodexReady().catch(() => {})
      if (core === this.core) this.scheduleCodexCheck(Math.min(delay * 2, 60000))
    }, delay)
  }

  /** Read only the native Codex catalog; refreshing it never opens a conversation. */
  private async readCodexCatalog(archived = false): Promise<SessionCatalog> {
    const core = this.requireCore()
    const version = this.codexCatalogVersion
    const codex = new CodexRemoteClient(core)
    const readPage = async (method: 'thread/list' | 'project/list', limit: number, cursor?: string) => {
      const result = await codex.request(method, {
        limit, ...(cursor ? {cursor} : {}),
        ...(method === 'thread/list' ? {sortKey:'updated_at', sortDirection:'desc', archived} : {}),
      })
      if (!isRecord(result) || !Array.isArray(result.data)) throw new Error('Codex 列表格式无效。')
      return { rows:result.data.filter(isRecord), cursor:typeof result.nextCursor === 'string' ? result.nextCursor : undefined }
    }
    const collect = async (method: 'thread/list' | 'project/list', first:Awaited<ReturnType<typeof readPage>>) => {
      const rows = [...first.rows]
      const cursors = new Set<string>()
      let cursor = first.cursor
      while (cursor) {
        if (cursors.has(cursor)) throw new Error('Codex 列表分页重复。')
        cursors.add(cursor)
        const page = await readPage(method, 100, cursor)
        rows.push(...page.rows)
        cursor = page.cursor
      }
      return rows
    }

    // Poll only the most recent rows in steady state. Rescan periodically for
    // older archives, renames or project changes outside this window.
    const first = await readPage('thread/list', archived ? 100 : 20)
    if (archived) {
      const threads = await collect('thread/list', first)
      const sessions = threads.flatMap(thread => {
        const item = projectCodexThread(thread)
        return item && item.archived !== false ? [codexSessionInfo(item)] : []
      })
      return {workspaces:[], sessions}
    }
    // Warm the first picker in parallel with project discovery, off the
    // sidebar's critical path. A failed prefetch is retried on first use.
    if (!this.codexCatalogCache && core === this.core && version === this.codexCatalogVersion &&
        this.features?.capabilities.includes('codex.appserver.v1')) {
      void this.readCodexModels().catch(() => {})
    }
    const head = JSON.stringify(first.rows)
    // Cursors can encode timestamps and change during a mere reorder. The
    // boundary matters when it appears/disappears or a thread crosses it.
    const membership = JSON.stringify([Boolean(first.cursor), first.rows.map(row =>
      JSON.stringify([row.id, row.projectId, row.cwd, row.archived === true])).sort()])
    const cached = this.codexCatalogCache
    if (cached && cached.membership === membership && Date.now() - cached.refreshedAt < 60000) {
      if (cached.head === head) return cached.catalog
      const recent = codexCatalog(first.rows, cached.projects)
      const ids = new Set(first.rows.map(row => `codex:${row.id}`))
      const workspaceRows = new Map(recent.workspaces.map(row => [row.workspaceId, row.sessionIds]))
      const catalog = {
        sessions: [...recent.sessions, ...cached.catalog.sessions.filter(row => !ids.has(row.sessionId))]
          .sort((left, right) => (right.updatedAt ?? 0) - (left.updatedAt ?? 0)),
        workspaces: cached.catalog.workspaces.map(row => {
          const recentIds = workspaceRows.get(row.workspaceId)
          return recentIds?.length ? {...row, sessionIds: [...recentIds, ...row.sessionIds.filter(id => !ids.has(id))]} : row
        }),
      }
      if (core === this.core && version === this.codexCatalogVersion) this.codexCatalogCache = {...cached, head, catalog}
      return catalog
    }
    const [threads, projects] = await Promise.all([
      collect('thread/list', first),
      readPage('project/list', 100).then(page => collect('project/list', page)).catch(error => {
        if (cached?.catalog.workspaces.some(item => item.workspaceId.startsWith('codex:project:'))) throw error
        return []
      }),
    ])
    const catalog = codexCatalog(threads, projects)
    if (core === this.core && version === this.codexCatalogVersion) {
      this.codexCatalogCache = { head, membership, refreshedAt:Date.now(), projects, catalog }
    }
    return catalog
  }

  private async readAcpCatalog(backend: AcpAgentBackend): Promise<SessionCatalog> {
    const core = this.requireCore()
    const acp = this.acpClient()
    const roots = await acp.listWorkspaces(backend, undefined, true)
    const previous = this.lastCatalogs.get(backend)
    const limit = 100 // Maximum per directory in the pinned ACP protocol, without a cursor.
    const valid = roots.filter(root => typeof root?.path === 'string' && root.path)
    const results: {workspace: WorkspaceInfo; sessions: SessionInfo[]}[] = []
    const pending = valid.entries()
    const readNext = async () => {
      for (const [index, root] of pending) {
        if (core !== this.core) return
        results[index] = await readWorkspace(root)
      }
    }
    const readWorkspace = async ({ path, title: label }: typeof valid[number]) => {
      const workspaceId = agentCwdWorkspaceId(backend, path)
      const title = typeof label === 'string' && label.length > 0 ? label : path.split(/[\\/]/).filter(Boolean).at(-1) ?? path
      let rows: SessionInfo[]
      let sessionListLimit: number | undefined
      try {
        const items = await acp.listSessions(path, backend, limit, undefined, true)
        if (items.length >= limit) sessionListLimit = limit
        rows = items.flatMap(item => {
          const session = acpSessionInfo(backend, item, path, workspaceId)
          return session ? [session] : []
        })
      } catch {
        // A single unreadable project should keep its last rows while its peers update.
        rows = previous?.sessions.filter(row => row.workspaceId === workspaceId) ?? []
        sessionListLimit = previous?.workspaces.find(row => row.workspaceId === workspaceId)?.sessionListLimit
      }
      const workspace = { workspaceId, title, path, sessionIds: rows.map(row => row.sessionId), backend, sessionListLimit }
      return { workspace, sessions: rows }
    }
    // Bound the in-flight RPCs, not the number of projects visible to the user.
    await Promise.all(Array.from({length: Math.min(4, valid.length)}, readNext))
    return { workspaces: results.map(result => result.workspace), sessions: results.flatMap(result => result.sessions) }
  }

  private acpClient(): AgentAcpClient {
    const capabilities = this.features?.capabilities ?? []
    return new AgentAcpClient(this.requireCore(), capabilities)
  }

  private checkClaudeCatalog(previous: SessionCatalog | undefined, catalog: SessionCatalog) {
    // The current read may still be in flight, with no entry in the cache yet.
    const ids = new Set(this.historyCache.keys())
    if (this.currentSessionId) ids.add(this.currentSessionId)
    for (const id of ids) {
      if (!id.startsWith('claude:')) continue
      const selected = id === this.currentSessionId
      const row = catalog.sessions.find(item => item.sessionId === id)
      if (selected && !this.selectedClaudeDesktop && row?.claudeDesktop) this.selectedClaudeDesktop = row
      const original = selected ? this.selectedClaudeDesktop : previous?.sessions.find(item => item.sessionId === id)
      if (!original?.claudeDesktop || sameClaudeDesktopSession(original, row)) continue
      if (!row && catalog.workspaces.some(ws => ws.workspaceId === original.workspaceId && ws.sessionListLimit)) continue
      this.historyCache.delete(id)
      // Invalidate only this read. ClaudeSession owns a separate controller for
      // live prompts and approvals, which must survive a sidebar refresh.
      if (selected) this.historyController?.abort(Object.assign(new Error('Claude Desktop session changed.'), {
        code: 'ACP_WORKSPACE_UNAVAILABLE',
      }))
    }
  }

  private claudeMode() {
    return claudeMode(this.features ? agentBackendsFromFeatures(this.features) : [], this.hostRuntimeCapabilities())
  }

  private requireClaudeSession(id: string, mode = this.claudeMode()): ClaudeSession {
    if ((mode !== 'acp' && mode !== 'desktop-text') || this.currentSessionId !== id || this.claudeSession?.id !== id) {
      throw new Error('当前主机无法接收这条 Claude 会话的输入，请检查 Claude ACP 和 Host 版本。')
    }
    return this.claudeSession
  }

  private async leaveClaudeSession(): Promise<void> {
    this.selectedClaudeDesktop = undefined
    const session = this.claudeSession
    this.claudeSession = undefined
    this.claudePermissions.clear()
    if (!session) return
    session.setForeground(false)
    if (session.running) this.claudeBackground.set(session.id, session)
    else await session.close()
  }

  async respondClaudePermission(id: string, handle: string, allow: boolean): Promise<void> {
    await this.requireClaudeSession(id).respond(handle, allow)
  }

  async releaseClaudeForDesktop(sessionId: string): Promise<string | undefined> {
    const session = this.requireClaudeSession(sessionId)
    this.historyController?.signal.throwIfAborted()
    if (session.running || this.claudeSubmitting.has(session) || this.claudePermissions.size) {
      throw new Error('Claude 正在处理消息或等待审批，请结束后再交还输入。')
    }
    const { nativeId } = splitAgentSessionId(sessionId)
    const acp = this.acpClient()
    // Detach before awaiting the Host. Neither a prompt nor a late history
    // result may reuse the retired selection, even when acknowledgement fails.
    const generation = ++this.selectionGeneration
    this.claudeSession = undefined
    this.currentSessionId = undefined
    this.historyController?.abort()
    this.historyController = undefined
    this.historyCache.delete(sessionId)
    this.newClaudeSessions.delete(nativeId)
    this.ownedClaudeSessions.delete(nativeId)
    this.lastClaudeFailure.delete(sessionId)
    await session.close()
    if (this.selectionGeneration !== generation || this.closedByUser) throw new Error('会话已切换，请重新选择。')
    // Normal stream cleanup releases best-effort. An explicit desktop handoff
    // additionally requires positive confirmation, never an old Host's {}.
    const confirmation = await acp.call('xw/releaseClaudeInput', { sessionId: nativeId, forDesktop: true })
    if (this.selectionGeneration !== generation || this.closedByUser) throw new Error('会话已切换，请重新选择。')
    if (!isRecord(confirmation) || confirmation.released !== true) {
      throw new Error('主机未确认交还 Claude 输入，请检查是否仍有任务或审批，或更新主机服务。')
    }
    return typeof confirmation.receipt === 'string' ? confirmation.receipt : undefined
  }

  /**
   * Load a session transcript. The first (unpaginated) call also opens the live
   * `session/follow` stream for that session, so live `session/event` frames
   * keep arriving through `onEvent`.
   */
  async history(sessionId: string, options?: { limit?: number }): Promise<ChatMessage[]> {
    const limit = clampHistoryLimit(options?.limit)
    const backend = sessionBackendFromId(sessionId)
    if (backend !== 'harness') return this.agentHistory(sessionId, backend, limit)
    const cached = this.historyCache.get(sessionId)
    if (cached !== undefined && cached.limit >= limit) return cached.messages.map(message => ({ ...message }))
    // Subagent sessions are not user-addressable (see listSessions); if the UI
    // still asks for one, show an empty transcript instead of a Host error.
    if (this.hiddenSessionIds.has(sessionId)) return []
    try {
      return await this.loadHistory(sessionId, limit)
    } catch (error) {
      if (!isSubagentAddressError(error)) throw error
      this.hiddenSessionIds.add(sessionId)
      return []
    }
  }

  async previewHistory(sessionId: string, signal: AbortSignal, options?: HistoryPreviewOptions): Promise<ChatMessage[]> {
    const { backend, nativeId } = splitAgentSessionId(sessionId)
    if (backend === 'codex') {
      const mode = options?.indexedOnly ? 'indexed' : 'native'
      if (this.unsupportedCodexTails.has(mode)) return []
      const core = this.requireCore()
      try {
        const page = await new CodexRemoteClient(core).historyTail(nativeId, 2, signal, options?.indexedOnly)
        return codexItemsToMessages(page.items, sessionId)
      } catch (error) {
        // An absent or oversized index is specific to this thread. Never
        // retry a background preview through the native app server.
        if (isRecord(error) && error.code === 'CODEX_TAIL_UNAVAILABLE') return []
        if (isRecord(error) && ['METHOD_NOT_ALLOWED', 'METHOD_NOT_FOUND', 'FEATURE_NOT_SUPPORTED', 'UNSUPPORTED', 'INVALID_MESSAGE'].includes(String(error.code))) {
          // Older Hosts reject indexedOnly but still support user-initiated previews.
          if (core === this.core && !signal.aborted) this.unsupportedCodexTails.add(mode)
          return []
        }
        throw error
      }
    }
    if (backend === 'harness') {
      const alpha = this.requireAlpha()
      const entries = await alpha.sessionPreview(sessionId, 16, signal)
      if (alpha !== this.alpha) return []
      return foldHistory(entries, sessionId, undefined, data => dshUserMessageText(data, true))
    }
    return []
  }

  private publishCodexPermission(sessionId: string, preset: string | undefined) {
    if (this.currentSessionId !== sessionId) return
    const previous = this.codexPermission
    // A pending history read can only publish if no newer observation arrived.
    this.codexPermission = { sessionId, preset }
    if (!previous || previous.preset !== preset) this.options.onEvent({ type: 'session/permission', sessionId, preset })
  }

  private codexModelHint(sessionId: string) {
    return this.lastCatalogs.get('codex')?.sessions.find(row => row.sessionId === sessionId)?.modelSelection
      ?? this.historyCache.get(sessionId)?.codexModel
  }

  private publishCodexModel(sessionId: string, observed: ReturnType<typeof projectCodexModel>) {
    if (this.currentSessionId !== sessionId) return
    const previous = this.historyModel?.current
    const current = codexModelSelection(observed, previous ?? this.codexModelHint(sessionId))
    if (!current) {
      this.historyModel ??= { sessionId }
      return
    }
    if (current.model === previous?.model && current.reasoningEffort === previous.reasoningEffort &&
        current.serviceTier === previous.serviceTier) return
    this.historyModel = { sessionId, current }
    const cached = this.historyCache.get(sessionId)
    if (cached) cached.codexModel = current
    if (!this.codexModels.has(splitAgentSessionId(sessionId).nativeId)) {
      this.options.onEvent({ type: 'session/model', sessionId, current })
    }
  }

  private async readCodexHistory(codex: CodexRemoteClient, nativeId: string, sessionId: string, limit: number,
    liveItems: DisplayHistoryItem[] = [], signal?: AbortSignal, useDisplayHistory = false) {
    const permissionAtStart = this.codexPermission
    const modelAtStart = this.historyModel
    try {
      // Rows merged with local events are not an exact copy of the Host view.
      const canReuse = useDisplayHistory && !liveItems.length && !this.codexSubscriptionNotice && !this.rejectedCodexPrompts.has(sessionId)
      const prior = canReuse ? this.historyCache.get(sessionId) : undefined
      const view = useDisplayHistory ? await codex.displayHistory(nativeId, signal, prior?.codexItemsRevision) : await codex.history(nativeId, signal)
      if (!signal?.aborted && view.session && sessionId === this.currentSessionId) {
        if (this.historyModel === modelAtStart) this.publishCodexModel(sessionId, view.session)
        if ('permissionPreset' in view && this.codexPermission === permissionAtStart) this.publishCodexPermission(sessionId, view.permissionPreset)
      }
      // A prompt can hit its quota while the conditional read is in flight.
      // Reapply that notice even on a match and don't tag merged rows for reuse.
      const observation = { running: view.running, awaitingSync: view.awaitingSync, observedState: view.observedState,
        hasExplicitObservation: view.hasExplicitObservation, itemsRevision:
          canReuse && !this.codexSubscriptionNotice && !this.rejectedCodexPrompts.has(sessionId) ? view.itemsRevision : undefined }
      if (view.itemsUnchanged && prior) {
        return { messages: this.withRejectedPrompt(sessionId, prior.messages), items: undefined, ...observation }
      }
      const liveInputs = new Map<string, DisplayHistoryItem>()
      const liveOutputs = new Map<string, string>()
      for (const item of liveItems) {
        if (item.kind === 'tool' && item.text && item.text.length >= 4096) liveOutputs.set(item.id, item.text)
        if (item.role === 'user' && item.nativeRef.itemId && (item.createdAt || (item.initialPrompt && item.turnStartedAt))) {
          liveInputs.set(item.id, item)
        }
        // Older app-servers can omit a turn's separate error notification from
        // thread/read. Keep its notice attached to that turn when polling.
        if (!item.usageLimit || view.items.some(row => row.id === item.id)) continue
        let index = view.items.length - 1
        while (index >= 0 && view.items[index].nativeRef.turnId !== item.nativeRef.turnId) index--
        // An immediate rejection can arrive before the turn has any
        // persisted items. Keep its notice visible across that empty read.
        view.items.splice(index >= 0 ? index + 1 : view.items.length, 0, item)
      }
      if (liveInputs.size || liveOutputs.size) for (const item of view.items) {
        // The reducer stays subscribed after a turn. Share equal strings with
        // the transcript before it slices out command titles from the output.
        if (item.kind === 'tool') {
          const output = liveOutputs.get(item.id)
          if (output !== undefined && output === item.text) item.text = output
        }
        // A persisted item may omit the precise time already supplied by its
        // live notification. Match stable IDs only, never repeated prompt text.
        if (item.role !== 'user' || item.createdAt !== undefined) continue
        const live = liveInputs.get(item.id)
        if (live?.createdAt) item.createdAt = live.createdAt
        else if (item.initialPrompt && live?.initialPrompt) item.turnStartedAt ??= live.turnStartedAt
      }
      return { messages: this.withRejectedPrompt(sessionId, codexItemsToMessages(view.items, sessionId)), items: view.items, ...observation }
    } catch (nativeError) {
      if (signal?.aborted) throw nativeError
      if (isRecord(nativeError) && ['FORBIDDEN', 'UNAUTHORIZED', 'ACCESS_DENIED', 'CODEX_THREAD_NOT_ALLOWED',
        'RATE_LIMITED', 'TRANSPORT_CLOSED'].includes(String(nativeError.code))) throw nativeError
      const quota = codexUsageLimit(nativeError)
      const page = await readCodexPages(codex, nativeId, limit, signal).catch(fallbackError => {
        // A legacy fallback may report a generic read failure after the
        // native request already identified the actionable quota error.
        if ((quota || isSessionUnavailable(nativeError)) && isRecord(fallbackError) && fallbackError.code === 'CODEX_UPSTREAM_ERROR') throw nativeError
        throw fallbackError
      })
      const messages = codexHistoryMessages(page, sessionId)
      const messageIds = new Set(messages.map(message => message.id))
      for (const item of liveItems) {
        if (!item.usageLimit || messageIds.has(item.id)) continue
        const notice = codexItemsToMessages([item], sessionId)[0]
        if (notice) {
          messages.push(notice)
          messageIds.add(notice.id)
        }
      }
      const legacyTurn = isRecord(page) && typeof page.activeTurnId === 'string'
      const observedState = codexObservedState(page, legacyTurn ? 'active' : 'unknown')
      const running = observedState === 'active' || observedState === 'waitingApproval' || observedState === 'waitingInput'
      if (!signal?.aborted && isRecord(page) && sessionId === this.currentSessionId) {
        if (this.historyModel === modelAtStart) this.publishCodexModel(sessionId, projectCodexModel(page))
        if ('permissionPreset' in page && this.codexPermission === permissionAtStart) this.publishCodexPermission(sessionId, codexPermissionMode(page))
      }
      const transcript = this.withRejectedPrompt(sessionId, messages)
      if (quota && transcript.at(-1)?.noticeKind !== 'codex-usage-limit') {
        transcript.push({ id: `${sessionId}:history-read:usage-limit`, role: 'notice', noticeKind: 'codex-usage-limit', text: usageLimitMessage(quota) })
      }
      return { messages: transcript, items: undefined, itemsRevision: undefined, awaitingSync: false as const, running, observedState,
        hasExplicitObservation: isRecord(page) && page.observedState === observedState }
    }
  }

  private withRejectedPrompt(sessionId: string, messages: ChatMessage[]): ChatMessage[] {
    const notice = this.rejectedCodexPrompts.get(sessionId) ?? (sessionId === this.currentSessionId ? this.codexSubscriptionNotice : undefined)
    return notice && messages.at(-1)?.noticeKind !== 'codex-usage-limit' && !messages.some(message => message.id === notice.id)
      ? [...messages, notice] : messages
  }

  private async agentHistory(sessionId: string, backend: AgentBackend, limit: number): Promise<ChatMessage[]> {
    const cached = this.historyCache.get(sessionId)
    if (cached !== undefined && cached.limit >= limit) return cached.messages.map(message => ({ ...message }))
    const { nativeId } = splitAgentSessionId(sessionId)
    if (nativeId.length === 0 || (backend === 'codex' && this.newCodexThreads.has(nativeId))) return this.withRejectedPrompt(sessionId, [])
    if (backend === 'claude' && this.newClaudeSessions.has(nativeId)) return []
    const signal = sessionId === this.currentSessionId ? this.historyController?.signal : undefined
    let messages: ChatMessage[]
    if (backend === 'codex') {
      const codex = new CodexRemoteClient(this.requireCore())
      const snapshot = await this.readCodexHistory(codex, nativeId, sessionId, limit, [], signal)
      signal?.throwIfAborted()
      messages = snapshot.messages
    } else {
      const result = await this.acpClient().transferCall('dsh/sessionHistory', { sessionId: nativeId, backend }, signal)
        .catch(error => {
          // RPC_ABORTED wraps the catalog refusal. Keep the reason for the UI.
          if (isSessionUnavailable(signal?.reason)) throw signal?.reason
          throw error
        })
      signal?.throwIfAborted()
      if (!isRecord(result) || !Array.isArray(result.events)) throw new Error('ACP 会话历史格式无效，请重试。')
      messages = foldAgentHistory(acpHistoryEntries(result), sessionId)
      if (messages.length === 0) messages = acpEventsToMessages(result, sessionId)
    }
    const failure = this.lastClaudeFailure.get(sessionId)
    if (backend === 'claude' && failure) messages.push(failure)
    this.rememberHistory(sessionId, { messages, limit, hasMore: false })
    return messages.map(message => ({ ...message }))
  }

  /** Mark a session active and preload its history + live follow stream. */
  async openSession(sessionId: string, options?: { limit?: number }): Promise<void> {
    if (this.currentSessionId === sessionId) return
    const generation = ++this.selectionGeneration
    this.abortHarnessWaits()
    void this.leaveClaudeSession()
    this.historyController?.abort()
    // A direct selection (including a reconnect) can skip closeSession().
    // Aborting stops pending reads but an established stream owns a listener.
    const previousStream = this.codexStream
    this.codexStream = undefined
    void previousStream?.close()
    this.historyController = undefined
    this.historyModel = undefined
    this.codexPermission = undefined
    this.mapper.reset(sessionId)
    this.currentSessionId = sessionId
    this.selectedClaudeDesktop = sessionId.startsWith('claude:')
      ? this.lastCatalogs.get('claude')?.sessions.find(row => row.sessionId === sessionId && row.claudeDesktop)
      : undefined
    trimHistory(this.historyCache, 8, sessionId)
    this.question = undefined
    this.codexSubscriptionNotice = undefined
    this.lastWriteControl = undefined
    this.observedCodexState = undefined
    if (this.hiddenSessionIds.has(sessionId)) return
    const backend = sessionBackendFromId(sessionId)
    if (backend === 'codex') {
      this.historyController = new AbortController()
      const signal = this.historyController.signal
      const { nativeId } = splitAgentSessionId(sessionId)
      const codex = new CodexRemoteClient(this.requireCore())
      let timeline = createCodexTimelineState({ id: nativeId, turns: [] })!
      let openingSnapshot = this.historyCache.get(sessionId)
      this.historyCache.delete(sessionId)
      const selected = () => this.currentSessionId === sessionId && generation === this.selectionGeneration
      let latestLiveTokens = -1
      const publishUsage = (snapshot: unknown, live: boolean) => {
        const usage = codexSessionUsage(snapshot)
        if (!usage || usage.totalTokens === undefined) return
        // A disk snapshot can be one write behind an App Server notification.
        if (!live && usage.totalTokens < latestLiveTokens) return
        if (live) latestLiveTokens = usage.totalTokens
        if (JSON.stringify(usage) === JSON.stringify(this.codexUsage.get(sessionId))) return
        this.codexUsage.set(sessionId, usage)
        this.options.onEvent({ type: 'usage/updated', sessionId, usage })
      }
      const observe = (state: CodexObservedState) => {
        if (state === 'active' && this.question) state = 'waitingInput'
        if (selected() && state !== this.observedCodexState) {
          this.observedCodexState = state
          this.options.onEvent({ type: 'session/observed', sessionId, state })
        }
      }
      let publishedActivity: 'active' | 'idle' | 'unknown' | undefined
      const publishActivity = (state: 'active' | 'idle' | 'unknown') => {
        if (publishedActivity === state) return
        publishedActivity = state
        this.options.onEvent({ type: 'session/updated', sessionId, running: state === 'active', observedState: state })
      }
      observe('unknown')
      const subscribe = () => codex.subscribe(nativeId, frame => {
        if (this.currentSessionId !== sessionId || generation !== this.selectionGeneration) return
        if (isRecord(frame.params) && typeof frame.params.threadId === 'string' && frame.params.threadId !== nativeId) return
        if (frame.method === 'dsh/question/changed' && isRecord(frame.params) && frame.params.threadId === nativeId) {
          const wasWaiting = Boolean(this.question)
          this.question = readCodexQuestion(frame.params.request)
          if (this.question) observe('waitingInput')
          else if (wasWaiting && this.observedCodexState === 'waitingInput') observe(timeline.approval ? 'waitingApproval' : 'active')
          this.options.onEvent({ type: 'session/questionChanged', sessionId })
          return
        }
        if (frame.method === 'thread/settings/updated') {
          if (isRecord(frame.params)) {
            this.publishCodexModel(sessionId, projectCodexModel(frame.params.threadSettings ?? frame.params))
          }
          ++this.permissionNotification
          this.publishCodexPermission(sessionId, codexPermissionMode(frame.params))
          return
        }
        if (frame.method === 'dsh/threadQueue/changed' && isRecord(frame.params) && frame.params.threadId === nativeId) {
          this.options.onEvent({ type: 'session/queueChanged', sessionId })
          return
        }
        if (frame.method === 'dsh/writeControl/changed' && isRecord(frame.params)) {
          const control = readWriteControl(frame.params.writeControl)
          if (control) {
            ++this.writeControlVersion
            this.publishWriteControl(sessionId, control)
          }
          return
        }
        if (frame.method === 'thread/tokenUsage/updated' && isRecord(frame.params)) {
          publishUsage(frame.params.tokenUsage, true)
          return
        }
        const previous = timeline
        timeline = reduceCodexTimelineFrame(previous, frame)
        if (timeline !== previous) openingSnapshot = undefined
        const params = isRecord(frame.params) ? frame.params : {}
        const turn = isRecord(params.turn) ? params.turn : undefined
        const completion = frame.method === 'turn/completed'
        const turnId = completion ? turn?.id : params.turnId
        const quotaFailure = (completion || (frame.method === 'error' && params.willRetry === false))
          && typeof turnId === 'string' && timeline.items.some(item => item.usageLimit && item.nativeRef.turnId === turnId)
        const alreadyEnded = this.lastTerminalCodexTurn?.sessionId === sessionId && this.lastTerminalCodexTurn.turnId === turnId
        const terminal = (completion || quotaFailure) && !timeline.activeTurnId && !alreadyEnded
        const statusType = frame.method === 'thread/status/changed' && isRecord(params.status) ? params.status.type : undefined
        const unloaded = frame.method === 'thread/closed' || statusType === 'notLoaded'
        const stopped = statusType === 'idle' || statusType === 'systemError'
        // A close or a status update may be the only notice the client sees.
        // Invalidate turn-specific actions even when we joined mid-turn and
        // never received turn/started. Losing observation is not completion.
        if (unloaded || stopped || terminal) {
          if (this.question) {
            this.question = undefined
            this.options.onEvent({ type: 'session/questionChanged', sessionId })
          }
          const control = this.lastWriteControl
          if (control?.turnId && (!terminal || !turnId || turnId === control.turnId)) {
            ++this.writeControlVersion
            this.publishWriteControl(sessionId, { canRelease: !unloaded && control.canRelease })
          }
          if (unloaded || stopped) {
            const retired = previous.activeTurnId ?? this.codexTurnByThread.get(nativeId) ?? control?.turnId
            if (retired) this.lastTerminalCodexTurn = { sessionId, turnId: retired }
            this.codexTurnByThread.delete(nativeId)
          }
        }
        if (terminal && typeof turnId === 'string') this.lastTerminalCodexTurn = { sessionId, turnId }
        if (terminal) this.invalidateAccountQuota('codex')
        if (unloaded) observe('unknown')
        else if (frame.method === 'thread/status/changed' && isRecord(frame.params)) {
          const state = codexObservedState({thread: {status: frame.params.status}})
          observe(state)
        } else if (frame.method === 'turn/started') {
          ++this.liveTurnVersion
          observe('active')
        } else if (terminal) observe('idle')
        else if (frame.method === 'serverRequest/resolved' && previous.approval && !timeline.approval) {
          observe(timeline.activeTurnId ? 'active' : 'idle')
        }
        else if (timeline.approval && timeline.approval !== previous.approval) observe('waitingApproval')
        if (timeline === previous) return
        this.historyCache.delete(sessionId)
        const oldItems = new Set(previous.items)
        for (const message of codexItemsToMessages(timeline.items.filter(item => !oldItems.has(item)), sessionId)) {
          this.options.onEvent({ type: 'message/updated', sessionId, message })
        }
        if (timeline.activeTurnId) this.codexTurnByThread.set(nativeId, timeline.activeTurnId)
        if (terminal || (previous.activeTurnId && !timeline.activeTurnId)) {
          this.codexTurnByThread.delete(nativeId)
          if (this.observedCodexState !== 'unknown') this.options.onEvent({ type: 'assistant/done', sessionId, ...(quotaFailure && { failed: true as const }) })
        }
        if (unloaded || (frame.method === 'thread/status/changed' && this.observedCodexState === 'unknown')) {
          publishActivity('unknown')
        } else if (previous.session.status !== timeline.session.status || terminal) {
          publishActivity(timeline.activeTurnId || timeline.session.status === 'running' || timeline.session.status === 'waiting' ? 'active' : 'idle')
        }
        if (terminal && !quotaFailure && turn?.status === 'failed') {
          const error = turn.error
          this.options.onEvent({ type: 'error', message: isRecord(error) && typeof error.message === 'string' ? error.message : 'Codex 回复失败。' })
        }
      }, signal, () => {
        if (generation !== this.selectionGeneration || this.currentSessionId !== sessionId) return
        this.codexStream = undefined
        this.question = undefined
        this.options.onEvent({ type: 'session/questionChanged', sessionId })
        this.options.onEvent({ type: 'session/inputSubscription', sessionId, connected: false })
        observe('unknown')
        publishActivity('unknown')
        timeline = createCodexTimelineState({ id: nativeId, turns: [] })!
        this.codexTurnByThread.delete(nativeId)
      })
      let lastSubscribe = 0
      const connectStream = async () => {
        lastSubscribe = Date.now()
        try {
          const stream = await subscribe()
          if (selected()) {
            this.codexStream = stream
            this.options.onEvent({ type: 'session/inputSubscription', sessionId, connected: true })
            if (this.codexSubscriptionNotice) {
              this.codexSubscriptionNotice = undefined
              this.historyCache.delete(sessionId)
            }
          }
          else await stream.close()
        } catch (error) {
          // The Codex stream can be denied independently of the Host link
          // and of history reads. Keep the selection and retry the stream.
          const quota = codexUsageLimit(error)
          if (quota) {
            if (selected()) {
              const text = usageLimitMessage(quota)
              if (this.codexSubscriptionNotice?.text !== text) {
                this.invalidateAccountQuota('codex')
                const notice: ChatMessage = { id: `${sessionId}:rejected-prompt:usage-limit`, role: 'notice', noticeKind: 'codex-usage-limit', text }
                this.codexSubscriptionNotice = notice
                this.historyCache.delete(sessionId)
                this.options.onEvent({ type: 'message/updated', sessionId, message: notice })
              }
            }
            return
          }
          // Some Codex versions reject the summary read used to open a stream.
          // Stored history has its own authorization and compatible read paths.
          if (!isRecord(error) || !['CODEX_UPSTREAM_ERROR', 'CODEX_THREAD_UNMATERIALIZED'].includes(String(error.code))) throw error
        }
      }
      try {
        await connectStream()
      } catch (error) {
        if (selected()) this.currentSessionId = undefined
        throw error
      }
      let lastMetadata = ''
      let lastRead = 0
      let lastRunning: boolean | undefined
      let lastSnapshotState: CodexObservedState = 'unknown'
      let awaitingSync: false | 'pending' | 'active' = false
      let retryDelay = 2500
      let retryNotBefore = 0
      let timer: ReturnType<typeof setTimeout> | undefined
      let reconciling = false
      let dirty = false
      let phase: 'updating' | 'current' | 'retrying' = 'current'
      const publishSync = (next: typeof phase) => {
        if (selected() && next !== phase) this.options.onEvent({ type: 'session/historySync', sessionId, phase: next })
        phase = next
      }
      const scheduleRead = (delay: number) => {
        clearTimeout(timer)
        if (selected() && !signal.aborted) timer = setTimeout(() => { void reconcile() }, Math.max(delay, retryNotBefore - Date.now()))
      }
      this.refreshCodexSelection = () => {
        dirty = true
        if (!reconciling) scheduleRead(0)
      }
      signal.addEventListener('abort', () => {
        clearTimeout(timer)
        this.refreshCodexSelection = undefined
      }, { once: true })
      const reconcile = async (initial = false): Promise<void> => {
        if (!selected() || reconciling) return
        reconciling = true
        const changed = dirty
        dirty = false
        const before = timeline
        let metadataState: CodexObservedState = 'unknown'
        let checkingUnloadedIdle = false
        try {
          if (!initial && isBackgroundBrowserTab()) return
          if (!initial && !this.codexStream && Date.now() - lastSubscribe >= 10000) await connectStream()
          if (!selected()) return
          // Native Codex windows use a separate App Server. Its writes do not
          // arrive on this subscription, but are visible through thread/read.
          let metadata = ''
          // Legacy Hosts may not provide a transcript cursor. Capture the directory
          // *before* this read; a later directory response may describe unseen data.
          const catalog = this.lastCatalogs.get('codex')?.sessions.find(row => row.sessionId === sessionId)
          const controlVersion = this.writeControlVersion
          const permissionAtStart = this.codexPermission
          const modelAtStart = this.historyModel
          const result = await codex.request('thread/read', { threadId: nativeId, includeTurns: false }, signal).catch(error => {
            if (signal.aborted || isRecord(error) && ['RATE_LIMITED', 'TRANSPORT_CLOSED', 'RPC_TIMEOUT'].includes(String(error.code))) throw error
            return undefined // Some old Hosts only implement the full read.
          })
          if (!selected() || controlVersion !== this.writeControlVersion) return
          if (isRecord(result)) {
            if ('permissionPreset' in result && this.codexPermission === permissionAtStart) {
              this.publishCodexPermission(sessionId, codexPermissionMode(result))
            }
            const control = readWriteControl(result.writeControl)
            if (control) this.publishWriteControl(sessionId, control)
          }
          if (before !== timeline) return
          if (isRecord(result) && isRecord(result.thread)) {
            if (this.historyModel === modelAtStart) this.publishCodexModel(sessionId, projectCodexModel(result.thread))
            publishUsage(result.tokenUsage, false)
            metadataState = codexObservedState(result)
            const { updatedAt, status, preview } = result.thread
            metadata = JSON.stringify([updatedAt, status, preview, metadataState, result.observedTurnId,
              result.historyRevision, result.desktopHistoryRevision, result.observedState === 'unknown'])
            // Unloaded metadata can lack the turn index even when a full read
            // just confirmed completion. Keep the 10s mismatch check below;
            // never treat this as a settled journal or infer idle on open.
            checkingUnloadedIdle = !initial && !changed && !!this.codexStream && this.historyCache.has(sessionId) &&
              metadata === lastMetadata && result.thread.id === nativeId && isRecord(status) && status.type === 'notLoaded' &&
              metadataState === 'unknown' && lastSnapshotState === 'idle' && publishedActivity === 'idle' &&
              this.observedCodexState === 'idle' && !awaitingSync && !timeline.activeTurnId &&
              !this.lastWriteControl?.turnId && !this.codexTurnByThread.has(nativeId) && !this.question
            if (!checkingUnloadedIdle && (metadataState !== 'unknown' || result.observedState === 'unknown')) observe(metadataState)
          }
          const hasRevision = isRecord(result) && typeof result.historyRevision === 'string' && result.historyRevision.length > 0
          // thread/list uses the desktop item cursor, not the rollout file's
          // historyRevision. Publish only after the transcript is confirmed.
          const publishRevision = () => {
            const valid = isRecord(result) && isRecord(result.thread) && result.thread.id === nativeId
            const revision = valid && typeof result.desktopHistoryRevision === 'string' && result.desktopHistoryRevision
              ? result.desktopHistoryRevision : catalog?.historyRevision
            const updatedAt = valid && projectCodexThread(result.thread)?.updatedAt || catalog?.updatedAt
            if (revision || updatedAt !== undefined) {
              this.options.onEvent({ type: 'session/historyRevision', sessionId, revision, updatedAt })
            }
          }
          // A fresh subscription and metadata read recheck access and writability.
          // Only reuse a settled transcript if the host confirms the same journal.
          if (initial && this.codexStream && hasRevision && metadataState === 'idle' &&
              openingSnapshot?.idleCodexMetadata === metadata && openingSnapshot.limit >= clampHistoryLimit(options?.limit)) {
            this.rememberHistory(sessionId, openingSnapshot)
            this.options.onEvent({ type: 'session/transcript', sessionId, messages: openingSnapshot.messages, awaitingSync: false, openingHistory: true })
            publishRevision()
            publishActivity('idle')
            lastMetadata = metadata
            lastSnapshotState = 'idle'
            lastRunning = false
            lastRead = Date.now()
            return
          }
          if (!initial && this.codexStream && timeline.activeTurnId && metadataState !== 'unknown' && metadataState !== 'idle') {
            publishSync('current')
            retryDelay = 2500
            return
          }
          if (!initial && this.historyCache.has(sessionId)) {
            // Other App Servers don't deliver item deltas here. Refresh on a
            // journal change, but coalesce writes to an ongoing external turn.
            const elapsed = Date.now() - lastRead
            const active = metadataState === 'active' || metadataState === 'waitingApproval' || metadataState === 'waitingInput'
            const settled = hasRevision && lastSnapshotState === 'idle' && metadataState === 'idle' && !awaitingSync
            if (active && (lastRunning || awaitingSync === 'active') && elapsed < 8000 ||
                metadata === lastMetadata && (checkingUnloadedIdle || publishedActivity === (active ? 'active' : metadataState))
                  && (!changed || hasRevision && isRecord(result) && !!result.desktopHistoryRevision)
                  && (settled || elapsed < (active || lastSnapshotState !== metadataState ? 10000 : 60000))) {
              retryDelay = 2500
              publishSync(metadata && metadata !== lastMetadata ? 'updating' : 'current')
              return
            }
          }
          const limit = Math.max(200, clampHistoryLimit(options?.limit), this.historyCache.get(sessionId)?.limit ?? 0)
          if (!initial) publishSync('updating')
          // Negotiate per read. An older Host or a metadata failure still uses
          // the native transcript, including after reconnecting to another Host.
          const useDisplayHistory = isRecord(result) && result.displayHistoryVersion === 1
          const snapshot = await this.readCodexHistory(codex, nativeId, sessionId, limit, timeline.items, signal, useDisplayHistory)
          if (!selected() || timeline !== before || controlVersion !== this.writeControlVersion) return
          const state = snapshot.observedState === 'unknown' && !snapshot.hasExplicitObservation ? metadataState : snapshot.observedState
          observe(state)
          // Joining mid-turn can deliver a text delta without replaying item/started.
          // Seed the reducer from the same snapshot that the user is about to see.
          const sharedTurn = this.lastWriteControl?.turnId
          if (snapshot.running && snapshot.items && sharedTurn && !timeline.activeTurnId &&
              (this.lastWriteControl?.canTakeOver || this.lastWriteControl?.canSteer)) {
            const items = snapshot.items.filter(item => item.nativeRef.turnId === sharedTurn)
            timeline = { ...timeline, items: [...timeline.items.filter(item => item.nativeRef.turnId !== sharedTurn), ...items] }
          }
          if ((state === 'idle' || state === 'unknown') && timeline.activeTurnId) {
            timeline = { ...timeline, activeTurnId: undefined, approval: undefined }
            this.codexTurnByThread.delete(nativeId)
          }
          const previous = this.historyCache.get(sessionId)
          if (!previous || awaitingSync !== snapshot.awaitingSync || !sameSnapshot(snapshot.messages, previous.messages)) {
            this.rememberHistory(sessionId, { messages: snapshot.messages, limit, hasMore: false })
            this.options.onEvent({ type: 'session/transcript', sessionId, messages: snapshot.messages, awaitingSync: snapshot.awaitingSync,
              ...(initial && {openingHistory: true as const}) })
          }
          const cached = this.historyCache.get(sessionId)
          if (cached) cached.codexItemsRevision = snapshot.itemsRevision
          if (cached) cached.idleCodexMetadata = hasRevision && metadataState === 'idle' && snapshot.observedState === 'idle'
            && !snapshot.awaitingSync ? metadata : undefined
          if (!snapshot.awaitingSync) publishRevision()
          publishActivity(state === 'unknown' || state === 'idle' ? state : 'active')
          awaitingSync = snapshot.awaitingSync
          lastRunning = snapshot.running
          lastSnapshotState = snapshot.observedState
          lastMetadata = metadata
          lastRead = Date.now()
          publishSync('current')
          retryDelay = 2500
        } catch (error) {
          if (!initial) publishSync('retrying')
          retryDelay = Math.min(retryDelay * 2, 30000)
          retryNotBefore = Date.now() + retryDelay
          // A new thread may have no readable history until its first turn.
          if (timeline === before && metadataState !== 'unknown') observe(metadataState)
          if (checkingUnloadedIdle && timeline === before && selected() && this.observedCodexState === 'idle') {
            observe('unknown')
            publishActivity('unknown')
          }
          if (initial && selected() && !this.newCodexThreads.has(nativeId)) throw error
        } finally {
          openingSnapshot = undefined
          reconciling = false
          scheduleRead(dirty ? 200 : retryDelay)
        }
      }
      await reconcile(true)
      return
    }
    if (backend !== 'harness') {
      this.historyController = new AbortController()
      this.historyCache.delete(sessionId)
      if (backend === 'claude') {
        const mode = this.claudeMode()
        if (mode === 'acp' || mode === 'desktop-text') {
          this.claudeSession = this.claudeBackground.get(sessionId) ?? new ClaudeSession(sessionId, splitAgentSessionId(sessionId).nativeId,
            this.acpClient(), event => {
              this.historyCache.delete(sessionId)
              if (this.currentSessionId === sessionId && (event.type === 'message/added' || event.type === 'message/updated')
                && event.message.noticeKind === 'claude-permission') {
                if (event.message.claudePermission) this.claudePermissions.add(event.message.id)
                else this.claudePermissions.delete(event.message.id)
              }
              if (event.type === 'message/added' && event.message.noticeKind === 'claude-error') this.lastClaudeFailure.set(sessionId, event.message)
              if (event.type === 'session/updated' && event.running) this.lastClaudeFailure.delete(sessionId)
              if (this.currentSessionId === sessionId || event.type === 'session/updated') this.options.onEvent(event)
              if (event.type === 'session/updated' && event.running === false) {
                const ended = this.claudeBackground.get(sessionId)
                this.claudeBackground.delete(sessionId)
                void ended?.close()
              }
            }, mode === 'desktop-text')
          this.claudeBackground.delete(sessionId)
          this.claudeSession.setForeground(true)
        }
        // Reading history must not claim another device's live turn. The first
        // submission opens the owner stream before sending any prompt.
        return
      }
      try {
        await this.agentHistory(sessionId, backend, clampHistoryLimit(options?.limit))
      } catch (error) {
        if (generation === this.selectionGeneration) this.currentSessionId = undefined
        throw error
      }
      return
    }
    // A new Harness follow supplies both history and live permissions.
    // Keep an old snapshot out of history() if the host now refuses to open it.
    this.historyCache.delete(sessionId)
    try {
      await this.loadHistory(sessionId, clampHistoryLimit(options?.limit))
    } catch (error) {
      if (!isSubagentAddressError(error)) throw error
      // Not user-addressable: keep the empty session rather than failing the UI.
      this.hiddenSessionIds.add(sessionId)
    }
  }

  async clipboardImage(sessionId: string, name: string): Promise<string> {
    const { nativeId, backend } = splitAgentSessionId(sessionId)
    if (backend !== 'codex' || !codexClipboardMediaType(name)) throw new Error('图片不可用')
    const result = await new CodexRemoteClient(this.requireCore()).request('dsh/sessionAttachment', {
      threadId: nativeId, attachmentId: 'clipboard:' + name,
    })
    const uri = codexClipboardDataUrl(name, result)
    if (!uri) throw new Error('图片不可用')
    return uri
  }

  async sessionImage(sessionId: string, reference: ImageReference): Promise<string> {
    const { nativeId, backend } = splitAgentSessionId(sessionId)
    const id = reference.attachmentId
    const result = backend === 'codex'
      ? await new CodexRemoteClient(this.requireCore()).request('dsh/sessionAttachment', { threadId: nativeId, attachmentId: id })
      : await this.requireAlpha().sessionAttachment(sessionId,
        reference.mediaType && reference.width && reference.height && reference.bytes ? { ...reference } : id)
    if (!isRecord(result) || typeof result.data !== 'string' || result.data.length > Math.ceil(MAX_PROMPT_IMAGE_BYTES / 3) * 4) {
      throw new Error('图片不可用')
    }
    const attachment = isRecord(result.attachment) ? result.attachment : {}
    const mediaType = attachment.mediaType ?? reference.mediaType
    if (!(PROMPT_IMAGE_TYPES as readonly unknown[]).includes(mediaType) ||
      (attachment.attachmentId && attachment.attachmentId !== id) ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(result.data)) throw new Error('图片不可用')
    return 'data:' + mediaType + ';base64,' + result.data
  }

  private publishWriteControl(sessionId: string, control: CodexWriteControl): void {
    const previous = this.lastWriteControl
    if (previous && sameWriteControl(previous, control)) return
    this.lastWriteControl = control
    this.options.onEvent({ type: 'session/writeControl', sessionId, control })
  }

  async controlCodexSession(sessionId: string, action: 'acquire' | 'release' | 'takeover', expectedTurnId?: string, signal?: AbortSignal): Promise<CodexWriteControlResult> {
    // Finish returning a cancelled claim before the next request can acquire it.
    const previous = this.pendingWriteControls.get(sessionId)
    const run = () => this.changeCodexWriter(sessionId, action, expectedTurnId, signal)
    const pending = previous ? previous.then(run, run) : run()
    this.pendingWriteControls.set(sessionId, pending)
    try { return await pending } finally {
      if (this.pendingWriteControls.get(sessionId) === pending) this.pendingWriteControls.delete(sessionId)
    }
  }

  private async changeCodexWriter(sessionId: string, action: 'acquire' | 'release' | 'takeover', expectedTurnId?: string, signal?: AbortSignal): Promise<CodexWriteControlResult> {
    signal?.throwIfAborted()
    const { nativeId, backend } = splitAgentSessionId(sessionId)
    if (backend !== 'codex' || sessionId !== this.currentSessionId) throw new Error('请先打开要交接的 Codex 会话。')
    const generation = this.selectionGeneration
    const codex = new CodexRemoteClient(this.requireCore())
    const params = { threadId: nativeId, action, ...(expectedTurnId === undefined ? {} : { expectedTurnId }) }
    const version = ++this.writeControlVersion
    const liveTurnVersion = this.liveTurnVersion
    let response: unknown
    try {
      response = await codex.request('dsh/threadWriteControl', params)
    } catch (error) {
      if (isRecord(error) && ['METHOD_NOT_ALLOWED', 'METHOD_NOT_FOUND', 'FEATURE_NOT_SUPPORTED'].includes(String(error.code))) {
        return { status: 'unsupported', canRelease: false }
      }
      throw error
    }
    const control = readWriteControl(response)
    const status = isRecord(response) ? response.status : undefined
    if (!control || (status !== 'ready' && status !== 'busy' && status !== 'external' && status !== 'released' && status !== 'stopping')) {
      throw new Error('未能确认会话输入权，请重新检查。')
    }
    if (action === 'acquire' && (signal?.aborted || this.selectionGeneration !== generation || this.currentSessionId !== sessionId)) {
      // The Host can finish resume after the phone leaves. Use the original
      // connection and thread. An idle release has no turn ID and cannot stop a turn.
      if (status === 'ready' && control.canRelease && !control.turnId) {
        await codex.request('dsh/threadWriteControl', { threadId: nativeId, action: 'release' })
      }
      throw new DOMException('已取消接回输入', 'AbortError')
    }
    if (this.currentSessionId === sessionId && this.selectionGeneration === generation && this.writeControlVersion !== version && this.lastWriteControl &&
        !sameWriteControl(this.lastWriteControl, control)) throw new Error('输入权已变化，请查看当前会话状态。')
    if (this.currentSessionId === sessionId && this.selectionGeneration === generation && this.writeControlVersion === version) {
      // A metadata read started before this action finished may describe the previous writer.
      ++this.writeControlVersion
      if ((status === 'ready' || status === 'released') && liveTurnVersion !== this.liveTurnVersion && this.observedCodexState !== 'idle') {
        return { status: 'busy', canRelease: false }
      }
      this.publishWriteControl(sessionId, control)
      if (status === 'ready' || status === 'released') {
        this.observedCodexState = 'idle'
        this.options.onEvent({ type: 'session/observed', sessionId, state: 'idle' })
      }
    }
    return { status, ...control }
  }

  async forkSession(sessionId: string): Promise<string> {
    const core = this.requireCore()
    if (sessionBackendFromId(sessionId) === 'codex') {
      const { nativeId } = splitAgentSessionId(sessionId)
      const fork = await new CodexRemoteClient(core).fork(nativeId)
      this.invalidateSidebarCatalog('codex', core)
      return fork.id
    }
    if (sessionBackendFromId(sessionId) !== 'harness') throw new Error('此会话不支持创建分支。')
    const fork = await this.requireAlpha().sessionFork(sessionId)
    this.invalidateSidebarCatalog('harness', core)
    return fork.sessionId
  }

  async closeSession(): Promise<void> {
    ++this.selectionGeneration
    this.abortHarnessWaits()
    const releaseClaude = this.leaveClaudeSession()
    this.historyController?.abort()
    const stream = this.codexStream
    this.codexStream = undefined
    const alpha = this.alpha
    const sessionId = this.currentSessionId
    this.currentSessionId = undefined
    trimHistory(this.historyCache, 8)
    this.mapper.reset(sessionId)
    // Detach the old follow before awaiting any remote cleanup. Another
    // selection may already have opened its own follow when an acknowledgement arrives.
    await Promise.all([alpha?.closeSessionFollow?.().catch(() => undefined), stream?.close(), releaseClaude])
  }

  private inputReceipt(namespace: string, nativeId: string, text: string, images: PromptImage[], draftId?: string) {
    const digest = sha256.create().update(sha256(text))
    for (const { mediaType, data } of images) digest.update(sha256(mediaType)).update(sha256(data))
    const scope = [namespace, this.options.serverUrl, this.options.local ? desktopDevice : this.options.identity.deviceId,
      this.options.host.membershipId, this.options.host.deviceId, nativeId]
    const key = JSON.stringify([...scope, bytesToHex(digest.digest())])
    const prefix = JSON.stringify(scope).slice(0, -1) + ','
    const pending = this.pendingInputIds
    // Snapshot only this thread's pre-existing attempts. A late acknowledgement
    // must not retire a draft submitted after it, including one with identical text.
    const older = new Map<string, string>()
    try {
      const storage = globalThis.sessionStorage
      for (let i = 0; i < storage?.length; i++) {
        const name = storage.key(i)
        if (!name?.startsWith(prefix)) continue
        const value = storage.getItem(name)
        if (value) older.set(name, value)
      }
    } catch { /* storage may be disabled */ }
    for (const [name, value] of pending) if (name.startsWith(prefix)) older.set(name, value)
    // Existing v1 values are "id", "legacy:id" or "queue:id". Only an explicit
    // discard starts a new draft before acknowledgement. Reloads can still retry.
    const [previous, previousDraft] = older.get(key)?.split('|') ?? []
    older.delete(key)
    const reply = namespace !== 'xwCode.harnessInput.v1' && !!parseReplies(text)
    const tag = reply ? 'reply' : draftId ?? previousDraft
    const retry = !!previous && (reply || !draftId || draftId === previousDraft)
    const [route, priorId] = retry ? previous.split(':') : []
    const id = retry ? priorId || previous : randomUuid()
    let saved: string
    const persist = (value: string) => {
      saved = tag ? value + '|' + tag : value
      pending.set(key, saved)
      try { globalThis.sessionStorage?.setItem(key, saved) } catch { /* retain the in-memory ID */ }
    }
    persist(retry ? previous : id)
    const remove = (name: string, value: string) => {
      if (pending.get(name) === value) pending.delete(name)
      try {
        const storage = globalThis.sessionStorage
        if (storage?.getItem(name) === value) storage.removeItem(name)
      } catch { /* storage may be disabled */ }
    }
    return {
      id, retry, route: priorId ? route : undefined,
      markLegacy: (kind: 'legacy' | 'queue') => {
        if (pending.get(key) === saved) persist(kind + ':' + id)
      },
      clear: () => remove(key, saved),
      accepted: () => {
        remove(key, saved)
        // Question cards have their own send lifecycle, independent of the composer.
        if (!reply) for (const [name, value] of older) if (!value.endsWith('|reply')) remove(name, value)
      },
    }
  }

  async queueExternalCodexTurn(sessionId: string, text: string, images: PromptImage[] = [], draftId?: string): Promise<void> {
    if (!this.lastWriteControl?.canQueue || this.currentSessionId !== sessionId) throw new Error('会话状态已变化，请重新检查原窗口。')
    const { nativeId, backend } = splitAgentSessionId(sessionId)
    const input = codexPromptInput(text, images)
    if (backend !== 'codex' || !input.length) throw new Error('请添加要发送到原窗口的文字或图片。')
    const receipt = this.inputReceipt('xwCode.queue.v1', nativeId, text, images, draftId)
    await this.dispatchExternalQueue(nativeId, input, receipt.id)
    receipt.accepted()
  }

  private selectedCodexThread(sessionId: string) {
    const { nativeId, backend } = splitAgentSessionId(sessionId)
    if (backend !== 'codex' || !nativeId || this.currentSessionId !== sessionId) {
      throw new Error('会话已切换，请重新打开对应的 Codex 会话。')
    }
    return nativeId
  }

  codexQuestion(sessionId: string) {
    return sessionId === this.currentSessionId ? this.question : undefined
  }

  async answerCodexQuestion(sessionId: string, handle: string, answers: { id: string; value: string }[]) {
    const threadId = this.selectedCodexThread(sessionId)
    if (this.question?.handle !== handle || !this.question.canAnswer) throw new Error('当前问题已变化。')
    await new CodexRemoteClient(this.requireCore()).request('dsh/question/answer', { threadId, handle, answers })
  }

  async codexQueue(sessionId: string): Promise<CodexQueueSnapshot> {
    const threadId = this.selectedCodexThread(sessionId)
    if (this.hostRuntimeCapabilities()?.codexQueueManagement === 'unsupported') return { supported: false, items: [] }
    const generation = this.selectionGeneration
    let result: unknown
    try {
      result = await new CodexRemoteClient(this.requireCore()).request('dsh/threadQueue/list', { threadId })
    } catch (error) {
      const code = isRecord(error) ? error.code : undefined
      if (code === 'METHOD_NOT_ALLOWED' || code === 'METHOD_NOT_FOUND' || code === 'FEATURE_NOT_SUPPORTED') {
        return { supported: false, items: [] }
      }
      throw error
    }
    if (generation !== this.selectionGeneration || sessionId !== this.currentSessionId) throw new Error('会话已切换。')
    if (!isRecord(result) || typeof result.supported !== 'boolean' || !Array.isArray(result.items)) {
      throw new Error('主机返回了无法识别的排队消息列表。')
    }
    const items = result.items.map((item): CodexQueueSnapshot['items'][number] => {
      if (!isRecord(item) || typeof item.id !== 'string' || !item.id || typeof item.text !== 'string' ||
          typeof item.imageCount !== 'number' || !Number.isSafeInteger(item.imageCount) || item.imageCount < 0 ||
          typeof item.canSteer !== 'boolean' || typeof item.canRemove !== 'boolean') {
        throw new Error('主机返回了无法识别的排队消息。')
      }
      const turnId = typeof item.turnId === 'string' && item.turnId ? item.turnId : undefined
      const reason = item.steerUnavailableReason
      const steerUnavailableReason = reason === 'external' || reason === 'idle' || reason === 'waiting' ||
        reason === 'unsupportedInput' || reason === 'unavailable' ? reason : undefined
      return { id: item.id, text: item.text, imageCount: item.imageCount,
        ...(Array.isArray(item.questionIds) && item.questionIds.length <= 16 &&
          item.questionIds.every(id => typeof id === 'string' && id.length > 0 && id.length <= 512) && {questionIds: item.questionIds}),
        canSteer: item.canSteer && !!turnId, canRemove: item.canRemove, ...(turnId && { turnId }),
        ...(item.canEdit === true && { canEdit: true }),
        ...(steerUnavailableReason && { steerUnavailableReason }) }
    })
    return { supported: result.supported, items }
  }

  async readCodexQueueEdit(sessionId: string, itemId: string): Promise<CodexQueueEdit> {
    const threadId = this.selectedCodexThread(sessionId)
    if (!itemId) throw new Error('请选择有效的排队消息。')
    const generation = this.selectionGeneration
    const result = await new CodexRemoteClient(this.requireCore()).request('dsh/threadQueue/readEdit', { threadId, itemId })
    if (generation !== this.selectionGeneration || sessionId !== this.currentSessionId) throw new Error('会话已切换。')
    if (!isRecord(result) || typeof result.text !== 'string' || typeof result.revision !== 'string' || !result.revision ||
        typeof result.imageCount !== 'number' || !Number.isSafeInteger(result.imageCount) || result.imageCount < 0) {
      throw new Error('主机返回了无法识别的排队消息原文。')
    }
    return { text: result.text, revision: result.revision, imageCount: result.imageCount }
  }

  async updateCodexQueue(sessionId: string, itemId: string, text: string, revision: string): Promise<void> {
    const threadId = this.selectedCodexThread(sessionId)
    if (!itemId || !revision) throw new Error('请重新打开排队消息后编辑。')
    const result = await new CodexRemoteClient(this.requireCore()).request('dsh/threadQueue/update', {
      threadId, itemId, text, revision,
    })
    if (!isRecord(result) || result.updated !== true) throw new Error('未能确认修改结果，请重新打开排队消息查看。')
  }

  async manageCodexQueue(sessionId: string, itemId: string, action: CodexQueueAction, expectedTurnId?: string): Promise<boolean> {
    const threadId = this.selectedCodexThread(sessionId)
    if (!itemId || (action !== 'steer' && action !== 'remove')) throw new Error('请选择有效的排队消息和操作。')
    if (action === 'steer' && !expectedTurnId) throw new Error('请刷新队列，确认要引导的轮次。')
    const result = await new CodexRemoteClient(this.requireCore()).request('dsh/threadQueue/' + action, {
      threadId, itemId, ...(action === 'steer' && { expectedTurnId }),
    })
    if (!isRecord(result) || typeof result[action === 'steer' ? 'steered' : 'deleted'] !== 'boolean') {
      throw new Error('主机尚未确认这项操作，请刷新队列查看结果。')
    }
    if (action === 'steer' && !result.steered) throw new Error('这条消息已离开队列。')
    return action === 'steer' || result.deleted === true
  }

  private async dispatchExternalQueue(threadId: string, input: ReturnType<typeof codexPromptInput>, id: string) {
    const params = { threadId, clientUserMessageId: id, input }
    let result: unknown
    try {
      result = await new CodexRemoteClient(this.requireCore()).request('dsh/queueExternalTurn', params)
    } catch (error) {
      if (isRecord(error) && error.code === 'CODEX_QUEUE_UNCONFIRMED') throw new Error('原窗口可能已收到消息，请先核对会话记录。草稿已保留。')
      throw error
    }
    if (!isRecord(result) || result.status !== 'queued' || result.clientUserMessageId !== id) {
      throw new Error('尚未确认是否排队，请先核对会话记录。草稿已保留。')
    }
  }

  async steerCodexTurn(sessionId: string, expectedTurnId: string, text: string, images: PromptImage[] = []): Promise<void> {
    if (this.currentSessionId !== sessionId || !this.lastWriteControl?.canSteer ||
        this.lastWriteControl.turnId !== expectedTurnId) throw new Error('会话控制权已变化，草稿已保留。')
    const { nativeId } = splitAgentSessionId(sessionId)
    const input = codexPromptInput(text, images)
    if (!input.length) throw new Error('请添加文字或图片。')
    await new CodexRemoteClient(this.requireCore()).request('turn/steer', { threadId: nativeId, expectedTurnId, input })
  }

  private codexTurnModel(nativeId: string): { model?: string; effort?: string; serviceTier?: string | null } {
    const selection = this.codexModels.get(nativeId)
    if (!selection) return {}
    return { model: selection.model, effort: selection.reasoningEffort,
      ...(this.hostRuntimeCapabilities()?.codexServiceTier === 'supported' && selection.serviceTier !== undefined
        ? {serviceTier: selection.serviceTier} : {}) }
  }

  async submitCodexInput(sessionId: string, text: string, images: PromptImage[] = [], followUpBehavior?: CodexFollowUpBehavior,
    draftId?: string, onStarted?: (turnId: string) => void): Promise<CodexInputResult> {
    text = text.trim()
    const {nativeId, backend} = splitAgentSessionId(sessionId)
    if (backend !== 'codex' || this.currentSessionId !== sessionId) throw new Error('请选择要发送的 Codex 会话。')
    if (followUpBehavior && this.hostRuntimeCapabilities()?.codexQueueManagement !== 'supported') {
      throw new Error('此 Host 暂不支持指定后续消息的发送方式。请更新 Host，草稿已保留。')
    }
    if (!this.codexStream) {
      if (this.codexSubscriptionNotice) throw new CodexPromptLimitError(this.codexSubscriptionNotice.text)
      throw new Error('正在重新连接 Codex，草稿已保留。')
    }
    const input = codexPromptInput(text, images)
    if (!input.length) throw new Error('请添加文字或图片。')
    const generation = this.selectionGeneration
    const turnModel = this.codexTurnModel(nativeId)
    const receipt = this.inputReceipt('xwCode.submit.v1', nativeId, text, images, draftId)
    const unconfirmed = '尚未确认消息是否送达，请核对会话记录和队列。草稿已保留。保留原稿可重试，清空后再输入将作为新消息发送。'
    if (receipt.route === 'legacy') throw new Error('旧版主机尚未确认上次发送的结果。请先核对原会话记录，避免重复发送。')
    const sendToLegacyQueue = async () => {
      receipt.markLegacy('queue')
      await this.dispatchExternalQueue(nativeId, input, receipt.id)
      receipt.accepted()
      return 'queued' as const
    }
    if (receipt.route === 'queue') return sendToLegacyQueue()
    const sendWithLegacyControl = async (): Promise<CodexInputResult> => {
      if (this.currentSessionId !== sessionId || this.selectionGeneration !== generation) throw new Error('会话已切换，草稿已保留。')
      // Legacy turn/start and turn/steer have no idempotency key.
      if (receipt.retry) throw new Error(unconfirmed)
      const control = this.newCodexThreads.has(nativeId) ? undefined :
        await this.legacyInputControl(sessionId).catch(cause => { receipt.clear(); throw cause })
      if (control?.canQueue) return sendToLegacyQueue()
      receipt.markLegacy('legacy')
      try {
        if (control?.canSteer && control.turnId) {
          await this.steerCodexTurn(sessionId, control.turnId, text, images)
          receipt.accepted()
          return 'steered'
        }
        await this.prompt(sessionId, text, images, { onCodexStarted: onStarted })
      } catch (cause) {
        const code = isRecord(cause) ? cause.code : undefined
        if (cause instanceof CodexPromptLimitError || sessionWriteConflict(cause) ||
            code === 'CODEX_CONTROL_CHANGED' || code === 'INVALID_MESSAGE' || code === 'CODEX_THREAD_NOT_ALLOWED') receipt.clear()
        throw cause
      }
      receipt.accepted()
      return 'started'
    }
    if (this.hostRuntimeCapabilities()?.codexSubmit === 'unsupported') return sendWithLegacyControl()
    const core = this.requireCore()
    let result: unknown
    try {
      result = await new CodexRemoteClient(core).request('dsh/submitInput', {
        threadId: nativeId, clientUserMessageId: receipt.id, input,
        ...(followUpBehavior ? {followUpBehavior} : {}),
        ...turnModel,
      })
    } catch (error) {
      if (this.core !== core || this.closedByUser) throw error
      const code = isRecord(error) ? error.code : undefined
      // A timeout or disconnect may follow a successful dispatch. Only an explicit
      // rejection of the method itself permits a second, legacy protocol request.
      if (code === 'METHOD_NOT_ALLOWED' || code === 'METHOD_NOT_FOUND' || code === 'FEATURE_NOT_SUPPORTED') {
        if (followUpBehavior) {
          receipt.clear()
          throw new Error('主机不支持指定的后续消息操作，草稿已保留。')
        }
        return sendWithLegacyControl()
      }
      if (code === 'CODEX_SUBMIT_UNCONFIRMED' || code === 'TRANSPORT_CLOSED' || code === 'RPC_TIMEOUT' || code === 'CLIENT_CLOSED') throw new Error(unconfirmed)
      const limit = codexUsageLimit(error)
      if (limit) {
        receipt.clear()
        this.rejectCodexPrompt(sessionId, limit)
      }
      throw error
    }
    if (!isRecord(result) || result.clientUserMessageId !== receipt.id ||
        (result.status !== 'started' && result.status !== 'steered' && result.status !== 'queued')) throw new Error(unconfirmed)
    receipt.accepted()
    if (result.status === 'started') {
      this.newCodexThreads.delete(nativeId)
      if (typeof result.turnId === 'string' && result.turnId) onStarted?.(result.turnId)
    }
    if (this.rejectedCodexPrompts.delete(sessionId)) this.historyCache.delete(sessionId)
    const terminal = this.lastTerminalCodexTurn
    if (typeof result.turnId === 'string' && this.currentSessionId === sessionId && this.selectionGeneration === generation &&
        !(terminal?.sessionId === sessionId && terminal.turnId === result.turnId)) this.codexTurnByThread.set(nativeId, result.turnId)
    return result.status
  }

  private async legacyInputControl(sessionId: string): Promise<CodexWriteControlResult> {
    const generation = this.selectionGeneration
    let control = await this.controlCodexSession(sessionId, 'acquire')
    // Older Hosts can still report the previous turn as busy just after its
    // completion reached the browser. Recheck ownership before any dispatch.
    if (control.status === 'busy' && !control.canTakeOver && !control.canSteer && !control.canQueue &&
        this.observedCodexState === 'idle' && this.selectionGeneration === generation && this.currentSessionId === sessionId) {
      control = await this.controlCodexSession(sessionId, 'acquire')
    }
    if (this.observedCodexState === 'waitingApproval' || this.observedCodexState === 'waitingInput') {
      if (!control.canQueue) throw new Error('请先处理当前轮次的批准或输入请求，草稿已保留。')
    }
    if (control.canTakeOver) control = await this.controlCodexSession(sessionId, 'takeover', control.turnId)
    if (this.selectionGeneration !== generation || this.currentSessionId !== sessionId) throw new Error('会话已切换，草稿已保留。')
    if (!control.canQueue && !control.canSteer && control.status !== 'ready' && control.status !== 'unsupported') {
      if (control.status === 'external') {
        const server = new URL(this.options.serverUrl).host
        throw new Error(`原生 Codex 正持有此会话，${server} 上的主机未提供原窗口队列。请打开桌面设置中的 Web 地址，或在原窗口关闭会话后重试。草稿已保留。`)
      }
      throw new Error('主机报告当前轮次仍被占用。请在本轮结束后再次发送，草稿已保留。')
    }
    return control
  }

  private rejectCodexPrompt(sessionId: string, limit: NonNullable<ReturnType<typeof codexUsageLimit>>, turnId = 'rejected-prompt'): never {
    const notice: ChatMessage = { id: `${sessionId}:${turnId}:usage-limit`,
      role: 'notice', noticeKind: 'codex-usage-limit', text: usageLimitMessage(limit) }
    this.rejectedCodexPrompts.set(sessionId, notice)
    this.historyCache.delete(sessionId)
    this.invalidateAccountQuota('codex')
    this.options.onEvent({ type: 'message/updated', sessionId, message: notice })
    throw new CodexPromptLimitError(notice.text)
  }

  async prompt(sessionId: string, text: string, images: PromptImage[] = [], options: PromptOptions = {}): Promise<void> {
    const trimmed = text.trim()
    if (trimmed.length === 0 && images.length === 0) throw new Error('请添加文字或图片。')
    const backend = sessionBackendFromId(sessionId)
    if (backend === 'claude') {
      if (images.length) throw new Error('Claude 的远程连接目前支持文字消息。')
      const mode = this.claudeMode()
      const session = this.requireClaudeSession(sessionId, mode)
      // A restored selection can precede the first live catalog. Recheck each
      // prompt so a removed mapping cannot keep the previous text permission.
      if (mode === 'desktop-text') {
        const row = this.lastCatalogs.get('claude')?.sessions.find(item => item.sessionId === sessionId)
        if (!canContinueClaude(mode, row)) {
          this.historyCache.delete(sessionId)
          throw Object.assign(new Error('仅可继续已确认的 Claude 桌面端会话，请刷新会话列表。'), { code: 'ACP_WORKSPACE_UNAVAILABLE' })
        }
      }
      // A returning tab still needs a fresh open and history read before reuse.
      this.historyController?.signal.throwIfAborted()
      if (this.claudeSubmitting.has(session)) throw new Error('Claude 正在接收上一条消息。')
      this.claudeSubmitting.add(session)
      try {
        await session.prompt(text, this.historyController?.signal)
        const { nativeId } = splitAgentSessionId(sessionId)
        this.newClaudeSessions.delete(nativeId)
        this.ownedClaudeSessions.add(nativeId)
      } catch (error) {
        // Opening the stream can fail before ClaudeSession emits any events.
        if (this.claudeSession === session && isSessionUnavailable(error)) this.historyCache.delete(sessionId)
        throw error
      } finally {
        this.claudeSubmitting.delete(session)
      }
      return
    }
    if (backend === 'codex') {
      const { nativeId } = splitAgentSessionId(sessionId)
      if (this.currentSessionId !== sessionId) throw new Error('请重新打开 Codex 会话后发送。')
      if (!this.codexStream) {
        if (this.codexSubscriptionNotice) throw new CodexPromptLimitError(this.codexSubscriptionNotice.text)
        throw new Error('正在重新连接 Codex。草稿已保留，请稍后重试发送。')
      }
      const core = this.requireCore()
      const codex = new CodexRemoteClient(core)
      const turnModel = this.codexTurnModel(nativeId)
      let turn: Record<string, unknown> | undefined
      try {
        if (!this.newCodexThreads.has(nativeId)) {
          await codex.request('thread/resume', {threadId:nativeId, ...(turnModel.model ? {model:turnModel.model} : {})})
        }
        const result = await codex.request('turn/start', {
          threadId:nativeId, input:codexPromptInput(text, images),
          ...turnModel,
        })
        this.newCodexThreads.delete(nativeId)
        turn = isRecord(result) && isRecord(result.turn) ? result.turn : undefined
        if (turn && codexUsageLimit(turn.error)) throw turn.error
      } catch (error) {
        const limit = codexUsageLimit(error)
        if (!limit || this.core !== core || this.closedByUser) throw error
        this.rejectCodexPrompt(sessionId, limit, typeof turn?.id === 'string' ? turn.id : undefined)
      }
      if (this.rejectedCodexPrompts.delete(sessionId)) this.historyCache.delete(sessionId)
      const terminal = this.lastTerminalCodexTurn
      if (typeof turn?.id === 'string' && turn.id) {
        options.onCodexStarted?.(turn.id)
        if (this.currentSessionId === sessionId && !(terminal?.sessionId === sessionId && terminal.turnId === turn.id)) {
          this.codexTurnByThread.set(nativeId, turn.id)
        }
      }
      return
    }
    if (backend !== 'harness') {
      if (images.length) throw new Error('当前 Agent 不支持发送图片。')
      const { nativeId } = splitAgentSessionId(sessionId)
      await this.acpClient().prompt(nativeId, text, undefined, [], backend)
      return
    }
    const alpha = this.requireAlpha()
    if (this.harnessSubmissions.has(sessionId)) throw new Error('此会话已有一条消息正在提交。')
    const controller = new AbortController()
    const receipt = this.inputReceipt('xwCode.harnessInput.v1', sessionId, text, images, options.draftId)
    const abort = () => controller.abort()
    this.harnessSubmissions.set(sessionId, controller)
    if (options.signal?.aborted) abort()
    else options.signal?.addEventListener('abort', abort, { once: true })
    try {
      await sendHarnessInput(() => alpha.sessionPrompt(sessionId, text, receipt.id, images), controller.signal, options.onWriterWait)
      receipt.accepted()
    } catch (error) {
      if (this.alpha === alpha && !this.closedByUser && isDshQuotaFailure(error)) this.invalidateAccountQuota('harness')
      const failure = dshAdapterFailure(error)
      if (failure) throw new Error(failure)
      throw error
    } finally {
      this.harnessSubmissions.delete(sessionId)
      options.signal?.removeEventListener('abort', abort)
    }
  }

  private abortHarnessWaits(): void {
    for (const controller of this.harnessSubmissions.values()) controller.abort()
  }

  async cancel(sessionId: string, expectedTurnId?: string): Promise<void> {
    const backend = sessionBackendFromId(sessionId)
    if (backend === 'claude') return this.requireClaudeSession(sessionId).cancel()
    if (backend === 'codex') {
      const { nativeId } = splitAgentSessionId(sessionId)
      if (this.currentSessionId !== sessionId) throw new Error('会话已切换，请重新选择要停止的回复。')
      const control = this.lastWriteControl
      if (control?.canQueue && !control.canRelease && !control.canTakeOver) {
        throw new Error('此轮由独立的 Codex 窗口运行，请在该窗口停止。')
      }
      const turnId = control?.turnId ?? this.codexTurnByThread.get(nativeId)
      if (!turnId || expectedTurnId && expectedTurnId !== turnId) throw new Error('这一轮已变化，请重新确认运行状态。')
      if (control?.canTakeOver) {
        if (!control.turnId) throw new Error('当前主机尚未确认运行中的轮次。')
        const generation = this.selectionGeneration
        const claimed = await this.controlCodexSession(sessionId, 'takeover', turnId)
        if (this.currentSessionId !== sessionId || this.selectionGeneration !== generation ||
            !claimed.canRelease || claimed.turnId !== turnId) throw new Error('这一轮的输入权已变化，请重新确认运行状态。')
      }
      await new CodexRemoteClient(this.requireCore()).interrupt(nativeId, turnId)
      if (this.codexTurnByThread.get(nativeId) === turnId) this.codexTurnByThread.delete(nativeId)
      return
    }
    if (backend !== 'harness') {
      const { nativeId } = splitAgentSessionId(sessionId)
      await this.acpClient().cancel(nativeId)
      return
    }
    await this.requireAlpha().sessionCancel(sessionId)
  }

  /**
   * Create a session on the Host (`session/create`). The Host returns only the
   * new id; the UI refreshes its catalog, so this returns a fully populated
   * `SessionInfo` for the blank session instead of emitting an event.
   */
  async createSession(options: CreateSessionOptions = {}): Promise<SessionInfo> {
    const workspaceId = options.workspaceId
    const cwd = options.cwd
    const backend = resolveCreateBackend(options)
    const core = this.requireCore()
    if (backend === 'claude') {
      if (this.claudeMode() !== 'acp') throw new Error('新建 Claude 会话需要在主机上启用 ACP 适配器并更新 XW Code Host。')
      if (!cwd?.trim()) throw new Error('请选择 Claude 工作目录。')
      const acp = this.acpClient()
      const created = await acp.createSession(cwd, undefined, 'claude')
      // Creation has already succeeded. Losing the release acknowledgement must not create a second chat on retry.
      await acp.call('xw/releaseClaudeInput', { sessionId: created.sessionId }).catch(() => {})
      this.invalidateSidebarCatalog('claude', core)
      this.newClaudeSessions.add(created.sessionId)
      this.ownedClaudeSessions.add(created.sessionId)
      return { sessionId: 'claude:' + created.sessionId, title: '新 Claude 对话', cwd,
        workspaceId: workspaceId ?? agentCwdWorkspaceId('claude', cwd), updatedAt: Date.now(), running: false, backend: 'claude' }
    }
    if (backend === 'codex') {
      if (!cwd) throw new Error('请选择 Codex 工作目录。')
      const thread = await new CodexRemoteClient(core).start(cwd)
      this.invalidateSidebarCatalog('codex', core)
      this.newCodexThreads.add(thread.nativeId)
      if (thread.model) this.codexModels.set(thread.nativeId, {
        provider: 'codex', model: thread.model, reasoningEffort: thread.reasoningEffort,
      })
      return { sessionId: thread.id, title: thread.title || '新 Codex 对话', cwd, updatedAt: Date.now(), running: false, backend: 'codex', ...(workspaceId ? { workspaceId } : {}) }
    }
    if (workspaceId !== undefined && workspaceId.length === 0) throw new Error('A workspace id is required to create a session in that workspace.')
    if (cwd !== undefined && cwd.length === 0) throw new Error('A working directory is required to create a session there.')
    const directory = workspaceId ? agentCwdWorkspacePath(workspaceId) : undefined
    let nativeWorkspaceId = directory?.backend === 'harness' ? undefined : workspaceId
    const harnessCwd = cwd ?? (directory?.backend === 'harness' ? directory.path : undefined)
    let created: { sessionId: string }
    try {
      const alpha = this.requireAlpha()
      if (!nativeWorkspaceId && harnessCwd) {
        // Only an explicit workspaceId attaches the session to DSH's native sidebar.
        // workspace/create reuses the existing workspace for the same real path.
        try {
          const { workspace } = await alpha.workspaceCreate(harnessCwd)
          nativeWorkspaceId = workspace.workspaceId
        } catch (error) {
          // Older gateways may expose only workspace/follow. Keep cwd-only creation
          // for genuinely unregistered directories on those hosts.
          if (!isRecord(error) || !['METHOD_NOT_ALLOWED', 'METHOD_NOT_FOUND', 'FEATURE_NOT_SUPPORTED',
            'gateway/method-unavailable', 'gateway/definition-unavailable', 'gateway/invocation-unavailable',
            'ENDPOINT_NOT_ALLOWED', 'TYPERT_ENDPOINT_NOT_ALLOWED'].includes(String(error.code))) throw error
          const { items } = await alpha.workspaceList()
          nativeWorkspaceId = items.find(item => item.path && harnessPathKey(item.path) === harnessPathKey(harnessCwd))?.workspaceId
        }
        if (this.alpha !== alpha || this.core !== core) throw new Error('连接的主机已发生变化。')
      }
      created = await alpha.sessionCreate(nativeWorkspaceId, nativeWorkspaceId ? undefined : harnessCwd)
    } catch (error) {
      throw toReadableError(error)
    }
    if (typeof created?.sessionId !== 'string' || created.sessionId.length === 0) {
      throw new Error('The Host returned an invalid session creation result.')
    }
    this.invalidateSidebarCatalog('harness', core)
    return createdSessionInfo(created.sessionId, {
      workspaceId: nativeWorkspaceId ?? (harnessCwd && agentCwdWorkspaceId('harness', harnessCwd)),
      cwd: harnessCwd,
    })
  }

  private readCodexModels(): Promise<ModelOption[]> {
    const core = this.requireCore()
    const cached = this.codexModelCatalog
    if (cached && Date.now() - cached.fetchedAt < CODEX_MODEL_CATALOG_TTL_MS) return Promise.resolve(cached.models)
    if (this.codexModelRequest) return this.codexModelRequest
    const request = new CodexRemoteClient(core).models().then(catalog => {
      if (core !== this.core) throw new Error('The remote connection changed.')
      const models = toCodexModelOptions(catalog, this.hostRuntimeCapabilities()?.codexServiceTier === 'supported')
      this.codexModelCatalog = models.length ? { models, fetchedAt: Date.now() } : undefined
      return models
    }).finally(() => {
      if (this.codexModelRequest === request) this.codexModelRequest = undefined
    })
    this.codexModelRequest = request
    return request
  }

  /** Model catalog of one session; throws a readable error when unsupported. */
  async sessionModels(sessionId: string, options?: SessionModelOptions): Promise<SessionModels> {
    const backend = sessionBackendFromId(sessionId)
    if (backend === 'claude') {
      const { nativeId } = splitAgentSessionId(sessionId)
      if (this.claudeMode() !== 'acp' || !this.ownedClaudeSessions.has(nativeId)) {
        return { current: { provider: 'claude', model: '' }, routable: false, groups: [] }
      }
      const acp = this.acpClient()
      try {
        const result = await acp.sessionModels(nativeId, 'claude')
        return { ...toSessionModels(result), permissionOptions: [] }
      } finally {
        await acp.call('xw/releaseClaudeInput', { sessionId: nativeId }).catch(() => {})
      }
    }
    if (backend === 'codex') {
      const { nativeId } = splitAgentSessionId(sessionId)
      const core = this.requireCore()
      const snapshot = (models: ModelOption[], thread?: { current?: ModelSelection; permissionPreset?: string }): SessionModels => {
        // Listing models must never silently pin a previous turn's settings.
        const current = this.codexModels.get(nativeId)
          ?? (this.historyModel?.sessionId === sessionId ? this.historyModel.current : undefined)
          ?? thread?.current ?? this.codexModelHint(sessionId) ?? { provider: 'codex', model: '' }
        const permissionPreset = this.codexPermission?.sessionId === sessionId ? this.codexPermission.preset : thread?.permissionPreset
        return {
          permissionPreset, current, routable: models.length > 0,
          refreshAfter: this.codexModelCatalog ? this.codexModelCatalog.fetchedAt + CODEX_MODEL_CATALOG_TTL_MS : 0,
          groups: models.length ? [{ id: 'codex', name: 'Codex', models }] : [],
        }
      }
      const cached = this.codexModelCatalog?.models
      options?.onSnapshot?.(snapshot(cached ?? []))
      const [thread, models] = await Promise.all([
        options?.alongsideHistory || this.historyModel?.sessionId === sessionId ? undefined
          : new CodexRemoteClient(core).history(nativeId, undefined, false)
            .then(view => ({ current: codexModelSelection(view.session), permissionPreset: view.permissionPreset })).catch(() => undefined),
        this.readCodexModels().catch(error => {
          if (cached && core === this.core) return cached
          throw error
        }),
      ])
      if (core !== this.core) throw new Error('The remote connection changed.')
      return snapshot(models, thread)
    }
    if (backend !== 'harness') throw new Error('当前后端未提供会话模型。')
    let models: SessionModels
    let permissions: SessionModels['permissionOptions']
    let preset: string | undefined
    try {
      models = toSessionModels(await this.requireAlpha().sessionModels(sessionId))
      const projection = await this.sessionProjections(sessionId).catch(() => ({} as Record<string, unknown>))
      const values = projection.permissions
      if (isRecord(values)) {
        preset = typeof values.currentValue === 'string' ? values.currentValue : undefined
        if (Array.isArray(values.options)) permissions = values.options.flatMap(option =>
          isRecord(option) && typeof option.value === 'string' && option.value !== 'custom'
            ? [{id:option.value, name:typeof option.name === 'string' ? option.name : undefined,
              description:typeof option.description === 'string' ? option.description : undefined}] : [])
      }
      const selected = readModelSelection(projection.modelSelection)
      if (selected) models = withSessionModel(models, selected, backend)
    } catch (error) {
      throw toReadableError(error)
    }
    return { ...models, permissionPreset:preset, permissionOptions:permissions }
  }

  /** Switch the session model; returns the selection the Host confirmed. */
  async selectModel(sessionId: string, selection: ModelSelection): Promise<ModelSelection> {
    if (typeof selection?.provider !== 'string' || selection.provider.length === 0
      || typeof selection.model !== 'string' || selection.model.length === 0) {
      throw new Error('Invalid model selection.')
    }
    if (sessionBackendFromId(sessionId) === 'claude') {
      if (this.claudeMode() !== 'acp') throw new Error('切换 Claude 模型需要 ACP 适配器。')
      this.requireClaudeSession(sessionId)
      this.historyController?.signal.throwIfAborted()
      const { nativeId } = splitAgentSessionId(sessionId)
      if (!this.ownedClaudeSessions.has(nativeId)) throw new Error('请先在本设备继续此 Claude 会话。')
      const acp = this.acpClient()
      try {
        return await acp.selectModel(nativeId, 'claude', selection)
      } finally {
        await acp.call('xw/releaseClaudeInput', { sessionId: nativeId }).catch(() => {})
      }
    }
    if (sessionBackendFromId(sessionId) === 'codex') {
      if (selection.provider !== 'codex') throw new Error('请选择 Codex 模型。')
      this.codexModels.set(splitAgentSessionId(sessionId).nativeId, selection)
      return selection
    }
    let selected
    try {
      selected = await this.requireAlpha().sessionSelectModel(sessionId, {
        provider: selection.provider,
        model: selection.model,
        ...(selection.reasoningEffort === undefined ? {} : { reasoningEffort: selection.reasoningEffort }),
      })
    } catch (error) {
      throw toReadableError(error)
    }
    return toModelSelection(selected)
  }

  private async codexGoal(nativeId: string, objective?: string): Promise<CommandResult> {
    const settings = objective && this.hostRuntimeCapabilities()?.codexServiceTier === 'supported'
      ? this.codexTurnModel(nativeId) : {}
    let result: unknown
    try {
      result = await new CodexRemoteClient(this.requireCore()).request(
        objective === undefined ? 'thread/goal/get' : 'thread/goal/set',
        { threadId: nativeId, ...(objective !== undefined && { objective, ...settings }) },
      )
    } catch (error) {
      if (isRecord(error) && ['METHOD_NOT_ALLOWED','METHOD_NOT_FOUND'].includes(String(error.code))) {
        throw new Error('当前主机缺少 Codex 目标接口。请更新 XW Code Host 和主机上的 Codex 后重试。')
      }
      throw error
    }
    if (isRecord(result) && result.goal === null && objective === undefined) return {kind:'success', text:'当前会话尚未设置目标。'}
    const goal = isRecord(result) ? result.goal : undefined
    if (!isRecord(goal) || goal.threadId !== nativeId || typeof goal.objective !== 'string' || typeof goal.status !== 'string' ||
        (objective !== undefined && goal.objective !== objective)) {
      throw new Error('未收到 Codex 对当前会话目标的确认。')
    }
    const sessionId = 'codex:' + nativeId
    if (objective !== undefined && this.newCodexThreads.delete(nativeId) && this.historyCache.get(sessionId)?.messages.length === 0) {
      this.historyCache.delete(sessionId)
    }
    const labels: Record<string, string> = {
      active:'进行中', paused:'已暂停', blocked:'受阻', usageLimited:'用量受限', budgetLimited:'预算受限', complete:'已完成',
    }
    return { kind:'success', text:`目标（${labels[goal.status] ?? goal.status}）：${goal.objective}` }
  }

  /** Switch the Host-side permission preset (e.g. `workspace-write`). */
  async selectPermission(sessionId: string, preset: PermissionPreset): Promise<void> {
    if (typeof preset !== 'string' || preset.trim().length === 0) throw new Error('Invalid permission preset.')
    const backend = sessionBackendFromId(sessionId)
    const notification = this.permissionNotification
    const generation = this.selectionGeneration
    const stillCurrent = () => this.currentSessionId === sessionId
      && this.selectionGeneration === generation && this.permissionNotification === notification
    if (backend === 'codex') {
      if (preset !== 'workspace-write' && preset !== 'danger-full-access' && preset !== 'auto-review') throw new Error('Codex 不支持此权限模式。')
      const result = await new CodexRemoteClient(this.requireCore()).request('thread/resume', {threadId:splitAgentSessionId(sessionId).nativeId, permissionPreset:preset})
      if (stillCurrent()) this.publishCodexPermission(sessionId, codexPermissionMode(result))
      return
    }
    if (backend !== 'harness') throw new Error('此会话仅支持查看历史。')
    try {
      await this.requireAlpha().sessionSelectPermission(sessionId, preset)
      if (!stillCurrent()) return
      const values = await this.sessionProjections(sessionId).then(result => result.permissions).catch(() => undefined)
      if (stillCurrent()) {
        this.options.onEvent({ type: 'session/permission', sessionId,
          preset: isRecord(values) && typeof values.currentValue === 'string' ? values.currentValue : undefined })
      }
    } catch (error) {
      throw toReadableError(error)
    }
  }

  /** Persist positive/negative feedback for one assistant message on the Host. */
  /**
   * Read the raw Host session projection snapshot
   * (`session/projections` unary RPC). Used to discover client-view units such
   * as `contextPressure` / `contextBreakdown` when the Host exposes them.
   */
  async sessionProjections(sessionId: string): Promise<Record<string, unknown>> {
    // Codex/ACP sessions have no Harness projection; the unified footer simply
    // sees an empty projection rather than a Host error.
    if (sessionBackendFromId(sessionId) !== 'harness') return {}
    this.requireAlpha()
    try {
      const gateway = new RemoteTypertGateway(this.requireCore())
      const value = await gateway.call<unknown>('session/projections', {
        args: { request: { sessionId } },
      })
      const record = (candidate: unknown): Record<string, unknown> | undefined =>
        candidate !== null && typeof candidate === 'object' && !Array.isArray(candidate)
          ? (candidate as Record<string, unknown>)
          : undefined
      const outer = record(value) ?? {}
      const values = record(outer.values) ?? record(record(outer.value)?.values)
      return values ?? outer
    } catch (error) {
      throw toReadableError(error)
    }
  }

  async setMessageFeedback(
    sessionId: string,
    messageId: string,
    rating: 'positive' | 'negative',
  ): Promise<void> {
    if (typeof sessionId !== 'string' || sessionId.trim().length === 0) {
      throw new Error('A session id is required to rate a message.')
    }
    if (typeof messageId !== 'string' || messageId.trim().length === 0) {
      throw new Error('A message id is required to rate a message.')
    }
    if (rating !== 'positive' && rating !== 'negative') throw new Error('Invalid feedback rating.')
    try {
      await this.requireAlpha().messageFeedbackPut(sessionId.trim(), messageId.trim(), rating)
    } catch (error) {
      throw toReadableError(error)
    }
  }

  async accountQuota(sessionId: string, options?: AccountQuotaOptions): Promise<AccountQuota> {
    const backend = sessionBackendFromId(sessionId)
    if (backend !== 'codex' && backend !== 'harness') return { status: 'unavailable', reason: 'unsupported' }
    return this.backendAccountQuota(backend, options)
  }

  cachedAccountQuota(backend: AccountQuotaBackend): AccountQuota | undefined {
    return this.accountQuotas.peek(backend)
  }

  private invalidateAccountQuota(backend: AccountQuotaBackend): void {
    this.accountQuotas.invalidate(backend)
    this.options.onEvent({ type: 'quota-invalidated', backend })
  }

  async backendAccountQuota(backend: AccountQuotaBackend, options?: AccountQuotaOptions): Promise<AccountQuota> {
    if (this.closedByUser) throw new Error('尚未连接主机，请先连接后再试。')
    if (backend === 'codex' && options?.force && this.waitingForCodex()) {
      const core = this.core
      await this.checkCodexReady()
      if (core !== this.core || this.closedByUser) throw new Error('主机连接已切换。')
    }
    return this.accountQuotas.get(backend, options)
  }

  private async readAccountQuota(backend: AccountQuotaBackend): Promise<AccountQuota> {
    const capabilities = this.hostRuntimeCapabilities()
    const support = backend === 'codex' ? capabilities?.codexQuota : capabilities?.dshQuota
    // A legacy Host may answer a quota read without declaring the extension.
    if (this.features && support && support !== 'unknown') {
      const agent = agentBackendsFromFeatures(this.features).find(item => item.backend === backend)
      if (agent?.enabled === false) return { status: 'unavailable', reason: 'backend-disabled' }
      if (support === 'unsupported') return { status: 'unavailable', reason: 'unsupported-host' }
      if (agent?.enabled && !agent.available) return { status: 'unavailable', reason: 'backend-unavailable' }
    }
    try {
      if (backend === 'codex') {
        const codex = new CodexRemoteClient(this.requireCore())
        return codexAccountQuota(await codex.request('account/rateLimits/read', {}))
      }
      const client = {
        version: appPackage.version,
        locale: globalThis.navigator?.language || 'zh-CN',
        timezoneOffsetSeconds: -new Date().getTimezoneOffset() * 60,
      }
      const wallet = await new RemoteTypertGateway(this.requireCore()).call('account/getBalance', { args: { client } })
      return dshAccountQuota(wallet)
    } catch (error) {
      const code = isRecord(error) ? String(error.code) : ''
      if (code === 'CODEX_AUTH_REQUIRED') return { status: 'unavailable', reason: 'authentication' }
      if (code === 'CODEX_UNAVAILABLE') return { status: 'unavailable', reason: 'backend-unavailable' }
      if (code === 'FEATURE_NOT_SUPPORTED' || code === 'NOT_SUPPORTED') return { status: 'unavailable', reason: 'unsupported' }
      if (['METHOD_NOT_ALLOWED', 'METHOD_NOT_FOUND', 'ENDPOINT_NOT_ALLOWED', 'TYPERT_ENDPOINT_NOT_ALLOWED'].includes(code)) {
        return { status: 'unavailable', reason: 'unsupported-host' }
      }
      throw error
    }
  }

  /**
   * Footer statistics for one session.
   *
   * Primary source is the session-list projection (`tokenUsage`, and on newer
   * Hosts `sessionStats` / `contextPressure`). Two fields degrade on Host 0.6.4,
   * which does not emit those newer projections:
   *   - contextTokens: taken **only** from the history page already loaded by
   *     the UI (its latest `assistant/chunk` usage chunk) or from live
   *     `usage/updated` frames. This method never opens a history/follow stream
   *     of its own — a concurrent one would cancel the UI's transcript load;
   *   - contextWindow: fall back to the model catalog's `contextWindow`, then to
   *     the known DeepSeek 512k window (unknown models are not guessed).
   */
  async sessionUsage(sessionId: string): Promise<RemoteUsage> {
    const backend = sessionBackendFromId(sessionId)
    if (backend === 'codex') return this.codexUsage.get(sessionId) ?? {}
    if (backend !== 'harness') return {}
    const alpha = this.requireAlpha()
    let values: Record<string, unknown> = {}
    try {
      const sessions = await alpha.sessionList()
      const session = sessions.find(item => item.sessionId === sessionId)
      const projectionValues = session?.projections?.values
      if (projectionValues !== undefined && typeof projectionValues === 'object' && projectionValues !== null) {
        values = projectionValues as Record<string, unknown>
      }
    } catch (error) {
      throw toReadableError(error)
    }
    // `session/list` only carries durable projections; the full projection
    // snapshot (contextPressure/contextBreakdown/sessionStats/tokenUsage) is
    // available through the unary `session/projections` endpoint. Use it so the
    // footer matches the DSH desktop numbers exactly, and fall back silently on
    // older Hosts.
    try {
      const projections = await this.sessionProjections(sessionId)
      if (Object.keys(projections).length > 0) values = { ...values, ...projections }
    } catch {
      // Keep the session/list values.
    }

    const contextPressure = readContextPressure(values.contextPressure)
    let selection = readModelSelection(values.modelSelection)
    let modelContextWindow: number | undefined
    const cachedModel = this.modelWindowCache.get(sessionId)
    if (cachedModel !== undefined) {
      selection = selection ?? cachedModel.selection
      modelContextWindow = cachedModel.contextWindow
    } else if (contextPressure?.contextWindow === undefined || selection === undefined) {
      // The model catalog is only needed when the projection lacks the context
      // window or the current selection. A Host without `session/modelCatalog`
      // simply degrades: swallow the error and keep the fallback chain. The
      // cache entry (even a partial one) prevents a catalog RPC on every poll.
      try {
        const catalog = await alpha.sessionModels(sessionId)
        selection = toModelSelection(catalog.current)
        modelContextWindow = readModelContextWindow(catalog as unknown, selection)
        this.modelWindowCache.set(sessionId, {
          selection,
          ...(modelContextWindow === undefined ? {} : { contextWindow: modelContextWindow }),
        })
      } catch {
        // No catalog on this Host (or an invalid one): keep the projection data.
      }
    }

    // IMPORTANT: never start a `session/history`/follow stream here. The UI
    // opens its own history stream for the session, and a second concurrent
    // request supersedes/cancels it (regression: blank transcript on large
    // sessions). Only consume values already observed by `loadHistory()` or by
    // live `usage/updated` frames; without a cache `contextTokens` is omitted.
    // History seeds this cache; live observations can then replace it in either
    // direction (e.g. context compaction). The history snapshot stays unchanged.
    const contextTokens = this.usageContextCache.get(sessionId)?.tokens

    // Host 0.6.4 projects no sessionStats: fold turns/steps/model+tool time and
    // TTFT from the loaded history window (already cached — no new stream/RPC).
    const historyStats = this.historyStatsCache.get(sessionId)
    const mergedSessionStats = mergeSessionStats(readSessionStats(values.sessionStats), historyStats)
    const usage = usageFromParts({
      tokenUsage: values.tokenUsage,
      // Keep the raw projection when no history stats are cached yet.
      sessionStats: mergedSessionStats ?? values.sessionStats,
      contextPressure: values.contextPressure,
      contextTokens,
      modelContextWindow,
      ...(selection === undefined ? {} : { selection }),
    })
    if (historyStats !== undefined && Object.keys(historyStats).length > 0) usage.historyStats = { ...historyStats }
    return usage
  }

  /**
   * Read a workspace file through the Host file viewer
   * (`workspaceFiles/readBytes`) for markdown images and local file links.
   *
   * The request goes through `RemoteTypertGateway` (the same
   * `harness.remote.call` RPC the verified dump used) so oversized replies are
   * transparently transferred and binary payloads are base64-normalized by the
   * gateway. `path` must be workspace-relative. One call returns at most
   * `MAX_HOST_FILE_READ_BYTES` (2 MiB); read bigger files by looping with
   * `offset` until `eof` is true (`bytes` is the whole file size).
   */
  async readFile(sessionId: string, path: string, options?: ReadFileOptions): Promise<HostFileRead> {
    // Ensure the connection/alpha stack is ready before touching the core.
    this.requireAlpha()
    const gateway = new RemoteTypertGateway(this.requireCore())
    try {
      return await executeHostFileRead(
        (endpoint, args) => gateway.call(endpoint, { args }),
        sessionId,
        path,
        options,
      )
    } catch (error) {
      throw toReadableError(error)
    }
  }

  /**
   * List a workspace directory (`workspaceFiles/list`). The UI uses this to
   * resolve markdown-relative paths that miss the workspace-root prefix (e.g.
   * the transcript says `app/x.png` but the file is `xw-code-web/app/x.png`).
   * `path` defaults to the workspace root and must be workspace-relative.
   */
  async listDir(sessionId: string, path = '.'): Promise<WorkspaceEntry[]> {
    this.requireAlpha()
    const gateway = new RemoteTypertGateway(this.requireCore())
    try {
      return await executeHostListDir(
        (endpoint, args) => gateway.call(endpoint, { args }),
        sessionId,
        path,
      )
    } catch (error) {
      throw toReadableError(error)
    }
  }

  /**
   * Run a Host slash command (`/goal`, `/plan`, `/compact`, `/feedback`,
   * `/export`, ...) through the official `commands/execute` endpoint.
   *
   * `HarnessAlphaClient.sessionExecuteCommand()` adds the version-dependent
   * `submittedAttachments`/`images` field itself, so the line is passed through
   * unchanged. Empty input is rejected locally, before any RPC.
   */
  async executeCommand(sessionId: string, line: string): Promise<CommandResult> {
    try {
      const {backend, nativeId} = splitAgentSessionId(sessionId)
      if (backend === 'codex' && /^\/goal(?:\s|$)/.test(line.trim())) {
        return await this.codexGoal(nativeId, line.trim().slice(5).trim() || undefined)
      }
      return await executeHostCommand(
        (id, command) => this.requireAlpha().sessionExecuteCommand(id, command),
        sessionId,
        line,
      )
    } catch (error) {
      throw toReadableError(error)
    }
  }

  private rememberHistory(sessionId: string, snapshot: HistorySnapshot): void {
    if (this.historyModel?.sessionId === sessionId && this.historyModel.current) snapshot.codexModel = this.historyModel.current
    this.historyCache.delete(sessionId)
    snapshot.bytes = historyBytes(snapshot)
    this.historyCache.set(sessionId, snapshot)
    trimHistory(this.historyCache, 8, this.currentSessionId ?? sessionId)
  }

  private async loadHistory(sessionId: string, limit: number): Promise<ChatMessage[]> {
    const alpha = this.requireAlpha()
    const generation = this.selectionGeneration
    const previousContext = this.usageContextCache.get(sessionId)
    const page = await alpha.sessionHistory(sessionId, undefined, limit)
    if (generation !== this.selectionGeneration || alpha !== this.alpha) throw new DOMException('Session changed', 'AbortError')
    const messages = foldHistory(page.events, sessionId)
    const contextTokens = latestUsageContextTokens(page.events)
    if (contextTokens !== undefined && this.usageContextCache.get(sessionId) === previousContext) {
      this.usageContextCache.set(sessionId, { tokens: contextTokens })
    }
    const earliestSeq = earliestEventSeq(page.events)
    const latestSeq = page.events.reduce((max, entry) => Math.max(max, eventSeq(entry) ?? -1), -1)
    if (sessionId === this.currentSessionId && latestSeq >= 0) {
      this.options.onEvent({ type: 'session/historyRevision', sessionId, revision: String(latestSeq) })
    }
    this.rememberHistory(sessionId, {
      messages,
      limit,
      surface: priceSurfacePage(page.events),
      hasMore: page.hasMore === true,
      ...(earliestSeq === undefined ? {} : { earliestSeq }),
    })
    // Fold conversation statistics (model/tool time, TTFT, decode speed,
    // context breakdown) from the same page — no extra RPC.
    this.historyStatsCache.set(
      sessionId,
      foldHistoryStats(page.events, {
        ...(contextTokens === undefined ? {} : { contextTokens }),
        hasMore: page.hasMore === true,
      }),
    )
    // A new page invalidates an earlier on-demand breakdown.
    this.contextBreakdownCache.delete(sessionId)
    return messages.map(message => ({ ...message }))
  }

  /**
   * On-demand context breakdown for the header card.
   *
   * The official DSH `contextBreakdown` projection is a heuristic composition of
   * the **whole retained surface** (last surviving non-empty `system/message` is
   * "system", every other visible node is "messages", tool schemas come from the
   * latest `request/header`). It is not provider context pressure, so the sum
   * may be lower than the usage `contextTokens`.
   *
   * The loaded window usually starts after the last `request/header`/`system`,
   * so this pages **backwards with unary `session/page` calls**
   * (`sessionHistory(sessionId, beforeSeq, 200)`, which never opens/replaces the
   * live follow stream) up to 30 pages, retaining only numeric prices and edits. The
   * result is cached for 5 minutes; `undefined` when nothing could be priced
   * (e.g. the session was never loaded).
   */
  async contextBreakdown(sessionId: string): Promise<ContextBreakdown | undefined> {
    if (sessionBackendFromId(sessionId) !== 'harness') return undefined
    const generation = this.selectionGeneration
    const cached = this.contextBreakdownCache.get(sessionId)
    if (cached !== undefined && cached.expiresAt > Date.now()) {
      return cached.value === undefined ? undefined : { ...cached.value }
    }
    // Prefer the Host's own `contextBreakdown` projection: this is the exact
    // number the DSH desktop shows (system prompt included). Only fall back to
    // the client-side history estimate when an older Host omits the unit.
    try {
      const projections = await this.sessionProjections(sessionId)
      if (generation !== this.selectionGeneration) return undefined
      const raw = projections.contextBreakdown
      if (raw !== null && typeof raw === 'object' && !Array.isArray(raw)) {
        const source = raw as Record<string, unknown>
        const number = (candidate: unknown): number | undefined =>
          typeof candidate === 'number' && Number.isFinite(candidate) && candidate >= 0
            ? candidate
            : undefined
        const systemTokens = number(source.systemTokens)
        const toolsTokens = number(source.toolsTokens)
        const messagesTokens = number(source.messageTokens) ?? number(source.messagesTokens)
        if (systemTokens !== undefined || toolsTokens !== undefined || messagesTokens !== undefined) {
          const value: ContextBreakdown = {
            ...(systemTokens === undefined ? {} : { systemTokens }),
            ...(toolsTokens === undefined ? {} : { toolsTokens }),
            ...(messagesTokens === undefined ? {} : { messagesTokens }),
            estimated: false,
          }
          this.contextBreakdownCache.set(sessionId, { value, expiresAt: Date.now() + CONTEXT_BREAKDOWN_TTL_MS })
          return { ...value }
        }
      }
    } catch {
      // Older Host or transient failure: fall back to the history estimate.
    }
    if (generation !== this.selectionGeneration) return undefined
    const snapshot = this.historyCache.get(sessionId)
    if (snapshot === undefined) return undefined
    // Reduce each page to prices before requesting the next one. Prunes and
    // replacements are applied across page boundaries after sorting by seq.
    const collected = [...(snapshot.surface ?? [])]
    let beforeSeq = snapshot.earliestSeq
    if (snapshot.hasMore === true && beforeSeq !== undefined) {
      const alpha = this.requireAlpha()
      for (let page = 0; page < CONTEXT_BREAKDOWN_MAX_PAGES && beforeSeq !== undefined; page += 1) {
        let result
        try {
          result = await alpha.sessionHistory(sessionId, beforeSeq, CONTEXT_BREAKDOWN_PAGE_SIZE)
        } catch {
          break
        }
        if (generation !== this.selectionGeneration || this.historyCache.get(sessionId) !== snapshot) return undefined
        collected.push(...priceSurfacePage(result.events))
        const earliest = earliestEventSeq(result.events)
        if (result.hasMore !== true || earliest === undefined || earliest >= beforeSeq) break
        beforeSeq = earliest
      }
    }

    if (generation !== this.selectionGeneration || this.historyCache.get(sessionId) !== snapshot) return undefined
    const estimate = foldSurfaceRecords(collected)
    const value = estimate.surfaceTokens === 0 && estimate.toolsTokens === 0
      ? undefined
      : composeContextBreakdown(estimate)
    this.contextBreakdownCache.set(sessionId, { value, expiresAt: Date.now() + CONTEXT_BREAKDOWN_TTL_MS })
    return value === undefined ? undefined : { ...value }
  }

  /** loadHistory computes statistics before releasing the raw events. */
  async historyStats(sessionId: string): Promise<HistoryStats> {
    return { ...this.historyStatsCache.get(sessionId) }
  }

  private requireAlpha(): HarnessAlphaClient {
    if (this.alpha === undefined) throw new Error('尚未连接主机，请先连接后再试。')
    return this.alpha
  }

  private requireCore(): RemoteClientCore {
    if (this.core === undefined) throw new Error('尚未连接主机，请先连接后再试。')
    return this.core
  }

  private handleFrame(frame: HarnessClientFrame): void {
    let events: ChatEvent[]
    try {
      events = this.mapper.map(frame)
    } catch {
      // A malformed frame must never break the event pump.
      return
    }
    for (const event of events) {
      if (event.type === 'session/updated' && event.title !== undefined) {
        const cached = this.harnessTitles.get(event.sessionId)
        if (event.titleSeq !== undefined && cached?.seq !== undefined && event.titleSeq < cached.seq) continue
        this.harnessTitles.set(event.sessionId, { title: event.title, seq: event.titleSeq, arrival: ++this.titleArrival })
        if (cached?.title === event.title) continue
      }
      if (event.type === 'session/permission' && event.sessionId === this.currentSessionId) ++this.permissionNotification
      if (event.type === 'quota-invalidated') this.accountQuotas.clear(event.backend)
      // Cache the live context size (usage chunk / projection) so later
      // `sessionUsage()` calls need no history read of their own.
      if (event.type === 'usage/updated' && event.usage.contextTokens !== undefined) {
        this.usageContextCache.set(event.sessionId, { tokens: event.usage.contextTokens })
      }
      try {
        this.options.onEvent(event)
      } catch {
        // One UI listener must not stop delivery to the others.
      }
    }
  }

  private handleCoreClose(core: RemoteClientCore, error?: Error): void {
    if (this.core !== core) return
    this.accountQuotas.clear()
    this.mapper.reset()
    this.abortHarnessWaits()
    void this.claudeSession?.close()
    this.claudeSession = undefined
    for (const session of this.claudeBackground.values()) void session.close()
    this.claudeBackground.clear()
    this.claudePermissions.clear()
    this.newClaudeSessions.clear()
    this.ownedClaudeSessions.clear()
    this.lastClaudeFailure.clear()
    ++this.selectionGeneration
    this.historyController?.abort()
    this.currentSessionId = undefined
    this.codexStream = undefined
    this.alpha = undefined
    this.core = undefined
    this.transport = undefined
    this.historyCache.clear()
    this.modelWindowCache.clear()
    this.usageContextCache.clear()
    this.codexUsage.clear()
    this.historyStatsCache.clear()
    this.contextBreakdownCache.clear()
    this.lastCatalogs.clear()
    this.harnessTitles.clear()
    this.catalogRequests.clear()
    this.codexCatalogCache = undefined
    this.newCodexThreads.clear()
    this.rejectedCodexPrompts.clear()
    this.codexModels.clear()
    this.codexModelCatalog = undefined
    this.codexModelRequest = undefined
    this.historyModel = undefined
    this.codexTurnByThread.clear()
    this.hiddenSessionIds.clear()
    if (this.closedByUser) return
    const readable = authorizationFailure(error) ?? toReadableError(error ?? new Error('The remote connection closed.'))
    // Recovery owns connection errors. A chat error would survive reconnection in the composer.
    this.setState('disconnected', readable)
  }

  private setState(state: ConnectionState, error?: Error): void {
    this.state = state
    clearTimeout(this.codexReadyTimer)
    this.codexReadyProbe = undefined
    if (state === 'connected') this.scheduleCodexCheck()
    try {
      this.options.onState(state, error)
    } catch {
      // ignore listener failures
    }
  }
}

function catalogHarnessTitle(session: HarnessRemoteSession): string | undefined {
  const values = session.projections?.values
  return harnessTitle(values?.title) ?? harnessTitle(values?.sessionTitle) ??
    (session.title === 'Untitled session' ? undefined : harnessTitle(session.title))
}

function toSessionInfo(session: HarnessRemoteSession, workspaceId: string | undefined, title = catalogHarnessTitle(session)): SessionInfo {
  return {
    sessionId: session.sessionId,
    ...(workspaceId === undefined ? {} : { workspaceId }),
    ...(typeof session.cwd === 'string' && session.cwd.length > 0 ? { cwd: session.cwd } : {}),
    title: title ?? '未命名会话',
    ...(typeof session.updatedAt === 'number' ? { updatedAt: session.updatedAt } : {}),
    ...(Number.isSafeInteger(session.projections?.asOfSeq) ? { historyRevision: String(session.projections!.asOfSeq) } : {}),
    running: session.running === true,
    ...(typeof session.agentAvailable === 'boolean' ? { agentAvailable: session.agentAvailable } : {}),
    ...(session.blank === undefined ? {} : { blank: session.blank }),
  }
}

function clampHistoryLimit(limit: number | undefined): number {
  if (limit === undefined || !Number.isSafeInteger(limit) || limit <= 0) return DEFAULT_HISTORY_LIMIT
  return Math.min(limit, MAX_HISTORY_LIMIT)
}

/** Legacy Codex pages can split a tool call from its result. Fold the complete
 * event stream once, keeping the first page's observation and upper bound. */
async function readCodexPages(codex: CodexRemoteClient, threadId: string, limit: number, signal?: AbortSignal) {
  const params = { threadId, maxMessages: Math.min(200, limit) }
  const first = await codex.request('dsh/sessionHistory', params, signal)
  signal?.throwIfAborted()
  if (!isRecord(first) || !Array.isArray(first.records)) throw new Error('Codex 历史记录格式无效。')
  if (first.hasMore !== true) return first
  const throughSeq = first.cursor
  const invalid = () => new Error('Codex 历史分页不完整，请重试。')
  if (typeof throughSeq !== 'number' || !Number.isSafeInteger(throughSeq) || throughSeq < 0) throw invalid()
  const pages: unknown[][] = []
  const questionItems = Object.create(null) as Record<string, unknown>
  let page: unknown = first
  let beforeSeq = throughSeq + 1
  while (true) {
    signal?.throwIfAborted()
    if (!isRecord(page) || !Array.isArray(page.records) || !page.records.length) throw invalid()
    let previous = -1
    for (const record of page.records) {
      const seq = record?.event?.seq
      if (!Number.isSafeInteger(seq) || seq <= previous || seq >= beforeSeq) throw invalid()
      previous = seq
    }
    pages.push(page.records)
    if (isRecord(page.questionItems)) Object.assign(questionItems, page.questionItems)
    if (page.hasMore === false) break
    // Bound repeated full-thread projections on broken or incompatible Hosts.
    // Never advertise a partial transcript as complete when this limit is hit.
    beforeSeq = page.records[0].event.seq
    if (page.hasMore !== true || beforeSeq === 0 || pages.length >= 256) throw invalid()
    page = await codex.request('dsh/sessionHistory', { ...params, beforeSeq, throughSeq }, signal)
  }
  return { ...first, records: pages.reverse().flat(), questionItems, hasMore: false }
}

function earliestEventSeq(entries: HarnessHistoryEntry[]): number | undefined {
  let earliest: number | undefined
  for (const entry of entries) {
    const seq = eventSeq(entry)
    if (seq !== undefined && (earliest === undefined || seq < earliest)) earliest = seq
  }
  return earliest
}

function eventSeq(entry: HarnessHistoryEntry | undefined): number | undefined {
  const seq = entry?.event?.seq
  return typeof seq === 'number' && Number.isFinite(seq) ? seq : undefined
}

function codexPromptInput(text: string, images: PromptImage[]) {
  return [
    ...(text.trim() ? [{ type: 'text', text }] : []),
    ...images.map(({ mediaType, data }) => ({ type: 'image', mediaType, data })),
  ]
}

function sameWriteControl(a: CodexWriteControl, b: CodexWriteControl): boolean {
  return a.canRelease === b.canRelease && a.turnId === b.turnId && a.canTakeOver === b.canTakeOver &&
    a.canSteer === b.canSteer && a.canQueue === b.canQueue
}

function readWriteControl(value: unknown): CodexWriteControl | undefined {
  if (!isRecord(value) || typeof value.canRelease !== 'boolean') return undefined
  if (value.turnId !== undefined && (typeof value.turnId !== 'string' || !value.turnId)) return undefined
  return {
    canRelease: value.canRelease,
    ...(value.canTakeOver === true && { canTakeOver: true }),
    ...(value.canSteer === true && { canSteer: true }),
    ...(value.canQueue === true && { canQueue: true }),
    ...(value.turnId === undefined ? {} : { turnId: value.turnId }),
  }
}

function readCodexQuestion(value: unknown): CodexQuestionRequest | undefined {
  if (!isRecord(value) || typeof value.handle !== 'string' || typeof value.canAnswer !== 'boolean' ||
      !Array.isArray(value.questions) || !value.questions.length || !value.questions.every(q =>
        isRecord(q) && typeof q.id === 'string' && typeof q.header === 'string' && typeof q.question === 'string' &&
        typeof q.isSecret === 'boolean' && typeof q.isOther === 'boolean' &&
        (q.options == null || (Array.isArray(q.options) && q.options.every(o =>
          isRecord(o) && typeof o.label === 'string' && typeof o.description === 'string'))))) return
  return { handle: value.handle, canAnswer: value.canAnswer, questions: value.questions }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * A subagent (child) session is not directly addressable: the Host requires the
 * durable parent address (`{ kind: 'subagent', parentSessionId, childSessionId }`)
 * for `session/follow` / `session/prompt`. Different Harness generations expose
 * the parent link differently, so check the summary field and the projection
 * values that carry `origin: 'subagent'` / `parentSessionId`.
 */
function isSubagentSession(session: HarnessRemoteSession): boolean {
  if (typeof session.parentSessionId === 'string' && session.parentSessionId.length > 0) return true
  const values = session.projections?.values
  if (values === undefined) return false
  if (values.origin === 'subagent') return true
  const projectedParent = values.parentSessionId
  return typeof projectedParent === 'string' && projectedParent.length > 0
}

/** Host wording for "this is a subagent session, address its parent instead". */
function isSubagentAddressError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  return /durable parent|subagent session/i.test(message)
}
