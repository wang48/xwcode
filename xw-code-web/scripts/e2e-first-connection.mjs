import assert from 'node:assert/strict'

// Primary actions use the same foreground/background pair as New conversation.
// Check the rendered colors so a more specific dialog or mobile rule cannot override it.
export async function assertWorkspaceAction(page, selector) {
  const [theme, fill, ink] = await page.$eval(selector, button => {
    const style = getComputedStyle(button)
    return [document.documentElement.dataset.theme, style.backgroundColor, style.color]
  })
  const expected = {
    dark: ['rgb(242, 242, 247)', 'rgb(28, 28, 30)'],
    light: ['rgb(28, 28, 30)', 'rgb(255, 255, 255)'],
  }
  assert.deepEqual([fill, ink], expected[theme], `${selector} in ${theme} appearance`)
}

export async function verifyLoginServerPicker(browser, url) {
  const context = await browser.createBrowserContext()
  try {
    const page = await context.newPage()
    page.setDefaultTimeout(6000)
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })
    const primary = new URL(url).origin
    const secondary = new URL(primary)
    secondary.hostname = 'localhost'
    const destination = new URL(primary)
    destination.hostname = 'other-host.localhost'
    const server = '#login-server'
    const email = '#login-email'
    const password = '#login-password'
    const options = '[role="listbox"] [role="option"]'
    const fieldValues = () => page.$$eval('#login-email,#login-password', inputs => inputs.map(input => input.value))
    const replaceAddress = async value => {
      await page.$eval(server, input => input.select())
      await page.keyboard.type(value)
    }
    async function choose(label) {
      await page.waitForSelector(options, { visible: true })
      const rows = await page.$$(options)
      const index = (await page.$$eval(options, rows => rows.map(row => row.textContent))).findIndex(text => text.includes(label))
      assert.ok(index >= 0, 'Expected a login option for ' + label)
      await rows[index].tap()
    }

    await page.goto(destination.href)
    await page.evaluate(() => {
      localStorage.setItem('xw.loginAccounts.v1:' + location.origin, JSON.stringify(['destination-reader@example.test']))
    })
    await page.goto(primary)
    await page.evaluate((secondary, destination) => {
      localStorage.setItem('xw.serverBookmarks.v1', JSON.stringify([secondary, destination]))
      localStorage.setItem('xw.loginAccounts.v1:' + location.origin, JSON.stringify(['latest@example.test', 'older@example.test']))
      localStorage.setItem('xw.loginAccounts.v1:' + secondary, JSON.stringify(['remote@example.test']))
    }, secondary.origin, destination.origin)
    await page.reload()
    await page.waitForSelector(email, { visible: true })
    assert.deepEqual(await fieldValues(), ['latest@example.test', ''])
    await page.type(password, 'only-for-the-current-account')

    await page.tap(server)
    await page.waitForSelector(options, { visible: true })
    const labels = await page.$$eval(options, rows => rows.map(row => row.textContent))
    for (const address of [primary, secondary.origin, destination.origin]) {
      assert.ok(labels.some(text => text.includes(address)), 'Missing saved server ' + address)
    }
    await page.keyboard.press('Escape')
    await page.waitForSelector(options, { hidden: true })
    assert.deepEqual(await fieldValues(), ['latest@example.test', 'only-for-the-current-account'])

    await page.tap(server)
    await choose(secondary.origin)
    assert.deepEqual(await fieldValues(), ['remote@example.test', ''])
    await page.tap(server)
    await choose(primary)
    assert.deepEqual(await fieldValues(), ['latest@example.test', ''])
    await page.type(password, 'only-for-latest')
    await page.tap(email)
    await choose('older@example.test')
    assert.deepEqual(await fieldValues(), ['older@example.test', ''])

    await page.tap(server)
    await replaceAddress('https://new.example.test')
    assert.deepEqual(await fieldValues(), ['', ''])
    await replaceAddress('other-host')
    await page.waitForSelector(options, { visible: true })
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    assert.equal(await page.$eval(server, input => input.value), destination.origin)
    assert.equal(await page.$(password), null)
    assert.equal(page.url(), primary + '/')
    await Promise.all([page.waitForNavigation(), page.tap('[data-testid=login-submit]')])
    assert.equal(page.url(), destination.href)
    await page.waitForSelector(email, { visible: true })
    assert.deepEqual(await fieldValues(), ['destination-reader@example.test', ''])
  } finally {
    await context.close()
  }
}

export async function verifyFirstConnection(browser, url) {
  const context = await browser.createBrowserContext()
  try {
    const page = await context.newPage()
    page.setDefaultTimeout(12000)
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })
    const source = new URL(url).origin
    const destination = new URL(source)
    destination.hostname = 'first-host.localhost'
    await page.goto(source)
    await page.waitForSelector('#login-email')
    await page.type('#login-email', 'reader@example.test')
    await page.type('#login-password', 'source-password-only')
    await page.$eval('#login-server', input => input.select())
    await page.type('#login-server', destination.origin)
    const submit = '[data-testid=login-submit]'
    await page.waitForFunction(() => document.querySelector('[data-testid=login-submit]')?.textContent.includes('打开登录页'))
    assert.equal(await page.$('#login-password'), null)
    await Promise.all([page.waitForNavigation(), page.tap(submit)])
    assert.equal(page.url(), destination.href)
    await page.waitForSelector('#login-password')
    assert.deepEqual(await page.$$eval('#login-email,#login-password', inputs => inputs.map(input => input.value)), ['', ''])

    await page.goto(url)
    await page.waitForSelector('#login-email')
    await page.evaluate(() => {
      const client = window.__dshClient
      const registeredHosts = client.listHosts.bind(client)
      window.firstHostReady = false
      client.listHosts = () => window.firstHostReady ? registeredHosts() : Promise.resolve([])
    })
    await page.type('#login-email', 'reader@example.test')
    await page.type('#login-password', 'local-fixture')
    await page.tap(submit)
    await page.waitForSelector('[data-testid=host-empty]')
    assert.match(await page.$eval('[data-testid=host-empty]', el => el.innerText), /还没有添加电脑/)
    await assertWorkspaceAction(page, '[data-testid=add-computer]')
    await page.tap('[data-testid=add-computer]')
    await assertWorkspaceAction(page, '#add-computer-guide [data-testid=host-refresh]')
    const guide = await page.$eval('#add-computer-guide', el => el.innerText)
    assert.match(guide, /添加这台电脑/)
    assert.doesNotMatch(guide, /已有账号/)
    assert.equal((await page.$$('[data-testid=host-refresh]')).length, 1)
    assert.match(guide, /允许远程访问这台电脑/)
    assert.match(guide, /reader@example.test/)
    assert.match(guide, /只在本机有效/)
    assert.doesNotMatch(guide, /localhost|127\.0\.0\.1|local-fixture|PowerShell/)
    assert.equal(await page.$('#add-computer-guide .guide-address'), null)
    assert.equal(await page.$eval('[data-testid=host-list]', el => el.checkVisibility()), false)
    assert.ok(await page.$eval('#add-computer-guide .btn-ghost', el => el.getBoundingClientRect().bottom <= innerHeight))
    await page.tap('#add-computer-guide .btn-ghost')
    await page.waitForSelector('#add-computer-guide', { hidden: true })
    await page.waitForSelector('[data-testid=host-empty]')
    await page.tap('[data-testid=add-computer]')
    await page.evaluate(() => { window.firstHostReady = true })
    await page.waitForSelector('.guide-found', { visible: true })
    assert.match(await page.$eval('#add-computer-guide .btn-ghost', el => el.innerText), /查看电脑列表/)
    await page.tap('#add-computer-guide .btn-ghost')
    const onlineHost = '[data-testid=host-item][data-online=true]'
    await page.waitForSelector(onlineHost, { visible: true })
    await page.tap(onlineHost)
    await page.waitForSelector('[data-testid=host-picker]', { hidden: true })
    await page.waitForSelector('[data-testid=app-shell]', { visible: true })
  } finally {
    await context.close()
  }
}

export async function verifyLocalComputer(browser, url) {
  const context = await browser.createBrowserContext()
  try {
    const page = await context.newPage()
    page.setDefaultTimeout(8000)
    await page.evaluateOnNewDocument(() => {
      window.desktopLocalLogin = async () => undefined
      window.desktopSettings = { onReadHostDirectory() {} }
      window.localComputer = { hostStatus: 'disabled' }
      window.desktopShell = { getHostStatus: async () => window.localComputer }
    })
    await page.goto(url)
    await page.waitForSelector('#login-email')
    await page.type('#login-email', 'local@example.test')
    await page.type('#login-password', 'local-fixture')
    await page.click('[data-testid=login-submit]')
    const status = '[data-testid=local-computer-status]'
    const checkStatus = async expected => {
      await page.waitForSelector(status, { visible: true })
      assert.match(await page.$eval(status, el => el.innerText), expected)
      assert.equal(await page.$('[data-testid=host-error], [data-testid=host-refresh].connection-retry'), null)
      assert.ok(await page.$('[data-host-id=host-office]:enabled'))
    }
    await checkStatus(/已停用/)
    for (const [state, expected] of [
      [{ hostStatus: 'missing' }, /安装完整/],
      [{ hostStatus: 'error' }, /重试启动/],
      [{ hostStatus: 'ready', localHost: false, hostDeviceId: 'host-studio' }, /其他共享设置/],
    ]) {
      await page.evaluate(next => { window.localComputer = next }, state)
      await page.click('[data-testid=host-refresh]')
      await page.waitForSelector('[data-testid=host-list][aria-busy=false]')
      await checkStatus(expected)
    }
    await page.evaluateOnNewDocument(() => { window.localComputer = { hostStatus: 'starting' } })
    await page.reload()
    await checkStatus(/正在等待/)
    await page.evaluate(() => { window.localComputer = { hostStatus: 'ready', hostDeviceId: 'host-studio' } })
    await page.waitForSelector('[data-testid=host-picker]', { hidden: true })
    await page.waitForSelector('[data-testid=computer-switch]')
    assert.match(await page.$eval('[data-testid=computer-switch]', el => el.innerText), /Mac Studio/)
  } finally { await context.close() }
}

// Login and host popovers can mount before their controls receive pointer events.
export async function waitForConnectionButton(page, selector) {
  await page.waitForFunction(selector => {
    const button = document.querySelector(selector)
    if (!button || button.disabled) return false
    const rect = button.getBoundingClientRect()
    return button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))
  }, {}, selector)
}

export async function verifyAddComputer(browser, url) {
  const context = await browser.createBrowserContext()
  try {
    const page = await context.newPage()
    page.setDefaultTimeout(8000)
    await page.evaluateOnNewDocument(() => {
      window.openedSections = []
      window.desktopSettings = {
        open: async section => { window.openedSections.push(section) },
        onReadHostDirectory: handler => { window.readDirectory = handler },
      }
    })
    const clickWhenReady = async selector => {
      await waitForConnectionButton(page, selector)
      await page.click(selector)
    }
    const login = async () => {
      await page.waitForSelector('#login-email')
      await page.type('#login-email', 'reader@example.test')
      await page.type('#login-password', 'local-fixture')
      await clickWhenReady('[data-testid=login-submit]')
      await page.waitForSelector('[data-testid=host-item][data-online=true]')
    }
    const sections = () => page.evaluate(() => [location.hash, window.openedSections])
    await page.goto(url + '#settings-add-computer')
    await page.waitForSelector('#login-email', { visible: true })
    assert.equal(await page.$eval('#login-title', title => title.textContent), '添加这台电脑')
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => window.openedSections.length === 1)
    assert.deepEqual(await sections(), ['', ['hosts']])
    // The same origin can stay mounted between cancel and the next attempt.
    await page.goto(url + '#settings-use-computer')
    await page.waitForSelector('#login-email', { visible: true })
    assert.notEqual(await page.$eval('#login-title', title => title.textContent), '添加这台电脑')
    await clickWhenReady('[aria-label="关闭登录"]')
    assert.deepEqual(await sections(), ['', ['hosts', 'hosts']])
    await clickWhenReady('[data-testid=start-open-computers]')
    await login()
    assert.deepEqual(await sections(), ['', ['hosts', 'hosts']])
    await page.evaluate(() => { window.openedSections = [] })
    const centered = '[data-testid=host-picker][data-placement=center]'
    await clickWhenReady(centered + ' [data-details-for=host-studio]')
    await clickWhenReady('[data-testid=host-details-connect]')
    await page.waitForSelector('[data-testid=host-details-disconnect]')
    await page.waitForSelector(centered + ' [data-testid=host-overview]')
    assert.equal(await page.$(centered + ' [data-testid=account-quota]'), null)
    await clickWhenReady(centered + ' [data-testid=host-details-settings]')
    await page.waitForSelector(centered + ' [data-testid=account-quota]')
    assert.ok(await page.$eval(centered, el => {
      const rect = el.getBoundingClientRect()
      const main = document.querySelector('.shell-main').getBoundingClientRect()
      return Math.abs(rect.left + rect.width / 2 - (main.left + main.width / 2)) <= 1
    }))
    await page.keyboard.press('Escape')
    await page.waitForSelector(centered + ' [data-testid=host-overview]')
    await page.keyboard.press('Escape')
    await page.waitForSelector(centered + '[data-page=list]')
    await page.keyboard.press('Escape')
    await page.waitForSelector('[data-testid=computer-switch]', { visible: true })
    await clickWhenReady('[data-testid=computer-switch]')
    await page.waitForSelector('[data-testid=add-computer]')
    await clickWhenReady('[data-testid=add-computer]')
    assert.deepEqual(await page.evaluate(() => window.openedSections), ['join'])
    await clickWhenReady('[data-testid=invite-computer]')
    assert.deepEqual(await page.evaluate(() => window.openedSections), ['join', 'invite'])
    // An explicit add request takes priority over restoring the previous computer.
    await page.goto(url + '#add-computer')
    await page.reload()
    await page.waitForFunction(() => window.openedSections.length || document.querySelector('#login-email'))
    if (await page.$('#login-email')) await login()
    await page.waitForFunction(() => window.openedSections.length === 1)
    assert.deepEqual(await page.evaluate(() => [location.hash, window.openedSections]), ['', ['join']])
    assert.equal(await page.$('[data-testid=host-item] [data-current=true]'), null)
    assert.equal(await page.evaluate(async () => !!(await window.readDirectory()).account), true)
    // Restored accounts use the same settings parent and never replay an add on refresh.
    await page.goto(url + '#settings-add-computer')
    await page.reload()
    await page.waitForFunction(() => window.openedSections.length === 1)
    assert.deepEqual(await sections(), ['', ['hosts-join']])
    await page.reload()
    await page.waitForSelector('[data-testid=computer-switch]')
    assert.deepEqual(await sections(), ['', []])

    for (const [hash, expected] of [['#settings-add-computer', ['hosts-join']], ['#settings-use-computer', []]]) {
      await page.evaluate(() => localStorage.clear())
      await page.goto(url + hash)
      await page.reload()
      await page.waitForSelector('#login-email', { visible: true })
      await page.type('#login-email', 'reader@example.test')
      await page.type('#login-password', 'wrong')
      await clickWhenReady('[data-testid=login-submit]')
      await page.waitForSelector('[data-testid=login-error]')
      assert.deepEqual(await sections(), [hash, []])
      await page.$eval('#login-password', input => input.select())
      await page.keyboard.type('local-fixture')
      await clickWhenReady('[data-testid=login-submit]')
      await page.waitForSelector('[data-testid=host-item][data-online=true]')
      await page.waitForFunction(() => !location.hash)
      assert.deepEqual(await sections(), ['', expected])
    }
  } finally { await context.close() }
}

export async function verifyPairedComputer(browser, url) {
  const context = await browser.createBrowserContext()
  try {
    const page = await context.newPage()
    page.setDefaultTimeout(8000)
    await page.evaluateOnNewDocument(() => {
      window.taken = []
      window.desktopSettings = {
        onReadHostDirectory() {},
        async takeWorkspaceComputer(account) {
          window.taken.push(account)
          return JSON.parse(sessionStorage.getItem('target') || '"host-office"')
        },
      }
    })
    await page.goto(url)
    const email = 'paired@example.test'
    await page.waitForSelector('#login-email')
    await page.type('#login-email', email)
    await page.type('#login-password', 'local-fixture')
    await waitForConnectionButton(page, '[data-testid=login-submit]')
    await page.click('[data-testid=login-submit]')
    const check = async name => {
      await page.waitForFunction(name => document.querySelector('[data-testid=computer-switch]')?.innerText.includes(name), {}, name)
      assert.deepEqual(await page.evaluate(() => window.taken), [email])
    }
    await check('Office Workstation')
    const reload = async target => {
      await page.evaluate(target => sessionStorage.setItem('target', JSON.stringify(target)), target)
      await page.reload()
    }
    await reload('host-studio')
    await check('Mac Studio')
    for (const [id, reason] of [[null, '配对信息已变化'], ['missing-device', '找不到这台电脑']]) {
      await reload(id)
      const error = '[data-testid=host-error]'
      await page.waitForSelector(error, { visible: true })
      if (id) {
        await waitForConnectionButton(page, '[data-testid=host-refresh]')
        await page.click('[data-testid=host-refresh]')
        await page.waitForSelector('[data-testid=host-list][aria-busy=false]')
      }
      await page.waitForFunction(selector => document.querySelector(selector)?.innerText.trim(), {}, error)
      assert.match(await page.$eval(error, el => el.innerText), new RegExp(reason))
      assert.equal(await page.$('[data-testid=host-item] [data-current=true]'), null)
      assert.deepEqual(await page.evaluate(() => window.taken), [email])
    }
  } finally { await context.close() }
}
