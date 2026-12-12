import assert from 'node:assert/strict'

const search = '[data-testid="session-search"]'
const back = '[data-testid="back-button"]'

export async function verifySessionNavigation(browser, prepare) {
  const phone = await prepare(browser, true, 'ready', false, () => {
    const client = window.__dshClient
    const original = client.listSessions
    const older = Array.from({ length: 34 }, (_, i) => ({
      sessionId: 'codex:old-' + i, backend: 'codex', workspaceId: 'ws-web',
      updatedAt: Date.now() - 100000 - i * 1000, title: 'Older ' + i,
    }))
    client.listSessions = async () => [...await original(), ...older]
    client.history = async () => []
    client.openSession = async () => {}
  })
  try {
    const { page, root } = phone
    const expand = root + ' .session-show-more'
    const target = root + ' [data-session-id="codex:old-25"]'
    const offset = el => el.getBoundingClientRect().top - el.closest('.sessions-scroll').getBoundingClientRect().top
    await page.tap(expand)
    await page.$eval(target, el => el.scrollIntoView({ block: 'center' }))
    const before = await page.$eval(target, offset)
    await page.tap(target)
    await page.waitForFunction(selector => document.querySelector(selector)?.getBoundingClientRect().top >= 0, {}, back)
    await page.tap(back)
    await page.waitForSelector(target, { visible: true })
    assert.ok(Math.abs(await page.$eval(target, offset) - before) < 2)
    assert.equal(await page.$eval(expand, el => el.getAttribute('aria-expanded')), 'true')
    await page.tap('[data-testid="search-toggle"]')
    await page.waitForSelector(search)
    assert.ok(await page.$eval(search, input => input === document.activeElement))
    await page.type(search, 'C shared')
    await page.tap(root + ' [data-session-id="codex:review-1"]')
    await page.tap(back)
    await page.waitForSelector(search)
    assert.ok(await page.$eval(search, el => el.value === 'C shared' && el !== document.activeElement))
  } finally { await phone.ctx.close() }

  const { ctx, page, root } = await prepare(browser, false)
  try {
    const replace = async value => {
      await page.$eval(search, el => { el.focus(); el.select() })
      await page.keyboard.sendCharacter(value)
    }
    await replace('C shared')
    await page.click(root + ' .backend-section-toggle')
    await replace('C other')
    assert.equal(await page.$eval(root + ' .session-row-title mark', el => el.textContent), 'C other')
    for (const value of ['/codex/ws-web', 'codex:review-1']) {
      await replace(value)
      assert.deepEqual(await page.$$eval(root + ' [data-session-id]', rows => rows.map(el => el.dataset.sessionId)), ['codex:review-1'])
    }
    await page.$eval(search, el => el.dispatchEvent(new KeyboardEvent('keydown', { key:'Enter', isComposing:true, bubbles:true })))
    assert.ok(await page.$('[data-testid="session-start"]'))
    await page.keyboard.press('Enter')
    await page.waitForSelector('[data-testid="chat-title"]')
    assert.match(await page.$eval('[data-testid="chat-title"]', el => el.textContent), /^C shared/)
  } finally { await ctx.close() }
}

export async function verifyStartDraft(browser, prepare) {
  const { ctx, page } = await prepare(browser, false, 'ready', false, () => {
    const client = window.__dshClient
    client.createSession = async () => {
      window.addMockCodexSession()
      return { sessionId: 'codex:new', title: 'New Codex session', backend: 'codex', workspaceId: 'ws-web' }
    }
    client.openSession = async () => {}
    client.history = async () => []
    client.prompt = client.submitCodexInput = async () => { window.sent = true }
  })
  try {
    const text = '/goal 先保留为草稿'
    await page.focus('#composer-input')
    await page.keyboard.sendCharacter(text)
    await page.keyboard.press('Enter')
    await page.waitForSelector('dialog[open] [data-testid="choose-codex"]')
    await page.click('dialog [data-testid="choose-codex"]')
    await page.select('dialog select', 'ws-web')
    await page.click('dialog [type=submit]')
    await page.waitForSelector('[data-testid="chat-title"]')
    assert.equal(await page.$eval('#composer-input', input => input.value), text)
    assert.equal(await page.evaluate(() => window.sent), undefined)
  } finally { await ctx.close() }
}
