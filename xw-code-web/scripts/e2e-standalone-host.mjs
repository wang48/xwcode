// E2E: connect the Web console to the standalone Host (agent-only, no Harness)
// and verify Claude sessions render as read-only history.
//
//   APP_URL=http://localhost:8080 DSH_HOST_DEVICE_ID=<standalone host id> node scripts/e2e-standalone-host.mjs
import fs from 'node:fs/promises'
import path from 'node:path'
import puppeteer from 'puppeteer-core'

const APP = process.env.APP_URL ?? 'http://localhost:8080'
const HOST_ID = process.env.DSH_HOST_DEVICE_ID
if (!HOST_ID) { console.error('missing DSH_HOST_DEVICE_ID'); process.exit(2) }
const EMAIL = process.env.DSH_SERVER_ACCOUNT
const PASSWORD = process.env.DSH_SERVER_PASSWORD
if (!EMAIL || !PASSWORD) {
  console.error('missing DSH_SERVER_ACCOUNT / DSH_SERVER_PASSWORD (no default credentials are embedded)')
  process.exit(2)
}
const OUT = path.join(import.meta.dirname, '..', 'app', 'verify-e2e')
const CHROME = process.env.CHROME_PATH
const sleep = ms => new Promise(r => setTimeout(r, ms))

await fs.mkdir(OUT, { recursive: true })
const errors = []
const browser = await puppeteer.launch({
  ...(CHROME ? { executablePath: CHROME } : { channel: 'chrome' }),
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
})
const page = await browser.newPage()
await page.setViewport({ width: 1440, height: 900 })
page.on('pageerror', error => errors.push(String(error)))
page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })

try {
  await page.goto(APP, { waitUntil: 'networkidle2', timeout: 60000 })
  await sleep(1200)
  if (await page.$('[data-testid="login-email"]')) {
    await page.click('[data-testid="login-email"]', { clickCount: 3 })
    await page.type('[data-testid="login-email"]', EMAIL)
    await page.click('[data-testid="login-password"]', { clickCount: 3 })
    await page.type('[data-testid="login-password"]', PASSWORD)
    await page.click('[data-testid="login-submit"]')
  }
  await page.waitForSelector('[data-testid="host-item"]', { timeout: 45000 })
  const hosts = await page.evaluate(() => [...document.querySelectorAll('[data-testid="host-item"]')].map(el => ({
    hostId: el.dataset.hostId, text: (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 80), online: el.dataset.online,
  })))
  console.log('hosts:', JSON.stringify(hosts))
  const picked = await page.evaluate(id => {
    const el = [...document.querySelectorAll('[data-testid="host-item"]')].find(item => item.dataset.hostId === id)
    el?.click()
    return el !== undefined
  }, HOST_ID)
  if (!picked) throw new Error(`standalone host ${HOST_ID} not found`)
  await page.waitForSelector('[data-testid="host-connection-state"][data-state="connected"]', { timeout: 45000 })
  await sleep(3000)
  await page.screenshot({ path: path.join(OUT, 'standalone-host-sessions.png') })

  const state = await page.evaluate(() => ({
    connection: document.querySelector('[data-testid="host-connection-state"]')?.textContent?.trim() ?? '',
    sessions: [...document.querySelectorAll('[data-testid="session-item"]')].map(el => ({
      id: el.dataset.sessionId,
      text: (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 100),
    })).slice(0, 10),
    allSessionIds: [...document.querySelectorAll('[data-testid="session-item"]')].map(el => el.dataset.sessionId),
    workspaces: [...document.querySelectorAll('[data-testid="workspace-item"]')].map(el => (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 120)),
  }))
  console.log('state:', JSON.stringify(state))

  const dump = await page.evaluate(async () => {
    const c = window.__dshClient
    if (!c) return { error: 'no client' }
    try {
      const backends = await c.agentBackends()
      const sessions = await c.listSessions()
      return { backends, total: sessions.length, byBackend: sessions.reduce((acc, s) => ({ ...acc, [s.backend ?? 'harness']: (acc[s.backend ?? 'harness'] ?? 0) + 1 }), {}), claude: sessions.filter(s => s.backend === 'claude').slice(0, 5).map(s => ({ id: s.sessionId, title: s.title })) }
    } catch (error) { return { error: String(error) } }
  })
  console.log('client dump:', JSON.stringify(dump).slice(0, 3000))
  const domClaude = await page.evaluate(() => [...document.querySelectorAll('[data-testid="session-item"]')].filter(el => (el.dataset.sessionId ?? '').startsWith('claude:')).map(el => el.dataset.sessionId))
  console.log('dom claude:', JSON.stringify(domClaude))
  const claudeId = await page.evaluate(() => [...document.querySelectorAll('[data-testid="session-item"]')]
    .find(el => (el.dataset.sessionId ?? '').startsWith('claude:'))?.dataset.sessionId ?? null)
  if (claudeId === null) throw new Error('no Claude session item rendered')
  console.log('claude session:', claudeId)
  await page.evaluate(() => [...document.querySelectorAll('[data-testid="session-item"]')]
    .find(el => (el.dataset.sessionId ?? '').startsWith('claude:'))?.click())
  await sleep(12000)
  await page.screenshot({ path: path.join(OUT, 'standalone-host-claude-readonly.png') })
  const historyDump = await page.evaluate(async (id) => {
    try { const h = await window.__dshClient.history(id, { limit: 50 }); return { count: h.length, roles: h.slice(0, 5).map(m => m.role), text: h.slice(0, 2).map(m => (m.text ?? '').slice(0, 80)) } } catch (error) { return { error: String(error) } }
  }, claudeId)
  console.log('history dump:', JSON.stringify(historyDump).slice(0, 1500))
  const chat = await page.evaluate(() => ({
    title: document.querySelector('[data-testid="chat-title"]')?.textContent?.trim() ?? '',
    readonly: document.body.innerText.includes('只读历史') || document.body.innerText.includes('Beta'),
    messages: document.querySelectorAll('[data-testid="message-list"] > *').length,
    body: document.body.innerText.replace(/\s+/g, ' ').slice(0, 500),
  }))
  console.log('chat:', JSON.stringify(chat))
  if (!chat.readonly) throw new Error('missing read-only history notice')
  if (chat.messages < 1) throw new Error('Claude history rendered no messages')
  if (errors.length > 0) throw new Error(`console/page errors: ${errors.slice(0, 3).join(' | ')}`)
  console.log('STANDALONE E2E PASSED')
} finally {
  await browser.close()
}
