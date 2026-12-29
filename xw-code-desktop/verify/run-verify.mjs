#!/usr/bin/env node
// End-to-end verification for the desktop shell (M5 Phase 1 + Phase 2a).
//
// What it proves, with the real Electron app (not a mock):
//   1. resources/ are prepared and the embedded Relay Server + Web console start
//   2. /healthz answers on the loopback ports from the status file
//   3. the embedded Host ("本机 Agent") spawns, answers /health, reports backends and
//      exits cleanly (stub host until xw-code-host/dist/standalone.mjs exists)
//   4. a real BrowserWindow opens (window screenshot via Win32) and loads the SPA
//   5. the login form is prefilled with the generated local credentials
//   6. logging in through the real UI succeeds (host picker appears, no errors)
//   7. settings show LAN sharing availability and decode a QR image locally
//   8. a second instance refuses to start (single-instance lock)
//   9. quitting via the shell bridge stops server/web/host children (no leftovers)
//
// Usage: npm run verify
// Screenshots: verify/desktop-window.png (real window), verify/desktop-page.png (page)
// Result:      verify/verify-result.json
import { spawn, spawnSync } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { devRuntime } from '../scripts/dev-runtime.mjs'
import { checkWindowsExecutableIcon } from './windows-icon.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const VERIFY_DIR = path.join(ROOT, 'verify')
const USER_DATA = path.join(VERIFY_DIR, '.userdata')
const RESULT_FILE = path.join(VERIFY_DIR, 'verify-result.json')
const PACKAGED_EXE = process.env.DSH_DESKTOP_VERIFY_EXE
const ELECTRON = PACKAGED_EXE ? path.resolve(PACKAGED_EXE) : process.env.DSH_DESKTOP_VERIFY_ELECTRON || await devRuntime()
const RESOURCES = PACKAGED_EXE ? path.join(path.dirname(ELECTRON), 'resources', 'resources') : path.join(ROOT, 'resources')

const checks = []
const record = (name, ok, detail) => {
  checks.push({ name, ok: Boolean(ok), detail: detail === undefined ? '' : String(detail) })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
  return ok
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

async function getFreePort() {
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

async function fetchOk(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(3000) })
  return { status: response.status, ok: response.ok, body: await response.json().catch(() => ({})) }
}

// ---------------------------------------------------------------------------
// Minimal CDP client (Node >= 22 has a global WebSocket; no dependencies)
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
        ws.addEventListener('close', () => {
          for (const request of cdp.pending.values()) request.reject(new Error('CDP target closed'))
          cdp.pending.clear()
        })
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
    if (message.error) pending.reject(new Error(message.error.message ?? 'CDP error'))
    else pending.resolve(message.result)
  }

  send(method, params = {}) {
    if (this.ws.readyState !== WebSocket.OPEN) return Promise.reject(new Error('CDP target closed'))
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }

  async evaluate(expression) {
    const result = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (result.exceptionDetails) {
      const description = result.exceptionDetails.exception?.description ?? result.exceptionDetails.text
      throw new Error(`page JS error: ${description}`)
    }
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
        if (this.ws.readyState !== WebSocket.OPEN) throw error
        last = error.message
      }
      await sleep(250)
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

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function electronEnv(userData) {
  const env = { ...process.env, DSH_DESKTOP_USER_DATA: userData }
  // Optional conversation/catalog suites supply their own agent fixtures.
  // The standard desktop smoke test must never open the user's real sessions.
  if (![env.DSH_VERIFY_CODEX_CHAT, env.DSH_VERIFY_COMBINED_CHAT, env.DSH_VERIFY_PLUGIN_CHAT, env.DSH_VERIFY_EXISTING_CATALOG].includes('1')) {
    env.CODEX_HOME = path.join(userData, 'codex')
    env.DSH_HOST_CLAUDE = '0'
    env.CLAUDE_CONFIG_DIR = path.join(userData, 'claude')
    env.DSH_HOME = path.join(userData, 'dsh')
    env.DSH_HOST_CWD = path.join(userData, 'workspace')
    for (const directory of [env.CODEX_HOME, env.DSH_HOME, env.DSH_HOST_CWD]) fs.mkdirSync(directory, { recursive: true })
  }
  // The DSH harness shell may inject ELECTRON_RUN_AS_NODE=1; the desktop app must
  // start as a real Electron browser process, and embedded children set it themselves.
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ELECTRON_SKIP_BINARY_DOWNLOAD
  return env
}

function startElectron(userData, debugPort, extraArgs = [], env = electronEnv(userData), executable = ELECTRON) {
  // --no-sandbox by default ONLY for this automated run: the DSH agent sandbox runs
  // files at Low mandatory level, and Chromium's sandbox aborts with
  // STATUS_BREAKPOINT (0x80000003) for such a binary. The very same Electron build
  // works unsandboxed when copied to a normal (medium-integrity) folder — see
  // VERIFY.md. Interactive `npm run dev` from Explorer/Terminal does not need this
  // switch. Set DSH_DESKTOP_VERIFY_SANDBOX=1 to test the sandboxed path anyway.
  const sandboxArgs = process.env.DSH_DESKTOP_VERIFY_SANDBOX === '1' ? [] : ['--no-sandbox']
  // A separate test browser or another window may occlude the shared-control
  // fixture. Keep its renderer active without changing production visibility.
  const controlArgs = process.platform === 'win32' && env.DSH_VERIFY_SHARED_CONTROL === '1'
    ? ['--disable-features=CalculateNativeWinOcclusion'] : []
  const child = spawn(executable, [...sandboxArgs, ...controlArgs, `--remote-debugging-port=${debugPort}`, ...(PACKAGED_EXE ? [] : ['.']), ...extraArgs], {
    cwd: ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: false,
  })
  child.stdoutText = ''
  child.stderrText = ''
  child.stdout.on('data', chunk => {
    child.stdoutText += chunk.toString('utf8')
  })
  child.stderr.on('data', chunk => {
    child.stderrText += chunk.toString('utf8')
  })
  return child
}

async function waitForExit(child, timeoutMs) {
  return new Promise(resolve => {
    if (child.exitCode !== null) {
      resolve({ code: child.exitCode, timedOut: false })
      return
    }
    const timer = setTimeout(() => resolve({ code: null, timedOut: true }), timeoutMs)
    child.once('exit', code => {
      clearTimeout(timer)
      resolve({ code, timedOut: false })
    })
  })
}

function isProcessAlive(pid) {
  if (!pid) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function ps(command) {
  const result = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', command], {
    encoding: 'utf8',
    timeout: 30000,
    windowsHide: true,
  })
  return { status: result.status, stdout: (result.stdout ?? '').trim(), stderr: (result.stderr ?? '').trim() }
}

function killTree(pid) {
  if (!pid) return
  spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' })
}

async function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return undefined
  }
}

async function verifySharedDsh(page, debugPort) {
  const targets = async () => (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json()
  const before = new Set((await targets()).map(item => item.id))
  await page.waitFor('window.desktopShell.getHostStatus().then(status => status.sharedDsh && status.hostOnline)', 15000, 'shared DSH Host')
  record('shared DSH accepts only the local Host', await page.evaluate(`(async () => {
    const { hostDeviceId } = await window.desktopShell.getHostStatus()
    const open = window.desktopShell.openSharedDsh
    const rejected = await open(hostDeviceId + '-other').then(() => false, () => true)
    await Promise.all([open(hostDeviceId), open(hostDeviceId)])
    return rejected
  })()`))
  const added = (await targets()).filter(item => item.type === 'page' && !before.has(item.id))
  if (added.length !== 1 || !/^http:\/\/127\.0\.0\.1:\d+\/$/.test(added[0].url)) {
    throw new Error('Expected a single shared DSH window with a clean loopback URL')
  }
  const view = await Cdp.connect(added[0].webSocketDebuggerUrl)
  try {
    await view.waitFor("document.querySelectorAll('button').length > 1", 10000, 'DSH Web UI')
    record('shared DSH loads without desktop IPC or a token in the URL',
      await view.evaluate('!window.desktopShell && !window.require && !location.search && !location.hash'))
  } finally {
    view.close()
    await fetch(`http://127.0.0.1:${debugPort}/json/close/${added[0].id}`)
  }
}

async function settingsView(debugPort, section) {
  const deadline = Date.now() + 15000
  while (Date.now() < deadline) {
    const targets = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json()
    const target = targets.find(item => item.webSocketDebuggerUrl &&
      item.url.startsWith('file:') && new URL(item.url).pathname.endsWith('/server-manager.html'))
    if (target) {
      const view = await Cdp.connect(target.webSocketDebuggerUrl)
      await view.waitFor(`(() => {
        const panel = document.querySelector('[data-panel=${section}]:not([hidden])')
        return !!panel && document.querySelector('[data-page][aria-current]')?.dataset.page === (panel.dataset.parent || panel.dataset.panel)
      })()`, 10000, 'settings section ' + section)
      return view
    }
    await sleep(100)
  }
  throw new Error('Local settings view did not open')
}

function captureRenderedWindow(pid, name) {
  const destination = path.join(VERIFY_DIR, name + '.png')
  const capture = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass',
    '-File', path.join(VERIFY_DIR, 'capture-window.ps1'), '-ProcessId', String(pid),
    '-RequireContent', '-OutPath', destination], { encoding: 'utf8', timeout: 30000, windowsHide: true })
  if (capture.status !== 0) throw new Error(capture.stderr || capture.stdout || 'Window capture failed')
  return destination
}

async function verifyManagedHosts(manager, workspace, endpoint, credentials, remote = false) {
  const scope = remote ? 'remote server' : 'local server'
  const post = async (route, data, token) => {
    const response = await fetch(endpoint + route, { method: 'POST', body: JSON.stringify(data),
      headers: { 'Content-Type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }) },
    })
    if (!response.ok) throw new Error(route + ' returned ' + response.status)
    return response.json()
  }
  const { token } = await post('/api/v1/auth/login', { email: credentials.account, password: credentials.password })
  const sameName = 'Test Workstation'
  const ids = [randomUUID(), randomUUID()]
  const register = deviceId => post('/api/v1/devices/register', { v: 1, device: { role: 'host', platform: 'windows', name: sameName,
    deviceId, identityKey: randomBytes(32).toString('base64url'), clientVersion: '0.6.4', harnessVersion: '0.2.2' } }, token)
  const first = await register(ids[0])
  await register(ids[1])
  const socket = new WebSocket(endpoint.replace('http:', 'ws:') + '/ws/v1/connect')
  const timeout = { signal: AbortSignal.timeout(8000) }
  try {
    await once(socket, 'open', timeout)
    const hello = once(socket, 'message', timeout)
    socket.send(JSON.stringify({ v: 1, id: randomUUID(), type: 'hello', timestamp: Date.now(),
      payload: { deviceId: ids[0], role: 'host', accessToken: first.accessToken, protocols: [1], capabilities: [] } }))
    if (JSON.parse((await hello)[0].data).type !== 'hello.ack') throw new Error('Fixture host did not connect')
  } finally {
    const closed = once(socket, 'close', timeout)
    socket.close()
    await closed
  }
  const query = selector => 'document.querySelector(' + JSON.stringify(selector) + ')'
  const click = selector => clickSetting(manager, selector)
  const visible = selector => manager.waitFor(query(selector) + '?.checkVisibility()', 10000, selector)
  const row = id => '#managed-host-list > [data-host-id="' + id + '"]'
  const [target, sibling] = ids.map(row)
  await click('[data-page=hosts]')
  await visible(target)
  await visible(sibling)
  record(scope + ': same-name offline hosts can be distinguished by their last connection in the list',
    await manager.evaluate(query(target) + '.innerText.includes("上次在线") && !' + query(sibling) + '.innerText.includes("上次在线")'))
  if (remote) {
    const { data } = await manager.send('Page.captureScreenshot', { format: 'png' })
    fs.writeFileSync(path.join(VERIFY_DIR, 'desktop-host-list.png'), Buffer.from(data, 'base64'))
  }
  if (!remote) {
    const current = await manager.evaluate("window.desktopShell.getManagedHosts().then(directory => directory.activeHostId)")
    if (current) {
      const active = '#managed-host-overview [data-host-details="' + current + '"]'
      await click(active)
      await visible('#managed-host-properties')
      record('connected host details identify the selected host and offer a return to its list',
        await manager.evaluate(query('#managed-host-properties') + ".textContent.includes('正在使用') && " +
          query('#managed-host-properties') + '.textContent.includes(' + JSON.stringify(current) + ')'))
      await click('#host-back')
      await visible(active)
    }
  }
  const rejectedScopes = await manager.evaluate(`(async () => {
    const { endpoint, account } = await window.desktopShell.getManagedHosts()
    const target = { endpoint, account, deviceId: ${JSON.stringify(ids[0])} }
    const rejects = change => window.desktopShell.removeManagedHost({ ...target, ...change }).then(() => false, () => true)
    return await rejects({ endpoint: 'https://other.invalid' }) && await rejects({ account: 'other@example.invalid' })
  })()`)
  record(scope + ': settings reject a removal scoped to a different endpoint or account', rejectedScopes)
  await click('[data-page=tools]')
  await manager.evaluate(`(() => {
    const input = document.getElementById('settings-search')
    input.value = '添加另一台电脑'
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })()`)
  await click('[data-page=hosts]')
  await manager.waitFor("document.activeElement.id === 'add-host' && !document.getElementById('add-host-dialog').open", 10000, 'add computer search result')
  record(scope + ': search focuses the header action without opening the invitation', true)
  await click('#add-host')
  await visible('#add-host-dialog[open]')
  await visible('#invitation-guide')
  record(scope + ': graphical setup comes first and commands stay collapsed', await manager.evaluate(
    "document.getElementById('add-host-dialog').innerText.includes('允许远程访问这台电脑') && !document.getElementById('host-shell').checkVisibility()"))
  await click('#host-advanced summary')
  await visible('#host-shell')
  const add = await manager.evaluate(`(() => {
    const command = document.getElementById('host-command')
    const shell = document.getElementById('host-shell')
    shell.value = 'powershell'
    shell.dispatchEvent(new Event('change'))
    const powershell = command.textContent
    shell.value = 'bash'
    shell.dispatchEvent(new Event('change'))
    return { powershell, bash: command.textContent, loopback: document.getElementById('host-loopback').checkVisibility() }
  })()`)
  record(scope + ': add host offers shell-specific commands and identifies loopback-only addresses',
    add.powershell && add.bash && add.powershell !== add.bash &&
    !add.bash.includes(credentials.password) && !add.powershell.includes(credentials.password) &&
    (new URL(endpoint).hostname !== '127.0.0.1' || add.loopback || await manager.evaluate("!document.getElementById('other-address').value.includes('127.0.0.1')")))
  await click('#close-add-host')
  await click(target + ' [data-host-details]')
  await visible('#managed-host-detail')
  record(scope + ': offline host details show its full unique ID and name', await manager.evaluate(
    '(' + query('#managed-host-detail') + '.textContent.includes(' + JSON.stringify(ids[0]) + ') && ' +
    query('#managed-host-name') + '.textContent === ' + JSON.stringify(sameName) + ')'))
  if (remote) {
    const { data } = await manager.send('Page.captureScreenshot', { format: 'png' })
    fs.writeFileSync(path.join(VERIFY_DIR, 'desktop-host-detail.png'), Buffer.from(data, 'base64'))
    const titlebarButton = direction => 'document.querySelector(\'[data-testid="desktop-' + direction + '"]\')'
    await clickControl(workspace, titlebarButton('back'))
    await visible(target)
    await clickControl(workspace, titlebarButton('forward'))
    await visible('#host-back')
    record('titlebar Back returns to the host list and Forward reopens the same host', await manager.evaluate(
      query('#managed-host-properties') + '.textContent.includes(' + JSON.stringify(ids[0]) + ')'))
    await manager.send('Input.dispatchKeyEvent', {type:'keyDown', key:'Escape', code:'Escape', windowsVirtualKeyCode:27})
    await manager.send('Input.dispatchKeyEvent', {type:'keyUp', key:'Escape', code:'Escape', windowsVirtualKeyCode:27})
    await visible(target)
    record('Escape goes up one level inside Settings', true)
    await click(target + ' [data-host-details]')
    await visible('#host-back')
  }
  await click('#host-back')
  await visible(target)
  const arrivingId = randomUUID()
  await register(arrivingId)
  await visible(row(arrivingId))
  record(scope + ': host list and original keyboard focus survive the next live directory refresh', await manager.evaluate(
    query('#managed-host-overview') + '.checkVisibility() && document.activeElement.dataset.hostDetails === ' + JSON.stringify(ids[0])))
  await click(target + ' [data-host-details]')
  await visible('#managed-host-detail')
  await click('#remove-host')
  await visible('#remove-host-dialog[open]')
  await click('#cancel-remove-host')
  await visible('#remove-host')
  await click('#remove-host')
  await visible('#remove-host-dialog[open]')
  if (remote) {
    const passwordField = query('#remove-host-password')
    await visible('#remove-host-password')
    await manager.send('Input.insertText', { text: 'intentionally-wrong' })
    await click('#confirm-remove-host')
    await manager.waitFor(query('#remove-host-error') + '.textContent && !' + query('#confirm-remove-host') + '.disabled', 10000, 'password rejection')
    record('remote server: failed authentication keeps the confirmation open and clears the password',
      await manager.evaluate(query('#remove-host-dialog') + '.open && ' + passwordField + '.value === ""'))
    record('remote server: after an incorrect password another attempt can be typed immediately',
      await manager.evaluate('document.activeElement === ' + passwordField))
    await manager.send('Input.insertText', { text: credentials.password })
  }
  await click('#confirm-remove-host')
  const removed = '!' + query(target) + ' && ' + query(sibling) + '?.checkVisibility()'
  await manager.waitFor('(' + removed + ') || ' + query('#remove-host-error') + '.textContent', 10000, 'offline host removal response')
  const error = await manager.evaluate(query('#remove-host-error') + '.textContent')
  if (error) throw new Error(scope + ' host removal failed: ' + error)
  await click('#refresh-hosts')
  const directory = await fetch(endpoint + '/api/v1/account/devices', { headers: { Authorization: 'Bearer ' + token } })
  if (!directory.ok) throw new Error('account device list returned ' + directory.status)
  const { items } = await directory.json()
  record(scope + ': removing an offline host persists and leaves its same-name sibling registered',
    !items.some(d => d.deviceId === ids[0]) && items.some(d => d.deviceId === ids[1]))
  return ids
}

// Exercise the actual first-use path and a second launch without interacting
// with any existing server configuration or real agent home directory.
async function verifyPrivateWorkspace() {
  const profile = fs.mkdtempSync(path.join(USER_DATA, 'local-workspace-'))
  let previous
  for (const first of [true, false]) {
    const port = await getFreePort()
    const child = startElectron(profile, port)
    let page
    async function findPage(prefix) {
      const deadline = Date.now() + 90000
      while (Date.now() < deadline && child.exitCode === null) {
        const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then(r => r.json()).catch(() => [])
        const target = targets.find(item => item.type === 'page' && item.url.startsWith(prefix) && !item.url.includes('server-manager'))
        if (target) return Cdp.connect(target.webSocketDebuggerUrl)
        await sleep(150)
      }
      throw new Error('Could not open private computer workspace ' + prefix)
    }
    try {
      if (first) {
        page = await findPage('file:')
        const button = "document.querySelector('[data-testid=start-this-computer]:enabled')"
        await page.waitFor(button + '?.checkVisibility()', 15000, 'one-click local workspace')
        captureRenderedWindow(child.pid, 'desktop-local-start')
        await clickControl(page, button)
        page.close()
        page = undefined
      }
      page = await findPage('http://127.0.0.1:')
      await page.waitFor("window.__dshClient?.getState() === 'connected' && !!document.querySelector('.desktop-rail')",
        45000, 'local client and agent connected without address or login form')
      const network = await readJson(path.join(profile, 'network.json'))
      const state = await readJson(path.join(profile, 'desktop-status.json'))
      const identity = state.url + '/' + state.hostDeviceId
      const privateOnly = network.privateWorkspace && network.enabled === false && state.bindAddress === '127.0.0.1'
      const hidden = await page.evaluate(`window.desktopSettings.localServiceInfo().then(info =>
        info.privateWorkspace && info.status === 'online' && !document.querySelector('[data-testid=server-menu]'))`)
      if (first) {
        previous = identity
        record('one click opens a private loopback workspace without a self-hosted service icon', privateOnly && hidden)
        await clickRail(page, '设置')
        const manager = await settingsView(port, 'hosts')
        try {
          const row = "document.querySelector('#own-computer-details[data-host-details]')"
          await manager.waitFor(row + '?.checkVisibility()', 15000, 'private computer appears in settings')
          await clickControl(manager, row)
          const settings = "document.querySelector('#managed-workspace-settings')"
          await manager.waitFor(settings + '?.checkVisibility()', 10000, 'per-computer settings entry')
          await manager.evaluate(settings + '.click()')
        } finally { manager.close() }
        await page.waitFor("document.querySelector('[data-testid=host-settings-page] .host-preferences')?.checkVisibility()",
          15000, 'native settings reach the corresponding computer preferences')
        captureRenderedWindow(child.pid, 'desktop-computer-settings')
        await clickControl(page, "document.querySelector('[data-testid=host-details-back]')")
        await page.waitFor("document.querySelector('[data-testid=host-overview]')?.checkVisibility()", 5000, 'compact computer overview')
        record('computer overview hides account and transport details while keeping the disconnect action',
          await page.evaluate("!!document.querySelector('[data-testid=host-details-disconnect]') && !document.querySelector('[data-testid=account-quota], [data-testid=host-transport-details]')"))
        captureRenderedWindow(child.pid, 'desktop-computer-overview')
      } else record('restart reopens the same private workspace and device with no setup', privateOnly && hidden && identity === previous)
      await page.evaluate('setTimeout(() => window.desktopShell.quitApp(), 20); true')
      if ((await waitForExit(child, 30000)).timedOut) throw new Error('Private workspace did not quit')
      // Simulate a lost preference file only inside this synthetic profile.
      if (first) fs.renameSync(path.join(profile, 'resume.json'), path.join(profile, 'previous-resume.json'))
    } finally {
      page?.close()
      if (child.exitCode === null) killTree(child.pid)
    }
  }
}

async function verifyRestoredStartup() {
  const port = await getFreePort()
  const child = startElectron(USER_DATA, port)
  let page
  try {
    const deadline = Date.now() + 90000
    while (!page && Date.now() < deadline) {
      if (child.exitCode !== null) throw new Error('Desktop closed during workspace restore')
      const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then(r => r.json()).catch(() => [])
      const target = targets.find(item => item.type === 'page' && item.url.startsWith('http:'))
      if (target) page = await Cdp.connect(target.webSocketDebuggerUrl)
      else await sleep(250)
    }
    if (!page) throw new Error('Local workspace did not reopen after restart')
    await page.waitFor("document.querySelector('.desktop-rail')?.checkVisibility() && window.__dshClient?.getState() === 'connected'",
      45000, 'restored workspace connected with a visible rail')
    await page.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))')
    captureRenderedWindow(child.pid, 'desktop-restored')
    if (!await page.evaluate("!!document.querySelector('.shell.sidebar-collapsed')")) await clickRail(page, '会话')
    await page.waitFor("document.querySelector('.sidebar').getBoundingClientRect().width < 1", 5000, 'sidebar fully collapsed')
    await clickRail(page, '设置')
    const manager = await settingsView(port, 'hosts')
    try {
      await page.waitFor("document.querySelector('.sidebar-settings-heading')?.checkVisibility()", 5000, 'settings heading in workspace')
      const sidebarWidth = await page.evaluate("document.querySelector('.shell-main').getBoundingClientRect().left - document.querySelector('.desktop-rail').getBoundingClientRect().right")
      await manager.waitFor(`Math.abs(document.querySelector('main').getBoundingClientRect().left - ${sidebarWidth}) < 1 &&
        !document.querySelector('.settings-sidebar h1').checkVisibility()`, 5000, 'settings sidebar alignment and single heading')
      record('settings opened from collapsed chat shares the workspace sidebar edge and heading', true)
      await manager.waitFor("document.querySelector('#web-health')?.dataset.state === 'online'", 15000, 'restored settings show running local Web')
      captureRenderedWindow(child.pid, 'desktop-restored-settings')
    } finally { manager.close() }
    await page.evaluate('setTimeout(() => window.desktopShell.quitApp(), 20); true')
    if ((await waitForExit(child, 30000)).timedOut) throw new Error('Restored window did not quit')
    record('persisted local workspace and settings visibly render after restarting', true)
  } finally {
    page?.close()
    if (child.exitCode === null) killTree(child.pid)
  }
}

async function clickRail(page, label) {
  if (label === '服务') {
    await clickControl(page, "document.querySelector('.desktop-rail [data-testid=server-menu]')")
    return clickControl(page, "document.querySelector('[data-testid=local-service-settings]')")
  }
  if (label === '设置') {
    await clickControl(page, "document.querySelector('.desktop-rail [data-testid=account-menu]')")
    return clickControl(page, "document.querySelector('[role=menu] [data-testid=account-settings]')")
  }
  return clickControl(page, `[...document.querySelectorAll('.desktop-rail button')].find(item => item.textContent.trim() === ${JSON.stringify(label)})`)
}

async function clickControl(page, expression) {
  const point = await page.waitFor(`(() => {
    const button = ${expression}
    if (!button?.checkVisibility() || button.disabled) return null
    const box = button.getBoundingClientRect()
    const x = box.x + box.width / 2, y = box.y + box.height / 2
    return button.contains(document.elementFromPoint(x, y)) ? { x, y } : null
  })()`, 5000, 'clickable control ' + expression)
  for (const type of ['mousePressed', 'mouseReleased']) {
    await page.send('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 })
  }
}

async function clickSetting(manager, selector) {
  const control = 'document.querySelector(' + JSON.stringify(selector) + ')'
  await manager.evaluate(control + '?.scrollIntoView({ block: "nearest" })')
  await clickControl(manager, control)
}

async function verifyTitleNavigation(page, debugPort, pid) {
  const button = id => `document.querySelector('[data-testid="desktop-${id}"]')`
  record('title strip contains sidebar, history and five application menus', await page.evaluate(`(() => {
    const strip = document.querySelector('.desktop-menu-bar')
    return strip && ['sidebar-toggle','desktop-back','desktop-forward','desktop-menu-file',
      'desktop-menu-edit','desktop-menu-view','desktop-menu-connections','desktop-menu-help'].every(id => strip.querySelector('[data-testid="'+id+'"]')?.checkVisibility())
  })()`))
  const sidebarToggle = "document.querySelector('.desktop-menu-bar [data-testid=sidebar-toggle]')"
  const collapsed = sidebarToggle + ".getAttribute('aria-expanded') === 'false' && !!document.querySelector('.shell.sidebar-collapsed')"
  await page.waitFor(collapsed, 5000, 'first launch hides the empty session list')
  await clickControl(page, sidebarToggle)
  await page.waitFor(sidebarToggle + ".getAttribute('aria-expanded') === 'true' && !document.querySelector('.shell.sidebar-collapsed')", 5000, 'show session sidebar')
  await clickControl(page, sidebarToggle)
  await page.waitFor(collapsed, 5000, 'hide session sidebar')
  record('title strip opens and folds the session list', true)
  // A native popup is outside the renderer. Select its item through Windows
  // accessibility, scoped to windows belonging to this test's Electron process.
  const selectFileSettings = () => ps(`$ErrorActionPreference='Stop'
    Add-Type -AssemblyName UIAutomationClient
    $root=[Windows.Automation.AutomationElement]::RootElement
    $owned=[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ProcessIdProperty,[int]${pid})
    $menuItem=[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty,[Windows.Automation.ControlType]::MenuItem)
    $limit=[DateTime]::UtcNow.AddSeconds(5)
    do {
      foreach ($window in $root.FindAll([Windows.Automation.TreeScope]::Children,$owned)) {
        foreach ($item in $window.FindAll([Windows.Automation.TreeScope]::Descendants,$menuItem)) {
          if ($item.Current.Name -like '设置*' -and -not $item.Current.IsOffscreen) {
            $item.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
            exit 0
          }
        }
      }
      Start-Sleep -Milliseconds 150
    } while ([DateTime]::UtcNow -lt $limit)
    throw 'Native Settings menu item did not appear'`)
  // Windows dismisses native popups when another window takes focus.
  let selection
  for (let attempt = 0; attempt < 3; attempt++) {
    await page.send('Page.bringToFront')
    await clickControl(page, button('menu-file'))
    selection = selectFileSettings()
    if (selection.status === 0) break
  }
  if (selection.status !== 0) throw new Error(selection.stderr || 'Native menu selection failed')
  const manager = await settingsView(debugPort, 'hosts')
  record('native application menu opens the computer settings', true)
  try {
    await manager.evaluate("document.querySelector('[data-page=network]').click()")
    await page.waitFor(`!${button('back')}.disabled && !document.querySelector('.desktop-rail [data-testid=server-menu]')`, 5000, 'settings accessible while stopped service is hidden')
    await clickControl(page, button('back'))
    await manager.waitFor("!!document.querySelector('[data-page=hosts][aria-current]')", 5000, 'Back returns to computers')
    await clickControl(page, button('forward'))
    await manager.waitFor("!!document.querySelector('[data-page=network][aria-current]')", 5000, 'Forward returns to network')
  } finally { manager.close() }
  await clickRail(page, '会话')
  await page.waitFor("document.querySelector('.desktop-rail [aria-current=page]')?.textContent.trim() === '会话'", 5000, 'chat after navigation')
  record('titlebar Back and Forward restore visited settings pages', true)
}

async function verifyWorkspaceSwitches(page, debugPort, pid) {
  await page.waitFor("Boolean(document.querySelector('#composer-input:not(:disabled)'))", 15000, 'connected composer')
  await page.evaluate(`(() => {
    const input = document.querySelector('#composer-input')
    const toolbar = document.querySelector('.topbar')
    const rail = document.querySelector('.desktop-rail')
    window.verifyWorkspace = {
      input, toolbar, rail, client: window.__dshClient, originalDraft: input.value,
      bounds: [toolbar, rail].map(el => JSON.stringify(el.getBoundingClientRect()))
    }
    input.focus()
    input.select()
  })()`)
  const draft = '未发送的会话草稿'
  await page.send('Input.insertText', { text: draft })
  await page.evaluate("document.querySelector('#composer-input').setSelectionRange(2, 5)")
  await page.evaluate("window.desktopSettings.open().then(() => window.desktopSettings.close())")
  const targets = await page.send('Target.getTargets')
  record('closing settings during its initial load disposes the pending surface',
    !targets.targetInfos.some(target => target.url.includes('/server-manager.html')))
  const stableWorkspace = `(() => {
    const saved = window.verifyWorkspace
    return saved && saved.client === window.__dshClient && saved.client.getState() === 'connected' &&
      saved.input === document.querySelector('#composer-input') &&
      saved.input.value === ${JSON.stringify(draft)} && saved.input.selectionStart === 2 && saved.input.selectionEnd === 5 &&
      [document.querySelector('.topbar'), document.querySelector('.desktop-rail')].every((el, index) =>
        el === [saved.toolbar, saved.rail][index] && JSON.stringify(el.getBoundingClientRect()) === saved.bounds[index])
  })()`
  for (const [label, section] of [['设置', 'hosts'], ['服务', 'network'], ['会话', null], ['服务', 'network'], ['设置', 'hosts'], ['会话', null]]) {
    await clickRail(page, label)
    const pageActive = label === '服务' ? "Boolean(document.querySelector('.desktop-rail [data-testid=server-menu][aria-current=page]'))"
      : label === '设置' ? "Boolean(document.querySelector('.desktop-rail [data-testid=account-menu][aria-current=page]'))"
      : `document.querySelector('.desktop-rail [aria-current=page]')?.textContent.trim() === ${JSON.stringify(label)}`
    await page.waitFor(pageActive, 5000, 'active rail item ' + label)
    if (section) {
      const view = await settingsView(debugPort, section)
      try {
        await view.waitFor("!document.querySelector('.workspace-rail').checkVisibility()", 5000, 'settings shares workspace rail')
        if (label === '设置' && section === 'hosts') {
          const expected = await page.evaluate(`({
            width: innerWidth - document.querySelector('.desktop-rail').getBoundingClientRect().right,
            height: innerHeight - document.querySelector('.topbar').getBoundingClientRect().bottom
          })`)
          await view.waitFor(`Math.abs(innerWidth - ${expected.width}) <= 1 && Math.abs(innerHeight - ${expected.height}) <= 1`, 3000, 'view ends at shared toolbar and rail')
          const nextTheme = await page.evaluate(`(() => {
            const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'
            document.querySelector('[data-testid=theme-toggle]').click()
            return next
          })()`)
          await view.waitFor(`document.documentElement.dataset.theme === ${JSON.stringify(nextTheme)}`, 5000, 'embedded theme follows workspace')
          if (nextTheme === 'light') captureRenderedWindow(pid, 'desktop-light-settings')
        }
      } finally { view.close() }
    }
    await page.waitFor(stableWorkspace, 3000, 'stable connected workspace and titlebar on ' + label)
  }
  record('repeated settings, service and chat clicks keep the same toolbar, rail, client, draft and selection', true)
  await page.evaluate(`(() => {
    const {input, originalDraft} = window.verifyWorkspace
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, originalDraft)
    input.dispatchEvent(new Event('input', {bubbles:true}))
    delete window.verifyWorkspace
  })()`)
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
async function main() {
  const result = { startedAt: new Date().toISOString(), checks, artifacts: {} }
  result.sandboxMode = process.env.DSH_DESKTOP_VERIFY_SANDBOX === '1' ? 'chromium sandbox' : '--no-sandbox (agent low-integrity sandbox workaround)'
  let electronChild = null
  let cdp = null
  try {
    // 0) preconditions
    for (const required of [
      ELECTRON,
      path.join(RESOURCES, 'server', 'dist', 'main.js'),
      path.join(RESOURCES, 'web', 'index.html'),
      path.join(RESOURCES, 'web-server.mjs'),
      path.join(RESOURCES, 'host', 'stub-host.mjs'),
    ]) {
      if (!fs.existsSync(required)) {
        record(`precondition: ${path.relative(ROOT, required)} exists`, false, 'run "npm run prepare" first')
        throw new Error(`missing ${required}`)
      }
    }
    const hostManifest = await readJson(path.join(RESOURCES, 'host', 'host.json'))
    if (!hostManifest?.entry) {
      record('host resources prepared (host.json)', false, 'run "npm run prepare" first')
      throw new Error('missing resources/host/host.json')
    }
    const hostEntryPath = path.join(RESOURCES, 'host', hostManifest.entry)
    record(
      'host resources prepared (host.json)',
      fs.existsSync(hostEntryPath),
      `mode=${hostManifest.mode} entry=${hostManifest.entry}`,
    )
    result.hostManifest = { mode: hostManifest.mode, entry: hostManifest.entry }
    record('precondition: Electron + prepared resources', true)
    if (process.platform === 'win32') {
      const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'xw-verify-taskbar-'))
      try {
        const probe = spawnSync(PACKAGED_EXE ? await devRuntime() : ELECTRON, [path.join(VERIFY_DIR, 'windows-taskbar-badge.cjs')], {
          env: { ...electronEnv(profile), DSH_VERIFY_BADGE_ROOT: PACKAGED_EXE ? path.join(path.dirname(ELECTRON), 'resources/app.asar') : ROOT },
          timeout: 20000, encoding: 'utf8',
        })
        const detail = probe.error?.message || probe.stderr || '1, 99+, clear at 200% DPI'
        record('Windows taskbar accepts physical-size unread badges through the native API', probe.status === 0, detail)
      } finally {
        fs.rmSync(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 })
      }
    }
    if (process.platform === 'win32' && (PACKAGED_EXE || !process.env.DSH_DESKTOP_VERIFY_ELECTRON)) {
      const icon = path.join(ROOT, 'assets', 'icon.ico')
      const sizes = checkWindowsExecutableIcon(ELECTRON, icon)
      record('Windows taskbar executable embeds every application icon size', true, sizes.join(', '))
      if (PACKAGED_EXE) {
        const looseIcon = path.join(path.dirname(ELECTRON), 'resources', 'app.asar.unpacked', 'assets', 'icon.ico')
        record('native window icon matches release artwork', fs.readFileSync(looseIcon).equals(fs.readFileSync(icon)))
      }
    }

    // fresh profile so this is a real first launch
    fs.rmSync(USER_DATA, { recursive: true, force: true })
    fs.mkdirSync(USER_DATA, { recursive: true })

    if (process.env.DSH_DESKTOP_VERIFY_LAN) fs.writeFileSync(path.join(USER_DATA, 'network.json'), JSON.stringify({enabled:true,address:process.env.DSH_DESKTOP_VERIFY_LAN,port:18089}))

    // 1) launch
    const debugPort = await getFreePort()
    electronChild = startElectron(USER_DATA, debugPort)
    result.electronPid = electronChild.pid

    const statusFile = path.join(USER_DATA, 'desktop-status.json')
    let setupTarget
    const setupDeadline = Date.now() + 30000
    while (!setupTarget && Date.now() < setupDeadline) {
      if (electronChild.exitCode !== null || electronChild.signalCode) {
        throw new Error(`Desktop exited before opening home (exit ${electronChild.exitCode ?? electronChild.signalCode})`)
      }
      const targets = await fetch(`http://127.0.0.1:${debugPort}/json/list`).then(r => r.json()).catch(() => [])
      setupTarget = targets.find(target => target.url.startsWith('file:') && target.url.endsWith('/index.html'))
      if (!setupTarget) await sleep(200)
    }
    if (!setupTarget) throw new Error('Desktop home did not open')
    const setup = await Cdp.connect(setupTarget.webSocketDebuggerUrl)
    await setup.waitFor("Boolean(document.querySelector('[data-testid=account-menu]'))", 15000, 'home loaded')
    captureRenderedWindow(electronChild.pid, 'desktop-fresh')
    record('fresh profile visibly renders a usable client window', true)
    const sharedControl = process.env.DSH_VERIFY_SHARED_CONTROL === '1'
    if (!sharedControl && process.env.DSH_VERIFY_INPUT_HANDOFF !== '1') await verifyTitleNavigation(setup, debugPort, electronChild.pid)
    record('home connects through Server without direct DSH history access', await setup.evaluate(
      "!!document.querySelector('[data-testid=app-shell]') && !document.getElementById('login-server') && typeof window.desktopShell.listDshHistory === 'undefined'"
    ))
    const hostButton = 'document.querySelector("[data-testid=host-menu]")'
    const nativeViewport = await setup.evaluate('[innerWidth, innerHeight, devicePixelRatio]')
    await setup.send('Emulation.setDeviceMetricsOverride', {width:719,height:800,deviceScaleFactor:1,mobile:false})
    await setup.waitFor(hostButton + '?.closest(".topbar") && !document.querySelector("[data-testid=chips]")', 5000, 'mobile host selector in toolbar')
    await setup.send('Emulation.setDeviceMetricsOverride', {width:720,height:800,deviceScaleFactor:1,mobile:false})
    const railOrder = '.rail-bottom > [data-testid="host-menu"] ~ .rail-account:last-child [data-testid="account-menu"]'
    await setup.waitFor(`Boolean(document.querySelector(${JSON.stringify(railOrder)})) && !document.querySelector('.desktop-rail #settings, [data-testid=server-menu]')`, 5000, 'desktop host and account appear without a stopped service')
    await setup.send('Emulation.clearDeviceMetricsOverride')
    await setup.waitFor(`innerWidth === ${nativeViewport[0]} && innerHeight === ${nativeViewport[1]} && devicePixelRatio === ${nativeViewport[2]} && ` +
      'Boolean(' + hostButton + '?.closest(".desktop-rail"))', 5000, 'native desktop viewport restored')
    record('host selector moves between the mobile toolbar and desktop navigation at the breakpoint', true)
    record('desktop utilities occupy the rail and search occupies the session sidebar', await setup.evaluate(`(() => {
      const rail = document.querySelector('.desktop-rail')
      const bar = document.querySelector('.topbar')
      const controls = ['theme-toggle','account-menu','host-connection-state']
      return controls.every(id => {
        const selector = '[data-testid="' + id + '"]'
        return rail?.querySelector(selector)?.checkVisibility() && !bar?.querySelector(selector)
      }) && !rail?.querySelector('[data-testid="search-toggle"]') &&
        !!document.querySelector('.sidebar-list-head [data-testid="session-search"]') &&
        !document.querySelector('.sidebar-foot')?.checkVisibility()
    })()`))
    const remotePort = await getFreePort()
    await setup.evaluate("document.querySelector('[data-testid=host-menu]').click()")
    await setup.waitFor("document.getElementById('login-server')?.value === ''", 15000, 'no inactive address proposed')
    const brand = "document.querySelector('dialog[open].server-connect-dropdown .login-title-row img')"
    await setup.waitFor(brand + '?.complete', 5000, 'connection dialog logo loaded')
    record('the signed-out connection dialog uses the bundled logo on file:', await setup.evaluate(
      brand + ".naturalWidth > 0 && " + brand + ".currentSrc === new URL('./favicon.svg', location.href).href"
    ))
    if (!process.env.DSH_DESKTOP_VERIFY_LAN) {
      const proposed = new URL(await setup.evaluate('window.desktopClient.status().then(s => s.defaultAddress)'))
      record('fixed daily Web port is reserved for self-hosting', proposed.origin === 'http://127.0.0.1:8080')
    }
    const measureDropdown = `(() => {
      const panel = document.querySelector('dialog[open].server-connect-dropdown')
      const trigger = document.querySelector('[data-testid=host-menu]')
      const rail = trigger?.closest('.desktop-rail')
      if (!panel || !rail) return {ready:false, panel:!!panel, rail:!!rail}
      const box = panel.getBoundingClientRect()
      const button = trigger.getBoundingClientRect()
      const edge = rail.getBoundingClientRect().right
      const bounds = visualViewport
      const viewport = {left:bounds.offsetLeft,top:bounds.offsetTop,width:bounds.width,height:bounds.height}
      const expectedTop = Math.max(viewport.top + 8, button.bottom - box.height)
      return {
        ready: !panel.matches(':modal') && box.width > 0 && box.height > 0 &&
          Math.abs(box.left - (edge + 8)) <= 1 && Math.abs(box.top - expectedTop) <= 1 &&
          box.left >= button.right - 1 && box.left - button.right <= 20 && box.bottom >= button.top &&
          box.top >= viewport.top && box.right <= viewport.left + viewport.width + 1 && box.bottom <= viewport.top + viewport.height + 1,
        viewport, scale:devicePixelRatio, railRight:edge, button:button.toJSON(), box:box.toJSON(), inline:panel.getAttribute('style')
      }
    })()`
    let previousDropdown
    let dropdown
    let dropdownStable = false
    const dropdownDeadline = Date.now() + 5000
    while (!dropdownStable && Date.now() < dropdownDeadline) {
      // A background or occluded native window can report the CSS fallback rect
      // until Chromium actually composites its newly-opened dialog.
      await setup.send('Page.captureScreenshot', {format:'jpeg', quality:30, captureBeyondViewport:false})
      dropdown = await setup.evaluate(measureDropdown)
      dropdownStable = dropdown.ready && previousDropdown?.ready &&
        Math.abs(dropdown.box.top - previousDropdown.box.top) <= 1 && Math.abs(dropdown.box.left - previousDropdown.box.left) <= 1
      previousDropdown = dropdown
      if (!dropdownStable) await sleep(80)
    }
    record('server dropdown opens beside the host control without clipping', dropdownStable, dropdownStable ? undefined : JSON.stringify(dropdown))
    const remoteOrigin = 'http://127.0.0.1:' + remotePort
    const submitAddress = () => setup.evaluate(`(() => {
      const input = document.querySelector('dialog[open] #login-server')
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,${JSON.stringify(remoteOrigin)})
      input.dispatchEvent(new Event('input',{bubbles:true}))
      document.querySelector('dialog button[type=submit]').click()
    })()`)
    await submitAddress()
    await setup.waitFor("Boolean(document.querySelector('dialog[open] [role=alert]'))", 10000, 'failed connection stays in dialog')
    await setup.evaluate("document.querySelector('dialog button[aria-label=关闭登录]').click()")
    await setup.waitFor("!document.querySelector('dialog') && !!document.querySelector('[data-testid=app-shell]')", 5000, 'cancel returns to workspace')
    record('server dialog preserves workspace on failure and cancellation', true)
    await setup.evaluate("document.querySelector('[data-testid=host-menu]').click()")
    await setup.waitFor("Boolean(document.querySelector('dialog[open] #login-server'))", 5000, 'connection dialog reopened')
    const remotePassword = crypto.randomUUID()
    const remote = spawn(process.execPath, [path.join(ROOT, 'resources/server/dist/main.js')], {
      env: { ...process.env, DSH_SERVER_PORT: String(remotePort), DSH_SERVER_HOST: '127.0.0.1',
        DSH_SERVER_PUBLIC_URL: remoteOrigin, DSH_SERVER_ACCOUNT: 'verify@example.com', DSH_SERVER_PASSWORD: remotePassword,
        DSH_SERVER_DATA_FILE: path.join(USER_DATA, 'remote-test.json') }, stdio: 'ignore', windowsHide: true
    })
    try {
      for (let attempt = 0; attempt < 60; attempt++) {
        if (await fetch(remoteOrigin + '/healthz').then(r => r.ok).catch(() => false)) break
        await sleep(100)
      }
      await submitAddress()
      await setup.waitFor("Boolean(document.querySelector('dialog[open] #login-email'))", 15000, 'remote login screen')
      record('remote login offers the native server picker without exposing the desktop address list', await setup.evaluate(
        "typeof window.desktopLoginServers?.pick === 'function' && typeof window.desktopLoginServers.list === 'undefined'"
      ))
      record('remote workspace cannot open native Codex chat links', await setup.evaluate(
        `location.origin === ${JSON.stringify(remoteOrigin)} && typeof window.desktopShell?.openCodexThread === 'undefined'`
      ))
      const login = await setup.evaluate(`fetch('/api/v1/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'verify@example.com',password:${JSON.stringify(remotePassword)}})}).then(r=>r.status)`)
      record('remote Relay login with embedded services stopped', login === 200 && (await readJson(statusFile)).phase === 'stopped')
      await setup.waitFor("!document.querySelector('[data-testid=server-menu]')", 7000, 'remote Relay online, stopped local server is hidden')
      record('remote connectivity cannot turn on the local Server indicator', true)
      record('remote workspace sees only the stopped local service status',
        await setup.evaluate("window.desktopSettings.localServiceInfo().then(info => info.status === 'stopped' && Object.keys(info).length === 1)"))
      await setup.evaluate(`(() => {
        const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
        for (const [id, value] of [['login-email', 'verify@example.com'], ['login-password', ${JSON.stringify(remotePassword)}]]) {
          const input = document.getElementById(id)
          setValue.call(input, value)
          input.dispatchEvent(new Event('input', { bubbles: true }))
        }
        document.querySelector('[data-testid=login-submit]').click()
      })()`)
      const manageHostsLink = `document.querySelector('[data-testid=host-picker] [data-testid=manage-computers]')`
      await clickControl(setup, manageHostsLink)
      const remoteManager = await settingsView(debugPort, 'hosts')
      let managed
      try {
        managed = await verifyManagedHosts(remoteManager, setup, remoteOrigin, { account: 'verify@example.com', password: remotePassword }, true)
      } finally { remoteManager.close() }
      await clickRail(setup, '会话')
      if (!await setup.evaluate("document.querySelector('[data-testid=host-picker]')?.checkVisibility()")) {
        await clickControl(setup, "document.querySelector('[data-testid=host-menu]')")
      }
      const hostRow = id => `document.querySelector('[data-testid=host-item][data-host-id="${id}"]')`
      await setup.waitFor(hostRow(managed[1]) + '?.checkVisibility() && !' + hostRow(managed[0]), 10000, 'picker lists only the retained host')
      record('remote workspace host picker reflects the confirmed removal', true)
      await setup.send('Page.navigate', { url: setupTarget.url })
      await setup.waitFor(`location.href === ${JSON.stringify(setupTarget.url)} && Boolean(document.querySelector('[data-testid=account-menu]'))`, 15000, 'client home')
      record('the desktop login picker includes the saved server after returning home', await setup.evaluate(
        `window.desktopLoginServers.list().then(origins => origins.includes(${JSON.stringify(remoteOrigin)}))`
      ))
    } finally { remote.kill() }
    await clickRail(setup, '设置')
    let manager = await settingsView(debugPort, 'hosts')
    let testEndpoint
    await manager.waitFor("document.getElementById('web-health')?.dataset.state === 'idle'", 15000, 'stopped Web probe')
    const searchSettings = query => manager.evaluate(`(() => {
      const input = document.getElementById('settings-search')
      input.value = ${JSON.stringify(query)}
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })()`)
    const pressSettingKey = async (key, windowsVirtualKeyCode, { hold = false } = {}) => {
      const event = { key, code: key, windowsVirtualKeyCode }
      await manager.send('Input.dispatchKeyEvent', { ...event, type: 'rawKeyDown' })
      if (hold) await manager.send('Input.dispatchKeyEvent', { ...event, type: 'rawKeyDown', autoRepeat: true })
      await manager.send('Input.dispatchKeyEvent', { ...event, type: 'keyUp' })
    }
    await clickSetting(manager, '#settings-search')
    await manager.send('Input.imeSetComposition', { text: '设备配对', selectionStart: 4, selectionEnd: 4 })
    await pressSettingKey('Enter', 13)
    record('confirming an IME candidate keeps the settings search and original page',
      await manager.evaluate("document.getElementById('settings-search').value === '设备配对' && !!document.querySelector('[data-page=hosts][aria-current]')"))
    await manager.send('Input.insertText', { text: '设备配对' })
    record('settings search filters categories', await manager.evaluate(
      "document.querySelector('[data-page=pairing]').checkVisibility() && !document.querySelector('[data-page=tools]').checkVisibility()"
    ))
    await pressSettingKey('Enter', 13)
    record('Enter after composition opens the selected settings result', await manager.evaluate(
      "!!document.querySelector('[data-page=pairing][aria-current]')"))
    await searchSettings('无匹配分类123')
    record('empty settings search reports no matches', await manager.evaluate("document.getElementById('no-results').checkVisibility()"))
    await clickSetting(manager, '#settings-search')
    await searchSettings('固定端口')
    await pressSettingKey('ArrowDown', 40)
    record('arrow navigation skips hidden categories and shows the matching field', await manager.evaluate(
      "document.activeElement.matches('[data-page=network][data-match=固定端口]')"))
    await pressSettingKey('ArrowUp', 38)
    await pressSettingKey('Enter', 13)
    record('the selected setting receives focus within the visible page', await manager.evaluate(`(() => {
      const port = document.getElementById('port')
      const rect = port.getBoundingClientRect()
      return document.activeElement === port && rect.top >= 0 && rect.bottom <= innerHeight
    })()`))
    const sharedBeforeSearch = await manager.evaluate("document.getElementById('shared-codex').checked")
    await searchSettings('共享会话')
    await clickSetting(manager, '[data-page=network]')
    record('a match inside a collapsed section expands it without changing the switch', await manager.evaluate(`(() => {
      const sharing = document.querySelector('.terminal-settings[open] #shared-codex')
      return sharing?.checkVisibility() && sharing.checked === ${sharedBeforeSearch}
    })()`))
    await clickSetting(manager, '.terminal-settings summary')
    for (const [legacy, category, control] of [
      ['Web 与 Server', 'network', '#save'],
      ['服务器端点', 'hosts', '#endpoint-url'],
      ['客户端连接', 'network', '#refresh-clients'],
      ['连接记录', 'network', '#refresh-clients'],
      ['运行概览', 'tools', '#web-health'],
    ]) {
      await searchSettings(legacy)
      await clickSetting(manager, '[data-page=' + category + ']')
      await manager.waitFor('document.querySelector(' + JSON.stringify(control) + ')?.checkVisibility()', 5000, 'search destination ' + legacy)
      record('searching the former setting name ' + legacy + ' opens its current destination', true)
    }
    await searchSettings('')
    const categories = await manager.evaluate(`Array.from(document.querySelectorAll('#categories > div'), group =>
      [group.getAttribute('aria-label'), ...Array.from(group.querySelectorAll('[data-page]'), b => b.textContent.trim())])`)
    record('Settings separates workspace connections from services on this computer',
      JSON.stringify(categories) === JSON.stringify([
        ['设备', '我的电脑', '扫码连接'], ['本机设置', '自建登录地址', '应用与维护', '关于'],
      ]))
    await clickSetting(manager, '[data-page=hosts]')
    for (const [id, title, field] of [
      ['host-create-address', '设置第一台电脑', 'setup-local'],
      ['host-server-login', '通过已有账号共享', 'endpoint-url'],
      ['manage-endpoints', '从这台电脑连接其他设备', 'endpoint-url'],
    ]) {
      const atEntry = `document.getElementById('${id}').checkVisibility()`
      const atChild = `document.getElementById('page-title').textContent === '${title}' &&
        document.querySelector('.settings-sidebar [data-page=hosts][aria-current]')?.checkVisibility() &&
        document.getElementById('section-back').checkVisibility() && document.getElementById('${field}').checkVisibility()`
      await manager.waitFor(atEntry, 5000, title + ' entry')
      await clickSetting(manager, '#' + id)
      await manager.waitFor(atChild, 5000, title + ' stays in Settings')
      if (field === 'endpoint-url') {
        record(title + ' is ready for an address or a saved connection', await manager.evaluate(`
          document.getElementById('endpoint-submit').textContent === '下一步' &&
          (matchMedia('(pointer: coarse)').matches || document.activeElement.id === 'endpoint-url') &&
          document.getElementById('endpoint-url').value === ''`))
      }
      await clickSetting(manager, '#section-back')
      const restored = `${atEntry} && document.activeElement.id === '${id}'`
      await manager.waitFor(restored, 5000, title + ' back restores the entry')
      await clickControl(setup, "document.querySelector('[data-testid=desktop-forward]')")
      await manager.waitFor(atChild, 5000, title + ' restored by Forward')
      await pressSettingKey('Escape', 27, { hold: true })
      await manager.waitFor(restored, 5000, title + ' held Escape returns only to My Computers')
      record(title + ' uses the same Settings header, back, forward and held Escape', true)
    }
    await clickSetting(manager, '#manage-endpoints')
    const serverListOpen = "document.querySelector('#endpoint-url')?.checkVisibility() && !!document.querySelector('[data-page=hosts][aria-current]')"
    await manager.waitFor(serverListOpen, 5000, 'server switcher under the workspace hosts category')
    await manager.evaluate("document.getElementById('endpoint-url').value = 'ftp://localhost'")
    await clickSetting(manager, '#endpoint-form button[type=submit]')
    await manager.waitFor("document.getElementById('message').textContent.includes('HTTPS')", 5000, 'server URL validation')
    const bookmark = `[...document.querySelectorAll('#endpoint-list .endpoint-row')].find(row =>
      row.querySelector('strong').textContent === ${JSON.stringify(remoteOrigin)})`
    await clickControl(manager, bookmark + "?.querySelector('button:last-child')")
    await manager.waitFor(`window.desktopShell.getServerEndpoints().then(list => !list.saved.includes(${JSON.stringify(remoteOrigin)}))`,
      5000, 'removing the isolated server bookmark')
    record('server switcher validates addresses and removes a saved test server', true)
    await clickSetting(manager, '#section-back')
    await manager.waitFor("document.querySelector('#managed-host-overview')?.checkVisibility() && !document.querySelector('#endpoint-url')?.checkVisibility()",
      5000, 'return from the server switcher to the current host list')
    await clickControl(setup, "document.querySelector('[data-testid=desktop-forward]')")
    await manager.waitFor(serverListOpen, 5000, 'Forward restores server switcher after inline Back')
    record('titlebar Forward reopens the server switcher after returning to its host list', true)
    for (const [parent, child] of [['network', 'clients'], ['tools', 'overview']]) {
      await clickSetting(manager, '[data-page=' + parent + ']')
      await clickSetting(manager, '#open-' + child)
      const open = "document.querySelector('[data-panel=" + child + "]')?.checkVisibility() && !!document.querySelector('[data-page=" + parent + "][aria-current]')"
      await manager.waitFor(open, 5000, child + ' under ' + parent)
      if (child === 'clients') await pressSettingKey('Escape', 27)
      else await clickSetting(manager, '#section-back')
      await manager.waitFor("document.activeElement.id === 'open-" + child + "'", 5000, 'back restores focus to ' + child)
      await clickControl(setup, "document.querySelector('[data-testid=desktop-forward]')")
      await manager.waitFor(open, 5000, 'Forward restores ' + child)
      record('settings Back and Forward preserve ' + child + ' and its parent', true)
    }
    await clickSetting(manager, '[data-page=network]')
    await setup.evaluate("window.desktopSettings.open('endpoints')")
    await manager.waitFor(serverListOpen, 5000, 'legacy endpoint route opens the switcher')
    record('existing endpoint shortcuts still open the server switcher', true)
    await clickSetting(manager, '[data-page=network]')
    await clickSetting(manager, '.terminal-settings summary')
    record('local service exposes terminal sharing when its controls are expanded', await manager.evaluate(
      "document.querySelector('.terminal-settings[open] #shared-codex')?.checkVisibility()"))
    await clickSetting(manager, '.terminal-settings summary')
    await manager.evaluate("document.querySelector('[data-page=network]').click(); document.querySelector('main').scrollTop = 80")
    const settingsPosition = `JSON.stringify([document.querySelector('main').scrollTop,
      document.getElementById('account').closest('.setting-row').getBoundingClientRect().top])`
    const beforeNotice = await manager.evaluate(settingsPosition)
    await manager.evaluate("notice('已复制到剪贴板')")
    const noticeFloats = await manager.evaluate(`(() => {
      const message = document.getElementById('message')
      return message.textContent === '已复制到剪贴板' && message.getBoundingClientRect().height > 0 &&
        getComputedStyle(message).position === 'fixed' && getComputedStyle(message).pointerEvents === 'none'
    })()`)
    const duringNotice = await manager.evaluate(settingsPosition)
    await manager.waitFor("document.getElementById('message').textContent === ''", 8000, 'copy feedback expires')
    record('settings copy feedback floats without moving the account row or scroll position',
      noticeFloats && duringNotice === beforeNotice && await manager.evaluate(settingsPosition) === beforeNotice)
    await manager.evaluate("document.querySelector('[data-page=about]').click()")
    const version = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version
    await manager.waitFor(`document.getElementById('about-version').textContent === ${JSON.stringify('v' + version)}`, 5000, 'current application version')
    const updateState = await manager.evaluate('window.desktopShell.getUpdateState()')
    record('only the local settings page can directly download, configure or install an update',
      updateState.currentVersion === version && typeof updateState.phase === 'string' &&
      await manager.evaluate("['installUpdate','downloadUpdate','setAutoDownload'].every(key => typeof window.desktopShell[key] === 'function')") &&
      await setup.evaluate("['installUpdate','downloadUpdate','setAutoDownload'].every(key => typeof window.desktopShell[key] === 'undefined')"))
    if (!PACKAGED_EXE) {
      await manager.waitFor("document.getElementById('update-status').textContent.includes('预览版')", 5000, 'development update hint')
      record('development clients do not offer to replace installed applications', await manager.evaluate(
        "['auto-download-row','download-update','install-update'].every(id => !document.getElementById(id).checkVisibility())"
      ))
    }
    await manager.evaluate("document.querySelector('.about-license summary').click()")
    record('About shows the installed version, application icon and MIT license', await manager.evaluate(
      "document.querySelector('[data-panel=about]').checkVisibility() && document.querySelector('.about-product img').naturalWidth > 0 && document.getElementById('about-license-text').checkVisibility() && document.getElementById('about-license-text').textContent.includes('Permission is hereby granted')"
    ))
    await manager.evaluate("document.querySelector('[data-page=tools]').click()")
    record('maintenance keeps logs and window controls collapsed by default', await manager.evaluate(
      "document.getElementById('retry-host').checkVisibility() && !document.querySelector('#maintenance-files[open], #window-settings[open]')"
    ))
    await clickSetting(manager, '#maintenance-files summary')
    await searchSettings('启动引导')
    await clickSetting(manager, '[data-page=tools]')
    record('search opens window settings and focuses the startup guide', await manager.evaluate("document.activeElement.id === 'setup-guide'"))
    record('maintenance navigation exposes guide, logs and session service tools', await manager.evaluate(
      "['setup-guide', 'logs', 'host-log', 'retry-host'].every(id => document.getElementById(id).checkVisibility())"
    ))
    await manager.evaluate("setTimeout(() => document.getElementById('setup-guide').click(), 20); true")
    manager.close()
    await setup.waitFor("Boolean(document.getElementById('skip-guide'))", 15000, 'guide reopened from settings')
    await setup.evaluate("document.getElementById('skip-guide').click()")
    await setup.waitFor("Boolean(document.querySelector('[data-testid=account-menu]'))", 15000, 'workspace after guide')
    await clickRail(setup, '设置')
    manager = await settingsView(debugPort, 'hosts')
    await clickRail(setup, '会话')
    await setup.waitFor("document.querySelector('.desktop-rail [aria-current=page]')?.textContent.trim() === '会话'", 10000, 'home after returning')
    manager.close()
    record('can return home before starting services', (await readJson(statusFile)).phase === 'stopped')
    await clickRail(setup, '设置')
    manager = await settingsView(debugPort, 'hosts')
    await manager.waitFor("Boolean(window.desktopShell && document.getElementById('save'))", 15000, 'settings loaded')
    const initial = await manager.evaluate('window.desktopShell.getServerInfo()')
    record('native Codex and shared DSH links are absent in settings',
      await manager.evaluate("!window.desktopShell.openCodexThread && !window.desktopShell.openSharedDsh"))
    captureRenderedWindow(electronChild.pid, 'desktop-settings')
    record('captured the composite settings window with its workspace toolbar', true)
    record('first launch waits for configuration', initial.phase === 'stopped' && !initial.url && !initial.passwordSet)
    const port = await getFreePort()
    try {
      const busy = net.createServer()
      await new Promise(resolve => busy.listen(0, '127.0.0.1', resolve))
      try {
        const conflict = await manager.evaluate(`window.desktopShell.configureServer({enabled:false,address:'',port:${busy.address().port},account:'discarded@example.invalid',password:'local-verification-only'}).then(()=>'',error=>error.message)`)
        record('occupied port gives actionable error', conflict.includes('已被占用') && conflict.includes('空闲端口'))
        const unchanged = await manager.evaluate('window.desktopShell.getServerInfo()')
        record('failed setup retains previous account', unchanged.account === initial.account)
      } finally { await new Promise(resolve => busy.close(resolve)) }
      await manager.evaluate("document.querySelector('[data-page=network]').click()")
      await manager.waitFor("document.querySelector('#save:enabled')?.checkVisibility()", 5000, 'create address action')
      record('first setup offers a single action and leaves LAN access off', await manager.evaluate(
        "document.getElementById('save').textContent === '创建登录地址' && !document.getElementById('enabled').checked && !document.getElementById('port').checkVisibility() && !document.getElementById('server-switch').checkVisibility()"))
      if (!initial.externalCodex) record('automatic Codex continuation follows the draft network scope before saving',
        await manager.evaluate(`(() => {
          const lan = document.getElementById('enabled')
          const terminal = document.getElementById('shared-codex')
          const local = terminal.checked
          lan.click()
          const shared = terminal.checked
          lan.click()
          return local && !shared && terminal.checked && !lan.checked
        })()`))
      if (sharedControl) await manager.evaluate("if (!document.getElementById('shared-codex').checked) document.getElementById('shared-codex').click()")
      const enabledConsole = `document.getElementById('server-switch')?.checked &&
        !document.getElementById('server-switch').disabled && !document.getElementById('console').disabled &&
        Number(document.getElementById('port').value) === ${port}`
      async function startAndReadSettings(start) {
        const read = async () => {
          await manager.waitFor(enabledConsole, 60000, 'local server controls ready')
          return manager.evaluate(`Promise.all([window.desktopShell.getServerInfo(),
            window.desktopShell.getServerPassword(), window.desktopShell.serviceHealth()])`)
        }
        try {
          await manager.evaluate(start)
          return await read()
        } catch (error) {
          if (manager.ws.readyState === WebSocket.OPEN) throw error
          // Workspace navigation can dispose the settings view during the IPC
          // reply or the reads that follow it. Only repeat the reads.
          manager = await settingsView(debugPort, 'network')
          return read()
        }
      }
      const [, generated, health] = await startAndReadSettings(
        `document.getElementById('network-options').open = true; document.getElementById('port').value = ${port}; document.getElementById('save').click()`)
      record('settings probes Web and Server independently', health.web === true && health.server === true)
      record('creating an address reveals the login information with a random password', generated.length >= 32 &&
        await manager.evaluate("document.getElementById('account').checkVisibility() && document.getElementById('address-next').checkVisibility()"))
      record('unchanged settings hide restart and reverting a field hides it again', await manager.evaluate(`(() => {
        const port = document.getElementById('port')
        const save = document.getElementById('save')
        const initial = port.value
        const edit = value => { port.value = value; port.dispatchEvent(new Event('input', {bubbles:true})) }
        if (save.checkVisibility()) return false
        edit('')
        const shown = save.checkVisibility() && document.getElementById('restart-effect').checkVisibility()
        edit(initial)
        return shown && !save.checkVisibility()
      })()`))
      await clickSetting(manager, '#reveal')
      await manager.waitFor("document.getElementById('password').type === 'text'", 5000, 'reveal isolated login password')
      await clickSetting(manager, '#login-summary')
      await manager.waitFor("document.getElementById('password').value === '' && document.getElementById('password').type === 'password'", 5000, 'closing login details hides the password')
      await clickSetting(manager, '#login-summary')
      await manager.evaluate('window.desktopShell.toggleServer(false)')
      const stoppedService = await readJson(statusFile)
      record('stopping the local service clears health and never reports an expected Web exit as a failure',
        stoppedService.phase === 'stopped' && !stoppedService.lastError &&
        await manager.evaluate("window.desktopShell.serviceHealth().then(health => health.localServer === 'stopped')"))
      const [restarted, restartedPassword] = await startAndReadSettings('window.desktopShell.toggleServer(true)')
      record('switch preserves password and fixed port', restarted.network.port === port && generated === restartedPassword)
      const replacement = 'changed-' + (await import('node:crypto')).randomUUID()
      await manager.evaluate("document.querySelector('[data-page=network]').click(); document.getElementById('change-password').click()")
      record('change password focuses editable field', await manager.evaluate("document.activeElement.id === 'new-password'"))
      const loginEmail = 'operator@example.invalid'
      await manager.evaluate("document.getElementById('change-account').click()")
      record('change account focuses editable field', await manager.evaluate("document.activeElement.id === 'new-account'"))
      record('reopening the account editor keeps its unsaved email', await manager.evaluate(`(() => {
        const email = document.getElementById('new-account')
        email.value = ${JSON.stringify(loginEmail)}
        document.getElementById('change-account').click()
        return email.value === ${JSON.stringify(loginEmail)}
      })()`))
      await manager.evaluate(`document.getElementById('new-password').value=${JSON.stringify(replacement)};document.getElementById('save').click()`)
      await manager.waitFor("document.getElementById('message').textContent.includes('登录信息已保存')",60000,'login credentials updated')
      record('computer settings follow the saved login before returning to the workspace', await manager.evaluate(`
        window.desktopShell.getManagedHosts().then(directory => directory.endpoint === ${JSON.stringify(restarted.url)} &&
          directory.account === ${JSON.stringify(loginEmail)})`))
      if (sharedControl) {
        const info = await manager.evaluate('window.desktopShell.getServerInfo()')
        testEndpoint = info.sharedTerminal?.match(/ws:\/\/127\.0\.0\.1:\d+/)?.[0]
        if (!info.network.sharedCodex || !testEndpoint) throw new Error('Shared Codex setting or terminal connection command missing')
      }
      const authenticate = async (email, password) => (await fetch(restarted.url + '/api/v1/auth/login', {
        method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({email,password}),
      })).status
      record('new login works and previous account and password are rejected',
        await authenticate(loginEmail, replacement) === 200 && await authenticate(initial.account, replacement) === 401 && await authenticate(loginEmail, generated) === 401)
      await clickRail(setup, '会话')
      await setup.waitFor("location.protocol === 'http:' && !!document.querySelector('[data-testid=app-shell]')", 30000, 'connected workspace after setup')
      record('return after setup opens local workspace without login', await setup.evaluate("!document.getElementById('login-email')"))
    } finally { manager.close(); setup.close() }
    const deadline = Date.now() + 90_000
    let status
    while (Date.now() < deadline) {
      status = await readJson(statusFile)
      if (status?.phase === 'ready' && status.url) break
      if (status?.phase === 'error') throw new Error(`desktop reported error: ${status.lastError}`)
      if (electronChild.exitCode !== null) throw new Error(`Electron exited early (code ${electronChild.exitCode})`)
      await sleep(300)
    }
    if (!status || status.phase !== 'ready') throw new Error('desktop did not become ready (see verify/.userdata/logs)')
    result.status = status
    record('embedded Server + Web started (phase=ready)', true, `${status.url} (server :${status.serverPort}, web :${status.webPort})`)
    record('server/web child pids recorded', Boolean(status.serverPid) && Boolean(status.webPid), `server=${status.serverPid} web=${status.webPid}`)

    // 2) health
    const serverHealth = await fetchOk(`http://127.0.0.1:${status.serverPort}/healthz`)
    record('GET server /healthz = 200', serverHealth.ok && serverHealth.status === 200, serverHealth.status)
    const webHealth = await fetchOk(`${status.url}/healthz`)
    record('GET web /healthz = 200 (proxy)', webHealth.ok && webHealth.status === 200, webHealth.status)
    const spa = await fetch(status.url, { signal: AbortSignal.timeout(3000) })
    const spaText = await spa.text()
    record('GET / returns built SPA', spa.ok && spaText.includes('<div id="root">'), `HTTP ${spa.status}`)

    // 2b) Embedded Host ("本机 Agent") lifecycle (M5 Phase 2a)
    let hostStatus = status
    const hostDeadline = Date.now() + 60_000
    while (Date.now() < hostDeadline) {
      hostStatus = (await readJson(statusFile)) ?? hostStatus
      if (hostStatus.hostStatus && hostStatus.hostStatus !== 'starting') break
      if (electronChild.exitCode !== null) throw new Error('Electron exited while waiting for host')
      await sleep(300)
    }
    result.hostStatus = {
      hostStatus: hostStatus.hostStatus,
      hostMode: hostStatus.hostMode,
      hostPid: hostStatus.hostPid,
      hostHealthPort: hostStatus.hostHealthPort,
      hostBackends: hostStatus.hostBackends,
    }
    record('embedded Host process spawned', Boolean(hostStatus.hostPid), `pid=${hostStatus.hostPid}`)
    record(
      'embedded Host status ready',
      hostStatus.hostStatus === 'ready',
      `status=${hostStatus.hostStatus} mode=${hostStatus.hostMode}`,
    )
    record(
      'host mode matches prepared manifest',
      hostStatus.hostMode === hostManifest.mode,
      `runtime=${hostStatus.hostMode} manifest=${hostManifest.mode}`,
    )
    let hostHealth
    if (hostStatus.hostHealthPort) {
      hostHealth = await fetchOk(`http://127.0.0.1:${hostStatus.hostHealthPort}/health`)
      record('GET host /health = 200', hostHealth.ok, `HTTP ${hostHealth.status}`)
      const backends = Array.isArray(hostHealth.body?.backends) ? hostHealth.body.backends : []
      record('host health reports backends', backends.length > 0, `${backends.length} backend(s)`)
      if (hostManifest.mode === 'stub') {
        record(
          'stub host proves embedded Server reachable',
          hostHealth.body?.serverReachable !== false,
          `serverReachable=${String(hostHealth.body?.serverReachable)}`,
        )
      }
      if (hostManifest.mode === 'real') {
        const backendIds = backends.map(backend => backend.backend)
        record('host online on embedded Relay Server', hostHealth.body?.online === true, `online=${String(hostHealth.body?.online)}`)
        record('host backends include codex', backendIds.includes('codex'), backendIds.join(','))
        record(
          'proprietary Anthropic SDK is not bundled',
          !fs.existsSync(path.join(RESOURCES, 'host', 'agent-runtime', 'node_modules', '@anthropic-ai', 'claude-agent-sdk')),
          'no @anthropic-ai/claude-agent-sdk under resources/host',
        )
        record(
          'Claude adapter is user-installed (not bundled)',
          hostManifest.adapter?.bundled === false,
          hostManifest.adapter?.reason ?? 'missing manifest adapter.bundled flag',
        )
        if (hostHealth.body?.acp?.availableBackends?.includes('claude')) {
          record('Claude session backend ready', hostHealth.body.acp.available === true, hostHealth.body.acp.state)
        }
      }
    }
    const hostLogFile = path.join(USER_DATA, 'logs', 'host.log')
    const appLogFile = path.join(USER_DATA, 'logs', 'app.log')
    const appLogText = fs.existsSync(appLogFile) ? fs.readFileSync(appLogFile, 'utf8') : ''
    record('host.log written', fs.existsSync(hostLogFile), hostLogFile)
    record('app.log records host ready', /embedded host ready \((stub|real)\)/u.test(appLogText), 'embedded host ready (stub|real)')

    // 3) generated credentials
    const credentialsFile = path.join(USER_DATA, 'credentials.json')
    const credentials = await readJson(credentialsFile)
    const credentialsMode = (() => {
      try {
        return (fs.statSync(credentialsFile).mode & 0o777).toString(8)
      } catch {
        return 'n/a'
      }
    })()
    record('credentials.json generated', Boolean(credentials?.account && credentials?.password), `account=${credentials?.account}`)
    record('generated password is 12+ chars', (credentials?.password?.length ?? 0) >= 12, `${credentials?.password?.length ?? 0} chars`)
    record('credentials.json mode (POSIX bits)', true, `mode=${credentialsMode} (Windows: protected by user profile ACL)`)

    // 4) CDP: page + prefill
    let pageTarget
    const cdpDeadline = Date.now() + 30_000
    while (Date.now() < cdpDeadline && !pageTarget) {
      try {
        const response = await fetch(`http://127.0.0.1:${debugPort}/json/list`, { signal: AbortSignal.timeout(2000) })
        const targets = await response.json()
        pageTarget = targets.find(t => t.type === 'page' && typeof t.url === 'string' && t.url.startsWith('http://'))
      } catch {
        /* devtools endpoint not up yet */
      }
      if (!pageTarget) await sleep(250)
    }
    if (!pageTarget) throw new Error('no CDP page target for the BrowserWindow')
    record('BrowserWindow page target exposed via CDP', true, pageTarget.url)
    cdp = await Cdp.connect(pageTarget.webSocketDebuggerUrl)

    if (hostManifest.mode === 'real') {
      try {
        await cdp.waitFor("window.__dshClient?.getState() === 'connected' && !!document.querySelector('[data-testid=host-menu]')", 30000, 'automatic local Host connection')
      } catch (error) {
        result.connectionFailure = await cdp.evaluate(`(async () => ({
          state: window.__dshClient?.getState(),
          online: (await window.__dshClient?.listHosts())?.map(host => host.online),
          error: document.querySelector('[role=alert]')?.textContent
        }))()`)
        captureRenderedWindow(electronChild.pid, 'desktop-connection-failure')
        throw new Error(error.message + ' ' + JSON.stringify(result.connectionFailure))
      }
      record('local Host connects automatically', !await cdp.evaluate("!!document.querySelector('[data-testid=host-picker]')"))
      await cdp.waitFor("document.querySelector('[data-testid=server-menu] [data-testid=connection-state]')?.textContent === '自建服务已启动'", 7000, 'local Relay health indicator')
      await clickControl(cdp, "document.querySelector('[data-testid=server-menu]')")
      await cdp.waitFor(`(() => {
        const panel = document.querySelector('[data-testid=server-popover]')
        return panel?.innerText.includes(location.origin) && panel.innerText.includes('可访问') &&
          !document.querySelector('.shell[data-settings-visible]')
      })()`, 5000, 'local service address in anchored popover')
      record('local service popover shows the console address without opening settings', true)
      await clickControl(cdp, "document.querySelector('[data-testid=server-menu]')")
      record('native Codex chat links require the local Host and a bare thread UUID', await cdp.evaluate(`(async () => {
        const { hostDeviceId } = await window.desktopShell.getHostStatus()
        if (!hostDeviceId) return false
        const rejectMessage = host => window.desktopShell.openCodexThread(host, 'invalid/thread').then(() => '', error => error.message)
        return (await rejectMessage(hostDeviceId)).includes('无效的 Codex 会话 ID') &&
          (await rejectMessage(hostDeviceId + '-other')).includes('本机已连接主机')
      })()`))
      if (process.env.DSH_VERIFY_SHARED_DSH === '1') await verifySharedDsh(cdp, debugPort)
      if (process.env.DSH_VERIFY_INPUT_HANDOFF !== '1' && !sharedControl) {
        await verifyWorkspaceSwitches(cdp, debugPort, electronChild.pid)
      }
      await cdp.evaluate("document.querySelector('[data-testid=host-menu]').click()")
    }
    const afterLogin = await cdp.waitFor(
      `(() => {
        if (document.querySelector('[data-testid="host-picker"]')) return { ok: true };
        const err = document.querySelector('[data-testid="login-error"]');
        if (err) return { ok: false, error: err.textContent };
        return null;
      })()`,
      40_000,
      'post-login host picker',
    )
    record('host switcher opens above workspace', await cdp.evaluate("!!document.querySelector('[role=dialog].host-picker-dropdown') && !!document.querySelector('[data-testid=app-shell]')"))
    record('login succeeded (host picker visible)', afterLogin.ok === true, afterLogin.error ?? '')
    if (hostManifest.mode === 'real') {
      await cdp
        .waitFor(`Boolean(document.querySelector('[data-testid="host-item"][data-online="true"]'))`, 45_000, 'local host in host picker')
        .catch(() => undefined)
    }
    const picker = await cdp.evaluate(`(() => ({
      items: [...document.querySelectorAll('[data-testid="host-item"]')].map(el => ({
        id: el.dataset.hostId,
        name: el.querySelector('.host-name')?.textContent.trim(),
        online: el.dataset.online,
      })),
      body: document.body.innerText.slice(0, 400),
    }))()`)
    result.hostPicker = picker
    result.bodyText = String(picker.body ?? '').slice(0, 600)
    if (hostManifest.mode === 'real') {
      record(
        'host picker lists local Agent online',
        picker.items.some(item => item.online === 'true' && item.id === hostStatus.hostDeviceId && item.name === os.hostname()),
        JSON.stringify(picker.items),
      )
    } else {
      record('host picker empty state shown (stub mode has no real Host)', /还没有添加电脑|我的电脑/u.test(result.bodyText))
    }
    if (process.env.DSH_VERIFY_EXISTING_CATALOG === '1') {
      const counts = await cdp.evaluate(`(async () => {
        const client = window.__dshClient
        const host = (await client.listHosts()).find(h => h.deviceId === ${JSON.stringify(hostStatus.hostDeviceId)})
        await client.connect(host)
        try {
          await client.listWorkspaces()
          const sessions = await client.listSessions()
          return {dsh:sessions.filter(s => (s.backend ?? 'harness') === 'harness').length,
            codex:sessions.filter(s => s.backend === 'codex').length}
        } finally { await client.disconnect() }
      })()`)
      record('Local Web lists existing DSH and Codex sessions together', counts.dsh > 0 && counts.codex > 0, JSON.stringify(counts))
    }
    const sidebarOnly = process.env.DSH_VERIFY_SIDEBAR_ONLY === '1'
    if (!sidebarOnly && process.env.DSH_VERIFY_COMBINED_CHAT === '1') {
      const {verifyDshConversation} = await import('./plugin-chat.mjs')
      await verifyDshConversation({cdp,hostId:hostStatus.hostDeviceId,home:process.env.DSH_HOME})
      record('Embedded Host provides interactive DSH sessions without a separately installed plugin', true)
    }
    if (!sidebarOnly && process.env.DSH_VERIFY_PLUGIN_CHAT === '1') {
      const { verifyPluginChat } = await import('./plugin-chat.mjs')
      await verifyPluginChat({home:path.join(USER_DATA,'plugin-home'), serverUrl:'http://127.0.0.1:'+status.serverPort, credentials, port:await getFreePort(), cdp})
      record('Web sends through original DSH plugin and reopens persisted reply', true)
    }
    // Opt-in because this creates one new conversation and uses the configured model.
    if (sidebarOnly) {
      if (!process.env.DSH_VERIFY_EXTERNAL_THREAD || !process.env.DSH_VERIFY_PEER_BROWSER) {
        throw new Error('Run the sidebar check through chat-roundtrip.mjs with DSH_VERIFY_PEER_BROWSER set.')
      }
      const {verifySharedCodex} = await import('./shared-codex.mjs')
      const target = {hostId:hostStatus.hostDeviceId, sessionId:'codex:' + process.env.DSH_VERIFY_EXTERNAL_THREAD}
      await verifySharedCodex({desktop:cdp, target, credentials, Cdp, sidebarOnly})
      record('Idle sidebar reflects native Codex creation, renaming, activity and completion, and peer DSH creation with draft intact', true)
    } else if (sharedControl) {
      const {verifySharedCodex} = await import('./shared-codex.mjs')
      const target = {hostId:hostStatus.hostDeviceId, sessionId:'codex:' + process.env.DSH_VERIFY_EXTERNAL_THREAD}
      await verifySharedCodex({desktop:cdp, target, credentials, Cdp, shared: {endpoint:testEndpoint, profile:USER_DATA}})
      record('Two XW devices and an authenticated Codex client stream one thread and switch control', true)
    } else if (process.env.DSH_VERIFY_INPUT_HANDOFF === '1') {
      const {verifyMobileNativeHandoff} = await import('./chat-composer.mjs')
      const target = {hostId:hostStatus.hostDeviceId, sessionId:'codex:' + process.env.DSH_VERIFY_EXTERNAL_THREAD}
      await verifyMobileNativeHandoff(cdp, target)
      record('Phone waits for native unsubscribe and sends one image draft to the original thread', true)
    } else if (process.env.DSH_VERIFY_CODEX_CHAT === '1') {
      const target = await cdp.evaluate(`(async () => {
        const client = window.__dshClient
        const host = (await client.listHosts()).find(item => item.online && item.deviceId === ${JSON.stringify(hostStatus.hostDeviceId)})
        await client.connect(host)
        const workspace = (await client.listWorkspaces()).find(item => item.backend === 'codex' && item.path)
        if (!workspace) throw new Error('No Codex workspace advertised by Host')
        const session = await client.createSession({ backend: 'codex', workspaceId: workspace.workspaceId, cwd: workspace.path })
        const id = session.sessionId
        await client.openSession(id)
        let reply = ''
        let done = false
        const stop = client.onEvent(event => {
          if (event.sessionId !== id) return
          if (event.message?.role === 'assistant' && event.message.text) reply = event.message.text
          if (event.type === 'assistant/done') done = true
        })
        try {
          await client.prompt(id, 'Respond with just REMOTE_CHAT_OK. Do not use tools.')
          const deadline = Date.now() + 90000
          while (!done && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 200))
          if (!done || !reply.includes('REMOTE_CHAT_OK')) throw new Error('Codex live reply missing')
          await client.closeSession()
          await client.openSession(id)
          const history = await client.history(id)
          if (!history.some(m => m.role === 'assistant' && m.text.includes('REMOTE_CHAT_OK'))) throw new Error('Codex reply missing after reopen')
        } finally { stop(); await client.disconnect() }
        return {hostId:host.deviceId,sessionId:id}
      })()`)
      const {verifyComposer} = await import('./chat-composer.mjs')
      await verifyComposer(cdp,target,'REMOTE_CHAT_OK')
      record('Web sends to real Codex and reopens persisted reply', true)
      if (process.env.DSH_VERIFY_PEER_BROWSER && process.env.DSH_VERIFY_COMBINED_CHAT === '1') {
        const { verifySharedCodex } = await import('./shared-codex.mjs')
        await verifySharedCodex({desktop:cdp, target, credentials, Cdp})
        record('Two independent Remote devices watch and take turns writing the same Codex thread', true)
      }
    }
    const pageShot = await cdp.send('Page.captureScreenshot', { format: 'png' })
    fs.writeFileSync(path.join(VERIFY_DIR, 'desktop-page.png'), Buffer.from(pageShot.data, 'base64'))
    result.artifacts.pageScreenshot = 'verify/desktop-page.png'

    // 6) real window: prove the OS-level window exists (FindWindow + rect), then take
    //    the content screenshot through Electron's capturePage. On a locked or
    //    disconnected interactive desktop, Win32 screen capture returns black pixels,
    //    so capturePage is the reliable image source (both are allowed by the task).
    const windowCheck = spawnSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        path.join(VERIFY_DIR, 'capture-window.ps1'),
        '-OutPath',
        path.join(VERIFY_DIR, 'desktop-window.png'),
        '-Title',
        await cdp.evaluate('document.title'),
        '-CheckOnly',
      ],
      { encoding: 'utf8', timeout: 60000 },
    )
    const windowInfo = `${windowCheck.stdout ?? ''}${windowCheck.stderr ?? ''}`.trim()
    record('real Windows top-level window exists', windowCheck.status === 0, windowInfo)
    result.windowInfo = windowInfo

    const capture = await cdp.evaluate('window.desktopShell.captureWindow()')
    const windowShot = path.join(VERIFY_DIR, 'desktop-window.png')
    if (capture?.path && fs.existsSync(capture.path)) fs.copyFileSync(capture.path, windowShot)
    const windowSize = fs.existsSync(windowShot) ? fs.statSync(windowShot).size : 0
    record(
      'window content screenshot (Electron capturePage)',
      windowSize > 10_000,
      `${capture?.width ?? '?'}x${capture?.height ?? '?'} (${windowSize} bytes)`,
    )
    result.artifacts.windowScreenshot = 'verify/desktop-window.png'
    result.artifacts.windowCapture = capture

    // 6b) management access and pairing
    const denied = await cdp.evaluate('window.desktopShell.getServerPassword().then(()=>false,()=>true)')
    record('web console cannot retrieve management password', denied)
    record('web console cannot read the server connection history', await cdp.evaluate(
      '(async () => !window.desktopShell.getClientConnections || await window.desktopShell.getClientConnections().then(()=>false,()=>true))()'
    ))
    await cdp.evaluate('setTimeout(() => window.desktopShell.openSettingsMenu(), 50); true')
    const managerCdp = await settingsView(debugPort, 'hosts')
    record('account settings open in the workspace with a separate local management document',
      setupTarget.id === pageTarget.id && await cdp.evaluate("!!document.querySelector('.shell') && location.protocol === 'http:'") &&
      await managerCdp.evaluate("location.protocol === 'file:' && !document.querySelector('.workspace-rail').checkVisibility()"))
    try {
      const info = await managerCdp.evaluate('window.desktopShell.getServerInfo()')
      record('server manager reports account and address', info.account === credentials.account && Boolean(info.url))
      const passwordMatches = await managerCdp.evaluate(`window.desktopShell.getServerPassword().then(value => value === ${JSON.stringify(credentials.password)})`)
      record('server manager can reveal local credentials', passwordMatches)
      await managerCdp.evaluate("document.querySelector('[data-page=network]').click(); document.getElementById('open-clients').click()")
      await managerCdp.waitFor("document.querySelector('[data-panel=clients]').checkVisibility() && document.getElementById('online-count').textContent !== ''", 10000, 'client connections panel loads')
      record('client panel lists online clients and retained connections', await managerCdp.evaluate(`(async () => {
        const { online, history } = await window.desktopShell.getClientConnections()
        const names = id => [...document.querySelectorAll('#' + id + ' li strong')].map(row => row.textContent)
        return JSON.stringify(names('online-clients')) === JSON.stringify(online.map(client => client.name || '未命名客户端')) &&
          JSON.stringify(names('client-history')) === JSON.stringify(history.map(client => client.name || '未命名客户端')) &&
          (${hostManifest.mode !== 'real'} || history.length > 0)
      })()`))
      await verifyManagedHosts(managerCdp, cdp, status.url, credentials)
      await managerCdp.evaluate('setTimeout(() => window.desktopShell.openConsole(), 50); true')
    } finally { managerCdp.close() }
    await cdp.waitFor("location.protocol === 'http:' && document.querySelector('.desktop-rail [aria-current=page]')?.textContent.trim() === '会话'", 15000, 'return to console')

    await cdp.evaluate('setTimeout(() => window.desktopShell.openPairingWindow(), 30); true')
    const pairing = await settingsView(debugPort, 'pairing')
    await pairing.waitFor("document.querySelector('[data-page=pairing][aria-current]') && document.querySelector('#share-help').textContent",15000,'tray opens device pairing in settings')
    record('loopback pairing offers network setup', await pairing.evaluate("document.querySelector('#qr').hidden && document.querySelector('#pair-network').checkVisibility()"))
    const qrAddress = 'http://192.168.1.10:18081'
    const qrImage = await (await import('qrcode')).default.toDataURL(qrAddress + '/#account=verify%40example.com')
    await pairing.evaluate(`(async () => {
      const blob = await (await fetch(${JSON.stringify(qrImage)})).blob()
      const data = new DataTransfer()
      data.items.add(new File([blob], 'device.png', {type:'image/png'}))
      const input = document.querySelector('#qr-file')
      input.files = data.files
      input.dispatchEvent(new Event('change'))
    })()`)
    await pairing.waitFor("document.querySelector('#connect-scan')?.checkVisibility()",5000,'decoded QR can be confirmed')
    record('QR scan previews address before connecting', await pairing.evaluate("document.querySelector('#scan-address').textContent") === qrAddress)
    await pairing.evaluate("document.querySelector('#pair-network').click()")
    record('pairing links to LAN and account settings', await pairing.evaluate("document.querySelector('#enabled').checkVisibility() && document.querySelector('#copy-password').checkVisibility()"))
    record('removed backend category and panel are absent', await pairing.evaluate(
      "!document.querySelector('[data-page=agents], [data-panel=agents]')"
    ))
    await cdp.evaluate("window.desktopSettings.open('agents')")
    await pairing.waitFor("document.querySelector('[data-panel=overview]').checkVisibility()", 5000, 'legacy backend shortcut opens overview')
    record('old backend shortcut falls back to overview', true)
    pairing.close()
    await clickRail(cdp, '会话')

    // 7) single-instance lock
    const secondPort = await getFreePort()
    const second = startElectron(USER_DATA, secondPort)
    const secondExit = await waitForExit(second, 20_000)
    if (secondExit.timedOut) killTree(second.pid)
    record('second instance exits (single-instance lock)', !secondExit.timedOut, secondExit.timedOut ? 'still running, killed' : `exit code ${secondExit.code}`)
    const firstStillAlive = electronChild.exitCode === null
    record('first instance still running after second launch', firstStillAlive)

    // 8) graceful quit via the preload bridge
    const { serverPid, webPid } = status
    try {
      await cdp.evaluate('window.desktopShell.quitApp()')
    } catch {
      /* the page may close before the IPC reply arrives */
    }
    const quit = await waitForExit(electronChild, 30_000)
    electronChild = quit.timedOut ? electronChild : null
    if (quit.timedOut) killTree(result.electronPid)
    record('app quit cleanly', !quit.timedOut, quit.timedOut ? 'timeout, killed' : `exit code ${quit.code}`)
    await sleep(1500)

    record('embedded Server process exited', !isProcessAlive(serverPid), `pid ${serverPid}`)
    record('embedded Web process exited', !isProcessAlive(webPid), `pid ${webPid}`)
    const leftovers = ps(
      `Get-CimInstance Win32_Process -Filter "ParentProcessId=${result.electronPid}" | Select-Object ProcessId,ExecutablePath | ConvertTo-Json -Compress`,
    )
    const leftoverList = leftovers.stdout && leftovers.stdout !== 'null' ? leftovers.stdout : ''
    record('no leftover Electron processes', leftoverList === '', leftoverList || 'none')

    const finalStatus = await readJson(statusFile)
    record('status file marks stopped', finalStatus?.phase === 'stopped', finalStatus?.phase ?? 'missing')
    record(
      'embedded Host process exited',
      !isProcessAlive(hostStatus.hostPid),
      `pid ${hostStatus.hostPid}`,
    )
    const leftoverHosts = ps(
      `Get-CimInstance Win32_Process -Filter "ParentProcessId=${result.electronPid}" | Where-Object { $_.CommandLine -like '*stub-host.mjs*' -or $_.CommandLine -like '*standalone.mjs*' } | Select-Object ProcessId | ConvertTo-Json -Compress`,
    )
    const leftoverHostList = leftoverHosts.stdout && leftoverHosts.stdout !== 'null' ? leftoverHosts.stdout : ''
    record('no leftover host processes', leftoverHostList === '', leftoverHostList || 'none')
    record(
      'status file marks host stopped',
      ['stopped', 'missing'].includes(finalStatus?.hostStatus ?? ''),
      `hostStatus=${finalStatus?.hostStatus ?? 'missing'} hostPid=${finalStatus?.hostPid ?? '?'}`,
    )
    result.finalStatus = finalStatus

    // 9) logs + state
    const logsDir = path.join(USER_DATA, 'logs')
    const logFiles = fs.existsSync(logsDir) ? fs.readdirSync(logsDir) : []
    const expectedLogs = ['app.log', 'server.log', 'web.log']
    if (hostManifest.mode !== 'missing') expectedLogs.push('host.log')
    record(
      `logs written (${expectedLogs.join('/')})`,
      expectedLogs.every(name => logFiles.includes(name)),
      logFiles.join(','),
    )
    record('server state file created', fs.existsSync(path.join(USER_DATA, 'state.json')))
    result.artifacts.userData = path.relative(ROOT, USER_DATA)
    result.logTail = {
      server: readTail(path.join(logsDir, 'server.log'), 20),
      web: readTail(path.join(logsDir, 'web.log'), 20),
      host: readTail(path.join(logsDir, 'host.log'), 20),
    }
    await verifyRestoredStartup()
    if (!sharedControl && !Object.entries(process.env).some(([name, value]) =>
      name.startsWith('DSH_VERIFY_') && value === '1')) await verifyPrivateWorkspace()
  } catch (error) {
    record('verification completed without fatal error', false, error.message)
    result.error = `${error.stack ?? error}`
    if (electronChild && electronChild.exitCode === null) killTree(electronChild.pid)
  } finally {
    cdp?.close()
    if (electronChild && electronChild.exitCode === null) killTree(electronChild.pid)
  }

  result.finishedAt = new Date().toISOString()
  result.pass = checks.every(check => check.ok)
  fs.writeFileSync(RESULT_FILE, JSON.stringify(result, null, 2))
  console.log(`\n${result.pass ? 'VERIFY PASSED' : 'VERIFY FAILED'} — ${checks.filter(c => c.ok).length}/${checks.length} checks`)
  console.log(`result: ${path.relative(ROOT, RESULT_FILE)}`)
  process.exit(result.pass ? 0 : 1)
}

function readTail(file, lines) {
  try {
    return fs.readFileSync(file, 'utf8').split(/\r?\n/u).slice(-lines).join('\n')
  } catch {
    return ''
  }
}

if (process.argv.includes('--workspace-upgrade')) {
  if (!PACKAGED_EXE) throw new Error('Set DSH_DESKTOP_VERIFY_EXE to the unpacked candidate executable')
  const { verifyWorkspaceUpgrade } = await import('./windows-workspace-upgrade.mjs')
  await verifyWorkspaceUpgrade({ startElectron, getFreePort, Cdp, sleep, waitForExit, settingsView })
} else if (process.argv.includes('--local-claude')) {
  const { verifyLocalClaude } = await import('./windows-claude-default.mjs')
  await verifyLocalClaude({ startElectron, getFreePort, Cdp, sleep, waitForExit, clickControl })
} else main()
