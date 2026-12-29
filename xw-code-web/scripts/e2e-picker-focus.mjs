// Isolated HostPicker with the native settings visibility contract. No Vite
// server, desktop process, persistent Web build, login or device is needed.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import puppeteer from 'puppeteer-core'

const { build } = createRequire(new URL('../app/package.json', import.meta.url))('esbuild')
const { outputFiles } = await build({
  absWorkingDir: fileURLToPath(new URL('../app/', import.meta.url)),
  stdin: {
    resolveDir: fileURLToPath(new URL('../app/', import.meta.url)),
    loader: 'tsx',
    contents: `
      import { useEffect, useState } from 'react'
      import { createRoot } from 'react-dom/client'
      import { HostPicker } from './src/ui/HostPicker'
      import './src/styles/index.css'
      const listeners = new Set()
      window.section = null
      window.showSettings = section => {
        window.section = section
        for (const callback of listeners) callback(section)
      }
      window.desktopSettings = {
        onReadHostDirectory() {},
        open: async section => {
          if (window.fail) throw Error('simulated error')
          window.showSettings(section)
        },
        onVisibilityChange(callback) {
          listeners.add(callback)
          callback(window.section)
          return () => listeners.delete(callback)
        },
      }
      function App() {
        const [section, setSection] = useState(null)
        useEffect(() => window.desktopSettings.onVisibilityChange(setSection), [])
        return <>
          <div className="shell" data-settings-visible={section || undefined}>
            <div className="shell-main" style={{height: '100vh'}} />
            <button id="outside">Outside</button>
          </div>
          <HostPicker isMock channels={[]} hosts={[]} preferences={{}} catalogs={{}}
            directoryUnavailable={true} connection="disconnected" onDismiss={() => {}} onRefresh={() => {}}
            serverHealth={{state: 'online', target: 'https://example.invalid'}} />
        </>
      }
      createRoot(document.getElementById('app')).render(<App />)
    `,
  },
  bundle: true, write: false, outdir: 'memory', jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}' },
  loader: { '.svg': 'dataurl' },
  plugins: [{ name: 'inline-logo', setup(plugin) {
    plugin.onResolve({ filter: /^\/favicon\.svg\?inline$/ }, () => ({
      path: fileURLToPath(new URL('../app/public/favicon.svg', import.meta.url)),
    }))
  } }],
})
const browser = await puppeteer.launch({
  headless: true,
  ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }),
})
try {
  for (const [width, mode] of [[1024, 'remote'], [390, 'remote'], [1024, 'direct'], [390, 'local']]) {
    const page = await browser.newPage()
    const errors = []
    page.setDefaultTimeout(8000)
    page.on('pageerror', error => errors.push(String(error)))
    await page.setRequestInterception(true)
    page.on('request', request => request.abort())
    await page.setViewport({ width, height: 760 })
    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: mode === 'remote' ? 'reduce' : 'no-preference' }])
    await page.setContent('<div id="app"></div>')
    await page.evaluate(mode => {
      if (mode === 'direct') window.desktopLocalHost = {}
      if (mode === 'local') window.desktopLocalLogin = () => { throw Error('unexpected login') }
    }, mode)
    await page.addStyleTag({ content: outputFiles.find(file => file.path.endsWith('.css')).text })
    await page.addScriptTag({ content: outputFiles.find(file => file.path.endsWith('.js')).text })
    const picker = '[data-testid=host-picker]'
    await page.waitForSelector(picker, { visible: true })
    const settle = () => page.evaluate(() => new Promise(resolve =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve(document.activeElement.dataset.testid)))))
    await settle()
    if (mode === 'remote') {
      // Even a sub-frame transition of inherited visibility can make a
      // revealed button unfocusable during the native settings handoff.
      assert.equal(await page.$eval('[data-testid=invite-computer]', el =>
        getComputedStyle(el).transitionDuration), '0s', 'reduced motion must not delay picker visibility')
    }
    const targets = [
      ['[data-testid=invite-computer]', mode === 'direct' ? 'use-computer' : 'invite'],
      ['[data-testid=add-computer]', mode === 'direct' ? 'hosts' : mode === 'local' ? 'setup' : 'join'],
      ['[data-testid=manage-computers]', 'hosts'],
    ]
    if (mode === 'remote') targets.push(['[data-testid=open-local-settings]', 'hosts'])
    if (mode !== 'direct') targets.push(['.endpoint-current button', 'endpoints'])
    for (const [selector, section] of targets) {
      await page.waitForSelector(selector, { visible: true })
      await page.focus(selector)
      assert.ok(await page.$eval(selector, el => el === document.activeElement),
        'focus before ' + section + ' in ' + mode + ' at ' + width)
      await page.keyboard.press('Enter')
      assert.equal(await page.evaluate(() => window.section), section, 'open ' + section + ' in ' + mode + ' at ' + width)
      await page.waitForSelector('.shell[data-settings-visible=' + section + ']')
      await page.waitForSelector(picker, { hidden: true })
      // Native settings hold focus outside this document until they close.
      await page.evaluate(() => document.activeElement.blur())
      // An invitation can close directly. A setup flow can also navigate
      // inside settings before returning to the same workspace control.
      if (section === 'setup' || section === 'join') {
        await page.evaluate(() => window.showSettings('hosts'))
        await page.waitForSelector('.shell[data-settings-visible=hosts]')
      }
      await page.evaluate(() => window.showSettings(null))
      await page.waitForSelector(selector, { visible: true })
      await settle()
      assert.ok(await page.$eval(selector, el => el === document.activeElement),
        'return focus after ' + section + ' in ' + mode + ' at ' + width)
    }
    if (width === 1024) {
      await page.click('[data-testid=invite-computer]')
      await page.waitForSelector(picker, { hidden: true })
      await page.evaluate(() => {
        document.getElementById('outside').focus()
        window.showSettings(null)
      })
      await page.waitForSelector(picker, { visible: true })
      await settle()
      assert.equal(await page.evaluate(() => document.activeElement.id), 'outside', 'respect intentional focus change')
    }
    await page.evaluate(() => { window.fail = true })
    await page.click('[data-testid=invite-computer]')
    await page.waitForSelector('.picker-actions [role=alert]')
    await page.focus('[data-testid=host-refresh]')
    await page.evaluate(() => window.showSettings(null))
    assert.equal(await settle(), 'host-refresh', 'no stale target after failed settings open')
    assert.deepEqual(errors, [])
    await page.close()
  }
  console.log('PASS HostPicker restores native settings triggers on desktop and narrow sheets')
} finally {
  await browser.close()
}
