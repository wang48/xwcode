/**
 * Frozen contract between the transport layer (`src/lib`) and the UI (`src/ui`).
 *
 * Nothing in here may depend on React. UI code must only touch the
 * `RemoteClient` interface; transport code must implement it exactly.
 */

export interface AccountInfo {
  account: string
  displayName?: string
  serverUrl: string
}

export interface HostDirectoryEntry {
  deviceId: string
  name: string
  platform: string
  online: boolean
  lastSeenAt?: number
  clientVersion?: string
  harnessVersion?: string
}

export interface RemoteHostInfo extends HostDirectoryEntry {
  identityKey: string
  membershipId: string
  /** Live Host capability, when reported by the Relay directory. */
  webRtcEnabled?: boolean
}

/** Data-plane telemetry only. Do not expose addresses, ICE credentials or control URLs. */
export interface HostConnectionDetails {
  hostDeviceId: string
  /** WebRTC without a path means no selected pair was reported by the browser. */
  mode: 'LAN' | 'P2P' | 'TURN' | 'Relay' | 'WebRTC'
  bytesSent: number
  bytesReceived: number
  rttMs?: number
}

export type HostCapabilitySupport = 'supported' | 'unsupported' | 'unknown'

/** Extensions declared by the connected process. 'unknown' preserves pre-declaration Hosts. */
export interface HostRuntimeCapabilities {
  hostDeviceId: string
  codexSubmit: HostCapabilitySupport
  codexNativeQueue: HostCapabilitySupport
  codexQueueManagement: HostCapabilitySupport
  codexServiceTier: HostCapabilitySupport
  codexQuota: HostCapabilitySupport
  dshQuota: HostCapabilitySupport
  claudeInput?: HostCapabilitySupport
  claudeDesktop?: HostCapabilitySupport
  claudeDesktopText?: HostCapabilitySupport
}

/**
 * Agent surface a workspace/session belongs to. `harness` is the native DSH
 * domain; every other backend is reached through the Host's Codex App Server
 * (`codex`) or Agent ACP gateway (`agent.acp.*`).
 */
export type AgentBackend =
  | 'harness'
  | 'codex'
  | 'cursor'
  | 'claude'
  | 'opencode'
  | 'pi'
  | 'antigravity'
  | 'hermes'

/** Availability of one agent backend on the connected Host. */
export interface AgentBackendStatus {
  backend: AgentBackend
  available: boolean
  /** Omitted when the Host cannot distinguish configuration from readiness. */
  enabled?: boolean
  /** Human-readable reason when `available` is false. */
  reason?: string
}

export interface WorkspaceInfo {
  workspaceId: string
  title: string
  path: string
  sessionIds: string[]
  /** Present when a non-paginated catalog returned its maximum number of rows. */
  sessionListLimit?: number
  /** Agent surface that owns this workspace (absent = native Harness). */
  backend?: AgentBackend
}

export interface SessionInfo {
  sessionId: string
  /** Resolved from the Host workspace catalog when available. */
  workspaceId?: string
  /** Host working directory for the session (used to resolve local file paths). */
  cwd?: string
  title: string
  updatedAt?: number
  /** Opaque Host history cursor; useful when multiple writes share a timestamp. */
  historyRevision?: string
  /** Optional hint from thread/list, never a model override for the next turn. */
  modelSelection?: ModelSelection
  running?: boolean
  /** DSH has the agent loaded in this process. Only meaningful on a fresh session/list. */
  agentAvailable?: boolean
  blank?: boolean
  pinned?: boolean
  /** Host verified a local Claude Desktop Code tab for this native session. */
  claudeDesktop?: boolean
  /** Agent surface that owns this session (absent = native Harness). */
  backend?: AgentBackend
}

export interface SessionCatalog {
  workspaces: WorkspaceInfo[]
  sessions: SessionInfo[]
}

export interface ModelSelection {
  provider: string
  model: string
  reasoningEffort?: string
  /** Native Codex tier. Omit to inherit the thread setting, null to clear it. */
  serviceTier?: string | null
}

export interface ModelOption {
  id: string
  name: string
  description?: string
  reasoning?: { defaultEffort?: string; efforts: Array<{ id: string; name: string; description?: string }> }
  serviceTiers?: Array<{ id: string; name: string; description?: string }>
}

export interface ModelGroup {
  id: string
  name: string
  models: ModelOption[]
}

export interface SessionModels {
  /** Earliest time to refresh this cached catalog on the next menu open. */
  refreshAfter?: number
  permissionOptions?: Array<{ id: string; name?: string; description?: string }>
  permissionPreset?: string
  usesDefault?: boolean
  current: ModelSelection
  routable: boolean
  groups: ModelGroup[]
}

export interface SessionModelOptions {
  /** openSession is already fetching thread metadata and will publish changes. */
  alongsideHistory?: boolean
  /** Show a known selection and any cached options before the catalog arrives. */
  onSnapshot?: (snapshot: SessionModels) => void
}

export interface CreateSessionOptions {
  backend?: 'harness' | 'codex' | 'claude'
  workspaceId?: string
  cwd?: string
}

export interface CommandResult {
  kind: 'success' | 'error'
  text?: string
}

/** Permission preset name as accepted by the Host session. */
export type PermissionPreset = string

export interface TokenUsage {
  uncachedInputTokens?: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
  outputTokens?: number
}

export interface SessionStats {
  turns?: number
  steps?: number
  decodeMs?: number
  decodeTokens?: number
  llmMs?: number
  toolMs?: number
  /** Summed first-token latency over steps that reported it. */
  ttftMs?: number
  /** Number of steps that contributed a first-token latency. */
  ttftSteps?: number
}

/** Per-assistant-message token usage reported by the Host. */
export interface MessageUsage {
  inputTokens?: number
  outputTokens?: number
  totalTokens?: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
}

/** Estimated split of the current context window. */
export interface ContextBreakdown {
  systemTokens?: number
  toolsTokens?: number
  messagesTokens?: number
  /** True when values are derived from the loaded event window instead of a
   *  Host projection. */
  estimated?: boolean
}

/** Passive Codex prefetch must not start a native history read on an index miss. */
export interface HistoryPreviewOptions { indexedOnly?: boolean }

/** Whole-session or loaded-window conversation statistics. */
export interface HistoryStats {
  turns?: number
  steps?: number
  llmMs?: number
  toolMs?: number
  ttftMs?: number
  ttftSteps?: number
  decodeMs?: number
  decodeTokens?: number
  /** True when the numbers only cover the loaded history window. */
  windowScoped?: boolean
  breakdown?: ContextBreakdown
}

export interface ContextPressure {
  pressureTokens?: number
  projectedTokens?: number
  contextWindow?: number
}

/** Footer statistics for one session (tokens, cache, context, speed). */
export interface RemoteUsage {
  tokenUsage?: TokenUsage
  sessionStats?: SessionStats
  contextPressure?: ContextPressure
  /** Latest prompt+output token count observed in the session. */
  contextTokens?: number
  /** Model context window when the Host reports it. */
  contextWindow?: number
  /** Provider's cumulative footer total (input-side for Harness, input + output for Codex). */
  totalTokens?: number
  cacheHitPercent?: number
  decodeTokensPerSecond?: number
  /** Window-folded conversation statistics (used when the Host projects no
   *  `sessionStats`). */
  historyStats?: HistoryStats
}

export type AccountQuotaBackend = 'codex' | 'harness'
export interface AccountQuotaOptions { force?: boolean }

/** Provider-reported account allowance, independent of any conversation's token counters. */
export type AccountQuota =
  | { status: 'available'
      plan?: string
      walletSource?: 'dsh-platform' | 'deepseek-api'
      windows: { label: string; limitId?: string; remainingPercent: number; windowMinutes?: number; resetsAt?: number }[]
      balances: { label: string; value: string; unit?: string }[] }
  | { status: 'unavailable'; reason: 'unsupported' | 'not-reported' | 'authentication' | 'unsupported-host'
      | 'backend-disabled' | 'backend-unavailable' | 'custom-provider' | 'key-rejected' }

/** One range read of a workspace file through the Host file viewer. */
export interface HostFileRead {
  /** Workspace-relative path that was requested. */
  path: string
  absolutePath?: string
  /** File size in bytes (the whole file, not just the returned range). */
  bytes?: number
  offset: number
  eof: boolean
  /** Base64 encoded bytes of the returned range. */
  data: string
}

export interface ReadFileOptions {
  offset?: number
  length?: number
}

/** One entry of a directory listing inside the Host workspace. */
export interface WorkspaceEntry {
  name: string
  /** Workspace-relative path (forward slashes). */
  path: string
  isDirectory: boolean
  size?: number
}

export type ToolState = 'running' | 'completed' | 'failed'

export const PROMPT_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const
export const MAX_PROMPT_IMAGES = 4
export const MAX_PROMPT_IMAGE_BYTES = 8 * 1024 * 1024
export const MAX_PROMPT_TOTAL_BYTES = 12 * 1024 * 1024

export interface PromptImage {
  name: string
  mediaType: string
  data: string
}

export interface PromptOptions {
  draftId?: string
  signal?: AbortSignal
  onWriterWait?: () => void
  onCodexStarted?: (turnId: string) => void
}

export interface ImageReference {
  attachmentId: string
  mediaType?: string
  name?: string
  bytes?: number
  width?: number
  height?: number
}

export interface ChatMessage {
  attachments?: { name: string; uri?: string; reference?: ImageReference }[]
  id: string
  role: 'user' | 'assistant' | 'tool' | 'notice'
  text: string
  createdAt?: number
  /** Assistant chain-of-thought / thinking text (rendered collapsed by the UI). */
  reasoning?: string
  /** Subagent notification metadata (role === 'notice'). */
  noticeKind?: string
  noticeSummary?: string
  claudePermission?: { handle: string; canAllow: boolean }
  senderId?: string
  /** Tool message metadata (role === 'tool'). */
  toolCallId?: string
  toolState?: ToolState
  toolKind?: string
  toolDetail?: string
  /** Host-rendered tool card (short markdown/plain summary). */
  toolCard?: string
  /** Serialized tool input / arguments when the Host provides them. */
  toolInput?: string
  /** Tool result text (truncated by the UI). */
  toolOutput?: string
  /** Tool failure message when the tool call failed. */
  toolError?: string
  /** Token usage reported for this assistant message. */
  usage?: MessageUsage
  /** Completion timestamp of this message (ms since epoch). */
  completedAt?: number
  assistantPhase?: 'commentary' | 'final_answer'
  codexAsyncQuestions?: { id: string; legacyId?: string; title: string; options: string[] }[]
  codexQuestionIntro?: string
  /** Lifecycle of this assistant item, when reported by the host. */
  activityState?: ToolState
  activityKind?: 'reasoning' | 'plan'
  /** Authoritative turn timing, in milliseconds. Independent of individual message times. */
  turnStartedAt?: number
  turnCompletedAt?: number
  turnDurationMs?: number
  /** Engine turn/step this message belongs to (assistant/tool messages). */
  turn?: number
  step?: number
}

export type AssistantDeltaKind = 'text' | 'reasoning'

export type ConnectionState = 'idle' | 'connecting' | 'connected' | 'disconnected' | 'error'

export interface CodexWriteControl {
  canRelease: boolean
  canTakeOver?: boolean
  canSteer?: boolean
  canQueue?: boolean
  /** The Host checks this exact turn when taking control, steering or stopping. */
  turnId?: string
}

export interface CodexWriteControlResult extends CodexWriteControl {
  status: 'ready' | 'busy' | 'external' | 'released' | 'stopping' | 'unsupported'
}

export type CodexInputResult = 'started' | 'steered' | 'queued'

export type CodexQueueAction = 'steer' | 'remove'
export type CodexFollowUpBehavior = 'steer' | 'queue' | 'alternate'

export interface CodexQueueItem {
  id: string
  questionIds?: string[]
  turnId?: string
  text: string
  imageCount: number
  canSteer: boolean
  canRemove: boolean
  canEdit?: boolean
  steerUnavailableReason?: 'external' | 'idle' | 'waiting' | 'unsupportedInput' | 'unavailable'
}

export interface CodexQueueEdit {
  text: string
  revision: string
  imageCount: number
}

export interface CodexQueueSnapshot {
  supported: boolean
  items: CodexQueueItem[]
}

export type ChatEvent =
  | { type: 'catalog/changed'; backend: 'codex' | 'harness' }
  | { type: 'codex/ready' }
  | { type: 'session/historySync'; sessionId: string; phase: 'current' | 'updating' | 'retrying' }
  | { type: 'quota-invalidated'; backend: AccountQuotaBackend }
  | { type: 'quota-updated'; backend: AccountQuotaBackend; value: AccountQuota }
  | { type: 'session/queueChanged'; sessionId: string }
  | { type: 'session/writeControl'; sessionId: string; control: CodexWriteControl }
  | { type: 'session/inputSubscription'; sessionId: string; connected: boolean }
  | { type: 'session/questionChanged'; sessionId: string }
  | { type: 'session/permission'; sessionId: string; preset: string | undefined }
  | { type: 'session/model'; sessionId: string; current: ModelSelection }
  | { type: 'session/observed'; sessionId: string; state: import('@dsh-remote/client-core').CodexObservedState }
  | { type: 'assistant/delta'; sessionId: string; text: string; kind?: AssistantDeltaKind }
  | { type: 'assistant/done'; sessionId: string; failed?: true; turnStartedAt?: number; turnCompletedAt?: number }
  | { type: 'session/transcript'; sessionId: string; messages: ChatMessage[]; awaitingSync: false | 'pending' | 'active'; openingHistory?: true }
  /** The displayed transcript's cursor in the same namespace as the directory. */
  | { type: 'session/historyRevision'; sessionId: string; revision?: string; updatedAt?: number }
  | { type: 'message/added'; sessionId: string; message: ChatMessage }
  | { type: 'message/updated'; sessionId: string; message: ChatMessage }
  | { type: 'session/updated'; sessionId: string; title?: string; titleSeq?: number; running?: boolean; updatedAt?: number; historyRevision?: string; observedState?: import('@dsh-remote/client-core').CodexObservedState }
  | { type: 'usage/updated'; sessionId: string; usage: RemoteUsage }
  | { type: 'state'; state: ConnectionState; detail?: string }
  | { type: 'error'; message: string }

export interface ConnectOptions {
  /** Server origin; defaults to the page origin (same-origin deployments). */
  serverUrl?: string
  /** Skip RTC signaling and ICE discovery on this client and its Host channels. */
  forceRelay?: boolean
}

export interface LoginInput extends ConnectOptions {
  email: string
  password: string
}

/**
 * The single API the UI uses. Implementations live in `src/lib`.
 *
 * Lifecycle:
 *   restore() -> (login() | already signed in) -> listHosts() -> connect(host)
 *   -> listWorkspaces()/listSessions() -> openSession(id) -> history(id)
 *   -> prompt(id, text) -> events via onEvent()
 */
export interface CodexQuestionRequest {
  handle: string
  canAnswer: boolean
  questions: {
    id: string; header: string; question: string; isSecret: boolean; isOther: boolean
    options?: { label: string; description: string }[] | null
  }[]
}

export interface RemoteClient {
  getState(): ConnectionState
  getAccount(): AccountInfo | undefined
  getDeviceId?(): string | undefined
  pushSettings?(): Promise<{ publicKey: string; subscribed: boolean }>
  setPushSubscription?(subscription: PushSubscriptionJSON | null): Promise<void>

  /** Restore a persisted device session (no network unless a refresh is needed). */
  restore(): Promise<AccountInfo | undefined>
  loginLocal?(): Promise<AccountInfo | undefined>
  login(input: LoginInput): Promise<AccountInfo>
  logout(): Promise<void>

  listHosts(): Promise<RemoteHostInfo[]>
  listHostSummaries?(channelIds?: readonly string[]): Promise<(HostDirectoryEntry | RemoteHostInfo)[]>
  /** Negotiated by listHosts. Can change across a Relay restart. */
  readonly supportsMultiHost?: boolean
  /** A separate event and RPC channel sharing this login, when supported by the Relay. */
  createHostClient?(): RemoteClient | undefined

  connect(host: RemoteHostInfo): Promise<void>
  disconnect(): Promise<void>
  hostRuntimeCapabilities?(): HostRuntimeCapabilities | undefined
  connectionDetails?(): Promise<HostConnectionDetails | undefined>

  listCodexCatalog?(): Promise<SessionCatalog>
  listBackendCatalog(backend: AgentBackend): Promise<SessionCatalog>
  listWorkspaces(): Promise<WorkspaceInfo[]>
  listSessions(): Promise<SessionInfo[]>
  listArchivedSessions(backend: AgentBackend): Promise<SessionInfo[]>
  setSessionPinned(sessionId: string, pinned: boolean): Promise<void>
  setSessionArchived(sessionId: string, archived: boolean): Promise<void>
  /** Availability of the native Harness + optional Codex/ACP agent backends. */
  agentBackends(): Promise<AgentBackendStatus[]>
  history(sessionId: string, options?: { limit?: number }): Promise<ChatMessage[]>
  /** Read a small recent page without selecting the session or claiming input. */
  previewHistory?(sessionId: string, signal: AbortSignal, options?: HistoryPreviewOptions): Promise<ChatMessage[]>

  /** Create a session on the Host and return it (caller refreshes the catalog). */
  clipboardImage?(sessionId: string, name: string): Promise<string>
  sessionImage?(sessionId: string, reference: ImageReference): Promise<string>
  forkSession?(sessionId: string): Promise<string>
  steerCodexTurn?(sessionId: string, expectedTurnId: string, text: string, images?: PromptImage[]): Promise<void>
  submitCodexInput?(sessionId: string, text: string, images?: PromptImage[], followUpBehavior?: CodexFollowUpBehavior,
    draftId?: string, onStarted?: (turnId: string) => void): Promise<CodexInputResult>
  queueExternalCodexTurn?(sessionId: string, text: string, images?: PromptImage[], draftId?: string): Promise<void>
  codexQueue?(sessionId: string): Promise<CodexQueueSnapshot>
  readCodexQueueEdit?(sessionId: string, itemId: string): Promise<CodexQueueEdit>
  updateCodexQueue?(sessionId: string, itemId: string, text: string, revision: string): Promise<void>
  codexQuestion?(sessionId: string): CodexQuestionRequest | undefined
  answerCodexQuestion?(sessionId: string, handle: string, answers: { id: string; value: string }[]): Promise<void>
  manageCodexQueue?(sessionId: string, itemId: string, action: CodexQueueAction, expectedTurnId?: string): Promise<boolean | void>
  controlCodexSession?(sessionId: string, action: 'acquire' | 'release' | 'takeover', expectedTurnId?: string, signal?: AbortSignal): Promise<CodexWriteControlResult>
  createSession(options?: CreateSessionOptions): Promise<SessionInfo>

  /** Model catalog of one session (current selection + routable groups). */
  sessionModels(sessionId: string, options?: SessionModelOptions): Promise<SessionModels>
  selectModel(sessionId: string, selection: ModelSelection): Promise<ModelSelection>

  /** Switch the Host-side permission preset for the session (e.g. workspace-write). */
  selectPermission(sessionId: string, preset: PermissionPreset): Promise<void>

  /** Footer statistics: token usage, cache hit, context window, decode speed. */
  sessionUsage(sessionId: string): Promise<RemoteUsage>
  accountQuota?(sessionId: string, options?: AccountQuotaOptions): Promise<AccountQuota>
  backendAccountQuota?(backend: AccountQuotaBackend, options?: AccountQuotaOptions): Promise<AccountQuota>
  cachedAccountQuota?(backend: AccountQuotaBackend): AccountQuota | undefined

  /**
   * Read a workspace file through the Host file viewer (used for markdown
   * images / local file links in the transcript). `path` must be workspace
   * relative; the UI resolves candidates against the session cwd/workspace.
   */
  readFile(sessionId: string, path: string, options?: ReadFileOptions): Promise<HostFileRead>

  /** List a directory inside the Host workspace (defaults to the workspace root). */
  listDir(sessionId: string, path?: string): Promise<WorkspaceEntry[]>

  /** Whole-session / loaded-window conversation statistics (model/tool/TTFT). */
  historyStats(sessionId: string): Promise<HistoryStats>

  /**
   * Estimated context split (system prompt / tool definitions / messages).
   * Pages backwards through history on demand to find the latest request
   * header; returns undefined when the Host never exposes one.
   */
  contextBreakdown(sessionId: string): Promise<ContextBreakdown | undefined>

  /** Raw Host session projection values (contextPressure/contextBreakdown/...). */
  sessionProjections(sessionId: string): Promise<Record<string, unknown>>

  /** Positive/negative feedback for one assistant message (Host-persisted). */
  setMessageFeedback(sessionId: string, messageId: string, rating: 'positive' | 'negative'): Promise<void>

  /** Subscribe to live updates for one session (history streaming + mux frames). */
  openSession(sessionId: string, options?: { limit?: number }): Promise<void>
  closeSession(): Promise<void>

  prompt(sessionId: string, text: string, images?: PromptImage[], options?: PromptOptions): Promise<void>
  cancel(sessionId: string, expectedTurnId?: string): Promise<void>
  respondClaudePermission?(sessionId: string, handle: string, allow: boolean): Promise<void>
  /** Detaches the selected idle Claude stream. Reopen before continuing in the Web client. */
  releaseClaudeForDesktop?(sessionId: string): Promise<string | undefined>

  /** Execute a Host slash command (e.g. `/plan`, `/compact`) in the session. */
  executeCommand(sessionId: string, line: string): Promise<CommandResult>

  onEvent(handler: (event: ChatEvent) => void): () => void
  onState(handler: (state: ConnectionState, error?: Error) => void): () => void

  dispose(): void
}

export type RemoteClientFactory = (options?: ConnectOptions) => RemoteClient
