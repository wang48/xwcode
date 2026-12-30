const path = require('node:path')
const { randomUUID } = require('node:crypto')

// This view has no remote documents, workspace bridge, login storage or agent
// credentials. Only WebRTC signaling and Noise-encrypted frames cross the port.
function attachHostRtc(child, { WebContentsView, MessageChannelMain }) {
  let view, port, timer, closed = false
  const send = data => {
    if (child.connected) child.send({ type: 'xw-rtc', data }, error => { if (error) close() })
  }
  function close() {
    if (closed) return
    closed = true
    clearTimeout(timer)
    child.off('message', receive)
    port?.close()
    if (view && !view.webContents.isDestroyed()) view.webContents.close()
    view = undefined
    send({ event: 'unavailable' })
  }
  async function open() {
    timer = setTimeout(close, 5000)
    view = new WebContentsView({ webPreferences: {
      preload: path.join(__dirname, 'host-rtc-preload.cjs'), sandbox: true, nodeIntegration: false,
      contextIsolation: true, partition: 'xw-rtc-' + randomUUID(), backgroundThrottling: false,
    } })
    const wc = view.webContents
    wc.setWindowOpenHandler(() => ({ action: 'deny' }))
    wc.session.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
    wc.session.setPermissionCheckHandler(() => false)
    wc.on('will-navigate', event => event.preventDefault())
    wc.on('will-frame-navigate', event => event.preventDefault())
    wc.on('will-redirect', event => event.preventDefault())
    wc.once('render-process-gone', close)
    wc.once('destroyed', close)
    await wc.loadURL('data:text/html,<meta http-equiv="Content-Security-Policy" content="default-src %27none%27">')
    if (closed) return
    const { port1, port2 } = new MessageChannelMain()
    port = port1
    port.on('message', ({ data }) => {
      if (closed) return
      if (data.event === 'unavailable') return close()
      if (data.event === 'ready') clearTimeout(timer)
      send(data)
    })
    port.on('close', close)
    port.start()
    wc.postMessage('rtc:init', null, [port2])
  }
  function receive(message) {
    if (message?.type !== 'xw-rtc' || closed) return
    if (message.data?.method === 'probe') {
      if (!view) void open().catch(close)
    } else if (message.data?.method === 'stop') close()
    else port?.postMessage(message.data)
  }
  child.on('message', receive)
  child.once('exit', close)
  child.once('disconnect', close)
  return close
}
module.exports = { attachHostRtc }
