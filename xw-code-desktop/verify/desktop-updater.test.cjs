const test = require('node:test')
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { createDesktopUpdater } = require('../src/desktop-updater.cjs')
const { createUpdatePrompts } = require('../src/update-prompts.cjs')
const { assetName } = require('../src/update-download.cjs')
const { checkForUpdates, RELEASES_PAGE } = require('../src/release-updates.cjs')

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

async function acceptDownload(updater) {
  const result = await updater.check()
  assert.equal(result.phase, 'available')
  return updater.download(result.latestVersion)
}

function promptFixture(updater) {
  const f = { response: 0, visible: true, focused: true, questions: [], installed: 0, details: 0 }
  const win = { isDestroyed: () => false, isVisible: () => f.visible, isFocused: () => f.focused }
  const prompts = createUpdatePrompts({
    updater, getWindow: () => win, isQuitting: () => f.quitting,
    editState: () => ({ drafts: f.drafts, shared: f.shared }),
    showMessageBox: async (parent, options) => {
      assert.equal(parent, win)
      assert.equal(options.defaultId, 0)
      assert.equal(options.cancelId, 0)
      f.questions.push(options)
      return { response: await f.response }
    },
    onInstalled: () => f.installed++,
    showDetails: () => f.details++,
  })
  return Object.assign(f, prompts)
}

test('click starts one download immediately, only a ready package prompts, deferring leaves restart available', async t => {
  let p, reminder
  const f = await fixture(t, { onChange: state => {
    if (state.phase === 'ready') reminder = p.remind()
  } })
  const updater = f.create()
  p = promptFixture(updater)
  await p.remind()
  await updater.check({ background: true })
  await p.remind()
  assert.equal(p.questions.length, 0)
  assert.equal(f.requests.length, 0)
  const transfer = p.request('available', version)
  assert.equal(updater.snapshot().phase, 'downloading')
  await p.request('available', version)
  await p.remind()
  assert.equal(p.questions.length, 0)
  await transfer
  await reminder
  assert.equal(p.questions.length, 1)
  assert.equal(p.questions[0].buttons[1], '重启并更新')
  assert.equal(f.requests.length, 2)
  assert.equal(f.applied.length, 0)
  await p.remind()
  assert.equal(p.questions.length, 1)
  p.response = 1
  await p.request('ready', version)
  assert.equal(p.questions.length, 2)
  assert.equal(f.applied.length, 1)
})

test('automatic downloads only prompt once the window is visible and focused', async t => {
  const f = await fixture(t, { autoDownload: () => true })
  const updater = f.create()
  const p = promptFixture(updater)
  p.visible = false
  await updater.check({ background: true })
  await p.remind()
  p.visible = true
  p.focused = false
  await p.remind()
  assert.equal(p.questions.length, 0)
  p.focused = true
  await Promise.all([p.remind(), p.remind(), p.request('ready', version)])
  await updater.check({ background: true })
  await p.remind()
  assert.equal(p.questions.length, 1)
  assert.equal(p.questions[0].buttons[1], '重启并更新')
  assert.equal(updater.snapshot().phase, 'ready')
  assert.equal(f.applied.length, 0)
})

test('a downloaded update survives a cancelled cold launch and needs explicit confirmation even offline', async t => {
  const f = await fixture(t, { autoDownload: () => true })
  assert.equal((await f.create().check()).phase, 'ready')
  f.config.checkRelease = assert.fail
  for (const response of [0, 1]) {
    const updater = f.create()
    const p = promptFixture(updater)
    p.drafts = p.shared = true
    p.response = response
    await updater.initialize()
    assert.equal(f.applied.length, 0)
    await p.remind()
    await p.remind()
    assert.equal(p.questions.length, 1)
    assert.equal(p.questions[0].buttons[1], '重启并更新')
    assert.match(p.questions[0].detail, /草稿[\s\S]*共享 DSH/)
    assert.equal(f.applied.length, response)
    assert.equal(p.installed, response)
  }
})

test('a later release, shutdown or an invalid action cannot reuse an old confirmation', async t => {
  let latestVersion = version
  const f = await fixture(t, {
    checkRelease: async () => ({ latestVersion, updateAvailable: true, releaseUrl: RELEASES_PAGE + '/tag/v' + latestVersion }),
  })
  const updater = f.create()
  await updater.check()
  const p = promptFixture(updater)
  await p.request('ready', version)
  await p.request('available', '1.0.0')
  assert.equal(p.questions.length, 0)
  latestVersion = '0.1.0-rc.11'
  assert.equal((await updater.check({ background: true })).latestVersion, latestVersion)
  await p.request('available', version)
  p.quitting = true
  await p.request('available', latestVersion)
  assert.equal(f.requests.length, 0)
  p.quitting = false
  latestVersion = version
  await updater.check()
  await p.request('available', version)
  const answer = Promise.withResolvers()
  p.response = answer.promise
  const dialog = p.request('ready', version)
  p.quitting = true
  answer.resolve(1)
  await dialog
  assert.equal(p.questions.length, 1)
  assert.equal(f.applied.length, 0)
})

test('a later poll only updates the icon after a current result or a manual check', async t => {
  for (const manual of [true, false]) {
    let updateAvailable = false
    const f = await fixture(t, {
      checkRelease: async () => ({ latestVersion: version, updateAvailable, releaseUrl: RELEASES_PAGE + '/tag/v' + version }),
    })
    const updater = f.create()
    const p = promptFixture(updater)
    await updater.check({ background: !manual })
    await p.remind()
    updateAvailable = true
    assert.equal((await updater.check({ background: true })).phase, 'available')
    await p.remind()
    assert.equal(p.questions.length, 0)
    await p.request('available', version)
    await p.remind()
    assert.equal(p.questions.length, 1)
  }
})

test('selects the release artifact that matches the running installation', () => {
  assert.equal(assetName('1.0.2', { kind: 'nsis' }), 'XW-Code-Setup-1.0.2-x64.exe')
  assert.equal(assetName('1.0.2', { kind: 'portable' }), 'XW-Code-1.0.2-win-x64-portable.exe')
  for (const arch of ['arm64', 'x64']) {
    assert.equal(assetName('1.0.2', { kind: 'mac', arch }), 'XW-Code-1.0.2-mac-' + arch + '.zip')
  }
  assert.equal(assetName('1.0.2', { kind: 'mac', arch: 'ia32' }), null)
})

test('RC 11 stages the first stable installer for each target, then ignores the next RC', async t => {
  const stable = '0.1.0'
  const tag = 'v' + stable
  const release = RELEASES_PAGE + '/tag/' + tag
  const base = RELEASES_PAGE + '/download/' + tag + '/'
  const targets = [
    [{ kind: 'nsis' }, 'XW-Code-Setup-0.1.0-x64.exe'],
    [{ kind: 'portable' }, 'XW-Code-0.1.0-win-x64-portable.exe'],
    [{ kind: 'mac', arch: 'arm64' }, 'XW-Code-0.1.0-mac-arm64.zip'],
    [{ kind: 'mac', arch: 'x64' }, 'XW-Code-0.1.0-mac-x64.zip'],
  ]
  const manifest = targets.map(([, name]) => sha256 + '  ' + name).join('\n')
  for (const [target, name] of targets) {
    const downloads = []
    const f = await fixture(t, {
      currentVersion: '0.1.0-rc.11', getTarget: () => target,
      checkRelease: current => checkForUpdates(current, url => {
        if (url === RELEASES_PAGE + '.atom') {
          return new Response('<feed xmlns="http://www.w3.org/2005/Atom"><entry>' +
            '<link rel="alternate" href="' + release + '"/></entry></feed>')
        }
        if (url === RELEASES_PAGE + '/latest') return Response.redirect(RELEASES_PAGE + '/tag/v0.2.0-rc.1')
        return Response.json(['v0.2.0-rc.1', tag].map(tag_name => ({
          tag_name, html_url: RELEASES_PAGE + '/tag/' + tag_name, draft: false, prerelease: tag_name !== tag,
        })))
      }),
      request(url) {
        downloads.push(url)
        return new Response(url.endsWith('.txt') ? manifest : binary)
      },
    })
    const updater = f.create()
    assert.equal((await updater.check({ background: true })).phase, 'available')
    assert.deepEqual(downloads, [])
    assert.equal((await updater.download(stable)).phase, 'ready')
    assert.equal(updater.releasePage(), release)
    assert.equal((await updater.install()).phase, 'installing')
    assert.deepEqual(f.applied, [{ target, file: path.join(f.cacheDir, name), version: stable, sha256 }])
    f.config.currentVersion = stable
    const next = await f.create().check()
    assert.equal(next.phase, 'current')
    assert.equal(next.latestVersion, stable)
    assert.deepEqual(downloads, [base + 'SHA256SUMS.txt', base + name])
    assert.deepEqual(await fs.readdir(f.cacheDir), [])
  }
})

test('a failed or incomplete check cannot direct the settings link to a stale candidate', async t => {
  for (const phase of ['error', 'current']) {
    const f = await fixture(t, { getTarget: () => null })
    const original = f.config.checkRelease
    let first = true
    f.config.checkRelease = async () => {
      if (first) return original()
      if (phase === 'error') throw Error('offline')
      return { latestVersion: null, updateAvailable: false, recentOnly: true }
    }
    const updater = f.create()
    assert.equal((await updater.check()).phase, 'manual')
    assert.equal(updater.releasePage(), RELEASES_PAGE + '/tag/v' + version)
    first = false
    const next = await updater.check()
    assert.equal(next.phase, phase)
    assert.equal(updater.releasePage(), RELEASES_PAGE)
    assert.equal(next.latestVersion, null)
  }
})

test('discovery stages nothing, stale clicks are ignored, download and offline restart each run once', async t => {
  const f = await fixture(t)
  const updater = f.create()
  const [first, second] = await Promise.all([updater.check(), updater.check()])
  assert.equal(first.phase, 'available')
  assert.deepEqual(first, second)
  assert.equal((await updater.download('0.1.0-rc.11')).phase, 'available')
  await assert.rejects(updater.install(), /尚无/)
  assert.deepEqual(await fs.readdir(f.cacheDir), [])
  assert.deepEqual(f.requests, [])
  const [a, b, c] = await Promise.all([updater.download(version), updater.download(version), updater.check({ background: true })])
  assert.equal(a.phase, 'ready')
  assert.deepEqual(a, b)
  assert.deepEqual(a, c)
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

test('background checks keep the offer through outages and let the next release replace it without a download', async t => {
  const f = await fixture(t)
  const check = f.config.checkRelease
  let attempt = 0
  const next = '0.1.0-rc.11'
  f.config.checkRelease = async (_, options) => {
    assert.equal(options.background, true)
    switch (++attempt) {
      case 1: return check()
      case 2: throw Error('offline')
      case 3: return { updateAvailable: false, recentOnly: true }
      case 4: return { updateAvailable: true, latestVersion: next, releaseUrl: RELEASES_PAGE + '/tag/v' + next }
      default: return { updateAvailable: false, latestVersion: f.config.currentVersion }
    }
  }
  const updater = f.create()
  const poll = () => updater.check({ background: true })
  const offered = await poll()
  assert.equal(offered.phase, 'available')
  f.states.length = 0
  assert.equal((await poll()).refreshFailed, true)
  assert.deepEqual(updater.snapshot(), offered)
  assert.deepEqual(await poll(), offered)
  assert.equal((await poll()).latestVersion, next)
  assert.deepEqual(f.states.map(s => s.phase), ['available'])
  assert.equal((await updater.download(version)).latestVersion, next)
  assert.equal((await poll()).phase, 'current')
  assert.equal((await updater.download(next)).phase, 'current')
  assert.equal(f.requests.length, 0)
})

test('a failed download remains retryable while background polls look for a replacement', async t => {
  let transfers = 0
  let automatic = true
  const f = await fixture(t, {
    autoDownload: () => automatic,
    request: async () => { ++transfers; throw Error('offline') },
  })
  const check = f.config.checkRelease
  const next = '0.1.0-rc.11'
  const offers = []
  f.config.checkRelease = async (_, { offeredVersion }) => {
    offers.push(offeredVersion)
    if (offers.length < 3) return check()
    return { latestVersion: next, updateAvailable: true, releaseUrl: RELEASES_PAGE + '/tag/v' + next }
  }
  const updater = f.create()
  const poll = () => updater.check({ background: true })
  const failed = await poll()
  assert.ok(failed.retryDownload)
  assert.deepEqual(await poll(), failed)
  automatic = false
  assert.equal((await poll()).latestVersion, next)
  assert.equal(updater.snapshot().phase, 'available')
  assert.deepEqual(offers, [undefined, version, version])
  assert.equal(transfers, 1)
})

test('clicking the sidebar during refresh wins over a newer result or a late network failure', async t => {
  for (const fail of [true, false]) {
    const f = await fixture(t)
    const check = f.config.checkRelease
    const refresh = Promise.withResolvers()
    const started = Promise.withResolvers()
    let first = true
    f.config.checkRelease = async () => {
      if (first) { first = false; return check() }
      started.resolve()
      return refresh.promise
    }
    const updater = f.create()
    await updater.check()
    const poll = updater.check({ background: true })
    await started.promise
    assert.equal(updater.snapshot().phase, 'available')
    assert.equal((await updater.download(version)).phase, 'ready')
    if (fail) refresh.reject(Error('offline'))
    else refresh.resolve({ updateAvailable: true, latestVersion: '0.1.0-rc.11', releaseUrl: RELEASES_PAGE + '/tag/v0.1.0-rc.11' })
    assert.equal((await poll).phase, 'ready')
    assert.equal(updater.snapshot().latestVersion, version)
    assert.equal(f.requests.length, 2)
  }
})

test('an explicit refresh during a feed-only poll still gets a complete check', async t => {
  const f = await fixture(t)
  const check = f.config.checkRelease
  const checks = []
  f.config.checkRelease = async (_, { background }) => {
    checks.push(background)
    return background ? { updateAvailable: false, recentOnly: true } : check()
  }
  const updater = f.create()
  const poll = updater.check({ background: true })
  const manual = updater.check()
  assert.equal((await poll).phase, 'current')
  assert.equal((await manual).phase, 'available')
  assert.deepEqual(checks, [true, false])
  assert.equal(f.requests.length, 0)
})

test('only opt-in automatic downloads stage a package without a click', async t => {
  let automatic = false
  const f = await fixture(t, { autoDownload: () => automatic })
  const updater = f.create()
  assert.equal((await updater.check({ background: true })).phase, 'available')
  assert.equal(f.requests.length, 0)
  automatic = true
  assert.equal((await updater.check({ background: true })).phase, 'ready')
  assert.equal(f.requests.length, 2)
  assert.equal(f.applied.length, 0)
})

test('rechecking picks up a repaired installation and hides manual steps', async t => {
  let writable = false
  const f = await fixture(t, { getTarget: () => writable ? { kind: 'nsis' } : { kind: 'manual', message: '不可写' } })
  const updater = f.create()
  const manual = await updater.check()
  assert.equal(manual.phase, 'manual')
  assert.equal(manual.message, '不可写')
  assert.equal((await updater.download(version)).phase, 'manual')
  writable = true
  assert.equal((await updater.check()).phase, 'available')
  assert.equal(f.requests.length, 0)
})

test('corrupt transfers leave no installable package and manual retry succeeds', async t => {
  const f = await fixture(t)
  const request = f.config.request
  let corrupt = true
  f.config.request = async url => corrupt && url.endsWith('.exe') ? new Response('incorrect bytes') : request(url)
  const updater = f.create()
  assert.equal((await acceptDownload(updater)).phase, 'error')
  assert.equal(updater.snapshot().retryDownload, true)
  assert.deepEqual(await fs.readdir(f.cacheDir), [])
  corrupt = false
  assert.equal((await updater.download(version)).phase, 'ready')
  assert.equal(updater.snapshot().retryDownload, false)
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
  const downloading = acceptDownload(first)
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
  const result = await acceptDownload(resumed)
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
  assert.equal((await acceptDownload(updater)).phase, 'ready')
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
    assert.equal((await acceptDownload(f.create())).phase, 'ready')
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
  assert.equal((await acceptDownload(f.create())).phase, 'error')
  assert.deepEqual(await fs.readdir(f.cacheDir), [])
})

test('failed helper leaves the current session usable and can retry offline', async t => {
  let attempts = 0
  const f = await fixture(t, { applyUpdate: async () => { if (++attempts === 1) throw Error('helper failed') } })
  const updater = f.create()
  await acceptDownload(updater)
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

test('a deferred download can be rechecked without installing an obsolete RC or losing it offline', async t => {
  const f = await fixture(t)
  const old = f.create()
  await acceptDownload(old)
  const next = '0.1.0-rc.11'
  const name = assetName(next, { kind: 'nsis' })
  let online = false
  let lookups = 0
  f.config.checkRelease = async () => {
    lookups++
    if (!online) throw Error('offline')
    return { updateAvailable: true, latestVersion: next, releaseUrl: RELEASES_PAGE + '/tag/v' + next }
  }
  f.config.request = async url => new Response(url.endsWith('.txt') ? sha256 + '  ' + name : binary)
  const updater = f.create()
  assert.equal((await updater.initialize()).phase, 'ready')
  await updater.check({ background: true })
  assert.equal(lookups, 0)
  const offline = await updater.check()
  assert.equal(lookups, 1)
  assert.equal(offline.phase, 'ready')
  assert.equal(offline.latestVersion, version)
  assert.match(offline.message, /检查/)
  online = true
  const newer = await updater.check()
  assert.equal(newer.phase, 'available')
  assert.equal(newer.latestVersion, next)
  assert.deepEqual(await fs.readFile(path.join(f.cacheDir, f.name)), binary)
  await promptFixture(updater).request('ready', version)
  assert.equal(f.applied.length, 0)
  assert.equal((await updater.download(next)).phase, 'ready')
  assert.deepEqual((await fs.readdir(f.cacheDir)).sort(), [name, 'pending.json'].sort())
})

test('a newer release supersedes a failed install and removes its old package', async t => {
  const f = await fixture(t, { applyUpdate: async () => { throw Error('failed') } })
  const original = f.create()
  await acceptDownload(original)
  await original.install()
  const fixed = '0.1.0-rc.11+build.1'
  const name = assetName(fixed, { kind: 'nsis' })
  f.config.checkRelease = async () => ({ latestVersion: fixed, updateAvailable: true, releaseUrl: RELEASES_PAGE + '/tag/v' + encodeURIComponent(fixed) })
  f.config.request = async url => new Response(url.endsWith('.txt') ? sha256 + '  ' + name : binary)
  const restarted = f.create()
  assert.equal((await restarted.check({ background: true })).phase, 'available')
  const state = await restarted.download(fixed)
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
  assert.equal((await acceptDownload(updater)).phase, 'ready')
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
    assert.equal((await acceptDownload(f.create())).phase, 'error')
    assert.deepEqual(await fs.readdir(f.cacheDir), [])
  }
})
