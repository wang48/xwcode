// Run after building app/. Set CHROME_PATH if Chrome is installed elsewhere.
// An isolated loopback server and temporary browser contexts keep real accounts out of the test.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import path from 'node:path'
import { once } from 'node:events'

const puppeteer = createRequire(import.meta.url)('puppeteer-core')
const dist = path.resolve(process.env.APP_DIST ?? path.join(import.meta.dirname, '../app/dist'))
await readFile(path.join(dist, 'index.html'))
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' }
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost')
  const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1)
  if (!/^(index\.html|favicon\.svg|assets\/[\w.-]+\.(css|js))$/.test(file)) {
    res.writeHead(404).end()
    return
  }
  try {
    const body = await readFile(path.join(dist, file))
    res.writeHead(200, { 'Content-Type': mime[path.extname(file)] }).end(body)
  } catch {
    res.writeHead(404).end()
  }
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const url = `http://127.0.0.1:${server.address().port}/?mock=1`
const failures = []

// Install a host catalog with identical IDs and titles in both agents.
// Only the mock's public data calls are substituted. Navigation, polling,
// sorting and rendering still go through the production app.
function installFixture(harnessState) {
  const client = window.__dshClient
  const preferenceKey = JSON.stringify(['remote.hostPreferences.v1', location.origin, 'reader@example.test'])
  localStorage.setItem(preferenceKey, JSON.stringify({
    'host-studio': { alias: 'Studio alias', sources: ['codex', 'pi'] },
    'host-office': { alias: 'Office alias', sources: ['harness', 'codex'] },
    'host-laptop': { alias: 'Office alias', sources: ['harness'] },
  }))
  let activeHost
  const connect = client.connect.bind(client)
  client.connect = async host => {
    await connect(host)
    activeHost = host.deviceId
  }
  const nativeState = () => activeHost === 'host-office' ? 'unavailable' : harnessState
  const now = Date.now()
  const groups = ['harness', 'codex'].flatMap(backend =>
    ['ws-web', 'other'].map(workspaceId => ({
      workspaceId, backend, title: workspaceId === 'ws-web' ? 'Shared' : 'Other',
      path: '/' + backend + '/' + workspaceId, sessionIds: [],
    })),
  )
  const sessions = [
    { sessionId: 's-1', workspaceId: 'ws-web', backend: 'harness', title: 'H shared', updatedAt: now - 10000 },
    { sessionId: 's-3', workspaceId: 'other', backend: 'harness', title: 'H other', updatedAt: now - 1000 },
    { sessionId: 'codex:review-1', workspaceId: 'ws-web', backend: 'codex', title: 'C shared ' + '中英文长会话标题 LongTitle'.repeat(24), updatedAt: now - 12000 },
    { sessionId: 'codex:other', workspaceId: 'other', backend: 'codex', title: 'C other', updatedAt: now - 2000 },
  ]
  client.agentBackends = async () => ['harness', 'codex'].map(backend => ({ backend, available: backend !== 'harness' || nativeState() !== 'unavailable' }))
  client.listSessions = async () => sessions.filter(s => s.backend !== 'harness' || nativeState() === 'ready').map(session => ({ ...session }))
  const readSource = client.listBackendCatalog.bind(client)
  window.failNativeRead = false
  client.listBackendCatalog = async backend => {
    if (backend === 'harness' && window.failNativeRead) throw new Error('Fixture: directory read failed')
    return readSource(backend)
  }
  client.listWorkspaces = async () => groups.map(group => ({
    ...group,
    sessionIds: sessions.filter(s => s.backend === group.backend && s.workspaceId === group.workspaceId).map(s => s.sessionId),
  }))
  window.addMockCodexSession = () => sessions.push({
    sessionId: 'codex:new', workspaceId: 'ws-web', backend: 'codex', title: 'New Codex session', updatedAt: now + 1000,
  })
}

const section = (root, agent) => `${root} .backend-section[aria-label="${agent}"]`
const group = (root, agent, id) => `${section(root, agent)} [data-workspace-id="${id}"]`
const source = (root, agent) => section(root, agent) + ' .backend-section-toggle'
const expanded = (page, selector) => page.$eval(selector, el => el.getAttribute('aria-expanded') === 'true')
const row = (root, agent, id) => `${section(root, agent)} [data-session-id="${id}"]`

async function checkIndentation(page, root) {
  const selectors = [source(root, 'DSH') + ' span', group(root, 'DSH', 'other') + ' .session-group-title', row(root, 'DSH', 's-3') + ' .session-row-title']
  const positions = await Promise.all(selectors.map(selector => page.$eval(selector, el => el.getBoundingClientRect().left)))
  console.log('  Label positions (source, project, session):', positions.join(', '))
  const [sourceLeft, projectLeft, sessionLeft] = positions
  assert.ok(projectLeft > sourceLeft && projectLeft - sourceLeft <= 20, 'Project should sit one small indent below its source')
  assert.ok(Math.abs(projectLeft - sessionLeft) <= 1, 'Project and session titles should share their text edge')
}

async function prepare(browser, mobile, harnessState = 'ready') {
  const ctx = await browser.createBrowserContext()
  const page = await ctx.newPage()
  await page.setViewport(mobile
    ? { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }
    : { width: 1440, height: 900 })
  page.setDefaultTimeout(12000)
  await page.goto(url)
  await page.waitForSelector('[data-testid="login-email"]')
  await page.evaluate(installFixture, harnessState)
  await page.type('[data-testid="login-email"]', 'reader@example.test')
  await page.type('[data-testid="login-password"]', 'local-fixture')
  await page.click('[data-testid="login-submit"]')
  const host = '[data-testid="host-item"][data-host-id="host-studio"]'
  await page.waitForSelector(host, { visible: true })
  await page.click(host)
  const root = mobile ? '[data-testid="sessions-screen"]' : '[data-testid="sidebar"]'
  await page.waitForSelector(row(root, 'Codex', 'codex:review-1'), { visible: true })
  return { ctx, page, root }
}

async function check(name, run) {
  try {
    await run()
    console.log('PASS', name)
  } catch (error) {
    failures.push(name)
    console.error('FAIL', name, '\n', error.stack)
  }
}

async function openInputControls(page) {
  assert.equal(await page.$('[data-testid="writer-notice"]'), null)
  const before = await page.$eval('.composer', el => el.getBoundingClientRect().height)
  await page.click('[data-testid="composer-plus"]')
  await page.click('[data-testid="session-control-menu"]')
  const panel = '.composer-pop[data-kind="input-control"]'
  await page.waitForSelector(panel + ' [data-testid="writer-notice"]', {visible: true})
  await page.$eval(panel, el => Promise.all(el.getAnimations().map(animation => animation.finished)))
  const bounds = await page.$eval(panel, el => {
    const rect = el.getBoundingClientRect()
    const composer = el.closest('.composer').getBoundingClientRect()
    return { height: composer.height, above: rect.bottom <= composer.top, left: rect.left, right: rect.right, width: innerWidth }
  })
  assert.ok(Math.abs(bounds.height - before) < 1 && bounds.above && bounds.left >= 0 && bounds.right <= bounds.width + 1, JSON.stringify(bounds))
}

async function checkInputHandoff(page) {
  const sessionId = 'codex:review-1'
  const input = '[data-testid="composer-input"]'
  const button = '[data-testid="write-control-action"]'
  await page.evaluate(id => {
    const client = window.__dshClient
    window.handoffCalls = []
    window.handoffPrompts = []
    window.originalPrompt = client.prompt
    client.prompt = async (sessionId, text, images) => {
      window.handoffPrompts.push([sessionId, text, images?.[0]?.name])
      throw Object.assign(new Error('Writer held'), { code: 'CODEX_THREAD_BUSY' })
    }
    window.handoffResult = { status: 'external', canRelease: false }
    client.controlCodexSession = async (sessionId, action, turnId) => {
      window.handoffCalls.push([sessionId, action, turnId ?? null])
      if (window.delayHandoff) {
        window.delayHandoff = false
        await new Promise(resolve => { window.completeHandoff = resolve })
      }
      return window.handoffResult
    }
    client.emit({ type: 'session/observed', sessionId: id, state: 'idle' })
  }, sessionId)
  await page.type(input, '交接草稿')
  const draft = await page.$eval(input, el => el.value)
  const attachImage = () => page.$eval('[data-testid="composer-image-input"]', el => {
    const transfer = new DataTransfer()
    const pixel = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='), c => c.charCodeAt(0))
    transfer.items.add(new File([pixel], 'draft.png', { type: 'image/png' }))
    el.files = transfer.files
    el.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await attachImage()
  await page.waitForSelector('[data-testid="composer-image-preview"]')
  await page.click('[data-testid="composer-send"]')
  await openInputControls(page)
  await page.waitForSelector(button, { visible: true })
  await page.evaluate(() => { window.delayHandoff = true })
  await page.click(button)
  await page.waitForFunction(() => document.querySelector('[data-testid="write-control-action"]')?.textContent === '取消等待')
  assert.match(await page.$eval('.writer-notice-copy', el => el.textContent), /正在检查输入权/)
  await page.click(button)
  await page.evaluate(() => window.completeHandoff())
  await page.waitForFunction(() => document.querySelector('[data-testid="write-control-action"]')?.textContent === '接回输入')
  await page.click(button)
  await page.waitForFunction(() => document.querySelector('.writer-notice-copy')?.textContent.includes('原生 Codex'))
  assert.match(await page.$eval('.writer-notice-copy', el => el.textContent), /原生 Codex/)
  const otherTab = await page.browserContext().newPage()
  try {
    await otherTab.bringToFront()
    await page.waitForFunction(() => document.querySelector('.writer-notice-copy')?.textContent.includes('切到后台后已取消等待'), { polling: 100 })
    await page.bringToFront()
  } finally {
    await otherTab.close()
  }
  await page.waitForFunction(() => document.querySelector('[data-testid="write-control-action"]')?.textContent === '接回输入')
  assert.ok(await page.$eval('[data-testid="composer-send"]', el => el.disabled))
  await page.focus(input)
  await page.keyboard.press('Enter')
  if (await page.evaluate(() => matchMedia('(pointer: coarse)').matches)) {
    for (const width of [320, 393, 430]) {
      await page.setViewport({ width, height: 820, isMobile: true, hasTouch: true, deviceScaleFactor: 2 })
      const fits = await page.evaluate(() => {
        const box = selector => document.querySelector(selector).getBoundingClientRect()
        const copy = box('.writer-notice-copy'), actions = box('.writer-notice-actions')
        return copy.bottom <= actions.top && copy.width >= 160 && actions.right <= innerWidth
          && box('.fork-session').right <= innerWidth && box('.write-control-action').height >= 44
      })
      assert.ok(fits, 'Handoff instructions and actions must fit at width ' + width)
    }
  }
  await page.evaluate(() => { window.handoffResult = { status: 'busy', canRelease: false } })
  // Cancelling before the first retry must not acquire a lock while the user edits.
  await new Promise(resolve => setTimeout(resolve, 2200))
  assert.equal(await page.evaluate(() => window.handoffCalls.length), 2)
  await page.click(button)
  await page.waitForFunction(() => document.querySelector('.writer-notice-copy')?.textContent.includes('正在等待接回输入'))
  await page.evaluate(() => { window.handoffResult = { status: 'unsupported', canRelease: false } })
  await page.waitForFunction(() => document.querySelector('[data-testid="composer-send"]').dataset.state === 'retry')
  // The owner releases the original thread while this page is waiting.
  await page.evaluate(() => { window.handoffResult = { status: 'external', canRelease: false } })
  await page.click(button)
  await page.waitForFunction(() => document.querySelector('[data-testid="write-control-action"]')?.textContent === '取消等待')
  await page.evaluate(() => { window.handoffResult = { status: 'ready', canRelease: true } })
  await page.waitForFunction(() => !document.querySelector('[data-testid="composer-send"]').disabled
    && document.querySelector('[data-testid="write-control-action"]')?.textContent === '交还输入权')
  assert.deepEqual(await page.evaluate(() => window.handoffPrompts), [[sessionId, draft, 'draft.png']])
  assert.equal(await page.$eval(input, el => el.value), draft)
  await page.click('[data-testid="remove-image"]')
  await page.evaluate(() => { window.__dshClient.prompt = window.originalPrompt })
  const owner = turnId => page.evaluate((id, turnId) => {
    const client = window.__dshClient
    client.emit({ type: 'session/observed', sessionId: id, state: 'active' })
    client.emit({ type: 'session/writeControl', sessionId: id, control: { canRelease: true, turnId } })
  }, sessionId, turnId)
  await owner('turn-1')
  await page.waitForSelector(button, { visible: true })
  assert.ok(await page.$('.composer-pop[data-kind="input-control"] ' + button))
  await page.click(button)
  await page.waitForFunction(() => document.querySelector('[data-testid="write-control-action"]')?.textContent === '停止并交还')
  await page.click('.writer-notice-actions .link-btn')
  await page.click(button)
  // A new turn supersedes a confirmation for the previous one.
  await owner('turn-2')
  await page.waitForFunction(() => document.querySelector('[data-testid="write-control-action"]')?.textContent === '交还输入权')
  await page.click(button)
  assert.equal(await page.evaluate(() => window.handoffCalls.length), 6)
  await page.evaluate(() => { window.handoffResult = { status: 'stopping', canRelease: false } })
  await page.click(button)
  await page.waitForFunction(() => document.querySelector('.writer-notice-copy')?.textContent.includes('正在停止本轮'))
  assert.deepEqual(await page.evaluate(() => window.handoffCalls), [
    ...Array(6).fill([sessionId, 'acquire', null]), [sessionId, 'release', 'turn-2'],
  ])
  await page.evaluate(id => {
    window.__dshClient.emit({ type: 'session/writeControl', sessionId: id, control: { canRelease: false } })
    window.__dshClient.emit({ type: 'session/observed', sessionId: id, state: 'idle' })
  }, sessionId)
  await page.keyboard.press('Escape')
  await page.waitForSelector(button, { hidden: true })
  // An idle, materialized writer can be yielded without stopping a turn.
  await page.evaluate(id => {
    window.handoffResult = { status: 'released', canRelease: false }
    window.__dshClient.emit({ type: 'session/writeControl', sessionId: id, control: { canRelease: true } })
  }, sessionId)
  await openInputControls(page)
  await page.click(button)
  await page.waitForFunction(() => {
    const last = window.handoffCalls.at(-1)
    return last?.[1] === 'release' && last[2] === null
  })
  await page.keyboard.press('Escape')
  await page.waitForSelector(button, { hidden: true })
  assert.deepEqual(await page.evaluate(() => window.handoffCalls.at(-1)), [sessionId, 'release', null])
  assert.equal(await page.$eval(input, el => el.value), draft)
  await page.evaluate(id => {
    const client = window.__dshClient
    window.autoSubmissions = []
    client.submitCodexInput = async (sessionId, text) => {
      window.autoSubmissions.push([sessionId, text])
      return 'steered'
    }
    client.emit({ type: 'session/observed', sessionId: id, state: 'active' })
    client.emit({ type: 'session/writeControl', sessionId: id, control: { canRelease: false, canTakeOver: true, turnId: 'peer-turn' } })
  }, sessionId)
  const send = '[data-testid="composer-send"]:enabled'
  await page.waitForSelector(send)
  assert.equal(await page.$(button), null)
  await page.$eval(input, el => el.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', isComposing:true, bubbles:true, cancelable:true})))
  assert.deepEqual(await page.evaluate(() => window.autoSubmissions), [])
  await page.focus(input)
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => document.querySelector('[data-testid="composer-input"]').value === '')
  assert.deepEqual(await page.evaluate(() => window.autoSubmissions), [[sessionId, draft]])
  assert.deepEqual(await page.evaluate(() => window.handoffCalls.at(-1)), [sessionId, 'release', null])
  await page.evaluate(id => {
    const client = window.__dshClient
    window.externalQueue = []
    window.handoffResult = { status: 'external', canRelease: false, canQueue: true }
    client.submitCodexInput = async (sessionId, text, images) => {
      window.externalQueue.push([sessionId, text, images?.[0]?.name])
      if (window.externalQueue.length === 1) throw new Error('未确认是否排队')
      if (window.delayQueue) await new Promise(resolve => { window.finishQueue = resolve })
      return 'queued'
    }
    client.emit({ type: 'session/observed', sessionId: id, state: 'idle' })
    client.emit({ type: 'session/writeControl', sessionId: id, control: { canRelease: false, canQueue: true } })
  }, sessionId)
  await page.type(input, '原窗口处理')
  await page.waitForSelector(send)
  await attachImage()
  await page.waitForSelector('[data-testid="composer-image-preview"]')
  assert.equal(await page.$('[data-testid="queue-to-original"]'), null)
  await openInputControls(page)
  await page.click(button)
  await page.waitForFunction(() => document.querySelector('[data-testid="write-control-action"]')?.textContent === '取消等待')
  const backgroundTab = await page.browserContext().newPage()
  try {
    await backgroundTab.bringToFront()
    await page.waitForFunction(() => document.querySelector('.writer-notice-copy')?.textContent.includes('切到后台后已取消等待'), {polling:100})
    await page.bringToFront()
  } finally {
    await backgroundTab.close()
  }
  await page.waitForSelector(send)
  assert.deepEqual(await page.evaluate(() => window.externalQueue), [])
  await page.click(send)
  await page.waitForFunction(() => document.querySelector('.composer')?.textContent.includes('未确认'))
  assert.equal(await page.$eval(input, el => el.value), '原窗口处理')
  assert.ok(await page.$('[data-testid="composer-image-preview"]'))
  await page.click(send)
  await page.waitForFunction(() => document.querySelector('[data-testid="composer-input"]').value === '')
  assert.deepEqual(await page.evaluate(() => window.externalQueue), Array(2).fill([sessionId, '原窗口处理', 'draft.png']))
  assert.equal(await page.$('[data-testid="composer-image-preview"]'), null)
  await attachImage()
  await page.waitForSelector(send)
  await page.evaluate(() => { window.delayQueue = true })
  await page.click(send)
  await page.waitForFunction(() => typeof window.finishQueue === 'function')
  await page.type(input, '下一条')
  await page.evaluate(() => window.finishQueue())
  await page.waitForSelector('[data-testid="composer-image-preview"]', { hidden: true })
  assert.deepEqual(await page.evaluate(() => window.externalQueue.at(-1)), [sessionId, '', 'draft.png'])
  assert.equal(await page.$eval(input, el => el.value), '下一条')
  assert.equal(await page.$('[data-testid="composer-stop"]'), null)
  await page.evaluate(id => window.__dshClient.emit({ type: 'session/writeControl', sessionId: id, control: { canRelease: false } }), sessionId)
}

async function checkUsageFooter(page, mobile) {
  const sessionId = 'codex:review-1'
  const setUsage = data => page.evaluate((sessionId, usage) => {
    window.__dshClient.sessionUsage = async () => usage
    window.__dshClient.emit({ type: 'usage/updated', sessionId, usage })
  }, sessionId, data)
  const openDetail = async (kind, text) => {
    const trigger = '[data-testid="stats-' + kind + '-trigger"]'
    const dialog = '[data-testid="stats-' + kind + '-popover"]'
    await page.click(trigger)
    await page.waitForSelector(dialog + '[data-state="open"]', { visible: true })
    assert.match(await page.$eval(dialog, el => el.innerText), text)
    await page.keyboard.press('Escape')
    await page.waitForSelector(dialog, { hidden: true })
    assert.ok(await page.$eval(trigger, el => el === document.activeElement))
  }

  const sessionStats = { turns: 46, steps: 2438 }
  await page.evaluate((sessionId, sessionStats) => {
    const client = window.__dshClient
    let finishSnapshot
    client.sessionUsage = () => new Promise(resolve => { finishSnapshot = resolve })
    client.emit({ type: 'assistant/done', sessionId })
    if (!finishSnapshot) throw new Error('The completion event did not request a usage snapshot')
    client.emit({ type: 'usage/updated', sessionId, usage: { sessionStats } })
    finishSnapshot({ totalTokens: 1000 })
    client.sessionUsage = async () => ({ sessionStats })
  }, sessionId, sessionStats)
  await page.waitForFunction(() => document.querySelector('[data-testid="stat-steps"]')?.textContent === '2438 步')
  await openDetail('session', /2438/)
  assert.equal(await page.$('[data-testid="stats-detail-trigger"]'), null)

  await setUsage({ sessionStats, totalTokens: 9900000, cacheHitPercent: 98, decodeTokensPerSecond: 254, contextTokens: 15000, contextWindow: 100000 })
  await page.waitForSelector('[data-testid="stats-context-trigger"]', { visible: true })
  const bounds = await page.$eval('.composer-stats', el => ({
    top: el.getBoundingClientRect().top,
    bottomGap: innerHeight - el.getBoundingClientRect().bottom,
    composerGap: el.getBoundingClientRect().top - document.querySelector('.composer').getBoundingClientRect().bottom,
    groups: [...el.querySelectorAll('button')].map(button => button.getBoundingClientRect().top),
  }))
  assert.equal(bounds.groups.length, 3)
  assert.ok(bounds.groups.every(top => Math.abs(top - bounds.top) <= 1))
  assert.ok(bounds.composerGap >= 0 && bounds.composerGap <= 3)
  assert.ok(bounds.bottomGap >= 0 && bounds.bottomGap <= 5)
  assert.equal(await page.$eval('.stat-cache', el => el.clientWidth > 0), !mobile)
  await openDetail('session', /46/)
  await openDetail('detail', /98%/)
  await openDetail('context', /15%/)
}

async function checkCodexLimitNotice(page) {
  const sessionId = 'codex:review-1'
  const notice = '[data-testid="codex-turn-error"]'
  await page.evaluate(id => {
    const client = window.__dshClient
    const message = { id: id + ':turn-1:usage-limit', role: 'notice', noticeKind: 'codex-usage-limit',
      text: 'Codex 订阅额度已用完。请在额度重置后重试。' }
    client.emit({ type: 'session/updated', sessionId: id, running: true })
    client.emit({ type: 'message/updated', sessionId: id, message })
    client.emit({ type: 'assistant/done', sessionId: id })
    client.emit({ type: 'session/updated', sessionId: id, running: false })
    // Reconnecting can deliver the same failed turn again.
    client.emit({ type: 'message/updated', sessionId: id, message })
  }, sessionId)
  await page.waitForSelector(notice, { visible: true })
  assert.equal(await page.$$eval(notice, nodes => nodes.length), 1)
  assert.match(await page.$eval(notice, el => el.innerText), /Codex 订阅额度已用完/)
  assert.deepEqual(await page.$eval(notice + ' a', el => [el.href, el.target, el.relList.contains('noopener')]),
    ['https://chatgpt.com/codex/settings/usage', '_blank', true])
  await page.waitForSelector('[data-testid="composer-send"]', { visible: true })
  assert.equal(await page.$('[data-testid="composer-stop"]'), null)
}

async function verifyRailPopover(page, selector) {
  const trigger = '[data-testid="host-menu"]'
  await page.waitForSelector(trigger, { visible: true })
  for (const delayAnchor of [false, true]) {
    const frames = await page.evaluate(async (selector, trigger, delayAnchor) => {
      const button = document.querySelector(trigger)
      const rail = button.closest('.desktop-rail')
      const frame = () => new Promise(resolve => requestAnimationFrame(resolve))
      button.click()
      // Exercise the first layout while Chrome is replacing the toolbar/rail.
      if (delayAnchor) button.style.display = 'none'
      const samples = []
      try {
        for (let i = 0; i < 16; i++) {
          await frame()
          if (i === 4) button.style.removeProperty('display')
          const panel = document.querySelector(selector)
          if (!panel) continue
          // Rows and error messages can change the height between frames.
          if (i === 9) panel.style.paddingBottom = '52px'
          if (getComputedStyle(panel).visibility !== 'visible') continue
          const anchor = button.getBoundingClientRect()
          const box = panel.getBoundingClientRect()
          samples.push({
            frame: i, anchorWidth: anchor.width,
            dx: box.left - rail.getBoundingClientRect().right - 8,
            dy: box.top - Math.max(8, anchor.bottom - box.height),
          })
        }
      } finally {
        button.style.removeProperty('display')
      }
      return samples
    }, selector, trigger, delayAnchor)
    assert.ok(frames.length >= 6)
    assert.ok(frames.every(f => f.anchorWidth > 0 && Math.abs(f.dx) <= 1 && Math.abs(f.dy) <= 1), JSON.stringify(frames))
    await page.keyboard.press('Escape')
    await page.waitForSelector(selector, { hidden: true })
  }
}

let browser
try {
  browser = await puppeteer.launch({
    ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }),
    headless: true,
  })
  const desktop = await prepare(browser, false)
  const { page, root } = desktop
  await check('Desktop / every visible frame of the host picker stays anchored as its contents resize', () =>
    verifyRailPopover(page, '[data-testid="host-picker"]'))
  await check('Desktop / signed-out server form opens at the rail from the first visible frame', async () => {
    const ctx = await browser.createBrowserContext()
    try {
      const home = await ctx.newPage()
      await home.setViewport({ width: 1200, height: 780 })
      await home.evaluateOnNewDocument(() => {
        window.desktopClient = { status: async () => ({ defaultAddress: 'http://localhost' }) }
      })
      await home.goto(url)
      await verifyRailPopover(home, '.server-connect-dropdown')
    } finally { await ctx.close() }
  })
  await check('Desktop / compact source indent and aligned session titles', () => checkIndentation(page, root))
  await check('Desktop / each source shows its own path and rows for the same workspace ID', async () => {
    for (const [agent, backend] of [['DSH', 'harness'], ['Codex', 'codex']]) {
      for (const id of ['ws-web', 'other']) {
        const selector = group(root, agent, id)
        assert.equal(await page.$eval(selector, el => el.title), '/' + backend + '/' + id)
        const ids = await page.$eval(selector, el => Array.from(el.parentElement.querySelectorAll('[data-session-id]'), item => item.dataset.sessionId))
        assert.equal(ids.length, 1)
        assert.equal(ids[0].startsWith('codex:'), agent === 'Codex')
      }
    }
  })
  await check('Desktop / toggling a source or a same-named project leaves its sibling independent', async () => {
    await page.click(group(root, 'DSH', 'ws-web'))
    assert.equal(await expanded(page, group(root, 'DSH', 'ws-web')), false)
    assert.equal(await expanded(page, group(root, 'Codex', 'ws-web')), true)
    await page.click(source(root, 'Codex'))
    assert.equal(await expanded(page, source(root, 'DSH')), true)
    await page.click(source(root, 'Codex'))
    assert.equal(await expanded(page, group(root, 'DSH', 'ws-web')), false)
    assert.equal(await expanded(page, group(root, 'Codex', 'ws-web')), true)
  })
  await check('Desktop / a polled Codex session reorders only Codex and preserves both fold states', async () => {
    await page.evaluate(() => window.addMockCodexSession())
    await page.waitForSelector(row(root, 'Codex', 'codex:new'), { visible: true })
    const order = agent => page.$$eval(section(root, agent) + ' [data-workspace-id]', els => els.map(el => el.dataset.workspaceId))
    assert.deepEqual(await order('Codex'), ['ws-web', 'other'])
    assert.deepEqual(await order('DSH'), ['other', 'ws-web'])
    assert.equal(await page.$(row(root, 'DSH', 'codex:new')), null)
    assert.equal(await expanded(page, group(root, 'DSH', 'ws-web')), false)
    assert.equal(await expanded(page, group(root, 'Codex', 'ws-web')), true)
  })
  await check('Desktop / a legacy source preference restores DSH without changing the other choices or alias', async () => {
    await page.click('[data-testid="host-menu"]')
    const settings = '[aria-label="Studio alias 的主机设置"]'
    await page.waitForSelector(settings, { visible: true })
    await page.click(settings)
    assert.equal(await page.$eval('[data-source="harness"]', el => el.checked && el.disabled), true)
    await page.click('.host-preferences [type="submit"]')
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem(JSON.stringify(['remote.hostPreferences.v1', location.origin, 'reader@example.test']))))
    assert.deepEqual(saved['host-studio'], { alias: 'Studio alias', sources: ['harness', 'codex', 'pi'] })
    assert.deepEqual(saved['host-office'], { alias: 'Office alias', sources: ['harness', 'codex'] })
  })
  await check('Desktop / selecting a long title keeps the same sidebar width and row height', async () => {
    const selector = row(root, 'Codex', 'codex:review-1')
    const measure = () => page.$eval(selector, button => {
      const title = button.querySelector('.session-row-title')
      const status = button.querySelector('.session-row-time').getBoundingClientRect()
      const box = button.getBoundingClientRect()
      return {
        size: [button.closest('[data-testid="sidebar"]').clientWidth, box.width, box.height],
        truncated: title.scrollWidth > title.clientWidth && getComputedStyle(title).whiteSpace === 'nowrap',
        statusFits: title.getBoundingClientRect().right <= status.left + 1 && status.right <= box.right,
      }
    })
    const before = await measure()
    assert.ok(before.truncated && before.statusFits)
    await page.click(selector)
    await page.waitForSelector(selector + '[aria-current="true"]')
    assert.deepEqual(await measure(), before)
  })
  await check('Desktop / footer metrics open even with counts only and sit on one bottom row', () => checkUsageFooter(page, false))
  await check('Desktop / automatic Enter, image queue receipts and manual release on the original thread', () => checkInputHandoff(page))
  await check('Desktop / a failed Codex turn shows one quota notice and leaves stop mode', () => checkCodexLimitNotice(page))
  await check('Mobile / reopening shows previous text before delayed history and reconciles live messages', async () => {
    const id = 'codex:review-1'
    await page.evaluate(sessionId => {
      window.__dshClient.emit({ type: 'session/transcript', sessionId, awaitingSync: false,
        messages: [{ id: 'cached', role: 'assistant', text: 'Previous conversation preview' }] })
    }, id)
    await page.waitForFunction(() => Object.keys(localStorage).some(k => k.startsWith('remote.history.v1:') &&
      localStorage.getItem(k).includes('Previous conversation preview')))
    const reopened = await desktop.ctx.newPage()
    try {
      await reopened.setViewport({ width: 393, height: 852, isMobile: true, hasTouch: true })
      await reopened.goto(url)
      await reopened.waitForFunction(() => Boolean(window.__dshClient))
      await reopened.evaluate(installFixture, 'ready')
      await reopened.evaluate(() => {
        window.syncingSubmissions = []
        window.__dshClient.submitCodexInput = async (sessionId, text) => {
          window.syncingSubmissions.push([sessionId, text])
          return 'queued'
        }
        window.__dshClient.history = () => new Promise((resolve, reject) => {
          window.finishHistory = resolve
          window.failHistory = () => reject(new Error('Temporary read failure'))
        })
      })
      const conversation = row('[data-testid="sessions-screen"]', 'Codex', id)
      await reopened.waitForSelector(conversation, {visible: true})
      await reopened.click(conversation)
      await reopened.waitForSelector('[data-testid="history-preview-status"]', {visible: true})
      assert.match(await reopened.$eval('[data-testid="message-list"]', el => el.innerText), /Previous conversation preview/)
      await reopened.waitForFunction(() => typeof window.finishHistory === 'function')
      await reopened.type('[data-testid="composer-input"]', 'continue during sync')
      const send = '[data-testid="composer-send"]'
      const subscription = sessionId => window.__dshClient.emit({ type: 'session/inputSubscription', sessionId, connected: true })
      await reopened.evaluate(subscription, 'codex:other')
      assert.ok(await reopened.$eval(send, el => el.disabled), 'a different thread cannot enable this composer')
      await reopened.evaluate(subscription, id)
      await reopened.waitForFunction(selector => !document.querySelector(selector).disabled, {}, send)
      await reopened.click(send)
      await reopened.waitForFunction(() => window.syncingSubmissions.length === 1)
      assert.deepEqual(await reopened.evaluate(() => window.syncingSubmissions), [[id, 'continue during sync']])
      await reopened.evaluate(sessionId => {
        window.failHistory()
        window.finishHistory = undefined
        const client = window.__dshClient
        const openSession = client.openSession.bind(client)
        client.openSession = async id => {
          await openSession(id)
          client.emit({ type: 'session/transcript', sessionId, awaitingSync: false,
            messages: [{ id: 'interim', role: 'assistant', text: 'Snapshot during subscription' }] })
        }
      }, id)
      const retry = '[data-testid="history-preview-status"] button'
      await reopened.waitForSelector(retry, {visible: true})
      await reopened.click(retry)
      await reopened.waitForFunction(() => typeof window.finishHistory === 'function')
      await reopened.evaluate(sessionId => {
        window.__dshClient.emit({ type: 'message/added', sessionId, message: { id: 'live', role: 'assistant', text: 'Live update' } })
        window.finishHistory([{ id: 'authoritative', role: 'user', text: 'Authoritative history' }])
      }, id)
      await reopened.waitForFunction(() => document.querySelector('[data-testid="message-list"]')?.textContent.includes('Authoritative history'))
      const refreshed = await reopened.$eval('[data-testid="message-list"]', el => el.textContent)
      assert.match(refreshed, /Authoritative history/)
      assert.match(refreshed, /Live update/)
      assert.doesNotMatch(refreshed, /Previous conversation preview|Snapshot during subscription/)
      await reopened.click('[aria-label="返回会话列表"]')
      await reopened.evaluate(() => {
        const client = window.__dshClient
        client.openSession = async () => {}
        client.history = async () => { throw new Error('CODEX_UPSTREAM_ERROR') }
      })
      await reopened.click(row('[data-testid="sessions-screen"]', 'Codex', 'codex:other'))
      await reopened.waitForSelector(retry, { visible: true })
      const syncError = await reopened.$eval('[data-testid="history-preview-status"]', el => el.innerText)
      assert.match(syncError, /Codex 暂时无法同步会话历史/)
      assert.doesNotMatch(syncError, /本机缓存/)
      await reopened.evaluate(() => {
        const client = window.__dshClient
        client.openSession = async id => client.emit({ type: 'session/transcript', sessionId: id, awaitingSync: false,
          messages: [{ id: 'restored', role: 'user', text: 'Recovered from live transcript' }] })
      })
      await reopened.click(retry)
      await reopened.waitForFunction(() => document.querySelector('[data-testid="message-list"]')?.textContent.includes('Recovered from live transcript'))
      assert.equal(await reopened.$('[data-testid="history-preview-status"]'), null)
      await reopened.evaluate(() => {
        const client = window.__dshClient
        const sessionId = 'codex:other'
        client.emit({ type: 'session/observed', sessionId, state: 'unknown' })
        client.emit({ type: 'session/updated', sessionId, running: false })
        client.emit({ type: 'session/transcript', sessionId, awaitingSync: 'pending',
          messages: [{ id: 'unconfirmed', role: 'assistant', text: 'History from another application' }] })
      })
      await reopened.waitForFunction(() => document.querySelector('[data-testid="message-list"]')?.textContent.includes('暂时无法确认本轮状态'))
      assert.equal(await reopened.$('[data-testid="turn-status"][data-state="syncing"]'), null)
    } finally { await reopened.close() }
  })
  await check('A second window displays the saved catalog while the live catalog request is pending', async () => {
    const next = await desktop.ctx.newPage()
    await next.setViewport({ width: 393, height: 800, isMobile: true, hasTouch: true })
    await next.evaluateOnNewDocument(() => {
      let activeClient
      const gate = new Promise(resolve => { window.releaseCatalog = resolve })
      Object.defineProperty(window, '__dshClient', {
        get: () => activeClient,
        set(client) {
          activeClient = client
          for (const method of ['listWorkspaces', 'listSessions']) {
            client[method] = async () => { window.catalogRequested = true; await gate; return [] }
          }
          client.listBackendCatalog = async () => ({ sessions: [], workspaces: [] })
        },
      })
    })
    await next.goto(url)
    await next.waitForFunction(() => window.catalogRequested)
    const savedRow = row('[data-testid="sessions-screen"]', 'Codex', 'codex:review-1')
    await next.waitForSelector(savedRow, { visible: true, timeout: 3000 })
    await next.evaluate(() => window.releaseCatalog())
    await next.waitForSelector(savedRow, { hidden: true })
    await next.close()
  })
  await desktop.ctx.close()

  const mobile = await prepare(browser, true)
  await check('Mobile / compact source indent and aligned session titles', () => checkIndentation(mobile.page, mobile.root))
  await check('Mobile / drawer reflects the list and changes propagate back to the list', async () => {
    const { page, root } = mobile
    const drawer = '[data-testid="sidebar"]'
    await page.click(group(root, 'Codex', 'other'))
    await page.click('[data-testid="sidebar-toggle"]')
    const close = '.drawer-open [data-testid="sidebar-close"]'
    await page.waitForFunction(selector => {
      const button = document.querySelector(selector)
      if (!button || Math.abs(button.closest('.sidebar').getBoundingClientRect().left) > 1) return false
      const box = button.getBoundingClientRect()
      return button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
    }, {}, close)
    try {
      assert.equal(await expanded(page, group(drawer, 'Codex', 'other')), false)
      await page.click(group(drawer, 'Codex', 'other'))
    } finally {
      await page.click('[data-testid="sidebar-close"]')
      await page.waitForSelector('.drawer-open', { hidden: true })
    }
    assert.equal(await expanded(page, group(root, 'Codex', 'other')), true)
  })
  await check('Mobile / returning from a chat retains independent agent and project folds', async () => {
    const { page, root } = mobile
    await page.click(group(root, 'DSH', 'ws-web'))
    await page.click(source(root, 'Codex'))
    await page.click(row(root, 'DSH', 's-3'))
    const back = '[data-testid="back-button"]'
    await page.waitForSelector(back, { visible: true })
    await page.click(back)
    await page.waitForSelector(source(root, 'DSH'), { visible: true })
    assert.equal(await expanded(page, source(root, 'Codex')), false, 'Codex should stay collapsed')
    assert.equal(await expanded(page, source(root, 'DSH')), true)
    assert.equal(await expanded(page, group(root, 'DSH', 'ws-web')), false, 'Shared should stay collapsed inside DSH')
    assert.equal(await expanded(page, group(root, 'DSH', 'other')), true)
  })
  await check('Mobile / switching to an agent-only host does not hide another host’s DSH sessions in All', async () => {
    const { page, root } = mobile
    const trigger = '[data-testid="host-menu"]'
    const all = '[data-testid="host-scope-all"]'
    const host = id => `[data-testid="host-item"][data-host-id="${id}"]`
    assert.equal(await page.$('[data-testid="chips"]'), null, 'Host scope should have a single mobile entry')
    await page.click(trigger)
    await page.waitForSelector(all, { visible: true })
    assert.equal(await page.$eval(all, el => el.getAttribute('aria-pressed')), 'true')
    assert.equal(await page.$eval(host('host-laptop'), el => el.disabled), true)
    for (const id of ['host-office', 'host-laptop']) {
      assert.match(await page.$eval(host(id), el => el.textContent), /Office alias/)
      assert.equal(await page.$eval(host(id) + ' .host-sub', el => el.title), id)
    }
    await page.click(host('host-studio'))
    await page.waitForSelector(all, { hidden: true })
    assert.match(await page.$eval(trigger, el => el.textContent), /Studio alias/)
    await page.click(trigger)
    await page.waitForSelector(host('host-office'), { visible: true })
    await page.click(host('host-office'))
    const status = section(root, 'DSH') + ' .source-status-row'
    await page.waitForSelector(status, { visible: true })
    assert.match(await page.$eval(status, el => el.textContent), /主机未提供接入/)
    await page.waitForSelector(row(root, 'Codex', 'codex:review-1'), { visible: true })
    assert.match(await page.$eval(trigger, el => el.textContent), /Office alias/)
    await page.click(trigger)
    await page.waitForSelector(all, { visible: true })
    await page.click(all)
    await page.waitForSelector(all, { hidden: true })
    assert.match(await page.$eval(trigger, el => el.textContent), /全部主机/)
    await page.click(trigger)
    await page.waitForSelector(all, { visible: true })
    assert.match(await page.$eval(host('host-office'), el => el.textContent), /已连接/)
    await page.click(all)
    await page.waitForSelector(row(root, 'DSH', 's-3'), { visible: true })
    assert.match(await page.$eval(section(root, 'DSH') + ' .source-status-note', el => el.textContent), /Office alias/)
  })
  await check('Mobile / toolbar search filters sessions and returns to the list', async () => {
    const { page, root } = mobile
    const input = '[data-testid="session-search"]'
    await page.click('[data-testid="search-toggle"]')
    await page.waitForSelector(input, { visible: true })
    await page.type(input, 'C shared')
    await page.waitForSelector(row(root, 'Codex', 'codex:review-1'), { visible: true })
    assert.equal(await page.$(row(root, 'DSH', 's-3')), null)
    await page.click('[aria-label="关闭搜索"]')
    await page.waitForSelector(input, { hidden: true })
    await page.waitForSelector(row(root, 'DSH', 's-3'), { visible: true })
  })
  await mobile.ctx.close()

  const modelPhone = await prepare(browser, true)
  await check('Mobile / a long Codex model catalog scrolls to the last selectable option', async () => {
    const { page, root } = modelPhone
    await page.setViewport({ width: 320, height: 700, isMobile: true, hasTouch: true })
    await page.evaluate(() => {
      const client = window.__dshClient
      const options = Array.from({ length: 18 }, (_, i) => ({ id: 'm' + i, name: 'Model ' + (i + 1) }))
      let current = { provider: 'codex', model: options[0].id }
      client.sessionModels = async () => ({ current, groups: [{ id: 'codex', name: 'Codex', models: options }], routable: true })
      client.selectModel = async (_session, selection) => (current = selection)
    })
    await page.tap(row(root, 'Codex', 'codex:review-1'))
    const trigger = '[data-testid="composer-model"]'
    await page.waitForFunction(selector => document.querySelector(selector)?.textContent.includes('Model 1'), {}, trigger)
    await page.tap(trigger)
    const menu = '.composer-pop[data-kind="models"]'
    const last = menu + ' [data-model-id="m17"]'
    await page.$eval(menu, panel => {
      const list = panel.querySelector('.pop-scroll')
      if (list.scrollHeight <= list.clientHeight) throw new Error('Expected a scrollable model catalog')
      list.scrollTop = list.scrollHeight
    })
    await page.waitForFunction(selector => {
      const panel = document.querySelector(selector)
      const header = panel.querySelector('.pop-head').getBoundingClientRect()
      const last = panel.querySelector('[data-model-id="m17"]').getBoundingClientRect()
      return header.top >= 0 && header.bottom <= last.top && last.bottom <= panel.getBoundingClientRect().bottom
        && panel.querySelector('.pop-title').textContent.includes('18')
    }, {}, menu)
    await page.tap(last)
    await page.waitForFunction(selector => document.querySelector(selector)?.textContent.includes('Model 18'), {}, trigger)
  })
  await modelPhone.ctx.close()

  const phoneChat = await prepare(browser, true)
  await check('Mobile / locked conversation options stay above the composer at all widths', async () => {
    const { page, root } = phoneChat
    const sessionId = 'codex:review-1'
    await page.evaluate(() => { window.__dshClient.forkSession = async () => 'codex:branch' })
    await page.click(row(root, 'Codex', sessionId))
    await page.waitForSelector('[data-testid="chat-message"]', { visible: true })
    await page.evaluate(sessionId => {
      const client = window.__dshClient
      client.emit({ type: 'message/added', sessionId, message: {
        id: 'attachment-with-blank-lines', role: 'user', createdAt: Date.now(),
        attachments: [{ name: 'example.txt' }], text: '段落一\n\n段落二\n\n\n',
      } })
      client.emit({ type: 'session/observed', sessionId, state: 'active' })
    }, sessionId)
    await openInputControls(page)
    assert.equal(await page.$eval('.fork-session', el => el.textContent), '创建分支')
    await page.type('[data-testid="composer-input"]', '保留草稿')
    assert.equal(await page.$eval('.fork-session', el => el.textContent), '带草稿创建分支')
    for (const width of [320, 393, 430]) {
      await page.setViewport({ width, height: 820, isMobile: true, hasTouch: true, deviceScaleFactor: 2 })
      const geometry = await page.evaluate(() => {
        const box = css => document.querySelector(css).getBoundingClientRect()
        const input = document.querySelector('.composer textarea')
        const copy = box('.writer-notice-copy')
        const action = box('.fork-session')
        const card = box('.composer')
        const text = document.querySelector('[data-message-id="attachment-with-blank-lines"] .user-message-text')
        return {
          draft: input.value, renderedText: text.textContent,
          fits: copy.bottom <= action.top && action.right <= card.right && card.right <= innerWidth
            && action.bottom < card.top,
          actionHeight: action.height, plus: box('.composer-plus').width, send: box('.send-btn').width,
          radius: getComputedStyle(document.querySelector('.composer')).borderRadius,
          bubbleRadius: getComputedStyle(text.parentElement).borderRadius,
        }
      })
      assert.equal(geometry.draft, '保留草稿')
      assert.equal(geometry.renderedText, '段落一\n\n段落二')
      assert.ok(geometry.fits && geometry.actionHeight >= 44, JSON.stringify(geometry))
      assert.equal(geometry.plus, geometry.send)
      assert.equal(geometry.radius, geometry.bubbleRadius)
    }
    await page.keyboard.press('Escape')
  })
  await check('Mobile / automatic Enter, image queue receipts and manual release on the original thread', () => checkInputHandoff(phoneChat.page))
  await check('Mobile / a failed Codex turn shows one quota notice and leaves stop mode', () => checkCodexLimitNotice(phoneChat.page))
  await check('Mobile / footer metrics open directly from one compact row', async () => {
    await phoneChat.page.setViewport({ width: 320, height: 700, isMobile: true, hasTouch: true })
    await phoneChat.page.waitForFunction(() => Math.abs(document.querySelector('.shell').offsetHeight - innerHeight) <= 1)
    await checkUsageFooter(phoneChat.page, true)
  })
  await check('Mobile / dismissing the IME restores the chat and both pickers before the last viewport event', async () => {
    const { page } = phoneChat
    const input = '[data-testid="composer-input"]'
    await page.focus(input)
    await page.evaluate(() => {
      // iOS can dismiss the keyboard without sending the final visual resize.
      Object.defineProperty(visualViewport, 'height', { configurable: true, value: 315 })
      Object.defineProperty(visualViewport, 'offsetTop', { configurable: true, value: 72 })
      visualViewport.dispatchEvent(new Event('resize'))
    })
    await page.waitForFunction(() => document.querySelector('.shell').offsetHeight === 315)
    await page.$eval(input, el => el.blur())
    await page.waitForFunction(() => Math.abs(document.querySelector('.shell').getBoundingClientRect().bottom - innerHeight) <= 1)
    for (const [trigger, panel] of [
      ['[data-testid="stats-context-trigger"]', '[data-testid="stats-context-popover"]'],
      ['[data-testid="composer-model"]', '.composer-pop[data-kind="models"]'],
    ]) {
      await page.tap(trigger)
      await page.waitForFunction(selector => {
        const box = document.querySelector(selector)?.getBoundingClientRect()
        return box && box.height >= 80 && box.top >= 0 &&
          box.bottom <= document.querySelector('.composer').getBoundingClientRect().top - 6
      }, {}, panel)
      await page.keyboard.press('Escape')
      await page.waitForSelector(panel, { hidden: true })
    }
    await page.evaluate(() => {
      Object.defineProperty(visualViewport, 'scale', { configurable: true, value: 1.5 })
      visualViewport.dispatchEvent(new Event('resize'))
    })
    await page.waitForFunction(() => document.querySelector('.shell').offsetHeight === 315)
    await page.evaluate(() => {
      for (const key of ['scale', 'height', 'offsetTop']) delete visualViewport[key]
      visualViewport.dispatchEvent(new Event('resize'))
    })
    await page.waitForFunction(() => Math.abs(document.querySelector('.shell').getBoundingClientRect().bottom - innerHeight) <= 1)
  })
  await phoneChat.ctx.close()

  const empty = await prepare(browser, false, 'empty')
  await check('Desktop / search has one focus outline in both themes and high contrast', async () => {
    const { page, root } = empty
    const selector = root + ' [data-testid="session-search"]'
    const outline = () => page.$eval(selector, input => {
      const field = getComputedStyle(input.parentElement)
      const inner = getComputedStyle(input)
      return { outer: field.outlineStyle, outerShadow: field.boxShadow, inner: inner.outlineStyle, innerShadow: inner.boxShadow }
    })
    for (const theme of ['light', 'dark']) {
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme }, theme)
      await page.click(selector)
      assert.deepEqual(await outline(), { outer: 'solid', outerShadow: 'none', inner: 'none', innerShadow: 'none' })
    }
    await page.emulateMediaFeatures([{ name: 'forced-colors', value: 'active' }])
    try {
      assert.equal((await outline()).outer, 'solid')
      await page.type(selector, 'search')
      await page.keyboard.press('Tab')
      const clear = root + ' [aria-label="清空搜索"]'
      assert.ok(await page.$eval(clear, el => el === document.activeElement && getComputedStyle(el).outlineStyle === 'solid'))
      assert.equal((await outline()).outer, 'none')
      await page.keyboard.press('Enter')
      assert.ok(await page.$eval(selector, el => el === document.activeElement && el.value === ''))
    } finally {
      await page.emulateMediaFeatures([])
    }
  })
  await check('Desktop / empty, retrying and search states stay distinct while Codex remains usable', async () => {
    const { page, root } = empty
    const status = section(root, 'DSH') + ' .source-status-row'
    const waitStatus = text => page.waitForFunction((selector, text) => document.querySelector(selector)?.textContent.includes(text), {}, status, text)
    await waitStatus('暂无会话')
    await page.evaluate(() => { window.failNativeRead = true; window.dispatchEvent(new Event('focus')) })
    await waitStatus('正在重试')
    assert.ok(await page.$(row(root, 'Codex', 'codex:review-1')))
    await page.evaluate(() => { window.failNativeRead = false; window.dispatchEvent(new Event('focus')) })
    await waitStatus('暂无会话')
    const input = root + ' [data-testid="session-search"]'
    const bounds = await Promise.all([root + ' .new-session-btn', root + ' .side-label', input, section(root, 'DSH')].map(
      selector => page.$eval(selector, el => { const { top, bottom } = el.getBoundingClientRect(); return { top, bottom } }),
    ))
    assert.ok(bounds.every((box, i) => i === 0 || bounds[i - 1].bottom <= box.top))
    assert.equal(await page.$('.desktop-rail [data-testid="search-toggle"]'), null)
    await page.type(input, 'unmatched')
    await page.waitForSelector(root + ' .session-empty-state')
    assert.match(await page.$eval(root + ' .session-empty-state', el => el.textContent), /没有与「unmatched」匹配的会话/)
    assert.equal(await page.$(status), null)
    await page.click(root + ' [aria-label="清空搜索"]')
    await waitStatus('暂无会话')
    assert.ok(await page.$eval(input, el => el === document.activeElement))
    await page.type(input, 'C shared')
    await page.waitForSelector(row(root, 'Codex', 'codex:review-1'), { visible: true })
    assert.equal(await page.$(row(root, 'Codex', 'codex:other')), null)
    await page.keyboard.press('Escape')
    await page.waitForSelector(row(root, 'Codex', 'codex:other'), { visible: true })
  })
  await empty.ctx.close()
  await check('Mobile / history images are fetched when scrolled into view', async () => {
    const { ctx, page, root } = await prepare(browser, true)
    try {
      await page.evaluate(() => {
        const client = window.__dshClient
        const paragraphs = Array.from({ length: 60 }, (_, i) => '历史段落 ' + i).join('\n\n')
        client.history = async () => [
          { id: 'prompt', role: 'user', text: '查看历史', createdAt: 1 },
          { id: 'answer', role: 'assistant', text: [paragraphs, '![附件](middle.png)', paragraphs].join('\n\n'), createdAt: 2 },
        ]
        window.imageReads = []
        client.readFile = async (_id, path) => {
          window.imageReads.push(path)
          return { path, offset: 0, eof: true, data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jm8kAAAAASUVORK5CYII=' }
        }
      })
      await page.click(row(root, 'Codex', 'codex:review-1'))
      const placeholder = '[data-message-id="answer"] [data-testid="local-image-loading"]'
      await page.waitForSelector(placeholder)
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      assert.deepEqual(await page.evaluate(() => window.imageReads), [])
      await page.$eval(placeholder, element => element.scrollIntoView({ block: 'center' }))
      await page.waitForSelector('[data-testid="local-image"][data-path="middle.png"] img')
      assert.deepEqual(await page.evaluate(() => window.imageReads), ['middle.png'])
    } finally {
      await ctx.close()
    }
  })
} finally {
  await browser?.close()
  await new Promise(resolve => server.close(resolve))
}
if (failures.length) process.exitCode = 1
