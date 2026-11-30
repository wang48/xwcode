const assert = require('node:assert/strict')
const test = require('node:test')
const { EventEmitter } = require('node:events')
const { checkForUpdates, requestRelease, RELEASES_PAGE } = require('../src/release-updates.cjs')

function release(tag, extra = {}) {
  return { tag_name: tag, html_url: RELEASES_PAGE + '/tag/' + tag, draft: false, prerelease: false, ...extra }
}

test('RCs use semantic precedence across pages and only request the fixed repository', async () => {
  const pages = [
    [release('v1.0.0-rc.2', { prerelease: true }), release('v2.0.0', { draft: true })],
    [release('v1.0.0-rc.10+build.3', { prerelease: true }), release('v0.9.8')],
  ]
  let requests = 0
  const result = await checkForUpdates('1.0.0-rc.9', (url, options) => {
    const page = ++requests
    assert.equal(url, 'https://api.github.com/repos/wang48/xwcode/releases?per_page=100&page=' + page)
    assert.equal(options.redirect, 'error')
    assert.equal(options.credentials, 'omit')
    const headers = page === 1 ? { Link: '<https://elsewhere.invalid/next>; rel="next"' } : {}
    return Response.json(pages[page - 1], { headers })
  })
  assert.deepEqual(result, { currentVersion: '1.0.0-rc.9', latestVersion: '1.0.0-rc.10+build.3',
    updateAvailable: true, releaseUrl: RELEASES_PAGE + '/tag/v1.0.0-rc.10%2Bbuild.3' })
})

test('RC installs graduate to stable and stable installs ignore both kinds of prerelease', async () => {
  const rows = [release('v1.0.0'), release('v1.0.0-rc.12'), release('v9.0.0', { prerelease: true })]
  const before = await checkForUpdates('1.0.0-rc.10', () => Response.json(rows.slice(0, 2)))
  assert.equal(before.latestVersion, '1.0.0')
  assert.equal(before.updateAvailable, true)
  rows.push(release('v2.0.0-beta.1'))
  const stable = await checkForUpdates('1.0.0+build.8', () => Response.json(rows))
  assert.equal(stable.latestVersion, '1.0.0')
  assert.equal(stable.updateAvailable, false)
})

test('invalid tags, unpublished entries and links to another repository or tag are excluded', async () => {
  const rows = [
    release('latest'), release('v2.0.0', { draft: true }),
    release('v3.0.0', { html_url: 'https://github.com/wang48/other/releases/tag/v3.0.0' }),
    release('v4.0.0', { html_url: RELEASES_PAGE + '/tag/v1.0.0' }),
    release('v5.0.0', { html_url: RELEASES_PAGE + '/tag/v5.0.0?redirect=x' }),
  ]
  assert.deepEqual(await checkForUpdates('1.0.0', () => Response.json(rows)), {
    currentVersion: '1.0.0', latestVersion: null, updateAvailable: false, releaseUrl: null,
  })
})

test('expired rate limits, transport failures and incomplete lists never look like a completed check', async () => {
  await assert.rejects(checkForUpdates('1.0.0', () => new Response('', { status: 403,
    headers: { 'X-RateLimit-Remaining': '0' } })), /限制/)
  await assert.rejects(checkForUpdates('1.0.0', () => { throw new Error('Offline') }), /网络/)
  await assert.rejects(checkForUpdates('1.0.0', () => Response.json([], { headers: {
    Link: '<https://api.github.com/example>; rel="next"',
  } })), /无法确认最新版本/)
})

test('a rate-limited RC check reads only release links from the public Atom feed', async () => {
  const xml = '<feed xmlns="http://www.w3.org/2005/Atom">' +
    ['v1.0.0-rc.2', 'v1.0.0-rc.10'].map(tag => '<entry><link rel="alternate" href="' + RELEASES_PAGE + '/tag/' + tag + '"/>' +
      '<content><link rel="alternate" href="' + RELEASES_PAGE + '/tag/v9.0.0"/></content></entry>').join('') + '</feed>'
  const result = await checkForUpdates('1.0.0-rc.9', (url, options) => {
    if (url.startsWith('https://api.github.com/')) return new Response(null, {status: 429})
    assert.equal(url, RELEASES_PAGE + '.atom')
    assert.equal(options.credentials, 'omit')
    return new Response(xml)
  })
  assert.equal(result.latestVersion, '1.0.0-rc.10')
  assert.equal(result.updateAvailable, true)
  assert.equal(result.recentOnly, true)
})

test('a rate-limited stable check follows only the official stable permalink', async () => {
  const check = location => checkForUpdates('1.0.0', (url, options) => {
    if (url.startsWith('https://api.github.com/')) return new Response(null, {status: 403})
    assert.equal(url, RELEASES_PAGE + '/latest')
    assert.equal(options.method, 'HEAD')
    return Response.redirect(location)
  })
  assert.equal((await check(RELEASES_PAGE + '/tag/v1.0.1')).updateAvailable, true)
  assert.equal((await check(RELEASES_PAGE)).latestVersion, null)
  await assert.rejects(check(RELEASES_PAGE + '/tag/v9.0.0-rc.1'), /备用发布渠道/)
  await assert.rejects(check('https://example.com/v9.0.0'), /备用发布渠道/)
})
test('Electron reads the stable permalink redirect without following it', async () => {
  const location = RELEASES_PAGE + '/tag/v2.0.0'
  const signal = new AbortController().signal
  let aborted = false
  const net = {
    request(options) {
      assert.deepEqual(options, {url:RELEASES_PAGE + '/latest', method:'HEAD', redirect:'manual', credentials:'omit'})
      const req = new EventEmitter()
      req.end = () => req.emit('redirect', 302, 'HEAD', location)
      req.abort = () => { aborted = true }
      return req
    },
  }
  const response = await requestRelease(net, RELEASES_PAGE + '/latest', {method:'HEAD', redirect:'manual', signal})
  assert.equal(response.status, 302)
  assert.equal(response.headers.get('location'), location)
  assert.equal(aborted, true)
})
