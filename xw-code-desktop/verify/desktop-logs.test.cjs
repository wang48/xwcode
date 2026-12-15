const assert = require('node:assert/strict')
const { test } = require('node:test')
const { EventEmitter } = require('node:events')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createLog, diagnosticOutput } = require('../src/desktop-logs.cjs')

async function temporary(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'xw-log-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  return dir
}

test('packaged startup never accesses inherited pipes, even for diagnostics', () => {
  let accesses = 0
  const output = diagnosticOutput(true, { get stdout() { accesses++; throw new Error('EPIPE') } })
  output('ready')
  assert.equal(accesses, 0)
})

test('sync and asynchronous broken pipes permanently stop dev forwarding', () => {
  for (const asyncError of [true, false]) {
    const stdout = new EventEmitter()
    stdout.writable = true
    let writes = 0
    const error = Object.assign(new Error('broken pipe'), { code: 'EPIPE' })
    stdout.write = () => { writes++; if (!asyncError) throw error }
    const output = diagnosticOutput(false, { stdout })
    output('started')
    if (asyncError) stdout.emit('error', error)
    output('next')
    assert.equal(writes, 1)
  }
})

test('rotate during a single run, flush on exit, and bound oversized output', async t => {
  const dir = await temporary(t)
  const file = path.join(dir, 'app.log')
  const previous = path.join(dir, 'app.1.log')
  await fs.writeFile(file, '1234567')
  const log = createLog(dir, 'app', 8)
  log.write('你好')
  for (let count = 0; count < 200; count++) {
    if (await fs.readFile(file, 'utf8').catch(() => '') === '你好') break
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.equal(await fs.readFile(file, 'utf8'), '你好')
  assert.equal(await fs.readFile(previous, 'utf8'), '1234567')
  log.write(Buffer.from('1234567890'))
  await log.end()
  log.write('ignored after close')
  assert.equal(await fs.readFile(previous, 'utf8'), '你好')
  assert.equal(await fs.readFile(file, 'utf8'), '34567890')
})

test('disk errors and a blocked rotation never log recursively or append without a limit', async t => {
  const dir = await temporary(t)
  const file = path.join(dir, 'host.log')
  await fs.mkdir(path.join(dir, 'host.1.log'))
  await fs.writeFile(file, 'full')
  for (const directory of [file, dir]) {
    const log = createLog(directory, 'host', 4)
    for (let i = 0; i < 5000; i++) log.write('more')
    await log.end()
  }
  assert.equal(await fs.readFile(file, 'utf8'), 'full')
})
