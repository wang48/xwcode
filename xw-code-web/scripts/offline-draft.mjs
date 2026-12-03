import assert from 'node:assert/strict'

// Hold the transport handshake while using the real connection recovery, editor
// and send button. Opening a fresh context for each case isolates draft stores.
export async function verifyOfflineDraft(browser, prepare) {
  for (const mobile of [true, false]) {
    for (const backend of ['claude', 'codex']) {
      const {ctx, page, root} = await prepare(browser, mobile, 'ready', true)
      try {
        const id = backend === 'claude' ? 'claude:sample' : 'codex:review-1'
        const input = '[data-testid="composer-input"]'
        const send = '[data-testid="composer-send"]'
        await page.evaluate(() => {
          const client = window.__dshClient
          const originalCaps = client.hostRuntimeCapabilities?.bind(client)
          const connect = client.connect.bind(client)
          let supportsClaude = false
          const sent = []
          const host = {deviceId: 'host-studio'}
          const register = (method, id, text) => sent.push([method, id, text])
          client.hostRuntimeCapabilities = () => client.getState() === 'connected'
            ? {...originalCaps?.(), claudeInput: supportsClaude ? 'supported' : 'unsupported'} : undefined
          client.openSession = async () => {}
          client.history = async () => []
          client.prompt = async (id, text) => { register('prompt', id, text) }
          client.submitCodexInput = async (id, text) => { register('submitCodexInput', id, text); return 'started' }
          const reconnect = new Promise(resolve => {
            window.offlineDraft = {
              sent, resume: resolve,
              grant: () => { supportsClaude = true; return connect(host) },
            }
          })
          client.connect = async target => { await reconnect; return connect(target) }
        })
        const row = root + ' [data-session-id="' + id + '"]'
        if (mobile) await page.tap(row)
        else await page.click(row)
        if (backend === 'claude') {
          // Viewing Claude history alone doesn't grant permission to compose.
          await page.waitForSelector('[data-testid="agent-readonly-notice"]', {visible: true})
          assert.equal(await page.$(input), null)
          await page.evaluate(() => window.offlineDraft.grant())
        }
        await page.waitForSelector(input + ':enabled')
        await page.type(input, 'first')
        await page.waitForSelector(send + ':enabled')
        await page.evaluate(() => window.__dshClient.disconnect())
        await page.waitForSelector(send + ':disabled')
        await page.type(input, ' offline')
        assert.equal(await page.$eval(input, el => el.value), 'first offline')
        assert.deepEqual(await page.evaluate(() => window.offlineDraft.sent), [])

        await page.evaluate(() => window.offlineDraft.resume())
        await page.waitForSelector(send + ':enabled')
        assert.equal(await page.$eval(input, el => el.value), 'first offline')
        assert.deepEqual(await page.evaluate(() => window.offlineDraft.sent), [])
        if (mobile) await page.tap(send)
        else await page.click(send)
        await page.waitForFunction(selector => document.querySelector(selector)?.value === '', {}, input)
        assert.deepEqual(await page.evaluate(() => window.offlineDraft.sent), [
          [backend === 'claude' ? 'prompt' : 'submitCodexInput', id, 'first offline'],
        ])
      } finally { await ctx.close() }
    }
  }
}
