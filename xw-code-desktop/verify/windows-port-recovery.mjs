// Run against the packaged Windows release on the CI runner. Exercise the real
// desktop startup, renderer and service processes without using an everyday profile.
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

assert.equal(process.platform, 'win32', 'This packaged desktop regression runs only on Windows')
const executable = path.resolve(process.argv[2] || 'release/win-unpacked/XW Code.exe')
assert.equal(path.basename(executable), 'XW Code.exe')
assert.ok(fs.existsSync(executable), 'Packaged Windows executable is missing')
assert.ok(fs.existsSync(path.join(path.dirname(executable), 'resources', 'app.asar')))

async function until(check, label, timeout = 60000) {
  const deadline = Date.now() + timeout
  do {
    const result = await check()
    if (result) return result
    await sleep(200)
  } while (Date.now() < deadline)
  throw new Error('Timed out waiting for ' + label)
}

async function occupyPort(port = 0) {
  const server = net.createServer(socket => socket.destroy())
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen({ port, host: '127.0.0.1', exclusive: true }, resolve)
  })
  return server
}

const closeServer = server => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
async function freePort() {
  const server = await occupyPort()
  const port = server.address().port
  await closeServer(server)
  return port
}

class Cdp {
  constructor(ws) {
    this.ws = ws
    this.nextId = 1
    this.pending = new Map()
    ws.addEventListener('message', event => {
      const message = JSON.parse(event.data)
      const request = this.pending.get(message.id)
      if (!request) return
      this.pending.delete(message.id)
      clearTimeout(request.timer)
      if (message.error) request.reject(new Error(message.error.message))
      else request.resolve(message.result)
    })
    ws.addEventListener('close', () => {
      for (const request of this.pending.values()) {
        clearTimeout(request.timer)
        request.reject(new Error('CDP target closed'))
      }
      this.pending.clear()
    })
  }

  static async connect(url) {
    const ws = new WebSocket(url)
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { ws.close(); reject(new Error('CDP connection timed out')) }, 15000)
      ws.addEventListener('open', () => { clearTimeout(timer); resolve() }, { once: true })
      ws.addEventListener('error', () => { clearTimeout(timer); reject(new Error('CDP connection failed')) }, { once: true })
    })
    return new Cdp(ws)
  }

  async evaluate(expression) {
    assert.equal(this.ws.readyState, WebSocket.OPEN, 'CDP target is closed')
    const id = this.nextId++
    const result = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error('CDP evaluation timed out'))
      }, 20000)
      this.pending.set(id, { resolve, reject, timer })
      this.ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: {
        expression, awaitPromise: true, returnByValue: true,
      } }))
    })
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text)
    return result.result?.value
  }

  close() { this.ws.close() }
}

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'xw-port-recovery-'))
const read = name => JSON.parse(fs.readFileSync(path.join(profile, name + '.json'), 'utf8'))
const write = (name, value) => fs.writeFileSync(path.join(profile, name + '.json'), JSON.stringify(value))
const credentials = { account: 'port-recovery@example.invalid', password: randomBytes(24).toString('base64url'), configured: true }
const env = { ...process.env, DSH_DESKTOP_USER_DATA: profile, DSH_DESKTOP_DISABLE_EMBEDDED_HOST: '1',
  DSH_HOST_CODEX: '0', DSH_HOST_CLAUDE: '0', CODEX_HOME: path.join(profile, 'codex'),
  CLAUDE_CONFIG_DIR: path.join(profile, 'claude'), DSH_HOME: path.join(profile, 'dsh'),
  DSH_HOST_CWD: path.join(profile, 'workspace') }
for (const key of ['CODEX_HOME', 'CLAUDE_CONFIG_DIR', 'DSH_HOME', 'DSH_HOST_CWD']) fs.mkdirSync(env[key])
delete env.ELECTRON_RUN_AS_NODE
delete env.ELECTRON_SKIP_BINARY_DOWNLOAD

let child
let childError
let output = ''
let debugPort
const connections = new Set()
const blockers = new Set()
function alive() {
  if (childError) throw childError
  assert.ok(child && child.exitCode === null && child.signalCode === null,
    'Desktop exited unexpectedly: ' + (child?.signalCode ?? child?.exitCode))
}

async function launch(label) {
  console.log('Checking ' + label)
  fs.rmSync(path.join(profile, 'desktop-status.json'), { force: true })
  debugPort = await freePort()
  childError = undefined
  output = ''
  child = spawn(executable, [`--remote-debugging-port=${debugPort}`, '--disable-features=CalculateNativeWinOcclusion'], {
    cwd: path.dirname(executable), env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  })
  child.on('error', error => { childError = error })
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output = (output + chunk).slice(-12000) })
}

async function phase(expected) {
  return until(() => {
    alive()
    try {
      const state = read('desktop-status')
      return state.phase === expected && state
    } catch (error) { if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error }
  }, 'desktop phase ' + expected)
}

async function page(settingsOnly = false, origin) {
  const target = await until(async () => {
    alive()
    const targets = await fetch(`http://127.0.0.1:${debugPort}/json/list`, { signal: AbortSignal.timeout(2000) })
      .then(response => response.json()).catch(() => [])
    return (!origin && targets.find(target => target.type === 'page' && target.url.includes('/server-manager.html'))) ||
      (!settingsOnly && targets.find(target => target.type === 'page' &&
        (origin ? target.url.startsWith(origin + '/') : /^(file|https?):/.test(target.url))))
  }, settingsOnly ? 'settings renderer' : 'desktop renderer')
  const cdp = await Cdp.connect(target.webSocketDebuggerUrl)
  connections.add(cdp)
  return cdp
}

async function settings(origin) {
  const current = await page(false, origin)
  await until(async () => {
    alive()
    try {
      return await current.evaluate(`(async () => !!window.desktopSettings?.open && !!window.desktopShell?.quitApp &&
        (!window.desktopClient || !(await window.desktopClient.status()).restoring))()`)
    } catch (error) {
      if (!/Execution context|Cannot find context/i.test(error.message)) throw error
    }
  }, 'desktop preload and completed workspace recovery')
  // The fallback settings window can replace this document. Let evaluation
  // return before its navigation, then observe the new page independently.
  await current.evaluate("setTimeout(() => window.desktopSettings.open('network'), 50); true")
  const manager = await page(true)
  await until(() => manager.evaluate("!!document.querySelector('[data-panel=network]:not([hidden]) #port') && !document.getElementById('save').disabled"),
    'editable network settings')
  return manager
}

function preserved(port, running) {
  const saved = read('credentials')
  assert.equal(saved.account, credentials.account, 'Saved account changed')
  assert.equal(saved.password, credentials.password, 'Saved password changed')
  assert.equal(read('network').port, port, 'Saved port changed unexpectedly')
  assert.equal(read('resume').running, running, 'Saved service startup preference changed')
  assert.equal(read('resume.backup').running, running, 'Recovery copy lost startup preference')
}

async function quit(manager) {
  await manager.evaluate('setTimeout(() => window.desktopShell.quitApp(), 50); true')
  await until(() => child.exitCode !== null || child.signalCode !== null, 'clean desktop exit', 30000)
  assert.equal(child.exitCode, 0, 'Desktop did not exit cleanly')
  for (const cdp of connections) cdp.close()
  connections.clear()
  child = undefined
}

async function conflict(port) {
  const state = await phase('error')
  assert.ok(state.lastError?.includes(String(port)), 'Conflict did not identify the occupied port')
  const home = await page()
  await until(async () => {
    alive()
    return home.evaluate(`(async () => {
      if (location.protocol !== 'file:' || !location.pathname.endsWith('/index.html') ||
          !window.desktopClient?.status) return false
      const status = await window.desktopClient.status()
      const message = document.querySelector('[data-testid=restoration-error]')
      const button = document.querySelector('[data-testid=restoration-settings]')
      return status.restoring === false && message?.checkVisibility() &&
        message.textContent.includes(${JSON.stringify(String(port))}) &&
        /已被占用|拒绝监听/.test(message.textContent) && button?.checkVisibility() && !button.disabled
    })()`)
  }, 'completed recovery with visible home error and settings action')
  // Use the user-facing recovery action; a direct settings IPC would conceal a
  // missing or broken home-page entry point. Return before any page navigation.
  await home.evaluate("setTimeout(() => document.querySelector('[data-testid=restoration-settings]').click(), 50); true")
  const manager = await page(true)
  await until(() => manager.evaluate("!!document.querySelector('[data-panel=network]:not([hidden]) #port') && !document.getElementById('save').disabled"),
    'editable network settings reached from the recovery action')
  await until(() => manager.evaluate(`(() => {
    const message = document.getElementById('message')
    return message.checkVisibility() && message.textContent.includes(${JSON.stringify(String(port))}) &&
      /已被占用|拒绝监听/.test(message.textContent)
  })()`), 'visible port conflict and usable settings')
  assert.equal(await manager.evaluate("Number(document.getElementById('port').value)"), port)
  // A second IPC round-trip also proves startup finished without a fatal dialog
  // or a renderer left permanently waiting for automatic workspace recovery.
  assert.equal((await manager.evaluate('window.desktopShell.getServerInfo()')).phase, 'error')
  alive()
  preserved(port, true)
  return manager
}

try {
  const occupied = await occupyPort()
  blockers.add(occupied)
  const busyPort = occupied.address().port
  write('credentials', credentials)
  write('network', { enabled: false, address: '', port: busyPort, privateWorkspace: true })
  write('resume', { running: true, destination: 'local', endpoints: [] })

  await launch('first restore with occupied saved port')
  await quit(await conflict(busyPort))
  preserved(busyPort, true)

  await launch('repeated restore and recovery by changing the saved port')
  let manager = await conflict(busyPort)
  const recoveredPort = await freePort()
  await manager.evaluate(`(() => {
    document.getElementById('network-options').open = true
    const input = document.getElementById('port')
    input.value = ${JSON.stringify(String(recoveredPort))}
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })()`)
  await until(() => manager.evaluate("document.querySelector('#save:enabled')?.checkVisibility()"), 'save port action')
  await manager.evaluate("document.getElementById('save').click()")
  assert.equal((await phase('ready')).url, `http://127.0.0.1:${recoveredPort}`)
  await until(() => manager.evaluate("document.getElementById('server-switch').checked && !document.getElementById('server-switch').disabled && !document.querySelector('[data-panel=network]').inert && !document.getElementById('save').disabled"), 'saved port and running service switch')
  preserved(recoveredPort, true)
  await quit(manager)

  await launch('automatic restore with corrected port and explicit stop')
  assert.equal((await phase('ready')).url, `http://127.0.0.1:${recoveredPort}`)
  manager = await settings(`http://127.0.0.1:${recoveredPort}`)
  await until(() => manager.evaluate("document.getElementById('server-switch').checked && !document.getElementById('server-switch').disabled"), 'restored service switch')
  await manager.evaluate("document.getElementById('server-switch').click()")
  await phase('stopped')
  await until(() => manager.evaluate("!document.getElementById('server-switch').checked && !document.getElementById('server-switch').disabled"), 'stopped service switch')
  preserved(recoveredPort, false)
  await quit(manager)

  const stoppedPort = await occupyPort(recoveredPort)
  blockers.add(stoppedPort)
  await launch('explicitly stopped service stays stopped despite occupied port')
  manager = await settings()
  await phase('stopped')
  const state = await manager.evaluate('window.desktopShell.getStatus()')
  assert.equal(state.phase, 'stopped')
  assert.ok(!state.serverPid && !state.webPid, 'Stopped service unexpectedly spawned a listener')
  assert.ok(!state.lastError, 'Stopped service attempted to restore the occupied port')
  preserved(recoveredPort, false)
  await quit(manager)
  console.log('PASS Windows saved-port conflict: repeated startup, visible recovery settings, port repair and persistent stop')
} catch (error) {
  console.error(output.replaceAll(credentials.password, '[fixture password]'))
  const log = path.join(profile, 'logs', 'app.log')
  if (fs.existsSync(log)) console.error(fs.readFileSync(log, 'utf8').slice(-16000).replaceAll(credentials.password, '[fixture password]'))
  throw error
} finally {
  for (const cdp of connections) cdp.close()
  try {
    if (child && child.exitCode === null && child.signalCode === null && child.pid) {
      try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'pipe', windowsHide: true, timeout: 15000 }) }
      catch (error) { console.error('Could not stop test desktop process: ' + error.message) }
      await until(() => child.exitCode !== null || child.signalCode !== null, 'test process cleanup', 15000)
    }
  } finally {
    child?.stdout?.destroy()
    child?.stderr?.destroy()
    child?.unref()
    for (const blocker of blockers) await closeServer(blocker)
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
  }
}
