// Run after building app/. Serve only built assets in an isolated browser profile.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'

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
  await page.setUserAgent('Mozilla/5.0 (Linux; Android 14) Mobile XWCodeMobile/1.0')
  await page.setRequestInterception(true)
  page.on('request', async request => {
    const { pathname } = new URL(request.url())
    const file = pathname === '/' ? 'index.html' : pathname.slice(1)
    if (!/^(index\.html|assets\/[\w.-]+\.(js|css))$/.test(file)) return request.abort()
    const contentType = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }[path.extname(file)]
    await request.respond({ contentType, body: await readFile(path.join(dist, file)) })
  })
  await page.evaluateOnNewDocument(() => {
    window.commands = []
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
  await page.goto('https://mobile.test/?mock=1')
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
  await tap('[data-testid="remove-image"]')
  assert.equal(await navigate(), 'clean')
  assert.equal(await navigate(true), 'handled')
  await tap('[data-testid="account-menu"]')
  await tap('[data-testid="theme-light"]')
  await systemTheme(true, 'light')
  assert.equal(await navigate(true), 'clean')
  await page.evaluate(() => { delete window.xwNativePendingDrafts })
  assert.equal(await navigate(), 'confirm', 'an older page cannot certify that drafts are empty')
  console.log('PASS mobile native draft protection, Back navigation and uiMode')
} finally {
  await browser.close()
}
