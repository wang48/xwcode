const { test } = require('node:test')
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { once } = require('node:events')
const fs = require('node:fs/promises')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const { createInterface } = require('node:readline')

test('privileged desktop settings load packaged scripts only and block direct network access', async () => {
  const root = path.join(__dirname, '../src')
  const html = await fs.readFile(path.join(root, 'server-manager.html'), 'utf8')
  const policy = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)"/)?.[1] || ''
  assert.match(policy, /default-src 'none';/)
  assert.match(policy, /script-src 'self';/)
  assert.match(policy, /connect-src 'none';/)
  assert.ok(html.indexOf('Content-Security-Policy') < html.indexOf('<script'))
  const sources = [...html.matchAll(/<script src="([^"]+)"><\/script>/g)].map(match => match[1])
  assert.equal(sources.length, html.match(/<script\b/g).length)
  for (const source of sources) {
    assert.match(source, /^(?:[a-z-]+\.js|\.\.\/node_modules\/jsqr\/dist\/jsQR\.js)$/)
    assert.ok((await fs.stat(path.join(root, source))).isFile())
  }
})

async function instance(t, entry) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'xw-response-'))
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 3 }))
  await fs.writeFile(path.join(root, 'index.html'), '<html><title>Fixture</title></html>')
  await fs.mkdir(path.join(root, 'assets'))
  await fs.writeFile(path.join(root, 'assets', 'entry-12345678.js'), '/* fixture */')
  const upstream = http.createServer((req, res) => {
    if (req.url === '/api/offline') return req.socket.destroy()
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'public, max-age=60' })
    res.end('{"online":true}')
  })
  upstream.listen(0, '127.0.0.1')
  await once(upstream, 'listening')
  t.after(() => new Promise(resolve => upstream.close(resolve)))
  const backend = 'http://127.0.0.1:' + upstream.address().port
  const child = spawn(process.execPath, [path.resolve(__dirname, entry)], {
    windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, HOST: '127.0.0.1', PORT: '0', BACKEND: backend + '/fixture-path?example=private',
      STATIC_ROOT: root, XW_CODE_RELAY_ORIGIN: '', XW_CODE_INSTANCE_KIND: 'preview' },
  })
  const closed = once(child, 'close')
  t.after(async () => { child.kill(); await closed })
  const lines = createInterface({ input: child.stdout })
  const logs = []
  lines.on('line', line => logs.push(line))
  const [line] = await once(lines, 'line', { signal: AbortSignal.timeout(8000) })
  const origin = line.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]
  assert.ok(origin)
  return { origin, logs }
}

for (const [kind, entry] of [['desktop', '../src/web-server.mjs'], ['standalone', '../../xw-code-web/app/server/serve.mjs']]) {
  test(kind + ' Web keeps pages unframed and private responses out of caches', async t => {
    const { origin, logs } = await instance(t, entry)
    for (const [route, status] of [['/', 200], ['/chat/history', 200], ['/missing.css', 404], ['/api/devices', 200], ['/healthz', 200]]) {
      const res = await fetch(origin + route)
      assert.equal(res.status, status)
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff')
      assert.equal(res.headers.get('referrer-policy'), 'no-referrer')
      assert.equal(res.headers.get('x-frame-options'), 'DENY')
      assert.match(res.headers.get('content-security-policy'), /frame-ancestors 'none'/)
      assert.equal(res.headers.get('cache-control'), 'no-store')
      if (route.startsWith('/api/')) assert.deepEqual(await res.json(), { online: true })
      else await res.text()
    }
    const asset = await fetch(origin + '/assets/entry-12345678.js', { method: 'HEAD' })
    assert.equal(asset.status, 200)
    assert.match(asset.headers.get('cache-control'), /immutable/)
    assert.equal(asset.headers.get('x-content-type-options'), 'nosniff')
    assert.ok(logs.some(line => line.includes('backend:')))
    assert.doesNotMatch(logs.join('\n'), /fixture-path|example=private/)
  })

  test(kind + ' Web proxy returns a stable error without connection details', async t => {
    const { origin } = await instance(t, entry)
    const failure = await fetch(origin + '/api/offline')
    assert.equal(failure.status, 502)
    assert.deepEqual(await failure.json(), { error: { code: 'BAD_GATEWAY', message: '服务暂时不可用，请稍后重试。' } })
    assert.equal(failure.headers.get('cache-control'), 'no-store')
  })
}
