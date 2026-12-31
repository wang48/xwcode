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

test('first setup keeps the daily default even when startup cannot bind 6651', async t => {
  const file = path.join(directory(t), 'network.json')
  const listener = net.createServer()
  try {
    await new Promise((resolve, reject) => listener.once('error', reject).listen(6651, '127.0.0.1', resolve))
    t.after(() => new Promise(resolve => listener.close(resolve)))
  } catch (error) {
    // CI or a developer machine may already have a listener or reservation here.
    if (error.code !== 'EADDRINUSE' && error.code !== 'EACCES') throw error
  }
  const read = networkConfigReader(file, 'daily')
  assert.equal(read().port, 6651)
  await assert.rejects(checkWebPort(6651, '127.0.0.1'), /端口 6651.*自建登录地址.*重试/)
  assert.equal(read().port, 6651)
  assert.equal(networkConfigReader(file, 'preview')().port, 24872)
  assert.equal(fs.existsSync(file), false)
})

test('saved Web addresses and ports, including legacy 8080, take precedence over daily and preview defaults', t => {
  const file = path.join(directory(t), 'network.json')
  for (const port of [8080, 18081]) {
    const stored = { enabled: true, address: '192.168.1.10', port, sharedCodex: true }
    fs.writeFileSync(file, JSON.stringify(stored))
    for (const kind of ['daily', 'preview']) assert.deepEqual(networkConfigReader(file, kind)(), stored)
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), stored)
  }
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
