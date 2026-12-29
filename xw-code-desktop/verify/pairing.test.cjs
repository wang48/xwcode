// Evaluate the real scanner handlers with a synthetic DOM and media stream.
// No browser, camera, permission prompt, image file or connection is used.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const test = require('node:test')
const vm = require('node:vm')
const source = fs.readFileSync(require.resolve('../src/pairing.js'), 'utf8')

function scanner() {
  const requests = []
  const tracks = []
  const events = {}
  const elements = {}
  let timer
  const el = id => elements[id] ??= {
    hidden: false, disabled: false, textContent: '',
    focus() { document.activeElement = this },
  }
  const document = {
    hidden: false,
    createElement: () => ({ getContext: () => ({}) }),
    addEventListener: (type, handler) => { events[type] = handler },
  }
  const preview = el('preview')
  const camera = el('camera')
  const stop = el('stop-camera')
  const status = el('scan-status')
  camera.textContent = '打开摄像头'
  preview.hidden = stop.hidden = true
  preview.readyState = 0
  preview.play = async () => {}
  vm.runInNewContext(source, {
    el, action() {}, document, window: { addEventListener: document.addEventListener },
    navigator: { mediaDevices: { getUserMedia(options) {
      return new Promise((resolve, reject) => requests.push({
        options, reject,
        grant() {
          const track = { count: 0, stop() { this.count++ } }
          tracks.push(track)
          resolve({ getTracks: () => [track] })
        },
      }))
    } } },
    setTimeout(callback) { timer = callback; return 1 },
    clearTimeout() { timer = undefined },
  })
  return { el, requests, tracks, events, document, preview, camera, stop, status, scanning: () => !!timer }
}

test('camera denial offers retry and image fallback without automatic permission requests', async () => {
  const s = scanner()
  assert.equal(s.requests.length, 0)
  const first = s.camera.onclick()
  assert.equal(s.requests.length, 1)
  assert.equal(s.requests[0].options.audio, false)
  assert.equal(s.camera.disabled, true)
  assert.equal(s.stop.hidden, false)
  assert.match(s.status.textContent, /正在请求/)
  s.requests[0].reject({ name: 'NotAllowedError' })
  await first
  assert.match(s.status.textContent, /权限.*重试.*图片/)
  assert.equal(s.document.activeElement, s.camera)
  assert.equal(s.requests.length, 1)
  assert.equal(s.camera.disabled, false)
  assert.equal(s.stop.hidden, true)
  assert.equal(s.preview.hidden, true)
  assert.equal(s.scanning(), false)
  const retry = s.camera.onclick()
  s.requests[1].grant()
  await retry
  assert.match(s.status.textContent, /正在扫描/)
  assert.equal(s.scanning(), true)
  assert.equal(s.preview.hidden, false)
  s.stop.onclick()
  assert.equal(s.tracks[0].count, 1)
  assert.equal(s.preview.srcObject, null)
  assert.equal(s.scanning(), false)
  assert.equal(s.document.activeElement, s.camera)
  assert.match(s.status.textContent, /停止/)
})

test('late camera permission responses cannot restart or replace the current scan', async () => {
  const s = scanner()
  const lateGrant = s.camera.onclick()
  s.stop.onclick()
  const lateError = s.camera.onclick()
  s.stop.onclick()
  const current = s.camera.onclick()
  s.requests[2].grant()
  await current
  const active = s.preview.srcObject
  s.requests[0].grant()
  s.requests[1].reject({ name: 'NotAllowedError' })
  await Promise.all([lateGrant, lateError])
  assert.equal(s.tracks[1].count, 1)
  assert.equal(s.tracks[0].count, 0)
  assert.equal(s.preview.srcObject, active)
  assert.match(s.status.textContent, /正在扫描/)
  s.document.hidden = true
  s.events.visibilitychange()
  s.events.pagehide()
  assert.equal(s.scanning(), false)
  assert.equal(s.tracks[0].count, 1)
  assert.doesNotMatch(s.status.textContent, /正在/)
})

test('switching to the image picker while video starts releases the camera and suppresses late playback', async () => {
  const s = scanner()
  let finishPlay
  let selected = false
  s.el('qr-file').click = () => { selected = true }
  s.preview.play = () => new Promise(resolve => { finishPlay = resolve })
  const pending = s.camera.onclick()
  s.requests[0].grant()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(s.preview.hidden, false)
  s.el('image-file').onclick()
  assert.equal(selected, true)
  assert.equal(s.tracks[0].count, 1)
  finishPlay()
  await pending
  assert.equal(s.scanning(), false)
  assert.equal(s.preview.hidden, true)
  assert.equal(s.status.textContent, '')
})

test('missing camera and failed playback offer recovery and release any tracks', async () => {
  const s = scanner()
  const missing = s.camera.onclick()
  s.requests[0].reject({ name: 'NotFoundError' })
  await missing
  assert.match(s.status.textContent, /未找到.*摄像头.*图片/)
  s.preview.play = async () => { throw Error('synthetic playback failure') }
  const retry = s.camera.onclick()
  s.requests[1].grant()
  await retry
  assert.match(s.status.textContent, /不可用.*重试.*图片/)
  assert.equal(s.tracks[0].count, 1)
  assert.equal(s.camera.disabled, false)
  assert.equal(s.preview.hidden, true)
  assert.equal(s.scanning(), false)
})
