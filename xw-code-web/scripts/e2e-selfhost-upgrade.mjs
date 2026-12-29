// Baseline Web + Relay -> candidate Web + Relay at the same origin. The
// enrolled Host process, Relay data file and mobile browser profile survive.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { access, mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import puppeteer from 'puppeteer-core'
import { waitForConnectionButton } from './e2e-first-connection.mjs'
import { verifyPwaConversation } from './pwa-conversation.mjs'

const root = path.resolve(import.meta.dirname, '../..')
const webDist = path.resolve(process.env.APP_DIST ?? path.join(root, 'xw-code-web/app/dist'))
const webEntry = path.join(root, 'xw-code-web/app/server/serve.mjs')
const relayEntry = path.resolve(process.env.XW_TEST_RELAY_ENTRY ?? path.join(root, 'xw-code-desktop/resources/server/dist/main.js'))
const baselineWeb = path.resolve(process.env.XW_BASELINE_WEB_DIST ?? webDist)
const baselineWebEntry = path.resolve(process.env.XW_BASELINE_WEB_SERVER ?? webEntry)
const baselineRelay = path.resolve(process.env.XW_BASELINE_RELAY_ENTRY ?? relayEntry)
const hostEntry = path.resolve(process.env.XW_BASELINE_HOST_ENTRY ?? path.join(root, 'xw-code-host/dist/standalone.cjs'))
for (const file of [path.join(webDist, 'index.html'), path.join(baselineWeb, 'index.html'), webEntry, baselineWebEntry, relayEntry, baselineRelay, hostEntry]) await access(file)

const dir = await mkdtemp(path.join(tmpdir(), 'xw-code-upgrade-'))
const dataFile = path.join(dir, 'relay.json')
const account = 'upgrade@example.invalid'
const password = randomUUID()
const env = { ...process.env, HOME: dir, USERPROFILE: dir, APPDATA: dir, LOCALAPPDATA: dir }
for (const key of Object.keys(env)) if (/^(?:DSH_|CODEX_|ANTHROPIC_|OPENAI_|DEEPSEEK_)/i.test(key)) delete env[key]
// Keep the hidden RTC fixture independent of Windows GPU startup.
const rtcArgs = process.platform === 'win32' && process.env.XW_TEST_ELECTRON ? ['--disable-gpu'] : []
const children = new Set()
function run(name, file, extra) {
  const desktop = name === 'Host' && extra.DSH_HOST_FORCE_RELAY === '0' && process.env.XW_TEST_ELECTRON
  const args = desktop ? [path.join(root, 'xw-code-desktop/verify/rtc-host.cjs'), file, ...rtcArgs] : [file]
  const child = spawn(desktop || process.execPath, args, {
    cwd: dir, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', ...(name === 'Host' ? ['ipc'] : [])], env: { ...env, ...extra },
  })
  children.add(child)
  child.once('exit', () => children.delete(child))
  for (const output of [child.stdout, child.stderr]) output.on('data', data => {
    // Avoid relaying service logs, which can contain authentication material.
    if (/HOST_FAILED/.test(data.toString())) console.error(name + ' reported a startup failure')
    if (data.toString().includes('FIXTURE_PROMPT_ACCEPTED')) console.log('Host received a prompt in the original session')
  })
  return child
}

async function stop(child) {
  if (!children.has(child)) return
  const closed = once(child, 'exit')
  // The Electron carrier owns a separate Node Host. Let its disconnect
  // handler stop that process before the carrier exits, also on Windows.
  if (child.connected && child.spawnfile === process.env.XW_TEST_ELECTRON) child.disconnect()
  else child.kill()
  const force = setTimeout(() => child.kill('SIGKILL'), 2500)
  try { await closed } finally { clearTimeout(force) }
}

async function waitFor(name, predicate, timeoutMs = 45000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (await predicate()) return
    await delay(200)
  }
  throw new Error('Timed out waiting for ' + name)
}

async function ports() {
  const sockets = Array.from({ length: 4 }, () => createServer())
  try {
    await Promise.all(sockets.map(server => new Promise((resolve, reject) => {
      server.once('error', reject).listen(0, '127.0.0.1', resolve)
    })))
    return sockets.map(server => server.address().port)
  } finally {
    await Promise.all(sockets.map(server => new Promise(resolve => server.close(resolve))))
  }
}

const [front, back, health, secondHealth] = await ports()
const origin = 'http://127.0.0.1:' + front
const backend = 'http://127.0.0.1:' + back
function startServices(dist, proxy, relay) {
  return [
    run('Relay', relay, {
      DSH_SERVER_HOST: '127.0.0.1', DSH_SERVER_PORT: String(back), DSH_SERVER_PUBLIC_URL: origin,
      DSH_SERVER_ACCOUNT: account, DSH_SERVER_PASSWORD: password, DSH_SERVER_DATA_FILE: dataFile,
    }),
    run('Web', proxy, { HOST: '127.0.0.1', PORT: String(front), BACKEND: backend, STATIC_ROOT: dist }),
  ]
}

async function serviceReady() {
  return fetch(origin + '/healthz', { signal: AbortSignal.timeout(2000) }).then(r => r.ok, () => false)
}
async function hostHealth() {
  return fetch('http://127.0.0.1:' + health + '/health', { signal: AbortSignal.timeout(2000) }).then(r => r.json(), () => ({}))
}
async function enrollments() {
  const state = JSON.parse(await readFile(dataFile, 'utf8'))
  return Object.values(state.devices).map(device => device.descriptor).sort((a, b) => a.deviceId.localeCompare(b.deviceId))
}

const sessionSelector = '[data-testid=sessions-screen] [data-testid=session-item][data-session-id="upgrade-transcript"]'
async function openHistory(page) {
  const row = await page.waitForSelector(sessionSelector, { visible: true })
  await row.click()
  await checkMessage(page, 'Saved before maintenance')
}
async function fixtureCommand(host, command) {
  const reply = once(host, 'message', { signal: AbortSignal.timeout(5000) })
  host.send(command)
  const [response] = await reply
  assert.equal(response.command, command)
  return response
}
async function checkMessage(page, text) {
  await page.waitForFunction(expected => [...document.querySelectorAll('[data-role=assistant]')].some(
    row => row.textContent.includes(expected)), {}, text)
}
async function send(page, text) {
  await page.waitForFunction(() => {
    const input = document.querySelector('[data-testid=composer-input]')
    return input && !input.disabled && !input.readOnly
  })
  await page.type('[data-testid=composer-input]', text)
  await page.waitForFunction(value => {
    const send = document.querySelector('[data-testid=composer-send]')
    return document.querySelector('[data-testid=composer-input]')?.value === value && send && !send.disabled
  }, {}, text)
  await page.click('[data-testid=composer-send]')
  await checkMessage(page, 'Acknowledged ' + text)
}

// Both independent Host processes expose exactly the same native thread and
// workspace IDs. Count browser control sockets so cached UI cannot pass this.
async function verifyParallelHosts(page, firstId) {
  const startSecond = () => run('Host', path.join(import.meta.dirname, 'fixtures/upgrade-host.mjs'), {
    XW_TEST_HOST_ENTRY: path.join(root, 'xw-code-host/dist/standalone.cjs'), DSH_SERVER_URL: origin,
    DSH_SERVER_ACCOUNT: account, DSH_SERVER_PASSWORD: password, DSH_HOST_DATA_DIR: path.join(dir, 'second'),
    DSH_HOST_NAME: 'Second computer', DSH_HOST_HEALTH_PORT: String(secondHealth),
    DSH_HOST_CODEX: '0', DSH_HOST_CLAUDE: '0', DSH_HOST_FORCE_RELAY: '1',
  })
  let second = startSecond()
  const health = () => fetch(`http://127.0.0.1:${secondHealth}/health`).then(r => r.json(), () => ({}))
  await waitFor('second Host', async () => (await health()).online)
  const secondId = (await health()).hostDeviceId
  assert.ok(secondId && secondId !== firstId)
  const cdp = await page.createCDPSession()
  await cdp.send('Network.enable')
  let opened = 0
  const live = new Set()
  cdp.on('Network.webSocketCreated', ({ requestId, url }) => {
    if (url.endsWith('/ws/v1/connect')) { live.add(requestId); opened++ }
  })
  cdp.on('Network.webSocketClosed', ({ requestId }) => live.delete(requestId))
  const input = '[data-testid=composer-input]'
  const host = id => `[data-testid=host-item][data-host-id="${id}"]`
  const quick = id => `.host-shortcuts [data-host-id="${id}"]`
  const menu = '[data-testid=host-menu]'
  const clickPicker = async selector => {
    await waitForConnectionButton(page, selector)
    await page.click(selector)
  }
  await page.goto(origin)
  await openHistory(page)
  await checkMessage(page, 'Acknowledged after upgrade')
  await page.type(input, 'first unsent draft')
  await page.click(menu)
  await clickPicker(host(secondId) + ':enabled')
  await page.waitForSelector(sessionSelector + `[data-host-id="${secondId}"]`, { visible: true })
  await openHistory(page)
  assert.equal(await page.$eval(input, el => el.value), '')
  assert.ok(!await page.evaluate(() => document.body.innerText.includes('Acknowledged after upgrade')))
  await send(page, 'only for second')
  assert.equal(live.size, 2)
  await page.click(menu)
  await page.waitForSelector(host(firstId) + ' [data-state=connected][data-current=false]')
  await page.waitForSelector(host(secondId) + ' [data-testid=host-transport][data-mode=Relay]')
  const mode = process.env.XW_TEST_ELECTRON ? ':is([data-mode=LAN],[data-mode=P2P])' : '[data-mode=Relay]'
  const transport = '[data-testid=host-transport]' + mode
  const infoButton = `[data-details-for="${firstId}"]`
  await page.waitForSelector(host(firstId) + ' ' + transport)
  await clickPicker(infoButton)
  await page.waitForSelector('[data-testid=host-overview] ' + transport)
  assert.equal(await page.$('[data-testid=host-transport-details], [data-testid=account-quota]'), null)
  await clickPicker('[data-testid=host-details-settings]')
  await page.waitForFunction(selector => {
    const info = document.querySelector(selector)?.dataset
    return info && +info.bytesSent > 0 && +info.bytesReceived > 0
  }, {}, '[data-testid=host-transport-details]' + mode)
  await clickPicker('[data-testid=host-details-back]')
  await page.waitForSelector('[data-testid=host-overview]')
  await clickPicker('[data-testid=host-details-back]')
  console.log('PASS: mobile computer summary shows the connection and settings show two-way traffic')
  await clickPicker(host(firstId))
  await checkMessage(page, 'Acknowledged after upgrade')
  assert.equal(await page.$eval(input, el => el.value), 'first unsent draft')
  assert.ok(!await page.evaluate(() => document.body.innerText.includes('only for second')))
  // Puppeteer reloads the document when the device mode changes. Exercise
  // the wide layout without destroying the very connections under test.
  await page.setViewport({ width: 1280, height: 800, isMobile: true, hasTouch: true })
  await page.waitForSelector(quick(secondId), { visible: true })
  await page.click(quick(secondId))
  await checkMessage(page, 'Acknowledged only for second')
  await page.click(quick(firstId))
  await checkMessage(page, 'Acknowledged after upgrade')
  assert.equal(opened, 2, 'warm switches must reuse both Noise connections')
  await page.click('.host-shortcuts button:first-child')
  await fixtureCommand(second, 'seed-background')
  await fixtureCommand(second, 'rename-background')
  const background = `[data-host-id="${secondId}"][data-session-id="unopened-dsh-session"]`
  await page.waitForFunction(selector => document.querySelector(selector)?.textContent.includes('Nightly import review'), {}, background)
  assert.equal((await fixtureCommand(second, 'background-reads')).backgroundReads, 0)
  console.log('PASS: two live Host connections, isolated matching IDs and drafts, mobile and desktop switches with no new WebSocket, background metadata')
  await stop(second)
  await waitFor('only the affected socket to close', () => live.size === 1)
  await page.click('[data-testid=composer-send]:enabled')
  await checkMessage(page, 'Acknowledged first unsent draft')
  second = startSecond()
  await page.waitForSelector(quick(secondId), { visible: true, timeout: 60000 })
  assert.equal(live.size, 2)
  assert.equal(opened, 3, 'only the interrupted Host should reconnect')
  const paired = await enrollments()
  assert.equal(paired.length, 3, 'only two Hosts and one browser should be registered')
  await page.click(menu)
  await clickPicker(infoButton)
  await clickPicker('[data-testid=host-details-disconnect]')
  await page.waitForSelector(host(secondId) + ' [data-current=true]')
  await waitFor('disconnecting only the first Host', () => live.size === 1)
  await page.keyboard.press('Escape')
  await send(page, 'second stays connected')
  assert.equal(opened, 3, 'disconnecting the original channel must preserve the second socket')
  await page.click(menu)
  await clickPicker(host(firstId) + ':enabled')
  await checkMessage(page, 'Acknowledged first unsent draft')
  assert.equal(live.size, 2)
  assert.equal(opened, 4)
  assert.deepEqual(await enrollments(), paired)
  console.log('PASS: disconnecting the active Host keeps the second writable and preserves device pairing')
  await page.click('[data-testid=account-menu]')
  await page.click('[data-testid=logout]')
  await page.waitForSelector('[data-testid=login-email]', { visible: true })
  await waitFor('all Host sockets to close', () => live.size === 0)
  console.log('PASS: second Host outage and recovery leave first Host writable, logout closes both sockets')
}

let browser
let page
try {
  const baseline = startServices(baselineWeb, baselineWebEntry, baselineRelay)
  await waitFor('baseline Relay through Web', serviceReady)
  const host = run('Host', path.join(import.meta.dirname, 'fixtures/upgrade-host.mjs'), {
    XW_TEST_HOST_ENTRY: hostEntry, DSH_SERVER_URL: origin, DSH_SERVER_ACCOUNT: account,
    DSH_SERVER_PASSWORD: password, DSH_HOST_DATA_DIR: path.join(dir, 'host'),
    DSH_HOST_NAME: 'Upgrade fixture', DSH_HOST_HEALTH_PORT: String(health),
    DSH_HOST_CODEX: '0', DSH_HOST_CLAUDE: '0', DSH_HOST_FORCE_RELAY: process.env.XW_TEST_ELECTRON ? '0' : '1',
  })
  await waitFor('enrolled Host online', async () => (await hostHealth()).online)
  const hostId = (await hostHealth()).hostDeviceId
  console.log('Baseline Web, Relay and enrolled Host online')
  browser = await puppeteer.launch({
    ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }),
    headless: true, args: process.platform === 'linux' ? ['--no-sandbox', '--disable-dev-shm-usage'] : rtcArgs,
    userDataDir: path.join(dir, 'browser'), defaultViewport: { width: 393, height: 852, isMobile: true, hasTouch: true },
  })
  page = await browser.newPage()
  page.setDefaultTimeout(45000)
  if (process.env.XW_TEST_ELECTRON) {
    await page.evaluateOnNewDocument(() => {
      const native = RTCPeerConnection.prototype.createDataChannel
      RTCPeerConnection.prototype.createDataChannel = function (...args) {
        const channel = native.apply(this, args)
        window.fixtureRtc = { pc: this, channel }
        return channel
      }
    })
  }
  await page.goto(origin)
  await page.waitForSelector('[data-testid=login-email]', { visible: true })
  await page.type('[data-testid=login-email]', account)
  await page.type('[data-testid=login-password]', password)
  await page.click('[data-testid=login-submit]')
  const hostButton = await page.waitForSelector('[data-testid=host-item][data-host-id="' + hostId + '"]', { visible: true })
  await hostButton.click()
  await openHistory(page)
  console.log('Original session history rendered on the mobile viewport')
  const pathInfo = () => page.evaluate(() => window.__dshClient.connectionDetails())
  const rtcStats = () => page.evaluate(async () => {
    const { pc, channel } = window.fixtureRtc ?? {}
    if (channel?.readyState !== 'open' || channel.label !== 'dsh') return
    const report = await pc.getStats()
    const transport = [...report.values()].find(stat => stat.type === 'transport' && stat.selectedCandidatePairId)
    const pair = transport && report.get(transport.selectedCandidatePairId)
    if (pair?.state !== 'succeeded') return
    return { iceServers: pc.getConfiguration().iceServers?.length ?? 0,
      local: report.get(pair.localCandidateId)?.candidateType, remote: report.get(pair.remoteCandidateId)?.candidateType,
      sent: pair.bytesSent, received: pair.bytesReceived }
  })
  const rtc = !!process.env.XW_TEST_ELECTRON
  // A previous release's Web bundle may predate the connection details API.
  const before = baselineWeb === webDist ? await pathInfo() : undefined
  const pair = rtc && await rtcStats()
  if (rtc) {
    assert.match(before.mode, /^(LAN|P2P)$/)
    assert.ok(pair, 'the dsh DataChannel must have a selected, successful ICE pair')
    assert.equal(pair.iceServers, 0, 'this direct fixture must not use STUN or TURN servers')
    // An mDNS-obscured peer may appear on either side as peer-reflexive.
    assert.match(pair.local, /^(host|prflx)$/)
    assert.match(pair.remote, /^(host|prflx)$/)
    assert.ok(pair.local === 'host' || pair.remote === 'host', 'one endpoint must be a host candidate')
  } else if (baselineWeb === webDist) assert.equal(before.mode, 'Relay')
  await send(page, 'before upgrade')
  if (before) {
    const after = await pathInfo()
    assert.equal(before.mode, after.mode)
    assert.ok(after.bytesSent > before.bytesSent && after.bytesReceived > before.bytesReceived)
    console.log('PASS: verified transport and growing two-way byte counts:', after.mode)
  }
  if (rtc) {
    await waitFor('selected ICE pair traffic', async () => {
      const latest = await rtcStats()
      return latest?.sent > pair.sent && latest.received > pair.received
    }, 5000)
    console.log(`PASS: open dsh DataChannel, selected ${pair.local}/${pair.remote} candidate pair and traffic in both directions`)
    // Interrupt offer creation in this document only. Leave identity, signaling,
    // the server, Host and production retry logic untouched.
    const blocked = await page.evaluateOnNewDocument(() => {
      RTCPeerConnection.prototype.createOffer = async () => {
        window.fixtureBlocked = true
        throw new DOMException('Test network blocked WebRTC', 'OperationError')
      }
    })
    await page.reload()
    await openHistory(page)
    await send(page, 'during direct outage')
    assert.equal(await page.evaluate(() => window.fixtureBlocked), true)
    assert.equal((await pathInfo()).mode, 'Relay')
    await page.removeScriptToEvaluateOnNewDocument(blocked.identifier)
    console.log('PASS: blocked offer fell back to Relay and the original session remained writable')
  }
  const devices = await enrollments()
  assert.equal(devices.length, 2, 'exactly one Host and one mobile browser should be enrolled')
  assert.ok(devices.some(d => d.deviceId === hostId))
  console.log('Mobile browser opened the existing session and sent a baseline message')

  // Simulate leaving the page during maintenance. Removing this document also
  // prevents any in-memory Web client state from satisfying the next check.
  await page.goto('about:blank')
  await Promise.all(baseline.map(stop))
  assert.equal(await serviceReady(), false, 'baseline services must have exited')
  await waitFor('the running Host to observe the outage', async () => (await hostHealth()).online === false)
  startServices(webDist, webEntry, relayEntry)
  await waitFor('candidate Relay through Web', serviceReady)
  assert.equal(await (await fetch(origin)).text(), await readFile(path.join(webDist, 'index.html'), 'utf8'))
  // A control socket attempt may spend 30s on the upgrade handshake, then
  // wait up to 15s before retrying against the newly available service.
  await waitFor('original Host reconnect', async () => (await hostHealth()).online, 90000)
  assert.equal((await hostHealth()).hostDeviceId, hostId)
  assert.ok(children.has(host), 'the enrolled Host must still be the original child')
  const registration = []
  page.on('request', req => {
    if (req.method() === 'POST' && /\/api\/v1\/(?:auth\/login|devices\/register)$/.test(new URL(req.url()).pathname)) registration.push(req.url())
  })
  await page.goto(origin)
  await openHistory(page)
  await checkMessage(page, 'Acknowledged before upgrade')
  // A cached transcript can appear before the browser reconnects. A new
  // acknowledgement proves this browser has finished the authenticated handshake.
  await send(page, 'after upgrade')
  const userMessages = await page.$$eval('[data-role=user]', rows => rows.map(row => row.textContent))
  assert.ok(userMessages.some(text => text.includes('sample.csv') && text.includes('Summarize these rows.')))
  assert.ok(userMessages.some(text => text.includes('after upgrade')))
  assert.ok(!userMessages.some(text => /<system-reminder>|Clock sample for the upgrade fixture/.test(text)),
    'DSH runtime context must stay out of both restored and live messages')
  if (!process.env.XW_BASELINE_HOST_ENTRY) {
    await page.waitForFunction(() => document.querySelector('[data-testid=chat-title]')?.textContent.includes('Sample CSV totals'),
      { timeout: 5000 })
    // This fixture has a DSH carrier and explicitly disables Codex and Claude.
    // Check the production Host bundle through the authenticated describe RPC.
    const features = await page.evaluate(() => window.__dshClient.hostRuntimeCapabilities())
    assert.deepEqual(features, {
      hostDeviceId: hostId, codexSubmit: 'unsupported', codexNativeQueue: 'unsupported', codexQueueManagement: 'unsupported',
      codexServiceTier: 'unsupported', codexQuota: 'unsupported', dshQuota: 'supported',
      claudeInput: 'unsupported', claudeDesktop: 'unsupported', claudeDesktopText: 'unsupported',
    })
  }
  await page.goto('about:blank')
  // Exercise a data-saving mobile client where passive previews cannot supply a title.
  await page.evaluateOnNewDocument(() => {
    Object.defineProperty(navigator.connection, 'saveData', { configurable: true, value: true })
  })
  await fixtureCommand(host, 'seed-background')
  await page.goto(origin)
  await openHistory(page)
  await checkMessage(page, 'Acknowledged after upgrade')
  await page.click('[data-testid=back-button]')
  const background = '[data-testid=sessions-screen] [data-session-id="unopened-dsh-session"]'
  await page.waitForSelector(background, { visible: true })
  assert.ok(!(await page.$eval(background, row => row.textContent)).includes('Nightly import review'))
  await fixtureCommand(host, 'rename-background')
  await page.waitForFunction(selector => document.querySelector(selector)?.textContent.includes('Nightly import review'),
    { timeout: 15000 }, background)
  assert.equal((await fixtureCommand(host, 'background-reads')).backgroundReads, 0, 'An unopened title must come from metadata alone')
  console.log('PASS: external DSH rename reached the mobile session list with zero transcript reads')
  await openHistory(page)
  assert.deepEqual(await enrollments(), devices, 'device IDs and public keys must survive maintenance')
  assert.deepEqual(registration, [], 'the returning browser must not log in or pair again')
  if (!process.env.XW_BASELINE_HOST_ENTRY?.includes('upstream-plugin-host')) {
    await verifyPwaConversation(page, { origin, hostId, sessionId: 'upgrade-transcript', checkHistory: () => checkMessage(page, 'Acknowledged after upgrade') })
  }
  console.log('PASS: replacement Web and Relay serve the same mobile browser and running Host; both messages survived in the original session')
  await page.close()
  page = await browser.newPage()
  await verifyParallelHosts(page, hostId)
} catch (error) {
  const healthState = await hostHealth()
  console.error('Host health:', { status: healthState.status, online: healthState.online, reconnecting: healthState.reconnecting })
  const hostLog = await readFile(path.join(dir, 'host/logs/host.log'), 'utf8').catch(() => '')
  const codes = hostLog.match(/"code":"[A-Z_]+"/g)
  if (codes?.length) console.error('Host event codes:', codes.slice(-12).join(' '))
  if (page && !page.isClosed()) {
    const screen = await page.evaluate(() => document.body.innerText).catch(() => '')
    console.error('Test page:', screen.replaceAll(password, '[redacted]').slice(0, 800))
    console.error('Composer state:', await page.evaluate(() => ({
      draftLength: document.querySelector('[data-testid=composer-input]')?.value.length,
      sendDisabled: document.querySelector('[data-testid=composer-send]')?.disabled,
      connection: window.__dshClient?.getState(),
    })).catch(() => ({})))
  }
  throw error
} finally {
  try { await browser?.close() } finally {
    await Promise.all([...children].map(stop))
    await rm(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 })
  }
}
