const assert = require('node:assert/strict')
const { test } = require('node:test')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { serviceConfig } = require('../src/service-config.cjs')

const next = [{ enabled: true, address: '0.0.0.0', port: 8081 }, { account: 'test@example.invalid', password: 'replacement' }]
const previous = [{ enabled: false, port: 8080 }, { account: 'test@example.invalid', password: 'original' }]

function profile(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'xw-service-config-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  return directory
}

function pair(directory) {
  return ['network.json', 'credentials.json'].map(name => {
    const file = path.join(directory, name)
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null
  })
}

for (const initial of [null, previous]) {
  test('startup recovers a complete pair at every write boundary during ' + (initial ? 'replacement' : 'first setup'), t => {
    const directory = profile(t)
    if (initial) serviceConfig(directory).save(...initial)
    const snapshots = []
    const io = Object.create(fs)
    for (const name of ['writeFileSync', 'renameSync', 'unlinkSync']) {
      io[name] = (...args) => {
        fs[name](...args)
        const copy = profile(t)
        fs.cpSync(directory, copy, { recursive: true })
        snapshots.push(copy)
      }
    }
    serviceConfig(directory, io).save(...next)
    assert.equal(snapshots.length, 7)
    for (const copy of snapshots) {
      const store = serviceConfig(copy)
      store.recover()
      store.recover()
      assert.deepEqual(pair(copy), copy === snapshots.at(-1) ? next : initial ?? [null, null])
      assert.ok(fs.readdirSync(copy).every(name => ['network.json', 'credentials.json'].includes(name)))
    }
  })
}

test('failed persistence rolls back and an interrupted rollback can be resumed', t => {
  const directory = profile(t)
  serviceConfig(directory).save(...previous)
  const io = Object.create(fs)
  io.renameSync = (from, to) => {
    if (to.endsWith('network.json')) throw Error('disk unavailable')
    fs.renameSync(from, to)
  }
  assert.throws(() => serviceConfig(directory, io).save(...next), /disk unavailable/)
  assert.ok(fs.existsSync(path.join(directory, 'service-config.rollback')))
  serviceConfig(directory).recover()
  assert.deepEqual(pair(directory), previous)
  serviceConfig(directory).save(...next)
  assert.deepEqual(pair(directory), next)
})
