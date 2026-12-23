// Sandboxed Chromium responder. No API is exposed to the page. DataChannel
// events are opaque payloads and can never become IPC method names.
const { ipcRenderer } = require('electron')
ipcRenderer.once('rtc:init', ({ ports: [port] }) => {
  const peers = new Map()
  function create(id, config) {
    const pc = new RTCPeerConnection({ iceServers: config.iceServers, iceTransportPolicy: config.iceTransportPolicy })
    const target = { pc }
    peers.set(id, target)
    const emit = (event, value) => { if (peers.get(id) === target) port.postMessage({ id, event, value }) }
    const state = () => emit('state', { connectionState: pc.connectionState, iceConnectionState: pc.iceConnectionState,
      iceGatheringState: pc.iceGatheringState, signalingState: pc.signalingState })
    pc.onconnectionstatechange = pc.oniceconnectionstatechange = pc.onicegatheringstatechange = state
    pc.onicecandidate = event => emit('candidate', event.candidate?.toJSON() ?? null)
    pc.ondatachannel = ({ channel }) => {
      if (target.channel || !channel.ordered || channel.label !== 'dsh') return channel.close()
      target.channel = channel
      channel.binaryType = 'arraybuffer'
      channel.onopen = () => emit('open')
      channel.onclose = () => emit('closed')
      channel.onerror = () => emit('failed')
      channel.onbufferedamountlow = () => emit('buffered', channel.bufferedAmount)
      channel.onmessage = ({ data }) => {
        if (!(data instanceof ArrayBuffer)) return channel.close()
        emit('message', new Uint8Array(data).toBase64())
      }
      emit('channel', { label: channel.label, ordered: channel.ordered })
    }
  }
  port.onmessage = async ({ data: { id, method, value, request } }) => {
    const { pc, channel } = peers.get(id) ?? {}
    try {
      let result
      switch (method) {
        case 'create': return create(id, value)
        case 'close': peers.delete(id); pc?.close(); return
        case 'send': {
          const bytes = Uint8Array.fromBase64(value)
          channel.send(bytes)
          port.postMessage({ id, event: 'buffered', value: channel.bufferedAmount, accepted: bytes.byteLength })
          return
        }
        case 'createAnswer': {
          const { type, sdp } = await pc.createAnswer()
          result = { type, sdp }
          break
        }
        case 'setRemoteDescription': await pc.setRemoteDescription(value); break
        case 'setLocalDescription': await pc.setLocalDescription(value); break
        case 'addIceCandidate': await pc.addIceCandidate(value); break
        case 'getStats': result = Array.from(await pc.getStats()); break
        default: return
      }
      port.postMessage({ id, request, value: result })
    } catch { port.postMessage({ id, request, event: 'failed' }) }
  }
  try {
    const probe = new RTCPeerConnection({ iceServers: [] })
    probe.createDataChannel('dsh').close()
    probe.close()
    if (!Uint8Array.fromBase64 || !Uint8Array.prototype.toBase64) throw new Error('Missing binary codec')
    port.postMessage({ event: 'ready' })
  } catch { port.postMessage({ event: 'unavailable' }) }
})
