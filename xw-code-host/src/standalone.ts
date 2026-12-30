/**
 * Standalone Host daemon for XW Code.
 *
 * Reuses the MIT `ds-harness-remote` plugin's host-side runtime (HostPluginRuntime)
 * so this process can serve the Codex App Server and Agent ACP (Claude/...) domains
 * to Remote clients **without** a running DeepSeek Harness instance.
 *
 * The plugin runtime is copied verbatim into `vendor/ds-harness-remote/dist` by
 * `scripts/sync-plugin-runtime.mjs`; the @dsh-remote/* protocol packages are
 * bundled from the MIT source tree at build time. Nothing in this file writes
 * to a DSH profile or starts DSH.
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { existsSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { createLog, diagnosticOutput } from '../../xw-code-desktop/src/desktop-logs.cjs'
import { homedir, hostname } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { HostPluginRuntime } from '../vendor/ds-harness-remote/dist/service.js'
import { IdentityStore } from '../vendor/ds-harness-remote/dist/identity-store.js'
import { HostServerApi } from '../vendor/ds-harness-remote/dist/server-api.js'
import { ServerCredentialStore } from '../vendor/ds-harness-remote/dist/server-credentials.js'
import { PLUGIN_VERSION } from '../vendor/ds-harness-remote/dist/version.js'
import { SafeLogger, type LogLevel } from '../vendor/ds-harness-remote/dist/logging.js'
import { codexBinaryCandidates } from '../vendor/ds-harness-remote/dist/codex/domain.js'
import { codexAppServerCandidates } from './util/proc.ts'
import { createHostAgentInventory } from './agents/inventory.js'
import { DEFAULT_REMOTE_SERVER_URL, normalizeServerUrl } from './config-shim.js'
import { desktopBootstrap, unlockDesktopStore } from './desktop-private.mjs'
import { hostPath } from './default-paths.js'
import { loopbackRequestUrl } from './loopback-http.ts'
import type { AgentStatus } from './agents/types.js'

const HERE: string = typeof __dirname === 'string' ? __dirname : process.cwd()

interface StandaloneOptions {
  serverUrl: string
  email: string
  password: string
  reauthorize: boolean
  deviceName: string
  dataDir: string
  healthPort: number
  forceRelay: boolean
  logLevel: LogLevel
  codexEnabled: boolean
  codexBinary: string
  claudeEnabled: boolean
  desktopMode?: 'acp' | 'text' | 'read'
  claudeCommand: string
  claudeArgs: string[]
}

interface HealthState {
  status: 'starting' | 'ready' | 'error'
  error?: string
  connectionError?: 'SERVER_CREDENTIALS_BUSY' | 'CONNECTION_FAILED'
  hostDeviceId?: string
  localIpc?: boolean
  clientVersion?: string
  harnessVersion?: string
  online: boolean
  reconnecting: boolean
  account?: string
  backends: AgentStatus[]
  harness?: boolean
  codex?: unknown
  acp?: unknown
  healthPort: number
  startedAt: number
}

function parseArgs(argv: string[], env: NodeJS.ProcessEnv, localOnly: boolean): StandaloneOptions {
  const values = new Map<string, string | boolean>()
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (!arg.startsWith('--')) continue
    const key = arg.slice(2)
    const next = argv[i + 1]
    if (next === undefined || next.startsWith('--')) values.set(key, true)
    else { values.set(key, next); i += 1 }
  }
  const str = (key: string, fallback: string): string => {
    const value = values.get(key)
    return typeof value === 'string' && value.trim() !== '' ? value.trim() : fallback
  }
  const bool = (key: string, fallback: boolean): boolean => {
    const value = values.get(key)
    if (value === true) return true
    if (value === false) return false
    if (typeof value === 'string') return !['0', 'false', 'no', 'off'].includes(value.toLowerCase())
    return fallback
  }
  const num = (key: string, fallback: number): number => {
    const value = values.get(key)
    const parsed = typeof value === 'string' ? Number(value) : Number.NaN
    return Number.isInteger(parsed) && parsed >= 0 && parsed <= 65535 ? parsed : fallback
  }
  const dataDir = resolve(str('data-dir', env.DSH_HOST_DATA_DIR ?? hostPath(homedir())))
  const adapter = resolve(str('claude-command', env.DSH_HOST_CLAUDE_COMMAND ?? defaultClaudeAdapter()))
  const rawArgs = str('claude-args', env.DSH_HOST_CLAUDE_ARGS ?? '')
  const acp = existsSync(adapter) || rawArgs !== ''
  // Desktop modes are opt-in from the local shell, never from an RPC. No
  // inference from process.cwd() or a user's presence in the CLI inventory.
  const mode = env.XW_CLAUDE_DESKTOP
  const cli = env.CLAUDE_CODE_EXECUTABLE
  const desktopMode = mode === 'text' && cli && resolve(cli) === cli && existsSync(cli) &&
      (process.platform !== 'win32' || /\.exe$/i.test(cli)) ? 'text'
    : mode === 'acp' && acp ? 'acp' : mode === 'read' || mode === 'text' || mode === 'acp' ? 'read' : undefined
  return {
    serverUrl: localOnly ? '' : normalizeServerUrl(str('server-url', env.DSH_SERVER_URL ?? DEFAULT_REMOTE_SERVER_URL).replace(/\/+$/, '')),
    email: localOnly ? '' : str('email', env.DSH_SERVER_ACCOUNT ?? ''),
    password: localOnly ? '' : str('password', env.DSH_SERVER_PASSWORD ?? ''),
    reauthorize: bool('reauthorize', false),
    deviceName: str('name', env.DSH_HOST_NAME ?? hostname()),
    dataDir,
    healthPort: num('health-port', Number(env.DSH_HOST_HEALTH_PORT ?? '0')),
    forceRelay: bool('force-relay', env.DSH_HOST_FORCE_RELAY === '1'),
    logLevel: (str('log-level', env.DSH_HOST_LOG_LEVEL ?? 'info') as LogLevel),
    codexEnabled: bool('codex', env.DSH_HOST_CODEX !== '0'),
    codexBinary: str('codex-binary', env.DSH_HOST_CODEX_BINARY ?? 'codex'),
    claudeEnabled: bool('claude', env.DSH_HOST_CLAUDE !== '0') && (acp || !!desktopMode),
    desktopMode,
    claudeCommand: desktopMode === 'text' ? cli! : resolve(str('claude-node', env.DSH_HOST_CLAUDE_NODE ?? process.execPath)),
    claudeArgs: rawArgs === '' ? [adapter] : rawArgs.split(' ').filter(Boolean),
  }
}

function defaultClaudeAdapter(): string {
  const candidates = [
    join(HERE, '.work-agents/node_modules/@agentclientprotocol/claude-agent-acp/dist/index.js'),
    join(process.cwd(), '.work-agents/node_modules/@agentclientprotocol/claude-agent-acp/dist/index.js'),
    join(HERE, '..', '.work-agents/node_modules/@agentclientprotocol/claude-agent-acp/dist/index.js'),
  ]
  return candidates.find(candidate => existsSync(candidate)) ?? 'claude-agent-acp'
}

function createLogger(dataDir: string, level: LogLevel) {
  const file = createLog(join(dataDir, 'logs'), 'host')
  const reportError = diagnosticOutput(false, process, 'stderr')
  function writeLog(severity: string, message: string) {
    const line = `${new Date().toISOString()} ${severity.toUpperCase()} ${message}`
    file.write(line + '\n')
    if (severity === 'error') reportError(line)
  }
  const sink = {
    debug: (message: string) => writeLog('debug', message),
    info: (message: string) => writeLog('info', message),
    warn: (message: string) => writeLog('warn', message),
    error: (message: string) => writeLog('error', message),
  }
  return { logger: new SafeLogger(sink, level), closeLog: file.end, reportError }
}

function json(res: ServerResponse, status: number, value: unknown): void {
  const body = JSON.stringify(value)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  })
  res.end(body)
}

function startHealthServer(
  port: number,
  state: () => HealthState,
  runtime: () => HostPluginRuntime | undefined,
  readAgents: () => Promise<AgentStatus[]>,
): Promise<{ port: number; close: () => Promise<void> }> {
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = loopbackRequestUrl(req, res)
    if (!url) { json(res, 403, { error: 'forbidden' }); return }
    if (req.method !== 'GET') { json(res, 405, { error: 'method_not_allowed' }); return }
    if (url.pathname === '/health' || url.pathname === '/') {
      const value = state()
      // The desktop polls /health. Inventory only says which executables exist,
      // while ACP readiness and the effective Desktop mode can change at runtime.
      json(res, value.status === 'error' ? 503 : 200, { ...value, acp: runtime()?.acpStatus() })
      return
    }
    if (url.pathname === '/agents') {
      void readAgents().then(agents => json(res, 200, { agents }), () => json(res, 500, { error: 'agent_inventory_failed' }))
      return
    }
    if (url.pathname === '/status') {
      const instance = runtime()
      json(res, 200, {
        ...state(),
        host: instance?.hostStatus(),
        codex: instance?.codexStatus(),
        acp: instance?.acpStatus(),
      })
      return
    }
    json(res, 404, { error: 'not_found', paths: ['/health', '/agents', '/status'] })
  })
  return new Promise((resolvePromise, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => {
      const address = server.address()
      const actual = typeof address === 'object' && address !== null ? address.port : port
      resolvePromise({
        port: actual,
        close: () => new Promise<void>((done) => { server.close(() => done()) }),
      })
    })
  })
}

export async function startHost(localGateway?: import('../vendor/ds-harness-remote/dist/typert-gateway-contract.js').LocalTypertGateway): Promise<void> {
  const localOnly = process.env.XW_DESKTOP_LOCAL_ONLY === '1'
  const desktopIpc = process.env.XW_DESKTOP_LOCAL_IPC === '1' && typeof process.send === 'function' && process.connected !== false
  const options = parseArgs(process.argv.slice(2), process.env, localOnly)
  if (process.argv.includes('--print-codex-binary')) {
    const configured = options.codexBinary
    const [binary] = codexAppServerCandidates(configured, codexBinaryCandidates(configured))
    process.stdout.write(JSON.stringify(binary) + '\n')
    return
  }
  await mkdir(options.dataDir, { recursive: true })
  const { logger, closeLog, reportError } = createLogger(options.dataDir, options.logLevel)
  const health: HealthState = {
    status: 'starting',
    ...(desktopIpc && { localIpc: true }),
    online: false,
    reconnecting: false,
    backends: [],
    healthPort: options.healthPort,
    startedAt: Date.now(),
  }
  let runtime: HostPluginRuntime | undefined
  let healthServer: { port: number; close: () => Promise<void> } | undefined
  let refresh: NodeJS.Timeout | undefined
  let closing: Promise<void> | undefined
  let pendingSignal: NodeJS.Signals | undefined

  function cleanup(): Promise<void> {
    // Publish the promise before calling any closer. A second signal must wait
    // for the same shutdown, and a close failure must not mask a startup error.
    return closing ??= Promise.resolve().then(async () => {
      clearInterval(refresh)
      try { await healthServer?.close() } catch {}
      try { await runtime?.close() } catch {}
      try { await closeLog() } catch {}
      process.off('SIGTERM', shutdown)
      process.off('SIGINT', shutdown)
      process.off('disconnect', disconnected)
    })
  }

  function listenForShutdown() {
    process.on('SIGTERM', shutdown)
    process.on('SIGINT', shutdown)
  }

  function disconnected() {
    void shutdown('SIGTERM')
  }

  function shutdown(signal: NodeJS.Signals) {
    if (closing) return closing
    // Let an in-flight listen settle so we can close the server or report its error.
    if (!healthServer) {
      pendingSignal ??= signal
      return
    }
    health.status = 'error'
    health.error = `shutting down (${signal})`
    return cleanup().then(() => process.exit(0))
  }

  try {
    if (localOnly && !desktopIpc) throw new Error('Local desktop Host requires parent IPC')
    // Construction is inert. Neither loadOrCreate nor the server credential
    // store is used for a local-only runtime.
    const identities = new IdentityStore({ directory: join(options.dataDir, 'identity'), role: 'host' })
    const desktop = !localOnly && process.env.XW_DESKTOP_HOST === '1' ? await desktopBootstrap() : undefined
    if (desktopIpc && (!desktop || desktop.operation === 'run')) {
      process.once('disconnect', disconnected)
      if (process.connected === false) throw new Error('Desktop parent disconnected')
    }
    if (desktop) {
      unlockDesktopStore(identities.directory, desktop.key)
      if (desktop.endpoint !== options.serverUrl) throw new Error('Host target changed')
      // Only the long-lived Host needs a referenced IPC channel. Enrollment
      // and failed startup must exit as soon as their final message drains.
      if (desktop.operation === 'run') {
        if (!desktopIpc) process.once('disconnect', () => process.exit(1))
        process.channel?.unref()
      }
    }
    if (localOnly) {
      health.hostDeviceId = 'local-desktop'
    } else {
      const identity = await identities.loadOrCreate(options.deviceName)
      health.hostDeviceId = identity.deviceId

      const store = new ServerCredentialStore(identities.directory)
      const api = new HostServerApi(options.serverUrl, store, (url, init) => fetch(url, { ...init, redirect: 'error' }), 'host')
      api.bindIdentity(identity)
      const stored = await store.load(options.serverUrl, identity.deviceId)
      if (desktop) {
        if ((desktop.deviceId && desktop.deviceId !== identity.deviceId) || (stored && stored.account !== desktop.account)) {
          throw new Error('Host identity or account changed')
        }
        if (desktop.operation === 'authorize' || desktop.operation === 'revoke') {
          // Enrollment runs in a short-lived child without any Agent or listener.
          try {
            if (desktop.operation === 'authorize') {
              if (!desktop.accessToken) throw new Error('Client sign-in required')
              await api.authorizeOwnedRole(identity, desktop.accessToken, desktop.account)
            } else {
              if (!stored || stored.authorizationMethod !== 'owned_device' || stored.refreshTokenExpiresAt <= Date.now() + 30_000) {
                throw new Error('Cannot confirm remote revocation')
              }
              await api.revokeCurrentDevice()
            }
            process.send!({ type: 'xw-host-result', deviceId: identity.deviceId })
          } catch (error) {
            process.send!({ type: 'xw-host-result', error: (error as { code?: string }).code ?? 'FAILED' })
          } finally {
            api.close()
            await cleanup()
          }
          return
        }
        if (desktop.operation !== 'run' || !stored || desktop.deviceId !== identity.deviceId ||
            stored.authorizationMethod !== 'owned_device' || stored.refreshTokenExpiresAt <= Date.now()) {
          process.send?.({ type: 'xw-host-unauthorized' })
          throw new Error('Desktop Host requires explicit authorization')
        }
        health.account = stored.account
      } else if (stored === undefined || options.reauthorize) {
        if (options.email === '' || options.password === '') {
          throw new Error('Host authorization requires --email/--password or DSH_SERVER_ACCOUNT/DSH_SERVER_PASSWORD.')
        }
        logger.info('authorizing Host with account')
        await api.authorizeWithAccount(identity, options.email, options.password)
      } else {
        health.account = stored.account
      }
      await api.loadStoredPolicy()
    }

    const calls = options.claudeEnabled
      ? [{ id: 'claude', enabled: true, command: options.claudeCommand, args: options.claudeArgs,
        cwd: process.cwd(), desktopMode: options.desktopMode }]
      : []
    const config = {
      enabled: true,
      role: 'host' as const,
      desktopIpc,
      serverUrl: localOnly ? undefined : options.serverUrl,
      deviceName: options.deviceName,
      forceRelay: localOnly || options.forceRelay,
      rotatePinnedPeerKey: false,
      logLevel: options.logLevel,
      reconnect: { enabled: true, initialDelayMs: 1000, maxDelayMs: 15_000, jitter: 0.2 },
      terminal: { enabled: false },
      sidebar: { entry: 'standard' as const },
      hostControl: { enabled: !localOnly },
      loopback: { ports: [] as number[] },
      codex: { enabled: options.codexEnabled, binary: options.codexBinary, dataDir: options.dataDir },
      cursor: { enabled: false, binary: 'agent' },
      acp: { enabled: calls.length > 0, backends: calls },
    }

    runtime = new HostPluginRuntime(config, identities, logger, localGateway)
    await runtime.start()
    if (desktopIpc) {
      // A local client cannot consult the Relay's device descriptor.
      health.clientVersion = PLUGIN_VERSION
      if (localGateway) health.harnessVersion = runtime.localHarnessVersion()
    }
    // In embedded mode, leave signals to the parent until Host is ready as before.
    if (!localGateway) listenForShutdown()

    // The runtime does not host an HTTP server; expose a small loopback health
    // surface for the desktop shell and local diagnostics.
    const readAgents = createHostAgentInventory()
    healthServer = await startHealthServer(options.healthPort, () => health, () => runtime, readAgents)
    if (pendingSignal) return shutdown(pendingSignal)
    health.healthPort = healthServer.port
    health.harness = Boolean(localGateway)
    health.status = 'ready'
    const agents = await readAgents().catch(() => [])
    if (closing) return closing
    health.backends = agents
    diagnosticOutput(false)(`HOST_READY ${JSON.stringify({ healthPort: healthServer.port, deviceId: health.hostDeviceId, serverUrl: options.serverUrl })}`)

    refresh = setInterval(() => {
      const status = runtime?.hostStatus()
      health.online = status?.online ?? false
      if (desktop && status && (status.accountRequired || status.error === 'DEVICE_NOT_FOUND' || status.error === 'MEMBERSHIP_REQUIRED')) {
        health.status = 'error'
        health.error = 'Host authorization required'
        process.send?.({ type: 'xw-host-unauthorized', revoked: status.error === 'DEVICE_REVOKED' })
        void shutdown('SIGTERM')
        return
      }
      health.reconnecting = status?.reconnecting ?? false
      // The runtime can be ready before the published Host reaches the Relay.
      // Only expose known control-channel codes, never the underlying exception.
      const code = status?.error
      health.connectionError = desktop && !health.online &&
        (code === 'SERVER_CREDENTIALS_BUSY' || code === 'CONNECTION_FAILED') ? code : undefined
      health.account = status?.account ?? health.account
    }, 1000)
    refresh.unref()

    if (localGateway) listenForShutdown()
    // Exceptions from Agents and third-party services may include private
    // context. Only the event category belongs in health and process logs.
    process.on('uncaughtException', () => {
      health.status = 'error'
      health.error = 'uncaught_exception'
      logger.error('uncaught exception')
    })
    process.on('unhandledRejection', () => {
      health.error = 'unhandled_rejection'
      logger.error('unhandled rejection')
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    health.status = 'error'
    health.error = message
    logger.error(`standalone host failed: ${message}`)
    process.exitCode = 1
    await cleanup()
    reportError(`HOST_FAILED ${JSON.stringify({ error: message })}`)
  }
}

export { TypertGatewaySwitch } from '../vendor/ds-harness-remote/dist/typert-gateway-switch.js'
export { createOwnerPeerFactory, ownerPeerConstructor } from '../vendor/ds-harness-remote/dist/owner-peer.js'
