import assert from 'node:assert/strict'

const input = '[data-testid=composer-input]'
const send = '[data-testid=composer-send]'
const modelNotice = '[data-testid=model-availability]'
const refresh = modelNotice + ' [data-testid=refresh-models]'
const select = modelNotice + ' [data-testid=choose-model]'
const setup = '[data-testid=claude-settings]'

async function fitsWidth(page, selector) {
  assert.equal(await page.$eval(selector, el => {
    const rect = el.getBoundingClientRect()
    return rect.left >= 0 && rect.right <= innerWidth && el.scrollWidth <= el.clientWidth + 1
  }), true, selector + ' should fit the viewport')
}

export async function verifyClaudeSettings(browser, prepare, row) {
  const {ctx, page, root} = await prepare(browser, false, 'ready', true, () => {
    const client = window.__dshClient
    client.hostRuntimeCapabilities = () => ({hostDeviceId:'host-studio', claudeDesktop:'supported', claudeInput:'unsupported'})
    const sessions = client.listSessions.bind(client)
    client.listSessions = async () => (await sessions()).map(item => item.backend === 'claude'
      ? {...item, claudeDesktop:true, cwd:'/claude/other'} : item)
    client.openSession = async () => {}
    client.history = async () => [{id:'saved', role:'assistant', text:'Established history'}]
    window.openedSections = []
    window.desktopShell = { getHostStatus: async () => ({
      localHost:true, hostDeviceId:window.localId || 'host-studio', hostOnline:true, claudeDesktopSetup:'enabled', localHostSection:'hosts',
    }) }
    window.desktopSettings = {open:async section => {
      window.openedSections.push(section)
      if (window.openedSections.length === 1) throw new Error('Test failure')
    }}
  })
  try {
    await page.click(row(root, 'Claude', 'claude:sample'))
    const notice = '[data-testid=agent-readonly-notice]'
    await page.waitForSelector(notice, {visible:true})
    assert.match(await page.$eval(notice, el => el.innerText), /只读[\s\S]*文字续聊/)
    assert.equal(await page.$(input), null)
    await page.waitForSelector(setup, {visible:true})
    await page.click(notice + ' summary')
    const steps = await page.$eval(notice + ' ol', el => el.innerText)
    assert.match(steps, /「启用文字续聊」[\s\S]*CLI[\s\S]*重启 XW Code/)
    assert.doesNotMatch(steps, /停用.*共享/)
    await page.click(notice + ' summary')
    await page.focus(setup)
    await page.keyboard.press('Enter')
    await page.waitForSelector(notice + ' [role=alert]')
    await page.click(setup)
    await page.waitForSelector(notice + ' [role=alert]', {hidden:true})
    assert.deepEqual(await page.evaluate(() => window.openedSections), ['hosts', 'hosts'])
    // A stale local match cannot open settings for the wrong target.
    await page.evaluate(() => { window.localId = 'another' })
    await page.click(setup)
    await page.waitForSelector(setup, {hidden:true})
    assert.equal(await page.evaluate(() => window.openedSections.length), 2)
    assert.equal(await page.$(input), null)
    assert.match(await page.$eval('body', el => el.innerText), /Established history/)
  } finally { await ctx.close() }
}

export async function verifyClaudeCreation(browser, prepare) {
  for (const unavailable of [false, true]) {
    const {ctx, page} = await prepare(browser, true, 'ready', true, unavailable => {
      const client = window.__dshClient
      client.hostRuntimeCapabilities = () => ({
        hostDeviceId:'host-studio', claudeDesktop:'supported', claudeInput:'supported', claudeDesktopText:'supported',
      })
      const backends = client.agentBackends.bind(client)
      if (unavailable) client.agentBackends = async () => (await backends()).map(item => item.backend === 'claude'
        ? {...item, available:false, reason:'Host disabled Claude'} : item)
      window.desktopShell = {getHostStatus:async () => ({
        localHost:true, hostDeviceId:'host-office', hostOnline:true, claudeDesktopSetup:'enabled',
      })}
      window.desktopSettings = { open:async () => { window.openedWrongSettings = true } }
    }, unavailable)
    try {
      await page.setViewport({width:320,height:640,isMobile:true,hasTouch:true})
      await page.tap('.sessions-new-btn')
      await page.tap('[data-testid=choose-claude]')
      const notice = 'dialog [data-testid=claude-create-notice]'
      await page.waitForSelector(notice, {visible:true})
      const text = await page.$eval(notice, el => el.innerText)
      assert.match(text, unavailable ? /暂不可用[\s\S]*Host disabled Claude/ : /无法新建[\s\S]*文字[\s\S]*ACP/)
      assert.equal(await page.$('dialog form'), null)
      await page.focus(notice + ' summary')
      await page.keyboard.press('Enter')
      await page.waitForSelector(notice + ' details[open]')
      assert.match(await page.$eval(notice, el => el.innerText), /原电脑[\s\S]*我的电脑/)
      await fitsWidth(page, notice)
      assert.equal(await page.$(notice + ' ' + setup), null)
      assert.equal(await page.evaluate(() => window.openedWrongSettings), undefined)
    } finally { await ctx.close() }
  }
}

export async function verifyPendingClaudeSettings(browser, prepare) {
  const {ctx, page} = await prepare(browser, true, 'ready', true, () => {
    const client = window.__dshClient
    client.hostRuntimeCapabilities = () => ({hostDeviceId:'host-studio', claudeDesktop:'supported', claudeInput:'unsupported'})
    const waitForReply = async stage => {
      if (stage !== window.deferStage) return
      window.deferStage = undefined
      await new Promise(resolve => { window.reply = resolve })
      window.reply = undefined
    }
    window.settingsRequests = 0
    window.desktopShell = {getHostStatus:async () => {
      await waitForReply('status')
      return {localHost:true, hostDeviceId:'host-studio', hostOnline:true, claudeDesktopSetup:'enabled'}
    }}
    window.desktopSettings = {open:async () => {
      window.settingsRequests++
      await waitForReply('settings')
      return !window.refuse
    }}
  })
  try {
    await page.tap('.sessions-new-btn')
    const open = 'dialog ' + setup
    const chooseClaude = async () => {
      await page.tap('[data-testid=choose-claude]')
      await page.waitForSelector(open + ':enabled', {visible:true})
    }
    for (const stage of ['status','settings']) {
      await chooseClaude()
      await page.evaluate((selector, stage) => {
        window.deferStage = stage
        document.querySelector(selector).click()
      }, open, stage)
      await page.waitForFunction(() => !!window.reply)
      await page.tap('[data-testid=choose-codex]')
      if (stage === 'status') {
        await page.select('dialog select', ':custom')
        await page.type('dialog input', '/keep/this/project')
      }
      await page.evaluate(async () => {
        window.reply()
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      })
      assert.equal(await page.$eval('dialog[open] input', el => el.value), '/keep/this/project')
      assert.equal(await page.evaluate(() => window.settingsRequests), stage === 'status' ? 0 : 1)
    }
    await chooseClaude()
    await page.evaluate(() => { window.refuse = true })
    await page.tap(open)
    await page.waitForSelector('dialog[open] [role=alert]', {visible:true})
    await page.evaluate(() => { window.refuse = false })
    await page.tap(open)
    await page.waitForSelector('dialog[open]', {hidden:true})
  } finally { await ctx.close() }
}

export async function verifyUnavailableModel(browser, prepare, row) {
  for (const mobile of [false,true]) {
    const {ctx, page, root} = await prepare(browser, mobile, 'ready', false, () => {
      const client = window.__dshClient
      window.selections = []
      window.catalogAttempt = 0
      client.sessionModels = async (_id, options) => {
        if (++window.catalogAttempt === 1) {
          options?.onSnapshot?.({current:{provider:'old', model:'retired'}, routable:false, groups:[]})
          await new Promise(resolve => { window.finishCatalog = resolve })
        }
        if (window.catalogAttempt === 2) throw new Error('Fixture refresh error')
        return {
          current:{provider:'old', model:'retired-' + 'x'.repeat(48)}, routable:false,
          groups:[{id:'deepseek-official', name:'DeepSeek API', models:[{id:'deepseek-flash', name:'Flash'}]}],
        }
      }
      client.selectModel = async (sessionId, selection) => {
        window.selections.push({sessionId, ...selection})
        if (window.selections.length === 1) throw new Error('Fixture selection error')
        return selection
      }
    })
    try {
      if (mobile) await page.setViewport({width:320,height:640,isMobile:true,hasTouch:true})
      await page.click(row(root, 'DSH', 's-1'))
      await page.waitForFunction(() => !!window.finishCatalog)
      const draft = 'keep this message'
      await page.type(input, draft)
      assert.equal(await page.$(modelNotice), null)
      await page.waitForSelector(send + ':enabled')
      await page.evaluate(() => window.finishCatalog())
      await page.waitForSelector(modelNotice, {visible:true})
      assert.match(await page.$eval(modelNotice, el => el.innerText), /当前模型不可用[\s\S]*old[\s\S]*retired-/)
      await fitsWidth(page, modelNotice)
      assert.equal(await page.$eval(send, el => el.disabled), true)
      await page.keyboard.press('Enter')
      await page.click(refresh)
      await page.waitForFunction(s => document.querySelector(s)?.innerText.includes('Fixture refresh error'), {}, modelNotice)
      assert.equal(await page.$eval(input, el => el.value), draft)
      assert.deepEqual(await page.evaluate(() => window.selections), [])
      await page.click(refresh)
      await page.waitForSelector(select + ':enabled')
      await page.focus(select)
      await page.keyboard.press('Enter')
      const option = '[data-model-id=deepseek-flash]'
      await page.waitForSelector(option, {visible:true})
      await page.click(option)
      await page.waitForFunction(() => document.body.innerText.includes('Fixture selection error'))
      assert.equal(await page.$eval(input, el => el.value), draft)
      await page.click(option)
      await page.waitForSelector(modelNotice, {hidden:true})
      await page.waitForSelector(option, {hidden:true})
      assert.equal(await page.$eval(input, el => el.value), draft)
      assert.equal(await page.$eval(send, el => el.disabled), false)
      if (!mobile) assert.equal(await page.evaluate(() => document.activeElement?.dataset.testid), 'composer-model')
      assert.deepEqual(await page.evaluate(() => window.selections.at(-1)), {
        sessionId:'s-1',provider:'deepseek-official',model:'deepseek-flash',
      })
      await page.evaluate(() => {
        const client = window.__dshClient
        client.sessionModels = async () => ({current:{provider:'old',model:'gone'}, routable:false, groups:[]})
        client.emit({type:'session/model', sessionId:'s-1',current:{provider:'old',model:'gone'}})
      })
      await page.waitForSelector(refresh)
      await page.click(refresh)
      await page.waitForFunction(s => document.querySelector(s)?.innerText.includes('DSH 模型配置'), {}, modelNotice)
      assert.equal(await page.$(select), null)
      assert.equal(await page.$eval(input, el => el.value), draft)
    } finally { await ctx.close() }
  }
}

export async function verifyCatalogFailure(browser, prepare, row) {
  const {ctx, page, root} = await prepare(browser, false, 'ready', false, () => {
    const client = window.__dshClient
    client.sessionModels = async () => {
      if (!window.retryCatalog) throw new Error('Fixture catalog error')
      return { current:{provider:'codex', model:'not-listed'}, routable:false, groups:[] }
    }
  })
  try {
    await page.click(row(root, 'Codex', 'codex:review-1'))
    await page.waitForSelector(modelNotice, {visible:true})
    const warning = await page.$eval(modelNotice, el => el.innerText)
    assert.match(warning, /模型列表[\s\S]*Fixture catalog error/)
    assert.doesNotMatch(warning, /模型不可用/)
    await page.type(input, 'catalog draft')
    await page.waitForSelector(send + ':enabled')
    await page.evaluate(() => { window.retryCatalog = true })
    await page.click(refresh)
    await page.waitForSelector(modelNotice, {hidden:true})
    assert.equal(await page.$eval(input, el => el.value), 'catalog draft')
    assert.equal(await page.$eval(send, el => el.disabled), false)
  } finally { await ctx.close() }
}
