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
import { verifyPwaConversation } from './pwa-conversation.mjs'

const root = path.resolve(import.meta.dirname, '../..')
const webDist = path.join(root, 'xw-code-web/app/dist')
const webEntry = path.join(root, 'xw-code-web/app/server/serve.mjs')
const relayEntry = path.join(root, 'xw-code-desktop/resources/server/dist/main.js')
const baselineWeb = path.resolve(process.env.XW_BASELINE_WEB_DIST ?? webDist)
const baselineWebEntry = path.resolve(process.env.XW_BASELINE_WEB_SERVER ?? webEntry)
const baselineRelay = path.resolve(process.env.XW_BASELINE_RELAY_ENTRY ?? relayEntry)
const hostEntry = path.resolve(process.env.XW_BASELINE_HOST_ENTRY ?? path.join(root, 'xw-code-host/dist/standalone.cjs'))
for (const file of [path.join(webDist, 'index.html'), path.join(baselineWeb, 'index.html'), webEntry, baselineWebEntry, relayEntry, baselineRelay, hostEntry]) await access(file)

const dir = await mkdtemp(path.join(tmpdir(), 'xw-code-upgrade-'))
const dataFile = path.join(dir, 'relay.json')
const account = 'upgrade@example.invalid'
const password = randomUUID()
const env = { ...process.env }
for (const key of Object.keys(env)) if (/^(?:DSH_|CODEX_|ANTHROPIC_|OPENAI_|DEEPSEEK_)/i.test(key)) delete env[key]
const children = new Set()
function run(name, file, extra) {
  const child = spawn(process.execPath, [file], {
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
  child.kill()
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
  const sockets = Array.from({ length: 3 }, () => createServer())
  try {
    await Promise.all(sockets.map(server => new Promise((resolve, reject) => {
      server.once('error', reject).listen(0, '127.0.0.1', resolve)
    })))
    return sockets.map(server => server.address().port)
  } finally {
    await Promise.all(sockets.map(server => new Promise(resolve => server.close(resolve))))
  }
}

const [front, back, health] = await ports()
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

let browser
let page
try {
  const baseline = startServices(baselineWeb, baselineWebEntry, baselineRelay)
  await waitFor('baseline Relay through Web', serviceReady)
  const host = run('Host', path.join(import.meta.dirname, 'fixtures/upgrade-host.mjs'), {
    XW_TEST_HOST_ENTRY: hostEntry, DSH_SERVER_URL: origin, DSH_SERVER_ACCOUNT: account,
    DSH_SERVER_PASSWORD: password, DSH_HOST_DATA_DIR: path.join(dir, 'host'),
    DSH_HOST_NAME: 'Upgrade fixture', DSH_HOST_HEALTH_PORT: String(health),
    DSH_HOST_CODEX: '0', DSH_HOST_CLAUDE: '0', DSH_HOST_FORCE_RELAY: '1',
  })
  await waitFor('enrolled Host online', async () => (await hostHealth()).online)
  const hostId = (await hostHealth()).hostDeviceId
  console.log('Baseline Web, Relay and enrolled Host online')
  browser = await puppeteer.launch({
    ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }),
    headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'],
    userDataDir: path.join(dir, 'browser'), defaultViewport: { width: 393, height: 852, isMobile: true, hasTouch: true },
  })
  page = await browser.newPage()
  page.setDefaultTimeout(45000)
  await page.goto(origin)
  await page.waitForSelector('[data-testid=login-email]', { visible: true })
  await page.type('[data-testid=login-email]', account)
  await page.type('[data-testid=login-password]', password)
  await page.click('[data-testid=login-submit]')
  const hostButton = await page.waitForSelector('[data-testid=host-item][data-host-id="' + hostId + '"]', { visible: true })
  await hostButton.click()
  await openHistory(page)
  console.log('Original session history rendered on the mobile viewport')
  await send(page, 'before upgrade')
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
    // This fixture has a DSH carrier and explicitly disables Codex. Exercise
    // the production Host bundle and the browser's authenticated describe RPC.
    const features = await page.evaluate(() => window.__dshClient.hostRuntimeCapabilities())
    assert.deepEqual(features, {
      hostDeviceId: hostId, codexSubmit: 'unsupported', codexNativeQueue: 'unsupported', codexQueueManagement: 'unsupported',
      codexServiceTier: 'unsupported', codexQuota: 'unsupported', dshQuota: 'supported', claudeInput: 'unsupported',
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
