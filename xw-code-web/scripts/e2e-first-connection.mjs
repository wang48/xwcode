import assert from 'node:assert/strict'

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
