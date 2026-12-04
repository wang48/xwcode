import assert from 'node:assert/strict'

export async function verifyProjectActions(browser, prepare, mobile) {
  const { ctx, page, root } = await prepare(browser, mobile, 'ready', true)
  try {
    const backend = mobile ? 'harness' : 'codex'
    const label = mobile ? 'DSH' : 'Codex'
    const project = (service, id) => root + ' .backend-section[aria-label="' + service
      + '"] .session-group:has([data-testid="workspace-item"][data-workspace-id="' + id + '"])'
    const target = project(label, 'ws-web')
    const toggle = target + ' [data-testid="workspace-item"]'
    const trigger = target + ' [data-testid="project-menu"]'
    const create = target + ' [data-testid="project-create"]'
    const menu = '[role="menu"][aria-label="项目选项"]'
    const click = selector => mobile ? page.tap(selector) : page.click(selector)

    await page.evaluate(() => {
      const client = window.__dshClient
      const list = client.listSessions.bind(client)
      const created = []
      const calls = []
      window.projectTest = { calls }
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
        writeText: async value => { window.projectTest.copied = value },
      } })
      client.listSessions = async () => {
        const sessions = await list()
        if (created.length) window.projectTest.refreshed = true
        return [...sessions, ...created]
      }
      client.createSession = async options => {
        calls.push(options)
        if (window.projectTest.failOnce) {
          window.projectTest.failOnce = false
          throw new Error('项目暂时不可用')
        }
        await new Promise(resolve => { window.projectTest.resume = resolve })
        const session = { ...options, sessionId: options.backend + ':project-new', title: '刚创建的项目会话', updatedAt: Date.now() }
        created.push(session)
        return { ...session, blank: true }
      }
    })

    // The fixture's Codex and DSH projects both have ID "ws-web" and title "Shared".
    const sibling = project(mobile ? 'Codex' : 'DSH', 'ws-web') + ' [data-testid="workspace-item"]'
    await click(toggle)
    assert.equal(await page.$eval(toggle, el => el.getAttribute('aria-expanded')), 'false')
    assert.equal(await page.$eval(sibling, el => el.getAttribute('aria-expanded')), 'true')
    if (!mobile) await page.hover(toggle)
    await click(trigger)
    await page.waitForSelector(menu, { visible: true })
    await click('::-p-aria(复制项目目录[role="menuitem"])')
    await page.waitForFunction(() => window.projectTest.copied !== undefined)
    assert.equal(await page.evaluate(() => window.projectTest.copied), '/' + backend + '/ws-web')
    await page.waitForSelector(menu, { hidden: true })

    if (!mobile) await page.hover(toggle)
    await click(trigger)
    await click('::-p-aria(置顶项目[role="menuitem"])')
    await page.waitForSelector(menu, { hidden: true })
    const firstProject = root + ' .backend-section[aria-label="' + label + '"] [data-testid="workspace-item"]'
    assert.equal(await page.$eval(firstProject, el => el.dataset.workspaceId), 'ws-web')
    assert.equal(await page.$(sibling + ' [aria-label="已置顶"]'), null)
    if (!mobile) await page.hover(toggle)
    await click(trigger)
    await page.waitForSelector('::-p-aria(取消置顶项目[role="menuitem"])', { visible: true })
    await page.keyboard.press('Escape')
    await page.waitForSelector(menu, { hidden: true })
    if (!mobile) await page.hover(toggle)
    await click(trigger)
    await click('::-p-aria(取消置顶项目[role="menuitem"])')
    await page.waitForFunction(selector => document.querySelector(selector)?.dataset.workspaceId === 'other', {}, firstProject)
    // Record intermediate renders too: the refreshed catalog can hide a transient jump.
    await page.evaluate(selector => {
      window.projectTest.moved = false
      const observer = new MutationObserver(() => {
        const first = document.querySelector(selector)?.dataset.workspaceId
        if (first && first !== 'other') window.projectTest.moved = true
      })
      observer.observe(document.body, { subtree: true, childList: true })
    }, firstProject)
    assert.equal(await page.$eval(toggle, el => el.getAttribute('aria-expanded')), 'false')
    assert.equal(await page.evaluate(() => window.projectTest.calls.length), 0)
    await page.waitForSelector(project('Claude', 'other') + ' [data-testid="workspace-item"]')
    assert.equal(await page.$(project('Claude', 'other') + ' [data-testid="project-create"]:enabled'), null)

    const expected = { backend, workspaceId: 'ws-web', cwd: '/' + backend + '/ws-web' }
    if (mobile) {
      await page.evaluate(() => { window.projectTest.failOnce = true })
      await page.tap(create)
      const error = '[data-testid="shell-error"]'
      await page.waitForSelector(error, { visible: true })
      assert.match(await page.$eval(error, el => el.textContent), /项目暂时不可用/)
      assert.equal(await page.$eval(toggle, el => el.getAttribute('aria-expanded')), 'false')
      await page.tap(create)
    } else {
      await page.hover(toggle)
      await page.focus(create)
      await page.keyboard.press('Enter')
    }
    await page.waitForFunction(() => typeof window.projectTest.resume === 'function')
    // A slow create must not allow a second request for another conversation.
    await page.waitForSelector(create + ':disabled')
    await page.evaluate(() => window.projectTest.resume())
    await page.waitForFunction(() => document.querySelector('[data-testid="chat-header"]')?.innerText.includes('刚创建的项目会话'))
    assert.deepEqual(await page.evaluate(() => window.projectTest.calls), mobile ? [expected, expected] : [expected])
    if (mobile) await page.tap('[aria-label="返回会话列表"]')
    const newRow = '[data-session-id="' + backend + ':project-new"]'
    await page.waitForSelector(target + ' ' + newRow, { visible: true })
    assert.equal(await page.$$eval(root + ' ' + newRow, rows => rows.length), 1)
    await page.waitForFunction(() => window.projectTest.refreshed)
    assert.equal(await page.$eval(firstProject, el => el.dataset.workspaceId), 'other')
    assert.equal(await page.evaluate(() => window.projectTest.moved), false, 'new empty chat moved its project above a more recent project')
  } finally {
    await ctx.close()
  }
}
