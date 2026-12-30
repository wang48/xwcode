const assert = require('node:assert/strict')
const fs = require('node:fs')
const test = require('node:test')
const vm = require('node:vm')
const { codexThreadUrl } = require('../src/shared-codex.cjs')

test('opens only the identified native Codex chat without a prompt', () => {
  const id = '019b1234-5678-7abc-9123-a1b2c3d4e5f6'
  assert.equal(codexThreadUrl(id.toUpperCase()), 'codex://threads/' + id)
  for (const value of [null, {}, '', 'codex:' + id, 'codex://threads/' + id, id + '?prompt=test',
    id + '#test', id + '/..', id + '\n', id.replace('-', '/')]) {
    assert.throws(() => codexThreadUrl(value), /无效的 Codex 会话 ID/)
  }
})

test('preload only exposes local DSH and Codex windows on the local workspace with a compatible main process', async () => {
  const source = fs.readFileSync(require.resolve('../preload.js'), 'utf8')
  const local = 'http://192.0.2.3:8080'
  const requests = []
  function load(url, args = ['--xw-open-codex-thread', '--xw-open-shared-dsh'], isMainFrame = true) {
    const exposed = {}
    const location = new URL(url)
    const electron = {
      contextBridge: { exposeInMainWorld: (name, api) => { exposed[name] = api } },
      ipcRenderer: {
        sendSync: method => method === 'desktop:is-console-origin' && isMainFrame && location.origin === local,
        invoke: async (...request) => { requests.push(request) },
      },
    }
    vm.runInNewContext(source, {
      require: name => { assert.equal(name, 'electron'); return electron },
      process: { argv: args, isMainFrame }, window: { addEventListener() {} }, location,
    })
    return exposed.desktopShell
  }

  // Reloading only the renderer leaves the old main process running.
  assert.equal(load(local + '/', ['--xw-open-codex-thread'])?.openSharedDsh, undefined)
  assert.equal(load(local + '/', ['--xw-open-shared-dsh'])?.openCodexThread, undefined)
  assert.equal(load(local + '/', undefined, false)?.openCodexThread, undefined)
  assert.equal(load(local + '/', undefined, false)?.openSharedDsh, undefined)
  for (const page of ['file:///app/index.html', 'file:///app/index.html?local', 'file:///app/src/server-manager.html']) {
    assert.equal(load(page, undefined, false), undefined)
  }
  for (const page of ['file:///app/other.html', 'file:///app/index.html?unused', local + '/asset', local + '/?other']) {
    assert.equal(load(page), undefined)
  }
  for (const href of ['http://192.0.2.4:8080/', 'file:///app/index.html', local + '/__dsh_console__/index.html', local + '/?mock=1']) {
    assert.equal(load(href)?.openCodexThread, undefined)
    assert.equal(load(href)?.openSharedDsh, undefined)
  }
  const host = 'local-host'
  const id = '019b1234-5678-7abc-9123-a1b2c3d4e5f6'
  const workspace = load(local + '/#message')
  await workspace.openCodexThread(host, id)
  await workspace.openSharedDsh(host)
  assert.deepEqual(requests, [['desktop:open-codex-thread', host, id], ['desktop:open-shared-dsh', host]])
})
