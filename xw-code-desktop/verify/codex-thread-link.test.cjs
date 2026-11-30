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

test('preload only exposes native thread navigation on the current local workspace with a compatible main process', async () => {
  const source = fs.readFileSync(require.resolve('../preload.js'), 'utf8')
  const local = 'http://192.0.2.3:8080'
  const requests = []
  function load(url, args = ['--xw-open-codex-thread'], isMainFrame = true) {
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
    return exposed.desktopShell?.openCodexThread
  }

  assert.equal(load(local + '/', []), undefined) // Reloading only the renderer leaves the old main process running.
  assert.equal(load(local + '/', undefined, false), undefined)
  for (const href of ['http://192.0.2.4:8080/', 'file:///app/index.html', local + '/__dsh_console__/index.html', local + '/?mock=1']) {
    assert.equal(load(href), undefined)
  }
  const host = 'local-host'
  const id = '019b1234-5678-7abc-9123-a1b2c3d4e5f6'
  await load(local + '/#message')(host, id)
  assert.deepEqual(requests, [['desktop:open-codex-thread', host, id]])
})
