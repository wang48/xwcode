const { app, nativeImage } = require('electron')
const { setWindowsTaskbarOverlay } = require('./windows-taskbar-overlay.cjs')

function attachUnreadBadge(win, isClientWorkspace) {
  if (process.platform !== 'win32' && process.platform !== 'darwin') return
  let count = 0
  let overlay = null
  let size = 0
  function apply() {
    if (process.platform === 'darwin') {
      app.dock.setBadge(count ? String(count) : '')
    } else {
      const label = count ? `${count} 个会话已完成，尚未查看` : ''
      if (!setWindowsTaskbarOverlay(win, overlay, size, label)) {
        win.setOverlayIcon(overlay ? nativeImage.createFromBuffer(overlay) : null, label)
      }
    }
  }
  function clear() {
    if (!count) return
    count = 0
    overlay = null
    size = 0
    apply()
  }
  win.webContents.ipc.on('desktop:unread-count', (event, next, bytes, physicalSize) => {
    if (!isClientWorkspace(event) || !Number.isSafeInteger(next) || next < 0) return
    if (process.platform === 'win32' && next) {
      if (next === count && physicalSize === size) return
      if (!Number.isInteger(physicalSize) || physicalSize < 16 || physicalSize > 128 ||
          !(bytes instanceof Uint8Array) || bytes.byteLength < 33 || bytes.byteLength > 128 * 128 * 4 + 1024) return
      const png = Buffer.from(bytes)
      if (!png.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) ||
          png.readUInt32BE(16) !== physicalSize || png.readUInt32BE(20) !== physicalSize) return
      overlay = png
      size = physicalSize
    } else {
      if (next === count) return
      overlay = null
      size = 0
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
