import { MAX_SECURE_MESSAGE_BYTES, createRpcError, decodeMessage, encodeMessage } from '@dsh-remote/protocol'

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const utf8 = new TextDecoder('utf-8', { fatal: true })

function request(data) {
  if (typeof data !== 'string' || !data.length || data.length > 4 * Math.ceil(MAX_SECURE_MESSAGE_BYTES / 3)) return
  const bytes = Buffer.from(data, 'base64')
  // Buffer accepts truncated, unpadded and non-base64 input. Reject it before
  // passing a possibly different request to the same router used by the Host.
  if (bytes.length > MAX_SECURE_MESSAGE_BYTES || bytes.toString('base64') !== data) return
  const message = decodeMessage(utf8.decode(bytes))
  if (message.type === 'rpc.request') return message
}

// The parent owns one local view. Do not put this peer in the remote
// ConnectionController: a Relay disconnect must only close network peers.
export function desktopLocalPeer(ipc, createRouter) {
  const opened = new Set()
  let current
  let closing = Promise.resolve()
  let stopped = false

  function post(peer, type, data) {
    const packet = { type, id: peer.id, ...(data !== undefined && { data }) }
    return new Promise(resolve => {
      function done(error) {
        if (error && peer === current) disconnect(peer)
        resolve()
      }
      if (ipc.connected === false) return done(true)
      try { ipc.send(packet, done) } catch { done(true) }
    })
  }

  function disconnect(peer) {
    if (current !== peer) return
    current = undefined
    if (peer.router) {
      closing = closing.then(() => peer.router.closePeerStreams()).catch(() => {})
    }
    void post(peer, 'xw-local-closed')
  }

  async function send(peer, message, requestId) {
    if (current !== peer) return
    try {
      let bytes = encodeMessage(message)
      if (bytes.length > MAX_SECURE_MESSAGE_BYTES) {
        if (!requestId) return disconnect(peer)
        bytes = encodeMessage(createRpcError(requestId, 'RESPONSE_TOO_LARGE',
          'The Host response is too large. Request a smaller page.', { maxBytes: MAX_SECURE_MESSAGE_BYTES }, true))
        if (bytes.length > MAX_SECURE_MESSAGE_BYTES) return disconnect(peer)
      }
      await post(peer, 'xw-local-data', Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64'))
    } catch { disconnect(peer) }
  }

  async function open(id) {
    if (opened.has(id)) return
    opened.add(id)
    if (current) disconnect(current)
    const peer = current = { id }
    await closing
    if (peer !== current) return
    try {
      peer.router = createRouter({
        connectionId: 'ipc:' + id, peerDeviceId: 'local-desktop', transportMode: () => undefined,
      }, event => send(peer, event))
      await post(peer, 'xw-local-ready')
    } catch { disconnect(peer) }
  }

  async function dispatch(peer, data) {
    try {
      const message = request(data)
      if (!message || !peer.router) return disconnect(peer)
      const result = await peer.router.handle(message)
      await send(peer, result, message.id)
    } catch { disconnect(peer) }
  }

  function receive(packet) {
    if (stopped || typeof packet?.id !== 'string' || !uuid.test(packet.id)) return
    const { id, type, data } = packet
    if (type === 'xw-local-open' && data === undefined) return void open(id)
    if (current?.id !== id) return
    if (type === 'xw-local-close') disconnect(current)
    // Approval and cancellation must not queue behind a long-running request.
    else if (type === 'xw-local-send') void dispatch(current, data)
  }

  function close() {
    stopped = true
    ipc.off('message', receive)
    ipc.off('disconnect', close)
    if (current) disconnect(current)
    opened.clear()
    return closing
  }
  ipc.on('message', receive)
  ipc.once('disconnect', close)
  return { close, send: message => current?.router ? send(current, message) : undefined }
}
