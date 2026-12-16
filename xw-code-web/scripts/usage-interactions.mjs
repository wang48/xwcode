import assert from 'node:assert/strict'

const input = '[data-testid="composer-input"]'
const action = '[data-testid="chat-usage-trigger"]'

export async function verifyUsageSwitch(browser, prepare, row) {
  const { ctx, page, root } = await prepare(browser, false, 'ready', false, () => {
    const client = window.__dshClient
    client.history = async id => [{ id, role: 'user', text: id, createdAt: 1 }]
    client.openSession = async () => {}
    client.prompt = () => new Promise(resolve => { window.deliver = resolve })
    client.sessionUsage = id => new Promise(resolve => {
      window.finishUsage = { id, resolve }
    })
  })
  try {
    const search = root + ' [data-testid="session-search"]'
    await page.click(row(root, 'DSH', 's-1'))
    await page.waitForFunction(() => window.finishUsage?.id === 's-1')
    await page.evaluate(() => window.finishUsage.resolve({
      totalTokens: 9000, contextTokens: 100, contextWindow: 200, sessionStats: { turns: 88, steps: 347 },
    }))
    await page.waitForFunction(() => document.querySelector('.stat-context')?.textContent.includes('50%'))
    await page.evaluate(() => {
      const client = window.__dshClient
      client.emit({ type: 'assistant/done', sessionId: 's-1' })
      client.emit({ type: 'usage/updated', sessionId: 's-1', usage: { contextTokens: 90 } })
    })
    await page.waitForFunction(() => document.querySelector('.stat-context')?.textContent.includes('45%'))
    assert.match(await page.$eval('.composer-stats', el => el.innerText), /9K/)
    await page.evaluate(() => window.finishUsage.resolve({
      totalTokens: 11000, contextTokens: 100, contextWindow: 200, sessionStats: { turns: 88, steps: 347 },
    }))
    await page.waitForFunction(() => document.querySelector('.composer-stats')?.textContent.includes('11K'))
    assert.equal(await page.$eval('.stat-context', el => el.textContent.trim()), '45%')
    await page.type(input, 'delayed')
    await page.waitForSelector('[data-testid="composer-send"]:enabled')
    await page.keyboard.press('Enter')
    await page.waitForFunction(() => typeof window.deliver === 'function')
    await page.type(search, 'shared')
    await page.evaluate(() => window.deliver())
    await page.waitForFunction(selector => !document.querySelector(selector)?.value, {}, input)
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    assert.ok(await page.$eval(search, el => el === document.activeElement && el.value === 'shared'))

    // Catch even a transient commit with the previous conversation's counters.
    await page.evaluate(() => {
      window.leakedStats = []
      new MutationObserver(() => {
        if (document.querySelector('[data-session-id="codex:review-1"].selected') &&
          document.querySelector('.composer-stats')?.textContent.includes('347 步')) window.leakedStats.push(true)
      }).observe(document.querySelector('.shell'), { childList: true, subtree: true, characterData: true })
    })
    await page.click(row(root, 'Codex', 'codex:review-1'))
    await page.waitForFunction(() => window.finishUsage?.id === 'codex:review-1')
    await page.evaluate(() => {
      window.__dshClient.emit({ type: 'usage/updated', sessionId: 's-1', usage: { contextTokens: 0 } })
      window.finishUsage.resolve({ sessionStats: { turns: 3, steps: 7 } })
    })
    await page.waitForFunction(() => document.querySelector('.stat-steps')?.textContent === '7 步')
    assert.deepEqual(await page.evaluate(() => window.leakedStats), [])
    assert.equal(await page.$('.stat-context'), null)
    await page.click(row(root, 'DSH', 's-1'))
    await page.waitForFunction(() => document.querySelector('.stat-context')?.textContent.trim() === '0%')
    assert.equal(await page.$eval('.stat-steps', el => el.textContent), '347 步')

    // Switching from tabs to separate desktop controls must not strand the
    // keyboard outside the modal, even if the focused tab itself disappeared.
    await page.setViewport({ width: 680, height: 760 })
    await page.waitForSelector(action, { visible: true })
    await page.click(action)
    await page.waitForSelector('.chat-usage-options')
    await page.focus('[data-testid="chat-usage-token"]')
    await page.setViewport({ width: 1080, height: 760 })
    await page.waitForSelector('.chat-usage-options', { hidden: true })
    assert.ok(await page.$eval('.stats-detail-popover', el => el.contains(document.activeElement)))
    await page.keyboard.press('Escape')
    await page.waitForSelector('.stats-detail-popover', { hidden: true })
    assert.ok(await page.$eval('.stats-session-trigger', el => el === document.activeElement))
  } finally {
    await ctx.close()
  }
}

export async function verifyUsageRotation(browser, prepare, row) {
  const { ctx, page, root } = await prepare(browser, true, 'ready', false, () => {
    const client = window.__dshClient
    const sessionId = 'codex:review-1'
    const startedAt = Date.now() - 377000
    const messages = [
      { id: 'start', role: 'user', text: '测试', createdAt: startedAt },
      { id: 'work', role: 'assistant', assistantPhase: 'commentary', text: '处理进度。'.repeat(260),
        turnStartedAt: startedAt, createdAt: startedAt },
    ]
    client.history = async () => messages
    client.openSession = async () => client.emit({ type: 'session/observed', sessionId, state: 'active' })
    client.sessionUsage = async () => ({})
    window.changeTurn = state => {
      client.emit({ type: 'session/observed', sessionId, state })
      if (state === 'idle') client.emit({ type: 'assistant/done', sessionId, turnCompletedAt: Date.now() })
      if (state === 'unknown') client.emit({ type: 'session/transcript', sessionId, messages, awaitingSync: 'pending' })
    }
  })
  try {
    const rotate = (width, height) => page.setViewport({ width, height, isMobile: true, hasTouch: true })
    const checkVisible = async () => page.waitForFunction(selector => {
      const button = document.querySelector(selector)
      if (!button) return false
      const rect = button.getBoundingClientRect()
      return rect.bottom <= document.querySelector('.composer-dock').getBoundingClientRect().top &&
        button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))
    }, {}, action)
    await page.tap(row(root, 'Codex', 'codex:review-1'))
    await page.waitForSelector('.turn-status-row [data-state="running"] .turn-elapsed')
    await checkVisible()
    await rotate(844, 390)
    await checkVisible()
    await page.tap(action)
    await page.waitForSelector('.stats-detail-popover.is-open')
    assert.ok(await page.$eval('[data-testid="chat-usage-token"]', el => el.disabled))
    await page.evaluate(() => window.__dshClient.emit({
      type: 'usage/updated', sessionId: 'codex:review-1',
      usage: { totalTokens: 3200400, cacheHitPercent: 99, contextTokens: 87000, contextWindow: 100000 },
    }))
    await page.waitForSelector('[data-testid="chat-usage-token"]:enabled')
    await page.tap('[data-testid="chat-usage-token"]')
    await page.waitForSelector('[data-testid="stats-detail-popover"]')
    await page.$eval('.stats-detail-popover', el => { el.scrollTop = el.scrollHeight })
    assert.ok(await page.$eval('.chat-usage-options', el => {
      const panel = el.closest('.stats-detail-popover')
      return el.getBoundingClientRect().top >= panel.getBoundingClientRect().top && panel.scrollWidth <= panel.clientWidth
    }))
    await page.keyboard.press('Escape')
    await page.waitForSelector('.stats-detail-popover', { hidden: true })
    await rotate(320, 700)
    await checkVisible()
    await page.evaluate(() => window.changeTurn('waitingInput'))
    await page.waitForSelector('.turn-status-row .turn-status[data-state="waiting"]')
    await page.evaluate(() => window.changeTurn('idle'))
    await page.waitForSelector('.message-actions .chat-usage-slot + time')
    await checkVisible()
    await page.evaluate(() => window.changeTurn('unknown'))
    await page.waitForSelector('.chat-inner > .turn-status-row .chat-usage-button')
    assert.equal((await page.$$(action)).length, 1)
    await page.evaluate(() => window.changeTurn('active'))
    await page.waitForSelector('.turn-status-row [data-state="running"]')
    await page.$eval('.chat-scroll', el => { el.scrollTop = 20 })
    await page.waitForSelector('.scroll-bottom-btn')
    await rotate(844, 390)
    await page.waitForFunction(() => document.querySelector('.shell').offsetHeight === 390)
    assert.ok(await page.$eval('.chat-scroll', el => el.scrollHeight - el.scrollTop - el.clientHeight > 100))
  } finally {
    await ctx.close()
  }
}
