// M5 Phase 2b — real local-agent E2E for the desktop app.
//
// This drives the REAL Electron desktop UI against a REAL standalone Host and proves:
//   login -> host picker shows the local Agent online -> session list (Claude/Codex)
//   -> open a Claude session -> read-only history renders -> window screenshot.
//
// Why an out-of-process host: in this agent sandbox the Electron process tree runs at
// Low integrity, and the Claude CLI (spawned by the ACP adapter) fails to open its
// transcript with EPERM ("Failed to resume session") when it is a descendant of
// Electron. The desktop still embeds the host by default; for THIS E2E we disable the
// embedded host (DSH_DESKTOP_DISABLE_EMBEDDED_HOST=1) and start the same
// resources/host/standalone.mjs from plain Node, pointed at the app's embedded Relay
// Server. Lifecycle/tray/backends/API code paths are identical — see
// VERIFY-M5-PHASE2.md for the embedded-host checks and this documented limitation.
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const VERIFY_DIR = path.join(ROOT, 'verify')
const USER_DATA = path.join(VERIFY_DIR, '.userdata-agent')
const SIDECAR_DATA = path.join(VERIFY_DIR, '.sidecar-agent')
const RESULT_FILE = path.join(VERIFY_DIR, 'local-agent-result.json')
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe')
const HOST_ENTRY = path.join(ROOT, 'resources', 'host', 'standalone.mjs')
const ADAPTER = path.join(
  ROOT,
  'resources',
  'host',
  'agent-runtime',
  'node_modules',
  '@agentclientprotocol',
  'claude-agent-acp',
  'dist',
  'index.js',
)
const checks = []
const record = (name, ok, detail = '') => {
  checks.push({ name, ok: Boolean(ok), detail: String(detail) })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function findOnPath(exeName, extra = []) {
  const candidates = []
  for (const dir of (process.env.PATH ?? '').split(path.delimiter).filter(Boolean)) {
    candidates.push(path.join(dir, exeName), ...extra.map(rel => path.join(dir, rel)))
  }
  candidates.push(...extra.filter(item => path.isAbsolute(item)))
  return candidates.find(candidate => {
    try {
      return fs.statSync(candidate).isFile()
    } catch {
      return false
    }
  })
}

function resolveNodeExecutable() {
  if (process.env.DSH_HOST_CLAUDE_NODE && fs.existsSync(process.env.DSH_HOST_CLAUDE_NODE)) return process.env.DSH_HOST_CLAUDE_NODE
  const nodeExe = process.platform === 'win32' ? 'node.exe' : 'node'
  const fromPath = findOnPath(nodeExe)
  return fromPath && path.resolve(fromPath) !== path.resolve(process.execPath) ? fromPath : process.execPath
}

function resolveClaudeExecutable() {
  if (process.env.CLAUDE_CODE_EXECUTABLE && fs.existsSync(process.env.CLAUDE_CODE_EXECUTABLE)) return process.env.CLAUDE_CODE_EXECUTABLE
  const exe = process.platform === 'win32' ? 'claude.exe' : 'claude'
  const extras =
    process.platform === 'win32'
      ? [
          path.join('node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe'),
          path.join(process.env.APPDATA ?? '', 'npm', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe'),
        ]
      : [path.join(os.homedir(), '.local', 'bin', 'claude')]
  return findOnPath(exe, extras) ?? ''
}

function resolveCodexExecutable() {
  if (process.env.DSH_HOST_CODEX_BINARY && fs.existsSync(process.env.DSH_HOST_CODEX_BINARY)) return process.env.DSH_HOST_CODEX_BINARY
  const exe = process.platform === 'win32' ? 'codex.exe' : 'codex'
  for (const dir of (process.env.PATH ?? '').split(path.delimiter).filter(Boolean)) {
    const vendorRoot = path.join(dir, 'node_modules', '@openai', 'codex', 'node_modules', '@openai', `codex-${process.platform}-${process.arch}`, 'vendor')
    try {
      for (const platformDir of fs.readdirSync(vendorRoot)) {
        const candidate = path.join(vendorRoot, platformDir, 'codex', exe)
        if (fs.existsSync(candidate)) return candidate
      }
    } catch {
      /* not an npm prefix */
    }
  }
  return findOnPath(exe) ?? ''
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer()
    probe.unref()
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const port = probe.address().port
      probe.close(() => resolve(port))
    })
  })
}

async function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return undefined
  }
}

function ps(command) {
  const result = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', command], {
    encoding: 'utf8',
    timeout: 30000,
  })
  return (result.stdout ?? '').trim()
}

function killTree(pid) {
  if (!pid) return
  spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' })
}

// ---------------------------------------------------------------------------
// CDP
// ---------------------------------------------------------------------------
class Cdp {
  static async connect(url, timeoutMs = 15000) {
    const cdp = new Cdp()
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('CDP connect timeout')), timeoutMs)
      const ws = new WebSocket(url)
      ws.addEventListener('open', () => {
        clearTimeout(timer)
        cdp.ws = ws
        cdp.pending = new Map()
        cdp.nextId = 1
        ws.addEventListener('message', event => cdp.onMessage(event))
        resolve()
      })
      ws.addEventListener('error', () => {
        clearTimeout(timer)
        reject(new Error('CDP websocket error'))
      })
    })
    return cdp
  }
  onMessage(event) {
    let message
    try {
      message = JSON.parse(typeof event.data === 'string' ? event.data : event.data.toString())
    } catch {
      return
    }
    if (!message.id) return
    const pending = this.pending.get(message.id)
    if (!pending) return
    this.pending.delete(message.id)
    message.error ? pending.reject(new Error(message.error.message)) : pending.resolve(message.result)
  }
  send(method, params = {}) {
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }
  async evaluate(expression) {
    const result = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text)
    return result.result?.value
  }
  async waitFor(expression, timeoutMs, label) {
    const deadline = Date.now() + timeoutMs
    let last = ''
    while (Date.now() < deadline) {
      try {
        const value = await this.evaluate(expression)
        if (value) return value
      } catch (error) {
        last = error.message
      }
      await sleep(300)
    }
    throw new Error(`timeout waiting for ${label}${last ? ` (${last})` : ''}`)
  }
  close() {
    try {
      this.ws.close()
    } catch {
      /* ignore */
    }
  }
}

async function findPageTarget(debugPort, match) {
  const deadline = Date.now() + 45000
  while (Date.now() < deadline) {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`, { signal: AbortSignal.timeout(2000) })).json()
      const target = targets.find(item => item.type === 'page' && typeof item.url === 'string' && match(item.url))
      if (target) return target
    } catch {
      /* devtools not up yet */
    }
    await sleep(300)
  }
  throw new Error('page target not found')
}

async function capturePageScreenshot(cdp, file) {
  const shot = await cdp.send('Page.captureScreenshot', { format: 'png' })
  fs.writeFileSync(file, Buffer.from(shot.data, 'base64'))
}

// ---------------------------------------------------------------------------
async function main() {
  const result = { startedAt: new Date().toISOString(), hostMode: 'external-sidecar', checks }
  let electronChild = null
  let sidecarChild = null
  let cdp = null
  try {
    for (const required of [ELECTRON, HOST_ENTRY, ADAPTER]) {
      if (!fs.existsSync(required)) throw new Error(`missing ${required} (run "npm run prepare")`)
    }
    const manifest = await readJson(path.join(ROOT, 'resources', 'host', 'host.json'))
    if (manifest?.mode !== 'real') throw new Error(`resources/host/host.json mode=${manifest?.mode}; run "npm run prepare" with a real host`)
    fs.rmSync(USER_DATA, { recursive: true, force: true })
    fs.rmSync(SIDECAR_DATA, { recursive: true, force: true })
    fs.mkdirSync(USER_DATA, { recursive: true })
    fs.mkdirSync(SIDECAR_DATA, { recursive: true })

    // 1) desktop app (Server+Web only; host disabled on purpose)
    const debugPort = await getFreePort()
    const appEnv = { ...process.env, DSH_DESKTOP_USER_DATA: USER_DATA, DSH_DESKTOP_DISABLE_EMBEDDED_HOST: '1', DSH_HOST_LOG_LEVEL: 'info' }
    delete appEnv.ELECTRON_RUN_AS_NODE
    electronChild = spawn(ELECTRON, [`--remote-debugging-port=${debugPort}`, '--no-sandbox', '.'], {
      cwd: ROOT,
      env: appEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: false,
    })
    let appOut = ''
    electronChild.stdout.on('data', d => { appOut += d.toString() })
    electronChild.stderr.on('data', d => { appOut += d.toString() })
    const statusFile = path.join(USER_DATA, 'desktop-status.json')
    const appDeadline = Date.now() + 90000
    let status
    while (Date.now() < appDeadline) {
      status = await readJson(statusFile)
      if (status?.phase === 'ready' && status.url) break
      if (status?.phase === 'error') throw new Error(`desktop error: ${status.lastError}`)
      if (electronChild.exitCode !== null) throw new Error(`Electron exited early (code ${electronChild.exitCode})`)
      await sleep(300)
    }
    if (!status || status.phase !== 'ready') throw new Error('desktop did not become ready')
    record('desktop embedded Server+Web ready (host disabled for E2E)', true, status.url)
    const credentials = await readJson(path.join(USER_DATA, 'credentials.json'))
    result.serverPort = status.serverPort

    // 2) external real host (same code as embedded) -> embedded Server
    const hostHealthPort = await getFreePort()
    const hostEnv = {
      ...process.env,
      DSH_SERVER_URL: `http://127.0.0.1:${status.serverPort}`,
      DSH_SERVER_ACCOUNT: credentials.account,
      DSH_SERVER_PASSWORD: credentials.password,
      DSH_HOST_NAME: os.hostname(),
      DSH_HOST_DATA_DIR: SIDECAR_DATA,
      DSH_HOST_FORCE_RELAY: '1',
      DSH_HOST_HEALTH_PORT: String(hostHealthPort),
      DSH_HOST_LOG_LEVEL: 'info',
      DSH_HOST_CLAUDE_NODE: resolveNodeExecutable(),
      DSH_HOST_CLAUDE_COMMAND: ADAPTER,
      DSH_HOST_CLAUDE_ARGS: ADAPTER,
      CLAUDE_CODE_EXECUTABLE: resolveClaudeExecutable(),
    }
    const codexExecutable = resolveCodexExecutable()
    if (codexExecutable) hostEnv.DSH_HOST_CODEX_BINARY = codexExecutable
    delete hostEnv.ELECTRON_RUN_AS_NODE
    let hostLog = ''
    sidecarChild = spawn(process.env.DSH_HOST_CLAUDE_NODE || resolveNodeExecutable(), [HOST_ENTRY], {
      cwd: os.homedir(),
      env: hostEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    sidecarChild.stdout.on('data', d => { hostLog += d.toString() })
    sidecarChild.stderr.on('data', d => { hostLog += d.toString() })
    const hostDeadline = Date.now() + 90000
    let health
    while (Date.now() < hostDeadline) {
      try {
        health = await (await fetch(`http://127.0.0.1:${hostHealthPort}/health`, { signal: AbortSignal.timeout(2000) })).json()
        if (health?.status === 'ready' && health.online === true && Array.isArray(health.backends) && health.backends.length > 0) break
        if (health?.status === 'error') throw new Error(`host error: ${health.error}`)
      } catch (error) {
        if (String(error.message).startsWith('host error')) throw error
      }
      if (sidecarChild.exitCode !== null) throw new Error(`host exited early: ${hostLog.slice(-800)}`)
      await sleep(400)
    }
    const backendIds = (health?.backends ?? []).map(item => item.backend)
    record('real host ready + online on embedded Server', health?.status === 'ready' && health.online === true, `deviceId=${health?.hostDeviceId ?? '?'}`)
    record('host backends include codex + claude', backendIds.includes('codex') && backendIds.includes('claude'), backendIds.join(','))
    result.host = { deviceId: health?.hostDeviceId, backends: health?.backends }
    record('Claude ACP runtime resolved', Boolean(hostEnv.CLAUDE_CODE_EXECUTABLE && fs.existsSync(hostEnv.CLAUDE_CODE_EXECUTABLE)), hostEnv.CLAUDE_CODE_EXECUTABLE)
    record('Claude adapter runtime resolved', fs.existsSync(ADAPTER), ADAPTER)

    // 3) drive the UI
    const pageTarget = await findPageTarget(debugPort, url => url.startsWith('http://127.0.0.1:'))
    cdp = await Cdp.connect(pageTarget.webSocketDebuggerUrl)
    await cdp.waitFor(`Boolean(document.querySelector('[data-testid="login-email"]'))`, 30000, 'login form')
    const prefill = await cdp.evaluate(`(() => {
      const email = document.querySelector('[data-testid="login-email"]');
      const password = document.querySelector('[data-testid="login-password"]');
      return { email: email?.value, passwordLength: (password?.value || '').length };
    })()`)
    record('login form prefilled with local account', prefill.email === credentials.account && prefill.passwordLength >= 12, prefill.email)
    await cdp.evaluate(`document.querySelector('[data-testid="login-submit"]').click()`)
    const hostPicker = await cdp.waitFor(
      `(() => {
        const items = [...document.querySelectorAll('[data-testid="host-item"]')];
        if (!items.length) return null;
        return items.map(el => ({ text: el.innerText.replace(/\\n/g, ' | '), online: el.dataset.online }));
      })()`,
      60000,
      'host picker with local agent',
    )
    const localHost = hostPicker.find(item => item.online === 'true' && item.text.includes(os.hostname()))
    record('host picker lists the local Agent online', Boolean(localHost), JSON.stringify(hostPicker))
    await capturePageScreenshot(cdp, path.join(VERIFY_DIR, 'desktop-host-picker.png'))
    result.hostPicker = hostPicker

    await cdp.evaluate(`(() => { const el = [...document.querySelectorAll('[data-testid="host-item"]')].find(item => item.dataset.online === 'true' && item.innerText.includes(${JSON.stringify(os.hostname())})); (el || document.querySelector('[data-testid="host-item"][data-online="true"]')).click(); return true; })()`)
    await cdp.waitFor(`Boolean(document.querySelector('[data-testid="session-item"]'))`, 90000, 'session list')
    await sleep(2500)
    const sessions = await cdp.evaluate(`(() => {
      const items = [...document.querySelectorAll('[data-testid="session-item"]')];
      const byBackend = {};
      for (const el of items) byBackend[el.dataset.backend || '?'] = (byBackend[el.dataset.backend || '?'] || 0) + 1;
      return { total: items.length, byBackend };
    })()`)
    record('session list loaded from the local Agent', sessions.total > 0, `${sessions.total} sessions ${JSON.stringify(sessions.byBackend)}`)
    record('Claude sessions are listed', (sessions.byBackend.claude ?? 0) > 0, `${sessions.byBackend.claude ?? 0} Claude sessions`)
    await capturePageScreenshot(cdp, path.join(VERIFY_DIR, 'desktop-local-agent-sessions.png'))
    result.sessions = sessions

    await cdp.evaluate(`document.querySelector('[data-testid="session-item"][data-backend="claude"]').click()`)
    await cdp.waitFor(`Boolean(document.querySelector('[data-testid="chat-message"]'))`, 90000, 'Claude read-only history')
    await sleep(2500)
    const chat = await cdp.evaluate(`(() => ({
      title: document.querySelector('[data-testid="chat-title"]')?.textContent,
      messages: document.querySelectorAll('[data-testid="chat-message"]').length,
      readOnlyNotice: Boolean(document.querySelector('[data-testid="agent-readonly-notice"]')),
      body: document.body.innerText.slice(0, 400),
    }))()`)
    record('Claude read-only history rendered', chat.messages > 0, `${chat.messages} messages, title="${chat.title}", readOnly=${chat.readOnlyNotice}`)
    const capture = await cdp.evaluate('window.desktopShell.captureWindow()')
    if (capture?.path && fs.existsSync(capture.path)) fs.copyFileSync(capture.path, path.join(VERIFY_DIR, 'desktop-local-agent.png'))
    record('desktop-local-agent.png captured', fs.existsSync(path.join(VERIFY_DIR, 'desktop-local-agent.png')), `${capture?.width}x${capture?.height}`)
    result.chat = chat
    result.artifacts = {
      window: 'verify/desktop-local-agent.png',
      hostPicker: 'verify/desktop-host-picker.png',
      sessions: 'verify/desktop-local-agent-sessions.png',
    }

    // 4) graceful quit + no leftovers
    try {
      await cdp.evaluate('window.desktopShell.quitApp()')
    } catch {
      /* window may close before reply */
    }
    const quitDeadline = Date.now() + 30000
    while (Date.now() < quitDeadline && electronChild.exitCode === null) await sleep(300)
    record('desktop app quit cleanly', electronChild.exitCode !== null, `exit code ${electronChild.exitCode}`)
    const hostPid = sidecarChild.pid
    try {
      sidecarChild.kill('SIGTERM')
    } catch {
      /* ignore */
    }
    const hostExitDeadline = Date.now() + 25000
    while (Date.now() < hostExitDeadline && sidecarChild.exitCode === null) await sleep(300)
    if (sidecarChild.exitCode === null) {
      killTree(hostPid)
      await sleep(3000)
    }
    const hostAlive = (() => {
      try {
        process.kill(hostPid, 0)
        return true
      } catch {
        return false
      }
    })()
    record('host process stopped', sidecarChild.exitCode !== null || !hostAlive, `pid ${hostPid}`)
    await sleep(1500)
    const leftovers = ps(
      `Get-CimInstance Win32_Process -Filter "Name='electron.exe' OR Name='node.exe'" | Where-Object { $_.CommandLine -like '*xw-code-desktop*' -or $_.CommandLine -like '*standalone.mjs*' } | Select-Object ProcessId | ConvertTo-Json -Compress`,
    )
    record('no leftover app/host processes', !leftovers || leftovers === 'null', leftovers || 'none')
    result.hostLogTail = hostLog.split(/\r?\n/u).slice(-15)
  } catch (error) {
    record('E2E completed without fatal error', false, error.message)
    result.error = `${error.stack ?? error}`
  } finally {
    cdp?.close()
    if (electronChild && electronChild.exitCode === null) killTree(electronChild.pid)
    if (sidecarChild && sidecarChild.exitCode === null) killTree(sidecarChild.pid)
  }
  result.finishedAt = new Date().toISOString()
  result.pass = checks.every(check => check.ok)
  fs.writeFileSync(RESULT_FILE, JSON.stringify(result, null, 2))
  console.log(`\n${result.pass ? 'LOCAL AGENT E2E PASSED' : 'LOCAL AGENT E2E FAILED'} — ${checks.filter(c => c.ok).length}/${checks.length} checks`)
  console.log(`result: ${path.relative(ROOT, RESULT_FILE)}`)
  process.exit(result.pass ? 0 : 1)
}

main()
