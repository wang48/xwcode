import assert from 'node:assert/strict'
import { createECDH, randomBytes, randomUUID } from 'node:crypto'

// Supply the browser's subscription locally. PUT/GET/DELETE still traverse the
// real authenticated Relay; this fixture requires no third-party push account.
async function checkSubscriptionControls(page, origin) {
  const key = createECDH('prime256v1')
  const subscription = {
    endpoint: 'https://fcm.googleapis.com/fcm/send/' + randomUUID(),
    keys: { auth: randomBytes(16).toString('base64url'), p256dh: key.generateKeys().toString('base64url') },
  }
  await page.browserContext().overridePermissions(origin, ['notifications'])
  await page.evaluate(subscription => {
    let current = null
    PushManager.prototype.getSubscription = async () => current
    PushManager.prototype.subscribe = async ({ applicationServerKey }) => current = {
      options: { applicationServerKey: applicationServerKey.buffer },
      toJSON: () => subscription,
      unsubscribe: async () => { current = null; return true },
    }
  }, subscription)
  const action = () => page.click('.pwa-dialog section:last-of-type button')
  await action()
  await page.waitForFunction(() => document.querySelector('.pwa-dialog')?.textContent.includes('关闭任务通知'))
  assert.equal(await page.evaluate(async () => (await window.__dshClient.pushSettings()).subscribed), true)
  await page.click('.pwa-dialog [aria-label=关闭]')
  await page.click('[data-testid=account-menu]')
  await page.click('[data-testid=pwa-settings]')
  await page.waitForFunction(() => document.querySelector('.pwa-dialog')?.textContent.includes('关闭任务通知'))
  await action()
  await page.waitForFunction(() => document.querySelector('.pwa-dialog')?.textContent.includes('开启任务通知'))
  assert.equal(await page.evaluate(async () => (await window.__dshClient.pushSettings()).subscribed), false)
}

// Uses the signed-in browser, actual Web + Relay and the enrolled fixture Host.
export async function verifyPwaConversation(page, { origin, hostId, sessionId, checkHistory }) {
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }])
  // Chromium's mobile emulation does not emulate an iOS Home Screen launch.
  // Supply just that display-mode signal; restoration, storage and networking are real.
  await page.evaluateOnNewDocument(() => Object.defineProperty(navigator, 'standalone', { value: true }))
  const cdp = await page.createCDPSession()
  await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 59 } })
  const deviceId = await page.evaluate(() => window.__dshClient.getDeviceId())
  const target = new URLSearchParams({ host: hostId, session: sessionId, device: deviceId })
  await page.goto('about:blank')
  await page.goto(origin + '/#conversation?' + target)
  await checkHistory()
  await page.waitForFunction(() => window.__dshClient.getState() === 'connected')
  const checkStatusEdge = () => page.evaluate(() => {
    const main = document.querySelector('.shell-main')
    const edge = document.querySelector('.pwa-status-edge')
    return {
      filter: getComputedStyle(document.querySelector('.topbar')).backdropFilter,
      edgePosition: edge && getComputedStyle(edge).position,
      edgeHeight: edge?.getBoundingClientRect().height,
      edgeWidth: edge?.getBoundingClientRect().width,
      edgeColor: edge && getComputedStyle(edge).backgroundColor,
      toolbarColor: getComputedStyle(document.querySelector('.topbar')).backgroundColor,
      meta: document.querySelector('meta[name=theme-color]').content,
      contentTop: main.getBoundingClientRect().top,
      viewportWidth: innerWidth,
    }
  })
  const edge = await checkStatusEdge()
  assert.equal(edge.filter, 'none', JSON.stringify(edge))
  assert.equal(edge.edgePosition, 'fixed')
  assert.equal(edge.edgeHeight, 59)
  assert.equal(edge.edgeWidth, edge.viewportWidth)
  assert.equal(edge.contentTop, 59)
  assert.equal(edge.edgeColor, edge.toolbarColor)
  assert.equal(edge.meta.toLowerCase(), '#181818')
  // iOS can pan and shrink its visual viewport while the keyboard is open.
  // Check the fixed edge still covers the inset and the chat stays below it.
  await page.focus('[data-testid=composer-input]')
  await page.evaluate(() => {
    Object.defineProperty(visualViewport, 'offsetTop', { configurable: true, value: 44 })
    Object.defineProperty(visualViewport, 'pageTop', { configurable: true, value: 44 + window.scrollY })
    Object.defineProperty(visualViewport, 'height', { configurable: true, value: 385 })
    visualViewport.dispatchEvent(new Event('resize'))
  })
  await page.waitForFunction(() => document.querySelector('.shell').offsetHeight === 385)
  assert.equal((await checkStatusEdge()).contentTop, 44 + 59)
  assert.equal(await page.$eval('.pwa-status-edge', el => el.getBoundingClientRect().bottom), 44 + 59)
  const history = '[data-testid=chat-scroll]'
  // Let the IME resize observer finish following the latest reply, then
  // deliver the scroll-to-top event before starting a separate reader gesture.
  await page.$eval(history, async el => {
    const paint = () => new Promise(resolve => requestAnimationFrame(resolve))
    await paint()
    await paint()
    el.scrollTop = 0
    await paint()
    await paint()
  })
  await page.waitForFunction(selector => document.querySelector(selector).scrollTop === 0, {}, history)
  await page.$eval(history, el => {
    el.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 100 }))
    el.scrollTop = el.scrollHeight
  })
  await page.waitForSelector('[data-testid=header-autohide][data-hidden=true]')
  assert.ok(await page.$eval(history, el => el.getBoundingClientRect().top >= document.querySelector('.pwa-status-edge').getBoundingClientRect().bottom))
  await page.evaluate(() => {
    delete visualViewport.offsetTop
    delete visualViewport.pageTop
    delete visualViewport.height
    document.activeElement.blur()
    visualViewport.dispatchEvent(new Event('resize'))
  })
  await page.waitForFunction(() => document.querySelector('.shell-main').getBoundingClientRect().top === 59)
  await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 0 } })
  await page.waitForFunction(() => document.querySelector('.shell-main').getBoundingClientRect().top === 12)
  assert.equal(await page.evaluate(() => location.hash), '')
  await page.waitForFunction(() => Object.keys(localStorage).some(key => key.startsWith('["xw.pwa.resume.v1"') && JSON.parse(localStorage[key]).sessionId))

  await page.click('[data-testid=back-button]')
  await page.click('[data-testid=account-menu]')
  await page.click('[data-testid=theme-light]')
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'light')
  const lightEdge = await checkStatusEdge()
  assert.equal(lightEdge.filter, 'none')
  assert.equal(lightEdge.edgeColor, 'rgb(255, 255, 255)')
  assert.equal(lightEdge.toolbarColor, lightEdge.edgeColor)
  assert.equal(lightEdge.meta.toLowerCase(), '#ffffff')
  await page.click('[data-testid=account-menu]')
  await page.click('[data-testid=pwa-settings]')
  await page.waitForSelector('.pwa-dialog[open]')
  await page.waitForFunction(() => document.querySelector('.pwa-dialog')?.innerText.includes('开启任务通知'))
  assert.ok(await page.$eval('.pwa-dialog', el => el.textContent.includes('已在独立窗口打开')))
  await checkSubscriptionControls(page, origin)
  await page.click('.pwa-dialog [aria-label=关闭]')
  // Reuse the real notification message listener while keeping OS UI out of CI.
  const notify = (targetDevice, targetSession = sessionId) => page.evaluate(({ hostId, sessionId, deviceId }) => {
    navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { origin: location.origin,
      data: { type: 'xw-open-conversation', hostId, sessionId, deviceId } }))
  }, { hostId, sessionId: targetSession, deviceId: targetDevice })
  await notify('different-browser')
  assert.ok(await page.$eval('[data-testid=sessions-screen]', el => el.checkVisibility()))
  for (const [target, expected] of [
    ['cursor:hidden-session', '已隐藏 Cursor 会话'],
    ['deleted-before-opening', '可能已归档或删除'],
  ]) {
    await notify(deviceId, target)
    await page.waitForFunction(expected => document.querySelector('[data-testid=shell-error]')?.textContent.includes(expected), {}, expected)
    assert.ok(await page.$eval('[data-testid=sessions-screen]', el => el.checkVisibility()))
    await page.click('[data-testid=shell-error] button')
  }
  await notify(deviceId)
  await checkHistory()
  await page.waitForSelector('[data-testid=back-button]', { visible: true })
  await page.waitForFunction(() => !(document.querySelector('[data-testid=composer-input]')?.readOnly))
  await page.goto('about:blank')
  await page.setOfflineMode(true)
  try {
    const response = await page.goto(origin)
    assert.ok(response.fromServiceWorker())
    await checkHistory()
    assert.notEqual(await page.evaluate(() => window.__dshClient.getState()), 'connected')
  } finally {
    await page.setOfflineMode(false)
  }
  await page.waitForFunction(() => window.__dshClient.getState() === 'connected')
  await checkHistory()
  console.log('PWA verified: account menu, authenticated push settings, targeted cold and warm launch, offline conversation restore and reconnect.')
}
