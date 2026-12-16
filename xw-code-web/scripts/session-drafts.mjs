import assert from 'node:assert/strict'

const input = '[data-testid="composer-input"]'
const session = 'codex:review-1'

export async function verifyUnindexedDraft(browser, prepare, row) {
  const { ctx, page, root } = await prepare(browser, false, 'ready', false, () => {
    const client = window.__dshClient
    client.createSession = async options => ({ ...options, sessionId: 'codex:new', title: 'Draft' })
    client.openSession = async () => {}
    client.history = async () => []
    const list = client.listBackendCatalog
    client.listBackendCatalog = async backend => {
      const catalog = await list(backend)
      if (backend === 'codex' && window.marker) catalog.sessions[0].title = window.marker
      return catalog
    }
  })
  try {
    const known = row(root, 'Codex', session)
    const created = row(root, 'Codex', 'codex:new')
    const mark = async label => page.waitForFunction((selector, text) =>
      document.querySelector(selector)?.textContent.includes(text), {}, known, label)
    await page.type(input, 'keep my draft')
    await page.waitForSelector('[data-testid="composer-send"]:enabled')
    await page.keyboard.press('Enter')
    await page.waitForSelector('dialog[open] [data-testid="choose-codex"]')
    await page.click('dialog [data-testid="choose-codex"]')
    await page.select('dialog select', 'ws-web')
    await page.click('dialog [type=submit]')
    await page.waitForSelector(created + '.selected')
    await page.click(known)
    await page.waitForSelector(known + '.selected')
    await page.evaluate(() => {
      window.marker = 'refreshed'
      window.__dshClient.emit({type: 'catalog/changed', backend: 'codex'})
    })
    await mark('refreshed')
    assert.equal(await page.$$eval(created, el => el.length), 1)
    await page.evaluate(async () => {
      window.marker = 'reconnected'
      await window.__dshClient.disconnect()
    })
    await mark('reconnected')
    await page.click(created)
    await page.waitForSelector(created + '.selected')
    assert.equal(await page.$eval(input, el => el.value), 'keep my draft')
  } finally { await ctx.close() }
}

export async function verifyDelayedFork(browser, prepare, row) {
  const { ctx, page, root } = await prepare(browser, true, 'ready', false, () => {
    window.addMockCodexSession('codex:branch')
    window.__dshClient.forkSession = async () => new Promise(resolve => {
      window.finishFork = () => { delete window.finishFork; resolve('codex:branch') }
    })
  })
  try {
    const original = row(root, 'Codex', session)
    const start = async () => {
      await page.evaluate(sessionId => window.__dshClient.emit({type:'session/observed', sessionId, state:'active'}), session)
      await page.tap('[data-testid="composer-plus"]')
      await page.tap('[data-testid="session-control-menu"]')
      await page.waitForSelector('.fork-session:enabled', {visible:true})
      await page.tap('.fork-session:enabled')
      await page.waitForFunction(() => typeof window.finishFork === 'function')
    }
    await page.tap(original)
    await page.waitForSelector('[data-testid="chat-message"]', {visible:true})
    await page.type(input, 'keep')
    await start()
    await page.tap('[data-testid="back-button"]')
    await page.waitForSelector(original, {visible:true})
    await page.tap(original)
    await page.waitForSelector(input, {visible:true})
    await page.evaluate(async () => {
      window.finishFork()
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    })
    assert.match(await page.$eval('[data-testid="chat-title"]', el => el.textContent), /C shared/)
    assert.equal(await page.$eval(input, el => el.value), 'keep')
    await start()
    await page.focus(input)
    await page.keyboard.press('End')
    await page.keyboard.type(' edited')
    await page.evaluate(() => window.finishFork())
    await page.waitForFunction(() => document.querySelector('[data-testid="composer-toast"]')?.textContent.includes('未移动草稿'))
    assert.equal(await page.$eval(input, el => el.value), 'keep edited')
  } finally { await ctx.close() }
}

export async function verifyQueueEditReconnect(browser, prepare, row) {
  const { ctx, page, root } = await prepare(browser, true, 'ready', false, () => {
    const client = window.__dshClient
    window.version = 'one'
    window.writes = []
    client.codexQueue = async () => ({ supported:true, items:window.version ? [
      {id:'q', text:'original', canEdit:true, imageCount:0, canRemove:true, canSteer:false},
    ] : [] })
    client.readCodexQueueEdit = async () => ({text:'original', revision:window.version, imageCount:0})
    client.updateCodexQueue = async (...args) => { window.writes.push(args) }
  })
  try {
    const field = '.codex-queue-editor textarea'
    const save = '.codex-queue-editor .btn-primary'
    const edit = '.codex-queue-actions [aria-label="编辑消息"]'
    const reconnect = async version => {
      await page.evaluate(async revision => {
        window.version = revision
        await window.__dshClient.disconnect()
      }, version)
      await page.waitForSelector(field, {hidden:true})
      await page.waitForSelector(field, {visible:true})
    }
    const begin = async () => {
      await page.waitForSelector(edit, {visible:true})
      await page.tap(edit)
      await page.waitForSelector(field, {visible:true})
      await page.$eval(field, el => el.select())
      await page.keyboard.type('local')
    }
    await page.tap(row(root, 'Codex', session))
    await begin()
    await reconnect('one')
    await page.waitForSelector(save + ':enabled')
    assert.equal(await page.$eval(field, el => el.value), 'local')
    await page.tap(save)
    await page.waitForSelector(field, {hidden:true})
    for (const next of ['two', null]) {
      await begin()
      await reconnect(next)
      await page.waitForSelector('.codex-queue-editor [role=alert]')
      assert.equal(await page.$eval(field, el => el.value), 'local')
      assert.ok(await page.$eval(save, el => el.disabled))
      await page.keyboard.press('Escape')
      await page.waitForSelector(field, {hidden:true})
    }
    assert.deepEqual(await page.evaluate(() => window.writes), [[session, 'q', 'local', 'one']])
  } finally { await ctx.close() }
}
