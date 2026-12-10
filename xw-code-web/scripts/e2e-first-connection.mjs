import assert from 'node:assert/strict'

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
    await page.waitForFunction(() => document.querySelector('[data-testid=login-submit]')?.textContent.includes('打开服务器登录页'))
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
    await page.evaluate(() => { window.firstHostReady = true })
    const onlineHost = '[data-testid=host-item][data-online=true]'
    await page.waitForSelector(onlineHost)
    await page.tap(onlineHost)
    await page.waitForSelector('[data-testid=host-picker]', { hidden: true })
    await page.waitForSelector('[data-testid=app-shell]', { visible: true })
  } finally {
    await context.close()
  }
}
