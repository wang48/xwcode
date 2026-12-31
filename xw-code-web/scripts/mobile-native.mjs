// Run after building app/. Serve only built assets in an isolated browser profile.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { assertWorkspaceAction } from './e2e-first-connection.mjs'

const puppeteer = createRequire(import.meta.url)('puppeteer-core')
const dist = path.resolve(process.env.APP_DIST ?? path.join(import.meta.dirname, '../app/dist'))
const shell = await readFile(new URL('../../xw-code-mobile-web/shell.js', import.meta.url), 'utf8')
const bars = await readFile(new URL('../../xw-code-android/app/src/main/assets/android-bars.js', import.meta.url), 'utf8')
const browser = await puppeteer.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' })
const input = '#composer-input'
const row = '[data-testid="sessions-screen"] [data-session-id="s-1"]'
const picker = '.endpoint-picker button'
const guard = '#native-leave[open]'
try {
  const page = await browser.newPage()
  page.setDefaultTimeout(12000)
  await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })
  // Use the actual file origin. An HTTP fixture adds its own host to the server suggestions.
  const pickerUrl = new URL('../../xw-code-mobile-web/connect.html', import.meta.url)
  await page.setRequestInterception(true)
  page.on('request', async request => {
    const { protocol, pathname } = new URL(request.url())
    if (protocol === 'file:' && pathname === pickerUrl.pathname) return request.continue()
    const file = pathname === '/' ? 'index.html' : pathname.slice(1)
    if (!/^(index\.html|assets\/[\w.-]+\.(js|css))$/.test(file)) return request.abort()
    const contentType = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }[path.extname(file)]
    await request.respond({ contentType, body: await readFile(path.join(dist, file)) })
  })
  await page.evaluateOnNewDocument(() => {
    window.commands = []
    window.policyViolations = []
    document.addEventListener('securitypolicyviolation', event => window.policyViolations.push(event.effectiveDirective))
    navigation.addEventListener('navigate', event => {
      if (!event.destination.url.startsWith('xwcode:')) return
      event.preventDefault()
      window.commands.push(event.destination.url)
    })
    window.confirm = () => false // WKWebView without a JS dialog delegate
    window.XWSystemBars = { color(value) { window.barColor = value } }
  })
  const visible = selector => page.waitForSelector(selector, { visible: true })
  const tap = async selector => { await visible(selector); await page.tap(selector) }
  const commands = () => page.evaluate(() => window.commands)
  const navigate = (back = false) => page.evaluate(back => window.xwNativeNavigation(back), back)
  // Exercise the same self-contained page packaged by both native targets.
  pickerUrl.hash = new URLSearchParams({ address: 'https://retry.test', error: 'HTTP 503', retry: '1' })
  await page.setUserAgent('Mozilla/5.0 (iPhone) Mobile XWCodeMobile/1.0')
  await page.goto(pickerUrl.href)
  const policy = await page.$eval('meta[http-equiv="Content-Security-Policy"]', el => el.content)
  assert.match(policy, /script-src 'sha256-[A-Za-z0-9+/=]+';/, 'the offline picker pins its bundled script')
  assert.match(policy, /connect-src 'none'/)
  const submit = '[data-testid="login-submit"]'
  const field = '#login-server'
  await visible(field)
  assert.deepEqual(await page.evaluate(() => window.policyViolations), [], 'the offline picker boots within its script policy')
  assert.equal(await page.$eval(submit, el => el.textContent), '重试连接')
  await assertWorkspaceAction(page, submit)
  assert.ok(await page.$eval(submit, el => el.offsetHeight >= 44 && el.offsetWidth >= 44))
  await tap(submit)
  assert.deepEqual(await commands(), ['xwcode://retry'])
  await page.focus(field)
  // Reproduce the iPhone 17e WKWebView caret pan with an on-screen keyboard.
  await page.evaluate(() => {
    Object.assign(document.body.style, { position: 'relative', transform: 'translateZ(0)', minHeight: '1062px' })
    Object.defineProperty(visualViewport, 'height', { configurable: true, value: 447 })
    Object.defineProperty(visualViewport, 'offsetTop', { configurable: true, get: () => scrollY })
    window.scrollTo(0, 218)
    if (scrollY !== 218) throw new Error('Expected a panned document')
    visualViewport.dispatchEvent(new Event('resize'))
  })
  await page.waitForFunction(() => {
    const form = document.querySelector('.mobile-connect').getBoundingClientRect()
    const input = document.querySelector('#login-server')
    return document.activeElement === input && Math.abs(form.top) < 1 && Math.abs(form.bottom - 447) < 1 &&
      input.getBoundingClientRect().top > 47 && document.querySelector('button[type=submit]').getBoundingClientRect().bottom <= 447
  })
  await page.$eval(field, el => el.select())
  await page.keyboard.type('http://test.invalid:0')
  assert.equal(await page.$('[data-testid="login-error"]'), null)
  await tap(submit)
  await visible('[data-testid="login-error"]')
  assert.deepEqual(await commands(), ['xwcode://retry'])
  await page.$eval(field, el => el.select())
  await page.keyboard.type('https://retry.test')
  assert.equal(await page.$eval(submit, el => el.textContent), '下一步')
  await page.keyboard.press('Enter')
  assert.deepEqual(await commands(), ['xwcode://retry', 'xwcode://connect?url=' + encodeURIComponent('https://retry.test/')])
  console.log('PASS mobile connection retry, validation and edited address')

  await page.reload()
  await visible(field)
  const enterAddress = async address => {
    await page.$eval(field, el => el.select())
    await page.keyboard.type(address)
    await tap(submit)
  }
  await enterAddress('http://public.example:8080')
  assert.deepEqual(await commands(), [])
  await enterAddress('http://100.75.10.2:8080')
  assert.deepEqual(await commands(), [])
  await tap('.login-http-trust input')
  await tap(submit)
  assert.deepEqual(await commands(), ['xwcode://connect?url=' + encodeURIComponent('http://100.75.10.2:8080/')])
  await enterAddress('http://100.75.10.3:8080')
  assert.equal((await commands()).length, 1)
  console.log('PASS private HTTP requires trust for this origin, public HTTP stays blocked')

  // A landscape iPhone can have just 98px above the software keyboard.
  await page.reload()
  await visible(field)
  await page.focus(field)
  await page.setViewport({ width: 844, height: 390, isMobile: true, hasTouch: true, isLandscape: true })
  await page.evaluate(() => {
    Object.defineProperty(visualViewport, 'height', { configurable: true, value: 98 })
    visualViewport.dispatchEvent(new Event('resize'))
  })
  await page.waitForFunction(() => document.querySelector('.mobile-connect').offsetHeight === 98)
  const inView = (el, inset = 47) => {
    const r = el.getBoundingClientRect()
    return r.top >= 0 && r.bottom <= visualViewport.height && r.left >= inset && r.right <= innerWidth - inset &&
      el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))
  }
  assert.ok(await page.$eval(submit, inView), 'Retry must be tappable')
  assert.ok(await page.$eval('[data-testid="login-error"]', inView), 'Show the server error above the keyboard')
  await page.$eval(field, el => el.select())
  await page.keyboard.type('https://new.test')
  assert.ok(await page.$eval(field, inView), 'Address must be editable')
  assert.ok(await page.$eval(submit, inView), 'Connect must be tappable')
  await tap(submit)
  assert.deepEqual(await commands(), ['xwcode://connect?url=' + encodeURIComponent('https://new.test/')])
  console.log('PASS mobile landscape connection and retry above the keyboard')

  await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })
  await page.setUserAgent('Mozilla/5.0 (Linux; Android 14) Mobile XWCodeMobile/1.0')
  await page.goto('https://mobile.test/?mock=1')
  await visible('#login-email')
  await page.evaluate(shell)
  await tap(field)
  await visible('.login-suggestions')
  assert.equal(await navigate(true), 'handled')
  await page.waitForSelector('.login-suggestions', { hidden: true })
  assert.equal(await page.$eval(field, el => el.closest('dialog').open && el.value), 'https://mobile.test',
    'Back should close address suggestions without dismissing the login form')
  await page.reload() // Continue with the old-shell compatibility checks.
  await visible('#login-email')
  await page.type('#login-email', 'test@example.test')
  await page.type('#login-password', 'fixture')
  await tap('[data-testid="login-submit"]')
  await tap('[data-host-id="host-studio"]')
  await tap(row)
  await visible(input)
  await page.type(input, 'keep this draft')
  assert.equal(await page.evaluate(() => window.xwNativePendingDrafts), true)

  // Old shell: system Back consumes an in-document entry, not the live WebView.
  await page.evaluate(() => history.back())
  await tap(guard + ' .btn-ghost')
  assert.equal(await page.$eval(input, el => el.value), 'keep this draft')
  await tap('[data-testid="back-button"]')
  await tap('[data-testid="host-menu"]')
  await tap(picker)
  await tap(guard + ' .btn-ghost')
  await visible(picker)
  assert.deepEqual(await commands(), [])
  await tap(picker)
  await tap(guard + ' .btn-primary')
  assert.deepEqual(await commands(), ['xwcode://servers'])

  // New shell: a server command must not close the sheet; native Back should.
  await page.evaluate(shell + '\n' + bars)
  await tap(picker)
  assert.deepEqual(await commands(), ['xwcode://servers', 'xwcode://servers'])
  assert.equal(await page.$(guard), null, 'only the native prompt should be shown')
  assert.equal(await navigate(), 'confirm')
  assert.equal(await navigate(true), 'handled')
  await tap(row)
  await visible(input)
  assert.equal(await page.$eval(input, el => el.value), 'keep this draft')
  await tap('[data-testid="chat-title"]')
  await visible('.full-session-title:popover-open')
  assert.equal(await navigate(true), 'handled')
  await page.waitForSelector('.full-session-title:popover-open', { hidden: true })
  assert.ok(await page.$(input), 'Back closes session information before leaving the mobile chat')
  assert.equal(await page.$eval(input, el => el.value), 'keep this draft')
  await page.$eval(input, el => el.select())
  await page.keyboard.press('Backspace')
  assert.equal(await navigate(), 'clean')
  assert.equal(await page.evaluate(() => {
    const data = document.createElement('canvas').toDataURL().split(',')[1]
    const transfer = new DataTransfer()
    transfer.items.add(new File([Uint8Array.from(atob(data), c => c.charCodeAt(0))], 'draft.png', { type: 'image/png' }))
    document.querySelector('#composer-input').dispatchEvent(new ClipboardEvent('paste', { bubbles: true, clipboardData: transfer }))
    return window.xwNativeNavigation(false)
  }), 'confirm', 'reading an image is already pending')
  await visible('[data-testid="remove-image"]')
  assert.equal(await navigate(true), 'handled')
  await visible(row)
  assert.equal(await navigate(true), 'confirm', 'the hidden chat still owns an image')
  await tap('[data-testid="sidebar-toggle"]')
  await visible('.drawer-open')
  assert.equal(await navigate(true), 'handled')
  await tap(row)
  await visible('[data-testid="remove-image"]')

  // Model uiMode changing while WebView's matchMedia remains stale.
  async function systemTheme(night, expected) {
    await page.evaluate(night => {
      window.xwNativeSystemDark = night
      window.dispatchEvent(new Event('xw-native-preference'))
    }, night)
    await page.waitForFunction(theme => document.documentElement.dataset.theme === theme &&
      window.barColor === getComputedStyle(document.documentElement).getPropertyValue('--workspace-shell').trim(), {}, expected)
  }
  await systemTheme(true, 'dark')
  await systemTheme(false, 'light')

  // A picture must not force the editor and Send onto a hidden second row.
  await page.setViewport({ width: 568, height: 320, isMobile: true, hasTouch: true, isLandscape: true })
  await page.focus(input)
  await page.evaluate(() => {
    Object.defineProperty(visualViewport, 'height', { configurable: true, value: 98 })
    visualViewport.dispatchEvent(new Event('resize'))
  })
  await page.waitForFunction(() => document.querySelector('.shell').offsetHeight === 98)
  for (const selector of [input, '.composer .send-btn', '.composer-image .attachment-preview', '[data-testid="remove-image"]']) {
    assert.ok(await page.$eval(selector, inView, 0), `${selector} is covered by the landscape keyboard`)
  }
  assert.ok(await page.$eval(input, el => {
    const style = getComputedStyle(el)
    const contentHeight = el.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)
    return contentHeight >= 2 * parseFloat(style.lineHeight)
  }), 'A draft wrapping around the photo needs two full lines')
  await tap('[data-testid="remove-image"]')
  await page.waitForSelector('[data-testid="remove-image"]', { hidden: true })
  await page.evaluate(() => {
    delete visualViewport.height
    visualViewport.dispatchEvent(new Event('resize'))
  })
  await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })
  console.log('PASS mobile landscape attachment preview, removal and Send target')
  assert.equal(await navigate(), 'clean')
  assert.equal(await navigate(true), 'handled')
  await tap('[data-testid="account-menu"]')
  await tap('[data-testid="theme-light"]')
  await systemTheme(true, 'light')
  assert.equal(await navigate(true), 'clean')
  await page.setViewport({ width: 1024, height: 768, isMobile: true, hasTouch: true })
  await tap('[data-testid="chat-title"]')
  await visible('.full-session-title:popover-open')
  assert.equal(await navigate(true), 'handled', 'Back closes session information before exiting a tablet')
  await page.waitForSelector('.full-session-title:popover-open', { hidden: true })
  for (const [trigger, panel] of [['server-menu', 'server-popover'], ['host-quota-button', 'host-quota-popover']]) {
    // Let the rail settle after switching from the compact layout.
    await page.locator('[data-testid="' + trigger + '"]').click()
    const selector = '[data-testid="' + panel + '"]'
    await visible(selector)
    assert.equal(await navigate(true), 'handled', 'Back should close the ' + panel + ' on a tablet')
    await page.waitForSelector(selector, { hidden: true })
  }
  assert.equal(await navigate(true), 'clean')
  await page.evaluate(() => { delete window.xwNativePendingDrafts })
  assert.equal(await navigate(), 'confirm', 'an older page cannot certify that drafts are empty')
  console.log('PASS mobile native draft protection, Back navigation and uiMode')
} finally {
  await browser.close()
}
