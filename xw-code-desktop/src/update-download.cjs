const { createHash } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { Readable, Transform, Writable } = require('node:stream')
const { pipeline } = require('node:stream/promises')
const { RELEASES_PAGE } = require('./release-updates.cjs')
const MAX_BYTES = 2 * 1024 ** 3

function assetName(version, target) {
  switch (target?.kind) {
    case 'nsis': return 'XW-Code-Setup-' + version + '-x64.exe'
    case 'portable': return 'XW-Code-' + version + '-win-x64-portable.exe'
    case 'mac':
      if (['arm64', 'x64'].includes(target.arch)) return 'XW-Code-' + version + '-mac-' + target.arch + '.zip'
  }
  return null
}

async function digestFile(file) {
  const hash = createHash('sha256')
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

async function preparePartial(cacheDir, expected, signal) {
  // Only retain a prefix from the package named by the freshly fetched manifest.
  const part = 'download-' + expected + '.part'
  for (const name of await fs.promises.readdir(cacheDir)) {
    if (name !== part && /^download(?:-[a-f0-9]{64})?\.part$/.test(name)) {
      await fs.promises.rm(path.join(cacheDir, name), { force: true })
    }
  }
  const file = path.join(cacheDir, part)
  const stat = await fs.promises.lstat(file).catch(error => {
    if (error.code !== 'ENOENT') throw error
  })
  const hash = createHash('sha256')
  if (!stat) return { file, hash, size: 0 }
  if (!stat.isFile() || stat.nlink !== 1 || !stat.size || stat.size > MAX_BYTES) {
    await fs.promises.rm(file, { force: true })
    return { file, hash, size: 0 }
  }
  for await (const chunk of fs.createReadStream(file, { signal })) hash.update(chunk)
  return { file, hash, size: stat.size }
}

function remainingTotal(response, offset) {
  const range = /^bytes (\d+)-(\d+)\/(\d+)$/i.exec(response.headers.get('content-range'))
  if (!range || Number(range[1]) !== offset) return null
  const total = Number(range[3])
  const length = response.headers.get('content-length')
  if (total > MAX_BYTES || total <= offset || Number(range[2]) !== total - 1 ||
    (length !== null && Number(length) !== total - offset)) return null
  return total
}

async function downloadAsset({ request, tag, name, cacheDir, signal, progress }) {
  const base = RELEASES_PAGE + '/download/' + encodeURIComponent(tag) + '/'
  const options = { credentials: 'omit', redirect: 'follow' }
  const manifestSignal = AbortSignal.any([signal, AbortSignal.timeout(30000)])
  const sums = await request(base + 'SHA256SUMS.txt', { ...options, signal: manifestSignal })
  if (!sums.ok || !sums.body) throw new Error('无法读取发布版本的 SHA-256 清单。')
  const chunks = []
  let length = 0
  await pipeline(Readable.fromWeb(sums.body), new Writable({
    write(chunk, encoding, done) {
      length += chunk.length
      if (length > 65536) return done(new Error('发布校验清单过大。'))
      chunks.push(chunk)
      done()
    },
  }), { signal: manifestSignal })
  const entries = Buffer.concat(chunks).toString('utf8').split(/\r?\n/)
    .map(line => /^([a-f0-9]{64}) [ *](.+)$/i.exec(line)).filter(entry => entry && entry[2] === name)
  if (entries.length !== 1) throw new Error('发布清单中找不到唯一对应的安装包。')
  const expected = entries[0][1].toLowerCase()
  const partial = await preparePartial(cacheDir, expected, signal)
  const { file } = partial
  let { hash, size } = partial
  if (size && hash.copy().digest('hex') === expected) return { file, sha256: expected, size }
  const stalls = new AbortController()
  const downloadSignal = AbortSignal.any([signal, stalls.signal])
  const timeout = setTimeout(() => stalls.abort(), 120000)
  timeout.unref()
  try {
    const url = base + encodeURIComponent(name)
    const fetchPackage = headers => request(url, { ...options, headers, signal: downloadSignal })
    let response = await fetchPackage(size ? { Range: 'bytes=' + size + '-' } : undefined)
    const resumedTotal = size && response.status === 206 ? remainingTotal(response, size) : null
    if (size && !resumedTotal && (response.status === 206 || response.status === 416)) {
      await response.body?.cancel()
      response = await fetchPackage()
    }
    if ((!resumedTotal && response.status !== 200) || !response.body) {
      throw new Error('下载安装包失败（HTTP ' + response.status + '）。')
    }
    const length = response.headers.get('content-length')
    const total = resumedTotal ?? (length === null ? null : Number(length))
    if (total !== null && (!Number.isSafeInteger(total) || total < 1 || total > MAX_BYTES)) throw new Error('安装包大小异常。')
    if (size && !resumedTotal) {
      // A server may ignore Range and send a complete response instead.
      await fs.promises.rm(file, { force: true })
      hash = createHash('sha256')
      size = 0
    }
    let lastProgress = 0
    progress(size, total)
    const verify = new Transform({
      transform(chunk, encoding, done) {
        timeout.refresh()
        size += chunk.length
        if (size > (total ?? MAX_BYTES)) return done(new Error('下载超过了预期的安装包大小。'))
        hash.update(chunk)
        if (Date.now() - lastProgress >= 250) {
          progress(size, total)
          lastProgress = Date.now()
        }
        done(null, chunk)
      },
    })
    const output = fs.createWriteStream(file, { flags: size ? 'r+' : 'wx', start: size, mode: 0o600 })
    try {
      await pipeline(Readable.fromWeb(response.body), verify, output, { signal: downloadSignal })
    } catch (error) {
      if (!size || size > (total ?? MAX_BYTES)) await fs.promises.rm(file, { force: true })
      throw error
    }
    if (!size || (total !== null && size !== total) || hash.digest('hex') !== expected) {
      await fs.promises.rm(file, { force: true })
      throw new Error('安装包校验失败，请重试下载。')
    }
    return { file, sha256: expected, size }
  } finally {
    clearTimeout(timeout)
    stalls.abort()
  }
}

module.exports = { assetName, digestFile, downloadAsset }
