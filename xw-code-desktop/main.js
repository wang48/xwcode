// XW Code desktop application.
//
// One app, zero setup: the app starts the MIT Relay Server (no database, JSON
// state) and the XW Code Web console on loopback, then opens a BrowserWindow
// at the Web origin (same-origin with DSH_SERVER_PUBLIC_URL).
//
//   BrowserWindow ── http://127.0.0.1:<webPort> ──► web-server.mjs (SPA + proxy)
//                                                        └─► Server http://127.0.0.1:<serverPort>
//
// Why PUBLIC_URL = web origin: the protocol requires Origin === DSH_SERVER_PUBLIC_URL.
// The browser talks to the Web server, so the Server must be told the Web origin,
// not its own internal port.
//
// Processes are plain Node children of Electron (`ELECTRON_RUN_AS_NODE=1`), so the
// same code works in dev and in a packaged app. `/healthz` must pass before the
// window is shown. State, credentials and logs live under app.getPath('userData').
//
// The embedded Host runs separately with its own health check and log.
const { app, BrowserWindow, WebContentsView, MessageChannelMain, Tray, Menu, nativeImage, nativeTheme, clipboard, dialog, ipcMain, net, powerMonitor, screen, shell } = require('electron')
const { spawn } = require('node:child_process')
const { EventEmitter } = require('node:events')
const { desktopPeer } = require('./src/desktop-peer.cjs')
const { installRendererPermissions, externalWebAddress } = require('./src/renderer-permissions.cjs')
const crypto = require('node:crypto')
const fs = require('node:fs')
const { createLog, diagnosticOutput } = require('./src/desktop-logs.cjs')
const { attachUnreadBadge } = require('./src/unread-badge.cjs')
const { probePort, checkWebPort, networkConfigReader, webOrigin, networkServiceUrls } = require('./src/web-port.cjs')
const { serverOrigin, restoreWorkspace, sharingOrigin } = require('./src/server-endpoints.cjs')
const { workspaceResume } = require('./src/workspace-resume.cjs')
const { sharingStore, publishedEnv, attachUnlock, authorizeHost, readWorkspaceGrant } = require('./src/host-sharing.cjs')
const { attachHostRtc } = require('./src/host-rtc.cjs')
const { createHostStarter, hostHealthPatch } = require('./src/host-lifecycle.cjs')
const { serviceConfig } = require('./src/service-config.cjs')
const { computerRoute, privateWorkspace, workspaceSelection } = require('./src/computer-access.cjs')
const { createServiceQueue, waitForHost } = require('./src/service-queue.cjs')
const { trackHostFiles } = require('./src/host-update.cjs')
const { checkForUpdates, requestRelease } = require('./src/release-updates.cjs')
const { createDesktopUpdater } = require('./src/desktop-updater.cjs')
const { scheduleUpdateChecks } = require('./src/update-schedule.cjs')
const { createUpdatePrompts } = require('./src/update-prompts.cjs')
const { getMacUpdateTarget, applyMacUpdate } = require('./src/macos-update.cjs')
const { getWindowsUpdateTarget, applyWindowsUpdate } = require('./src/windows-update.cjs')
const os = require('node:os')
const path = require('node:path')
const { createAgentRuntimes } = require('./src/windows-agent-runtime.cjs')
const { probeDshRuntime } = require('./src/dsh-runtime.cjs')
const { createDshMaintenance } = require('./src/dsh-maintenance.cjs')
const { sharedDshWindow } = require('./src/shared-dsh.cjs')
const { resolveClaudeExecutable, resolveNodeExecutable, claudeDesktopStatus, resumeClaudeDesktop,
  claudeDesktopInstalled, claudeDesktopIntegration } = require('./src/claude-runtime.cjs')
const { desktopConsent, probeDesktop, desktopConfirmation } = require('./src/claude-desktop-consent.cjs')

if (process.platform === 'darwin') {
  // Reclaim short-lived transcript and layout objects sooner when switching
  // chats. Keep explicit V8 settings intact and leave the heap limit alone.
  if (!app.commandLine.hasSwitch('js-flags')) {
    app.commandLine.appendSwitch('js-flags', '--optimize-for-size')
  }
  // Finder starts apps without the user's shell PATH. Include the standard
  // locations for Homebrew, user-installed CLIs and the native Codex app.
  const cliPaths = [path.join(os.homedir(), '.local', 'bin'), '/opt/homebrew/bin',
    '/usr/local/bin', '/Applications/Codex.app/Contents/Resources']
  process.env.PATH = [...new Set([...(process.env.PATH ?? '').split(':').filter(Boolean), ...cliPaths])].join(':')
}

const { desktopInstance } = require('./src/profile.cjs')
const { codexThreadUrl, startSharedCodex, resolveSharedCodexBinary } = require('./src/shared-codex.cjs')
const { ClientConnections, accountDevicesReader, relayAuditLevel } = require('./src/client-connections.cjs')
const { publicHost, removeOfflineHost } = require('./src/managed-hosts.cjs')
const APP_TITLE = require('./package.json').productName
// Keep the installer identity stable across upgrades from DeepSeek Remote.
// A branded development executable has a custom filename, which on Windows
// makes Electron set isPackaged even when its default app loads this checkout.
const IS_PACKAGED = app.isPackaged && !process.defaultApp
const offscreenProbe = !IS_PACKAGED && process.platform === 'darwin' &&
  process.argv.includes('--xw-memory-offscreen') && Boolean(process.env.DSH_DESKTOP_USER_DATA)
const { profile, kind: instanceKind } = desktopInstance({
  appData: app.getPath('appData'),
  localAppData: process.platform === 'win32' ? process.env.LOCALAPPDATA : undefined,
  productName: APP_TITLE,
  override: process.env.DSH_DESKTOP_USER_DATA,
  preview: process.argv.includes('--preview'),
})
const isPreview = instanceKind === 'preview'
const displayTitle = isPreview ? APP_TITLE + ' · 预览' : APP_TITLE
const appId = IS_PACKAGED ? 'com.deepseek.dsh.remote.desktop' : 'com.deepseek.dsh.remote.desktop.Dev'
const profileAppId = isPreview ? appId + '.Preview' : appId
// Explorer keeps its implicit taskbar shortcut (including its first icon
// source) by AppUserModelID across launches of different dev executables.
const APP_USER_MODEL_ID = process.platform === 'win32' && !IS_PACKAGED
  ? profileAppId + '.' + crypto.createHash('sha256')
    .update(fs.readFileSync(path.join(__dirname, 'assets', 'icon.ico'))).digest('hex').slice(0, 16)
  : profileAppId
const READY_TIMEOUT_MS = 45_000
const diagnostic = diagnosticOutput(IS_PACKAGED)

// Set both paths before the single-instance lock and Chromium session start.
fs.mkdirSync(profile, { recursive: true })
app.setName(APP_TITLE)
app.setPath('userData', profile)
app.setPath('sessionData', profile)
app.setAppUserModelId(APP_USER_MODEL_ID)

const ROOT = __dirname
const RESOURCES_DIR = IS_PACKAGED ? path.join(process.resourcesPath, 'resources') : path.join(ROOT, 'resources')
const SERVER_ENTRY = path.join(RESOURCES_DIR, 'server', 'dist', 'main.js')
const WEB_ENTRY = path.join(RESOURCES_DIR, 'web-server.mjs')
const WEB_DIST = path.join(RESOURCES_DIR, 'web')
const PRELOAD = path.join(ROOT, 'preload.js')
// Windows loads ICOs through native APIs, so this file must be outside app.asar.
const WINDOW_ICON = process.platform === 'win32'
  ? path.join(IS_PACKAGED ? path.join(process.resourcesPath, 'app.asar.unpacked') : ROOT, 'assets', 'icon.ico')
  : path.join(ROOT, 'assets', 'icon.png')
// Use the native ICO frames in the Windows notification area too. The tray
// PNG's translucent corners pick up a dark outline on light taskbars.
const TRAY_ICON = process.platform === 'win32'
  ? WINDOW_ICON
  : path.join(ROOT, 'assets', process.platform === 'darwin' ? 'trayTemplate.png' : 'tray.png')
const HOST_DIR = path.join(RESOURCES_DIR, 'host')
const HOST_REAL_ENTRY = path.join(HOST_DIR, 'standalone.mjs')
const HOST_STUB_ENTRY = path.join(HOST_DIR, 'stub-host.mjs')
const HOST_READY_TIMEOUT_MS = 20_000

const state = {
  phase: 'starting',
  instanceKind,
  userData: app.getPath('userData'),
  serverPort: 0,
  webPort: 0,
  url: '',
  serverPid: 0,
  webPid: 0,
  // Embedded Host ("本机 Agent"): Phase 2a integration skeleton. Status is one of
  // starting | ready | missing | error | stopped; a failed host never blocks the Web.
  hostPid: 0,
  hostStatus: 'starting',
  hostMode: '', // real | stub | missing
  hostFallbackFrom: '', // 'real' when the real host failed and the stub took over
  hostOnline: false, // real host connected to the embedded Relay Server
  hostHealthPort: 0,
  hostHealth: null,
  hostDeviceId: '',
  hostBackends: [],
  startedAt: new Date().toISOString(),
  lastError: '',
  credentialsFile: '',
  logsDir: '',
}
let credentials = null
let clientConnections = null
let readRelayClients = null
let serverProc = null
let webProc = null
let hostProc = null
let publication = null
let sharing
let sharingError = ''
// Standalone lifetime, used only when no enabled publication or running
// self-hosted service can supply the Host. Never create a second writer.
let localOnlyOwner
function hostOwner() {
  if (shuttingDown) return null
  if (localOnlyOwner) return localOnlyOwner
  if (sharingError) return null
  if (publication) return publication.enabled ? publication : null
  return state.phase === 'ready' ? serverProc : null
}
const agentRuntimes = createAgentRuntimes(state.userData, process.platform)
let dshCopyFailed = false
let codexCopyFailed = false
let sharedDsh
let hostFilesChanged
function hostUpdatePending() {
  return Boolean(hostProc && state.hostStatus === 'ready' && hostFilesChanged?.())
}
let sharedCodex = null
let sharedCodexUnavailable = false
let hostMonitorTimer = null
let pendingHostStop
let mainWindow = null
let sleepingLogin = null
let tray = null
let shuttingDown = false
const services = createServiceQueue()
const savedConfig = serviceConfig(state.userData)
const logs = {}

// ---------------------------------------------------------------------------
// Logging
// ---------------------------------------------------------------------------

function openLog(name) {
  return logs[name] ??= createLog(path.join(state.userData, 'logs'), name)
}

function logLine(stream, line) {
  if (!stream) return
  stream.write(`${line}\n`)
}

function appLog(message) {
  const line = `${new Date().toISOString()} [desktop] ${message}`
  diagnostic(line)
  logLine(logs.app, line)
}

function crashLog(kind, error) {
  const line = `${new Date().toISOString()} [desktop] ${kind}: ${error && error.stack ? error.stack : String(error)}`
  // Never write back to stderr from an uncaught exception (e.g. EPIPE).
  logLine(logs.app, line)
}

// Raw child output goes to its own log file and to stdout (useful for verification).
function pipeChildOutput(child, name, stream) {
  let queue = ''
  const forward = chunk => {
    stream.write(chunk)
    if (IS_PACKAGED) return
    // Buffer to lines so the console output stays readable; never reorder.
    const lines = (queue + chunk.toString('utf8')).split(/\r?\n/u)
    queue = (lines.pop() ?? '').slice(-8192)
    for (const line of lines) if (line.trim() !== '') diagnostic(`[${name}] ${line}`)
  }
  child.stdout?.on('data', forward)
  child.stderr?.on('data', forward)
}

// ---------------------------------------------------------------------------
// Status / credentials / ports
// ---------------------------------------------------------------------------

function statusFile() {
  return path.join(state.userData, 'desktop-status.json')
}

function connectionHistory() {
  const owner = credentials.storeAccount ?? credentials.account
  if (clientConnections?.account !== owner) {
    clientConnections = new ClientConnections(state.userData, owner, error => appLog('Client connection history: ' + error.message))
  }
  return clientConnections
}

function writeStatus(patch = {}) {
  Object.assign(state, patch, { updatedAt: new Date().toISOString() })
  try {
    fs.mkdirSync(state.userData, { recursive: true })
    const file = statusFile()
    const tmp = `${file}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 })
    fs.renameSync(tmp, file)
  } catch (error) {
    appLog(`could not write status file: ${error.message}`)
  }
}

function loadOrCreateCredentials() {
  const file = path.join(state.userData, 'credentials.json')
  state.credentialsFile = file
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (typeof parsed.account === 'string' && parsed.account.trim() && typeof parsed.password === 'string' && parsed.password.length >= 12) {
      return { ...parsed, created: false }
    }
    appLog('credentials.json invalid, regenerating')
  } catch (error) {
    if (error.code !== 'ENOENT') appLog(`could not read credentials.json: ${error.message}`)
  }
  return { account: `desktop-${crypto.randomBytes(3).toString('hex')}@local.dsh`, password: '' }
}

function getFreePort() {
  return probePort(0, '127.0.0.1')
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

async function waitForHealthz(url, timeoutMs, child, label, signal) {
  const deadline = Date.now() + timeoutMs
  let lastError = ''
  while (Date.now() < deadline) {
    signal?.throwIfAborted()
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`${label} exited during startup (${child.signalCode ?? child.exitCode})`)
    }
    try {
      const timeout = AbortSignal.timeout(2000)
      const response = await fetch(url, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout })
      if (response.ok) return await response.json().catch(() => ({}))
      lastError = `HTTP ${response.status}`
    } catch (error) {
      signal?.throwIfAborted()
      lastError = error.message
    }
    await sleep(200)
  }
  throw new Error(`${label} not ready after ${timeoutMs}ms (${url}): ${lastError}`)
}

// ---------------------------------------------------------------------------
// Embedded processes
// ---------------------------------------------------------------------------

function spawnEmbedded(name, entry, env, options = {}) {
  if (!fs.existsSync(entry)) {
    throw new Error(`${name} entry not found: ${entry} (run "npm run prepare")`)
  }
  const stream = openLog(name)
  const inherited = { ...process.env }
  if (name === 'host' && ['read', 'text'].includes(env.XW_CLAUDE_DESKTOP)) {
    // Neither a stale override nor an inherited adapter can widen the grant.
    for (const key of Object.keys(inherited)) {
      if (/^(DSH_HOST_CLAUDE_(NODE|COMMAND|ARGS)|DSH_CLAUDE_ACP_ENTRY|CLAUDE_CODE_EXECUTABLE)$/i.test(key)) delete inherited[key]
    }
  }
  const child = spawn(options.executable ?? process.execPath, options.args ?? [entry], {
    cwd: options.cwd ?? RESOURCES_DIR,
    env: {
      ...inherited,
      ELECTRON_RUN_AS_NODE: '1',
      // Keep the embedded Node processes quiet and deterministic.
      NODE_ENV: 'production',
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    windowsHide: true,
  })
  if (options.dshPort) {
    // Keep the login line inside the main process, out of all log streams.
    sharedDsh = sharedDshWindow({
      child, port: options.dshPort, BrowserWindow, session: require('electron').session,
      icon: WINDOW_ICON, backgroundColor: windowBackground(desktopTheme),
      onReady: () => { if (!shuttingDown && child === hostProc && tray) buildTrayMenu() },
    })
    child.stderr.resume()
  } else if (name === 'server') {
    connectionHistory().observe(child, options.relayLogLevel, line => {
      logLine(stream, line)
      if (line.trim()) diagnostic('[server] ' + line)
    })
  } else pipeChildOutput(child, name, stream)
  child.on('error', error => {
    appLog(`${name} spawn error: ${error.message}`)
    // A failed spawn has no PID and may never emit 'exit'.
    if (!child.pid) options.startup?.abort(error)
  })
  // close follows exit after the child pipes drain, including final gateway events.
  child.once('close', (code, signal) => {
    logLine(stream, `${new Date().toISOString()} [${name}] exited code=${code} signal=${signal}`)
  })
  child.on('exit', (code, signal) => {
    if (name === 'server' && child === serverProc) {
      readRelayClients = null
      if (!publication && !localOnlyOwner) stopHostMonitor()
    }
    if (!shuttingDown) {
      // stopServices clears the owned children before their asynchronous exits.
      if ((name === 'host' && child !== hostProc) ||
          (name === 'server' && child !== serverProc) || (name === 'web' && child !== webProc)) return
      appLog(`${name} exited unexpectedly (code=${code} signal=${signal})`)
      if (name === 'host') {
        sharedDsh = undefined
        if (tray) buildTrayMenu()
        hostProc = null
        stopHostMonitor()
        if (publication) publication.issue = undefined
        writeStatus({ hostPid: 0, hostStatus: 'error', hostOnline: false, hostHealth: null, hostHealthPort: 0,
          lastError: `host exited (code=${code} signal=${signal})` })
        return
      }
      const lastError = `${name} exited (${signal ?? code})`
      options.startup?.abort(new Error(lastError))
      const stopped = {
        ...(child === serverProc && { serverPid: 0, ...(!publication && { hostOnline: false }) }),
        ...(child === serverProc && !publication && state.hostStatus === 'starting' && { hostStatus: 'error' }),
        ...(child === webProc && { webPid: 0 }),
      }
      if (state.phase === 'ready' || state.phase === 'degraded') {
        writeStatus({ ...stopped, phase: 'degraded', lastError })
        tray?.setToolTip(`${displayTitle} — ${name} stopped`)
        buildTrayMenu()
      } else writeStatus(stopped)
    }
  })
  return child
}

function killChild(child, name, { gracefulIpc = false } = {}) {
  return new Promise(resolve => {
    if (!child || child.exitCode !== null || child.signalCode !== null) {
      resolve()
      return
    }
    let settled = false
    const done = () => {
      if (settled) return
      settled = true
      resolve()
    }
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL')
      } catch {
        /* already gone */
      }
      done()
    }, 4000)
    child.once('close', () => {
      clearTimeout(timer)
      done()
    })
    // Our web server understands a "shutdown" IPC message (graceful socket close).
    // The Relay Server has no IPC hook, but its JSON state is written atomically on
    // every mutation (tmp + rename), so terminating it cannot lose committed state.
    if (gracefulIpc) {
      try {
        child.send({ type: 'shutdown' }, error => {
          if (!error) return
          try {
            child.kill('SIGTERM')
          } catch {
            /* ignore */
          }
        })
        const fallback = setTimeout(() => {
          try {
            child.kill('SIGTERM')
          } catch {
            /* ignore */
          }
        }, 500)
        child.once('close', () => clearTimeout(fallback))
        return
      } catch {
        /* fall through to signal */
      }
    }
    try {
      child.kill('SIGTERM')
    } catch {
      done()
    }
  })
}

// ---------------------------------------------------------------------------
// Embedded Host ("本机 Agent") — Phase 2a integration skeleton
//
// The real standalone Host (xw-code-host/dist/standalone.mjs + standalone.cjs) is
// prepared by scripts/prepare-server.mjs when available; if it is missing, or fails
// to start, a checked-in stub Host keeps the desktop integration testable so the Web
// console never regresses. Env contract (Phase 2a, unchanged for real host):
//   DSH_SERVER_URL / DSH_SERVER_ACCOUNT / DSH_SERVER_PASSWORD
//   DSH_HOST_NAME / DSH_HOST_DATA_DIR / DSH_HOST_FORCE_RELAY / DSH_HOST_HEALTH_PORT
// Phase 2b: Claude is optional and user-installed.
//   DSH_HOST_CLAUDE_NODE=<system Node.js>
//   DSH_HOST_CLAUDE_COMMAND=<locally installed claude-agent-acp entry>
//   CLAUDE_CODE_EXECUTABLE=<locally installed Claude CLI, resolved at launch>
// The adapter is never bundled: its @anthropic-ai/claude-agent-sdk dependency is
// proprietary ("All rights reserved") and must be installed by the user. Without
// an adapter, the loopback desktop default or an explicit text/read grant can enable Claude.
// `DSH_HOST_CLAUDE_ARGS` is intentionally NOT used: the host splits it on spaces, so
// an install path containing spaces (e.g. "Program Files") would break the adapter.
// The host supports `--claude-command`/DSH_HOST_CLAUDE_COMMAND as a single resolved
// path, which is space-safe.
// ---------------------------------------------------------------------------

const HOST_MANIFEST_FILE = path.join(HOST_DIR, 'host.json')

// Locate a user-installed Claude ACP adapter. This project does not redistribute
// the adapter or its proprietary Anthropic SDK; docs point users at `npm i -g`.
function resolveClaudeAdapter() {
  const override = process.env.DSH_CLAUDE_ACP_ENTRY || process.env.DSH_HOST_CLAUDE_COMMAND
  if (override && fs.existsSync(override)) return override
  const candidates = [
    path.join(
      app.getPath('userData'),
      'host',
      'agent-runtime',
      'node_modules',
      '@agentclientprotocol',
      'claude-agent-acp',
      'dist',
      'index.js',
    ),
  ]
  const npmRoots = [
    process.env.APPDATA ? path.join(process.env.APPDATA, 'npm', 'node_modules') : '',
    path.join(os.homedir(), '.npm-global', 'lib', 'node_modules'),
    path.join(os.homedir(), '.local', 'lib', 'node_modules'),
    path.join(os.homedir(), 'AppData', 'Roaming', 'npm', 'node_modules'),
  ].filter(Boolean)
  for (const root of npmRoots) {
    candidates.push(path.join(root, '@agentclientprotocol', 'claude-agent-acp', 'dist', 'index.js'))
  }
  for (const dir of (process.env.PATH ?? '').split(path.delimiter).filter(Boolean)) {
    candidates.push(path.join(dir, 'node_modules', '@agentclientprotocol', 'claude-agent-acp', 'dist', 'index.js'))
    candidates.push(path.join(dir, '..', 'lib', 'node_modules', '@agentclientprotocol', 'claude-agent-acp', 'dist', 'index.js'))
  }
  return candidates.find(candidate => {
    try {
      return fs.statSync(candidate).isFile()
    } catch {
      return false
    }
  }) ?? ''
}

function readHostManifest() {
  try {
    return JSON.parse(fs.readFileSync(HOST_MANIFEST_FILE, 'utf8'))
  } catch {
    return {}
  }
}

function resolveHostEntry() {
  if (fs.existsSync(HOST_REAL_ENTRY)) return { entry: HOST_REAL_ENTRY, mode: 'real' }
  if (fs.existsSync(HOST_STUB_ENTRY)) return { entry: HOST_STUB_ENTRY, mode: 'stub' }
  return { entry: null, mode: 'missing' }
}

// The ACP runtime uses the host process cwd as the Claude project directory:
// session/load validates the transcript's project against it. The desktop therefore
// starts the host in the user's home directory (override: DSH_HOST_CWD), where the
// Claude/Codex session catalogs live.
function hostWorkingDirectory() {
  const override = process.env.DSH_HOST_CWD
  if (override && fs.existsSync(override)) return override
  return os.homedir()
}

function normalizeHostHealth(health) {
  const value = health && typeof health === 'object' ? health : {}
  return {
    deviceId:
      typeof value.deviceId === 'string'
        ? value.deviceId
        : typeof value.hostDeviceId === 'string'
          ? value.hostDeviceId
          : '',
    hostName: typeof value.hostName === 'string' ? value.hostName : os.hostname(),
    backends: Array.isArray(value.backends) ? value.backends : [],
    version: typeof value.version === 'string' ? value.version : '',
    online: value.online === true,
  }
}

// Only these fixed messages may reach the workspace. Never forward a raw
// health error, server URL or account information to a connected client.
const refreshLocked = '本机的登录凭据刷新锁被占用（SERVER_CREDENTIALS_BUSY）。请检查是否有其他实例正在运行，确认后在「应用与维护」中重试启动。'
function publishedHostIssue(data) {
  if (data.status !== 'ready' || data.online !== false) return
  if (data.connectionError === 'SERVER_CREDENTIALS_BUSY') return refreshLocked
  if (data.connectionError === 'CONNECTION_FAILED' && data.reconnecting === true) {
    return '本机的会话服务未连上服务器，正在自动重连（CONNECTION_FAILED）。'
  }
}

// A published Host owns its own retry loop. Once it has detected agents,
// restarting it for a remote outage can interrupt a credential refresh.
async function waitForRealHostReady(healthPort, timeoutMs, child, signal) {
  const url = `http://127.0.0.1:${healthPort}/health`
  const deadline = Date.now() + timeoutMs
  let last = ''
  while (Date.now() < deadline) {
    signal.throwIfAborted()
    if (child.exitCode !== null || child.signalCode || child !== hostProc) {
      throw new Error(`host exited during startup (code ${child.exitCode ?? child.signalCode}); see logs/host.log`)
    }
    try {
      const response = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(2000)]) })
      const data = await response.json().catch(() => null)
      if (data && typeof data === 'object') {
        if (data.status === 'error') throw new Error(`host reported error: ${data.error ?? 'unknown'}`)
        const backends = Array.isArray(data.backends) ? data.backends : []
        if (data.status === 'ready' && data.localIpc === true && (localOnlyOwner || publication)) return data
        const issue = publication && publishedHostIssue(data)
        if (issue && data.connectionError === 'SERVER_CREDENTIALS_BUSY') {
          throw Object.assign(new Error(issue), { code: data.connectionError })
        }
        if (data.status === 'ready' && backends.length > 0 && (data.online === true || issue)) return data
        last = `status=${data.status} online=${data.online} backends=${backends.length}`
      } else {
        last = `HTTP ${response.status}`
      }
    } catch (error) {
      signal.throwIfAborted()
      if (error.code === 'SERVER_CREDENTIALS_BUSY' || error.message.startsWith('host reported error')) throw error
      last = error.message
    }
    await sleep(400)
  }
  throw new Error(`host not ready after ${timeoutMs}ms (${last})`)
}

function startHostMonitor(healthPort) {
  stopHostMonitor()
  let signature = ''
  const timer = setInterval(async () => {
    if (shuttingDown || !hostProc) return
    try {
      const response = await fetch(`http://127.0.0.1:${healthPort}/health`, { signal: AbortSignal.timeout(2500) })
      const data = await response.json().catch(() => null)
      if (timer !== hostMonitorTimer || !data || typeof data !== 'object') return
      const backends = Array.isArray(data.backends) ? data.backends : []
      const nextSignature = JSON.stringify({
        status: data.status,
        online: data.online,
        connectionError: data.connectionError,
        reconnecting: data.reconnecting,
        error: data.error,
        claudeDesktop: data.acp?.claudeDesktopMode,
        backends: backends.map(backend => `${backend.backend}:${backend.version ?? backend.status ?? ''}`),
      })
      const patch = hostHealthPatch(state, data)
      if (publication && !localOnlyOwner) {
        publication.issue = publishedHostIssue(data)
        if (!data.localIpc && publication.issue && data.connectionError === 'SERVER_CREDENTIALS_BUSY') {
          patch.hostStatus = 'error'
          if (!state.lastError || state.lastError.startsWith('host: ')) patch.lastError = 'host: ' + refreshLocked
        }
      }
      if (nextSignature !== signature) {
        signature = nextSignature
        writeStatus(patch)
      } else Object.assign(state, patch)
    } catch {
      /* transient fetch failure; the exit handler reports real failures */
    }
  }, 5000)
  hostMonitorTimer = timer
  timer.unref?.()
}

function stopHostMonitor() {
  if (hostMonitorTimer) {
    clearInterval(hostMonitorTimer)
    hostMonitorTimer = null
  }
}

// A publication owns the Host independently of either the workspace URL or
// local Server. Object identity invalidates in-flight launches on replacement.
function liveHostOwner(owner) {
  return !!owner && owner === hostOwner() && (owner === publication || owner === localOnlyOwner ||
    (owner.exitCode === null && owner.signalCode === null))
}

function currentDesktopConsent() {
  if (!['darwin', 'win32'].includes(process.platform) || typeof claudeDesktopIntegration !== 'function' ||
      process.env.DSH_HOST_CLAUDE === '0' || process.env.DSH_DESKTOP_DISABLE_EMBEDDED_HOST === '1' ||
      !liveHostOwner(hostOwner()) || (!publication && state.hostMode !== 'real')) return
  if (localOnlyOwner) {
    const profile = credentials?.password ? credentials : { account: 'local-desktop' }
    return desktopConsent(path.join(state.userData, 'host'), profile, null, '127.0.0.1')
  }
  const dataDir = publication ? publication.dataDir : path.join(state.userData, 'host')
  const account = publication ? publication.account : credentials?.account
  if (!dataDir || !account || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(account)) return
  return desktopConsent(dataDir, credentials, publication, state.bindAddress)
}

// stopHost relinquishes hostProc before the old child has necessarily exited.
// Keep its access visible until exit, even if termination times out.
const desktopHosts = new Map()
function liveDesktopMode(scope) {
  for (const [child, grant] of desktopHosts) {
    if (grant.scope !== scope) continue
    // A failed adapter can leave an otherwise healthy Host serving only history.
    if (child === hostProc && state.hostHealth?.acp?.claudeDesktopMode === 'read') return 'read'
    return grant.mode
  }
  return ''
}

function currentDesktopGrant(consent) {
  const grant = desktopHosts.get(hostProc)
  if ((consent?.mode || consent?.automatic) && grant?.scope === consent.scope &&
      grant.authorizedMode === consent.mode && grant.automatic === consent.automatic &&
      grant.owner === hostOwner() && hostProc.exitCode === null) return grant
}

function claudeDesktopSetup(event) {
  const id = isDirectWorkspace(event) ? 'local-desktop' : state.hostDeviceId
  if (switchingEndpoint || shuttingDown || !isLocalHostWorkspace(event, id) || (sharingError && !localOnlyOwner)) return
  const consent = currentDesktopConsent()
  if (!consent) return
  if (!consent.mode && !liveDesktopMode(consent.scope)) return claudeDesktopInstalled?.() ? 'off' : undefined
  const grant = currentDesktopGrant(consent)
  const acp = state.hostHealth?.acp
  return grant && acp?.availableBackends?.includes('claude') &&
    (acp.claudeDesktopMode === grant.mode || acp.claudeDesktopMode === 'read') ? 'enabled' : 'unavailable'
}

async function spawnHostProcess(serverPort, entry, mode, extra = {}) {
  const owner = hostOwner()
  const healthPort = await getFreePort()
  if (!liveHostOwner(owner)) return { mode, error: 'server stopped' }
  const fallbackFrom = extra.fallbackFrom ?? ''
  appLog(`starting embedded host (${mode}) on health port ${healthPort}${fallbackFrom ? ` [fallback from ${fallbackFrom}]` : ''}`)
  writeStatus({
    hostStatus: 'starting',
    hostMode: mode === 'real' ? 'real' : 'stub',
    hostFallbackFrom: fallbackFrom,
    hostOnline: false,
    hostHealth: null,
    hostHealthPort: healthPort,
    hostPid: 0,
    lastError: fallbackFrom ? `real host failed: ${extra.reason ?? ''}` : '',
  })

  const hostEnv = {
    DSH_SERVER_URL: `http://127.0.0.1:${serverPort}`,
    DSH_SERVER_ACCOUNT: credentials.account,
    DSH_SERVER_PASSWORD: credentials.password,
    DSH_HOST_NAME: os.hostname(),
    DSH_HOST_DATA_DIR: path.join(state.userData, 'host'),
    DSH_HOST_FORCE_RELAY: process.env.DSH_HOST_FORCE_RELAY ?? '0',
    XW_DESKTOP_HOST: '0', XW_NATIVE_HANDOFF: '1', XW_DESKTOP_RTC: '1', XW_CLAUDE_DESKTOP: '',
    XW_DESKTOP_LOCAL_IPC: mode === 'real' ? '1' : '0',
    XW_DESKTOP_LOCAL_ONLY: owner === localOnlyOwner ? '1' : '0',
    ...(owner === publication && publishedEnv(publication)),
    ...(owner === localOnlyOwner && {
      DSH_SERVER_URL: '', DSH_SERVER_ACCOUNT: '', DSH_SERVER_PASSWORD: '',
      DSH_SERVER_TURN_SECRET: '', DSH_SERVER_TURN_PASSWORD: '', XW_DESKTOP_RTC: '0',
    }),
    DSH_HOST_HEALTH_PORT: String(healthPort),
    DSH_HOST_LOG_LEVEL: process.env.DSH_HOST_LOG_LEVEL ?? 'info',
  }
  const consent = mode === 'real' && currentDesktopConsent()
  let desktop
  if (mode === 'real') {
    codexCopyFailed = false
    if (sharedCodex?.running && owner !== localOnlyOwner) {
      hostEnv.XW_CODE_CODEX_ENDPOINT = sharedCodex.endpoint
      hostEnv.XW_CODE_CODEX_TOKEN_FILE = sharedCodex.tokenFile
    } else if (process.platform === 'win32' && process.env.DSH_HOST_CODEX !== '0' &&
        !process.env.XW_CODE_CODEX_ENDPOINT && !process.env.XW_CODE_CODEX_TOKEN_FILE) {
      // The private stdio server also outlives the original Codex window.
      try {
        const binary = await resolveSharedCodexBinary(HOST_REAL_ENTRY)
        const isolated = await agentRuntimes.codex(binary)
        if (isolated !== binary) {
          // Keep the Host's independent CLI fallbacks in automatic mode.
          hostEnv.CODEX_APP_RUNTIME_CLI_PATH = isolated
          if (process.env.DSH_HOST_CODEX_BINARY === binary) hostEnv.DSH_HOST_CODEX_BINARY = isolated
        }
      } catch (error) {
        if (!liveHostOwner(owner)) return { mode, error: 'server stopped' }
        // Do not launch the original through stdio after a failed copy.
        hostEnv.DSH_HOST_CODEX = '0'
        codexCopyFailed = true
        appLog('Could not prepare Codex runtime: ' + error.message)
      }
      if (!liveHostOwner(owner)) return { mode, error: 'server stopped' }
    }
    const adapterEntry = process.env.DSH_HOST_CLAUDE === '0' ? '' : resolveClaudeAdapter()
    if (consent?.mode === 'read') {
      // Restoring read access never requires starting or discovering a CLI.
      if (claudeDesktopInstalled()) desktop = { mode: 'read' }
    } else if (consent?.mode || consent?.automatic) {
      // Keep the granted writer when a new adapter appears. Never let its
      // automatic discovery turn an existing read grant into tool access.
      desktop = await probeDesktop(claudeDesktopIntegration, consent.mode === 'text' ? '' : adapterEntry)
      if (!liveHostOwner(owner)) return { mode, error: 'server stopped' }
      if (desktop && !consent.automatic && desktop.mode !== consent.mode) desktop = { mode: 'read' }
    }
    if (adapterEntry && ((!desktop && !consent?.mode) || desktop?.mode === 'acp')) {
      const claudeNode = resolveNodeExecutable()
      hostEnv.DSH_HOST_CLAUDE_NODE = claudeNode
      hostEnv.DSH_HOST_CLAUDE_COMMAND = adapterEntry
      if (!adapterEntry.includes(' ')) hostEnv.DSH_HOST_CLAUDE_ARGS = adapterEntry
      if (path.resolve(claudeNode) === path.resolve(process.execPath)) {
        appLog('WARN: no system Node.js found for the Claude adapter; using Electron-as-node (Claude history may fail)')
      } else {
        appLog(`host Claude adapter runtime: ${claudeNode}`)
      }
      const claudeExecutable = resolveClaudeExecutable()
      if (claudeExecutable) {
        hostEnv.CLAUDE_CODE_EXECUTABLE = claudeExecutable
        appLog(`host Claude CLI: ${claudeExecutable}`)
      } else {
        appLog('WARN: no local Claude CLI found (CLAUDE_CODE_EXECUTABLE / PATH); Claude sessions may fail')
      }
    } else {
      hostEnv.DSH_HOST_CLAUDE = '0'
      if (!desktop && process.env.DSH_HOST_CLAUDE !== '0') appLog('No Claude ACP adapter or active desktop grant. Host starts with Claude disabled.')
    }
  }

  let child
  const disconnected = new AbortController()
  const onExit = () => disconnected.abort(new Error('server stopped'))
  try {
    const hostCwd = mode === 'real' ? hostWorkingDirectory() : RESOURCES_DIR
    if (mode === 'real') appLog(`host working directory: ${hostCwd}`)
    let launch = { cwd: hostCwd }
    // The standalone Host parses native JSON and serializes display history.
    // Reclaim temporary copies sooner, without capping the transcript size.
    if (process.platform === 'darwin' && mode === 'real' && !extra.dsh) {
      launch.args = ['--optimize-for-size', entry]
    }
    if (extra.dsh) {
      const patch = path.join(state.userData, 'host-runtime.patch.json')
      const plugin = path.join(path.dirname(entry), 'dsh-host.mjs')
      fs.writeFileSync(patch, JSON.stringify([{ insert: [{ id: 'remote-console-host', name: require('node:url').pathToFileURL(plugin).href }] }]))
      const port = await getFreePort()
      // The shared Web UI and Host run together in a dedicated profile.
      // DSH_HOME still points at the owner's normal sessions and model settings.
      const profile = 'remote-console-' + crypto.createHash('sha256').update(state.userData).digest('hex').slice(0, 12)
      const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
      const profileDirectory = path.join(dshHome, 'profiles', profile)
      const template = fs.existsSync(profileDirectory) ? [] : ['--from-default-profile', 'web']
      // DSH loads many plugins at startup. Ask V8 to keep this process's heap
      // smaller without imposing a hard limit on long sessions.
      launch = { ...launch, dshPort: port, executable: extra.dsh.executable,
        args: ['--optimize-for-size', '--expose-internals', extra.dsh.cli, '--profile', profile, ...template,
          '--patch', patch, '--no-open', '--host', '127.0.0.1', '--port', String(port)] }
    }
    if (!liveHostOwner(owner)) return { mode, error: 'server stopped' }
    hostFilesChanged = mode === 'real' ? trackHostFiles([
      extra.dsh ? path.join(path.dirname(entry), 'dsh-host.mjs') : entry,
      path.join(path.dirname(entry), 'standalone.cjs'),
    ]) : undefined
    // Recheck after asynchronous detection. Installing a CLI or an adapter
    // cannot silently upgrade a previous grant, or disrupt normal CLI sessions.
    if (desktop && (consent.automatic || desktop.mode === consent.mode || desktop.mode === 'read')) {
      const current = currentDesktopConsent()
      if (current?.scope === consent.scope && current.mode === consent.mode && current.automatic === consent.automatic) {
        hostEnv.XW_CLAUDE_DESKTOP = desktop.mode
        if (desktop.mode !== 'acp') hostEnv.DSH_HOST_CLAUDE = '1'
        if (desktop.mode === 'text') hostEnv.CLAUDE_CODE_EXECUTABLE = desktop.binary
      }
    }
    child = spawnEmbedded('host', entry, hostEnv, launch)
    child.isolatedDsh = Boolean(extra.dsh && process.platform === 'win32' && launch.executable !== process.execPath)
    hostProc = child
    if (hostEnv.XW_CLAUDE_DESKTOP) {
      desktopHosts.set(child, { owner, scope: consent.scope, authorizedMode: consent.mode,
        automatic: consent.automatic, mode: hostEnv.XW_CLAUDE_DESKTOP })
      child.once('exit', () => desktopHosts.delete(child))
      child.once('close', () => desktopHosts.delete(child))
    }
    if (mode === 'real' && owner !== localOnlyOwner && hostEnv.DSH_HOST_FORCE_RELAY !== '1') {
      attachHostRtc(child, { WebContentsView, MessageChannelMain })
    }
    child.on('message', message => {
      if (child !== hostProc) return
      if (message?.type === 'xw-claude-catalog') {
        // Keep only an aggregate in memory, bound to the current child. Never
        // put index details in desktop-status.json, logs or workspace IPC.
        const grant = currentDesktopGrant(currentDesktopConsent())
        const { count, reason } = message
        if (!grant || !Number.isSafeInteger(count) || count < 0) return
        if (count > 0 && reason === undefined) grant.catalog = { count }
        else if (count === 0 && ['empty', 'unreadable', 'identity', 'excluded', 'project', 'history', 'mismatch', 'conflict', 'pending'].includes(reason)) {
          grant.catalog = { count, reason }
        }
      } else if (message?.type === 'xw-claude-idle' && typeof message.receipt === 'string') {
        child.claudeHandoff = { id: message.id, cwd: message.cwd, receipt: message.receipt, expires: Date.now() + 60_000 }
      } else if (message?.type === 'xw-claude-busy' && child.claudeHandoff?.id === message.id) {
        child.claudeHandoff = null
      }
    })
    if (owner === publication) {
      attachUnlock(child, owner)
      child.on('message', message => {
        if (message?.type !== 'xw-host-unauthorized' || owner !== publication || hostProc !== child) return
        owner.enabled = false
        owner.emit('exit')
        try { sharing.pause() } catch { sharingError = '无法保存授权状态，请检查本机存储。' }
        writeStatus({ hostStatus: 'error', hostOnline: false, lastError: '本机授权已失效，请重新加入账号。' })
        void Promise.all([stopHost(), stopSharedCodex()]).catch(() => appLog('Could not close revoked Host services.'))
      })
    }
    writeStatus({ hostPid: child.pid ?? 0 })
    owner.once('exit', onExit)
    const health =
      mode === 'real'
        ? await waitForRealHostReady(healthPort, 60_000, child, disconnected.signal)
        : await waitForHealthz(`http://127.0.0.1:${healthPort}/health`, HOST_READY_TIMEOUT_MS, child, 'host', disconnected.signal)
    disconnected.signal.throwIfAborted()
    if (owner !== hostOwner() || child !== hostProc) return { mode, error: 'host stopped' }
    const info = normalizeHostHealth(health)
    if (owner === publication) publication.issue = publishedHostIssue(health)
    writeStatus({
      hostStatus: 'ready',
      hostHealth: health,
      hostOnline: info.online,
      hostDeviceId: info.deviceId,
      hostBackends: info.backends,
    })
    if (mode === 'real') startHostMonitor(healthPort)
    if (tray) buildTrayMenu()
    appLog(
      `embedded host ready (${mode === 'real' ? 'real' : mode})${info.deviceId ? ` deviceId=${info.deviceId}` : ''}` +
        ` online=${info.online} backends=${info.backends.length}${info.backends.length ? ` [${info.backends.map(b => b.backend).join(',')}]` : ''}`,
    )
    return { mode, health }
  } catch (error) {
    if (!liveHostOwner(owner)) {
      // Only clean up this unfinished launch. A replacement Host or an
      // already running Host with active work must never be stopped here.
      if (child && child === hostProc && (owner === serverProc || owner === publication)) {
        writeStatus({ hostPid: 0, hostHealthPort: 0, hostOnline: false })
        await stopHost()
      }
      return { mode, error: 'server stopped' }
    }
    // Host failure must never break the Web console.
    const locked = publication && error.code === 'SERVER_CREDENTIALS_BUSY'
    if (publication) publication.issue = locked ? refreshLocked : undefined
    appLog(`embedded host failed (${mode}): ${error.message} — Web continues`)
    writeStatus({ hostStatus: 'error', hostHealth: null, hostPid: 0, hostOnline: false, hostHealthPort: 0,
      lastError: `host: ${error.message}` })
    await stopHost()
    return { mode, error: error.message, ...(locked && { code: error.code }) }
  } finally {
    owner.off('exit', onExit)
  }
}

async function detectDshRuntime() {
  if (!['win32', 'darwin'].includes(process.platform) || !fs.existsSync(path.join(HOST_DIR, 'dsh-host.mjs'))) return
  try {
    return await probeDshRuntime({
      home: process.env.DSH_HOME || path.join(os.homedir(), '.dsh'),
      applicationDirs: [path.join(os.homedir(), 'Applications'), '/Applications'],
      readShortcutLink: file => shell.readShortcutLink(file),
      desktop: app.getPath('desktop'),
    })
  } catch (error) {
    appLog('DSH runtime probe failed: ' + error.message)
  }
}

async function startHost(serverPort, options) {
  // Test/advanced switch: keep the app running as Server+Web only, so an external
  // Host (e.g. an out-of-Electron debug host) can be pointed at the same embedded
  // Server for E2E verification. Never set in normal desktop use.
  if (process.env.DSH_DESKTOP_DISABLE_EMBEDDED_HOST === '1') {
    appLog('embedded host disabled by DSH_DESKTOP_DISABLE_EMBEDDED_HOST=1 (external host expected)')
    writeStatus({ hostStatus: 'disabled', hostMode: 'disabled', hostHealth: null, hostPid: 0, hostHealthPort: 0 })
    return { mode: 'disabled' }
  }
  const owningServer = hostOwner()
  const resolved = resolveHostEntry()
  state.hostMode = resolved.mode
  if ((publication || localOnlyOwner) && resolved.mode !== 'real') throw new Error('请先安装完整的电脑端服务。')
  if (!resolved.entry) {
    appLog('embedded host missing (resources/host/standalone.mjs not prepared); Web keeps running without 本机 Agent')
    writeStatus({ hostStatus: 'missing', hostMode: 'missing', hostHealth: null, hostPid: 0, hostHealthPort: 0 })
    return { mode: 'missing' }
  }
  if (resolved.mode === 'real') {
    let dsh = await dshMaintenance.runtimeForStart(options)
    if (!liveHostOwner(owningServer)) return { error: 'server stopped' }
    dshCopyFailed = false
    if (dsh) {
      try {
        dsh = await agentRuntimes.harness(dsh)
      } catch (error) {
        // Never reacquire a half-updated installation. Keep the standalone
        // Host available and let the user retry after the updater finishes.
        if (!liveHostOwner(owningServer)) return { error: 'server stopped' }
        appLog('Could not prepare Harness runtime: ' + error.message)
        dshCopyFailed = true
        dsh = undefined
      }
    }
    if (!liveHostOwner(owningServer)) return { error: 'server stopped' }
    if (dsh) {
      appLog('DSH runtime: ' + dsh.cli)
      const combined = await spawnHostProcess(serverPort, resolved.entry, 'real', { dsh })
      if (!combined.error || combined.code === 'SERVER_CREDENTIALS_BUSY' || !liveHostOwner(owningServer)) return combined
      appLog('DSH gateway unavailable, starting standalone Host: ' + combined.error)
    }
  }
  const result = await spawnHostProcess(serverPort, resolved.entry, resolved.mode)
  if (!publication && !localOnlyOwner && result.error && liveHostOwner(owningServer) && resolved.mode === 'real' && fs.existsSync(HOST_STUB_ENTRY) && process.env.DSH_DESKTOP_NO_STUB_FALLBACK !== '1') {
    appLog('real host failed; falling back to the stub host so the Web console stays usable (see logs/host.log)')
    const stubResult = await spawnHostProcess(serverPort, HOST_STUB_ENTRY, 'stub-fallback', {
      fallbackFrom: 'real',
      reason: result.error,
    })
    if (!stubResult.error) return { ...stubResult, fallbackFrom: 'real', realError: result.error }
  }
  return result
}

async function stopHost() {
  localPeer.close()
  stopHostMonitor()
  // The standalone Host handles SIGTERM/SIGINT only. Sending IPC to it
  // succeeds without a listener and would delay every restart by 500 ms.
  const gracefulIpc = state.hostMode === 'stub' || Boolean(sharedDsh)
  sharedDsh?.close()
  sharedDsh = undefined
  const previous = hostProc
  hostProc = null
  // An interrupted Host startup and service rollback can both request a
  // stop. The replacement must wait for the same child to finish draining.
  if (previous) pendingHostStop = killChild(previous, 'host', { gracefulIpc }).catch(() => {})
  await pendingHostStop
}

const startEmbeddedHost = createHostStarter({
  currentServer: hostOwner,
  stop: stopHost,
  launch: options => startHost(state.serverPort, options),
  onError(error) {
    if (publication) publication.issue = undefined
    appLog(`embedded host startup failed: ${error.message}`)
    writeStatus({ hostStatus: 'error', hostPid: 0, hostHealth: null, hostHealthPort: 0,
      hostOnline: false, lastError: `host: ${error.message}` })
  },
})

const dshMaintenance = createDshMaintenance({
  current: () => ({
    server: hostOwner(), host: hostProc, active: Boolean(hostProc && sharedDsh),
    ready: !services.busy && liveHostOwner(hostOwner()) && (state.hostStatus === 'error' || (state.hostStatus === 'ready' && Boolean(hostProc))),
  }),
  confirm: options => dialog.showMessageBox(mainWindow, options),
  probe: detectDshRuntime,
  restart: startEmbeddedHost,
})

async function stopServices() {
  // A remote publication survives changes to the local Web and Relay.
  const keepHost = (publication || localOnlyOwner) && !shuttingDown
  const hostStopping = keepHost ? null : stopHost()
  const stopping = [killChild(serverProc, 'server', { gracefulIpc: serverProc === webProc })]
  if (webProc !== serverProc) stopping.push(killChild(webProc, 'web', { gracefulIpc: true }))
  readRelayClients = null
  serverProc = null
  webProc = null
  await Promise.all([hostStopping, ...stopping])
  writeStatus({ serverPid: 0, webPid: 0 })
  if (keepHost) return
  await stopSharedCodex()
  writeStatus({
    hostPid: 0,
    hostHealth: null,
    hostHealthPort: 0,
    hostOnline: false,
    hostBackends: [],
    hostDeviceId: '',
    hostStatus: shuttingDown ? 'stopped' : 'starting',
  })
  appLog('embedded services stopped (host, web, server)')
}

async function stopSharedCodex() {
  const owned = sharedCodex
  sharedCodex = null
  sharedCodexUnavailable = false
  await owned?.stop()
}

function sharedCodexPreference(network) {
  const automatic = network.sharedCodex === undefined
  const enabled = automatic ? !publication && !sharingError && !network.enabled : network.sharedCodex === true
  return { automatic, enabled }
}

async function ensureSharedCodex(network, signal) {
  const { automatic, enabled } = sharedCodexPreference(network)
  if (sharedCodex?.running || !enabled || process.env.XW_CODE_CODEX_ENDPOINT || process.env.XW_CODE_CODEX_TOKEN_FILE ||
      process.env.DSH_HOST_CODEX === '0' || process.env.DSH_DESKTOP_DISABLE_EMBEDDED_HOST === '1') return
  if (automatic && (state.bindAddress !== '127.0.0.1' || resolveHostEntry().mode !== 'real')) return
  try {
    signal.throwIfAborted()
    const binary = await agentRuntimes.codex(await resolveSharedCodexBinary(HOST_REAL_ENTRY))
    const port = await getFreePort()
    signal.throwIfAborted()
    // An installer can replace the CLI while the old child's close event
    // is still pending. Only the current listener may report its exit.
    let owned
    owned = await startSharedCodex({ profile: state.userData, binary, port,
      cwd: hostWorkingDirectory(), onExit: () => {
        if (sharedCodex !== owned) return
        sharedCodex = null
        sharedCodexUnavailable = automatic
        if (!shuttingDown) writeStatus({ lastError: '共享 Codex 服务已退出，请重新启动电脑端服务。' })
      } })
    sharedCodex = owned
    signal.throwIfAborted()
    if (!owned.running) {
      sharedCodex = null
      throw new Error('共享 Codex 服务在启动时已退出，请重试。')
    }
    sharedCodexUnavailable = false
  } catch (error) {
    // Older CLIs can still resume sessions over stdio without the optional
    // authenticated terminal listener. Don't mask a cancelled service change.
    signal.throwIfAborted()
    if (!automatic) throw error
    sharedCodexUnavailable = true
    appLog('Shared Codex terminal unavailable; using the standard Host runtime.')
  }
}

async function startServices(request, network) {
  // A healthy listener can still exit while Codex starts or the Host connects.
  // Fail this attempt without cancelling the queue's rollback to the old config.
  const startup = new AbortController()
  const signal = AbortSignal.any([request, startup.signal])
  signal.throwIfAborted()
  try {
    writeStatus({ phase: 'starting', lastError: '' })
    // Pick both loopback ports first: the Server needs the WEB origin as PUBLIC_URL.
    network ??= readNetworkConfig()
    const webPort = network.port
    const bindAddress = network.enabled ? network.address : '127.0.0.1'
    await checkWebPort(webPort, bindAddress)
    let serverPort = await getFreePort()
    while (serverPort === webPort) serverPort = await getFreePort()
    signal.throwIfAborted()
    const publicUrl = webOrigin(bindAddress, webPort)
    // Keep a LAN-facing proxy isolated. In loopback mode the two listeners
    // can share one Node runtime without changing their URLs or health checks.
    const combined = !network.enabled && bindAddress === '127.0.0.1'
    if (combined && !IS_PACKAGED && !fs.existsSync(path.join(RESOURCES_DIR, 'server/dist/xw-local-relay.mjs'))) {
      throw new Error('本机服务资源需要更新，请在桌面目录执行 npm run prepare。')
    }
    const webEnv = {
      XW_CODE_INSTANCE_KIND: instanceKind,
      XW_CODE_RELAY_ORIGIN: bindAddress === '0.0.0.0' ? publicUrl : '',
      HOST: bindAddress,
      PORT: String(webPort),
      STATIC_ROOT: WEB_DIST,
      BACKEND: `http://127.0.0.1:${serverPort}`,
    }

    appLog(`starting embedded Relay Server on 127.0.0.1:${serverPort} (public url ${publicUrl})`)
    writeStatus({ phase: 'starting-server', serverPort, webPort, bindAddress, url: publicUrl })
    const relayLogLevel = process.env.DSH_SERVER_LOG_LEVEL?.trim().toLowerCase() ?? 'info'
    serverProc = spawnEmbedded('server', combined ? WEB_ENTRY : SERVER_ENTRY, {
      ...(combined && webEnv),
      DSH_SERVER_HOST: '127.0.0.1',
      DSH_SERVER_PORT: String(serverPort),
      DSH_SERVER_DATA_FILE: path.join(state.userData, 'state.json'),
      DSH_SERVER_PUBLIC_URL: publicUrl,
      DSH_SERVER_ACCOUNT: credentials.storeAccount ?? credentials.account,
      XW_CODE_DESKTOP_LOGIN_ACCOUNT: credentials.account,
      DSH_SERVER_PASSWORD: credentials.password,
      // Keep authenticated lifecycle events available while honoring the
      // operator's chosen diagnostic log level at the desktop log sink.
      DSH_SERVER_LOG_LEVEL: relayAuditLevel(relayLogLevel),
      DSH_SERVER_MAX_FRAMES_PER_SEC: process.env.DSH_SERVER_MAX_FRAMES_PER_SEC ?? '8192',
      DSH_SERVER_HEARTBEAT_INTERVAL_MS: process.env.DSH_SERVER_HEARTBEAT_INTERVAL_MS ?? '60000',
      DSH_SERVER_HEARTBEAT_DISCONNECT_MS: process.env.DSH_SERVER_HEARTBEAT_DISCONNECT_MS ?? '300000',
    }, { startup, relayLogLevel, args: combined ? [WEB_ENTRY, '--local-relay'] : undefined })
    if (combined) {
      webProc = serverProc
      const stream = openLog('web')
      serverProc.on('message', message => {
        if (message?.channel === 'web' && typeof message.line === 'string') logLine(stream, message.line)
      })
    }
    writeStatus({ serverPid: serverProc.pid ?? 0 })
    readRelayClients = accountDevicesReader(serverPort, credentials)
    await waitForHealthz(`http://127.0.0.1:${serverPort}/healthz`, READY_TIMEOUT_MS, serverProc, 'server', signal)
    signal.throwIfAborted()
    appLog('Relay Server ready')

    appLog(`starting embedded Web console on ${bindAddress}:${webPort}`)
    writeStatus({ phase: 'starting-web' })
    if (!combined) webProc = spawnEmbedded('web', WEB_ENTRY, webEnv, { startup })
    writeStatus({ webPid: webProc.pid ?? 0 })
    await waitForHealthz(`${publicUrl}/healthz`, READY_TIMEOUT_MS, webProc, 'web console', signal)
    signal.throwIfAborted()

    if (!publication && !sharingError) {
      // Only an explicit local service start replaces an IPC-only Host.
      if (localOnlyOwner) {
        releaseLocalOwner()
        await stopHost()
        await stopSharedCodex()
        signal.throwIfAborted()
      }
      await ensureSharedCodex(network, signal)
    }

    restorationError = ''
    writeStatus({ phase: 'ready', url: publicUrl, startedAt: new Date().toISOString() })
    appLog(`ready: ${publicUrl}`)
    tray?.setToolTip(`${displayTitle} — ${publicUrl}`)
    // Start the embedded Host after Server+Web are up. It is intentionally NOT
    // awaited here so the window opens immediately; host progress is reported via
    // desktop-status.json and settings. A host failure never blocks the Web console.
    return { url: publicUrl, hostReady: publication || sharingError ? Promise.resolve() : startEmbeddedHost(), startupSignal: signal }
  } catch (error) {
    writeStatus({ phase: 'error', lastError: error.message })
    appLog(`startup failed: ${error.message}`)
    await stopServices()
    throw error
  }
}

// ---------------------------------------------------------------------------
// Window / tray / preload bridge
// ---------------------------------------------------------------------------

let desktopTheme = 'dark'
function windowBackground(theme) {
  return theme === 'dark' ? '#1b1c1d' : '#f5f5f4'
}
function windowsOverlay(theme, height = 32) {
  // Let the actual menu or settings title row paint underneath the native buttons.
  return { color: '#00000000', symbolColor: theme === 'dark' ? '#e8e8ed' : '#242428', height }
}

const rendererPreferences = {
  additionalArguments: ['--dsh-workspace-settings', '--dsh-shared-theme', '--xw-open-codex-thread', '--xw-open-shared-dsh', '--xw-login-servers',
    ...(process.platform === 'darwin' ? ['--xw-mac-titlebar'] : []), ...(isPreview ? ['--xw-preview'] : [])],
  preload: PRELOAD,
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true,
  spellcheck: false,
}

function createWindow(url) {
  // Requested 1280x860, but never larger than the available work area (Windows
  // display scaling can make "1280 DIP" wider than the physical screen).
  const workArea = screen.getPrimaryDisplay().workAreaSize
  const width = Math.min(1280, Math.max(960, workArea.width - 40))
  const height = Math.min(860, Math.max(640, workArea.height - 40))
  const win = new BrowserWindow({
    width,
    height,
    ...sleepingLogin?.bounds,
    minWidth: 960,
    minHeight: 640,
    show: false,
    ...(offscreenProbe && { focusable: false, skipTaskbar: true }),
    title: displayTitle,
    icon: WINDOW_ICON,
    ...(process.platform === 'win32' ? {
      titleBarStyle: 'hidden',
      titleBarOverlay: windowsOverlay(desktopTheme),
    } : process.platform === 'darwin' ? {
      titleBarStyle: 'hidden',
      titleBarOverlay: true,
      trafficLightPosition: { x: 14, y: 10 },
    } : {}),
    backgroundColor: windowBackground(desktopTheme),
    autoHideMenuBar: true,
    webPreferences: offscreenProbe
      ? { ...rendererPreferences, backgroundThrottling: false,
          offscreen: { deviceScaleFactor: 2, useSharedTexture: process.argv.includes('--xw-memory-shared-texture') } }
      : rendererPreferences,
  })
  sleepingLogin = null
  if (isPreview) {
    win.on('page-title-updated', (event, title) => {
      event.preventDefault()
      const base = title || APP_TITLE
      win.setTitle(base.endsWith(' · 预览') ? base : base + ' · 预览')
    })
  }
  if (process.platform === 'win32') {
    const executable = IS_PACKAGED && process.env.PORTABLE_EXECUTABLE_FILE || process.execPath
    const relaunch = IS_PACKAGED ? `"${executable}"` : `"${executable}" "${ROOT}"`
    win.setAppDetails({
      appId: APP_USER_MODEL_ID,
      appIconPath: executable,
      appIconIndex: 0,
      relaunchCommand: isPreview ? relaunch + ' --preview' : relaunch,
      relaunchDisplayName: IS_PACKAGED ? displayTitle : displayTitle + ' (Dev)',
    })
    // Settings remain available in the rail and the tray; keep one window toolbar.
    win.setMenu(null)
  }
  const windowStyles = [fs.readFileSync(path.join(ROOT, 'src', 'desktop-interaction.css'), 'utf8')]
  if (process.platform === 'win32' || process.platform === 'darwin') {
    windowStyles.push(fs.readFileSync(path.join(ROOT, 'src', 'desktop-frame.css'), 'utf8'))
  } else if (process.platform === 'linux') {
    win.setMenu(Menu.buildFromTemplate(platformMenus('linux')))
    win.setMenuBarVisibility(true)
  }
  win.webContents.on('dom-ready', () => {
    win.webContents.insertCSS(windowStyles.join('\n')).catch(error => appLog('Window styling failed: ' + error.message))
  })
  const restrictNavigation = event => event.preventDefault()
  attachUnreadBadge(win, isClientWorkspace)
  win.webContents.on('will-navigate', restrictNavigation)
  win.webContents.on('will-frame-navigate', restrictNavigation)
  win.webContents.on('will-redirect', restrictNavigation)
  win.webContents.on('did-start-navigation', navigation => {
    if (navigation.isMainFrame && !navigation.isSameDocument) {
      localPeer.close()
      workspaceLayout = null
      disposeSettingsView()
    }
  })
  win.webContents.on('did-navigate', () => { workspaceHasDrafts = false })
  win.on('resize', sizeSettingsView)
  win.on('closed', () => {
    if (mainWindow === win) localPeer.close()
    workspaceLayout = null
    disposeSettingsView()
  })
  win.webContents.on('did-fail-load', (_event, code, _description, _url, isMainFrame) => {
    if (isMainFrame && code !== -3) appLog(`main page failed to load (code ${code})`)
  })
  win.on('focus', remindWhenReady)
  win.once('ready-to-show', () => {
    if (offscreenProbe) return
    win.show()
    remindWhenReady()
    appLog('window shown')
  })
  win.webContents.on('render-process-gone', (_event, details) => {
    crashLog('renderer-process-gone', JSON.stringify(details))
    if (!shuttingDown) win.reload()
  })
  win.webContents.setWindowOpenHandler(({ url: target }) => {
    const address = externalWebAddress(target)
    if (address && mainWindow === win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
      const event = { sender: win.webContents, senderFrame: win.webContents.mainFrame }
      if (isClientWorkspace(event) || isManagerFrame(event)) {
        void shell.openExternal(address).catch(() => appLog('Could not open external web link'))
      }
    }
    return { action: 'deny' }
  })
  // Closing the window hides it to the tray; quitting really quits (tray menu).
  let loginTimer
  const cancelLoginCheck = () => clearTimeout(loginTimer)
  win.on('show', cancelLoginCheck)
  win.on('closed', cancelLoginCheck)
  win.on('close', event => {
    if (!shuttingDown) {
      event.preventDefault()
      cancelSettingsConnection()
      if (settingsView && !(reloadWorkspaceOnReturn && workspaceHasDrafts)) closeSettings()
      win.hide()
      cancelLoginCheck()
      loginTimer = setTimeout(() => {
        if (canReleaseLogin(win)) win.webContents.send('desktop:check-empty-login')
      }, 30_000)
    }
  })
  prepareWorkspace(url)
  win.loadURL(url).catch(error => appLog(`loadURL failed: ${error.message}`))
  return win
}

function canReleaseLogin(win) {
  return !shuttingDown && tray && win === mainWindow && !win.isDestroyed() && !win.isVisible() &&
    !win.isFullScreen() && !win.isMaximized() && !win.webContents.isLoadingMainFrame() &&
    !settingsView && !workspaceHasDrafts && !switchingEndpoint && clientUrl !== homeUrl &&
    clientUrl === workspaceUrl() && win.webContents.getURL() === clientUrl
}

ipcMain.on('desktop:empty-login', event => {
  if (!isClientWorkspace(event) || !canReleaseLogin(mainWindow)) return
  const win = mainWindow
  sleepingLogin = { url: clientUrl, bounds: win.getBounds() }
  mainWindow = null
  win.destroy()
})

function showWindow() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (offscreenProbe) return
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show()
    mainWindow.focus()
    return
  }
  if (sleepingLogin) mainWindow = createWindow(workspaceUrl())
  else if (state.phase === 'ready' && state.url) mainWindow = createWindow(state.url)
  else mainWindow = createWindow(homeUrl)
}

// ---------------------------------------------------------------------------
function sharedDshItem() {
  return {
    label: '打开共享 DSH 窗口',
    click: () => sharedDsh?.open().catch(error => dialog.showErrorBox('共享 DSH', error.message)),
  }
}

function settingsItems() {
  return [
      { label: '返回 XW Code 主页', click: () => settingsView ? closeSettings() : loadWorkspacePage(workspaceUrl()) },
      { label: '开启自建服务', type: 'checkbox', checked: state.phase === 'ready', enabled: !services.busy || state.phase === 'ready',
        click: item => toggleServer(item.checked).catch(error => dialog.showErrorBox('本机服务', error.message)) },
      { label: '更换登录地址…', click: () => openServerManager('endpoints') },
      { label: '打开控制台', enabled: state.phase === 'ready', click: () => openConsole() },
      ...(sharedDsh?.available() ? [sharedDshItem()] : []),
      { label: '复制访问地址', click: () => clipboard.writeText(serviceUrls()[0] || '') },
      { label: '自建登录地址…', click: () => openServerManager('network') },
      { label: '复制登录账号', click: () => clipboard.writeText(credentials?.account ?? '') },
      { label: '复制登录密码', click: () => clipboard.writeText(credentials?.password ?? '') },
      { type: 'separator' },
      { label: '扫码连接…', click: () => openServerManager('pairing') },
      { type: 'separator' },
      { label: '重启服务', enabled: state.phase === 'ready' && !services.busy, click: () => restartServices().catch(error => appLog(`restart failed: ${error.message}`)) },
      { label: '打开日志目录', click: () => shell.openPath(path.join(state.userData, 'logs')) },
      { label: '打开数据目录', click: () => shell.openPath(state.userData) },
      { type: 'separator' },
      updateMenuItem(),
      { label: '退出', click: () => app.quit() },
  ]
}

function platformMenus(platform) {
  const mac = platform === 'darwin'
  return [
    mac ? { label: APP_TITLE, submenu: [
      { label: '关于 ' + APP_TITLE, click: () => openServerManager('about') },
      updateMenuItem(), { type: 'separator' },
      { label: '设置…', accelerator: 'Command+,', click: () => openServerManager('hosts') },
      { label: '应用与维护…', click: () => openServerManager('tools') },
      { type: 'separator' }, { role: 'services' }, { type: 'separator' },
      { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' },
    ] } : { label: '应用', submenu: workspaceMenu('file') },
    { role: 'editMenu' }, { label: '视图', submenu: [
      { role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'resetZoom' }, { type: 'separator' }, { role: 'togglefullscreen' },
    ] },
    { label: '连接', submenu: workspaceMenu('connections') },
    ...(mac ? [{ role: 'windowMenu' }] : []),
    { label: '帮助', submenu: workspaceMenu('help') },
  ]
}

function buildTrayMenu() {
  if (process.platform === 'darwin') {
    Menu.setApplicationMenu(Menu.buildFromTemplate(platformMenus('darwin')))
  } else if (process.platform === 'linux') {
    mainWindow?.setMenu(Menu.buildFromTemplate(platformMenus('linux')))
  }
  tray?.setContextMenu(Menu.buildFromTemplate([{ label: '打开主窗口', click: showWindow },
    { label: '我的电脑…', click: () => openServerManager('hosts') }, ...settingsItems()]))
}

function workspaceMenu(name, win) {
  switch (name) {
    case 'file':
      return [
        { label: '设置…', click: () => openServerManager() },
        { label: '应用与维护…', click: () => openServerManager('tools') },
        { type: 'separator' },
        { label: '退出', click: () => app.quit() },
      ]
    case 'connections':
      return [
        { label: '我的电脑…', click: () => openServerManager('hosts') },
        { label: '从这台电脑连接其他设备…', click: () => openServerManager('use-computer') },
        { label: '更换登录地址…', click: () => openServerManager('endpoints') },
        { type: 'separator' },
        { label: '扫码连接…', click: () => openServerManager('pairing') },
        { label: '自建登录地址…', click: () => openServerManager('network') },
        ...(sharedDsh?.available() ? [sharedDshItem()] : []),
      ]
    case 'edit': {
      const target = settingsAttached ? settingsView.webContents : win.webContents
      const edit = (label, command) => ({ label, click() {
        if (!target.isDestroyed()) {
          target.focus()
          target[command]()
        }
      } })
      return [
        edit('撤销', 'undo'), edit('重做', 'redo'), { type: 'separator' },
        edit('剪切', 'cut'), edit('复制', 'copy'), edit('粘贴', 'paste'), edit('全选', 'selectAll'),
      ]
    }
    case 'view': {
      const contents = win.webContents
      const zoom = contents.getZoomLevel()
      const setZoom = level => {
        contents.setZoomLevel(level)
        sizeSettingsView()
      }
      return [
        { label: '放大', enabled: zoom < 3, click: () => setZoom(Math.min(3, zoom + 1)) },
        { label: '缩小', enabled: zoom > -3, click: () => setZoom(Math.max(-3, zoom - 1)) },
        { label: '实际大小', click: () => setZoom(0) },
        { type: 'separator' },
        { label: win.isFullScreen() ? '退出全屏' : '进入全屏', click: () => win.setFullScreen(!win.isFullScreen()) },
      ]
    }
    case 'help':
      return [
        { label: '启动引导…', click: () => loadWorkspacePage(homeUrl + '#setup') },
        updateMenuItem(),
        { label: '关于 ' + APP_TITLE, click: () => openServerManager('about') },
      ]
  }
}

ipcMain.handle('desktop:open-menu', (event, name, left, bottom) => {
  if (process.platform !== 'win32' || !isWorkspaceFrame(event) || !workspaceLayout ||
      !Number.isFinite(left) || !Number.isFinite(bottom)) return
  const items = workspaceMenu(name, mainWindow)
  if (!items) return
  const [width, height] = mainWindow.getContentSize()
  const zoom = mainWindow.webContents.getZoomFactor()
  Menu.buildFromTemplate(items).popup({
    window: mainWindow,
    x: Math.max(0, Math.min(width - 1, Math.round(left * zoom))),
    y: Math.max(0, Math.min(height - 1, Math.round(bottom * zoom))),
  })
})

function createTray() {
  let icon = nativeImage.createEmpty()
  try {
    if (fs.existsSync(TRAY_ICON)) icon = nativeImage.createFromPath(TRAY_ICON)
  } catch (error) {
    appLog(`tray icon failed: ${error.message}`)
  }
  if (icon.isEmpty() && process.platform !== 'darwin') {
    // 16x16 copy of the XW tray mark, usable even if assets are missing.
    icon = nativeImage.createFromBuffer(
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAABiklEQVQ4Ea1TsYrCQBCdiwcidmITBG0EKwuxVEvByg+wthXExg+w9gsEK42FnWAjNmKjqKdYiKUiCBYKWghCznczCwmKHEfubmCymcl7b2cmu0RsAHR2g91k/8kEI1hduEIOsH+wOzXhBESg5ZT5gG+9cWByIS5VjvPHp2aRN5sNLRYLJWGaJg2HQ7pery+ShmHQdDq18i5pQVmtVkMkEsHhcECv10MwGMR6vcZ+v7cg2O12Kt9oNOycLXA6nZBKpZDL5ZBIJFAsFjGbzRCNRjGfzxWhWq2q+Hg8vgpIZjAYwO/3IxaLQUDlchmapqFUKoHbQTweR6VSscny8m41I6vH4yEmqHW1WlGn06F8Pk/9fp+8Xi9dLhfiCh8p6hwoRf6IdDqNbDaLZDKJUCik4vP5jEwmA7fbjUKh8LS7BPYM6vU6wuEwttstut0ufD4frGE1m03ouo7RaPS9gEx4uVwqAP9GjMdj3G43FUv/k8kE9/v9ReBfDlL7eSqOorbM4G+XSfZjkV9f5y90FX4fdTAmaAAAAABJRU5ErkJggg==',
        'base64',
      ),
    )
  }
  // Keep the macOS template's native 1x and 2x representations.
  tray = new Tray(icon)
  if (process.platform === 'darwin' && icon.isEmpty()) tray.setTitle('XW')
  tray.setToolTip(displayTitle)
  tray.on('click', showWindow)
  tray.on('double-click', showWindow)
  buildTrayMenu()
}

function changeServices(operation, stop = false) {
  if (shuttingDown) return Promise.reject(new Error('桌面应用正在退出。'))
  const result = stop ? services.stop(operation) : services.run(operation)
  return result.finally(() => { if (!shuttingDown) buildTrayMenu() })
}

function restartServices() {
  return changeServices(signal => {
    if (!serverProc) throw new Error('请先在服务设置中启动服务')
    return replaceServices(signal)
  })
}

async function replaceServices(signal, network) {
  const previous = state.url && state.url + '/'
  const wasConsole = previous && mainWindow?.webContents.getURL() === previous
  appLog('restarting embedded services')
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send?.('desktop:restarting')
  await stopServices()
  signal.throwIfAborted()
  const { url, hostReady, startupSignal } = await startServices(signal, network)
  // An explicit restart also waits for the Host startup attempt.
  await waitForHost(hostReady, startupSignal)
  startupSignal.throwIfAborted()
  if (mainWindow && !mainWindow.isDestroyed() && wasConsole && mainWindow.webContents.getURL() === previous) {
    if (settingsView) reloadWorkspaceOnReturn = true
    else await loadWorkspacePage(url, { reload: true })
    startupSignal.throwIfAborted()
  }
  return url
}

async function shutdownAndExit(exitCode = 0) {
  if (shuttingDown) return
  shuttingDown = true
  updateSchedule?.stop()
  updater.stop()
  appLog('shutting down')
  // Both an update and a normal quit stop the children. Keep the last
  // committed choice even if a restart was interrupted or a port was busy.
  checkpointResume()
  writeStatus({ phase: 'stopping' })
  try {
    tray?.destroy()
  } catch {
    /* ignore */
  }
  tray = null
  disposeSettingsView()
  mainWindow = null
  await services.stop(stopServices).catch(error => appLog(`stopServices failed: ${error.message}`))
  await agentRuntimes.close()
  writeStatus({ phase: 'stopped', url: '' })
  await Promise.all(Object.values(logs).map(stream => stream.end()))
  app.exit(exitCode)
}

// ---------------------------------------------------------------------------
// IPC
// ---------------------------------------------------------------------------


const settingsUrl = require('node:url').pathToFileURL(path.join(ROOT, 'src', 'server-manager.html')).href
const homeUrl = require('node:url').pathToFileURL(path.join(WEB_DIST, 'index.html')).href
const directUrl = homeUrl + '?local'
ipcMain.on('desktop:is-console-origin', event => {
  event.returnValue = isReadyWorkspace(event) && event.senderFrame.url.split('#')[0] === state.url + '/'
})
let clientUrl = homeUrl
const clientPrefix = '/__dsh_console__/'

let clientRoutesInstalled = false
function installClientRoutes() {
  if (clientRoutesInstalled) return
  clientRoutesInstalled = true
  const electron = require('electron')
  for (const scheme of ['http', 'https']) {
    electron.protocol.handle(scheme, request => {
      const url = new URL(request.url)
      if (clientUrl !== homeUrl && url.origin === new URL(clientUrl).origin && url.pathname.startsWith(clientPrefix)) {
        const name = url.pathname.slice(clientPrefix.length)
        if (!/^(index\.html|favicon\.svg|assets\/[\w.-]+)$/.test(name)) return new Response(null, { status: 404 })
        return electron.net.fetch(require('node:url').pathToFileURL(path.join(WEB_DIST, name)).href)
      }
      return electron.net.fetch(request, { bypassCustomProtocolHandlers: true })
    })
  }
}
function requireEndpointEditor(event) {
  if (event.senderFrame?.url === settingsUrl) requireManager(event)
  else requireHome(event)
}
let switchingEndpoint
function cancelSettingsConnection() {
  if (!switchingEndpoint?.section) return
  switchingEndpoint.controller.abort()
  switchingEndpoint = undefined
}
function setManagerSection(section) {
  const next = normalizedSection(section)
  if (next !== managerSection) {
    cancelSettingsConnection()
    desktopOffer = undefined
  }
  managerSection = next
}
let workspaceHasDrafts = false
ipcMain.on('desktop:workspace-drafts', (event, pending) => {
  if (isWorkspaceFrame(event) && event.senderFrame.url !== settingsUrl) workspaceHasDrafts = pending === true
})
async function connectEndpoint(event, address, discardDrafts, checkSender) {
  checkSender(event)
  const target = sharingOrigin(address)
  if (!target) throw new Error('请使用 HTTPS 或可信内网 IP 的 HTTP 地址，地址中不能包含登录信息。')
  if (switchingEndpoint) throw new Error('正在连接服务器，请稍候')
  const section = isManagerFrame(event) ? managerSection : null
  const settingsLogin = section === 'add-computer' || section === 'use-computer'
  const frame = event.senderFrame
  const fromPage = frame.url
  const chooseComputer = section === 'use-computer' || fromPage === homeUrl + '#use-computer'
  const url = new URL(target)
  if (section === 'add-computer' && state.phase === 'ready' &&
      (target === state.url || serviceUrls().includes(target) ||
       (url.hostname === 'localhost' && url.origin === state.url.replace('127.0.0.1', 'localhost')))) {
    throw new Error('这是本机的登录地址。请使用另一台电脑上的登录地址。')
  }
  if (settingsView && section && !settingsLogin && managerConnection === target) {
    if (target !== state.url && !resumeState.endpoints.includes(target)) {
      saveResume({ endpoints: [target, ...resumeState.endpoints] })
    }
    return closeSettings()
  }
  const confirmDrafts = () => workspaceHasDrafts && !discardDrafts
  if (state.phase === 'ready' && target === state.url) {
    if (confirmDrafts() && (chooseComputer || reloadWorkspaceOnReturn || mainWindow.webContents.getURL() !== target + '/')) {
      return { needsDraftConfirmation: true }
    }
    if (chooseComputer) return loadWorkspacePage(target + '/#use-computer', {
      discardDrafts, reload: true, onProceed: () => saveResume({ destination: 'local' }),
    })
    return openConsole(discardDrafts)
  }
  const attempt = { section, controller: new AbortController() }
  const { signal } = attempt.controller
  const stale = () => signal.aborted || shuttingDown || event.sender.isDestroyed() || frame.detached ||
    frame !== event.sender.mainFrame || frame.url !== fromPage ||
    (section && (managerSection !== section || !isManagerFrame(event)))
  switchingEndpoint = attempt
  try {
    if (settingsLogin && url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
      if (confirmDrafts()) return { needsDraftConfirmation: true }
      const { response } = await dialog.showMessageBox(mainWindow, {
        type: 'warning', message: '确认这是可信的内网地址？',
        detail: `${target}\nHTTP 不加密登录信息。请确认已连接可信局域网或 Tailscale。`,
        buttons: ['取消', '确认并连接'], defaultId: 0, cancelId: 0,
      })
      if (response !== 1 || stale()) return false
    }
    const response = await fetch(new URL('/healthz', target), {
      signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]), redirect: 'error',
    }).catch(() => null)
    if (stale()) return false
    checkSender(event)
    if (!response) throw new Error('无法连接，请检查登录地址和网络。')
    if (!response.ok) throw new Error('服务健康检查失败，请确认地址和端口')
    if (confirmDrafts()) return { needsDraftConfirmation: true }
    // The first read in a newly opened settings view may precede loadURL resolving.
    saveResume({ endpoints: [target, ...resumeState.endpoints.filter(origin => origin !== target)] })
    // Only the local settings document or the bundled home page can start this flow.
    // Persist the origin alone. The fragment never grants access to this computer.
    const hint = settingsLogin ? '#settings-' + section : chooseComputer ? '#use-computer'
      : fromPage === homeUrl + '#add-computer' ? '#add-computer' : ''
    attempt.section = null
    await loadWorkspacePage(target + clientPrefix + 'index.html' + hint, { discardDrafts, reload: settingsLogin })
    saveResume({ destination: target })
  } finally {
    if (switchingEndpoint === attempt) switchingEndpoint = undefined
  }
}
ipcMain.handle('desktop:connect-remote', (event, address, discardDrafts) =>
  connectEndpoint(event, address, isManagerFrame(event) && discardDrafts === true, requireEndpointEditor))

function requireLoginWorkspace(event) {
  if (settingsView || !isClientWorkspace(event)) throw new Error('请在桌面工作区的登录窗口操作')
}
function trustedLoginPage(event) {
  const url = event.senderFrame.url.split('#')[0]
  return url === homeUrl || (isReadyWorkspace(event) && url === state.url + '/')
}
function loginServers(current) {
  const local = state.phase === 'ready' && state.url
  return [...new Set([current, local, ...resumeState.endpoints].filter(Boolean))]
}
ipcMain.handle('desktop:login-servers', event => {
  requireLoginWorkspace(event)
  if (!trustedLoginPage(event)) throw new Error('仅本机页面可以读取服务器列表')
  return loginServers()
})

async function connectLoginServer(event, address, fromMenu) {
  requireLoginWorkspace(event)
  const origin = serverOrigin(address)
  if (!origin) throw new Error('请输入 HTTP 或 HTTPS 服务地址和端口')
  // A remote page can request a switch, but only a native user action may
  // authorize the main process to contact another server on its behalf.
  if (!fromMenu && !trustedLoginPage(event)) {
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: 'question', message: '连接到这个服务器？', detail: origin,
      buttons: ['取消', '连接'], defaultId: 0, cancelId: 0,
    })
    if (response !== 1) return false
  }
  const result = await connectEndpoint(event, origin, false, requireLoginWorkspace)
  if (result?.needsDraftConfirmation) {
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: 'question', message: '切换服务器并放弃未发送的草稿？', detail: origin,
      buttons: ['保留草稿', '放弃草稿'], defaultId: 1, cancelId: 0,
    })
    if (response !== 1) return false
    await connectEndpoint(event, origin, true, requireLoginWorkspace)
  }
  return true
}
ipcMain.handle('desktop:connect-login-server', (event, address) => connectLoginServer(event, address, false))
ipcMain.handle('desktop:pick-login-server', async (event, left, bottom) => {
  requireLoginWorkspace(event)
  if (trustedLoginPage(event) || !Number.isFinite(left) || !Number.isFinite(bottom)) return 'cancel'
  const current = new URL(event.senderFrame.url).origin
  const [width, height] = mainWindow.getContentSize()
  const zoom = mainWindow.webContents.getZoomFactor()
  // The menu and the selected destination stay in the main process. The
  // calling remote origin never receives another server's address or account.
  const origin = await new Promise(resolve => {
    let selected
    const menu = Menu.buildFromTemplate(loginServers(current).map(origin => ({
      label: origin, type: 'radio', checked: origin === current, click: () => { selected = origin },
    })))
    menu.popup({
      window: mainWindow,
      x: Math.max(0, Math.min(width - 1, Math.round(left * zoom))),
      y: Math.max(0, Math.min(height - 1, Math.round(bottom * zoom))),
      callback: () => setImmediate(() => resolve(selected)),
    })
  })
  if (!origin) return 'cancel'
  if (origin === current) return 'current'
  if (!loginServers().includes(origin)) return 'cancel'
  try {
    return await connectLoginServer(event, origin, true) ? 'switched' : 'cancel'
  } catch {
    throw new Error('无法切换到所选服务器，请检查连接后重试。')
  }
})
function localAddresses() {
  return [...new Set(Object.values(os.networkInterfaces()).flat().filter(item => item && item.family === 'IPv4' && !item.internal).map(item => item.address))]
}
function serviceUrls(addresses = localAddresses()) {
  return networkServiceUrls(state, addresses)
}
// The first window and later settings views share this desktop appearance.
const resumeStore = workspaceResume(state.userData, appLog)
let resumeState = restoreWorkspace()
let pendingStopSave = false
function saveResume(patch) {
  const next = { ...resumeState, ...patch }
  // A stop takes effect even when storage is temporarily unavailable. Later
  // preference changes and the exit checkpoint must carry that same choice.
  if (patch.running === false) {
    resumeState = next
    pendingStopSave = true
  }
  resumeStore.save(next, pendingStopSave && !next.running)
  resumeState = next
  pendingStopSave = false
}
function checkpointResume() {
  if (!pendingStopSave && !resumeState.running && !serverOrigin(resumeState.destination)) return
  try { saveResume({}) }
  catch (error) { appLog('Could not save the current workspace: ' + error.message) }
}
function workspaceUrl() {
  if (resumeState.destination === 'direct') return directUrl
  if (resumeState.destination === 'local' && state.phase === 'ready') return state.url
  const target = serverOrigin(resumeState.destination)
  return target ? target + clientPrefix + 'index.html' : homeUrl
}
function prepareWorkspace(url) {
  url = url.split('#')[0]
  if (url === homeUrl || url === directUrl) clientUrl = url
  else if (url.endsWith(clientPrefix + 'index.html')) {
    clientUrl = url
    installClientRoutes()
  }
}
const readSavedNetwork = networkConfigReader(path.join(state.userData, 'network.json'), instanceKind)
let pendingNetwork
function readNetworkConfig() {
  return pendingNetwork ?? readSavedNetwork()
}
let managerSection = 'overview'
let desktopOffer
let managerConnection = ''
let managerOpenedFromLocal = false
let managerWorkspaceOrigin = ''
let workspaceLayout = null
let settingsView = null
let settingsAttached = false
let reloadWorkspaceOnReturn = false

function isLiveMainFrame(event) {
  const frame = event.senderFrame
  if (!event.sender || event.sender.isDestroyed() || !frame || frame.detached || frame !== event.sender.mainFrame) return false
  // For local files the exact application path is checked by the caller.
  // An HTTP renderer must also have the security origin of its loaded URL.
  const page = URL.parse(frame.url)
  return Boolean(page && (page.protocol === 'file:' ||
    (['http:', 'https:'].includes(page.protocol) && frame.origin === page.origin)))
}
function isWorkspaceFrame(event) {
  return Boolean(mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents && isLiveMainFrame(event))
}
function isDirectWorkspace(event) {
  return !shuttingDown && clientUrl === directUrl && isWorkspaceFrame(event) &&
    event.senderFrame.url.split('#')[0] === directUrl
}
function directHost() {
  if (liveHostOwner(hostOwner()) && state.hostMode === 'real' && state.hostHealth?.localIpc === true &&
      state.hostStatus === 'ready' && hostProc?.exitCode === null) return hostProc
}
const localPeer = desktopPeer({ allowed: isDirectWorkspace, current: directHost })

function releaseLocalOwner() {
  const previous = localOnlyOwner
  localOnlyOwner = undefined
  previous?.emit('exit')
}
function localHostSummary() {
  const direct = clientUrl === directUrl && mainWindow?.webContents.getURL().split('#')[0] === directUrl
  const status = state.hostStatus === 'ready' && (!hostProc || state.hostMode !== 'real') ? 'missing' :
    state.hostStatus === 'starting' && !hostOwner() ? 'stopped' : state.hostStatus
  return { direct, current: direct && localPeer.connected(), status,
    backends: status === 'ready' ? (state.hostBackends ?? []).filter(agent => agent.installed === true)
      .map(agent => agent.backend).filter(Boolean) : [] }
}

// Called by the bundled local page only, after navigation (including draft
// confirmation). Never register a device, open a listener or resume sharing.
ipcMain.handle('desktop:local-describe', async event => {
  function check() {
    if (!isDirectWorkspace(event)) throw new Error('请重新打开本机工作区。')
  }
  check()
  if (!directHost()) {
    await changeServices(async signal => {
      check()
      if (directHost()) return
      if (hostProc && state.hostStatus !== 'starting') {
        throw new Error('本机会话服务未提供本机连接，请检查版本并在「应用与维护」中重试。')
      }
      if (!hostOwner() || (!hostProc && publication && state.hostStatus === 'error')) localOnlyOwner = new EventEmitter()
      // Never restart a LAN-facing Host implicitly just because a local
      // client asked for the catalog. A stopped LAN service stays stopped.
      if (!hostProc && serverProc && hostOwner() === serverProc && state.bindAddress !== '127.0.0.1') {
        localOnlyOwner = new EventEmitter()
      }
      const owner = hostOwner()
      await waitForHost(startEmbeddedHost(), signal)
      check()
      if (owner === publication && !hostProc && !directHost()) {
        // The vault or the remote account can fail independently of the
        // installed Agents. Do not retry enrollment or borrow its grants.
        localOnlyOwner = new EventEmitter()
        await waitForHost(startEmbeddedHost(), signal)
      }
      check()
    })
  }
  check()
  if (!directHost()) {
    if (state.hostStatus === 'disabled') throw new Error('本机会话服务已停用。请检查桌面启动设置。')
    throw new Error('本机会话服务启动失败，请在「应用与维护」中检查安装和日志后重试。')
  }
  return { name: os.hostname(), platform: process.platform, online: true,
    harnessVersion: state.hostHealth.harnessVersion, clientVersion: state.hostHealth.clientVersion }
})
ipcMain.handle('desktop:local-open', event => localPeer.open(event))
ipcMain.handle('desktop:local-send', (event, id, data) => localPeer.send(event, id, data))
ipcMain.on('desktop:local-close', (event, id) => localPeer.release(event, id))

function isClientWorkspace(event) {
  if (!isWorkspaceFrame(event)) return false
  const url = event.senderFrame.url.split('#')[0]
  return url === homeUrl || url === clientUrl || (state.url && url === state.url + '/')
}
function isReadyWorkspace(event) {
  return Boolean(serverProc && serverProc.exitCode === null && state.phase === 'ready' &&
    isWorkspaceFrame(event))
}
function isManagerFrame(event) {
  return Boolean(isLiveMainFrame(event) && event.senderFrame.url === settingsUrl &&
    (isWorkspaceFrame(event) || event.sender === settingsView?.webContents))
}
function isLocalShell(event) {
  return isManagerFrame(event) || isDirectWorkspace(event) || (isWorkspaceFrame(event) && trustedLoginPage(event))
}
function requireLocalShell(event) {
  if (!isLocalShell(event)) throw new Error('仅本机页面可执行此操作')
}
function normalizedSection(section) {
  if (typeof section === 'string' && /^hosts\/[a-f0-9]{64}$/.test(section)) return section
  return ['setup', 'join', 'invite', 'hosts-setup', 'invite-setup', 'hosts-join', 'add-computer', 'use-computer',
    'network', 'endpoints', 'hosts', 'clients', 'pairing', 'tools', 'about'].includes(section) ? section : 'overview'
}
function sendSettingsVisibility() {
  if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
    mainWindow.webContents.send('desktop:settings-visibility', settingsAttached ? managerSection : null)
  }
}
function sizeSettingsView() {
  if (!settingsView || !workspaceLayout || !mainWindow || mainWindow.isDestroyed()) return
  const [width, height] = mainWindow.getContentSize()
  const zoom = mainWindow.webContents.getZoomFactor()
  const x = Math.min(width, Math.round(workspaceLayout.left * zoom))
  const y = Math.min(height, Math.round(workspaceLayout.top * zoom))
  settingsView.setBounds({ x, y, width: width - x, height: height - y })
  if (settingsView.webContents.getZoomFactor() !== zoom) settingsView.webContents.setZoomFactor(zoom)
  if (settingsAttached) {
    settingsView.webContents.send('desktop:settings-sidebar', workspaceLayout.sidebarWidth, workspaceLayout.sidebarHasTitle)
  }
}
function disposeSettingsView() {
  desktopOffer = undefined
  cancelSettingsConnection()
  if (!settingsView) return
  const view = settingsView
  settingsView = null
  reloadWorkspaceOnReturn = false
  if (settingsAttached && mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.contentView.removeChildView(view)
  }
  settingsAttached = false
  if (!view.webContents.isDestroyed()) view.webContents.close()
  // Only a returning workspace should request fresh home status.
  if (!shuttingDown) sendSettingsVisibility()
}
function confirmDraftLoss(action) {
  if (!workspaceHasDrafts) return true
  // Decide synchronously so a second menu click can't reuse consent from the
  // previous document. A normal close-to-tray does not unload the workspace.
  return dialog.showMessageBoxSync(mainWindow, {
    type: 'warning', defaultId: 1, cancelId: 0,
    message: action + '并放弃未发送的草稿？',
    detail: '当前工作区未发送的文字和附件将丢失。',
    buttons: ['保留草稿', '放弃草稿'],
  }) === 1
}
const computerSelection = workspaceSelection()
function loadWorkspacePage(url, { reload = false, discardDrafts = false, onProceed, computer } = {}) {
  if (!mainWindow && sleepingLogin) {
    computerSelection.set(computer)
    onProceed?.()
    mainWindow = createWindow(url)
    return
  }
  const navigate = reload || mainWindow.webContents.getURL() !== new URL(url).href
  if (navigate && discardDrafts !== true && !confirmDraftLoss(reload ? '重新加载工作区' : '离开当前工作区')) return false
  if (navigate) computerSelection.set(computer)
  onProceed?.()
  disposeSettingsView()
  if (!navigate) return mainWindow.webContents.focus()
  prepareWorkspace(url)
  return mainWindow.loadURL(url)
}
function closeSettings() {
  if (reloadWorkspaceOnReturn) {
    const result = loadWorkspacePage(workspaceUrl(), { reload: true })
    if (result !== false) return result
    // On cancellation let the user return to the old document to save the draft.
  }
  disposeSettingsView()
  mainWindow?.webContents.focus()
}
function showSettingsView() {
  if (settingsView) {
    if (settingsAttached) settingsView.webContents.send('desktop:settings-section', managerSection)
    sendSettingsVisibility()
    return
  }
  const view = new WebContentsView({ webPreferences: {
    ...rendererPreferences,
    ...(offscreenProbe && { backgroundThrottling: false, offscreen: { deviceScaleFactor: 2 } }),
    additionalArguments: [...rendererPreferences.additionalArguments, '--dsh-settings-section=' + managerSection,
      '--dsh-settings-layout'],
  } })
  view.setBackgroundColor(windowBackground(desktopTheme))
  settingsView = view
  // Keep the workspace usable until the local settings page actually covers it.
  // Announcing the switch during load leaves an empty sidebar on a stalled load.
  sizeSettingsView()
  const contents = view.webContents
  contents.on('will-frame-navigate', event => event.preventDefault())
  contents.on('will-redirect', event => event.preventDefault())
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('render-process-gone', () => {
    if (settingsView === view) loadWorkspacePage(settingsUrl)
  })
  contents.loadURL(settingsUrl).then(() => {
    if (settingsView !== view) return
    mainWindow.contentView.addChildView(view)
    settingsAttached = true
    sizeSettingsView()
    sendSettingsVisibility()
    contents.send('desktop:workspace-theme', desktopTheme)
    contents.send('desktop:settings-section', managerSection)
    contents.focus()
  }).catch(error => {
    if (settingsView !== view) return
    appLog('Could not display embedded settings: ' + error.message)
    loadWorkspacePage(settingsUrl)
  })
}
function openServerManager(section = 'hosts') {
  setManagerSection(section)
  const current = mainWindow?.webContents.getURL() ?? sleepingLogin?.url
  if (!settingsView && current !== settingsUrl) {
    managerConnection = current && /^https?:/.test(current) ? new URL(current).origin : ''
    managerWorkspaceOrigin = managerConnection
    managerOpenedFromLocal = Boolean(state.url && current === state.url + '/')
  }

  if (mainWindow?.webContents.getURL() === homeUrl) clientUrl = homeUrl
  if (workspaceHasDrafts && !workspaceLayout) workspaceLayout = { left: 0, top: 0, sidebarWidth: 0 }
  if (!mainWindow || mainWindow.isDestroyed()) mainWindow = createWindow(settingsUrl)
  else if (workspaceLayout && current !== settingsUrl) showSettingsView()
  else if (current !== settingsUrl) loadWorkspacePage(settingsUrl)
  else mainWindow.webContents.send('desktop:settings-section', managerSection)
  showWindow()
}
function openConsole(discardDrafts = false) {
  if (state.phase !== 'ready') return
  if (!sleepingLogin) showWindow()
  return loadWorkspacePage(state.url, {
    reload: reloadWorkspaceOnReturn, discardDrafts,
    onProceed: () => saveResume({ destination: 'local' }),
  })
}
function requireManager(event) {
  if (!isManagerFrame(event)) throw new Error('仅本机设置可执行此操作')
}
ipcMain.on('desktop:workspace-layout', (event, layout) => {
  if (!isWorkspaceFrame(event) || event.senderFrame.url === settingsUrl) return
  if (layout === null) {
    // A service restart can briefly unmount the workspace shell. Replacing
    // the settings document here discards the editor and its pending IPC.
    if (settingsView && (workspaceHasDrafts || services.busy || reloadWorkspaceOnReturn)) return
    workspaceLayout = null
    if (settingsView) loadWorkspacePage(settingsUrl)
  } else if (Number.isFinite(layout?.left) && layout.left >= 0 && Number.isFinite(layout.top) && layout.top >= 0) {
    const sidebarWidth = Number.isFinite(layout.sidebarWidth) && layout.sidebarWidth > 0 ? layout.sidebarWidth : 0
    workspaceLayout = { left: layout.left, top: layout.top, sidebarWidth, sidebarHasTitle: layout.sidebarHasTitle === true }
    sizeSettingsView()
  }
})
ipcMain.on('desktop:initial-settings-layout', event => {
  event.returnValue = isManagerFrame(event) && event.sender === settingsView?.webContents
    ? workspaceLayout : null
})
function currentSettingsSection(event) {
  return isManagerFrame(event) || (isWorkspaceFrame(event) && settingsAttached) ? managerSection : null
}
ipcMain.handle('desktop:current-settings', currentSettingsSection)
// Keep older preloads usable if a running development window reloads during an update.
ipcMain.on('desktop:current-settings', event => { event.returnValue = currentSettingsSection(event) })
ipcMain.on('desktop:settings-embedded', event => {
  event.returnValue = isManagerFrame(event) && event.sender === settingsView?.webContents
})
ipcMain.on('desktop:settings-section-changed', (event, section) => {
  if (!isManagerFrame(event)) return
  setManagerSection(section)
  if (settingsView) sendSettingsVisibility()
})
ipcMain.handle('desktop:close-settings', event => {
  if (settingsView && (isWorkspaceFrame(event) || isManagerFrame(event))) return closeSettings()
})
ipcMain.handle('desktop:open-server-manager', (event, section) => {
  if (!isWorkspaceFrame(event) && !isManagerFrame(event)) return false
  openServerManager(section)
  return true
})
ipcMain.handle('desktop:connection-settings', event => {
  requireManager(event)
  openServerManager('endpoints')
})
ipcMain.handle('desktop:list-endpoints', event => {
  requireManager(event)
  return { current: managerConnection, local: state.phase === 'ready' ? state.url : '', saved: resumeState.endpoints }
})
ipcMain.handle('desktop:forget-endpoint', (event, origin) => {
  requireManager(event)
  if (resumeState.endpoints.includes(origin)) saveResume({ endpoints: resumeState.endpoints.filter(item => item !== origin) })
})

function workspaceHostDirectory() {
  const { port1, port2 } = new MessageChannelMain()
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error('工作区没有返回主机列表，请重新打开工作区后重试。')), 15000)
    function finish(error, value) {
      clearTimeout(timer)
      port1.close()
      if (error) reject(error)
      else resolve(value)
    }
    port1.once('message', ({ data }) => finish(data?.error ? new Error(data.error) : null, data?.directory))
    port1.start()
    mainWindow.webContents.postMessage('desktop:read-workspace-hosts', null, [port2])
  })
}

// Reuse the same account-scoped route for history, workspace shortcuts and settings.
function hostSection(endpoint, account, deviceId) {
  return 'hosts/' + crypto.createHash('sha256').update(JSON.stringify([endpoint, account, deviceId])).digest('hex')
}

function localHostSection() {
  const endpoint = publication?.endpoint ?? state.url
  const account = publication?.account ?? credentials?.account
  const deviceId = publication?.deviceId ?? state.hostDeviceId
  if (endpoint && account && deviceId && deviceId === state.hostDeviceId) return hostSection(endpoint, account, deviceId)
}

async function managedHosts(event) {
  requireManager(event)
  const endpoint = managerConnection
  if (!endpoint) return { endpoint: '', hosts: [], requiresPassword: false }
  const local = managerOpenedFromLocal
  const owner = serverProc
  if (local && (endpoint !== state.url || state.phase !== 'ready')) throw new Error('本机服务器未就绪，请启动服务后刷新。')
  const sender = event.sender
  const frame = event.senderFrame
  const attached = settingsView && mainWindow.webContents.getURL().split('#')[0]
  let directory
  // While a reload is deferred, even a matching URL can still belong to the
  // previous login. Read the newly started local Relay directly.
  if (attached && !(local && reloadWorkspaceOnReturn) && (attached === clientUrl || attached === state.url + '/')) {
    directory = await workspaceHostDirectory()
  } else if (local && readRelayClients) {
    const devices = await readRelayClients()
    directory = { endpoint, account: credentials.account, hosts: devices.filter(d => d.role === 'host') }
  }
  // A settings view can close during the directory request. Never read a
  // disposed IPC frame or return that directory to its replacement.
  if (sender.isDestroyed() || frame.detached || (attached && settingsView?.webContents !== sender)) {
    return { endpoint: '', hosts: [], requiresPassword: false }
  }
  requireManager(event)
  if (endpoint !== managerConnection || (local && owner !== serverProc)) throw new Error('服务器已切换，请刷新主机列表。')
  if (!directory?.account) return { endpoint, hosts: [], requiresPassword: !local }
  if (directory.endpoint !== endpoint || !Array.isArray(directory.hosts)) throw new Error('工作区服务器已变化，请重新打开主机列表。')
  const thisHostId = publication
    ? publication.endpoint === endpoint && publication.account === directory.account ? publication.deviceId : undefined
    : local && credentials.account === directory.account ? state.hostDeviceId : undefined
  return { endpoint, account: directory.account, activeHostId: directory.activeHostId, thisHostId,
    hosts: directory.hosts.map(host => ({
      ...publicHost(host),
      section: hostSection(endpoint, directory.account, host.deviceId),
    })), requiresPassword: !local }
}
ipcMain.handle('desktop:managed-hosts', managedHosts)

// The trusted settings view can point the existing client at the selected
// computer. Re-read the directory to exclude a login change or stale row.
ipcMain.handle('desktop:open-managed-computer', async (event, section, action) => {
  requireManager(event)
  const view = settingsView
  const source = managerSection
  const assertView = () => {
    requireManager(event)
    if (!view || view !== settingsView || !settingsAttached || reloadWorkspaceOnReturn ||
        source !== managerSection || switchingEndpoint || shuttingDown) throw new Error('工作区已变化，请重新打开电脑设置。')
  }
  assertView()
  const directory = await managedHosts(event)
  assertView()
  const host = directory.hosts.find(item => item.section === section)
  if (!host || !section || !directory.account || !['connect', 'settings'].includes(action) ||
      (section !== source && !(action === 'connect' && host.deviceId === directory.thisHostId &&
        ['hosts', 'join', 'hosts-join'].includes(source)))) throw new Error('请重新选择这台电脑。')
  if (action === 'connect' && !host.online) throw new Error('这台电脑还未上线，请稍后重试。')
  closeSettings()
  mainWindow.webContents.send('desktop:open-workspace-computer', {
    endpoint: directory.endpoint, account: directory.account, deviceId: host.deviceId, action,
  })
})

function desktopAccess(event, busy = services.busy) {
  // The overview manages this computer even when viewing another service.
  // Details must belong to this Host on the service and account being viewed.
  if (managerSection !== 'hosts' && (managerSection !== localHostSection() ||
      (publication ? managerConnection !== publication.endpoint : !managerOpenedFromLocal || managerConnection !== state.url))) return null
  const consent = currentDesktopConsent()
  if (!consent) return null
  const mode = liveDesktopMode(consent.scope)
  // Reuse the opaque token across settings polls, never across targets or launches.
  const target = { frame: event.senderFrame, section: managerSection, connection: managerConnection,
    owner: hostOwner(), host: hostProc, scope: consent.scope, grant: consent.mode, mode,
    automatic: consent.automatic, localOnly: consent.localOnly }
  if (!desktopOffer || Object.keys(target).some(key => target[key] !== desktopOffer[key])) {
    desktopOffer = { ...target, token: crypto.randomUUID() }
  }
  const grant = currentDesktopGrant(consent)
  const automatic = grant?.automatic === true
  const stopping = Boolean(mode && !consent.mode && !automatic)
  const ready = (state.hostStatus === 'ready' && hostProc) || state.hostStatus === 'error'
  const catalog = state.hostStatus === 'ready' && grant?.catalog
  return { section: managerSection, token: desktopOffer.token, enabled: Boolean(consent.mode || mode), mode, stopping,
    localOnly: consent.localOnly,
    ...(automatic && { automatic: true }),
    ...((consent.mode === 'read' || automatic) && mode === 'read' && { canRequestText: true }),
    ...(catalog && { catalog }), busy: stopping || busy || dshMaintenance.snapshot().changing || !ready }
}

ipcMain.handle('desktop:set-claude-desktop', async (event, action, token) => {
  requireManager(event)
  if (services.busy) throw new Error('服务正在切换，请稍后重试。')
  const requestText = action === 'text'
  const enabled = requestText || action === true
  const { sender, senderFrame } = event
  const stale = new Error('本机会话服务或授权已变化，请刷新后重试。')
  return changeServices(async signal => {
    function check() {
      signal.throwIfAborted()
      if (sender.isDestroyed() || senderFrame.detached || senderFrame !== event.senderFrame || switchingEndpoint ||
          (settingsView && (!settingsAttached || settingsView.webContents !== sender))) throw stale
      requireManager(event)
      const access = desktopAccess(event, false)
      if (!access || access.token !== token || access.busy) throw stale
      if (requestText ? !access.canRequestText : typeof action !== 'boolean' || enabled === access.enabled) throw stale
    }
    async function verifyDetail() {
      const directory = await managedHosts(event)
      if (!directory.thisHostId || !directory.hosts.some(host =>
        host.deviceId === directory.thisHostId && host.section === managerSection)) throw stale
    }
    check()
    // An explicit text upgrade never requests the adapter, even if installed.
    const desktop = enabled ? await probeDesktop(claudeDesktopIntegration, requestText ? '' : resolveClaudeAdapter()) : null
    check()
    if (managerSection !== 'hosts') {
      await verifyDetail()
      check()
    }
    if (requestText && desktop?.mode !== 'text') {
      throw new Error('未检测到支持文字续聊的 Claude Code CLI。请在本机更新 CLI 并确认已登录。当前仍可查看会话。')
    }
    if (enabled && !desktop) throw new Error('未检测到可用的 Claude 桌面端 Code 项目。')
    const service = localOnlyOwner ? '仅限这台电脑' : publication?.endpoint ?? `本机服务 ${state.url}`
    const account = localOnlyOwner ? '本机' : publication?.account ?? credentials.account
    const { response } = await dialog.showMessageBox(mainWindow,
      desktopConfirmation(service, account, desktop?.mode, enabled, requestText, currentDesktopConsent().localOnly))
    if (response !== 1) return false
    check()
    if (managerSection !== 'hosts') {
      await verifyDetail()
      check()
    }
    const consent = currentDesktopConsent()
    try { consent.save(desktop?.mode ?? '') }
    catch { throw new Error('无法保存 Claude 桌面端权限，请检查本机存储。') }
    const result = await waitForHost(startEmbeddedHost(), signal)
    const live = liveDesktopMode(consent.scope)
    if (!enabled && live) throw new Error('Claude 桌面端仍在共享，完全退出并重启 XW Code 后停用。')
    if (result?.mode !== 'real' || result.error) throw new Error('权限已保存，本机会话服务未能重新连接。')
    if (requestText && live === 'read') throw new Error('已授权文字续聊，但 CLI 暂不可用。当前仅可查看，请检查本机 CLI 后重启会话服务。')
    if (enabled && live !== desktop.mode && live !== 'read') throw new Error('Claude 桌面端暂不可用，请检查本机安装和授权。')
    return true
  })
})

ipcMain.handle('desktop:published-host-issue', (event, account, deviceId) => {
  if (publication?.enabled && publication.account === account && publication.deviceId === deviceId &&
      isClientWorkspace(event) && event.senderFrame.url.split('#')[0] === publication.endpoint + clientPrefix + 'index.html') {
    return publication.issue
  }
})

ipcMain.handle('desktop:host-sharing', event => {
  requireManager(event)
  return {
    computer: os.hostname(), error: sharingError, local: managerOpenedFromLocal,
    route: thisComputerRoute(), privateWorkspace: privateWorkspace(readNetworkConfig()), localHost: localHostSummary(),
    attached: Boolean(settingsView && settingsAttached && !reloadWorkspaceOnReturn),
    claudeDesktop: desktopAccess(event),
    localOnline: !publication && state.hostOnline,
    localOnly: state.phase === 'ready' && state.bindAddress === '127.0.0.1',
    localAddresses: managerOpenedFromLocal ? serviceUrls().filter(url => sharingOrigin(url) && new URL(url).hostname !== '127.0.0.1') : [],
    canJoin: Boolean(!managerOpenedFromLocal && settingsView && sharingOrigin(managerConnection)),
    target: publication && { endpoint: publication.endpoint, account: publication.account, enabled: publication.enabled,
      issue: publication.enabled ? publication.issue : undefined,
      online: !localOnlyOwner && publication.enabled && state.hostOnline,
      status: !publication.enabled ? 'stopped' : localOnlyOwner || publication.issue === refreshLocked ? 'error' : state.hostStatus,
      id: publication.id },
  }
})

async function retirePublication() {
  if (publication) {
    publication.enabled = false
    publication.emit('exit')
    // Never leave access live because a full disk blocked persistence.
    try { sharing.pause() } catch {
      sharingError = '本次已停止共享，但无法保存状态。重新打开应用前请在服务器移除此设备。'
    }
  }
  releaseLocalOwner()
  await stopHost()
  await stopSharedCodex()
  writeStatus({ hostStatus: 'stopped', hostOnline: false, hostPid: 0, hostDeviceId: '', hostHealth: null,
    hostHealthPort: 0, hostBackends: [] })
}

ipcMain.handle('desktop:change-host-sharing', (event, action, target) => {
  requireManager(event)
  if (sharingError || services.busy || !['join', 'stop', 'revoke'].includes(action)) throw new Error(sharingError || '请稍后重试。')
  return changeServices(async signal => {
    const previous = publication
    const joining = action === 'join'
    const endpoint = joining ? sharingOrigin(target?.endpoint) : previous?.endpoint
    const account = joining ? target?.account : previous?.account
    const contents = mainWindow?.webContents
    const frame = contents?.mainFrame
    function check() {
      signal.throwIfAborted()
      requireManager(event)
      if (shuttingDown || publication !== previous || !endpoint || !account || target?.id !== previous?.id ||
          (joining && (managerOpenedFromLocal || !settingsAttached || managerConnection !== endpoint ||
            mainWindow?.webContents !== contents || frame !== contents.mainFrame ||
            contents.getURL().split('#')[0] !== endpoint + clientPrefix + 'index.html'))) {
        throw new Error('当前账号或共享状态已变化，请刷新后重试。')
      }
    }
    check()
    const same = previous?.endpoint === endpoint && previous.account === account
    if (joining && previous && !same) throw new Error('请先解除原服务的本机配对，再加入新账号。')
    let agents = ''
    let generation
    if (joining) {
      if (!fs.existsSync(HOST_REAL_ENTRY) || process.env.DSH_DESKTOP_DISABLE_EMBEDDED_HOST === '1') throw new Error('此版本无法添加电脑，请安装完整版 XW Code。')
      const current = await managedHosts(event)
      if (current.account !== account || current.endpoint !== endpoint) throw new Error('请先登录要使用的账号。')
      check()
      generation = (await readWorkspaceGrant(MessageChannelMain, contents, endpoint, account)).generation
      agents = ['Codex（需本机已安装）', resolveClaudeAdapter() && resolveClaudeExecutable() && 'Claude Code',
        await detectDshRuntime() && 'DeepSeek Harness'].filter(Boolean).join('、')
    }
    check()
    const label = joining ? '允许远程访问' : action === 'stop' ? '停止共享' : '解除配对'
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: 'warning', defaultId: 0, cancelId: 0, buttons: ['取消', label],
      message: `${label} · ${os.hostname()}？`,
      detail: [endpoint, account, joining ? `此账号下的设备将可查看并操作本机工作区，通过已启用的 ${agents} 执行任务。重启应用后继续共享，退出客户端账号不会停止共享。` :
        action === 'stop' ? '保留配对和会话，停止向该账号提供本机工作区。' : '停止共享并撤销本机的设备授权，原生会话保留。',
        joining && endpoint.startsWith('http:') && '仅在可信局域网或已确认的 Tailscale 隧道内使用 HTTP。请核实地址后再允许。',
        hostProc && (joining || !localOnlyOwner) &&
          (joining ? '这台电脑将改为向上述账号共享。' : '其他设备将断开。本机工作区会重新连接，本地数据保留。') +
          '会话服务切换可能中断运行中的任务，请先保存草稿并等待任务结束。',
      ].filter(Boolean).join('\n'),
    })
    if (response !== 1) return false
    check()
    if (!joining) {
      // Revoking an already paused binding must not stop its independent
      // local Host. A shared process must drop all remote grants first.
      const restoreLocal = !localOnlyOwner && localHostSummary().direct
      if (!localOnlyOwner) await retirePublication()
      else if (previous.enabled) {
        previous.enabled = false
        try { sharing.pause() } catch { sharingError = '无法保存停止共享状态，请检查本机存储。' }
      }
      if (restoreLocal && !shuttingDown) {
        localOnlyOwner = new EventEmitter()
        void startEmbeddedHost()
      }
      if (action === 'revoke') {
        try { await authorizeHost(HOST_REAL_ENTRY, previous, 'revoke') }
        finally {
          sharing.clear()
          publication = null
        }
      }
      return true
    }
    const login = await readWorkspaceGrant(MessageChannelMain, contents, endpoint, account, generation)
    check()
    const next = same ? sharing.load() : sharing.create(endpoint, account)
    if (same && previous.enabled && hostProc) throw new Error('已在共享本机。')
    try {
      next.deviceId = await authorizeHost(HOST_REAL_ENTRY, next, 'authorize', login.accessToken)
      check()
      const latest = await readWorkspaceGrant(MessageChannelMain, contents, endpoint, account, generation, true)
      check()
      if (latest.deviceId !== login.deviceId) throw new Error('登录已改变，请重试。')
      await retirePublication()
      check()
      next.enabled = true
      sharing.save(next)
      publication = next
    } catch (error) {
      if (!same) {
        if (next.deviceId) await authorizeHost(HOST_REAL_ENTRY, next, 'revoke').catch(() => {
          error = new Error('授权已中止。服务器未确认撤销，请在电脑列表中移除本次添加的离线设备。')
        })
        sharing.discardEnrollment({ ...next, enabled: false })
      }
      throw error
    }
    await ensureSharedCodex(readNetworkConfig(), signal)
    signal.throwIfAborted()
    void startEmbeddedHost()
    return true
  })
})
ipcMain.handle('desktop:remove-managed-host', async (event, target) => {
  requireManager(event)
  if (!target || target.endpoint !== managerConnection || !managerConnection || typeof target.deviceId !== 'string') throw new Error('请重新选择要移除的主机。')
  const current = await managedHosts(event)
  if (!current.account || current.account !== target.account || current.endpoint !== target.endpoint) throw new Error('服务器账号已变化，请刷新主机列表。')
  const host = current.hosts.find(item => item.deviceId === target.deviceId)
  if (host?.online || current.activeHostId === target.deviceId) throw new Error('主机正在使用，请先停止其会话服务。')
  const owner = serverProc
  const assertCurrent = () => {
    requireManager(event)
    if (managerConnection !== current.endpoint || (!current.requiresPassword && (owner !== serverProc || !owner || credentials.account !== current.account))) {
      throw new Error('服务器已变化，请刷新主机列表。')
    }
  }
  assertCurrent()
  if (host) {
    const password = current.requiresPassword ? target.password : credentials.password
    if (typeof password !== 'string' || !password) throw new Error('请输入当前账号的登录密码。')
    const base = current.requiresPassword ? current.endpoint : 'http://127.0.0.1:' + state.serverPort
    await removeOfflineHost(base, current.account, password, target.deviceId, assertCurrent)
  }
  if (mainWindow && !mainWindow.isDestroyed() && settingsView && managerConnection === current.endpoint) {
    mainWindow.webContents.send('desktop:managed-host-removed', { endpoint: current.endpoint, account: current.account, deviceId: target.deviceId })
  }
})
async function reachable(address, route) {
  if (!address) return null
  try {
    return (await fetch(new URL(route, address), { redirect: 'error', signal: AbortSignal.timeout(1800) })).ok
  } catch { return false }
}
async function localServerState() {
  const child = serverProc
  if (state.phase.startsWith('starting')) return 'starting'
  if (state.phase === 'error') return 'error'
  if (!child || state.phase === 'stopping' || state.phase === 'stopped') return 'stopped'
  if (child.exitCode !== null || child.signalCode !== null) return 'error'
  const healthy = await reachable('http://127.0.0.1:' + state.serverPort, '/healthz')
  if (child !== serverProc) return serverProc ? 'starting' : 'stopped'
  return healthy && child.exitCode === null && child.signalCode === null ? 'online' : 'error'
}
function requireServiceWorkspace(event) {
  // An embedded settings view can stop the service behind its own workspace.
  // The original document remains on screen until the user leaves settings.
  const stoppedWorkspace = settingsView && managerOpenedFromLocal && isWorkspaceFrame(event) &&
    event.senderFrame.url.split('#')[0] === managerWorkspaceOrigin + '/'
  if (!stoppedWorkspace && !isClientWorkspace(event)) throw new Error('仅限桌面工作区')
}
ipcMain.handle('desktop:local-server-state', event => {
  requireServiceWorkspace(event)
  if (privateWorkspace(readNetworkConfig())) return 'stopped'
  return localServerState()
})
ipcMain.handle('desktop:local-service-info', async event => {
  requireServiceWorkspace(event)
  const owner = serverProc
  const [status, webOnline] = await Promise.all([
    localServerState(),
    reachable(webProc && state.phase === 'ready' && state.url, '/'),
  ])
  requireServiceWorkspace(event)
  if (owner !== serverProc || (status === 'online' && state.phase !== 'ready')) {
    return { status: await localServerState() }
  }
  if (status !== 'online') return { status }
  // A client workspace can run on a remote origin. Keep local network
  // addresses in trusted documents and account details in settings only.
  return {
    status, webOnline: Boolean(webOnline), hostOnline: state.hostOnline,
    ...(privateWorkspace(readNetworkConfig()) && { privateWorkspace: true }),
    urls: webOnline && trustedLoginPage(event) ? serviceUrls() : undefined,
  }
})
ipcMain.handle('desktop:service-health', async event => {
  requireManager(event)
  const [web, localServer, connection] = await Promise.all([
    reachable(webProc && state.url, '/'),
    localServerState(),
    reachable(managerConnection, '/healthz'),
  ])
  const server = localServer === 'online' ? true : localServer === 'error' ? false : null
  return { web, server, localServer, connection, target: managerConnection, section: managerSection }
})
ipcMain.handle('desktop:setup-guide', (event, addComputer) => {
  requireManager(event)
  return loadWorkspacePage(homeUrl + (addComputer === true ? '#add-computer' : '#setup'))
})
ipcMain.handle('desktop:return-home', event => {
  requireManager(event)
  if (settingsView) return closeSettings()
  return loadWorkspacePage(managerConnection || ['local', 'direct'].includes(resumeState.destination) ? workspaceUrl() : homeUrl)
})
ipcMain.handle('desktop:home-status', event => {
  requireHome(event)
  const network = readNetworkConfig()
  const address = network.enabled && network.address ? network.address : '127.0.0.1'
  return { phase: state.phase, url: state.url, hostOnline: state.hostOnline, defaultAddress: state.url || webOrigin(address, network.port),
    restorationError,
    configured: Boolean(credentials?.password), hasAddresses: resumeState.endpoints.length > 0,
    route: thisComputerRoute(), computer: os.hostname(), privateWorkspace: privateWorkspace(network),
    localHost: localHostSummary(),
    sharing: sharingError ? 'locked' : publication ? publication.enabled ? 'active' : 'paused' :
      state.phase === 'ready' && network.enabled ? 'lan' : 'none',
    restoring: !workspaceRestored && resumeState.running && resumeState.destination === 'local' && !shuttingDown }
})
function thisComputerRoute() {
  if (localOnlyOwner || (state.phase === 'ready' && !hostProc && state.bindAddress && state.bindAddress !== '127.0.0.1')) return 'direct'
  return computerRoute({ publication, sharingError, ready: state.phase === 'ready', network: readNetworkConfig() })
}
ipcMain.handle('desktop:take-workspace-computer', (event, account) => {
  if (!isClientWorkspace(event) || typeof account !== 'string') return
  const url = event.senderFrame.url.split('#')[0]
  const id = computerSelection.take(url, account)
  if (id === undefined) return
  if (!id) return null
  if (publication) {
    if (publication.enabled && publication.deviceId === id && publication.account === account &&
        url === publication.endpoint + clientPrefix + 'index.html') return id
  } else if (!sharingError && isReadyWorkspace(event) && url === state.url + '/' &&
      credentials.account === account && state.hostDeviceId === id) return id
  return null
})
// The local Web and Relay can stay running while the Host belongs to a
// paired account. After revocation, an explicit local open only needs to
// bring back the Host, keeping the workspace origin and credentials intact.
async function retryWorkspaceHost(signal) {
  const owner = hostOwner()
  if (!liveHostOwner(owner)) throw new Error('请先检查本机服务或共享状态。')
  if (owner !== localOnlyOwner || (publication?.enabled && !sharingError)) await ensureSharedCodex(readNetworkConfig(), signal)
  signal.throwIfAborted()
  if (!liveHostOwner(owner)) throw new Error('本机连接方式已变化，请重试。')
  if (owner === localOnlyOwner && publication?.enabled && !sharingError) releaseLocalOwner()
  return waitForHost(startEmbeddedHost(), signal)
}

ipcMain.handle('desktop:open-this-computer', async event => {
  const fromSettings = isManagerFrame(event)
  const check = () => {
    if (fromSettings) requireManager(event)
    else {
      requireHome(event)
      if (settingsView) throw new Error('请先返回主页。')
    }
    if (switchingEndpoint || shuttingDown) throw new Error('工作区正在切换，请稍后再试。')
  }
  check()
  const route = thisComputerRoute()
  if (route === 'direct') {
    if (fromSettings && settingsAttached && !reloadWorkspaceOnReturn &&
        clientUrl === directUrl && mainWindow.webContents.getURL().split('#')[0] === directUrl) {
      closeSettings()
      if (!localPeer.connected()) mainWindow.webContents.send('desktop:open-workspace-computer', {
        endpoint: 'xw-local://desktop', account: '本机', deviceId: 'local-desktop', action: 'connect',
      })
      return
    }
    return loadWorkspacePage(directUrl, { onProceed: () => saveResume({ destination: 'direct' }) })
  }
  if (services.busy) throw new Error('本机工作区正在启动，请稍候。')
  if (route === 'running' && (!hostProc || state.hostStatus === 'starting')) {
    // Never resume a LAN-facing Host implicitly after an account change.
    if (state.bindAddress !== '127.0.0.1' || readNetworkConfig().enabled) return openServerManager('tools')
    await changeServices(async signal => {
      check()
      if (thisComputerRoute() !== 'running') throw new Error('本机连接方式已变化，请重试。')
      if (!hostProc || state.hostStatus === 'starting') await retryWorkspaceHost(signal)
    })
  }
  if (route === 'private') {
    await changeServices(async signal => {
      const previous = readNetworkConfig()
      // Reserve a stable origin after first use. An explicit server port
      // belongs to the user's configuration and is never silently changed.
      const port = credentials.password ? previous.port : await getFreePort()
      check()
      if (thisComputerRoute() !== 'private') throw new Error('本机连接方式已变化，请重试。')
      await applyServerConfig(signal, { ...previous, enabled: false, address: '', port, privateWorkspace: true }, true)
    })
  }
  check()
  if (thisComputerRoute() !== 'running') throw new Error('本机工作区暂不可用，请检查设置。')
  const url = state.url + '/'
  return loadWorkspacePage(url, { reload: reloadWorkspaceOnReturn,
    computer: state.hostDeviceId && hostProc ? { url, account: credentials.account, deviceId: state.hostDeviceId } : undefined,
    onProceed: () => saveResume({ destination: 'local' }) })
})
ipcMain.handle('desktop:home-console', event => {
  requireHome(event)
  return openConsole()
})
function requireHome(event) {
  if (!isWorkspaceFrame(event) || event.senderFrame.url.split('#')[0] !== homeUrl) throw new Error('请从客户端首页操作')
}
ipcMain.on('desktop:settings-theme', event => {
  event.returnValue = isManagerFrame(event) ? desktopTheme : isWorkspaceFrame(event) ? resumeState.theme ?? null : null
})
ipcMain.on('desktop:window-theme', (event, theme, toolbarHeight) => {
  if (isWorkspaceFrame(event) && (theme === 'dark' || theme === 'light')) {
    if (theme !== desktopTheme) {
      desktopTheme = theme
      nativeTheme.themeSource = theme
      mainWindow.setBackgroundColor(windowBackground(theme))
      if (settingsView && !settingsView.webContents.isDestroyed()) {
        settingsView.setBackgroundColor(windowBackground(theme))
        settingsView.webContents.send('desktop:workspace-theme', theme)
      }
      try { saveResume({ theme }) } catch (error) { appLog('Could not save desktop appearance: ' + error.message) }
    }
    if (process.platform === 'win32') {
      const height = Number.isInteger(toolbarHeight) ? Math.max(20, Math.min(96, toolbarHeight)) : 32
      mainWindow.setTitleBarOverlay(windowsOverlay(theme, height))
    }
  }
})
ipcMain.handle('desktop:settings-menu', event => {
  if (isWorkspaceFrame(event)) openServerManager()
})
ipcMain.handle('desktop:server-info', event => {
  requireManager(event)
  const addresses = localAddresses()
  const network = readNetworkConfig()
  const codex = sharedCodexPreference(network)
  return { url: state.url, urls: serviceUrls(addresses), instanceKind, phase: state.phase, error: state.lastError, account: credentials.account, passwordSet: Boolean(credentials.password), hostOnline: state.hostOnline, hostEnabled: liveHostOwner(hostOwner()), addresses,
    network: { ...network, sharedCodex: codex.enabled }, sharedCodexAutomatic: codex.automatic, sharedCodexUnavailable, codexCopyFailed,
    sharedCodexPairing: publication ? (publication.enabled ? 'active' : 'paused') : undefined,
    setupAddresses: addresses.filter(address => sharingOrigin(`http://${address}`)),
    computer: os.hostname(), localHost: !publication && !sharingError, hostStatus: state.hostStatus,
    localHostStatus: localHostSummary().status,
    dsh: { ...dshMaintenance.snapshot(), copyFailed: dshCopyFailed, isolated: Boolean(hostProc?.isolatedDsh) },
    updatePending: hostUpdatePending(), sharedTerminal: sharedCodex?.running ? sharedCodex.command : undefined, externalCodex: Boolean(process.env.XW_CODE_CODEX_ENDPOINT) }
})
ipcMain.handle('desktop:client-connections', async event => {
  requireManager(event)
  const owner = serverProc
  const live = owner && owner.exitCode === null && owner.signalCode === null
  const result = await connectionHistory().snapshot(live ? readRelayClients : null)
  requireManager(event)
  if (serverProc !== owner) throw new Error('本机服务正在切换，请刷新')
  return result
})
ipcMain.handle('desktop:about', async event => {
  requireManager(event)
  const licensePath = IS_PACKAGED ? path.join(process.resourcesPath, 'licenses', 'LICENSE') : path.join(ROOT, 'LICENSE')
  return { version: app.getVersion(), license: await fs.promises.readFile(licensePath, 'utf8') }
})
const updateCache = path.join(state.userData, 'desktop-updates')
const canAutoUpdate = IS_PACKAGED && !isPreview && ['win32', 'darwin'].includes(process.platform)
const updateHint = canAutoUpdate ? '' : (isPreview || !IS_PACKAGED)
  ? '开发版和预览版仅支持检查更新。'
  : '当前平台不支持应用内更新。'
let lastUpdateMenu
let workspaceRestored = false
let restorationError = ''
let updateSchedule
function settingsUpdateState(next = updater.snapshot()) {
  return { ...next, hint: updateHint, autoDownload: canAutoUpdate && resumeState.autoDownload === true }
}
function updateIndicator({ phase, latestVersion, downloadedBytes, totalBytes }) {
  if (!canAutoUpdate || !latestVersion || !['available', 'downloading', 'ready', 'installing', 'error', 'manual'].includes(phase)) {
    return { phase: 'idle' }
  }
  const indicator = { phase, latestVersion }
  if (phase === 'downloading' && totalBytes > 0) indicator.percent = Math.min(100, Math.floor(downloadedBytes / totalBytes * 100))
  return indicator
}
const updater = createDesktopUpdater({
  currentVersion: app.getVersion(),
  cacheDir: updateCache,
  autoDownload: () => canAutoUpdate && resumeState.autoDownload === true,
  getTarget() {
    const unavailable = message => ({ kind: 'manual', message })
    if (!canAutoUpdate) return unavailable(updateHint)
    const options = { execPath: process.execPath, env: process.env, arch: process.arch, unavailable }
    return process.platform === 'darwin' ? getMacUpdateTarget(options) : getWindowsUpdateTarget(options)
  },
  checkRelease: (version, options) => checkForUpdates(version, (url, init) => requestRelease(net, url, init), options),
  request: (url, options) => net.fetch(url, options),
  applyUpdate: options => (process.platform === 'darwin' ? applyMacUpdate : applyWindowsUpdate)({ ...options, userData: state.userData }),
  onChange(next) {
    if (shuttingDown) return
    for (const contents of [settingsView?.webContents, mainWindow?.webContents]) {
      if (!contents || contents.isDestroyed()) continue
      if (contents.getURL() === settingsUrl) contents.send('desktop:update-state', settingsUpdateState(next))
      else if (isClientWorkspace({ sender: contents, senderFrame: contents.mainFrame })) {
        contents.send('desktop:update-indicator', updateIndicator(next))
      }
    }
    const menu = next.phase + ':' + next.latestVersion
    if (menu !== lastUpdateMenu && tray) buildTrayMenu()
    lastUpdateMenu = menu
    if (next.phase === 'ready') remindWhenReady()
  },
})
const updatePrompts = createUpdatePrompts({
  updater,
  getWindow: () => mainWindow,
  isQuitting: () => shuttingDown,
  showMessageBox: (win, options) => dialog.showMessageBox(win, options),
  editState: () => ({ drafts: workspaceHasDrafts, shared: sharedDsh?.isOpen() }),
  showDetails: () => openServerManager('about'),
  onInstalled: () => shutdownAndExit(0),
})
function remindWhenReady() {
  if (canAutoUpdate && workspaceRestored && !shuttingDown) {
    void updatePrompts.remind().catch(error => appLog('Update reminder failed: ' + error.message))
  }
}
function checkUpdatesManually() {
  return (updateSchedule ?? updater).check()
}
function updateMenuItem() {
  const { phase, latestVersion } = updater.snapshot()
  if (phase === 'ready' || phase === 'available') return {
    label: phase === 'ready' ? '重启并更新…' : '下载更新 ' + latestVersion,
    click: () => {
      showWindow()
      void updatePrompts.request(phase, latestVersion).catch(error => appLog(error.message))
    },
  }
  if (phase === 'downloading') return { label: '查看下载进度…', click: () => openServerManager('about') }
  if (phase === 'installing') return { label: '正在更新…', enabled: false }
  return { label: '检查更新…', click: () => {
    openServerManager('about')
    void checkUpdatesManually()
  } }
}
// The workspace can only act on the current native offer.
ipcMain.on('desktop:read-update-indicator', event => {
  if (isClientWorkspace(event)) event.reply('desktop:update-indicator', updateIndicator(updater.snapshot()))
})
ipcMain.handle('desktop:request-update', async (event, phase, version) => {
  if (!isClientWorkspace(event) || !mainWindow.isFocused()) return
  if ((phase === 'available' || phase === 'ready') && phase === updater.snapshot().phase) {
    await updatePrompts.request(phase, version)
  }
})
ipcMain.handle('desktop:update-state', event => {
  requireManager(event)
  return settingsUpdateState()
})
ipcMain.handle('desktop:set-auto-download', (event, enabled) => {
  requireManager(event)
  if (canAutoUpdate && typeof enabled === 'boolean') saveResume({ autoDownload: enabled })
  return settingsUpdateState()
})
ipcMain.handle('desktop:check-for-updates', async event => {
  requireManager(event)
  return settingsUpdateState(await checkUpdatesManually())
})
ipcMain.handle('desktop:download-update', async (event, version) => {
  requireManager(event)
  return settingsUpdateState(await updatePrompts.request('available', version))
})
ipcMain.handle('desktop:install-update', async (event, version) => {
  requireManager(event)
  return settingsUpdateState(await updatePrompts.request('ready', version))
})
ipcMain.handle('desktop:open-update-release', event => {
  requireManager(event)
  return shell.openExternal(updater.releasePage())
})
ipcMain.handle('desktop:local-login', async event => {
  const frame = event.senderFrame
  const owner = serverProc
  const login = credentials
  function check() {
    if (!isReadyWorkspace(event) || owner !== serverProc || login !== credentials || event.senderFrame !== frame ||
        ![state.url + '/', state.url + '/#use-computer'].includes(frame.url)) throw new Error('仅限本机控制台登录')
  }
  check()
  const response = await fetch('http://127.0.0.1:' + state.serverPort + '/api/v1/auth/login', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: credentials.account, password: credentials.password }),
  })
  if (!response.ok) throw new Error('本机自动登录失败，请手动登录')
  const { account, token } = await response.json()
  check()
  return { account, token }
})
function isLocalHostWorkspace(event, hostId) {
  if (isDirectWorkspace(event)) return hostId === 'local-desktop' && localPeer.connected()
  return !publication && isReadyWorkspace(event) && event.senderFrame.url.split('#', 1)[0] === state.url + '/' &&
    hostProc?.exitCode === null && state.hostMode === 'real' && state.hostStatus === 'ready' &&
    state.hostOnline && Boolean(state.hostDeviceId) && hostId === state.hostDeviceId
}
ipcMain.handle('desktop:confirm-logout', async event => {
  if (!isClientWorkspace(event)) return false
  if (!publication?.enabled) return true
  const { response } = await dialog.showMessageBox(mainWindow, {
    type: 'info', buttons: ['取消', '退出登录'], defaultId: 0, cancelId: 0,
    message: '退出登录后，这台电脑仍会共享',
    detail: '如需停止远程访问，请先在「设置 → 我的电脑」中停止共享。',
  })
  return response === 1 && isClientWorkspace(event)
})
function localClaudeWorkspace(event, hostId) {
  if (settingsView || switchingEndpoint || shuttingDown || !isClientWorkspace(event)) return false
  if (!publication || isDirectWorkspace(event)) return isLocalHostWorkspace(event, hostId)
  return publication.enabled && publication.deviceId === hostId && hostProc?.exitCode === null &&
    state.hostMode === 'real' && state.hostStatus === 'ready' && state.hostOnline && state.hostDeviceId === hostId &&
    event.senderFrame.url.split('#')[0] === publication.endpoint + clientPrefix + 'index.html'
}
ipcMain.handle('desktop:claude-status', (event, hostId) => localClaudeWorkspace(event, hostId)
  ? claudeDesktopStatus() : { available: false, reason: '请在会话所在的电脑上打开 Claude Code。' })
ipcMain.handle('desktop:resume-claude', async (event, hostId, id, cwd, receipt) => {
  const child = hostProc
  const handoff = child?.claudeHandoff
  const grant = desktopHosts.get(child)
  const valid = () => {
    if (!localClaudeWorkspace(event, hostId) || child !== hostProc || !handoff || handoff !== child.claudeHandoff ||
        handoff.id !== id || handoff.cwd !== cwd || handoff.receipt !== receipt || handoff.expires <= Date.now()) return false
    if (!grant) return true // Independent CLI handoff cannot read the Desktop index.
    const consent = currentDesktopConsent()
    return grant === currentDesktopGrant(consent) && grant.mode === 'acp' && state.hostHealth?.acp?.claudeDesktopMode !== 'read'
  }
  if (!valid() || handoff.pending || !mainWindow.isFocused() || typeof cwd !== 'string' || cwd.length > 4096 ||
      /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(cwd) || !/^[a-f0-9-]{36}$/i.test(id)) {
    throw new Error('无法确认本机已交还这条会话，请刷新后重试。')
  }
  handoff.pending = true
  try {
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: 'question', defaultId: 0, cancelId: 0, buttons: ['取消', '在 Claude 桌面端继续'],
      message: '在本机 Claude 的 Code 标签页恢复会话？', detail: [os.hostname(), cwd, id].join('\n'),
    })
    if (response !== 1) return false
    if (publication && !isDirectWorkspace(event)) {
      const directory = await workspaceHostDirectory()
      if (directory?.endpoint !== publication?.endpoint || directory?.account !== publication?.account || directory?.activeHostId !== hostId) {
        throw new Error('当前账号或主机已变化，请重新选择会话。')
      }
    }
    if (!valid()) throw new Error('会话状态已变化，请重新确认。')
    await resumeClaudeDesktop(id, cwd, valid, { checkDesktopIndex: !!grant })
    return true
  } finally {
    if (child.claudeHandoff === handoff) child.claudeHandoff = null
  }
})
ipcMain.handle('desktop:open-shared-dsh', async (event, hostId) => {
  if (!isLocalHostWorkspace(event, hostId) || !sharedDsh?.available()) {
    throw new Error('请先连接本机已启用 DSH 的主机。')
  }
  await sharedDsh.open()
})
ipcMain.handle('desktop:open-codex-thread', async (event, hostId, threadId) => {
  if (!isLocalHostWorkspace(event, hostId)) {
    throw new Error('只能打开本机已连接主机的 Codex 会话。')
  }
  await shell.openExternal(codexThreadUrl(threadId))
})
ipcMain.handle('desktop:open-console', event => {
  requireManager(event)
  return openConsole()
})
ipcMain.handle('desktop:server-password', event => {
  requireManager(event)
  return credentials.password
})
ipcMain.handle('desktop:server-configure', async (event, config) => {
  requireManager(event)
  return configureServer(config)
})
function toggleServer(enabled) {
  if (enabled) return configureServer()
  return changeServices(async () => {
    const previous = mainWindow?.webContents.getURL()
    // A cancelled port change may already have replaced state.url. Remote
    // consoles are served from clientPrefix, only the local one lives at /.
    const wasLocalWorkspace = /^https?:/.test(previous) && new URL(previous).pathname === '/'
    // Commit an explicit stop before waiting for child processes to drain.
    let saveError
    try {
      saveResume({ running: false, destination: resumeState.destination === 'local' ? 'home' : resumeState.destination })
    } catch (error) {
      saveError = error
      appLog('Could not persist local service stop: ' + error.message)
    }
    await stopServices()
    restorationError = ''
    writeStatus({ phase: 'stopped', url: '', lastError: '', ...(!publication && !localOnlyOwner && { hostOnline: false, hostStatus: 'stopped' }) })
    if (wasLocalWorkspace && mainWindow?.webContents.getURL() === previous) {
      if (settingsView) reloadWorkspaceOnReturn = true
      else if (mainWindow) await loadWorkspacePage(workspaceUrl())
    }
    if (saveError) throw new Error('本机服务已停止，但停用设置未能完整保存。退出时会重试，请检查数据目录的写入权限。', { cause: saveError })
  }, true)
}
ipcMain.handle('desktop:toggle-server', (event, enabled) => {
  requireManager(event)
  return toggleServer(enabled === true)
})
function configureServer(config) {
  return changeServices(signal => applyServerConfig(signal, config ?? readNetworkConfig()))
}
async function applyServerConfig(signal, config, openingComputer = false) {
  const port = Number(config.port)
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('端口须为 1024–65535')
  if (config.enabled && config.address !== '0.0.0.0' && !localAddresses().includes(config.address)) throw new Error('请选择本机当前的局域网地址')
  let account = credentials.account
  if (config.account !== undefined && config.account !== account) {
    account = typeof config.account === 'string' ? config.account.trim() : ''
    const emailAddress = /^[a-z\d.!#$%&'*+/=?^_`{|}~-]+@[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?(?:\.[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?)*$/i
    if (!emailAddress.test(account) || account.length > 254) throw new Error('请填写有效的登录邮箱（最多 254 个字符）')
  }
  const password = config.password || credentials.password || crypto.randomBytes(24).toString('base64url')
  if (typeof password !== 'string' || password.length < 12 || password.length > 1024) throw new Error('请设置 12–1024 位登录密码')
  const priorCredentials = credentials
  const wasRunning = state.phase === 'ready'
  const previousNetwork = readNetworkConfig()
  // Restarting the local Relay leaves a published Host and its terminal alive.
  // Reject stale toggles and preserve implicit defaults on unrelated saves.
  if (publication?.enabled && config.sharedCodex !== undefined && config.sharedCodex !== sharedCodexPreference(previousNetwork).enabled) {
    throw new Error('请先在「我的电脑」中停止共享，再修改 Codex 终端连接。')
  }
  const shared = publication?.enabled || config.sharedCodex === undefined ? previousNetwork.sharedCodex : config.sharedCodex
  const network = { enabled: Boolean(config.enabled), address: config.address, port,
    ...(shared !== undefined && { sharedCodex: shared === true }) }
  if (!network.enabled && (config.privateWorkspace === true || privateWorkspace(previousNetwork))) network.privateWorkspace = true
  pendingNetwork = network
  credentials = { account, storeAccount: priorCredentials.storeAccount ?? priorCredentials.account, password, configured: true }
  try {
    await replaceServices(signal, network)
    signal.throwIfAborted()
    savedConfig.save(network, credentials)
  } catch (error) {
    credentials = priorCredentials
    pendingNetwork = undefined
    // A superseding stop owns both cleanup and the next startup preference.
    if (signal.aborted) throw error
    await stopServices()
    writeStatus({ phase: 'stopped', url: '' })
    // A persistent I/O failure can interrupt even the rollback. Never restart
    // from a partially restored pair while the recovery record remains.
    savedConfig.recover()
    if (wasRunning) await replaceServices(signal)
    throw error
  }
  pendingNetwork = undefined
  const currentPage = mainWindow?.webContents.getURL() || sleepingLogin?.url || ''
  const currentOrigin = currentPage === settingsUrl ? managerConnection : /^https?:/.test(currentPage) ? new URL(currentPage).origin : ''
  const inSettings = settingsView || currentPage === settingsUrl
  const direct = currentPage.split('#')[0] === directUrl ||
    (currentPage === settingsUrl && resumeState.destination === 'direct' && !managerConnection)
  const chooseLocal = !direct && (!currentOrigin || currentOrigin === state.url ||
    resumeState.destination === 'local' || (inSettings && managerOpenedFromLocal))
  saveResume({ running: true, destination: chooseLocal ? 'local' : resumeState.destination })
  if (inSettings && chooseLocal && (managerOpenedFromLocal || !currentOrigin)) {
    managerConnection = state.url
    managerOpenedFromLocal = true
  }
  if (!openingComputer && chooseLocal && mainWindow?.webContents.getURL().split('#')[0] === homeUrl) {
    if (settingsView) reloadWorkspaceOnReturn = true
    else openConsole()
  }
  return { ok: true }
}

ipcMain.handle('desktop:get-status', event => {
  requireManager(event)
  return { ...state, credentialsFile: state.credentialsFile }
})
ipcMain.handle('desktop:copy-address', event => {
  requireManager(event)
  const url = serviceUrls()[0] || ''
  clipboard.writeText(url)
  return { url }
})
ipcMain.handle('desktop:get-credentials', event => {
  requireManager(event)
  return { account: credentials?.account, note: 'local only' }
})
ipcMain.handle('desktop:restart-services', async event => {
  requireManager(event)
  return { url: await restartServices() }
})
ipcMain.handle('desktop:open-data', event => {
  requireManager(event)
  return shell.openPath(state.userData)
})
ipcMain.handle('desktop:open-logs', event => {
  requireManager(event)
  return shell.openPath(path.join(state.userData, 'logs'))
})
// Embedded Host ("本机 Agent") controls.
ipcMain.handle('desktop:host-status', event => isLocalShell(event) ? {
  ...(isDirectWorkspace(event) && { localHost: true, claudeDesktopSetup: claudeDesktopSetup(event) }),
  // Only the local console can auto-select the Host belonging to its own service.
  ...(isReadyWorkspace(event) && event.senderFrame.url.split('#')[0] === state.url + '/' && {
    localHost: !publication && !sharingError,
    localHostSection: !publication && !sharingError ? localHostSection() : undefined,
    claudeDesktopSetup: claudeDesktopSetup(event),
  }),
  sharedDsh: sharedDsh?.available() ?? false,
  updatePending: hostUpdatePending(),
  hostStatus: state.hostStatus,
  hostMode: state.hostMode,
  hostFallbackFrom: state.hostFallbackFrom,
  hostDeviceId: isDirectWorkspace(event) ? 'local-desktop' : state.hostDeviceId,
  hostOnline: isDirectWorkspace(event) ? Boolean(directHost()) : state.hostOnline,
  hostHealth: state.hostHealth,
  hostBackends: state.hostBackends,
  hostPid: state.hostPid,
  hostHealthPort: state.hostHealthPort,
} : {})
ipcMain.handle('desktop:host-retry', async event => {
  requireManager(event)
  if (services.busy) throw new Error('服务正在切换，请稍后重试。')
  return { result: await changeServices(retryWorkspaceHost) }
})
ipcMain.handle('desktop:set-dsh-paused', (event, paused) => {
  requireManager(event)
  return dshMaintenance.setPaused(paused, () => requireManager(event))
})
ipcMain.handle('desktop:host-open-log', (event, processLog) => {
  requireManager(event)
  const hostLog = path.join(state.userData, 'host', 'logs', 'host.log')
  const wrapperLog = path.join(state.userData, 'logs', 'host.log')
  return shell.openPath(processLog !== true && fs.statSync(hostLog, { throwIfNoEntry: false })?.isFile() ? hostLog : wrapperLog)
})
ipcMain.handle('desktop:show-window', event => { requireManager(event); showWindow() })
ipcMain.handle('desktop:open-pairing', event => {
  requireLocalShell(event)
  openServerManager('pairing')
  return true
})
ipcMain.handle('desktop:pairing-qr', async (event, selected) => {
  requireManager(event)
  const addresses = localAddresses()
  const urls = serviceUrls(addresses).filter(url => sharingOrigin(url) && addresses.includes(new URL(url).hostname))
  const address = selected ?? urls[0]
  if (!urls.includes(address)) return null
  const link = new URL(address)
  link.hash = new URLSearchParams({ account: credentials.account }).toString()
  const image = await require('qrcode').toDataURL(link.href, { width: 232, margin: 4 })
  requireManager(event)
  return { address, image }
})
ipcMain.handle('desktop:copy-text', (event, text) => {
  requireManager(event)
  if (typeof text === 'string') clipboard.writeText(text)
  return { ok: true }
})
// Window content capture (used by verify/ and by future "copy screenshot" actions).
// Saves under userData/captures/ so the renderer cannot write outside the profile.
ipcMain.handle('desktop:capture-window', async event => {
  requireLocalShell(event)
  const win = mainWindow
  const frame = event.senderFrame
  if (!win || win.isDestroyed()) throw new Error('no main window')
  const image = await win.capturePage()
  requireLocalShell(event)
  if (win !== mainWindow || event.senderFrame !== frame) throw new Error('本机窗口已变化。')
  if (image.isEmpty()) throw new Error('captured an empty window image')
  const dir = path.join(state.userData, 'captures')
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, `window-${Date.now()}.png`)
  fs.writeFileSync(file, image.toPNG())
  const { width, height } = image.getSize()
  return { path: file, width, height, bytes: fs.statSync(file).size }
})
ipcMain.handle('desktop:quit', event => {
  requireLocalShell(event)
  setImmediate(() => app.quit())
  return { ok: true }
})

// ---------------------------------------------------------------------------
// App lifecycle
// ---------------------------------------------------------------------------

process.on('uncaughtException', error => crashLog('uncaughtException', error))
process.on('unhandledRejection', error => crashLog('unhandledRejection', error))

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  diagnostic(`${APP_TITLE}: another instance is already running; exiting.`)
  app.exit(0)
} else {
  // An installer and its update helper can both launch us. An early second
  // launch must not create a home window before its preferences are loaded.
  const activateWindow = () => { if (mainWindow || workspaceRestored) showWindow() }
  app.on('second-instance', activateWindow)

  app.on('before-quit', event => {
    if (!shuttingDown) {
      event.preventDefault()
      if (updater.snapshot().phase !== 'installing' && confirmDraftLoss('退出 XW Code')) shutdownAndExit(0)
    }
  })

  app.on('window-all-closed', () => {
    // Keep running in the tray on every platform; quitting is explicit.
  })

  app.on('activate', activateWindow)

  app.whenReady().then(async () => {
    installRendererPermissions(require('electron').session.defaultSession, {
      workspace: isClientWorkspace,
      scanner: event => isManagerFrame(event) && managerSection === 'pairing',
    })
    openLog('app')
    appLog(`app ready (electron ${process.versions.electron}, node ${process.versions.node}, packaged=${IS_PACKAGED})`)
    appLog(`userData: ${state.userData}`)
    appLog(`resources: ${RESOURCES_DIR}`)
    Menu.setApplicationMenu(null)
    try {
      savedConfig.recover()
      credentials = loadOrCreateCredentials()
      writeStatus({ credentialsFile: state.credentialsFile, logsDir: path.join(state.userData, 'logs') })
      writeStatus({ phase: 'stopped', url: '', hostStatus: 'stopped' })
      sharing = sharingStore(state.userData, require('electron').safeStorage)
      try { publication = sharing.load() }
      catch { sharingError = '无法解锁本机共享配置。请检查系统安全存储，未启动电脑端服务。' }
      resumeState = resumeStore.load(credentials, Boolean(publication || sharingError))
      if (resumeState.theme) desktopTheme = resumeState.theme
      nativeTheme.themeSource = desktopTheme
      // The remote client uses bundled assets and its own server. Do not load
      // the home page first or block it on local Relay, Web or Host startup.
      const openedRemote = !mainWindow && serverOrigin(resumeState.destination)
      if (openedRemote) mainWindow = createWindow(workspaceUrl())
      else showWindow()
      if (!offscreenProbe) createTray()
      if (canAutoUpdate) {
        if (fs.existsSync(path.join(updateCache, 'pending.json'))) {
          // Verifying a downloaded offer can take time. Let the workspace
          // paint first and leave installation to a separate confirmation.
          await updater.initialize().catch(error => appLog('Could not restore update: ' + error.message))
        }
        const failureLog = path.join(state.userData, 'update-install-error.txt')
        try {
          const detail = await fs.promises.readFile(failureLog, 'utf8')
          await fs.promises.unlink(failureLog)
          dialog.showErrorBox('更新未完成', detail.slice(0, 1200))
        } catch (error) { if (error.code !== 'ENOENT') appLog('Could not read update result: ' + error.message) }
        if (!shuttingDown) updateSchedule = scheduleUpdateChecks({
          updater, net, app, powerMonitor, ipcMain,
          canReportOnline: event => isClientWorkspace(event) || isManagerFrame(event),
          onError: error => appLog('Could not check for updates: ' + error.message),
        })
      }
      if (publication?.enabled) {
        await changeServices(async signal => {
          await ensureSharedCodex(readNetworkConfig(), signal)
          signal.throwIfAborted()
          void startEmbeddedHost()
        }).catch(() => writeStatus({ hostStatus: 'error', lastError: '本机共享启动失败，请重试。' }))
      }
      if (resumeState.running || serverOrigin(resumeState.destination) || resumeState.destination === 'direct') {
        try {
          if (resumeState.running && !shuttingDown) {
            try {
              await changeServices(async signal => {
                if (!resumeState.running || serverProc || shuttingDown) return
                const network = resumeStore.serviceNetwork(credentials)
                const { hostReady, startupSignal } = await startServices(signal, network)
                if (resumeState.destination === 'local') await waitForHost(hostReady, startupSignal)
              })
            } catch (error) {
              if (!shuttingDown && resumeState.running && !services.busy) {
                if (state.phase === 'stopped') writeStatus({ phase: 'error', lastError: error.message })
                if (resumeState.destination !== 'direct' && !serverOrigin(resumeState.destination)) throw error
                appLog('Could not restore local services: ' + error.message)
              }
            }
          }
          if (!openedRemote && !shuttingDown && mainWindow && ['', homeUrl].includes(mainWindow.webContents.getURL())) {
            const url = workspaceUrl()
            if (url !== homeUrl) {
              if (settingsView) reloadWorkspaceOnReturn = true
              else await loadWorkspacePage(url)
            }
          }
        } catch (error) {
          // Keep the home page usable, even if recovery fails before it loads.
          // Opening settings here can turn a recoverable service failure into
          // a fatal startup error or replace the home page during navigation.
          restorationError = error.message || String(error)
          appLog('Could not restore workspace: ' + restorationError)
        }
      }
      workspaceRestored = true
      remindWhenReady()
    } catch (error) {
      crashLog('startup', error)
      dialog.showErrorBox(
        `${APP_TITLE} failed to start`,
        `${error.message}\n\nLogs: ${path.join(state.userData, 'logs')}\n\nRun "npm run prepare" first if resources are missing.`,
      )
      await shutdownAndExit(1)
    }
  })
}
