// Launched by run-verify in its own Electron process, with a disposable profile.
const assert = require('node:assert/strict')
const path = require('node:path')
const { app, BrowserWindow } = require('electron')

const root = process.env.DSH_VERIFY_BADGE_ROOT
app.setPath('userData', process.env.DSH_DESKTOP_USER_DATA)
app.setAppUserModelId('XW.Code.Verify.TaskbarBadge')
app.commandLine.appendSwitch('force-device-scale-factor', '2')

app.whenReady().then(async () => {
  // Observe the HRESULT-based result from the real API. A successful fallback
  // can also display a badge, but would silently regress to Electron's 16px icon.
  const native = require(path.join(root, 'src/windows-taskbar-overlay.cjs'))
  const applyOverlay = native.setWindowsTaskbarOverlay
  let didApply
  native.setWindowsTaskbarOverlay = (win, png, size, description) => {
    const ok = applyOverlay(win, png, size, description)
    didApply?.({ ok, png, size, description })
    return ok
  }
  const { attachUnreadBadge } = require(path.join(root, 'src/unread-badge.cjs'))
  const win = new BrowserWindow({
    title: 'XW Code badge verification', width: 240, height: 100, show: false,
    webPreferences: { preload: path.join(root, 'preload.js'), sandbox: true, contextIsolation: true },
  })
  win.webContents.ipc.on('desktop:is-console-origin', event => { event.returnValue = false })
  attachUnreadBadge(win, event => event.senderFrame === win.webContents.mainFrame)
  await win.loadURL('about:blank')
  win.showInactive()
  for (const count of [1, 100, 0]) {
    const applied = new Promise(resolve => { didApply = resolve })
    await win.webContents.executeJavaScript('window.desktopSettings.reportUnreadCount(' + count + ')')
    const { ok, png, size, description } = await applied
    assert.ok(ok, 'Native taskbar API failed for count ' + count)
    if (count) {
      assert.equal(size, 32)
      assert.equal(png.readUInt32BE(16), size)
      assert.equal(png.readUInt32BE(20), size)
      assert.ok(description.includes(String(count)))
    } else {
      assert.equal(png, null)
      assert.equal(description, '')
    }
  }
}).then(() => app.exit(0), error => { console.error(error); app.exit(1) })
