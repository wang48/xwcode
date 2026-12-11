const { createHash } = require('node:crypto')
const fs = require('node:fs')
const { Transform, Writable } = require('node:stream')
const { pipeline } = require('node:stream/promises')
const { RELEASES_PAGE } = require('./release-updates.cjs')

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

async function downloadAsset({ request, tag, name, file, signal, progress }) {
  const base = RELEASES_PAGE + '/download/' + encodeURIComponent(tag) + '/'
  const options = { credentials: 'omit', redirect: 'follow' }
  const manifestSignal = AbortSignal.any([signal, AbortSignal.timeout(30000)])
  const sums = await request(base + 'SHA256SUMS.txt', { ...options, signal: manifestSignal })
  if (!sums.ok || !sums.body) throw new Error('无法读取发布版本的 SHA-256 清单。')
  const chunks = []
  let length = 0
  await pipeline(sums.body, new Writable({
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
  const stalls = new AbortController()
  const downloadSignal = AbortSignal.any([signal, stalls.signal])
  const timeout = setTimeout(() => stalls.abort(), 120000)
  timeout.unref()
  try {
    const response = await request(base + encodeURIComponent(name), { ...options, signal: downloadSignal })
    if (response.status !== 200 || !response.body) throw new Error('下载安装包失败（HTTP ' + response.status + '）。')
    const total = Number(response.headers.get('content-length')) || null
    const limit = 2 * 1024 ** 3
    if (total !== null && (!Number.isSafeInteger(total) || total < 1 || total > limit)) throw new Error('安装包大小异常。')
    const hash = createHash('sha256')
    let size = 0
    let lastProgress = 0
    progress(0, total)
    const verify = new Transform({
      transform(chunk, encoding, done) {
        timeout.refresh()
        size += chunk.length
        if (size > (total ?? limit)) return done(new Error('下载超过了预期的安装包大小。'))
        hash.update(chunk)
        if (Date.now() - lastProgress >= 250) {
          progress(size, total)
          lastProgress = Date.now()
        }
        done(null, chunk)
      },
    })
    await pipeline(response.body, verify, fs.createWriteStream(file, { flags: 'wx', mode: 0o600 }), { signal: downloadSignal })
    if (!size || (total !== null && size !== total) || hash.digest('hex') !== expected) {
      throw new Error('安装包校验失败，请重试下载。')
    }
    return { sha256: expected, size }
  } finally {
    clearTimeout(timeout)
    stalls.abort()
  }
}

module.exports = { assetName, digestFile, downloadAsset }
