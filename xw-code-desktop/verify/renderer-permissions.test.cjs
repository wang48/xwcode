const assert = require('node:assert/strict')
const test = require('node:test')
const { EventEmitter } = require('node:events')
const { attachHostRtc } = require('../src/host-rtc.cjs')
const { installRendererPermissions, externalWebAddress } = require('../src/renderer-permissions.cjs')

test('desktop external links accept only web addresses without embedded credentials', () => {
  assert.equal(externalWebAddress('https://example.invalid/guide?q=1#section'), 'https://example.invalid/guide?q=1#section')
  assert.equal(externalWebAddress('http://192.0.2.1:8080'), 'http://192.0.2.1:8080/')
  for (const value of ['https://user@example.invalid', 'file:///test', 'custom:fixture', 'about:blank', 'https:', '']) {
    assert.equal(externalWebAddress(value), undefined)
  }
})

test('the isolated Host RTC view denies browser permissions, popups and frame navigation', t => {
  const child = new EventEmitter()
  const session = {
    setPermissionCheckHandler(check) { this.check = check },
    setPermissionRequestHandler(request) { this.request = request },
  }
  const wc = Object.assign(new EventEmitter(), {
    session, setWindowOpenHandler(open) { this.open = open },
    loadURL: () => new Promise(() => {}), isDestroyed: () => false, close() {},
  })
  t.after(attachHostRtc(child, { WebContentsView: class { webContents = wc } }))
  child.emit('message', { type: 'xw-rtc', data: { method: 'probe' } })
  assert.equal(session.check(wc, 'media'), false)
  let request
  session.request(wc, 'media', allow => { request = allow })
  assert.equal(request, false)
  assert.equal(wc.open().action, 'deny')
  for (const type of ['will-navigate', 'will-redirect', 'will-frame-navigate']) {
    let blocked = false
    wc.emit(type, { preventDefault() { blocked = true } })
    assert.equal(blocked, true)
  }
})

// Exercise Electron's check and request callbacks without a live session,
// OS permission prompt, clipboard, network listener or physical camera.
function fixture() {
  const session = {
    setPermissionCheckHandler(check) { this.check = check },
    setPermissionRequestHandler(request) { this.request = request },
  }
  const contents = url => ({ mainFrame: { url }, isDestroyed: () => false })
  const settings = contents('file:///bundle/server-manager.html')
  const workspace = contents('https://workspace.invalid/__dsh_console__/index.html')
  const local = contents('file:///bundle/index.html?local')
  let pairing = true
  installRendererPermissions(session, {
    scanner: event => pairing && event.sender === settings,
    workspace: event => event.sender === workspace || event.sender === local,
  })
  function ask(sender, permission, details = {}, origin) {
    const url = sender?.mainFrame?.url
    const common = { isMainFrame: true, requestingUrl: url, ...details }
    const request = []
    const check = session.check(sender, permission, origin ?? (url && new URL(url).origin), common)
    session.request(sender, permission, granted => request.push(granted), common)
    assert.equal(request.length, 1)
    return [check, request[0]]
  }
  return { settings, workspace, local, contents, ask, leave: () => { pairing = false } }
}

test('desktop permits camera video only in the active pairing settings frame', () => {
  const { settings, workspace, local, contents, ask, leave } = fixture()
  const camera = { mediaType: 'video', mediaTypes: ['video'], securityOrigin: 'file://' }
  assert.deepEqual(ask(settings, 'media', camera), [true, true])
  assert.deepEqual(ask(settings, 'media', { ...camera, mediaTypes: ['audio', 'video'] }), [true, false])
  assert.deepEqual(ask(settings, 'media', { ...camera, mediaType: 'audio', mediaTypes: ['audio'] }), [false, false])
  assert.deepEqual(ask(settings, 'media'), [false, false])
  assert.deepEqual(ask(settings, 'media', { ...camera, isMainFrame: false }), [false, false])
  assert.deepEqual(ask(settings, 'media', { ...camera, requestingUrl: local.mainFrame.url }), [false, false])
  assert.deepEqual(ask(settings, 'media', { ...camera, securityOrigin: 'https://elsewhere.invalid' }), [false, false])
  for (const sender of [workspace, local, null, contents(settings.mainFrame.url)]) {
    assert.deepEqual(ask(sender, 'media', camera), [false, false])
  }
  leave()
  assert.deepEqual(ask(settings, 'media', camera), [false, false])
})

test('desktop permission checks keep workspace copies and LAN connections scoped to the current document', () => {
  const { settings, workspace, local, ask } = fixture()
  for (const permission of ['clipboard-sanitized-write', 'local-network-access', 'local-network', 'loopback-network']) {
    assert.deepEqual(ask(workspace, permission), [true, true])
    assert.deepEqual(ask(workspace, permission, { isMainFrame: false }), [false, false])
    assert.deepEqual(ask(workspace, permission, { requestingUrl: local.mainFrame.url }), [false, false])
  }
  assert.deepEqual(ask(local, 'clipboard-sanitized-write'), [true, true])
  // Only the check callback receives the additional requesting-origin field.
  assert.equal(ask(workspace, 'clipboard-sanitized-write', {}, 'https://elsewhere.invalid')[0], false)
  for (const sender of [settings, local, workspace]) {
    for (const permission of ['display-capture', 'geolocation', 'clipboard-read', 'openExternal', 'usb', 'unknown']) {
      assert.deepEqual(ask(sender, permission), [false, false])
    }
  }
  workspace.mainFrame.detached = true
  assert.deepEqual(ask(workspace, 'clipboard-sanitized-write'), [false, false])
  local.isDestroyed = () => true
  assert.deepEqual(ask(local, 'clipboard-sanitized-write'), [false, false])
})
