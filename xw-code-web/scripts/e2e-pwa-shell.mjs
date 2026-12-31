// Run after building app/dist. PWA_DIST and CHROME_PATH can override the test inputs.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import puppeteer from 'puppeteer-core'

const notice = '[data-testid="pwa-install-notice"]'
const loginInstall = '[data-testid="pwa-install-login"]'
const guide = '.pwa-install-guide[open]'

async function checkNoticeInView(page, parent) {
  // Seeing the button before scrolling matters here, especially in the mobile dialog.
  await page.waitForFunction(selector => {
    const button = document.querySelector(selector)
    if (!button) return false
    const { left, right, top, bottom } = button.getBoundingClientRect()
    return top >= 0 && bottom <= innerHeight && left >= 0 && right <= innerWidth
      && button.contains(document.elementFromPoint((left + right) / 2, (top + bottom) / 2))
  }, {}, parent + ' ' + notice + ' [data-testid^="pwa-install-"]')
}

async function checkInstallAction(browser, origin) {
  const context = await browser.createBrowserContext()
  try {
    const page = await context.newPage()
    await page.goto(origin)
    await checkNoticeInView(page, '[data-testid="login-screen"]')
    // Supply a one-use browser offer. The click is real; the OS dialog and
    // dismissal are simulated so the suite never installs a system application.
    const defaultAllowed = await page.evaluate(() => {
      const offer = new Event('beforeinstallprompt', { cancelable: true })
      let resolveChoice
      offer.userChoice = new Promise(resolve => { resolveChoice = resolve })
      offer.prompt = async () => {
        window.installClickWasActive = navigator.userActivation.isActive
        const choice = { outcome: 'dismissed', platform: 'web' }
        resolveChoice(choice)
        return choice
      }
      return window.dispatchEvent(offer)
    })
    assert.equal(defaultAllowed, true, 'browser installation promotion was suppressed')
    await page.click(loginInstall)
    await page.waitForFunction(() => window.installClickWasActive === true)
    await page.evaluate(() => window.dispatchEvent(new Event('appinstalled')))
    await page.waitForSelector(loginInstall, { hidden: true })
  } finally {
    await context.close()
  }
}

async function checkMobileInstall(browser, origin) {
  const context = await browser.createBrowserContext()
  try {
    // Model iOS's lack of a native install event and its standalone flag.
    // The real Share sheet belongs to iOS, outside the web page.
    const ios = await context.newPage()
    await ios.setUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1')
    await ios.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })
    await ios.evaluateOnNewDocument(() => {
      window.addEventListener('beforeinstallprompt', event => event.stopImmediatePropagation(), { capture: true })
    })
    await ios.goto(origin)
    await checkNoticeInView(ios, '[data-testid="login-screen"]')
    await ios.tap(loginInstall)
    await ios.waitForSelector(guide, { visible: true })
    assert.match(await ios.$eval(guide, el => el.textContent), /分享.*添加到主屏幕/)
    await ios.tap('.pwa-install-guide[open] button[aria-label="关闭安装指引"]')
    await ios.waitForSelector('#login-password', { visible: true })

    // The shell runs in its normal browser mode. Only login and the empty host
    // directory are fixtures, so this flow needs no relay or real credentials.
    await ios.evaluate(() => {
      window.__dshClient.login = async () => ({ account: 'reader@example.test', serverUrl: location.origin })
      window.__dshClient.listHosts = async () => []
    })
    await ios.type('#login-email', 'reader@example.test')
    await ios.type('#login-password', 'local-fixture')
    await ios.tap('[data-testid="login-submit"]')
    await checkNoticeInView(ios, '[data-testid="host-picker"]')
    await ios.tap('[aria-label="关闭电脑列表"]')
    await checkNoticeInView(ios, '.shell-main')
    await ios.tap(notice + ' [aria-label="关闭安装提示"]')
    await ios.waitForSelector(notice, { hidden: true })
    await ios.tap('[data-testid="pwa-install-toolbar"]')
    await ios.waitForSelector(guide, { visible: true })
    await ios.reload()
    await ios.waitForSelector(loginInstall, { visible: true })
    assert.equal(await ios.$(notice), null, 'dismissal must survive a reload')
    await ios.tap(loginInstall)
    await ios.waitForSelector(guide, { visible: true })
    await ios.evaluateOnNewDocument(() => Object.defineProperty(navigator, 'standalone', { value: true }))
    await ios.reload()
    await ios.waitForSelector('#login-password', { visible: true })
    assert.equal(await ios.$(loginInstall), null)

    console.log('iOS browser installation prompts and standalone launch passed.')
    const mobileShell = await context.newPage()
    // The native WebViews consume these commands. Headless Chrome must not
    // hand a real touch gesture to the operating system's protocol handler.
    await mobileShell.evaluateOnNewDocument(() => {
      window.appearanceCommands = []
      navigation.addEventListener('navigate', event => {
        if (!event.destination.url.startsWith('xwcode:')) return
        event.preventDefault()
        window.appearanceCommands.push(event.destination.url)
      })
    })
    const commands = () => mobileShell.evaluate(() => window.appearanceCommands)
    await mobileShell.setUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 XWCodeMobile/1.0')
    await mobileShell.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })
    const systemScheme = value => mobileShell.emulateMediaFeatures([{ name: 'prefers-color-scheme', value }])
    const assertPalette = async (choice, palette) => {
      await mobileShell.waitForFunction((choice, palette) => {
        const root = document.documentElement
        return root.dataset.xwThemePreference === choice && root.dataset.theme === palette
      }, {}, choice, palette)
    }
    await systemScheme('light')
    await mobileShell.goto(origin)
    await mobileShell.waitForSelector('#login-password', { visible: true })
    assert.equal(await mobileShell.$(loginInstall), null)
    assert.equal(await mobileShell.$(notice), null)
    assert.equal(await mobileShell.evaluate(() => document.documentElement.hasAttribute('data-ios-standalone')), true)
    await assertPalette('system', 'light')
    await systemScheme('dark')
    await assertPalette('system', 'dark')
    const appearance = 'select[aria-label="外观"]'
    await mobileShell.select(appearance, 'light')
    await assertPalette('light', 'light')
    assert.deepEqual(await commands(), ['xwcode://appearance?value=light'])
    await mobileShell.reload()
    await mobileShell.waitForSelector('#login-password', { visible: true })
    await assertPalette('light', 'light')
    await mobileShell.select(appearance, 'dark')
    await systemScheme('light')
    await assertPalette('dark', 'dark')
    await mobileShell.select(appearance, 'system')
    await assertPalette('system', 'light')

    await mobileShell.evaluate(() => {
      window.__dshClient.login = async () => ({ account: 'reader@example.test', serverUrl: location.origin })
      window.__dshClient.listHosts = async () => []
    })
    await mobileShell.locator('#login-email').fill('reader@example.test')
    await mobileShell.type('#login-password', 'local-fixture')
    await mobileShell.tap('[data-testid="login-submit"]')
    await mobileShell.waitForSelector('[data-testid="host-picker"]', { visible: true })
    assert.equal(await mobileShell.$(notice), null)
    await mobileShell.tap('[aria-label="关闭电脑列表"]')
    await mobileShell.waitForSelector('[data-testid="host-picker"]', { hidden: true })
    await mobileShell.tap('[data-testid="account-menu"]')
    await mobileShell.waitForSelector('[data-testid="theme-dark"]', { visible: true })
    assert.equal(await mobileShell.$('[data-testid="pwa-settings"]'), null)
    assert.equal(await mobileShell.$('[data-testid^="pwa-install-"]'), null)
    await mobileShell.tap('[data-testid="theme-dark"]')
    await assertPalette('dark', 'dark')
    assert.deepEqual(await commands(), [
      'xwcode://appearance?value=dark', 'xwcode://appearance?value=system', 'xwcode://appearance?value=dark',
    ])
    // The wrapper restores the explicit app choice when entering another origin.
    await mobileShell.evaluate(() => localStorage.setItem('dsh.theme', 'light'))
    await mobileShell.evaluateOnNewDocument(() => { window.xwNativeThemePreference = 'dark' })
    await mobileShell.goto(origin + '/?theme=light')
    await mobileShell.waitForSelector('#login-password', { visible: true })
    await assertPalette('dark', 'dark')
    // Android may supply the saved preference after the page commits.
    await mobileShell.evaluate(() => {
      window.xwNativeThemePreference = 'system'
      window.dispatchEvent(new Event('xw-native-preference'))
    })
    await assertPalette('system', 'light')
    console.log('Mobile shell appearance commands and theme restoration passed.')
  } finally {
    await context.close()
  }
}

async function checkInsecureInstall(browser, origin) {
  const context = await browser.createBrowserContext()
  try {
    const page = await context.newPage()
    const lan = new URL(origin)
    lan.hostname = 'pwa-http.test'
    // Keep the synthetic HTTP origin in Chromium, but route its requests to
    // this suite's loopback server. System proxies can intercept test domains
    // despite Chrome's resolver rules and return their own empty error page.
    await page.setRequestInterception(true)
    page.on('request', request => {
      const route = async () => {
        const url = new URL(request.url())
        if (url.origin !== lan.origin) return request.continue()
        const target = new URL(origin)
        target.pathname = url.pathname
        target.search = url.search
        const headers = { ...request.headers(), 'accept-encoding': 'identity' }
        delete headers.host
        const response = await fetch(target, {
          method: request.method(), headers,
          body: request.postData(), redirect: 'manual', signal: AbortSignal.timeout(10000),
        })
        await request.respond({ status: response.status, headers: Object.fromEntries(response.headers),
          body: Buffer.from(await response.arrayBuffer()) })
      }
      void route().catch(() => request.abort().catch(() => {}))
    })
    const response = await page.goto(lan.href)
    assert.equal(response.status(), 200, 'the synthetic HTTP origin must serve the built app')
    assert.equal(new URL(page.url()).origin, lan.origin)
    assert.equal(await page.evaluate(() => isSecureContext), false)
    await checkNoticeInView(page, '[data-testid="login-screen"]')
    assert.match(await page.$eval(notice, el => el.textContent), /HTTPS/)
    await page.click(loginInstall)
    await page.waitForSelector(guide, { visible: true })
    assert.match(await page.$eval(guide, el => el.textContent), /HTTPS/)
  } finally {
    await context.close()
  }
}

async function checkNotificationClick(worker, page, target) {
  // A system-trusted click is unavailable in headless mode. Use the deployed
  // worker and real MessagePorts, recording only the OS-level window actions.
  // Start with a controlled document before its application scripts mount.
  await page.setJavaScriptEnabled(false)
  try {
    await page.reload()
  } finally {
    await page.setJavaScriptEnabled(true)
  }
  assert.equal(await page.evaluate(() => !!navigator.serviceWorker.controller && !window.__dshClient), true)
  const click = () => worker.evaluate(async target => {
    const originalFocus = WindowClient.prototype.focus
    const originalOpen = clients.openWindow
    const actions = []
    WindowClient.prototype.focus = async function () { actions.push('focus'); return this }
    clients.openWindow = async url => { actions.push(url); return { url } }
    try {
      let work
      self.dispatchEvent(Object.assign(new Event('notificationclick'), {
        notification: { close() {}, data: target }, waitUntil(promise) { work = promise },
      }))
      await work
      return actions
    } finally {
      WindowClient.prototype.focus = originalFocus
      clients.openWindow = originalOpen
    }
  }, target)
  await page.evaluate(() => {
    navigator.serviceWorker.addEventListener('message', event => {
      if (event.data?.type === 'xw-open-conversation') event.ports[0].postMessage({ type: 'xw-conversation-received' })
    }, { once: true })
  })
  assert.deepEqual(await click(), ['focus'])
  // The one-shot listener is now gone; the same still-open tab cannot ACK.
  const query = new URLSearchParams({ host: target.hostId, session: target.sessionId, device: target.deviceId })
  assert.deepEqual(await click(), [new URL('/#conversation?' + query, page.url()).href])
}

async function checkStorageFailure(worker) {
  // A running worker can lose access to storage between page loads.
  const result = await worker.evaluate(async () => {
    const { open, match } = caches
    caches.open = caches.match = async () => { throw new DOMException('Storage unavailable', 'SecurityError') }
    try {
      let response
      self.dispatchEvent(Object.assign(new Event('fetch'), {
        request: new Request('/favicon.svg', { cache: 'reload' }),
        respondWith(promise) { response = promise },
      }))
      const asset = await response
      return asset.ok && (await asset.text()).includes('<svg')
    } finally {
      caches.open = open
      caches.match = match
    }
  })
  assert.ok(result, 'online shell assets should load even if Cache Storage is unavailable')
}

async function checkLogoutNotifications(page) {
  await page.evaluate(() => {
    window.__dshClient.login = async () => ({ account: 'reader@example.test', serverUrl: location.origin })
    window.__dshClient.listHosts = async () => []
    window.__dshClient.logout = async () => {}
    PushManager.prototype.getSubscription = async () => ({
      async unsubscribe() {
        window.unsubscribeAttempted = true
        throw new Error('Push service unavailable')
      },
    })
  })
  await page.type('#login-email', 'reader@example.test')
  await page.type('#login-password', 'local-fixture')
  await page.click('[data-testid="login-submit"]')
  await page.locator('[aria-label="关闭电脑列表"]').click()
  await page.locator('[data-testid="account-menu"]').click()
  await page.locator('[data-testid="logout"]').click()
  await page.waitForSelector('#login-password', { visible: true })
  await page.waitForFunction(async () => window.unsubscribeAttempted &&
    !(await (await navigator.serviceWorker.ready).getNotifications()).length, { timeout: 5000 })
}

async function checkPushNotifications(browser, page, origin, target) {
  // The install tests opened other contexts with the same scope. Select the
  // activated worker controlling this page, after all those contexts have closed.
  await page.bringToFront()
  const scope = await page.evaluate(async () => (await navigator.serviceWorker.ready).scope)
  assert.equal(scope, origin + '/')
  assert.equal(await page.evaluate(() => Notification.permission), 'granted')
  const cdp = await page.createCDPSession()
  try {
    const { targetInfo } = await cdp.send('Target.getTargetInfo')
    const versions = new Map()
    cdp.on('ServiceWorker.workerVersionUpdated', update => {
      for (const version of update.versions) versions.set(version.versionId, version)
    })
    await cdp.send('ServiceWorker.enable')
    await cdp.send('ServiceWorker.startWorker', { scopeURL: scope })
    let active
    const deadline = Date.now() + 15000
    do {
      active = [...versions.values()].find(v => v.scriptURL === origin + '/sw.js' &&
        v.controlledClients?.includes(targetInfo.targetId) && v.status === 'activated' && v.runningStatus === 'running')
      if (!active) await delay(50)
    } while (!active && Date.now() < deadline)
    assert.ok(active, 'Missing activated worker for test tab: ' + JSON.stringify([...versions.values()]))
    const workerTarget = await browser.waitForTarget(t => t.browserContext() === page.browserContext() &&
      t.type() === 'service_worker' && t.url() === active.scriptURL)
    const worker = await workerTarget.worker()
    await checkStorageFailure(worker)
    for (const kind of ['approval', 'completed']) {
      await cdp.send('ServiceWorker.deliverPushMessage', { origin, registrationId: active.registrationId,
        data: JSON.stringify({ ...target, kind }) })
      const body = kind === 'approval' ? '会话正在等待你的批准' : '本轮任务已完成'
      const tag = JSON.stringify([target.deviceId, target.hostId, target.sessionId, kind])
      // Notification delivery doesn't paint the document. Poll the persistent
      // notifications from Node, independently of headless tab animation frames.
      const until = Date.now() + 15000
      let notification
      do {
        notification = await page.evaluate(async tag => {
          const [item] = await (await navigator.serviceWorker.ready).getNotifications({ tag })
          return item && { title: item.title, body: item.body, data: item.data }
        }, tag)
        if (!notification) await delay(100)
      } while (!notification && Date.now() < until)
      assert.deepEqual(notification, { title: 'XW Code', body, data: target }, kind + ' push must display its notification')
    }
    await checkLogoutNotifications(page)
    await checkNotificationClick(worker, page, target)
  } finally { await cdp.detach() }
}

// Reuse the stopped origin. Keep the navigation socket open without sending
// headers, as can happen when a reachable LAN server stops answering.
async function checkStalledNavigation(browser, origin) {
  let received = false
  let restarting = false
  const stalled = createServer((req, res) => {
    if (req.url === '/' && !restarting) received = true
    else if (req.url === '/index.html') res.writeHead(403).end('Access denied')
    else res.writeHead(503).end()
  })
  stalled.listen(Number(new URL(origin).port), '127.0.0.1')
  await once(stalled, 'listening')
  const page = await browser.newPage()
  try {
    const response = await page.goto(origin + '/#conversation?host=host-A&session=session-B&device=device-C',
      { waitUntil: 'domcontentloaded', timeout: 12000 })
    assert.ok(received, 'the worker should try the current online shell')
    assert.ok(response.fromServiceWorker())
    await page.waitForFunction(() => !!window.__dshClient)
    restarting = true
    const fallback = await page.goto(origin, { waitUntil: 'domcontentloaded' })
    assert.equal(fallback.status(), 200)
    await page.waitForFunction(() => !!window.__dshClient)
    assert.equal((await page.goto(origin + '/index.html')).status(), 403)
    assert.equal((await page.goto(origin + '/?pair=test-only')).status(), 503)
  } finally {
    const closed = new Promise(resolve => stalled.close(resolve))
    stalled.closeAllConnections()
    await page.close()
    await closed
  }
}

const app = path.resolve(import.meta.dirname, '../app')
const copyPrefix = path.join(os.tmpdir(), 'xw-pwa-shell-')
const dist = await fs.mkdtemp(copyPrefix)
await fs.cp(path.resolve(process.env.PWA_DIST || path.join(app, 'dist')), dist, { recursive: true })
const server = spawn(process.execPath, ['server/serve.mjs'], {
  cwd: app,
  env: { ...process.env, PORT: '0', HOST: '127.0.0.1', BACKEND: 'http://127.0.0.1:1',
    STATIC_ROOT: dist },
  stdio: ['ignore', 'pipe', 'inherit'],
  windowsHide: true,
})
const lines = createInterface({ input: server.stdout })
let browser
try {
  const [line] = await once(lines, 'line', { signal: AbortSignal.timeout(15_000) })
  const origin = line.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]
  assert.ok(origin, line)
  browser = await puppeteer.launch({ ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }),
    headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage', '--no-proxy-server', '--host-resolver-rules=MAP pwa-http.test 127.0.0.1'] })
  await browser.defaultBrowserContext().overridePermissions(origin, ['notifications'])
  let page = await browser.newPage()
  const devtools = await page.createCDPSession()
  await page.evaluateOnNewDocument(() => {
    window.policyViolations = []
    document.addEventListener('securitypolicyviolation', event => window.policyViolations.push(event.effectiveDirective))
  })
  const entry = await page.goto(origin)
  assert.match(entry.headers()['content-security-policy'], /frame-ancestors 'none'/)
  const policy = await page.$eval('meta[http-equiv="Content-Security-Policy"]', el => el.content)
  assert.match(policy, /script-src 'self' 'sha256-[A-Za-z0-9+/=]+'/)
  assert.doesNotMatch(policy, /unsafe-inline|unsafe-eval/)
  assert.equal(await page.evaluate(() => document.querySelector('[onclick]') === null), true)
  await page.waitForFunction(() => !!navigator.serviceWorker.controller)
  assert.deepEqual(await page.evaluate(() => window.policyViolations), [], 'the Web boot policy permits the theme, app and worker')
  const { errors, data } = await devtools.send('Page.getAppManifest')
  assert.deepEqual(errors, [])
  assert.equal(JSON.parse(data).display, 'standalone')
  assert.deepEqual((await devtools.send('Page.getInstallabilityErrors')).installabilityErrors, [])
  await checkInstallAction(browser, origin)
  await checkMobileInstall(browser, origin)
  await checkInsecureInstall(browser, origin)
  await page.evaluate(async () => {
    await fetch('/api/v1/account/devices', { headers: { Authorization: 'Bearer test-only' } })
    await fetch('/?secret=test-only')
  })
  const cacheEntries = await page.evaluate(async () => {
    const [key] = (await caches.keys()).filter(key => key.startsWith('xw-code-pwa-shell-'))
    return (await (await caches.open(key)).keys()).map(req => new URL(req.url).pathname + new URL(req.url).search)
  })
  assert.ok(cacheEntries.includes('/index.html') && cacheEntries.some(path => /^\/assets\/.+\.js$/.test(path)))
  assert.ok(cacheEntries.every(path => !path.includes('?') && !path.startsWith('/api/') && !/\.(map|gz)$/.test(path)))
  let wire = 0
  let raw = 0
  for (const asset of cacheEntries.filter(file => /^\/assets\/.+\.(js|css)$/.test(file))) {
    const original = await fs.readFile(path.join(dist, asset))
    const response = await fetch(origin + asset, { headers: { 'accept-encoding': 'gzip' } })
    if (original.length >= 1024) assert.equal(response.headers.get('content-encoding'), 'gzip', asset)
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), original, asset)
    raw += original.length
    wire += Number(response.headers.get('content-length'))
  }
  assert.ok(wire > 0 && wire < raw)
  console.log('Web shell JS/CSS transfer (bytes)', { raw, wire })

  // DevTools delivers the payload to the real worker; no live push account is required.
  const target = { hostId: 'host-A', sessionId: 'session-B', deviceId: 'device-C' }
  await checkPushNotifications(browser, page, origin, target)

  // Simulate a deployment removing the previous hashed bundle. A live tab
  // must still read it, while the replacement worker waits with its own shell.
  const script = cacheEntries.find(url => /^\/assets\/.+\.js$/.test(url))
  const replacement = script.replace('.js', '-upgrade.js')
  await fs.rename(path.join(dist, script), path.join(dist, replacement))
  for (const name of ['index.html', 'sw.js']) {
    const file = path.join(dist, name)
    const contents = await fs.readFile(file, 'utf8')
    await fs.writeFile(file, contents.replace(script.slice(1), replacement.slice(1))
      .replace(/(cacheName = prefix \+ '[a-f0-9]+)'/, "$1-test-upgrade'"))
  }
  const otherCache = 'unrelated-test-cache'
  await page.evaluate(async key => {
    await caches.open(key)
    await (await navigator.serviceWorker.ready).update()
  }, otherCache)
  await page.waitForFunction(async () => (await navigator.serviceWorker.ready).waiting?.state === 'installed')
  assert.equal(await page.evaluate(async url => (await fetch(url)).status, script), 200)
  assert.ok(await page.evaluate(async file => {
    const key = (await caches.keys()).find(name => name.endsWith('-test-upgrade'))
    if (!key) return false
    const cache = await caches.open(key)
    const index = await cache.match('/index.html')
    return index?.ok && (await index.text()).includes(file.slice(1)) && (await cache.match(file))?.ok
  }, replacement), 'the waiting shell must have matching HTML and JavaScript before shutdown')

  // Closing the last controlled document starts activation asynchronously.
  // Observe the replacement from an unrelated blank tab so the observer
  // neither keeps the old worker alive nor races the first offline navigation.
  const offline = await browser.newPage()
  const observer = await offline.createCDPSession()
  const versions = new Map()
  observer.on('ServiceWorker.workerVersionUpdated', ({ versions: updates }) => {
    for (const version of updates) {
      if (version.scriptURL === origin + '/sw.js') versions.set(version.versionId, version.status)
    }
  })
  await observer.send('ServiceWorker.enable')
  const installed = () => [...versions].find(([, state]) => state === 'installed')?.[0]
  const waitingUntil = Date.now() + 5000
  while (!installed() && Date.now() < waitingUntil) await delay(25)
  const replacementId = installed()
  assert.ok(replacementId, 'missing waiting shell worker: ' + JSON.stringify([...versions]))
  await page.close()
  const stopped = once(server, 'exit')
  server.kill()
  await stopped
  const deadline = Date.now() + 30000
  while (versions.get(replacementId) !== 'activated' && Date.now() < deadline) await delay(25)
  assert.equal(versions.get(replacementId), 'activated', 'the replacement worker must activate after the last client closes')
  await observer.detach()
  page = offline
  console.log('Replacement shell activated. Navigating without the origin server.')
  page.on('requestfailed', request => {
    if (['document', 'script', 'stylesheet'].includes(request.resourceType())) {
      console.error('Offline shell request failed', request.resourceType(), request.failure()?.errorText)
    }
  })
  const remaining = () => Math.max(1, deadline - Date.now())
  const response = await page.goto(origin + '/#conversation?host=host-A&session=session-B&device=device-C',
    { waitUntil: 'domcontentloaded', timeout: remaining() })
  assert.equal(response.fromServiceWorker(), true)
  await page.waitForFunction(() => document.readyState === 'complete' && !!window.__dshClient, { timeout: remaining() })
  await page.waitForFunction(() => [...document.scripts].some(script => script.src.endsWith('-upgrade.js')))
  const cachesAfterUpgrade = await page.evaluate(() => caches.keys())
  assert.ok(cachesAfterUpgrade.includes(otherCache))
  assert.equal(cachesAfterUpgrade.filter(key => key.startsWith('xw-code-pwa-shell-')).length, 1)
  assert.equal(await page.evaluate(async () => {
    try { await fetch('/api/v1/account/devices'); return true } catch { return false }
  }), false)
  await page.close()
  await checkStalledNavigation(browser, origin)
  console.log('PWA shell passed: install notices and guides, browser installability, notifications, shell upgrade, offline and stalled-origin cold starts, and private-request isolation.')
} finally {
  lines.close()
  if (!server.killed) server.kill()
  await browser?.close()
  if (path.dirname(dist) === path.dirname(copyPrefix) && dist.startsWith(copyPrefix)) await fs.rm(dist, { recursive: true, force: true })
}
