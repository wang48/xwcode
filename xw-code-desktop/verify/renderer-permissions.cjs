// Run with Electron. Use a hidden isolated session, no network and Chromium's
// synthetic video source. Do not override the application's permission callback.
const { app, BrowserWindow, session } = require('electron')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { pathToFileURL } = require('node:url')
const { installRendererPermissions } = require('../src/renderer-permissions.cjs')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xw-media-check-'))
app.setPath('userData', dir)
app.disableHardwareAcceleration()
app.commandLine.appendSwitch('use-fake-device-for-media-stream')

async function verify() {
  assert.ok(app.commandLine.hasSwitch('use-fake-device-for-media-stream'))
  const isolated = session.fromPartition('test-camera')
  isolated.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
    (_details, finish) => finish({ cancel: true }))
  const win = new BrowserWindow({ show: false, webPreferences: {
    session: isolated, sandbox: true, contextIsolation: true, nodeIntegration: false,
  } })
  const file = path.join(dir, 'server-manager.html')
  fs.writeFileSync(file, '<!doctype html><title>Test</title>')
  const settings = pathToFileURL(file).href
  let pairing = false
  installRendererPermissions(isolated, {
    workspace: () => false,
    scanner: event => pairing && event.sender === win.webContents && event.senderFrame.url === settings,
  })
  await win.loadURL(settings)
  const request = () => win.webContents.executeJavaScript(`(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false })
      const kinds = stream.getTracks().map(track => track.kind)
      stream.getTracks().forEach(track => track.stop())
      return kinds.join(',')
    } catch (error) { return error.name }
  })()`)
  assert.equal(await request(), 'NotAllowedError')
  pairing = true
  assert.equal(await request(), 'video')
  pairing = false
  assert.equal(await request(), 'NotAllowedError')
  win.destroy()
  console.log('PASS isolated Electron camera permission follows the active pairing page')
}
app.whenReady().then(verify).then(() => app.exit(0), error => { console.error(error); app.exit(1) })
