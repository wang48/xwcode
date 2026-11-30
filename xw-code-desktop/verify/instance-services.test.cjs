const assert = require('node:assert/strict')
const fs = require('node:fs')
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')
const { checkWebPort, networkConfigReader } = require('../src/web-port.cjs')
const { trackHostFiles } = require('../src/host-update.cjs')

function directory(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xw-instance-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('first setup keeps the daily default even when startup cannot bind 8080', async t => {
  const file = path.join(directory(t), 'network.json')
  const listener = net.createServer()
  try {
    await new Promise((resolve, reject) => listener.once('error', reject).listen(8080, '127.0.0.1', resolve))
    t.after(() => new Promise(resolve => listener.close(resolve)))
  } catch (error) {
    // CI or a developer machine may already have a listener or reservation here.
    if (error.code !== 'EADDRINUSE' && error.code !== 'EACCES') throw error
  }
  const read = networkConfigReader(file, 'daily')
  assert.equal(read().port, 8080)
  await assert.rejects(checkWebPort(8080, '127.0.0.1'), /端口 8080.*Web 与 Server.*重试/)
  assert.equal(read().port, 8080)
  assert.equal(networkConfigReader(file, 'preview')().port, 24872)
  assert.equal(fs.existsSync(file), false)
})

test('saved Web addresses and ports take precedence over daily and preview defaults', t => {
  const file = path.join(directory(t), 'network.json')
  const stored = { enabled: true, address: '192.168.1.10', port: 18081, sharedCodex: true }
  fs.writeFileSync(file, JSON.stringify(stored))
  for (const kind of ['daily', 'preview']) assert.deepEqual(networkConfigReader(file, kind)(), stored)
})

test('two running instances independently recognize changed Host code and clear the notice on relaunch', t => {
  const file = path.join(directory(t), 'standalone.cjs')
  fs.writeFileSync(file, 'original')
  const older = trackHostFiles([file])
  fs.writeFileSync(file, 'original')
  assert.equal(older(), false)
  fs.writeFileSync(file, 'updated bundle')
  const newer = trackHostFiles([file])
  assert.equal(older(), true)
  assert.equal(newer(), false)
  fs.writeFileSync(file, 'original')
  assert.equal(older(), false)
  assert.equal(newer(), true)
})
