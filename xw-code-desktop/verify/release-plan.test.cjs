const assert = require('node:assert/strict')
const fs = require('node:fs')
const test = require('node:test')
const path = require('node:path')
const { releasePlan } = require('../scripts/release-plan.cjs')

function plan(t, version, request, overrides = {}) {
  const root = path.resolve('release-test')
  t.mock.method(fs, 'readFileSync', file => {
    const name = path.relative(root, file).replaceAll('\\', '/')
    if (Object.hasOwn(overrides, name)) return overrides[name]
    if (name.endsWith('/package.json')) return JSON.stringify({ version, devDependencies: { electron: '43.8.13' } })
    if (name.endsWith('/package-lock.json')) return JSON.stringify({ version, packages: { '': { version } } })
    if (name === 'docs/releases/v' + version + '.md') return 'Release notes'
    if (name === 'xw-code-desktop/THIRD-PARTY-NOTICES.md') return '/releases/download/v' + version + '/FFmpeg-source-electron-43.8.13.tar.gz'
    throw new Error('Unexpected path: ' + name)
  })
  try { return releasePlan(root, request) } finally { t.mock.restoreAll() }
}

const stable = { publishRc: 'false', stableTag: 'v0.1.0' }
const candidate = { publishRc: 'true', stableTag: '' }

test('publishing requires exactly one matching channel and the exact stable tag', t => {
  assert.deepEqual(plan(t, '0.1.0', stable), { tag: 'v0.1.0', version: '0.1.0', rc: false })
  assert.equal(plan(t, '0.1.0-rc.11', candidate).rc, true)
  for (const request of [candidate, {}, { ...stable, stableTag: '' }, { ...stable, stableTag: 'v0.1.1' }, { ...stable, publishRc: 'true' }]) {
    assert.throws(() => plan(t, '0.1.0', request), /channel/)
  }
  assert.throws(() => plan(t, '0.1.0-rc.11', stable), /channel/)
  assert.throws(() => plan(t, '0.1.0-rc.11', { ...candidate, stableTag: 'v0.1.0' }), /channel/)
})

test('preflight rejects noncanonical versions, stale lockfiles, empty notes and old source URLs', t => {
  for (const version of ['v0.1.0', '0.1.0-beta', '0.1.0-rc.01', '0.1.0+dev', '00.1.0']) {
    assert.throws(() => plan(t, version), /Expected/)
  }
  assert.throws(() => plan(t, '0.1.0', stable, { 'xw-code-web/app/package.json': '{}' }), /Version mismatch/)
  assert.throws(() => plan(t, '0.1.0', stable, { 'xw-code-host/package-lock.json': '{"version":"0.1.0"}' }), /Version mismatch/)
  assert.throws(() => plan(t, '0.1.0', stable, { 'docs/releases/v0.1.0.md': '  ' }), /Empty release notes/)
  assert.throws(() => plan(t, '0.1.0', stable, { 'xw-code-desktop/THIRD-PARTY-NOTICES.md': 'outdated' }), /FFmpeg/)
})
