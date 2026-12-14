const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const test = require('node:test')
const { scheduleUpdateChecks } = require('../src/update-schedule.cjs')

const minute = 60_000
function fixture(t) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  const app = new EventEmitter()
  const powerMonitor = new EventEmitter()
  const ipcMain = new EventEmitter()
  const f = {
    app, powerMonitor, ipcMain, calls: [], online: true,
    state: { phase: 'idle' },
    next: { phase: 'current' },
    async advance(ms) {
      t.mock.timers.tick(ms)
      await new Promise(resolve => setImmediate(resolve))
    },
  }
  f.schedule = scheduleUpdateChecks({
    app, powerMonitor, ipcMain,
    canReportOnline: frame => frame === 'workspace',
    net: { isOnline: () => f.online },
    updater: {
      snapshot: () => f.state,
      async check({ background }) {
        f.calls.push(background)
        f.state = await f.next
        return f.state
      },
    },
    onError: assert.fail,
  })
  t.after(() => f.schedule.stop())
  return f
}

test('checks shortly after launch, then refreshes even an existing offer every 15 minutes', async t => {
  const f = fixture(t)
  f.next = { phase: 'available', latestVersion: '1.0.1' }
  f.app.emit('browser-window-focus')
  await f.advance(2999)
  assert.equal(f.calls.length, 0)
  await f.advance(1)
  f.next = { phase: 'available', latestVersion: '1.0.2' }
  await f.advance(15 * minute - 1)
  assert.deepEqual(f.calls, [true])
  await f.advance(1)
  assert.deepEqual(f.calls, [true, true])
  assert.equal(f.state.latestVersion, '1.0.2')
})

test('manual checks reset timers, focus bursts coalesce, and resume catches up after suspended timers', async t => {
  const f = fixture(t)
  await f.schedule.check()
  await f.advance(4 * minute)
  f.app.emit('browser-window-focus')
  await f.advance(minute)
  assert.deepEqual(f.calls, [false])
  f.app.emit('browser-window-focus')
  await f.advance(500)
  f.powerMonitor.emit('resume')
  f.app.emit('browser-window-focus')
  await f.advance(500)
  assert.deepEqual(f.calls, [false, true])
  t.mock.timers.setTime(Date.now() + 60 * minute)
  f.powerMonitor.emit('resume')
  await f.advance(1000)
  assert.deepEqual(f.calls, [false, true, true])
})

test('trusted reconnect hints promptly recover offline and failed lookups without repeated requests', async t => {
  const f = fixture(t)
  f.online = false
  await f.advance(3000)
  f.online = true
  f.ipcMain.emit('desktop:update-online', 'other')
  await f.advance(1000)
  assert.equal(f.calls.length, 0)
  f.next = { phase: 'error', message: 'offline' }
  f.ipcMain.emit('desktop:update-online', 'workspace')
  await f.advance(1000)
  f.ipcMain.emit('desktop:update-online', 'workspace')
  await f.advance(1000)
  assert.equal(f.calls.length, 1)
  await f.advance(59_000)
  f.next = { phase: 'current' }
  f.ipcMain.emit('desktop:update-online', 'workspace')
  await f.advance(1000)
  assert.equal(f.calls.length, 2)
  assert.equal(f.state.phase, 'current')
})

test('reconnection checks after one minute even when no poll ran while disconnected', async t => {
  const f = fixture(t)
  await f.advance(3000)
  await f.advance(30_000)
  f.ipcMain.emit('desktop:update-online', 'workspace')
  await f.advance(30_000)
  assert.deepEqual(f.calls, [true])
  f.ipcMain.emit('desktop:update-online', 'workspace')
  await f.advance(1000)
  assert.deepEqual(f.calls, [true, true])
  f.ipcMain.emit('desktop:update-online', 'workspace')
  await f.advance(1000)
  assert.equal(f.calls.length, 2)
})

test('failed checks retry with bounded backoff, including refreshes that preserve the offer', async t => {
  const f = fixture(t)
  f.next = { phase: 'available', refreshFailed: true }
  await f.advance(3000)
  assert.equal(f.calls.length, 1)
  for (const interval of [30_000, 2 * minute, 5 * minute, 15 * minute]) {
    const count = f.calls.length
    await f.advance(interval - 1)
    assert.equal(f.calls.length, count)
    await f.advance(1)
    assert.equal(f.calls.length, count + 1)
  }
})

test('a failed download does not block discovery of a newer release', async t => {
  const f = fixture(t)
  f.state = { phase: 'error', retryDownload: true, latestVersion: '1.0.1' }
  f.next = { phase: 'available', latestVersion: '1.0.2' }
  await f.advance(3000)
  assert.deepEqual(f.calls, [true])
  assert.equal(f.state.latestVersion, '1.0.2')
})

test('no background requests during transfer, ready packages or installation', async t => {
  const f = fixture(t)
  for (const phase of ['checking', 'downloading', 'ready', 'installing']) {
    f.state = { phase }
    await f.advance(15 * minute)
    f.app.emit('browser-window-focus')
    f.ipcMain.emit('desktop:update-online', 'workspace')
    await f.advance(1000)
  }
  assert.equal(f.calls.length, 0)
})

test('stopping during a lookup removes all event listeners and prevents rescheduling', async t => {
  const f = fixture(t)
  const pending = Promise.withResolvers()
  f.next = pending.promise
  await f.advance(3000)
  await f.advance(15 * minute)
  f.app.emit('browser-window-focus')
  await f.advance(1000)
  f.schedule.stop()
  assert.equal(f.app.listenerCount('browser-window-focus'), 0)
  assert.equal(f.powerMonitor.listenerCount('resume'), 0)
  assert.equal(f.ipcMain.listenerCount('desktop:update-online'), 0)
  pending.resolve({ phase: 'current' })
  await f.advance(1)
  await f.advance(20 * minute)
  assert.equal(f.calls.length, 1)
})
