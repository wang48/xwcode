const { randomUUID } = require('node:crypto')
const { types } = require('node:util')

const maxBytes = 4 * 1024 * 1024
const maxEncoded = 4 * Math.ceil(maxBytes / 3)
const disconnected = () => new Error('本机会话服务已断开，请重试。')

// The only authority is a live, bundled main frame and its exact Host child.
// The renderer never picks a child, message type, channel ID or reply target.
function desktopPeer({ allowed, current, timeout = 10000 }) {
  let active
  function valid(peer) {
    return peer && peer === active && peer.child === current() && peer.child.connected &&
      !peer.frame.detached && allowed(peer.event)
  }
  function close(peer = active) {
    if (!peer || peer !== active) return
    active = undefined
    clearTimeout(peer.timer)
    peer.child.off('message', peer.onMessage)
    peer.child.off('exit', peer.end)
    peer.child.off('disconnect', peer.end)
    if (peer.child.connected) {
      try { peer.child.send({ type: 'xw-local-close', id: peer.id }, () => {}) } catch { /* child exited */ }
    }
    if (!peer.ready) peer.reject(disconnected())
    else if (!peer.frame.detached && allowed(peer.event)) {
      try { peer.frame.send('desktop:local-data', peer.id) } catch { /* navigation */ }
    }
  }
  async function open(event) {
    const child = current()
    if (!allowed(event) || !child?.connected) throw disconnected()
    close()
    return new Promise((resolve, reject) => {
      const id = randomUUID()
      const frame = event.senderFrame
      const peer = active = { id, event, frame, child, reject, ready: false }
      peer.end = () => close(peer)
      peer.onMessage = message => {
        if (message?.id !== id) return
        if (!valid(peer) || message.type === 'xw-local-closed') return close(peer)
        if (message.type === 'xw-local-ready' && !peer.ready) {
          clearTimeout(peer.timer)
          peer.ready = true
          resolve(id)
        } else if (message.type === 'xw-local-data' && peer.ready) {
          if (typeof message.data !== 'string' || message.data.length > maxEncoded) return close(peer)
          const data = Buffer.from(message.data, 'base64')
          if (!data.length || data.length > maxBytes || data.toString('base64') !== message.data) return close(peer)
          try { frame.send('desktop:local-data', id, data) } catch { close(peer) }
        }
      }
      peer.timer = setTimeout(peer.end, timeout)
      child.on('message', peer.onMessage)
      child.once('exit', peer.end)
      child.once('disconnect', peer.end)
      try { child.send({ type: 'xw-local-open', id }, error => { if (error) close(peer) }) }
      catch { close(peer) }
    })
  }
  function matches(event, id) {
    return valid(active) && active.ready && event.senderFrame === active.frame && active.id === id && allowed(event)
  }
  return {
    open,
    connected: () => Boolean(valid(active) && active.ready),
    close: () => close(),
    release(event, id) { if (matches(event, id)) close() },
    send(event, id, data) {
      if (!matches(event, id) || !types.isUint8Array(data) || !data.byteLength || data.byteLength > maxBytes) {
        throw disconnected()
      }
      const peer = active
      return new Promise((resolve, reject) => {
        const done = error => {
          if (error || !valid(peer)) {
            close(peer)
            reject(disconnected())
          } else resolve()
        }
        try { peer.child.send({ type: 'xw-local-send', id, data: Buffer.from(data).toString('base64') }, done) }
        catch (error) { done(error) }
      })
    },
  }
}

module.exports = { desktopPeer }
