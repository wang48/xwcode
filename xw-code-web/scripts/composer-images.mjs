import assert from 'node:assert/strict'

// Exercise the actual textarea, browser image decoder and outgoing payload,
// without reading or replacing the machine's clipboard.
export async function verifyImagePaste(browser, prepare) {
  const { ctx, page } = await prepare(browser, false, 'ready', false, () => {
    const client = window.__dshClient
    client.createSession = async () => {
      window.addMockCodexSession()
      return { sessionId: 'codex:new', backend: 'codex', workspaceId: 'ws-web', title: 'Image draft' }
    }
    client.openSession = async () => {}
    client.history = async () => []
    window.sentImages = []
    client.submitCodexInput = async (sessionId, text, images) => {
      window.sentImages.push({ sessionId, text, images })
      return 'started'
    }
  })
  const input = '#composer-input'
  const previews = '[data-testid="composer-image-preview"]'
  const send = '[data-testid="composer-send"]:enabled'
  try {
    await page.waitForSelector(input)
    const expected = await page.evaluate(() => {
      const canvas = document.createElement('canvas')
      canvas.width = 3
      canvas.height = 2
      const image = (name, mediaType) => ({ name, mediaType, data: canvas.toDataURL(mediaType).split(',')[1] })
      const images = [image('相册.jpg', 'image/jpeg'), image('截图.png', 'image/png'), image('other.webp', 'image/webp')]
      const file = (img, type) => new File([Uint8Array.from(atob(img.data), c => c.charCodeAt(0))], img.name, { type })
      window.pasteFiles = (files, caption = '', onlyItems = false) => {
        const transfer = new DataTransfer()
        for (const item of files) transfer.items.add(item)
        if (caption) transfer.setData('text/plain', caption)
        if (onlyItems) Object.defineProperty(transfer, 'files', { value: [] })
        const event = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: transfer })
        document.getElementById('composer-input').dispatchEvent(event)
        return event.defaultPrevented
      }
      if (!window.pasteFiles([file(images[0], '')], '/Users/example/相册.jpg')) throw new Error('pasted the path')
      window.pasteMore = () => [
        window.pasteFiles([file(images[1], 'image/png')], '', true),
        window.pasteFiles([file(images[2], 'application/octet-stream')]),
        window.pasteFiles([], 'ordinary text'),
      ]
      window.dropImage = () => {
        const transfer = new DataTransfer()
        transfer.items.add(file(images[2], 'image/webp'))
        return ['dragover', 'drop'].map(type => !document.getElementById('composer-input').dispatchEvent(
          new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer })))
      }
      return images
    })
    await page.waitForSelector(previews)
    assert.deepEqual(await page.evaluate(() => window.dropImage()), [true, true])
    await page.waitForSelector(previews + '[alt="other.webp"]')
    await page.click('.composer-image:last-child [data-testid="remove-image"]')
    await page.waitForSelector(previews + '[alt="other.webp"]', { hidden: true })
    await page.click(send)
    await page.waitForSelector('dialog[open] [data-testid="choose-codex"]')
    await page.click('dialog [data-testid="choose-codex"]')
    await page.select('dialog select', 'ws-web')
    await page.click('dialog [type=submit]')
    await page.waitForSelector('[data-testid="chat-title"]')
    assert.deepEqual(await page.evaluate(() => window.sentImages), [])
    assert.deepEqual(await page.evaluate(() => window.pasteMore()), [true, true, false])
    await page.waitForFunction(selector => {
      const images = [...document.querySelectorAll(selector)]
      return images.length === 3 && images.every(img => img.naturalWidth === 3 && img.naturalHeight === 2)
    }, {}, previews)
    assert.deepEqual(await page.$$eval(previews, nodes => nodes.map(img => img.alt)), expected.map(img => img.name))
    await page.evaluate(() => window.pasteFiles([new File([Uint8Array.of(0xff, 0xd8, 0xff)], 'bad.jpg', {type:'image/jpeg'})]))
    await page.waitForSelector('.composer-image-note[role=alert]')
    assert.equal(await page.$$eval(previews, nodes => nodes.length), 3)
    expected.push(await page.evaluate(() => {
      const canvas = document.createElement('canvas')
      canvas.width = 2048
      canvas.height = 1024
      const data = canvas.toDataURL().split(',')[1]
      const mediaType = 'image/png'
      const name = 'large.png'
      window.pasteFiles([new File([Uint8Array.from(atob(data), c => c.charCodeAt(0))], name, { type: mediaType })])
      return { name, data, mediaType }
    }))
    const large = previews + '[alt="large.png"]'
    await page.waitForFunction(selector => document.querySelector(selector)?.naturalWidth === 192, {}, large)
    await page.click(large)
    await page.waitForFunction(() => document.querySelector('dialog .file-preview-image')?.naturalWidth === 2048)
    await page.click('[data-testid="file-preview-close"]')
    await page.type(input, '检查图片')
    await page.waitForSelector(send)
    await page.click(send)
    await page.waitForFunction(() => window.sentImages.length)
    assert.deepEqual(await page.evaluate(() => window.sentImages), [
      { sessionId: 'codex:new', text: '检查图片', images: expected },
    ])
  } finally { await ctx.close() }
}
