// End-to-end browser test for the XW Code Web app.
//
//   APP_URL=http://localhost:8080 node scripts/e2e-app.mjs                    # real stack, desktop
//   APP_URL=http://localhost:8080 VIEWPORT=390x844 node scripts/e2e-app.mjs   # real stack, mobile
//   APP_URL=http://127.0.0.1:5173 MOCK=1 node scripts/e2e-app.mjs             # mock UI
//
// The real stack expects the app served same-origin with the Server (production
// container on :8080) or the Vite dev server with its Origin-rewriting proxy.
import fs from 'node:fs/promises'
import path from 'node:path'
import puppeteer from 'puppeteer-core'
import { verifyChatScrollNavigation } from './chat-scroll-navigation.mjs'

const APP = process.env.APP_URL ?? 'http://127.0.0.1:5173'
const MOCK = process.env.MOCK === '1'
const SEND = process.env.SEND === '1'
const VIEWPORT = (process.env.VIEWPORT ?? '1440x900').split('x').map(Number)
const SUFFIX = process.env.VIEWPORT === undefined ? '' : `-${VIEWPORT[0]}x${VIEWPORT[1]}`
const OUT = path.join(import.meta.dirname, '..', 'app', 'verify-e2e')
const CHROME = process.env.CHROME_PATH
const EMAIL = MOCK ? 'reader@example.test' : process.env.DSH_SERVER_ACCOUNT
const PASSWORD = MOCK ? 'mock-session-only' : process.env.DSH_SERVER_PASSWORD
if (!EMAIL || !PASSWORD) {
  console.error('missing DSH_SERVER_ACCOUNT / DSH_SERVER_PASSWORD (no default credentials are embedded)')
  process.exit(2)
}

await fs.mkdir(OUT, { recursive: true })
const apiCalls = []
const consoleErrors = []
const pageErrors = []
const sleep = ms => new Promise(r => setTimeout(r, ms))

const browser = await puppeteer.launch({
  ...(CHROME ? { executablePath: CHROME } : { channel: 'chrome' }),
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--window-size=1440,900'],
})
const page = await browser.newPage()
await page.setViewport({ width: VIEWPORT[0], height: VIEWPORT[1] })
const consoleNotes = []
page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 400)); else if (/frame transfer/i.test(m.text())) consoleNotes.push(m.text().slice(0, 600)) })
page.on('pageerror', e => pageErrors.push(String(e?.stack ?? e).slice(0, 1200)))
page.on('response', res => { if (res.url().includes('/api/')) apiCalls.push(`${res.status()} ${res.request().method()} ${res.url()}`) })

const shot = name => page.screenshot({ path: path.join(OUT, `${name}${SUFFIX}.png`) })
const text = () => page.evaluate(() => document.body.innerText.replace(/\s+/g, ' ').slice(0, 800))
const click = async selector => {
  const el = await page.$(selector)
  if (el === null) throw new Error(`missing element ${selector}`)
  await el.click()
}
const exists = async selector => (await page.$(selector)) !== null
const waitFor = async (selector, timeout = 30000) => page.waitForSelector(selector, { timeout })

async function verifyTurnDisclosure() {
  const turns = await page.$$('[data-testid="assistant-turn"]:has(button[data-testid="turn-status"][data-state="done"]):has([data-testid="turn-answer"]):has([data-testid="turn-activity"])')
  const turn = turns.at(-1)
  if (!turn) throw new Error('No completed answer with a work log to exercise')
  const status = await turn.$('button[data-testid="turn-status"]')
  const process = await turn.$('[data-testid="turn-process"]')
  const answer = await turn.$('[data-testid="turn-answer"]')
  const readAnswer = () => answer.$$eval('.md', nodes => nodes.map(node => {
    if (!node.checkVisibility()) return ''
    const body = node.cloneNode(true)
    // Inline media can finish loading independently of a work-log toggle.
    for (const media of body.querySelectorAll('[data-testid^="local-image"]')) media.remove()
    return body.textContent.trim()
  }))
  const original = await readAnswer()
  const clickInView = async control => {
    await control.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
    await page.waitForFunction(el => {
      const box = el.getBoundingClientRect()
      return el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
    }, {timeout: 5000}, control)
    await control.click()
  }
  const verify = async expanded => {
    await page.waitForFunction((status, process, answer, expanded) =>
      status.getAttribute('aria-expanded') === String(expanded) &&
      process.checkVisibility() === expanded && answer.checkVisibility(),
    { timeout: 5000 }, status, process, answer, expanded)
    if (Boolean(await process.$('[data-testid="turn-activity-item"]')) !== expanded) {
      throw new Error('Work log rows should mount only when the log is expanded')
    }
    const visibleText = await readAnswer()
    if (!visibleText.length || visibleText.some((text, i) => !text.trim() || text !== original[i]) || original.length !== visibleText.length) {
      throw new Error('The final answer changed or disappeared when toggling its work log')
    }
  }

  await verify(false)
  await clickInView(status)
  await verify(true)
  await shot('06b-activity-expanded')
  for (const [kind, name, detail] of [
    [':not([data-kind="reasoning"])', '06c-tool-detail', 'tool-card'],
    ['[data-kind="reasoning"]', '06d-reasoning-detail', 'reasoning-block'],
  ]) {
    const row = await process.$(`[data-testid="turn-activity-item"]${kind}`)
    if (!row) continue
    if (!await row.isVisible()) {
      const summary = await row.evaluateHandle(el => el.closest('details').querySelector('summary'))
      await clickInView(summary.asElement())
    }
    if (await row.evaluate(el => el.getAttribute('aria-expanded')) !== 'true') await clickInView(row)
    await page.waitForFunction((row, detail) =>
      row.getAttribute('aria-expanded') === 'true' &&
      row.closest('.activity-item').querySelector(`[data-testid="${detail}"]`)?.checkVisibility(),
    { timeout: 5000 }, row, detail)
    await shot(name)
  }
  await clickInView(status)
  await verify(false)
  await shot('06f-process-collapsed-answer-visible')
  console.log('Turn disclosure passed: the same final answer is visible before, during and after inspecting the work log.')
}

async function pickSession() {
  return page.evaluate(preferredId => {
    const items = [...document.querySelectorAll('[data-testid="session-item"]')].filter(el => el.checkVisibility())
    const picked = items.find(el => el.dataset.sessionId === preferredId)
      ?? items.find(el => !/Untitled|未命名/.test(el.textContent ?? ''))
      ?? items[0]
    picked?.click()
    return picked?.dataset.sessionId ?? null
  }, MOCK ? 's-1' : process.env.E2E_SESSION_ID)
}

try {
  console.log(`opening ${APP}${MOCK ? '/?mock=1' : '/'} ...`)
  await page.goto(`${APP}${MOCK ? '/?mock=1' : '/'}`, { waitUntil: 'networkidle2', timeout: 60000 })
  await sleep(1500)
  await shot('01-initial')

  if (await exists('[data-testid="login-email"]')) {
    await page.click('[data-testid="login-email"]', { clickCount: 3 })
    await page.type('[data-testid="login-email"]', EMAIL, { delay: 15 })
    await page.click('[data-testid="login-password"]', { clickCount: 3 })
    await page.type('[data-testid="login-password"]', PASSWORD, { delay: 15 })
    await shot('02-login-filled')
    await click('[data-testid="login-submit"]')
  }

  // Host picker appears when no host is selected yet.
  if (await page.waitForSelector('[data-testid="host-item"]', { timeout: 45000 }).catch(() => null)) {
    await shot('03-hosts')
    const host = await page.evaluate(() => {
      const items = [...document.querySelectorAll('[data-testid="host-item"]')]
      const online = items.find(el => el.dataset.online === 'true') ?? items[0]
      online?.click()
      return online?.dataset.hostId ?? null
    })
    console.log('picked host:', host)
  }

  // Sessions UI: mobile screens have sessions-screen/session-list; desktop has the sidebar.
  await waitFor('[data-testid="session-item"]', 45000)
  await sleep(2500)
  await shot('04-sessions')

  const ui = await page.evaluate(() => ({
    chips: document.querySelectorAll('[data-testid="host-chip"]').length,
    chipsRow: document.querySelector('[data-testid="chips"]') !== null,
    hostControls: [...document.querySelectorAll('[data-testid="host-menu"]')].filter(el => el.checkVisibility()).length,
    sessionsScreen: document.querySelector('[data-testid="sessions-screen"]') !== null,
    sessions: document.querySelectorAll('[data-testid="session-item"]').length,
    connection: document.querySelector('[data-testid="connection-state"]')?.textContent?.trim() ?? '',
  }))
  console.log('ui:', JSON.stringify(ui))
  if (ui.hostControls !== 1) throw new Error('Expected one visible host selector')
  if (ui.chipsRow || ui.chips) throw new Error('The mobile host scope must share the header picker')

  const accountButton = await page.evaluateHandle(() => [...document.querySelectorAll('[data-testid=account-menu]')].find(el => el.checkVisibility()))
  await accountButton.asElement().click()
  await page.locator('::-p-aria(关于 XW Code[role="menuitem"])').click()
  await waitFor('dialog.about-dialog:modal')
  await click('.about-dialog summary')
  const packageInfo = JSON.parse(await fs.readFile(path.join(import.meta.dirname, '../app/package.json'), 'utf8'))
  const aboutText = await page.$eval('.about-dialog', dialog => dialog.innerText)
  if (!aboutText.includes('网页版 v' + packageInfo.version) || !aboutText.includes('Permission is hereby granted')) throw new Error('About is missing version or license')
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => !document.querySelector('.about-dialog') && document.activeElement.matches('[data-testid=account-menu]'))

  // Host menu (multi-machine switching surface)
  await click('[data-testid="host-menu"]')
  await waitFor('[data-testid="host-item"]', 10000)
  await shot('05-host-menu')
  const hostMenuItems = await page.evaluate(() => document.querySelectorAll('[data-testid="host-item"]').length)
  console.log('host menu items:', hostMenuItems)
  await page.keyboard.press('Escape').catch(() => undefined)
  await page.mouse.click(8, 8).catch(() => undefined)
  await sleep(600)

  // Open a session with history.
  const sessionId = await pickSession()
  console.log('picked session:', sessionId)
  await sleep(4000)
  let messageCount = await page.evaluate(() => document.querySelectorAll('[data-testid="chat-message"]').length)
  for (let attempt = 0; attempt < 3 && messageCount === 0; attempt++) {
    await page.evaluate(() => {
      const items = [...document.querySelectorAll('[data-testid="session-item"]')]
      const next = items.find(el => !/Untitled|未命名/.test(el.textContent ?? ''))
      next?.click()
    })
    await sleep(3500)
    messageCount = await page.evaluate(() => document.querySelectorAll('[data-testid="chat-message"]').length)
  }
  await shot('06-chat')


  // Footer usage stats (tokens / cache / context / tok-s) and local file rendering.
  const usageStats = await page.evaluate(() => ({
    text: document.querySelector('[data-testid="composer-stats"]')?.textContent?.replace(/\s+/g, ' ').trim() ?? '',
    tokens: document.querySelector('[data-testid="stat-tokens"]')?.textContent?.trim() ?? '',
    cache: document.querySelector('[data-testid="stat-cache"]')?.textContent?.trim() ?? '',
    context: document.querySelector('[data-testid="stat-context"]')?.textContent?.trim() ?? '',
    tps: document.querySelector('[data-testid="stat-tps"]')?.textContent?.trim() ?? '',
  }))
  console.log('usage stats:', JSON.stringify(usageStats))
  const autolink = await page.evaluate(() => {
    const links = [...document.querySelectorAll('.md a[href*="localhost:8080"]')]
    const link = links.find(candidate => /localhost:8080/.test(candidate.textContent ?? ''))
    const strong = [...document.querySelectorAll('.md strong')].find(node => /展开对应回复/.test(node.textContent ?? ''))
    return {
      href: link?.getAttribute('href') ?? null,
      text: (link?.textContent ?? '').slice(0, 80),
      strong: strong !== undefined,
    }
  })
  console.log('autolink render:', JSON.stringify(autolink))
  const hasTrigger = (await page.$('[data-testid="stats-detail-trigger"]')) !== null
  if (hasTrigger) {
    await page.click('[data-testid="stats-detail-trigger"]')
    await sleep(500)
    const detail = await page.evaluate(() => {
      const pop = document.querySelector('[data-testid="stats-detail-popover"]')
      const trigger = document.querySelector('[data-testid="stats-detail-trigger"]')
      if (!pop || !trigger) return null
      const popRect = pop.getBoundingClientRect()
      const triggerRect = trigger.getBoundingClientRect()
      return {
        text: (pop.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 240),
        leftDelta: Math.round(popRect.left - triggerRect.left),
        placement: pop.getAttribute('data-placement') ?? '',
        verticalDelta: Math.round(
          (pop.getAttribute('data-placement') === 'bottom'
            ? popRect.top - triggerRect.bottom
            : triggerRect.top - popRect.bottom),
        ),
        width: Math.round(popRect.width),
      }
    })
    console.log('stats detail:', JSON.stringify(detail))
    await shot('06j-stats-detail')
    await page.keyboard.press('Escape')
  }
  const sessionTrigger = (await page.$('[data-testid="stats-session-trigger"]')) !== null
  if (sessionTrigger) {
    await page.click('[data-testid="stats-session-trigger"]')
    await sleep(500)
    const card = await page.evaluate(() => {
      const pop = document.querySelector('[data-testid="stats-session-popover"]')
      return pop ? (pop.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 240) : null
    })
    console.log('session stats card:', JSON.stringify(card))
    await shot('06k-session-stats')
    await page.keyboard.press('Escape')
  }
  const contextTrigger = (await page.$('[data-testid="stats-context-trigger"]')) !== null
  if (contextTrigger) {
    await page.click('[data-testid="stats-context-trigger"]')
    await page.waitForFunction(
      () => {
        const pop = document.querySelector('[data-testid="stats-context-popover"]')
        return pop !== null && pop.querySelector('[data-testid="context-breakdown-loading"]') === null
      },
      { timeout: 20000 },
    ).catch(() => null)
    await sleep(300)
    const card = await page.evaluate(() => {
      const pop = document.querySelector('[data-testid="stats-context-popover"]')
      if (!pop) return null
      return {
        text: (pop.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 240),
        segments: pop.querySelectorAll('[data-testid="context-segment"]').length,
      }
    })
    console.log('context stats card:', JSON.stringify(card))
    await shot('06l-context-stats')
    await page.keyboard.press('Escape')
  }
  const messageActions = await page.evaluate(() => {
    const bars = [...document.querySelectorAll('[data-testid="message-actions"]')]
    const last = bars[bars.length - 1]
    return {
      count: bars.length,
      lastText: last ? (last.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 120) : null,
    }
  })
  console.log('message actions:', JSON.stringify(messageActions))
  await shot('06m-message-actions')
  if (await page.$('[data-testid="agent-backends-menu"], [data-testid="agent-backends-panel"]')) {
    throw new Error('Removed agent backend controls are visible')
  }
  const fileUi = await page.evaluate(() => ({
    fileRefs: document.querySelectorAll('[data-testid="file-ref"]').length,
    localImages: document.querySelectorAll('[data-testid="local-image"]').length,
    brokenImages: document.querySelectorAll('[data-testid="local-image-error"]').length,
    galleries: document.querySelectorAll('[data-testid="image-gallery"]').length,
    blobImages: [...document.querySelectorAll('[data-testid="local-image"] img, img[data-testid="local-image"]')]
      .filter(img => img.src.startsWith('blob:')).length,
  }))
  console.log('file ui:', JSON.stringify(fileUi))
  await sleep(2500)
  const realImages = await page.evaluate(() => ({
    messageGalleryImages: [...document.querySelectorAll('[data-testid="message-image-gallery"] img')].filter(img => img.src.startsWith('blob:')).length,
    messageGalleryErrors: document.querySelectorAll('[data-testid="message-image-gallery"] [data-testid="local-image-error"]').length,
    totalLocalImages: document.querySelectorAll('[data-testid="local-image"]').length,
  }))
  console.log('real message images:', JSON.stringify(realImages))
  await shot('06h-message-images')
  // Expand a tool activity that mentions an image path and check its gallery.
  const toolPick = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('[data-testid="turn-activity-item"]')]
    const candidate = [...rows].reverse().find(row => /\.(png|jpe?g|webp|gif)\b/i.test(row.textContent ?? ''))
    candidate?.scrollIntoView({ block: 'center' })
    candidate?.click()
    return candidate ? (candidate.textContent ?? '').replace(/\s+/g, ' ').slice(0, 80) : null
  })
  console.log('tool image row:', JSON.stringify(toolPick))
  if (toolPick !== null) {
    await sleep(3000)
    const toolImages = await page.evaluate(() => ({
      galleries: document.querySelectorAll('[data-testid="image-gallery"]').length,
      images: [...document.querySelectorAll('[data-testid="image-gallery"] img')].filter(img => img.src.startsWith('blob:')).length,
      errors: document.querySelectorAll('[data-testid="image-gallery"] [data-testid="local-image-error"]').length,
    }))
    console.log('tool gallery images:', JSON.stringify(toolImages))
    await shot('06i-tool-images')
  }
  // Subagent completion notices: dedicated collapsible cards with rendered markdown.
  const notices = await page.evaluate(() => ({
    count: document.querySelectorAll('[data-testid="subagent-notice"]').length,
    rawInUserBubbles: [...document.querySelectorAll('.msg-user .msg-bubble')]
      .filter(el => /Background subagent|Its closing message/.test(el.textContent ?? ''))
      .map(el => ({
        id: el.closest('[data-message-id]')?.getAttribute('data-message-id') ?? '',
        head: (el.textContent ?? '').replace(/\s+/g, ' ').slice(0, 90),
      })),
  }))
  console.log('subagent notices:', JSON.stringify(notices))
  if (notices.count > 0) {
    await page.evaluate(() => {
      const items = [...document.querySelectorAll('[data-testid="subagent-notice"]')]
      const last = items[items.length - 1]
      last?.scrollIntoView({ block: 'center' })
      last?.querySelector('summary')?.click()
    })
    await sleep(700)
    const noticeBody = await page.evaluate(() => {
      const items = [...document.querySelectorAll('[data-testid="subagent-notice"]')]
      const last = items[items.length - 1]
      const body = last?.querySelector('.notice-body')
      return {
        open: last?.open === true,
        headings: body?.querySelectorAll('h1, h2, h3, h4').length ?? 0,
        lists: body?.querySelectorAll('ul, ol').length ?? 0,
        code: body?.querySelectorAll('pre').length ?? 0,
        tables: body?.querySelectorAll('table').length ?? 0,
      }
    })
    console.log('notice body:', JSON.stringify(noticeBody))
    await shot('06g-notice-expanded')
    await page.evaluate(() => {
      const items = [...document.querySelectorAll('[data-testid="subagent-notice"]')]
      items[items.length - 1]?.querySelector('summary')?.click()
    })
    await sleep(300)
  }

  // Markdown rendering: headings/tables/lists must be real elements, not raw text.
  const markdown = await page.evaluate(() => ({
    headings: document.querySelectorAll('[data-testid="message-list"] .md h1, [data-testid="message-list"] .md h2, [data-testid="message-list"] .md h3').length,
    tables: document.querySelectorAll('[data-testid="message-list"] .md table').length,
    lists: document.querySelectorAll('[data-testid="message-list"] .md ul, [data-testid="message-list"] .md ol').length,
    codeBlocks: document.querySelectorAll('[data-testid="message-list"] .md pre').length,
    strongs: document.querySelectorAll('[data-testid="message-list"] .md strong').length,
  }))
  console.log('markdown:', JSON.stringify(markdown))
  if (markdown.headings === 0) throw new Error('markdown headings are not rendered')

  // Fragments of one answer stay in the same assistant group.
  const grouping = await page.evaluate(() => ({
    turns: document.querySelectorAll('[data-testid="assistant-turn"]').length,
    orphanReplies: [...document.querySelectorAll('[data-testid="turn-answer"]')].filter(answer => !answer.closest('[data-testid="assistant-turn"]')).length,
    messages: document.querySelectorAll('[data-testid="chat-message"]').length,
  }))
  console.log('grouping:', JSON.stringify(grouping))
  if (grouping.turns === 0 || grouping.orphanReplies > 0) {
    throw new Error(`Expected grouped assistant replies, found ${grouping.turns} turns and ${grouping.orphanReplies} ungrouped answers`)
  }

  await verifyTurnDisclosure()

  // DSH-style UI: chat header auto-hide (host options row was removed on purpose).
  const chatOptionsCount = await page.evaluate(() => document.querySelectorAll('[data-testid="chat-options"]').length)
  console.log('chat options removed:', chatOptionsCount === 0)
  await verifyChatScrollNavigation(page)
  await shot('06e-autohide')


  const composerStats = await page.evaluate(() => document.querySelector('[data-testid="composer-stats"]')?.textContent?.trim() ?? '')
  const userBubbleStyled = await page.evaluate(() => document.querySelectorAll('.msg-bubble-user').length > 0)
  console.log('composer stats:', JSON.stringify(composerStats), '| user bubble styled:', userBubbleStyled)

  // Composer "+" palette: DSH-style commands (file/goal/plan/feedback/compact/export).
  await click('[data-testid="composer-plus"]')
  await waitFor('[data-testid="composer-plus-menu"]', 10000)
  await shot('07-composer-menu')
  const composerMenu = await page.evaluate(() => ({
    newSession: document.querySelector('[data-testid="new-session-action"]') !== null,
    image: document.querySelector('[data-testid="attach-image"]') !== null,
    goal: document.querySelector('[data-testid="command-goal"]') !== null,
    plan: document.querySelector('[data-testid="command-plan"]') !== null,
    feedback: document.querySelector('[data-testid="command-feedback"]') !== null,
    compact: document.querySelector('[data-testid="command-compact"]') !== null,
    export: document.querySelector('[data-testid="command-export"]') !== null,
    permission: document.querySelector('[data-testid="menu-permission"]') !== null,
    model: document.querySelector('[data-testid="menu-model"]') !== null,
  }))
  console.log('composer menu:', JSON.stringify(composerMenu))
  await click('[data-testid="command-goal"]')
  await sleep(400)
  const goalInserted = await page.evaluate(() => document.querySelector('[data-testid="composer-input"]')?.value ?? '')
  console.log('goal inserted:', JSON.stringify(goalInserted.slice(0, 20)))

  if (!(await exists('[data-testid="composer-plus-menu"]'))) {
    await click('[data-testid="composer-plus"]')
    await waitFor('[data-testid="composer-plus-menu"]', 10000)
  }
  await click('[data-testid="command-export"]')
  await sleep(700)
  const exportToast = await page.evaluate(() => document.querySelector('[data-testid="composer-toast"]')?.textContent?.trim() ?? '')
  console.log('export toast:', JSON.stringify(exportToast))
  await shot('07d-export-toast')
  await page.keyboard.press('Escape').catch(() => undefined)
  await sleep(500)

  // Non-mutating check: model catalog submenu (real Host support varies).
  let modelOptions = 0
  try {
    await click('[data-testid="composer-plus"]')
    await waitFor('[data-testid="composer-plus-menu"]', 10000)
    await click('[data-testid="menu-model"]')
    await page.waitForSelector('[data-testid="model-option"]', { timeout: 15000 }).catch(() => null)
    modelOptions = await page.evaluate(() => document.querySelectorAll('[data-testid="model-option"]').length)
    await shot('07b-model-menu')
    await page.keyboard.press('Escape').catch(() => undefined)
    await sleep(400)
  } catch (error) {
    console.log('model menu check skipped:', error.message)
  }

  // Non-mutating check: permission presets submenu.
  let permissionOptions = 0
  try {
    if (!(await exists('[data-testid="composer-plus-menu"]'))) {
      await click('[data-testid="composer-plus"]')
      await waitFor('[data-testid="composer-plus-menu"]', 10000)
    }
    await click('[data-testid="menu-permission"]')
    await page.waitForSelector('[data-testid="permission-option"]', { timeout: 10000 }).catch(() => null)
    permissionOptions = await page.evaluate(() => document.querySelectorAll('[data-testid="permission-option"]').length)
    await shot('07c-permission-menu')
    await page.keyboard.press('Escape').catch(() => undefined)
    await sleep(400)
  } catch (error) {
    console.log('permission menu check skipped:', error.message)
  }
  console.log('model options:', modelOptions, '| permission options:', permissionOptions)

  // Mobile: back button returns to the sessions screen (record chat state first).
  const chatMessageCount = await page.evaluate(() => document.querySelectorAll('[data-testid="chat-message"]').length)
  const transferStats = await page.evaluate(() => window.__DSH_FRAME_TRANSFER_STATS__ ?? null)
  console.log('frame transfer stats:', JSON.stringify(transferStats))
  console.log('frame transfer notes:', JSON.stringify(consoleNotes))
  if (chatMessageCount === 0) throw new Error('no chat messages rendered after opening a session')
  if (SEND) {
    // Back unmounts the mobile composer. Replace the goal-menu probe before
    // sending, then verify a new user message appeared in this conversation.
    const input = '[data-testid="composer-input"]'
    const prompt = 'E2E smoke: reply with OK only.'
    const previous = await page.$$eval('[data-role=user]', rows => rows.map(row => row.dataset.messageId))
    await page.$eval(input, field => field.select())
    await page.type(input, prompt, { delay: 10 })
    await page.waitForFunction(text => document.querySelector('#composer-input')?.value === text &&
      document.querySelector('[data-testid="composer-send"]:enabled'), {}, prompt)
    await click('[data-testid="composer-send"]')
    await page.waitForFunction((text, ids) => document.querySelector('#composer-input')?.value === '' &&
      [...document.querySelectorAll('[data-role=user]')].some(row => !ids.includes(row.dataset.messageId) && row.textContent.includes(text)),
    { timeout: 30000 }, prompt, previous)
    await shot('07e-after-send')
    console.log('New user message rendered and composer cleared')
  }
  if (VIEWPORT[0] < 720) {
    if (await exists('[data-testid="back-button"]')) {
      // The chat header auto-hides while scrolled down; click through the DOM.
      await page.evaluate(() => document.querySelector('[data-testid="back-button"]')?.click())
      await sleep(1200)
      await shot('08-back-to-sessions')
      if (!(await exists('[data-testid="sessions-screen"]'))) throw new Error('back button did not return to sessions screen')
    }
  }

  const state = await page.evaluate(() => ({
    connection: document.querySelector('[data-testid="connection-state"]')?.textContent?.trim() ?? '',
    sessions: document.querySelectorAll('[data-testid="session-item"]').length,
    chips: document.querySelectorAll('[data-testid="host-chip"]').length,
    url: location.href,
  }))
  state.messages = chatMessageCount
  console.log('state:', JSON.stringify(state))

  console.log('\nAPI calls:\n' + [...new Set(apiCalls)].join('\n'))
  console.log('\nconsole errors:\n' + ([...new Set(consoleErrors)].join('\n') || '(none)'))
  console.log('\npage errors:\n' + ([...new Set(pageErrors)].join('\n') || '(none)'))
  await fs.writeFile(path.join(OUT, `e2e-report${SUFFIX}.json`), JSON.stringify({ state, ui, composerMenu, hostMenuItems, apiCalls, consoleErrors, pageErrors }, null, 2))
  console.log('\nE2E PASSED (screenshots in', OUT + ')')
} catch (error) {
  await shot('99-failure')
  console.error('E2E FAILED:', error.message)
  console.error('page text:', await text().catch(() => ''))
  console.error('console errors:', [...new Set(consoleErrors)].join('\n'))
  console.error('page errors:', [...new Set(pageErrors)].join('\n'))
  process.exitCode = 1
} finally {
  await browser.close()
}
