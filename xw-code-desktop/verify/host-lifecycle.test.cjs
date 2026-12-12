const test = require('node:test')
const assert = require('node:assert/strict')
const { createHostStarter, hostHealthPatch } = require('../src/host-lifecycle.cjs')

test('concurrent retries share the whole Host shutdown and startup attempt', async () => {
  const owner = {}
  const stopped = Promise.withResolvers()
  let stops = 0
  let launches = 0
  const start = createHostStarter({
    currentServer: () => owner,
    stop: () => { stops++; return stopped.promise },
    launch: () => ++launches,
    onError: assert.fail,
  })
  const first = start()
  assert.equal(first, start())
  assert.equal(stops, 1)
  assert.equal(launches, 0)
  stopped.resolve()
  assert.equal(await first, 1)
  assert.equal(await start(), 2)
})

test('a late shutdown from the previous server cannot launch or clear a replacement Host', async () => {
  const previous = {}
  let owner = previous
  const stopped = Promise.withResolvers()
  const ready = Promise.withResolvers()
  let launches = 0
  const start = createHostStarter({
    currentServer: () => owner,
    stop: () => owner === previous ? stopped.promise : undefined,
    launch: () => { launches++; return ready.promise },
    onError: assert.fail,
  })
  const old = start()
  owner = {}
  const current = start()
  stopped.resolve()
  assert.equal((await old).ok, false)
  assert.equal(start(), current)
  assert.equal(launches, 1)
  ready.resolve('online')
  assert.equal(await current, 'online')
  owner = null
  assert.equal((await start()).ok, false)
  assert.equal(launches, 1)
})

test('Host setup errors do not reject background startup or overwrite another server', async () => {
  let owner = {}
  const errors = []
  const failed = Promise.withResolvers()
  const start = createHostStarter({
    currentServer: () => owner,
    stop: () => {},
    launch: () => failed.promise,
    onError: error => errors.push(error.message),
  })
  const old = start()
  await Promise.resolve()
  owner = {}
  failed.reject(new Error('no port'))
  assert.equal((await old).error, 'no port')
  assert.deepEqual(errors, [])
  assert.equal((await start()).error, 'no port')
  assert.deepEqual(errors, ['no port'])
})

test('a recovered Host clears its own error and preserves unrelated service failures', () => {
  const state = { hostStatus: 'ready', hostOnline: true, hostBackends: [{}], lastError: '' }
  Object.assign(state, hostHealthPatch(state, { status: 'error', error: 'offline', online: true }))
  assert.equal(state.hostStatus, 'error')
  assert.equal(state.hostOnline, false)
  assert.equal(state.lastError, 'host: offline')
  const ready = { status: 'ready', online: true, backends: [] }
  const recovered = { ...state, ...hostHealthPatch(state, ready) }
  assert.equal(recovered.hostStatus, 'ready')
  assert.equal(recovered.hostOnline, true)
  assert.equal(recovered.lastError, '')
  assert.deepEqual(recovered.hostBackends, [])
  state.lastError = 'web exited'
  assert.equal({ ...state, ...hostHealthPatch(state, ready) }.lastError, 'web exited')
})
