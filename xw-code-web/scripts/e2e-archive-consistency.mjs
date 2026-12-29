import assert from 'node:assert/strict'

const row = '[data-testid=sidebar] [data-session-id="codex:review-1"]'
const recent = '[data-recent-id="codex:review-1"]'
const archive = '[data-testid=sidebar] .wide-session:has([data-session-id="codex:review-1"]) [data-testid=session-archive]'
const notice = '[data-testid=archive-notice]'
const undo = notice + ' [data-testid=archive-undo]'
const dialog = 'dialog.archived-sessions'
const restore = dialog + ' li button'

function delayedWrites() {
  const client = window.__dshClient
  client.createHostClient = undefined
  const read = client.listBackendCatalog.bind(client)
  const write = client.setSessionArchived.bind(client)
  client.listBackendCatalog = async source => {
    const catalog = await read(source)
    if (source !== 'codex') return catalog
    const session = catalog.sessions.find(item => item.sessionId === 'codex:review-1')
    if (session) session.updatedAt = Date.now() + 60000
    if (window.pauseNextRead && !session) {
      window.pauseNextRead = false
      await new Promise(resolve => { window.finishOldRead = resolve })
    }
    return catalog
  }
  client.setSessionArchived = async (id, value) => {
    const outcome = await new Promise(resolve => { window.finishWrite = resolve })
    delete window.finishWrite
    if (outcome === 'fail') throw new Error('模拟写入失败')
    if (outcome !== 'signed-out') await write(id, value)
  }
}

async function assertLists(page, visible) {
  const shown = await page.evaluate((...selectors) =>
    selectors.map(selector => !!document.querySelector(selector)), row, recent)
  assert.deepEqual(shown, [visible, visible], 'Sidebar and recent sessions must update together without waiting for RPCs')
}

async function clickArchive(page) {
  await page.hover(row)
  await (await page.waitForSelector(archive + ':enabled', { visible: true })).click()
  await page.waitForFunction(() => !!window.finishWrite)
}

async function finish(page, outcome = 'ok') {
  await page.waitForFunction(() => !!window.finishWrite)
  await page.evaluate(result => window.finishWrite(result), outcome)
  await page.waitForSelector(notice + (outcome === 'fail' ? ' [role=alert]' : ' [role=status]'), { visible: true })
  await page.waitForSelector(notice + '[data-pending=true]', { hidden: true })
}

export async function verifyArchiveConsistency(browser, prepare) {
  const { ctx, page, root } = await prepare(browser, false, null, false, delayedWrites)
  try {
    await page.waitForSelector(recent)
    await page.type(root + ' [data-testid=session-search]', 'Codex 代码审查')
    await page.evaluate((row, recent) => {
      window.mismatches = 0
      new MutationObserver(() => {
        if (!!document.querySelector(row) !== !!document.querySelector(recent)) window.mismatches++
      }).observe(document.body, { childList: true, subtree: true })
    }, row, recent)
    await clickArchive(page)
    await assertLists(page, false)
    await finish(page, 'fail')
    await assertLists(page, true)
    assert.match(await page.$eval(notice, element => element.innerText), /归档失败.*模拟写入失败/s)

    await clickArchive(page)
    await page.evaluate(() => { window.pauseNextRead = true })
    await finish(page)
    await page.waitForFunction(() => !!window.finishOldRead)
    await assertLists(page, false)
    await page.focus(undo)
    await page.keyboard.press('Enter')
    await page.waitForFunction(() => !!window.finishWrite)
    await assertLists(page, true)
    await finish(page)
    await page.evaluate(() => window.finishOldRead())
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    await assertLists(page, true)
    assert.match(await page.$eval(notice, element => element.innerText), /已撤销归档/)

    await clickArchive(page)
    await finish(page)
    await page.click('[data-testid=show-archived-sessions]')
    await page.waitForSelector(restore)
    await page.click(restore)
    await page.waitForFunction(() => !!window.finishWrite)
    await assertLists(page, true)
    await finish(page, 'fail')
    await assertLists(page, false)
    await page.waitForSelector(dialog + ' ' + notice + ' [role=alert]')
    await page.click(restore)
    await finish(page)
    await assertLists(page, true)
    await page.click(dialog + ' ' + undo)
    await finish(page, 'fail')
    await assertLists(page, true)
    assert.equal(await page.$(restore), null)
    await page.click(dialog + ' ' + undo)
    await finish(page)
    await assertLists(page, false)
    await page.waitForSelector(restore)
    assert.equal(await page.evaluate(() => window.mismatches), 0, 'No intermediate mismatched DOM commit')
  } finally { await ctx.close() }
}

export async function verifyArchiveLogout(browser, prepare) {
  const { ctx, page } = await prepare(browser, false, null, false, delayedWrites)
  try {
    await clickArchive(page)
    await page.click('.desktop-rail [data-testid=account-menu]')
    await (await page.waitForSelector('[data-testid=logout]', { visible: true })).click()
    await page.waitForSelector('[data-testid=login-email]', { visible: true })
    await page.type('[data-testid=login-email]', 'second@example.test')
    await page.type('[data-testid=login-password]', 'local-fixture')
    await page.click('[data-testid=login-submit]')
    await (await page.waitForSelector('[data-testid=host-item][data-host-id=host-studio]', { visible: true })).click()
    await page.waitForSelector(recent, { visible: true })
    assert.equal(await page.evaluate(() => window.__dshClient.getAccount().account), 'second@example.test')
    await page.evaluate(() => window.finishWrite('signed-out'))
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    await assertLists(page, true)
    assert.equal(await page.$(notice), null)
  } finally { await ctx.close() }
}

export async function verifyArchiveDraft(browser, prepare) {
  const { ctx, page, root } = await prepare(browser, false, null, false, delayedWrites)
  try {
    const active = root + ' [data-session-id=s-1]'
    const field = '[data-testid=composer-input]'
    const button = root + ' .wide-session:has([data-session-id=s-1]) [data-testid=session-archive]'
    await page.click(active)
    await page.waitForSelector(field + ':enabled')
    await page.type(field, 'preserve this draft')
    await page.focus(active)
    await page.keyboard.press('Tab')
    await page.keyboard.press('Tab')
    assert.ok(await page.$eval(button, element => document.activeElement === element))
    await page.keyboard.press('Enter')
    await page.waitForSelector(active, { hidden: true })
    assert.equal(await page.$eval(field, element => element.value), 'preserve this draft')
    await finish(page, 'fail')
    await page.waitForSelector(active + '[aria-current=true]')
    assert.equal(await page.$eval(field, element => element.value), 'preserve this draft')
    await page.focus(active)
    await page.keyboard.press('Tab')
    await page.keyboard.press('Tab')
    await page.keyboard.press('Enter')
    await finish(page)
    await page.waitForSelector(undo + ':focus')
    assert.equal(await page.$eval(undo, element => element.getAttribute('aria-label')), '撤销归档')
    await page.keyboard.press('Enter')
    await finish(page)
    await page.click(active)
    await page.waitForFunction(selector => document.querySelector(selector)?.value === 'preserve this draft', {}, field)
  } finally { await ctx.close() }
}
