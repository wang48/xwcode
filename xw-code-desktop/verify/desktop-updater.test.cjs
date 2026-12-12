const test = require('node:test')
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { createDesktopUpdater } = require('../src/desktop-updater.cjs')
const { assetName } = require('../src/update-download.cjs')
const { RELEASES_PAGE } = require('../src/release-updates.cjs')

const version = '0.1.0-rc.10'
const binary = Buffer.from('verified fixture package')
const sha256 = createHash('sha256').update(binary).digest('hex')
async function fixture(t, overrides = {}) {
  const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), 'xw-updater-'))
  t.after(() => fs.rm(cacheDir, { force: true, recursive: true }))
  const states = []
  const requests = []
  const applied = []
  const name = assetName(version, { kind: 'nsis' })
  const base = RELEASES_PAGE + '/download/v' + version + '/'
  const config = {
    cacheDir, currentVersion: '0.1.0-rc.9', getTarget: async () => ({ kind: 'nsis' }),
    checkRelease: async () => ({ latestVersion: version, updateAvailable: true, releaseUrl: RELEASES_PAGE + '/tag/v' + version }),
    async request(url) {
      requests.push(url)
      if (url === base + 'SHA256SUMS.txt') return new Response(sha256 + '  ' + name + '\n')
      assert.equal(url, base + name)
      return new Response(binary, { headers: { 'content-length': String(binary.length) } })
    },
    applyUpdate: async options => applied.push(options),
    onChange: state => states.push(state),
    ...overrides,
  }
  return { config, create: () => createDesktopUpdater(config), requests, states, applied, cacheDir, name }
}

test('selects the release artifact that matches the running installation', () => {
  assert.equal(assetName('1.0.2', { kind: 'nsis' }), 'XW-Code-Setup-1.0.2-x64.exe')
  assert.equal(assetName('1.0.2', { kind: 'portable' }), 'XW-Code-1.0.2-win-x64-portable.exe')
  for (const arch of ['arm64', 'x64']) {
    assert.equal(assetName('1.0.2', { kind: 'mac', arch }), 'XW-Code-1.0.2-mac-' + arch + '.zip')
  }
  assert.equal(assetName('1.0.2', { kind: 'mac', arch: 'ia32' }), null)
})

test('downloads once, restores offline and installs once, clears cache on upgraded launch', async t => {
  const f = await fixture(t)
  const updater = f.create()
  const [first, second] = await Promise.all([updater.check(), updater.check()])
  assert.equal(first.phase, 'ready')
  assert.deepEqual(first, second)
  assert.equal(f.requests.length, 2)
  assert.ok(f.states.some(s => s.phase === 'downloading' && s.downloadedBytes === binary.length))
  assert.equal(f.applied.length, 0)
  const reopened = f.create()
  assert.equal((await reopened.initialize()).phase, 'ready')
  await Promise.all([reopened.install(), reopened.install()])
  assert.equal(f.applied.length, 1)
  assert.equal(f.applied[0].sha256, sha256)
  assert.deepEqual(await fs.readFile(f.applied[0].file), binary)
  assert.equal((await f.create().initialize()).phase, 'error', 'old binary must not retry an attempted install on startup')
  assert.equal(f.requests.length, 2)
  f.config.currentVersion = version
  assert.equal((await f.create().initialize()).phase, 'idle')
  assert.deepEqual(await fs.readdir(f.cacheDir), [])
})

test('corrupt transfers leave no installable package and manual retry succeeds', async t => {
  const f = await fixture(t)
  const request = f.config.request
  let corrupt = true
  f.config.request = async url => corrupt && url.endsWith('.exe') ? new Response('incorrect bytes') : request(url)
  const updater = f.create()
  assert.equal((await updater.check()).phase, 'error')
  assert.deepEqual(await fs.readdir(f.cacheDir), [])
  corrupt = false
  assert.equal((await updater.check()).phase, 'ready')
  await fs.writeFile(path.join(f.cacheDir, f.name), Buffer.alloc(binary.length))
  assert.equal((await updater.install()).phase, 'error')
  assert.equal(f.applied.length, 0)
  assert.deepEqual(await fs.readdir(f.cacheDir), [])
})

test('an interrupted update resumes on restart and verifies the combined file', { timeout: 8000 }, async t => {
  const f = await fixture(t)
  const original = f.config.request
  const split = 12
  const started = Promise.withResolvers()
  f.config.request = async url => {
    if (url.endsWith('.txt')) return original(url)
    return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(binary.subarray(0, split))
        started.resolve()
      },
    }), { headers: { 'content-length': String(binary.length) } })
  }
  const first = f.create()
  const downloading = first.check()
  await started.promise
  // Simulate quitting only after the first block has reached the disk.
  const deadline = Date.now() + 3000
  try {
    for (;;) {
      const part = (await fs.readdir(f.cacheDir)).find(name => name.endsWith('.part'))
      if (part && (await fs.stat(path.join(f.cacheDir, part))).size === split) break
      assert.ok(Date.now() < deadline, 'first block timed out')
      await new Promise(resolve => setTimeout(resolve, 10))
    }
  } finally {
    first.stop()
    await downloading
  }
  let range
  f.config.request = async (url, options) => {
    if (url.endsWith('.txt')) return original(url)
    range = new Headers(options.headers).get('range')
    return new Response(binary.subarray(split), { status: 206, headers: {
      'content-range': 'bytes ' + split + '-' + (binary.length - 1) + '/' + binary.length,
      'content-length': String(binary.length - split),
    } })
  }
  f.states.length = 0
  const resumed = f.create()
  assert.equal((await resumed.initialize()).phase, 'idle')
  const result = await resumed.check()
  assert.equal(range, 'bytes=' + split + '-')
  assert.equal(result.phase, 'ready')
  assert.equal(result.totalBytes, binary.length)
  assert.ok(f.states.some(s => s.downloadedBytes === split && s.totalBytes === binary.length))
  assert.deepEqual(await fs.readFile(path.join(f.cacheDir, f.name)), binary)
  assert.deepEqual((await fs.readdir(f.cacheDir)).sort(), [f.name, 'pending.json'].sort())
})

test('a complete partial file is rehashed against a fresh manifest without downloading again', async t => {
  const f = await fixture(t)
  await fs.writeFile(path.join(f.cacheDir, 'download-' + sha256 + '.part'), binary)
  await fs.writeFile(path.join(f.cacheDir, 'download.part'), 'legacy')
  const updater = f.create()
  assert.equal((await updater.check()).phase, 'ready')
  assert.equal(f.requests.length, 1)
  assert.ok(f.requests[0].endsWith('SHA256SUMS.txt'))
  assert.deepEqual(await fs.readFile(path.join(f.cacheDir, f.name)), binary)
  assert.deepEqual((await fs.readdir(f.cacheDir)).sort(), [f.name, 'pending.json'].sort())
})

test('only resumes the matching checksum and handles servers that ignore or reject ranges', async t => {
  for (const status of [200, 206, 416]) {
    const f = await fixture(t)
    const original = f.config.request
    await fs.writeFile(path.join(f.cacheDir, 'download-' + sha256 + '.part'), binary.subarray(0, 3))
    await fs.writeFile(path.join(f.cacheDir, 'download-' + 'f'.repeat(64) + '.part'), 'previous version')
    const ranges = []
    f.config.request = async (url, options) => {
      if (url.endsWith('.txt')) return original(url)
      const range = new Headers(options.headers).get('range')
      ranges.push(range)
      if (range && status !== 200) {
        return new Response('wrong offset', { status, headers: { 'content-range': 'bytes 0-11/12' } })
      }
      return original(url)
    }
    assert.equal((await f.create().check()).phase, 'ready')
    assert.deepEqual(ranges, status === 200 ? ['bytes=3-'] : ['bytes=3-', null])
    assert.deepEqual(await fs.readFile(path.join(f.cacheDir, f.name)), binary)
    assert.deepEqual((await fs.readdir(f.cacheDir)).sort(), [f.name, 'pending.json'].sort())
  }
})

test('a damaged prefix cannot be installed even when the remaining bytes are valid', async t => {
  const f = await fixture(t)
  const original = f.config.request
  await fs.writeFile(path.join(f.cacheDir, 'download-' + sha256 + '.part'), 'bad')
  f.config.request = async url => url.endsWith('.txt') ? original(url) :
    new Response(binary.subarray(3), { status: 206, headers: {
      'content-range': 'bytes 3-' + (binary.length - 1) + '/' + binary.length,
    } })
  assert.equal((await f.create().check()).phase, 'error')
  assert.deepEqual(await fs.readdir(f.cacheDir), [])
})

test('failed helper leaves the current session usable and can retry offline', async t => {
  let attempts = 0
  const f = await fixture(t, { applyUpdate: async () => { if (++attempts === 1) throw Error('helper failed') } })
  const updater = f.create()
  await updater.check()
  assert.equal((await updater.install()).message, 'helper failed')
  const reopened = f.create()
  await reopened.initialize()
  assert.equal((await reopened.check({ background: true })).phase, 'error')
  f.config.checkRelease = async () => { throw Error('offline') }
  const offline = f.create()
  await offline.initialize()
  assert.equal((await offline.check()).phase, 'ready')
  assert.equal((await offline.install()).phase, 'installing')
  assert.equal(f.requests.length, 2)
})

test('a newer release supersedes a failed install and removes its old package', async t => {
  const f = await fixture(t, { applyUpdate: async () => { throw Error('failed') } })
  const original = f.create()
  await original.check()
  await original.install()
  const fixed = '0.1.0-rc.11+build.1'
  const name = assetName(fixed, { kind: 'nsis' })
  f.config.checkRelease = async () => ({ latestVersion: fixed, updateAvailable: true, releaseUrl: RELEASES_PAGE + '/tag/v' + encodeURIComponent(fixed) })
  f.config.request = async url => new Response(url.endsWith('.txt') ? sha256 + '  ' + name : binary)
  const restarted = f.create()
  const state = await restarted.check({ background: true })
  assert.equal(state.phase, 'ready')
  assert.equal(state.latestVersion, fixed)
  assert.deepEqual((await fs.readdir(f.cacheDir)).sort(), [name, 'pending.json'].sort())
})

test('development fallback, stable channel and untrusted release URLs never download artifacts', async t => {
  const f = await fixture(t, { getTarget: () => null })
  assert.equal((await f.create().check()).phase, 'manual')
  f.config.currentVersion = '0.0.9'
  assert.equal((await f.create().check()).phase, 'error')
  f.config.currentVersion = '0.1.0-rc.9'
  f.config.checkRelease = async () => ({ latestVersion: version, updateAvailable: true, releaseUrl: 'https://example.com/tag/' + version })
  const updater = f.create()
  assert.equal((await updater.check()).phase, 'error')
  assert.equal(updater.releasePage(), RELEASES_PAGE)
  assert.equal(f.requests.length, 0)
})

test('a transient installation probe failure can be retried without restarting', async t => {
  let probes = 0
  const f = await fixture(t, { getTarget() {
    if (++probes === 1) throw Error('probe failed')
    return { kind: 'nsis' }
  } })
  const updater = f.create()
  assert.equal((await updater.check()).phase, 'error')
  assert.equal(f.requests.length, 0)
  assert.equal((await updater.check()).phase, 'ready')
  assert.equal(probes, 2)
})

test('fails closed on duplicated, oversized or missing checksums and truncated files', async t => {
  const f = await fixture(t)
  const request = f.config.request
  const line = sha256 + '  ' + f.name + '\n'
  for (const manifest of [line.repeat(2), 'x'.repeat(65537), '', null]) {
    f.config.request = async url => {
      if (manifest !== null && url.endsWith('.txt')) return new Response(manifest)
      if (url.endsWith('.exe')) return new Response(binary, { headers: { 'content-length': '1024' } })
      return request(url)
    }
    assert.equal((await f.create().check()).phase, 'error')
    assert.deepEqual(await fs.readdir(f.cacheDir), [])
  }
})
