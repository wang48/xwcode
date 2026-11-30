const assert = require('node:assert/strict')
const test = require('node:test')
const { serverOrigin, restoreWorkspace } = require('../src/server-endpoints.cjs')

test('normalizes endpoint bookmarks and migrates the last server from previous versions', () => {
  const origin = 'https://relay.example'
  assert.deepEqual(restoreWorkspace({ destination: origin + ':443/', running: true }),
    { destination: origin, endpoints: [origin], running: true })
  const endpoints = [origin, origin + '/', 'http://127.0.0.1:8080', 'https://internal.example/?token=q']
  assert.deepEqual(restoreWorkspace({ destination: 'local', endpoints }).endpoints, [origin, endpoints[2]])
  assert.deepEqual(restoreWorkspace({ destination: origin, endpoints: [] }).endpoints, [])
})

test('refuses credentials, queries and non-HTTP addresses in endpoint preferences', () => {
  for (const value of ['https://user:secret@relay.example', 'http://relay.example/path',
    'https://relay.example/#account=private', 'https://relay.example/?key=sensitive', '', 'file:///local', {}]) {
    assert.equal(serverOrigin(value), null)
    assert.deepEqual(restoreWorkspace({ destination: value }), { destination: 'home', endpoints: [], running: false })
  }
  assert.equal(serverOrigin('http://[::1]:8080'), 'http://[::1]:8080')
})
