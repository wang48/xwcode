const { test } = require('node:test')
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { once } = require('node:events')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createInterface } = require('node:readline')

test('two Web instances sharing a build identify only the preview origin, including SPA links', { timeout: 15000 }, async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'xw-web-instance-'))
  const html = '<!doctype html><html lang="zh-CN"><title>XW Code</title><body>会话</body></html>'
  const asset = 'ui-1a2b3c4d.js'
  await fs.mkdir(path.join(dir, 'assets'))
  await fs.writeFile(path.join(dir, 'index.html'), html)
  await fs.writeFile(path.join(dir, 'assets', asset), '/* shared */')
  const children = []
  t.after(async () => {
    for (const { child, closed } of children) {
      child.kill()
      await closed
    }
    await fs.rm(dir, { recursive: true, force: true })
  })
  async function start(kind) {
    const child = spawn(process.execPath, [path.join(__dirname, '../src/web-server.mjs')], {
      windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'],
      env: { ...process.env, HOST: '127.0.0.1', PORT: '0', STATIC_ROOT: dir, XW_CODE_INSTANCE_KIND: kind },
    })
    children.push({ child, closed: once(child, 'close') })
    for await (const line of createInterface({ input: child.stdout })) {
      const addr = /^\[web\] listening on (http:\/\/127\.0\.0\.1:\d+)$/.exec(line)
      if (addr) return addr[1]
    }
    throw new Error('Web server exited before listening')
  }
  const preview = await start('preview')
  const daily = await start('daily')
  assert.notEqual(preview, daily)
  for (const url of [daily, preview]) {
    for (const route of ['/', '/index.html', '/chat/current']) {
      const result = await fetch(url + route)
      const entry = await result.text()
      assert.equal(result.status, 200)
      assert.equal(result.headers.get('cache-control'), 'no-store')
      assert.equal(Number(result.headers.get('content-length')), Buffer.byteLength(entry))
      assert.equal(entry, url === daily ? html : html.replace('<html', '<html data-xw-instance="preview"'))
    }
    const script = await fetch(url + '/assets/' + asset)
    assert.match(script.headers.get('cache-control'), /immutable/)
    assert.equal(await script.text(), '/* shared */')
  }
  assert.equal(await fs.readFile(path.join(dir, 'index.html'), 'utf8'), html)
})
