const { app, nativeImage } = require('electron')

function attachUnreadBadge(win, isClientWorkspace) {
  if (process.platform !== 'win32' && process.platform !== 'darwin') return
  let count = 0
  let overlay = null
  function apply() {
    if (process.platform === 'darwin') {
      app.dock.setBadge(count ? String(count) : '')
    } else {
      win.setOverlayIcon(overlay, count ? `${count} 个会话已完成，尚未查看` : '')
    }
  }
  function clear() {
    if (!count) return
    count = 0
    overlay = null
    apply()
  }
  win.webContents.ipc.on('desktop:unread-count', (event, next, pixels) => {
    if (!isClientWorkspace(event) || !Number.isSafeInteger(next) || next < 0 || next === count) return
    if (process.platform === 'win32' && next) {
      if (!(pixels instanceof Uint8Array) || pixels.byteLength !== 32 * 32 * 4) return
      overlay = nativeImage.createFromBitmap(Buffer.from(pixels), { width: 32, height: 32 })
    } else {
      overlay = null
    }
    count = next
    apply()
  })
  win.webContents.on('did-navigate', clear)
  win.webContents.on('render-process-gone', clear)
  if (process.platform === 'win32') {
    // Hiding to the tray removes the taskbar button. Restore its overlay on show.
    win.on('show', () => { if (count) apply() })
  } else {
    win.on('closed', clear)
  }
}

module.exports = { attachUnreadBadge }
