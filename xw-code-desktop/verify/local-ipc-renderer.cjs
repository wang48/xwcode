// Run with Electron after building the web app. No login, listener or Agent.
const { app, BrowserWindow, ipcMain, session } = require('electron')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { EventEmitter } = require('node:events')
const assert = require('node:assert/strict')
const { desktopPeer } = require('../src/desktop-peer.cjs')
const testProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'xw-ipc-renderer-'))
app.setPath('userData', testProfile)
app.disableHardwareAcceleration()

async function verify() {
  const url = pathToFileURL(path.resolve(__dirname, '../../xw-code-web/app/dist/index.html')).href + '?local'
  const isolated = session.fromPartition('test-local-ipc')
  const network = []
  isolated.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (details, finish) => {
    network.push(details.resourceType)
    finish({ cancel: true })
  })
  const window = new BrowserWindow({ show: false, width: 1024, height: 740, webPreferences: {
    session: isolated, preload: path.resolve(__dirname, '../preload.js'), sandbox: true,
    contextIsolation: true, nodeIntegration: false, additionalArguments: ['--dsh-workspace-settings', '--xw-login-servers'],
  } })
  const child = Object.assign(new EventEmitter(), { connected: true })
  const peer = desktopPeer({ current: () => child, allowed: event => event.sender === window.webContents &&
    event.senderFrame === event.sender.mainFrame && event.senderFrame.url === url })
  const methods = []
  child.send = ({ type, id, data }, done) => {
    if (type === 'xw-local-open') child.emit('message', { type: 'xw-local-ready', id })
    if (type === 'xw-local-send') {
      const request = JSON.parse(Buffer.from(data, 'base64'))
      methods.push(request.payload.method)
      const reply = { v: request.v, id: 'fixture-' + methods.length, type: 'rpc.response', timestamp: Date.now(),
        payload: { requestId: request.id, result: { capabilities: ['xw.host-capabilities.v1'] } } }
      child.emit('message', { type: 'xw-local-data', id, data: Buffer.from(JSON.stringify(reply)).toString('base64') })
    }
    done()
  }
  ipcMain.handle('desktop:current-settings', () => null)
  const menus = []
  ipcMain.handle('desktop:open-menu', (event, command, x, y) => {
    assert.equal(event.senderFrame, window.webContents.mainFrame)
    menus.push({ command, x, y })
  })
  ipcMain.handle('desktop:take-workspace-computer', () => undefined)
  ipcMain.handle('desktop:host-status', () => ({ hostDeviceId: 'local-desktop', localHost: true, hostOnline: true }))
  ipcMain.handle('desktop:local-describe', () => ({ name: '本机测试', platform: process.platform, online: true }))
  ipcMain.handle('desktop:local-service-info', () => ({ status: 'stopped' }))
  ipcMain.handle('desktop:local-server-state', () => 'stopped')
  ipcMain.handle('desktop:local-open', event => peer.open(event))
  ipcMain.handle('desktop:local-send', (event, id, bytes) => peer.send(event, id, bytes))
  ipcMain.on('desktop:local-close', (event, id) => peer.release(event, id))
  await window.loadURL(url)
  const read = () => window.webContents.executeJavaScript(`({
    connected: window.__dshClient?.getState() === 'connected',
    shell: !!document.querySelector('.shell'),
    local: !!window.desktopLocalHost && !window.desktopClient && !window.desktopLoginServers,
    secrets: Object.keys(localStorage).some(key => /^dshRemote\\.(credentials|identity)/.test(key))
  })`)
  const deadline = Date.now() + 10000
  let state = await read()
  while ((!state.connected || !state.shell) && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 60))
    state = await read()
  }
  assert.deepEqual(state, { connected: true, shell: true, local: true, secrets: false })
  assert.ok(peer.connected() && methods.includes('harness.transport.describe'))
  if (process.platform === 'win32') {
    const result = await window.webContents.executeJavaScript(`(async () => {
      const bar = document.querySelector('.desktop-menu-bar')
      const trigger = bar.querySelector('[data-testid=desktop-menu-connections]')
      const before = document.querySelector('[data-testid=session-search]')
      before.focus()
      const press = key => document.activeElement.dispatchEvent(new KeyboardEvent('keydown',
        { key, bubbles: true, cancelable: true }))
      press('F10')
      for (let i = 0; i < 3; i++) press('ArrowRight')
      const focused = document.activeElement === trigger
      press('ArrowDown')
      press('Escape')
      await window.desktopShell.getHostStatus()
      const bounds = trigger.getBoundingClientRect()
      return { focused, restored: document.activeElement === before,
        x: Math.round(bounds.left), y: Math.round(bounds.bottom) }
    })()`)
    assert.equal(result.focused, true, 'the connection menu receives focus after F10 and three right arrows')
    assert.equal(result.restored, true, 'Esc restores the invoking search input')
    assert.ok(result.x > 0 && result.y > 0)
    assert.deepEqual(menus, [{ command: 'connections', x: result.x, y: result.y }])
    console.log('PASS Windows menu dispatch and focus return through the isolated preload')
  }
  assert.deepEqual(network, [])
  peer.close()
  console.log('PASS isolated Electron renderer uses local IPC without login or network')
}
app.whenReady().then(verify).then(() => app.exit(0), error => { console.error(error); app.exit(1) })
