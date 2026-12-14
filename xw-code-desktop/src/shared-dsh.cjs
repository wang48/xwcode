const { randomUUID } = require('node:crypto')
const { createInterface } = require('node:readline')

// Only consume the readiness line from the specific Web process started by
// XW. Its loopback login is never a navigation URL or part of renderer state.
function sharedDshWindow({ child, port, BrowserWindow, session, icon, backgroundColor, onReady }) {
  const origin = 'http://127.0.0.1:' + port
  const stopped = new AbortController()
  const lines = createInterface({ input: child.stdout })
  let login, partition, win, opening

  function stopReading() {
    lines.close()
    child.stdout.resume()
  }
  lines.on('line', line => {
    if (login || stopped.signal.aborted || !line.startsWith('dsh web: ' + origin + '/?token=')) return
    const url = URL.parse(line.slice('dsh web: '.length))
    if (url?.origin !== origin || url.pathname !== '/' || url.hash ||
        url.searchParams.size !== 1 || !url.searchParams.get('token')) return
    login = url.href
    stopReading()
    onReady?.()
  })

  function close() {
    if (stopped.signal.aborted) return
    stopped.abort()
    stopReading()
    login = undefined
    if (win && !win.isDestroyed()) win.destroy()
    void partition?.clearStorageData().catch(() => {})
  }
  child.once('exit', close)
  child.once('error', close)

  function isolatedSession() {
    const local = session.fromPartition('shared-dsh-' + randomUUID(), { cache: false })
    local.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
    local.setPermissionCheckHandler(() => false)
    // Cookies are not port-scoped. Keep this partition on its own Host,
    // including fetches, subresources and the native WebSocket.
    local.webRequest.onBeforeRequest(({ url }, callback) => {
      const target = URL.parse(url)
      callback({ cancel: !target || (target.origin !== origin && target.origin !== 'ws://127.0.0.1:' + port &&
        target.protocol !== 'data:' && target.protocol !== 'about:') })
    })
    return local
  }

  async function show() {
    if (!login || stopped.signal.aborted) throw new Error('本机 DSH 尚未就绪，请稍后重试。')
    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore()
      win.show()
      win.focus()
      return
    }
    try {
      const response = await fetch(login, {
        redirect: 'manual', signal: AbortSignal.any([stopped.signal, AbortSignal.timeout(8000)]),
      })
      const cookies = response.headers.getSetCookie()
      const pair = cookies[0]?.match(/^([^=;\s]+)=([^;\s]+)/)
      if (response.status !== 303 || response.headers.get('location') !== './' ||
          cookies.length !== 1 || !pair) throw new Error('Unexpected DSH login response')
      stopped.signal.throwIfAborted()
      partition ??= isolatedSession()
      await partition.cookies.set({ url: origin, path: '/', name: pair[1], value: pair[2],
        httpOnly: true, sameSite: 'strict' })
      stopped.signal.throwIfAborted()
      const window = new BrowserWindow({
        title: '共享 DSH · XW Code', icon, backgroundColor, width: 1180, height: 820, show: false,
        webPreferences: { session: partition, sandbox: true, contextIsolation: true, nodeIntegration: false },
      })
      win = window
      window.once('closed', () => { win = undefined })
      window.on('page-title-updated', event => event.preventDefault())
      if (process.platform !== 'darwin') window.setMenu(null)
      window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      const restrict = (event, url) => { if (URL.parse(url)?.origin !== origin) event.preventDefault() }
      window.webContents.on('will-navigate', restrict)
      window.webContents.on('will-redirect', restrict)
      await window.loadURL(origin + '/')
      if (!window.isDestroyed() && !stopped.signal.aborted) window.show()
    } catch {
      if (win && !win.isDestroyed()) win.destroy()
      throw new Error('无法打开共享 DSH 窗口，请检查本机服务是否正在运行。')
    }
  }

  return {
    close,
    available: () => Boolean(login && !stopped.signal.aborted),
    isOpen: () => Boolean(win && !win.isDestroyed()),
    open() {
      return opening ??= show().finally(() => { opening = undefined })
    },
  }
}

module.exports = { sharedDshWindow }
