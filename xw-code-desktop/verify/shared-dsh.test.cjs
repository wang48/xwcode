const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { PassThrough } = require('node:stream')
const test = require('node:test')
const { sharedDshWindow } = require('../src/shared-dsh.cjs')

const origin = 'http://127.0.0.1:47471'
const login = origin + '/?token=test-only'
const redirect = (location = './') => new Response(null, { status: 303,
  headers: { location, 'set-cookie': 'dsh=session; HttpOnly; SameSite=Strict' } })

function create(t, authenticate = () => redirect()) {
  const child = Object.assign(new EventEmitter(), { stdout: new PassThrough() })
  const fetch = t.mock.method(global, 'fetch', async (url, options) => {
    assert.equal(url, login)
    assert.equal(options.redirect, 'manual')
    return authenticate(options)
  })
  const windows = []
  class Window extends EventEmitter {
    webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler(fn) { this.open = fn } })
    constructor(options) { super(); this.options = options; windows.push(this) }
    setMenu() {}
    async loadURL(url) { this.url = url }
    isDestroyed() { return this.destroyed }
    destroy() { this.destroyed = true; this.emit('closed') }
    show() { this.shown = true }
    isMinimized() { return false }
    focus() { this.focused = true }
  }
  const local = {
    cookies: { set: t.mock.fn() },
    webRequest: { onBeforeRequest(fn) { this.filter = fn } },
    setPermissionRequestHandler(fn) { this.request = fn },
    setPermissionCheckHandler(fn) { this.check = fn },
    clearStorageData: t.mock.fn(async () => {}),
  }
  const session = { fromPartition(name, options) {
    assert.match(name, /^shared-dsh-/)
    assert.equal(options.cache, false)
    return local
  } }
  const onReady = t.mock.fn()
  const api = sharedDshWindow({ child, port: 47471, BrowserWindow: Window, session, onReady })
  t.after(api.close)
  return { api, child, fetch, windows, local, onReady }
}

test('shared DSH accepts only its own Web startup record and never navigates to the login URL', async t => {
  const { api, child, fetch, windows, local, onReady } = create(t)
  for (const url of [login.replace('47471', '47472'), login.replace('127.0.0.1', 'localhost'),
    login.replace('/?', '/other?'), login + '&token=second', login + '#fragment', origin + '/?token=']) {
    child.stdout.write('dsh web: ' + url + '\n')
  }
  await assert.rejects(api.open(), /未就绪/)
  assert.equal(fetch.mock.callCount(), 0)
  child.stdout.write('dsh web: ' + login.slice(0, -5))
  child.stdout.write(login.slice(-5) + '\r\ndsh web: ' + login + '\n')
  assert.equal(onReady.mock.callCount(), 1)
  assert.equal(api.available(), true)
  assert.equal(api.isOpen(), false)
  await Promise.all([api.open(), api.open()])
  assert.equal(api.isOpen(), true)
  await api.open()
  assert.equal(fetch.mock.callCount(), 1)
  assert.equal(windows.length, 1)
  const [win] = windows
  assert.ok(win.shown && win.focused)
  assert.equal(win.url, origin + '/')
  assert.deepEqual(win.options.webPreferences, { session: local, sandbox: true, contextIsolation: true, nodeIntegration: false })
  assert.deepEqual(local.cookies.set.mock.calls[0].arguments[0], {
    url: origin, path: '/', name: 'dsh', value: 'session', httpOnly: true, sameSite: 'strict',
  })
  assert.equal(local.check(), false)
  assert.deepEqual(win.webContents.open(), { action: 'deny' })
  for (const [url, cancel] of [[origin + '/api', false], ['ws://127.0.0.1:47471/ws', false],
    ['http://127.0.0.1:47472/', true], ['ws://127.0.0.1:47472/ws', true], ['https://example.org', true]]) {
    local.webRequest.filter({ url }, result => assert.equal(result.cancel, cancel))
  }
  win.destroy()
  assert.equal(api.isOpen(), false)
  await api.open()
  assert.equal(windows.length, 2)
  child.emit('exit')
  assert.ok(windows[1].isDestroyed())
  assert.equal(local.clearStorageData.mock.callCount(), 1)
  assert.equal(api.available(), false)
  await assert.rejects(api.open(), /未就绪/)
})

test('shared DSH refuses foreign redirects and can retry after a failed login', async t => {
  let attempts = 0
  const { api, child, windows, local } = create(t, () => ++attempts === 1 ? redirect('https://example.org') : redirect())
  child.stdout.write('dsh web: ' + login + '\n')
  await assert.rejects(api.open(), /无法打开共享 DSH/)
  assert.equal(local.cookies.set.mock.callCount(), 0)
  assert.equal(windows.length, 0)
  await api.open()
  assert.equal(windows.length, 1)
})

test('stopping the Host while authenticating cannot create a stale DSH window', async t => {
  const { api, child, windows, local } = create(t)
  child.stdout.write('dsh web: ' + login + '\n')
  const opening = api.open()
  api.close()
  await assert.rejects(opening, /无法打开共享 DSH/)
  assert.equal(windows.length, 0)
  assert.equal(local.cookies.set.mock.callCount(), 0)
})
