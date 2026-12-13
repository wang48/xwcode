const assert = require('node:assert/strict')
const fs = require('node:fs')
const test = require('node:test')
const vm = require('node:vm')

const markup = fs.readFileSync(require.resolve('../src/server-manager.html'), 'utf8')
const source = fs.readFileSync(require.resolve('../src/settings-updates.js'), 'utf8')
const nextTick = () => new Promise(resolve => setImmediate(resolve))

function loadSettings(handlers) {
  const nodes = new Map()
  function el(id) {
    assert.ok(markup.includes('id="' + id + '"'), 'missing settings element ' + id)
    if (!nodes.has(id)) nodes.set(id, { removeAttribute(name) { delete this[name] } })
    return nodes.get(id)
  }
  let publish
  const bridge = {
    onUpdateState(listener) { publish = listener; return () => {} },
    ...handlers,
  }
  vm.runInNewContext(source, { el, bridge, window: { addEventListener() {} } })
  return { el, publish }
}

test('About waits for a download click, retries the same version and preserves a cancelled restart', async () => {
  const latestVersion = '0.1.0-rc.13'
  const calls = []
  const { el } = loadSettings({
    getUpdateState: async () => ({ phase: 'idle', autoDownload: false }),
    checkForUpdates: async () => ({ phase: 'available', latestVersion, autoDownload: false }),
    downloadUpdate: async version => {
      calls.push(version)
      return calls.length === 1
        ? { phase: 'error', latestVersion, retryDownload: true, message: '网络中断' }
        : { phase: 'ready', latestVersion }
    },
    installUpdate: async () => ({ phase: 'ready', latestVersion }),
  })
  await nextTick()
  assert.equal(el('download-update').hidden, true)
  await el('check-updates').onclick()
  assert.equal(el('download-update').hidden, false)
  assert.equal(el('download-update').textContent, '下载更新')
  assert.equal(el('install-update').hidden, true)
  assert.equal(el('open-update').hidden, true)
  assert.deepEqual(calls, [])
  const download = el('download-update').onclick()
  assert.equal(el('update-transfer').hidden, false)
  await download
  assert.equal(el('download-update').textContent, '重试下载')
  assert.equal(el('download-update').hidden, false)
  await el('download-update').onclick()
  assert.deepEqual(calls, [latestVersion, latestVersion])
  assert.equal(el('install-update').hidden, false)
  await el('install-update').onclick()
  assert.equal(el('install-update').disabled, false)
  assert.equal(el('download-update').hidden, true)
})

test('automatic downloads are optional, and preview builds explain their limitation', async () => {
  const { el, publish } = loadSettings({
    getUpdateState: async () => ({ phase: 'idle', autoDownload: false }),
    setAutoDownload: async enabled => ({ phase: 'idle', autoDownload: enabled }),
  })
  await nextTick()
  assert.equal(el('auto-download-row').hidden, false)
  assert.equal(el('auto-download').checked, false)
  el('auto-download').checked = true
  await el('auto-download').onchange()
  assert.equal(el('auto-download').checked, true)
  publish({ phase: 'idle', hint: '预览版只检查版本。', autoDownload: false })
  assert.equal(el('auto-download-row').hidden, true)
  assert.match(el('update-status').textContent, /预览版/)
})

test('ready notification takes precedence over a late initial snapshot; restart is explicit', async () => {
  let resolveInitial
  let installs = 0
  const { el, publish } = loadSettings({
    getUpdateState: () => new Promise(resolve => { resolveInitial = resolve }),
    installUpdate: async () => { installs++; return { phase: 'installing' } },
  })
  publish({ phase: 'downloading', latestVersion: '1.1.0', downloadedBytes: 1024 * 1024, totalBytes: null })
  assert.equal(el('update-transfer').hidden, false)
  assert.equal(el('update-progress').value, undefined)
  assert.match(el('update-size').textContent, /1.0 MiB/)
  publish({ phase: 'downloading', latestVersion: '1.1.0', downloadedBytes: 80, totalBytes: 100 })
  assert.equal(el('update-size').textContent, '80%')
  publish({ phase: 'ready', latestVersion: '1.1.0' })
  resolveInitial({ phase: 'idle' })
  await nextTick()
  assert.match(el('update-status').textContent, /v1.1.0 已下载/)
  assert.equal(el('install-update').hidden, false)
  assert.equal(el('update-transfer').hidden, true)
  assert.equal(installs, 0)
  await el('install-update').onclick()
  assert.equal(installs, 1)
  assert.equal(el('install-update').disabled, true)
})

test('a failed download can be retried; manual releases and check failures retain the release-page link', async () => {
  let attempts = 0
  const { el } = loadSettings({
    getUpdateState: async () => ({ phase: 'error', message: '下载中断' }),
    checkForUpdates: async () => {
      if (++attempts === 1) throw new Error("Error invoking remote method 'desktop:check-for-updates': Error: 请求超时")
      return { phase: 'manual', latestVersion: '1.2.0' }
    },
  })
  await nextTick()
  assert.equal(el('open-update').hidden, false)
  assert.equal(el('check-updates').textContent, '重试')
  const check = el('check-updates').onclick()
  assert.equal(el('check-updates').disabled, true)
  await check
  assert.equal(el('update-status').textContent, '请求超时')
  await el('check-updates').onclick()
  assert.match(el('update-status').textContent, /v1.2.0.*发布页/)
  assert.equal(el('open-update').hidden, false)
  assert.equal(el('install-update').hidden, true)
})
