// Run after building app/. Set CHROME_PATH if Chrome is installed elsewhere.
// An isolated loopback server and temporary browser contexts keep real accounts out of the test.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import path from 'node:path'
import { once } from 'node:events'
import { assertWorkspaceAction, verifyAddComputer, verifyPairedComputer, verifyFirstConnection, verifyLocalComputer, verifyLoginServerPicker, waitForConnectionButton,
  verifyChooseComputer, verifyComputerDirections, verifyDirectComputer, verifyRestorationFailure } from './e2e-first-connection.mjs'
import { verifyArchiveSearch } from './archive-search.mjs'
import { verifyArchiveConsistency, verifyArchiveDraft, verifyArchiveLogout } from './e2e-archive-consistency.mjs'
import { verifyOfflineDraft } from './offline-draft.mjs'
import { verifyClaudeSettings, verifyClaudeCreation, verifyPendingClaudeSettings, verifyUnavailableModel, verifyCatalogFailure } from './e2e-agent-availability.mjs'
import { verifyBackgroundSync, verifyCatalogStatus, verifyColdCodexPreview, verifyIndependentCatalogs, verifyHostPairingIsolation } from './background-sync.mjs'
import { verifyProjectActions } from './project-actions.mjs'
import { verifyMobileKeyboard } from './mobile-keyboard.mjs'
import { verifySessionStart } from './session-start.mjs'
import { checkCreateContext, checkLateDirectory, checkWorkspaceAccess } from './workspace-clarity.mjs'
import { verifyComposerMenu } from './composer-menu.mjs'
import { verifyComposerChat } from './composer-chat.mjs'
import { verifyImagePaste } from './composer-images.mjs'
import { verifyDirectorySearch, verifySessionNavigation, verifyStartDraft } from './session-navigation.mjs'
import { verifySessionCreateRace } from './session-create-race.mjs'
import { verifyDelayedFork, verifyQueueEditReconnect, verifyUnindexedDraft } from './session-drafts.mjs'
import { verifyQuestionInput } from './question-input.mjs'
import { verifyUsageRotation, verifyUsageSwitch } from './usage-interactions.mjs'

const puppeteer = createRequire(import.meta.url)('puppeteer-core')
const dist = path.resolve(process.env.APP_DIST ?? path.join(import.meta.dirname, '../app/dist'))
await readFile(path.join(dist, 'index.html'))
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' }
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost')
  const file = url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\/(?:__dsh_console__\/)?/, '')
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
const filters = process.argv[2] === '--match' ? process.argv.slice(3) : []
const unmatched = new Set(filters)
let executed = 0

// Install a host catalog with identical IDs and titles in both agents.
// Only the mock's public data calls are substituted. Navigation, polling,
// sorting and rendering still go through the production app.
function installFixture(harnessState, includeClaude = false) {
  const client = window.__dshClient
  // This fixture models a legacy Relay: the stubbed RPCs below read a single
  // mutable activeHost. The two-Host integration uses real independent sockets.
  client.createHostClient = undefined
  const preferenceKey = JSON.stringify(['remote.hostPreferences.v1', location.origin, 'reader@example.test'])
  localStorage.setItem(preferenceKey, JSON.stringify({
    'host-studio': { alias: 'Studio alias', sources: includeClaude ? ['codex', 'claude', 'pi'] : ['codex', 'pi'] },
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
  const backends = includeClaude ? ['harness', 'codex', 'claude'] : ['harness', 'codex']
  const groups = backends.flatMap(backend =>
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
  if (includeClaude) sessions.push({ sessionId: 'claude:sample', workspaceId: 'other', backend: 'claude', title: 'Claude sample', updatedAt: now })
  client.agentBackends = async () => backends.map(backend => ({ backend, available: backend !== 'harness' || nativeState() !== 'unavailable' }))
  client.listSessions = async () => sessions.filter(s => s.backend !== 'harness' || nativeState() === 'ready').map(session => ({ ...session }))
  window.failNativeRead = false
  client.listBackendCatalog = async backend => {
    if (backend === 'harness' && window.failNativeRead) throw new Error('Fixture: directory read failed')
    const [allWorkspaces, allSessions] = await Promise.all([client.listWorkspaces(), client.listSessions()])
    return {
      workspaces: allWorkspaces.filter(group => group.backend === backend),
      sessions: allSessions.filter(session => session.backend === backend),
    }
  }
  client.listWorkspaces = async () => groups.map(group => ({
    ...group,
    sessionIds: sessions.filter(s => s.backend === group.backend && s.workspaceId === group.workspaceId).map(s => s.sessionId),
  }))
  window.addMockCodexSession = (sessionId = 'codex:new') => sessions.push({
    sessionId, workspaceId: 'ws-web', backend: 'codex', title: 'New Codex session', updatedAt: now + 1000,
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

async function prepare(browser, mobile, harnessState = 'ready', includeClaude = false, configureClient, ...fixtureArgs) {
  const ctx = await browser.createBrowserContext()
  const page = await ctx.newPage()
  await page.setViewport(mobile
    ? { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }
    : { width: 1440, height: 900 })
  page.setDefaultTimeout(12000)
  await page.goto(url)
  await page.waitForSelector('[data-testid="login-email"]')
  if (harnessState !== null) await page.evaluate(installFixture, harnessState, includeClaude)
  if (configureClient) await page.evaluate(configureClient, ...fixtureArgs)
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
  const matches = filters.filter(filter => name.includes(filter))
  if (filters.length && !matches.length) return
  for (const filter of matches) unmatched.delete(filter)
  executed++
  try {
    await run()
    console.log('PASS', name)
  } catch (error) {
    failures.push(name)
    console.error('FAIL', name, '\n', error.stack)
  }
}

async function checkSharedDshWindow(browser) {
  const { ctx, page, root } = await prepare(browser, false)
  const button = '[data-testid="open-shared-dsh"]'
  const primary = '.topbar ' + button
  const source = section(root, 'DSH') + ' ' + button
  const draft = '[data-testid="composer-input"]'
  try {
    await page.click(row(root, 'DSH', 's-1'))
    await page.waitForSelector(draft)
    assert.equal(await page.$(button), null, 'ordinary web sessions have no desktop action')
    await page.type(draft, 'keep here')
    const headerHeight = await page.$eval('.topbar', el => el.offsetHeight)
    await page.click(row(root, 'Codex', 'codex:review-1'))
    await page.evaluate(() => {
      window.sharedChecks = 0
      window.sharedCalls = []
      window.sharedStatus = {hostDeviceId:'different-device', sharedDsh:true}
      window.desktopShell = {
        getHostStatus: async () => { window.sharedChecks++; return window.sharedStatus },
        openSharedDsh: async (...args) => {
          window.sharedCalls.push(args)
          if (window.sharedCalls.length > 1) throw new Error('本机 DSH 已停止')
          await new Promise(resolve => { window.finishShared = resolve })
        },
      }
    })
    await page.click(row(root, 'DSH', 's-1'))
    await page.waitForFunction(() => window.sharedChecks > 0)
    assert.equal(await page.$(button), null, 'a different paired host cannot open the local DSH')
    const refresh = async enabled => {
      const previous = await page.evaluate(sharedDsh => {
        const checks = window.sharedChecks
        window.sharedStatus = {hostDeviceId:'host-studio', sharedDsh}
        window.dispatchEvent(new Event('focus'))
        return checks
      }, enabled)
      await page.waitForFunction(before => window.sharedChecks > before, {}, previous)
    }
    await refresh(false)
    assert.equal(await page.$(button), null, 'the embedded DSH is unavailable')
    // Startup completes without switching sessions or refocusing the window.
    await page.evaluate(() => { window.sharedStatus.sharedDsh = true })
    await page.waitForSelector(primary, {visible:true})
    await page.waitForSelector(source, {visible:true})
    assert.ok(await page.$eval(source + ' span', el => el.offsetWidth > 0))
    await page.waitForFunction(() => document.querySelector('[data-testid="session-sync-status"]')?.textContent === '已同步到电脑')
    assert.equal(await page.$eval('.topbar', el => el.offsetHeight), headerHeight)
    assert.match(await page.$eval(primary, el => el.title), /内置.*同一会话.*任务结束.*完全退出独立 DSH/)
    assert.deepEqual(await page.evaluate(() => window.sharedCalls), [])
    await page.click(primary)
    await page.waitForSelector(source + ':disabled')
    await page.evaluate(() => window.finishShared())
    await page.waitForSelector(source + ':enabled')
    await page.click(source)
    await page.waitForFunction(() => document.querySelector('[data-testid="shell-error"]')?.textContent.includes('本机 DSH 已停止'))
    assert.deepEqual(await page.evaluate(() => window.sharedCalls), [['host-studio'], ['host-studio']])
    assert.equal(await page.$eval(draft, el => el.value), 'keep here')
    assert.equal(await expanded(page, section(root, 'DSH') + ' .backend-section-toggle'), true)
    await page.click(row(root, 'Codex', 'codex:review-1'))
    await page.waitForSelector(button, {hidden:true})
    assert.equal(await page.$(button), null, 'Codex does not expose the DSH window')
  } finally { await ctx.close() }
}

async function checkHarnessHostHandoff(browser, outcome) {
  const { ctx, page, root } = await prepare(browser, true, 'ready', false, async outcome => {
    const client = window.__dshClient
    localStorage.removeItem(JSON.stringify(['remote.hostPreferences.v1', location.origin, 'reader@example.test']))
    const trace = window.handoff = { hosts: [], probed: false, attempts: [] }
    const list = client.listHosts.bind(client)
    // The target can go offline after login. The chooser must refresh the directory.
    client.listHosts = async () => (await list()).map(host =>
      outcome === 'offline' && trace.attempts.length && host.deviceId === 'host-office' ? { ...host, online: false } : host)
    const connect = client.connect.bind(client)
    client.connect = async host => {
      await connect(host)
      trace.hosts.push(host.deviceId)
    }
    // Both hosts have the same history. A live agent on a different session must not qualify.
    const sessions = await client.listSessions()
    const agents = await client.agentBackends()
    client.agentBackends = async () => outcome === 'unsupported' && trace.hosts.at(-1) === 'host-office'
      ? [{backend:'codex', available:true}] : agents
    client.listSessions = async () => sessions.map(session => ({ ...session }))
    const catalog = client.listBackendCatalog.bind(client)
    client.listBackendCatalog = async backend => {
      const result = await catalog(backend)
      if (backend === 'harness' && trace.hosts.at(-1) === 'host-office') {
        trace.probed = true
        for (const session of result.sessions) {
          session.agentAvailable = session.sessionId !== 's-1' || outcome === 'ready'
          if (session.sessionId === 's-1') session.title = 'Office shared'
        }
      }
      return result
    }
    client.prompt = async (id, text, images, options) => {
      trace.attempts.push([trace.hosts.at(-1), id, text, images?.[0]?.name])
      if (trace.hosts.at(-1) === 'host-office') return
      options.onWriterWait()
      await new Promise((_, reject) => options.signal.addEventListener('abort', () =>
        reject(Object.assign(new Error('Writer held'), { code: 'session/writer-held' })), { once: true }))
    }
  }, outcome)
  const input = '[data-testid="composer-input"]'
  const image = '[data-testid="composer-image-preview"]'
  const send = '[data-testid="composer-send"]:enabled'
  const dialog = 'dialog.harness-handoff-dialog[open]'
  const draft = ['s-1', 'keep this draft', 'handoff.png']
  try {
    await page.tap(row(root, 'DSH', draft[0]))
    await page.waitForSelector(input)
    await page.type(input, draft[1])
    await page.$eval('[data-testid="composer-image-input"]', async (el, name) => {
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 1
      const pixel = await new Promise(resolve => canvas.toBlob(resolve))
      const transfer = new DataTransfer()
      transfer.items.add(new File([pixel], name, { type: 'image/png' }))
      el.files = transfer.files
      el.dispatchEvent(new Event('change', { bubbles: true }))
    }, draft[2])
    await page.waitForSelector(image)
    await page.waitForSelector(send, { visible: true })
    await page.tap(send)
    const action = '.writer-handoff button:enabled'
    await page.waitForSelector(action, { visible: true })
    assert.match(await page.$eval(action, el => el.textContent), /在其他主机继续/)
    await page.tap(action)
    await page.waitForSelector(dialog, { visible: true })
    const candidate = dialog + ' .handoff-hosts button'
    if (outcome === 'offline') {
      await page.waitForFunction(css => document.querySelector(css)?.textContent.includes('未找到其他在线主机'), {}, dialog)
      assert.equal(await page.$(candidate), null)
      await page.tap(dialog + ' [aria-label="关闭主机选择"]')
    } else {
      await page.waitForSelector(candidate, { visible: true })
      assert.deepEqual(await page.$$eval(candidate + ' strong', nodes => nodes.map(el => el.textContent)), ['Office Workstation'])
      await page.tap(candidate)
      if (outcome === 'ready') {
        await page.waitForFunction(() => document.querySelector('.topbar-chat')?.textContent.includes('Office shared'))
      } else {
        await page.waitForSelector('[data-testid="switch-error"]', { visible: true })
        assert.match(await page.$eval('[data-testid="switch-error"]', el => el.textContent),
          outcome === 'unsupported' ? /该主机未启用 DSH/ : /该主机未持有这条 DSH 会话/)
      }
    }
    await page.waitForSelector(dialog, { hidden: true })
    await page.waitForSelector(send, { visible: true })
    if (outcome !== 'ready') await page.waitForSelector(action, { visible: true })
    assert.equal(await page.$eval(input, el => el.value), draft[1])
    assert.ok(await page.$(image))
    const { hosts, probed, attempts } = await page.evaluate(() => window.handoff)
    const expected = ['host-studio']
    if (outcome !== 'offline') expected.push('host-office')
    if (outcome === 'cold' || outcome === 'unsupported') expected.push('host-studio')
    assert.deepEqual(hosts, expected)
    assert.equal(probed, outcome === 'ready' || outcome === 'cold')
    assert.deepEqual(attempts, [['host-studio', ...draft]], 'Switching hosts must never send the draft')
    if (outcome === 'ready') {
      await page.tap(send)
      await page.waitForFunction(css => document.querySelector(css)?.value === '', {}, input)
      assert.deepEqual(await page.evaluate(() => window.handoff.attempts), [...attempts, ['host-office', ...draft]])
    }
  } finally { await ctx.close() }
}

async function checkMobileControls(browser, width, theme) {
  const ctx = await browser.createBrowserContext()
  const page = await ctx.newPage()
  const viewport = { width, height: width === 320 ? 640 : 852, isMobile: true, hasTouch: true }
  await page.setViewport(viewport)
  await page.emulateMediaFeatures([{name: 'prefers-reduced-motion', value: width === 430 ? 'reduce' : 'no-preference'}])
  const tid = id => '[data-testid="' + id + '"]'
  const buttons = async (...selectors) => {
    for (const selector of selectors) {
      await page.waitForSelector(selector, { visible: true })
      const box = await page.$eval(selector, el => {
        const rect = el.getBoundingClientRect()
        return { width: el.offsetWidth, height: el.offsetHeight, left: rect.left, right: rect.right }
      })
      assert.ok(box.width >= 43.9 && box.height >= 43.9, selector + ' touch target: ' + JSON.stringify(box))
      assert.ok(box.left >= -1 && box.right <= width + 1, selector + ' must stay in the viewport')
    }
  }
  const fits = async selector => {
    const overflow = await page.$eval(selector, el => Math.max(el.scrollWidth - el.clientWidth,
      document.documentElement.scrollWidth - innerWidth))
    assert.ok(overflow <= 1, selector + ' horizontal overflow: ' + overflow)
  }
  const onScreen = selector => page.waitForFunction(css => {
    const bounds = document.querySelector(css)?.getBoundingClientRect()
    return bounds && bounds.top >= -1 && bounds.bottom <= window.visualViewport.height + 1
  }, {}, selector)
  try {
    await page.goto(url + '&theme=' + theme)
    await buttons(tid('login-submit'), '[aria-label="显示密码"]')
    await page.tap('[aria-label="显示密码"]')
    assert.equal(await page.$eval(tid('login-password'), el => el.type), 'text')
    await page.tap('[aria-label="隐藏密码"]')
    await page.evaluate(installFixture, 'ready', true)
    await page.evaluate(() => {
      const client = window.__dshClient
      const list = client.listSessions.bind(client)
      client.listSessions = async () => {
        const rows = (await list()).map(s => s.sessionId === 'codex:other' ? {...s, pinned: true} : s)
        const sample = rows.find(s => s.sessionId === 'codex:review-1')
        return [...rows, ...Array.from({length: 6}, (_, i) =>
          ({ ...sample, sessionId: 'codex:older-' + i, title: '较早的会话 ' + i, updatedAt: sample.updatedAt - i - 1 }))]
      }
    })
    await page.type(tid('login-email'), 'reader@example.test')
    await page.type(tid('login-password'), 'local-fixture')
    await page.tap(tid('login-submit'))
    const studio = tid('host-item') + '[data-host-id="host-studio"]'
    await buttons(studio)
    await page.tap(studio)
    const root = tid('sessions-screen')
    const session = row(root, 'Codex', 'codex:review-1')
    await buttons(tid('sidebar-toggle'), tid('search-toggle'), '.sessions-new-btn', session)
    await fits(root)
    await page.waitForSelector(root + ' [aria-label="置顶"] [data-session-id="codex:other"]', {visible: true})
    assert.equal(await page.$(row(root, 'Codex', 'codex:other')), null, 'Show the pinned chat once')
    const moreRows = section(root, 'Codex') + ' .session-show-more'
    await buttons(moreRows)
    const older = row(root, 'Codex', 'codex:older-5')
    assert.equal(await page.$(older), null)
    await page.tap(moreRows)
    await page.waitForSelector(older, {visible: true})
    await page.tap(moreRows)
    await page.$eval(root + ' .sessions-scroll', el => { el.scrollTop = 0 })
    const more = tid('account-menu')
    await buttons(more)
    await onScreen(more)
    await page.tap(more)
    await buttons(tid('mobile-show-archived-sessions'))
    await page.tap(tid('mobile-show-archived-sessions'))
    const archive = 'dialog[aria-label="已归档会话"]'
    await buttons(archive + ' [aria-label="关闭"]')
    await fits(archive)
    await page.keyboard.press('Escape')
    await page.waitForSelector(archive, { hidden: true })
    await page.tap(more)
    await page.locator('::-p-aria(关于 XW Code[role="menuitem"])').click()
    await buttons('dialog [aria-label="关闭关于窗口"]')
    await page.tap('dialog [aria-label="关闭关于窗口"]')
    await page.tap('.sessions-new-btn')
    const create = 'dialog[open][aria-labelledby="host-action-title"]'
    await buttons(create + ' [aria-label="关闭"]', create + ' [data-testid="choose-codex"]')
    await page.tap(create + ' [data-testid="choose-codex"]')
    await buttons(create + ' [type="submit"]')
    await fits(create)
    await page.select(create + ' select', ':custom')
    await page.focus(create + ' input')
    await page.setViewport({ ...viewport, height: 440 })
    await onScreen(create)
    await page.type(create + ' input', '/workspace')
    await page.setViewport(viewport)
    await page.keyboard.press('Escape')
    await page.waitForSelector(create, { hidden: true })
    await page.tap(tid('host-menu'))
    await buttons(hostDetailsButton('host-studio'))
    await page.tap(hostDetailsButton('host-studio'))
    await buttons(tid('host-details-back'), tid('host-details-settings'), tid('host-details-disconnect'))
    assert.equal(await page.$(tid('account-quota')), null)
    assert.ok(await page.$eval(tid('host-picker'), el => el.clientHeight - el.querySelector('.host-detail-view').offsetHeight <= 2),
      'the short summary should not leave an empty half sheet')
    await page.tap(tid('host-details-settings'))
    await buttons('.host-preferences [type="submit"]', tid('choose-codex'))
    await fits(tid('host-picker'))
    await page.keyboard.press('Escape')
    await page.waitForSelector(tid('host-details-settings'), { visible: true })
    await page.keyboard.press('Escape')
    await page.waitForSelector(studio, { visible: true })
    const backdrop = await page.$eval(tid('host-picker'), el => {
      const rect = el.getBoundingClientRect()
      return rect.top >= 4 ? {x: innerWidth / 2, y: rect.top / 2} : null
    })
    assert.ok(backdrop, 'The handset host sheet should leave a visible backdrop')
    await page.touchscreen.tap(backdrop.x, backdrop.y)
    await page.waitForSelector(tid('host-picker'), { hidden: true })
    await page.tap(tid('search-toggle'))
    await page.type(tid('session-search'), 'C shared')
    await page.waitForSelector(row(root, 'DSH', 's-3'), { hidden: true })
    await page.tap(session)
    await page.waitForSelector(tid('composer-input'))
    await page.tap(tid('chat-title'))
    const fullTitle = '.full-session-title:popover-open'
    await page.waitForSelector(fullTitle, { visible: true })
    assert.match(await page.$eval(fullTitle, el => el.textContent), /\/codex\/ws-web/)
    await fits(fullTitle)
    await page.keyboard.press('Escape')
    await page.type(tid('composer-input'), '查看最近的修改')
    await page.waitForFunction(() => document.querySelector('[data-testid="session-sync-status"]')?.textContent.includes('已同步'))
    await buttons(tid('back-button'), tid('host-menu'), tid('composer-plus'), tid('composer-model'),
      tid('composer-permission'), tid('composer-send'))
    await fits(tid('chat-screen'))
    // Chrome may acknowledge the emulation command before the visual viewport
    // and dock have settled. Verify both transitions, then tap just once.
    const waitForDock = height => page.waitForFunction(async height => {
      const target = document.querySelector('[data-testid="composer-permission"]')
      function position() {
        const view = window.visualViewport
        const dock = document.querySelector('.shell').getBoundingClientRect()
        if (Math.abs(view.height - height) > 1 || Math.abs(dock.bottom - height) > 1) return
        const box = target.getBoundingClientRect()
        const x = box.left + box.width / 2, y = box.top + box.height / 2
        if (target.contains(document.elementFromPoint(x, y))) return [x, y]
      }
      const first = position()
      if (!first) return false
      await new Promise(requestAnimationFrame)
      const next = position()
      return next && next[0] === first[0] && next[1] === first[1]
    }, {}, height)
    await page.setViewport({ ...viewport, height: 440 })
    await waitForDock(440)
    await onScreen(tid('composer-input'))
    await onScreen(tid('composer-send'))
    await page.setViewport(viewport)
    await waitForDock(viewport.height)
    for (const [trigger, panel] of [['composer-permission', 'permissions'], ['composer-model', 'models']]) {
      await page.tap(tid(trigger))
      const close = '.composer-pop[data-kind="' + panel + '"] [aria-label="关闭"]'
      await buttons(close)
      await page.tap(close)
      await page.waitForSelector(close, {hidden: true})
    }
    await page.tap(tid('composer-plus'))
    await page.waitForSelector(tid('composer-plus-menu'), {visible: true})
    await page.tap(tid('menu-model'))
    const returnToActions = '.composer-pop[data-kind="models"] [aria-label="返回"]'
    await buttons(returnToActions)
    await page.tap(returnToActions)
    await page.waitForSelector(tid('composer-plus-menu'), {visible: true})
    await page.keyboard.press('Escape')
    await page.waitForSelector(tid('composer-plus-menu'), {hidden: true})
    assert.equal(await page.$eval(tid('composer-input'), el => el.value), '查看最近的修改')
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), theme)
  } finally {
    await ctx.close()
  }
}

// Chrome Headless Shell puts each tab in a separate virtual window. Activating
// the second one alone leaves the first visible and focused. Minimize its
// virtual window so Chromium delivers real blur and visibilitychange events.
async function backgroundPage(page, other) {
  await other.bringToFront()
  if (!/^chrome-headless-shell(?:\.exe)?$/i.test(path.basename(process.env.CHROME_PATH ?? ''))) {
    return () => page.bringToFront()
  }
  const session = await page.createCDPSession()
  const { windowId } = await session.send('Browser.getWindowForTarget')
  const change = windowState => session.send('Browser.setWindowBounds', { windowId, bounds: { windowState } })
  await change('minimized')
  return async () => {
    await change('normal')
    await session.detach()
    await page.bringToFront()
  }
}

async function checkCompletionBadges(browser, mobile) {
  const { ctx, page, root } = await prepare(browser, mobile)
  try {
    await page.bringToFront()
    await page.evaluate(() => {
      const client = window.__dshClient
      const running = new Map()
      const list = client.listSessions.bind(client)
      client.listSessions = async () => (await list()).map(session => ({
        ...session, running: running.get(session.sessionId) ?? false,
      }))
      window.changeTestSession = (sessionId, active, catalogOnly) => {
        running.set(sessionId, active)
        if (!catalogOnly) client.emit({ type: 'session/updated', sessionId, running: active })
      }
      window.desktopSettings = { reportUnreadCount: count => { window.testBadgeCount = count } }
    })
    const first = row(root, 'Codex', 'codex:other')
    const second = row(root, 'DSH', 's-3')
    const state = (selector, value) => selector + '[data-state="' + value + '"]'
    const waitCount = count => page.waitForFunction(n => window.testBadgeCount === n, {}, count)
    const change = (id, active, catalogOnly = false) =>
      page.evaluate((...args) => window.changeTestSession(...args), id, active, catalogOnly)
    await page.waitForSelector(state(first, 'idle'), { visible: true })
    await change('codex:other', true)
    await change('s-3', true)
    for (const item of [first, second]) {
      await page.waitForSelector(state(item, 'running') + ' [role="img"][aria-label="运行中"]', { visible: true })
    }
    await change('codex:other', false)
    await page.waitForSelector(state(first, 'unread') + ' [role="img"][aria-label="会话有新动态，未读"]', { visible: true })
    await waitCount(1)
    // A background host can report completion on the next catalog poll without sending a live frame.
    await change('s-3', false, true)
    await page.waitForSelector(state(second, 'unread'), { visible: true })
    await waitCount(2)
    await page.click(first)
    await waitCount(1)
    if (mobile) await page.click('[aria-label="返回会话列表"]')
    await page.waitForSelector(state(first, 'idle'), { visible: true })
    await page.waitForSelector(state(second, 'unread'), { visible: true })
    await page.click(second)
    await waitCount(0)
    if (!mobile) {
      // A selected chat can finish while the user is working in another window.
      await change('s-3', true)
      await page.waitForSelector(state(second, 'running'))
      const otherTab = await ctx.newPage()
      try {
        const restore = await backgroundPage(page, otherTab)
        await page.waitForFunction(() => !document.hasFocus())
        await change('s-3', false)
        await waitCount(1)
        await restore()
        await waitCount(0)
      } finally { await otherTab.close() }
    }
  } finally { await ctx.close() }
}

async function checkReadBeforeCatalog(browser) {
  const { ctx, page, root } = await prepare(browser, false, 'ready', false, () => {
    const client = window.__dshClient
    const list = client.listSessions.bind(client)
    let cursor = 'r1', stamp = 100
    client.listSessions = async () => (await list()).map(s => s.sessionId === 'codex:other'
      ? { ...s, title: 'Directory ' + cursor + ' at ' + stamp, historyRevision: cursor, updatedAt: stamp, running: false } : s)
    client.openSession = async () => {}
    client.history = async sessionId => {
      if (sessionId === 'codex:other') {
        client.emit({ type: 'session/historyRevision', sessionId, revision: 'r2' })
        return [{ id: 'seen-answer', role: 'assistant', text: 'Already displayed' }]
      }
      return [{ id: 'another-answer', role: 'assistant', text: 'Other conversation' }]
    }
    window.refreshDirectory = (version, updated) => {
      cursor = version
      stamp = updated
      client.emit({ type: 'catalog/changed', backend: 'codex' })
    }
  })
  const first = row(root, 'Codex', 'codex:other')
  const second = row(root, 'Codex', 'codex:review-1')
  const refresh = async (version, stamp, expected) => {
    await page.evaluate((version, stamp) => window.refreshDirectory(version, stamp), version, stamp)
    await page.waitForFunction((selector, title) => document.querySelector(selector)?.textContent.includes(title),
      {}, first, 'Directory ' + version + ' at ' + stamp)
    assert.equal(await page.$eval(first, item => item.dataset.state), expected)
  }
  try {
    await page.click(first)
    await page.waitForSelector('[data-message-id="seen-answer"]')
    await page.click(second)
    await page.waitForSelector('[data-message-id="another-answer"]')
    await refresh('r2', 101, 'idle')
    await refresh('r2', 102, 'idle')
    await refresh('r3', 102, 'unread')
  } finally { await ctx.close() }
}

async function checkCatalogBeforeRead(browser) {
  const { ctx, page, root } = await prepare(browser, false, 'ready', false, () => {
    const client = window.__dshClient
    const list = client.listSessions.bind(client)
    let stamp = 100
    client.listSessions = async () => (await list()).map(s => s.sessionId === 'codex:other'
      ? { ...s, title:'Legacy', updatedAt:stamp, running:false } : s)
    client.openSession = async () => {}
    client.history = async () => [{id:'opening', role:'assistant', text:'Opening transcript'}]
    window.refreshLegacy = updated => {
      stamp = updated
      client.emit({type:'catalog/changed', backend:'codex'})
    }
  })
  try {
    const sessionId = 'codex:other'
    const item = row(root, 'Codex', sessionId)
    await page.click(item)
    await page.waitForSelector('[data-message-id="opening"]')
    await page.evaluate(() => window.refreshLegacy(101))
    await page.waitForSelector(item + '[data-state="unread"]')
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await page.click(row(root, 'Codex', 'codex:review-1'))
    await page.waitForSelector(item + '[data-state="unread"]')
    await page.click(item)
    await page.waitForSelector(item + '[data-state="idle"]')
    await page.evaluate(() => window.refreshLegacy(102))
    await page.waitForSelector(item + '[data-state="unread"]')
    await page.evaluate(sessionId => {
      const client = window.__dshClient
      client.emit({type:'session/transcript', sessionId, awaitingSync:false, messages:[{id:'fresh', role:'assistant', text:'New reply'}]})
      client.emit({type:'session/historyRevision', sessionId, updatedAt:102})
    }, sessionId)
    await page.waitForSelector('[data-message-id="fresh"]')
    await page.waitForSelector(item + '[data-state="idle"]')
  } finally { await ctx.close() }
}

async function checkDelayedStop(browser) {
  const { ctx, page, root } = await prepare(browser, false, 'ready', false, () => {
    const client = window.__dshClient
    client.openSession = async () => {}
    client.history = async () => []
    client.cancel = async (id, turnId) => { window.stopRequest = {id, turnId} }
    client.submitCodexInput = (sessionId, text, images, behavior, draftId, onStarted) => new Promise(resolve => {
      window.acknowledge = () => {
        client.emit({type:'session/writeControl', sessionId, control:{canRelease:true, turnId:'other'}})
        onStarted('original')
        resolve('started')
      }
    })
  })
  try {
    await page.click(row(root, 'Codex', 'codex:other'))
    await page.type('[data-testid="composer-input"]', 'delayed')
    await page.waitForSelector('[data-testid="composer-send"]:enabled')
    await page.click('[data-testid="composer-send"]')
    await page.waitForSelector('[data-testid="composer-stop"]:enabled')
    await page.click('[data-testid="composer-stop"]')
    await page.evaluate(() => window.acknowledge())
    await page.waitForFunction(() => window.stopRequest)
    assert.deepEqual(await page.evaluate(() => window.stopRequest), {id:'codex:other', turnId:'original'})
  } finally { await ctx.close() }
}

async function checkSyncIndicator(browser) {
  const { ctx, page, root } = await prepare(browser, false)
  try {
    const status = '[data-testid="session-sync-status"]'
    const waitFor = label => page.waitForFunction((selector, text) =>
      document.querySelector(selector)?.textContent === text, {}, status, label)
    await page.click(row(root, 'Codex', 'codex:review-1'))
    await waitFor('已同步')
    const transitions = await page.$eval(status, async element => {
      const changes = []
      const observer = new MutationObserver(() => changes.push(element.textContent))
      observer.observe(element, { childList: true, subtree: true, characterData: true })
      window.reportSync = phase => window.__dshClient.emit({ type: 'session/historySync', sessionId: 'codex:review-1', phase })
      window.reportSync('updating')
      await new Promise(resolve => setTimeout(resolve, 50))
      window.reportSync('current')
      await new Promise(resolve => setTimeout(resolve, 450))
      observer.disconnect()
      return changes
    })
    assert.deepEqual(transitions, [])
    await page.evaluate(() => window.reportSync('updating'))
    await waitFor('同步中')
    await page.evaluate(() => window.reportSync('retrying'))
    await waitFor('等待重试')
    await page.evaluate(() => window.reportSync('current'))
    await waitFor('已同步')
  } finally { await ctx.close() }
}

async function checkLongDirectory(browser) {
  const { ctx, page, root } = await prepare(browser, false, 'ready', false, () => {
    const client = window.__dshClient
    const list = client.listBackendCatalog.bind(client)
    client.listBackendCatalog = async backend => {
      const result = await list(backend)
      if (backend === 'codex') for (let i = 0; i < 100; i++) {
        const workspaceId = 'project-' + i
        const sessionId = 'codex:batch-' + i
        result.workspaces.push({ backend, workspaceId, title: workspaceId, path: '/' + workspaceId, sessionIds: [sessionId] })
        result.sessions.push({ backend, workspaceId, sessionId, title: sessionId, updatedAt: 10000 - i })
      }
      return result
    }
  })
  try {
    const projects = section(root, 'Codex') + ' [data-workspace-id]'
    const count = () => page.$$eval(projects, items => items.length)
    const scroll = root + ' .sidebar-scroll'
    assert.equal(await count(), 24)
    await page.$eval(scroll, target => { target.scrollTop = target.scrollHeight })
    await page.waitForSelector(group(root, 'Codex', 'project-45'))
    const top = await page.$eval(scroll, target => target.scrollTop)
    assert.ok(top > 0 && await count() < 102)
    await page.click('[data-testid="sidebar-toggle"]')
    await page.waitForSelector(projects, { hidden: true })
    assert.equal(await count(), 0)
    await page.click('[data-testid="sidebar-toggle"]')
    await page.waitForSelector(group(root, 'Codex', 'project-45'))
    assert.equal(await page.$eval(scroll, target => target.scrollTop), top)
    const search = root + ' [data-testid="session-search"]'
    await page.type(search, 'codex:batch-')
    await page.waitForFunction(selector => document.querySelectorAll(selector).length === 24, {}, projects)
    assert.equal(await page.$eval(scroll, target => target.scrollTop), 0)
    await page.type(search, '99')
    await page.waitForSelector(row(root, 'Codex', 'codex:batch-99'), { visible: true })
    assert.equal(await count(), 1)
    await page.keyboard.press('Escape')
    await page.waitForSelector(row(root, 'Codex', 'codex:review-1'))
    assert.ok(await count() < 102)
  } finally { await ctx.close() }
}

async function checkSourceOrder(browser, mobile) {
  const { ctx, page, root } = await prepare(browser, mobile, 'ready', true)
  const order = (surface = root) => page.$$eval(surface + ' .backend-section',
    sections => sections.map(section => section.getAttribute('aria-label')))
  try {
    await page.waitForSelector(source(root, 'Claude'), {visible: true})
    assert.deepEqual(await order(), ['DSH', 'Codex', 'Claude'])
    if (!mobile) {
      await page.click(row(root, 'Codex', 'codex:review-1'))
      await page.waitForSelector(row(root, 'Codex', 'codex:review-1') + '[aria-current="true"]')
    }
    await page.click(source(root, 'Claude'))
    await page.click(group(root, 'DSH', 'ws-web'))
    const activate = selector => mobile ? page.tap(selector) : page.click(selector)
    const sorter = root + ' [aria-label="会话来源顺序"]'
    await activate(root + ' [aria-label="调整来源顺序"]')
    await page.waitForSelector(sorter, {visible: true})
    assert.ok(await page.$(sorter + ' [aria-label="上移 DSH"]:disabled'))
    assert.ok(await page.$(sorter + ' [aria-label="下移 Claude"]:disabled'))
    const moveClaude = sorter + ' [aria-label="上移 Claude"]'
    if (mobile) {
      const size = await page.$eval(moveClaude, button => [button.offsetWidth, button.offsetHeight])
      assert.ok(size.every(value => value >= 44), 'Touch targets must remain large enough for a finger')
      await page.tap(moveClaude)
    } else {
      await page.focus(moveClaude)
      await page.keyboard.press('Enter')
    }
    assert.deepEqual(await page.$$eval(sorter + ' [data-source]', rows => rows.map(row => row.dataset.source)), ['harness', 'claude', 'codex'])
    await activate(sorter + ' [aria-label="下移 DSH"]')
    const expected = mobile ? ['Claude', 'DSH', 'Codex'] : ['Codex', 'Claude', 'DSH']
    if (!mobile) {
      await page.waitForSelector(sorter + ' [data-source="claude"]:first-child')
      const from = await page.$(sorter + ' [data-source="codex"] .source-order-grip')
      const to = await page.$(sorter + ' [data-source="claude"]')
      const start = await from.clickablePoint(), end = await to.clickablePoint()
      await page.mouse.move(start.x, start.y)
      await page.mouse.down()
      await page.mouse.move(start.x + 10, start.y, {steps: 3})
      await page.waitForSelector(sorter + ' [data-source="codex"][data-dragging="true"]')
      await page.mouse.move(end.x, end.y, {steps: 12})
      await page.waitForSelector(sorter + ' [data-source="claude"][data-drop="before"]')
      await page.mouse.up()
    }
    await activate(root + ' [aria-label="完成排序"]')
    assert.deepEqual(await order(), expected)
    assert.equal(await expanded(page, source(root, 'Claude')), false)
    assert.equal(await expanded(page, group(root, 'DSH', 'ws-web')), false)
    if (mobile) {
      await page.tap('[data-testid="sidebar-toggle"]')
      await page.waitForSelector('.drawer-open [data-testid="sidebar-close"]', {visible: true})
      assert.deepEqual(await order('[data-testid="sidebar"]'), expected)
    } else {
      assert.equal(await page.$eval(row(root, 'Codex', 'codex:review-1'), button => button.getAttribute('aria-current')), 'true')
    }

    await page.reload()
    await page.waitForFunction(() => Boolean(window.__dshClient))
    await page.evaluate(installFixture, 'ready', true)
    await page.waitForSelector(source(root, 'Claude'), {visible: true})
    assert.deepEqual(await order(), expected)
  } finally {
    await ctx.close()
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

async function checkInputHandoff(browser, mobile) {
  const { page, ctx, root } = await prepare(browser, mobile)
  try {
    await page.evaluate(() => { window.__dshClient.forkSession = async () => 'codex:branch' })
    await page.click(row(root, 'Codex', 'codex:review-1'))
    await page.waitForSelector('[data-testid="chat-message"]', { visible: true })
    await page.waitForFunction(() => document.querySelector('[data-testid="session-sync-status"]')?.textContent.includes('已同步'))
    await exerciseInputHandoff(page)
  } finally {
    await ctx.close()
  }
}

async function exerciseInputHandoff(page) {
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
    const restore = await backgroundPage(page, otherTab)
    await page.waitForFunction(() => document.querySelector('.writer-notice-copy')?.textContent.includes('切到后台后已取消等待'), { polling: 100 })
    await restore()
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
  // Removing the attachment moves the open panel. Wait for the active owner's
  // control to render and reach its clickable position above the composer.
  await page.waitForFunction(selector => {
    const panel = document.querySelector('.composer-pop[data-kind="input-control"]')
    const action = panel?.querySelector(selector)
    if (!action || action.disabled || !panel.textContent.includes('本轮结束后自动交还')) return false
    const bounds = action.getBoundingClientRect()
    return action.contains(document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2))
  }, {}, button)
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
  await page.evaluate(() => {
    const client = window.__dshClient
    client.hostRuntimeCapabilities = () => ({ codexQueueManagement: 'supported' })
    client.submitCodexInput = async (id, text, images, behavior) => {
      window.autoSubmissions.push([id, text, behavior])
      return 'queued'
    }
    client.codexQueue = async () => ({ supported: true, items: [] })
  })
  await page.type(input, '临时切换')
  const modifier = await page.evaluate(() => /Mac|iPhone|iPad/.test(navigator.platform) ? 'Meta' : 'Control')
  await page.keyboard.down(modifier)
  await page.keyboard.press('Enter')
  await page.keyboard.up(modifier)
  await page.waitForFunction(() => document.querySelector('[data-testid="composer-input"]').value === '')
  assert.deepEqual(await page.evaluate(() => window.autoSubmissions.at(-1)), [sessionId, '临时切换', 'alternate'])
  await page.type(input, '下一轮处理')
  await page.click('[data-testid="composer-plus"]')
  await page.click('[data-testid="queue-draft"]')
  await page.waitForFunction(() => document.querySelector('[data-testid="composer-input"]').value === '')
  assert.deepEqual(await page.evaluate(() => window.autoSubmissions.at(-1)), [sessionId, '下一轮处理', 'queue'])
  await page.evaluate(id => {
    const client = window.__dshClient
    window.externalQueue = []
    window.queueItems = []
    window.queueActions = []
    client.codexQueue = async sessionId => ({ supported: true, items: sessionId === id ? [...window.queueItems] : [] })
    client.manageCodexQueue = async (sessionId, itemId, action, expectedTurnId) => {
      window.queueActions.push([sessionId, itemId, action, expectedTurnId ?? null])
      if (window.failQueueAction) throw new Error('原窗口暂时无法引导')
      window.queueItems = window.queueItems.filter(item => item.id !== itemId)
    }
    window.handoffResult = { status: 'external', canRelease: false, canQueue: true }
    client.submitCodexInput = async (sessionId, text, images) => {
      window.externalQueue.push([sessionId, text, images?.[0]?.name])
      if (window.externalQueue.length === 1) throw new Error('未确认是否排队')
      if (window.delayQueue) await new Promise(resolve => { window.finishQueue = resolve })
      window.queueItems.push({ id: 'q' + window.queueItems.length, text, imageCount: images?.length ?? 0, canSteer: true, turnId: 'peer-turn', canRemove: true })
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
    const restore = await backgroundPage(page, backgroundTab)
    await page.waitForFunction(() => document.querySelector('.writer-notice-copy')?.textContent.includes('切到后台后已取消等待'), {polling:100})
    await restore()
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
  await page.waitForSelector('.codex-queue-item', { visible: true })
  assert.match(await page.$eval('.codex-queue-item', el => el.textContent), /原窗口处理.*1 张图片/)
  assert.equal(await page.$('.composer-toast.success'), null)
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
  await page.waitForFunction(() => document.querySelectorAll('.codex-queue-item').length === 2)
  const layout = await page.$eval('.codex-queue', el => {
    const bounds = el.getBoundingClientRect()
    return {
      visible: bounds.top >= document.querySelector('.chat-scroll').getBoundingClientRect().bottom - 1
        && bounds.bottom <= document.querySelector('.composer').getBoundingClientRect().top + 1,
      fits: el.scrollWidth <= el.clientWidth && bounds.left >= 0 && bounds.right <= innerWidth,
    }
  })
  assert.deepEqual(layout, { visible: true, fits: true })
  await exerciseQueueEditor(page, sessionId, input)
  await page.evaluate(() => { window.failQueueAction = true })
  await page.click('.codex-queue button[title="引导当前回复"]')
  await page.waitForSelector('.codex-queue [role="alert"]')
  assert.equal(await page.$$eval('.codex-queue-item', rows => rows.length), 2)
  await page.evaluate(() => { window.failQueueAction = false })
  await page.click('.codex-queue button[title="引导当前回复"]:enabled')
  await page.waitForFunction(() => document.querySelectorAll('.codex-queue-item').length === 1)
  await page.click('.codex-queue button[aria-label="删除排队消息"]:enabled')
  await page.waitForSelector('.codex-queue', { hidden: true })
  assert.deepEqual(await page.evaluate(() => window.queueActions), [
    [sessionId, 'q0', 'steer', 'peer-turn'], [sessionId, 'q0', 'steer', 'peer-turn'], [sessionId, 'q1', 'remove', null],
  ])
  assert.equal(await page.$eval(input, el => el.value), '下一条')
  const away = await page.browserContext().newPage()
  try {
    const restore = await backgroundPage(page, away)
    await page.evaluate(() => window.queueItems.push({ id: 'native', text: '其他设备的消息', imageCount: 0, canSteer: false, canRemove: true, steerUnavailableReason: 'external' }))
    await restore()
    await page.waitForSelector('.codex-queue-item', { visible: true })
    const recheckSteer = '.codex-queue-actions button[title="重新检查能否引导当前回复"]'
    assert.equal(await page.$eval(recheckSteer, button => button.textContent.trim()), '引导')
    await page.click(recheckSteer)
    await page.waitForSelector('.codex-queue-reason', { visible: true })
    assert.match(await page.$eval('.codex-queue-reason', el => el.textContent), /运行本轮的 Codex 窗口/)
    assert.equal(await page.$('.codex-queue-reason button'), null)
    assert.equal(await page.evaluate(() => window.queueActions.length), 3)
    assert.ok(await page.$('.codex-queue-actions button[aria-label="删除排队消息"]:enabled'))
    // Ownership changed on the Host since the visible snapshot. Click before
    // any queue notification or periodic read and use the newly verified turn.
    await page.evaluate(() => {
      Object.assign(window.queueItems[0], {canSteer: true, turnId: 'current-turn'})
      document.querySelector('.codex-queue-actions button').click()
    })
    await page.waitForSelector('.codex-queue', { hidden: true })
    assert.deepEqual(await page.evaluate(() => window.queueActions.slice(3)), [[sessionId, 'native', 'steer', 'current-turn']])
  } finally {
    await away.close()
  }
  await page.evaluate(id => window.__dshClient.emit({ type: 'session/writeControl', sessionId: id, control: { canRelease: false } }), sessionId)
}

async function exerciseQueueEditor(page, sessionId, input) {
  const viewport = page.viewport()
  if (viewport?.isMobile) await page.setViewport({ ...viewport, width: 320 })
  const edit = '.codex-queue-actions button[aria-label="编辑消息"]'
  const editor = '.codex-queue-editor'
  const save = editor + ' .btn-primary'
  const fullText = '原窗口处理\n' + '长消息'.repeat(220) + '末尾'
  assert.equal(await page.$(edit), null)
  await page.evaluate((sessionId, original) => {
    const client = window.__dshClient
    window.queueEdits = []
    window.queueItems[0] = {...window.queueItems[0], canEdit:true}
    client.readCodexQueueEdit = async (id, itemId) => {
      if (id !== sessionId || itemId !== 'q0') throw new Error('错误的排队消息')
      return {text:original, imageCount:1, revision:window.queueEdits.length ? 'second' : 'first'}
    }
    client.updateCodexQueue = async (...args) => {
      window.queueEdits.push(args)
      if (window.queueEdits.length === 1) throw new Error('消息已在其他设备修改，请重新打开。')
      await new Promise(resolve => { window.finishEdit = resolve })
      window.queueItems[0] = {...window.queueItems[0], text:args[2]}
    }
    client.emit({type:'session/queueChanged', sessionId})
  }, sessionId, fullText)
  await page.waitForSelector(edit, {visible:true})
  assert.equal(await page.$$eval(edit, buttons => buttons.length), 1, 'older queue items remain read-only')
  assert.ok(await page.$eval('.codex-queue-list', el => el.scrollWidth <= el.clientWidth))
  const openEditor = async () => {
    await page.click(edit)
    await page.waitForSelector(editor + ' textarea', {visible:true})
    assert.equal(await page.$eval(editor + ' textarea', el => el.value), fullText)
    assert.ok(await page.$eval(editor, el => el.scrollWidth <= el.clientWidth && el.textContent.includes('1 张图片')))
    assert.equal(await page.$eval(save, button => button.disabled), true)
    await page.$eval(editor + ' textarea', el => el.select())
    await page.keyboard.press('Backspace')
    assert.equal(await page.$eval(save, button => button.disabled), true)
    await page.keyboard.type('edited')
  }
  await openEditor()
  await page.click(editor + ' .btn-ghost')
  await page.waitForSelector(editor, {hidden:true})
  assert.deepEqual(await page.evaluate(() => window.queueEdits), [])
  await openEditor()
  await page.click(save)
  await page.waitForSelector(editor + ' [role=alert]')
  assert.equal(await page.$eval(editor + ' textarea', el => el.value), 'edited')
  assert.equal(await page.$eval(save, button => button.disabled), true, 'a conflicting edit needs a fresh revision')
  await page.keyboard.press('Escape')
  await page.waitForSelector(editor, {hidden:true})
  await openEditor()
  await page.$eval(save, button => { button.click(); button.click() })
  await page.waitForFunction(() => !!window.finishEdit)
  await page.evaluate(() => window.finishEdit())
  await page.waitForSelector(editor, {hidden:true})
  await page.waitForFunction(() => document.querySelector('.codex-queue-text')?.textContent === 'edited')
  assert.deepEqual(await page.evaluate(() => window.queueEdits), ['first','second'].map(version => [sessionId, 'q0', 'edited', version]))
  assert.deepEqual(await page.evaluate(() => window.queueItems.map(item => [item.id,item.imageCount])), [['q0',1],['q1',1]])
  assert.equal(await page.evaluate(() => window.externalQueue.length), 3)
  assert.equal(await page.$eval(input, el => el.value), '下一条')
  if (viewport?.isMobile) await page.setViewport(viewport)
}

async function checkUsageFooter(page, mobile) {
  const sessionId = 'codex:review-1'
  const setUsage = data => page.evaluate((sessionId, usage) => {
    window.__dshClient.sessionUsage = async () => usage
    window.__dshClient.emit({ type: 'usage/updated', sessionId, usage })
  }, sessionId, data)
  const openDetail = async (kind, text) => {
    const trigger = mobile ? '[data-testid="chat-usage-trigger"]' : '[data-testid="stats-' + kind + '-trigger"]'
    const dialog = '[data-testid="stats-' + kind + '-popover"]'
    if (mobile) {
      await page.waitForSelector(trigger, { visible: true })
      await page.tap(trigger)
      const tab = '[data-testid="chat-usage-' + (kind === 'detail' ? 'token' : kind) + '"]'
      await page.waitForSelector(tab, { visible: true })
      await page.tap(tab)
    }
    else await page.click(trigger)
    await page.waitForSelector(dialog + '[data-state="open"]', { visible: true })
    assert.match(await page.$eval(dialog, el => el.innerText), text)
    if (kind === 'detail') {
      assert.equal(await page.$eval(dialog, el => el.getAttribute('aria-label')), '本会话 Token 用量')
      assert.equal(await page.$('[data-testid="account-quota"]'), null)
      assert.equal(await page.$('[aria-label="刷新账户额度"]'), null)
    }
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
  if (!mobile) await page.waitForFunction(() => document.querySelector('[data-testid="stat-steps"]')?.textContent === '2438 步')
  await openDetail('session', /2438/)
  assert.equal(await page.$('[data-testid="stats-detail-trigger"]'), null, 'counts alone do not offer Token details')

  await setUsage({ sessionStats, totalTokens: 9900000, cacheHitPercent: 98, decodeTokensPerSecond: 254, contextTokens: 15000, contextWindow: 100000 })
  if (mobile) {
    const action = '[data-testid="chat-usage-trigger"]'
    const append = (role, id) => page.evaluate((sessionId, role, id) => {
      const now = Date.now()
      window.__dshClient.emit({ type: 'message/updated', sessionId,
        message: { id, role, text: id, createdAt: now, completedAt: role === 'assistant' ? now : undefined } })
    }, sessionId, role, id)
    assert.equal(await page.$('.composer-dock .composer-stats'), null)
    await append('user', 'usage-question')
    const besideStatus = async state => {
      const status = '.turn-status-row .turn-status[data-state="' + state + '"]'
      await page.waitForSelector(status + ' + .chat-usage-slot ' + action, { visible: true })
      const layout = await page.evaluate((action, status) => {
        const button = document.querySelector(action)
        const rect = button.getBoundingClientRect()
        const text = document.querySelector(status).getBoundingClientRect()
        const y = rect.top + rect.height / 2
        return {
          count: document.querySelectorAll(action).length,
          size: Math.min(rect.width, rect.height),
          center: Math.abs(y - text.top - text.height / 2),
          gap: rect.left - text.right,
          hit: button.contains(document.elementFromPoint(rect.left + rect.width / 2, y)),
          label: button.innerText.trim(),
        }
      }, action, status)
      assert.equal(layout.count, 1)
      assert.ok(layout.size >= 44 && layout.gap >= 0 && layout.center <= 1 && layout.hit, JSON.stringify(layout))
      assert.equal(layout.label, '用量')
    }
    await page.evaluate(sessionId => {
      const client = window.__dshClient
      client.emit({ type: 'session/observed', sessionId, state: 'active' })
      client.emit({ type: 'session/updated', sessionId, running: true })
    }, sessionId)
    await besideStatus('running')
    await page.evaluate(sessionId => window.__dshClient.emit({
      type: 'assistant/delta', sessionId, text: '正在处理', kind: 'reasoning',
    }), sessionId)
    await page.waitForSelector('.turn-status-row button.turn-status')
    await besideStatus('running')
    await openDetail('session', /2438/)
    assert.equal(await page.$eval('.turn-status-row button.turn-status', el => el.getAttribute('aria-expanded')), 'true')
    await page.tap('.turn-status-row button.turn-status')
    await page.waitForSelector('.turn-status-row button.turn-status[aria-expanded="false"]')
    assert.equal(await page.$('.stats-detail-popover'), null)
    await page.evaluate(sessionId => window.__dshClient.emit({
      type: 'session/observed', sessionId, state: 'waitingApproval',
    }), sessionId)
    await besideStatus('waiting')
    await page.tap(action)
    await page.waitForSelector('[data-testid="stats-session-popover"][data-state="open"]')
    await page.evaluate(sessionId => {
      const client = window.__dshClient
      client.emit({ type: 'session/observed', sessionId, state: 'idle' })
      client.emit({ type: 'session/updated', sessionId, running: false })
    }, sessionId)
    await append('assistant', 'usage-answer')
    await page.waitForSelector('[data-testid="message-share"] + .chat-usage-slot ' + action)
    assert.equal((await page.$$(action)).length, 1)
    assert.ok(await page.$('[data-testid="stats-session-popover"][data-state="open"]'))
    await page.keyboard.press('Escape')
    await page.waitForSelector('.stats-detail-popover', { hidden: true })
    assert.ok(await page.$eval(action, button => {
      const bar = button.closest('.message-actions')
      return button === document.activeElement && bar.offsetHeight <= 50 && bar.scrollWidth <= bar.clientWidth
    }), 'Closing a live panel restores focus to a single compact action row')
    await openDetail('session', /46/)
    await openDetail('detail', /98%/)
    await openDetail('context', /15%/)
    return
  }
  await page.waitForSelector('[data-testid="stats-context-trigger"]', { visible: true })
  const bounds = await page.$eval('.composer-stats', el => ({
    top: el.getBoundingClientRect().top,
    bottomGap: innerHeight - el.getBoundingClientRect().bottom,
    composerGap: el.getBoundingClientRect().top - document.querySelector('.composer').getBoundingClientRect().bottom,
    groups: [...el.querySelectorAll('button')].map(button => button.getBoundingClientRect().toJSON()),
  }))
  assert.equal(bounds.groups.length, 3)
  assert.ok(bounds.groups.every(rect => Math.abs(rect.top - bounds.top) <= 1))
  assert.ok(bounds.composerGap >= 0 && bounds.composerGap <= 3)
  assert.ok(bounds.bottomGap >= 0 && bounds.bottomGap <= 5)
  assert.ok(await page.$eval('.stat-cache', el => el.clientWidth > 0))
  await openDetail('session', /46/)
  await openDetail('detail', /98%/)
  await openDetail('context', /15%/)
}

async function checkCodexLimitNotice(page) {
  const sessionId = 'codex:review-1'
  const notice = '[data-testid="codex-turn-error"]'
  const stop = '[data-testid="composer-stop"]'
  await page.evaluate(id => {
    const client = window.__dshClient
    client.emit({ type: 'session/writeControl', sessionId: id, control: { canRelease: false, canTakeOver: true, turnId: 'turn-1' } })
    client.emit({ type: 'session/observed', sessionId: id, state: 'active' })
    client.emit({ type: 'session/updated', sessionId: id, running: true })
  }, sessionId)
  await page.waitForSelector(stop + ':enabled', { visible: true })
  const formHeight = await page.$eval('form.composer', form => form.getBoundingClientRect().height)
  await page.evaluate(id => window.__dshClient.emit({
    type: 'session/writeControl', sessionId: id, control: { canRelease: false },
  }), sessionId)
  await page.waitForSelector(stop + ':disabled', { visible: true })
  const stopHint = '.composer-dock .composer-hint[role="status"]'
  await page.waitForSelector(stopHint, { visible: true })
  const hintLayout = await page.$eval(stopHint, hint => {
    const form = document.querySelector('form.composer')
    const box = hint.getBoundingClientRect()
    const formBox = form.getBoundingClientRect()
    return {
      text: hint.textContent,
      aboveForm: !form.contains(hint) && box.bottom <= formBox.top,
      onScreen: box.top >= 0 && box.left >= 0 && box.right <= innerWidth,
      height: formBox.height,
    }
  })
  assert.equal(hintLayout.text, '当前主机尚未确认此轮可以停止。')
  assert.ok(hintLayout.aboveForm && hintLayout.onScreen, 'The stop hint must be visible above the input card')
  assert.ok(Math.abs(hintLayout.height - formHeight) <= 1, 'A stop hint must not enlarge the input card')
  await page.evaluate(id => {
    const client = window.__dshClient
    const message = { id: id + ':turn-1:usage-limit', role: 'notice', noticeKind: 'codex-usage-limit',
      text: 'Codex 订阅额度已用完。请在额度重置后重试。' }
    // The Codex stream settles the observed turn before publishing its quota notice.
    client.emit({ type: 'session/observed', sessionId: id, state: 'idle' })
    client.emit({ type: 'message/updated', sessionId: id, message })
    client.emit({ type: 'assistant/done', sessionId: id, failed: true })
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
  assert.equal(await page.$(stop), null)
  await page.waitForSelector(stopHint, { hidden: true })
}

async function verifyRailPopover(page, selector, beforeDismiss) {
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
    await beforeDismiss?.()
    await page.keyboard.press('Escape')
    await page.waitForSelector(selector, { hidden: true })
  }
}

let browser

const hostDetailsButton = id => `[data-testid="host-settings"][data-details-for="${id}"]`
const hostDetails = '[data-testid="host-details"]'
const hostSettings = '[data-testid="host-details-settings"]'
const hostDetailsBack = '[data-testid="host-details-back"]'

async function checkHostCapabilities(page, desktop) {
  const picker = '[data-testid="host-picker"]'
  const panel = '[data-testid="host-capabilities"]'
  async function open(capability, id = 'host-studio', localId) {
    await page.evaluate((capability, id, localId) => {
      window.__dshClient.hostRuntimeCapabilities = () => ({
        hostDeviceId: id, codexSubmit: capability, codexNativeQueue: capability, codexQueueManagement: capability,
        codexQuota: capability, dshQuota: capability === 'unsupported' ? 'supported' : capability,
      })
      if (localId) {
        window.__dshClient.connectionDetails = async () => ({
          hostDeviceId: 'host-studio', mode: 'LAN', rttMs: 3, bytesSent: 1024, bytesReceived: 2048,
        })
        window.desktopShell = { getHostStatus: async () => ({
          hostDeviceId: localId, updatePending: true, localHost: true, hostOnline: true, claudeDesktopSetup: 'enabled',
        }) }
        window.desktopSettings = { open: async section => { window.maintenanceSection = section } }
      }
    }, capability, id, localId)
    await page.click('[data-testid="host-menu"]')
    await page.waitForSelector(picker, {visible: true})
    assert.equal(await page.$(panel), null)
    await page.waitForSelector(hostDetailsButton('host-studio'), {visible: true})
    await page.click(hostDetailsButton('host-studio'))
    await page.waitForSelector(hostSettings, {visible: true})
    assert.equal(await page.$('[data-testid=host-claude-desktop], [data-testid=host-transport-details], [data-testid=account-quota], .host-preferences'), null)
    if (localId) await page.waitForSelector('[data-testid=host-overview] [data-testid=host-transport][data-mode=LAN]')
    await page.click(hostSettings)
    await page.waitForSelector('.host-preferences', {visible: true})
    if (localId) {
      const transport = '[data-testid=host-settings-page] [data-testid=host-transport-details]'
      await page.waitForSelector(transport)
      assert.match(await page.$eval(transport, el => el.innerText), /LAN 直连.*3 ms[\s\S]*1.0 KiB.*2.0 KiB/)
    }
  }
  async function close() {
    if (await page.$('.host-preferences')) {
      await page.keyboard.press('Escape')
      await page.waitForSelector('.host-preferences', {hidden: true})
      await page.waitForSelector(hostDetails, {visible: true})
    }
    if (await page.$(hostDetails)) {
      await page.keyboard.press('Escape')
      await page.waitForSelector(hostDetails, {hidden: true})
      await page.waitForSelector(hostDetailsButton('host-studio'), {visible: true})
    }
    await page.keyboard.press('Escape')
    await page.waitForSelector(picker, {hidden: true})
  }
  const update = '[data-testid="host-update"]'
  async function expandInfo() {
    const summary = '.host-info > summary'
    await page.waitForSelector(summary, {visible: true})
    assert.equal(await page.$eval('.host-info', el => el.open), false)
    assert.ok(await page.$eval(summary, el => el.offsetHeight >= 44))
    if (desktop) {
      await page.focus(summary)
      await page.keyboard.press('Enter')
    } else await page.tap(summary)
    await page.waitForSelector(panel, {visible: true})
    assert.equal(await page.$(update), null)
    return page.$eval(panel, el => el.textContent)
  }
  try {
    await open('unknown')
    assert.match(await expandInfo(), /未报告支持的功能/)
    assert.equal(await page.$$eval(panel, rows => rows.length), 1)
    await close()
    await open('unsupported')
    const unavailable = await expandInfo()
    assert.match(unavailable, /不支持 Codex 多端发送、原窗口排队、Codex 额度查询/)
    assert.ok(!unavailable.includes('DSH 钱包'))
    await close()
    await open('supported', 'host-office')
    assert.equal(await page.$(panel), null)
    await close()
    await open('supported', 'host-studio', desktop ? 'host-office' : undefined)
    assert.equal(await page.$('[data-testid=host-claude-desktop]'), null)
    assert.match(await expandInfo(), /支持多端发送、原窗口排队、排队消息管理和账户额度查询/)
    assert.equal(await page.$(panel + ' button'), null)
    await close()
    if (desktop) {
      await open('supported', 'host-studio', 'host-studio')
      const claude = '[data-testid=host-claude-desktop]'
      await page.waitForSelector(claude, {visible: true})
      assert.match(await page.$eval(claude, el => el.innerText), /已启用/)
      await page.click(claude)
      assert.equal(await page.evaluate(() => window.maintenanceSection), 'hosts')
      await page.waitForSelector(update + ' button', {visible: true})
      assert.equal(await page.$eval('.host-info', el => el.open), false)
      await page.click(update + ' button')
      await page.waitForSelector(picker, {hidden: true})
      assert.equal(await page.evaluate(() => window.maintenanceSection), 'tools')
    }
  } finally {
    await page.evaluate(() => {
      delete window.desktopShell
      delete window.desktopSettings
      delete window.__dshClient.hostRuntimeCapabilities
      delete window.__dshClient.connectionDetails
    })
    if (await page.$(picker)) await close()
  }
}

try {
  browser = await puppeteer.launch({
    ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }),
    headless: true,
  })
  for (const [width, theme] of [[320, 'light'], [393, 'dark'], [430, 'light']]) {
    await check('Mobile / ' + width + 'px ' + theme + ' touch controls across login, list, sheets and chat',
      () => checkMobileControls(browser, width, theme))
  }
  await check('Desktop / unavailable local computer keeps other computers usable and startup still connects', () => verifyLocalComputer(browser, url))
  await check('Desktop / local access stays separate from paused sharing and remote login', () => verifyComputerDirections(browser, url))
  await check('Desktop / a restored port conflict keeps recovery settings and other computers usable', () => verifyRestorationFailure(browser, url))
  await check('Desktop / local access without an account recovers a failed Host and keeps history', () => verifyDirectComputer(browser, url))
  await check('Desktop / explicit device selection overrides local and remembered computers', () => verifyChooseComputer(browser, url))
  await check('Desktop / directory outage keeps live computers usable and distinguishes retries', async () => {
    const { ctx, page } = await prepare(browser, false, null, false, () => {
      window.desktopSettings = {
        onReadHostDirectory(handler) { window.directory = handler },
        async open(section) { window.openedSection = section },
      }
    })
    try {
      const office = '[data-testid=host-item][data-host-id=host-office]'
      const studio = '[data-testid=host-item][data-host-id=host-studio]'
      const refresh = '[data-testid=host-refresh]'
      const status = () => page.evaluate(async () => {
        const { activeHostId, hosts } = await window.directory()
        return [activeHostId, ...['host-studio', 'host-office'].map(id => hosts.find(host => host.deviceId === id).connection)]
      })
      assert.deepEqual(await status(), ['host-studio', 'connected', null])
      await page.evaluate(() => {
        const client = window.__dshClient
        window.restoreDirectory = client.listHosts.bind(client)
        client.listHosts = async () => { throw new Error('Failed to fetch') }
      })
      await page.click('[data-testid=computer-switch]')
      await page.waitForSelector('[data-testid=host-error]', { visible: true })
      assert.ok(await page.$(studio + ':enabled [data-current=true]'))
      assert.ok(await page.$(office + ':disabled'))
      assert.match(await page.$eval(office, el => el.textContent), /待确认/)
      assert.doesNotMatch(await page.$eval('[data-testid=host-error]', el => el.textContent), /重新登录/)
      assert.equal(await page.$('[data-testid=host-empty]'), null)
      await page.locator('[data-testid=open-local-settings]').click()
      assert.equal(await page.evaluate(() => window.openedSection), 'hosts')
      await page.evaluate(() => {
        window.__dshClient.listHosts = window.restoreDirectory
        window.__dshClient.hosts.find(host => host.deviceId === 'host-office').online = false
      })
      await page.locator(refresh).click()
      await page.waitForSelector('[data-testid=host-error]', { hidden: true })
      await page.waitForSelector('[data-testid=host-list][aria-busy=false]')
      assert.match(await page.$eval(office, el => el.textContent), /离线/)
      await page.evaluate(() => { window.__dshClient.hosts.find(host => host.deviceId === 'host-office').online = true })
      await page.locator(refresh).click()
      await page.locator(office + ':enabled').click()
      await page.waitForSelector('.host-shortcuts [data-host-id=host-office][aria-current=true]')
      assert.deepEqual(await status(), ['host-office', 'connected', 'connected'])
      await page.click('[data-testid=computer-switch]')
      await page.locator(studio + ':enabled').click()
      await page.waitForSelector('.host-shortcuts [data-host-id=host-studio][aria-current=true]')
      assert.deepEqual(await status(), ['host-studio', 'connected', 'connected'])
      // The same device number may have been registered again while the
      // workspace still has the previous session open. Never label it active.
      await page.evaluate(() => {
        const client = window.__dshClient
        client.listHostSummaries = async () => client.hosts.map(host =>
          host.deviceId === 'host-studio' ? { ...host, identityKey: 'replacement' } : host)
      })
      assert.deepEqual(await status(), [null, null, 'connected'])
      assert.ok(await page.evaluate(async () => (await window.directory()).hosts.every(row =>
        !('membershipId' in row) && !('identityKey' in row))))
    } finally { await ctx.close() }
  })
  await check('Desktop / paired computer uses one account-bound selection on login, restore and retry', () => verifyPairedComputer(browser, url))
  await check('Desktop / add computer opens trusted settings once, normal login only lists computers', () => verifyAddComputer(browser, url))
  await check('Web / first login opens the destination and discovers a new host', () => verifyFirstConnection(browser, url))
  await check('Desktop / an offline retry retains the previous failure only on the affected computer', async () => {
    const { ctx, page } = await prepare(browser, false, null)
    const menu = '[data-testid=host-menu]'
    const retry = '[data-testid=host-details-connect]'
    const alert = '[data-testid=host-error]'
    try {
      await page.click(menu)
      await page.locator('[data-testid=host-item][data-host-id=host-office]').click()
      await page.waitForSelector('.host-shortcuts [data-host-id=host-office][aria-current=true]')
      await page.evaluate(async () => {
        const client = window.__dshClient
        client.connect = async () => { throw new Error('The Host did not answer in time.') }
        await client.disconnect()
      })
      await page.click(menu)
      await waitForConnectionButton(page, hostDetailsButton('host-studio'))
      await page.locator(hostDetailsButton('host-studio')).click()
      await page.waitForFunction(() => document.querySelector('[data-testid=host-error]')?.innerText.includes('电脑响应超时'))
      await page.evaluate(selector => {
        const client = window.__dshClient
        client.hosts.find(item => item.deviceId === 'host-studio').online = false
        const list = client.listHosts.bind(client)
        const gate = new Promise(resolve => { window.releaseDirectory = resolve })
        client.listHosts = async () => { window.readingDirectory = true; await gate; return list() }
        // Do not let an automatic retry take the gate before the manual click.
        document.querySelector(selector).click()
      }, retry)
      await page.waitForFunction(() => window.readingDirectory)
      await page.waitForSelector(retry + ':disabled')
      assert.match(await page.$eval(alert, el => el.innerText), /电脑响应超时/)
      await page.evaluate(() => window.releaseDirectory())
      await page.waitForFunction(() => document.querySelector('[data-testid=host-error]')?.innerText.includes('当前离线'))
      const text = await page.$eval(hostDetails, el => el.innerText)
      assert.match(text, /电脑响应超时/)
      assert.doesNotMatch(text, /连接已中断/)
      await page.click(hostDetailsBack)
      await waitForConnectionButton(page, hostDetailsButton('host-office'))
      await page.locator(hostDetailsButton('host-office')).click()
      await page.waitForSelector('[data-testid=host-overview] [data-state=connected]')
      assert.equal(await page.$(alert), null)
      await page.click(hostSettings)
      await page.waitForSelector('[data-testid=account-quota]')
      assert.equal(await page.$(alert), null)
    } finally { await ctx.close() }
  })
  await check('Desktop / a slow third Host cannot take over after a quick switch', async () => {
    const { ctx, page } = await prepare(browser, false, null, false, () => {
      const client = window.__dshClient
      const create = client.createHostClient.bind(client)
      client.hosts.find(host => host.deviceId === 'host-laptop').online = true
      const gate = new Promise(resolve => { window.finishThird = resolve })
      client.createHostClient = () => {
        const channel = create()
        const connect = channel.connect.bind(channel)
        channel.connect = async host => {
          if (host.deviceId === 'host-laptop') await gate
          return connect(host)
        }
        return channel
      }
    })
    try {
      const quick = id => `.host-shortcuts [data-host-id="${id}"]`
      const choose = async id => {
        const menu = '[data-testid=host-menu]'
        const item = `[data-testid=host-item][data-host-id="${id}"]:enabled`
        await waitForConnectionButton(page, menu)
        await page.click(menu)
        await waitForConnectionButton(page, item)
        await page.click(item)
      }
      await choose('host-office')
      await page.waitForSelector(quick('host-office') + '[aria-current=true]')
      await choose('host-laptop')
      await page.waitForSelector('[data-host-id=host-laptop] [data-state=connecting]')
      await waitForConnectionButton(page, quick('host-studio') + ':enabled')
      await page.click(quick('host-studio') + ':enabled')
      await page.waitForSelector(quick('host-studio') + '[aria-current=true]')
      await page.evaluate(() => window.finishThird())
      await page.waitForSelector(quick('host-laptop'))
      assert.ok(await page.$(quick('host-studio') + '[aria-current=true]'))
    } finally { await ctx.close() }
  })
  await check('Desktop / native computer settings open only the requested account and computer', async () => {
    const { ctx, page } = await prepare(browser, false, 'ready', true, () => {
      const listeners = new Set()
      window.nativeVisibility = section => listeners.forEach(listener => listener(section))
      window.desktopSettings = {
        onOpenWorkspaceComputer(callback) { window.openComputer = callback },
        onVisibilityChange(callback) { listeners.add(callback); return () => listeners.delete(callback) },
        onReadHostDirectory(handler) { window.readDirectory = handler },
      }
    })
    const settingsPage = id => hostDetails + '[data-host-id="' + id + '"] [data-testid=host-settings-page]'
    try {
      await page.waitForFunction(() => typeof window.openComputer === 'function' && typeof window.readDirectory === 'function')
      const target = await page.evaluate(async () => {
        const { endpoint, account } = await window.readDirectory()
        return { endpoint, account, deviceId: 'host-studio', action: 'settings' }
      })
      const open = async deviceId => {
        await page.evaluate(() => window.nativeVisibility('hosts'))
        await page.waitForSelector('.shell[data-settings-visible]')
        await page.evaluate(target => {
          window.nativeVisibility(null)
          window.openComputer(target)
        }, { ...target, deviceId })
      }
      const reads = await page.evaluate(target => {
        const client = window.__dshClient
        const list = client.listHosts.bind(client)
        let count = 0
        client.listHosts = () => { ++count; return list() }
        window.openComputer({ ...target, account: 'different@example.test' })
        window.openComputer({ ...target, endpoint: 'https://other.example.test' })
        client.listHosts = list
        return count
      }, target)
      assert.equal(reads, 0)
      await open('host-office')
      await page.waitForSelector(settingsPage('host-office') + ' [data-testid=host-details-connect]')
      assert.equal(await page.$eval('.host-preferences input:not([type=checkbox])', el => el.value), 'Office alias')
      assert.equal(await page.$('[data-testid=account-quota]'), null)
      for (let i = 0; i < 2; i++) {
        await open('host-studio')
        await page.waitForSelector(settingsPage('host-studio') + ' [data-testid=account-quota]')
        assert.equal(await page.$eval('.host-preferences input:not([type=checkbox])', el => el.value), 'Studio alias')
        await page.keyboard.press('Escape')
        await page.waitForSelector('[data-testid=host-overview]')
      }
      await page.keyboard.press('Escape')
      await page.waitForSelector(hostDetailsButton('host-studio'))
      assert.ok(await page.$eval(hostDetailsButton('host-studio'), el => el === document.activeElement))
      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid=host-picker]', { hidden: true })
      await page.click('[data-testid=host-menu]')
      await page.waitForSelector(hostDetailsButton('host-studio'))
      assert.equal(await page.$(hostDetails), null)
    } finally { await ctx.close() }
  })
  await check('Desktop / computer details keep connection actions centered with room for their labels', async () => {
    const { ctx, page } = await prepare(browser, false, null)
    try {
      await page.click('[data-testid=computer-switch]')
      for (const [id, action] of [['host-laptop', 'refresh'], ['host-office', 'connect'], ['host-studio', 'disconnect']]) {
        await waitForConnectionButton(page, hostDetailsButton(id))
        await page.locator(hostDetailsButton(id)).click()
        const selector = `[data-testid=host-details-${action}]`
        await page.waitForSelector(selector, { visible: true })
        if (action !== 'disconnect') {
          // The details button can appear under the pointer. Measure the
          // default colors once its hover transition has ended.
          await page.mouse.move(2, 2)
          await page.waitForFunction(selector => {
            const button = document.querySelector(selector)
            return button && !button.matches(':hover') &&
              !button.getAnimations().some(a => ['background-color', 'color'].includes(a.transitionProperty))
          }, {}, selector)
          await assertWorkspaceAction(page, selector)
        }
        assert.ok(await page.$eval(selector, button => {
          const label = document.createRange()
          label.selectNodeContents(button)
          const text = label.getBoundingClientRect(), rect = button.getBoundingClientRect()
          const left = text.left - rect.left, right = rect.right - text.right
          return left >= 12 && right >= 12 && Math.abs(left - right) < 1
        }), action)
        await page.click(hostDetailsBack)
      }
    } finally { await ctx.close() }
  })
  await check('Desktop / the complete add guide is reachable in a short popover', async () => {
    const { ctx, page } = await prepare(browser, false, null)
    try {
      await page.setViewport({ width: 960, height: 195 })
      await page.click('[data-testid=host-menu]')
      await page.locator('[data-testid=add-computer]').click()
      const guide = '[data-testid=host-picker][data-page=guide]'
      await page.waitForSelector(guide)
      assert.ok(await page.$eval(guide, panel => {
        const step = panel.querySelector('ol li:last-child')
        panel.scrollTop = panel.scrollHeight
        const action = panel.querySelector('[data-testid=host-refresh]')
        const endVisible = action.getBoundingClientRect().bottom <= panel.getBoundingClientRect().bottom
        step.scrollIntoView({ block: 'center' })
        const rect = step.getBoundingClientRect()
        return endVisible && rect.top >= panel.getBoundingClientRect().top && rect.bottom <= panel.getBoundingClientRect().bottom
      }))
      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid=add-computer]:focus')
    } finally { await ctx.close() }
  })
  await check('Desktop / recent sessions and new chat on the start screen', () => verifySessionStart(browser, prepare))
  await check('Access UI / Claude read-only history only opens settings on its verified computer', () => verifyClaudeSettings(browser, prepare, row))
  await check('Access UI / Claude creation explains unavailable and text-only access on mobile', () => verifyClaudeCreation(browser, prepare))
  await check('Access UI / pending Claude settings cannot dismiss another creation form', () => verifyPendingClaudeSettings(browser, prepare))
  await check('Access UI / DSH model recovery preserves the draft through refresh and selection errors', () => verifyUnavailableModel(browser, prepare, row))
  await check('Access UI / a catalog failure does not mark an unlisted Codex model unavailable', () => verifyCatalogFailure(browser, prepare, row))
  await check('Clarity / creation isolates each source directory and blocks a stale selection', () => checkCreateContext(browser, prepare))
  await check('Clarity / late directory results cannot replace a manually entered path', () => checkLateDirectory(browser, prepare))
  await check('Clarity / application menus, keyboard, focus, typography and contrast in both themes', () => checkWorkspaceAccess(browser, prepare))
  await check('Desktop / unsent task follows creation only', () => verifyStartDraft(browser, prepare))
  await check('Composer / copied files, screenshots and quick successive pastes survive creation and send', () => verifyImagePaste(browser, prepare))
  await check('Project / delayed creation preserves newer navigation and search', () => verifySessionCreateRace(browser, prepare, row))
  await check('Desktop / keep unindexed drafts across refresh and reconnect', () => verifyUnindexedDraft(browser, prepare, row))
  await check('Mobile / Codex fork respects later navigation and edits', () => verifyDelayedFork(browser, prepare, row))
  await check('Mobile / queue edits survive reconnect and detect conflicts', () => verifyQueueEditReconnect(browser, prepare, row))
  await check('Codex / custom answers, radio choices and IME composition', () => verifyQuestionInput(browser, prepare, row))
  await check('Desktop / late sends respect search focus and usage follows the session', () => verifyUsageSwitch(browser, prepare, row))
  await check('Mobile / live usage, rotation and process-only replies', () => verifyUsageRotation(browser, prepare, row))
  await check('Sessions / deep navigation, search and keyboard intent', () => verifySessionNavigation(browser, prepare))
  await check('Sessions / running jobs, searching from sort mode and keyboard navigation', () => verifyDirectorySearch(browser, prepare))
  await check('Composer / keyboard selection, late responses and compact touch menus', () => verifyComposerMenu(browser, prepare, row))
  await check('Composer / resizing drafts, session-specific controls and delayed replies', () => verifyComposerChat(browser, prepare, row))
  await check('Web / saved server and account selection isolates login credentials', () => verifyLoginServerPicker(browser, url))
  await check('Mobile / permission label and selected option follow the current Codex conversation', async () => {
    const { ctx, page, root } = await prepare(browser, true)
    const trigger = '[data-testid="composer-permission"]'
    const active = '[data-testid="permission-option"].active'
    try {
      await page.evaluate(() => {
        window.__dshClient.sessionModels = async id => ({
          current: { provider: 'codex', model: 'fixture' }, groups: [], routable: false,
          permissionPreset: id === 'codex:review-1' ? 'auto-review' : 'danger-full-access',
        })
      })
      for (const [id, preset, label] of [
        ['codex:review-1', 'auto-review', '帮我批准'],
        ['codex:other', 'danger-full-access', '完全访问'],
      ]) {
        await page.tap(row(root, 'Codex', id))
        await page.waitForFunction((selector, text) => document.querySelector(selector)?.textContent.includes(text), {}, trigger, label)
        await page.tap(trigger)
        await page.waitForSelector(active, { visible: true })
        assert.equal(await page.$eval(active, item => item.dataset.preset), preset)
        await page.tap('.composer-pop[data-kind="permissions"] [aria-label="关闭"]')
        if (id === 'codex:review-1') {
          await page.tap('[data-testid="composer-plus"]')
          await page.tap('[data-testid="command-goal"]')
          const input = '[data-testid="composer-input"]'
          assert.equal(await page.$eval(input, el => el.value), '/goal ')
          await page.$eval(input, el => { el.select() })
          await page.type(input, 'Verify release')
          await page.$eval(input, el => el.setSelectionRange(2, 5))
          await page.tap('[data-testid="composer-plus"]')
          await page.tap('[data-testid="command-goal"]')
          assert.equal(await page.$eval(input, el => el.value), '/goal Verify release')
          await page.evaluate(() => {
            const client = window.__dshClient
            const execute = client.executeCommand
            client.executeCommand = async () => {
              client.executeCommand = execute
              throw new Error('请关闭原会话后重试。草稿已保留。')
            }
          })
          await page.tap('[data-testid="composer-send"]')
          await page.waitForSelector('[data-testid="composer-toast"][data-state="error"]')
          assert.equal(await page.$eval(input, el => el.value), '/goal Verify release')
          await page.tap('[data-testid="composer-send"]')
          await page.waitForFunction(() => document.querySelector('[data-testid="composer-toast"]')?.textContent.includes('目标（进行中）：Verify release'))
          assert.equal(await page.$eval(input, el => el.value), '')
          await page.evaluate(sessionId => {
            const client = window.__dshClient
            client.emit({ type: 'session/permission', sessionId, preset: 'danger-full-access' })
            client.emit({ type: 'session/permission', sessionId: 'codex:other', preset: 'workspace-write' })
          }, id)
          await page.waitForFunction(selector => document.querySelector(selector)?.textContent.includes('完全访问'), {}, trigger)
          await page.evaluate(sessionId => window.__dshClient.emit({ type: 'session/permission', sessionId, preset: undefined }), id)
          await page.waitForFunction(selector => document.querySelector(selector)?.textContent.includes('权限未知'), {}, trigger)
          await page.tap(trigger)
          await page.waitForSelector('[data-testid="permission-option"]', { visible: true })
          assert.equal(await page.$(active), null)
          const close = '.composer-pop[data-kind="permissions"] [aria-label="关闭"]'
          const point = await page.$eval(close, button => {
            const rect = button.getBoundingClientRect()
            return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
          })
          // A host can report the current permission between touchstart and touchend.
          const touch = await page.touchscreen.touchStart(point.x, point.y)
          await page.evaluate(sessionId => window.__dshClient.emit({
            type: 'session/permission', sessionId, preset: 'workspace-write',
          }), id)
          await page.waitForSelector(active + '[data-preset="workspace-write"]', { visible: true })
          assert.ok(await page.$eval(close, (button, point) => button.contains(document.elementFromPoint(point.x, point.y)), point))
          await touch.end()
          await page.waitForSelector(close, { hidden: true })
        }
        await page.tap('[data-testid="back-button"]')
        await page.waitForSelector(root, { visible: true })
      }
    } finally { await ctx.close() }
  })
  await check('Archives / search, distinguish and restore with touch or keyboard', () => verifyArchiveSearch(browser, prepare))
  await check('Archives / immediate sidebar, search and home updates, undo and rollback', () => verifyArchiveConsistency(browser, prepare))
  await check('Archives / ignore a delayed acknowledgement after logout', () => verifyArchiveLogout(browser, prepare))
  await check('Archives / keep the selected draft on failure and focus keyboard undo', () => verifyArchiveDraft(browser, prepare))
  await check('Mobile / offscreen Codex and DSH updates prefetch before selecting, then reconcile with live history',
    () => verifyBackgroundSync(browser, prepare))
  await check('Mobile / cold Codex opens the tail and complete history concurrently and renders only inert preview text',
    () => verifyColdCodexPreview(browser, prepare))
  await check('Desktop / a fast Codex open skips the redundant native tail request', async () => {
    const { ctx, page, root } = await prepare(browser, false, 'ready', false, () => {
      Object.defineProperty(navigator, 'connection', { configurable: true, value: { saveData: true } })
      window.requestedTails = []
      const client = window.__dshClient
      client.previewHistory = async id => { window.requestedTails.push(id); return [] }
      client.openSession = async () => {}
      client.history = async () => [{ id: 'fast-reply', role: 'assistant', text: 'Already loaded', createdAt: 1 }]
    })
    try {
      await page.click(row(root, 'Codex', 'codex:other'))
      await page.waitForSelector('[data-message-id="fast-reply"]', { visible: true })
      await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 250)))
      assert.deepEqual(await page.evaluate(() => window.requestedTails), [])
    } finally { await ctx.close() }
  })
  for (const mobile of [true, false]) {
    await check((mobile ? 'Mobile 320px' : 'Desktop') + ' / list status tracks slow, failed, recovered and offline catalogs beside the sort control',
      () => verifyCatalogStatus(browser, prepare, mobile))
  }
  await check('Desktop / project actions create in the targeted Codex workspace', () => verifyProjectActions(browser, prepare, false))
  await check('Codex / an unconfirmed historical turn releases the timer and sidebar spinner', async () => {
    const { ctx, page, root } = await prepare(browser, false)
    const id = 'codex:review-1'
    const sessionRow = row(root, 'Codex', id)
    const spinner = sessionRow + ' .session-indicator[data-state="running"]'
    const elapsed = '.turn-status .turn-elapsed'
    try {
      await page.evaluate(() => {
        const client = window.__dshClient
        const startedAt = Date.now() - 120 * 86400000
        const messages = [
          { id: 'old-prompt', role: 'user', text: '检查项目', createdAt: startedAt },
          { id: 'old-comment', role: 'assistant', assistantPhase: 'commentary',
            text: '正在检查文件。', createdAt: startedAt + 1000, turnStartedAt: startedAt },
        ]
        client.history = async () => messages
        client.openSession = async sessionId => {
          client.emit({ type: 'session/updated', sessionId, running: true })
          client.emit({ type: 'session/observed', sessionId, state: 'active' })
        }
      })
      await page.click(sessionRow)
      await page.waitForSelector(elapsed, { visible: true })
      await page.waitForSelector(spinner, { visible: true })
      // A subsequent observation no longer confirms the turn. The catalog can
      // still contain the last running flag when the historical snapshot arrives.
      await page.evaluate(async sessionId => {
        const client = window.__dshClient
        client.emit({ type: 'session/observed', sessionId, state: 'unknown' })
        client.emit({ type: 'session/transcript', sessionId, awaitingSync: 'pending', messages: await client.history(sessionId) })
      }, id)
      await page.waitForFunction(() => document.querySelector('[data-testid="message-list"]')?.textContent.includes('暂时无法确认本轮状态'))
      for (const marker of [elapsed, spinner, '[data-testid="composer-stop"]']) {
        assert.equal(await page.$(marker), null, marker)
      }
      assert.ok(await page.$('[data-message-id="old-prompt"]'))
      // The next read can carry the actual reply even if assistant/done was missed.
      await page.evaluate(async sessionId => {
        const client = window.__dshClient
        const messages = await client.history(sessionId)
        const turnCompletedAt = messages[0].createdAt + 10000
        client.emit({ type: 'session/observed', sessionId, state: 'idle' })
        client.emit({ type: 'session/transcript', sessionId, awaitingSync: false,
          messages: [...messages, { id: 'old-final', role: 'assistant', text: '检查完成。',
            assistantPhase: 'final_answer', completedAt: turnCompletedAt, turnCompletedAt }] })
      }, id)
      await page.waitForSelector('[data-message-id="old-final"]', { visible: true })
      assert.match(await page.$eval('[data-testid="turn-status"]', el => el.textContent), /用时 10 秒/)
      assert.equal(await page.$(spinner), null)
    } finally { await ctx.close() }
  })
  await check('Mobile / project actions create in the targeted DSH workspace', () => verifyProjectActions(browser, prepare, true))
  await check('Conversation drafts / keep editing offline and send manually after reconnect', () => verifyOfflineDraft(browser, prepare))
  await check('Desktop / shared DSH opens only for the active local DSH without sending a draft', () => checkSharedDshWindow(browser))
  await check('Mobile / DSH moves an unsent draft to its live agent for manual sending', () => checkHarnessHostHandoff(browser, 'ready'))
  await check('Mobile / DSH rolls back and keeps the draft when only a different session is live', () => checkHarnessHostHandoff(browser, 'cold'))
  await check('Mobile / DSH reports no other online hosts without switching', () => checkHarnessHostHandoff(browser, 'offline'))
  await check('Mobile / DSH returns from a Codex-only host without requesting a native catalog', () => checkHarnessHostHandoff(browser, 'unsupported'))
  await check('Desktop / re-pairing the same device isolates history, drafts and unread state', () => verifyHostPairingIsolation(browser, prepare))
  await check('Desktop / source order persists across a reload and keeps the selected chat and folds', () => checkSourceOrder(browser, false))
  await check('Desktop / long project lists load on scroll and search includes every project', () => checkLongDirectory(browser))
  await check('Desktop / quick history polls avoid repainting, slow polls and retry states remain visible', () => checkSyncIndicator(browser))
  await check('Desktop / running rings, unread completions and taskbar count stay in sync', () => checkCompletionBadges(browser, false))
  await check('Desktop / a late catalog cannot relight a read reply but the next revision does', () => checkReadBeforeCatalog(browser))
  await check('Desktop / an early directory cannot mark an unseen reply read', () => checkCatalogBeforeRead(browser))
  await check('Desktop / a deferred stop targets the acknowledged turn only', () => checkDelayedStop(browser))
  await check('Mobile / opening a finished chat clears only its unread dot', () => checkCompletionBadges(browser, true))
  await check('Mobile / moving conversation sources updates the drawer and persists across a reload', () => checkSourceOrder(browser, true))
  await check('Desktop / the shared theme wins over a stale server preference only at launch', async () => {
    const ctx = await browser.createBrowserContext()
    try {
      const page = await ctx.newPage()
      await page.setViewport({ width: 1280, height: 800 })
      await page.evaluateOnNewDocument(() => {
        window.desktopAppearance = { theme: 'dark' }
        localStorage.setItem('dsh.theme', 'light')
      })
      await page.goto(url)
      const appearance = 'select[aria-label="外观"]'
      await page.waitForSelector(appearance)
      const palette = () => page.evaluate(() => document.documentElement.dataset.theme)
      assert.equal(await palette(), 'dark')
      assert.deepEqual(await page.$$eval(appearance + ' option', list => list.map(item => item.value)), ['light', 'dark'])
      await page.select(appearance, 'light')
      await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })))
      await page.type('[data-testid="login-email"]', 'reader@example.test')
      await page.type('[data-testid="login-password"]', 'local-fixture')
      await page.click('[data-testid="login-submit"]')
      await page.locator('[data-testid="host-item"][data-host-id="host-studio"]').click()
      await page.locator('.desktop-rail [data-testid="account-menu"]').click()
      await page.waitForSelector('[data-testid="theme-light"]', { visible: true })
      assert.equal(await palette(), 'light')
      assert.equal(await page.$('[data-testid="theme-system"]'), null)
      await page.click('[data-testid="theme-dark"]')
      await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark')
    } finally { await ctx.close() }
  })
  await check('Mac title strip follows the workspace theme, clears the traffic lights and folds the sidebar', async () => {
    const { ctx, page } = await prepare(browser, false)
    try {
      await page.evaluate(() => { window.desktopChrome = { platform: 'darwin' } })
      const theme = '.desktop-rail .theme-btn'
      const toggle = '.desktop-menu-bar [data-testid=sidebar-toggle]'
      for (let i = 0; i < 2; i++) {
        await page.click(theme)
        await page.waitForSelector(toggle, {visible:true})
        assert.equal(await page.$('.desktop-update'), null, 'older desktop without update bridge')
        assert.equal(await page.$eval(toggle, button => {
          const strip = button.parentElement
          return button.getBoundingClientRect().left >= 84 &&
            getComputedStyle(strip).backgroundColor === getComputedStyle(document.querySelector('.shell')).backgroundColor &&
            getComputedStyle(strip).webkitAppRegion === 'drag' && getComputedStyle(button).webkitAppRegion === 'no-drag' &&
            !strip.querySelector('[aria-haspopup=menu]')
        }), true)
        await page.click(toggle)
        await page.waitForFunction(expanded => document.querySelector('.desktop-menu-bar button').getAttribute('aria-expanded') === String(expanded) &&
          document.querySelector('.shell').classList.contains('sidebar-collapsed') !== expanded, {}, i === 1)
      }
    } finally { await ctx.close() }
  })
  for (const platform of ['win32', 'darwin']) await check('Desktop / ' + platform + ' native updates stay above the rail theme button', async () => {
    const { ctx, page } = await prepare(browser, false)
    const button = '.desktop-update'
    const rail = '.desktop-rail .rail-bottom > .desktop-update'
    const toggle = '.desktop-menu-bar [data-testid=sidebar-toggle]'
    try {
      const version = '1.2.3-rc.4'
      assert.equal(await page.$(button), null, 'regular web has no desktop update button')
      await page.evaluate((platform, latestVersion) => {
        let current = { phase: 'idle' }
        const listeners = new Set()
        window.publishUpdate = (phase, percent) => {
          current = { phase, latestVersion, percent }
          for (const listener of listeners) listener(current)
        }
        window.updateListenerCount = () => listeners.size
        window.updateActions = []
        window.desktopSettings = {
          open: async section => window.updateActions.push(section),
          close: async () => window.notifySettings(null),
          onVisibilityChange(callback) {
            window.notifySettings = callback
            return () => { delete window.notifySettings }
          },
        }
        window.desktopChrome = {
          platform,
          openMenu: platform === 'win32' ? async () => {} : undefined,
          onUpdate(callback) {
            listeners.add(callback)
            callback(current)
            return () => listeners.delete(callback)
          },
          requestUpdate: (...args) => {
            window.updateActions.push(args)
            return new Promise(resolve => { window.finishConfirmation = resolve })
          },
        }
      }, platform, version)
      await page.click('.desktop-rail .theme-btn')
      await page.waitForFunction(() => window.updateListenerCount() === 1)
      assert.equal(await page.$(button), null, 'no update yet')
      await page.evaluate(() => window.publishUpdate('available'))
      const original = await page.waitForSelector(rail, { visible: true })
      const position = () => page.$eval(button, (b, original) => {
        const rect = b.getBoundingClientRect()
        const theme = b.nextElementSibling
        if (b !== original || !theme?.matches('.theme-btn') ||
            rect.bottom > theme.getBoundingClientRect().top || rect.right > b.closest('.desktop-rail').getBoundingClientRect().right ||
            !b.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2))) return null
        return [rect.left, rect.top, rect.width, rect.height]
      }, original)
      const pinned = await position()
      assert.ok(pinned, 'the update icon is clickable immediately above the theme toggle')
      const actionIcon = () => page.$eval(button, (b, version) => {
        const icon = b.querySelector('svg')
        return icon && !b.textContent && b.title.includes(version) && b.title === b.getAttribute('aria-label') &&
          getComputedStyle(b, '::after').content === 'none' && icon.innerHTML
      }, version)
      const theme = '.desktop-rail .theme-btn'
      const surface = selector => page.$eval(selector, async el => {
        await Promise.allSettled(el.getAnimations().map(animation => animation.finished))
        const { backgroundColor, color, width, height } = getComputedStyle(el)
        return { backgroundColor, color, width, height }
      })
      await page.mouse.move(0, 0)
      const resting = await surface(button)
      assert.equal(resting.backgroundColor, 'rgba(0, 0, 0, 0)')
      assert.deepEqual(resting, await surface(theme), 'the update button uses the normal rail style')
      await page.hover(theme)
      const hover = await surface(theme)
      await page.hover(button)
      assert.deepEqual(await surface(button), hover, 'same hover treatment as the theme button')
      const download = await actionIcon()
      assert.ok(download)
      assert.ok(await page.$eval(button, b => {
        const path = b.querySelector('svg path')
        return path && getComputedStyle(path).fill === getComputedStyle(b).color &&
          getComputedStyle(path).stroke === 'none' && getComputedStyle(path).fillRule === 'evenodd'
      }), 'a filled monochrome circle with a cut-out download arrow')
      assert.ok(await page.$eval(button, b => b.title.startsWith('下载更新')))
      assert.equal(await page.$eval(button, b => b.hasAttribute('aria-haspopup')), false)
      assert.equal((await page.$$(button)).length, 1)
      assert.deepEqual(await page.evaluate(() => window.updateActions), [])
      await page.click(button)
      await page.waitForSelector(button + ':disabled')
      await page.click(button)
      assert.deepEqual(await page.evaluate(() => window.updateActions), [['available', version]], 'one download request at a time')
      await page.evaluate(() => window.finishConfirmation())
      await page.waitForSelector(button + ':enabled')
      async function show(phase, label, percent) {
        await page.evaluate((phase, percent) => window.publishUpdate(phase, percent), phase, percent)
        await page.waitForFunction((selector, label) => document.querySelector(selector)?.getAttribute('aria-label').startsWith(label), {}, button, label)
        assert.equal(await page.$$eval(button, nodes => nodes.length), 1)
        assert.equal(await page.evaluate(() => window.updateListenerCount()), 1)
      }
      await show('downloading', '下载中')
      await page.evaluate(() => window.notifySettings('about'))
      await page.waitForSelector('.shell[data-settings-visible] ' + rail, { visible: true })
      assert.deepEqual(await position(), pinned, 'the native settings view leaves the original button in place')
      await show('downloading', '下载中 · 43%', 43)
      assert.equal(await page.$eval(rail, b => b.textContent), '43%')
      await page.click('.desktop-rail .rail-chat')
      await page.waitForSelector('.shell:not([data-settings-visible]) ' + rail, { visible: true })
      assert.deepEqual(await position(), pinned)
      await page.click(toggle)
      await page.waitForSelector('.sidebar-collapsed ' + rail, { visible: true })
      assert.deepEqual(await position(), pinned)
      assert.equal(await page.$eval(rail, b => b.textContent), '43%')
      await page.click(button)
      await page.click('.desktop-rail .theme-btn')
      await show('downloading', '下载中 · 100%', 100)
      assert.ok(await page.$eval(rail, b => b.textContent === '100%' && b.scrollWidth <= b.clientWidth))
      await show('ready', '重启并更新')
      assert.equal(await page.$eval(button, b => b.getAttribute('aria-haspopup')), 'dialog')
      const restart = await actionIcon()
      assert.ok(restart && restart !== download, 'a distinct restart icon replaces the download icon')
      await page.mouse.move(0, 0)
      assert.deepEqual(await surface(button), await surface(theme), 'no tinted surface on the ready action')
      await page.click(toggle)
      await page.waitForSelector('.shell:not(.sidebar-collapsed) ' + rail, { visible: true })
      assert.deepEqual(await position(), pinned)
      await page.setViewport({ width: 560, height: 640 })
      await page.waitForSelector('.desktop-rail .theme-btn', { hidden: true })
      assert.ok(await page.$eval(rail, b => {
        const rect = b.getBoundingClientRect()
        return b.getAttribute('aria-label').includes('重启并更新') && rect.left >= 0 &&
          rect.right <= 56 && rect.height >= 40 && rect.bottom <= b.nextElementSibling.getBoundingClientRect().top
      }))
      await page.focus(button)
      await page.keyboard.press('Enter')
      await page.waitForSelector(button + ':disabled')
      await page.evaluate(() => window.finishConfirmation())
      await page.waitForSelector(button + ':enabled')
      await show('error', '更新失败')
      await page.click(button)
      await show('manual', '查看更新')
      await page.click(button)
      await show('installing', '正在更新')
      assert.ok(await page.$eval(button, b => b.disabled))
      await page.evaluate(() => window.publishUpdate('idle'))
      await page.waitForSelector(button, { hidden: true })
      assert.deepEqual(await page.evaluate(() => window.updateActions), [['available', version], 'about', ['ready', version], 'about', 'about'])
    } finally { await ctx.close() }
  })
  await check('Desktop / quota and local service popovers follow their own rail buttons', async () => {
    const { ctx, page } = await prepare(browser, false)
    const server = '[data-testid=server-menu]'
    const popover = '[data-testid=server-popover]'
    const quota = '[data-testid=host-quota-button]'
    const quotaPanel = '[data-testid=host-quota-popover]'
    const aligned = (button, panel) => page.waitForFunction((button, panel) => {
      const anchor = document.querySelector(button).getBoundingClientRect()
      const box = document.querySelector(panel)?.getBoundingClientRect()
      const rail = document.querySelector('.desktop-rail').getBoundingClientRect()
      return box && Math.abs(box.left - rail.right - 8) <= 1 && Math.abs(box.bottom - anchor.bottom) <= 1
    }, {}, button, panel)
    try {
      await page.click(server)
      await aligned(server, popover)
      assert.match(await page.$eval(popover, el => el.innerText), /服务器在线/)
      assert.equal(await page.$('[data-testid=local-service-settings]'), null)
      await page.click(quota)
      await aligned(quota, quotaPanel)
      assert.equal(await page.$(popover), null)
      await page.keyboard.press('Escape')
      await page.evaluate(() => {
        window.localInfo = { status: 'stopped' }
        window.visits = []
        window.desktopSettings = {
          open: async section => { window.visits.push(section); window.notifySection(section) },
          close: async () => window.notifySection(null),
          onVisibilityChange(callback) { window.notifySection = callback },
          localServerState: async () => window.localInfo.status,
          localServiceInfo: async () => window.localInfo,
        }
      })
      await page.click('.desktop-rail .theme-btn')
      await page.waitForFunction(() => typeof window.notifySection === 'function')
      await page.waitForSelector(server, { hidden: true })
      assert.deepEqual(await page.evaluate(() => window.visits), [])
      assert.equal(await page.$(popover), null)
      assert.ok(await page.$(quota + ':enabled'), 'hiding a stopped service keeps the independent quota control')
      await page.evaluate(() => {
        window.localInfo = { status: 'starting' }
        window.dispatchEvent(new Event('focus'))
      })
      await page.waitForSelector(server + ' [data-state=connecting]')
      await page.click(server)
      await aligned(server, popover)
      assert.match(await page.$eval(popover, el => el.innerText), /正在启动/)
      assert.doesNotMatch(await page.$eval(popover, el => el.innerText), /服务器在线|https?:/)
      const refresh = popover + ' [aria-label="刷新自建服务状态"]'
      await page.evaluate(() => {
        window.localInfo = { status: 'online', webOnline: true, hostOnline: false, urls: ['http://127.0.0.1:8080'] }
      })
      await page.click(refresh)
      await page.waitForFunction(selector => document.querySelector(selector).innerText.includes('127.0.0.1:8080'), {}, popover)
      await aligned(server, popover)
      assert.match(await page.$eval(popover, el => el.innerText), /可访问[\s\S]*离线/)
      await page.evaluate(() => { window.localInfo = { status: 'error' } })
      await page.click(refresh)
      await page.waitForFunction(selector => document.querySelector(selector).innerText.includes('异常'), {}, popover)
      assert.doesNotMatch(await page.$eval(popover, el => el.innerText), /127.0.0.1/)
      await page.click('[data-testid=local-service-settings]')
      await page.waitForSelector('.shell[data-settings-visible]')
      assert.deepEqual(await page.evaluate(() => window.visits), ['network'])
      await page.setViewport({ width: 560, height: 640 })
      await page.click(server)
      await aligned(server, popover)
      assert.equal(await page.$('.shell[data-settings-visible]'), null)
      assert.deepEqual(await page.evaluate(() => window.visits), ['network'], 'a narrow desktop also opens a popover')
      await page.keyboard.press('Escape')
      await page.waitForSelector(popover, { hidden: true })
      assert.ok(await page.$eval(server, el => el === document.activeElement))
      await page.click(server)
      await page.waitForSelector(refresh, { visible: true })
      await page.evaluate(() => {
        window.localInfo = { status: 'online', privateWorkspace: true }
        window.desktopSettings.localServerState = undefined
      })
      await page.click(refresh)
      await page.waitForSelector(server, { hidden: true })
      await page.waitForSelector(popover, { hidden: true })
      await page.waitForFunction(() => document.activeElement === document.querySelector('.desktop-rail [data-testid=account-menu]'))
      await page.evaluate(() => {
        window.localInfo = { status: 'online' }
        window.dispatchEvent(new Event('focus'))
      })
      await page.waitForSelector(server + '[aria-expanded=false]')
      assert.equal(await page.$(popover), null, 'an old popover must not reopen after service startup')
      await page.evaluate(() => {
        window.localInfo = { status: 'stopped' }
        window.dispatchEvent(new Event('focus'))
      })
      await page.waitForSelector(server, { hidden: true })
    } finally { await ctx.close() }
  })
  await check('Desktop / rail buttons share hover bounds and show filled icons for open controls', async () => {
    const { ctx, page } = await prepare(browser, false)
    try {
      const chat = '.desktop-rail .rail-chat'
      const host = '.desktop-rail [data-testid="host-menu"]'
      const checkExpanded = (selector, open) => page.waitForFunction((selector, open) => {
        const button = document.querySelector(selector)
        return button?.getAttribute('aria-expanded') === String(open) &&
          (getComputedStyle(button.querySelector('svg')).fill !== 'none') === open
      }, {}, selector, open)
      await checkExpanded(chat, true)
      await page.click(chat)
      await checkExpanded(chat, false)
      let hoverColor
      for (const selector of [chat, '.desktop-rail .theme-btn', host, '.desktop-rail [data-testid="server-menu"]', '.desktop-rail [data-testid="account-menu"]']) {
        await page.hover(selector)
        const metrics = await page.$eval(selector, async el => {
          // Even a reduced-motion transition has a first frame at the old color.
          await Promise.all(el.getAnimations().map(animation => animation.finished))
          const style = getComputedStyle(el)
          const glyph = el.querySelector('svg, span').getBoundingClientRect()
          return { hit: [el.offsetWidth, el.offsetHeight], glyph: [glyph.width, glyph.height], hovered: el.matches(':hover'),
            color: style.backgroundColor, clip: style.backgroundClip, inset: style.borderTopWidth, radius: style.borderRadius }
        })
        hoverColor ??= metrics.color
        assert.notEqual(hoverColor, 'rgba(0, 0, 0, 0)')
        assert.deepEqual(metrics, { hit: [44, 44], glyph: [22, 22], hovered: true, color: hoverColor, clip: 'padding-box', inset: '3px', radius: '13px' }, selector)
      }
      await page.click(host)
      await checkExpanded(host, true)
      await page.keyboard.press('Escape')
      await checkExpanded(host, false)
      await page.click(chat)
      await checkExpanded(chat, true)
    } finally { await ctx.close() }
  })
  const desktop = await prepare(browser, false)
  const { page, root } = desktop
  await check('Web / current server, saved endpoints and host directories stay separate', async () => {
    const { ctx, page } = await prepare(browser, false)
    try {
      const current = new URL(url).origin
      const target = new URL(current)
      target.hostname = 'localhost'
      const picker = '[data-testid="host-picker"]'
      const endpoints = picker + ' .endpoint-picker'
      await page.click('[data-testid="host-menu"]')
      await page.waitForSelector(picker + ' .host-list[aria-busy="false"] [data-host-id="host-office"]', { visible: true })
      assert.equal(await page.$eval(endpoints + ' strong', el => el.textContent), current)
      await page.click(endpoints + ' .link-btn')
      const input = endpoints + ' input'
      await page.waitForSelector(input, { visible: true })
      await page.type(input, target.origin + '/?token=discard')
      await page.keyboard.press('Enter')
      await page.waitForSelector(endpoints + ' [role="alert"]')
      assert.equal(await page.$(endpoints + ' li'), null)
      await page.$eval(input, el => el.select())
      await page.type(input, target.origin)
      await page.keyboard.press('Enter')
      await page.waitForSelector(endpoints + ' li a')
      await page.keyboard.press('Escape')
      await page.waitForSelector(picker, { hidden: true })
      await page.click('[data-testid="host-menu"]')
      await page.waitForSelector(picker + ' .host-list[aria-busy="false"] [data-host-id="host-office"]', { visible: true })
      await page.click(endpoints + ' .link-btn')
      const opened = browser.waitForTarget(t => t.url() === target.href)
      await page.click(endpoints + ' li a')
      const targetPage = await (await opened).page()
      try {
        await targetPage.waitForSelector('[data-testid="login-email"]')
        assert.equal(await targetPage.evaluate(() => window.opener), null)
        assert.equal(await targetPage.evaluate(() => document.referrer), '')
        assert.ok(await page.$(picker + ' [data-host-id="host-studio"]'))
      } finally { await targetPage.close() }
      await page.click(endpoints + ' li button')
      assert.equal(await page.$(endpoints + ' li'), null)
      await page.keyboard.press('Escape')
    } finally { await ctx.close() }
  })
  await check('Desktop / every visible frame of the host picker stays anchored as its contents resize', () =>
    verifyRailPopover(page, '[data-testid="host-picker"]'))
  await check('Desktop / Host capabilities and maintenance target only the connected device', () =>
    checkHostCapabilities(page, true))
  await check('Desktop / signed-out server form opens at the rail from the first visible frame', async () => {
    const ctx = await browser.createBrowserContext()
    try {
      const home = await ctx.newPage()
      await home.setViewport({ width: 1200, height: 780 })
      await home.evaluateOnNewDocument(() => {
        window.desktopClient = { status: async () => ({ phase: 'stopped', defaultAddress: 'http://localhost' }) }
        window.desktopSettings = { open: async section => { window.openedSection = section } }
        window.desktopLoginServers = { list: async () => ['http://localhost', 'https://workspace.example.test'] }
      })
      for (const theme of ['light', 'dark']) {
        await home.goto(new URL(`/__dsh_console__/index.html?mock=1&theme=${theme}`, url).href)
        await home.waitForSelector('[data-testid=start-add-computer]')
        assert.equal(await home.evaluate(() => document.documentElement.dataset.theme), theme)
        await assertWorkspaceAction(home, '[data-testid=create-address]')
        await home.click('[data-testid=start-open-computers]')
        await home.waitForSelector('dialog:modal #login-server')
        await assertWorkspaceAction(home, 'dialog:modal [data-testid=login-submit]')
        await home.click('dialog:modal [aria-label="关闭登录"]')
        await home.waitForSelector('dialog[open]', { hidden: true })
      }
      assert.equal(await home.$eval('.computer-start button', el => el.textContent), '设置第一台电脑')
      await home.click('[data-testid=create-address]')
      assert.equal(await home.evaluate(() => window.openedSection), 'setup')
      await home.evaluate(() => { window.desktopClient.status = async () => ({ phase: 'ready', defaultAddress: 'http://localhost' }) })
      await home.click('[data-testid=start-open-computers]')
      await home.waitForSelector('dialog:modal #login-server')
      assert.equal(await home.$eval('#login-title', el => el.textContent), '使用其他电脑')
      assert.equal(await home.$eval('#login-server', el => el.value), '')
      await home.evaluate(() => { window.desktopClient.status = async () => ({ phase: 'stopped', defaultAddress: 'http://localhost' }) })
      await home.click('dialog:modal [aria-label="关闭登录"]')
      await home.waitForSelector('dialog[open]', { hidden: true })
      await home.click('[data-testid=start-add-computer]')
      await home.waitForSelector('dialog[open] #login-server')
      assert.equal(await home.$eval('#login-server', el => el.value), '')
      assert.equal(await home.$eval('#login-title', el => el.textContent), '添加这台电脑')
      const savedAddresses = 'dialog:modal [role=listbox]'
      await home.waitForSelector(savedAddresses, { visible: true })
      await home.keyboard.press('Escape')
      await home.waitForSelector(savedAddresses, { hidden: true })
      assert.ok(await home.$('dialog:modal #login-server'))
      await home.keyboard.press('Escape')
      await home.waitForSelector('dialog[open]', { hidden: true })
      const panel = '.server-connect-dropdown'
      await verifyRailPopover(home, panel, async () => {
        assert.ok(await home.$eval(panel + ' .login-title-row img', async img => {
          await img.decode()
          return img.naturalWidth > 0 && img.currentSrc === location.origin + '/__dsh_console__/favicon.svg'
        }), 'use the branded icon from the embedded console even when the remote root has its own favicon')
        await home.click('#login-server')
        const suggestions = panel + ' [role="listbox"]'
        await home.waitForSelector(suggestions, { visible: true })
        await home.keyboard.press('Escape')
        await home.waitForSelector(suggestions, { hidden: true })
        await home.waitForSelector(panel, { visible: true })
      })
    } finally { await ctx.close() }
  })
  await check('Desktop / compact source indent and aligned session titles', () => checkIndentation(page, root))
  await check('Desktop / keyboard and pointer reveal session details and can pin, archive and restore', async () => {
    // Exercise the full demo catalog and its mutations in a fresh browser profile.
    const { ctx, page, root } = await prepare(browser, false, null)
    try {
      const id = 'codex:review-1'
      const item = row(root, 'Codex', id)
      const wrapper = root + ' .wide-session:has([data-session-id="' + id + '"])'
      const pin = wrapper + ' [data-testid="session-pin"]'
      const archive = wrapper + ' [data-testid="session-archive"]'
      const preview = '[data-testid="session-preview"][role="tooltip"]'
      const pinned = root + ' section[aria-label="置顶"] [data-session-id="' + id + '"]'
      const title = await page.$eval(item + ' .session-row-title', el => el.textContent)

      await page.mouse.move(1000, 700)
      assert.equal(await page.$eval(pin, el => el.offsetWidth), 0)
      await page.hover(item)
      await page.waitForSelector(preview, { visible: true })
      const info = await page.$eval(preview, el => ({ text: el.innerText, rect: el.getBoundingClientRect().toJSON() }))
      assert.ok(info.text.includes(title))
      assert.match(info.text, /项目[\s\S]*sample-web/)
      const layout = await page.$eval(wrapper, el => {
        const bounds = selector => el.querySelector(selector).getBoundingClientRect()
        return {
          right: el.getBoundingClientRect().right,
          clear: bounds('.session-row-title').right <= bounds('[data-testid="session-pin"]').left
            && bounds('[data-testid="session-pin"]').right <= bounds('[data-testid="session-archive"]').left,
        }
      })
      assert.ok(layout.clear && layout.right <= info.rect.left && info.rect.right <= 1440 && info.rect.bottom <= 900)
      await page.mouse.move(1000, 700)
      await page.waitForSelector(preview, { hidden: true })

      await page.keyboard.press('Tab')
      await page.focus(item)
      await page.waitForSelector(preview, { visible: true })
      await page.keyboard.press('Tab')
      assert.equal(await page.$eval(pin, el => el === document.activeElement), true)
      await page.keyboard.press('Enter')
      await page.waitForSelector(pinned, { visible: true })
      assert.equal(await page.$(item), null)
      await page.reload()
      await page.waitForSelector(pinned, { visible: true })
      await page.hover(pinned)
      await (await page.waitForSelector(pin + ':not(:disabled)', { visible: true })).click()
      await page.waitForSelector(item, { visible: true })
      await page.hover(item)
      await (await page.waitForSelector(archive + ':not(:disabled)', { visible: true })).click()
      await page.waitForSelector(item, { hidden: true })
      await (await page.waitForSelector('[data-testid="show-archived-sessions"]:not(:disabled)', { visible: true })).click()
      const dialog = 'dialog[aria-label="已归档会话"]'
      await page.waitForSelector(dialog, { visible: true })
      await page.select(dialog + ' select', 'codex')
      await page.waitForFunction((selector, title) => document.querySelector(selector)?.innerText.includes(title), {}, dialog, title)
      await (await page.waitForSelector(dialog + ' li button:not(:disabled)', { visible: true })).click()
      await page.waitForSelector(item)
    } finally { await ctx.close() }
  })
  await check('Desktop / projects expand beyond five recent sessions and search finds older chats', async () => {
    const { ctx, page, root } = await prepare(browser, false, null)
    try {
      const project = section(root, 'DSH') + ' .session-group:has([data-workspace-id="ws-web"])'
      const recent = project + ' [data-testid="session-item"]'
      const older = row(root, 'DSH', 's-19')
      assert.equal((await page.$$(recent)).length, 5)
      assert.equal(await page.$(older), null)
      await page.click(project + ' .session-show-more')
      await page.waitForSelector(older, { visible: true })
      await page.click(project + ' .session-show-more')
      await page.waitForSelector(older, { hidden: true })
      await page.type(root + ' [data-testid="session-search"]', '骨架屏')
      await page.waitForSelector(older, { visible: true })
      assert.equal((await page.$$(recent)).length, 1)
    } finally { await ctx.close() }
  })
  await check('Desktop / each source shows its own path and rows for the same workspace ID', async () => {
    for (const [agent, backend] of [['DSH', 'harness'], ['Codex', 'codex']]) {
      for (const id of ['ws-web', 'other']) {
        const selector = group(root, agent, id)
        assert.equal(await page.$eval(selector, el => el.title), '/' + backend + '/' + id)
        const ids = await page.$eval(selector, el => Array.from(el.closest('.session-group').querySelectorAll('[data-session-id]'), item => item.dataset.sessionId))
        assert.equal(ids.length, 1)
        assert.equal(ids[0].startsWith('codex:'), agent === 'Codex')
      }
    }
  })
  await check('Desktop / toggling a source or a same-named project leaves its sibling independent', async () => {
    const project = group(root, 'DSH', 'ws-web')
    const visibleFolder = () => page.$eval(project, el => [...el.querySelectorAll('svg:not(.chev) path')]
      .filter(path => path.getBoundingClientRect().width && getComputedStyle(path).visibility === 'visible')
      .map(path => path.getAttribute('d')).join(' '))
    const openIcon = await visibleFolder()
    assert.ok(openIcon)
    await page.click(project)
    assert.notEqual(await visibleFolder(), openIcon, 'Collapsing the project should close its folder icon')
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
    const details = hostDetailsButton('host-studio')
    await page.waitForSelector(details, { visible: true })
    await page.focus(details)
    await page.keyboard.press('Enter')
    await page.waitForSelector(hostSettings, { visible: true })
    assert.equal(await page.$(hostDetails + ' [data-testid="account-quota"]'), null)
    await page.click(hostSettings)
    await page.waitForSelector(hostDetails + ' [data-testid="account-quota"]', { visible: true })
    assert.equal(await page.$eval('[data-source="harness"]', el => el.checked && el.disabled), true)
    await page.click('.host-preferences [type="submit"]')
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem(JSON.stringify(['remote.hostPreferences.v1', location.origin, 'reader@example.test']))))
    assert.deepEqual(saved['host-studio'], { alias: 'Studio alias', sources: ['harness', 'codex', 'pi'] })
    assert.deepEqual(saved['host-office'], { alias: 'Office alias', sources: ['harness', 'codex'] })
    await page.waitForSelector(hostSettings, { visible: true })
    assert.ok(await page.$eval(hostSettings, el => el === document.activeElement))
    await page.click(hostSettings)
    await page.type('.host-preferences input:not([type=checkbox])', ' discarded')
    await page.click('.host-preferences button[type=button]')
    await page.waitForSelector(hostSettings, { visible: true })
    assert.equal(await page.$(hostDetails + ' [data-testid="account-quota"]'), null)
    await page.click(hostDetailsBack)
    await page.waitForSelector(details, { visible: true })
    assert.ok(await page.$eval(details, el => el === document.activeElement))
    assert.ok(await page.$eval('[data-testid="host-item"][data-host-id="host-studio"]', el => !el.innerText.includes('discarded')))
    await page.keyboard.press('Escape')
    await page.waitForSelector('[data-testid="host-picker"]', { hidden: true })
  })
  await check('Desktop / selecting a long title keeps the same sidebar width and row height', async () => {
    const selector = row(root, 'Codex', 'codex:review-1')
    const measure = () => page.$eval(selector, button => {
      const title = button.querySelector('.session-row-title')
      const box = button.closest('.wide-session').getBoundingClientRect()
      return {
        size: [button.closest('[data-testid="sidebar"]').clientWidth, box.width, box.height],
        truncated: title.scrollWidth > title.clientWidth && getComputedStyle(title).whiteSpace === 'nowrap',
        titleFits: title.getBoundingClientRect().right <= box.right + 1,
      }
    })
    const before = await measure()
    assert.ok(before.truncated && before.titleFits)
    await page.click(selector)
    await page.waitForSelector(selector + '[aria-current="true"]')
    assert.deepEqual(await measure(), before)
  })
  await check('Desktop / footer metrics open even with counts only and sit on one bottom row', () => checkUsageFooter(page, false))
  await check('Desktop / the rail shows cached and live Codex allowance before opening a session or the quota panel', async () => {
    const longName = '设计工作室-Engineering-Workstation-MacBook-Pro.local'
    const { ctx, page, root } = await prepare(browser, false, 'ready', false, name => {
      const key = JSON.stringify(['remote.hostPreferences.v1', location.origin, 'reader@example.test'])
      const prefs = JSON.parse(localStorage.getItem(key))
      prefs['host-studio'].alias = name
      localStorage.setItem(key, JSON.stringify(prefs))
      const client = window.__dshClient
      const connect = client.connect.bind(client)
      let hostId
      const quotaCache = new Map()
      client.connect = async host => { quotaCache.clear(); hostId = host.deviceId; await connect(host) }
      client.cachedAccountQuota = backend => quotaCache.get(backend)
      window.railQuotaReads = []
      window.studioWeeklyRemaining = 70
      window.invalidateCodexQuota = () => {
        quotaCache.delete('codex')
        client.emit({ type: 'quota-invalidated', backend: 'codex' })
      }
      client.backendAccountQuota = async (backend, options) => {
        if (!options?.force && quotaCache.has(backend)) return quotaCache.get(backend)
        window.railQuotaReads.push([hostId, backend, options?.force === true])
        let value
        if (backend === 'harness') {
          if (!options?.force) await new Promise(resolve => { window.finishWalletQuota = resolve })
          const balances = [{ label: '可用余额', value: '8.75', unit: 'CNY' },
            ...Array.from({length: 20}, (_, i) => ({ label: '钱包 ' + (i + 1), value: String(i + 1), unit: 'CNY' }))]
          value = { status: 'available', windows: [], balances }
        } else if (hostId === 'host-studio') {
          value = { status: 'available', plan: 'Studio plan', balances: [], windows: [
            { label: '主要额度', remainingPercent: 42, windowMinutes: 300 },
            { label: '次要额度', remainingPercent: window.studioWeeklyRemaining, windowMinutes: 10080 },
          ] }
        } else {
          await new Promise(resolve => { window.finishOfficeQuota = resolve })
          value = { status: 'available', plan: 'Office plan', balances: [],
            windows: [{ label: '主要额度', remainingPercent: 36, windowMinutes: 300 }] }
        }
        quotaCache.set(backend, value)
        client.emit({ type: 'quota-updated', backend, value })
        return value
      }
    }, longName)
    const button = '[data-testid="host-quota-button"]'
    const ring = button + ' [role="progressbar"]'
    const waitForRemaining = value => page.waitForSelector(ring + '[aria-valuenow="' + value + '"]', { visible: true })
    const panel = '[data-testid="host-quota-popover"]'
    // The viewport, rail and popover can each settle on a different frame.
    const waitForAligned = height => page.waitForFunction((panel, button, height) => {
      const box = document.querySelector(panel).getBoundingClientRect()
      const anchor = document.querySelector(button).getBoundingClientRect()
      const rail = document.querySelector('.desktop-rail').getBoundingClientRect()
      return innerHeight === height && Math.abs(rail.bottom - height) <= 1 &&
        box.top >= 8 && box.left >= 0 && box.bottom <= height && box.right <= innerWidth &&
        Math.abs(box.bottom - anchor.bottom) <= 1
    }, {}, panel, button, height)
    const layout = () => page.$eval(panel, async el => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      const rect = node => {
        const {x, y, width, height} = node.getBoundingClientRect()
        return [x, y, width, height].map(Math.round)
      }
      return { panel: rect(el), heading: rect(el.querySelector('h3')),
        tabs: Array.from(el.querySelectorAll('.host-source-picker button'), rect) }
    })
    const hostMenu = '[data-testid="host-menu"][data-placement="rail"]'
    const waitForQuota = text => page.waitForFunction((selector, text) =>
      document.querySelector(selector)?.innerText.includes(text), {}, panel, text)
    try {
      await page.setViewport({ width: 1024, height: 360 })
      await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }])
      await page.waitForSelector(button, { visible: true })
      const railOrder = await page.$$eval('.rail-bottom button', buttons => buttons
        .filter(button => button.getBoundingClientRect().height > 0)
        .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)
        .map(button => button.dataset.testid))
      const themeIndex = railOrder.indexOf('theme-toggle')
      assert.deepEqual(railOrder.slice(themeIndex, themeIndex + 3), ['theme-toggle', 'host-quota-button', 'host-menu'])
      assert.equal(await page.$(root + ' [aria-current="true"]'), null)
      assert.equal(await page.$(panel), null)
      await waitForRemaining(70)
      assert.equal(await page.$eval(ring + ' text', el => el.textContent), '70%')
      assert.match(await page.$eval(button, el => el.title), /每周额度剩余 70%/)
      assert.deepEqual(await page.evaluate(() => window.railQuotaReads), [['host-studio', 'codex', false]])

      await page.click(button)
      await waitForQuota('Studio plan')
      assert.match(await page.$eval(panel, el => el.innerText), /剩余 70%/)
      await waitForAligned(360)
      const checkBounds = async () => {
        const bounds = await page.$eval(panel, el => {
          const heading = el.querySelector('h3')
          const refresh = el.querySelector('.quota-refresh')
          const button = refresh.getBoundingClientRect()
          const inner = el.querySelector('.host-quota-details').getBoundingClientRect()
          const controls = [heading, refresh, el.querySelector('.host-source-picker'), el.querySelector('.stats-detail-rows')]
          return {
            title: heading.title,
            overflow: el.scrollWidth - el.clientWidth,
            inside: controls.every(node => {
              const rect = node.getBoundingClientRect()
              return rect.width > 0 && rect.left >= inner.left && rect.right <= inner.right + 1
            }),
            clickable: refresh.contains(document.elementFromPoint(button.x + button.width / 2, button.y + button.height / 2)),
          }
        })
        assert.deepEqual(bounds, { title: longName + ' · 账户额度', overflow: 0, inside: true, clickable: true })
      }
      await checkBounds()
      await page.evaluate(() => { window.studioWeeklyRemaining = 0 })
      await page.click(panel + ' [aria-label="刷新账户额度"]')
      await waitForRemaining(0)
      await waitForQuota('剩余 0%')
      const codexLayout = await layout()
      await page.focus(panel + ' [data-testid="choose-harness"]')
      await page.keyboard.press('Enter')
      await page.waitForFunction(() => typeof window.finishWalletQuota === 'function')
      await waitForQuota('正在读取额度')
      assert.deepEqual(await layout(), codexLayout, 'switching to the pending wallet must keep the surface, heading and tabs fixed')
      await page.evaluate(() => window.finishWalletQuota())
      await waitForQuota('8.75 CNY')
      await checkBounds()
      assert.doesNotMatch(await page.$eval(panel, el => el.innerText), /此钱包未提供周期套餐余量/)
      assert.deepEqual(await layout(), codexLayout, 'long wallet details must keep the same surface and controls')
      assert.ok(await page.$eval(panel + ' [data-testid="choose-harness"]', el => el === document.activeElement))
      const details = panel + ' .stats-detail-rows'
      await page.hover(details)
      await page.mouse.wheel({deltaY: 1200})
      await page.waitForFunction(sel => {
        const pane = document.querySelector(sel)
        const last = pane.querySelector('.stats-detail-row:last-of-type span:last-child')
        return last && last.textContent === '20 CNY' && last.getBoundingClientRect().bottom <= pane.getBoundingClientRect().bottom + 1
          && last.getBoundingClientRect().bottom <= innerHeight
      }, {}, details)
      assert.deepEqual(await layout(), codexLayout, 'scrolling balances must leave the header and source picker in place')
      await page.click(panel + ' [data-testid="choose-codex"]')
      await waitForQuota('Studio plan')
      assert.deepEqual(await layout(), codexLayout)
      assert.ok(await page.$eval(panel + ' [data-testid="choose-codex"]', el => el === document.activeElement))
      await page.setViewport({ width: 1024, height: 240 })
      await waitForAligned(240)
      await checkBounds()
      const shortLayout = await layout()
      assert.ok(shortLayout.panel[3] < codexLayout.panel[3], 'short panel shrinks to stay anchored')
      await page.click(panel + ' [data-testid="choose-harness"]')
      await waitForQuota('8.75 CNY')
      assert.deepEqual(await layout(), shortLayout)
      assert.ok(await page.$eval(panel, el => {
        const last = el.querySelector('.stats-detail-row:last-of-type span:last-child')
        el.scrollTop = el.scrollHeight
        const box = last.getBoundingClientRect()
        const bounds = el.getBoundingClientRect()
        el.scrollTop = 0
        return last.textContent === '20 CNY' && box.top >= bounds.top && box.bottom <= bounds.bottom + 1
      }), 'the last wallet balance is reachable even when the entire panel must scroll')
      await page.setViewport({ width: 1024, height: 360 })
      await waitForAligned(360)
      assert.deepEqual(await layout(), codexLayout)
      await page.click(panel + ' [aria-label="刷新账户额度"]')
      await page.waitForFunction(() => window.railQuotaReads.at(-1)?.[2] === true)
      assert.deepEqual(await page.evaluate(() => window.railQuotaReads), [
        ['host-studio', 'codex', false], ['host-studio', 'codex', true],
        ['host-studio', 'harness', false], ['host-studio', 'harness', true],
      ])
      await waitForRemaining(0)
      await page.keyboard.press('Escape')
      await page.waitForSelector(panel, { hidden: true })
      assert.ok(await page.$eval(button, el => el === document.activeElement))
      await page.evaluate(() => {
        window.studioWeeklyRemaining = 100
        for (let i = 0; i < 3; i++) window.invalidateCodexQuota()
      })
      await waitForRemaining(100)
      assert.equal(await page.evaluate(() => window.railQuotaReads.length), 5)
      assert.ok(await page.$eval(ring + ' text', el => {
        const box = el.getBBox()
        return el.textContent === '100%' && box.x >= 5 && box.x + box.width <= 31
      }), 'the full allowance label stays clear of the ring stroke')
      await page.click(button)
      await waitForQuota('8.75 CNY')
      assert.deepEqual(await page.evaluate(() => window.railQuotaReads.at(-1)), ['host-studio', 'codex', false])
      await page.click(hostMenu)
      await page.waitForSelector(panel, { hidden: true })
      const office = '[data-testid="host-picker"] [data-testid="host-item"][data-host-id="host-office"]'
      await page.waitForSelector(office, { visible: true })
      await page.click(office)
      await page.waitForSelector('[data-testid="host-picker"]', { hidden: true })
      await page.waitForFunction(() => typeof window.finishOfficeQuota === 'function')
      assert.equal(await page.$(ring + '[aria-valuenow]'), null, 'the previous host allowance is cleared while connecting')
      await page.evaluate(() => window.finishOfficeQuota())
      await waitForRemaining(36)
      await page.click(button)
      await waitForQuota('Office plan')
      assert.doesNotMatch(await page.$eval(panel, el => el.innerText), /Studio plan/)
      assert.deepEqual(await page.evaluate(() => window.railQuotaReads.at(-1)), ['host-office', 'codex', false])
      await page.evaluate(() => window.__dshClient.emit({ type: 'quota-updated', backend: 'codex',
        value: { status: 'available', windows: [], balances: [{ label: '账户点数', value: '5' }] } }))
      await waitForQuota('账户点数')
      assert.equal(await page.$(ring), null, 'credits alone do not define a remaining percentage')
      const beforeDisconnect = await page.evaluate(() => window.railQuotaReads.length)
      await page.evaluate(() => {
        const client = window.__dshClient
        client.connect = () => new Promise(() => {})
        return client.disconnect()
      })
      await page.waitForSelector(button + ':disabled', { visible: true })
      await page.waitForSelector(panel, { hidden: true })
      assert.equal(await page.$(ring + '[aria-valuenow]'), null)
      assert.match(await page.$eval(button, el => el.title), /连接|离线/)
      await page.click(button)
      assert.equal(await page.$(panel), null)
      assert.equal(await page.evaluate(() => window.railQuotaReads.length), beforeDisconnect)
    } finally { await ctx.close() }
  })
  await check('Desktop / an inactive Codex leaves DSH and Desktop sessions visible and opens the supported wallet', async () => {
    const { ctx, page, root } = await prepare(browser, false, 'ready', true, () => {
      const client = window.__dshClient
      const read = client.listBackendCatalog.bind(client)
      client.listBackendCatalog = async backend => {
        const catalog = await read(backend)
        if (backend === 'claude') catalog.sessions.forEach(session => { session.claudeDesktop = true })
        return catalog
      }
      const agents = client.agentBackends.bind(client)
      client.agentBackends = async () => (await agents()).map(agent => agent.backend === 'codex' && window.codexState !== 'ready'
        ? { ...agent, available: false, enabled: window.codexState === 'starting' } : agent)
      window.codexState = 'ready'
      client.hostRuntimeCapabilities = () => ({ hostDeviceId: 'host-studio', dshQuota: 'supported',
        codexQuota: window.codexState === 'off' ? 'unsupported' : 'supported', claudeDesktop: 'supported' })
      client.backendAccountQuota = async backend => backend === 'harness'
        ? { status: 'available', windows: [], balances: [{ label: '余额', value: '8.75', unit: 'CNY' }] }
        : { status: 'unavailable', reason: { off: 'backend-disabled', starting: 'backend-unavailable', ready: 'authentication' }[window.codexState] }
    })
    const dsh = row(root, 'DSH', 's-1')
    const codex = row(root, 'Codex', 'codex:review-1')
    const desktop = row(root, 'Claude', 'claude:sample') + ' [title="Claude Desktop · Code"]'
    const notice = section(root, 'Codex') + ' .source-status-row'
    const panel = '[data-testid=host-quota-popover]'
    const reconnect = state => page.evaluate(value => {
      window.codexState = value
      return window.__dshClient.disconnect()
    }, state)
    try {
      for (const selector of [dsh, codex, desktop]) await page.waitForSelector(selector, { visible: true })
      await reconnect('off')
      await page.waitForSelector(notice, { visible: true })
      assert.match(await page.$eval(notice, el => el.innerText), /未启用/)
      assert.equal(await page.$(codex), null)
      for (const selector of [dsh, desktop]) await page.waitForSelector(selector, { visible: true })
      await page.click('[data-testid=host-quota-button]')
      await page.waitForSelector(panel + ' [data-testid=choose-harness][aria-pressed=true]')
      await page.waitForFunction(sel => document.querySelector(sel)?.innerText.includes('8.75 CNY'), {}, panel)
      await page.click(panel + ' [data-testid=choose-codex]')
      assert.match(await page.$eval(panel, el => el.innerText), /这台电脑未启用 Codex/)
      await page.keyboard.press('Escape')
      await page.type(root + ' [data-testid=session-search]', '桌面端')
      await page.waitForSelector(notice, { hidden: true })
      assert.ok(await page.$(desktop))
      await page.click(root + ' [aria-label="清空搜索"]')
      await page.waitForSelector(notice, { visible: true })
      await reconnect('starting')
      await page.waitForFunction(sel => document.querySelector(sel)?.innerText.includes('暂不可用'), {}, notice)
      for (const selector of [dsh, desktop]) await page.waitForSelector(selector, { visible: true })
      await page.click('[data-testid=host-quota-button]')
      await page.waitForFunction(sel => document.querySelector(sel)?.innerText.includes('Codex 暂不可用'), {}, panel)
      const compactHeight = await page.$eval(panel, el => el.clientHeight)
      assert.ok(compactHeight <= 168, `a status message should not reserve a full plan list (${compactHeight}px)`)
      await page.click(panel + ' [data-testid=choose-harness]')
      await page.waitForFunction(sel => document.querySelector(sel)?.innerText.includes('8.75 CNY'), {}, panel)
      assert.equal(await page.$eval(panel, el => el.clientHeight), compactHeight)
      const tabsTop = () => page.$eval(panel + ' .host-source-picker', el => el.getBoundingClientRect().top)
      const top = await tabsTop()
      await page.evaluate(() => window.__dshClient.emit({ type: 'quota-updated', backend: 'harness', value: {
        status: 'available', walletSource: 'deepseek-api', windows: [], balances: [
          { label: '可用总余额', value: '3.50', unit: 'CNY' }, { label: '充值余额', value: '3.25', unit: 'CNY' },
          { label: '赠送余额', value: '0.25', unit: 'CNY' },
        ],
      } }))
      await page.waitForFunction(sel => document.querySelector(sel)?.innerText.includes('0.25 CNY'), {}, panel)
      assert.ok(await page.$eval(panel, el => {
        const rows = el.querySelector('.stats-detail-rows')
        return rows.children.length === 4 && rows.scrollHeight <= rows.clientHeight && el.scrollHeight <= el.clientHeight &&
          el.getBoundingClientRect().bottom <= innerHeight
      }), 'the wallet source and all three balances should be visible without scrolling')
      assert.equal(await tabsTop(), top, 'showing the wallet should not move the tabs away from the pointer')
      await page.click(panel + ' [data-testid=choose-codex]')
      assert.equal(await tabsTop(), top)
      assert.equal(await page.$eval(panel, el => el.clientHeight), compactHeight)
      assert.doesNotMatch(await page.$eval(panel, el => el.innerText), /CNY/)
      await page.evaluate(() => {
        window.codexState = 'ready'
        window.__dshClient.emit({ type: 'codex/ready' })
      })
      for (const selector of [dsh, codex, desktop]) await page.waitForSelector(selector, { visible: true })
      assert.equal(await page.$(notice), null)
      await page.click(panel + ' .quota-refresh')
      await page.waitForFunction(sel => document.querySelector(sel)?.innerText.includes('Codex 的登录状态'), {}, panel)
      await page.keyboard.press('Escape')
      await reconnect('ready')
      await page.waitForFunction(() => window.__dshClient.getState() === 'connected')
      for (const selector of [dsh, codex, desktop]) await page.waitForSelector(selector, { visible: true })
      assert.equal(await page.$(notice), null)
    } finally { await ctx.close() }
  })
  await check('Desktop / an idle quota ring polls while visible and catches up on return', async () => {
    const { ctx, page } = await prepare(browser, false, 'ready', false, () => {
      const setInterval = window.setInterval.bind(window)
      window.setInterval = (callback, ms, ...args) => setInterval(callback, ms === 60_000 ? 200 : ms, ...args)
      window.remaining = 72
      window.reads = 0
      window.__dshClient.backendAccountQuota = async () => {
        window.reads++
        return { status: 'available', balances: [], windows: [{ label: '每周额度', remainingPercent: window.remaining }] }
      }
    })
    const waitRing = value => page.waitForSelector('[data-testid="host-quota-button"] [aria-valuenow="' + value + '"]')
    try {
      await waitRing(72)
      await page.evaluate(() => { window.remaining = 64 })
      await waitRing(64)
      const away = await ctx.newPage()
      const restore = await backgroundPage(page, away)
      const before = await page.evaluate(() => {
        if (!document.hidden) throw new Error('Fixture tab must be in the background')
        window.remaining = 38
        window.__dshClient.emit({ type: 'quota-invalidated', backend: 'codex' })
        return window.reads
      })
      await new Promise(resolve => setTimeout(resolve, 900))
      assert.equal(await page.evaluate(() => window.reads), before, 'hidden tabs defer timer and event reads')
      await restore()
      await waitRing(38)
    } finally { await ctx.close() }
  })
  await check('Mobile / missing directory rows keep independent connection details and disconnect actions', async () => {
    const { ctx, page } = await prepare(browser, true, null)
    const menu = '[data-testid=host-menu]'
    const picker = '[data-testid=host-picker]'
    const all = '[data-testid=host-scope-all]'
    try {
      await page.tap(menu)
      await page.tap('[data-testid=host-item][data-host-id=host-office]')
      await page.waitForSelector(picker, { hidden: true })
      await page.evaluate(() => { window.__dshClient.listHosts = async () => [] })
      await page.tap(menu)
      await page.waitForSelector('[data-testid=host-list][aria-busy=false]')
      assert.equal(await page.$$eval('[data-testid=host-item]', items => items.length), 2)
      assert.equal(await page.$('[data-testid=host-item][data-online=true]'), null)
      await page.tap(all)
      await page.waitForFunction(() => document.querySelector('[data-testid=host-menu]')?.innerText.includes('全部电脑'))
      await page.evaluate(() => window.__dshClient.disconnect())
      await page.tap(menu)
      await page.waitForSelector('[data-host-id=host-studio][data-reconnect=true]')
      await page.tap(hostDetailsButton('host-studio'))
      await page.waitForSelector('[data-testid=host-error]')
      assert.match(await page.$eval(hostDetails, node => node.innerText), /暂时找不到/)
      await page.tap(hostDetailsBack)
      await page.tap(hostDetailsButton('host-office'))
      await page.waitForSelector('[data-testid=host-overview] [data-state=connected]')
      assert.equal(await page.$('[data-testid=host-error]'), null)
      await page.tap(hostSettings)
      await page.waitForSelector('[data-testid=account-quota]')
      assert.equal(await page.$('[data-testid=host-error]'), null)
      await page.tap(hostDetailsBack)
      await page.tap(hostDetailsBack)
      await page.tap(hostDetailsButton('host-studio'))
      await page.tap('[data-testid=host-details-disconnect]')
      await page.waitForSelector(hostDetailsButton('host-studio'), { hidden: true })
      assert.match(await page.$eval(picker, el => el.innerText), /正在使用/)
      assert.equal(await page.$(all), null)
    } finally { await ctx.close() }
  })
  await check('Mobile / host details query only the connected host and isolate account results after switching', async () => {
    const { ctx, page, root } = await prepare(browser, true)
    const picker = '[data-testid="host-picker"]'
    const menu = '[data-testid="host-menu"]'
    const host = id => picker + ' [data-testid="host-item"][data-host-id="' + id + '"]'
    const result = hostDetails + ' [data-testid="account-quota"]'
    const studio = hostDetailsButton('host-studio')
    const office = hostDetailsButton('host-office')
    const connect = '[data-testid="host-details-connect"]'
    const waitText = (selector, text) => page.waitForFunction((selector, text) =>
      document.querySelector(selector)?.innerText.includes(text), {}, selector, text)
    try {
      await page.setViewport({ width: 320, height: 640, isMobile: true, hasTouch: true })
      await page.evaluate(() => {
        const client = window.__dshClient
        let connected = 'host-studio'
        const connect = client.connect.bind(client)
        client.connect = async host => { await connect(host); connected = host.deviceId }
        window.quotaReads = []
        client.backendAccountQuota = async (source, options) => {
          window.quotaReads.push([connected, source, options?.force === true])
          if (source === 'harness') return new Promise(resolve => {
            window.finishDsh = () => resolve({ status: 'unavailable', reason: 'custom-provider' })
          })
          if (connected === 'host-studio' && window.deferStudioCodex) {
            return new Promise(resolve => { window.finishOldRead = () => resolve({ status: 'available', plan: 'Stale plan', windows: [], balances: [] }) })
          }
          return { status: 'available', plan: connected === 'host-studio' ? 'Studio plan' : 'Office plan', windows: [], balances: [] }
        }
      })
      assert.equal(await page.$(root + ' [data-testid="host-quota"]'), null)
      await page.tap(menu)
      await page.waitForSelector(studio, { visible: true })
      assert.deepEqual(await page.evaluate(() => window.quotaReads), [])
      await page.tap(studio)
      await waitText('[data-testid=host-overview]', '已连接')
      assert.deepEqual(await page.evaluate(() => window.quotaReads), [], 'the summary must not query either account')
      assert.equal(await page.$(result), null)
      assert.equal(await page.$(host('host-office')), null)
      assert.equal(await page.$(picker + ' .endpoint-picker'), null)
      assert.equal(await page.$('.host-preferences'), null)
      await page.tap(hostSettings)
      await waitText(result, 'Studio plan')
      assert.ok(await page.$('.host-preferences'))
      const dshButton = hostDetails + ' [data-testid="choose-harness"]'
      await page.focus(dshButton)
      await page.keyboard.press('Enter')
      await page.waitForSelector(result + ' [aria-busy="true"]')
      assert.doesNotMatch(await page.$eval(result, el => el.innerText), /Studio plan/)
      assert.ok(await page.$eval(dshButton, el => el === document.activeElement))
      await page.evaluate(() => window.finishDsh())
      await waitText(result, '自定义 API 地址')
      assert.ok(await page.$eval(result, el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth))
      const refresh = result + ' [aria-label="刷新账户额度"]'
      await page.tap(refresh)
      await page.waitForSelector(result + ' [aria-busy="true"]')
      await page.tap(hostDetails + ' [data-testid="choose-codex"]')
      await waitText(result, 'Studio plan')
      await page.evaluate(async () => {
        window.finishDsh()
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
        window.deferStudioCodex = true
      })
      assert.match(await page.$eval(result, el => el.innerText), /Studio plan/)
      await page.tap(refresh)
      await page.waitForFunction(() => typeof window.finishOldRead === 'function')

      await page.tap(hostDetailsBack)
      await page.tap(hostDetailsBack)
      await page.waitForSelector(office, { visible: true })
      await page.tap(hostDetailsButton('host-laptop'))
      await waitText(hostDetails, '离线')
      assert.equal(await page.$(result), null)
      assert.equal(await page.$(connect), null)
      await page.tap(hostDetailsBack)
      await page.tap(office)
      await page.waitForSelector(connect, { visible: true })
      assert.equal(await page.$(result), null)
      const studioReads = [['codex', false], ['harness', false], ['harness', true], ['codex', false], ['codex', true]]
        .map(([provider, force]) => ['host-studio', provider, force])
      assert.deepEqual(await page.evaluate(() => window.quotaReads), studioReads)
      await page.tap(connect)
      await waitText('[data-testid=host-overview]', '已连接')
      assert.deepEqual(await page.evaluate(() => window.quotaReads), studioReads)
      await page.tap(hostSettings)
      await waitText(result, 'Office plan')
      await page.evaluate(async () => {
        window.finishOldRead()
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      })
      assert.match(await page.$eval(result, el => el.innerText), /Office plan/)
      assert.deepEqual(await page.evaluate(() => window.quotaReads), [...studioReads, ['host-office', 'codex', false]])
      await page.tap(hostDetailsBack)
      await page.tap(hostDetailsBack)
      await page.waitForSelector(host('host-office') + ' [data-current="true"]', { visible: true })
    } finally { await ctx.close() }
  })
  await check('Mobile / choose the agent and directory before creating a conversation', async () => {
    const { ctx, page } = await prepare(browser, true, 'ready', true)
    try {
      await page.setViewport({ width: 320, height: 640, isMobile: true, hasTouch: true })
      await page.evaluate(() => {
        const client = window.__dshClient
        client.createSession = async options => {
          window.chosenOptions = options
          return { sessionId:'codex:other', title:'Test', backend:'codex' }
        }
      })
      await page.tap('.sessions-new-btn')
      await page.tap('[data-testid="choose-claude"]')
      await page.waitForFunction(() => document.querySelector('dialog')?.innerText.includes('ACP'))
      assert.equal(await page.$('dialog form'), null)
      await page.tap('[data-testid="choose-codex"]')
      await page.select('dialog select', ':custom')
      await page.type('dialog input', 'relative')
      await page.tap('dialog [type=submit]')
      await page.waitForSelector('dialog [role=alert]')
      assert.equal(await page.evaluate(() => window.chosenOptions), undefined)
      await page.select('dialog select', 'other')
      await page.tap('dialog [type=submit]')
      await page.waitForSelector('[data-testid=chat-screen]')
      assert.deepEqual(await page.evaluate(() => window.chosenOptions), {backend:'codex', workspaceId:'other', cwd:'/codex/other'})
    } finally { await ctx.close() }
  })
  for (const mobile of [true, false]) await check(`${mobile ? 'Mobile' : 'Desktop'} / Claude handoff verifies identity, refreshes history and retains the draft`, async () => {
    const id = 'claude:0f630980-12b4-4fb0-a462-08821d131c9f'
    const { ctx, page, root } = await prepare(browser, mobile, 'ready', true, (id, mobile) => {
      const client = window.__dshClient
      const sessions = client.listSessions.bind(client)
      client.listSessions = async () => (await sessions()).map(s => s.backend !== 'claude' ? s : { ...s, sessionId: id, cwd: '/fixture/worktree' })
      const caps = client.hostRuntimeCapabilities?.bind(client)
      client.hostRuntimeCapabilities = () => ({ ...caps?.(), claudeInput: 'supported' })
      client.openSession = async () => {}
      client.sessionModels = async () => ({ current:{provider:'claude',model:''}, routable:false, groups:[] })
      client.history = async () => [{ id: 'original', role: 'user', text: window.officialText || 'Original turn', createdAt: 1 }]
      client.releaseClaudeForDesktop = async session => { window.releasedId = session; return 'one-use' }
      if (!mobile) window.desktopHandoff = {
        claudeStatus: async host => ({ available: host === 'host-studio' }),
        resumeClaude: async (...args) => { window.launchArgs = args; return true },
      }
    }, id, mobile)
    try {
      await page.click(row(root, 'Claude', id))
      await page.waitForSelector('[data-testid=composer-input]:not(:disabled)')
      await page.type('[data-testid=composer-input]', 'unsent text')
      await page.click('[data-testid=chat-title]')
      const handoff = ':popover-open [data-testid=native-continuation] button:enabled'
      await page.waitForSelector(handoff, { visible: true })
      assert.equal(await page.$eval(handoff, b => b.textContent), mobile ? '交还 Claude 输入' : '在 Claude 桌面端继续')
      await page.click(handoff)
      await page.waitForFunction(() => document.querySelector('[data-testid=native-continuation] [role=status]'))
      assert.equal(await page.evaluate(() => window.releasedId), id)
      assert.deepEqual(await page.evaluate(() => window.launchArgs), mobile ? undefined : ['host-studio', id.slice(7), '/fixture/worktree', 'one-use'])
      await page.evaluate(() => { window.officialText = 'Continued at original computer'; window.dispatchEvent(new Event('focus')) })
      await page.waitForFunction(() => document.body.innerText.includes('Continued at original computer'))
      assert.equal(await page.$eval('[data-testid=composer-input]', el => el.value), 'unsent text')
    } finally { await ctx.close() }
  })
  for (const [mobile, mode] of [[true, 'text'], [false, 'text'], [true, 'read'], [false, 'acp']]) await check(
    `${mobile ? 'Mobile' : 'Desktop'} / Claude catalog loses the selected Code tab (${mode})`, async () => {
    const { ctx, page, root } = await prepare(browser, mobile, 'ready', true, mode => {
      const client = window.__dshClient
      const capabilities = client.hostRuntimeCapabilities?.bind(client)
      client.hostRuntimeCapabilities = () => ({ ...capabilities?.(), claudeDesktop: 'supported',
        claudeInput: mode === 'read' ? 'unsupported' : 'supported', claudeDesktopText: mode === 'text' ? 'supported' : 'unsupported' })
      client.sessionModels = async () => ({ current: { provider: 'claude', model: '' }, routable: false, groups: [] })
      const list = client.listBackendCatalog.bind(client)
      window.catalogReads = 0
      window.historyReads = 0
      client.listBackendCatalog = async backend => {
        const catalog = await list(backend)
        if (backend !== 'claude') return catalog
        window.catalogReads++
        if (window.pollState === 'error') throw new Error('Directory temporarily unavailable')
        const workspace = catalog.workspaces.find(row => row.workspaceId === 'other')
        if (window.pollState === 'limited' || window.pollState === 'missing') {
          workspace.sessionIds = []
          if (window.pollState === 'limited') workspace.sessionListLimit = 100
          catalog.sessions = []
        } else {
          for (const row of catalog.sessions) {
            row.claudeDesktop = window.pollState !== 'unmapped'
            row.cwd = window.pollState === 'moved' ? '/different/project' : workspace.path
          }
        }
        return catalog
      }
      client.openSession = async () => {}
      client.history = async id => {
        if (id !== 'claude:sample') return [{ id: 'other', role: 'assistant', text: 'Other session' }]
        window.historyReads++
        if (window.pollState === 'missing') throw Object.assign(new Error('Missing tab'), { code: 'ACP_WORKSPACE_UNAVAILABLE' })
        return [{ id: 'original', role: 'assistant', text: window.restored ? 'Verified answer' : 'Previous answer' }]
      }
      window.sent = []
      client.prompt = async (id, text) => window.sent.push([id, text])
      // Trigger the catalog poll without a focus event, which also reloads history.
      const interval = window.setInterval.bind(window)
      window.setInterval = (callback, ms, ...args) => {
        if (ms === 30000) window.pollCatalog = callback
        return interval(callback, ms, ...args)
      }
    }, mode)
    try {
      await page.click(row(root, 'Claude', 'claude:sample'))
      const draft = '[data-testid=composer-input]', send = '[data-testid=composer-send]:enabled'
      await page.waitForFunction(() => document.body.innerText.includes('Previous answer'))
      const poll = async state => {
        const before = await page.evaluate(state => {
          const previous = window.catalogReads
          window.pollState = state
          window.pollCatalog()
          return previous
        }, state)
        await page.waitForFunction(previous => window.catalogReads > previous, {}, before)
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      }
      const retry = '[data-testid=history-preview-status] button'
      const oldAnswer = () => page.evaluate(() => document.body.innerText.includes('Previous answer'))
      if (mode === 'read') {
        assert.ok(!await page.$(draft))
        await poll('missing')
        await page.waitForSelector(retry, { visible: true })
        assert.ok(!await oldAnswer() && !await page.$(draft))
        await poll('current')
        await page.click(retry)
        await page.waitForFunction(() => document.body.innerText.includes('Previous answer'))
        assert.ok(!await page.$(draft))
        return
      }
      await page.type(draft, 'unsent draft')
      await page.waitForSelector(send)
      for (const state of ['error', 'limited']) {
        await poll(state)
        assert.ok(await oldAnswer(), 'a failed or truncated list does not disprove the current history')
        assert.equal(await page.$eval(draft, input => input.value), 'unsent draft')
        assert.ok(!await page.$(retry))
      }
      await poll('current')
      await page.waitForSelector(send)
      const running = value => page.evaluate(running => window.__dshClient.emit({
        type: 'session/updated', sessionId: 'claude:sample', running,
      }), value)
      if (mode === 'acp') {
        await running(true)
        await page.waitForSelector('[data-testid=composer-stop]')
      }
      await poll('missing')
      if (mode === 'acp') {
        assert.ok(await page.$('[data-testid=composer-stop]'), 'an active turn keeps its controls')
        assert.ok(!await page.$(retry))
        await poll('current')
        await running(false)
      }
      await page.waitForSelector(retry, { visible: true, timeout: 3000 })
      assert.ok(!await page.$(send))
      assert.equal(await page.$eval(draft, input => input.value), 'unsent draft')
      assert.equal(await oldAnswer(), false)
      await page.type(draft, ' updated')
      await page.evaluate(() => {
        window.restored = true
        window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }))
      })
      assert.equal(await page.evaluate(() => Object.keys(localStorage).some(k =>
        k.startsWith('remote.history.v1:') && k.includes('claude:sample'))), false)
      await poll('current')
      assert.ok(!await page.$(send), 'the mapping alone must not re-enable submission')
      assert.equal(await page.evaluate(() => window.historyReads), 1)
      await page.click(retry)
      await page.waitForFunction(() => document.body.innerText.includes('Verified answer'))
      await page.waitForSelector(send)
      assert.equal(await page.$eval(draft, input => input.value), 'unsent draft updated')
      await poll(mobile ? 'unmapped' : 'moved')
      await page.waitForSelector(retry, { visible: true })
      assert.ok(!await page.$(send))
      assert.equal(await page.evaluate(() => document.body.innerText.includes('Verified answer')), false)
      assert.equal(await page.$eval(draft, input => input.value), 'unsent draft updated')
      if (!mobile) {
        // Once another chat is selected the retained sidebar row is replaced.
        // The same UUID in another worktree must not inherit the original draft.
        const reopen = async state => {
          await page.click(row(root, 'Codex', 'codex:review-1'))
          await poll(state)
          await page.click(row(root, 'Claude', 'claude:sample'))
          await page.waitForFunction(() => document.body.innerText.includes('Verified answer'))
          return page.$eval(draft, input => input.value)
        }
        assert.equal(await reopen('moved'), '', 'a different worktree must start with its own draft')
        await page.type(draft, 'separate draft')
        assert.equal(await reopen('current'), 'unsent draft updated')
        assert.equal(await reopen('moved'), 'separate draft')
      }
      assert.deepEqual(await page.evaluate(() => window.sent), [])
    } finally { await ctx.close() }
  })
  await check('Mobile / a slow Claude response stays cancellable after the host accepts the message', async () => {
    const { ctx, page, root } = await prepare(browser, true, 'ready', true)
    try {
      await page.evaluate(() => {
        const client = window.__dshClient
        const capabilities = client.hostRuntimeCapabilities?.bind(client)
        client.hostRuntimeCapabilities = () => ({ ...capabilities?.(), claudeInput: 'supported' })
        client.openSession = async () => {}
        client.history = async () => []
        client.sessionModels = async () => ({ current:{provider:'claude',model:''}, routable:false, groups:[] })
        client.prompt = async () => {}
        client.cancel = async () => { window.claudeStopped = true }
        const startTimer = window.setTimeout.bind(window)
        window.setTimeout = (callback, delay, ...args) => startTimer(callback, delay === 45000 ? 100 : delay, ...args)
      })
      await page.tap(row(root, 'Claude', 'claude:sample'))
      await page.waitForSelector('[data-testid=composer-input]:not(:disabled)')
      await page.type('[data-testid=composer-input]', 'mobile slow reply')
      await page.tap('[data-testid=composer-send]')
      await page.waitForFunction(() => document.querySelector('.chat-screen')?.textContent.includes('可继续等待或点停止'))
      await page.tap('[data-testid=composer-stop]')
      await page.waitForFunction(() => window.claudeStopped && !document.querySelector('[data-testid=composer-stop]'))
    } finally { await ctx.close() }
  })
  await check('Account quota / the Token footer reads only session data and the rail refreshes account data', async () => {
    const { ctx, page, root } = await prepare(browser, false, 'ready', false, () => {
      const client = window.__dshClient
      window.quotaReads = []
      client.accountQuota = async id => { window.quotaReads.push(['session', id]) }
      client.sessionUsage = async () => ({ totalTokens: 1000, cacheHitPercent: 98 })
      client.backendAccountQuota = async (backend, options) => {
        window.quotaReads.push([backend, options?.force === true])
        if (backend === 'harness') return { status: 'available', windows: [], balances: [{ label: '钱包余额', value: '21.50', unit: 'CNY' }] }
        return { status: 'available', windows: [
          { label: '主额度', remainingPercent: 0, windowMinutes: 300, resetsAt: 1800000000000 },
          { label: '周额度', remainingPercent: 100, windowMinutes: 10080 },
        ], balances: [] }
      }
    })
    const panel = '[data-testid="host-quota-popover"]'
    const section = panel + ' [data-testid="account-quota"]'
    const hasText = text => page.waitForFunction((selector, value) =>
      document.querySelector(selector)?.textContent.includes(value), {}, section, text)
    try {
      await page.click(row(root, 'Codex', 'codex:review-1'))
      const cache = '[data-testid="stats-detail-trigger"] [data-testid="stat-cache"]'
      await page.waitForSelector(cache, { visible: true })
      await page.click(cache)
      await page.waitForSelector('[data-testid="stats-detail-popover"][data-state="open"]')
      assert.match(await page.$eval('[data-testid="stats-detail-popover"]', el => el.innerText), /缓存命中[\s\S]*98%/)
      assert.equal(await page.$('[data-testid="account-quota"]'), null)
      assert.deepEqual(await page.evaluate(() => window.quotaReads), [['codex', false]], 'opening session stats must not read quota again')
      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="stats-detail-popover"]', { hidden: true })
      await page.click('[data-testid="host-quota-button"]')
      await hasText('剩余 0%')
      const text = await page.$eval(section, el => el.innerText)
      for (const label of ['5 小时', '7 天', '重置于', '剩余 100%']) assert.ok(text.includes(label), text)
      await page.evaluate(async () => {
        window.__dshClient.emit({ type: 'quota-invalidated', backend: 'harness' })
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      })
      assert.deepEqual(await page.evaluate(() => window.quotaReads), [['codex', false]])
      await page.evaluate(() => window.__dshClient.emit({ type: 'quota-invalidated', backend: 'codex' }))
      await page.waitForFunction(() => window.quotaReads.length === 2)
      await page.evaluate(() => {
        const readQuota = window.__dshClient.backendAccountQuota
        window.__dshClient.backendAccountQuota = (backend, options) => {
          if (backend === 'harness') return readQuota(backend, options)
          window.quotaReads.push([backend, options?.force === true])
          return new Promise(resolve => { window.finishOldQuota = resolve })
        }
      })
      await page.click('[aria-label="刷新账户额度"]')
      await page.waitForSelector(section + ' [aria-busy="true"]')
      assert.deepEqual(await page.evaluate(() => window.quotaReads.at(-1)), ['codex', true])
      await page.click(panel + ' [data-testid="choose-harness"]')
      await hasText('21.50 CNY')
      await page.evaluate(() => window.finishOldQuota({ status: 'unavailable', reason: 'authentication' }))
      assert.equal(await page.$eval(section, el => el.getAttribute('aria-label')), 'DSH 账户额度')
      assert.match(await page.$eval(section, el => el.innerText), /21\.50 CNY/)
      await page.evaluate(() => {
        const client = window.__dshClient
        const value = { status: 'available', windows: [], balances: [{ label: '钱包余额', value: '19.75', unit: 'CNY' }] }
        client.cachedAccountQuota = backend => backend === 'harness' ? value : undefined
        client.emit({ type: 'quota-updated', backend: 'harness', value })
      })
      await hasText('19.75 CNY')
      assert.equal(await page.evaluate(() => window.quotaReads.length), 4, 'a published snapshot updates an open panel without another read')
      await page.evaluate(() => { window.__dshClient.backendAccountQuota = async () => { throw new Error('fixture connection error') } })
      await page.click('[aria-label="刷新账户额度"]')
      await hasText('刷新失败')
      assert.match(await page.$eval(section, el => el.innerText), /19\.75 CNY/)
      await page.evaluate(() => {
        const client = window.__dshClient
        client.cachedAccountQuota = () => undefined
        client.emit({ type: 'quota-updated', backend: 'harness', value: { status: 'unavailable', reason: 'authentication' } })
      })
      await hasText('登录 DeepSeek')
      assert.doesNotMatch(await page.$eval(section, el => el.innerText), /19\.75/)
      await page.evaluate(() => { window.__dshClient.backendAccountQuota = async () => ({ status: 'unavailable', reason: 'not-reported' }) })
      await page.click('[aria-label="刷新账户额度"]')
      await hasText('服务商暂未返回账户额度')
      assert.doesNotMatch(await page.$eval(section, el => el.innerText), /0%|19\.75|21\.50/)
    } finally { await ctx.close() }
  })
  await check('Desktop / automatic Enter, image queue receipts and manual release on the original thread', () => checkInputHandoff(browser, false))
  await check('Desktop / opens the local native owner by exact host and thread without submitting the queued message', async () => {
    const { ctx, page, root } = await prepare(browser, false)
    try {
      const hostId = 'host-studio'
      const nativeId = '01984c3c-0c27-7444-b160-0812de925066'
      const sessionId = 'codex:' + nativeId
      await page.evaluate((sessionId, hostId) => {
        const client = window.__dshClient
        window.addMockCodexSession(sessionId)
        window.bridgeCalls = []
        window.queueMutations = []
        window.desktopShell = {
          getHostStatus: async () => ({ hostDeviceId: hostId }),
          openCodexThread: async (...args) => { window.bridgeCalls.push(args) },
        }
        client.hostRuntimeCapabilities = () => ({ hostDeviceId: hostId, codexQueueManagement: 'supported' })
        client.codexQueue = async id => ({ supported: true, items: id === sessionId ? [{
          id: 'pending-native', text: 'Keep this queued', imageCount: 0,
          canSteer: false, canRemove: true, steerUnavailableReason: 'external',
        }] : [] })
        for (const method of ['manageCodexQueue', 'submitCodexInput', 'prompt', 'steerCodexTurn', 'queueExternalCodexTurn']) {
          client[method] = async (...args) => { window.queueMutations.push([method, ...args]) }
        }
      }, sessionId, hostId)
      const target = row(root, 'Codex', sessionId)
      await page.waitForSelector(target, { visible: true })
      await page.click(target)
      const steer = '.codex-queue-actions button[title="重新检查能否引导当前回复"]'
      await page.waitForSelector(steer, { visible: true })
      await page.click(steer)
      const open = '.codex-queue-reason button'
      await page.waitForSelector(open, { visible: true })
      assert.equal(await page.$eval(open, button => button.textContent.trim()), '打开原会话')
      assert.deepEqual(await page.evaluate(() => window.bridgeCalls), [])
      await page.click(open)
      assert.deepEqual(await page.evaluate(() => window.bridgeCalls), [[hostId, nativeId]])
      assert.deepEqual(await page.evaluate(() => window.queueMutations), [])
      assert.equal(await page.$eval('.codex-queue-text', el => el.textContent), 'Keep this queued')
    } finally { await ctx.close() }
  })
  await check('Desktop / a failed Codex turn shows one quota notice and leaves stop mode', () => checkCodexLimitNotice(page))
  await check('Desktop / failed DSH turns retain partial text without a success label or duplicate alert', async () => {
    const { ctx, page, root } = await prepare(browser, false)
    try {
      await page.click(row(root, 'DSH', 's-1'))
      await page.waitForSelector('[data-testid="composer-input"]', { visible: true })
      await page.evaluate(() => {
        const sessionId = 's-1'
        const emit = event => window.__dshClient.emit({ sessionId, ...event })
        emit({ type: 'session/updated', running: true })
        emit({ type: 'message/added', message: { id: 'request', role: 'user', text: 'Testing', createdAt: 1000 } })
        emit({ type: 'message/added', message: { id: 'partial', role: 'assistant', text: 'Partial output', completedAt: 1700 } })
        const message = { id: 's-1:turn-error:5', role: 'notice', noticeKind: 'dsh-error', text: '本轮运行失败。NO_ADAPTER', turnCompletedAt: 1800 }
        emit({ type: 'message/updated', message })
        emit({ type: 'session/updated', running: false })
        emit({ type: 'assistant/done', failed: true, turnStartedAt: 1000, turnCompletedAt: 1800 })
        emit({ type: 'message/updated', message })
      })
      const alert = '[data-testid="dsh-turn-error"][role="alert"]'
      await page.waitForSelector(alert, { visible: true })
      assert.deepEqual(await page.$$eval(alert, nodes => nodes.map(node => node.textContent)), ['本轮运行失败。NO_ADAPTER'])
      const partial = '[data-message-id="partial"]'
      assert.match(await page.$eval(partial, node => node.textContent), /Partial output/)
      assert.equal(await page.$eval(partial, node => !!node.closest('.msg-group').querySelector('[data-testid="message-time"]')), false)
      await page.waitForSelector('[data-testid="composer-send"]', { visible: true })
    } finally { await ctx.close() }
  })
  await check('Desktop / cached histories on a host without previews stay readable while switching and refreshing', async () => {
    const { ctx, page, root } = await prepare(browser, false, 'ready', false, () => { window.__dshClient.previewHistory = undefined })
    try {
      const full = 'codex:review-1'
      const empty = 'codex:other'
      const pending = id => page.waitForFunction(key => window.pendingReads.has(key), {}, id)
      const finish = (id, messages) => page.evaluate((key, rows) => {
        const resolve = window.pendingReads.get(key)
        window.pendingReads.delete(key)
        resolve(rows)
      }, id, messages)
      const open = id => page.click(row(root, 'Codex', id))
      const message = i => ({ id: 'line-' + i, role: 'user', text: 'History line ' + i })
      const history = Array.from({ length: 60 }, (_, i) => message(i))
      const loading = '[aria-label="正在加载会话"]'
      const syncStatus = '[data-testid="history-preview-status"]'
      await page.evaluate(() => {
        window.pendingReads = new Map()
        window.__dshClient.openSession = async () => {}
        window.__dshClient.history = id => new Promise(resolve => window.pendingReads.set(id, resolve))
      })
      await open(full)
      await pending(full)
      await page.waitForSelector(loading, { visible: true })
      await finish(full, history)
      await page.waitForSelector('[data-message-id="line-59"]')
      await open(empty)
      await pending(empty)
      await finish(empty, [])
      await page.waitForSelector('.chat-empty .welcome', { visible: true })
      await page.evaluate(() => {
        window.subscriptionCalls = 0
        window.__dshClient.openSession = () => new Promise(resolve => {
          window.subscriptionCalls++
          window.finishSubscription = resolve
        })
      })
      await open(full)
      // The disk preview keeps only recent rows. A warm visit retains the whole conversation.
      await page.waitForSelector('[data-message-id="line-0"]')
      assert.equal(await page.$(syncStatus + ',' + loading), null)
      await page.waitForFunction(() => Boolean(window.finishSubscription))
      await open(full)
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      assert.equal(await page.evaluate(() => window.subscriptionCalls), 1, 'Repeated selection should share the pending subscription')
      await page.evaluate(() => {
        window.__dshClient.openSession = async () => {}
        window.finishSubscription()
      })
      await pending(full)
      const anchor = '[data-message-id="line-20"]'
      const top = await page.$eval(anchor, el => {
        el.scrollIntoView({ block: 'start' })
        return el.getBoundingClientRect().top
      })
      await page.waitForSelector('[aria-label="回到最新消息"]', { visible: true })
      await finish(full, [message(-2), message(-1), ...history])
      await page.waitForSelector('[data-message-id="line--2"]')
      const after = await page.$eval(anchor, el => el.getBoundingClientRect().top)
      assert.ok(Math.abs(after - top) < 2, 'Older history should preserve the visible message position')
      await open(empty)
      await pending(empty)
      await page.waitForSelector('.chat-empty .welcome', { visible: true })
      assert.equal(await page.$(syncStatus + ',' + loading), null)
      await open(full)
      await pending(full)
      await finish(empty, [{ id: 'late', role: 'user', text: 'Late response for the other session' }])
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      assert.equal(await page.$('[data-message-id="late"]'), null)
      assert.ok(await page.$('[data-message-id="line--2"]'))
      await finish(full, [...history, message(60), message(61), message(62)])
      await page.waitForSelector('[data-message-id="line-62"]')
      await page.waitForFunction(() => {
        const scroller = document.querySelector('[data-testid="chat-scroll"]')
        return scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 2
      })
      assert.equal(await page.$('[data-message-id="late"]'), null)
      assert.equal(await page.$('[data-message-id="line--2"]'), null)
    } finally { await ctx.close() }
  })
  await check('Desktop / collapsed turns defer large tool arguments and retain reasoning summaries', async () => {
    const { ctx, page, root } = await prepare(browser, false)
    try {
      await page.evaluate(() => {
        const input = JSON.stringify({ path: 'large-input.json', contents: 'payload'.repeat(100_000) })
        const parse = JSON.parse
        window.toolParses = 0
        JSON.parse = function (value, ...args) {
          if (value === input) window.toolParses++
          return parse.call(this, value, ...args)
        }
        window.__dshClient.openSession = async () => {}
        window.__dshClient.history = async () => [
          { id: 'start', role: 'user', text: 'Test collapsed turns' },
          { id: 'thought', role: 'assistant', text: '', reasoning: '\n   \n  First step  \n' + 'line\n'.repeat(100_000) },
          { id: 'tool', role: 'tool', text: 'write_file', toolInput: input, toolState: 'completed' },
          { id: 'answer', role: 'assistant', text: 'Done', completedAt: Date.now() },
        ]
      })
      await page.click(row(root, 'Codex', 'codex:review-1'))
      const status = 'button[data-testid="turn-status"][data-collapsed="true"]'
      await page.waitForSelector(status)
      assert.equal(await page.evaluate(() => window.toolParses), 0)
      await page.click(status)
      await page.waitForSelector('.activity-desc')
      assert.deepEqual(await page.$$eval('.activity-desc', nodes => nodes.map(node => node.textContent)), ['First step', 'large-input.json'])
      assert.ok(await page.evaluate(() => window.toolParses > 0))
    } finally { await ctx.close() }
  })
  await check('Desktop / closing a live tool log releases its output and restores the latest rows and scroll offsets', async () => {
    const { ctx, page, root } = await prepare(browser, false)
    const id = 'codex:review-1'
    const summary = '[data-testid="turn-activity-summary"]'
    const output = '[data-testid="tool-output"]'
    const image = '[data-testid="image-gallery"] img'
    try {
      await page.evaluate(() => {
        const client = window.__dshClient
        const tool = {
          id: 'run', role: 'tool', text: 'command', toolState: 'running',
          toolInput: 'command\n'.repeat(100), toolOutput: 'result.png\n' + 'line\n'.repeat(4_000),
        }
        client.history = async () => [{ id: 'prompt', role: 'user', text: 'Inspect the output' }, tool]
        client.openSession = async sessionId => {
          client.emit({ type: 'session/updated', sessionId, running: true })
          client.emit({ type: 'session/observed', sessionId, state: 'active' })
        }
        client.readFile = async (_id, path) => ({
          path, offset: 0, eof: true, data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jm8kAAAAASUVORK5CYII=',
        })
        const revoke = URL.revokeObjectURL.bind(URL)
        window.revokedUrls = []
        URL.revokeObjectURL = url => { window.revokedUrls.push(url); revoke(url) }
      })
      await page.click(row(root, 'Codex', id))
      await page.waitForSelector(summary, { visible: true })
      assert.equal(await page.$('.turn-activity-list'), null)
      await page.click(summary)
      await page.waitForSelector('[data-testid="turn-activity-item"]', { visible: true })
      await page.click('[data-testid="turn-activity-item"]')
      await page.waitForSelector('[data-testid="image-gallery"]')
      await page.$eval('[data-testid="image-gallery"]', node => node.scrollIntoView({ block: 'center' }))
      await page.waitForSelector(image)
      const url = await page.$eval(image, node => node.src)
      assert.ok(url.startsWith('blob:'))
      const offsets = () => page.evaluate(() =>
        ['.turn-activity-list', '[data-testid="tool-output"]'].map(selector => document.querySelector(selector).scrollTop))
      await page.evaluate(async () => {
        document.querySelector('.turn-activity-list').scrollTop = 50
        document.querySelector('[data-testid="tool-output"]').scrollTop = 125
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      })
      const before = await offsets()
      assert.ok(before.every(value => value > 0))
      await page.click(summary)
      await page.waitForFunction(url => window.revokedUrls.includes(url) && !document.querySelector('.turn-activity-list'), {}, url)
      assert.equal(await page.$(output), null)
      await page.evaluate(async sessionId => {
        const client = window.__dshClient
        const [, tool] = await client.history()
        client.emit({ type: 'message/updated', sessionId, message: { ...tool, toolState: 'completed', toolOutput: tool.toolOutput + 'finished' } })
      }, id)
      await page.waitForFunction(() => !document.querySelector('.turn-activity-summary-text').textContent.includes('正在'))
      assert.equal(await page.$(output), null)
      await page.click(summary)
      await page.waitForSelector(output)
      assert.ok(await page.$eval(output, node => node.textContent.endsWith('finished')))
      assert.deepEqual(await offsets(), before)
      await page.evaluate(sessionId => {
        const client = window.__dshClient
        client.emit({ type: 'session/observed', sessionId, state: 'idle' })
        client.emit({ type: 'session/updated', sessionId, running: false })
      }, id)
      const done = 'button[data-testid="turn-status"][data-state="done"][data-collapsed="true"]'
      await page.waitForSelector(done)
      assert.equal(await page.$(output), null)
      await page.click(done)
      await page.waitForSelector(output)
      assert.deepEqual(await offsets(), before)
    } finally { await ctx.close() }
  })
  await check('Desktop / large replies in a short conversation load on demand without losing any text', async () => {
    const { ctx, page, root } = await prepare(browser, false)
    try {
      await page.evaluate(() => {
        const messages = Array.from({ length: 12 }, (_, i) => [
          { id: 'ask-' + i, role: 'user', text: 'Question ' + i },
          { id: 'reply-' + i, role: 'assistant', text: '### Reply ' + i + '\n\n' + 'Example text. '.repeat(400) },
        ]).flat()
        window.__dshClient.openSession = async () => {}
        window.__dshClient.history = async () => messages
      })
      await page.click(row(root, 'Codex', 'codex:review-1'))
      await page.waitForSelector('[data-message-id="reply-11"] h3')
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      assert.equal(await page.$('[data-message-id="ask-0"]'), null)
      await page.$eval('[data-testid="earlier-history"]', button => button.click())
      await page.waitForSelector('[data-message-id="ask-0"]')
      assert.equal(await page.$$eval('.chat-scroll [data-message-id]', nodes => nodes.length), 24)
      assert.equal(await page.$eval('[data-message-id="reply-0"] p', node => node.textContent.trim()), 'Example text. '.repeat(400).trim())
    } finally { await ctx.close() }
  })
  await check('Desktop / a multi-screen reply mounts with its question and prepends one large turn at a time', async () => {
    const { ctx, page, root } = await prepare(browser, false)
    try {
      await page.evaluate(() => {
        const messages = Array.from({ length: 4 }, (_, i) => [
          { id: 'ask-' + i, role: 'user', text: 'Question ' + i },
          { id: 'reply-' + i, role: 'assistant', text: '### Answer ' + i + '\n\n' + 'Example text. '.repeat(800) },
        ]).flat()
        window.__dshClient.openSession = async () => {}
        window.__dshClient.history = async () => messages
      })
      await page.click(row(root, 'Codex', 'codex:review-1'))
      await page.waitForSelector('[data-message-id="reply-3"] h3')
      const ids = () => page.$$eval('.chat-scroll [data-message-id]', rows => rows.map(row => row.dataset.messageId))
      assert.deepEqual(await ids(), ['ask-3', 'reply-3'])
      const top = await page.evaluate(() => {
        document.querySelector('.chat-scroll').scrollTop = 0
        return document.querySelector('[data-message-id="ask-3"]').getBoundingClientRect().top
      })
      await page.waitForSelector('[data-message-id="ask-2"]')
      assert.deepEqual(await ids(), ['ask-2', 'reply-2', 'ask-3', 'reply-3'])
      assert.ok(Math.abs(await page.$eval('[data-message-id="ask-3"]', node => node.getBoundingClientRect().top) - top) < 2)
      await page.$eval('[data-testid="earlier-history"]', button => button.click())
      await page.waitForSelector('[data-message-id="ask-0"]')
      assert.equal((await ids()).length, 8)
    } finally { await ctx.close() }
  })
  await check('Desktop / unread clears when resizing or folding reveals the end without a scroll event', async () => {
    const { ctx, page, root } = await prepare(browser, false)
    const id = 'codex:review-1'
    const item = row(root, 'Codex', id)
    try {
      await page.evaluate(sessionId => {
        const client = window.__dshClient
        const transcript = count => [
          { id: 'work', role: 'assistant', text: 'Checking.\n\n'.repeat(50), assistantPhase: 'commentary' },
          { id: 'tool', role: 'tool', text: 'Inspect', toolState: 'completed' },
          { id: 'final', role: 'assistant', text: 'Answer.\n\n'.repeat(count), assistantPhase: 'final_answer', completedAt: Date.now() },
        ]
        client.openSession = async () => {}
        client.history = async () => transcript(70)
        window.resizeReply = count => client.emit({ type: 'session/transcript', sessionId, messages: transcript(count), awaitingSync: false })
      }, id)
      const readEarlier = async () => {
        await page.$eval('.chat-scroll', pane => { pane.scrollTop = pane.scrollHeight })
        await page.waitForFunction(() => document.querySelector('.chat-scroll').scrollTop > 100)
        await page.$eval('.chat-scroll', pane => { pane.scrollTop = 0 })
        await page.waitForSelector('.scroll-bottom-btn', { visible: true })
        await page.evaluate(sessionId => {
          for (const running of [true, false]) window.__dshClient.emit({ type: 'session/updated', sessionId, running })
        }, id)
        await page.waitForSelector('.scroll-bottom-btn[data-unread]', { visible: true })
      }
      const checkRead = async () => {
        await page.waitForSelector('.scroll-bottom-btn', { hidden: true })
        await page.waitForSelector(item + '[data-state="idle"]')
        assert.equal(await page.$eval('.chat-scroll', pane => pane.scrollTop), 0)
      }
      await page.click(item)
      await page.waitForSelector('[data-message-id="final"]')
      await readEarlier()
      await page.$eval('.chat-scroll', pane => { pane.scrollTop = pane.scrollHeight - pane.clientHeight - 48 })
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      assert.ok(await page.$('.scroll-bottom-btn[data-unread]'), 'the last 48px are still outside the viewport')
      await page.$eval('.chat-scroll', pane => new Promise(resolve => {
        pane.addEventListener('scroll', () => resolve(), {once:true})
        pane.scrollTop = 0
      }))
      await page.evaluate(() => window.resizeReply(40))
      await page.waitForFunction(() => document.querySelectorAll('[data-message-id="final"] p').length === 40)
      assert.ok(await page.$('.scroll-bottom-btn[data-unread]'))
      assert.equal(await page.$eval('.chat-scroll', pane => pane.scrollTop), 0)
      await page.evaluate(() => window.resizeReply(1))
      await checkRead()

      const toggle = 'button[data-testid="turn-status"]'
      await page.click(toggle)
      await page.waitForSelector('[data-testid="turn-activity-item"]')
      await readEarlier()
      await page.click(toggle)
      await checkRead()

      await page.evaluate(() => window.resizeReply(40))
      await page.waitForFunction(() => document.querySelectorAll('[data-message-id="final"] p').length === 40)
      await readEarlier()
      const extra = await page.$eval('.chat-scroll', pane => pane.scrollHeight - pane.clientHeight)
      await page.setViewport({ width: 1440, height: 900 + extra + 40 })
      await checkRead()
    } finally { await ctx.close() }
  })
  await check('Mobile / long histories mount on demand and keep the reader anchored while filling in', async () => {
    const { ctx, page, root } = await prepare(browser, true)
    try {
      const id = 'codex:review-1'
      await page.evaluate(() => {
        const messages = Array.from({ length: 100 }, (_, i) => [
          { id: 'u' + i, role: 'user', text: 'Question ' + i },
          { id: 'a' + i, role: 'assistant', text: '### Answer ' + i + '\n\n' + 'A paragraph.\n\n'.repeat(6), completedAt: Date.now() },
        ]).flat()
        window.__dshClient.openSession = async () => {}
        window.__dshClient.history = async () => messages
        const firstPaint = new MutationObserver(() => {
          if (!document.querySelector('[data-message-id="a99"] h3')) return
          firstPaint.disconnect()
          const scroll = document.querySelector('.chat-scroll')
          window.firstRows = scroll.querySelectorAll('[data-message-id]').length
          window.firstGap = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight
          const anchor = scroll.querySelector('[data-message-id="a97"]')
          anchor.scrollIntoView({ block: 'center' })
          scroll.dispatchEvent(new Event('scroll'))
          // A second scroll while React is rendering the first batch must
          // not enqueue another prepend against the same reading position.
          requestAnimationFrame(() => scroll.dispatchEvent(new Event('scroll')))
          window.firstTop = anchor.getBoundingClientRect().top
        })
        firstPaint.observe(document.body, { childList: true, subtree: true })
      })
      await page.tap(row(root, 'Codex', id))
      await page.waitForSelector('[data-message-id="u88"]')
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      const result = await page.evaluate(() => ({
        rows: document.querySelectorAll('.chat-scroll [data-message-id]').length,
        firstRows: window.firstRows, firstGap: window.firstGap,
        shift: document.querySelector('[data-message-id="a97"]').getBoundingClientRect().top - window.firstTop,
      }))
      assert.equal(result.rows, 24)
      assert.ok(result.firstRows > 0 && result.firstRows < 30, JSON.stringify(result))
      assert.ok(Math.abs(result.firstGap) < 2 && Math.abs(result.shift) < 2, JSON.stringify(result))
      assert.equal(await page.$('.scroll-bottom-btn[data-unread]'), null)
      // A scroll near the top prepends the next batch without moving the
      // first visible message. Keyboard users can request the full history.
      const top = await page.evaluate(() => {
        const scroll = document.querySelector('.chat-scroll')
        scroll.scrollTop = 0
        return document.querySelector('[data-message-id="u88"]').getBoundingClientRect().top
      })
      await page.waitForSelector('[data-message-id="u80"]')
      const shifted = await page.$eval('[data-message-id="u88"]', el => el.getBoundingClientRect().top)
      assert.ok(Math.abs(shifted - top) < 2, 'Reading position moved during automatic prepend')
      assert.equal(await page.$('[data-message-id="u0"]'), null)
      await page.$eval('[data-testid="earlier-history"]', el => el.focus({ preventScroll: true }))
      await page.keyboard.press('Enter')
      await page.waitForSelector('[data-message-id="u0"]')
      assert.equal(await page.$$eval('.chat-scroll [data-message-id]', rows => rows.length), 200)
      assert.equal(await page.$('[data-testid="earlier-history"]'), null)
      await page.$eval('[data-message-id="a97"]', el => el.scrollIntoView({ block: 'center' }))
      await page.evaluate(sessionId => {
        for (const running of [true, false]) window.__dshClient.emit({ type: 'session/updated', sessionId, running })
      }, id)
      await page.waitForSelector('.scroll-bottom-btn[data-unread]', { visible: true })
      assert.ok(await page.$eval('[data-message-id="a97"]', el => Math.abs(el.getBoundingClientRect().top - window.firstTop) < 2))
      await page.tap('.scroll-bottom-btn[data-unread]')
      await page.waitForSelector('.scroll-bottom-btn', { hidden: true })
      await page.waitForFunction(() => {
        const el = document.querySelector('.chat-scroll')
        return el.scrollHeight - el.scrollTop - el.clientHeight < 2
      })
    } finally { await ctx.close() }
  })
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
        window.__dshClient.codexQueue = async () => ({ supported: false, items: [] })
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
      await reopened.waitForFunction(() => typeof window.finishHistory === 'function')
      await reopened.waitForFunction(() => document.querySelector('[data-testid="message-list"]')?.textContent.includes('Previous conversation preview'))
      assert.equal(await reopened.$('[data-testid="history-preview-status"],[aria-label="正在加载会话"]'), null)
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
      await reopened.waitForSelector('.codex-queue-feedback', { visible: true })
      assert.match(await reopened.$eval('.codex-queue-feedback', el => el.textContent), /当前主机未提供队列明细/)
      assert.equal(await reopened.$('.composer-toast.success, .codex-queue-item'), null)
      await reopened.click('[aria-label="关闭回执"]')
      await reopened.waitForSelector('.codex-queue', { hidden: true })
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
      await reopened.evaluate(() => {
        const client = window.__dshClient
        window.repeatReads = []
        for (const method of ['openSession', 'history']) {
          const original = client[method].bind(client)
          client[method] = (...args) => {
            window.repeatReads.push(method)
            return original(...args)
          }
        }
      })
      await reopened.click('[aria-label="返回会话列表"]')
      await reopened.click(conversation)
      await reopened.waitForSelector('[data-message-id="authoritative"]', { visible: true })
      await reopened.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      assert.deepEqual(await reopened.evaluate(() => window.repeatReads), [], 'Returning to an active subscription should not read history again')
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
  await check('A second window retains the saved catalog through a pending read and a failed read until recovery', async () => {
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
          window.failCodexCatalog = true
          client.listBackendCatalog = async backend => {
            window.catalogRequested = true
            await gate
            if (backend === 'codex' && window.failCodexCatalog) throw new Error('Fixture: Codex temporarily unavailable')
            return { sessions: [], workspaces: [] }
          }
        },
      })
    })
    await next.goto(url)
    await next.waitForFunction(() => window.catalogRequested)
    const savedRow = row('[data-testid="sessions-screen"]', 'Codex', 'codex:review-1')
    await next.waitForSelector(savedRow, { visible: true, timeout: 3000 })
    await next.evaluate(() => window.releaseCatalog())
    await next.waitForSelector('[aria-label="会话列表Codex 等待重试"]', { visible: true })
    await next.waitForSelector(savedRow, { visible: true })
    await next.evaluate(() => {
      window.failCodexCatalog = false
      window.__dshClient.emit({ type: 'catalog/changed', backend: 'codex' })
    })
    await next.waitForSelector(savedRow, { hidden: true })
    await next.close()
  })
  await desktop.ctx.close()
  await check('Catalog / a slow DSH does not block Codex or duplicate startup reads',
    () => verifyIndependentCatalogs(browser, prepare))

  const mobile = await prepare(browser, true)
  await check('Mobile / Host capabilities distinguish old and unsupported hosts before sending', () =>
    checkHostCapabilities(mobile.page, false))
  await check('Mobile / compact source indent and aligned session titles', () => checkIndentation(mobile.page, mobile.root))
  await check('Mobile / session rows retain timestamps and open on a single tap', async () => {
    const { ctx, page, root } = await prepare(browser, true)
    try {
      const item = row(root, 'Codex', 'codex:review-1')
      assert.ok(await page.$eval(item + ' .session-row-time', el => el.offsetWidth > 0 && !!el.innerText))
      assert.equal(await page.$(root + ' [data-testid="session-pin"]'), null)
      await page.tap(item)
      await page.waitForSelector('[data-testid="chat-header"]', { visible: true })
      assert.equal(await page.$('[data-testid="session-preview"]'), null)
    } finally { await ctx.close() }
  })
  await check('Mobile / drawer reflects the list and changes propagate back to the list', async () => {
    const { page, root } = mobile
    const drawer = '[data-testid="sidebar"]'
    assert.equal(await page.$(drawer + ' .session-list'), null)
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
    assert.equal(await page.$(drawer + ' .session-list'), null)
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
    await page.waitForSelector(host('host-laptop'), { visible: true })
    assert.equal(await page.$(all), null, 'One catalog has no other sessions to include')
    assert.match(await page.$eval(trigger, el => el.textContent), /Studio alias/)
    assert.equal(await page.$eval(host('host-laptop'), el => el.disabled), true)
    await page.tap(hostDetailsButton('host-laptop'))
    await page.tap('[data-testid=host-details-refresh]')
    await page.waitForSelector('[data-testid=host-details-refresh]:disabled')
    await page.waitForSelector('[data-testid=host-details-refresh]:enabled')
    assert.match(await page.$eval(hostDetails, el => el.innerText), /已离线/)
    await page.tap('[data-testid=host-details-back]')
    assert.equal(await page.$eval(hostDetailsButton('host-laptop'), el => document.activeElement === el), true)
    for (const id of ['host-office', 'host-laptop']) {
      assert.match(await page.$eval(host(id), el => el.textContent), /Office alias/)
      assert.equal(await page.$eval(host(id) + ' .host-sub', el => el.title), id)
    }
    await page.click(host('host-studio'))
    await page.waitForSelector('[data-testid=host-picker]', { hidden: true })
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
    assert.match(await page.$eval(trigger, el => el.textContent), /全部电脑/)
    await page.click(trigger)
    await page.waitForSelector(all, { visible: true })
    assert.match(await page.$eval(host('host-office'), el => el.textContent), /正在使用/)
    assert.equal(await page.$eval(all, el => el.getAttribute('aria-pressed')), 'true')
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

  await check('Mobile / Codex questions submit selected and typed answers independently of the chat draft', async () => {
    const { ctx, page, root } = await prepare(browser, true, 'ready', false, () => {
      const client = window.__dshClient
      const sessionId = 'codex:review-1'
      let pending = {handle:'mock-question', canAnswer:true, questions:[
        {id:'target',header:'目标',question:'选择设备',isSecret:false,isOther:false,options:[{label:'iPhone',description:'手机'}]},
        {id:'note',header:'备注',question:'哪一行模糊？',isSecret:false,isOther:true,options:null},
      ]}
      client.codexQuestion = id => id === sessionId ? pending : undefined
      client.answerCodexQuestion = async (id, handle, answers) => {
        window.questionSubmission = {id, handle, answers}
        pending = undefined
        client.emit({type:'session/questionChanged',sessionId})
      }
    })
    try {
      await page.tap(row(root, 'Codex', 'codex:review-1'))
      const card = 'form[aria-label="Codex 提问"]'
      await page.waitForSelector(card, {visible:true})
      const composer = '[data-testid=composer-input]'
      await page.type(composer, '另一个问题稍后发')
      assert.equal(await page.$eval(card + ' button[type=submit]', el => el.disabled), true)
      await page.tap(card + ' input[type=radio]')
      await page.type(card + ' input[type=text]', '第一行')
      await page.tap(card + ' button[type=submit]')
      await page.waitForSelector(card, {hidden:true})
      assert.deepEqual(await page.evaluate(() => window.questionSubmission), {id:'codex:review-1',handle:'mock-question',
        answers:[{id:'target',value:'iPhone'}, {id:'note',value:'第一行'}]})
      assert.equal(await page.$eval(composer, el => el.value), '另一个问题稍后发')
    } finally { await ctx.close() }
  })

  await check('Mobile / asynchronous Codex questions preserve drafts and match native answer receipts by item ID', async () => {
    const { ctx, page, root } = await prepare(browser, true)
    const sessionId = 'codex:review-1'
    const oldId = JSON.stringify(['request_user_input_async', 'call_previous', 0])
    const id = JSON.stringify(['request_user_input_async', 'call_async', 0])
    const title = '看到模糊的是哪一行？'
    const answer = '会话标题'
    const envelope = (key, text) => '<send_user_message_question_reply>\n' +
      JSON.stringify([{questionItemId:key, question:title, answer:text}]) + '\n</send_user_message_question_reply>'
    const question = (messageId, key, at) => ({
      id:messageId, role:'assistant', text:title, createdAt:at, codexAsyncQuestions:[{id:key, title, options:[]}],
    })
    try {
      await page.evaluate((history, questionId) => {
        const client = window.__dshClient
        client.history = async () => history
        window.asyncReplies = []
        // Already waiting in the native queue before this page opened.
        let queue = [{id:'prior-reply', questionIds:[questionId], text:'此前提交的回答', imageCount:0, canRemove:true, canSteer:false, canEdit:true}]
        client.readCodexQueueEdit = client.updateCodexQueue = async () => { throw new Error('不可编辑问题回复') }
        client.codexQueue = async () => ({supported:true, items:[...queue]})
        client.manageCodexQueue = async (sessionId, itemId) => {
          queue = queue.filter(item => item.id !== itemId)
          client.emit({type:'session/queueChanged', sessionId})
          return !window.consumedBeforeDelete
        }
        window.consumeAnswers = sessionId => {
          queue = []
          client.emit({type:'session/queueChanged', sessionId})
        }
        client.submitCodexInput = async (sessionId, text) => {
          window.asyncReplies.push({sessionId, text})
          // Legacy Hosts omit question IDs and truncate the raw envelope at 512 characters.
          queue.push({id:'current-reply', text:text.slice(0, 512), imageCount:0, canRemove:true, canSteer:false})
          if (text.length > 512) queue.push({id:'unrelated', text:'其他排队消息', imageCount:0, canRemove:true, canSteer:false})
          return 'queued'
        }
      }, [question('old-question', oldId, 1), {id:'old-answer',role:'user',text:envelope(oldId, '第一行'),createdAt:2},
        question('new-question', id, 3)], id)
      await page.tap(row(root, 'Codex', sessionId))
      const card = '[data-message-id="new-question"] form[aria-label="Codex 异步提问"]'
      const status = id => '[data-message-id="' + id + '"] .codex-question-summary [role=status]'
      const queued = () => page.waitForFunction(selector => document.querySelector(selector)?.textContent === '回答已排队，等待原 Codex 窗口接收', {}, status('new-question'))
      const remove = '.codex-queue-actions button[aria-label="删除排队消息"]'
      await queued()
      assert.equal(await page.$(card), null, 'reopening a queued question must not offer to send it again')
      assert.equal(await page.$('.codex-queue-actions button[aria-label="编辑消息"]'), null)
      await page.tap(remove)
      await page.waitForSelector(card, {visible:true})
      assert.equal(await page.$eval(status('old-question'), el => el.textContent), 'Codex 已收到回答')
      const composer = '[data-testid=composer-input]'
      await page.type(composer, '稍后发送的草稿')
      await page.type(card + ' textarea', answer)
      await page.tap(card + ' button[type=submit]')
      await queued()
      assert.deepEqual(await page.evaluate(() => window.asyncReplies), [{sessionId, text:envelope(id, answer)}])
      await page.waitForFunction(() => document.querySelector('.codex-queue-text')?.textContent === '看到模糊的是哪一行？\n会话标题')
      await page.tap(remove)
      await page.waitForSelector(card, {visible:true})
      assert.equal(await page.$eval(card + ' textarea', el => el.value), answer)
      const longAnswer = answer + 'abc'.repeat(180)
      await page.focus(card + ' textarea')
      await page.$eval(card + ' textarea', el => el.setSelectionRange(el.value.length, el.value.length))
      await page.type(card + ' textarea', 'abc'.repeat(180))
      await page.tap(card + ' button[type=submit]')
      await page.waitForFunction(() => document.querySelectorAll('.codex-queue-item').length === 2)
      await queued()
      await page.tap('.codex-queue-item:nth-child(2) button[aria-label="删除排队消息"]')
      await page.waitForFunction(() => document.querySelectorAll('.codex-queue-item').length === 1)
      await queued()
      await page.tap(remove)
      await page.waitForSelector(card, {visible:true})
      assert.equal(await page.$eval(card + ' textarea', el => el.value), longAnswer)
      await page.tap(card + ' button[type=submit]')
      await page.waitForFunction(() => document.querySelectorAll('.codex-queue-item').length === 2)
      await page.evaluate(() => { window.consumedBeforeDelete = true })
      await page.tap(remove)
      const submitted = () => page.waitForFunction(selector => document.querySelector(selector)?.textContent === '回答已提交，等待 Codex 确认', {}, status('new-question'))
      await submitted()
      assert.equal(await page.$(card), null, 'a raced deletion cannot reopen a consumed answer')
      await page.tap('[data-message-id="new-question"] .codex-question-summary button')
      await page.waitForSelector(card, {visible:true})
      assert.equal(await page.$eval(card + ' textarea', el => el.value), longAnswer)
      await page.evaluate(sessionId => window.consumeAnswers(sessionId), sessionId)
      await page.tap(card + ' button[type=submit]')
      await page.waitForFunction(() => document.querySelectorAll('.codex-queue-item').length === 2)
      await queued()
      await page.evaluate(sessionId => window.consumeAnswers(sessionId), sessionId)
      await submitted()
      assert.equal(await page.$(card), null, 'consumption must wait for history even when the queue is empty')
      await page.evaluate((sessionId, text) => window.__dshClient.emit({type:'message/added',sessionId,
        message:{id:'native-answer',role:'user',text,createdAt:4}}), sessionId, envelope(id, longAnswer))
      await page.waitForFunction(selector => document.querySelector(selector)?.textContent === 'Codex 已收到回答', {}, status('new-question'))
      assert.equal(await page.$eval(composer, el => el.value), '稍后发送的草稿')
      assert.equal(await page.$('form[aria-label="Codex 异步提问"]'), null)
    } finally { await ctx.close() }
  })

  await check('DSH / shows the default and lets the user repair an unavailable model route', async () => {
    for (const mobile of [false, true]) {
      const {ctx, page, root} = await prepare(browser, mobile, 'ready', false, () => {
        const client = window.__dshClient
        const current = {provider:'deepseek-official', model:'deepseek-flash'}
        window.modelSelections = []
        client.sessionModels = async () => ({
          current, routable:true, usesDefault:true,
          groups:[{id:current.provider, name:'DeepSeek API', models:[{id:current.model, name:'Flash'}]}],
        })
        client.selectModel = async (sessionId, selection) => {
          window.modelSelections.push({sessionId, ...selection})
          return selection
        }
      })
      try {
        await page.click(row(root, 'DSH', 's-1'))
        const trigger = '[data-testid="composer-model"]'
        const option = '[data-model-id="deepseek-flash"]'
        await page.waitForFunction(selector => document.querySelector(selector)?.textContent.includes('Flash'), {}, trigger)
        await page.click(trigger)
        await page.waitForSelector(option + '[aria-checked="true"]', {visible:true})
        await page.evaluate(() => window.__dshClient.emit({type:'session/model', sessionId:'s-1',
          current:{provider:'deepseek', model:'deepseek-flash'}}))
        await page.waitForSelector('[data-testid="unavailable-harness-model"]', {visible:true})
        assert.equal(await page.$eval(option, el => el.getAttribute('aria-checked')), 'false')
        assert.deepEqual(await page.evaluate(() => window.modelSelections), [])
        await page.click(option)
        await page.waitForSelector(option, {hidden:true})
        assert.deepEqual(await page.evaluate(() => window.modelSelections), [
          {sessionId:'s-1',provider:'deepseek-official',model:'deepseek-flash'},
        ])
        assert.equal(await page.$eval(trigger, el => el.textContent), 'Flash')
      } finally { await ctx.close() }
    }
  })

  await check('Desktop / Codex shows an unlisted live model while history and the option catalog are still loading', async () => {
    const { ctx, page, root } = await prepare(browser, false)
    try {
      await page.evaluate(() => {
        const client = window.__dshClient
        client.history = async () => new Promise(resolve => { window.finishLongHistory = () => resolve([]) })
        const current = { provider: 'codex', model: 'runtime-only', reasoningEffort: 'extended' }
        const ready = new Promise(resolve => { window.finishModelList = resolve })
        client.sessionModels = async (_id, options) => {
          options?.onSnapshot?.({ current, routable: false, groups: [] })
          await ready
          return { current, routable: true, groups: [{ id: 'codex', name: 'Codex', models: [{ id: 'listed', name: 'Listed' }] }] }
        }
      })
      await page.click(row(root, 'Codex', 'codex:review-1'))
      const trigger = '[data-testid="composer-model"]'
      await page.waitForFunction(selector => document.querySelector(selector)?.textContent.includes('runtime-only') &&
        typeof window.finishLongHistory === 'function', {}, trigger)
      await page.click(trigger)
      const current = '[data-testid="current-codex-model"]'
      await page.waitForSelector(current, { visible: true })
      assert.match(await page.$eval(current, el => el.textContent), /runtime-only.*extended/)
      await page.evaluate(() => window.finishModelList())
      await page.waitForSelector('[data-model-id="listed"]', { visible: true })
      assert.equal(await page.$$eval('[data-testid="model-option"]', items => items.length), 1)
      assert.equal(await page.$('[data-model-id="runtime-only"]'), null)
      assert.equal(await page.$eval(current, el => el.closest('button')), null)
      await page.evaluate(() => {
        window.finishLongHistory()
        window.__dshClient.emit({ type: 'session/model', sessionId: 'codex:review-1', current: { provider: 'codex', model: 'listed' } })
      })
      await page.waitForSelector(current, { hidden: true })
      assert.equal(await page.$eval('[data-model-id="listed"]', el => el.getAttribute('aria-checked')), 'true')
    } finally { await ctx.close() }
  })

  await check('Desktop / both Codex model menus refresh an expired catalog without clearing the options', async () => {
    const { ctx, page, root } = await prepare(browser, false)
    try {
      await page.evaluate(() => {
        let snapshot = {
          current: { provider: 'codex', model: 'base' }, routable: true, refreshAfter: 0,
          groups: [{ id: 'codex', name: 'Codex', models: [{ id: 'base', name: 'Base' }] }],
        }
        let first = true
        window.__dshClient.sessionModels = async (_id, options) => {
          options.onSnapshot(snapshot)
          if (first) { first = false; return snapshot }
          const id = await new Promise(resolve => { window.releaseCatalog = resolve })
          delete window.releaseCatalog
          const group = snapshot.groups[0]
          snapshot = { ...snapshot, groups: [{ ...group, models: [...group.models, { id, name: id }] }] }
          return snapshot
        }
      })
      await page.click(row(root, 'Codex', 'codex:review-1'))
      const button = '[data-testid="composer-model"]'
      await page.waitForSelector(button + ' ::-p-text(Base)')
      for (const [old, next] of [['base', 'updated'], ['updated', 'newest']]) {
        if (old === 'base') await page.click(button)
        else {
          await page.click('[data-testid="composer-plus"]')
          await page.click('[data-testid="menu-model"]')
        }
        await page.waitForFunction(() => typeof window.releaseCatalog === 'function')
        await page.waitForSelector('[data-model-id="' + old + '"]', { visible: true })
        await page.evaluate(id => window.releaseCatalog(id), next)
        await page.waitForSelector('[data-model-id="' + next + '"]', { visible: true })
        await page.keyboard.press('Escape')
        await page.click('[data-testid="composer-input"]')
      }
    } finally { await ctx.close() }
  })

  const modelPhone = await prepare(browser, true)
  await check('Mobile / a loading model catalog keeps its dismiss button in place and scrolls to the last option', async () => {
    const { page, root } = modelPhone
    await page.setViewport({ width: 320, height: 700, isMobile: true, hasTouch: true })
    await page.evaluate(() => {
      const client = window.__dshClient
      const options = Array.from({ length: 18 }, (_, i) => ({ id: 'm' + i, name: 'Model ' + (i + 1) }))
      options[17].reasoning = { defaultEffort:'low', efforts:[{id:'low',name:'low'}, {id:'high',name:'high'}] }
      options[17].serviceTiers = [{id:'priority', name:'Fast', description:'1.5x speed'}]
      client.history = async () => []
      let current = { provider: 'codex', model: options[0].id }
      const ready = new Promise(resolve => { window.releaseModelCatalog = resolve })
      client.sessionUsage = async () => {
        await ready
        return { totalTokens: 1000, cacheHitPercent: 98 }
      }
      client.sessionModels = async () => {
        await ready
        return { current, groups: [{ id: 'codex', name: 'Codex', models: options }], routable: true }
      }
      window.modelSelections = []
      client.selectModel = async (sessionId, selection) => {
        window.modelSelections.push({sessionId, ...selection})
        return current = selection
      }
    })
    await page.tap(row(root, 'Codex', 'codex:review-1'))
    const trigger = '[data-testid="composer-model"]'
    await page.waitForSelector(trigger, {visible: true})
    await page.tap(trigger)
    const menu = '.composer-pop[data-kind="models"]'
    const last = menu + ' [data-model-id="m17"]'
    await page.waitForSelector(menu + ' .pop-loading', {visible: true})
    const close = menu + ' [aria-label="关闭"]'
    const closeY = () => page.$eval(close, el => el.getBoundingClientRect().y)
    const beforeCatalog = await closeY()
    await page.evaluate(() => window.releaseModelCatalog())
    await page.waitForSelector(last)
    assert.ok(Math.abs(await closeY() - beforeCatalog) <= 1, 'Loading the model list must keep its close button under the finger')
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
    await page.waitForSelector('.chat-empty [data-testid="chat-usage-trigger"]', { visible: true })
  })
  await check('Mobile / tapping Fast at 1.5× and Standard preserves the selected model and reasoning effort', async () => {
    const { page } = modelPhone
    const trigger = '[data-testid="composer-model"]'
    const menu = '.composer-pop[data-kind="models"]'
    async function openOption(name) {
      await page.tap(trigger)
      return page.waitForSelector(menu + ' ::-p-text(' + name + ')', {visible:true})
    }
    const high = await openOption('high')
    await high.tap()
    await page.waitForSelector(menu, {hidden:true})
    const fast = await openOption('快速')
    assert.equal(await fast.evaluate(el => el.closest('button').querySelector('.pop-item-sub').textContent), '1.5× 速度')
    await fast.tap()
    await page.waitForFunction(selector => document.querySelector(selector)?.textContent.includes('快速'), {}, trigger)
    const standard = await openOption('标准')
    const selectedFast = await page.waitForSelector(menu + ' ::-p-text(快速)')
    assert.equal(await selectedFast.evaluate(el => el.closest('button').getAttribute('aria-checked')), 'true')
    await standard.tap()
    await page.waitForFunction(selector => !document.querySelector(selector)?.textContent.includes('快速'), {}, trigger)
    const choice = {sessionId:'codex:review-1', provider:'codex', model:'m17', reasoningEffort:'high'}
    assert.deepEqual(await page.evaluate(() => window.modelSelections.slice(-2)), [
      {...choice, serviceTier:'priority'}, {...choice, serviceTier:null},
    ])
    const selectedStandard = await openOption('标准')
    assert.equal(await selectedStandard.evaluate(el => el.closest('button').getAttribute('aria-checked')), 'true')
  })
  await modelPhone.ctx.close()

  await check('Mobile / DSH waits for the writer, preserves drafts on cancel, and accepts follow-ups during a turn', async () => {
    const { ctx, page, root } = await prepare(browser, true)
    const input = '[data-testid="composer-input"]'
    const send = '[data-testid="composer-send"]'
    const cancelWait = '[data-testid="cancel-writer-wait"]'
    try {
      await page.tap(row(root, 'DSH', 's-1'))
      await page.waitForSelector(input)
      await page.evaluate(() => {
        const client = window.__dshClient
        window.harnessMessages = []
        client.cancel = () => { throw new Error('Cancelling a wait must not stop the turn') }
        client.forkSession = async () => { throw new Error('Cancelling a wait must not create a branch') }
        client.prompt = async (_id, text, _images, options) => {
          if (!window.harnessReleased) {
            options.onWriterWait()
            await new Promise((resolve, reject) => {
              window.releaseHarness = resolve
              options.signal.addEventListener('abort', () => reject(new DOMException('Cancelled', 'AbortError')), { once: true })
            })
          }
          window.harnessMessages.push(text)
        }
      })
      await page.type(input, 'draft for DSH')
      await page.waitForSelector(send + ':enabled', {visible: true})
      await page.tap(send)
      await page.waitForSelector(cancelWait, {visible: true})
      assert.equal(await page.$('[data-testid="composer-stop"]'), null)
      assert.match(await page.$eval('.writer-notice-copy', node => node.textContent), /原 DSH 进程.*自动重试.*最近完成的一轮/)
      assert.equal(await page.$eval('.fork-session:enabled', node => node.textContent), '带草稿创建分支')
      assert.equal(await page.$eval(input, node => node.value), 'draft for DSH')
      await page.tap(cancelWait)
      await page.waitForSelector(send + '[data-state="retry"]:enabled')
      assert.match(await page.$eval('.writer-notice-copy', node => node.textContent), /已停止等待.*草稿已保留/)
      assert.ok(await page.$('.fork-session:enabled'))
      assert.deepEqual(await page.evaluate(() => window.harnessMessages), [])
      await page.tap(send)
      await page.waitForSelector(cancelWait, {visible: true})
      await page.evaluate(() => { window.harnessReleased = true; window.releaseHarness() })
      await page.waitForFunction(css => document.querySelector(css)?.value === '', {}, input)
      await page.waitForSelector('[data-testid="writer-notice"]', {hidden:true})
      await page.evaluate(() => window.__dshClient.emit({type:'session/updated', sessionId:'s-1', running:true}))
      await page.type(input, 'next DSH turn')
      await page.waitForSelector(send + '[aria-label="排队发送"]:enabled')
      await page.tap(send)
      await page.waitForFunction(css => document.querySelector(css)?.value === '', {}, input)
      assert.deepEqual(await page.evaluate(() => window.harnessMessages), ['draft for DSH', 'next DSH turn'])
    } finally { await ctx.close() }
  })

  await check('Mobile / DSH branches only after a confirmed refusal and carries the unsent text and image', async () => {
    const { ctx, page, root } = await prepare(browser, true)
    const input = '[data-testid="composer-input"]'
    const send = '[data-testid="composer-send"]:enabled'
    const image = '[data-testid="composer-image-preview"]'
    const fork = '.fork-session:enabled'
    try {
      await page.setViewport({width:320, height:680, isMobile:true, hasTouch:true})
      await page.evaluate(() => {
        const client = window.__dshClient
        window.forks = []
        window.dshAttempts = []
        client.forkSession = async id => { window.forks.push(id); return 's-3' }
        client.prompt = async (id, text, images, options) => {
          window.dshAttempts.push([id, text, images?.[0]?.name ?? null])
          options.onWriterWait()
          await new Promise((resolve, reject) => {
            window.finishRetry = outcome => {
              if (!options.signal.aborted) throw new Error('Fork did not cancel the wait')
              if (outcome === 'accepted') resolve()
              else reject(Object.assign(new Error(outcome), {code:outcome}))
            }
          })
        }
      })
      await page.tap(row(root, 'DSH', 's-1'))
      await page.waitForSelector(input)
      await page.type(input, 'first')
      const requestFork = async outcome => {
        await page.waitForSelector(send, {visible:true})
        await page.tap(send)
        await page.waitForSelector(fork, {visible:true})
        assert.ok(await page.$eval(fork, el => {
          const box = el.getBoundingClientRect()
          return box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight && box.height >= 44
        }))
        await page.tap(fork)
        await page.waitForSelector('[data-testid="cancel-writer-wait"]:disabled')
        assert.deepEqual(await page.evaluate(() => window.forks), [])
        await page.evaluate(result => window.finishRetry(result), outcome)
      }
      await requestFork('RPC_TIMEOUT')
      await page.waitForSelector(send, {visible:true})
      assert.equal(await page.$eval(input, node => node.value), 'first')
      await requestFork('accepted')
      await page.waitForFunction(css => document.querySelector(css)?.value === '', {}, input)
      assert.deepEqual(await page.evaluate(() => window.forks), [])
      await page.type(input, 'unsent')
      await page.$eval('[data-testid="composer-image-input"]', el => {
        const transfer = new DataTransfer()
        const pixel = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='), c => c.charCodeAt(0))
        transfer.items.add(new File([pixel], 'draft.png', {type:'image/png'}))
        el.files = transfer.files
        el.dispatchEvent(new Event('change', {bubbles:true}))
      })
      await page.waitForSelector(image)
      await requestFork('session/writer-held')
      await page.waitForFunction(() => document.querySelector('.topbar-chat')?.textContent.includes('H other'))
      await page.waitForSelector(send, {visible:true})
      assert.equal(await page.$eval(input, node => node.value), 'unsent')
      assert.ok(await page.$(image))
      assert.deepEqual(await page.evaluate(() => window.forks), ['s-1'])
      assert.deepEqual(await page.evaluate(() => window.dshAttempts), [
        ['s-1','first',null], ['s-1','first',null], ['s-1','unsent','draft.png'],
      ])
    } finally { await ctx.close() }
  })

  await check('Mobile / revisiting the same DSH chat or editing a draft invalidates a delayed fork', async () => {
    const { ctx, page, root } = await prepare(browser, true)
    const input = '[data-testid="composer-input"]'
    const original = row(root, 'DSH', 's-1')
    const fork = '.fork-session:enabled'
    try {
      await page.evaluate(() => {
        const client = window.__dshClient
        window.dshSends = 0
        client.prompt = async () => {
          window.dshSends++
          throw Object.assign(new Error('held'), {code:'session/writer-held'})
        }
        client.forkSession = async () => new Promise(resolve => {
          window.finishFork = () => { delete window.finishFork; resolve('s-3') }
        })
      })
      const startFork = async () => {
        await page.waitForSelector(fork, {visible:true})
        await page.tap(fork)
        await page.waitForFunction(() => typeof window.finishFork === 'function')
      }
      await page.tap(original)
      await page.waitForSelector(input, {visible:true})
      await page.type(input, 'keep')
      await page.waitForSelector('[data-testid="composer-send"]:enabled')
      await page.tap('[data-testid="composer-send"]')
      await startFork()
      await page.tap('[data-testid="back-button"]')
      await page.waitForSelector(original, {visible:true})
      await page.tap(original)
      await page.waitForSelector(fork, {visible:true})
      await page.evaluate(async () => {
        window.finishFork()
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      })
      assert.match(await page.$eval('[data-testid="chat-header"]', el => el.textContent), /H shared/)
      assert.equal(await page.$eval(input, el => el.value), 'keep')
      await startFork()
      await page.focus(input)
      await page.keyboard.press('End')
      await page.keyboard.type(' edited')
      await page.evaluate(() => window.finishFork())
      await page.waitForFunction(() => document.querySelector('[data-testid="composer-toast"]')?.textContent.includes('未移动草稿'))
      assert.match(await page.$eval('[data-testid="chat-header"]', el => el.textContent), /H shared/)
      assert.equal(await page.$eval(input, el => el.value), 'keep edited')
      assert.equal(await page.evaluate(() => window.dshSends), 1)
    } finally { await ctx.close() }
  })

  await check('Desktop / switching DSH sessions invalidates a pending branch without losing the draft', async () => {
    const { ctx, page, root } = await prepare(browser, false)
    const input = '[data-testid="composer-input"]'
    const send = '[data-testid="composer-send"]:enabled'
    try {
      await page.evaluate(() => {
        const client = window.__dshClient
        window.forks = []
        client.forkSession = async id => { window.forks.push(id); return 's-3' }
        client.prompt = async (_id, _text, _images, options) => {
          options.onWriterWait()
          await new Promise((_, reject) => {
            window.rejectRetry = () => reject(Object.assign(new Error('held'), {code:'session/writer-held'}))
          })
        }
      })
      const open = async (id, title) => {
        await page.click(row(root, 'DSH', id))
        await page.waitForFunction(text => document.querySelector('[data-testid="chat-header"]')?.textContent.includes(text), {}, title)
      }
      await open('s-1', 'H shared')
      await page.type(input, 'keep on original')
      await page.waitForSelector(send)
      await page.click(send)
      await page.waitForSelector('.fork-session:enabled')
      await page.click('.fork-session')
      await page.waitForSelector('[data-testid="cancel-writer-wait"]:disabled')
      await open('s-3', 'H other')
      await page.evaluate(() => window.rejectRetry())
      await open('s-1', 'H shared')
      await page.waitForSelector(send)
      assert.equal(await page.$eval(input, node => node.value), 'keep on original')
      assert.deepEqual(await page.evaluate(() => window.forks), [])
      assert.equal(await page.$('.fork-session'), null)
    } finally { await ctx.close() }
  })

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
  await check('Mobile / automatic Enter, image queue receipts and manual release on the original thread', () => checkInputHandoff(browser, true))
  await check('Mobile / a failed Codex turn shows one quota notice and leaves stop mode', () => checkCodexLimitNotice(phoneChat.page))
  await check('Mobile / one usage action follows the latest reply and opens session, Token and context details', async () => {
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
    assert.ok(await page.evaluate(() => Math.abs(document.querySelector('.shell').getBoundingClientRect().bottom -
      document.querySelector('.composer').getBoundingClientRect().bottom) <= 5))
    await page.$eval(input, el => el.blur())
    await page.waitForFunction(() => Math.abs(document.querySelector('.shell').getBoundingClientRect().bottom - innerHeight) <= 1)
    for (const [trigger, panel] of [
      ['[data-testid="chat-usage-trigger"]', '[data-testid="stats-session-popover"]'],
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
    assert.equal(await page.evaluate(() => document.documentElement.hasAttribute('data-keyboard-open')), false)
    await page.evaluate(() => {
      for (const key of ['scale', 'height', 'offsetTop']) delete visualViewport[key]
      visualViewport.dispatchEvent(new Event('resize'))
    })
    await page.waitForFunction(() => Math.abs(document.querySelector('.shell').getBoundingClientRect().bottom - innerHeight) <= 1)
  })
  await check('Mobile / the iPhone keyboard keeps the latest reply and a compact composer above its inset',
    () => verifyMobileKeyboard(phoneChat.page))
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
  await check('Desktop / shared reading column and attachment row fit both wide and narrow workspaces', async () => {
    const { ctx, page, root } = await prepare(browser, false)
    try {
      await page.evaluate(() => {
        const uri = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aB7sAAAAASUVORK5CYII='
        window.__dshClient.history = async () => [
          { id: 'wide-question', role: 'user', text: '请比较这两张图片', createdAt: 1,
            attachments: ['one.png', 'two.png'].map(name => ({ name, uri })) },
          { id: 'wide-answer', role: 'assistant', text: '## 总结\n\n两张图片展示了同一条对话。', createdAt: 2 },
        ]
      })
      await page.click(row(root, 'Codex', 'codex:review-1'))
      await page.waitForSelector('[data-message-id="wide-answer"] .md p', { visible: true })
      for (const width of [1440, 720]) {
        await page.setViewport({ width, height: 900 })
        await page.waitForFunction(() => {
          const rect = selector => document.querySelector(selector)?.getBoundingClientRect()
          const [first, second] = [...document.querySelectorAll('[data-message-id="wide-question"] img')].map(img => img.getBoundingClientRect())
          const copy = rect('.user-message-text')
          const reply = rect('[data-message-id="wide-answer"] .md')
          const input = rect('.composer')
          return first?.width > 0 && second?.width > 0 && Math.abs(first.top - second.top) < 1
            && first.right <= second.left && second.bottom <= copy.top
            && Math.abs(reply.left - input.left) <= 1 && Math.abs(reply.right - input.right) <= 1
            && input.width <= 740 && document.documentElement.scrollWidth === innerWidth
        })
      }
      await page.click('[data-message-id="wide-question"] img[alt="two.png"]')
      await page.waitForSelector('dialog[open]', { visible: true })
      await page.keyboard.press('Escape')
      await page.waitForSelector('dialog[open]', { hidden: true })
    } finally { await ctx.close() }
  })
  await check('Privacy / external images wait for a per-session choice and keep the conversation URL private', async () => {
    const { ctx, page, root } = await prepare(browser, false)
    try {
      const requests = []
      const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aB7sAAAAASUVORK5CYII=', 'base64')
      await page.setRequestInterception(true)
      page.on('request', request => {
        const target = new URL(request.url())
        if (target.hostname === 'media.example.invalid') {
          const firstFailure = target.pathname === '/second' && !requests.some(item => item.path === '/second')
          requests.push({ path: target.pathname, referrer: request.headers().referer ?? '' })
          void request.respond({ status: firstFailure ? 503 : 200, contentType: 'image/png',
            body: firstFailure ? '' : png, headers: { 'cache-control': 'no-store' } })
        } else if (target.origin === new URL(url).origin || ['blob:', 'data:'].includes(target.protocol)) {
          void request.continue()
        } else void request.abort()
      })
      await page.evaluate(() => {
        const text = [
          '![日程图](https://media.example.invalid/first?size=1)',
          '[![笔记](https://media.example.invalid/second)](https://docs.example.invalid/guide)',
          '[无效地址](https://reader@example.invalid/file)',
          '![不可用](https://reader@media.example.invalid/unavailable)',
          '[工作区文档](./notes.md)',
        ].join('\n\n')
        window.__dshClient.history = async id => [{ id: 'private-image', role: 'assistant', text: id + '\n\n' + text, createdAt: 1 }]
      })
      await page.click(row(root, 'Codex', 'codex:review-1'))
      const reply = '[data-message-id="private-image"] .md'
      const load = reply + ' [data-testid="load-external-image"]'
      await page.waitForSelector(reply + ' [data-testid="file-ref"]')
      assert.equal(await page.$(reply + ' img'), null, 'reading the conversation must not request external images')
      assert.deepEqual(requests, [])
      assert.equal(await page.$$eval(load, els => els.length), 2)
      assert.match(await page.$eval(load, el => el.textContent), /https:\/\/media\.example\.invalid/)
      assert.equal(await page.$(reply + ' a button'), null)
      assert.deepEqual(await page.$$eval(reply + ' a', els => els.map(el => [el.href, el.rel])), [
        ['https://docs.example.invalid/guide', 'noreferrer noopener'],
      ])
      await page.focus(load)
      await page.keyboard.press('Enter')
      await page.waitForFunction(selector => document.querySelector(selector + ' img')?.naturalWidth === 1, {}, reply)
      assert.deepEqual(requests, [{ path: '/first', referrer: '' }])
      assert.equal(await page.$$eval(load, els => els.length), 1)
      await page.click(row(root, 'Codex', 'codex:other'))
      await page.waitForFunction(selector => document.querySelector(selector)?.textContent.includes('codex:other'), {}, reply)
      assert.equal(await page.$$eval(load, els => els.length), 2, 'another session must not inherit image access')
      assert.equal(requests.length, 1)
      const second = await page.$$(load)
      await second[1].click()
      await page.waitForFunction(selector => [...document.querySelectorAll(selector)].some(el => el.textContent.includes('重试')), {}, load)
      assert.deepEqual(requests.map(item => item.path), ['/first', '/second'])
      await (await page.$$(load))[1].click()
      await page.waitForFunction(selector => document.querySelector(selector + ' img')?.naturalWidth === 1, {}, reply)
      assert.deepEqual(requests.slice(1), Array(2).fill({ path: '/second', referrer: '' }))
      assert.equal(await page.$$eval(load, els => els.length), 1)
    } finally { await ctx.close() }
  })
  await check('Mobile / Chinese Markdown keeps readable gutters and long code scrolls inside the reply', async () => {
    const { ctx, page, root } = await prepare(browser, true)
    try {
      await page.evaluate(() => {
        const text = ['## 会话设置', '', '点**「设置 → 客户端连接」**后继续。', '',
          '- 查看当前设备和最近的连接记录。', '', '```text', 'abcdef'.repeat(60), '```'].join('\n')
        window.__dshClient.history = async () => [{ id: 'reading-example', role: 'assistant', text, createdAt: 1 }]
      })
      await page.tap(row(root, 'Codex', 'codex:review-1'))
      const reply = '[data-message-id="reading-example"] .md'
      await page.waitForSelector(reply + ' strong')
      assert.equal(await page.$eval(reply + ' strong', el => el.textContent), '「设置 → 客户端连接」')
      assert.equal(await page.$eval(reply + ' p', el => el.textContent), '点「设置 → 客户端连接」后继续。')
      for (const width of [320, 393, 430]) {
        await page.setViewport({ width, height: 852, isMobile: true, hasTouch: true })
        await page.waitForFunction(selector => {
          const md = document.querySelector(selector)
          const font = parseFloat(getComputedStyle(md.querySelector('p')).fontSize)
          const rect = md.getBoundingClientRect()
          const pre = md.querySelector('pre')
          return font >= 18 && parseFloat(getComputedStyle(md.querySelector('h2')).fontSize) > font
            && rect.left >= 18 && innerWidth - rect.right >= 18
            && document.documentElement.scrollWidth === innerWidth
            && pre.scrollWidth > pre.clientWidth && pre.clientWidth <= rect.width + 1
        }, {}, reply)
      }
    } finally { await ctx.close() }
  })
  await check('Codex / history and live messages decode character references once and preserve code', async () => {
    const { ctx, page, root } = await prepare(browser, false)
    try {
      const source = '提示&#x20;\n未打开 XW Code &amp; 按钮。示例 `&#x20;`，原文 &amp;lt;。'
      const expected = '提示 \n未打开 XW Code & 按钮。示例 `&#x20;`，原文 &lt;。'
      await page.evaluate(text => {
        window.__dshClient.history = async () => [
          { id: 'entity-history', role: 'user', text, createdAt: 1 },
          { id: 'entity-answer', role: 'assistant', text: '提示&#x20;正常，示例 `&#x20;`。', createdAt: 2 },
        ]
      }, source)
      await page.click(row(root, 'Codex', 'codex:review-1'))
      const message = id => `[data-message-id="${id}"] .user-message-text`
      await page.waitForSelector(message('entity-history'))
      assert.equal(await page.$eval(message('entity-history'), el => el.textContent), expected)
      await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {
        configurable: true, value: {writeText: async text => { window.copiedMessage = text }},
      }))
      const history = '[data-message-id="entity-history"]'
      assert.equal(await page.$eval(history + ' time', el => el.dateTime), new Date(1).toISOString())
      await page.click(history + ' button[aria-label="复制消息"]')
      await page.waitForSelector(history + ' [role="status"]', { visible: true })
      assert.equal(await page.evaluate(() => window.copiedMessage), expected)
      assert.equal(await page.$eval('[data-message-id="entity-answer"] .md p', el => el.textContent), '提示 正常，示例 &#x20;。')
      await page.evaluate(text => window.__dshClient.emit({
        type: 'message/updated', sessionId: 'codex:review-1',
        message: { id: 'entity-live', role: 'user', text, createdAt: 3 },
      }), source)
      await page.waitForSelector(message('entity-live'))
      assert.equal(await page.$eval(message('entity-live'), el => el.textContent), expected)
      assert.equal(await page.$eval('[data-message-id="entity-live"] time', el => el.dateTime), new Date(3).toISOString())
    } finally { await ctx.close() }
  })
  await check('Mobile / saved Codex dialog replies show the question and answer inside the message', async () => {
    const { ctx, page, root } = await prepare(browser, true)
    try {
      await page.evaluate(() => {
        const reply = { questionItemId:'legacy-question', question:'如何处理这次发送？', answer:'先排队\n下一轮继续。' }
        window.__dshClient.history = async () => [{
          id:'dialog-reply', role:'user', createdAt:1,
          text:'<send_user_message_question_reply>\n' + JSON.stringify(reply) + '\n</send_user_message_question_reply>',
        }]
      })
      await page.click(row(root, 'Codex', 'codex:review-1'))
      const selector = '[data-message-id="dialog-reply"] dl'
      await page.waitForSelector(selector, {visible:true})
      const rendered = await page.$eval(selector, el => ({
        question:el.querySelector('dt').textContent,
        answer:el.querySelector('dd').textContent,
        fits:el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth,
      }))
      assert.deepEqual(rendered, {question:'如何处理这次发送？', answer:'先排队\n下一轮继续。', fits:true})
      const footer = '[data-message-id="dialog-reply"] .user-message-actions'
      await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {
        configurable: true, value: {writeText: async text => { window.copiedMessage = text }},
      }))
      await page.tap(footer + ' button')
      assert.equal(await page.evaluate(() => window.copiedMessage), rendered.question + '\n' + rendered.answer)
      // A fractional translation during msg-in can round a 44px rectangle
      // down to 43.99998px. Check the final bounds of the touch target.
      await page.$eval('[data-message-id="dialog-reply"]', el =>
        Promise.all(el.getAnimations().map(animation => animation.finished)))
      assert.equal(await page.$eval(footer, el => {
        const button = el.querySelector('button').getBoundingClientRect()
        return el.querySelector('time').getBoundingClientRect().right < button.left && button.right <= innerWidth
          && button.height >= 44 && button.top >= el.previousElementSibling.getBoundingClientRect().bottom
      }), true)
    } finally { await ctx.close() }
  })
  await check('Mobile / scrolling loads history images and both file previews support touch dismissal', async () => {
    const { ctx, page, root } = await prepare(browser, true)
    try {
      await page.evaluate(() => {
        const client = window.__dshClient
        const paragraphs = Array.from({ length: 60 }, (_, i) => '历史段落 ' + i).join('\n\n')
        client.history = async () => [
          { id: 'prompt', role: 'user', text: '查看历史', createdAt: 1 },
          { id: 'answer', role: 'assistant', text: [paragraphs, '![附件](middle.png)', '[文件](./notes.md)', paragraphs].join('\n\n'), createdAt: 2 },
        ]
        window.imageReads = []
        client.readFile = async (_id, path) => {
          if (path.endsWith('notes.md')) return { path, offset: 0, eof: true, data: btoa('sample document') }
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
      const close = '[data-testid="file-preview-close"]'
      await page.tap('[data-testid="local-image"][data-path="middle.png"]')
      await page.waitForSelector('dialog:modal .file-preview-image', { visible: true })
      const touchTarget = await page.$eval(close, el => [el.offsetWidth, el.offsetHeight])
      assert.ok(touchTarget.every(size => size >= 44), 'Preview close target: ' + touchTarget.join('×'))
      await page.tap(close)
      await page.waitForSelector('[data-testid="file-preview"]', { hidden: true })
      await page.tap('[data-testid="file-ref"][data-path$="notes.md"]')
      await page.waitForSelector('[data-testid="file-preview-text"]', { visible: true })
      assert.equal(await page.$eval('[data-testid="file-preview-text"]', el => el.textContent), 'sample document')
      assert.equal(await page.evaluate(() => '__dshFileDebug' in window), false, 'loopback production views do not retain file path diagnostics')
      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="file-preview"]', { hidden: true })
    } finally {
      await ctx.close()
    }
  })
} finally {
  await browser?.close()
  await new Promise(resolve => server.close(resolve))
}
assert.ok(executed, 'No matching browser scenario')
assert.deepEqual([...unmatched], [], 'Unknown browser scenario filter')
if (failures.length) process.exitCode = 1
