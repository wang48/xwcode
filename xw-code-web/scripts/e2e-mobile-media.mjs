// Isolated browser checks with synthetic replies and images; no account, host,
// system clipboard or native share sheet is used.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import puppeteer from 'puppeteer-core'

const { build } = createRequire(new URL('../app/package.json', import.meta.url))('esbuild')
const { outputFiles } = await build({
  absWorkingDir: fileURLToPath(new URL('../app/', import.meta.url)),
  stdin: {
    resolveDir: fileURLToPath(new URL('../app/', import.meta.url)), loader: 'tsx',
    contents: `
      import { createRoot } from 'react-dom/client'
      import { MessageActions } from './src/ui/message-actions'
      import { FileContextProvider, useFilePreview } from './src/ui/file-context'
      import { FilePreviewProvider } from './src/ui/file-preview'
      import { imageThumbnail } from './src/ui/image-thumbnail'
      import './src/styles/index.css'
      window.thumbnail = imageThumbnail
      const context = { client: { readFile: (...args) => window.readFile(...args) }, sessionId: 'synthetic' }
      function Files() {
        const { openPreview } = useFilePreview()
        return <>
          <button id="preview" onClick={() => openPreview('picture.png')}>Preview</button>
          <button id="text-preview" onClick={() => openPreview('notes.md')}>Text preview</button>
        </>
      }
      createRoot(document.getElementById('app')).render(<FileContextProvider value={context}>
        <MessageActions text="Synthetic reply" messages={[{id: 'reply', role: 'assistant', text: 'Synthetic reply'}]} />
        <FilePreviewProvider><Files /></FilePreviewProvider>
      </FileContextProvider>)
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
const failures = []
async function check(name, run) {
  const page = await browser.newPage()
  const errors = []
  page.setDefaultTimeout(4000)
  page.on('pageerror', error => errors.push(String(error)))
  try {
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })
    await page.setContent('<meta name="viewport" content="width=device-width, initial-scale=1"><div id="app"></div>')
    await page.addStyleTag({ content: outputFiles.find(file => file.path.endsWith('.css')).text })
    await page.addScriptTag({ content: outputFiles.find(file => file.path.endsWith('.js')).text })
    await page.waitForSelector('[data-testid=message-share]')
    await run(page)
    assert.deepEqual(errors, [])
    console.log('PASS ' + name)
  } catch (error) {
    failures.push(name)
    console.error('FAIL ' + name + '\n' + error.stack)
  } finally { await page.close() }
}
try {
  await check('Mobile media / fallback image decoding keeps thumbnails bounded and the queue recoverable', async page => {
    const result = await page.evaluate(async () => {
      const canvas = document.createElement('canvas')
      canvas.width = 2048
      canvas.height = 1024
      const file = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'))
      canvas.width = 0
      const dimensions = async blob => {
        if (!blob) return null
        const image = new Image()
        const url = URL.createObjectURL(blob)
        try {
          image.src = url
          await image.decode()
          return [image.naturalWidth, image.naturalHeight]
        } finally { image.src = ''; URL.revokeObjectURL(url) }
      }
      Object.defineProperty(window, 'createImageBitmap', { configurable: true, value: undefined })
      const missing = await dimensions(await window.thumbnail(file, 192))
      Object.defineProperty(window, 'createImageBitmap', { configurable: true, value: () => Promise.reject(Error('unsupported')) })
      const rejected = await dimensions(await window.thumbnail(file, 512))
      let invalid = false
      try { await window.thumbnail(new Blob(['invalid'], {type: 'image/png'}), 192) } catch { invalid = true }
      const recovered = await dimensions(await window.thumbnail(file, 384))
      const small = await window.thumbnail(file, 4096)
      const animated = await window.thumbnail(file.slice(0, file.size, 'image/gif'), 192)
      const cancelled = await window.thumbnail(file, 192, () => true)
      return { missing, rejected, invalid, recovered, small: small === undefined,
        animated: animated === undefined, cancelled: cancelled === undefined }
    })
    assert.deepEqual(result, { missing: [192, 96], rejected: [512, 256], invalid: true,
      recovered: [384, 192], small: true, animated: true, cancelled: true })
  })
  await check('Mobile media / sharing uses the system sheet once and cancellation preserves the clipboard', async page => {
    await page.evaluate(() => {
      window.shared = []; window.copied = []
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async text => window.copied.push(text) } })
      Object.defineProperty(navigator, 'share', { configurable: true, value: data => {
        window.shared.push(data)
        return new Promise((resolve, reject) => { window.finishShare = ok => ok ? resolve() : reject(new DOMException('Cancelled', 'AbortError')) })
      } })
      Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => true })
      document.querySelector('[data-testid=message-share]').click()
      document.querySelector('[data-testid=message-share]').click()
    })
    assert.deepEqual(await page.evaluate(() => window.shared), [{text: 'Synthetic reply'}])
    assert.ok(await page.$('[data-testid=message-share]:disabled'))
    await page.evaluate(() => window.finishShare(false))
    await page.waitForSelector('[data-testid=message-share]:enabled')
    assert.deepEqual(await page.evaluate(() => window.copied), [])
    assert.equal(await page.$('[data-testid=message-action-toast]'), null)
    await page.tap('[data-testid=message-share]')
    await page.evaluate(() => window.finishShare(true))
    await page.waitForSelector('[data-testid=message-share]:enabled')
    assert.equal(await page.evaluate(() => window.shared.length), 2)
    await page.evaluate(() => Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => false }))
    await page.tap('[data-testid=message-share]')
    await page.waitForSelector('[data-testid=message-action-toast]')
    assert.deepEqual(await page.evaluate(() => window.copied), ['Synthetic reply'])
    assert.equal(await page.evaluate(() => window.shared.length), 2)
    await page.evaluate(() => Object.defineProperty(navigator, 'share', { configurable: true, value: undefined }))
    await page.tap('[data-testid=message-share]')
    await page.waitForSelector('[data-testid=message-action-toast]')
    assert.deepEqual(await page.evaluate(() => window.copied), ['Synthetic reply', 'Synthetic reply'])
    assert.equal(await page.$eval('[data-testid=message-action-toast]', el => el.textContent), '已复制分享内容')
  })
  await check('Mobile media / invalid image previews report decoding errors and retry the same file in place', async page => {
    await page.evaluate(() => {
      window.reads = []
      window.readFile = async (_session, path) => {
        window.reads.push(path)
        const data = window.reads.length === 1 ? btoa('invalid image')
          : 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jm8kAAAAASUVORK5CYII='
        return { path, offset: 0, eof: true, data }
      }
    })
    await page.tap('#preview')
    await page.waitForSelector('[data-testid=file-preview-error][role=alert]')
    assert.ok(await page.$eval('[data-testid=file-preview-retry]', el => el.getBoundingClientRect().height >= 44))
    await page.tap('[data-testid=file-preview-retry]')
    await page.waitForFunction(() => document.querySelector('.file-preview-image')?.naturalWidth === 1)
    assert.deepEqual(await page.evaluate(() => window.reads), ['picture.png', 'picture.png'])
    assert.ok(await page.$('dialog[open][data-testid=file-preview]'))
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390)
    await page.tap('[data-testid=file-preview-close]')
    assert.equal(await page.evaluate(() => document.activeElement.id), 'preview')
  })
  await check('Mobile media / a failed file read can be retried without reopening the conversation', async page => {
    await page.setViewport({ width: 568, height: 320, isMobile: true, hasTouch: true })
    await page.evaluate(() => { document.documentElement.dataset.theme = 'dark' })
    await page.evaluate(() => {
      window.reads = []
      window.readFile = async (_session, path) => {
        window.reads.push(path)
        if (!window.allowRead) throw Error('Temporarily offline')
        return { path, offset: 0, eof: true, data: btoa('Recovered document') }
      }
    })
    await page.tap('#text-preview')
    await page.waitForSelector('[data-testid=file-preview-error][role=alert]')
    assert.ok(await page.$eval('[data-testid=file-preview-retry]', el => {
      const rect = el.getBoundingClientRect()
      return rect.height >= 44 && rect.top >= 0 && rect.bottom <= innerHeight
    }))
    await page.evaluate(() => { window.allowRead = true })
    await page.tap('[data-testid=file-preview-retry]')
    await page.waitForFunction(() => document.querySelector('[data-testid=file-preview-text]')?.textContent === 'Recovered document')
    assert.ok(await page.$('dialog[open][data-testid=file-preview]'))
    assert.deepEqual(await page.evaluate(() => window.reads), ['notes.md', 'notes.md'])
  })
} finally { await browser.close() }
assert.deepEqual(failures, [], 'mobile media regressions')
