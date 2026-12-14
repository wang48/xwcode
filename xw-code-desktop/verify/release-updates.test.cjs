const assert = require('node:assert/strict')
const test = require('node:test')
const { EventEmitter } = require('node:events')
const { checkForUpdates, requestRelease, RELEASES_PAGE } = require('../src/release-updates.cjs')

const atomUrl = RELEASES_PAGE + '.atom'
const latestUrl = RELEASES_PAGE + '/latest'
const catalogUrl = page => 'https://api.github.com/repos/wang48/xwcode/releases?per_page=100&page=' + page

function release(tag, extra = {}) {
  return { tag_name: tag, html_url: RELEASES_PAGE + '/tag/' + tag, draft: false, prerelease: false, ...extra }
}

function atomFeed(...tags) {
  const entries = tags.map(tag => `<entry><link rel="alternate" href="${RELEASES_PAGE}/tag/${tag}"/>` +
    `<content><link rel="alternate" href="${RELEASES_PAGE}/tag/v9.0.0"/></content></entry>`)
  return new Response('<feed xmlns="http://www.w3.org/2005/Atom">' + entries.join('') + '</feed>')
}

// Record requests outside the transport so retries cannot swallow assertions about request order.
function replies(...responses) {
  const calls = []
  return {
    calls,
    urls: () => calls.map(call => call.url),
    request(url, options) {
      const reply = responses[calls.length]
      calls.push({ url, options })
      if (reply === undefined) throw new Error('Unexpected request for ' + url)
      if (reply instanceof Error) throw reply
      return reply
    },
  }
}

test('RC installs use a newer Atom release immediately, applying semantic order only to direct entry links', async () => {
  const feed = replies(atomFeed('v1.0.0-rc.10', 'v1.0.0-rc.2'))
  const result = await checkForUpdates('1.0.0-rc.9', feed.request)
  assert.deepEqual(feed.urls(), [atomUrl])
  assert.equal(feed.calls[0].options.credentials, 'omit')
  assert.equal(feed.calls[0].options.redirect, 'error')
  assert.deepEqual(result, { currentVersion: '1.0.0-rc.9', latestVersion: '1.0.0-rc.10',
    updateAvailable: true, releaseUrl: RELEASES_PAGE + '/tag/v1.0.0-rc.10', recentOnly: true })
})

test('background checks revalidate the feed and skip the full catalog only for a known build', async () => {
  const current = '1.0.0-rc.9'
  const feed = replies(atomFeed('v' + current), atomFeed('v1.0.0-rc.10'))
  const first = await checkForUpdates(current, feed.request, { background: true })
  assert.equal(first.updateAvailable, false)
  assert.equal(first.recentOnly, true)
  assert.equal(feed.calls[0].options.cache, 'no-cache')
  const next = await checkForUpdates(current, feed.request, { background: true })
  assert.equal(next.latestVersion, '1.0.0-rc.10')
  assert.equal(next.updateAvailable, true)
  assert.deepEqual(feed.urls(), [atomUrl, atomUrl])

  const incomplete = replies(atomFeed('v1.0.0-rc.8'), Response.json([release('v1.0.0-rc.11')]))
  const fallback = await checkForUpdates(current, incomplete.request, { background: true })
  assert.deepEqual(incomplete.urls(), [atomUrl, catalogUrl(1)])
  assert.equal(fallback.latestVersion, '1.0.0-rc.11')
})

test('a background poll confirms a missing offer in the full catalog', async () => {
  for (const tag of ['v1.0.0-rc.9', 'v1.0.0-rc.10']) {
    const source = replies(atomFeed(tag), Response.json([release(tag)]))
    const result = await checkForUpdates('1.0.0-rc.9', source.request, { background: true, offeredVersion: '1.0.0-rc.11' })
    assert.deepEqual(source.urls(), [atomUrl, catalogUrl(1)])
    assert.equal(result.latestVersion, tag.slice(1))
    assert.ok(!result.recentOnly)
  }
})

test('an RC install graduates to the stable release in Atom', async () => {
  const feed = replies(atomFeed('v1.0.0', 'v1.0.0-rc.12'))
  const result = await checkForUpdates('1.0.0-rc.10', feed.request)
  assert.equal(result.latestVersion, '1.0.0')
  assert.equal(result.updateAvailable, true)
  assert.equal(result.recentOnly, true)
  assert.deepEqual(feed.urls(), [atomUrl])
})

test('stable installs use a trusted latest redirect without consulting REST', async () => {
  for (const [location, latestVersion, updateAvailable] of [
    [RELEASES_PAGE + '/tag/v1.0.1', '1.0.1', true],
    [RELEASES_PAGE + '/tag/v1.0.0', '1.0.0', false],
    [RELEASES_PAGE, null, false],
  ]) {
    const feed = replies(Response.redirect(location))
    const result = await checkForUpdates('1.0.0', feed.request)
    assert.deepEqual(feed.urls(), [latestUrl])
    const { method, credentials, redirect } = feed.calls[0].options
    assert.deepEqual({ method, credentials, redirect }, { method: 'HEAD', credentials: 'omit', redirect: 'manual' })
    assert.deepEqual(result, { currentVersion: '1.0.0', latestVersion, updateAvailable, releaseUrl: latestVersion ? location : null })
  }
})

test('an RC with no newer Atom entry checks the complete catalog across pages of the fixed repository', async () => {
  const feed = replies(
    atomFeed('v1.0.0-rc.9'),
    Response.json([release('v1.0.0-rc.2', { prerelease: true }), release('v2.0.0', { draft: true })], {
      headers: { Link: '<https://elsewhere.invalid/next>; rel="next"' },
    }),
    Response.json([release('v1.0.0-rc.10+build.3', { prerelease: true }), release('v0.9.8')]),
  )
  const result = await checkForUpdates('1.0.0-rc.9', feed.request)
  assert.deepEqual(feed.urls(), [atomUrl, catalogUrl(1), catalogUrl(2)])
  for (const { options } of feed.calls.slice(1)) {
    assert.equal(options.credentials, 'omit')
    assert.equal(options.redirect, 'error')
  }
  assert.deepEqual(result, { currentVersion: '1.0.0-rc.9', latestVersion: '1.0.0-rc.10+build.3',
    updateAvailable: true, releaseUrl: RELEASES_PAGE + '/tag/v1.0.0-rc.10%2Bbuild.3' })
})

test('a completed catalog confirms an RC is current; a rate-limited catalog preserves the recent Atom snapshot', async () => {
  const currentVersion = '1.0.0-rc.9'
  const tag = 'v' + currentVersion
  const expected = { currentVersion, latestVersion: currentVersion, updateAvailable: false, releaseUrl: RELEASES_PAGE + '/tag/' + tag }
  const complete = replies(atomFeed(tag), Response.json([release(tag, { prerelease: true })]))
  assert.deepEqual(await checkForUpdates(currentVersion, complete.request), expected)
  assert.deepEqual(complete.urls(), [atomUrl, catalogUrl(1)])

  const limited = replies(atomFeed(tag), new Response(null, { status: 429 }))
  assert.deepEqual(await checkForUpdates(currentVersion, limited.request), { ...expected, recentOnly: true })
  assert.deepEqual(limited.urls(), [atomUrl, catalogUrl(1)])
})

test('a verified newer release on an incomplete REST catalog survives a later page failure', async () => {
  for (const publicReply of [new Error('Offline'), atomFeed('v1.0.0-rc.8')]) {
    const feed = replies(publicReply, Response.json([release('v1.0.0-rc.10', { prerelease: true })], {
      headers: { Link: '<https://elsewhere.invalid/next>; rel="next"' },
    }), new Response(null, { status: 503 }))
    const result = await checkForUpdates('1.0.0-rc.9', feed.request)
    assert.deepEqual(feed.urls(), [atomUrl, catalogUrl(1), catalogUrl(2)])
    assert.deepEqual(result, { currentVersion: '1.0.0-rc.9', latestVersion: '1.0.0-rc.10', updateAvailable: true,
      releaseUrl: RELEASES_PAGE + '/tag/v1.0.0-rc.10', recentOnly: true })
  }
})

test('invalid stable redirects fall back to REST, filtering prerelease flags and prerelease tags', async () => {
  for (const location of [RELEASES_PAGE + '/tag/v9.0.0-rc.1', 'https://example.com/v9.0.0']) {
    const feed = replies(Response.redirect(location), Response.json([
      release('v1.0.0'), release('v2.0.0-beta.1'), release('v9.0.0', { prerelease: true }),
    ]))
    const result = await checkForUpdates('1.0.0+build.8', feed.request)
    assert.equal(result.latestVersion, '1.0.0')
    assert.equal(result.updateAvailable, false)
    assert.deepEqual(feed.urls(), [latestUrl, catalogUrl(1)])
  }
})

test('an invalid or unreachable Atom feed falls back to REST without reporting recent-only results', async () => {
  for (const publicReply of [new Response('<html/>'), new Error('Offline')]) {
    const feed = replies(publicReply, Response.json([release('v1.0.0')]))
    const result = await checkForUpdates('1.0.0-rc.9', feed.request)
    assert.deepEqual(result, { currentVersion: '1.0.0-rc.9', latestVersion: '1.0.0',
      updateAvailable: true, releaseUrl: RELEASES_PAGE + '/tag/v1.0.0' })
    assert.deepEqual(feed.urls(), [atomUrl, catalogUrl(1)])
  }
})

test('a public request timeout leaves REST with a fresh time budget', async t => {
  const expired = AbortSignal.abort(new DOMException('Timed out', 'TimeoutError'))
  const available = new AbortController().signal
  t.mock.method(AbortSignal, 'timeout', () => available).mock.mockImplementationOnce(() => expired)
  const feed = replies(atomFeed('v2.0.0'), Response.json([release('v1.0.0')]))
  const result = await checkForUpdates('1.0.0-rc.9', (url, options) => {
    const reply = feed.request(url, options)
    options.signal.throwIfAborted()
    return reply
  })
  assert.equal(result.latestVersion, '1.0.0')
  assert.deepEqual(feed.urls(), [atomUrl, catalogUrl(1)])
  assert.equal(feed.calls[0].options.signal, expired)
  assert.equal(feed.calls[1].options.signal, available)
})

test('invalid tags, unpublished entries and links to another repository or tag are excluded', async () => {
  const rows = [
    release('latest'), release('v2.0.0', { draft: true }),
    release('v3.0.0', { html_url: 'https://github.com/wang48/other/releases/tag/v3.0.0' }),
    release('v4.0.0', { html_url: RELEASES_PAGE + '/tag/v1.0.0' }),
    release('v5.0.0', { html_url: RELEASES_PAGE + '/tag/v5.0.0?redirect=x' }),
  ]
  const feed = replies(new Response(null, { status: 503 }), Response.json(rows))
  assert.deepEqual(await checkForUpdates('1.0.0', feed.request), {
    currentVersion: '1.0.0', latestVersion: null, updateAvailable: false, releaseUrl: null,
  })
  assert.deepEqual(feed.urls(), [latestUrl, catalogUrl(1)])
})

test('when both sources fail, rate limits, transport failures and incomplete catalogs surface as errors', async () => {
  for (const [catalogReply, error] of [
    [new Response(null, { status: 403, headers: { 'X-RateLimit-Remaining': '0' } }), /限制/],
    [new Error('Offline'), /网络/],
    [new Response(null, { status: 503 }), /503/],
    [Response.json({}), /格式/],
  ]) {
    const feed = replies(new Error('Offline'), catalogReply)
    await assert.rejects(checkForUpdates('1.0.0', feed.request), error)
    assert.deepEqual(feed.urls(), [latestUrl, catalogUrl(1)])
  }
  const page = () => Response.json([], { headers: { Link: '<https://api.github.com/example>; rel="next"' } })
  const feed = replies(new Error('Offline'), ...Array.from({ length: 10 }, page))
  await assert.rejects(checkForUpdates('1.0.0', feed.request), /无法确认最新版本/)
  assert.deepEqual(feed.urls(), [latestUrl, ...Array.from({ length: 10 }, (_, i) => catalogUrl(i + 1))])
})

test('Electron reads the stable permalink redirect without following it', async () => {
  const location = RELEASES_PAGE + '/tag/v2.0.0'
  const signal = new AbortController().signal
  let aborted = false
  const net = {
    request(options) {
      assert.deepEqual(options, {url:RELEASES_PAGE + '/latest', method:'HEAD', redirect:'manual', credentials:'omit'})
      const req = new EventEmitter()
      req.setHeader = (name, value) => { req.header = [name, value] }
      req.end = () => {
        assert.deepEqual(req.header, ['Cache-Control', 'no-cache'])
        req.emit('redirect', 302, 'HEAD', location)
      }
      req.abort = () => { aborted = true }
      return req
    },
  }
  const response = await requestRelease(net, RELEASES_PAGE + '/latest', {method:'HEAD', redirect:'manual', cache:'no-cache', signal})
  assert.equal(response.status, 302)
  assert.equal(response.headers.get('location'), location)
  assert.equal(aborted, true)
})
