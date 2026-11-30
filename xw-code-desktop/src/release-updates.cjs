const semver = require('semver')

const RELEASES_PAGE = 'https://github.com/wang48/xwcode/releases'
const RELEASES_API = 'https://api.github.com/repos/wang48/xwcode/releases'
const MAX_PAGES = 10

function releaseCandidate(release, allowPrereleases) {
  const tag = release?.tag_name
  if (release?.draft !== false || typeof tag !== 'string' || tag.trim() !== tag) return null
  const version = semver.parse(tag)
  if (!version || (!allowPrereleases && (release.prerelease || version.prerelease.length))) return null
  const prefix = RELEASES_PAGE + '/tag/'
  if (release.html_url !== prefix + tag && release.html_url !== prefix + encodeURIComponent(tag)) return null
  return { version, releaseUrl: prefix + encodeURIComponent(tag) }
}

async function checkForUpdates(currentVersion, request = fetch) {
  const installed = semver.parse(currentVersion)
  if (!installed) throw new Error('无法识别当前应用的版本。')
  const signal = AbortSignal.timeout(15000)
  let best
  for (let page = 1; page <= MAX_PAGES; page++) {
    let response
    let releases
    try {
      response = await request(RELEASES_API + '?per_page=100&page=' + page, {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'XW-Code-Desktop' },
        credentials: 'omit', redirect: 'error', signal,
      })
      if (response.ok) releases = await response.json()
    } catch {
      if (signal.aborted) throw new Error('连接 GitHub 超时，请稍后重试。')
      throw new Error('无法读取 GitHub 发布列表，请检查网络或代理设置。')
    }
    if (response.status === 429 || (response.status === 403 &&
      (response.headers.get('x-ratelimit-remaining') === '0' || response.headers.has('retry-after')))) {
      throw new Error('GitHub 暂时限制了更新检查请求，请稍后重试或查看发布页。')
    }
    if (!response.ok) throw new Error('GitHub 更新检查失败（HTTP ' + response.status + '），可查看发布页。')
    if (!Array.isArray(releases)) throw new Error('GitHub 返回的发布列表格式异常。')
    for (const release of releases) {
      const candidate = releaseCandidate(release, installed.prerelease.length > 0)
      if (candidate && (!best || semver.gt(candidate.version, best.version))) best = candidate
    }
    if (!/;\s*rel="next"/.test(response.headers.get('link') || '')) {
      return {
        currentVersion,
        latestVersion: best?.version.raw.replace(/^v/, '') ?? null,
        updateAvailable: Boolean(best && semver.gt(best.version, installed)),
        releaseUrl: best?.releaseUrl ?? null,
      }
    }
  }
  throw new Error('发布记录过多，无法确认最新版本，请查看发布页。')
}

module.exports = { checkForUpdates, RELEASES_PAGE }
