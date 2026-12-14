const semver = require('semver')
const { DOMParser } = require('@xmldom/xmldom')

const RELEASES_PAGE = 'https://github.com/wang48/xwcode/releases'
const RELEASES_API = 'https://api.github.com/repos/wang48/xwcode/releases'
const MAX_PAGES = 10

// Electron net.fetch rejects manual redirects and omits the final URL after
// following one. Read the HEAD redirect without following or sending cookies.
async function requestRelease(net, url, options) {
  if (options.redirect !== 'manual') return net.fetch(url, options)
  const {signal} = options
  signal.throwIfAborted()
  const req = net.request({url, method: 'HEAD', redirect: 'manual', credentials: 'omit'})
  if (options.cache === 'no-cache') req.setHeader('Cache-Control', 'no-cache')
  let onAbort
  try {
    return await new Promise((resolve, reject) => {
      onAbort = () => { reject(signal.reason); req.abort() }
      signal.addEventListener('abort', onAbort, {once:true})
      req.once('error', reject)
      req.once('redirect', (status, _method, location) => {
        resolve({status, headers:new Headers({location})})
        req.abort()
      })
      req.once('response', response => {
        resolve({status:response.statusCode, headers:new Headers()})
        response.resume()
      })
      req.end()
    })
  } finally { signal.removeEventListener('abort', onAbort) }
}

function releaseCandidate(release, allowPrereleases) {
  const tag = release?.tag_name
  if (release?.draft !== false || typeof tag !== 'string' || tag.trim() !== tag) return null
  const version = semver.parse(tag)
  if (!version || (!allowPrereleases && (release.prerelease || version.prerelease.length))) return null
  const prefix = RELEASES_PAGE + '/tag/'
  if (release.html_url !== prefix + tag && release.html_url !== prefix + encodeURIComponent(tag)) return null
  return { version, releaseUrl: prefix + encodeURIComponent(tag) }
}

function resultFor(installed, best) {
  return {
    currentVersion: installed.raw,
    latestVersion: best?.version.raw.replace(/^v/, '') ?? null,
    updateAvailable: Boolean(best && semver.gt(best.version, installed)),
    releaseUrl: best?.releaseUrl ?? null,
  }
}

function candidateFromLink(href, allowPrereleases) {
  const prefix = RELEASES_PAGE + '/tag/'
  if (!href?.startsWith(prefix)) return null
  try {
    const tag = decodeURIComponent(href.slice(prefix.length))
    return releaseCandidate({ tag_name: tag, html_url: href, draft: false }, allowPrereleases)
  } catch { return null }
}

// The public releases feed and the stable-release permalink are served by
// github.com, independently of api.github.com's anonymous REST quota.
async function checkPublishedReleases(installed, request, signal) {
  const options = { credentials: 'omit', redirect: 'error', cache: 'no-cache', signal }
  if (!installed.prerelease.length) {
    const response = await request(RELEASES_PAGE + '/latest', { ...options, method: 'HEAD', redirect: 'manual' })
    const location = response.headers.get('location')
    if (response.status < 300 || response.status >= 400 || !location) throw Error('Missing release redirect')
    const href = new URL(location, RELEASES_PAGE).href
    if (href === RELEASES_PAGE) return resultFor(installed, null)
    const candidate = candidateFromLink(href, false)
    if (!candidate) throw Error('Unexpected stable release link')
    return resultFor(installed, candidate)
  }
  const response = await request(RELEASES_PAGE + '.atom', options)
  if (!response.ok) throw Error('Release feed unavailable')
  const xml = await response.text()
  if (xml.length > 4 * 1024 * 1024 || /<!DOCTYPE/i.test(xml)) throw Error('Unexpected release feed')
  const rejectXml = () => { throw Error('Invalid release feed') }
  const feed = new DOMParser({ errorHandler: { warning: rejectXml, error: rejectXml, fatalError: rejectXml } })
    .parseFromString(xml, 'application/xml').documentElement
  const atom = 'http://www.w3.org/2005/Atom'
  if (feed?.localName !== 'feed' || feed.namespaceURI !== atom) throw Error('Unexpected release feed')
  let best
  for (const entry of Array.from(feed.getElementsByTagNameNS(atom, 'entry'))) {
    if (entry.parentNode !== feed) continue
    for (const link of Array.from(entry.getElementsByTagNameNS(atom, 'link'))) {
      if (link.parentNode !== entry || link.getAttribute('rel') !== 'alternate') continue
      const candidate = candidateFromLink(link.getAttribute('href'), true)
      if (candidate && (!best || semver.gt(candidate.version, best.version))) best = candidate
    }
  }
  return { ...resultFor(installed, best), recentOnly: true }
}

async function readCatalogPage(page, request, signal) {
  let response
  let releases
  try {
    response = await request(RELEASES_API + '?per_page=100&page=' + page, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'XW-Code-Desktop' },
      credentials: 'omit', redirect: 'error', cache: 'no-cache', signal,
    })
    if (response.ok) releases = await response.json()
  } catch {
    if (signal.aborted) throw new Error('连接 GitHub 超时，请稍后重试。')
    throw new Error('无法读取 GitHub 发布列表，请检查网络或代理设置。')
  }
  if (response.status === 429 || response.status === 403) {
    throw new Error('GitHub API 暂时限制了更新检查。请稍后重试或查看发布页。')
  }
  if (!response.ok) throw new Error('GitHub 更新检查失败（HTTP ' + response.status + '），可查看发布页。')
  if (!Array.isArray(releases)) throw new Error('GitHub 返回的发布列表格式异常。')
  return { releases, hasNext: /;\s*rel="next"/.test(response.headers.get('link') || '') }
}

async function checkReleaseCatalog(installed, request, signal) {
  let best
  try {
    for (let page = 1; page <= MAX_PAGES; page++) {
      const {releases, hasNext} = await readCatalogPage(page, request, signal)
      for (const release of releases) {
        const candidate = releaseCandidate(release, installed.prerelease.length > 0)
        if (candidate && (!best || semver.gt(candidate.version, best.version))) best = candidate
      }
      if (!hasNext) return resultFor(installed, best)
    }
    throw new Error('发布记录过多，无法确认最新版本，请查看发布页。')
  } catch (error) {
    const partial = resultFor(installed, best)
    if (partial.updateAvailable) return { ...partial, recentOnly: true }
    throw error
  }
}

async function checkForUpdates(currentVersion, request = fetch, { background = false, offeredVersion } = {}) {
  const installed = semver.parse(currentVersion)
  if (!installed) throw new Error('无法识别当前应用的版本。')
  let published
  try {
    published = await checkPublishedReleases(installed, request, AbortSignal.timeout(5000))
  } catch {
    // The GitHub website and REST API can be reached independently.
  }
  // Confirm an apparent withdrawal against the full catalog before hiding
  // the sidebar action. The Atom feed only includes recent releases.
  if (published && !published.recentOnly) return published
  if (published?.latestVersion && (!offeredVersion || semver.gte(published.latestVersion, offeredVersion))) {
    if (published.updateAvailable || (background && published.latestVersion === currentVersion)) return published
  }

  // Atom contains only recent releases. Look further back before declaring an
  // RC up to date, and keep the limited result if the catalog is unavailable.
  try {
    return await checkReleaseCatalog(installed, request, AbortSignal.timeout(10000))
  } catch (error) {
    if (published) return published
    throw error
  }
}

module.exports = { checkForUpdates, requestRelease, RELEASES_PAGE }
