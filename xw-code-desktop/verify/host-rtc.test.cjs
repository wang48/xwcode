const { test } = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')

async function bridge() {
  const { desktopRtcFactory } = await import('../../xw-code-host/src/desktop-rtc.mjs')
  const sent = []
  const ipc = Object.assign(new EventEmitter(), { connected: true, send: ({ data }) => sent.push(data) })
  const receive = data => ipc.emit('message', { type: 'xw-rtc', data })
  const ready = desktopRtcFactory(ipc)
  assert.deepEqual(sent.shift(), { method: 'probe' })
  return { ipc, sent, receive, ready }
}

test('desktop RTC unavailable cleans up probe listeners and leaves Relay usable', async () => {
  const { ipc, receive, ready } = await bridge()
  receive({ event: 'unavailable' })
  assert.equal(await ready, undefined)
  assert.equal(ipc.listenerCount('message'), 0)
  assert.equal(ipc.listenerCount('disconnect'), 0)
})

test('desktop RTC isolates concurrent responders, forwards binary frames and drains outstanding calls on exit', async () => {
  const { ipc, sent, receive, ready } = await bridge()
  receive({ event: 'ready' })
  const factory = await ready
  const first = factory.create({ iceServers: [] })
  const a = sent.shift().id
  const second = factory.create({ iceServers: [] })
  const b = sent.shift().id
  assert.notEqual(a, b)
  const answer = first.createAnswer()
  const remote = second.setRemoteDescription({ type: 'offer', sdp: 'fixture' })
  const [callA, callB] = sent.splice(0)
  receive({ id: b, request: callB.request })
  receive({ id: a, request: callA.request, value: { type: 'answer', sdp: 'answer' } })
  assert.equal((await answer).sdp, 'answer')
  assert.equal(await remote, undefined)
  let channel, candidate, incoming
  first.ondatachannel = event => { channel = event.channel }
  first.onicecandidate = event => { candidate = event.candidate }
  receive({ id: a, event: 'candidate', value: 'fixture' })
  assert.equal(candidate, 'fixture')
  receive({ id: a, event: 'channel', value: { label: 'dsh', ordered: true } })
  assert.throws(() => channel.send(new Uint8Array(1)), /closed/)
  receive({ id: a, event: 'open' })
  channel.onmessage = event => { incoming = new Uint8Array(event.data) }
  const bytes = Uint8Array.of(0, 128, 255)
  channel.send(bytes)
  const frame = sent.shift()
  assert.equal(frame.id, a)
  channel.send(bytes)
  receive({ id: a, event: 'buffered', value: 2, accepted: 3 })
  assert.equal(channel.bufferedAmount, 5)
  receive({ id: a, event: 'buffered', value: 0, accepted: 3 })
  assert.equal(channel.bufferedAmount, 0)
  receive({ id: a, event: 'message', value: frame.value })
  assert.deepEqual(incoming, bytes)
  const pending = first.getStats()
  first.close()
  await assert.rejects(pending, /closed/)
  assert.equal(channel.readyState, 'closed')
  const other = second.addIceCandidate({ candidate: 'fixture' })
  ipc.connected = false
  ipc.emit('disconnect')
  await assert.rejects(other, /closed/)
  assert.equal(second.connectionState, 'failed')
  assert.throws(() => factory.create({}), /unavailable/)
  assert.equal(ipc.listenerCount('message'), 0)
})
