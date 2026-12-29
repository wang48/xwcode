/**
 * `RemoteClient` implementation (the frozen UI contract in `types.ts`).
 *
 * Lifecycle:
 *   restore() -> (login() | already signed in) -> listHosts() -> connect(host)
 *   -> listWorkspaces()/listSessions() -> openSession(id) -> history(id)
 *   -> prompt(id, text) -> live events through onEvent()
 *
 * Everything network-facing is lazy: importing this module and constructing a
 * client performs no I/O, so the UI can render the login screen immediately.
 */
import { ServerApi, ServerApiError, defaultServerUrl, normalizeServerUrl, type AccountLogin } from './server-api.js'
import {
  accessTokenExpiresSoon,
  browserDeviceName,
  clearCredentials,
  clearLocalSession,
  generateDeviceIdentity,
  loadCredentials,
  loadIdentity,
  randomUuid,
  refreshTokenExpired,
  saveCredentials,
  saveIdentity,
  toAccountInfo,
  type DeviceIdentity,
  type StoredCredentials,
} from './identity.js'
import { RemoteConnection } from './connection.js'
import { desktopDirectory, desktopDevice, desktopScope } from './desktop-transport.js'
import { SignInRequiredError, toReadableError } from './errors.js'
import type {
  AccountInfo,
  AccountQuotaBackend,
  AccountQuotaOptions,
  AgentBackend,
  AgentBackendStatus,
  ChatEvent,
  ChatMessage,
  CodexQueueAction,
  CodexFollowUpBehavior,
  CodexWriteControlResult,
  CommandResult,
  ConnectionState,
  ConnectOptions,
  ContextBreakdown,
  CreateSessionOptions,
  HistoryPreviewOptions,
  HistoryStats,
  HostFileRead,
  LoginInput,
  ModelSelection,
  PermissionPreset,
  PromptImage,
  PromptOptions,
  ImageReference,
  ReadFileOptions,
  RemoteClient,
  RemoteHostInfo,
  RemoteUsage,
  SessionInfo,
  SessionModels,
  SessionModelOptions,
  WorkspaceEntry,
  WorkspaceInfo,
} from './types.js'

export type * from './types.js'
export { identityFingerprint } from './identity.js'
export { MAX_HOST_FILE_READ_BYTES } from './host-files.js'
export { defaultServerUrl, normalizeServerUrl } from './server-api.js'

class BrowserRemoteClient implements RemoteClient {
  private readonly options: ConnectOptions
  private state: ConnectionState = 'idle'
  private account?: AccountInfo
  private identity?: DeviceIdentity
  private credentials?: StoredCredentials
  private connection?: RemoteConnection
  private connectionGeneration = 0
  /**
   * Serializes connection switches. Two `connect()` calls (or a `connect()` and
   * a `disconnect()`) on the same client must not interleave: the second host
   * switch would otherwise race the first Noise/Relay handshake and could leak
   * a half-open transport or publish stale connection state.
   */
  private switchTail: Promise<void> = Promise.resolve()
  private refreshInFlight?: { credentials: StoredCredentials; promise: Promise<StoredCredentials | undefined> }
  private readonly eventHandlers = new Set<(event: ChatEvent) => void>()
  private readonly stateHandlers = new Set<(state: ConnectionState, error?: Error) => void>()
  private disposed = false

  // One login owns token rotation and a page-local socket group. Each Host
  // channel still has its own connection, switch queue, listeners and RPCs.
  private readonly owner: BrowserRemoteClient
  private readonly children = new Set<BrowserRemoteClient>()
  private clientGroup?: string

  constructor(options: ConnectOptions = {}, owner?: BrowserRemoteClient, private readonly local?: DesktopLocalHost) {
    this.options = { ...options }
    this.owner = owner ?? this
  }

  get supportsMultiHost() {
    return !!this.owner.clientGroup
  }

  createHostClient(): RemoteClient | undefined {
    if (!this.supportsMultiHost || this.owner.disposed || !this.owner.credentials) return
    const child = new BrowserRemoteClient(this.options, this.owner)
    this.owner.children.add(child)
    return child
  }

  private resetGroup() {
    for (const child of this.children) child.dispose()
    this.clientGroup = undefined
  }

  getState(): ConnectionState {
    return this.state
  }

  getAccount(): AccountInfo | undefined {
    return this.owner.account
  }

  getDeviceId() {
    return this.owner.credentials?.deviceId
  }

  pushSettings() {
    return this.authorized(api => api.pushSettings())
  }

  setPushSubscription(subscription: PushSubscriptionJSON | null) {
    return this.authorized(api => api.setPushSubscription(subscription))
  }

  /**
   * Restore a persisted device session. No network is used unless the stored
   * access token is about to expire and must be rotated. A rejected refresh
   * (401) clears the session; a network failure keeps it so an offline page can
   * still show the cached account and retry later.
   */
  async restore(): Promise<AccountInfo | undefined> {
    if (this !== this.owner) return this.owner.getAccount()
    if (this.disposed) return undefined
    if (this.local) return this.account = { ...desktopScope }
    const identity = loadIdentity()
    const stored = loadCredentials()
    if (identity === undefined || stored === undefined) return undefined
    if (stored.deviceId !== identity.deviceId) {
      // The key pair and the registered device must stay paired.
      clearLocalSession()
      return undefined
    }
    let serverUrl: string
    try {
      serverUrl = normalizeServerUrl(this.options.serverUrl ?? stored.serverUrl)
    } catch {
      clearLocalSession()
      return undefined
    }
    if (serverUrl !== stored.serverUrl) {
      // A different Server was requested: the stored session does not apply.
      return undefined
    }
    this.identity = identity
    // StrictMode or another restore call may already be refreshing this pair.
    if (this.credentials?.refreshToken !== stored.refreshToken) this.credentials = stored
    if (refreshTokenExpired(stored)) {
      this.expireSession(stored)
      return undefined
    }
    if (accessTokenExpiresSoon(stored)) {
      try {
        const refreshed = await this.refreshCredentials()
        if (refreshed === undefined) return undefined
      } catch {
        // Offline or Server unreachable: keep the session for a later retry.
      }
    }
    if (!this.credentials) return undefined
    this.account = toAccountInfo(this.credentials)
    this.publishState('idle')
    return this.account
  }

  async login(input: LoginInput): Promise<AccountInfo> {
    if (this.local) throw new Error('请在「我的电脑」中连接其他设备。')
    if (this !== this.owner) return this.owner.login(input)
    const serverUrl = normalizeServerUrl(input.serverUrl ?? this.options.serverUrl ?? defaultServerUrl())
    const api = new ServerApi(serverUrl)
    let login: AccountLogin
    try {
      login = await api.login(input.email, input.password)
    } catch (error) {
      if (error instanceof ServerApiError) {
        if (error.status === 401) throw new Error('邮箱或密码不正确，请重新输入。')
        if (error.status === 403) throw new Error('服务器拒绝从此地址登录。请打开电脑上显示的服务地址。')
        if (error.status === 429) throw new Error('登录尝试过于频繁，请稍后重试。')
        if (error.status >= 500) throw new Error('服务器暂时无法登录，请稍后重试。')
      }
      throw toReadableError(error)
    }
    const account = await this.registerLogin(serverUrl, login, true)
    if (input.forceRelay !== undefined) this.options.forceRelay = input.forceRelay
    return account
  }

  async loginLocal(): Promise<AccountInfo | undefined> {
    if (this.local) return this.restore()
    if (this !== this.owner) return this.owner.loginLocal()
    const authorize = (window as Window & { desktopLocalLogin?: () => Promise<AccountLogin> }).desktopLocalLogin
    if (!authorize) return undefined
    return this.registerLogin(normalizeServerUrl(location.origin), await authorize())
  }

  private async registerLogin(serverUrl: string, login: AccountLogin, passwordVerified = false): Promise<AccountInfo> {
    const api = new ServerApi(serverUrl)
    // Reuse the browser identity whenever one exists: a Server forbids the same
    // deviceId from presenting a different identity key, and reusing the key
    // keeps the device entry stable across logins.
    let identity = loadIdentity() ?? this.identity ?? generateDeviceIdentity(browserDeviceName())
    const register = (device: DeviceIdentity) => api.registerClient(
      { deviceId: device.deviceId, name: device.name, platform: 'web', identityKey: device.publicKey }, login.token,
    )
    let pair
    try {
      pair = await register(identity)
    } catch (error) {
      if (!passwordVerified || !(error instanceof ServerApiError) || error.code !== 'DEVICE_REVOKED') throw toReadableError(error)
      // Signing out revokes the old device ID, including in other open tabs.
      // A fresh password login authorizes a new enrollment just like a new browser.
      identity = generateDeviceIdentity(browserDeviceName())
      pair = await register(identity).catch(cause => { throw toReadableError(cause) })
    }
    const credentials: StoredCredentials = { serverUrl, deviceId: identity.deviceId, account: login.account, ...pair }
    this.cancelConnecting()
    this.resetGroup()
    const previous = this.connection
    this.connection = undefined
    void previous?.close().catch(() => undefined)
    saveIdentity(identity)
    saveCredentials(credentials)
    this.identity = identity
    this.credentials = credentials
    this.account = toAccountInfo(credentials)
    this.publishState('idle')
    return this.account
  }

  async logout(): Promise<void> {
    if (this.local) return this.disconnect()
    if (this !== this.owner) return this.owner.logout()
    this.cancelConnecting()
    this.resetGroup()
    const connection = this.connection
    this.connection = undefined
    await connection?.close().catch(() => undefined)
    const credentials = this.credentials
    if (credentials !== undefined) {
      try {
        await new ServerApi(credentials.serverUrl, credentials.accessToken).removeSelf()
      } catch {
        // Best effort: the local session is cleared even if the Server cannot be
        // reached or the token already expired.
      }
    }
    clearLocalSession()
    this.credentials = undefined
    this.identity = undefined
    this.account = undefined
    this.publishState('idle')
  }

  async listHosts(): Promise<RemoteHostInfo[]> {
    if (this.local) return desktopDirectory(this.local)
    const owner = this.owner
    const account = owner.account
    return this.authorized(async api => {
      const hosts = await api.hosts()
      if (owner.account?.account === account?.account && owner.account?.serverUrl === account?.serverUrl) {
        if (api.multiHost) owner.clientGroup ??= randomUuid()
        else owner.resetGroup()
      }
      return hosts
    })
  }

  listHostSummaries(channelIds?: readonly string[]) {
    if (this.local) return desktopDirectory(this.local)
    return this.authorized(api => api.hostSummaries(channelIds))
  }

  hostRuntimeCapabilities() {
    return this.connection?.hostRuntimeCapabilities()
  }

  async connectionDetails() {
    const connection = this.connection
    const details = await connection?.connectionDetails()
    if (connection === this.connection) return details
  }

  private cancelConnecting() {
    this.connection?.cancelConnecting()
    return ++this.connectionGeneration
  }

  async connect(host: RemoteHostInfo): Promise<void> {
    // Serialize cleanup only within this channel. A superseded handshake must
    // not hold the switch queue through ICE/Noise timeouts.
    const generation = this.cancelConnecting()
    const run = this.switchTail.then(() => this.connectNow(host, generation))
    this.switchTail = run.catch(() => undefined)
    return run
  }

  private async connectNow(host: RemoteHostInfo, generation: number): Promise<void> {
    if (generation !== this.connectionGeneration) throw new Error('已取消连接。')
    if (this.local && host.deviceId !== desktopDevice) throw new Error('本机工作区仅能连接这台电脑。')
    if (!this.local && host.identityKey.length === 0) throw new Error('This Host has no published identity key and cannot be connected safely.')
    if (this.disposed) throw new Error('The remote client was disposed.')
    if (this.connection !== undefined) {
      const previous = this.connection
      this.connection = undefined
      // `RemoteConnection.close()` marks the close as intentional, so the old
      // connection does not publish a spurious "disconnected" state here.
      await previous.close().catch(() => undefined)
      if (generation !== this.connectionGeneration) throw new Error('已取消连接。')
    }
    const source = this.local ? { local: this.local, ...desktopScope } : await this.remoteOptions()
    if (generation !== this.connectionGeneration) throw new Error('已取消连接。')
    const connection = new RemoteConnection({
      ...source, host,
      onEvent: event => {
        if (this.connection === connection) this.emitEvent(event)
      },
      onState: (state, detail) => {
        if (this.connection === connection) this.publishState(state, detail)
      },
    })
    this.connection = connection
    if (this.disposed) {
      // The page was disposed while the token/identity was being prepared.
      this.connection = undefined
      await connection.close().catch(() => undefined)
      throw new Error('The remote client was disposed.')
    }
    try {
      await connection.connect()
    } catch (error) {
      // Leave the client reconnectable: drop the failed connection so the next
      // `connect()` starts from a clean slate.
      if (this.connection === connection) this.connection = undefined
      await connection.close().catch(() => undefined)
      throw toReadableError(error)
    }
  }

  private async remoteOptions() {
    const credentials = await this.owner.ensureCredentials()
    const identity = this.owner.identity ?? loadIdentity()
    if (identity === undefined) throw new Error('The device identity is missing. Sign in again.')
    this.owner.identity = identity
    return {
      clientGroup: this.owner.clientGroup,
      forceRelay: this.options.forceRelay,
      serverUrl: credentials.serverUrl,
      account: credentials.account,
      identity,
      accessToken: credentials.accessToken,
      refreshAccessToken: async () => {
        const next = await this.owner.refreshCredentials()
        if (next === undefined) throw new Error('Your session expired. Sign in again.')
        return next.accessToken
      },
    }
  }

  async disconnect(): Promise<void> {
    this.cancelConnecting()
    const run = this.switchTail.then(async () => {
      const connection = this.connection
      this.connection = undefined
      await connection?.close().catch(() => undefined)
      this.publishState('disconnected')
    })
    this.switchTail = run.catch(() => undefined)
    return run
  }

  async listCodexCatalog() {
    return this.listBackendCatalog('codex')
  }

  async listBackendCatalog(backend: AgentBackend) {
    return this.guard(() => this.requireConnection().listBackendCatalog(backend))
  }

  async listWorkspaces(): Promise<WorkspaceInfo[]> {
    return this.guard(() => this.requireConnection().listWorkspaces())
  }

  async listSessions(): Promise<SessionInfo[]> {
    return this.guard(() => this.requireConnection().listSessions())
  }

  async listArchivedSessions(backend: AgentBackend): Promise<SessionInfo[]> {
    return this.guard(() => this.requireConnection().listArchivedSessions(backend))
  }

  async setSessionPinned(sessionId: string, pinned: boolean): Promise<void> {
    return this.guard(() => this.requireConnection().setSessionPinned(sessionId, pinned))
  }

  async setSessionArchived(sessionId: string, archived: boolean): Promise<void> {
    return this.guard(() => this.requireConnection().setSessionArchived(sessionId, archived))
  }

  async agentBackends(): Promise<AgentBackendStatus[]> {
    return this.guard(() => this.requireConnection().agentBackends())
  }

  async history(sessionId: string, options?: { limit?: number }): Promise<ChatMessage[]> {
    return this.guard(() => this.requireConnection().history(sessionId, options))
  }

  async openSession(sessionId: string, options?: { limit?: number }): Promise<void> {
    return this.guard(() => this.requireConnection().openSession(sessionId, options))
  }

  async previewHistory(sessionId: string, signal: AbortSignal, options?: HistoryPreviewOptions): Promise<ChatMessage[]> {
    return this.guard(() => this.requireConnection().previewHistory(sessionId, signal, options))
  }

  async closeSession(): Promise<void> {
    return this.guard(() => this.requireConnection().closeSession())
  }

  async prompt(sessionId: string, text: string, images?: PromptImage[], options?: PromptOptions): Promise<void> {
    return this.guard(() => this.requireConnection().prompt(sessionId, text, images, options))
  }

  async cancel(sessionId: string, expectedTurnId?: string): Promise<void> {
    return this.guard(() => this.requireConnection().cancel(sessionId, expectedTurnId))
  }

  async respondClaudePermission(sessionId: string, handle: string, allow: boolean): Promise<void> {
    return this.guard(() => this.requireConnection().respondClaudePermission(sessionId, handle, allow))
  }

  async releaseClaudeForDesktop(sessionId: string): Promise<string | undefined> {
    return this.guard(() => this.requireConnection().releaseClaudeForDesktop(sessionId))
  }

  async clipboardImage(sessionId: string, name: string): Promise<string> {
    return this.guard(() => this.requireConnection().clipboardImage(sessionId, name))
  }

  async sessionImage(sessionId: string, reference: ImageReference): Promise<string> {
    return this.guard(() => this.requireConnection().sessionImage(sessionId, reference))
  }

  async forkSession(sessionId: string): Promise<string> {
    return this.guard(() => this.requireConnection().forkSession(sessionId))
  }

  async queueExternalCodexTurn(sessionId: string, text: string, images?: PromptImage[], draftId?: string): Promise<void> {
    return this.guard(() => this.requireConnection().queueExternalCodexTurn(sessionId, text, images, draftId))
  }

  async submitCodexInput(sessionId: string, text: string, images?: PromptImage[], followUpBehavior?: CodexFollowUpBehavior,
    draftId?: string, onStarted?: (turnId: string) => void) {
    return this.guard(() => this.requireConnection().submitCodexInput(sessionId, text, images, followUpBehavior, draftId, onStarted))
  }

  async codexQueue(sessionId: string) {
    return this.guard(() => this.requireConnection().codexQueue(sessionId))
  }

  async readCodexQueueEdit(sessionId: string, itemId: string) {
    return this.guard(() => this.requireConnection().readCodexQueueEdit(sessionId, itemId))
  }

  async updateCodexQueue(sessionId: string, itemId: string, text: string, revision: string) {
    return this.guard(() => this.requireConnection().updateCodexQueue(sessionId, itemId, text, revision))
  }

  codexQuestion(sessionId: string) {
    return this.connection?.codexQuestion(sessionId)
  }

  async answerCodexQuestion(sessionId: string, handle: string, answers: { id: string; value: string }[]) {
    return this.guard(() => this.requireConnection().answerCodexQuestion(sessionId, handle, answers))
  }

  async manageCodexQueue(sessionId: string, itemId: string, action: CodexQueueAction, expectedTurnId?: string) {
    return this.guard(() => this.requireConnection().manageCodexQueue(sessionId, itemId, action, expectedTurnId))
  }

  async steerCodexTurn(sessionId: string, expectedTurnId: string, text: string, images?: PromptImage[]): Promise<void> {
    return this.guard(() => this.requireConnection().steerCodexTurn(sessionId, expectedTurnId, text, images))
  }

  async controlCodexSession(sessionId: string, action: 'acquire' | 'release' | 'takeover', expectedTurnId?: string, signal?: AbortSignal): Promise<CodexWriteControlResult> {
    return this.guard(() => this.requireConnection().controlCodexSession(sessionId, action, expectedTurnId, signal))
  }

  async createSession(options?: CreateSessionOptions): Promise<SessionInfo> {
    return this.guard(() => this.requireConnection().createSession(options ?? {}))
  }

  async sessionModels(sessionId: string, options?: SessionModelOptions): Promise<SessionModels> {
    return this.guard(() => this.requireConnection().sessionModels(sessionId, options))
  }

  async selectModel(sessionId: string, selection: ModelSelection): Promise<ModelSelection> {
    // Validate before touching the connection so an obviously invalid UI state
    // produces a clear local error instead of a Host round trip.
    if (typeof selection?.provider !== 'string' || selection.provider.length === 0
      || typeof selection.model !== 'string' || selection.model.length === 0) {
      throw new Error('Invalid model selection.')
    }
    return this.guard(() => this.requireConnection().selectModel(sessionId, selection))
  }

  async selectPermission(sessionId: string, preset: PermissionPreset): Promise<void> {
    if (typeof preset !== 'string' || preset.trim().length === 0) throw new Error('Invalid permission preset.')
    return this.guard(() => this.requireConnection().selectPermission(sessionId, preset))
  }

  async sessionUsage(sessionId: string): Promise<RemoteUsage> {
    if (typeof sessionId !== 'string' || sessionId.trim().length === 0) {
      throw new Error('A session id is required to read its usage.')
    }
    return this.guard(() => this.requireConnection().sessionUsage(sessionId))
  }

  async accountQuota(sessionId: string, options?: AccountQuotaOptions) {
    if (!sessionId.trim()) throw new Error('请先选择会话。')
    return this.guard(() => this.requireConnection().accountQuota(sessionId, options))
  }

  async backendAccountQuota(backend: AccountQuotaBackend, options?: AccountQuotaOptions) {
    return this.guard(() => this.requireConnection().backendAccountQuota(backend, options))
  }

  cachedAccountQuota(backend: AccountQuotaBackend) {
    return this.connection?.cachedAccountQuota(backend)
  }

  async readFile(sessionId: string, path: string, options?: ReadFileOptions): Promise<HostFileRead> {
    return this.guard(() => this.requireConnection().readFile(sessionId, path, options))
  }

  async listDir(sessionId: string, path?: string): Promise<WorkspaceEntry[]> {
    return this.guard(() => this.requireConnection().listDir(sessionId, path))
  }

  async historyStats(sessionId: string): Promise<HistoryStats> {
    return this.guard(() => this.requireConnection().historyStats(sessionId))
  }

  async contextBreakdown(sessionId: string): Promise<ContextBreakdown | undefined> {
    return this.guard(() => this.requireConnection().contextBreakdown(sessionId))
  }

  async sessionProjections(sessionId: string): Promise<Record<string, unknown>> {
    return this.guard(() => this.requireConnection().sessionProjections(sessionId))
  }

  async setMessageFeedback(
    sessionId: string,
    messageId: string,
    rating: 'positive' | 'negative',
  ): Promise<void> {
    return this.guard(() => this.requireConnection().setMessageFeedback(sessionId, messageId, rating))
  }

  async executeCommand(sessionId: string, line: string): Promise<CommandResult> {
    // Validate locally first: an empty command must not consume an RPC.
    if (typeof sessionId !== 'string' || sessionId.trim().length === 0) {
      throw new Error('A session id is required to run a command.')
    }
    if (typeof line !== 'string' || line.trim().length === 0) {
      throw new Error('Cannot run an empty command.')
    }
    return this.guard(() => this.requireConnection().executeCommand(sessionId, line))
  }

  onEvent(handler: (event: ChatEvent) => void): () => void {
    this.eventHandlers.add(handler)
    return () => this.eventHandlers.delete(handler)
  }

  onState(handler: (state: ConnectionState, error?: Error) => void): () => void {
    this.stateHandlers.add(handler)
    return () => this.stateHandlers.delete(handler)
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.cancelConnecting()
    this.owner.children.delete(this)
    this.resetGroup()
    const connection = this.connection
    this.connection = undefined
    void connection?.close().catch(() => undefined)
    this.eventHandlers.clear()
    this.stateHandlers.clear()
  }

  // --- internals -------------------------------------------------------------

  private requireConnection(): RemoteConnection {
    if (this.connection === undefined) throw new Error('尚未连接主机，请先连接后再试。')
    return this.connection
  }

  private async guard<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work()
    } catch (error) {
      throw toReadableError(error)
    }
  }

  private async ensureCredentials(): Promise<StoredCredentials> {
    const credentials = this.credentials
    if (credentials === undefined) throw new Error('Sign in first.')
    if (!accessTokenExpiresSoon(credentials)) return credentials
    if (refreshTokenExpired(credentials)) {
      throw this.expireSession(credentials)
    }
    const next = await this.refreshCredentials()
    if (next === undefined) throw new Error('Your session expired. Sign in again.')
    return next
  }

  /**
   * Run one authenticated REST operation, rotating the token pair once if the
   * Server rejects the bearer token (read-only retry only; mutations are never
   * retried automatically).
   */
  private async authorized<T>(operation: (api: ServerApi) => Promise<T>): Promise<T> {
    if (this !== this.owner) return this.owner.authorized(operation)
    let credentials: StoredCredentials
    try {
      credentials = await this.ensureCredentials()
    } catch (error) {
      throw toReadableError(error)
    }
    try {
      return await operation(new ServerApi(credentials.serverUrl, credentials.accessToken))
    } catch (error) {
      if (error instanceof ServerApiError && (error.isUnauthorized || error.code === 'DEVICE_NOT_FOUND')) {
        if (this.credentials !== credentials) throw toReadableError(error)
        let refreshed: StoredCredentials | undefined
        try {
          refreshed = await this.refreshCredentials()
        } catch (refreshError) {
          throw toReadableError(refreshError)
        }
        if (refreshed !== undefined) {
          try {
            return await operation(new ServerApi(refreshed.serverUrl, refreshed.accessToken))
          } catch (retryError) {
            if (retryError instanceof ServerApiError && retryError.status === 401 && this.credentials === refreshed) {
              throw this.expireSession(refreshed)
            }
            throw toReadableError(retryError)
          }
        }
      }
      throw toReadableError(error)
    }
  }

  /** Rotate the device token pair; `undefined` means the session was revoked. */
  private refreshCredentials(): Promise<StoredCredentials | undefined> {
    const credentials = this.credentials
    if (credentials === undefined) return Promise.resolve(undefined)
    if (this.refreshInFlight?.credentials === credentials) return this.refreshInFlight.promise
    const run = (async (): Promise<StoredCredentials | undefined> => {
      try {
        const pair = await new ServerApi(credentials.serverUrl, credentials.accessToken)
          .refresh(credentials.deviceId, credentials.refreshToken)
        if (this.credentials !== credentials || this.disposed) return undefined
        const next: StoredCredentials = { ...credentials, ...pair }
        this.credentials = next
        this.account = toAccountInfo(next)
        saveCredentials(next)
        return next
      } catch (error) {
        if (this.credentials !== credentials || this.disposed) return undefined
        if (error instanceof ServerApiError && (error.isUnauthorized
          || (error.status === 404 && error.code === 'DEVICE_NOT_FOUND'))) {
          const latest = loadCredentials()
          if (latest && latest.serverUrl === credentials.serverUrl && latest.account === credentials.account
            && latest.deviceId === credentials.deviceId && latest.refreshToken !== credentials.refreshToken
            && !accessTokenExpiresSoon(latest)) {
            this.credentials = latest
            return latest
          }
          this.expireSession(credentials)
          return undefined
        }
        throw error
      } finally {
        if (this.refreshInFlight?.credentials === credentials) this.refreshInFlight = undefined
      }
    })()
    this.refreshInFlight = { credentials, promise: run }
    return run
  }

  private expireSession(credentials: StoredCredentials): SignInRequiredError {
    this.cancelConnecting()
    this.resetGroup()
    const error = new SignInRequiredError(toAccountInfo(credentials))
    // A different tab might already have logged in with fresh credentials.
    if (loadCredentials()?.refreshToken === credentials.refreshToken) clearCredentials()
    this.credentials = undefined
    this.account = undefined
    const connection = this.connection
    this.connection = undefined
    void connection?.close().catch(() => undefined)
    this.publishState('idle', error)
    return error
  }

  private emitEvent(event: ChatEvent): void {
    for (const handler of [...this.eventHandlers]) {
      try {
        handler(event)
      } catch {
        // A broken UI listener must not affect the other listeners.
      }
    }
  }

  private publishState(state: ConnectionState, error?: Error): void {
    this.state = state
    for (const handler of [...this.stateHandlers]) {
      try {
        handler(state, error)
      } catch {
        // ignore listener failures
      }
    }
    this.emitEvent({ type: 'state', state, ...(error === undefined ? {} : { detail: error.message }) })
  }
}

/** Build a `RemoteClient`. Performs no I/O until `restore()`/`login()` is called. */
export function createRemoteClient(options?: ConnectOptions): RemoteClient {
  return new BrowserRemoteClient(options)
}

export function createDesktopClient(bridge: DesktopLocalHost): RemoteClient {
  return new BrowserRemoteClient({}, undefined, bridge)
}
