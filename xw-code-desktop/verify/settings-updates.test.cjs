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
    if (!nodes.has(id)) nodes.set(id, { dataset: {}, removeAttribute(name) { delete this[name] } })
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

test('standalone settings rail requests the same versioned actions as About', async () => {
  const calls = []
  const latestVersion = '0.1.0-rc.14'
  const { el, publish } = loadSettings({
    getUpdateState: async () => ({ phase: 'current', latestVersion }),
    downloadUpdate: async version => { calls.push(['download', version]); return { phase: 'downloading', latestVersion } },
    installUpdate: async version => { calls.push(['restart', version]); return { phase: 'ready', latestVersion } },
  })
  await nextTick()
  const rail = el('rail-update')
  assert.equal(rail.hidden, true)
  publish({ phase: 'available' })
  assert.equal(el('update-status').textContent, '有可用更新')
  assert.equal(rail.hidden, true)
  publish({ phase: 'available', latestVersion })
  assert.equal(el('update-status').textContent, '新版本 v' + latestVersion)
  assert.equal(rail.hidden, false)
  assert.match(rail.ariaLabel, /下载更新/)
  assert.equal(rail.ariaHasPopup, null)
  await rail.onclick()
  assert.equal(rail.hidden, true)
  publish({ phase: 'ready', latestVersion })
  assert.match(rail.ariaLabel, /重启并更新/)
  assert.equal(rail.ariaHasPopup, 'dialog')
  await rail.onclick()
  assert.equal(rail.hidden, false)
  assert.deepEqual(calls, [['download', latestVersion], ['restart', latestVersion]])
})

test('About suppresses double clicks during downloads, retries and restart confirmation', async () => {
  const latestVersion = '0.1.0-rc.13'
  const calls = []
  let answer
  const prompt = action => version => new Promise(resolve => {
    calls.push([action, version])
    answer = resolve
  })
  const available = { phase: 'available', latestVersion, autoDownload: false }
  const retry = { phase: 'error', latestVersion, retryDownload: true, message: '网络中断' }
  const ready = { phase: 'ready', latestVersion }
  const { el, publish } = loadSettings({
    getUpdateState: async () => ({ phase: 'idle', autoDownload: false }),
    checkForUpdates: async () => available,
    downloadUpdate: prompt('download'),
    installUpdate: prompt('install'),
  })
  const unchanged = async (id, snapshot) => {
    const button = el(id)
    const status = el('update-status').textContent
    const prior = calls.length
    const pending = button.onclick()
    assert.equal(button.disabled, true)
    assert.equal(button.hidden, false)
    assert.equal(el('update-status').textContent, status)
    assert.equal(el('update-transfer').hidden, true)
    button.onclick()
    assert.equal(calls.length, prior + 1, 'a repeated click must not trigger a second request')
    answer(snapshot)
    await pending
    assert.equal(button.disabled, false)
    assert.equal(button.hidden, false)
    assert.equal(el('update-status').textContent, status)
    assert.equal(el('update-transfer').hidden, true)
  }
  await nextTick()
  assert.equal(el('download-update').hidden, true)
  await el('check-updates').onclick()
  assert.equal(el('download-update').textContent, '下载更新')
  assert.equal(el('install-update').hidden, true)
  assert.equal(el('open-update').hidden, true)
  assert.deepEqual(calls, [])
  await unchanged('download-update', available)
  const download = el('download-update').onclick()
  publish({ phase: 'downloading', latestVersion, downloadedBytes: 25, totalBytes: 100 })
  assert.equal(el('update-transfer').hidden, false)
  assert.equal(el('update-size').textContent, '25%')
  publish(retry)
  answer(available)
  await download
  assert.equal(el('download-update').textContent, '重试下载')
  assert.equal(el('update-status').textContent, '网络中断')
  await unchanged('download-update', retry)
  const retryDownload = el('download-update').onclick()
  publish(ready)
  answer(ready)
  await retryDownload
  assert.match(el('update-status').textContent, /已下载.*确认.*稍后/)
  await unchanged('install-update', ready)
  assert.equal(el('download-update').hidden, true)
  assert.deepEqual(calls, [
    ['download', latestVersion], ['download', latestVersion],
    ['download', latestVersion], ['download', latestVersion], ['install', latestVersion],
  ])
})

test('automatic downloads are optional, and preview builds explain their limitation', async () => {
  const { el, publish } = loadSettings({
    getUpdateState: async () => ({ phase: 'idle', autoDownload: false }),
    setAutoDownload: async enabled => ({ phase: 'idle', autoDownload: enabled }),
  })
  await nextTick()
  assert.equal(el('auto-download-row').hidden, false)
  assert.equal(el('auto-download').checked, false)
  assert.match(markup, /id="auto-download-help">[^<]*后台下载[^<]*安装前仍需确认/)
  el('auto-download').checked = true
  await el('auto-download').onchange()
  assert.equal(el('auto-download').checked, true)
  publish({ phase: 'idle', hint: '预览版只检查版本。', autoDownload: false })
  assert.equal(el('auto-download-row').hidden, true)
  assert.match(el('update-status').textContent, /预览版/)
})

test('About keeps a manual check for a deferred installer and displays the updated offer', async () => {
  const ready = { phase: 'ready', latestVersion: '0.1.0-rc.24' }
  const { el, publish } = loadSettings({
    getUpdateState: async () => ready,
    checkForUpdates: async () => ({ phase: 'available', latestVersion: '0.1.0-rc.25' }),
  })
  await nextTick()
  assert.equal(el('check-updates').hidden, false)
  assert.equal(el('install-update').hidden, false)
  await el('check-updates').onclick()
  assert.equal(el('check-updates').hidden, false)
  assert.equal(el('install-update').hidden, true)
  assert.equal(el('download-update').hidden, false)
  assert.match(el('update-status').textContent, /rc\.25/)
  publish({ ...ready, message: '检查未完成' })
  assert.match(el('update-status').textContent, /检查未完成.*rc\.24/)
  for (const phase of ['downloading', 'installing']) {
    publish({ ...ready, phase })
    assert.equal(el('check-updates').hidden, true)
  }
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

test('workspace update requests require a user gesture before invoking the native updater', async () => {
  const requests = []
  const exposed = {}
  const userActivation = { isActive: false }
  vm.runInNewContext(fs.readFileSync(require.resolve('../preload.js'), 'utf8'), {
    require: () => ({
      contextBridge: { exposeInMainWorld: (name, api) => { exposed[name] = api } },
      ipcRenderer: { on() {}, invoke: async (...args) => { requests.push(args) } },
    }),
    process: { argv: ['--dsh-workspace-settings', '--xw-mac-titlebar'], isMainFrame: true, platform: 'darwin' },
    window: { addEventListener() {} },
    navigator: { userActivation },
    location: new URL('https://workspace.test/__dsh_console__/index.html'),
  })
  await exposed.desktopChrome.requestUpdate('available', '1.2.0')
  assert.deepEqual(requests, [])
  userActivation.isActive = true
  await exposed.desktopChrome.requestUpdate('available', '1.2.0')
  assert.deepEqual(requests, [['desktop:request-update', 'available', '1.2.0']])
})

test('settings preload forwards the displayed version for download and install', async () => {
  const requests = []
  const exposed = {}
  const electron = {
    contextBridge: { exposeInMainWorld: (name, api) => { exposed[name] = api } },
    ipcRenderer: { invoke: async (...args) => { requests.push(args) } },
  }
  vm.runInNewContext(fs.readFileSync(require.resolve('../preload.js'), 'utf8'), {
    require: name => { assert.equal(name, 'electron'); return electron },
    process: { argv: [], isMainFrame: true },
    window: { addEventListener() {} },
    location: new URL('file:///app/src/server-manager.html'),
  })
  await exposed.desktopShell.downloadUpdate('1.2.0')
  await exposed.desktopShell.installUpdate('1.2.1')
  assert.deepEqual(requests, [['desktop:download-update', '1.2.0'], ['desktop:install-update', '1.2.1']])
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
