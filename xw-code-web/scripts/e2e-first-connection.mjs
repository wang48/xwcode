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

// The desktop bridge and all computers below are synthetic. No account or
// publishing API is needed to exercise either direction of the desktop flow.
export async function verifyRestorationFailure(browser, url) {
  for (const [theme, width] of [['light', 960], ['dark', 960], ['light', 390], ['dark', 390]]) {
    const context = await browser.createBrowserContext()
    try {
      const page = await context.newPage()
      page.setDefaultTimeout(6000)
      await page.setViewport({ width, height: 720 })
      await page.evaluateOnNewDocument(theme => {
        localStorage.setItem('dsh.theme', theme)
        window.actions = []
        window.statusReads = 0
        window.failSettings = true
        window.desktopSettings = { onVisibilityChange: handler => { window.visibility = handler },
          async open(section) {
            window.actions.push(section)
            if (window.failSettings === 'refused') return false
            if (window.failSettings) throw new Error('fixture settings unavailable')
          } }
        window.desktopClient = {
          async status() {
            window.statusReads++
            return { phase: 'error', configured: true, restoring: false, route: 'direct', sharing: 'none',
              restorationError: '端口 18271 已被占用。请在设置中选择其他空闲端口后重试。',
              localHost: { status: 'starting', current: false, direct: true, backends: [] } }
          },
          async openThisComputer() { window.actions.push('local') },
        }
      }, theme)
      await page.goto(url)
      const local = '[data-testid=start-this-computer]'
      const issue = '[data-testid=restoration-error]'
      const settings = '[data-testid=restoration-settings]'
      await page.waitForSelector(local + ':enabled')
      await page.waitForSelector(issue, { visible: true })
      assert.match(await page.$eval(issue, el => el.innerText), /18271.*已被占用/)
      assert.equal(await page.$eval(settings, el => el.textContent), '检查登录地址设置')
      assert.ok(await page.$eval(issue, el => el.getBoundingClientRect().right <= innerWidth))
      assert.deepEqual(await page.evaluate(() => window.actions), [])
      await page.click(settings)
      await page.waitForFunction(() => document.querySelector('[data-testid=computer-start]')?.textContent.includes('无法打开设置，请重试。'))
      assert.match(await page.$eval(issue, el => el.innerText), /18271.*已被占用/)
      assert.ok(await page.$(local + ':enabled'))
      await page.evaluate(() => { window.failSettings = 'refused' })
      await page.click(settings)
      await page.waitForFunction(() => window.actions.length === 2 && document.querySelector('[data-testid=computer-start]')?.textContent.includes('无法打开设置，请重试。'))
      assert.match(await page.$eval(issue, el => el.innerText), /18271.*已被占用/)
      await page.evaluate(() => { window.failSettings = false })
      await page.click(settings)
      await page.waitForFunction(() => window.actions.length === 3)
      assert.deepEqual(await page.evaluate(() => window.actions), ['network', 'network', 'network'])
      assert.match(await page.$eval(issue, el => el.innerText), /18271.*已被占用/)
      await page.click(local)
      assert.deepEqual(await page.evaluate(() => window.actions), ['network', 'network', 'network', 'local'])
      // A terminal restoration failure must not keep polling the stale starting state.
      await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 900)))
      assert.equal(await page.evaluate(() => window.statusReads), 1)
      await page.click('[data-testid=start-open-computers]')
      await page.waitForSelector('#login-server', { visible: true })
      assert.deepEqual(await page.evaluate(() => window.actions), ['network', 'network', 'network', 'local'])
    } finally { await context.close() }
  }
}

export async function verifyComputerDirections(browser, url) {
  const context = await browser.createBrowserContext()
  try {
    const page = await context.newPage()
    page.setDefaultTimeout(6000)
    await page.setViewport({ width: 390, height: 720 })
    await page.evaluateOnNewDocument(() => {
      window.actions = []
      window.desktopSettings = { open: async section => window.actions.push(section),
        onVisibilityChange: handler => { window.visibility = handler } }
      window.desktopClient = {
        status: () => new Promise(resolve => { window.resolveStatus = resolve }),
        async openThisComputer() {
          window.actions.push('local')
          if (window.actions.length === 1) throw new Error('本机会话服务启动失败')
        },
      }
    })
    await page.goto(url)
    const local = '[data-testid=start-this-computer]'
    await page.waitForSelector(local + ':disabled')
    assert.match(await page.$eval('[data-testid=computer-start]', el => el.innerText), /正在读取/)
    await page.evaluate(() => window.resolveStatus({ phase: 'stopped', route: 'direct', sharing: 'paused', computer: 'Studio',
      localHost: { status: 'stopped', current: false, direct: true, backends: [] } }))
    await page.waitForSelector(local + ':enabled')
    const body = await page.$eval('[data-testid=computer-start]', el => el.innerText)
    assert.match(body, /使用这台电脑/)
    assert.match(body, /共享已暂停/)
    assert.match(body, /从这台电脑连接其他设备/)
    assert.doesNotMatch(body, /解除配对后|将通过已有账号/)
    await page.click(local)
    await page.waitForSelector('[data-testid=computer-start] [role=alert]')
    assert.match(await page.$eval(local, el => el.innerText), /重试/)
    await page.click(local)
    assert.deepEqual(await page.evaluate(() => window.actions), ['local', 'local'])
    await page.click('[data-testid=start-open-computers]')
    await page.waitForSelector('#login-server')
    assert.equal(await page.evaluate(() => location.hash), '#use-computer')
    await page.keyboard.press('Escape')
    await page.waitForSelector('#login-server', { hidden: true })
    assert.deepEqual(await page.evaluate(() => window.actions), ['local', 'local'])
    await page.click('[data-testid=start-share-computer]')
    assert.deepEqual(await page.evaluate(() => window.actions), ['local', 'local', 'hosts'])
    await page.evaluate(() => window.visibility('hosts'))
    await page.waitForSelector('.shell[data-settings-visible]')
    await page.evaluate(() => {
      window.desktopClient.status = async () => ({ phase: 'stopped', route: 'private', sharing: 'none',
        computer: 'Studio', localHost: { status: 'ready', current: false, direct: false, backends: ['claude'] } })
      window.visibility(null)
    })
    await page.waitForFunction(() => document.querySelector('[data-testid=start-share-computer]')?.textContent.includes('尚未共享'))
    assert.match(await page.$eval('[data-testid=computer-start]', el => el.innerText), /本机会话服务可用/)
    assert.ok(await page.$(local + ':enabled'))
  } finally { await context.close() }
}

export async function verifyDirectComputer(browser, url) {
  const context = await browser.createBrowserContext()
  try {
    const page = await context.newPage()
    page.setDefaultTimeout(8000)
    await page.setViewport({ width: 1200, height: 760 })
    await page.evaluateOnNewDocument(() => {
      window.desktopLocalHost = {}
      window.desktopShell = { getHostStatus: async () => ({
        hostDeviceId: 'local-desktop', localHost: true, hostOnline: true, claudeDesktopSetup: 'enabled',
      }) }
      window.sections = []
      window.desktopSettings = {
        onReadHostDirectory(handler) { window.directory = handler },
        onOpenWorkspaceComputer(handler) { window.openComputer = handler },
        async open(section) { window.sections.push(section) },
        async takeWorkspaceComputer() { window.tookSelection = true; return 'host-office' },
      }
      // Substitute only the local RPC endpoint. Keep the real UI, client
      // recovery, selection, catalog, and mock Agent implementation.
      Object.defineProperty(window, '__dshClient', { set(client) {
        Object.defineProperty(window, '__dshClient', { value: client })
        const host = { ...client.hosts[0], deviceId: 'local-desktop', name: 'Local Studio', online: true }
        const catalog = client.catalogs.get('host-studio')
        const claude = catalog.sessions.find(item => item.sessionId === 'claude:spec-1')
        Object.assign(claude, { claudeDesktop: true, cwd: '/sample-web' })
        client.catalogs.set(host.deviceId, catalog)
        client.hostRuntimeCapabilities = () => ({ hostDeviceId: host.deviceId, claudeDesktop: 'supported',
          claudeInput: window.textMode ? 'supported' : 'unsupported', claudeDesktopText: window.textMode ? 'supported' : 'unsupported' })
        client.restore = async () => client.account = { account: '本机', serverUrl: 'xw-local://desktop' }
        client.listHosts = async () => {
          if (!window.started) throw new Error('本机会话服务启动失败')
          return [host]
        }
        const open = client.connect.bind(client)
        client.connect = async host => {
          if (!window.canConnect) throw new Error('本机会话服务暂时不可用')
          await open(host)
        }
      }, configurable: true })
    })
    await page.goto(url)
    const retry = '[data-testid=local-host-retry]'
    await page.waitForSelector(retry)
    assert.match(await page.$eval('[data-testid=app-shell]', el => el.innerText), /本机会话服务启动失败/)
    assert.equal(await page.evaluate(() => window.tookSelection), undefined)
    assert.equal(await page.evaluate(() => window.directory()), null)
    assert.equal(await page.$('#login-email,[data-testid=host-empty]'), null)
    await page.evaluate(() => {
      window.started = true
      window.openComputer({ endpoint: 'xw-local://desktop', account: '本机', deviceId: 'local-desktop', action: 'connect' })
    })
    await page.waitForFunction(() => document.body.innerText.includes('本机会话服务暂时不可用'))
    assert.equal(await page.$('[data-testid=host-picker]'), null)
    const recover = async () => {
      await page.evaluate(() => { window.canConnect = true })
      await page.locator(retry).click()
      await page.waitForSelector('[data-testid=host-connection-state][data-state=connected]')
      await page.waitForSelector('[data-testid=sidebar] [data-session-id="codex:review-1"]')
    }
    await recover()
    await page.click('[data-testid=account-menu]')
    await page.waitForSelector('[data-testid=account-settings]')
    assert.equal(await page.$('[data-testid=logout],[data-testid=disconnect-host]'), null)
    assert.doesNotMatch(await page.$eval('[role=menu]', el => el.innerText), /xw-local:|登录地址/)
    await page.keyboard.press('Escape')
    await page.click('[data-testid=computer-switch]')
    await page.waitForSelector('[data-host-id=local-desktop] [data-current=true]', { visible: true })
    await waitForConnectionButton(page, '[data-testid=invite-computer]')
    await page.waitForSelector('[data-testid=invite-computer] #picker-invite', { visible: true })
    const text = await page.$eval('[data-testid=host-picker]', el => el.innerText)
    assert.match(text, /本机直连/)
    assert.match(text, /从这台电脑连接其他设备/)
    assert.doesNotMatch(text, /xw-local:|未连接服务器/)
    await page.click('[data-testid=invite-computer]')
    assert.deepEqual(await page.evaluate(() => window.sections), ['use-computer'])
    await page.keyboard.press('Escape')
    const claude = '[data-testid=sidebar] [data-session-id="claude:spec-1"]'
    await page.waitForSelector(claude + ' [title="Claude Desktop · Code"]')
    await page.click(claude)
    await page.waitForSelector('[data-message-id=claude-a1]')
    await page.waitForSelector('[data-testid=agent-readonly-notice]')
    assert.equal(await page.$('[data-testid=composer-input]'), null)
    await page.evaluate(async () => {
      window.textMode = true
      window.canConnect = false
      await window.__dshClient.disconnect()
    })
    await page.waitForSelector(retry)
    assert.ok(await page.$('[data-testid=sidebar] [data-session-id="codex:review-1"]'))
    await recover()
    await page.waitForSelector('[data-testid=composer-input][placeholder*="Claude"]')
    assert.equal(await page.$('[data-testid=composer-model]'), null)
  } finally { await context.close() }
}

export async function verifyChooseComputer(browser, url) {
  const context = await browser.createBrowserContext()
  try {
    const page = await context.newPage()
    page.setDefaultTimeout(7000)
    await page.evaluateOnNewDocument(() => {
      const account = 'fixture@example.test'
      const key = JSON.stringify(['remote.lastHost.v1', location.origin, account])
      localStorage.setItem('dsh.mock.account', JSON.stringify({ account }))
      if (location.hash === '#use-computer') localStorage.setItem(key, 'host-studio')
      else localStorage.removeItem(key)
      window.desktopLocalLogin = async () => undefined
      window.desktopSettings = {
        onReadHostDirectory() {},
        async takeWorkspaceComputer() { await new Promise(resolve => requestAnimationFrame(resolve)) },
        async open() { window.openedSharing = true },
      }
      window.desktopShell = { getHostStatus: async () => ({ hostStatus: 'ready', hostDeviceId: 'host-studio', localHost: true }) }
    })
    const picker = '[data-testid=host-picker]'
    const select = async () => {
      await page.waitForSelector('[data-testid=host-item][data-host-id=host-office]', { visible: true })
      assert.equal(await page.$('[data-testid=host-item] [data-current=true]'), null)
      assert.equal(await page.evaluate(() => location.hash || window.openedSharing), undefined)
    }
    await page.goto(url + '#settings-use-computer')
    await select()
    await page.goto('about:blank')
    await page.goto(url + '#use-computer')
    await select()
    await page.locator('[data-testid=host-item][data-host-id=host-office]').click()
    await page.waitForSelector('[data-testid=host-connection-state][data-state=connected]')
    await page.evaluate(() => { location.hash = 'use-computer' })
    await page.waitForSelector(picker + ' [data-host-id=host-office] [data-current=true]', { visible: true })
    assert.equal(await page.evaluate(() => window.openedSharing), undefined)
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
