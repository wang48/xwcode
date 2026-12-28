import assert from 'node:assert/strict'

function installChat() {
  const client = window.__dshClient
  const capabilities = client.hostRuntimeCapabilities?.bind(client)
  client.hostRuntimeCapabilities = () => ({ ...capabilities?.(), claudeInput: 'supported' })
  client.openSession = async () => {}
  client.history = async id => [{
    id: id + '-reply', role: 'assistant', completedAt: Date.now(),
    text: id.startsWith('codex:') ? 'Reading.\n\n'.repeat(68) : 'Ready',
  }]
  window.votes = []
  client.setMessageFeedback = (id, reply, vote) => new Promise((resolve, reject) => {
    window.votes.push([id, reply, vote])
    window.voteResult = ok => ok ? resolve() : reject(new Error('fixture'))
  })
  client.executeCommand = () => new Promise(resolve => {
    window.finishPlan = () => resolve({ kind: 'success', text: 'Plan ready' })
  })
}

export async function verifyComposerChat(browser, prepare, row) {
  const { ctx, page, root } = await prepare(browser, false, 'ready', true, installChat)
  const input = '#composer-input'
  const up = '[data-testid=message-feedback-up]'
  const down = '[data-testid=message-feedback-down]'
  const atEnd = () => page.waitForFunction(async () => {
    const pane = document.querySelector('.chat-scroll')
    // The textarea can finish wrapping before the pane's resize observer
    // follows the reply. Require a stable layout at the end across frames.
    const { clientWidth, clientHeight, scrollHeight } = pane
    if (scrollHeight - clientHeight - pane.scrollTop > 1) return false
    await new Promise(resolve => requestAnimationFrame(resolve))
    return pane.clientWidth === clientWidth && pane.clientHeight === clientHeight &&
      pane.scrollHeight === scrollHeight && scrollHeight - clientHeight - pane.scrollTop <= 1
  })
  try {
    await page.click(row(root, 'Codex', 'codex:review-1'))
    await page.waitForSelector('[data-message-id="codex:review-1-reply"]')
    // The mock's delayed usage response also changes the pane height.
    await page.waitForSelector('[data-testid=composer-stats]', { visible: true })
    assert.equal(await page.$(up), null)
    await page.focus(input)
    await page.keyboard.sendCharacter('wrap this draft '.repeat(24))
    await page.waitForFunction(() => document.querySelector('#composer-input').clientHeight > 65)
    await atEnd()
    const wide = await page.$eval(input, el => el.clientHeight)
    await page.setViewport({ width: 910, height: 815 })
    await page.waitForFunction(h => {
      const field = document.querySelector('#composer-input')
      return field.clientHeight > h && field.scrollHeight <= field.clientHeight + 1
    }, {}, wide)
    await atEnd()
    await page.setViewport({ width: 1440, height: 900 })
    await page.waitForFunction(h => document.querySelector('#composer-input').clientHeight === h, {}, wide)
    await atEnd()
    const pane = await page.$('.chat-scroll')
    const box = await pane.boundingBox()
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    const from = await pane.evaluate(el => el.scrollTop)
    assert.ok(from - 150 > 96, 'the fixture must scroll beyond the follow threshold')
    await page.mouse.wheel({ deltaY: 150 - from })
    await page.waitForSelector('.scroll-bottom-btn', { visible: true })
    await page.waitForFunction(el => Math.abs(el.scrollTop - 150) <= 2, {}, pane)
    await page.keyboard.sendCharacter('\nmore\nlines')
    await page.waitForFunction(h => document.querySelector('#composer-input').clientHeight > h, {}, wide)
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    assert.ok(Math.abs(await page.$eval('.chat-scroll', el => el.scrollTop) - 150) <= 2)

    await page.locator(row(root, 'DSH', 's-1')).click()
    await page.locator(up).click()
    const blocked = await page.waitForSelector(down + ':disabled', { visible: true })
    assert.ok(await page.$(up + ':disabled'))
    // A disabled button has no Puppeteer click target on some Chromium
    // builds. Attempt native activation while the first request is pending.
    await blocked.evaluate(button => button.click())
    assert.deepEqual(await page.evaluate(() => window.votes), [['s-1', 's-1-reply', 'positive']])
    await page.evaluate(() => window.voteResult(true))
    await page.waitForSelector(up + '[aria-pressed=true]:enabled')
    await page.locator(down).click()
    assert.deepEqual(await page.evaluate(() => window.votes.at(-1)), ['s-1', 's-1-reply', 'negative'])
    await page.evaluate(() => window.voteResult(false))
    await page.waitForSelector('[data-testid=message-action-toast]')
    assert.ok(await page.$(up + '[aria-pressed=true]:enabled'))

    const plus = page.locator('[data-testid=composer-plus]')
    await plus.click()
    await page.locator('[data-testid=command-plan]').click()
    await page.waitForFunction(() => typeof window.finishPlan === 'function')
    await plus.click()
    await page.waitForSelector('[data-testid=composer-plus-menu]', { hidden: true })
    await plus.click()
    await page.waitForSelector('[data-testid=composer-plus-menu]', { visible: true })
    await page.evaluate(() => window.finishPlan())
    await page.waitForSelector('[data-testid=composer-toast]')
    assert.ok(await page.$('[data-testid=composer-plus-menu]'), 'a late command cannot dismiss a newer menu')

    await page.locator(row(root, 'Claude', 'claude:sample')).click()
    await page.waitForSelector('[data-message-id="claude:sample-reply"]')
    assert.equal(await page.$(up), null)
    await page.type(input, 'Draft')
    const result = await page.$eval(input, target => {
      const data = new DataTransfer()
      data.items.add(new File(['fixture'], 'sample.png', { type: 'image/png' }))
      data.setData('text/plain', '/sample.png')
      const options = { bubbles: true, cancelable: true }
      return [new ClipboardEvent('paste', { ...options, clipboardData: data }),
        new DragEvent('drop', { ...options, dataTransfer: data })].map(event => !target.dispatchEvent(event))
    })
    assert.deepEqual(result, [true, true])
    await page.waitForSelector('[data-testid=composer-toast][data-state=error]')
    assert.equal(await page.$eval(input, el => el.value), 'Draft')
  } finally { await ctx.close() }
}
