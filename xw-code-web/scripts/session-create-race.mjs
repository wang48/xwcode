import assert from 'node:assert/strict'

export async function verifySessionCreateRace(browser, prepare, row) {
  const { ctx, page, root } = await prepare(browser, false)
  try {
    await page.evaluate(() => {
      const client = window.__dshClient
      const list = client.listBackendCatalog.bind(client)
      const open = client.openSession.bind(client)
      const created = []
      const state = window.createRace = { opened: [] }
      client.openSession = (id, options) => {
        state.opened.push(id)
        return open(id, options)
      }
      client.createSession = async options => {
        await new Promise(resolve => { state.finish = resolve })
        delete state.finish
        const id = created.length + 1
        const session = { ...options, sessionId: 'codex:delayed-' + id, title: 'C shared draft ' + id, blank: true }
        created.push(session)
        return session
      }
      client.listBackendCatalog = async source => {
        const catalog = await list(source)
        if (source !== 'codex' || !created.length) return catalog
        // The title marks a completed refresh. The host initially omits empty threads.
        const indexed = state.removed ? [] : created.slice(0, -1)
        const marker = state.removed ? 'removed' : created.length
        const sessions = catalog.sessions.map(session => session.sessionId === 'codex:review-1'
          ? { ...session, title: 'C shared refresh ' + marker } : session)
        return { ...catalog, sessions: sessions.concat(indexed) }
      }
    })
    const search = root + ' [data-testid="session-search"]'
    const target = row(root, 'Codex', 'codex:review-1')
    const first = row(root, 'Codex', 'codex:delayed-1')
    const project = root + ' .backend-section[aria-label="Codex"] .session-group:has([data-workspace-id="ws-web"])'
    const toggle = project + ' [data-testid="workspace-item"]'
    const create = project + ' [data-testid="project-create"]'
    async function start() {
      await page.hover(toggle)
      await page.click(create)
      await page.waitForFunction(() => typeof window.createRace.finish === 'function')
    }
    async function refreshed(marker) {
      await page.waitForFunction((selector, mark) =>
        document.querySelector(selector)?.textContent.includes('C shared refresh ' + mark), {}, target, marker)
    }
    await page.type(search, 'Shared')
    await start()
    await page.click(target)
    await page.waitForSelector(target + '.selected')
    await page.evaluate(() => window.createRace.finish())
    await refreshed(1)
    assert.ok(await page.$(target + '.selected'), 'The chosen conversation must stay open')
    assert.equal(await page.$eval(search, el => el.value), 'Shared')
    assert.equal(await page.$$eval(first, rows => rows.length), 1, 'Keep the new thread while it is absent from the index')

    await start()
    await page.$eval(search, el => el.select())
    await page.type(search, 'C shared')
    await page.evaluate(() => window.createRace.finish())
    await refreshed(2)
    assert.equal(await page.$eval(search, el => el.value), 'C shared', 'A new search also supersedes auto-opening')
    assert.deepEqual(await page.evaluate(() => window.createRace.opened), ['codex:review-1'])
    assert.equal(await page.$$eval(first, rows => rows.length), 1, 'The indexed thread replaces its local entry')

    await page.evaluate(() => {
      window.createRace.removed = true
      window.__dshClient.emit({ type: 'catalog/changed', backend: 'codex' })
    })
    await refreshed('removed')
    assert.equal(await page.$(first), null, 'After indexing, respect removals from the host catalog')
  } finally {
    await ctx.close()
  }
}
