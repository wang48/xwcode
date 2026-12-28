const fs = require('node:fs/promises')
const path = require('node:path')
const semver = require('semver')
const { RELEASES_PAGE } = require('./release-updates.cjs')
const { assetName, digestFile, downloadAsset } = require('./update-download.cjs')

function validVersion(value) {
  const parsed = typeof value === 'string' && semver.parse(value)
  return parsed && value === parsed.version + (parsed.build.length ? '+' + parsed.build.join('.') : '')
}

function createDesktopUpdater({ currentVersion, cacheDir, getTarget, checkRelease, request, applyUpdate, onChange,
  autoDownload = () => false }) {
  const marker = path.join(cacheDir, 'pending.json')
  const abort = new AbortController()
  let pending
  let target
  let checking
  let checkingInBackground
  let candidate
  let transferring
  let installing
  let releaseUrl = RELEASES_PAGE
  let state = { phase: 'idle', currentVersion, latestVersion: null, downloadedBytes: 0, totalBytes: null, message: '' }
  const snapshot = () => ({ ...state, retryDownload: state.phase === 'error' && Boolean(candidate) })
  function set(phase, fields = {}) {
    state = { ...state, phase, message: '', ...fields }
    onChange?.(snapshot())
    return snapshot()
  }
  function newer(version) {
    return validVersion(version) && semver.gt(version, currentVersion) &&
      (semver.prerelease(currentVersion) || !semver.prerelease(version))
  }
  async function save(record) {
    const tmp = marker + '.tmp'
    await fs.writeFile(tmp, JSON.stringify(record), { mode: 0o600 })
    await fs.rename(tmp, marker)
    pending = record
  }
  async function forget() {
    if (pending) await fs.rm(path.join(cacheDir, pending.name), { force: true })
    await fs.rm(marker, { force: true })
    pending = null
  }
  function ready(message = '') {
    return set('ready', { latestVersion: pending.version, downloadedBytes: pending.size, totalBytes: pending.size, message })
  }
  async function restore() {
    target = await getTarget()
    if (!target || target.kind === 'manual') {
      // A subsequent check can succeed after the user fixes permissions.
      initialization = null
      return snapshot()
    }
    let record
    try { record = JSON.parse(await fs.readFile(marker, 'utf8')) }
    catch (error) {
      if (error instanceof SyntaxError) await fs.rm(marker, { force: true })
      else if (error.code !== 'ENOENT') throw error
      return snapshot()
    }
    if (!validVersion(record?.version) || !record.name || record.name !== assetName(record.version, target) ||
        !/^[a-f0-9]{64}$/.test(record.sha256) || !Number.isSafeInteger(record.size) || record.size <= 0) {
      await fs.rm(marker, { force: true })
      return snapshot()
    }
    pending = record
    if (!newer(record.version)) { await forget(); return snapshot() }
    const stat = await fs.stat(path.join(cacheDir, record.name)).catch(() => null)
    if (stat?.size !== record.size) { await forget(); return snapshot() }
    releaseUrl = RELEASES_PAGE + '/tag/' + encodeURIComponent(record.tag === record.version ? record.version : 'v' + record.version)
    if (record.attempted) return set('error', { latestVersion: record.version, message: '上次安装未完成。请重试或从发布页下载安装。' })
    return ready()
  }
  let initialization
  function initialize() {
    return initialization ??= restore().catch(error => {
      initialization = null
      set('error', { message: error.message })
      throw error
    })
  }
  async function discover(background) {
    await initialize()
    // Keep a deferred installer until a manual check finds a newer offer.
    // The old package stays on disk until its replacement passes verification.
    if (abort.signal.aborted || transferring || state.phase === 'installing' || (background && state.phase === 'ready')) return snapshot()
    const previous = pending
    // Leave the verified offer clickable during a background refresh. A
    // download started during the lookup takes precedence over its response.
    const before = state
    const offer = background ? candidate : null
    if (!offer) {
      candidate = null
      releaseUrl = RELEASES_PAGE
      set('checking', { latestVersion: null, downloadedBytes: 0, totalBytes: null, recentOnly: false })
    }
    let result
    try { result = await checkRelease(currentVersion, { background, offeredVersion: offer?.version }) }
    catch (error) {
      if (offer) return { ...snapshot(), refreshFailed: state === before }
      if (previous && !background && !abort.signal.aborted) return ready('暂时无法检查更新。')
      throw error
    }
    if (offer && state !== before) return snapshot()
    abort.signal.throwIfAborted()
    const version = result.latestVersion
    if (offer && result.recentOnly && (!result.updateAvailable || (validVersion(version) && semver.lt(version, offer.version)))) {
      return snapshot()
    }
    // Keep the user's retry action and don't restart a failed transfer
    // automatically. A newer release can still supersede it.
    if (offer && state.phase === 'error' && result.updateAvailable && version === offer.version) return snapshot()
    candidate = null
    releaseUrl = RELEASES_PAGE
    if (previous && (!result.updateAvailable || (validVersion(version) && !semver.gt(version, previous.version)))) {
      if (!background || !previous.attempted) return ready()
      return set('error', { latestVersion: previous.version, message: '上次安装未完成。请重试或从发布页下载安装。' })
    }
    if (!result.updateAvailable) return set('current', { latestVersion: version, recentOnly: Boolean(result.recentOnly) })
    const tag = [version, 'v' + version].find(tag => result.releaseUrl === RELEASES_PAGE + '/tag/' + encodeURIComponent(tag))
    if (!newer(version) || !tag) throw new Error('无法确认更新版本及其发布地址。')
    releaseUrl = result.releaseUrl
    const name = assetName(version, target)
    if (!name) return set('manual', { latestVersion: version, message: target?.message || '' })
    candidate = { version, tag, name }
    if (autoDownload()) return download(version)
    return set('available', { latestVersion: version })
  }
  function check({ background = false } = {}) {
    if (transferring) return transferring
    if (checking) {
      if (background || !checkingInBackground) return checking
      // An explicit check can ask for the full catalog after a feed-only poll.
      return checking.then(result => result.phase === 'current' && result.recentOnly ? check() : result)
    }
    checkingInBackground = background
    return checking = discover(background).catch(error => set('error', { message: error.message })).finally(() => { checking = null })
  }
  async function transfer({ version, tag, name }) {
    const previous = pending
    set('downloading', { latestVersion: version, downloadedBytes: 0, totalBytes: null })
    await fs.mkdir(cacheDir, { recursive: true, mode: 0o700 })
    const { file, sha256, size } = await downloadAsset({ request, tag, name, cacheDir, signal: abort.signal,
      progress: (downloadedBytes, totalBytes) => set('downloading', { downloadedBytes, totalBytes }) })
    abort.signal.throwIfAborted()
    await fs.rename(file, path.join(cacheDir, name))
    await save({ version, tag, name, sha256, size, attempted: false })
    candidate = null
    if (previous && previous.name !== name) await fs.rm(path.join(cacheDir, previous.name), { force: true })
    return ready()
  }
  function download(version) {
    // A stale button must never consent to a different release. Only the main
    // process can select the release tag, destination and platform artifact.
    if (transferring) return transferring
    if (abort.signal.aborted || !candidate || candidate.version !== version) return Promise.resolve(snapshot())
    return transferring = transfer(candidate).catch(error => set('error', { message: error.message }))
      .finally(() => { transferring = null })
  }
  async function apply() {
    await initialize()
    if (state.phase !== 'ready' || !pending) throw new Error('尚无已就绪的更新。')
    set('installing')
    try {
      const file = path.join(cacheDir, pending.name)
      if (await digestFile(file).catch(() => null) !== pending.sha256) {
        await forget()
        throw new Error('缓存的安装包校验失败，请重新下载。')
      }
      await save({ ...pending, attempted: true })
      await applyUpdate({ target, file, version: pending.version, sha256: pending.sha256 })
      return snapshot()
    } catch (error) {
      return set('error', { message: error.message })
    }
  }
  function install() {
    return installing ??= apply().finally(() => { installing = null })
  }
  return { initialize, check, download, install, snapshot, releasePage: () => releaseUrl, stop: () => abort.abort() }
}

module.exports = { createDesktopUpdater }
