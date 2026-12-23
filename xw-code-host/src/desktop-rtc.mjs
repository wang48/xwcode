import { randomUUID } from 'node:crypto'

// The pinned transport owns ICE negotiation, fragmentation, Noise and retries.
// Provide just its responder-side RTCPeerConnection interface over desktop IPC.
export function desktopRtcFactory(ipc = process, onUnavailable = () => {}) {
  if (!ipc.connected) return Promise.resolve(undefined)
  return new Promise(resolve => {
    const peers = new Map()
    let stopped = false
    const timeout = setTimeout(stop, 5500)
    function send(data) {
      if (ipc.connected) ipc.send({ type: 'xw-rtc', data }, error => { if (error) stop() })
      else stop()
    }
    function stop() {
      if (stopped) return
      stopped = true
      clearTimeout(timeout)
      onUnavailable()
      ipc.off('message', receive)
      ipc.off('disconnect', stop)
      for (const peer of peers.values()) peer.fail()
      send({ method: 'stop' })
      resolve(undefined)
    }
    function receive(message) {
      if (message?.type !== 'xw-rtc') return
      const data = message.data
      if (data.event === 'unavailable') return stop()
      if (data.event === 'ready') {
        clearTimeout(timeout)
        resolve({ create, close: stop })
      } else peers.get(data.id)?.receive(data)
    }
    function create({ iceServers, iceTransportPolicy }) {
      if (stopped) throw new Error('Desktop RTC unavailable')
      const id = randomUUID()
      const pending = new Map()
      let sequence = 0
      const call = (method, value) => new Promise((resolve, reject) => {
        if (!peers.has(id)) return reject(new Error('RTC closed'))
        const request = ++sequence
        pending.set(request, { resolve, reject })
        send({ id, method, request, value })
      })
      // A Chromium sample excludes later frames still queued on the IPC port.
      let inFlight = 0, buffered = 0
      const channel = {
        readyState: 'connecting',
        get bufferedAmount() { return inFlight + buffered },
        send(bytes) {
          if (channel.readyState !== 'open') throw new Error('RTC channel closed')
          inFlight += bytes.byteLength
          send({ id, method: 'send', value: Buffer.from(bytes).toString('base64') })
        },
        close() { pc.close() },
      }
      const pc = {
        connectionState: 'new', iceConnectionState: 'new', iceGatheringState: 'new', signalingState: 'stable',
        createAnswer: () => call('createAnswer'),
        setLocalDescription: value => call('setLocalDescription', value),
        setRemoteDescription: value => call('setRemoteDescription', value),
        addIceCandidate: value => call('addIceCandidate', value),
        getStats: () => call('getStats'),
        close() {
          if (!peers.delete(id)) return
          channel.readyState = 'closed'
          for (const waiter of pending.values()) waiter.reject(new Error('RTC closed'))
          pending.clear()
          send({ id, method: 'close' })
        },
        fail() {
          pc.connectionState = 'failed'
          pc.onconnectionstatechange?.()
          pc.close()
        },
        receive({ event, value, request, accepted = 0 }) {
          if (request) {
            const waiter = pending.get(request)
            pending.delete(request)
            if (event === 'failed') waiter?.reject(new Error('RTC operation failed'))
            else waiter?.resolve(value)
            return
          }
          switch (event) {
            case 'state': Object.assign(pc, value); pc.onconnectionstatechange?.(); break
            case 'candidate': pc.onicecandidate?.({ candidate: value }); break
            case 'channel': Object.assign(channel, value); pc.ondatachannel?.({ channel }); break
            case 'open': channel.readyState = 'open'; channel.onopen?.(); break
            case 'message': channel.onmessage?.({ data: Uint8Array.from(Buffer.from(value, 'base64')).buffer }); break
            case 'buffered': inFlight = Math.max(0, inFlight - accepted); buffered = value; break
            case 'closed': channel.readyState = 'closed'; channel.onclose?.(); break
            case 'failed': pc.fail(); break
          }
        },
      }
      peers.set(id, pc)
      send({ id, method: 'create', value: { iceServers, iceTransportPolicy } })
      return pc
    }
    ipc.on('message', receive)
    ipc.once('disconnect', stop)
    send({ method: 'probe' })
  })
}
